/**
 * @fileoverview Finding the kind:39000 of whoever created a project.
 *
 * Everything about who may do what starts from that event (ownership.ts), and it
 * can be missing from the user's relays for good, most likely after a hand-over:
 * its author no longer writes to the project. Space's own relay is asked then.
 *
 * Nowhere else. A `relay` tag on an event for this id could name another place,
 * but until the creator's event is read nobody's word about the project counts,
 * and following it would take the user to a stranger's server.
 */
import type { NDKEvent, NDKFilter } from '@nostr-dev-kit/ndk';
import type { Event } from 'nostr-tools';
import { GROUP_ADMINS_KIND, GROUP_MEMBERS_KIND, GROUP_METADATA_KIND } from '@/types/groups';
import { verifyFresh } from '@/services/nostr/verifyFresh';
import { extractOwnerPrefix, isAboutProject } from './ownership';

type Shape = Partial<Pick<Event, 'kind' | 'created_at'>> & Pick<Event, 'pubkey' | 'id' | 'tags'>;

/** Is the creator's event among these? Always so for an id that names nobody. */
export function hasFirstRecord(groupId: string, events: Iterable<{ kind?: number; pubkey: string }>): boolean {
  const prefix = extractOwnerPrefix(groupId);
  return !prefix || [...events].some((e) => e.kind === GROUP_METADATA_KIND && e.pubkey.startsWith(prefix));
}

/**
 * The project's events, with those on Space's relay added when the creator's is
 * missing. `found` is the creator's event if that is where it was. A relay may
 * send anything, so events that are not about this project alone are dropped, and ids and signatures are checked. `homeSilent`: that relay did
 * not answer, so nothing is known about what it has.
 */
export async function withFirstRecord<T extends Shape>(
  groupId: string,
  received: T[],
  readHome: ((filter: { kinds: number[]; '#d': string[] }) => Promise<T[]>) | null | undefined,
  raw: (event: T) => Event,
): Promise<{ events: T[]; found?: T; homeSilent?: boolean }> {
  const events = received.filter((e) => isAboutProject(groupId, e));
  if (!readHome || hasFirstRecord(groupId, events)) return { events };
  let home: T[];
  try {
    home = await readHome({ kinds: [GROUP_METADATA_KIND, GROUP_ADMINS_KIND, GROUP_MEMBERS_KIND], '#d': [groupId] });
  } catch {
    return { events, homeSilent: true };
  }
  const seen = new Set(events.map((e) => e.id));
  const more = home.filter((e) => !seen.has(e.id) && isAboutProject(groupId, e) && verifyFresh(raw(e)));
  const [found] = more
    .filter((e) => hasFirstRecord(groupId, [e]))
    .sort((a, b) => (b.created_at ?? 0) - (a.created_at ?? 0));
  return found ? { events: [...events, ...more], found } : { events };
}

/** The same for a hook, which holds NDK's events. */
export const withFirstRecordNdk = async (
  groupId: string,
  events: Iterable<NDKEvent>,
  readHome: ((filter: NDKFilter) => Promise<NDKEvent[]>) | null | undefined,
): Promise<NDKEvent[]> =>
  (await withFirstRecord(groupId, [...events], readHome as never, (e: NDKEvent) => e.rawEvent() as Event)).events;
