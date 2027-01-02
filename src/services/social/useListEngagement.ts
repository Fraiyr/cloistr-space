/**
 * @fileoverview Replies, reposts and reactions for a list of posts, in one
 * question per hundred, for screens that do not run the feed.
 */

import { useCallback, useEffect, useMemo, useState } from 'react';
import type { NDKFilter } from '@nostr-dev-kit/ndk';
import { useNdk, subscribeStream, type NDKEvent } from '@/services/nostr';
import { useAuthStore } from '@/stores/authStore';
import { NOTE_KIND, REACTION_KIND, REPOST_KIND, ZAP_RECEIPT_KIND } from '@/types/social';
import { OWN_REACTION_WAIT_MS, useEngagementRelays } from './useEngagementRelays';
import { zapSats } from './zapSats';

export interface NoteEngagementSeen {
  replies: number;
  reposts: number;
  reactions: number;
  /** Sats, from zap receipts. */
  zapAmount: number;
  /** False until the relays have answered: "you have not reacted" is not known yet. */
  settled: boolean;
  /** The signed-in person's own event on the note, for undoing it. */
  ownReactionId?: string;
  ownRepostId?: string;
}

const NOTHING: NoteEngagementSeen = { replies: 0, reposts: 0, reactions: 0, zapAmount: 0, settled: false };

/** Relays refuse a question about too many posts at once. */
const GROUP = 100;

interface Seen {
  target: string;
  kind: number;
  pubkey: string;
  sats: number;
}

/** Returns a lookup: what is known about a note so far. */
export function useListEngagement(noteIds: string[]): (noteId: string) => NoteEngagementSeen {
  const { subscribe, isConnected, service } = useNdk();
  const relays = useEngagementRelays();
  const [settledFor, setSettledFor] = useState<string | null>(null);
  const { pubkey } = useAuthStore();
  const [events, setEvents] = useState<Map<string, Seen>>(new Map());
  const idsKey = useMemo(() => [...new Set(noteIds)].sort().join(','), [noteIds]);

  useEffect(() => {
    if (!subscribe || !isConnected || !idsKey) return;
    const wanted = new Set(idsKey.split(','));
    const ids = [...wanted];
    const groups = Array.from({ length: Math.ceil(ids.length / GROUP) }, (_, n) => ids.slice(n * GROUP, (n + 1) * GROUP));
    // Settled only when every group has been answered: a tap on a post whose own
    // earlier reaction is not known yet would publish a second one.
    let open = groups.length;
    const handlers = () => {
      let answered = false;
      const onEose = () => {
        if (answered) return;
        answered = true;
        if (--open === 0) setSettledFor(idsKey);
      };
      return { onEvent, onEose };
    };
    const onEvent = (event: NDKEvent) => {
      const kind = event.kind ?? 0;
      const es = event.tags.filter((t) => t[0] === 'e' && t[3] !== 'mention');
      // A reply answers its "reply" (or else "root") tag; a reaction or
      // repost names its post last.
      const tag = kind === NOTE_KIND ? es.find((t) => t[3] === 'reply') ?? es.find((t) => t[3] === 'root') ?? es.at(-1) : es.at(-1);
      const target = tag?.[1];
      if (!event.id || !target || !wanted.has(target)) return;
      setEvents((prev) =>
        prev.has(event.id)
          ? prev
          : new Map(prev).set(event.id, {
              target,
              kind,
              pubkey: event.pubkey,
              sats: kind === ZAP_RECEIPT_KIND ? zapSats(event.tags) : 0,
            }),
      );
    };
    const subs = groups.map((group) => {
      const filters: NDKFilter[] = [{ kinds: [NOTE_KIND, REPOST_KIND, REACTION_KIND, ZAP_RECEIPT_KIND], '#e': group }];
      // By itself too: a relay sends only so many answers, and among thousands of
      // hearts on a popular profile the reader's own would be left out.
      if (pubkey) filters.push({ kinds: [REPOST_KIND, REACTION_KIND], authors: [pubkey], '#e': group });
      return subscribeStream(subscribe, filters, handlers(), { closeOnEose: false, relaySet: service?.getRelaySetFor(relays) });
    });
    const late = setTimeout(() => setSettledFor(idsKey), OWN_REACTION_WAIT_MS);
    return () => {
      clearTimeout(late);
      subs.forEach((sub) => sub.stop());
    };
  }, [subscribe, isConnected, idsKey, relays, service, pubkey]);

  const settled = settledFor === idsKey;
  const byNote = useMemo(() => {
    const out = new Map<string, NoteEngagementSeen>();
    for (const [id, e] of events) {
      const n = out.get(e.target) ?? { ...NOTHING };
      const own = Boolean(pubkey) && e.pubkey === pubkey;
      if (e.kind === NOTE_KIND) n.replies += 1;
      else if (e.kind === ZAP_RECEIPT_KIND) n.zapAmount += e.sats;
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

  return useCallback((id: string) => ({ ...(byNote.get(id) ?? NOTHING), settled }), [byNote, settled]);
}
