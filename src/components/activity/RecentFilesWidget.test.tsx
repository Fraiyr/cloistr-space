import { describe, it, expect, vi, beforeEach } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import type { FileMetadata } from '@/types/activity';

const signer = { id: 'me' };
const relay = {};
const files = vi.hoisted(() => ({ items: [] as unknown[], notice: null as string | null }));
const refresh = vi.fn();
const drive = { setSigner: vi.fn(), deleteFile: vi.fn(async () => {}) };
const retractEvent = vi.fn(async () => ({}));
vi.mock('@/services/activity', () => ({
  useRecentFiles: () => ({ ...files, isLoading: false, error: null, refresh }),
  useCalendar: () => ({ items: [] }),
  useMentions: () => ({ items: [] }),
}));
vi.mock('@/services/activity/useTaskCards', () => ({ useTaskCards: () => ({ items: [] }) }));
vi.mock('@/services/nostr', () => ({ useNdk: () => ({}), useHeadlessAdapters: () => ({ signer, relay }) }));
vi.mock('@/services/profile', () => ({ useAuthorProfiles: () => new Map() }));
vi.mock('@/services/cloistr', () => ({ getDrive: () => drive, useFileUpload: () => ({}) }));
vi.mock('@/services/social/noteService', () => ({ retractEvent }));
vi.mock('@/components/contacts', () => ({ ImportContactsCard: () => null, RecoverContactsCard: () => null, ConflictResolutionPanel: () => null }));
vi.mock('@/config/environment', () => ({ config: { driveApiUrl: 'https://stash.example', tasksUrl: '' } }));

const { RecentFilesWidget } = await import('./ActivityDashboard');
const file = (over: Partial<FileMetadata> = {}): FileMetadata => ({
  id: 'ev1', pubkey: 'p', name: `${'very-long-name-'.repeat(8)}.txt`, url: 'https://files.example/x', mimeType: 'text/plain', hash: 'h1', createdAt: 1, ...over,
});
const show = (...items: FileMetadata[]) => {
  files.items = items;
  render(<MemoryRouter><RecentFilesWidget /></MemoryRouter>);
};
const menu = () => fireEvent.click(screen.getByRole('button', { name: 'File actions' }));

beforeEach(() => {
  vi.clearAllMocks();
  files.notice = null;
  vi.stubGlobal('confirm', () => true);
});

describe('a file on the home page', () => {
  it('lets a long name shrink and never its menu, so the button stays on a phone’s screen', () => {
    show(file());
    // jsdom has no layout; what the row needs is every step down to the name able to shrink.
    const name = screen.getByText(/very-long-name/);
    expect(name).toHaveClass('truncate');
    expect(name).toHaveAttribute('title', file().name);
    expect(name.parentElement).toHaveClass('min-w-0');
    expect(name.parentElement!.parentElement).toHaveClass('min-w-0');
    expect(screen.getByRole('button', { name: 'File actions' }).parentElement).toHaveClass('shrink-0');
  });

  it('kept in Stash is opened and deleted there', () => {
    show(file({ inStash: true, url: 'https://stash.example' }));
    menu();
    expect(screen.getByRole('button', { name: 'Open in Stash' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Delete' })).toBeNull();
  });

  it('that Space announced is deleted as the signed-in person, announcement and all', async () => {
    show(file());
    menu();
    fireEvent.click(screen.getByRole('button', { name: 'Delete' }));
    await waitFor(() => expect(screen.queryByText(/very-long-name/)).toBeNull());
    expect(drive.setSigner).toHaveBeenCalledWith(signer);
    expect(drive.deleteFile).toHaveBeenCalledWith('h1');
    await waitFor(() => expect(retractEvent).toHaveBeenCalledWith(signer, relay, 'ev1'));
  });

  it('comes with what is missing from the list, and a way to try again', () => {
    files.notice = 'Could not list your Stash files: no answer.';
    show(file());
    expect(screen.getByRole('status')).toHaveTextContent('Could not list your Stash files');
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(refresh).toHaveBeenCalled();
  });
});
