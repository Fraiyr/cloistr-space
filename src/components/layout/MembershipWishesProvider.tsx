/**
 * @fileoverview Watches, on every page, who wants to join or has left the
 * projects the reader decides about. See useMembershipWishes.ts.
 */

import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useAuth } from '@/components/auth/AuthProvider';
import { useHeadlessAdapters } from '@/services/nostr';
import { useAuthStore } from '@/stores/authStore';
import { extractOwnerPrefix } from '@/services/groups/ownership';
import { can } from '@/services/groups/permissions';
import { useGroups } from '@/services/groups/useGroups';
import { openDecidedWishes } from '@/services/groups/decidedWishes';
import { decidedShelf, openWishes, seenShelf } from '@/services/groups/membershipRequests';
import { useWishesFor, WishDeskContext, type ProjectWishes, type WishDesk } from '@/services/groups/useMembershipWishes';
import type { ListSigner } from '@/services/threads/threadsList';

/** Show requests without the other devices' word if it has not come by then. */
export const RECORD_WAIT_MS = 8000;

interface Kept {
  me: string | null;
  decided: ReadonlySet<string>;
  seen: ReadonlySet<string>;
  /** The other devices' word has come, or is not coming. */
  recordRead: boolean;
  error: string | null;
}

const keptFor = (me: string | null): Kept => ({
  me,
  decided: me ? decidedShelf.read(me) : new Set(),
  seen: me ? seenShelf.read(me) : new Set(),
  recordRead: false,
  error: null,
});

export function MembershipWishesProvider({ children }: { children: ReactNode }) {
  const { pubkey: me } = useAuthStore();
  const { signer } = useAuth();
  const { relay } = useHeadlessAdapters();
  const { groups } = useGroups();
  const [kept, setKept] = useState(() => keptFor(me));
  // A new person starts with nothing of the last one's. Not with a `key`: that
  // would restart the header in the middle of a switch.
  if (kept.me !== me) setKept(keptFor(me));
  const { decided, seen, recordRead, error } = kept;
  /** Only while it is still about the same person. */
  const change = useCallback(
    (to: (prev: Kept) => Partial<Kept>) => setKept((prev) => (prev.me === me ? { ...prev, ...to(prev) } : prev)),
    [me],
  );

  // An id that names no owner is read-only for everyone, so there is nothing to decide.
  const mine = useMemo(
    () =>
      groups.filter(
        (m) =>
          m.memberPubkeys &&
          extractOwnerPrefix(m.group.identifier) &&
          (m.isOwner || can(m.permissions, 'add-user') || can(m.permissions, 'remove-user')),
      ),
    [groups],
  );
  const wishes = useWishesFor(mine.map((m) => m.group.identifier));

  const open = useMemo(() => {
    const out = new Map<string, ProjectWishes>();
    for (const m of mine) {
      const id = m.group.identifier;
      const here = [...wishes.values()].filter((w) => w.groupId === id);
      // The owner is never asked about: their own list may leave them out.
      const found = openWishes(here, new Set(m.memberPubkeys), decided, m.isOwner ? (me ?? undefined) : undefined);
      if (found.joining.length + found.leaving.length > 0) out.set(id, { ...found, name: m.group.name });
    }
    return out;
  }, [mine, wishes, decided, me]);

  const record = useMemo(
    () => (signer && relay ? openDecidedWishes(signer as unknown as ListSigner, relay) : null),
    [signer, relay],
  );
  const keep = useCallback(
    (ids: Iterable<string>) =>
      change((prev) => {
        const next = new Set([...prev.decided, ...ids]);
        if (me) decidedShelf.write(me, next);
        return { decided: next };
      }),
    [me, change],
  );

  // What was ignored on another device. Asked only when there is a request to
  // show, since reading the record may need the person's approval.
  const needsRecord = open.size > 0;
  const askedRecord = useRef<unknown>(null);
  useEffect(() => {
    if (!needsRecord || !record || askedRecord.current === record) return;
    askedRecord.current = record;
    const ready = () => change(() => ({ recordRead: true }));
    const late = setTimeout(ready, RECORD_WAIT_MS);
    record
      .load()
      .then((state) => keep(state.decidedWishes))
      .catch(() => {}) // Then a request ignored elsewhere shows again; no harm.
      .finally(() => {
        clearTimeout(late);
        ready();
      });
  }, [needsRecord, record, keep, change]);

  const idsOf = useCallback(
    (groupId: string, who: string) =>
      [...wishes.values()].filter((w) => w.groupId === groupId && w.pubkey === who).map((w) => w.id),
    [wishes],
  );

  const desk = useMemo<WishDesk>(() => {
    const projects = recordRead ? open : new Map<string, ProjectWishes>();
    const ids = [...projects.values()].flatMap((p) => [...p.joining, ...p.leaving]).map((w) => w.id);
    return {
      projects,
      unseen: ids.filter((id) => !seen.has(id)).length,
      markSeen: () => {
        const next = new Set([...seen, ...ids]);
        if (me) seenShelf.write(me, next);
        change(() => ({ seen: next }));
      },
      settle: (groupId, who) => keep(idsOf(groupId, who)),
      ignore: (groupId, who) => {
        const gone = idsOf(groupId, who);
        keep(gone);
        change(() => ({ error: null }));
        void (async () => {
          try {
            if (!record) throw new Error('Not connected.');
            if (!record.isLoaded()) await record.load();
            await record.write({ decidedWishes: gone });
          } catch (err) {
            const why = err instanceof Error ? err.message : 'it could not be saved.';
            change(() => ({ error: `Ignored on this device. It may show again on your others: ${why}` }));
          }
        })();
      },
      error,
    };
  }, [recordRead, open, seen, me, keep, change, idsOf, record, error]);

  return <WishDeskContext.Provider value={desk}>{children}</WishDeskContext.Provider>;
}
