/**
 * @fileoverview One question for all names a page needs. Every post asks for the
 * people it mentions, every quote for its author: alone that is a question each,
 * 160 for one feed, and a relay refuses more than about a hundred at once.
 *
 * Whoever asks within a moment is put into one question, and somebody already being
 * asked about is not asked about again.
 */

import type { NDKFilter, NDKRelaySet, NDKSubscription } from '@nostr-dev-kit/ndk';
import { subscribeStream, type NDKEvent } from '@/services/nostr';
import { METADATA_KIND } from './profileEvents';

export const COLLECT_MS = 40;
/** Relays take up to 1000 in one question. */
const MOST_IN_ONE = 500;

type Subscribe = Parameters<typeof subscribeStream>[0];
type Listener = (event: NDKEvent) => void;

interface Question {
  sub?: NDKSubscription;
  /** Who still wants to know about whom. */
  people: Map<string, Set<Listener>>;
  newest: Map<string, NDKEvent>;
}
interface Desk {
  next?: Question;
  open: Set<Question>;
}

/** Per connection, then per set of relays: who is asked is a matter of privacy and never mixed. */
const desks = new WeakMap<Subscribe, Map<string, Desk>>();

const relaysOf = (relaySet?: NDKRelaySet) => (relaySet ? [...relaySet.relayUrls].sort().join(' ') : 'their own');

/**
 * @param of Which relays. 'their own' lets those people's relays see the reader's
 *   address, so only for people the reader chose.
 * @returns what ends it. The question itself ends with the last who wanted to know.
 */
export function askForProfiles(subscribe: Subscribe, pubkeys: string[], listener: Listener, of: NDKRelaySet | 'their own'): () => void {
  const relaySet = of === 'their own' ? undefined : of;
  const forRelays = desks.get(subscribe) ?? new Map<string, Desk>();
  desks.set(subscribe, forRelays);
  const key = relaysOf(relaySet);
  const desk: Desk = forRelays.get(key) ?? { open: new Set() };
  forRelays.set(key, desk);
  const joined: [Question, string][] = [];
  const known: NDKEvent[] = [];

  const join = (question: Question, pubkey: string) => {
    const wanting = question.people.get(pubkey) ?? new Set();
    question.people.set(pubkey, wanting.add(listener));
    joined.push([question, pubkey]);
  };

  for (const pubkey of new Set(pubkeys)) {
    const asked = [...desk.open].find((q) => q.people.has(pubkey));
    if (asked) {
      join(asked, pubkey);
      const event = asked.newest.get(pubkey);
      if (event) known.push(event);
      continue;
    }
    if (!desk.next || desk.next.people.size >= MOST_IN_ONE) {
      const question: Question = { people: new Map(), newest: new Map() };
      desk.next = question;
      desk.open.add(question);
      setTimeout(() => {
        if (desk.next === question) desk.next = undefined;
        // Whoever nobody wants to know about any more is not asked about, nor counted as asked.
        for (const [p, wanting] of question.people) if (wanting.size === 0) question.people.delete(p);
        const authors = [...question.people.keys()];
        if (authors.length === 0) return void desk.open.delete(question);
        const filter: NDKFilter = { kinds: [METADATA_KIND], authors };
        const onEvent = (event: NDKEvent) => {
          const before = question.newest.get(event.pubkey);
          if (!before || (event.created_at ?? 0) >= (before.created_at ?? 0)) question.newest.set(event.pubkey, event);
          for (const tell of [...(question.people.get(event.pubkey) ?? [])]) tell(event);
        };
        question.sub = subscribeStream(subscribe, [filter], { onEvent }, relaySet && { relaySet });
      }, COLLECT_MS);
    }
    join(desk.next, pubkey);
  }
  let stopped = false;
  // Not within the call: whoever asks is often still setting itself up.
  if (known.length > 0) queueMicrotask(() => !stopped && known.forEach(listener));

  return () => {
    stopped = true;
    for (const [question, pubkey] of joined) question.people.get(pubkey)?.delete(listener);
    for (const question of new Set(joined.map(([q]) => q))) {
      // One not sent yet sees for itself that nobody is left.
      if (!question.sub || [...question.people.values()].some((w) => w.size > 0)) continue;
      question.sub.stop();
      desk.open.delete(question);
    }
  };
}
