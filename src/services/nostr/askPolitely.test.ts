/** What a real connection cannot show in a fixed order; the rest is in readSignedIn.integration.test.ts. */
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { NDKRelay } from '@nostr-dev-kit/ndk';
import { askPolitely } from './askPolitely';

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

type Question = { subId: string; items: Map<string, { subscription: { closeOnEose: boolean } }> };
const question = (subId: string, closeOnEose = false): Question => ({ subId, items: new Map([['x', { subscription: { closeOnEose } }]]) });

function connection() {
  const sent: string[] = [];
  const openSubs = new Map<string, Question>();
  const req = (q: Question) => {
    sent.push(q.subId);
    openSubs.set(q.subId, q);
  };
  const relay = { req, connectivity: { openSubs, onMessage: (_: { data: string }) => {} } };
  const ended = askPolitely(relay as unknown as NDKRelay);
  const refuse = (id: string) => relay.connectivity.onMessage({ data: JSON.stringify(['CLOSED', id, 'rate-limited: too many']) });
  return { relay, sent, ended, refuse };
}
const many = (n: number) => Array.from({ length: n }, (_, i) => question(`live${i}`));

it('a refused question asked anew under another id is not sent for the old one too', () => {
  const { relay, sent, refuse } = connection();
  const q = question('old');
  relay.req(q);
  refuse('old');
  q.subId = 'new'; // as NDK does after a sign-in
  relay.req(q);
  vi.advanceTimersByTime(60_000);
  expect(sent).toEqual(['old', 'new']);
});

it('nor one that still stood in line', () => {
  const { relay, sent, ended } = connection();
  ended('lost');
  many(10).forEach(relay.req);
  const q = question('old');
  relay.req(q);
  q.subId = 'new';
  relay.req(q);
  vi.advanceTimersByTime(60_000);
  expect(sent.slice(10)).toEqual(['new']);
});

it('after a lost connection a reading goes before the live questions in line', () => {
  const { relay, sent, ended } = connection();
  ended('lost');
  many(60).forEach(relay.req);
  relay.req(question('reading', true));
  expect(sent).toHaveLength(10);
  vi.advanceTimersByTime(250);
  expect(sent[10]).toBe('reading');
  vi.advanceTimersByTime(10_000);
  expect(new Set(sent).size).toBe(61);
  expect(sent).toHaveLength(61);
});

it('and among refused ones', () => {
  const { relay, sent, refuse } = connection();
  many(30).forEach(relay.req);
  relay.req(question('reading', true));
  [...sent].forEach(refuse);
  vi.advanceTimersByTime(1300);
  expect(sent[31]).toBe('reading');
});

it('a connection this page closed itself is asked at once again', () => {
  const { relay, sent, ended } = connection();
  ended('lost');
  ended('closed');
  many(40).forEach(relay.req);
  expect(sent).toHaveLength(40);
});
