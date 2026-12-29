/**
 * @fileoverview R6/R4/R5/R8/R9: the generic domain+path link card is the
 * deliberate fallback for an ordinary page (and for twitter.com/x.com,
 * which gets no special card) -- and must NOT also appear for a link that
 * now has its own card, or a post would show two cards for one URL.
 *
 * Also pins the pointer-events exception a feed card's overlay-link pattern
 * needs for the new click-to-load video card: without `[&_button]` in the
 * exception list, the button cannot be clicked at all.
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
vi.mock('@/services/social/useQuotedNote', () => ({
  useQuotedNote: () => ({ note: null, isLoading: true, notFound: false }),
}));

const { NoteCard } = await import('./SocialFeed');

function note(content: string): Note {
  return {
    id: 'e'.repeat(64),
    pubkey: 'f'.repeat(64),
    content,
    createdAt: 1,
    mentions: [],
    hashtags: [],
    media: [],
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

afterEach(cleanup);

describe('generic link card (R6 pin + no duplicate cards)', () => {
  it('still shows the generic domain+path card for an ordinary twitter.com/x.com link -- deliberate, not an oversight', () => {
    const url = 'https://x.com/someone/status/123';
    const { container } = card(note(`see ${url}`));

    const generic = container.querySelector(`a[href="${url}"]`);
    expect(generic).toBeTruthy();
    expect(generic?.textContent).toContain('x.com');
  });

  it('does not also show the generic card for a YouTube video-embed link', () => {
    const url = 'https://www.youtube.com/watch?v=dQw4w9WgXcQ';
    const { container } = card(note(url));

    // The video card itself (a button) is present, but there is no SECOND,
    // generic anchor card pointing at the same URL.
    expect(screen.getByRole('button', { name: /YouTube video/ })).toBeTruthy();
    expect(container.querySelector(`a[href="${url}"]`)).toBeNull();
  });

  it('does not also show the generic card for a Cloistr link', () => {
    const url = 'https://docs.cloistr.xyz/d/abc123';
    const { container } = card(note(url));

    const links = container.querySelectorAll(`a[href="${url}"]`);
    expect(links.length).toBe(1); // the CloistrLinkCard itself, not a second generic card
  });

  it('does not also show the generic card for an njump.me quote link', () => {
    const note1 = 'note1' + 'q'.repeat(58);
    const url = `https://njump.me/${note1}`;
    const { container } = card(note(url));

    expect(container.querySelector(`a[href="${url}"]`)).toBeNull();
  });
});

describe('pointer-events exceptions on the overlay-link card', () => {
  it('a button inside the content is clickable through the pointer-events-none wrapper', () => {
    const url = 'https://www.youtube.com/watch?v=dQw4w9WgXcQ';
    const { container } = card(note(url));

    const button = screen.getByRole('button', { name: /YouTube video/ });
    // Would be unreachable if the wrapper's pointer-events-none applied to it.
    fireEvent.click(button);
    expect(container.querySelector('iframe')).toBeTruthy();
  });
});
