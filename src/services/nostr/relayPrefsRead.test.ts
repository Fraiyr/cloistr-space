/**
 * @fileoverview A relay list that could not be read is not "this person has
 * none": NDK ends a query also when every relay refused it. Taken as an answer,
 * the default relays were kept for an hour in place of the person's own.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, renderHook } from '@testing-library/react';
import { invalidateCache } from '@cloistr/collab-common/relay';
import { defaultRelays } from '@/config/environment';

const ME = 'a'.repeat(64);
const ndk = vi.hoisted(() => ({ answeredBy: 0, events: [] as unknown[], applied: [] as string[][] }));
const service = {
  subscribe: (_f: unknown, _o: unknown, h: { onEvent: (e: unknown) => void; onEose: (s: unknown) => void }) => {
    queueMicrotask(() => {
      for (const e of ndk.events) h.onEvent({ rawEvent: () => e });
      h.onEose({ eosesSeen: new Set(Array.from({ length: ndk.answeredBy }, (_, i) => i)) });
    });
    return { stop: () => {} };
  },
  setConfiguredRelays: (urls: string[]) => void ndk.applied.push(urls),
};
const provider = { service, isConnected: true };
vi.mock('./NdkProvider', () => ({ useNdk: () => provider }));
vi.mock('@/stores/authStore', () => ({ useAuthStore: (pick: (s: { pubkey: string }) => unknown) => pick({ pubkey: ME }) }));
const { resolveAndApplyRelays } = await import('./relayPrefs');
const { RETRY_MS, useRelayPrefsSync } = await import('./useRelayPrefsSync');
const mine = { kind: 10002, pubkey: ME, created_at: 1, tags: [['r', 'wss://mine.example']], content: '' };

beforeEach(() => {
  invalidateCache();
  Object.assign(ndk, { answeredBy: 0, events: [], applied: [] });
  vi.stubGlobal('fetch', async () => ({ ok: false, status: 503, json: async () => ({}) }));
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('resolveAndApplyRelays', () => {
  it('fails, and changes no relays, when no relay answered', async () => {
    await expect(resolveAndApplyRelays(service as never, ME)).rejects.toThrow(/could not be read/);
    expect(ndk.applied).toEqual([]);
  });

  it('takes the default ones when a relay answered that there is no list', async () => {
    ndk.answeredBy = 1;
    expect((await resolveAndApplyRelays(service as never, ME)).applied).toEqual([...defaultRelays]);
  });
});

it('asks again after a minute, and then uses their relays', async () => {
  vi.useFakeTimers();
  const { result } = renderHook(() => useRelayPrefsSync());
  await act(async () => vi.advanceTimersByTimeAsync(100));
  expect(result.current.error).toMatch(/could not be read/);

  Object.assign(ndk, { answeredBy: 1, events: [mine] });
  await act(async () => vi.advanceTimersByTimeAsync(RETRY_MS - 1000));
  expect(ndk.applied).toEqual([]);
  await act(async () => vi.advanceTimersByTimeAsync(2000));
  await act(async () => vi.advanceTimersByTimeAsync(100)); // the new try starts a tick later
  expect(ndk.applied).toEqual([['wss://mine.example']]);
  expect(result.current.error).toBeNull();
});
