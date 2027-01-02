/**
 * @fileoverview A feed of people the reader never chose to follow asks nothing
 * of any host but Cloistr's own: every address a page can fetch by itself is
 * checked, so a new kind of preview cannot slip past.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import type { Note } from '@/types/social';
import type { MirrorMap } from '@/services/cloistr/useMirrorSign';

const ME = 'aa'.repeat(32);
const FRIEND = 'bb'.repeat(32);
const STRANGER = 'cc'.repeat(32);
const mirror = vi.hoisted(() => ({ map: new Map() as unknown, asked: [] as string[] }));
const sign = async (urls: string[]) => void mirror.asked.push(...urls);
vi.mock('@/services/cloistr/useMirrorSign', () => ({ useMirrorSign: () => ({ sign, mirrorMap: mirror.map, isSigning: false }) }));
vi.mock('@/services/nostr', async (original) => ({ ...(await original<object>()), useNdk: () => ({ relayStatuses: new Map() }) }));
vi.mock('@/services/profile/useAuthorProfiles', () => ({ useAuthorProfiles: () => new Map([[STRANGER, { name: 'Stranger', picture: 'https://avatars.evil.test/s.png' }]]) }));
vi.mock('@/services/social/useQuotedNote', () => ({
  useQuotedNote: () => ({ note: { id: 'd'.repeat(64), pubkey: STRANGER, content: 'quoted https://pics.evil.test/q.png' }, isLoading: false, notFound: false }),
}));
vi.mock('./RepostMenu', () => ({ RepostMenu: () => null }));
vi.mock('./ZapButton', () => ({ ZapButton: () => null }));
vi.mock('./ShareMenu', () => ({ ShareMenu: () => null, ownRelayHints: () => [] }));

const { NoteCard } = await import('./SocialFeed');
const { useAuthStore } = await import('@/stores/authStore');
const { useContactsStore } = await import('@/stores/contactsStore');
const { useStrangerMediaPref } = await import('@/services/social/strangerMedia');

const CONTENT = [
  'look https://pics.evil.test/a.png https://vids.evil.test/b.mp4',
  'https://www.youtube.com/watch?v=dQw4w9WgXcQ https://news.evil.test/story',
  `nostr:note1${'q'.repeat(58)}`,
].join(' ');
const post = (pubkey: string, repostBy?: string): Note => ({
  id: 'e'.repeat(64), pubkey, content: CONTENT, createdAt: 1, mentions: [], hashtags: [], media: [],
  engagement: { reactions: 0, replies: 0, reposts: 0, zapAmount: 0, zapCount: 0 },
  userReacted: false, userReposted: false, userZapped: false,
  ...(repostBy ? { repostBy: { pubkey: repostBy, boostedAt: 2 } } : {}),
});
const noop = () => {};
const face = (who: string) => ({ name: who, picture: `https://avatars.evil.test/${who}.png` });
const show = (note: Note) =>
  render(
    <MemoryRouter>
      <NoteCard
        note={note} profile={face('author') as never} reposterProfile={face('reposter') as never} canAct onReact={noop} onPickReaction={noop} onDelete={noop}
        viewerPubkey={ME} emoji={[]} emojiLoading={false} mirrorMap={new Map()} isMirroring={false} onRepost={noop} onManageEmoji={noop}
      />
    </MemoryRouter>,
  );
/** Hosts the page asks without a tap: anything with an address that loads itself. */
const asked = () =>
  [...document.querySelectorAll('*')].flatMap((e) =>
    [...['src', 'srcset', 'poster', 'data'].map((a) => e.getAttribute(a)), e.tagName === 'LINK' ? e.getAttribute('href') : null, /url\(([^)]+)/.exec(e.getAttribute('style') ?? '')?.[1]]
      .filter((v): v is string => !!v)
      .map((v) => new URL(v, 'https://space.cloistr.xyz').host),
  );

beforeEach(() => {
  cleanup();
  mirror.map = new Map();
  mirror.asked = [];
  useStrangerMediaPref.getState().setAlways(false);
  useAuthStore.setState({ pubkey: ME });
  useContactsStore.setState({ contacts: new Map([[FRIEND, { pubkey: FRIEND, isFollowing: true }]]) as never });
});

describe('a post by someone the reader does not follow', () => {
  it.each([
    ['on its own', post(STRANGER)],
    ['reposted by another stranger', post(STRANGER, 'dd'.repeat(32))],
  ])('asks no outside host, %s', (_how, note) => {
    show(note);
    expect(asked()).toEqual([]);
    expect(screen.getByText('from pics.evil.test')).toBeInTheDocument();
    expect(screen.getByText('from vids.evil.test')).toBeInTheDocument();
    expect(screen.getAllByText('AU').length).toBeGreaterThan(0);
  });

  it('reposted by someone they follow, asks only for the face of the one they follow', () => {
    show(post(STRANGER, FRIEND));
    expect([...document.querySelectorAll('img')].map((i) => i.src)).toEqual(['https://avatars.evil.test/reposter.png']);
  });

  it('shows one picture or video when it is tapped, and only that one', () => {
    show(post(STRANGER));
    fireEvent.click(screen.getByRole('button', { name: /Show picture/ }));
    expect(asked()).toEqual(['pics.evil.test']);
    fireEvent.click(screen.getByRole('button', { name: /Show video/ }));
    expect(asked().sort()).toEqual(['pics.evil.test', 'vids.evil.test']);
  });

  it("shows their face only from Cloistr's own copy", () => {
    mirror.map = new Map([['https://avatars.evil.test/author.png', { state: 'ok', url: 'https://files.cloistr.xyz/media/mirror?u=x', expiresAt: 0 }]]) as MirrorMap;
    show(post(STRANGER));
    expect(mirror.asked).toContain('https://avatars.evil.test/author.png');
    expect(asked()).toEqual(['files.cloistr.xyz']);
  });

  it('loads by itself once they turn that on, on this device', () => {
    show(post(STRANGER));
    act(() => useStrangerMediaPref.getState().setAlways(true));
    expect(new Set(asked())).toEqual(new Set(['pics.evil.test', 'vids.evil.test', 'avatars.evil.test']));
    expect(localStorage.getItem('cloistr-space-load-stranger-media')).toBe('1');
  });
});

it.each([['someone they follow', FRIEND], ['themselves', ME]])('a post by %s loads as before', (_who, author) => {
  show(post(author));
  expect(asked()).toEqual(expect.arrayContaining(['pics.evil.test', 'vids.evil.test']));
  expect(screen.queryByRole('button', { name: /Show picture/ })).toBeNull();
});

it('while the contact list is still being read, nobody counts as followed', () => {
  useContactsStore.setState({ contacts: new Map() });
  show(post(FRIEND));
  expect(asked()).toEqual([]);
});
