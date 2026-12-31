/**
 * @fileoverview R7/R13: one-shot fetch of a quoted note, with the
 * null-vs-not-found distinction CLAUDE.md's failure pattern #1/#2 calls out
 * -- notFound must come from the query settling, never from note still being
 * null before anything has answered.
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { renderHook, waitFor, act } from '@testing-library/react';
import { finalizeEvent, generateSecretKey } from 'nostr-tools';

interface FakeHandlers {
  onEvent: (event: unknown) => void;
  onEose?: () => void;
}

const service = { getKnownRelaySet: () => 'known' };
const subscribe = vi.fn((_filters: unknown, _opts: unknown, _handlers: FakeHandlers) => ({
  stop: vi.fn(),
}));

vi.mock('@/services/nostr', async () => {
  const actual = await vi.importActual<Record<string, unknown>>('@/services/nostr');
  return {
    ...actual,
    useNdk: () => ({ subscribe, isConnected: true, service }),
    subscribeOnce: (_sub: unknown, filters: unknown, handlers: FakeHandlers, opts: unknown) =>
      subscribe(filters, opts, handlers),
  };
});

const { useQuotedNote } = await import('./useQuotedNote');
const { useContactsStore } = await import('@/stores/contactsStore');

const NOTE_ID = 'e'.repeat(64);
const sk = generateSecretKey();

// The fake `subscribe` never filters by id -- it just hands the handler
// whatever event the test gives it, same as useFeed.replies.test.tsx's
// pattern -- so the signed event's own (real, hash-derived) id is fine here;
// nothing asserts it equals NOTE_ID.
function signedEvent(overrides: Partial<{ content: string; created_at: number }> = {}) {
  return finalizeEvent(
    { kind: 1, created_at: overrides.created_at ?? 1_700_000_000, tags: [], content: overrides.content ?? 'quoted content' },
    sk
  );
}

function handlersOf() {
  return subscribe.mock.calls[0][2] as FakeHandlers;
}

beforeEach(() => {
  subscribe.mockClear();
});

describe('useQuotedNote', () => {
  it('is loading before anything has answered', async () => {
    const { result } = renderHook(() => useQuotedNote(NOTE_ID));
    await waitFor(() => expect(subscribe).toHaveBeenCalled());

    expect(result.current.isLoading).toBe(true);
    expect(result.current.notFound).toBe(false);
    expect(result.current.note).toBeNull();
  });

  it('reports notFound only after eose, never while still looking', async () => {
    const { result } = renderHook(() => useQuotedNote(NOTE_ID));
    await waitFor(() => expect(subscribe).toHaveBeenCalled());
    const handlers = handlersOf();

    // Before eose, no note arrived yet -- this must NOT read as notFound.
    expect(result.current.notFound).toBe(false);

    act(() => handlers.onEose?.());

    await waitFor(() => expect(result.current.notFound).toBe(true));
    expect(result.current.isLoading).toBe(false);
    expect(result.current.note).toBeNull();
  });

  it('resolves to the note once the event arrives, with a verified signature', async () => {
    const { result } = renderHook(() => useQuotedNote(NOTE_ID));
    await waitFor(() => expect(subscribe).toHaveBeenCalled());
    const handlers = handlersOf();

    act(() => handlers.onEvent(signedEvent({ content: 'hello from the quoted note' })));

    await waitFor(() => expect(result.current.note?.content).toBe('hello from the quoted note'));
    expect(result.current.notFound).toBe(false);
    expect(result.current.isLoading).toBe(false);
  });

  it('refuses an event whose signature does not verify', async () => {
    const { result } = renderHook(() => useQuotedNote(NOTE_ID));
    await waitFor(() => expect(subscribe).toHaveBeenCalled());
    const handlers = handlersOf();

    const forged = { ...signedEvent(), content: 'forged content' };
    act(() => handlers.onEvent(forged));
    act(() => handlers.onEose?.());

    await waitFor(() => expect(result.current.notFound).toBe(true));
    expect(result.current.note).toBeNull();
  });

  it.each([1059, 13, 4, 1111, 0])('never previews an event of kind %i: its content may be ciphertext', async (kind) => {
    const { result } = renderHook(() => useQuotedNote(NOTE_ID));
    await waitFor(() => expect(subscribe).toHaveBeenCalled());
    act(() => {
      handlersOf().onEvent(finalizeEvent({ kind, created_at: 1, tags: [], content: 'AmCiphertext==' }, sk));
      handlersOf().onEose?.();
    });
    expect(result.current).toMatchObject({ note: null, isLoading: false, notFound: false, unavailable: true });
  });

  it('asks once, however often the card around it redraws', async () => {
    const { rerender } = renderHook(() => useQuotedNote(NOTE_ID));
    await waitFor(() => expect(subscribe).toHaveBeenCalled());
    act(() => handlersOf().onEvent(signedEvent()));
    rerender();
    rerender();
    expect(subscribe).toHaveBeenCalledTimes(1);
  });

  it("looks on the author's own relays only when the reader follows them", async () => {
    const author = 'a'.repeat(64);
    renderHook(() => useQuotedNote(NOTE_ID, author));
    await waitFor(() => expect(subscribe).toHaveBeenCalledTimes(1));
    // Naming a stranger here would connect the reader to relays they picked.
    expect(subscribe.mock.calls[0].slice(0, 2)).toEqual([[{ ids: [NOTE_ID] }], { relaySet: 'known' }]);

    act(() => useContactsStore.setState({ contacts: new Map([[author, { pubkey: author, isFollowing: true }]]) as never }));
    await waitFor(() => expect(subscribe).toHaveBeenCalledTimes(2));
    expect(subscribe.mock.calls[1].slice(0, 2)).toEqual([[{ ids: [NOTE_ID], authors: [author] }], { relaySet: undefined }]);
    useContactsStore.setState({ contacts: new Map() });
  });
});
