/**
 * @fileoverview Hook for group ownership: resolve the current owner and
 * provide the owner-only transfer action.
 *
 * Ownership is derived from the d-tag, not from event timestamps. See
 * ownership.ts for the full reasoning. This hook fetches all kind:39000 events
 * for the group's d-tag, passes them with the identifier to resolveOwnership(),
 * and presents the result to the UI.
 *
 * SAME READ-BEFORE-PUBLISH DISCIPLINE as readMembers and readAdmins in
 * useGroupAdmin. A transfer publishes a kind:39000, which is addressable and
 * replaces its predecessor wholesale. A stale or failed read must not become
 * a publish that wipes the group's name.
 */

import { useRef, useState, useEffect, useCallback } from 'react';
import { create } from 'zustand';
import { useHeadlessAdapters, useNdk } from '@/services/nostr';
import { useAuthStore } from '@/stores/authStore';
import { GROUP_METADATA_KIND } from '@/types/groups';
import { resolveOwnership, type OwnershipResolution } from './ownership';
import { normalizePubkey, REFUSAL_MESSAGE } from './membershipEdits';
import { withFirstRecordNdk } from './firstRecord';
import { takeOverProject, transferGroup } from './groupService';

export type { OwnershipResolution };

export interface UseGroupOwnerReturn {
  /**
   * Resolved ownership. Two states:
   *   { status: 'owner'; ownerPubkey; fromTransfer } — chain resolved.
   *   { status: 'legacy' } — identifier predates pubkey-aware scheme;
   *     ownership unverifiable. NOT a fallback to earliest-wins.
   * Null while loading.
   */
  ownership: OwnershipResolution | null;
  isLoading: boolean;
  /**
   * True when the signed-in user is the current owner.
   * Fails CLOSED while loading or for legacy groups — owner-gated controls
   * are hidden rather than offered and then refused.
   */
  isOwner: boolean;
  /**
   * Transfer ownership to another pubkey. Owner-only.
   *
   * Re-reads the chain before publishing. A stale or unconfirmed ownership
   * check produces no publish — same discipline as readAdmins.
   */
  transferOwnership: (successorPubkey: string) => Promise<void>;
  isBusy: boolean;
  error: string | null;
  notice: string | null;
  dismiss: () => void;
}

export function useGroupOwner(groupId: string): UseGroupOwnerReturn {
  const { fetchFromOwnRelays, readFromHomeRelay, isConnected, projectSignIns } = useNdk();
  const { pubkey } = useAuthStore();

  const [ownership, setOwnership] = useState<OwnershipResolution | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [isBusy, setIsBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  // Promise-chained rather than async/await: every setState call here needs
  // to run from inside a .then()/.catch()/.finally() callback (a genuine
  // response to fetchFromOwnRelays settling), not synchronously in loadOwnership's
  // own body -- react-hooks/set-state-in-effect flags the latter even when
  // it is behind an await, since the effect below still calls this function
  // directly and, statically, that is indistinguishable from an unconditional
  // render-triggering update.
  const loadOwnership = useCallback(() => {
    if (!fetchFromOwnRelays || !isConnected) {
      return Promise.resolve().then(() => setIsLoading(false));
    }

    return Promise.resolve()
      .then(() => setIsLoading(true))
      .then(() =>
        fetchFromOwnRelays({
          kinds: [GROUP_METADATA_KIND as number],
          '#d': [groupId],
        })
      )
      .then((events) => withFirstRecordNdk(groupId, events, readFromHomeRelay))
      .then((events) => {
        // groupId IS the d-tag (identifier). Pass it to resolveOwnership so the
        // pubkey prefix can be extracted without a separate query.
        setOwnership(resolveOwnership(groupId, events.filter((e) => e.kind === GROUP_METADATA_KIND)));
      })
      .catch(() => {
        // Unknown owner is not fatal. isOwner fails closed (false), so nothing
        // owner-gated is offered, which is the safe state.
      })
      .finally(() => setIsLoading(false));
  }, [fetchFromOwnRelays, readFromHomeRelay, isConnected, groupId]);

  useEffect(() => {
    void loadOwnership();
  }, [loadOwnership, projectSignIns]);

  const { signer, relay } = useHeadlessAdapters();

  // Fails CLOSED: false while loading, for legacy groups, and on error.
  const isOwner =
    !isLoading &&
    !!pubkey &&
    ownership?.status === 'owner' &&
    ownership.ownerPubkey === pubkey;

  const transferOwnership = useCallback(
    async (successorInput: string) => {
      const successor = normalizePubkey(successorInput);
      if (!successor.ok) {
        setNotice(REFUSAL_MESSAGE[successor.reason]);
        return;
      }
      if (!signer || !relay || !isConnected) {
        setError('Not connected');
        return;
      }

      setIsBusy(true);
      setError(null);
      setNotice(null);
      try {
        // Reads the whole chain again first; a stale `isOwner` must not publish.
        const result = await transferGroup(signer, relay, groupId, successor.pubkey);
        if (!result.ok) {
          setNotice(result.reason ?? 'Nothing was changed.');
          return;
        }
        setNotice(
          'Ownership transferred. This client, and any client that checks the group identifier, will recognise the new owner.'
        );
        await loadOwnership();
      } catch (e) {
        setError(e instanceof Error ? e.message : 'The transfer was not saved.');
      } finally {
        setIsBusy(false);
      }
    },
    [signer, relay, isConnected, groupId, loadOwnership]
  );

  return {
    ownership,
    isLoading,
    isOwner,
    transferOwnership,
    isBusy,
    error,
    notice,
    dismiss: useCallback(() => {
      setError(null);
      setNotice(null);
    }, []),
  };
}

/** Done or under way, per person and project. A failed try is taken out. */
const takenOver = new Set<string>();

interface TakeOvers {
  /** Why the last try failed. */
  failed: Record<string, string>;
  /** When the lists were written, for everything that shows them. */
  done: Record<string, number>;
  tries: number;
}
const useTakeOverStore = create<TakeOvers>(() => ({ failed: {}, done: {}, tries: 0 }));
const setFailed = (key: string, reason?: string) =>
  useTakeOverStore.setState(({ failed: { [key]: _, ...rest } }) => ({ failed: reason ? { ...rest, [key]: reason } : rest }));

/** What to tell a new owner whose lists are not theirs yet, or null; and the way to try again at once. */
export function useTakeOverFailure(groupId: string): { reason: string; tryAgain: () => void } | null {
  const pubkey = useAuthStore((s) => s.pubkey);
  const key = `${pubkey}:${groupId}`;
  const reason = useTakeOverStore((s) => s.failed[key]);
  if (!reason) return null;
  return {
    reason,
    tryAgain: () => {
      setFailed(key);
      useTakeOverStore.setState(({ tries }) => ({ tries: tries + 1 }));
    },
  };
}

/**
 * Makes the project's lists the new owner's as soon as they are here; see
 * takeOverProject. Several places may ask for it: one does it, and `onDone` runs in
 * all of them, if something was written. Until it works the lists in force are still
 * the right ones.
 */
export function useTakeOver(groupId: string, onDone: () => void) {
  const { ownership, isOwner } = useGroupOwner(groupId);
  const { signer, relay } = useHeadlessAdapters();
  const pubkey = useAuthStore((s) => s.pubkey);
  const due = isOwner && ownership?.status === 'owner' && ownership.fromTransfer;
  const key = `${pubkey}:${groupId}`;
  const tries = useTakeOverStore((s) => s.tries);

  useEffect(() => {
    if (!due || !signer || !relay || takenOver.has(key)) return;
    takenOver.add(key);
    takeOverProject(signer, relay, groupId).then(
      (wrote) => {
        setFailed(key);
        if (wrote) useTakeOverStore.setState(({ done }) => ({ done: { ...done, [key]: Date.now() } }));
      },
      (e: unknown) => {
        takenOver.delete(key);
        setFailed(key, e instanceof Error ? e.message : 'It could not be saved.');
      },
    );
  }, [due, signer, relay, key, groupId, tries]);

  const doneAt = useTakeOverStore((s) => s.done[key]);
  const seenAt = useRef(doneAt);
  useEffect(() => {
    if (!doneAt || doneAt === seenAt.current) return;
    seenAt.current = doneAt;
    onDone();
  }, [doneAt, onDone]);
}
