import { act, renderHook } from '@testing-library/react';
import { finalizeEvent, generateSecretKey, getPublicKey } from 'nostr-tools';
import { beforeEach, expect, it, vi } from 'vitest';

const on: { event: (e: unknown) => void }[] = [];
const authors = vi.hoisted(() => ({ now: { authorsKey: '', isLoading: true, unknown: false, unverifiable: false }, asked: [] as string[] }));
vi.mock('@/services/nostr', () => ({
  useNdk: () => ({ subscribe, isConnected: true }),
  subscribeStream: (_s: unknown, _f: unknown, h: { onEvent: (e: unknown) => void }) => {
    on.push({ event: h.onEvent });
    return { stop: () => {} };
  },
}));
vi.mock('@/services/groups/useProjectAuthors', () => ({
  useProjectAuthors: (id: string) => {
    authors.asked.push(id);
    return authors.now;
  },
}));
const subscribe = vi.fn();
const { usePublicThread } = await import('./usePublicThread');

const [memberSk, strangerSk] = [generateSecretKey(), generateSecretKey()];
const PROJECT = 'devs-1';
const root = (h?: string) =>
  finalizeEvent({ kind: 11, content: 'plan', created_at: 10, tags: [['subject', 'Plan'], ...(h ? [['h', h]] : [])] }, memberSk);
const reply = (r: { id: string; pubkey: string }, sk: Uint8Array, text: string) =>
  finalizeEvent({ kind: 1111, content: text, created_at: 20, tags: [['E', r.id], ['K', '11'], ['P', r.pubkey], ['e', r.id], ['k', '11'], ['p', r.pubkey], ['h', PROJECT]] }, sk);

beforeEach(() => {
  on.length = 0;
  authors.asked.length = 0;
  authors.now = { authorsKey: getPublicKey(memberSk), isLoading: false, unknown: false, unverifiable: false };
});
function open(r: ReturnType<typeof root>, ...more: unknown[]) {
  const hook = renderHook(() => usePublicThread(r.id));
  act(() => [r, ...more].forEach((e) => on[0].event(e)));
  return hook.result;
}

it('by its link too, what somebody outside the project posted is folded and marked', () => {
  const r = root(PROJECT);
  const spam = reply(r, strangerSk, 'free coins');
  const result = open(r, reply(r, memberSk, 'good'), spam);
  expect(authors.asked).toContain(PROJECT);
  expect(result.current.members).toBe('known');
  expect(result.current.item?.thread.replies.map((x) => x.content)).toEqual(['good']);
  expect(result.current.item?.foldedReplies).toBe(1);
  expect([...result.current.item!.outsiders]).toEqual([spam.id]);
});

it('marks nobody when the members are not known, and says so', () => {
  authors.now = { authorsKey: '', isLoading: false, unknown: true, unverifiable: false };
  const r = root(PROJECT);
  const result = open(r, reply(r, strangerSk, 'hello'));
  expect(result.current.members).toBe('unknown');
  expect(result.current.item?.thread.replies).toHaveLength(1);
  expect(result.current.item?.outsiders.size).toBe(0);
});

it('a thread in no project has no members to speak of', () => {
  const result = open(root());
  expect(result.current.members).toBe('none');
  expect(authors.asked.every((x) => x === '')).toBe(true);
});
