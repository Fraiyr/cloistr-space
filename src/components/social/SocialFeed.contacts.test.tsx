/**
 * @fileoverview "You follow nobody" and "your list could not be read" are
 * different things, and each comes with what to do about it.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

const feed = vi.hoisted(() => ({ mode: 'following', followingCount: 0, wot: {} as Record<string, unknown> }));
const sync = vi.fn();
const nothing = vi.hoisted(() => () => {});
vi.mock('@/services/social/useFeed', () => ({
  useFeed: () => ({
    notes: [], isLoading: false, error: null, hasMore: false, loadMore: nothing, refresh: nothing, setMode: nothing,
    markReacted: nothing, removeNote: nothing, restoreNote: nothing, getOwnReactionId: nothing, getOwnRepostId: nothing, markReposted: nothing, ...feed,
  }),
}));
vi.mock('@/services/social', async () => ({
  useFeed: (await import('@/services/social/useFeed')).useFeed,
  useNoteActions: () => ({ react: nothing, repost: nothing, undo: nothing, canAct: true, blockedReason: null }),
  useCompose: () => ({ post: nothing, isPosting: false, error: null, canPost: true }),
}));
vi.mock('@/services/social/useNoteActions', () => ({ ACTION_BLOCKED_MESSAGE: {} }));
vi.mock('@/services/social/useEmojiSets', () => ({ useEmojiSets: () => ({ emoji: [], isLoading: false, refresh: nothing }) }));
vi.mock('@/services/cloistr/useMirrorSign', () => ({ useMirrorSign: () => ({ sign: nothing, mirrorMap: new Map(), isSigning: false }) }));
vi.mock('@/services/profile/useAuthorProfiles', () => ({ useAuthorProfiles: () => new Map() }));
vi.mock('@/services/crdt/useContactsSync', () => ({ useContactsSync: () => ({ sync, isSyncing: false }) }));
vi.mock('./FindPeople', () => ({ FindPeople: () => <section aria-label="Find people to follow" /> }));
vi.mock('./RelayAuthOffNotice', () => ({ RelayAuthOffNotice: () => null }));
vi.mock('./EmojiListEditor', () => ({ EmojiListEditor: () => null }));

vi.stubGlobal('IntersectionObserver', class { observe() {} disconnect() {} unobserve() {} });
const { SocialFeed } = await import('./SocialFeed');
const show = (mode: string, contacts: string, wot: object = {}) => {
  // Outside the web-of-trust tab that hook never starts, so it stays 'loading'.
  Object.assign(feed, { mode, wot: { authors: [], mutuals: new Map(), status: mode === 'wot' ? 'ready' : 'loading', toppedUp: false, usedFallback: true, contacts, ...wot } });
  render(<MemoryRouter><SocialFeed /></MemoryRouter>);
};
const panel = () => screen.queryByRole('region', { name: 'Find people to follow' });

beforeEach(() => sync.mockClear());

describe('a feed with no follows', () => {
  it.each(['following', 'wot'])('offers people to follow on the %s tab', (mode) => {
    show(mode, 'ready');
    expect(panel()).toBeInTheDocument();
  });

  it.each(['following', 'wot'])('never says they follow nobody on the %s tab when the list was not read', (mode) => {
    show(mode, 'unread');
    expect(panel()).toBeNull();
    expect(screen.getByText(/could not read your contact list/)).toBeInTheDocument();
    expect(document.body.textContent).not.toMatch(/follow anyone|No contacts yet|import them above/);
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(sync).toHaveBeenCalled();
  });

  it('says it is still reading while it is', () => {
    show('following', 'loading');
    expect(screen.getByText('Reading your contact list…')).toBeInTheDocument();
    expect(panel()).toBeNull();
  });
});
