/**
 * @fileoverview React state for "which Social tab did this person pick."
 *
 * Thin glue over feedPrefs.ts: local storage answers instantly so the tab
 * never flashes, the kind:30078 event brings in another device's choice when
 * this one has never picked, and every write is debounced so tapping through
 * tabs asks the signer once rather than once per tap.
 *
 * Per-account, the same way useThreadKeyLoader is: an account switch resets
 * to the NEW account's own local value (or the default) and throws away any
 * pending sync, because that sync would otherwise publish the previous
 * person's choice under the new person's key.
 */

import { useCallback, useEffect, useRef, useState } from 'react';
import { useHeadlessAdapters } from '@/services/nostr';
import { useAuthStore } from '@/stores/authStore';
import { readLocal, writeLocal, loadRemote, savePref } from './feedPrefs';
import type { FeedMode } from '@/types/social';

const DEFAULT_MODE: FeedMode = 'wot';

/** Quick taps through the tabs collapse into one publish. */
const SYNC_DEBOUNCE_MS = 2000;

interface UseFeedModePrefReturn {
  mode: FeedMode;
  choose: (mode: FeedMode) => void;
}

function ownerKeyFor(pubkey: string | null): string {
  return pubkey ?? 'anon';
}

export function useFeedModePref(): UseFeedModePrefReturn {
  const { pubkey } = useAuthStore();
  const { signer, relay } = useHeadlessAdapters();

  const owner = ownerKeyFor(pubkey);
  const ownerRef = useRef(owner);

  const [mode, setMode] = useState<FeedMode>(() => readLocal(owner) ?? DEFAULT_MODE);

  // True once this account has picked a tab -- locally before this mount, or
  // by calling choose() since. Either way the remote preference below must
  // never clobber it.
  const chosenRef = useRef(readLocal(owner) !== null);

  const debounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pendingRef = useRef<FeedMode | null>(null);

  const clearPendingSync = useCallback(() => {
    if (debounceRef.current) {
      clearTimeout(debounceRef.current);
      debounceRef.current = null;
    }
    pendingRef.current = null;
  }, []);

  // Account switch (including the initial null-pubkey -> signed-in-pubkey
  // transition): start over from the new account's own local value, not the
  // previous account's in-memory one, and drop any sync still in flight for
  // the account being left -- it must not publish under the new identity.
  useEffect(() => {
    if (ownerRef.current === owner) return;
    ownerRef.current = owner;
    clearPendingSync();
    chosenRef.current = readLocal(owner) !== null;
    void Promise.resolve().then(() => setMode(readLocal(owner) ?? DEFAULT_MODE));
  }, [owner, clearPendingSync]);

  // Adopt the remote preference when this account has never chosen locally.
  // "Never chosen" can stop being true while this is in flight -- choose()
  // sets chosenRef synchronously, so the check at resolution time is what
  // keeps a slow read from overriding a tap that happened in the meantime.
  useEffect(() => {
    if (!relay || !pubkey || chosenRef.current) return;
    const atOwner = owner;
    let cancelled = false;

    void loadRemote(relay, pubkey).then((result) => {
      if (cancelled || ownerRef.current !== atOwner || chosenRef.current) return;
      if (result.ok && result.mode) {
        setMode(result.mode);
        writeLocal(atOwner, result.mode);
      }
    });

    return () => {
      cancelled = true;
    };
  }, [relay, pubkey, owner]);

  useEffect(() => clearPendingSync, [clearPendingSync]);

  const choose = useCallback(
    (next: FeedMode) => {
      chosenRef.current = true;
      setMode(next);
      writeLocal(owner, next);

      const atOwner = owner;
      pendingRef.current = next;
      if (debounceRef.current) clearTimeout(debounceRef.current);
      debounceRef.current = setTimeout(() => {
        debounceRef.current = null;
        const toSync = pendingRef.current;
        pendingRef.current = null;
        if (toSync === null || !signer || !relay || ownerRef.current !== atOwner) return;
        // A failed sync keeps the local (and in-memory) choice. It is not
        // surfaced as an error: this device already has the right tab, and a
        // later successful sync -- here or from another device -- settles it.
        void savePref(signer, relay, toSync).catch(() => {});
      }, SYNC_DEBOUNCE_MS);
    },
    [owner, signer, relay],
  );

  return { mode, choose };
}
