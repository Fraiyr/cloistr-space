/**
 * @fileoverview A project whose creator's event is on none of the user's relays:
 * found on Space's own, checked, and passed on with the next edit; or said
 * plainly to be missing, with what can help.
 */
import { describe, it, expect } from 'vitest';
import { finalizeEvent, generateSecretKey, getPublicKey, type Event, type EventTemplate } from 'nostr-tools';
import type { RelayClient, SignerInterface } from '../headless';
import { addGroupMember, readGroupMembers, setGroupPermissions, transferGroup, updateGroupMetadata } from './groupService';
import { REFUSAL_MESSAGE } from './membershipEdits';

const [annaSk, benSk, danSk, strangerSk] = [0, 1, 2, 3].map(() => generateSecretKey());
const [ANNA, BEN, DAN, STRANGER] = [annaSk, benSk, danSk, strangerSk].map(getPublicKey);
const ID = `boat-${ANNA.slice(0, 16)}-0a0b0c0d`;
const sign = (sk: Uint8Array, kind: number, created_at: number, tags: string[][]) =>
  finalizeEvent({ kind, created_at, content: '', tags: [['d', ID], ...tags] }, sk);
const signer = (sk: Uint8Array) =>
  ({ getPublicKey: async () => getPublicKey(sk), signEvent: async (e: EventTemplate) => finalizeEvent(e, sk) }) as unknown as SignerInterface;

// Anna handed it to Ben, and her relay is not one of his.
const first = sign(annaSk, 39000, 10, [['transfer-to', BEN], ['name', 'Boat'], ['private']]);
const own = [sign(annaSk, 39001, 5, [['p', ANNA, 'add-user']]), sign(annaSk, 39002, 5, [['p', ANNA], ['p', BEN]])];

function relayWith(home: Event[] | null, unanswered: string[] = []) {
  const published: Event[] = [];
  const pick = (from: Event[], f: Record<string, unknown>) => from.filter((e) => (f.kinds as number[]).includes(e.kind));
  const relay: RelayClient = {
    fetch: async (f) => pick(own, f),
    read: async (f) => ({ events: pick(own, f), answeredBy: 1 }),
    readEvery: async (f) => ({ events: pick(own, f), unanswered }),
    readHome: async (f) => {
      if (!home) throw new Error('no answer');
      return pick(home, f);
    },
    publish: async (e) => published.push(e),
  };
  return { relay, published };
}

describe("found on Space's own relay", () => {
  it('the project opens, and the next edit puts it on the user\'s relays first', async () => {
    const { relay, published } = relayWith([first]);
    expect((await readGroupMembers(relay, ID)).members).toEqual([ANNA, BEN]);
    expect(published).toEqual([]); // looking copies nothing
    expect(await addGroupMember(signer(benSk), relay, ID, DAN)).toEqual({ ok: true });
    expect(published.map((e) => [e.kind, e.pubkey])).toEqual([[39000, ANNA], [39002, BEN]]);
    expect(published[0]).toEqual(first);
  });

  it('someone who may not edit it passes nothing on', async () => {
    const { relay, published } = relayWith([first]);
    expect(await addGroupMember(signer(strangerSk), relay, ID, STRANGER)).toEqual({ ok: false, reason: 'not-allowed' });
    expect(published).toEqual([]);
  });

  it.each([
    ['with a signature that does not hold', { ...first, tags: [['d', ID], ['name', 'Mine'], ['transfer-to', STRANGER]] }],
    ["by someone else", sign(strangerSk, 39000, 99, [['name', 'Mine']])],
    ['of another project', finalizeEvent({ kind: 39000, created_at: 10, content: '', tags: [['d', 'other']] }, annaSk)],
  ])('an event %s is not taken', async (_, event) => {
    const { relay, published } = relayWith([event as Event]);
    expect(await addGroupMember(signer(benSk), relay, ID, DAN)).toEqual({ ok: false, reason: 'no-first-record' });
    expect(published).toEqual([]);
  });
});

describe('found nowhere', () => {
  it('every edit says which record is missing and what can help', async () => {
    const { relay, published } = relayWith([]);
    const ben = signer(benSk);
    const reasons = [
      (await setGroupPermissions(ben, relay, ID, DAN, ['add-user'])).reason,
      (await updateGroupMetadata(ben, relay, ID, { name: 'x' })).reason,
      (await transferGroup(ben, relay, ID, ANNA)).reason,
    ];
    for (const reason of reasons) expect(reason).toContain(REFUSAL_MESSAGE['no-first-record']);
    expect(REFUSAL_MESSAGE['no-first-record']).toMatch(/None of your relays has this project's first record.*Add wss:/);
    expect(published).toEqual([]);
  });

  it("and does not call it missing when Space's own relay gave no answer", async () => {
    const { relay, published } = relayWith(null);
    expect(await addGroupMember(signer(benSk), relay, ID, DAN)).toEqual({ ok: false, reason: 'home-silent' });
    expect(REFUSAL_MESSAGE['home-silent']).toMatch(/could not be reached/);
    expect(published).toEqual([]);
  });

  it('but only "try again" while one of the relays has not answered', async () => {
    const { relay } = relayWith([], ['wss://slow.example']);
    expect(await addGroupMember(signer(benSk), relay, ID, DAN)).toEqual({ ok: false, reason: 'read-failed' });
  });
});
