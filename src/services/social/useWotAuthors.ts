/**
 * @fileoverview The web-of-trust author set for the signed-in person, kept
 * current: saved copy first, recomputed behind it when stale.
 *
 * Until something better is known the set is the person's own follows, so the
 * feed starts at once and widens. A result is only ever used for the account
 * it was computed for, and only saved when a relay actually answered: "nobody
 * answered" must not be remembered for a day as "nobody follows anyone".
 */

import { useCallback, useEffect, useMemo, useState } from 'react';
import { useHeadlessAdapters } from '@/services/nostr';
import { useAuthStore } from '@/stores/authStore';
import { useContactsStore } from '@/stores/contactsStore';
import { loadWotSet, saveWotSet } from '@/services/cache';
import { WOT_SEED } from '@/config/wotSeed';
import { computeWotAuthors, fetchFollowLists, isWotCacheFresh } from './wotGraph';

/** How long to wait for the person's own follow list before going on without it. */
export const CONTACTS_WAIT_MS = 10_000;

export interface WotAuthors {
  /** Follows first. Empty only while loading, or with no follows and no starter list. */
  authors: string[];
  /** How many of the person's follows follow each author. */
  mutuals: Map<string, number>;
  status: 'loading' | 'ready' | 'unreachable';
  toppedUp: boolean;
  usedFallback: boolean;
  refresh: () => void;
}

interface Held {
  owner: string;
  authors: string[];
  mutuals: Map<string, number>;
  toppedUp: boolean;
  usedFallback: boolean;
  followCount: number;
  computedAt: number;
  /** False when no relay answered, so it may be tried again but never saved. */
  answered: boolean;
}

const NO_MUTUALS = new Map<string, number>();

const sameList = (a: string[], b: string[]) => a.length === b.length && a.every((x, i) => x === b[i]);

export function useWotAuthors(enabled: boolean): WotAuthors {
  const { relay } = useHeadlessAdapters();
  const { pubkey } = useAuthStore();
  const { contacts, loadedFor } = useContactsStore();

  const [held, setHeld] = useState<Held | null>(null);
  const [cacheReadFor, setCacheReadFor] = useState<string | null>(null);
  const [gaveUpWaitingFor, setGaveUpWaitingFor] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);

  const following = useMemo(
    () => Array.from(contacts.values()).filter((c) => c.isFollowing).map((c) => c.pubkey),
    [contacts],
  );
  const mine = held && held.owner === pubkey ? held : null;
  const contactsKnown = Boolean(pubkey) && (loadedFor === pubkey || gaveUpWaitingFor === pubkey);

  useEffect(() => {
    if (!enabled || !pubkey || cacheReadFor === pubkey) return;
    let cancelled = false;
    void loadWotSet(pubkey).then((saved) => {
      if (cancelled) return;
      if (saved) {
        setHeld((prev) =>
          prev?.owner === pubkey ? prev : { ...saved, owner: pubkey, mutuals: new Map(saved.mutuals), answered: true },
        );
      }
      setCacheReadFor(pubkey);
    });
    return () => {
      cancelled = true;
    };
  }, [enabled, pubkey, cacheReadFor]);

  useEffect(() => {
    if (!enabled || !pubkey || loadedFor === pubkey) return;
    const timer = setTimeout(() => setGaveUpWaitingFor(pubkey), CONTACTS_WAIT_MS);
    return () => clearTimeout(timer);
  }, [enabled, pubkey, loadedFor]);

  const settled = mine !== null && isWotCacheFresh(mine.computedAt, mine.followCount, following.length);

  useEffect(() => {
    if (!enabled || !pubkey || !relay || !contactsKnown || cacheReadFor !== pubkey || settled) return;
    let cancelled = false;
    void fetchFollowLists(relay, following).then(({ lists, answered }) => {
      if (cancelled) return;
      const set = computeWotAuthors(pubkey, following, lists, WOT_SEED);
      const next = {
        authors: set.authors,
        mutuals: set.mutuals,
        toppedUp: set.toppedUp,
        usedFallback: set.usedFallback,
        followCount: following.length,
        computedAt: Date.now(),
      };
      // Nothing had to be asked for someone who follows nobody.
      const known = answered || following.length === 0;
      setHeld((prev) => {
        const before = prev?.owner === pubkey ? prev : null;
        // Keep a good older set over one made without any relay's answer.
        if (!known && before?.answered) return { ...before, computedAt: next.computedAt, followCount: next.followCount };
        // Same people, same array: a new identity would reopen the feed.
        const authors = before && sameList(before.authors, next.authors) ? before.authors : next.authors;
        return { ...next, authors, owner: pubkey, answered: known };
      });
      // Not saved from a guess at the follow list either.
      if (known && loadedFor === pubkey) void saveWotSet({ pubkey, ...next, mutuals: [...next.mutuals] });
    });
    return () => {
      cancelled = true;
    };
  }, [enabled, pubkey, relay, contactsKnown, cacheReadFor, settled, following, loadedFor, attempt]);

  const refresh = useCallback(() => {
    setHeld((prev) => (prev && !prev.answered ? null : prev));
    setAttempt((n) => n + 1);
  }, []);

  return {
    authors: mine?.authors ?? following,
    mutuals: mine?.mutuals ?? NO_MUTUALS,
    status: !mine ? 'loading' : mine.answered ? 'ready' : 'unreachable',
    toppedUp: mine?.toppedUp ?? false,
    usedFallback: mine?.usedFallback ?? false,
    refresh,
  };
}
