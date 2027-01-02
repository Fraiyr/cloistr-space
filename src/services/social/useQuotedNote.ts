/**
 * @fileoverview Fetch one quoted note by id, for a feed's quote preview card.
 *
 * A quote card needs only the quoted note's author/content/timestamp -- not
 * its replies, reactions or zaps. useNoteThread opens three subscriptions per
 * note; a feed with ten quotes in it would open thirty. This opens one, and
 * closes once the root query settles.
 *
 * Mirrors useNoteThread's root-fetch pattern (same author-routing, same
 * toNote projection, same settled-before-notFound discipline -- CLAUDE.md's
 * failure pattern #1/#2), kept as a separate file rather than refactored into
 * a shared helper: useNoteThread's eose-settling logic is pinned by a
 * source-text regression test (relayRouting.test.ts, threadSettle.test.ts)
 * that a shared-helper extraction would have broken.
 */

import { useEffect, useRef, useState } from 'react';
import { useNdk, subscribeOnce } from '@/services/nostr';
import { verifyFresh } from '@/services/nostr/verifyFresh';
import { toNote } from './noteProjection';
import { useIsChosen } from './strangerMedia';
import { NOTE_KIND, type Note } from '@/types/social';
import type { NDKEvent } from '@nostr-dev-kit/ndk';

interface UseQuotedNoteReturn {
  note: Note | null;
  isLoading: boolean;
  /** True once the query settled without finding (or verifying) the note. */
  notFound: boolean;
  /** The id exists but is not a public post: a sealed message, say. */
  unavailable: boolean;
}

interface FetchState {
  owner: string;
  note: Note | null;
  settled: boolean;
  unavailable?: boolean;
}

/** Rebuilds the event from its own fields before checking -- see verifyFresh.ts. */
function signatureHolds(event: NDKEvent): boolean {
  if (!event.id || !event.pubkey || !event.sig) return false;
  try {
    return verifyFresh({
      id: event.id,
      pubkey: event.pubkey,
      created_at: event.created_at ?? 0,
      kind: event.kind ?? 0,
      tags: event.tags,
      content: event.content,
      sig: event.sig,
    });
  } catch {
    return false;
  }
}

/**
 * The relays a quote names are not contacted: whoever wrote the post chose
 * them, and showing a feed must not connect the viewer to a stranger's server.
 * For someone the reader follows, `author` finds the note on the relays they
 * write to; anyone else's is looked for only on relays Space already uses.
 */
export function useQuotedNote(noteId: string | null, author?: string): UseQuotedNoteReturn {
  const { subscribe, isConnected, service } = useNdk();
  const [state, setState] = useState<FetchState | null>(null);

  const noteRef = useRef<Note | null>(null);
  const ownerRef = useRef<string | null>(null);

  const chosen = useIsChosen(author ?? '');

  useEffect(() => {
    if (!subscribe || !isConnected || !noteId) return;

    ownerRef.current = noteId;
    noteRef.current = null;

    const relaySet = chosen ? undefined : service?.getKnownRelaySet();
    const sub = subscribeOnce(
      subscribe,
      [{ ids: [noteId], ...(chosen && author ? { authors: [author] } : {}) }],
      {
        onEvent: (event: NDKEvent) => {
          if (ownerRef.current !== noteId || noteRef.current) return;
          if (!signatureHolds(event)) return;
          // Any event can be named here. Only a public post may be previewed:
          // the content of anything else is ciphertext, or not meant for a card.
          if (event.kind !== NOTE_KIND) {
            setState({ owner: noteId, note: null, settled: true, unavailable: true });
            return;
          }

          const note = toNote(event);
          if (!note) return;

          noteRef.current = note;
          setState({ owner: noteId, note, settled: true });
        },
        onEose: () => {
          if (ownerRef.current !== noteId) return;
          // The null case is decided explicitly: no prior state, or a stale
          // owner from a previous card, both construct the settled result --
          // never silently keep a stale/empty state (CLAUDE.md failure #1).
          setState((prev) => (prev && prev.owner === noteId ? prev : { owner: noteId, note: noteRef.current, settled: true }));
        },
      },
      { relaySet }
    );

    return () => sub.stop();
  }, [subscribe, isConnected, service, noteId, author, chosen]);

  const current = state && state.owner === noteId ? state : null;

  return {
    note: current?.note ?? null,
    isLoading: Boolean(subscribe && isConnected && noteId) && !current?.settled,
    // Only claim "not found" once the query actually settled -- indistinguishable
    // from still looking before that (CLAUDE.md failure pattern #1/#2).
    notFound: Boolean(current?.settled) && current?.note === null && !current?.unavailable,
    unavailable: Boolean(current?.unavailable),
  };
}
