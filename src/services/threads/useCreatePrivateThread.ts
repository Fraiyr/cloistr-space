/**
 * @fileoverview Start a private thread from the UI (see privateThreadService).
 * Every invitation is recorded, so useHandoffResender repeats it daily for a
 * while, and sends the ones that failed the first time.
 */

import { useCallback } from 'react';
import { useAuth } from '@/components/auth/AuthProvider';
import { useAuthStore } from '@/stores/authStore';
import { archivePrivateThread, createPrivateThread, type CreatedThread, type ThreadDraft } from './privateThreadService';
import { saveThreadKey } from './threadKeyPersistence';
import type { ThreadRow } from './threadsList';
import { openHandoffGrants } from './handoffGrants';
import { getWindowId } from './bucketCrypto';
import { useThreadKeyGrant } from './useThreadKeyGrant';
import { useThreadKeyStore } from './useThreadKeyStore';
import { useSaveThreadRow, useThreadRows } from './useThreadsList';

/** Kept outside the form, which people close and open again when a send fails. */
const draft: { current: ThreadDraft | null } = { current: null };

export function useCreatePrivateThread(): {
  create: (input: { title: string; body: string; members: string[] }) => Promise<CreatedThread>;
  canCreate: boolean;
} {
  const { signer } = useAuth();
  const pubkey = useAuthStore((s) => s.pubkey);
  const keyStore = useThreadKeyStore();
  const { canGrant } = useThreadKeyGrant();
  const { status } = useThreadRows();
  const saveRow = useSaveThreadRow();

  const create = useCallback(
    async (input: { title: string; body: string; members: string[] }) => {
      if (!signer || !pubkey) throw new Error('Sign in to start a thread.');
      const encrypt = signer.nip44Encrypt?.bind(signer);
      const decrypt = signer.nip44Decrypt?.bind(signer);
      const save = async (row: ThreadRow) => {
        if (row.owner !== pubkey) throw new Error('You switched accounts, so the thread was not started.');
        // On this device first, encrypted: from here on the key cannot be lost
        // with the tab, whatever the relays do.
        if (encrypt) await saveThreadKey(row.tpk, row.sec, pubkey, encrypt, localStorage, row.tid);
        await saveRow(row);
      };
      const made = await createPrivateThread(signer, input, save, {}, draft);
      const { row, notInvited } = made;
      if (useAuthStore.getState().pubkey !== pubkey) return made;
      keyStore.setName(row.tpk, row.tid!);
      keyStore.importHex(row.tpk, row.sec);
      if (encrypt && decrypt) {
        const grants = await openHandoffGrants(pubkey, { encrypt, decrypt }, () => useAuthStore.getState().pubkey === pubkey);
        const today = getWindowId();
        for (const m of new Set(input.members)) {
          // One that failed is filed under yesterday, which makes it due now.
          if (m !== pubkey) await grants.record(row.tpk, m, row.tid!, notInvited.includes(m) ? today - 1 : today);
        }
      }
      return made;
    },
    [signer, pubkey, keyStore, saveRow],
  );

  return { create, canCreate: canGrant && status !== 'idle' };
}

/**
 * Archive a private thread the user started. Its members are told by the
 * sealed label, and by their invitations being repeated with the new status
 * for the usual two weeks, so one who was away learns of it too.
 */
export function useArchivePrivateThread(): (threadPubkey: string) => Promise<void> {
  const { signer } = useAuth();
  const pubkey = useAuthStore((s) => s.pubkey);
  const { rows } = useThreadRows();
  const saveRow = useSaveThreadRow();

  return useCallback(
    async (threadPubkey: string) => {
      const row = rows.find((r) => r.tpk === threadPubkey);
      if (!signer || !pubkey || !row) throw new Error('Your list of private threads has not loaded yet. Try again in a moment.');
      await saveRow(await archivePrivateThread(signer, row));

      const encrypt = signer.nip44Encrypt?.bind(signer);
      const decrypt = signer.nip44Decrypt?.bind(signer);
      if (!encrypt || !decrypt || !row.tid) return;
      const grants = await openHandoffGrants(pubkey, { encrypt, decrypt }, () => useAuthStore.getState().pubkey === pubkey);
      for (const m of row.members ?? []) await grants.record(row.tpk, m, row.tid, getWindowId());
    },
    [signer, pubkey, rows, saveRow],
  );
}
