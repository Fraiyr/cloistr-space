/**
 * @fileoverview Who the web-of-trust feed should ask for: compute, fetch, and
 * chunk the author set. Pure where possible; the one network call
 * (fetchFollowLists) takes a RelayClient, not NDK, so it needs no React.
 *
 * computeWotAuthors expands "my follows" into "my follows plus the people
 * several of them also follow" -- a cheap, two-hop approximation of trust
 * without a real graph walk. The threshold on how many of a follow's lists
 * must name a candidate (N) scales with how many lists were actually found,
 * so a handful of follows does not require unanimous agreement to produce
 * anything, while hundreds of follows need more than one voice before a
 * stranger is admitted.
 */

import type { NDKFilter } from '@nostr-dev-kit/ndk';
import type { Event } from 'nostr-tools';
import type { RelayClient } from '../headless';

/** Minimum size of the "extra" (non-followed) author set, before falling back. */
const MIN_EXTRAS = 30;

/** Total authors (follows + extras) never exceeds this. */
const MAX_AUTHORS = 1000;

const HEX_PUBKEY_RE = /^[0-9a-f]{64}$/;

function isValidHexPubkey(pubkey: string): boolean {
  return HEX_PUBKEY_RE.test(pubkey);
}

/** Valid, deduped (first occurrence kept), `me` excluded. Order preserved. */
function sanitizePubkeys(pubkeys: string[], me: string): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const pk of pubkeys) {
    if (!isValidHexPubkey(pk) || pk === me || seen.has(pk)) continue;
    seen.add(pk);
    result.push(pk);
  }
  return result;
}

/** How many of a follow's lists must name a candidate, given how many lists were found. */
function thresholdFor(listsFound: number): number {
  if (listsFound < 10) return 1;
  if (listsFound < 50) return 2;
  return 3;
}

/** How many lists mention each candidate pubkey. Each list counts a pubkey at most once. */
function countMentions(lists: string[][]): Map<string, number> {
  const counts = new Map<string, number>();
  for (const list of lists) {
    for (const pk of list) {
      counts.set(pk, (counts.get(pk) ?? 0) + 1);
    }
  }
  return counts;
}

/** Candidates meeting `threshold`, excluding already-followed, ordered by count desc then pubkey asc. */
function extrasAtThreshold(
  counts: Map<string, number>,
  threshold: number,
  followSet: Set<string>,
): string[] {
  const candidates: string[] = [];
  for (const [pk, count] of counts) {
    if (count < threshold || followSet.has(pk)) continue;
    candidates.push(pk);
  }
  candidates.sort((a, b) => {
    const ca = counts.get(a) ?? 0;
    const cb = counts.get(b) ?? 0;
    if (ca !== cb) return cb - ca;
    return a < b ? -1 : a > b ? 1 : 0;
  });
  return candidates;
}

/**
 * At N=1 with 2+ lists, no single follow's list may supply more than half of
 * `extras`, unless trimming down to that would leave fewer than `minRequired`.
 *
 * Trims the lowest-ranked (least-mentioned, so least informative) extra
 * attributable to whichever follow currently supplies the most, repeating
 * until no follow dominates or the floor is reached. Exported for its test.
 */
export function capDomination(extras: string[], lists: string[][], minRequired: number): string[] {
  if (lists.length < 2) return extras;

  // Kept up to date as entries go, instead of counted afresh each time: with
  // 300 long lists that took seconds.
  const place = new Map(extras.map((pk, i) => [pk, i]));
  const suppliers: number[][] = extras.map(() => []);
  const supplied = lists.map((list, l) => {
    const at = [...new Set(list)].flatMap((pk) => place.get(pk) ?? []).sort((a, b) => a - b);
    for (const i of at) suppliers[i].push(l);
    return at;
  });
  const counts = supplied.map((at) => at.length);
  const gone = new Set<number>();

  while (extras.length - gone.size > minRequired) {
    let most = 0;
    for (let l = 1; l < counts.length; l++) if (counts[l] > counts[most]) most = l;
    if (counts[most] <= (extras.length - gone.size) / 2) break;

    // The lowest-ranked one still there. Whatever another list lost stays gone.
    let last = supplied[most].pop()!;
    while (gone.has(last)) last = supplied[most].pop()!;
    gone.add(last);
    for (const l of suppliers[last]) counts[l]--;
  }

  return extras.filter((_, i) => !gone.has(i));
}

/** Fill `extras` up to `need` more entries from `seed`, skipping anything already present. */
function pickFromSeed(seed: string[], need: number, exclude: Set<string>, me: string): string[] {
  if (need <= 0) return [];
  const taken = new Set(exclude);
  const picked: string[] = [];
  for (const pk of seed) {
    if (picked.length >= need) break;
    if (!isValidHexPubkey(pk) || pk === me || taken.has(pk)) continue;
    taken.add(pk);
    picked.push(pk);
  }
  return picked;
}

export interface WotComputeResult {
  authors: string[];
  /** How many of the follow-lists name each author in `authors`. Omits zeros. */
  mutuals: Map<string, number>;
  /** Fraction of follows whose list was found, 0..1. */
  coverage: number;
  /** Extras were padded out from the seed because follow-lists did not supply 30. */
  toppedUp: boolean;
  /** No follows at all; `authors` is the seed alone. */
  usedFallback: boolean;
}

/**
 * Expand `following` into the author set for the WoT feed.
 *
 * `listsByFollow` maps a follow's pubkey to the pubkeys THEY follow (their
 * kind:3), when it was found. A follow present in `following` but absent from
 * this map means its list could not be fetched -- different from a follow
 * whose list was fetched and is empty, which IS present with `[]`.
 */
export function computeWotAuthors(
  me: string,
  following: string[],
  listsByFollow: Map<string, string[]>,
  seed: string[],
): WotComputeResult {
  const validFollowing = sanitizePubkeys(following, me);

  if (validFollowing.length === 0) {
    const seedAuthors = sanitizePubkeys(seed, me);
    return {
      authors: seedAuthors,
      mutuals: new Map(),
      coverage: 0,
      toppedUp: false,
      usedFallback: true,
    };
  }

  const cappedFollows =
    validFollowing.length > MAX_AUTHORS ? validFollowing.slice(-MAX_AUTHORS) : validFollowing;
  const followSet = new Set(validFollowing);
  const remainingSlots = Math.max(0, MAX_AUTHORS - cappedFollows.length);

  const listsFound: string[][] = [];
  for (const follow of validFollowing) {
    const list = listsByFollow.get(follow);
    if (list !== undefined) listsFound.push(sanitizePubkeys(list, me));
  }
  const coverage = listsFound.length / validFollowing.length;

  if (listsFound.length === 0) {
    const topUp = pickFromSeed(seed, MIN_EXTRAS, followSet, me).slice(0, remainingSlots);
    return {
      authors: [...cappedFollows, ...topUp],
      mutuals: new Map(),
      coverage: 0,
      toppedUp: topUp.length > 0,
      usedFallback: false,
    };
  }

  const counts = countMentions(listsFound);
  let threshold = thresholdFor(listsFound.length);
  let extras = extrasAtThreshold(counts, threshold, followSet);

  while (extras.length < MIN_EXTRAS && threshold > 1) {
    threshold--;
    extras = extrasAtThreshold(counts, threshold, followSet);
  }

  if (threshold === 1) {
    // Twice what can be used is plenty to choose from, and keeps the trimming
    // below quick when one list names thousands of people.
    extras = capDomination(extras.slice(0, MAX_AUTHORS * 2), listsFound, MIN_EXTRAS);
  }

  let toppedUp = false;
  if (extras.length < MIN_EXTRAS) {
    const topUp = pickFromSeed(seed, MIN_EXTRAS - extras.length, new Set([...followSet, ...extras]), me);
    if (topUp.length > 0) toppedUp = true;
    extras = [...extras, ...topUp];
  }

  extras = extras.slice(0, remainingSlots);

  const authors = [...cappedFollows, ...extras];
  const mutuals = new Map<string, number>();
  for (const author of authors) {
    const count = counts.get(author);
    if (count) mutuals.set(author, count);
  }

  return { authors, mutuals, coverage, toppedUp, usedFallback: false };
}

// ---- Fetching follow lists -------------------------------------------------

/** Authors per kind:3 filter. */
const AUTHORS_PER_FETCH_CHUNK = 100;
/** Chunks allowed to be in flight at once. */
const MAX_CONCURRENT_CHUNKS = 5;
/** Give up on a single chunk after this long; other chunks are unaffected. */
const CHUNK_TIMEOUT_MS = 8_000;

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`timed out after ${ms}ms`)), ms);
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (err) => {
        clearTimeout(timer);
        reject(err instanceof Error ? err : new Error(String(err)));
      },
    );
  });
}

const CONTACT_LIST_KIND = 3;

export interface FetchFollowListsResult {
  /** Follow pubkey -> the pubkeys in their newest kind:3. */
  lists: Map<string, string[]>;
  /** Whether ANY relay answered ANY chunk. False means treat this as unreachable. */
  answered: boolean;
}

/**
 * Fetch each pubkey's kind:3, chunked and rate-limited, and reduce to the
 * newest event per author.
 *
 * Uses `relay.read`, not `relay.fetch`, because an empty result from `fetch`
 * cannot be told apart from "no relay answered" -- and that distinction is
 * exactly what decides whether the caller may cache this result.
 */
export async function fetchFollowLists(
  relay: RelayClient,
  pubkeys: string[],
): Promise<FetchFollowListsResult> {
  const chunks: string[][] = [];
  for (let i = 0; i < pubkeys.length; i += AUTHORS_PER_FETCH_CHUNK) {
    chunks.push(pubkeys.slice(i, i + AUTHORS_PER_FETCH_CHUNK));
  }

  const lists = new Map<string, string[]>();
  let answered = false;

  async function runChunk(chunk: string[]): Promise<void> {
    try {
      if (!relay.read) throw new Error('RelayClient has no read()');
      const { events, answeredBy } = await withTimeout(
        relay.read({ kinds: [CONTACT_LIST_KIND], authors: chunk }),
        CHUNK_TIMEOUT_MS,
      );
      if (answeredBy > 0) answered = true;

      const newest = new Map<string, Event>();
      for (const event of events) {
        if (event.kind !== CONTACT_LIST_KIND) continue;
        const prev = newest.get(event.pubkey);
        if (!prev || event.created_at > prev.created_at) newest.set(event.pubkey, event);
      }
      for (const [pubkey, event] of newest) {
        lists.set(pubkey, event.tags.filter((t) => t[0] === 'p').map((t) => t[1]));
      }
    } catch {
      // One failed or timed-out chunk must not lose the others.
    }
  }

  let nextIndex = 0;
  async function worker(): Promise<void> {
    while (nextIndex < chunks.length) {
      const chunk = chunks[nextIndex++];
      await runChunk(chunk);
    }
  }

  const workerCount = Math.min(MAX_CONCURRENT_CHUNKS, chunks.length);
  await Promise.all(Array.from({ length: workerCount }, () => worker()));

  return { lists, answered };
}

// ---- Chunking authors for a feed subscription ------------------------------

const MAX_AUTHORS_PER_FILTER = 100;
const MAX_FILTERS_PER_GROUP = 5;
const MAX_FILTER_GROUPS = 2;
const MAX_FILTERED_AUTHORS = MAX_AUTHORS_PER_FILTER * MAX_FILTERS_PER_GROUP * MAX_FILTER_GROUPS;

/**
 * Split `authors` into filter groups suitable for a feed subscription: at
 * most 100 authors per filter, at most 5 filters per group, at most 2 groups.
 * An author list longer than that hard cap (1000) is truncated -- the same
 * cap computeWotAuthors already enforces on its own output.
 *
 * Each filter's `limit` is spread from `pageSize` so that, across however
 * many filters there are, the group as a whole asks for roughly 2 pages'
 * worth: `ceil(pageSize * 2 / filterCount)` per filter.
 */
export function splitAuthorFilters(
  authors: string[],
  base: NDKFilter,
  pageSize: number,
): NDKFilter[][] {
  const capped = authors.slice(0, MAX_FILTERED_AUTHORS);
  const chunks: string[][] = [];
  for (let i = 0; i < capped.length; i += MAX_AUTHORS_PER_FILTER) {
    chunks.push(capped.slice(i, i + MAX_AUTHORS_PER_FILTER));
  }

  if (chunks.length === 0) return [];

  const perFilterLimit = Math.ceil((pageSize * 2) / chunks.length);

  const groups: NDKFilter[][] = [];
  for (let i = 0; i < chunks.length; i += MAX_FILTERS_PER_GROUP) {
    const groupChunks = chunks.slice(i, i + MAX_FILTERS_PER_GROUP);
    groups.push(
      groupChunks.map((authorsChunk) => ({
        ...base,
        authors: authorsChunk,
        limit: perFilterLimit,
      })),
    );
  }

  return groups;
}

/** What one author chunk returned for the page being read. */
export interface ChunkPage {
  ids: Set<string>;
  oldest: number;
}

/**
 * Where the next page starts. A chunk that returned its full limit may hold
 * more just below its own oldest post, so the next page starts from the
 * NEWEST such edge: starting from the oldest post received would skip what the
 * busier chunks had left. Posts seen twice are dropped by id.
 */
export function nextPageUntil(chunks: ChunkPage[], limit: number, current: number): number {
  const got = chunks.filter((c) => c.ids.size > 0);
  if (got.length === 0) return current;
  const full = got.filter((c) => c.ids.size >= limit);
  const edge = full.length > 0 ? Math.max(...full.map((c) => c.oldest)) : Math.min(...got.map((c) => c.oldest));
  // Always move, or a second with more posts than the limit would stop paging.
  return edge < current ? edge : current - 1;
}

// ---- Cache freshness --------------------------------------------------------

/** How long a computed author set is considered fresh. */
export const WOT_CACHE_TTL_MS = 24 * 60 * 60 * 1000;

/** Good for a day, and only for exactly the people followed when it was made. */
export function isWotCacheFresh(computedAt: number, followsThen: string[], followsNow: string[], now = Date.now()): boolean {
  if (now - computedAt >= WOT_CACHE_TTL_MS) return false;
  const then = new Set(followsThen);
  return then.size === new Set(followsNow).size && followsNow.every((p) => then.has(p));
}

/**
 * The people to show now, from a set made earlier: everyone followed today,
 * then its extras. Anyone followed then but not today is gone, so an unfollow
 * never waits for the recomputation.
 */
export function withCurrentFollows(set: { authors: string[]; follows: string[] }, followsNow: string[]): string[] {
  const follows = followsNow.slice(-MAX_AUTHORS);
  const skip = new Set([...set.follows, ...followsNow]);
  return [...follows, ...set.authors.filter((p) => !skip.has(p))].slice(0, MAX_AUTHORS);
}
