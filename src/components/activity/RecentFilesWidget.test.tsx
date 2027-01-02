import { describe, it, expect, vi, beforeEach } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import type { FileMetadata } from '@/types/activity';

const files = vi.hoisted(() => ({ items: [] as unknown[], notice: null as string | null }));
const refresh = vi.fn();
vi.mock('@/services/activity', () => ({
  useRecentFiles: () => ({ ...files, isLoading: false, error: null, refresh }),
  useCalendar: () => ({ items: [] }),
  useMentions: () => ({ items: [] }),
}));
vi.mock('@/services/activity/useTaskCards', () => ({ useTaskCards: () => ({ items: [] }) }));
vi.mock('@/services/nostr', () => ({ useNdk: () => ({}), useHeadlessAdapters: () => ({}) }));
vi.mock('@/services/profile', () => ({ useAuthorProfiles: () => new Map() }));
vi.mock('@/services/cloistr', () => ({ useFileUpload: () => ({}) }));
vi.mock('@/components/contacts', () => ({ ImportContactsCard: () => null, RecoverContactsCard: () => null, ConflictResolutionPanel: () => null }));
vi.mock('@/config/environment', () => ({ config: { driveApiUrl: 'https://stash.example', blossomApiUrl: 'https://files.example', tasksUrl: '' } }));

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

  it('has no part of its own beside Stash’s when nothing was shared from Space', () => {
    show();
    const frame = new URL((screen.getByTitle('Recent files in Stash') as HTMLIFrameElement).src);
    expect(frame.origin).toBe('https://stash.example');
    expect([frame.searchParams.get('view'), frame.searchParams.get('limit'), frame.searchParams.get('mode')]).toEqual(['recent', '5', 'browse']);
    expect(screen.queryByRole('region', { name: 'Shared from Space' })).toBeNull();
  });

  it('is offered to open and share, never to delete', () => {
    show(file());
    menu();
    expect(screen.getByRole('button', { name: 'Open' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Share' })).toBeInTheDocument();
    expect(screen.queryByText(/delete/i)).toBeNull();
  });

  it('comes with what is missing from the list, and a way to try again', () => {
    files.notice = 'Space could not check whether all of these files still exist.';
    show(file());
    expect(screen.getByRole('status')).toHaveTextContent('could not check');
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(refresh).toHaveBeenCalled();
  });
});
