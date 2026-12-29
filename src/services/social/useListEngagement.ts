/**
 * @fileoverview Replies, reposts and reactions for a list of posts, in one
 * subscription, for screens that do not run the feed.
 */

import { useEffect, useMemo, useState } from 'react';
import type { NDKFilter } from '@nostr-dev-kit/ndk';
import { useNdk, subscribeStream, type NDKEvent } from '@/services/nostr';
import { useAuthStore } from '@/stores/authStore';
import { NOTE_KIND, REACTION_KIND, REPOST_KIND } from '@/types/social';

export interface NoteEngagementSeen {
  replies: number;
  reposts: number;
  reactions: number;
  /** The signed-in person's own event on the note, for undoing it. */
  ownReactionId?: string;
  ownRepostId?: string;
}

export const NOTHING_SEEN: NoteEngagementSeen = { replies: 0, reposts: 0, reactions: 0 };

const MAX_IDS = 100;

interface Seen {
  target: string;
  kind: number;
  pubkey: string;
}

export function useListEngagement(noteIds: string[]): Map<string, NoteEngagementSeen> {
  const { subscribe, isConnected } = useNdk();
  const { pubkey } = useAuthStore();
  const [events, setEvents] = useState<Map<string, Seen>>(new Map());
  const idsKey = useMemo(() => [...new Set(noteIds)].slice(0, MAX_IDS).sort().join(','), [noteIds]);

  useEffect(() => {
    if (!subscribe || !isConnected || !idsKey) return;
    const wanted = new Set(idsKey.split(','));
    const filter: NDKFilter = { kinds: [NOTE_KIND, REPOST_KIND, REACTION_KIND], '#e': [...wanted] };
    const sub = subscribeStream(subscribe, [filter], {
      onEvent: (event: NDKEvent) => {
        const kind = event.kind ?? 0;
        const es = event.tags.filter((t) => t[0] === 'e' && t[3] !== 'mention');
        // A reply answers its "reply" (or else "root") tag; a reaction or
        // repost names its post last.
        const tag = kind === NOTE_KIND ? es.find((t) => t[3] === 'reply') ?? es.find((t) => t[3] === 'root') ?? es.at(-1) : es.at(-1);
        const target = tag?.[1];
        if (!event.id || !target || !wanted.has(target)) return;
        setEvents((prev) => (prev.has(event.id) ? prev : new Map(prev).set(event.id, { target, kind, pubkey: event.pubkey })));
      },
    });
    return () => sub.stop();
  }, [subscribe, isConnected, idsKey]);

  return useMemo(() => {
    const out = new Map<string, NoteEngagementSeen>();
    for (const [id, e] of events) {
      const n = out.get(e.target) ?? { ...NOTHING_SEEN };
      const own = Boolean(pubkey) && e.pubkey === pubkey;
      if (e.kind === NOTE_KIND) n.replies += 1;
      else if (e.kind === REPOST_KIND) {
        n.reposts += 1;
        if (own) n.ownRepostId = id;
      } else {
        n.reactions += 1;
        if (own) n.ownReactionId = id;
      }
      out.set(e.target, n);
    }
    return out;
  }, [events, pubkey]);
}
