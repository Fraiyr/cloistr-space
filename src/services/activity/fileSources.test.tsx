/**
 * The home page showed nameless codes: pieces from the file store, with the
 * failed Stash request hidden behind them (card #612, items 1 and 7). Files
 * now come from Stash, by name, and from what Space announced; the store's own
 * list only says which announced files are gone.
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
const { listStored, clearStoredSession, mergeFiles } = await import('./fileSources');

const sha = (c: string) => c.repeat(32);
let announced: object[] = [];
const announce = (hash: string, name: string | null, created_at: number) => ({
  id: `ev-${hash.slice(0, 4)}`, pubkey: ME, kind: 1063, created_at,
  tags: [['url', `https://files.example/${hash}`], ['m', 'image/png'], ['x', hash], ...(name ? [['name', name]] : [])],
});
/** The shapes Stash and the store returned for the test account, 2026-12-29. */
const stash = {
  plain: { sha256: sha('d1'), name: 'report.pdf', size: 10, mime_type: 'application/pdf', created_at: 200, file_id: 'a' },
  sealed: { sha256: sha('d2'), name: 'plans.txt', size: 36, mime_type: 'text/plain', created_at: 300, file_id: 'b', encrypted: true },
  trashed: { sha256: sha('d3'), name: 'old.txt', size: 36, created_at: 900, deleted_at: 950, file_id: 'c', encrypted: true },
  sheetState: { sha256: '', size: 0, created_at: 990, file_id: 'sheet-1', tags: ['yjs-snapshot', 'sheet'] },
  nameless: { sha256: sha('d4'), size: 5, created_at: 100, file_id: 'd', encrypted: true },
};
let inStash: object[] | number = [];
let inStore: string[] | number = [];
const requests: string[] = [];
const kinds = () => signEvent.mock.calls.map(([e]) => (e as { kind: number }).kind);

beforeEach(() => {
  clearStoredSession();
  announced = [];
  inStash = [];
  inStore = [];
  requests.length = 0;
  signEvent.mockReset().mockImplementation(async (e: object) => ({ ...e, id: 'id', sig: 'sig' }));
  fetchMock.mockReset().mockImplementation(async (url: string) => {
    requests.push(url);
    const what = url.includes('/list/') ? inStore : inStash;
    if (typeof what === 'number') return { ok: false, status: what, statusText: 'Bad Gateway' };
    return { ok: true, json: async () => (url.includes('/list/') ? (what as string[]).map((h) => ({ sha256: h, url: `https://files.example/${h}`, size: 61 })) : { files: what }) };
  });
  vi.stubGlobal('fetch', fetchMock);
});

const shown = async () => {
  const { result } = renderHook(() => useRecentFiles());
  await waitFor(() => expect(result.current.isLoading).toBe(false));
  await waitFor(() => expect(requests.length).toBeGreaterThan(0));
  await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
  return result;
};

describe('files kept in Stash', () => {
  it('are asked for with a signed request and shown by name, without trash or document states', async () => {
    inStash = [stash.sheetState, stash.trashed, stash.plain, stash.sealed];
    const result = await shown();
    expect(result.current.items.map((f) => f.name)).toEqual(['plans.txt', 'report.pdf']);
    expect(fetchMock).toHaveBeenCalledWith(`https://stash.example/api/files?pubkey=${ME}`, {
      headers: { Authorization: expect.stringMatching(/^Nostr /) },
    });
    expect(result.current.notice).toBeNull();
  });

  it('open in Stash when only Stash can read them', async () => {
    inStash = [stash.plain, stash.sealed];
    const result = await shown();
    expect(result.current.items.map((f) => f.url)).toEqual(['https://stash.example', `https://stash.example/api/files/${sha('d1')}/download`]);
  });

  it('say so when the list fails, beside other files and on its own', async () => {
    inStash = 502;
    expect((await shown()).current.error).toBe('Could not list your Stash files: Failed to list files: Bad Gateway.');
    announced = [announce(sha('a1'), 'cat.png', 100)];
    inStore = [sha('a1')];
    const result = await shown();
    expect(result.current.items).toHaveLength(1);
    expect(result.current.notice).toBe('Could not list your Stash files: Failed to list files: Bad Gateway.');
  });

  it('are not called "no files" when only Stash can read their names', async () => {
    inStash = [stash.nameless];
    expect((await shown()).current.error).toBe('1 of your Stash files can be read only in Stash.');
  });
});

describe('files Space announced', () => {
  it('are left out once deleted, unless newer than the list that lacks them', async () => {
    const soon = Math.floor(Date.now() / 1000) + 60;
    announced = [announce(sha('a1'), 'kept.png', 100), announce(sha('a2'), 'deleted.png', 200), announce(sha('a3'), 'just-now.png', soon)];
    inStore = [sha('a1'), sha('ff')];
    expect((await shown()).current.items.map((f) => f.name)).toEqual(['just-now.png', 'kept.png']);
  });

  it('count as Stash files when Stash keeps the same content, so they are not deleted from here', async () => {
    announced = [announce(stash.plain.sha256, 'report.pdf', 100), announce(sha('a1'), 'cat.png', 50)];
    inStash = [stash.plain];
    inStore = [stash.plain.sha256, sha('a1')];
    expect((await shown()).current.items.map((f) => [f.name, f.inStash ?? false])).toEqual([['report.pdf', true], ['cat.png', false]]);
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
    inStash = [stash.plain];
    await shown();
    expect(requests.some((u) => u.includes('/list/'))).toBe(false);
    expect(kinds()).not.toContain(24242);
  });

  it('is signed for once per session, and asked again after a refusal', async () => {
    signEvent.mockRejectedValueOnce(new Error('user declined'));
    await expect(listStored(signer as never, ME)).rejects.toThrow(/approval/);
    await listStored(signer as never, ME);
    await listStored(signer as never, ME);
    expect(signEvent).toHaveBeenCalledTimes(2);
  });
});

describe('mergeFiles', () => {
  it('keeps one entry per content, newest first, earlier sources winning', () => {
    const a = { id: 'nip94', hash: 'h', createdAt: 1, name: 'named', pubkey: ME, url: 'u', mimeType: 'm' };
    const b = { id: 'drive:h', hash: 'h', createdAt: 5, name: 'other', pubkey: ME, url: 'u', mimeType: 'm' };
    const c = { id: 'drive:x', hash: 'x', createdAt: 9, name: 'x', pubkey: ME, url: 'u', mimeType: 'm' };
    expect(mergeFiles([[a], [b, c]], 5).map((f) => f.id)).toEqual(['drive:x', 'nip94']);
  });
});
