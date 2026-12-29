import { describe, it, expect, vi } from 'vitest';
import { render, screen } from '@testing-library/react';

vi.mock('@/services/cloistr', () => ({
  getDrive: () => ({}),
  useDrive: () => ({
    files: [{ sha256: 'a1', name: 'plans.txt', size: 3, mimeType: 'text/plain', folderId: '', createdAt: 1 }],
    folders: [{ id: 'f1', name: 'Work', parentId: '', createdAt: 1 }],
    breadcrumbs: [], quota: null, isLoading: false, error: null, navigateTo: () => {}, createFolder: () => {}, refresh: () => {},
    deleteFile: vi.fn(), deleteFolder: vi.fn(),
  }),
}));
vi.mock('@/components/activity/FileUploadModal', () => ({ FileUploadModal: () => null }));
vi.mock('@/config/environment', () => ({ config: { driveApiUrl: 'https://stash.example' } }));
const { FileBrowser } = await import('./FileBrowser');

describe('a Stash file or folder in Space', () => {
  it('cannot be deleted here, and says where it can', () => {
    render(<FileBrowser showUpload={false} />);
    // Every button there is, by name: the old folder delete had none at all.
    expect(screen.getAllByRole('button').map((b) => b.title || b.textContent)).toEqual(['Refresh', 'New folder', 'Download']);
    expect(screen.getByRole('link', { name: 'Open plans.txt in Stash' })).toHaveAttribute('href', 'https://stash.example');
    expect(screen.getByText(/where it goes to the trash first/)).toBeInTheDocument();
  });
});
