/**
 * @fileoverview Someone else's profile: banner, website, counts with their
 * people, and working actions on each post (social-spec PR2, PR4).
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { Link, MemoryRouter, Route, Routes } from 'react-router-dom';
import { profilePath } from '@/services/nostr';

const pk = (n: number) => n.toString(16).padStart(64, '0');
const ME = vi.hoisted(() => '1'.padStart(64, '0'));
const THEM = pk(2);
const NOTE = pk(99);
type H = { onEvent: (e: unknown) => void; onEose?: () => void };
const subs: { filters: Record<string, unknown>[]; h: H; relaySet?: unknown }[] = [];
const relayStatuses = new Map([['a', { url: 'wss://a', status: 'connected' }], ['b', { url: 'wss://b', status: 'connected' }]]);
const service = { getRelaySetFor: (urls: string[]) => urls, getKnownRelaySet: () => 'known' };
const react = vi.fn();
const undo = vi.fn();
const subscribe = vi.fn();

vi.mock('@/services/nostr', async (original) => ({
  ...(await original<object>()),
  useNdk: () => ({ subscribe, isConnected: true, relayStatuses, service }),
  subscribeStream: (_s: unknown, filters: never, h: H, opts?: { relaySet?: unknown }) => {
    subs.push({ filters, h, relaySet: opts?.relaySet });
    return { stop: vi.fn() };
  },
}));
vi.mock('@/stores/authStore', () => {
  const state = { pubkey: ME };
  return { useAuthStore: Object.assign((pick?: (s: typeof state) => unknown) => (pick ? pick(state) : state), { getState: () => state }) };
});
const follow = (on: boolean) => useContactsStore.setState({ contacts: new Map(on ? [[THEM, { isFollowing: true }]] : []) as never });
vi.mock('@/services/social', () => ({
  useNoteActions: () => ({ react, repost: vi.fn(), undo, canAct: true, blockedReason: null }),
  ACTION_BLOCKED_MESSAGE: {},
}));
vi.mock('@/services/profile/useAuthorProfiles', () => ({
  useAuthorProfiles: () =>
    new Map([
      [THEM, { name: 'Robin', banner: 'https://img.test/b.png', website: 'https://robin.test/' }],
      [pk(5), { name: 'Sam', banner: 'https://img.test/b.png' }],
      [pk(6), { name: 'Kit', banner: 'https://', website: 'https://', picture: 'http://' }],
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
vi.mock('@/components/social/ZapButton', () => ({ ZapButton: ({ zapAmountSats }: { zapAmountSats: number }) => <span>zaps: {zapAmountSats}</span> }));

const { UserProfileView } = await import('./UserProfileView');
const { useContactsStore } = await import('@/stores/contactsStore');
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
  follow(false);
  subs.length = 0;
  react.mockReset().mockResolvedValue({ eventId: 'mine' });
  undo.mockReset().mockResolvedValue(undefined);
});

describe('a person’s profile', () => {
  it('shows the website, and contacts the banner’s server only when asked', () => {
    const { container } = open();
    expect(container.innerHTML).not.toContain('https://img.test/b.png');
    fireEvent.click(screen.getByRole('button', { name: 'Show banner from img.test' }));
    expect(container.querySelector('img[src="https://img.test/b.png"]')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'robin.test/' })).toHaveAttribute('href', 'https://robin.test/');
  });

  it('loads the banner of someone the reader follows by itself, as it does their pictures', () => {
    follow(true);
    const { container } = open();
    expect(container.querySelector('img[src="https://img.test/b.png"]')).toBeTruthy();
  });

  it.each([
    ['a stranger: only relays Space already uses, never theirs', false, ['known', 'known']],
    ['someone the reader follows: their own relays for their own list', true, [undefined, 'known']],
  ])('asks about follow lists for %s', (_who, follows, sets) => {
    follow(follows);
    open();
    const lists = subs.filter((s) => s.filters.some((f) => (f.kinds as number[])?.includes(3)));
    expect(lists.map((s) => s.relaySet)).toEqual(sets);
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

  it('asks every connected relay, not only ours, and counts zaps', () => {
    open();
    const s = subs.find((x) => x.filters.some((f) => '#e' in f))!;
    expect(s.relaySet).toEqual(['wss://a', 'wss://b']);
    expect(s.filters[0].kinds).toContain(9735);
    act(() => s.h.onEvent(ev({ kind: 9735, tags: [['e', NOTE], ['bolt11', 'lnbc210n1xyz']] })));
    expect(screen.getByText('zaps: 21')).toBeInTheDocument();
  });

  it('undone, liked again and tapped a third time before the relay answers: never undoes the old one twice, nor loses the new one', async () => {
    open();
    const engagement = subFor((f) => '#e' in f);
    act(() => {
      engagement.onEvent(ev({ id: 'old', kind: 7, pubkey: ME, tags: [['e', NOTE]] }));
      engagement.onEose?.();
    });
    const heart = () => fireEvent.click(screen.getByRole('button', { name: /React to this post|Undo|reaction/i }));
    let undone = () => {};
    undo.mockReturnValueOnce(new Promise<void>((r) => (undone = r)));
    heart(); // the old one goes, slowly
    await waitFor(() => expect(undo).toHaveBeenCalledWith('old'));
    let liked = (_: object) => {};
    react.mockReturnValueOnce(new Promise((r) => (liked = r)));
    heart(); // liked again
    await waitFor(() => expect(react).toHaveBeenCalledTimes(1));
    heart(); // and a third tap while the new one is on its way
    await act(async () => {});
    expect(undo).toHaveBeenCalledTimes(1);
    await act(async () => liked({ eventId: 'new' }));
    await act(async () => undone()); // the slow undo ends last
    heart();
    await waitFor(() => expect(undo).toHaveBeenCalledTimes(2));
    expect(undo).toHaveBeenLastCalledWith('new');
  });

  it('publishes nothing until it knows whether you already reacted', async () => {
    open();
    fireEvent.click(screen.getByRole('button', { name: /React to this post/ }));
    expect(react).not.toHaveBeenCalled();
    expect(screen.getByRole('alert').textContent).toMatch(/Still checking/);
    act(() => subFor((f) => '#e' in f).onEose?.());
    fireEvent.click(screen.getByRole('button', { name: /React to this post/ }));
    await waitFor(() => expect(react).toHaveBeenCalledTimes(1));
  });

  it('finds a reaction made earlier and undoes it, rather than adding a second', async () => {
    open();
    act(() => {
      subFor((f) => '#e' in f).onEvent(ev({ id: 'earlier', kind: 7, pubkey: ME, tags: [['e', NOTE]] }));
      subFor((f) => '#e' in f).onEose?.();
    });
    fireEvent.click(screen.getByRole('button', { name: /React to this post/ }));
    await waitFor(() => expect(undo).toHaveBeenCalledWith('earlier'));
    expect(react).not.toHaveBeenCalled();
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

  it('carries nothing of one person’s page over to the next', () => {
    render(
      <MemoryRouter initialEntries={[profilePath(THEM)]}>
        <Link to={profilePath(pk(5))}>next person</Link>
        <Routes>
          <Route path={profilePath(THEM).replace(/[^/]+$/, ':id')} element={<UserProfileView />} />
        </Routes>
      </MemoryRouter>,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Show banner from img.test' }));
    fireEvent.click(screen.getByText('next person'));
    expect(screen.getByRole('heading', { name: 'Sam' })).toBeInTheDocument();
    // Same picture, but it was agreed to for the other person's page.
    expect(screen.getByRole('button', { name: 'Show banner from img.test' })).toBeInTheDocument();
  });

  it('shows the profile when its addresses are not addresses', () => {
    const path = profilePath(pk(6));
    const { container } = render(
      <MemoryRouter initialEntries={[path]}>
        <Routes>
          <Route path={path.replace(/[^/]+$/, ':id')} element={<UserProfileView />} />
        </Routes>
      </MemoryRouter>,
    );
    expect(screen.getByRole('heading', { name: 'Kit' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Show banner/ })).toBeNull();
    expect(container.querySelector('header img')).toBeNull();
  });
});
