/**
 * @fileoverview Whose pictures load by themselves.
 *
 * A picture sits on a server its author chose, and loading it tells that server
 * the reader's address. Following someone, or posting it yourself, is a choice;
 * appearing in a web-of-trust or Global feed is not. So for everyone else
 * nothing is asked of any outside host until the reader taps, unless they turned
 * that off for this device.
 */

import { create } from 'zustand';
import { useAuthStore } from '@/stores/authStore';
import { useContactsStore } from '@/stores/contactsStore';

const KEY = 'cloistr-space-load-stranger-media';

function stored(): boolean {
  try {
    return localStorage.getItem(KEY) === '1';
  } catch {
    return false;
  }
}

interface StrangerMediaPref {
  always: boolean;
  setAlways: (always: boolean) => void;
}

/** 'Always load pictures from people I don't follow', on this device. Off by default. */
export const useStrangerMediaPref = create<StrangerMediaPref>((set) => ({
  always: stored(),
  setAlways: (always) => {
    try {
      if (always) localStorage.setItem(KEY, '1');
      else localStorage.removeItem(KEY);
    } catch {
      // Kept for this visit only.
    }
    set({ always });
  },
}));

/** While the contact list is still being read nobody counts as followed: a picture can wait, a request cannot be taken back. */
export function useLoadsMediaOf(author: string): boolean {
  const always = useStrangerMediaPref((s) => s.always);
  const me = useAuthStore((s) => s.pubkey);
  const follows = useContactsStore((s) => s.contacts.get(author)?.isFollowing === true);
  return always || author === me || follows;
}
