/**
 * @fileoverview Tests for the kind:30078 Social-tab preference.
 *
 * The thing worth pinning down hardest, same as emojiListService: a failed
 * read must never reach a publish, and an addressable replacement must carry
 * forward every key/tag this module does not manage.
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { Event, UnsignedEvent } from 'nostr-tools';
import type { SignerInterface, RelayClient } from '../headless';
import {
  FEED_PREFS_KIND,
  FEED_PREFS_D_TAG,
  readLocal,
  writeLocal,
  loadRemote,
  savePref,
} from './feedPrefs';

const PK = 'a'.repeat(64);
const PK2 = 'b'.repeat(64);

function createMockSigner(pubkey = PK): SignerInterface {
  return {
    getPublicKey: async () => pubkey,
    signEvent: async (unsigned: UnsignedEvent): Promise<Event> => ({
      ...unsigned,
      id: 'b'.repeat(64),
      sig: 'c'.repeat(128),
    }),
    encrypt: async () => '',
    decrypt: async () => '',
  };
}

function createMockRelay(events: Event[] = []): RelayClient & { published: Event[] } {
  const published: Event[] = [];
  return {
    published,
    publish: async (event: Event) => {
      published.push(event);
      return 1;
    },
    fetch: async () => events,
    read: async () => ({ events, answeredBy: 1 }),
  };
}

function fakeEvent(content: unknown, tags: string[][], createdAt: number, pubkey = PK): Event {
  return {
    id: 'e'.repeat(64),
    pubkey,
    created_at: createdAt,
    kind: FEED_PREFS_KIND,
    content: typeof content === 'string' ? content : JSON.stringify(content),
    tags,
    sig: 'd'.repeat(128),
  };
}

const D_TAG_ONLY: string[][] = [['d', FEED_PREFS_D_TAG]];

beforeEach(() => {
  localStorage.clear();
});

describe('readLocal / writeLocal', () => {
  it('round-trips a value, keyed by pubkey', () => {
    expect(readLocal(PK)).toBeNull();
    writeLocal(PK, 'global');
    expect(readLocal(PK)).toBe('global');
    // A different account never sees it.
    expect(readLocal(PK2)).toBeNull();
  });

  it('treats junk stored under the key as no preference', () => {
    localStorage.setItem(`cloistr:feed-mode-pref:${PK}`, 'not-a-mode');
    expect(readLocal(PK)).toBeNull();
  });

  it('is tolerant of a storage that throws on every call', () => {
    const real = window.localStorage;
    Object.defineProperty(window, 'localStorage', {
      configurable: true,
      get() {
        throw new Error('blocked');
      },
    });
    try {
      expect(readLocal(PK)).toBeNull();
      expect(() => writeLocal(PK, 'wot')).not.toThrow();
    } finally {
      Object.defineProperty(window, 'localStorage', { configurable: true, value: real });
    }
  });
});

describe('loadRemote', () => {
  it('distinguishes "no event exists" from "could not read"', async () => {
    const noEvent = createMockRelay([]);
    expect(await loadRemote(noEvent, PK)).toEqual({ ok: true, mode: null });

    const broken: RelayClient = {
      publish: async () => 0,
      fetch: async () => [],
      read: async () => {
        throw new Error('relay unreachable');
      },
    };
    expect(await loadRemote(broken, PK)).toEqual({ ok: false, mode: null });
  });

  it('treats "no relay answered" as a failed read, not as "no preference"', async () => {
    const silent: RelayClient = {
      publish: async () => 1,
      fetch: async () => [],
      read: async () => ({ events: [], answeredBy: 0 }),
    };
    expect(await loadRemote(silent, PK)).toEqual({ ok: false, mode: null });
  });

  it('refuses to trust a relay client with no read()', async () => {
    const blind: RelayClient = { publish: async () => 1, fetch: async () => [] };
    expect(await loadRemote(blind, PK)).toEqual({ ok: false, mode: null });
  });

  it('picks the newest event by created_at, not first or last returned', async () => {
    const older = fakeEvent({ defaultFeedMode: 'following' }, D_TAG_ONLY, 100);
    const newer = fakeEvent({ defaultFeedMode: 'global' }, D_TAG_ONLY, 200);
    const relay = createMockRelay([newer, older]);

    expect(await loadRemote(relay, PK)).toEqual({ ok: true, mode: 'global' });
  });

  it('treats an unknown mode value, and non-JSON content, as no preference rather than an error', async () => {
    const unknownMode = createMockRelay([fakeEvent({ defaultFeedMode: 'trending' }, D_TAG_ONLY, 100)]);
    expect(await loadRemote(unknownMode, PK)).toEqual({ ok: true, mode: null });

    const junk = createMockRelay([fakeEvent('not json at all {{{', D_TAG_ONLY, 100)]);
    expect(await loadRemote(junk, PK)).toEqual({ ok: true, mode: null });

    const arrayContent = createMockRelay([fakeEvent(['following'], D_TAG_ONLY, 100)]);
    expect(await loadRemote(arrayContent, PK)).toEqual({ ok: true, mode: null });
  });
});

describe('savePref', () => {
  it('publishes nothing when the read fails', async () => {
    const broken: RelayClient = {
      publish: vi.fn(async () => 1),
      fetch: async () => [],
      read: async () => ({ events: [], answeredBy: 0 }),
    };
    await expect(savePref(createMockSigner(), broken, 'wot')).rejects.toThrow(
      /Could not read your current preferences/,
    );
    expect(broken.publish).not.toHaveBeenCalled();
  });

  it('refuses to overwrite content that is not a JSON object', async () => {
    const relay = createMockRelay([fakeEvent('"just a string"', D_TAG_ONLY, 100)]);
    const publishSpy = vi.spyOn(relay, 'publish');
    await expect(savePref(createMockSigner(), relay, 'wot')).rejects.toThrow(
      /not in the expected format/,
    );
    expect(publishSpy).not.toHaveBeenCalled();
  });

  it('creates the event fresh with only a d tag when none existed', async () => {
    const relay = createMockRelay([]);
    const result = await savePref(createMockSigner(), relay, 'wot');
    expect(result).toEqual({ published: true });
    expect(relay.published).toHaveLength(1);
    const published = relay.published[0];
    expect(published.kind).toBe(FEED_PREFS_KIND);
    expect(published.tags).toEqual(D_TAG_ONLY);
    expect(JSON.parse(published.content)).toEqual({ defaultFeedMode: 'wot' });
  });

  it('THE PRESERVATION GUARANTEE: keeps every other content key and every other tag', async () => {
    const existing = fakeEvent(
      { defaultFeedMode: 'following', someFutureKey: 42 },
      [...D_TAG_ONLY, ['client', 'some-other-app']],
      100,
    );
    const relay = createMockRelay([existing]);

    const result = await savePref(createMockSigner(), relay, 'global');
    expect(result).toEqual({ published: true });

    const published = relay.published[0];
    expect(published.tags).toEqual([...D_TAG_ONLY, ['client', 'some-other-app']]);
    expect(JSON.parse(published.content)).toEqual({
      defaultFeedMode: 'global',
      someFutureKey: 42,
    });
  });

  it('forces created_at strictly later than the event it replaces', async () => {
    const future = Math.floor(Date.now() / 1000) + 10_000;
    const existing = fakeEvent({ defaultFeedMode: 'following' }, D_TAG_ONLY, future);
    const relay = createMockRelay([existing]);

    await savePref(createMockSigner(), relay, 'wot');
    expect(relay.published[0].created_at).toBeGreaterThan(future);
  });

  it('does not publish when the requested mode already matches what is stored', async () => {
    const existing = fakeEvent({ defaultFeedMode: 'global' }, D_TAG_ONLY, 100);
    const relay = createMockRelay([existing]);
    const publishSpy = vi.spyOn(relay, 'publish');

    const result = await savePref(createMockSigner(), relay, 'global');
    expect(result).toEqual({ published: false });
    expect(publishSpy).not.toHaveBeenCalled();
  });
});
