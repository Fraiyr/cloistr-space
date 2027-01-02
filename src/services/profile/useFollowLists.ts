/**
 * @fileoverview Who a person follows, and who is known to follow them.
 *
 * Following is exact: it is the person's own newest list. Followers cannot be:
 * nobody holds the full count, so this is the number of people whose lists
 * these relays returned, and the screen says "at least" when it hit the limit.
 */

import { useEffect, useMemo, useState } from 'react';
import type { NDKFilter } from '@nostr-dev-kit/ndk';
import { useNdk, subscribeStream, type NDKEvent } from '@/services/nostr';
import { useIsChosen } from '@/services/social/strangerMedia';

const CONTACTS_KIND = 3;
export const FOLLOWERS_LIMIT = 500;
const HEX64 = /^[0-9a-f]{64}$/;

export interface FollowLists {
  /** Null until known: no list seen is not the same as following nobody. */
  following: string[] | null;
  followers: string[];
  /** There may be more followers than were asked for. */
  followersCapped: boolean;
  settled: boolean;
}

/** Key the calling component by pubkey: this keeps one person's lists only. */
export function useFollowLists(pubkey: string): FollowLists {
  const { subscribe, isConnected, service } = useNdk();
  const chosen = useIsChosen(pubkey);
  const [own, setOwn] = useState<{ at: number; list: string[] } | null>(null);
  const [newest, setNewest] = useState<Map<string, { at: number; follows: boolean }>>(new Map());
  const [settled, setSettled] = useState(false);

  useEffect(() => {
    if (!subscribe || !isConnected) return;
    // By author alone NDK would ask the relays this person picked, which would learn
    // who looks at them. Only for someone the reader chose.
    const known = service?.getKnownRelaySet();
    if (!chosen && !known) return;
    const lists = subscribeStream(subscribe, [{ kinds: [CONTACTS_KIND], authors: [pubkey] } as NDKFilter], {
      onEvent: (event: NDKEvent) => {
        if (event.pubkey !== pubkey) return;
        const at = event.created_at ?? 0;
        const list = [...new Set(event.tags.filter((t) => t[0] === 'p' && HEX64.test(t[1] ?? '')).map((t) => t[1]))];
        setOwn((prev) => (prev && prev.at >= at ? prev : { at, list }));
      },
    }, { closeOnEose: false, relaySet: chosen ? undefined : known });
    const fans = subscribeStream(
      subscribe,
      [{ kinds: [CONTACTS_KIND], '#p': [pubkey], limit: FOLLOWERS_LIMIT } as NDKFilter],
      {
        onEvent: (event: NDKEvent) => {
          const at = event.created_at ?? 0;
          const follows = event.tags.some((t) => t[0] === 'p' && t[1] === pubkey);
          setNewest((prev) => {
            const held = prev.get(event.pubkey);
            return held && held.at >= at ? prev : new Map(prev).set(event.pubkey, { at, follows });
          });
        },
        onEose: () => setSettled(true),
      },
      { closeOnEose: false, relaySet: known },
    );
    return () => {
      lists.stop();
      fans.stop();
    };
  }, [subscribe, isConnected, service, chosen, pubkey]);

  const followers = useMemo(() => [...newest].filter(([, v]) => v.follows).map(([pk]) => pk), [newest]);
  return { following: own?.list ?? null, followers, followersCapped: followers.length >= FOLLOWERS_LIMIT, settled };
}
