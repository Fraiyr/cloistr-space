/**
 * @fileoverview Whose pictures load by themselves, and whose relays are asked.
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

/**
 * Someone the reader chose: themselves, or a person they follow. For anyone
 * else, ask only relays Space already uses (NdkService.getKnownRelaySet), never
 * the ones that person picked. The setting above is about pictures; it does not
 * change this.
 */
export const isChosen = (pubkey: string): boolean =>
  useAuthStore.getState().pubkey === pubkey || useContactsStore.getState().contacts.get(pubkey)?.isFollowing === true;

/** While the contact list is still being read nobody counts as followed: a picture can wait, a request cannot be taken back. */
export function useLoadsMediaOf(author: string): boolean {
  const always = useStrangerMediaPref((s) => s.always);
  const me = useAuthStore((s) => s.pubkey);
  const follows = useContactsStore((s) => s.contacts.get(author)?.isFollowing === true);
  return always || author === me || follows;
}

/** isChosen, for rendering: changes as soon as the reader follows them. */
export function useIsChosen(pubkey: string): boolean {
  const me = useAuthStore((s) => s.pubkey);
  const follows = useContactsStore((s) => s.contacts.get(pubkey)?.isFollowing === true);
  return me === pubkey || follows;
}

/**
 * Which of a comma-joined list of people are chosen, joined the same way. A
 * string so it changes only when the answer does: the contact list often
 * arrives after the first posts, and whoever it names must then be asked again.
 */
export function useChosenAmong(pubkeysKey: string): string {
  const me = useAuthStore((s) => s.pubkey);
  return useContactsStore((s) =>
    pubkeysKey.split(',').filter((p) => p && (p === me || s.contacts.get(p)?.isFollowing === true)).join(','));
}
