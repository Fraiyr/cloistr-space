/**
 * @fileoverview Tests for the Social tab preference hook.
 *
 * feedPrefs.ts is mocked here -- its own correctness (read-before-write,
 * created_at ordering, etc.) is covered by feedPrefs.test.ts. This file is
 * about the hook's job: instant local start, adopt-remote-once, debounced
 * sync, and per-account isolation.
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { renderHook, act, waitFor } from '@testing-library/react';

const PK = 'a'.repeat(64);
const PK2 = 'b'.repeat(64);

const env = vi.hoisted(() => ({
  pubkey: null as string | null,
  signer: null as object | null,
  relay: null as object | null,
}));

vi.mock('@/stores/authStore', () => ({
  useAuthStore: () => ({ pubkey: env.pubkey }),
}));

vi.mock('@/services/nostr', () => ({
  useHeadlessAdapters: () => ({ signer: env.signer, relay: env.relay }),
}));

vi.mock('./feedPrefs', () => ({
  readLocal: vi.fn(() => null),
  writeLocal: vi.fn(),
  loadRemote: vi.fn(async () => ({ ok: true, mode: null })),
  savePref: vi.fn(async () => ({ published: true })),
}));

const feedPrefs = await import('./feedPrefs');
const { useFeedModePref } = await import('./useFeedModePref');

beforeEach(() => {
  env.pubkey = PK;
  env.signer = {};
  env.relay = {};
  vi.mocked(feedPrefs.readLocal).mockReset().mockReturnValue(null);
  vi.mocked(feedPrefs.writeLocal).mockReset();
  vi.mocked(feedPrefs.loadRemote).mockReset().mockResolvedValue({ ok: true, mode: null });
  vi.mocked(feedPrefs.savePref).mockReset().mockResolvedValue({ published: true });
});

describe('initial state', () => {
  it('starts from the local value at once when one exists', () => {
    vi.mocked(feedPrefs.readLocal).mockReturnValue('global');
    const { result } = renderHook(() => useFeedModePref());
    expect(result.current.mode).toBe('global');
  });

  it('defaults to wot when there is no local value', () => {
    const { result } = renderHook(() => useFeedModePref());
    expect(result.current.mode).toBe('wot');
  });
});

describe('adopting a remote preference', () => {
  it('adopts the remote mode when there was no local value', async () => {
    vi.mocked(feedPrefs.loadRemote).mockResolvedValue({ ok: true, mode: 'following' });
    const { result } = renderHook(() => useFeedModePref());
    await waitFor(() => expect(result.current.mode).toBe('following'));
    expect(feedPrefs.writeLocal).toHaveBeenCalledWith(PK, 'following');
  });

  it('never adopts a remote mode when a local value already exists', async () => {
    vi.mocked(feedPrefs.readLocal).mockReturnValue('global');
    vi.mocked(feedPrefs.loadRemote).mockResolvedValue({ ok: true, mode: 'following' });
    const { result } = renderHook(() => useFeedModePref());
    await act(async () => {
      await Promise.resolve();
    });
    expect(result.current.mode).toBe('global');
    expect(feedPrefs.loadRemote).not.toHaveBeenCalled();
  });

  it('does not adopt the remote mode once the person has picked a tab meanwhile', async () => {
    let resolveRemote!: (v: { ok: boolean; mode: 'following' | null }) => void;
    vi.mocked(feedPrefs.loadRemote).mockReturnValue(
      new Promise((resolve) => {
        resolveRemote = resolve;
      }),
    );
    const { result } = renderHook(() => useFeedModePref());

    act(() => {
      result.current.choose('global');
    });
    expect(result.current.mode).toBe('global');

    await act(async () => {
      resolveRemote({ ok: true, mode: 'following' });
      await Promise.resolve();
    });
    expect(result.current.mode).toBe('global');
  });

  it('a failed remote read leaves the default in place without throwing', async () => {
    vi.mocked(feedPrefs.loadRemote).mockResolvedValue({ ok: false, mode: null });
    const { result } = renderHook(() => useFeedModePref());
    await act(async () => {
      await Promise.resolve();
    });
    expect(result.current.mode).toBe('wot');
  });
});

describe('choose()', () => {
  it('updates immediately and saves locally, synchronously', () => {
    const { result } = renderHook(() => useFeedModePref());
    act(() => {
      result.current.choose('following');
    });
    expect(result.current.mode).toBe('following');
    expect(feedPrefs.writeLocal).toHaveBeenCalledWith(PK, 'following');
  });

  it('combines quick taps into a single sync call, with the final value', async () => {
    vi.useFakeTimers();
    try {
      const { result } = renderHook(() => useFeedModePref());
      act(() => {
        result.current.choose('following');
      });
      act(() => {
        vi.advanceTimersByTime(500);
        result.current.choose('global');
      });
      act(() => {
        vi.advanceTimersByTime(500);
        result.current.choose('wot');
      });
      expect(feedPrefs.savePref).not.toHaveBeenCalled();

      await act(async () => {
        await vi.advanceTimersByTimeAsync(2100);
      });
      expect(feedPrefs.savePref).toHaveBeenCalledTimes(1);
      expect(feedPrefs.savePref).toHaveBeenCalledWith(env.signer, env.relay, 'wot');
    } finally {
      vi.useRealTimers();
    }
  });

  it('a failed sync is swallowed, not thrown or shown', async () => {
    vi.useFakeTimers();
    vi.mocked(feedPrefs.savePref).mockRejectedValue(new Error('no relay accepted it'));
    try {
      const { result } = renderHook(() => useFeedModePref());
      act(() => {
        result.current.choose('global');
      });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(2100);
      });
      expect(result.current.mode).toBe('global');
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('per-account isolation', () => {
  it('switching accounts resets to the new account\'s own local value, not the previous choice', async () => {
    vi.mocked(feedPrefs.readLocal).mockImplementation((pk: string) => (pk === PK2 ? 'global' : null));
    const { result, rerender } = renderHook(() => useFeedModePref());

    act(() => {
      result.current.choose('following');
    });
    expect(result.current.mode).toBe('following');

    env.pubkey = PK2;
    rerender();
    await waitFor(() => expect(result.current.mode).toBe('global'));
  });

  it('a pending sync from the previous account never publishes after switching', async () => {
    vi.useFakeTimers();
    try {
      const { result, rerender } = renderHook(() => useFeedModePref());
      act(() => {
        result.current.choose('following');
      });

      env.pubkey = PK2;
      rerender();

      await act(async () => {
        await vi.advanceTimersByTimeAsync(2100);
      });
      expect(feedPrefs.savePref).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });
});
