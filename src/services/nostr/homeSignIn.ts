/**
 * @fileoverview Does the relay that holds the projects know yet who is asking?
 *
 * It gives a private project only to members who have signed in (NIP-42), and
 * signing in takes a round trip to the person's signer. Asked before that, it
 * answers as if the project did not exist, and a member would miss it until they
 * reload.
 *
 * NDK's own word for it cannot be used. It says "authed" when it starts to sign in
 * as well as when it has, and after a while not at all: ending a question removes
 * a listener that was never added, which takes the pool's own away. So the relay's
 * status is looked at from the moment it asks who this is.
 */

import { NDKRelayStatus, type NDKRelay } from '@nostr-dev-kit/ndk';

/** The request to sign in comes beside the answer, before or right after it. */
export const BESIDE_MS = 250;
/** A relay that does not answer at all is not waited for longer. */
export const KNOCK_WAIT_MS = 5000;
const LOOK_EVERY_MS = 50;
/** Two minutes: someone may have to approve it by hand. */
const MAX_LOOKS = 2400;
/** Longest anybody waits for a signer before being told what there is without it. */
export const SIGN_IN_WAIT_MS = 8000;

export class HomeSignIn {
  /** It has answered a question about projects on this connection. */
  private knocked = false;
  private connection = 0;
  private challenged = false;
  private failed = false;
  private looking: ReturnType<typeof setInterval> | undefined;
  private readonly onSigned = new Set<() => void>();
  private readonly onSettled = new Set<() => void>();

  /**
   * @param knock Asks the relay something about projects. It asks who somebody is
   *   only when that matters, so without this an empty first answer would be taken
   *   for the whole truth.
   */
  constructor(
    private readonly relay: () => NDKRelay | undefined,
    private readonly knock: () => Promise<void>,
  ) {}

  connected(): void {
    this.knocked = false;
    this.challenged = false;
    this.failed = false;
    this.stopLooking();
    const mine = ++this.connection;
    const heard = () => {
      if (mine !== this.connection) return;
      this.knocked = true;
      this.settle();
    };
    setTimeout(heard, KNOCK_WAIT_MS);
    void this.knock().then(() => setTimeout(heard, BESIDE_MS), () => {});
  }

  /** The relay asks who this is; NDK answers right after. */
  challengedBy(relay: NDKRelay): void {
    this.challenged = true;
    this.stopLooking();
    let left = MAX_LOOKS;
    this.looking = setInterval(() => {
      if (relay.status === NDKRelayStatus.AUTHENTICATED) {
        this.stopLooking();
        for (const told of [...this.onSigned]) told();
      } else if (relay.status === NDKRelayStatus.AUTH_REQUESTED || relay.status < NDKRelayStatus.CONNECTED || --left === 0) {
        // Refused, gone, or nobody answers at the signer.
        this.stopLooking();
        this.failed = true;
      } else return;
      this.settle();
    }, LOOK_EVERY_MS);
  }

  private stopLooking(): void {
    clearInterval(this.looking);
  }

  /** True while it is still worth waiting for the sign-in. */
  isPending(): boolean {
    const relay = this.relay();
    if (!relay || relay.status < NDKRelayStatus.CONNECTED) return true;
    if (relay.status === NDKRelayStatus.AUTHENTICATED || this.failed) return false;
    return this.challenged || !this.knocked;
  }

  /** It asked who this is and has not been told: what it leaves out, it does not say. */
  isUnknownToIt(): boolean {
    return this.challenged && this.relay()?.status !== NDKRelayStatus.AUTHENTICATED;
  }

  /** Resolves once signed in, or once it is clear that it will not happen soon. Never rejects. */
  settled(): Promise<void> {
    if (!this.isPending()) return Promise.resolve();
    return new Promise((resolve) => {
      const done = () => {
        clearTimeout(timer);
        this.onSettled.delete(check);
        resolve();
      };
      const check = () => {
        if (!this.isPending()) done();
      };
      const timer = setTimeout(done, SIGN_IN_WAIT_MS);
      this.onSettled.add(check);
    });
  }

  /** Told at every sign-in, so also after the connection was lost and made again. */
  onSignIn(told: () => void): () => void {
    this.onSigned.add(told);
    return () => void this.onSigned.delete(told);
  }

  private settle(): void {
    for (const check of [...this.onSettled]) check();
  }
}
