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

it('a video that says where it was recorded is asked about, and goes up only as it is', async () => {
  const t = (s: string) => [...s].map((c) => c.charCodeAt(0));
  const box = (type: string, data: number[]) => [0, 0, 0, data.length + 8, ...t(type), ...data];
  const film = new File([Uint8Array.from([...box('ftyp', t('isom')), ...box('moov', box('\xa9xyz', t('+48.8')))])], 'party.mp4', { type: 'video/mp4' });
  const { container } = render(<GroupFiles groupId="g" />);
  fireEvent.change(container.querySelector('input[type=file]')!, { target: { files: [film] } });
  expect(await screen.findByText(/This video says where it was recorded, and Space cannot remove that/)).toBeInTheDocument();
  expect(screen.queryByRole('checkbox')).toBeNull();
  expect(blossomUpload).not.toHaveBeenCalled();
  fireEvent.click(await button(/^Upload anyway$/));
  await waitFor(() => expect(sent()).toBe(film));
});

describe("several files in a project's Files tab", () => {
  const doc = (name: string) => new File(['x'], name, { type: 'text/plain' });
  const names = () => blossomUpload.mock.calls.map((c) => (c[1] as File).name);

  it('takes every one, in order, and asks about each photo that needs it', async () => {
    const { container } = render(<GroupFiles groupId="g" />);
    const input = container.querySelector('input[type=file]')!;
    fireEvent.change(input, { target: { files: [doc('1.txt'), photo(SECRET.jpeg), doc('3.txt')] } });
    fireEvent.change(input, { target: { files: [heic()] } }); // chosen while the first are being looked at
    expect(await screen.findByText('home.jpg')).toBeInTheDocument();
    expect(screen.getByText('2 more files after this one.')).toBeInTheDocument();
    expect(names()).toEqual(['1.txt']);
    fireEvent.click(await button(/^Upload photo$/));
    expect(await screen.findByText('home.heic')).toBeInTheDocument();
    expect(names()).toEqual(['1.txt', 'home.jpg', '3.txt']);
    fireEvent.click(await button(/^Cancel$/));
    await waitFor(() => expect(screen.queryByText('home.heic')).toBeNull());
    expect(names()).toHaveLength(3);
  });

  it('goes on after one that failed, and names it', async () => {
    blossomUpload.mockRejectedValueOnce(new Error('refused'));
    const { container } = render(<GroupFiles groupId="g" />);
    fireEvent.change(container.querySelector('input[type=file]')!, { target: { files: [doc('1.txt'), doc('2.txt')] } });
    expect(await screen.findByText(/"1.txt" was not uploaded/)).toBeInTheDocument();
    await waitFor(() => expect(names()).toEqual(['1.txt', '2.txt']));
  });
});

it('the upload window says that of several dropped files it took one', async () => {
  render(<FileUploadModal isOpen onClose={() => {}} />);
  const zone = screen.getByText(/Drop a file here/).closest('[role=button]')!;
  fireEvent.drop(zone, { dataTransfer: { files: [new File(['x'], 'a.txt', { type: 'text/plain' }), new File(['x'], 'b.txt'), new File(['x'], 'c.txt')] } });
  expect(await screen.findByText(/Only .a\.txt. was taken: one file at a time here. The other 2 were left out/)).toBeInTheDocument();
});
