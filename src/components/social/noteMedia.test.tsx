/**
 * @fileoverview Pictures in a post show once, everywhere a post is shown.
 *
 * The feed card rendered media twice: NoteContent drew every picture it found
 * in the text, and the card drew its own grid of the same files underneath.
 * Replies had the opposite fault: a reply that was only a picture rendered as
 * an empty card.
 */

import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, cleanup, fireEvent } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import type { Note } from '@/types/social';

vi.mock('@/services/nostr', async (original) => ({
  ...(await original<typeof import('@/services/nostr')>()),
  useNdk: () => ({ relayStatuses: new Map(), createEvent: () => null }),
}));
vi.mock('@/services/profile/useAuthorProfiles', () => ({ useAuthorProfiles: () => new Map() }));
vi.mock('./RepostMenu', () => ({ RepostMenu: () => null }));
vi.mock('./ZapButton', () => ({ ZapButton: () => null }));
vi.mock('./ShareMenu', () => ({ ShareMenu: () => null, ownRelayHints: () => [] }));

import { NoteCard } from './SocialFeed';
import { NoteContent } from './NoteContent';
import { useStrangerMediaPref } from '@/services/social/strangerMedia';

const IMG = 'https://cdn.test/cat.jpg';

function note(content: string, media: Note['media'] = []): Note {
  return {
    id: 'e'.repeat(64),
    pubkey: 'f'.repeat(64),
    content,
    createdAt: 1,
    mentions: [],
    hashtags: [],
    media,
    engagement: { reactions: 0, replies: 0, reposts: 0, zapAmount: 0, zapCount: 0 },
    userReacted: false,
    userReposted: false,
    userZapped: false,
  };
}

const noop = () => {};
function card(n: Note) {
  return render(
    <MemoryRouter>
      <NoteCard
        note={n}
        canAct
        onReact={noop}
        onPickReaction={noop}
        onDelete={noop}
        viewerPubkey={null}
        emoji={[]}
        emojiLoading={false}
        mirrorMap={new Map()}
        isMirroring={false}
        onRepost={noop}
        onManageEmoji={noop}
      />
    </MemoryRouter>
  );
}
// These are about drawing a picture once, not about whose load by themselves
// (strangerMedia.test.tsx).
useStrangerMediaPref.getState().setAlways(true);

const pictures = (root: HTMLElement, src: string) => root.querySelectorAll(`img[src="${src}"]`).length;

afterEach(cleanup);

describe('pictures in a post', () => {
  it('a feed card shows a picture once when the text and an imeta tag both name it', () => {
    const { container } = card(note(`my cat ${IMG}`, [{ url: IMG, mimeType: 'image/jpeg' }]));
    expect(pictures(container, IMG)).toBe(1);
  });

  it('a feed card shows a picture only the imeta tag names', () => {
    const { container } = card(note('my cat', [{ url: IMG, mimeType: 'image/jpeg' }]));
    expect(pictures(container, IMG)).toBe(1);
  });

  it('the same link twice in the text is one picture', () => {
    const { container } = card(note(`${IMG} and again ${IMG}`));
    expect(pictures(container, IMG)).toBe(1);
  });

  it('a compact view names a picture instead of rendering nothing', () => {
    render(
      <MemoryRouter>
        <NoteContent content={IMG} compact />
      </MemoryRouter>
    );
    expect(screen.getByRole('link', { name: '[picture]' }).getAttribute('href')).toBe(IMG);
  });

  it('a bare hash that is not a picture becomes a plain link', () => {
    const url = `https://files.test/${'a'.repeat(64)}`;
    const { container } = card(note(url));
    fireEvent.error(container.querySelector(`img[src="${url}"]`)!);

    expect(screen.queryByText(/could not be loaded/)).toBeNull();
    expect(container.querySelector(`a[href="${url}"]`)?.textContent).toContain('files.test/');
  });

  it('a .jpg that fails still says the picture could not be loaded', () => {
    const { container } = card(note(IMG));
    fireEvent.error(container.querySelector(`img[src="${IMG}"]`)!);
    expect(screen.getByText(/could not be loaded/)).toBeTruthy();
  });
});
