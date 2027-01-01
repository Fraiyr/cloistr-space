/**
 * @fileoverview The person's contact list could not be read. Not the same as an
 * empty one, so this never says they follow nobody and offers no import.
 */

import { useContactsSync } from '@/services/crdt/useContactsSync';

export function ContactsUnreadNotice() {
  const { sync, isSyncing } = useContactsSync({ autoSync: false, subscribeToUpdates: false, autoImportKind3: false });
  return (
    <div
      role="status"
      className="flex flex-wrap items-center gap-3 rounded-lg border border-cloistr-warning/30 bg-cloistr-warning/5 px-4 py-2 text-sm text-cloistr-light/80"
    >
      <span>Space could not read your contact list. None of your relays answered in time. Nothing in it was changed.</span>
      <button
        onClick={() => void sync()}
        disabled={isSyncing}
        className="min-h-[44px] text-cloistr-primary underline hover:no-underline disabled:opacity-50"
      >
        {isSyncing ? 'Reading…' : 'Try again'}
      </button>
    </div>
  );
}
