import { describe, it, expect, vi } from 'vitest';
import type { Event } from 'nostr-tools';
import type { RelayClient } from '../headless';
import {
  computeWotAuthors,
  fetchFollowLists,
  splitAuthorFilters,
  isWotCacheFresh,
  capDomination,
  WOT_CACHE_TTL_MS, nextPageUntil } from './wotGraph';

/** Deterministic 64-char hex pubkey, sortable by `n`. */
function pk(n: number): string {
  return n.toString(16).padStart(64, '0');
}

const ME = pk(0);

describe('computeWotAuthors', () => {
  it('falls back to the seed when there are no follows', () => {
    const seed = [pk(1), pk(2), pk(3)];
    const result = computeWotAuthors(ME, [], new Map(), seed);

    expect(result).toEqual({
      authors: seed,
      mutuals: new Map(),
      coverage: 0,
      toppedUp: false,
      usedFallback: true,
    });
  });

  it('1 follow: every candidate in their list becomes an extra, ordered by pubkey when counts tie', () => {
    const follow = pk(1);
    const candidates = Array.from({ length: 40 }, (_, i) => pk(100 + i));
    const lists = new Map([[follow, candidates]]);

    const result = computeWotAuthors(ME, [follow], lists, []);

    expect(result.authors).toEqual([follow, ...candidates]);
    expect(result.coverage).toBe(1);
    expect(result.toppedUp).toBe(false);
    expect(result.usedFallback).toBe(false);
    for (const c of candidates) expect(result.mutuals.get(c)).toBe(1);
  });

  it('5 follows with no overlap: every extra keeps its count of 1, nobody dominates', () => {
    const follows = Array.from({ length: 5 }, (_, i) => pk(1 + i));
    const lists = new Map(
      follows.map((f, i) => [f, Array.from({ length: 10 }, (_, j) => pk(1000 + i * 10 + j))]),
    );

    const result = computeWotAuthors(ME, follows, lists, []);

    const extras = result.authors.slice(follows.length);
    expect(extras).toHaveLength(50);
    expect(result.toppedUp).toBe(false);
    for (const e of extras) expect(result.mutuals.get(e)).toBe(1);
  });

  it('1 follow with an empty list: found but empty, tops up from seed, never empty', () => {
    const follow = pk(1);
    const lists = new Map([[follow, []]]);
    const seed = Array.from({ length: 35 }, (_, i) => pk(2000 + i));

    const result = computeWotAuthors(ME, [follow], lists, seed);

    expect(result.coverage).toBe(1); // list WAS found, just empty
    expect(result.toppedUp).toBe(true);
    expect(result.usedFallback).toBe(false);
    expect(result.authors).toHaveLength(31); // follow + 30 topped-up
    expect(result.authors[0]).toBe(follow);
    expect(result.mutuals.size).toBe(0);
  });

  it('follows but no list found at all: follows plus top-up, never an empty list', () => {
    const follows = [pk(1), pk(2)];
    const seed = Array.from({ length: 35 }, (_, i) => pk(3000 + i));

    const result = computeWotAuthors(ME, follows, new Map(), seed);

    expect(result.coverage).toBe(0);
    expect(result.toppedUp).toBe(true);
    expect(result.usedFallback).toBe(false);
    expect(result.authors.slice(0, 2)).toEqual(follows);
    expect(result.authors).toHaveLength(32); // 2 follows + 30 topped-up
    expect(result.mutuals.size).toBe(0);
  });

  it('30 follows: starts at threshold 2, lowers to 1 when that is not enough', () => {
    const follows = Array.from({ length: 30 }, (_, i) => pk(1 + i));

    // 25 candidates named by exactly 2 lists each (meets N=2).
    const twoListCandidates = Array.from({ length: 25 }, (_, i) => pk(5000 + i));
    // 10 candidates named by exactly 1 list each (only meets N=1).
    const oneListCandidates = Array.from({ length: 10 }, (_, i) => pk(6000 + i));

    const lists = new Map<string, string[]>();
    for (let i = 0; i < follows.length; i++) lists.set(follows[i], []);

    // Each 2-list candidate: named by follows[i] and follows[i+1].
    twoListCandidates.forEach((c, i) => {
      lists.get(follows[i])!.push(c);
      lists.get(follows[i + 1])!.push(c);
    });
    // Each 1-list candidate named by a distinct, otherwise-unused follow.
    oneListCandidates.forEach((c, i) => {
      lists.get(follows[20 + (i % 10)])!.push(c);
    });

    const result = computeWotAuthors(ME, follows, lists, []);
    const extras = result.authors.slice(follows.length);

    expect(extras).toHaveLength(35);
    for (const c of twoListCandidates) expect(result.mutuals.get(c)).toBe(2);
    for (const c of oneListCandidates) expect(result.mutuals.get(c)).toBe(1);
    expect(result.toppedUp).toBe(false);
    // 2-mention candidates sort ahead of 1-mention candidates.
    expect(extras.slice(0, 25).sort()).toEqual([...twoListCandidates].sort());
  });

  it('450 follows: threshold starts at 3 and only triple-named candidates qualify', () => {
    const follows = Array.from({ length: 450 }, (_, i) => pk(1 + i));
    const lists = new Map<string, string[]>();
    for (const f of follows) lists.set(f, []);

    const qualifying = Array.from({ length: 40 }, (_, i) => pk(7000 + i));
    qualifying.forEach((c, i) => {
      // Named by exactly 3 distinct follows.
      lists.get(follows[i])!.push(c);
      lists.get(follows[i + 40])!.push(c);
      lists.get(follows[i + 80])!.push(c);
    });
    // Noise: named by only 2 follows, must NOT qualify at N=3.
    const noise = Array.from({ length: 5 }, (_, i) => pk(8000 + i));
    noise.forEach((c, i) => {
      lists.get(follows[i + 120])!.push(c);
      lists.get(follows[i + 130])!.push(c);
    });

    const result = computeWotAuthors(ME, follows, lists, []);
    const extras = result.authors.slice(follows.length);

    expect(extras.sort()).toEqual([...qualifying].sort());
    expect(result.toppedUp).toBe(false);
    for (const c of qualifying) expect(result.mutuals.get(c)).toBe(3);
  });

  it('a single follow naming 5000 people is capped at 1000 total authors', () => {
    const follow = pk(1);
    const huge = Array.from({ length: 5000 }, (_, i) => pk(10_000 + i));
    const lists = new Map([[follow, huge]]);

    const result = computeWotAuthors(ME, [follow], lists, []);

    expect(result.authors).toHaveLength(1000);
    expect(result.authors[0]).toBe(follow);
    // All counts tie at 1, so the lowest 999 pubkeys (by value) win.
    expect(result.authors.slice(1)).toEqual(huge.slice(0, 999));
    expect(result.toppedUp).toBe(false);
  });

  it('keeps the LAST 1000 follows when there are more, and tops up nothing extra', () => {
    const follows = Array.from({ length: 1005 }, (_, i) => pk(1 + i));

    const result = computeWotAuthors(ME, follows, new Map(), []);

    expect(result.authors).toHaveLength(1000);
    expect(result.authors).toEqual(follows.slice(5));
    expect(result.toppedUp).toBe(false); // remainingSlots is 0; nothing to top up into
  });

  it('at N=1 with 2+ lists, no single follow supplies more than half unless the 30 floor would break', () => {
    const [followA, followB] = [pk(1), pk(2)];
    const bCandidates = [pk(500), pk(501)]; // sort first, distinct from the follows themselves
    const aCandidates = Array.from({ length: 40 }, (_, i) => pk(1000 + i)); // sort after B's

    const lists = new Map([
      [followA, aCandidates],
      [followB, bCandidates],
    ]);

    const result = computeWotAuthors(ME, [followA, followB], lists, []);
    const extras = result.authors.slice(2);

    // Floor of 30 hit before the >half constraint would otherwise be satisfied:
    // B's 2 survive in full; A is trimmed from 40 down to 28 (highest-pubkey
    // members removed first), landing exactly at the 30 floor.
    expect(extras).toEqual([...bCandidates, ...aCandidates.slice(0, 28)]);
    expect(extras).toHaveLength(30);
  });

  it('ignores malformed pubkeys and duplicates within a list', () => {
    const follow = pk(1);
    const list = [pk(100), 'not-hex', pk(100), 'A'.repeat(64), pk(101)];
    const result = computeWotAuthors(ME, [follow], new Map([[follow, list]]), []);

    expect(result.authors.slice(1)).toEqual([pk(100), pk(101)].sort((a, b) => (a < b ? -1 : 1)));
  });

  it('excludes `me` from both follows and candidate lists', () => {
    const follow = pk(1);
    const list = [ME, pk(100)];
    const result = computeWotAuthors(ME, [follow, ME], new Map([[follow, list]]), []);

    expect(result.authors).not.toContain(ME);
    expect(result.authors.slice(1)).toEqual([pk(100)]);
  });
});

describe('splitAuthorFilters', () => {
  const base = { kinds: [1, 6] };

  it('returns no groups for zero authors', () => {
    expect(splitAuthorFilters([], base, 20)).toEqual([]);
  });

  it('99 authors: one filter, one group', () => {
    const authors = Array.from({ length: 99 }, (_, i) => pk(i));
    const groups = splitAuthorFilters(authors, base, 20);

    expect(groups).toHaveLength(1);
    expect(groups[0]).toHaveLength(1);
    expect(groups[0][0]).toEqual({ ...base, authors, limit: 40 }); // ceil(40/1)
  });

  it('100 authors: still one filter', () => {
    const authors = Array.from({ length: 100 }, (_, i) => pk(i));
    const groups = splitAuthorFilters(authors, base, 20);

    expect(groups).toHaveLength(1);
    expect(groups[0]).toHaveLength(1);
    expect(groups[0][0].authors).toEqual(authors);
  });

  it('101 authors: two filters, one group, limit spread across both', () => {
    const authors = Array.from({ length: 101 }, (_, i) => pk(i));
    const groups = splitAuthorFilters(authors, base, 20);

    expect(groups).toHaveLength(1);
    expect(groups[0]).toHaveLength(2);
    expect(groups[0][0].authors).toHaveLength(100);
    expect(groups[0][1].authors).toHaveLength(1);
    expect(groups[0][0].limit).toBe(20); // ceil(40/2)
    expect(groups[0][1].limit).toBe(20);
  });

  it('1000 authors: two full groups of 5 filters each', () => {
    const authors = Array.from({ length: 1000 }, (_, i) => pk(i));
    const groups = splitAuthorFilters(authors, base, 20);

    expect(groups).toHaveLength(2);
    expect(groups[0]).toHaveLength(5);
    expect(groups[1]).toHaveLength(5);
    const totalAuthors = groups.flat().reduce((n, f) => n + (f.authors as string[]).length, 0);
    expect(totalAuthors).toBe(1000);
    expect(groups[0][0].limit).toBe(4); // ceil(40/10)
  });

  it('1001 authors: truncated to the same 1000-author shape as exactly 1000', () => {
    const authors = Array.from({ length: 1001 }, (_, i) => pk(i));
    const groups = splitAuthorFilters(authors, base, 20);

    expect(groups).toHaveLength(2);
    expect(groups[0]).toHaveLength(5);
    expect(groups[1]).toHaveLength(5);
    const totalAuthors = groups.flat().reduce((n, f) => n + (f.authors as string[]).length, 0);
    expect(totalAuthors).toBe(1000);
    // The 1001st author (index 1000) never appears in any filter.
    expect(groups.flat().some((f) => (f.authors as string[]).includes(pk(1000)))).toBe(false);
  });
});

function fakeEvent(overrides: Partial<Event> & { pubkey: string; created_at: number }): Event {
  return {
    id: `id-${overrides.pubkey}-${overrides.created_at}`,
    sig: 'sig',
    kind: 3,
    content: '',
    tags: [],
    ...overrides,
  } as Event;
}

describe('fetchFollowLists', () => {
  it('chunks authors into groups of at most 100', async () => {
    const pubkeys = Array.from({ length: 250 }, (_, i) => pk(i));
    const calls: Record<string, unknown>[] = [];
    const relay: RelayClient = {
      publish: async () => 0,
      fetch: async () => [],
      read: async (filter) => {
        calls.push(filter);
        return { events: [], answeredBy: 1 };
      },
    };

    await fetchFollowLists(relay, pubkeys);

    expect(calls).toHaveLength(3);
    expect((calls[0].authors as string[])).toHaveLength(100);
    expect((calls[1].authors as string[])).toHaveLength(100);
    expect((calls[2].authors as string[])).toHaveLength(50);
  });

  it('never runs more than 5 chunks concurrently', async () => {
    const pubkeys = Array.from({ length: 1200 }, (_, i) => pk(i)); // 12 chunks
    let inFlight = 0;
    let maxInFlight = 0;
    const relay: RelayClient = {
      publish: async () => 0,
      fetch: async () => [],
      read: async () => {
        inFlight++;
        maxInFlight = Math.max(maxInFlight, inFlight);
        await new Promise((r) => setTimeout(r, 5));
        inFlight--;
        return { events: [], answeredBy: 1 };
      },
    };

    await fetchFollowLists(relay, pubkeys);

    expect(maxInFlight).toBeLessThanOrEqual(5);
    expect(maxInFlight).toBeGreaterThan(1); // actually exercised concurrency
  });

  it('keeps the newest kind:3 per author', async () => {
    const author = pk(1);
    const relay: RelayClient = {
      publish: async () => 0,
      fetch: async () => [],
      read: async () => ({
        events: [
          fakeEvent({ pubkey: author, created_at: 100, tags: [['p', pk(50)]] }),
          fakeEvent({ pubkey: author, created_at: 200, tags: [['p', pk(60)]] }),
        ],
        answeredBy: 2,
      }),
    };

    const { lists, answered } = await fetchFollowLists(relay, [author]);

    expect(answered).toBe(true);
    expect(lists.get(author)).toEqual([pk(60)]);
  });

  it('one failed chunk does not lose the others', async () => {
    const pubkeys = Array.from({ length: 150 }, (_, i) => pk(i)); // 2 chunks
    const relay: RelayClient = {
      publish: async () => 0,
      fetch: async () => [],
      read: async (filter) => {
        const authors = filter.authors as string[];
        if (authors[0] === pubkeys[0]) throw new Error('relay exploded');
        return {
          events: [fakeEvent({ pubkey: authors[0], created_at: 1, tags: [['p', pk(999)]] })],
          answeredBy: 1,
        };
      },
    };

    const { lists, answered } = await fetchFollowLists(relay, pubkeys);

    expect(answered).toBe(true);
    expect(lists.get(pubkeys[0])).toBeUndefined();
    expect(lists.get(pubkeys[100])).toEqual([pk(999)]);
  });

  it('answered is false when no relay responds at all', async () => {
    const relay: RelayClient = {
      publish: async () => 0,
      fetch: async () => [],
      read: async () => {
        throw new Error('network down');
      },
    };

    const { lists, answered } = await fetchFollowLists(relay, [pk(1), pk(2)]);

    expect(answered).toBe(false);
    expect(lists.size).toBe(0);
  });

  it('gives up on a chunk after 8s without losing other chunks', async () => {
    vi.useFakeTimers();
    try {
      const slow = pk(0);
      const fast = pk(100);
      // 101 pubkeys: index 0 (slow) falls in chunk 0, index 100 (fast) is
      // alone in chunk 1 -- two separate `read` calls.
      const pubkeys = Array.from({ length: 101 }, (_, i) => pk(i));
      const relay: RelayClient = {
        publish: async () => 0,
        fetch: async () => [],
        read: async (filter) => {
          const authors = filter.authors as string[];
          if (authors.includes(slow)) {
            return new Promise(() => {}); // never resolves
          }
          return {
            events: [fakeEvent({ pubkey: fast, created_at: 1, tags: [['p', pk(999)]] })],
            answeredBy: 1,
          };
        },
      };

      const promise = fetchFollowLists(relay, pubkeys);
      await vi.advanceTimersByTimeAsync(8_001);
      const { lists, answered } = await promise;

      expect(lists.get(fast)).toEqual([pk(999)]);
      expect(answered).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('isWotCacheFresh', () => {
  const NOW = 1_700_000_000_000;
  const hundred = Array.from({ length: 100 }, (_, n) => pk(n + 1));

  it('lasts a day, whatever order the follows come in', () => {
    expect(isWotCacheFresh(NOW - WOT_CACHE_TTL_MS + 1000, hundred, [...hundred].reverse(), NOW)).toBe(true);
    expect(isWotCacheFresh(NOW - WOT_CACHE_TTL_MS, hundred, hundred, NOW)).toBe(false);
  });

  it('is stale after one follow, one unfollow, or one swapped for another', () => {
    expect(isWotCacheFresh(NOW, hundred, [...hundred, pk(500)], NOW)).toBe(false);
    expect(isWotCacheFresh(NOW, hundred, hundred.slice(1), NOW)).toBe(false);
    expect(isWotCacheFresh(NOW, hundred, [...hundred.slice(1), pk(500)], NOW)).toBe(false);
  });
});

describe('nextPageUntil', () => {
  const chunk = (n: number, oldest: number) => ({ ids: new Set(Array.from({ length: n }, (_, i) => `${oldest}-${i}`)), oldest });
  it('continues from the newest edge among full chunks, else from the oldest post', () => {
    expect(nextPageUntil([chunk(4, 800), chunk(4, 600), chunk(1, 100)], 4, 1000)).toBe(800);
    expect(nextPageUntil([chunk(3, 800), chunk(1, 100)], 4, 1000)).toBe(100);
  });
  it('always moves on, and stays put when nothing came', () => {
    expect(nextPageUntil([chunk(4, 1000)], 4, 1000)).toBe(999);
    expect(nextPageUntil([chunk(0, Infinity)], 4, 1000)).toBe(1000);
  });
});

describe('capDomination', () => {
  /** As it was before it was made quick: counts everything afresh for each entry dropped. */
  function slowly(extras: string[], lists: string[][], minRequired: number): string[] {
    if (lists.length < 2) return extras;

    const listSets = lists.map((list) => new Set(list));
    let current = extras;

    while (current.length > minRequired) {
      let maxIndex = -1;
      let maxCount = 0;
      for (let i = 0; i < listSets.length; i++) {
        let count = 0;
        for (const pk of current) if (listSets[i].has(pk)) count++;
        if (count > maxCount) {
          maxCount = count;
          maxIndex = i;
        }
      }

      if (maxIndex === -1 || maxCount <= current.length / 2) break;

      const dominant = listSets[maxIndex];
      let removeAt = -1;
      for (let i = current.length - 1; i >= 0; i--) {
        if (dominant.has(current[i])) {
          removeAt = i;
          break;
        }
      }
      if (removeAt === -1) break;
      current = [...current.slice(0, removeAt), ...current.slice(removeAt + 1)];
    }

    return current;
  }

  it('drops exactly what the slow way did', () => {
    let seed = 7;
    const random = (n: number) => (seed = (seed * 1103515245 + 12345) % 2147483648) % n;
    for (let round = 0; round < 200; round++) {
      const extras = Array.from({ length: random(60) }, (_, i) => `e${i}`);
      const lists = Array.from({ length: random(8) }, () =>
        Array.from({ length: random(80) }, () => `e${random(70)}`),
      );
      const floor = random(30);
      expect(capDomination(extras, lists, floor)).toEqual(slowly(extras, lists, floor));
    }
  });

  it('is quick with 300 long lists', () => {
    const extras = Array.from({ length: 2000 }, (_, i) => `e${i}`);
    const lists = [extras, ...Array.from({ length: 299 }, (_, l) => extras.filter((_, i) => i < 3 && (i + l) % 7 === 0).concat(Array.from({ length: 5000 }, (_, i) => `x${l}-${i}`)))];
    const began = performance.now();
    capDomination(extras, lists, 30);
    expect(performance.now() - began).toBeLessThan(1500);
  });
});
