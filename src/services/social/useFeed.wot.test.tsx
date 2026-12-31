/**
 * @fileoverview The WoT tab asks for more people than Following, pages without
 * skipping posts, and does not inherit another tab's posts.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { act, renderHook } from '@testing-library/react';

const pk = (n: number) => n.toString(16).padStart(64, '0');
const FOLLOW = pk(3);
const wotSet = vi.hoisted(() => ({ authors: [] as string[], status: 'ready' }));
const subs: { filters: { authors?: string[]; until?: number; limit?: number }[]; opts: { relaySet?: unknown }; h: { onEvent: (e: unknown) => void; onEose: () => void } }[] = [];
const contacts = new Map([[FOLLOW, { pubkey: FOLLOW, isFollowing: true }]]);
const relayStatuses = new Map();
const service = { getRelaySetFor: (urls: string[]) => ({ urls }) };
const refresh = () => {};
const mutuals = new Map();

vi.mock('@/services/nostr', async (original) => ({
  ...(await original<object>()),
  useNdk: () => ({ subscribe, isConnected: true, relayStatuses, service }),
  subscribeStream: (_s: unknown, filters: never, h: never, opts: never) => {
    subs.push({ filters, h, opts });
    return { stop: vi.fn() };
  },
}));
const subscribe = vi.fn();
vi.mock('@/stores/authStore', () => ({ useAuthStore: () => ({ pubkey: pk(1) }) }));
vi.mock('@/stores/contactsStore', () => ({ useContactsStore: () => ({ contacts }) }));
vi.mock('./useFeedModePref', () => ({ useFeedModePref: () => ({ mode: 'wot', choose: () => {} }) }));
vi.mock('./useWotAuthors', () => ({ useWotAuthors: () => ({ ...wotSet, mutuals, refresh, toppedUp: false, usedFallback: false }) }));
vi.mock('./feedSnapshot', async (original) => ({ ...(await original<object>()), loadSnapshot: () => [], saveSnapshot: () => {} }));

const { useFeed } = await import('./useFeed');

const note = (author: string, at: number) => ({
  id: `${author.slice(-6)}-${at}`, kind: 1, pubkey: author, content: 'hi', created_at: at, tags: [],
});
/** Feed subscriptions only; the engagement one has #e. */
const feedSubs = () => subs.filter((s) => !('#e' in s.filters[0]));

beforeEach(() => {
  subs.length = 0;
  wotSet.authors = [FOLLOW, ...Array.from({ length: 649 }, (_, n) => pk(100 + n))];
  wotSet.status = 'ready';
});

describe('the WoT tab', () => {
  it('asks for everyone in the set, at most 100 per filter and 5 filters per request', () => {
    renderHook(() => useFeed());
    expect(feedSubs().map((s) => s.filters.map((f) => f.authors!.length))).toEqual([[100, 100, 100, 100, 100], [100, 51]]);
    // The reader first: a post just sent must show, also in a full thousand.
    expect(feedSubs().flatMap((s) => s.filters.flatMap((f) => f.authors!))).toEqual([pk(1), ...wotSet.authors]);
    expect(feedSubs()[0].opts.relaySet).toBeTruthy();
  });

  it('is loading until every request has finished', () => {
    const { result } = renderHook(() => useFeed());
    act(() => feedSubs()[0].h.onEose());
    expect(result.current.isLoading).toBe(true);
    act(() => feedSubs()[1].h.onEose());
    expect(result.current.isLoading).toBe(false);
  });

  it('pages from the newest edge of a full chunk, so a busy chunk loses nothing', () => {
    wotSet.authors = Array.from({ length: 199 }, (_, n) => pk(100 + n)); // and the reader
    const { result } = renderHook(() => useFeed({ pageSize: 2 }));
    const [first] = feedSubs();
    expect(first.filters.map((f) => f.limit)).toEqual([2, 2]);
    act(() => {
      first.h.onEvent(note(pk(100), 900)); // full chunk, down to 800
      first.h.onEvent(note(pk(101), 800));
      first.h.onEvent(note(pk(250), 100)); // quiet chunk, far older
      first.h.onEose();
    });
    subs.length = 0;
    act(() => result.current.loadMore());
    expect(feedSubs()[0].filters[0].until).toBe(800);
  });

  it('asks nobody, and stays loading, until it knows whose feed this is', () => {
    wotSet.authors = [];
    wotSet.status = 'loading';
    const { result } = renderHook(() => useFeed());
    expect(feedSubs()).toHaveLength(0);
    expect(result.current.isLoading).toBe(true);
  });

  it('shows everyone rather than nothing with no follows and no starter list', () => {
    wotSet.authors = [];
    renderHook(() => useFeed());
    expect(feedSubs()[0].filters).toHaveLength(1);
    expect(feedSubs()[0].filters[0].authors).toBeUndefined();
  });

  it("does not keep another tab's posts on screen", () => {
    const { result, rerender } = renderHook(({ mode }: { mode: 'global' | 'wot' }) => useFeed({ mode }), {
      initialProps: { mode: 'global' },
    });
    act(() => feedSubs()[0].h.onEvent(note(pk(9), 500)));
    expect(result.current.notes).toHaveLength(1);
    rerender({ mode: 'wot' });
    expect(result.current.notes).toHaveLength(0);
  });
});
