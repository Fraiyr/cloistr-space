/**
 * @fileoverview A custom icon shows as a picture only from our mirror copy.
 *
 * The icon's own url points at a stranger's host; putting it in an <img> would
 * tell that host every viewer's IP. These pin both halves: the picture appears
 * once the copy exists, and the original url is never loaded.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, cleanup, waitFor } from '@testing-library/react';

vi.mock('@/config/environment', () => ({ config: { blossomApiUrl: 'https://files.test' } }));
vi.mock('@/services/nostr', () => ({
  useNdk: () => ({
    createEvent: () => ({ kind: 0, content: '', tags: [], sign: async () => undefined, rawEvent: () => ({}) }),
  }),
}));

import { CustomEmoji } from './CustomEmoji';
import { resetMirrorCache } from '@/services/cloistr/useMirrorSign';

const SRC = 'https://stranger.test/blob.png';

function serve(capable: boolean) {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string) =>
      url.endsWith('/.well-known/blossom')
        ? new Response(JSON.stringify({ features: { media_mirror: capable } }))
        : new Response(
            JSON.stringify({ signed: [{ source: SRC, url: '/media/mirror?u=x', expires_at: 9_999_999_999 }], rejected: [] })
          )
    )
  );
}

beforeEach(() => resetMirrorCache());
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('CustomEmoji', () => {
  it('shows the picture from the mirror copy once it exists', async () => {
    serve(true);
    render(<CustomEmoji shortcode="blob" url={SRC} />);

    const img = await screen.findByRole('img', { name: ':blob:' });
    expect(img.getAttribute('src')).toBe('https://files.test/media/mirror?u=x');
  });

  it('shows :name: text, and loads nothing from the stranger, when mirroring is off', async () => {
    serve(false);
    const { container } = render(<CustomEmoji shortcode="blob" url={SRC} />);

    await waitFor(() => expect(fetch).toHaveBeenCalled());
    expect(screen.getByText(':blob:')).toBeTruthy();
    expect(container.querySelector('img')).toBeNull();
    expect(container.innerHTML).not.toContain('stranger.test');
  });

  it('a file on our own server goes through the mirror too: whoever wrote the post chose it', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: false, status: 404 })));
    render(<CustomEmoji shortcode="blob" url="https://files.test/1111111111111111111111111111111111111111111111111111111111111111" />);
    expect(await screen.findByText(':blob:')).toBeInTheDocument();
    expect(screen.queryByRole('img')).toBeNull();
  });
});
