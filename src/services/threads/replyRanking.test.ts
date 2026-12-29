import { describe, it, expect } from 'vitest';
import { countDescendants, sortReplies, trustFrom, weight, type Reaction } from './replyRanking';
import { acceptWrapped, acceptWrappedReaction } from './standaloneThreads';
import type { UnwrappedMessage } from './giftWrap';
import { ThreadKeyStore } from './threadKeyStore';

const r = (pubkey: string, content = '+', createdAt = 1, targetId = 't'): Reaction => ({ pubkey, content, createdAt, targetId });
const trust = trustFrom(new Set(['friend']), new Set(['near']));

describe('weight (threads.md 5)', () => {
  it('counts a like or any emoji by trust, and a minus as a quarter against', () => {
    expect(weight([r('friend')], trust, 'author')).toBe(1);
    expect(weight([r('near', '🔥')], trust, 'author')).toBe(0.5);
    expect(weight([r('stranger', '')], trust, 'author')).toBe(0.1);
    expect(weight([r('friend', '-')], trust, 'author')).toBe(-0.25);
  });
  it('counts each person once, by their newest, and never the author', () => {
    expect(weight([r('friend', '+', 1), r('friend', '-', 2), r('friend', '+', 1)], trust, 'author')).toBe(-0.25);
    expect(weight([r('author')], trust, 'author')).toBe(0);
  });
  it('without a web-of-trust set, only follows stand out', () => {
    expect(weight([r('near')], trustFrom(new Set(['friend'])), 'author')).toBe(0.1);
  });
});

describe('sortReplies', () => {
  const nodes = [{ id: 'b', pubkey: 'x', createdAt: 2 }, { id: 'a', pubkey: 'x', createdAt: 1 }, { id: 'c', pubkey: 'x', createdAt: 3 }];
  const ids = (list: { id: string }[]) => list.map((n) => n.id).join('');
  const reactionsOf = (n: { id: string }) => (n.id === 'c' ? [r('friend')] : n.id === 'a' ? [r('friend', '-')] : []);

  it('orders by weight, then by time, and leaves its input alone', () => {
    expect(ids(sortReplies(nodes, 'best', reactionsOf, trust))).toBe('cba');
    expect(ids(sortReplies(nodes, 'best', () => [], trust))).toBe('abc');
    expect(ids(sortReplies(nodes, 'newest', reactionsOf, trust))).toBe('cba');
    expect(ids(nodes)).toBe('bac');
  });
});

it('counts replies at every depth', () => {
  const leaf = { replies: [] };
  expect(countDescendants({ replies: [{ replies: [leaf, leaf] }, leaf] })).toBe(4);
});

describe('sealed reactions', () => {
  const keyStore = new ThreadKeyStore();
  keyStore.set('t'.repeat(64), new Uint8Array(32).fill(1));
  const msg = (over: Partial<UnwrappedMessage>): UnwrappedMessage => ({
    plaintext: '+', authorHex: 'a'.repeat(64), threadId: 't'.repeat(64), wrapId: 'w', createdAt: 5, approxTime: false, verified: true, parentId: 'p'.repeat(64), ...over,
  });
  const ctx = { keyStore, threadIds: new Map<string, string>() };

  it('are never messages, nor are status labels or member changes', () => {
    for (const rumorKind of [7, 1985, 9000, 9001]) expect(acceptWrapped(msg({ rumorKind }), ctx)).toBeNull();
    for (const rumorKind of [undefined, 14, 11, 1111]) expect(acceptWrapped(msg({ rumorKind }), ctx)).not.toBeNull();
  });
  it('count only from a proven sender', () => {
    expect(acceptWrappedReaction(msg({ rumorKind: 7 }), ctx)).toMatchObject({ targetId: 'p'.repeat(64), content: '+' });
    expect(acceptWrappedReaction(msg({ rumorKind: 7, verified: false }), ctx)).toBeNull();
    expect(acceptWrappedReaction(msg({ rumorKind: 14 }), ctx)).toBeNull();
  });
});
