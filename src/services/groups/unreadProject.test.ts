/**
 * @fileoverview A read that missed the creator's kind:39000 but brought back a
 * stranger's lists. The id says somebody owns the project, so those lists are
 * nobody's: an edit used to take them as the base and publish them under the
 * owner's key, dropping every real member and making the stranger an admin.
 */
import { describe, it, expect } from 'vitest';
import type { Event } from 'nostr-tools';
import type { RelayClient, SignerInterface } from '../headless';
import { addGroupMember, readGroupAdmins, readGroupMembers, removeGroupMember, setGroupPermissions, takeOverProject, transferGroup, updateGroupMetadata } from './groupService';
import { ALL_PERMISSIONS } from './permissions';

const [ANNA, BEN, MALLORY, DAN] = ['a1', 'b2', 'd4', 'e5'].map((x) => x.repeat(32));
const ID = `boat-${ANNA.slice(0, 16)}-0a0b0c0d`;
const event = (kind: number, pubkey: string, created_at: number, tags: string[][]): Event =>
  ({ kind, pubkey, created_at, id: `${kind}${pubkey}`.slice(0, 64), sig: '', content: '', tags: [['d', ID], ...tags] });
const project = [
  event(39000, ANNA, 1, [['name', 'Boat'], ['private']]),
  event(39001, ANNA, 1, [['p', ANNA, ...ALL_PERMISSIONS]]),
  event(39002, ANNA, 2, [['p', ANNA], ['p', BEN]]),
];
const forged = [
  event(39000, MALLORY, 9, [['name', 'x']]),
  event(39001, MALLORY, 9, [['p', MALLORY, ...ALL_PERMISSIONS]]),
  event(39002, MALLORY, 9, [['p', MALLORY]]),
];

function relayWith(events: Event[]) {
  const published: Event[] = [];
  const read = async (f: Record<string, unknown>) => ({ events: events.filter((e) => (f.kinds as number[]).includes(e.kind)), answeredBy: 1 });
  const relay: RelayClient = { read, fetch: async (f) => (await read(f)).events, publish: async (e) => published.push(e) };
  return { relay, published };
}
const anna = {
  getPublicKey: async () => ANNA,
  signEvent: async (e: object) => ({ ...e, pubkey: ANNA, id: 'x', sig: '' }),
} as unknown as SignerInterface;

describe("the creator's event is missing from the read", () => {
  // With and without the creator's own lists in it.
  const missed = [forged, [...project.slice(1), ...forged]];

  it.each(missed.map((events) => [events]))('every edit is refused and nothing is published', async (events) => {
    const { relay, published } = relayWith(events);
    const says = /Could not load this project, try again/;
    expect(await addGroupMember(anna, relay, ID, DAN)).toEqual({ ok: false, reason: 'read-failed' });
    expect(await removeGroupMember(anna, relay, ID, BEN)).toEqual({ ok: false, reason: 'read-failed' });
    expect((await setGroupPermissions(anna, relay, ID, DAN, ['add-user'])).reason).toMatch(says);
    expect((await updateGroupMetadata(anna, relay, ID, { name: 'Ship' })).reason).toMatch(says);
    expect((await transferGroup(anna, relay, ID, BEN)).reason).toMatch(says);
    await expect(takeOverProject(anna, relay, ID)).rejects.toThrow(says);
    expect(published).toEqual([]);
  });

  it("a stranger's lists are not read as the project's", async () => {
    const { relay } = relayWith(forged);
    expect(await readGroupMembers(relay, ID)).toEqual({ ok: false, members: [] });
    expect(await readGroupAdmins(relay, ID)).toEqual({ ok: false, entries: [] });
  });
});

it('with it, an edit keeps the real members and admins and leaves the stranger out', async () => {
  const { relay, published } = relayWith([...project, ...forged]);
  expect(await addGroupMember(anna, relay, ID, DAN)).toEqual({ ok: true });
  expect((await setGroupPermissions(anna, relay, ID, DAN, ['add-user'])).ok).toBe(true);
  expect(published.map((e) => e.tags.filter((t) => t[0] === 'p').map((t) => t[1]))).toEqual([[ANNA, BEN, DAN], [ANNA, DAN]]);
});

it('an event that names two projects counts for neither', async () => {
  // Anna's own lists for another project of hers, filed under this one as well.
  const other = `other-${ANNA.slice(0, 16)}-01020304`;
  const both = { ...event(39002, ANNA, 9, [['p', ANNA], ['p', MALLORY]]), id: 'f'.repeat(64) };
  for (const ids of [[ID, other], [other, ID]]) {
    const { relay } = relayWith([...project, { ...both, tags: [...ids.map((d) => ['d', d]), ...both.tags.slice(1)] }]);
    expect((await readGroupMembers(relay, ID)).members).toEqual([ANNA, BEN]);
    expect(await readGroupMembers(relay, other)).toEqual({ ok: false, members: [] });
  }
});
