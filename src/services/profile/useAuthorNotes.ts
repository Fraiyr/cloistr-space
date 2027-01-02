/**
 * @fileoverview One author's notes, for their profile page.
 *
 * Deliberately NOT useFeed. That hook carries feed modes, engagement
 * subscriptions, paging and a render snapshot, none of which a profile page
 * wants, and I have already caused one regression by adding to it. A profile
 * needs "this person's recent notes" and nothing else.
 *
 * Relay hints from an nevent/nprofile are accepted because a profile reached by
 * a shared link may belong to someone whose notes live nowhere we are connected
 * -- the hints are the only way to find them.
 */

import { useEffect, useRef, useState } from 'react';
import { useNdk, subscribeStream, useCoalesced } from '@/services/nostr';
import { NOTE_KIND, type Note } from '@/types/social';
import { toNote } from '@/services/social/noteProjection';
import { isChosen } from '@/services/social/strangerMedia';
import type { NDKEvent, NDKSubscription } from '@nostr-dev-kit/ndk';

const PAGE_SIZE = 30;

interface UseAuthorNotesReturn {
  notes: Note[];
  isLoading: boolean;
}

/**
 * Notes stamped with the author they were fetched for.
 *
 * One object rather than separate pieces of state, for the same two reasons as
 * useEmojiSets: it keeps `isLoading` DERIVED instead of assigned in an effect
 * body (which cascades renders and the lint rule rightly objects to), and it
 * makes navigating between profiles self-correcting -- notes stamped with the
 * previous author simply are not current, so you cannot briefly see one
 * person's notes under another's name.
 */
interface AuthorNotesState {
  owner: string;
  notes: Note[];
  settled: boolean;
}

/**
 * `theirRelays`: also ask the relays this person writes to. Always so for
 * someone the reader chose; for anyone else only on the reader's word, since
 * those relays then see the reader's address.
 */
export function useAuthorNotes(pubkey: string | null, theirRelays = false): UseAuthorNotesReturn {
  const { subscribe, isConnected, service } = useNdk();
  const [state, setState] = useState<AuthorNotesState | null>(null);

  const bufferRef = useRef<Map<string, Note>>(new Map());
  const subRef = useRef<NDKSubscription | null>(null);
  const ownerRef = useRef<string | null>(null);
  const askedRef = useRef<string | null>(null);

  // Same lesson as the feed: one setState per arriving event re-renders the
  // whole list per note. Collapse the burst.
  const flush = useCoalesced(() => {
    const owner = ownerRef.current;
    if (!owner) return;
    setState({
      owner,
      notes: Array.from(bufferRef.current.values()).sort((a, b) => b.createdAt - a.createdAt),
      settled: true,
    });
  }, 150);

  useEffect(() => {
    if (!subscribe || !isConnected || !pubkey) return;
    const theirs = theirRelays || isChosen(pubkey);
    const asked = `${pubkey}:${theirs}`;
    if (askedRef.current === asked) return;
    askedRef.current = asked;
    subRef.current?.stop();

    if (ownerRef.current !== pubkey) bufferRef.current = new Map();
    ownerRef.current = pubkey;
    const relaySet = theirs ? undefined : service?.getKnownRelaySet();
    // Without a set to name, NDK would pick the person's own relays.
    if (!theirs && !relaySet) return;

    // Handlers at subscribe time. An author's back catalogue is historical --
    // it arrives in the opening burst and a late .on() loses all of it.
    subRef.current = subscribeStream(
      subscribe,
      [{ kinds: [NOTE_KIND], authors: [pubkey], limit: PAGE_SIZE }],
      {
        onEvent: (event: NDKEvent) => {
          // Stopping is not instant, and a relay can answer with anything.
          if (ownerRef.current !== pubkey || event.pubkey !== pubkey) return;
          const note = toNote(event);
          // Keyed by id, so the same note from eleven relays counts once.
          if (note) bufferRef.current.set(note.id, note);
          flush();
        },
        onEose: () => {
          if (ownerRef.current === pubkey) flush();
        },
      },
      { relaySet }
    );
  }, [subscribe, isConnected, service, pubkey, theirRelays, flush]);

  // Stopped only on unmount or a connection change -- never on a dependency
  // change, which would kill the subscription before its burst arrived.
  useEffect(() => {
    return () => {
      subRef.current?.stop();
      subRef.current = null;
      ownerRef.current = null;
      askedRef.current = null;
    };
  }, [subscribe, isConnected]);

  const current = state && state.owner === pubkey ? state : null;

  return {
    notes: current?.notes ?? [],
    isLoading: Boolean(subscribe && isConnected && pubkey) && !current?.settled,
  };
}
