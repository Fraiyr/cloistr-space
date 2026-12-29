/**
 * @fileoverview R5: vimeo/rumble/odysee/twitch get the same click-to-load
 * pattern as YouTube, but link out on click instead of embedding -- there is
 * no host-specific player, and a thumbnail fetch is a third-party request
 * regardless of host.
 */

import { describe, it, expect, afterEach } from 'vitest';
import { render, screen, cleanup, fireEvent } from '@testing-library/react';
import { VideoLinkPreview } from './VideoLinkPreview';

afterEach(cleanup);

const HOSTS: Array<[string, string]> = [
  ['https://vimeo.com/123456', 'Vimeo video'],
  ['https://rumble.com/v1abcde', 'Rumble video'],
  ['https://odysee.com/@someone/video', 'Odysee video'],
  ['https://www.twitch.tv/someone', 'Twitch'],
];

describe('other video hosts click-to-load card', () => {
  it.each(HOSTS)('%s renders a card with no img/iframe before the click', (href, host) => {
    const { container } = render(<VideoLinkPreview href={href} host={host} />);

    expect(screen.getByRole('button')).toBeTruthy();
    expect(container.querySelector('iframe')).toBeNull();
    expect(container.querySelector('img')).toBeNull();
    expect(screen.getByText(host)).toBeTruthy();
  });

  it.each(HOSTS)('%s links out (never embeds) after the click', (href, host) => {
    const { container } = render(<VideoLinkPreview href={href} host={host} />);
    fireEvent.click(screen.getByRole('button'));

    expect(container.querySelector('iframe')).toBeNull();
    const link = screen.getByRole('link');
    expect(link.getAttribute('href')).toBe(href);
    expect(link.getAttribute('target')).toBe('_blank');
    expect(link.getAttribute('rel')).toContain('noopener');
  });

  it('truncates a long label so it does not wrap over the play glyph at narrow widths', () => {
    render(<VideoLinkPreview href="https://vimeo.com/123456" host="Vimeo video" />);
    const label = screen.getByText('Vimeo video');
    expect(label.className).toContain('truncate');
  });
});
