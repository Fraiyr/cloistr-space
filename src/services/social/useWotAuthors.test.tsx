/**
 * @fileoverview The web-of-trust set stays with its account, starts from what
 * is known, and never remembers an outage as an answer.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act, renderHook, waitFor } from '@testing-library/react';

const pk = (n: number) => n.toString(16).padStart(64, '0');
const ALICE = pk(1);
const DAVE = pk(2);
const BOB = pk(3);

const state = vi.hoisted(() => ({
  pubkey: '' as string | null,
  contacts: new Map<string, { pubkey: string; isFollowing: boolean }>(),
  loadedFor: null as string | null,
  read: null as unknown as ReturnType<typeof import('vitest').vi.fn>,
}));
const saved = new Map<string, unknown>();
const relay = { read: (...a: unknown[]) => state.read(...a) };

vi.mock('@/services/nostr', () => ({ useHeadlessAdapters: () => ({ signer: null, relay }) }));
vi.mock('@/stores/authStore', () => ({ useAuthStore: () => ({ pubkey: state.pubkey }) }));
vi.mock('@/stores/contactsStore', () => ({
  useContactsStore: () => ({ contacts: state.contacts, loadedFor: state.loadedFor }),
}));
vi.mock('@/services/cache', () => ({
  loadWotSet: async (owner: string) => saved.get(owner) ?? null,
  saveWotSet: vi.fn(async (set: { pubkey: string }) => void saved.set(set.pubkey, set)),
}));
// The real list is a product decision and changes; these tests are not about it.
const seed = vi.hoisted(() => [] as string[]);
vi.mock('@/config/wotSeed', () => ({ WOT_SEED: seed }));
const { useWotAuthors, CONTACTS_WAIT_MS } = await import('./useWotAuthors');

const list = (author: string, names: string[]) => ({
  id: 'x', sig: 'x', content: '', kind: 3, pubkey: author, created_at: 1, tags: names.map((n) => ['p', n]),
});
const follow = (...who: string[]) => {
  state.contacts = new Map(who.map((p) => [p, { pubkey: p, isFollowing: true }]));
};
const EXTRAS = Array.from({ length: 40 }, (_, n) => pk(100 + n));

beforeEach(() => {
  saved.clear();
  seed.length = 0;
  state.pubkey = ALICE;
  state.loadedFor = ALICE;
  follow(BOB);
  state.read = vi.fn(async () => ({ events: [list(BOB, EXTRAS)], answeredBy: 1 }));
});
afterEach(() => vi.useRealTimers());

describe('useWotAuthors', () => {
  it('starts with the follows, then adds the people they follow', async () => {
    const { result } = renderHook(() => useWotAuthors(true));
    expect(result.current).toMatchObject({ authors: [BOB], status: 'loading' });
    await waitFor(() => expect(result.current.status).toBe('ready'));
    expect(result.current.authors).toEqual([BOB, ...EXTRAS]);
    expect(result.current.mutuals.get(EXTRAS[0])).toBe(1);
    expect(saved.has(ALICE)).toBe(true);
  });

  it('uses the saved set at once and does not ask again while it is fresh', async () => {
    saved.set(ALICE, {
      pubkey: ALICE, authors: [BOB, EXTRAS[0]], mutuals: [[EXTRAS[0], 1]], toppedUp: false, usedFallback: false, follows: [BOB], computedAt: Date.now(),
    });
    const { result } = renderHook(() => useWotAuthors(true));
    await waitFor(() => expect(result.current.authors).toEqual([BOB, EXTRAS[0]]));
    expect(state.read).not.toHaveBeenCalled();
  });

  it('says unreachable, keeps the follows, and saves nothing when no relay answers', async () => {
    state.read = vi.fn(async () => ({ events: [], answeredBy: 0 }));
    const { result } = renderHook(() => useWotAuthors(true));
    await waitFor(() => expect(result.current.status).toBe('unreachable'));
    expect(result.current.authors).toEqual([BOB]);
    expect(saved.size).toBe(0);

    state.read = vi.fn(async () => ({ events: [list(BOB, EXTRAS)], answeredBy: 1 }));
    act(() => result.current.refresh());
    await waitFor(() => expect(result.current.status).toBe('ready'));
  });

  it("never gives one account another's set, even when the answer arrives late", async () => {
    let answer!: (v: unknown) => void;
    state.read = vi.fn(() => new Promise((resolve) => (answer = resolve)));
    const { result, rerender } = renderHook(() => useWotAuthors(true));
    await waitFor(() => expect(state.read).toHaveBeenCalled());

    state.pubkey = DAVE;
    state.loadedFor = null;
    follow();
    rerender();
    await act(async () => answer({ events: [list(BOB, EXTRAS)], answeredBy: 1 }));

    expect(result.current).toMatchObject({ authors: [], status: 'loading' });
    expect(saved.size).toBe(0);
  });

  it('goes on without the follow list when it never loads, and does not save that guess', async () => {
    vi.useFakeTimers();
    state.loadedFor = null;
    follow();
    const { result } = renderHook(() => useWotAuthors(true));
    await act(() => vi.advanceTimersByTimeAsync(CONTACTS_WAIT_MS - 100));
    expect(result.current.status).toBe('loading');
    await act(() => vi.advanceTimersByTimeAsync(200));
    expect(result.current).toMatchObject({ status: 'ready', usedFallback: true, contacts: 'unread' });
    expect(saved.size).toBe(0);
  });

  it('does nothing while another tab is open', async () => {
    renderHook(() => useWotAuthors(false));
    await act(async () => {});
    expect(state.read).not.toHaveBeenCalled();
  });

  it('suggests the starter list to someone who follows nobody', async () => {
    seed.push(pk(900), pk(901));
    follow();
    const { result } = renderHook(() => useWotAuthors(true));
    await waitFor(() => expect(result.current.status).toBe('ready'));
    expect(result.current).toMatchObject({ authors: [pk(900), pk(901)], usedFallback: true });
    expect(state.read).not.toHaveBeenCalled();
  });

  const earlier = (over: object = {}) => ({
    pubkey: ALICE, authors: [BOB, EXTRAS[0]], mutuals: [[EXTRAS[0], 1]], toppedUp: false, usedFallback: false, follows: [BOB], computedAt: Date.now(), ...over,
  });
  const unanswered = () => new Promise(() => {});

  it('shows a new follow and drops an unfollowed one at once, then makes the set again', async () => {
    saved.set(ALICE, earlier());
    let answer!: (v: unknown) => void;
    state.read = vi.fn(() => new Promise((resolve) => (answer = resolve)));
    follow(DAVE);
    const { result } = renderHook(() => useWotAuthors(true));
    await waitFor(() => expect(result.current.authors).toEqual([DAVE, EXTRAS[0]]));
    await waitFor(() => expect(state.read).toHaveBeenCalled());
    await act(async () => answer({ events: [list(DAVE, EXTRAS.slice(5))], answeredBy: 1 }));
    await waitFor(() => expect(result.current.authors).toEqual([DAVE, ...EXTRAS.slice(5)]));
    expect(saved.get(ALICE)).toMatchObject({ follows: [DAVE] });
  });

  it('keeps a new follow in the feed when no relay answers, and the rest of the good set', async () => {
    saved.set(ALICE, earlier());
    state.read = vi.fn(async () => ({ events: [], answeredBy: 0 }));
    follow(BOB, DAVE);
    const { result } = renderHook(() => useWotAuthors(true));
    await waitFor(() => expect(state.read).toHaveBeenCalled());
    await act(async () => {});
    expect(result.current).toMatchObject({ authors: [BOB, DAVE, EXTRAS[0]], status: 'ready' });
    expect(saved.get(ALICE)).toMatchObject({ follows: [BOB] });
  });

  it('does not suggest someone who was unfollowed', async () => {
    follow(BOB);
    state.contacts.set(EXTRAS[0], { pubkey: EXTRAS[0], isFollowing: false });
    const { result } = renderHook(() => useWotAuthors(true));
    await waitFor(() => expect(result.current.status).toBe('ready'));
    expect(result.current.authors).toEqual([BOB, ...EXTRAS.slice(1)]);
  });

  it('Refresh makes a fresh set again, with the good one on screen meanwhile', async () => {
    saved.set(ALICE, earlier());
    const { result } = renderHook(() => useWotAuthors(true));
    await waitFor(() => expect(result.current.status).toBe('ready'));
    expect(state.read).not.toHaveBeenCalled();
    act(() => result.current.refresh());
    expect(result.current.authors).toEqual([BOB, EXTRAS[0]]);
    await waitFor(() => expect(result.current.authors).toEqual([BOB, ...EXTRAS]));
  });

  it('keeps the good set when the follow list cannot be read, and says which it is', async () => {
    vi.useFakeTimers();
    saved.set(ALICE, earlier({ computedAt: 1 }));
    state.loadedFor = null;
    follow();
    const { result, rerender } = renderHook(() => useWotAuthors(true));
    await act(() => vi.advanceTimersByTimeAsync(CONTACTS_WAIT_MS + 100));
    expect(result.current).toMatchObject({ authors: [BOB, EXTRAS[0]], contacts: 'unread', usedFallback: false });
    expect(saved.get(ALICE)).toMatchObject({ follows: [BOB] });
    // It arrives after all.
    state.loadedFor = ALICE;
    follow(BOB);
    rerender();
    await act(() => vi.advanceTimersByTimeAsync(10));
    expect(result.current).toMatchObject({ contacts: 'ready', authors: [BOB, ...EXTRAS] });
  });

  it('keeps the same list, so the feed is not reopened, when nobody was added or removed', async () => {
    state.read = vi.fn(unanswered);
    const { result, rerender } = renderHook(() => useWotAuthors(true));
    const before = result.current.authors;
    follow(BOB);
    rerender();
    expect(result.current.authors).toBe(before);
  });
});
