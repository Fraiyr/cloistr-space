/**
 * @fileoverview R11/R12: the new cards at 390px (no horizontal scroll, label
 * does not wrap over the play glyph) and 1400px (no card stretches past the
 * feed column's max-w cap).
 *
 * No viewport-width harness exists in this suite (same GAP threads-reddit's
 * spec records). jsdom does not lay out CSS, so this checks what jsdom CAN
 * tell us: the new cards set no width/max-width of their own (they inherit
 * the feed column's cap for free only if they do not fight it), and the
 * click-to-load label carries the same `truncate` class the existing
 * domain-card label uses, so it cannot wrap over the play glyph.
 */

import { describe, it, expect, afterEach } from 'vitest';
import { render, screen, cleanup } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { VideoLinkPreview } from './VideoLinkPreview';
import { CloistrLinkCard } from './CloistrLinkCard';

afterEach(cleanup);

function widthContainer(px: number, children: React.ReactNode) {
  return render(
    <MemoryRouter>
      <div style={{ width: px }}>{children}</div>
    </MemoryRouter>
  );
}

describe('390px width', () => {
  it('the video card label is truncated, not wrapped, so it cannot push over the play glyph', () => {
    widthContainer(390, <VideoLinkPreview href="https://vimeo.com/123456" host="Vimeo video" />);
    const label = screen.getByText('Vimeo video');
    expect(label.className).toContain('truncate');
  });

  it('the Cloistr card path is truncated rather than forcing the card wider', () => {
    widthContainer(390, <CloistrLinkCard href="https://docs.cloistr.xyz/d/abc123" label="Docs" icon="file" />);
    const path = screen.getByText('/d/abc123');
    expect(path.className).toContain('truncate');
  });
});

describe('1400px width', () => {
  it('the video card sets no width/max-width of its own, so it inherits the feed column cap', () => {
    const { container } = widthContainer(1400, <VideoLinkPreview href="https://vimeo.com/123456" host="Vimeo video" />);
    const card = container.querySelector('button');
    expect(card?.className ?? '').not.toMatch(/\bw-\[|max-w-\[|\bw-screen\b/);
  });

  it('the Cloistr card sets no width/max-width of its own', () => {
    const { container } = widthContainer(1400, <CloistrLinkCard href="https://docs.cloistr.xyz/d/abc123" label="Docs" icon="file" />);
    const card = container.querySelector('a');
    expect(card?.className ?? '').not.toMatch(/\bw-\[|max-w-\[|\bw-screen\b/);
  });
});
