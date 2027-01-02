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
import { useTakeOver } from '@/services/groups/useGroupOwner';
import { openDecidedWishes } from '@/services/groups/decidedWishes';
import { decidedShelf, newestWishes, openWishes, seenShelf } from '@/services/groups/membershipRequests';
import { useWishesFor, WishDeskContext, type ProjectWishes, type WishDesk } from '@/services/groups/useMembershipWishes';
import type { ListSigner } from '@/services/threads/threadsList';

/** Show requests without the other devices' word if it has not come by then. */
export const RECORD_WAIT_MS = 8000;
/** A record that could not be read is asked for again, each time after twice as long. */
export const RETRY_MS = 30_000;
const RETRY_AT_MOST_MS = 30 * 60_000;
/** Out of sight this long, a page may have missed what other devices did. */
export const AWAY_MS = 60_000;

interface Kept {
  me: string | null;
  decided: ReadonlySet<string>;
  seen: ReadonlySet<string>;
  /** Requests held against the other devices' word, or whose answer is not coming. */
  checked: ReadonlySet<string>;
  error: string | null;
  /** How often in a row the record could not be read. Infinity: the person said no
   *  in their signer, who is not asked again until they do something. */
  unheard: number;
}

const keptFor = (me: string | null): Kept => ({
  me,
  decided: me ? decidedShelf.read(me) : new Set(),
  seen: me ? seenShelf.read(me) : new Set(),
  checked: new Set(),
  error: null,
  unheard: 0,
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
  const { decided, seen, checked, error, unheard } = kept;
  /** Only while it is still about the same person. */
  const change = useCallback(
    (to: (prev: Kept) => Partial<Kept>) => setKept((prev) => (prev.me === me ? { ...prev, ...to(prev) } : prev)),
    [me],
  );
  const setUnheard = useCallback((to: (n: number) => number) => change((prev) => ({ unheard: to(prev.unheard) })), [change]);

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
    () => (signer && relay ? openDecidedWishes(signer as unknown as ListSigner, relay, () => setUnheard(() => Infinity)) : null),
    [signer, relay, setUnheard],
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

  // What was decided on another device. Read again for every new request, before
  // it is shown: someone added on the phone and removed on the laptop must not
  // stand here as wanting to join, one tap away from being let back in. Asked only
  // when there is a request, since reading may need the person's approval.
  const openIds = [...open.values()].flatMap((p) => [...p.joining, ...p.leaving]).map((w) => w.id);
  const openKey = openIds.sort().join(',');
  const unchecked = openIds.filter((id) => !checked.has(id)).join(',');
  const needsCheck = unchecked !== '' && record !== null;

  // A check holds only while the request stays open. Shown here, then added on the
  // phone and removed there, it opens again with other devices having decided since.
  useEffect(() => {
    const drop = setTimeout(() => {
      const still = new Set(openKey.split(','));
      change((prev) => ([...prev.checked].every((id) => still.has(id)) ? {} : { checked: new Set([...prev.checked].filter((id) => still.has(id))) }));
    }, 0);
    return () => clearTimeout(drop);
  }, [openKey, change]);

  // Nor does it hold over a time in which this page was not looked at, when it may
  // have missed both of those.
  useEffect(() => {
    let hiddenAt = 0;
    const look = () => {
      if (document.visibilityState === 'hidden') hiddenAt = Date.now();
      else if (hiddenAt && Date.now() - hiddenAt > AWAY_MS) change(() => ({ checked: new Set() }));
    };
    document.addEventListener('visibilitychange', look);
    return () => document.removeEventListener('visibilitychange', look);
  }, [change]);

  useEffect(() => {
    if (!needsCheck || !record) return;
    const ids = unchecked.split(',');
    const ready = () => change((prev) => ({ checked: new Set([...prev.checked, ...ids]) }));
    const late = setTimeout(ready, RECORD_WAIT_MS);
    record
      .load()
      .then((state) => keep(state.decidedWishes))
      // Shown without the others' word, so go on asking for it below.
      .catch(() => setUnheard((n) => n + 1))
      .finally(() => {
        clearTimeout(late);
        ready();
      });
    return () => clearTimeout(late);
  }, [needsCheck, unchecked, record, keep, change, setUnheard]);

  useEffect(() => {
    if (!unheard || unheard === Infinity || !record || !openKey) return;
    const again = setTimeout(() => {
      record
        .load()
        .then((state) => {
          keep(state.decidedWishes);
          setUnheard(() => 0);
        })
        .catch(() => setUnheard((n) => n + 1));
    }, Math.min(RETRY_MS * 2 ** (unheard - 1), RETRY_AT_MOST_MS));
    return () => clearTimeout(again);
  }, [unheard, openKey, record, keep, setUnheard]);

  // One after another, each on the record as it is then: two at once would both
  // build on the same one, and the later would drop the earlier.
  const saving = useRef<Promise<void>>(Promise.resolve());
  const save = useCallback(
    (ids: string[]) => {
      if (ids.length === 0) return;
      change(() => ({ error: null }));
      saving.current = saving.current.then(async () => {
        try {
          if (!record) throw new Error('Not connected.');
          await record.load();
          await record.write({ decidedWishes: ids });
        } catch (err) {
          const why = err instanceof Error ? err.message : 'it could not be saved.';
          change(() => ({ error: `Decided on this device. Your others may show that request again: ${why}` }));
        }
      });
    },
    [record, change],
  );

  const idsOf = useCallback(
    (groupId: string, who: string) => {
      // Only the newest counts, so only that one is kept: somebody asking five
      // hundred times must not push every other decision out of the record.
      const newest = newestWishes([...wishes.values()].filter((w) => w.groupId === groupId && w.pubkey === who), 'pubkey');
      return [...newest.values()].map((w) => w.id);
    },
    [wishes],
  );

  const desk = useMemo<WishDesk>(() => {
    const projects = new Map<string, ProjectWishes>();
    for (const [id, p] of open) {
      const joining = p.joining.filter((w) => checked.has(w.id));
      const leaving = p.leaving.filter((w) => checked.has(w.id));
      if (joining.length + leaving.length > 0) projects.set(id, { ...p, joining, leaving });
    }
    const settle = (groupId: string, who: string) => {
      const gone = idsOf(groupId, who);
      keep(gone);
      save(gone);
    };
    const ids = [...projects.values()].flatMap((p) => [...p.joining, ...p.leaving]).map((w) => w.id);
    return {
      projects,
      unseen: ids.filter((id) => !seen.has(id)).length,
      markSeen: () => {
        const next = new Set([...seen, ...ids]);
        if (me) seenShelf.write(me, next);
        change(() => ({ seen: next }));
      },
      settle,
      stillOpen: async (groupId, who) => {
        setUnheard(() => 0);
        const ids = idsOf(groupId, who);
        if (!record || ids.length === 0) return true;
        try {
          const known = new Set((await record.load()).decidedWishes);
          keep(known);
          return !ids.some((id) => known.has(id));
        } catch {
          return true; // Nothing says otherwise, and the owner decides.
        }
      },
      error,
    };
  }, [checked, open, seen, me, keep, save, change, idsOf, error, record, setUnheard]);

  return (
    <WishDeskContext.Provider value={desk}>
      {groups.filter((m) => m.isOwner).map((m) => (
        <TakeOver key={`${me} ${m.group.identifier}`} groupId={m.group.identifier} />
      ))}
      {children}
    </WishDeskContext.Provider>
  );
}

const nothing = () => {};
/**
 * A project handed to the reader: its lists become theirs as soon as they open
 * Space, not only when they open the project. A relay that gives a private project
 * to its members goes by the lists of today's owner, so until then it would give
 * it to nobody else.
 */
function TakeOver({ groupId }: { groupId: string }) {
  useTakeOver(groupId, nothing);
  return null;
}
