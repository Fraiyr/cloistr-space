/**
 * @fileoverview The order of replies under one parent (threads.md 5).
 *
 * "Best" weighs reactions by how much the VIEWER trusts each reactor, worked
 * out here and never sent anywhere. The weight is an ordering only: it is not
 * shown, stored or named to the user. Pure: no React, no NDK.
 */

export type SortMode = 'best' | 'newest' | 'oldest';

export interface Reaction {
  /** The message reacted to: an event id, or a rumor id in a private thread. */
  targetId: string;
  pubkey: string;
  /** NIP-25 content: '+', '-', '' (a like) or an emoji. */
  content: string;
  createdAt: number;
}

export type Trust = (pubkey: string) => number;

const FOLLOWED = 1;
const IN_WEB_OF_TRUST = 0.5;
const STRANGER = 0.1;
const DOWNVOTE = -0.25;

/** `webOfTrust` is who the viewer's follows follow; without it, follows only. */
export function trustFrom(follows: { has(pk: string): boolean }, webOfTrust?: { has(pk: string): boolean }): Trust {
  return (pk) => (follows.has(pk) ? FOLLOWED : webOfTrust?.has(pk) ? IN_WEB_OF_TRUST : STRANGER);
}

/** Each person counts once, by their newest reaction, and never on their own message. */
export function weight(reactions: Reaction[], trust: Trust, authorPubkey: string): number {
  const newest = new Map<string, Reaction>();
  for (const r of reactions) {
    if (r.pubkey === authorPubkey) continue;
    const held = newest.get(r.pubkey);
    if (!held || r.createdAt > held.createdAt) newest.set(r.pubkey, r);
  }
  let sum = 0;
  for (const r of newest.values()) sum += (r.content === '-' ? DOWNVOTE : 1) * trust(r.pubkey);
  return sum;
}

/** A sorted copy. Ties, and replies nobody reacted to, stay oldest first in "best". */
export function sortReplies<T extends { createdAt: number; pubkey: string }>(
  nodes: T[],
  mode: SortMode,
  reactionsOf: (node: T) => Reaction[],
  trust: Trust,
): T[] {
  if (mode === 'newest') return [...nodes].sort((a, b) => b.createdAt - a.createdAt);
  if (mode === 'oldest') return [...nodes].sort((a, b) => a.createdAt - b.createdAt);
  return nodes
    .map((node) => ({ node, w: weight(reactionsOf(node), trust, node.pubkey) }))
    .sort((a, b) => b.w - a.w || a.node.createdAt - b.node.createdAt)
    .map((x) => x.node);
}

/** Every reply under a node, at any depth. */
export function countDescendants(node: { replies: { replies: unknown[] }[] }): number {
  let n = 0;
  const stack = [...node.replies];
  for (let next = stack.pop(); next; next = stack.pop()) {
    n += 1;
    stack.push(...(next.replies as { replies: unknown[] }[]));
  }
  return n;
}
