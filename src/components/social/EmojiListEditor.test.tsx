/**
 * @fileoverview UI-level tests for the three new capabilities this feature
 * adds to the editor: uploading an own picture (R1/R2), adding someone
 * else's set by coordinate (R4/R5), and showing a real picture only when
 * it is safe to (R3/R9). The network is mocked at the lowest layer
 * (Blossom upload, the relay client) so the real hook and service code run.
 */

import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { generateSecretKey, type Event, type UnsignedEvent } from 'nostr-tools';
import { nsecEncode } from 'nostr-tools/nip19';

const PUBKEY = 'a'.repeat(64);

const upload = vi.fn();
vi.mock('@/services/cloistr/blossom', () => ({ getBlossom: () => ({ upload }) }));

vi.mock('@/services/cloistr/useMirrorSign', () => ({
  useMirrorSign: () => ({ sign: vi.fn(), mirrorMap: new Map() }),
}));

const publish = vi.fn(async (_event: Event) => 1);
let storeTags: string[][] = [];

vi.mock('@/services/nostr', () => ({
  useHeadlessAdapters: () => ({
    signer: {
      getPublicKey: async () => PUBKEY,
      signEvent: async (unsigned: UnsignedEvent): Promise<Event> => ({
        ...unsigned,
        id: 'b'.repeat(64),
        sig: 'c'.repeat(128),
      }),
      encrypt: async () => '',
      decrypt: async () => '',
    },
    relay: {
      publish,
      fetch: async () => [],
      read: async () => ({
        events: [
          {
            id: 'e'.repeat(64),
            pubkey: PUBKEY,
            created_at: 1,
            kind: 10030,
            content: '',
            tags: storeTags,
            sig: 'd'.repeat(128),
          },
        ],
        answeredBy: 1,
      }),
    },
  }),
}));

vi.mock('@/stores/authStore', () => ({ useAuthStore: () => ({ pubkey: PUBKEY }) }));

import { EmojiListEditor } from './EmojiListEditor';

beforeEach(() => {
  storeTags = [];
  upload.mockReset();
  publish.mockClear();
});

describe('uploading an own picture (R1, R2)', () => {
  it('refuses an oversized file before any upload call', async () => {
    render(<EmojiListEditor isOpen onClose={() => {}} />);
    await screen.findByText(/no emoji of your own/i);

    fireEvent.change(screen.getByLabelText(/shortcode/i, { selector: '#emoji-upload-shortcode' }), {
      target: { value: 'selfie' },
    });
    const big = new File([new Uint8Array(512 * 1024 + 1)], 'a.png', { type: 'image/png' });
    fireEvent.change(screen.getByLabelText(/upload a picture/i), { target: { files: [big] } });
    fireEvent.click(screen.getByRole('button', { name: 'Upload' }));

    expect(await screen.findByText(/larger than 512 KB/i)).toBeInTheDocument();
    expect(upload).not.toHaveBeenCalled();
    expect(publish).not.toHaveBeenCalled();
  });

  it('refuses a non-image file type before any upload call', async () => {
    render(<EmojiListEditor isOpen onClose={() => {}} />);
    await screen.findByText(/no emoji of your own/i);

    fireEvent.change(screen.getByLabelText(/shortcode/i, { selector: '#emoji-upload-shortcode' }), {
      target: { value: 'doc' },
    });
    const bad = new File(['x'], 'a.svg', { type: 'image/svg+xml' });
    fireEvent.change(screen.getByLabelText(/upload a picture/i), { target: { files: [bad] } });
    fireEvent.click(screen.getByRole('button', { name: 'Upload' }));

    expect(await screen.findByText(/isn.t an image Space can use/i)).toBeInTheDocument();
    expect(upload).not.toHaveBeenCalled();
  });

  it('uploads a good file through the Blossom client and publishes the updated list', async () => {
    upload.mockResolvedValue({
      sha256: 'f'.repeat(64),
      url: 'https://files.cloistr.xyz/' + 'f'.repeat(64),
      size: 10,
      mimeType: 'image/png',
      uploaded: 0,
    });
    render(<EmojiListEditor isOpen onClose={() => {}} />);
    await screen.findByText(/no emoji of your own/i);

    fireEvent.change(screen.getByLabelText(/shortcode/i, { selector: '#emoji-upload-shortcode' }), {
      target: { value: 'selfie' },
    });
    const onePixel = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGNgYGAAAAAEAAH2FzhVAAAAAElFTkSuQmCC';
    const good = new File([Uint8Array.from(atob(onePixel), (c) => c.charCodeAt(0))], 'a.png', { type: 'image/png' });
    fireEvent.change(screen.getByLabelText(/upload a picture/i), { target: { files: [good] } });
    fireEvent.click(screen.getByRole('button', { name: 'Upload' }));

    await waitFor(() => expect(upload).toHaveBeenCalled());
    await waitFor(() => expect(publish).toHaveBeenCalled());
    const published = publish.mock.calls[0][0] as Event;
    expect(published.tags).toContainEqual(['emoji', 'selfie', 'https://files.cloistr.xyz/' + 'f'.repeat(64)]);
  });
});

describe('adding someone else\u2019s set (R4, R5)', () => {
  it('refuses an unparseable link with a plain-words reason', async () => {
    render(<EmojiListEditor isOpen onClose={() => {}} />);
    await screen.findByText(/no emoji of your own/i);

    fireEvent.change(screen.getByLabelText(/add someone else/i), { target: { value: 'not a link' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add set' }));

    expect(await screen.findByText(/doesn.t look like an emoji set link/i)).toBeInTheDocument();
    expect(publish).not.toHaveBeenCalled();
  });

  it.each(['', 'nostr:', '  NOSTR:'])('takes a pasted secret key off the screen at once and warns (%j)', async (prefix) => {
    const nsec = nsecEncode(generateSecretKey());
    const { container } = render(<EmojiListEditor isOpen onClose={() => {}} />);
    await screen.findByText(/no emoji of your own/i);
    const field = screen.getByLabelText(/add someone else/i);
    fireEvent.change(field, { target: { value: prefix + nsec } });
    fireEvent.click(screen.getByRole('button', { name: 'Add set' }));

    expect(await screen.findByText(/that was a secret key/i)).toBeInTheDocument();
    expect(field).toHaveValue('');
    expect(container.innerHTML).not.toContain(nsec);
    expect(publish).not.toHaveBeenCalled();
  });

  it('adds a bare 30030:pubkey:identifier coordinate as an a-pointer', async () => {
    render(<EmojiListEditor isOpen onClose={() => {}} />);
    await screen.findByText(/no emoji of your own/i);

    const other = 'b'.repeat(64);
    fireEvent.change(screen.getByLabelText(/add someone else/i), {
      target: { value: `30030:${other}:party-pack` },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Add set' }));

    await waitFor(() => expect(publish).toHaveBeenCalled());
    const published = publish.mock.calls[0][0] as Event;
    expect(published.tags).toContainEqual(['a', `30030:${other}:party-pack`]);
  });

  it('refuses a set already in the list rather than publishing a duplicate pointer', async () => {
    const other = 'b'.repeat(64);
    storeTags = [['a', `30030:${other}:party-pack`]];
    render(<EmojiListEditor isOpen onClose={() => {}} />);
    await screen.findByText(/no emoji of your own/i);

    fireEvent.change(screen.getByLabelText(/add someone else/i), {
      target: { value: `30030:${other}:party-pack` },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Add set' }));

    expect(await screen.findByText(/already in your list/i)).toBeInTheDocument();
    expect(publish).not.toHaveBeenCalled();
  });
});

describe('a set by someone else, once added', () => {
  const SET = `30030:${'b'.repeat(64)}:cats`;

  it('is listed and can be removed, and everything else stays', async () => {
    const rest = [['emoji', 'dog', 'https://x.example/d.png'], ['a', `30030:${'c'.repeat(64)}:dogs`], ['title', 'mine']];
    storeTags = [rest[0], ['a', SET], rest[1], rest[2]];
    publish.mockImplementationOnce(async (event) => {
      storeTags = event.tags; // as a relay keeps it
      return 1;
    });
    render(<EmojiListEditor isOpen onClose={() => {}} />);
    expect(await screen.findByRole('list', { name: 'Sets by other people' })).toHaveTextContent(/cats.*dogs/);
    fireEvent.click(screen.getByRole('button', { name: 'Remove the set cats' }));
    await waitFor(() => expect(publish).toHaveBeenCalled());
    expect(publish.mock.calls[0][0].tags).toEqual(rest);
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Remove the set cats' })).toBeNull());
    expect(screen.getByRole('button', { name: 'Remove the set dogs' })).toBeInTheDocument();
  });
});

it('a refused upload keeps what was typed and chosen', async () => {
  render(<EmojiListEditor isOpen onClose={() => {}} />);
  const name = await screen.findByPlaceholderText('selfie');
  await waitFor(() => expect(name).toBeEnabled());
  fireEvent.change(name, { target: { value: 'big' } });
  fireEvent.change(screen.getByLabelText('Upload a picture'), { target: { files: [new File([new Uint8Array(600 * 1024)], 'x.png', { type: 'image/png' })] } });
  fireEvent.click(screen.getByRole('button', { name: 'Upload' }));
  expect(await screen.findByText(/larger than 512 KB/)).toBeInTheDocument();
  expect(name).toHaveValue('big');
});

it('says before the upload that the picture is public, and stays when the icon goes', async () => {
  render(<EmojiListEditor isOpen onClose={() => {}} />);
  expect(await screen.findByRole('button', { name: 'Upload' })).toHaveAccessibleDescription(/will be public\. It stays .* even if you remove the icon/);
});

it('a set whose key was pasted or saved in capitals is the same set', async () => {
  const caps = `30030:${'AB'.repeat(32)}:cats`;
  storeTags = [['a', caps]];
  render(<EmojiListEditor isOpen onClose={() => {}} />);
  await screen.findByRole('button', { name: 'Remove the set cats' });
  const add = (what: string) => {
    fireEvent.change(screen.getByPlaceholderText(/^naddr1/), { target: { value: what } });
    fireEvent.click(screen.getByRole('button', { name: 'Add set' }));
  };
  add(caps.toLowerCase());
  expect(await screen.findByText(/already/i)).toBeInTheDocument();
  expect(publish).not.toHaveBeenCalled();
  add(caps.replace('cats', 'dogs'));
  await waitFor(() => expect(publish).toHaveBeenCalledTimes(1));
  expect(publish.mock.calls[0][0].tags).toContainEqual(['a', `30030:${'ab'.repeat(32)}:dogs`]);
  await waitFor(() => expect(screen.getByRole('button', { name: 'Remove the set cats' })).toBeEnabled());
  fireEvent.click(screen.getByRole('button', { name: 'Remove the set cats' }));
  await waitFor(() => expect(publish).toHaveBeenCalledTimes(2));
  expect(JSON.stringify(publish.mock.calls[1][0].tags)).not.toContain('cats');
});
