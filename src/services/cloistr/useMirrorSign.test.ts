/**
 * @fileoverview The custom-icon mirror cache is ONE cache for the whole app.
 *
 * Each hook instance used to hold its own Map. The feed signed its icons; the
 * post detail view, holding a separate empty Map and never calling sign(),
 * showed every custom icon as text forever. These tests drive the real hook,
 * not a copy of its filter logic.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { renderHook, waitFor, act } from '@testing-library/react';

vi.mock('@/config/environment', () => ({ config: { blossomApiUrl: 'https://files.test' } }));

const createEvent = vi.fn(() => ({
  kind: 0,
  content: '',
  tags: [] as string[][],
  sign: vi.fn(async () => undefined),
  rawEvent: () => ({ kind: 24242 }),
}));
vi.mock('@/services/nostr', () => ({ useNdk: () => ({ createEvent }) }));

import { useMirrorSign, resetMirrorCache } from './useMirrorSign';

const A = 'https://stranger.test/a.png';
const B = 'https://stranger.test/b.png';

type Reply = { status: number; body?: unknown };

function mockServer(capable: boolean, reply: (urls: string[]) => Reply) {
  const signCalls: string[][] = [];
  const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
    if (url.endsWith('/.well-known/blossom')) {
      return new Response(JSON.stringify({ features: { media_mirror: capable } }), { status: 200 });
    }
    const urls = JSON.parse(String(init?.body)).urls as string[];
    signCalls.push(urls);
    const r = reply(urls);
    return new Response(r.body === undefined ? null : JSON.stringify(r.body), { status: r.status });
  });
  vi.stubGlobal('fetch', fetchMock);
  return { fetchMock, signCalls };
}

const allSigned = (urls: string[]): Reply => ({
  status: 200,
  body: {
    signed: urls.map((u) => ({ source: u, url: `/media/mirror?u=${encodeURIComponent(u)}`, expires_at: 9_999_999_999 })),
    rejected: [],
  },
});

beforeEach(() => resetMirrorCache());
afterEach(() => vi.unstubAllGlobals());

describe('useMirrorSign', () => {
  it('a link signed on one screen is known to every other screen', async () => {
    mockServer(true, allSigned);
    const feed = renderHook(() => useMirrorSign());
    const detail = renderHook(() => useMirrorSign());

    await act(() => feed.result.current.sign([A]));

    await waitFor(() => expect(detail.result.current.mirrorMap.get(A)?.state).toBe('ok'));
    const hit = detail.result.current.mirrorMap.get(A);
    expect(hit?.state === 'ok' && hit.url).toBe(`https://files.test/media/mirror?u=${encodeURIComponent(A)}`);
  });

  it('requests from several screens in the same tick share one signed request', async () => {
    const { signCalls } = mockServer(true, allSigned);
    const one = renderHook(() => useMirrorSign());
    const two = renderHook(() => useMirrorSign());

    await act(() => Promise.all([one.result.current.sign([A]), two.result.current.sign([A, B])]));

    // Each request costs a signer round trip, so this is the number that matters.
    expect(signCalls).toEqual([[A, B]]);
    expect(createEvent).toHaveBeenCalled();
  });

  it('does not re-send a fresh link or a refused one', async () => {
    const { signCalls } = mockServer(true, (urls) => ({
      status: 200,
      body: { signed: allSigned([A]).body && (allSigned([A]).body as { signed: unknown[] }).signed, rejected: urls.includes(B) ? [{ source: B, reason: 'type' }] : [] },
    }));
    const { result } = renderHook(() => useMirrorSign());

    await act(() => result.current.sign([A, B]));
    await act(() => result.current.sign([A, B]));

    expect(signCalls).toHaveLength(1);
    expect(result.current.mirrorMap.get(B)?.state).toBe('refused');
  });

  it('asks the server nothing more once it says mirroring is off', async () => {
    const { fetchMock, signCalls } = mockServer(false, allSigned);
    const { result } = renderHook(() => useMirrorSign());

    await act(() => result.current.sign([A]));
    await act(() => result.current.sign([B]));

    expect(signCalls).toHaveLength(0);
    expect(fetchMock).toHaveBeenCalledTimes(1); // the one capability check
  });

  it('marks links disabled when the sign endpoint answers 501', async () => {
    mockServer(true, () => ({ status: 501 }));
    const { result } = renderHook(() => useMirrorSign());

    await act(() => result.current.sign([A]));

    expect(result.current.mirrorMap.get(A)?.state).toBe('disabled');
  });

  it('sends links requested while an earlier request is still being signed', async () => {
    const { signCalls } = mockServer(true, allSigned);
    let release!: () => void;
    const held = new Promise<undefined>((resolve) => (release = () => resolve(undefined)));
    createEvent.mockImplementationOnce(() => ({
      kind: 0,
      content: '',
      tags: [],
      sign: vi.fn(() => held),
      rawEvent: () => ({ kind: 24242 }),
    }));
    const calls = createEvent.mock.calls.length;
    const { result } = renderHook(() => useMirrorSign());

    await act(async () => {
      const first = result.current.sign([A]);
      // The signer has been asked for A and has not answered yet.
      await vi.waitFor(() => expect(createEvent.mock.calls.length).toBe(calls + 1));
      const second = result.current.sign([B]);
      release();
      await Promise.all([first, second]);
    });

    expect(signCalls).toEqual([[A], [B]]);
    expect(result.current.mirrorMap.get(B)?.state).toBe('ok');
  });

  it('a failed capability check is retried, not remembered as "off"', async () => {
    const { signCalls, fetchMock } = mockServer(true, allSigned);
    fetchMock.mockRejectedValueOnce(new TypeError('network down'));
    const { result } = renderHook(() => useMirrorSign());

    await act(() => result.current.sign([A]));
    expect(signCalls).toHaveLength(0);
    await act(() => result.current.sign([A]));

    expect(result.current.mirrorMap.get(A)?.state).toBe('ok');
  });

  it('retries an unreachable link after its wait, and re-signs an expired one', async () => {
    const start = 1_800_000_000;
    const clock = vi.spyOn(Date, 'now').mockReturnValue(start * 1000);
    let down = true;
    const { signCalls } = mockServer(true, (urls) =>
      down
        ? { status: 502 }
        : { status: 200, body: { signed: urls.map((u) => ({ source: u, url: '/m', expires_at: start + 361 })), rejected: [] } }
    );
    const { result } = renderHook(() => useMirrorSign());

    await act(() => result.current.sign([A]));
    await act(() => result.current.sign([A]));
    expect(signCalls).toHaveLength(1); // still inside the 60 s wait

    down = false;
    clock.mockReturnValue((start + 61) * 1000);
    await act(() => result.current.sign([A]));
    expect(result.current.mirrorMap.get(A)?.state).toBe('ok');

    clock.mockReturnValue((start + 400) * 1000);
    await act(() => result.current.sign([A]));
    expect(signCalls).toHaveLength(3);
    clock.mockRestore();
  });

  it('a signer that never answers does not block later icons', async () => {
    vi.useFakeTimers();
    try {
      const { signCalls } = mockServer(true, allSigned);
      createEvent.mockImplementationOnce(() => ({
        kind: 0, content: '', tags: [], sign: vi.fn(() => new Promise<undefined>(() => {})), rawEvent: () => ({ kind: 24242 }),
      }));
      const { result } = renderHook(() => useMirrorSign());

      act(() => void result.current.sign([A]));
      await act(() => vi.advanceTimersByTimeAsync(60_000));
      act(() => void result.current.sign([B]));
      await act(() => vi.advanceTimersByTimeAsync(10));

      expect(signCalls).toEqual([[B]]);
      expect(result.current.mirrorMap.get(A)?.state).toBe('unreachable');
      expect(result.current.isSigning).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  it('sends at most 50 links in one request, and sends them all', async () => {
    const { signCalls } = mockServer(true, allSigned);
    const urls = Array.from({ length: 120 }, (_, n) => `https://stranger.test/${n}.png`);
    const { result } = renderHook(() => useMirrorSign());

    await act(() => result.current.sign(urls));

    expect(signCalls.map((c) => c.length)).toEqual([50, 50, 20]);
    expect(signCalls.flat()).toEqual(urls);
  });

  it('a request still out when the account changes writes nothing into the next one', async () => {
    const { signCalls } = mockServer(true, allSigned);
    let release!: () => void;
    const held = new Promise<undefined>((resolve) => (release = () => resolve(undefined)));
    const calls = createEvent.mock.calls.length;
    createEvent.mockImplementationOnce(() => ({ kind: 0, content: '', tags: [], sign: vi.fn(() => held), rawEvent: () => ({ kind: 24242 }) }));
    const { result } = renderHook(() => useMirrorSign());

    await act(async () => {
      const old = result.current.sign([A]);
      await vi.waitFor(() => expect(createEvent.mock.calls.length).toBe(calls + 1));
      resetMirrorCache();
      const next = result.current.sign([B]);
      release();
      await Promise.all([old, next]);
    });

    expect(signCalls).toEqual([[B]]);
    expect([...result.current.mirrorMap.keys()]).toEqual([B]);
  });
});

describe('asking the signer', () => {
  it('one signature serves every batch until it runs out', async () => {
    const start = 1_800_000_000;
    const clock = vi.spyOn(Date, 'now').mockReturnValue(start * 1000);
    const { signCalls } = mockServer(true, allSigned);
    const { result } = renderHook(() => useMirrorSign());
    createEvent.mockClear();
    for (const u of [A, B, 'https://x.test/c.png', 'https://x.test/d.png']) await act(() => result.current.sign([u]));
    expect(signCalls).toHaveLength(4);
    expect(createEvent).toHaveBeenCalledTimes(1);
    clock.mockReturnValue((start + 3000) * 1000);
    await act(() => result.current.sign(['https://x.test/e.png']));
    expect(createEvent).toHaveBeenCalledTimes(2);
    clock.mockRestore();
  });

  it('does not ask at all while the mirror is off', async () => {
    const { signCalls } = mockServer(false, allSigned);
    createEvent.mockClear();
    const { result } = renderHook(() => useMirrorSign());
    await act(() => result.current.sign([A]));
    await act(() => result.current.sign([B]));
    expect(createEvent).not.toHaveBeenCalled();
    expect(signCalls).toEqual([]);
  });

  it('after a refusal, leaves the person alone for the next pictures', async () => {
    mockServer(true, allSigned);
    createEvent.mockClear();
    createEvent.mockImplementationOnce(() => ({ sign: async () => { throw new Error('denied'); }, rawEvent: () => ({}) }) as never);
    const { result } = renderHook(() => useMirrorSign());
    await act(() => result.current.sign([A]));
    await act(() => result.current.sign([B]));
    expect(createEvent).toHaveBeenCalledTimes(1);
  });

  it.each([[undefined], [0]])('a link with expires_at %s never runs out', async (expires_at) => {
    const { signCalls } = mockServer(true, (urls) => ({ status: 200, body: { signed: urls.map((u) => ({ source: u, url: '/m', expires_at })), rejected: [] } }));
    const { result } = renderHook(() => useMirrorSign());
    await act(() => result.current.sign([A]));
    await act(() => result.current.sign([A]));
    expect(result.current.mirrorMap.get(A)?.state).toBe('ok');
    expect(signCalls).toHaveLength(1);
  });
});
