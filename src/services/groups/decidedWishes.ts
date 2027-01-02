/**
 * @fileoverview Requests the owner has dealt with, on all their devices.
 *
 * One addressable event (kind:30078) of their own, sealed to themselves: who was
 * ignored is nobody else's business, least of all that person's, so the name of
 * the record does not say what it is for either. Ids are only ever added, and
 * nothing is written when the record could not be read.
 */

import type { UnsignedEvent } from 'nostr-tools';
import { createLoadThenWrite, type LoadThenWrite } from '@cloistr/threads';
import type { RelayClient } from '../headless';
import type { ListSigner } from '../threads/threadsList';
import { classifySignerError } from '@cloistr/ui';

export const STATE_KIND = 30078;
export const STATE_D = 'cloistr-space-state';
/** About 33 kB of ids; a sealed text may hold 64. */
const MAX_IDS = 500;

interface SpaceState {
  decidedWishes: string[];
  /** Whatever a later version keeps here stays. */
  [other: string]: unknown;
}

/** @param onRefused The person or their signer said no to opening it: do not ask again by yourself. */
export function openDecidedWishes(signer: ListSigner, relay: RelayClient, onRefused?: () => void): LoadThenWrite<SpaceState> {
  let newestSeen = 0;
  return createLoadThenWrite<SpaceState>({
    kind: STATE_KIND,
    d: STATE_D,
    signer: {
      getPublicKey: () => signer.getPublicKey(),
      // Relays keep the newer by whole seconds, so always date past the one replaced.
      signEvent: (event) =>
        signer.signEvent({ ...event, created_at: Math.max(event.created_at, newestSeen + 1) } as UnsignedEvent),
    },
    relay: {
      publish: (event) => relay.publish(event),
      read: async (filter) => {
        if (!relay.read) throw new Error('This connection cannot tell an empty record from an unread one.');
        const answer = await relay.read(filter);
        for (const e of answer.events) newestSeen = Math.max(newestSeen, e.created_at);
        return answer;
      },
    },
    empty: { decidedWishes: [] },
    decode: async (content, event) => {
      if (!signer.nip44Decrypt) throw new Error('This sign-in method cannot open the record.');
      const text = await signer.nip44Decrypt(event.pubkey, content).catch((err: unknown) => {
        // A signer that did not answer in time has not said no.
        if (classifySignerError(err) === 'terminal') onRefused?.();
        throw err;
      });
      const doc: unknown = JSON.parse(text);
      if (typeof doc !== 'object' || doc === null || Array.isArray(doc)) throw new Error('The record is not readable.');
      const ids = (doc as SpaceState).decidedWishes;
      return { ...doc, decidedWishes: Array.isArray(ids) ? ids.filter((x) => typeof x === 'string') : [] };
    },
    encode: async (state) => {
      if (!signer.nip44Encrypt) throw new Error('This sign-in method cannot save the record.');
      return signer.nip44Encrypt(await signer.getPublicKey(), JSON.stringify(state));
    },
    merge: (loaded, change) => ({
      ...loaded,
      decidedWishes: [...new Set([...loaded.decidedWishes, ...change.decidedWishes])].slice(-MAX_IDS),
    }),
  });
}
