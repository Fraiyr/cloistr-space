/**
 * @fileoverview Live join and leave requests: one's own for every project, and
 * everybody's for the projects one decides about. See membershipRequests.ts.
 *
 * The second is watched once for the whole app (MembershipWishesProvider), so the
 * bell, the notifications page and a project's Members tab always agree.
 */

import { createContext, useContext, useEffect, useMemo, useState } from 'react';
import type { NDKFilter } from '@nostr-dev-kit/ndk';
import { useNdk, subscribeStream, type NDKEvent } from '@/services/nostr';
import { useAuthStore } from '@/stores/authStore';
import { newestWishes, parseWish, REQUEST_KINDS, type MembershipWish, type OpenWishes } from './membershipRequests';

const LIMIT = 500;
/** Relays cap the filters of one question, so more go out as several. */
const FILTERS_PER_QUESTION = 10;
const NONE: ReadonlyMap<string, MembershipWish> = new Map();

/** Wishes that match, while `filterKey` (the filters as JSON) stays the same. Empty asks nothing. */
function useWishes(filterKey: string): ReadonlyMap<string, MembershipWish> {
  const { subscribe, service, isConnected } = useNdk();
  const [found, setFound] = useState<{ key: string; wishes: ReadonlyMap<string, MembershipWish> }>({ key: '', wishes: NONE });

  useEffect(() => {
    if (!filterKey || !subscribe || !isConnected) return;
    const ask = (filters: NDKFilter[]) => subscribeStream(
      subscribe,
      filters,
      {
        onEvent: (event: NDKEvent) => {
          const wish = parseWish({
            id: event.id, pubkey: event.pubkey, kind: event.kind, created_at: event.created_at,
            tags: event.tags, content: event.content, sig: event.sig,
          });
          if (!wish) return;
          setFound((prev) => ({
            key: filterKey,
            wishes: new Map(prev.key === filterKey ? prev.wishes : NONE).set(wish.id, wish),
          }));
        },
      },
      { closeOnEose: false, relaySet: service?.getOwnRelaySet() },
    );
    const all = JSON.parse(filterKey) as NDKFilter[];
    const subs = Array.from({ length: Math.ceil(all.length / FILTERS_PER_QUESTION) }, (_, n) =>
      ask(all.slice(n * FILTERS_PER_QUESTION, (n + 1) * FILTERS_PER_QUESTION)),
    );
    return () => subs.forEach((sub) => sub?.stop());
  }, [filterKey, subscribe, service, isConnected]);

  return found.key === filterKey ? found.wishes : NONE;
}

/** What the reader last said about each project, by project id. */
export function useMyWishes(): ReadonlyMap<string, MembershipWish> {
  const { pubkey } = useAuthStore();
  const wishes = useWishes(pubkey ? JSON.stringify([{ kinds: REQUEST_KINDS, authors: [pubkey], limit: LIMIT }]) : '');
  return useMemo(
    () => newestWishes([...wishes.values()].filter((w) => w.pubkey === pubkey), 'groupId'),
    [wishes, pubkey],
  );
}

/** What people asked of these projects, a filter each, so a flood at one hides nothing of another. */
export function useWishesFor(groupIds: readonly string[]): ReadonlyMap<string, MembershipWish> {
  const key = [...groupIds].sort().map((id) => ({ kinds: REQUEST_KINDS, '#h': [id], limit: LIMIT }));
  return useWishes(key.length > 0 ? JSON.stringify(key) : '');
}

export interface ProjectWishes extends OpenWishes {
  name: string;
}

export interface WishDesk {
  /** Undecided requests, by project id; only projects that have any. */
  projects: ReadonlyMap<string, ProjectWishes>;
  /** Undecided and not yet seen, for the bell. */
  unseen: number;
  markSeen: () => void;
  /** Added, removed or ignored: this person's requests so far are dealt with, on all the owner's devices. */
  settle: (groupId: string, pubkey: string) => void;
  /** Asks the record once more, right before acting: a page cut off for a while may have missed a decision. */
  stillOpen: (groupId: string, pubkey: string) => Promise<boolean>;
  /** Why one that was dealt with may show again elsewhere. */
  error: string | null;
}

export const NO_WISHES: WishDesk = { projects: new Map(), unseen: 0, markSeen: () => {}, settle: () => {}, stillOpen: async () => true, error: null };
export const WishDeskContext = createContext<WishDesk>(NO_WISHES);
export const useWishDesk = () => useContext(WishDeskContext);
