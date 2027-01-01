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
const NONE: ReadonlyMap<string, MembershipWish> = new Map();

/** Wishes that match, while `filterKey` (the filters as JSON) stays the same. Empty asks nothing. */
function useWishes(filterKey: string): ReadonlyMap<string, MembershipWish> {
  const { subscribe, service, isConnected } = useNdk();
  const [found, setFound] = useState<{ key: string; wishes: ReadonlyMap<string, MembershipWish> }>({ key: '', wishes: NONE });

  useEffect(() => {
    if (!filterKey || !subscribe || !isConnected) return;
    const sub = subscribeStream(
      subscribe,
      JSON.parse(filterKey) as NDKFilter[],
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
    return () => sub?.stop();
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

/** At most this many projects at once: relays cap the filters of one question. */
const MAX_PROJECTS = 10;

/** What people asked of these projects, a question each, so a flood at one hides nothing of another. */
export function useWishesFor(groupIds: readonly string[]): ReadonlyMap<string, MembershipWish> {
  const key = [...groupIds].sort().slice(0, MAX_PROJECTS).map((id) => ({ kinds: REQUEST_KINDS, '#h': [id], limit: LIMIT }));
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
  /** Added or removed: this person's requests so far are dealt with. */
  settle: (groupId: string, pubkey: string) => void;
  /** Dealt with by doing nothing, on all the owner's devices. */
  ignore: (groupId: string, pubkey: string) => void;
  /** Why an ignored request may show again elsewhere. */
  error: string | null;
}

export const NO_WISHES: WishDesk = { projects: new Map(), unseen: 0, markSeen: () => {}, settle: () => {}, ignore: () => {}, error: null };
export const WishDeskContext = createContext<WishDesk>(NO_WISHES);
export const useWishDesk = () => useContext(WishDeskContext);
