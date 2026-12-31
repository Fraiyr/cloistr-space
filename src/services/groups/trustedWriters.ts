/**
 * @fileoverview Who is allowed to write a group's admin and member lists.
 *
 * ## The gap this closes
 *
 * kind:39001 (admins) and kind:39002 (members) are addressable events keyed by
 * (kind, pubkey, d-tag). Every pubkey therefore gets its OWN copy at the relay,
 * and our relay does not run relay29, so nothing server-side rejects a write
 * from a non-admin.
 *
 * The client used to fetch these by kind and `#d` alone, with no `authors`
 * filter, then merge everything it got back with "latest created_at wins". So
 * any pubkey could publish:
 *
 *   kind:39002, ["d", "<victim-group>"], ["p", "<attacker>"]
 *
 * and appear in the group's member list. Publishing a kind:39001 naming itself
 * with full permissions made it an admin in the UI. Worse than the display:
 * useGroupAdmin reads the same unfiltered list as the base for the next edit,
 * so the owner's next legitimate change would republish the attacker's entry
 * under the OWNER's key, laundering the injection into a trusted event.
 *
 * MR !116 identified this and deferred it, on the grounds that filtering by
 * trusted authors needs to know who the trusted authors are, which comes from
 * the admin list, which is the thing being filtered.
 *
 * ## Why it is not actually circular
 *
 * The circle breaks at the d-tag. ownership.ts embeds the creator's 16-char
 * pubkey prefix in the group identifier itself, so the owner is derivable from
 * the group's ADDRESS without trusting any event. That is a fixed point no
 * attacker can move, and everything else hangs off it:
 *
 *   owner            <- the d-tag (unforgeable without ~2^64 EC operations)
 *   admin list       <- the latest kind:39001 SIGNED BY THE OWNER
 *   member list      <- the latest kind:39002 signed by the owner, or by an
 *                       admin the owner's list grants add-user/remove-user
 *
 * ## After a transfer
 *
 * Space's transfer publishes only a kind:39000 naming the successor. The
 * member list stays as the previous owner's era wrote it until the new owner
 * edits it, so until they do, the members are the latest list written in the
 * previous era by its writers, dated no later than the hand-over. (Read as "the
 * new owner has no list, so no members", every transferred group was empty and
 * the new owner's first add removed everyone.)
 *
 * The admin list is NOT carried over: it stays owner-only, so the new owner
 * is the only admin until they write one. They hold every permission from the
 * hand-over itself: an owner who first had to be named in a list only they can
 * write could never run the project.
 *
 * A list counts for the CURRENT era only if it is dated after the hand-over that
 * began it. Without that, a project handed back would return to the member list
 * its first owner wrote before handing it on, and one the new owner wrote
 * earlier, as an admin, would beat the previous owner's newer one.
 *
 * A previous owner can backdate a list into their own era. That grants them
 * nothing they lack: the latest kind:39000 decides a hand-over, so they can
 * take the group back outright, and the new owner's first list supersedes it.
 *
 * ## Deliberate narrowing: the admin list is owner-only
 *
 * An admin holding add-permission/remove-permission can no longer write the
 * admin list in a way this client reads. That is a real reduction and it is
 * chosen: any wider rule needs a delegation chain with revocation semantics,
 * and a monotone "once trusted, always trusted" closure would mean removing
 * someone's add-permission does not remove their ability to rewrite the list.
 * Getting that wrong reintroduces the bug with extra steps. Member management,
 * which is the everyday operation, still works for delegated admins.
 *
 * ## Legacy groups
 *
 * Identifiers created before the pubkey-aware scheme carry no owner prefix, so
 * there is no anchor and no filtering is possible. They report 'unverifiable'.
 * The caller shows the list and says it cannot be verified, rather than
 * silently presenting forgeable data as fact or hiding the only groups that
 * currently exist. Measured against relay.cloistr.xyz on 2026-09-02: 3 distinct
 * kind:39000 d-tags, all 3 legacy, 0 pubkey-aware. Every group created since
 * useGroupActions.createGroup adopted buildGroupIdentifier is verifiable, so
 * this is a shrinking set, but it is not empty today and failing closed on it
 * would remove membership from every group that exists.
 */

import type { NDKEvent } from '@nostr-dev-kit/ndk';
import type { AdminPermission } from '@/types/groups';
import { GROUP_ADMINS_KIND, GROUP_MEMBERS_KIND, GROUP_METADATA_KIND } from '@/types/groups';
import { resolveOwnership, previousOwners } from './ownership';
import { ALL_PERMISSIONS } from './permissions';

/** Permissions that make an admin a trusted writer of the MEMBER list. */
const MEMBER_WRITE_PERMISSIONS: AdminPermission[] = ['add-user', 'remove-user'];

export interface AdminEntry {
  pubkey: string;
  permissions: AdminPermission[];
}

/**
 * Who may write this group's lists.
 *
 * 'resolved'      — the d-tag carries an owner prefix; filtering applies.
 * 'unverifiable'  — legacy identifier, no anchor, nothing can be filtered.
 * 'unread'        — the id names a creator whose events were not read. Trust
 *                   nobody's lists: taking the newest here let a stranger's be
 *                   shown, and published again under the owner's key.
 */
export type TrustedWriters =
  | {
      status: 'resolved';
      owner: string;
      /** Admins as declared by the latest owner-signed kind:39001. */
      admins: AdminEntry[];
      /** Pubkeys whose kind:39002 is authoritative: owner + member-managing admins. */
      memberWriters: Set<string>;
      /** Pubkeys whose kind:39000 is authoritative: owner + admins who may edit details. */
      metadataWriters: Set<string>;
      /** created_at of the hand-over that made `owner` the owner; -1 for the creator's first era. */
      since: number;
      /**
       * Each previous owner's era, newest first: who could write the member
       * list then, and until when. Read only while the current era has no list.
       */
      pastEras: PastEra[];
    }
  | { status: 'unverifiable' }
  | { status: 'unread' };

export interface PastEra {
  owner: string;
  /** created_at of the hand-over. A list dated later is not of this era. */
  until: number;
  memberWriters: Set<string>;
}

/**
 * The newest event among a set of authors.
 *
 * created_at descending, event id descending as the tiebreak. The tiebreak is
 * not cosmetic: two events with the same created_at must resolve the same way
 * on every client, or two people looking at the same group see different
 * members. ownership.ts uses the same rule for the same reason.
 */
function latestFrom(events: NDKEvent[], authors: Set<string>): NDKEvent | null {
  const eligible = events.filter((e) => authors.has(e.pubkey));
  if (eligible.length === 0) return null;

  return eligible.sort((a, b) => {
    const byTime = (b.created_at ?? 0) - (a.created_at ?? 0);
    if (byTime !== 0) return byTime;
    return b.id < a.id ? -1 : b.id > a.id ? 1 : 0;
  })[0];
}

/** `["p", pubkey, ...permissions]` rows of a kind:39001. */
export function parseAdminEntries(event: NDKEvent | null): AdminEntry[] {
  if (!event) return [];
  return event.tags
    .filter((t) => t[0] === 'p' && t[1])
    .map((t) => ({ pubkey: t[1], permissions: t.slice(2) as AdminPermission[] }));
}

/** `["p", pubkey]` rows of a kind:39002. */
export function parseMemberPubkeys(event: NDKEvent | null): string[] {
  if (!event) return [];
  return event.tags.filter((t) => t[0] === 'p' && t[1]).map((t) => t[1]);
}

/**
 * Resolve who may write this group's lists.
 *
 * `events` is the full result of one query for kinds 39000/39001/39002 on the
 * group's d-tag; this function partitions it. Passing everything in one call
 * keeps the three reads on a single consistent snapshot, which matters because
 * resolving the owner from a different fetch than the one that produced the
 * admin list opens a window where they disagree.
 */
export function resolveTrustedWriters(identifier: string, events: NDKEvent[]): TrustedWriters {
  const metadata = events.filter((e) => e.kind === GROUP_METADATA_KIND);
  const adminEvents = events.filter((e) => e.kind === GROUP_ADMINS_KIND);

  const ownership = resolveOwnership(identifier, metadata);
  if (ownership.status === 'legacy') return { status: 'unverifiable' };
  if (ownership.status !== 'owner') return { status: 'unread' };

  const owner = ownership.ownerPubkey;

  const pastEras = previousOwners(identifier, metadata).map(({ owner: was, handedOverAt }) => ({
    owner: was,
    until: handedOverAt,
    memberWriters: memberWritersOf(
      was,
      parseAdminEntries(latestFrom(datedBy(adminEvents, handedOverAt), new Set([was])))
    ),
  }));

  const since = pastEras[0]?.until ?? -1;
  // Owner-only, by design. See the file comment.
  const listed = parseAdminEntries(latestFrom(datedAfter(adminEvents, since), new Set([owner])));
  const admins = [{ pubkey: owner, permissions: [...ALL_PERMISSIONS] }, ...listed.filter((a) => a.pubkey !== owner)];

  return {
    status: 'resolved',
    owner,
    admins,
    memberWriters: memberWritersOf(owner, admins),
    metadataWriters: new Set(admins.filter((a) => a.permissions.includes('edit-metadata')).map((a) => a.pubkey)),
    since,
    pastEras,
  };
}

/**
 * The kind:39000 that says what the project is called and who may see it: the
 * newest by someone allowed to write it, or, until a new owner has, the one that
 * handed the project over, which carries the details with it.
 */
export function authoritativeMetadata(writers: TrustedWriters, events: NDKEvent[]): NDKEvent | null {
  if (writers.status !== 'resolved') return null;
  const metadata = events.filter((e) => e.kind === GROUP_METADATA_KIND);
  const current = latestFrom(datedAfter(metadata, writers.since), writers.metadataWriters);
  if (current) return current;
  const [last] = writers.pastEras;
  return last ? latestFrom(datedBy(metadata, last.until), new Set([last.owner])) : null;
}

/** The owner, plus each admin allowed to add or remove members. */
function memberWritersOf(owner: string, admins: AdminEntry[]): Set<string> {
  const writers = new Set<string>([owner]);
  for (const entry of admins) {
    if (entry.permissions.some((p) => MEMBER_WRITE_PERMISSIONS.includes(p))) {
      writers.add(entry.pubkey);
    }
  }
  return writers;
}

function datedAfter(events: NDKEvent[], since: number): NDKEvent[] {
  return events.filter((e) => (e.created_at ?? 0) > since);
}

function datedBy(events: NDKEvent[], until: number): NDKEvent[] {
  return events.filter((e) => (e.created_at ?? 0) <= until);
}

/**
 * The authoritative member list, or null when it cannot be established.
 *
 * null is NOT an empty group. The caller must keep those apart: publishing an
 * edit computed from "no members" when the truth is "could not tell" removes
 * everyone. This is the same distinction useGroupAdmin's `ok` flag carries.
 */
export function authoritativeMembers(
  writers: TrustedWriters,
  events: NDKEvent[]
): string[] | null {
  if (writers.status !== 'resolved') return null;
  const memberEvents = events.filter((e) => e.kind === GROUP_MEMBERS_KIND);
  const current = latestFrom(datedAfter(memberEvents, writers.since), writers.memberWriters);
  if (current) return parseMemberPubkeys(current);

  // The new owner has not written a list yet: the group still has the members
  // its previous era listed. See "After a transfer" above.
  for (const era of writers.pastEras) {
    const list = latestFrom(datedBy(memberEvents, era.until), era.memberWriters);
    if (list) return parseMemberPubkeys(list);
  }
  return [];
}
