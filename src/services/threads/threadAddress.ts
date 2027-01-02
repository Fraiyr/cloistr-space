/**
 * @fileoverview The permanent address of one thread (specs/thread-address).
 *
 * Public: the root's nevent, which is all public anyway. Private: derived one
 * way from the thread's first secret key, so every member arrives at the same
 * address and nobody else can match it to anything. The thread's public key
 * would not do: older kit messages carry it in a clear tag beside the thread's
 * name.
 */

import { hmac } from '@noble/hashes/hmac.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { nip19 } from 'nostr-tools';
import { bytesToHex, hexToBytes, utf8Encoder } from 'nostr-tools/utils';

const CONTEXT = utf8Encoder.encode('cloistr-space/thread-address/v1');
const PRIVATE_ID = /^[0-9a-f]{32}$/;

/** The address a thread gets from its first key. */
export function derivedThreadId(firstSecretHex: string): string {
  return bytesToHex(hmac(sha256, hexToBytes(firstSecretHex), CONTEXT).subarray(0, 16));
}

/**
 * A held private thread's address: the one its owner's invitation carried, or
 * the one its first key gives. Someone invited after a key change never holds
 * the first key, and must not be sent old keys for the sake of a link, so the
 * invitation brings the address itself.
 */
export function privateThreadId(thread: { sec: string; hist?: string[]; addr?: string }): string {
  if (thread.addr && PRIVATE_ID.test(thread.addr)) return thread.addr;
  return derivedThreadId(thread.hist?.[0] ?? thread.sec);
}

export function publicThreadId(root: { id: string; pubkey: string }, kind: number): string {
  return nip19.neventEncode({ id: root.id, author: root.pubkey, kind });
}

/**
 * A private thread's id goes behind the `#`, which a browser never sends: in the
 * path it would stand in the web server's log next to each visitor's internet
 * address, and show who shares a private thread.
 */
export const threadPath = (id: string): string => (PRIVATE_ID.test(id) ? `/threads#${id}` : `/threads/${id}`);

/** The thread an address bar names: a public one in the path, a private one behind the `#`. */
export function addressIn(pathId: string | undefined, hash: string): string | null {
  if (pathId) return pathId;
  const id = hash.replace(/^#/, '');
  return PRIVATE_ID.test(id) ? id : null;
}

interface HeldThread {
  key: string;
  sec: string;
  hist?: string[];
  addr?: string;
  added?: number;
}

/**
 * The address of each private thread held, one thread per address.
 *
 * An invitation may bring an address, and every member of a thread knows its
 * address, so anyone could invite the reader to another thread under it. The
 * thread whose own first key gives the address always has it. Among threads that
 * only claim one, the one held longest does; the others keep what their own key
 * gives.
 */
export function privateAddresses(threads: HeldThread[]): Map<string, string> {
  const own = (t: HeldThread) => derivedThreadId(t.hist?.[0] ?? t.sec);
  const out = new Map<string, string>();
  const taken = new Set(threads.map(own));
  const byAge = [...threads].sort((a, b) => (a.added ?? 0) - (b.added ?? 0) || (a.key < b.key ? -1 : 1));
  for (const t of byAge) {
    const claim = privateThreadId(t);
    const mine = own(t);
    const id = claim === mine || taken.has(claim) ? mine : claim;
    taken.add(id);
    out.set(t.key, id);
  }
  return out;
}

export type ThreadAddress = { type: 'private'; id: string } | { type: 'public'; rootId: string };

/** What an address points at; null when it cannot be one. */
export function parseThreadId(id: string): ThreadAddress | null {
  if (PRIVATE_ID.test(id)) return { type: 'private', id };
  try {
    const d = nip19.decode(id);
    if (d.type === 'nevent') return { type: 'public', rootId: d.data.id };
    if (d.type === 'note') return { type: 'public', rootId: d.data };
  } catch {
    // Not an address.
  }
  return null;
}
