/**
 * @fileoverview Both places a file is uploaded from: a photo loses its
 * location unless the person chooses otherwise, and nothing else is touched.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { OTHER, SECRET, photoBytes } from '@/services/social/__fixtures__/photos';

const blossomUpload = vi.fn();
vi.mock('@/services/cloistr/blossom', () => ({ getBlossom: () => ({ upload: blossomUpload }) }));
vi.mock('@/services/cloistr', async () => ({ useFileUpload: (await import('@/services/cloistr/useFileUpload')).useFileUpload }));
vi.mock('@/services/nostr', () => ({ useNdk: () => ({ isConnected: false }), useHeadlessAdapters: () => ({ signer: {}, relay: {} }) }));
vi.mock('@/services/groups/useGroupFiles', () => ({ useGroupFiles: () => ({ files: [], outsiders: [], unverifiable: false, isLoading: false, error: null, refresh: () => {} }) }));
const toast = { success: vi.fn(), error: vi.fn() };
vi.mock('@/components/common/Toast', () => ({ useToast: () => toast }));

const { FileUploadModal } = await import('@/components/activity/FileUploadModal');
const { GroupFiles } = await import('@/components/projects/GroupFiles');

const photo = (base64: string) => new File([photoBytes(base64) as BlobPart], 'home.jpg', { type: 'image/jpeg' });
const heic = () => new File(['ftypheic'], 'home.heic', { type: 'image/heic' });
const sent = () => blossomUpload.mock.calls[0][1] as File;
const button = (name: RegExp) => screen.findByRole('button', { name });

beforeEach(() => {
  toast.success.mockClear();
  blossomUpload.mockReset().mockResolvedValue({ url: 'https://files/x', sha256: 'x', size: 1, mimeType: 'text/plain', uploaded: 0 });
});

describe.each([
  ['the upload window', () => render(<FileUploadModal isOpen onClose={() => {}} />), true],
  ["a project's Files tab", () => render(<GroupFiles groupId="g" />), false],
])('%s', (_where, open, always) => {
  const choose = (file: File) => {
    const { container } = open();
    fireEvent.change(container.querySelector('input[type=file]')!, { target: { files: [file] } });
  };

  it('says so and removes the location by default', async () => {
    const original = photo(SECRET.jpeg);
    choose(original);
    expect(await screen.findByText(/says where it was taken. Space will remove that/)).toBeInTheDocument();
    expect(blossomUpload).not.toHaveBeenCalled();
    fireEvent.click(await button(/^Upload( photo)?$/));
    await waitFor(() => expect(blossomUpload).toHaveBeenCalled());
    expect(await original.text()).toContain('SECRETPLACE');
    expect(await sent().text()).not.toContain('SECRETPLACE');
    expect(sent().name).toBe('home.jpg');
  });

  it('keeps the original when asked, and says what that means', async () => {
    const original = photo(SECRET.jpeg);
    choose(original);
    fireEvent.click(await screen.findByRole('checkbox', { name: /Keep original file/ }));
    expect(screen.getByText(/will be able to see that/)).toBeInTheDocument();
    fireEvent.click(await button(/^Upload( photo)?$/));
    await waitFor(() => expect(blossomUpload).toHaveBeenCalled());
    expect(sent()).toBe(original);
  });

  it('lets the person decide about a photo it cannot check', async () => {
    const original = heic();
    choose(original);
    expect(await screen.findByText(/could not check whether this photo/)).toBeInTheDocument();
    expect(blossomUpload).not.toHaveBeenCalled();
    fireEvent.click(await button(/^Upload anyway$/));
    await waitFor(() => expect(blossomUpload).toHaveBeenCalled());
    expect(sent()).toBe(original);
  });

  it.each([['a photo without a location', () => photo(OTHER.plainPhoto)], ['a document', () => new File(['x'], 'a.pdf', { type: 'application/pdf' })]])(
    'sends %s exactly as it is, with no question',
    async (_what, make) => {
      const original = make();
      choose(original);
      if (always) {
        await waitFor(() => expect(screen.getByRole('button', { name: /^Upload$/ })).toBeEnabled());
        fireEvent.click(await button(/^Upload$/));
      }
      await waitFor(() => expect(blossomUpload).toHaveBeenCalled());
      expect(sent()).toBe(original);
      expect(screen.queryByText(/where it was taken/)).toBeNull();
    },
  );
});

it('asks again for the next photo: keeping one original is not a setting', async () => {
  const { container } = render(<FileUploadModal isOpen onClose={() => {}} />);
  const input = container.querySelector('input[type=file]')!;
  fireEvent.change(input, { target: { files: [photo(SECRET.jpeg)] } });
  fireEvent.click(await screen.findByRole('checkbox'));
  fireEvent.change(input, { target: { files: [photo(SECRET.jpeg)] } });
  await waitFor(() => expect(screen.getByRole('checkbox')).not.toBeChecked());
});

it("says when a project's upload failed", async () => {
  blossomUpload.mockRejectedValue(new Error('refused'));
  const { container } = render(<GroupFiles groupId="g" />);
  fireEvent.change(container.querySelector('input[type=file]')!, { target: { files: [new File(['x'], 'a.pdf', { type: 'application/pdf' })] } });
  expect(await screen.findByText(/"a.pdf" was not uploaded/)).toBeInTheDocument();
});

it('a video is asked about in words of its own, and goes up as it is', async () => {
  const film = new File(['x'], 'party.mov', { type: 'video/quicktime' });
  const { container } = render(<GroupFiles groupId="g" />);
  fireEvent.change(container.querySelector('input[type=file]')!, { target: { files: [film] } });
  expect(await screen.findByText(/This video may say where it was filmed. Space cannot remove that yet./)).toBeInTheDocument();
  expect(blossomUpload).not.toHaveBeenCalled();
  fireEvent.click(await button(/^Upload anyway$/));
  await waitFor(() => expect(sent()).toBe(film));
});
