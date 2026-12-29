/**
 * @fileoverview R4: YouTube renders as a click-to-load card with zero
 * network requests -- not even a thumbnail -- until the viewer clicks.
 */

import { describe, it, expect, afterEach } from 'vitest';
import { render, screen, cleanup, fireEvent } from '@testing-library/react';
import { VideoLinkPreview } from './VideoLinkPreview';

afterEach(cleanup);

const URL = 'https://www.youtube.com/watch?v=dQw4w9WgXcQ';
const EMBED = 'https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ';

describe('YouTube click-to-load card', () => {
  it('renders a button, not a link, with no iframe or img before the click', () => {
    const { container } = render(<VideoLinkPreview href={URL} host="YouTube video" embedUrl={EMBED} />);

    expect(screen.getByRole('button')).toBeTruthy();
    expect(container.querySelector('iframe')).toBeNull();
    expect(container.querySelector('img')).toBeNull();
    expect(screen.getByText('YouTube video')).toBeTruthy();
  });

  it('loads the youtube-nocookie embed only after the click', () => {
    const { container } = render(<VideoLinkPreview href={URL} host="YouTube video" embedUrl={EMBED} />);

    fireEvent.click(screen.getByRole('button'));

    const iframe = container.querySelector('iframe');
    expect(iframe?.getAttribute('src')).toBe(EMBED);
    expect(iframe?.getAttribute('src')).toMatch(/^https:\/\/www\.youtube-nocookie\.com\//);
  });

  it('refuses to put an unvalidated embed url in an iframe src', () => {
    // Defense in depth: even if something upstream handed a malformed embed
    // url through, this component re-validates before touching an iframe.
    const { container } = render(
      <VideoLinkPreview href={URL} host="YouTube video" embedUrl="https://www.youtube-nocookie.com/embed/<script>" />
    );
    fireEvent.click(screen.getByRole('button'));

    expect(container.querySelector('iframe')).toBeNull();
    expect(screen.getByRole('link', { name: /watch on/i })).toBeTruthy();
  });

  it('falls back to a plain link when there is no embed (channel/playlist never reach this component with one)', () => {
    const { container } = render(<VideoLinkPreview href={URL} host="YouTube video" />);
    fireEvent.click(screen.getByRole('button'));

    expect(container.querySelector('iframe')).toBeNull();
    const link = screen.getByRole('link', { name: /watch on youtube video/i });
    expect(link.getAttribute('href')).toBe(URL);
    expect(link.getAttribute('target')).toBe('_blank');
    expect(link.getAttribute('rel')).toContain('noopener');
  });
});
