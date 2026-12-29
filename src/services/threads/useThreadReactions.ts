/**
 * @fileoverview Reactions to one opened public thread, to order its replies.
 *
 * Asked for only while the thread is open. Signatures are checked here: the
 * order would otherwise be anyone's to set with made-up reactions.
 */

import { useEffect, useMemo, useState } from 'react';
import type { NDKFilter } from '@nostr-dev-kit/ndk';
import { useNdk, subscribeStream, type NDKEvent } from '@/services/nostr';
import { verifyFresh } from '../nostr/verifyFresh';
import type { Reaction } from './replyRanking';

const REACTION_KIND = 7;
const IDS_PER_FILTER = 100;
/** Beyond this the oldest replies are ordered by time alone. */
const MAX_IDS = 500;

/** `ids`: the thread root and its replies, oldest first. */
export function useThreadReactions(ids: string[]): Reaction[] {
  const { subscribe, isConnected } = useNdk();
  const [byEvent, setByEvent] = useState<Map<string, Reaction>>(new Map());
  const idsKey = useMemo(() => [...new Set(ids)].slice(-MAX_IDS).sort().join(','), [ids]);

  useEffect(() => {
    if (!subscribe || !isConnected || !idsKey) return;
    const all = idsKey.split(',');
    const wanted = new Set(all);
    const filters: NDKFilter[] = [];
    for (let i = 0; i < all.length; i += IDS_PER_FILTER) {
      filters.push({ kinds: [REACTION_KIND], '#e': all.slice(i, i + IDS_PER_FILTER) });
    }
    const sub = subscribeStream(subscribe, filters, {
      onEvent: (event: NDKEvent) => {
        // NIP-25: the last e tag is what is reacted to.
        const targetId = event.tags.filter((t) => t[0] === 'e').pop()?.[1];
        if (event.kind !== REACTION_KIND || !targetId || !wanted.has(targetId) || !event.sig) return;
        const createdAt = event.created_at ?? 0;
        const { id, pubkey, content, tags, sig } = event;
        if (!verifyFresh({ id, pubkey, content, tags, sig, kind: REACTION_KIND, created_at: createdAt })) return;
        setByEvent((prev) => (prev.has(id) ? prev : new Map(prev).set(id, { targetId, pubkey, content, createdAt })));
      },
    });
    return () => sub?.stop();
  }, [subscribe, isConnected, idsKey]);

  return useMemo(() => [...byEvent.values()], [byEvent]);
}
