/**
 * Kind 1059 gift-wrap construction and trial decryption.
 *
 * Wire format matches the kit's thread_wrap.py:
 *   message inner, v2 (kit seal-author-v2): a kind 13 seal signed by the author,
 *     its content NIP-44(author -> thread pubkey, rumor JSON), the rumor
 *     {pubkey, created_at, kind, tags, content}. What Space writes for every message.
 *   message inner, v1: JSON {"p": plaintext, "a": author_pubkey_hex, "ts": sent_at_unix}
 *     (`ts` added 2026-10-19). Still read; Space writes it only around a gate yes,
 *     which carries its own signature.
 *   handoff inner: JSON {"tid": thread_id, "sec": secret_hex, "g": granter_hex}
 *   tags: [['t', bucket_hex], ['expiration', String((window+2)*86400)]]
 */

import {
  generateSecretKey,
  getEventHash,
  getPublicKey,
  nip44,
  finalizeEvent,
  type Event,
  type UnsignedEvent,
} from 'nostr-tools';
import { makeRumor, STATUS_LABEL_KIND, STATUS_NAMESPACE, THREAD_ROOT_KIND } from '@cloistr/threads';
import type { ThreadStatusMark } from './threadsList';
import { verifyFresh } from '../nostr/verifyFresh';
import { hexToBytes } from 'nostr-tools/utils';
import {
  computeThreadBucket,
  computeHandoffBucket,
  ecdhHex,
  getWindowId,
  jitteredTimestamp,
  expiryTimestamp,
  WINDOW_SECONDS,
} from './bucketCrypto';
import type { ThreadKeyStore } from './threadKeyStore';
import { THREAD_KIND } from './threadEvents';

export const GIFT_WRAP_KIND = 1059;

export interface UnwrappedMessage {
  plaintext: string;
  authorHex: string;
  threadId: string;
  wrapId: string;
  /**
   * When the message was sent: the `ts` sealed inside it. Without a usable one
   * the send time is only known to lie between the wrap's created_at (randomised
   * back toward its window's start) and the window's end or now, whichever is
   * sooner; createdAt is then that LATEST bound, and approxTime says so. The
   * latest, because the earliest can be the evening before in local time, and
   * an untimed message must never sort above timed ones sent after it.
   */
  createdAt: number;
  approxTime: boolean;
  /** v2 only: the title a thread's opening message carries. */
  title?: string;
  /** v2 only: the status a sealed label sets (rumor kind 1985). */
  label?: 'open' | 'archived';
  /**
   * True only for a v2 message: authorHex signed the seal, and the rumor inside
   * names the same key. A v1 message's author is whatever its sender typed.
   */
  verified: boolean;
  /**
   * v2 only: the rumor's NIP-01 id, which is what a reply's `e` tag points at
   * (architecture/threads.md section 3). Computed here, never read from the
   * rumor, so a sender cannot claim another message's id. Absent when the
   * rumor's fields do not hash, and on every v1 message.
   */
  rumorId?: string;
  /** v2 only: the immediate parent, the rumor's first lowercase `e` tag. */
  parentId?: string;
  /** v2 only: the thread root, the rumor's first uppercase `E` tag. */
  rootId?: string;
  /** v2 only: the root's author and kind, as the `E` and `K` tags give them. */
  rootPubkey?: string;
  rootKind?: number;
  /** v2 only: the rumor's own kind. The kit writes 14, Space 1111. */
  rumorKind?: number;
  /**
   * The id the kit gives this rumor: it hashes every rumor as kind 14, so its
   * answer to a message of another kind points here instead of at rumorId.
   * Absent when the two are the same.
   */
  kitId?: string;
}

export const SEAL_KIND = 13;

const EVENT_FIELDS = ['id', 'pubkey', 'created_at', 'kind', 'tags', 'content', 'sig'] as const;

type SealVerdict =
  | { kind: 'notSeal' }
  | { kind: 'foreign' }
  | { kind: 'refused' }
  | { kind: 'ok'; plaintext: string; authorHex: string; sentAt: unknown; links: RumorLinks };

type RumorLinks = Pick<
  UnwrappedMessage,
  'rumorId' | 'parentId' | 'rootId' | 'rootPubkey' | 'rootKind' | 'rumorKind' | 'kitId' | 'title' | 'label'
>;

/** The kind the kit's envelopes use, and the kind it hashes every rumor as. */
const KIT_RUMOR_KIND = 14;

function statusLabel(tags: string[][]): 'open' | 'archived' | undefined {
  const v = tags.find((t) => t[0] === 'l' && t[2] === STATUS_NAMESPACE)?.[1];
  return v === 'open' || v === 'archived' ? v : undefined;
}

/** The rumor's id and NIP-22 pointers, or none of them when its fields cannot be hashed. */
function rumorLinks(r: { pubkey: string; content: string; created_at?: unknown; kind?: unknown; tags?: unknown }): RumorLinks {
  const tags = r.tags;
  if (
    typeof r.created_at !== 'number' ||
    typeof r.kind !== 'number' ||
    !Array.isArray(tags) ||
    !tags.every((t) => Array.isArray(t) && t.every((v) => typeof v === 'string'))
  ) {
    return {};
  }
  const hex = (v: string | undefined) => (v && /^[0-9a-f]{64}$/.test(v) ? v : undefined);
  const first = (name: string) => (tags as string[][]).find((t) => t[0] === name);
  try {
    const base = { pubkey: r.pubkey, created_at: r.created_at, tags: tags as string[][], content: r.content };
    const root = first('E');
    const rootKind = Number(first('K')?.[1]);
    return {
      rumorId: getEventHash({ ...base, kind: r.kind }),
      rumorKind: r.kind,
      label: r.kind === STATUS_LABEL_KIND ? statusLabel(tags as string[][]) : undefined,
      title: r.kind === THREAD_ROOT_KIND ? first('title')?.[1] : undefined,
      kitId: r.kind === KIT_RUMOR_KIND ? undefined : getEventHash({ ...base, kind: KIT_RUMOR_KIND }),
      parentId: hex(first('e')?.[1]),
      rootId: hex(root?.[1]),
      rootPubkey: hex(root?.[3]),
      rootKind: first('K') && Number.isInteger(rootKind) ? rootKind : undefined,
    };
  } catch {
    return {};
  }
}

/**
 * Open a v2 seal with a thread key, as the kit's _verify_seal_json does.
 *
 * `refused` is a forgery or corruption addressed to this thread (the wrap
 * opened with its key), so nothing of it may be shown. `foreign` is a valid
 * seal for someone else; `notSeal` means try the v1 shape.
 */
function openSeal(inner: unknown, threadSk: Uint8Array): SealVerdict {
  if (!inner || typeof inner !== 'object' || !EVENT_FIELDS.every((f) => f in inner)) return { kind: 'notSeal' };
  const seal = inner as Event;
  if (seal.kind !== SEAL_KIND || typeof seal.pubkey !== 'string' || !verifyFresh(seal)) return { kind: 'refused' };

  let rumor: unknown;
  try {
    rumor = nip44.v2.decrypt(seal.content, nip44.v2.utils.getConversationKey(threadSk, seal.pubkey));
  } catch {
    return { kind: 'foreign' };
  }
  try {
    rumor = JSON.parse(rumor as string);
  } catch {
    return { kind: 'refused' };
  }
  const r = rumor as { pubkey?: unknown; content?: unknown; created_at?: unknown; kind?: unknown; tags?: unknown };
  // NIP-59's anti-impersonation rule: the rumor's claimed author must be the
  // key that signed the seal around it.
  if (typeof r.pubkey !== 'string' || r.pubkey.toLowerCase() !== seal.pubkey.toLowerCase()) return { kind: 'refused' };
  if (typeof r.content !== 'string') return { kind: 'refused' };
  return {
    kind: 'ok',
    plaintext: r.content,
    authorHex: seal.pubkey.toLowerCase(),
    sentAt: r.created_at,
    links: rumorLinks({ ...r, pubkey: r.pubkey, content: r.content }),
  };
}

/**
 * The sealed send time, if it is consistent with the wrap around it. Nothing
 * signs `ts`, so it is only checked against what the wrap proves: the
 * randomised created_at is never later than the send and always in the same
 * window.
 */
function sealedSendTime(ts: unknown, wrapCreatedAt: number | undefined): number | null {
  if (typeof ts !== 'number' || !Number.isSafeInteger(ts) || wrapCreatedAt === undefined) return null;
  if (ts < wrapCreatedAt || getWindowId(ts) !== getWindowId(wrapCreatedAt)) return null;
  return ts;
}

export interface UnwrappedHandoff {
  threadId: string;
  threadSecretHex: string;
  /**
   * The granter the payload CLAIMS. Nothing signs it: the wrap is signed by a
   * throwaway key, so anyone can put any pubkey here. Never treat it as who
   * sent the key, unless `verified`.
   */
  granterPubkey: string;
  wrapId: string;
  /** A v2 hand-off: the granter signed it. */
  verified?: boolean;
  /** v2 only: the thread's title, who started it and its opening message. */
  name?: string;
  owner?: string;
  root?: string;
  /** The thread's permanent address (threadAddress.ts). */
  addr?: string;
  status?: ThreadStatusMark;
}

/**
 * Wrap a thread message as a kind 1059 gift-wrapped event.
 *
 * @param plaintext       The message text
 * @param authorPubkey    The real author's pubkey (hex)
 * @param threadSecretHex The thread's secret key as hex
 * @param nowSec          Current timestamp in seconds (defaults to now)
 */
export function wrapThreadMessage(
  plaintext: string,
  authorPubkey: string,
  threadSecretHex: string,
  nowSec?: number,
): ReturnType<typeof finalizeEvent> {
  return wrapThreadMessageWithKey(plaintext, authorPubkey, threadSecretHex, nowSec).event;
}

/** A wrap and the one-time key that signed it: publishing signs in to the relay as that key. */
export interface SignedWrap {
  event: ReturnType<typeof finalizeEvent>;
  oneTimeSk: Uint8Array;
}

export function wrapThreadMessageWithKey(
  plaintext: string,
  authorPubkey: string,
  threadSecretHex: string,
  nowSec?: number,
): SignedWrap {
  const now = nowSec ?? Math.floor(Date.now() / 1000);
  return wrapForThread(JSON.stringify({ p: plaintext, a: authorPubkey, ts: now }), threadSecretHex, now);
}

/** The outer layer every thread message shares: a one-time key, the bucket, the expiry. */
function wrapForThread(inner: string, threadSecretHex: string, now: number): SignedWrap {
  const wid = getWindowId(now);
  const threadPubkey = getPublicKey(hexToBytes(threadSecretHex));

  const oneTimeSk = generateSecretKey();
  const conversationKey = nip44.v2.utils.getConversationKey(oneTimeSk, threadPubkey);
  const encrypted = nip44.v2.encrypt(inner, conversationKey);

  const bucket = computeThreadBucket(threadSecretHex, wid);
  const expiry = expiryTimestamp(wid);

  const event = finalizeEvent(
    {
      kind: GIFT_WRAP_KIND,
      content: encrypted,
      tags: [['t', bucket], ['expiration', String(expiry)]],
      created_at: jitteredTimestamp(now),
    },
    oneTimeSk,
  );
  return { event, oneTimeSk };
}

/** The message a sealed reply answers, and the root of its exchange. */
export interface SealedReplyTarget {
  parentId: string;
  parentPubkey: string;
  parentKind: number;
  rootId: string;
  rootPubkey?: string;
  rootKind?: number;
}

/** The signer calls a sealed message needs. */
export interface SealingSigner {
  getPublicKey(): Promise<string>;
  signEvent(event: UnsignedEvent): Promise<Event>;
  nip44Encrypt?(pubkey: string, plaintext: string): Promise<string>;
}

/**
 * Wrap a message as a v2 seal (threads.md 3.1): a kind 1111 rumor, inside a
 * kind 13 seal the author's own signer signs, inside the usual wrap. The
 * signature is what proves the author to the other members; what the message
 * answers stays inside the encryption.
 *
 * The signer is another program, so what it returns is checked before use:
 * throws rather than send something members could not open or verify.
 */
export async function wrapSealedMessageWithKey(
  plaintext: string,
  signer: SealingSigner,
  threadSecretHex: string,
  target: SealedReplyTarget | null = null,
  nowSec?: number,
): Promise<SignedWrap> {
  const tags: string[][] = [];
  if (target) {
    tags.push(['E', target.rootId, '', target.rootPubkey ?? '']);
    if (target.rootKind !== undefined) tags.push(['K', String(target.rootKind)]);
    if (target.rootPubkey) tags.push(['P', target.rootPubkey]);
    tags.push(
      ['e', target.parentId, '', target.parentPubkey],
      ['k', String(target.parentKind)],
      ['p', target.parentPubkey],
    );
  }
  return wrapSealedRumor({ kind: THREAD_KIND, content: plaintext, tags }, signer, threadSecretHex, nowSec);
}

/** Any rumor (a message, a thread root, a member change) sealed into a thread. */
export async function wrapSealedRumor(
  rumor: { kind: number; content: string; tags: string[][] },
  signer: SealingSigner,
  threadSecretHex: string,
  nowSec?: number,
): Promise<SignedWrap & { rumorId: string }> {
  const now = nowSec ?? Math.floor(Date.now() / 1000);
  const threadSk = hexToBytes(threadSecretHex);
  const { seal, rumorJson, rumorId } = await sealRumor(rumor, signer, getPublicKey(threadSk), now);
  let opened: string | null = null;
  try {
    opened = nip44.v2.decrypt(seal.content, nip44.v2.utils.getConversationKey(threadSk, seal.pubkey));
  } catch {
    // Falls through to the refusal below.
  }
  if (opened !== rumorJson) {
    throw new Error('Your signer encrypted the message in a way this thread cannot open, so it was not sent.');
  }
  return { ...wrapForThread(JSON.stringify(seal), threadSecretHex, now), rumorId };
}

/** A rumor sealed by the signer to `recipient`, with the signer's answer checked. */
async function sealRumor(
  template: { kind: number; content: string; tags: string[][] },
  signer: SealingSigner,
  recipient: string,
  now: number,
): Promise<{ seal: Event; rumorJson: string; rumorId: string }> {
  if (!signer.nip44Encrypt) {
    throw new Error('This sign-in method cannot encrypt messages, so it cannot send to a private thread.');
  }
  const pubkey = await signer.getPublicKey();
  const rumor = makeRumor({ ...template, created_at: now }, pubkey);
  const rumorJson = JSON.stringify(rumor);
  const unsigned: UnsignedEvent = {
    kind: SEAL_KIND,
    tags: [],
    content: await signer.nip44Encrypt(recipient, rumorJson),
    created_at: jitteredTimestamp(now),
    pubkey,
  };
  const signed = await signer.signEvent(unsigned);
  const seal = { ...unsigned, id: signed?.id, sig: signed?.sig } as Event;
  if (signed?.pubkey !== pubkey || seal.id !== getEventHash(unsigned) || !verifyFresh(seal)) {
    throw new Error('Your signer returned a signature that does not check out, so the message was not sent.');
  }
  return { seal, rumorJson, rumorId: rumor.id };
}

function statusMark(v: unknown): ThreadStatusMark | undefined {
  const m = v as ThreadStatusMark | undefined;
  return m && (m.s === 'open' || m.s === 'archived') && Number.isSafeInteger(m.at) ? { s: m.s, at: m.at } : undefined;
}

/** The rumor kind inside a v2 hand-off (threads.md 3.6). */
export const HANDOFF_RUMOR_KIND = 33311;

/** What a v2 hand-off says about its thread, beyond the key. */
export interface HandoffDetails {
  name: string;
  owner?: string;
  root?: string;
  /** The thread's permanent address (threadAddress.ts). */
  addr?: string;
  status?: ThreadStatusMark;
}

/**
 * A v2 hand-off: sealed by the granter, so the member can check who sent it.
 * `bucket` is the granter and member's mailbox for the window of `nowSec`.
 */
export async function wrapSealedHandoff(
  threadId: string,
  threadSecretHex: string,
  details: HandoffDetails,
  signer: SealingSigner,
  memberPubkey: string,
  bucket: string,
  nowSec: number,
): Promise<SignedWrap> {
  const content = JSON.stringify({ tid: threadId, sec: threadSecretHex, hist: [], vis: 'private', ...details });
  const { seal } = await sealRumor({ kind: HANDOFF_RUMOR_KIND, content, tags: [] }, signer, memberPubkey, nowSec);
  return wrapInBucket(JSON.stringify(seal), memberPubkey, bucket, nowSec);
}

/**
 * Open what the outer layer of a hand-off held, when it is a v2 seal. Null when
 * it is not one, or proves nothing: a bad signature, a granter not in the list,
 * or a rumor naming someone other than who signed. `decrypt` is the member's.
 */
export async function openSealedHandoff(
  plaintext: string,
  wrapId: string,
  decrypt: (from: string, ciphertext: string) => Promise<string>,
  granters: string[],
): Promise<UnwrappedHandoff | null> {
  try {
    const seal = JSON.parse(plaintext) as Event;
    if (!EVENT_FIELDS.every((f) => f in seal) || seal.kind !== SEAL_KIND || !verifyFresh(seal)) return null;
    if (!granters.includes(seal.pubkey)) return null;
    const rumor = JSON.parse(await decrypt(seal.pubkey, seal.content)) as Event;
    if (rumor.pubkey !== seal.pubkey || rumor.kind !== HANDOFF_RUMOR_KIND) return null;
    const p = JSON.parse(rumor.content) as Record<string, unknown>;
    const hex = (v: unknown) => (typeof v === 'string' && /^[0-9a-f]{64}$/.test(v) ? v : undefined);
    const address = (v: unknown) => (typeof v === 'string' && /^[0-9a-f]{32}$/.test(v) ? v : undefined);
    const sec = hex(p.sec);
    if (!sec || typeof p.tid !== 'string') return null;
    return {
      threadId: p.tid,
      threadSecretHex: sec,
      granterPubkey: seal.pubkey,
      wrapId,
      verified: true,
      name: typeof p.name === 'string' ? p.name : undefined,
      // Who started a thread, and whether it is archived, is believed only
      // from that person.
      ...(p.owner === seal.pubkey ? { owner: seal.pubkey, root: hex(p.root), addr: address(p.addr), status: statusMark(p.status) } : {}),
    };
  } catch {
    return null;
  }
}

/** The latest the message in a wrap made at `wrapCreatedAt` can have been sent, as of `nowSec`. */
function latestSendTime(wrapCreatedAt: number, nowSec: number): number {
  const windowEnd = (getWindowId(wrapCreatedAt) + 1) * WINDOW_SECONDS - 1;
  return Math.max(wrapCreatedAt, Math.min(windowEnd, nowSec));
}

/**
 * Try to unwrap a kind 1059 event as a thread message.
 * Trial-decrypts with each held thread key.
 */
export function tryUnwrapMessage(
  wrapEvent: { id: string; pubkey: string; content: string; tags: string[][]; created_at?: number },
  keyStore: Pick<ThreadKeyStore, 'entries'>,
  nowSec: number = Math.floor(Date.now() / 1000),
): UnwrappedMessage | null {
  for (const [threadPubkey, threadSk] of keyStore.entries()) {
    try {
      const conversationKey = nip44.v2.utils.getConversationKey(threadSk, wrapEvent.pubkey);
      const decrypted = nip44.v2.decrypt(wrapEvent.content, conversationKey);
      const inner = JSON.parse(decrypted);
      const time = (ts: unknown) => {
        const sentAt = sealedSendTime(ts, wrapEvent.created_at);
        return {
          createdAt: sentAt ?? (wrapEvent.created_at === undefined ? 0 : latestSendTime(wrapEvent.created_at, nowSec)),
          approxTime: sentAt === null,
        };
      };

      const seal = openSeal(inner, threadSk);
      if (seal.kind === 'refused') return null;
      if (seal.kind === 'ok') {
        // The rumor's created_at is the real send time, and the seal's
        // signature covers it.
        return {
          plaintext: seal.plaintext,
          authorHex: seal.authorHex,
          threadId: threadPubkey,
          wrapId: wrapEvent.id,
          ...time(seal.sentAt),
          verified: true,
          ...seal.links,
        };
      }
      if (seal.kind === 'notSeal' && typeof inner.p === 'string' && typeof inner.a === 'string') {
        return {
          plaintext: inner.p,
          authorHex: inner.a,
          threadId: threadPubkey,
          wrapId: wrapEvent.id,
          ...time(inner.ts),
          verified: false,
        };
      }
    } catch {
      // Wrong key or not a message. Try the next.
    }
  }
  return null;
}

/**
 * Wrap a thread key handoff as a kind 1059 gift-wrapped event.
 *
 * @param threadId         Application-level thread identifier
 * @param threadSecretHex  The thread's secret key to hand off (hex)
 * @param granterSk        The granter's secret key (for ECDH bucket computation)
 * @param memberPubkey     The new member's public key (hex)
 * @param nowSec           Current timestamp in seconds (defaults to now)
 */
export function wrapKeyHandoff(
  threadId: string,
  threadSecretHex: string,
  granterSk: Uint8Array,
  memberPubkey: string,
  nowSec?: number,
): ReturnType<typeof finalizeEvent> {
  return wrapKeyHandoffWithKey(threadId, threadSecretHex, granterSk, memberPubkey, nowSec).event;
}

export function wrapKeyHandoffWithKey(
  threadId: string,
  threadSecretHex: string,
  granterSk: Uint8Array,
  memberPubkey: string,
  nowSec?: number,
): SignedWrap {
  const now = nowSec ?? Math.floor(Date.now() / 1000);
  const bucket = computeHandoffBucket(ecdhHex(granterSk, memberPubkey), getWindowId(now));
  return wrapKeyHandoffInBucket(threadId, threadSecretHex, getPublicKey(granterSk), memberPubkey, bucket, now);
}

/**
 * Build a hand-off whose mailbox tag is already known. The tag is the only
 * part that needs the granter's secret key, so a granter whose key stays in
 * a signer gets it from `cloistr_ecdh_tag` and builds the rest here.
 *
 * `bucket` must be the hand-off bucket for the window of `nowSec`: the tag,
 * the expiry and the jittered created_at all describe one window, and a tag
 * from another window files the hand-off where the member never looks.
 */
export function wrapKeyHandoffInBucket(
  threadId: string,
  threadSecretHex: string,
  granterPubkey: string,
  memberPubkey: string,
  bucket: string,
  nowSec: number,
): SignedWrap {
  const payload = JSON.stringify({ tid: threadId, sec: threadSecretHex, g: granterPubkey });
  return wrapInBucket(payload, memberPubkey, bucket, nowSec);
}

/** The outer layer of a hand-off: a one-time key, encrypted to the member. */
function wrapInBucket(inner: string, memberPubkey: string, bucket: string, nowSec: number): SignedWrap {
  const oneTimeSk = generateSecretKey();
  const conversationKey = nip44.v2.utils.getConversationKey(oneTimeSk, memberPubkey);
  const event = finalizeEvent(
    {
      kind: GIFT_WRAP_KIND,
      content: nip44.v2.encrypt(inner, conversationKey),
      tags: [['t', bucket], ['expiration', String(expiryTimestamp(getWindowId(nowSec)))]],
      created_at: jitteredTimestamp(nowSec),
    },
    oneTimeSk,
  );
  return { event, oneTimeSk };
}

/**
 * Try to unwrap a kind 1059 event as a key handoff.
 *
 * @param wrapEvent         The kind 1059 event
 * @param recipientSecret   The recipient's secret key
 * @param expectedGranters  If provided, reject handoffs from unknown granters
 */
/**
 * Validate a decrypted hand-off payload ({tid, sec, g}, the kit's format).
 * Shared by the local-key path and the signer path, so both apply the same
 * checks, including that the granter is one we expect.
 */
export function parseHandoffPayload(
  decrypted: string,
  wrapId: string,
  expectedGranters?: string[],
): UnwrappedHandoff | null {
  try {
    const payload = JSON.parse(decrypted);
    if (
      typeof payload.tid === 'string' &&
      typeof payload.sec === 'string' &&
      typeof payload.g === 'string' &&
      /^[0-9a-f]{64}$/i.test(payload.sec)
    ) {
      // Filters noise only: `g` is the sender's own claim, so this proves nothing.
      if (expectedGranters && !expectedGranters.includes(payload.g)) return null;
      return {
        threadId: payload.tid,
        threadSecretHex: payload.sec,
        granterPubkey: payload.g,
        wrapId,
      };
    }
  } catch {
    // Not JSON: not a hand-off.
  }
  return null;
}

export function tryUnwrapHandoff(
  wrapEvent: { id: string; pubkey: string; content: string },
  recipientSecret: Uint8Array,
  expectedGranters?: string[],
): UnwrappedHandoff | null {
  try {
    const conversationKey = nip44.v2.utils.getConversationKey(
      recipientSecret,
      wrapEvent.pubkey,
    );
    const decrypted = nip44.v2.decrypt(wrapEvent.content, conversationKey);
    return parseHandoffPayload(decrypted, wrapEvent.id, expectedGranters);
  } catch {
    // Not a handoff for us.
    return null;
  }
}
