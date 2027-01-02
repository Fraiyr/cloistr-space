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
import { MAX_CLOCK_SKEW_S, mergeLists, openThreadsList, usableRows, type ThreadRow, type ThreadsList, type ThreadStatusMark } from './threadsList';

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
const RELOAD_WAIT_MS = 30_000;
const NO_ROWS: ThreadRow[] = [];

export function useThreadRows(): { rows: ThreadRow[]; status: ListState['status'] } {
  const pubkey = useAuthStore((s) => s.pubkey);
  const { owner, rows, status } = useListStore();
  return owner === pubkey ? { rows, status } : { rows: NO_ROWS, status: 'idle' };
}

/**
 * Remember what a verified invitation said: in the row when there is one,
 * otherwise for the row its key will get. Owners repeat invitations with the
 * thread's status, which is how a member who was away learns of an archive.
 *
 * `about.owner` is set only when that person signed the invitation (see
 * openSealedHandoff). Anyone a member expects invitations from can sign one
 * naming THEMSELVES, so once a thread's owner is known, only the owner's own
 * word counts: anything else would let another member archive the thread.
 */
export function noteInvitation(threadPubkey: string, about: Partial<ThreadRow>): void {
  const { notes, rows, owner: me } = useListStore.getState();
  const row = rows.find((r) => r.tpk === threadPubkey);
  const known = row?.owner ?? notes.get(threadPubkey)?.owner;
  if (known && about.owner !== known) return;
  const now = Math.floor(Date.now() / 1000);
  const said = about.status && about.status.at > now + MAX_CLOCK_SKEW_S ? { ...about, status: undefined } : about;
  useListStore.setState({ notes: new Map(notes).set(threadPubkey, said) });
  if (!row || !me) return;
  const change = { ...row, ...said, name: row.name || said.name || '', status: said.status ?? row.status };
  const [next] = mergeLists({ v: 1, threads: [row] }, { v: 1, threads: [change] }).threads;
  if (next.owner !== row.owner || next.addr !== row.addr || next.status?.at !== row.status?.at) void writeRows([next], me).catch(() => {});
}

const keeping = new Set<string>();

/** Save newer statuses into the list, once each. */
export function keepStatuses(labels: ReadonlyMap<string, ThreadStatusMark>): void {
  const { rows, owner } = useListStore.getState();
  if (!owner) return;
  const newer = rows.filter((r) => (labels.get(r.tpk)?.at ?? 0) > (r.status?.at ?? 0));
  const fresh = newer.filter((r) => !keeping.has(`${r.tpk}:${labels.get(r.tpk)!.at}`));
  if (fresh.length === 0) return;
  fresh.forEach((r) => keeping.add(`${r.tpk}:${labels.get(r.tpk)!.at}`));
  void writeRows(fresh.map((r) => ({ ...r, status: labels.get(r.tpk) })), owner).catch(() => {
    fresh.forEach((r) => keeping.delete(`${r.tpk}:${labels.get(r.tpk)!.at}`));
  });
}

/** Saves run one at a time: two at once would each replace the other's. */
let saving: Promise<unknown> = Promise.resolve();
const SAVE_ATTEMPTS = 3;

/**
 * Add rows to `owner`'s list. Reads the list again first, because another
 * device may have added a thread since, and reads it back after, because one
 * may have done so meanwhile: a save counts only once every row is there.
 */
function writeRows(rows: ThreadRow[], owner: string): Promise<void> {
  const job = saving.then(() => saveNow(rows, owner));
  saving = job.catch(() => {});
  return job;
}

async function saveNow(rows: ThreadRow[], owner: string): Promise<void> {
  const check = () => {
    // The rows hold one person's keys: never put them in another's list.
    if (useListStore.getState().owner !== owner || useAuthStore.getState().pubkey !== owner) {
      throw new Error('You switched accounts, so this was not saved.');
    }
  };
  check();
  const { list } = useListStore.getState();
  if (!list) throw new Error('Your list of private threads has not loaded yet. Try again in a moment.');

  let want = rows;
  for (let attempt = 0; attempt < SAVE_ATTEMPTS; attempt++) {
    await list.load();
    check();
    await list.write({ v: 1, threads: want });
    const written = list.current()?.threads ?? want;
    const readBack = await list.load();
    check();
    const there = new Set(readBack.threads.map((r) => r.tpk));
    if (written.every((r) => there.has(r.tpk))) {
      useListStore.setState({ rows: usableRows(readBack), status: 'ready' });
      return;
    }
    want = written;
  }
  throw new Error('Your list of private threads kept changing while it was being saved. Try again in a moment.');
}

/** Save one row now, in the list of whoever is signed in as this is called; rejects when it is not there afterwards. */
export function useSaveThreadRow(): (row: ThreadRow) => Promise<void> {
  const pubkey = useAuthStore((s) => s.pubkey);
  return useCallback(
    (row: ThreadRow) => (pubkey ? writeRows([row], pubkey) : Promise.reject(new Error('Sign in first.'))),
    [pubkey],
  );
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
        useListStore.setState({ rows: usableRows(doc), status: 'ready' });
      },
      () => {
        if (current()) useListStore.setState({ status: 'failed' });
      },
    );
  }, [pubkey, signer, relay, isConnected, status]);

  // A relay that was down may be back.
  useEffect(() => {
    if (status !== 'failed') return;
    const timer = setTimeout(() => useListStore.setState({ status: 'idle' }), RELOAD_WAIT_MS);
    return () => clearTimeout(timer);
  }, [status]);

  // However a row got here, first load or a save that found another device's,
  // its thread should open.
  const { rows } = useThreadRows();
  useEffect(() => {
    for (const r of rows) {
      if (r.tid) keyStore.setName(r.tpk, r.tid);
      if (!keyStore.has(r.tpk)) keyStore.importHex(r.tpk, r.sec);
    }
  }, [rows, keyStore]);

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
        if (missing.length > 0) void writeRows(missing, pubkey).catch(() => {});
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
