/**
 * @fileoverview The web-of-trust author set for the signed-in person, kept
 * current: saved copy first, recomputed behind it when stale or when the person
 * follows or unfollows anyone. Current follows are always in it.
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
import { computeWotAuthors, fetchFollowLists, isWotCacheFresh, withCurrentFollows } from './wotGraph';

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
  /** The person's own list. 'unread' is not 'empty': nothing may say they follow nobody. */
  contacts: 'loading' | 'ready' | 'unread';
  refresh: () => void;
}

interface Held {
  owner: string;
  authors: string[];
  mutuals: Map<string, number>;
  toppedUp: boolean;
  usedFallback: boolean;
  /** Whom the person followed when this was made. */
  follows: string[];
  computedAt: number;
  /** False when no relay answered, so it may be tried again but never saved. */
  answered: boolean;
}

const NO_MUTUALS = new Map<string, number>();

/** The same array for as long as it names the same people: a new one reopens the feed. */
function useStableList(list: string[]): string[] {
  const key = list.join(' ');
  return useMemo(() => (key ? key.split(' ') : []), [key]);
}

export function useWotAuthors(enabled: boolean): WotAuthors {
  const { relay } = useHeadlessAdapters();
  const { pubkey } = useAuthStore();
  const { contacts, loadedFor } = useContactsStore();

  const [held, setHeld] = useState<Held | null>(null);
  const [cacheReadFor, setCacheReadFor] = useState<string | null>(null);
  const [gaveUpWaitingFor, setGaveUpWaitingFor] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);

  const following = useStableList(
    Array.from(contacts.values()).filter((c) => c.isFollowing).map((c) => c.pubkey),
  );
  const unfollowed = useStableList(
    Array.from(contacts.values()).filter((c) => !c.isFollowing).map((c) => c.pubkey),
  );
  const mine = held && held.owner === pubkey ? held : null;
  const contactsState = !pubkey ? 'loading' : loadedFor === pubkey ? 'ready' : gaveUpWaitingFor === pubkey ? 'unread' : 'loading';

  useEffect(() => {
    if (!enabled || !pubkey || cacheReadFor === pubkey) return;
    let cancelled = false;
    void loadWotSet(pubkey).then((saved) => {
      if (cancelled) return;
      if (saved) {
        // Made by an older version: it does not say whom it was made for.
        const follows = saved.follows ?? [];
        setHeld((prev) =>
          prev?.owner === pubkey ? prev : { ...saved, follows, owner: pubkey, mutuals: new Map(saved.mutuals), answered: true },
        );
      }
      setCacheReadFor(pubkey);
    });
    return () => {
      cancelled = true;
    };
  }, [enabled, pubkey, cacheReadFor]);

  useEffect(() => {
    if (!pubkey || loadedFor === pubkey) return;
    const timer = setTimeout(() => setGaveUpWaitingFor(pubkey), CONTACTS_WAIT_MS);
    return () => clearTimeout(timer);
  }, [pubkey, loadedFor]);

  // Without the person's own list there is nothing to improve a held set with.
  const settled =
    mine !== null && (contactsState === 'unread' || isWotCacheFresh(mine.computedAt, mine.follows, following));

  useEffect(() => {
    if (!enabled || !pubkey || !relay || contactsState === 'loading' || cacheReadFor !== pubkey || settled) return;
    let cancelled = false;
    void fetchFollowLists(relay, following).then(({ lists, answered }) => {
      if (cancelled) return;
      // Someone deliberately unfollowed does not come back as a suggestion.
      const gone = new Set(unfollowed);
      const wanted = new Map([...lists].map(([who, list]) => [who, list.filter((p) => !gone.has(p))]));
      const set = computeWotAuthors(pubkey, following, wanted, WOT_SEED.filter((p) => !gone.has(p)));
      const next = {
        authors: set.authors,
        mutuals: set.mutuals,
        toppedUp: set.toppedUp,
        usedFallback: set.usedFallback,
        follows: following,
        computedAt: Date.now(),
      };
      // Nothing had to be asked for someone who follows nobody.
      const known = answered || following.length === 0;
      setHeld((prev) => {
        // Keep a good older set over one made without any relay's answer.
        if (!known && prev?.owner === pubkey && prev.answered) return prev;
        return { ...next, owner: pubkey, answered: known };
      });
      // Not saved from a guess at the follow list either.
      if (known && contactsState === 'ready') void saveWotSet({ pubkey, ...next, mutuals: [...next.mutuals] });
    });
    return () => {
      cancelled = true;
    };
  }, [enabled, pubkey, relay, contactsState, cacheReadFor, settled, following, unfollowed, attempt]);

  const refresh = useCallback(() => {
    // A good set stays on screen while it is made again.
    setHeld((prev) => (prev?.answered ? { ...prev, computedAt: 0 } : null));
    setAttempt((n) => n + 1);
  }, []);

  const authors = useStableList(
    !mine
      ? following
      : // Until the list is read, an empty one says nothing about who was unfollowed.
        contactsState !== 'ready'
        ? mine.authors
        : withCurrentFollows(mine, following).filter((p) => !unfollowed.includes(p)),
  );

  return {
    authors,
    mutuals: mine?.mutuals ?? NO_MUTUALS,
    status: !mine ? 'loading' : mine.answered ? 'ready' : 'unreachable',
    toppedUp: mine?.toppedUp ?? false,
    usedFallback: mine?.usedFallback ?? false,
    contacts: contactsState,
    refresh,
  };
}
