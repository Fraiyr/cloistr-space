/**
 * @fileoverview One person's posts never appear under another's name. The view
 * offers a zap on each post, so a mix-up would pay the wrong person.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { act, renderHook, waitFor } from '@testing-library/react';

const A = 'aa'.repeat(32);
const B = 'bb'.repeat(32);
const subs: { author: string; stop: ReturnType<typeof vi.fn>; h: { onEvent: (e: unknown) => void; onEose: () => void } }[] = [];
const subscribe = vi.fn();
const service = { getKnownRelaySet: () => 'known' };
vi.mock('@/services/nostr', async (original) => ({
  ...(await original<object>()),
  useNdk: () => ({ subscribe, isConnected: true, service }),
  subscribeStream: (_s: unknown, filters: { authors: string[] }[], h: never) => {
    const stop = vi.fn();
    subs.push({ author: filters[0].authors[0], stop, h });
    return { stop };
  },
}));
const { useAuthorNotes } = await import('./useAuthorNotes');
const note = (pubkey: string, id: string) => ({ id, kind: 1, pubkey, content: id, created_at: 1, tags: [] });

beforeEach(() => void (subs.length = 0));

describe('useAuthorNotes, from one person to the next', () => {
  it('stops the first person’s posts, and drops any that still arrive', async () => {
    const { result, rerender } = renderHook(({ who }) => useAuthorNotes(who), { initialProps: { who: A } });
    act(() => subs[0].h.onEvent(note(A, 'from A')));
    await waitFor(() => expect(result.current.notes.map((n) => n.id)).toEqual(['from A']));

    rerender({ who: B });
    expect(subs[0].stop).toHaveBeenCalled();
    expect(result.current.notes).toEqual([]);
    act(() => {
      subs[0].h.onEvent(note(A, 'late from A'));
      subs[1].h.onEvent(note(B, 'from B'));
      subs[1].h.onEvent(note(A, 'wrong author'));
    });
    await waitFor(() => expect(result.current.notes.map((n) => n.id)).toEqual(['from B']));
  });
});
