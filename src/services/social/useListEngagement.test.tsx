import { act, renderHook } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';

const ME = vi.hoisted(() => 'a'.repeat(64));
interface Asked { filters: Record<string, unknown>[]; onEvent: (e: unknown) => void; onEose: () => void }
const asked: Asked[] = [];
const ndk = vi.hoisted(() => ({ subscribe: () => {}, isConnected: true, relayStatuses: new Map(), service: { getRelaySetFor: () => 'set' } }));
vi.mock('@/services/nostr', () => ({
  useNdk: () => ndk,
  subscribeStream: (_s: unknown, filters: never, h: Omit<Asked, 'filters'>) => {
    asked.push({ filters, ...h });
    return { stop: () => {} };
  },
}));
vi.mock('@/stores/authStore', () => ({ useAuthStore: () => ({ pubkey: ME }) }));
const { useListEngagement } = await import('./useListEngagement');
const ids = Array.from({ length: 250 }, (_, n) => n.toString(16).padStart(64, '0'));
beforeEach(() => void (asked.length = 0));

it('a profile with more than a hundred posts: every post is asked about, and nothing is called known before all have answered', () => {
  const { result } = renderHook(() => useListEngagement(ids));
  const groups = asked.map((a) => a.filters[0]['#e'] as string[]);
  expect(groups.map((g) => g.length)).toEqual([100, 100, 50]);
  expect(new Set(groups.flat())).toEqual(new Set(ids));

  act(() => { asked[0].onEose(); asked[0].onEose(); asked[1].onEose(); });
  expect(result.current(ids[0]).settled).toBe(false);
  act(() => {
    asked[2].onEvent({ id: 'my heart', kind: 7, pubkey: ME, tags: [['e', ids[249]]] });
    asked[2].onEose();
  });
  expect(result.current(ids[249])).toMatchObject({ settled: true, reactions: 1, ownReactionId: 'my heart' });
});

it('asks for the reader’s own reactions by themselves, which a relay’s limit would leave out among thousands', () => {
  renderHook(() => useListEngagement(ids.slice(0, 2)));
  expect(asked).toHaveLength(1);
  expect(asked[0].filters[1]).toEqual({ kinds: [6, 7], authors: [ME], '#e': ids.slice(0, 2) });
});
