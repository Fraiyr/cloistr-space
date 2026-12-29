/**
 * @fileoverview R7/R13: QuoteCard's three states -- loading, not found,
 * loaded -- with plain-text content, not a recursive NoteContent render.
 */

import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, cleanup } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

const useQuotedNote = vi.fn();
vi.mock('@/services/social/useQuotedNote', () => ({ useQuotedNote: (...args: unknown[]) => useQuotedNote(...args) }));
vi.mock('@/services/profile/useAuthorProfiles', () => ({ useAuthorProfiles: () => new Map() }));

const { QuoteCard } = await import('./QuoteCard');

afterEach(cleanup);

function renderCard(noteId = 'e'.repeat(64)) {
  return render(
    <MemoryRouter>
      <QuoteCard noteId={noteId} />
    </MemoryRouter>
  );
}

describe('QuoteCard', () => {
  it('shows a plain-words loading state, never a bare spinner', () => {
    useQuotedNote.mockReturnValue({ note: null, isLoading: true, notFound: false });
    renderCard();

    expect(screen.getByText('Loading post…')).toBeTruthy();
  });

  it('shows "not found" only once the query settled -- not merely because note is null', () => {
    useQuotedNote.mockReturnValue({ note: null, isLoading: false, notFound: true });
    renderCard();

    expect(screen.getByText('This post could not be found')).toBeTruthy();
  });

  it('says so when the quoted event is not an ordinary post', () => {
    useQuotedNote.mockReturnValue({ note: null, isLoading: false, notFound: false, unavailable: true });
    render(
      <MemoryRouter>
        <QuoteCard noteId={'e'.repeat(64)} />
      </MemoryRouter>
    );
    expect(screen.getByText("This isn't a post Space can preview")).toBeTruthy();
  });

  it('does not show "not found" while still loading, even though note is also null there', () => {
    useQuotedNote.mockReturnValue({ note: null, isLoading: true, notFound: false });
    renderCard();

    expect(screen.queryByText('This post could not be found')).toBeNull();
  });

  it('renders the author and a plain-text preview of the content when loaded', () => {
    useQuotedNote.mockReturnValue({
      note: { id: 'e'.repeat(64), pubkey: 'f'.repeat(64), content: 'hello from the quoted note', createdAt: 1 },
      isLoading: false,
      notFound: false,
    });
    renderCard();

    expect(screen.getByText('hello from the quoted note')).toBeTruthy();
  });

  it('truncates a long quoted post rather than rendering it in full', () => {
    const long = 'x'.repeat(300);
    useQuotedNote.mockReturnValue({
      note: { id: 'e'.repeat(64), pubkey: 'f'.repeat(64), content: long, createdAt: 1 },
      isLoading: false,
      notFound: false,
    });
    renderCard();

    const shown = screen.getByText(/x+…/).textContent ?? '';
    expect(shown.length).toBeLessThan(long.length);
  });

  it('never recursively renders NoteContent -- a link in the quoted content stays plain text', () => {
    useQuotedNote.mockReturnValue({
      note: { id: 'e'.repeat(64), pubkey: 'f'.repeat(64), content: 'see https://x.test/a', createdAt: 1 },
      isLoading: false,
      notFound: false,
    });
    renderCard();

    expect(screen.queryByRole('link', { name: /x\.test/ })).toBeNull();
    expect(screen.getByText('see https://x.test/a')).toBeTruthy();
  });
});
