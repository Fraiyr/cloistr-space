/**
 * @fileoverview The signed-in user's list of private threads, loaded once and
 * kept in step with the keys this device holds, both ways: rows from the list
 * put keys in the store, and keys the list lacks (from before it existed, or
 * from an accepted invitation) are added to it.
 */

import { useCallback, useEffect } from 'react';
import { create } from 'zustand';
import type { LoadThenWrite } from '@cloistr/threads';
import { useAuth } from '@/components/auth/AuthProvider';
import { useAuthStore } from '@/stores/authStore';
import { useHeadlessAdapters, useNdk } from '@/services/nostr';
import { useThreadKeyStore, useThreadKeysRestored } from './useThreadKeyStore';
import { mergeLists, openThreadsList, usableRows, type ThreadRow, type ThreadsList, type ThreadStatusMark } from './threadsList';

interface ListState {
  owner: string | null;
  rows: ThreadRow[];
  status: 'idle' | 'loading' | 'ready' | 'failed';
  list: LoadThenWrite<ThreadsList> | null;
  /** What verified invitations said about threads whose row is not written yet. */
  notes: Map<string, Partial<ThreadRow>>;
}

const EMPTY: ListState = { owner: null, rows: [], status: 'idle', list: null, notes: new Map() };
const useListStore = create<ListState>(() => EMPTY);

/** Several keys restored together become one write. */
const SAVE_WAIT_MS = 3_000;

export function useThreadRows(): { rows: ThreadRow[]; status: ListState['status'] } {
  const pubkey = useAuthStore((s) => s.pubkey);
  const { owner, rows, status } = useListStore();
  return owner === pubkey ? { rows, status } : { rows: [], status: 'idle' };
}

/**
 * Remember what a verified invitation said: in the row when there is one,
 * otherwise for the row its key will get. Owners repeat invitations with the
 * thread's status, which is how a member who was away learns of an archive.
 */
export function noteInvitation(threadPubkey: string, about: Partial<ThreadRow>): void {
  const { notes, rows } = useListStore.getState();
  useListStore.setState({ notes: new Map(notes).set(threadPubkey, about) });
  const row = rows.find((r) => r.tpk === threadPubkey);
  if (!row) return;
  const [next] = mergeLists({ v: 1, threads: [row] }, { v: 1, threads: [{ ...row, ...about, name: row.name || about.name || '' }] }).threads;
  if (next.owner !== row.owner || next.status?.at !== row.status?.at) void writeRows([next]).catch(() => {});
}

const keeping = new Set<string>();

/** Save newer statuses into the list, once each. */
export function keepStatuses(labels: ReadonlyMap<string, ThreadStatusMark>): void {
  const { rows } = useListStore.getState();
  const newer = rows.filter((r) => (labels.get(r.tpk)?.at ?? 0) > (r.status?.at ?? 0));
  const fresh = newer.filter((r) => !keeping.has(`${r.tpk}:${labels.get(r.tpk)!.at}`));
  if (fresh.length === 0) return;
  fresh.forEach((r) => keeping.add(`${r.tpk}:${labels.get(r.tpk)!.at}`));
  void writeRows(fresh.map((r) => ({ ...r, status: labels.get(r.tpk) }))).catch(() => {
    fresh.forEach((r) => keeping.delete(`${r.tpk}:${labels.get(r.tpk)!.at}`));
  });
}

async function writeRows(rows: ThreadRow[]): Promise<void> {
  const { list, owner } = useListStore.getState();
  if (!list) throw new Error('Your list of private threads has not loaded yet. Try again in a moment.');
  if (!list.isLoaded()) await list.load();
  await list.write({ v: 1, threads: rows });
  if (useListStore.getState().owner === owner) {
    useListStore.setState({ rows: usableRows(list.current() ?? { v: 1, threads: rows }), status: 'ready' });
  }
}

/** Save one row now; rejects when no relay took it. */
export function useSaveThreadRow(): (row: ThreadRow) => Promise<void> {
  return useCallback((row: ThreadRow) => writeRows([row]), []);
}

/** Mounted once, in MainLayout. */
export function useThreadsListSync(): void {
  const { signer } = useAuth();
  const { relay } = useHeadlessAdapters();
  const { isConnected } = useNdk();
  const pubkey = useAuthStore((s) => s.pubkey);
  const keyStore = useThreadKeyStore();
  const restored = useThreadKeysRestored();
  const status = useListStore((s) => (s.owner === pubkey ? s.status : 'idle'));

  useEffect(() => {
    if (!pubkey || !signer?.nip44Decrypt || !relay || !isConnected) return;
    if (useListStore.getState().owner === pubkey && useListStore.getState().status !== 'idle') return;

    const list = openThreadsList(signer, relay);
    useListStore.setState({ ...EMPTY, owner: pubkey, status: 'loading', list });
    const current = () => useListStore.getState().list === list && useAuthStore.getState().pubkey === pubkey;
    list.load().then(
      (doc) => {
        if (!current()) return;
        const rows = usableRows(doc);
        for (const r of rows) {
          if (r.tid) keyStore.setName(r.tpk, r.tid);
          if (!keyStore.has(r.tpk)) keyStore.importHex(r.tpk, r.sec);
        }
        useListStore.setState({ rows, status: 'ready' });
      },
      () => {
        if (current()) useListStore.setState({ status: 'failed' });
      },
    );
  }, [pubkey, signer, relay, isConnected, keyStore]);

  useEffect(() => {
    if (!pubkey) useListStore.setState(EMPTY);
  }, [pubkey]);

  // Only after both sides are read: before that, "missing" means "not looked".
  useEffect(() => {
    if (!pubkey || status !== 'ready' || !restored) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const addMissing = () => {
      clearTimeout(timer);
      timer = setTimeout(() => {
        const { owner, list, notes } = useListStore.getState();
        if (owner !== pubkey || useAuthStore.getState().pubkey !== pubkey) return;
        const listed = new Set((list?.current()?.threads ?? []).map((r) => r.tpk));
        const now = Math.floor(Date.now() / 1000);
        const missing = [...keyStore.entries()]
          .filter(([tpk]) => !listed.has(tpk))
          .map(([tpk]): ThreadRow => {
            const tid = keyStore.getName(tpk);
            return { tpk, sec: keyStore.exportHex(tpk)!, hist: [], name: tid ?? '', vis: 'private', tid, added: now, left: null, ...notes.get(tpk) };
          });
        // Failed: the keys are still saved on this device, and it is tried
        // again at the next key or the next visit.
        if (missing.length > 0) void writeRows(missing).catch(() => {});
      }, SAVE_WAIT_MS);
    };
    addMissing();
    const off = keyStore.onKeyAdded(addMissing);
    return () => {
      clearTimeout(timer);
      off();
    };
  }, [pubkey, status, restored, keyStore]);
}
