/**
 * The home page once showed nameless codes: pieces from the file store (card
 * #612). The store's own list only says which announced files are gone; what is
 * in Stash, Stash shows itself, and Space never asks it for a list.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { renderHook, waitFor, act } from '@testing-library/react';

const ME = 'ab'.repeat(32);
const signEvent = vi.fn(async (e: object) => ({ ...e, id: 'id', sig: 'sig' }));
const signer = { getPublicKey: async () => ME, signEvent };
const fetchMock = vi.fn();

vi.mock('@/config/environment', () => ({ config: { blossomApiUrl: 'https://files.example', driveApiUrl: 'https://stash.example' } }));
vi.mock('@/services/nostr', () => ({
  useNdk: () => ({ subscribe: stableSubscribe, isConnected: true }),
  useHeadlessAdapters: () => ({ signer, relay: null }),
  subscribeStream: (_s: unknown, _f: unknown, handlers: { onEvent?: (e: unknown) => void; onEose?: (s: unknown) => void }) => {
    queueMicrotask(() => {
      announced.forEach((e) => handlers.onEvent?.(e));
      handlers.onEose?.({ eosesSeen: new Set(['wss://r']) });
    });
    return { stop: vi.fn() };
  },
}));
const stableSubscribe = vi.fn();
vi.mock('@/stores/authStore', () => ({ useAuthStore: () => ({ pubkey: ME, isAuthenticated: true }) }));

const { useRecentFiles } = await import('./useRecentFiles');
const { listStored, clearStoredSession, newestFiles } = await import('./fileSources');

const sha = (c: string) => c.repeat(32);
let announced: object[] = [];
const announce = (hash: string, name: string | null, created_at: number) => ({
  id: `ev-${hash.slice(0, 4)}`, pubkey: ME, kind: 1063, created_at,
  tags: [['url', `https://files.example/${hash}`], ['m', 'image/png'], ['x', hash], ...(name ? [['name', name]] : [])],
});
let inStore: string[] | number = [];
const requests: string[] = [];

beforeEach(() => {
  clearStoredSession();
  announced = [];
  inStore = [];
  requests.length = 0;
  signEvent.mockReset().mockImplementation(async (e: object) => ({ ...e, id: 'id', sig: 'sig' }));
  fetchMock.mockReset().mockImplementation(async (url: string) => {
    requests.push(url);
    if (!url.startsWith('https://files.example/list/')) throw new Error(`Space asked ${url}`);
    if (typeof inStore === 'number') return { ok: false, status: inStore, statusText: 'Bad Gateway' };
    return { ok: true, json: async () => (inStore as string[]).map((h) => ({ sha256: h, url: `https://files.example/${h}`, size: 61 })) };
  });
  vi.stubGlobal('fetch', fetchMock);
});

const shown = async () => {
  const { result } = renderHook(() => useRecentFiles());
  await waitFor(() => expect(result.current.isLoading).toBe(false));
  await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
  return result;
};

describe('files Space announced', () => {
  it('are left out once deleted, unless newer than the list that lacks them', async () => {
    const soon = Math.floor(Date.now() / 1000) + 60;
    announced = [announce(sha('a1'), 'kept.png', 100), announce(sha('a2'), 'deleted.png', 200), announce(sha('a3'), 'just-now.png', soon)];
    inStore = [sha('a1'), sha('ff')];
    expect((await shown()).current.items.map((f) => f.name)).toEqual(['just-now.png', 'kept.png']);
  });

  it('never show their hash as a name', async () => {
    announced = [announce(sha('a1'), null, 100)];
    inStore = [sha('a1')];
    expect((await shown()).current.items[0].name).toBe('Unnamed file');
  });

  it('stay, with a word about it, when Space may not check', async () => {
    announced = [announce(sha('a1'), 'cat.png', 100)];
    inStore = 401;
    const result = await shown();
    expect(result.current.items).toHaveLength(1);
    expect(result.current.notice).toMatch(/could not check whether all of these files still exist/);
  });
});

describe('the store’s own list', () => {
  it('never adds a file: its pieces have no names', async () => {
    inStore = [sha('b1'), sha('b2')];
    const result = await shown();
    expect(result.current).toMatchObject({ items: [], error: null });
  });

  it('is not asked for when Space announced nothing, sparing an approval', async () => {
    await shown();
    expect(requests).toEqual([]);
    expect(signEvent).not.toHaveBeenCalled();
  });

  it('is signed for once per session, and asked again after a refusal', async () => {
    signEvent.mockRejectedValueOnce(new Error('user declined'));
    await expect(listStored(signer as never, ME)).rejects.toThrow(/approval/);
    await listStored(signer as never, ME);
    await listStored(signer as never, ME);
    expect(signEvent).toHaveBeenCalledTimes(2);
  });
});

describe('newestFiles', () => {
  it('keeps one entry per content, newest first', () => {
    const a = { id: 'old', hash: 'h', createdAt: 1, name: 'a', pubkey: ME, url: 'u', mimeType: 'm' };
    const b = { id: 'again', hash: 'h', createdAt: 5, name: 'b', pubkey: ME, url: 'u', mimeType: 'm' };
    const c = { id: 'x', hash: 'x', createdAt: 9, name: 'x', pubkey: ME, url: 'u', mimeType: 'm' };
    expect(newestFiles([a, b, c], 5).map((f) => f.id)).toEqual(['x', 'again']);
    expect(newestFiles([a, b, c], 1).map((f) => f.id)).toEqual(['x']);
  });
});
