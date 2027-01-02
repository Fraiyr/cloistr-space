/**
 * @fileoverview Tests for author-profile resolution.
 *
 * The bug these exist for was a React lifecycle trap rather than anything to do
 * with Nostr: the effect keyed on the list of not-yet-requested authors, which
 * EMPTIES the instant those authors are marked requested. The dep changed, React
 * ran the cleanup, and `sub.stop()` killed the subscription before any kind:0
 * arrived.
 *
 * Self-triggering, and therefore total rather than intermittent: the first
 * profile that did land called setProfiles, which re-rendered, which emptied the
 * list again. The feature presented exactly as if it had never been wired, which
 * is why it survived one deploy and could not be diagnosed from the bundle.
 *
 * The first test fails against that version and passes now.
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { renderHook, act } from '@testing-library/react';

interface AuthorFilter {
  kinds: number[];
  authors: string[];
}

const stop = vi.fn();
// Typed explicitly: an inferred zero-arg mock makes every mock.calls[n][0]
// access a type error, and casting each one would hide real shape mistakes.
const subscribe = vi.fn(
  (_filters: AuthorFilter[], _opts?: unknown, _handlers?: unknown) => ({
    stop,
    on: vi.fn(),
    start: vi.fn(),
  })
);
let connected = true;
const KNOWN = { known: true };
const service = { getKnownRelaySet: () => KNOWN };

vi.mock('@/services/nostr', async () => {
  const actual = await vi.importActual<Record<string, unknown>>('@/services/nostr');
  return {
    ...actual,
    useNdk: () => ({ subscribe, isConnected: connected, service }),
  };
});

const { useAuthorProfiles } = await import('./useAuthorProfiles');
const { useContactsStore } = await import('@/stores/contactsStore');
const follow = (...pubkeys: string[]) =>
  useContactsStore.setState({ contacts: new Map(pubkeys.map((p) => [p, { pubkey: p, isFollowing: true }])) as never });

beforeEach(() => {
  stop.mockClear();
  subscribe.mockClear();
  connected = true;
  follow();
});

describe('whose relays are asked', () => {
  const asked = () => subscribe.mock.calls.map((c) => [c[0][0].authors, (c[1] as { relaySet?: unknown })?.relaySet]);

  it('people you follow on their own relays, everyone else only on relays already in use', () => {
    follow('friend');
    renderHook(() => useAuthorProfiles(['friend', 'stranger']));
    expect(asked()).toEqual([[['friend'], undefined], [['stranger'], KNOWN]]);
  });

  it('someone the contact list names later is asked about again, once', () => {
    const { rerender } = renderHook(({ keys }) => useAuthorProfiles(keys), { initialProps: { keys: ['a', 'b'] } });
    act(() => follow('a'));
    rerender({ keys: ['a', 'b'] });
    act(() => follow());
    expect(asked()).toEqual([[['a', 'b'], KNOWN], [['a'], undefined]]);
    expect(stop).not.toHaveBeenCalled();
  });
});

describe('useAuthorProfiles', () => {
  it('subscribes once for all authors, not once per author', () => {
    // Under the outbox model each subscription fans out across that author's
    // own relays, so per-author subscriptions multiply connections rather than
    // adding them.
    renderHook(({ keys }) => useAuthorProfiles(keys), {
      initialProps: { keys: ['a', 'b', 'c'] },
    });

    expect(subscribe).toHaveBeenCalledTimes(1);
    expect(subscribe.mock.calls[0][0][0].authors).toEqual(['a', 'b', 'c']);
  });

  it('DOES NOT stop the subscription when the author list empties', () => {
    // The regression. Re-rendering with the same authors makes `unresolved`
    // empty, because they are now marked requested -- and the previous version
    // treated that dep change as a reason to tear the subscription down.
    const { rerender } = renderHook(({ keys }) => useAuthorProfiles(keys), {
      initialProps: { keys: ['a', 'b'] },
    });

    expect(subscribe).toHaveBeenCalledTimes(1);

    // A new array with identical contents, which is what a feed re-render
    // produces on every engagement update.
    rerender({ keys: ['a', 'b'] });

    expect(stop, 'subscription was torn down while waiting for kind:0').not.toHaveBeenCalled();
  });

  it('does not re-request authors it has already asked about', () => {
    const { rerender } = renderHook(({ keys }) => useAuthorProfiles(keys), {
      initialProps: { keys: ['a', 'b'] },
    });

    rerender({ keys: ['a', 'b'] });
    rerender({ keys: ['a', 'b'] });

    expect(subscribe).toHaveBeenCalledTimes(1);
  });

  it('subscribes again for authors it has not seen before', () => {
    // Scrolling brings new authors into view; they need their own query, and
    // the earlier subscription must survive it.
    const { rerender } = renderHook(({ keys }) => useAuthorProfiles(keys), {
      initialProps: { keys: ['a'] },
    });

    rerender({ keys: ['a', 'b'] });

    expect(subscribe).toHaveBeenCalledTimes(2);
    expect(
      subscribe.mock.calls[1][0][0].authors,
      'should only ask about the NEW author'
    ).toEqual(['b']);
    expect(stop).not.toHaveBeenCalled();
  });

  it('stops every subscription on unmount', () => {
    const { rerender, unmount } = renderHook(({ keys }) => useAuthorProfiles(keys), {
      initialProps: { keys: ['a'] },
    });
    rerender({ keys: ['a', 'b'] });

    expect(subscribe).toHaveBeenCalledTimes(2);

    unmount();

    // Both, not just the last one -- collecting subscriptions is only safe if
    // all of them are released.
    expect(stop).toHaveBeenCalledTimes(2);
  });

  it('does not subscribe while disconnected', () => {
    connected = false;
    renderHook(({ keys }) => useAuthorProfiles(keys), { initialProps: { keys: ['a'] } });
    expect(subscribe).not.toHaveBeenCalled();
  });

  it('re-requests authors after a reconnect', async () => {
    // A subscription bound to a dead connection will never deliver. Clearing
    // the requested set is what stops a reconnect turning into permanently
    // missing avatars.
    connected = false;
    const { rerender } = renderHook(({ keys }) => useAuthorProfiles(keys), {
      initialProps: { keys: ['a'] },
    });
    expect(subscribe).not.toHaveBeenCalled();

    await act(async () => {
      connected = true;
    });
    rerender({ keys: ['a'] });

    expect(subscribe).toHaveBeenCalledTimes(1);
  });

  it('keeps the NEWEST kind:0, whichever order the relays answer in', () => {
    // Live 2026-10-28: an author's own relay still served their 2023 profile
    // next to the 2026 one, and Space showed whichever arrived last.
    const { result } = renderHook(({ keys }) => useAuthorProfiles(keys), {
      initialProps: { keys: ['a'] },
    });
    const { onEvent } = subscribe.mock.calls[0][2] as { onEvent: (e: unknown) => void };
    const kind0 = (name: string, created_at: number) => ({
      pubkey: 'a', kind: 0, created_at, content: JSON.stringify({ name }),
    });

    act(() => onEvent(kind0('node', 1791912595)));
    act(() => onEvent(kind0('noderunner', 1684194667)));
    expect(result.current.get('a')?.name).toBe('node');

    act(() => onEvent(kind0('newer', 1791999999)));
    expect(result.current.get('a')?.name).toBe('newer');
  });

  it('fills in fields a saved copy of the same profile did not have', async () => {
    const pk = 'ab'.repeat(32);
    const { result } = renderHook(() => useAuthorProfiles([pk]));
    const handlers = subscribe.mock.calls[0][2] as { onEvent: (e: unknown) => void };
    const event = (content: object, created_at: number) => ({ pubkey: pk, created_at, content: JSON.stringify(content) });
    act(() => handlers.onEvent(event({ name: 'Robin' }, 10)));
    // What the saved copy looked like: this event's date, without its banner.
    act(() => handlers.onEvent(event({ name: 'Robin', banner: 'https://img.test/b.png' }, 10)));
    expect(result.current.get(pk)?.banner).toBe('https://img.test/b.png');
    act(() => handlers.onEvent(event({ name: 'Old name' }, 9)));
    expect(result.current.get(pk)?.name).toBe('Robin');
  });
});
