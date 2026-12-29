/**
 * @fileoverview Start a private thread from the UI (see privateThreadService).
 * Every invitation is recorded, so useHandoffResender repeats it daily for a
 * while, and sends the ones that failed the first time.
 */

import { useCallback } from 'react';
import { useAuth } from '@/components/auth/AuthProvider';
import { useAuthStore } from '@/stores/authStore';
import { createPrivateThread, type CreatedThread } from './privateThreadService';
import { openHandoffGrants } from './handoffGrants';
import { getWindowId } from './bucketCrypto';
import { useThreadKeyGrant } from './useThreadKeyGrant';
import { useThreadKeyStore } from './useThreadKeyStore';
import { useSaveThreadRow, useThreadRows } from './useThreadsList';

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
      const made = await createPrivateThread(signer, input, saveRow);
      const { row, notInvited } = made;
      if (useAuthStore.getState().pubkey !== pubkey) return made;
      keyStore.setName(row.tpk, row.tid!);
      keyStore.importHex(row.tpk, row.sec);

      const encrypt = signer.nip44Encrypt?.bind(signer);
      const decrypt = signer.nip44Decrypt?.bind(signer);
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
