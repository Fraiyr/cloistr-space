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
  /** It has really answered one, and wanted to know nothing. */
  private asksNobody = false;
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
    private readonly hasSigner: () => boolean,
  ) {}

  connected(): void {
    this.knocked = false;
    this.asksNobody = false;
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
    void this.knock().then(
      () =>
        setTimeout(() => {
          if (mine === this.connection) this.asksNobody = !this.challenged;
          heard();
        }, BESIDE_MS),
      () => {},
    );
  }

  /** Whether it wanted to know who this is, on the connection there is now. */
  hasAsked(): boolean {
    return this.challenged;
  }

  /** The relay asks who this is; NDK answers right after. It asks once per connection. */
  challengedBy(relay: NDKRelay): void {
    this.challenged = true;
    this.asksNobody = false;
    this.stopLooking();
    let left = MAX_LOOKS;
    this.looking = setInterval(() => {
      if (relay.status === NDKRelayStatus.AUTHENTICATED) {
        this.stopLooking();
        this.failed = false;
        for (const told of [...this.onSigned]) told();
      } else if (relay.status < NDKRelayStatus.CONNECTED || --left === 0) {
        this.stopLooking(); // Gone, or nobody answers at the signer.
        this.failed = true;
      } else if (relay.status === NDKRelayStatus.AUTH_REQUESTED && !this.failed) {
        // Refused, which ends the waiting but not the looking: after a switch of
        // accounts NDK may sign for a connection that is gone already, and the real
        // sign-in succeeds a moment later.
        this.failed = true;
      } else return;
      this.settle();
    }, LOOK_EVERY_MS);
  }

  /** The signer said no. NDK only logs that, and the status goes on saying "connected". */
  refused(): void {
    this.failed = true;
    this.settle();
  }

  private stopLooking(): void {
    clearInterval(this.looking);
  }

  /** True while it is still worth waiting for the sign-in. */
  isPending(): boolean {
    if (!this.hasSigner()) return false; // Nobody who could sign in.
    const relay = this.relay();
    if (!relay || relay.status < NDKRelayStatus.CONNECTED) return true;
    if (relay.status === NDKRelayStatus.AUTHENTICATED || this.failed) return false;
    return this.challenged || !this.knocked;
  }

  /**
   * Ask something, and learn whether the answer was meant for a stranger.
   *
   * What counts is who the relay took us for when it was ASKED. Looking only before
   * asking misses a slow relay, whose first answer and "who are you?" come together;
   * looking only afterwards misses a sign-in that finished in between. An answer for
   * a stranger leaves out private projects without a word, so it is asked once more.
   */
  async ask<T>(question: () => Promise<T>): Promise<{ answer: T; asStranger: boolean }> {
    for (let again = false; ; again = true) {
      await this.settled();
      const gaveUp = this.isPending() || this.failed;
      const connection = this.connection;
      const known = this.relay()?.status === NDKRelayStatus.AUTHENTICATED;
      const answer = await question();
      if (!known && !this.asksNobody) await new Promise((r) => setTimeout(r, BESIDE_MS));
      const sameConnection = connection === this.connection;
      const asStranger = !(sameConnection && (known || !this.challenged));
      // Waiting a second time for the same signer would not change the answer.
      if (!asStranger || again || (gaveUp && sameConnection)) return { answer, asStranger };
    }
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
