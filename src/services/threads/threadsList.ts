/**
 * @fileoverview The user's own list of private threads (threads.md 4.5): one
 * kind 33310 event, encrypted to themselves, so every device they sign in on
 * can open the same threads.
 *
 * It holds the only durable copy of a thread's key, so the rules are strict:
 * nothing is written before a relay has answered a read, a write is always a
 * union with what was read, and no row or unknown field is ever dropped. A
 * device keeps its own keys too and adds any the list is missing (see
 * useThreadsList), so a row lost to a relay that was out of reach comes back.
 *
 * Pure: no React, no NDK.
 */

import { createLoadThenWrite, type LoadThenWrite } from '@cloistr/threads';
import { getPublicKey, type Event, type UnsignedEvent } from 'nostr-tools';
import { hexToBytes } from 'nostr-tools/utils';
import type { RelayClient } from '../headless';
import type { SealingSigner } from './giftWrap';

export const THREADS_LIST_KIND = 33310;
export const THREADS_LIST_D = 'cloistr-threads';

/** The owner's latest word on a thread, kept because the sealed label expires. */
export interface ThreadStatusMark {
  s: 'open' | 'archived';
  at: number;
}

export interface ThreadRow {
  /** The thread's public key. */
  tpk: string;
  sec: string;
  /** Retired keys, oldest first. */
  hist: string[];
  name: string;
  vis: 'private';
  /** The id hand-offs carry. Random for threads made in Space; see newThreadId. */
  tid?: string;
  /** Who started the thread, from a verified seal. Never changes once set. */
  owner?: string;
  /** The opening message's rumor id. Set together with owner. */
  root?: string;
  /** The thread's permanent address, when its key alone cannot give it. Set once, by the owner's word. */
  addr?: string;
  /** Set only from the owner's own seal. */
  status?: ThreadStatusMark;
  /** On the owner's row: who was invited, to tell them of an archive. */
  members?: string[];
  added: number;
  left: number | null;
}

export interface ThreadsList {
  v: number;
  threads: ThreadRow[];
}

export interface ListSigner extends SealingSigner {
  nip44Decrypt?(pubkey: string, ciphertext: string): Promise<string>;
}

const HEX64 = /^[0-9a-f]{64}$/;
const SPACE_ID = /^space:[0-9a-f]{32}$/;

/**
 * An id for a new thread. Random, because relays are asked for legacy messages
 * by thread id in the clear: a title used as the id would be published by our
 * own query.
 */
export function newThreadId(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  return `space:${Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')}`;
}

/** True for a thread made in Space, which has no legacy messages to ask for. */
export const isSpaceThreadId = (tid: string): boolean => SPACE_ID.test(tid);

/** A row whose key does not belong to its thread would open nothing, or something else. */
function isRow(x: unknown): x is ThreadRow {
  const r = x as ThreadRow;
  if (!r || typeof r !== 'object' || !HEX64.test(String(r.tpk)) || !HEX64.test(String(r.sec))) return false;
  try {
    return getPublicKey(hexToBytes(r.sec)) === r.tpk;
  } catch {
    return false;
  }
}

/** Clocks differ a little; a date beyond this is a mistake or an attack. */
export const MAX_CLOCK_SKEW_S = 600;

export function newerStatus(a?: ThreadStatusMark, b?: ThreadStatusMark): ThreadStatusMark | undefined {
  return a && b ? (b.at > a.at ? b : a) : a ?? b;
}

function mergeRow(a: ThreadRow, b: ThreadRow): ThreadRow {
  const owned = a.owner ? a : b;
  return {
    ...b,
    ...a,
    hist: [...new Set([...(a.hist ?? []), ...(b.hist ?? [])])],
    name: b.name || a.name,
    tid: a.tid ?? b.tid,
    owner: owned.owner,
    root: owned.root,
    addr: a.addr ?? b.addr,
    status: newerStatus(a.status, b.status),
    added: Math.min(a.added ?? b.added, b.added ?? a.added),
    left: b.left ?? a.left ?? null,
  };
}

/** Union by thread. `change` wins only where a value may change at all. */
export function mergeLists(loaded: ThreadsList, change: ThreadsList): ThreadsList {
  const rows = new Map(loaded.threads.map((r) => [r.tpk, r]));
  for (const r of change.threads) {
    const held = rows.get(r.tpk);
    rows.set(r.tpk, held ? mergeRow(held, r) : r);
  }
  return { ...change, ...loaded, threads: [...rows.values()] };
}

export const EMPTY_LIST: ThreadsList = { v: 1, threads: [] };

/**
 * Every version of the list any of the user's relays holds. A relay that did
 * not answer may hold a newer one with a key in it, so then the list counts as
 * NOT read (threads.md 4.5), and the message names the relay to act on.
 */
async function readWholeList(relay: RelayClient, filter: Record<string, unknown>): Promise<Event[]> {
  if (relay.readEvery) {
    const { events, unanswered } = await relay.readEvery(filter);
    if (unanswered.length > 0) {
      const names = unanswered.map((u) => u.replace(/^wss?:\/\//, '').replace(/\/$/, '')).join(', ');
      throw new Error(
        `Your list of private threads could not be read in full: ${names} did not answer. Try again, or remove that relay in your profile if it is gone.`,
      );
    }
    return events;
  }
  if (!relay.read) throw new Error('This connection cannot tell an empty list from an unread one.');
  const { events, answeredBy } = await relay.read(filter);
  if (answeredBy === 0) throw new Error('No relay answered, so your list of private threads could not be read.');
  return events;
}

/**
 * The list behind its load-before-write guard. `load` rejects, and `write`
 * then refuses, when no relay answered or the list could not be read.
 */
export function openThreadsList(signer: ListSigner, relay: RelayClient): LoadThenWrite<ThreadsList> {
  // Relays keep the newer of two versions by whole seconds, and settle a tie by
  // id. A save in the same second as the last could lose, so each is dated
  // after the version it replaces.
  let newestSeen = 0;
  return createLoadThenWrite<ThreadsList>({
    kind: THREADS_LIST_KIND,
    d: THREADS_LIST_D,
    signer: {
      getPublicKey: () => signer.getPublicKey(),
      signEvent: (event) =>
        signer.signEvent({ ...event, created_at: Math.max(event.created_at, newestSeen + 1) } as UnsignedEvent),
    },
    relay: {
      publish: async (event) => {
        const accepted = await relay.publish(event);
        if (accepted > 0) newestSeen = Math.max(newestSeen, event.created_at);
        return accepted;
      },
      read: async (filter) => {
        // Throws unless the list was read, so what comes back was answered.
        const events = await readWholeList(relay, filter);
        for (const e of events) newestSeen = Math.max(newestSeen, e.created_at);
        return { events, answeredBy: 1 };
      },
    },
    empty: EMPTY_LIST,
    decode: async (content, event) => {
      if (!signer.nip44Decrypt) throw new Error('This sign-in method cannot open your list of private threads.');
      const doc = JSON.parse(await signer.nip44Decrypt(event.pubkey, content)) as ThreadsList;
      if (!doc || !Array.isArray(doc.threads)) throw new Error('Your list of private threads is not readable.');
      return doc;
    },
    encode: async (list) => {
      if (!signer.nip44Encrypt) throw new Error('This sign-in method cannot save your list of private threads.');
      return signer.nip44Encrypt(await signer.getPublicKey(), JSON.stringify(list));
    },
    merge: mergeLists,
  });
}

/** The rows that can be used. Damaged ones stay in the list untouched, but open nothing. */
export const usableRows = (list: ThreadsList): ThreadRow[] => list.threads.filter((r) => isRow(r) && !r.left);
