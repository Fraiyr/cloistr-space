/**
 * @fileoverview Who asked to join a project, and who left it.
 *
 * Only the owner (or an admin they let) can write a member list; the relay
 * refuses anyone else. So joining and leaving are wishes: kind:9021 and 9022,
 * and a person's newest one is what they want now. Space sent both and read
 * neither, so nobody was ever added and whoever left stayed listed.
 */

import type { Event } from 'nostr-tools';
import { verifyFresh } from '../nostr/verifyFresh';
import { GROUP_JOIN_REQUEST_KIND, GROUP_LEAVE_REQUEST_KIND } from '@/types/groups';

export const REQUEST_KINDS: number[] = [GROUP_JOIN_REQUEST_KIND, GROUP_LEAVE_REQUEST_KIND];

export interface MembershipWish {
  id: string;
  pubkey: string;
  groupId: string;
  wants: 'in' | 'out';
  createdAt: number;
}

/** A clock may be a little fast. A date beyond that would outrank every later wish. */
const MAX_AHEAD_SECONDS = 600;

/** Null for anything that is not such a wish, or not signed by its author. */
export function parseWish(event: Partial<Event>, now = Math.floor(Date.now() / 1000)): MembershipWish | null {
  const { id, pubkey, kind, created_at, tags, content, sig } = event;
  if (!id || !pubkey || !sig || !tags || kind === undefined || !REQUEST_KINDS.includes(kind)) return null;
  if (!created_at || created_at > now + MAX_AHEAD_SECONDS) return null;
  const groupId = tags.find((t) => t[0] === 'h')?.[1];
  if (!groupId) return null;
  if (!verifyFresh({ id, pubkey, kind, created_at, tags, content: content ?? '', sig })) return null;
  return { id, pubkey, groupId, wants: kind === GROUP_JOIN_REQUEST_KIND ? 'in' : 'out', createdAt: created_at };
}

/** The newest per person, or per project. In the same second, wanting in wins: it takes nothing away. */
export function newestWishes(wishes: Iterable<MembershipWish>, by: 'pubkey' | 'groupId'): Map<string, MembershipWish> {
  const out = new Map<string, MembershipWish>();
  for (const w of wishes) {
    const held = out.get(w[by]);
    if (!held || w.createdAt > held.createdAt || (w.createdAt === held.createdAt && w.wants === 'in')) out.set(w[by], w);
  }
  return out;
}

export interface OpenWishes {
  joining: MembershipWish[];
  leaving: MembershipWish[];
}

/** What is left for the owner to decide, oldest first. */
export function openWishes(
  wishes: Iterable<MembershipWish>,
  members: ReadonlySet<string>,
  handled: ReadonlySet<string>,
  owner: string | undefined,
): OpenWishes {
  const open = [...newestWishes(wishes, 'pubkey').values()]
    .filter((w) => !handled.has(w.id) && w.pubkey !== owner)
    .sort((a, b) => a.createdAt - b.createdAt);
  return {
    joining: open.filter((w) => w.wants === 'in' && !members.has(w.pubkey)),
    leaving: open.filter((w) => w.wants === 'out' && members.has(w.pubkey)),
  };
}

const MAX_KEPT = 500;

/** Ids kept on this device, per account. Lost with the browser's storage, a request only shows again. */
export interface IdShelf {
  read: (me: string) => Set<string>;
  write: (me: string, ids: ReadonlySet<string>) => void;
}

function shelf(name: string): IdShelf {
  const key = (me: string) => `cloistr:${name}:${me}`;
  return {
    read: (me) => {
      try {
        const ids: unknown = JSON.parse(localStorage.getItem(key(me)) ?? '[]');
        return new Set(Array.isArray(ids) ? ids.filter((x): x is string => typeof x === 'string') : []);
      } catch {
        return new Set();
      }
    },
    write: (me, ids) => {
      try {
        localStorage.setItem(key(me), JSON.stringify([...ids].slice(-MAX_KEPT)));
      } catch {
        // Blocked or full storage: for this visit only.
      }
    },
  };
}

/** Requests the owner has dealt with. */
export const decidedShelf = shelf('decided-wishes');
/** Requests the bell no longer counts. */
export const seenShelf = shelf('seen-wishes');
