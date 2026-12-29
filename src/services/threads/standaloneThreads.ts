/**
 * @fileoverview Private threads: the sealed ones whose key the user holds.
 *
 * The kit (arbiter thread_daemon.py) writes fleet threads in one of two
 * shapes, and signs neither with the fleet key:
 *  - wrap mode, the live one: kind 1059 under a one-time key, `t` bucket tag,
 *    content sealed to the thread key, inner {p: envelope, a: role pubkey}.
 *    These arrive through the bucket reader; see acceptWrapped.
 *  - legacy: kind:1111 signed by the sending ROLE's own key, content sealed to
 *    the thread key, clear tags d (thread id), K, thread (thread pubkey), and h
 *    only when the thread names a group. Fetched by `#d` and by group; see
 *    acceptStandalone.
 * There is no E tag, so a conversation is the set of messages sharing a thread
 * key, not a root and its replies.
 *
 * What may be shown is decided here, before anything is stored: only when the
 * user holds the thread's key AND the content opens with it. A message for a
 * key the user does not hold is dropped whole, so not even its tags are
 * stored, shown or counted. Unsealed threads are public and belong to
 * publicThreadList.ts; this module never shows one.
 */

import { THREAD_KIND } from './threadEvents';
import { decryptThreadContent, type ThreadKeyStore } from './threadKeyStore';
import { parseFleetEnvelope } from './fleetEnvelope';
import { parseGateYes, type GateRequest } from './gateRequest';
import type { UnwrappedHandoff, UnwrappedMessage } from './giftWrap';
import type { Reaction } from './replyRanking';
import { MAX_CLOCK_SKEW_S, newerStatus, type ThreadRow, type ThreadStatusMark } from './threadsList';
import { getPublicKey } from 'nostr-tools';
import { hexToBytes } from 'nostr-tools/utils';

export interface StandaloneMessage {
  id: string;
  pubkey: string;
  createdAt: number;
  /** True when createdAt is a wrap's randomised time, not the send time; see UnwrappedMessage. */
  approxTime?: boolean;
  /** Which conversation: `sealed:<thread pubkey>`. */
  threadKey: string;
  title: string;
  /** The readable text: a fleet envelope's body, or the plaintext itself. */
  text: string;
  /** The sender role a fleet envelope names; null otherwise. */
  from: string | null;
  sealed: boolean;
  /** The project the message is tagged with; null when there is none. */
  projectId: string | null;
  /** Wrap mode, v2 only: the sealed rumor's id, which replies point at. See UnwrappedMessage. */
  rumorId?: string;
  /** Wrap mode, v2 only: the rumor id of the message this one answers. */
  parentId?: string;
  /** Wrap mode, v2 only: what a reply to this message must carry. See UnwrappedMessage. */
  rootId?: string;
  rootPubkey?: string;
  rootKind?: number;
  rumorKind?: number;
  kitId?: string;
  /** The sender signed this message; without it `pubkey` is only a claim. */
  verified?: boolean;
  /** A kit gate request the envelope carries, only when its id covers its text. */
  grantRequest?: GateRequest | null;
  /**
   * Set when the message's whole text is a signed yes to a gate request: who
   * signed it, checked, and which request. Never set for a plain typed "yes".
   */
  gateYes?: { requestId: string; signer: string } | null;
}

/** What a message reads as, and the gate facts it carries; see gateRequest.ts. */
function readable(plaintext: string) {
  const envelope = parseFleetEnvelope(plaintext);
  const gateYes = envelope ? null : parseGateYes(plaintext);
  return {
    envelope,
    gateYes,
    grantRequest: envelope?.grantRequest ?? null,
    // A signed yes is raw event JSON; say what it is instead of printing it.
    text: gateYes
      ? `Signed yes to request ${gateYes.requestId.slice(0, 12)}`
      : envelope
        ? envelope.body
        : plaintext,
  };
}

export interface StandaloneThread {
  threadKey: string;
  title: string;
  sealed: boolean;
  projectId: string | null;
  /** Oldest first. */
  messages: StandaloneMessage[];
  lastActivity: number;
  /** The newest message's time is approximate. */
  lastActivityApprox: boolean;
  /** Sealed reactions to its messages; they order replies and are never shown. */
  reactions?: Reaction[];
  /** The opening message and who sealed it, when known. Outlives the message itself. */
  root?: { id: string; pubkey: string };
  status?: 'open' | 'archived';
  /** Messages dated after the archive: hidden, and counted. */
  hiddenLater?: number;
}

interface RawEvent {
  id: string;
  kind?: number;
  pubkey: string;
  created_at?: number;
  content: string;
  tags: string[][];
}

const tag = (e: RawEvent, name: string) => e.tags.find((t) => t[0] === name)?.[1];

/** The sealed message, if the user may see it; null drops it entirely. */
export function acceptStandalone(event: RawEvent, ctx: { keyStore: ThreadKeyStore }): StandaloneMessage | null {
  if (event.kind !== THREAD_KIND) return null;

  const threadPk = tag(event, 'thread');
  if (!threadPk) return null;
  const sk = ctx.keyStore.get(threadPk);
  if (!sk) return null;
  const plaintext = decryptThreadContent(event.content, sk, event.pubkey);
  if (plaintext === null) return null;

  const { envelope, gateYes, grantRequest, text } = readable(plaintext);
  return {
    id: event.id,
    pubkey: event.pubkey,
    createdAt: event.created_at ?? 0,
    threadKey: `sealed:${threadPk}`,
    title: tag(event, 'd') || envelope?.thread || tag(event, 'subject') || 'Sealed thread',
    text,
    from: envelope?.from ?? null,
    sealed: true,
    projectId: tag(event, 'h') ?? null,
    grantRequest,
    gateYes,
  };
}

function archivedView(thread: StandaloneThread, status: ThreadStatusMark | undefined): StandaloneThread {
  if (status?.s !== 'archived') return { ...thread, status: status?.s };
  const messages = thread.messages.filter((m) => m.createdAt <= status.at);
  return { ...thread, messages, status: 'archived', hiddenLater: thread.messages.length - messages.length };
}

/** Each thread's newest live label, from the person its row says started it and about its own opening message. */
export function sealedLabels(
  messages: UnwrappedMessage[],
  rows: ThreadRow[],
  now = Math.floor(Date.now() / 1000),
): Map<string, ThreadStatusMark> {
  const byThread = new Map(rows.map((r) => [r.tpk, r]));
  const out = new Map<string, ThreadStatusMark>();
  for (const m of messages) {
    const row = byThread.get(m.threadId);
    if (m.createdAt > now + MAX_CLOCK_SKEW_S) continue;
    if (!m.label || !m.verified || !row?.owner || m.authorHex !== row.owner || m.parentId !== row.root) continue;
    out.set(m.threadId, newerStatus(out.get(m.threadId), { s: m.label, at: m.createdAt })!);
  }
  return out;
}

/**
 * Threads the user holds but which have no message on the relays right now.
 * Private messages expire after about two days; the thread must not.
 */
export function withQuietThreads(
  threads: StandaloneThread[],
  rows: ThreadRow[],
  labels: ReadonlyMap<string, ThreadStatusMark> = new Map(),
): StandaloneThread[] {
  const shown = new Map(threads.map((t) => [t.threadKey, t]));
  for (const r of rows) {
    const threadKey = `sealed:${r.tpk}`;
    const root = r.owner && r.root ? { id: r.root, pubkey: r.owner } : undefined;
    const live = shown.get(threadKey);
    shown.set(
      threadKey,
      live
        ? archivedView({ ...live, root }, newerStatus(r.status, labels.get(r.tpk)))
        : {
            threadKey,
            title: r.name || 'Sealed thread',
            sealed: true,
            projectId: null,
            messages: [],
            lastActivity: r.added,
            lastActivityApprox: false,
            root,
            status: newerStatus(r.status, labels.get(r.tpk))?.s,
          },
    );
  }
  return [...shown.values()].sort((a, b) => b.lastActivity - a.lastActivity);
}

/** One conversation per thread: messages oldest first, conversations newest first. */
export function groupStandalone(messages: StandaloneMessage[]): StandaloneThread[] {
  const byThread = new Map<string, Map<string, StandaloneMessage>>();
  for (const m of messages) {
    const bucket = byThread.get(m.threadKey) ?? new Map<string, StandaloneMessage>();
    bucket.set(m.id, m);
    byThread.set(m.threadKey, bucket);
  }

  const threads: StandaloneThread[] = [];
  for (const [threadKey, bucket] of byThread) {
    const msgs = Array.from(bucket.values()).sort((a, b) => a.createdAt - b.createdAt);
    const root = msgs[0];
    threads.push({
      threadKey,
      title: root.title,
      sealed: msgs.some((m) => m.sealed),
      projectId: msgs.find((m) => m.projectId)?.projectId ?? null,
      messages: msgs,
      lastActivity: msgs[msgs.length - 1].createdAt,
      lastActivityApprox: msgs[msgs.length - 1].approxTime === true,
    });
  }
  return threads.sort((a, b) => b.lastActivity - a.lastActivity);
}

/** Rumor kinds that are text someone wrote: the kit's 14, a thread root, a reply. */
const MESSAGE_KINDS = new Set([14, 11, THREAD_KIND]);

/** A sealed reaction in a thread the user holds, or null. Only a proven sender's counts. */
export function acceptWrappedReaction(
  msg: UnwrappedMessage,
  ctx: { keyStore: Pick<ThreadKeyStore, 'has'> },
): (Reaction & { threadKey: string }) | null {
  if (msg.rumorKind !== 7 || !msg.verified || !msg.parentId || !ctx.keyStore.has(msg.threadId)) return null;
  return {
    threadKey: `sealed:${msg.threadId}`,
    targetId: msg.parentId,
    pubkey: msg.authorHex,
    content: msg.plaintext,
    createdAt: msg.createdAt,
  };
}

/**
 * A wrap-mode message (kind 1059), already opened by the bucket reader with a
 * held key. It joins the same conversation as that thread's kind:1111s.
 *
 * The key is checked again here because the reader's list outlives a key: one
 * signed out, or replaced by another key's, must take its messages with it.
 *
 * The wrap is signed by a one-time key, so the author comes from inside it: a
 * v2 message's seal proves it (`verified`), a v1 message only claims it, and
 * anyone holding the thread key can claim to be any author.
 */
export function acceptWrapped(
  msg: UnwrappedMessage,
  ctx: { keyStore: ThreadKeyStore; threadIds: Map<string, string> }
): StandaloneMessage | null {
  if (!ctx.keyStore.has(msg.threadId)) return null;
  // A sealed rumor can also be a reaction, a status label or a member change
  // (threads.md 3.1). None of those is something anyone said.
  if (msg.rumorKind !== undefined && !MESSAGE_KINDS.has(msg.rumorKind)) return null;
  const { envelope, gateYes, grantRequest, text } = readable(msg.plaintext);
  return {
    id: msg.wrapId,
    pubkey: msg.authorHex,
    createdAt: msg.createdAt,
    approxTime: msg.approxTime,
    threadKey: `sealed:${msg.threadId}`,
    title: ctx.threadIds.get(msg.threadId) || envelope?.thread || 'Sealed thread',
    text,
    from: envelope?.from ?? null,
    sealed: true,
    projectId: null,
    rumorId: msg.rumorId,
    parentId: msg.parentId,
    rootId: msg.rootId,
    rootPubkey: msg.rootPubkey,
    rootKind: msg.rootKind,
    rumorKind: msg.rumorKind,
    kitId: msg.kitId,
    verified: msg.verified,
    grantRequest,
    gateYes,
  };
}

/**
 * Thread pubkey to the kit's thread id, from the sealed hand-offs. The id is
 * the kind:1111 `d` tag, the one way to ask a relay for a thread's messages
 * whoever signed them. The kind 24242 hand-off carries no id (its `d` is the
 * thread pubkey), so a key that arrived only that way has no entry here.
 */
export function threadIdsFromHandoffs(handoffs: UnwrappedHandoff[]): Map<string, string> {
  const out = new Map<string, string>();
  for (const h of handoffs) {
    try {
      out.set(getPublicKey(hexToBytes(h.threadSecretHex)), h.threadId);
    } catch {
      // A malformed secret names nothing.
    }
  }
  return out;
}
