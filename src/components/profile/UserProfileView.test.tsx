/**
 * @fileoverview Someone else's profile: banner, website, counts with their
 * people, and working actions on each post (social-spec PR2, PR4).
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { profilePath } from '@/services/nostr';

const pk = (n: number) => n.toString(16).padStart(64, '0');
const ME = pk(1);
const THEM = pk(2);
const NOTE = pk(99);
type H = { onEvent: (e: unknown) => void; onEose?: () => void };
const subs: { filters: Record<string, unknown>[]; h: H }[] = [];
const react = vi.fn();
const undo = vi.fn();
const subscribe = vi.fn();

vi.mock('@/services/nostr', async (original) => ({
  ...(await original<object>()),
  useNdk: () => ({ subscribe, isConnected: true, relayStatuses: new Map() }),
  subscribeStream: (_s: unknown, filters: never, h: H) => {
    subs.push({ filters, h });
    return { stop: vi.fn() };
  },
}));
vi.mock('@/stores/authStore', () => ({ useAuthStore: () => ({ pubkey: ME }) }));
vi.mock('@/services/social', () => ({
  useNoteActions: () => ({ react, repost: vi.fn(), undo, canAct: true, blockedReason: null }),
  ACTION_BLOCKED_MESSAGE: {},
}));
vi.mock('@/services/profile/useAuthorProfiles', () => ({
  useAuthorProfiles: () =>
    new Map([
      [THEM, { name: 'Robin', banner: 'https://img.test/b.png', website: 'https://robin.test/' }],
      [pk(5), { name: 'Sam' }],
    ]),
}));
const notes = [{
  id: NOTE, pubkey: THEM, content: 'hello', createdAt: 1, mentions: [], hashtags: [], media: [],
  engagement: { reactions: 0, replies: 0, reposts: 0, zapAmount: 0, zapCount: 0 }, userReacted: false, userReposted: false, userZapped: false,
}];
vi.mock('@/services/profile/useAuthorNotes', () => ({ useAuthorNotes: () => ({ notes, isLoading: false }) }));
vi.mock('@/services/profile/useNip05', () => ({ useNip05: () => null }));
vi.mock('@/services/profile/useFollow', () => ({
  useFollow: () => ({ isFollowing: false, isBusy: false, blockedReason: null, error: null, toggle: vi.fn(), dismissError: vi.fn() }),
  FOLLOW_BLOCKED_MESSAGE: {},
}));
vi.mock('@/components/social/ZapButton', () => ({ ZapButton: () => null }));

const { UserProfileView } = await import('./UserProfileView');
const { FOLLOWERS_LIMIT } = await import('@/services/profile/useFollowLists');

function open() {
  const path = profilePath(THEM);
  return render(
    <MemoryRouter initialEntries={[path]}>
      <Routes>
        <Route path={path.replace(/[^/]+$/, ':id')} element={<UserProfileView />} />
      </Routes>
    </MemoryRouter>,
  );
}
const subFor = (test: (f: Record<string, unknown>) => boolean) => subs.find((s) => s.filters.some(test))!.h;
const ev = (over: object) => ({ id: Math.random().toString(36), kind: 1, pubkey: pk(7), created_at: 5, tags: [], content: '', ...over });

beforeEach(() => {
  subs.length = 0;
  react.mockReset().mockResolvedValue({ eventId: 'mine' });
  undo.mockReset().mockResolvedValue(undefined);
});

describe('a person’s profile', () => {
  it('shows the banner and website', () => {
    const { container } = open();
    expect(container.querySelector('img[src="https://img.test/b.png"]')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'robin.test/' })).toHaveAttribute('href', 'https://robin.test/');
  });

  it('counts replies, reposts and reactions on each post from one query', () => {
    open();
    const engagement = subs.filter((s) => s.filters.some((f) => '#e' in f));
    expect(engagement).toHaveLength(1);
    act(() => {
      engagement[0].h.onEvent(ev({ kind: 7, tags: [['e', NOTE]] }));
      engagement[0].h.onEvent(ev({ kind: 7, tags: [['e', NOTE]], pubkey: pk(8) }));
      engagement[0].h.onEvent(ev({ kind: 1, tags: [['e', pk(50), '', 'root'], ['e', NOTE, '', 'reply']] }));
      engagement[0].h.onEvent(ev({ kind: 1, tags: [['e', NOTE, '', 'mention']] }));
    });
    expect(screen.getByRole('button', { name: 'React to this post (2)' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Reply to this post (1 reply)' })).toBeInTheDocument();
  });

  it('reacts to a post, and undoes a reaction made earlier elsewhere', async () => {
    open();
    act(() => subFor((f) => '#e' in f).onEvent(ev({ id: 'earlier', kind: 7, pubkey: ME, tags: [['e', NOTE]] })));
    fireEvent.click(screen.getByRole('button', { name: /React to this post/ }));
    await waitFor(() => expect(undo).toHaveBeenCalledWith('earlier'));
    fireEvent.click(screen.getByRole('button', { name: /React to this post/ }));
    await waitFor(() => expect(react).toHaveBeenCalledWith(NOTE, THEM, undefined, undefined));
  });

  it('counts who they follow from the newest list, and opens the people', () => {
    open();
    const own = subFor((f) => (f.authors as string[] | undefined)?.[0] === THEM);
    act(() => {
      own.onEvent(ev({ kind: 3, pubkey: THEM, created_at: 20, tags: [['p', pk(5)], ['p', pk(5)], ['p', 'junk']] }));
      own.onEvent(ev({ kind: 3, pubkey: THEM, created_at: 10, tags: [['p', pk(5)], ['p', pk(6)]] }));
    });
    fireEvent.click(screen.getByRole('button', { name: '1 following' }));
    expect(screen.getByRole('link', { name: 'Sam' })).toBeInTheDocument();
  });

  it('counts each follower once, drops one who unfollowed, and says when there may be more', () => {
    open();
    const fans = subFor((f) => '#p' in f && f.limit === FOLLOWERS_LIMIT);
    act(() => {
      fans.onEvent(ev({ kind: 3, pubkey: pk(5), created_at: 1, tags: [['p', THEM]] }));
      fans.onEvent(ev({ kind: 3, pubkey: pk(5), created_at: 2, tags: [['p', THEM]] }));
      fans.onEvent(ev({ kind: 3, pubkey: pk(6), created_at: 1, tags: [['p', THEM]] }));
      fans.onEvent(ev({ kind: 3, pubkey: pk(6), created_at: 2, tags: [] }));
    });
    expect(screen.getByRole('button', { name: '1 follower found' })).toBeInTheDocument();
    act(() => {
      for (let i = 0; i < FOLLOWERS_LIMIT; i++) fans.onEvent(ev({ kind: 3, pubkey: pk(1000 + i), tags: [['p', THEM]] }));
    });
    expect(screen.getByRole('button', { name: /^501\+ followers found$/ })).toBeInTheDocument();
  });
});
