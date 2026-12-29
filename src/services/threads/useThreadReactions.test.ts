import { describe, it, expect, vi, beforeEach } from 'vitest';
import { act, renderHook } from '@testing-library/react';
import { finalizeEvent, generateSecretKey } from 'nostr-tools';

const subs: { filters: { '#e': string[] }[]; onEvent: (e: unknown) => void; stop: ReturnType<typeof vi.fn> }[] = [];
const subscribe = vi.fn();
vi.mock('@/services/nostr', () => ({
  useNdk: () => ({ subscribe, isConnected: true }),
  subscribeStream: (_s: unknown, filters: never, h: { onEvent: (e: unknown) => void }) => {
    const stop = vi.fn();
    subs.push({ filters, onEvent: h.onEvent, stop });
    return { stop };
  },
}));
const { useThreadReactions } = await import('./useThreadReactions');

const hex = (n: number) => n.toString(16).padStart(64, '0');
const react = (target: string) =>
  finalizeEvent({ kind: 7, content: '+', created_at: 10, tags: [['e', 'f'.repeat(64)], ['e', target]] }, generateSecretKey());

beforeEach(() => void (subs.length = 0));

describe('useThreadReactions', () => {
  it('asks in chunks of 100 and stops asking when the thread is closed', () => {
    const ids = Array.from({ length: 250 }, (_, n) => hex(n));
    const { unmount } = renderHook(() => useThreadReactions(ids));
    expect(subs[0].filters.map((f) => f['#e'].length)).toEqual([100, 100, 50]);
    unmount();
    expect(subs[0].stop).toHaveBeenCalled();
  });

  it('keeps a signed reaction to this thread, and drops forged or unrelated ones', () => {
    const ids = [hex(1)];
    const { result } = renderHook(() => useThreadReactions(ids));
    const good = react(hex(1));
    act(() => {
      subs[0].onEvent(good);
      subs[0].onEvent(good);
      subs[0].onEvent({ ...react(hex(1)), pubkey: 'a'.repeat(64) });
      subs[0].onEvent(react(hex(2)));
    });
    expect(result.current).toEqual([{ targetId: hex(1), pubkey: good.pubkey, content: '+', createdAt: 10 }]);
  });
});
