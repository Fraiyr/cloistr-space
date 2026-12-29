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

  it('renders an own-host url directly, with no mirror round trip at all', async () => {
    const fetchSpy = vi.fn();
    vi.stubGlobal('fetch', fetchSpy);
    const OWN_URL = 'https://files.test/abc123';

    render(<CustomEmoji shortcode="blob" url={OWN_URL} />);

    const el = await screen.findByRole('img', { name: ':blob:' });
    expect(el.getAttribute('src')).toBe(OWN_URL);
    // Never contacted the mirror's capability check or sign endpoint.
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});
