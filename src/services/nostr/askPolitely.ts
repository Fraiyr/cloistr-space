/**
 * @fileoverview A relay that is asked too much at once refuses with "rate-limited",
 * and NDK leaves it at that: the question stays open in the page and is never
 * answered, so a name or a list is missing until a reload. All tabs of a household
 * share one allowance, and after a relay restart all of them come back together.
 *
 * Here such a question waits and is sent again, a few at a time and with a pause
 * that grows while the relay goes on refusing, for as long as somebody wants to know.
 * And when a lost connection is back, the questions of the page are spread over a few
 * seconds from the start. A page just opened asks at once: somebody is waiting.
 */

import type { NDKRelay } from '@nostr-dev-kit/ndk';

export const FIRST_PAUSE_MS = 1000;
export const LONGEST_PAUSE_MS = 30_000;
const AT_A_TIME = 5;
const MOST_AT_A_TIME = 20;
/** When a lost connection is back: so many at once, the others so many every so often. */
const FIRST_ONES = 10;
const THEN = 3;
const EVERY_MS = 250;
const COMING_BACK_MS = 10_000;

/** What is used of NDK's connection; private there. */
interface Question {
  subId: string;
  items?: Map<string, { subscription?: { closeOnEose?: boolean } }>;
}
interface Connection {
  openSubs: Map<string, Question>;
  onMessage(event: { data: string }): void;
  req(question: Question): void;
}

/** A reading that ends with its answer: somebody waits for it, and not for ever. */
const isReading = (question?: Question) => {
  const askers = [...(question?.items?.values() ?? [])];
  return askers.length > 0 && askers.every((a) => a.subscription?.closeOnEose === true);
};

const refusedForNow = (data: string): string | null => {
  if (!data.startsWith('["CLOSED"')) return null;
  try {
    const [, id, reason] = JSON.parse(data) as [string, string, string?];
    return /^rate-limited:/.test(reason ?? '') ? id : null;
  } catch {
    return null;
  }
};

/**
 * Before the relay connects: NDK hands its message handler to the socket there.
 * @returns to be called whenever the connection has ended: lost, and all tabs come back
 *   together, or closed by this page, and the next one is asked at once like the first.
 */
export function askPolitely(relay: NDKRelay): (how: 'lost' | 'closed') => void {
  const connection = relay.connectivity as unknown as Connection;
  // NDK's questions go through the relay's own copy of the connection's `req`.
  const way = relay as unknown as Pick<Connection, 'req'>;
  if (typeof connection?.onMessage !== 'function' || typeof way.req !== 'function') return () => {};
  const send = way.req;

  /**
   * Still wanted? NDK keeps an ended question until the relay has answered it, which
   * it never did here. Asked anew after a sign-in it has another id, and the old one
   * still leads to it: sent for both, it would be asked twice.
   */
  const wanted = (id: string): Question | undefined => {
    const question = connection.openSubs.get(id);
    if (question?.subId === id && question.items?.size !== 0) return question;
    connection.openSubs.delete(id);
    return undefined;
  };

  const readings: string[] = [];
  const line: string[] = [];
  let atOnce = Infinity;
  let backAt: number | undefined;
  let pacing: ReturnType<typeof setInterval> | undefined;
  const next = () => {
    for (let n = 0; n < THEN && readings.length + line.length > 0; ) {
      const question = wanted((readings.shift() ?? line.shift())!);
      if (!question) continue;
      send(question);
      n++;
    }
    if (readings.length + line.length > 0) return;
    clearInterval(pacing);
    pacing = undefined;
  };
  way.req = (question) => {
    backAt ??= Date.now();
    if (Date.now() - backAt > COMING_BACK_MS) atOnce = Infinity;
    if (readings.length + line.length === 0 && atOnce-- > 0) return send(question);
    connection.openSubs.set(question.subId, question); // so that it can be ended
    (isReading(question) ? readings : line).push(question.subId);
    pacing ??= setInterval(next, EVERY_MS);
  };

  const waiting = new Set<string>();
  /** Sent again at least once: refused anew, the pause was too short. */
  const sentAgain = new Set<string>();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let pause = FIRST_PAUSE_MS;
  let atATime = AT_A_TIME;
  let tooSoon = false;

  const later = () => {
    // Not all tabs in the same moment.
    timer ??= setTimeout(sendSome, pause * (0.75 + Math.random() / 2));
  };
  const sendSome = () => {
    timer = undefined;
    if (!tooSoon) {
      atATime = Math.min(atATime + AT_A_TIME, MOST_AT_A_TIME);
      pause = Math.max(pause / 2, FIRST_PAUSE_MS);
    }
    tooSoon = false;
    for (const id of sentAgain) if (!connection.openSubs.has(id)) sentAgain.delete(id);
    const first = (id: string) => Number(isReading(connection.openSubs.get(id)));
    for (const id of [...waiting].sort((a, b) => first(b) - first(a)).slice(0, atATime)) {
      waiting.delete(id);
      const question = wanted(id);
      if (!question) continue;
      sentAgain.add(id);
      send(question);
    }
    if (waiting.size > 0) later();
  };

  const onMessage = connection.onMessage;
  connection.onMessage = function (this: Connection, event) {
    const id = refusedForNow(String(event.data));
    if (id === null || !connection.openSubs.has(id)) return onMessage.call(connection, event);
    if (sentAgain.has(id) && !tooSoon) {
      tooSoon = true;
      atATime = AT_A_TIME;
      pause = Math.min(pause * 2, LONGEST_PAUSE_MS);
    }
    waiting.add(id);
    later();
  };
  // A new connection is asked everything anew.
  return (how) => {
    waiting.clear();
    sentAgain.clear();
    clearTimeout(timer);
    timer = undefined;
    pause = FIRST_PAUSE_MS;
    readings.length = line.length = 0;
    clearInterval(pacing);
    pacing = undefined;
    atOnce = how === 'lost' ? FIRST_ONES : Infinity;
    backAt = undefined;
  };
}
