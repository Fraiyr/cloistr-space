/**
 * @fileoverview Pictures in a post. The real form, hooks and photo check run;
 * only the file server, the relay and the signer are replaced.
 */
import { beforeEach, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { SECRET, photoBytes } from '@/services/social/__fixtures__/photos';

const world = vi.hoisted(() => ({ upload: vi.fn(), publish: vi.fn() }));
vi.mock('@/services/cloistr/blossom', () => ({ getBlossom: () => ({ upload: world.upload }) }));
vi.mock('@/services/social', async () => ({ useCompose: (await import('@/services/social/useCompose')).useCompose }));
vi.mock('@/services/nostr', () => ({
  useNdk: () => ({ publish: () => {}, isConnected: true }),
  useHeadlessAdapters: () => ({
    signer: { getPublicKey: async () => 'a'.repeat(64), signEvent: async (e: object) => ({ ...e, id: 'id', sig: 's' }) },
    relay: { publish: world.publish },
  }),
}));
vi.mock('@/stores/authStore', () => ({ useAuthStore: () => ({ pubkey: 'a'.repeat(64), isAuthenticated: true }) }));
const { PostComposer } = await import('./PostComposer');

const home = () => new File([photoBytes(SECRET.jpeg) as BlobPart], 'home.jpg', { type: 'image/jpeg' });
const png = (name: string) => new File([photoBytes(SECRET.png) as BlobPart], name, { type: 'image/png' });
const choose = (...files: File[]) => fireEvent.change(screen.getByLabelText('Pictures for this post'), { target: { files } });
const post = () => fireEvent.click(screen.getByRole('button', { name: 'Post' }));
const posted = vi.fn();

beforeEach(() => {
  URL.createObjectURL = () => 'blob:x';
  URL.revokeObjectURL = () => {};
  posted.mockClear();
  world.publish.mockReset().mockResolvedValue(1);
  world.upload.mockReset().mockImplementation(async (_s: unknown, f: File) => ({ url: `https://files.example/${f.name}`, sha256: f.name, size: 1, mimeType: f.type, uploaded: 0 }));
  render(<PostComposer onPosted={posted} />);
});

it('posts a picture without the place it was taken, and says so first', async () => {
  choose(home());
  expect(await screen.findByText(/says where it was taken. Space will remove that/)).toBeInTheDocument();
  expect(world.upload).not.toHaveBeenCalled();
  post(); // no words needed
  await waitFor(() => expect(posted).toHaveBeenCalled());
  expect(await (world.upload.mock.calls[0][1] as File).text()).not.toContain('SECRETPLACE');
  const event = world.publish.mock.calls[0][0];
  expect(event.content).toContain('https://files.example/home.jpg');
  expect(event.tags).toContainEqual(['imeta', 'url https://files.example/home.jpg', 'm image/jpeg']);
  expect(screen.queryByText('home.jpg')).toBeNull();
});

it('keeps the place only for the picture it was ticked for', async () => {
  choose(home(), png('other.png'));
  await screen.findByText('other.png');
  fireEvent.click(screen.getAllByRole('checkbox', { name: /Keep original/ })[0]);
  post();
  await waitFor(() => expect(world.upload).toHaveBeenCalledTimes(2));
  const sent = await Promise.all(world.upload.mock.calls.map((c) => (c[1] as File).text()));
  expect(sent.map((t) => t.includes('SECRETPLACE'))).toEqual([true, false]);
});

it('keeps text and pictures, and posts nothing, when one upload fails', async () => {
  fireEvent.change(screen.getByPlaceholderText(/on your mind/), { target: { value: 'look' } });
  choose(home());
  await screen.findByText('home.jpg');
  world.upload.mockRejectedValueOnce(new Error('offline'));
  post();
  expect(await screen.findByRole('alert')).toHaveTextContent('Nothing was posted');
  expect(world.publish).not.toHaveBeenCalled();
  expect(screen.getByText('home.jpg')).toBeInTheDocument();
  expect(screen.getByPlaceholderText(/on your mind/)).toHaveValue('look');
});

it('says what happened last: too many pictures after a failed post', async () => {
  choose(...[1, 2, 3, 4].map((n) => png(`${n}.png`)));
  await screen.findByText('4.png');
  world.upload.mockRejectedValueOnce(new Error('offline'));
  post();
  expect(await screen.findByRole('alert')).toHaveTextContent('Nothing was posted');
  choose(png('5.png'));
  await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('A post can have 4 pictures.'));
  world.upload.mockRejectedValueOnce(new Error('offline'));
  post();
  await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('Nothing was posted'));
});

it('takes four, says so about a fifth, and lets one be removed', async () => {
  choose(...[1, 2, 3, 4, 5].map((n) => png(`${n}.png`)));
  expect(await screen.findByRole('alert')).toHaveTextContent('A post can have 4 pictures.');
  expect(screen.queryByText('5.png')).toBeNull();
  expect(screen.getByRole('button', { name: 'Add pictures' })).toBeDisabled();
  fireEvent.click(screen.getByRole('button', { name: 'Remove 2.png' }));
  expect(screen.queryByText('2.png')).toBeNull();
  expect(screen.getByRole('button', { name: 'Add pictures' })).toBeEnabled();
});

it('refuses what browsers cannot show', async () => {
  choose(new File(['<svg/>'], 'a.svg', { type: 'image/svg+xml' }));
  expect(await screen.findByRole('alert')).toHaveTextContent('Only JPEG, PNG, GIF and WebP');
});
