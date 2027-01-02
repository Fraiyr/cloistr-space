/**
 * @fileoverview The relays to ask who replied to, reposted, liked or zapped a
 * post: every relay connected so far.
 *
 * Such a query names no authors, so NDK would send it to our own relay only,
 * where most of a post's engagement is not. Counts then read zero and the
 * user's own earlier reaction is not found, so a tap publishes a second one.
 */

import { useState } from 'react';
import { useNdk } from '@/services/nostr';
import { connectedRelayUrls, widenRelays } from './globalRelays';

export function useEngagementRelays(): string[] {
  const { relayStatuses } = useNdk();
  const [held, setHeld] = useState<string[]>([]);
  // The same array back when nothing was added, so it is safe as a dependency
  // and this settles at once.
  const relays = widenRelays(held, connectedRelayUrls(relayStatuses.values()));
  if (relays !== held) setHeld(relays);
  return relays;
}

/** How long to wait for relays before taking "no earlier reaction seen" as the answer. */
export const OWN_REACTION_WAIT_MS = 8_000;
