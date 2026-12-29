/**
 * @fileoverview R9: a Cloistr-service card built from the URL alone.
 */

import { describe, it, expect, afterEach } from 'vitest';
import { render, screen, cleanup } from '@testing-library/react';
import { CloistrLinkCard } from './CloistrLinkCard';

afterEach(cleanup);

describe('CloistrLinkCard', () => {
  it('shows the service label and the path, derived from the URL alone', () => {
    render(<CloistrLinkCard href="https://docs.cloistr.xyz/d/abc123" label="Docs" icon="file" />);

    expect(screen.getByText('Docs')).toBeTruthy();
    expect(screen.getByText('/d/abc123')).toBeTruthy();
  });

  it('is a link to the Cloistr page itself, not a fetch to a title API', () => {
    render(<CloistrLinkCard href="https://stash.cloistr.xyz/s/xyz" label="Stash" icon="folder" />);

    const link = screen.getByRole('link');
    expect(link.getAttribute('href')).toBe('https://stash.cloistr.xyz/s/xyz');
    expect(link.getAttribute('rel')).toContain('noopener');
  });

  it('shows the query string too, never a title it would have to fetch', () => {
    render(<CloistrLinkCard href="https://tasks.cloistr.xyz/t?id=42" label="Tasks" icon="check-square" />);
    expect(screen.getByText('/t?id=42')).toBeTruthy();
  });
});
