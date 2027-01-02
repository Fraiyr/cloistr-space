/**
 * @fileoverview A project handed over is run by its new owner: who that is, what
 * they may do, and that nothing is lost on the way. One relay is kept as a real
 * one keeps addressable events: a person's newest replaces their last, and
 * anyone may write anything.
 */
import { describe, it, expect } from 'vitest';
import type { Event, UnsignedEvent } from 'nostr-tools';
import type { RelayClient, SignerInterface } from '../headless';
import { addGroupMember, createGroup, readGroupAdmins, readGroupMembers, removeGroupMember, setGroupPermissions, takeOverProject, transferGroup, updateGroupMetadata } from './groupService';
import { resolveOwnership } from './ownership';
import { authoritativeMetadata, resolveTrustedWriters } from './trustedWriters';
import { ALL_PERMISSIONS } from './permissions';

const [ANNA, BEN, CARA, MALLORY, DAN] = ['a1', 'b2', 'c3', 'd4', 'e5'].map((x) => x.repeat(32));
let clock = 1_800_000_000;
let n = 0;

function world() {
  const kept = new Map<string, Event>();
  const relay: RelayClient = {
    publish: async (e: Event) => {
      const key = `${e.kind}:${e.pubkey}:${e.tags.find((t) => t[0] === 'd')?.[1]}`;
      const old = kept.get(key);
      if (!old || e.created_at > old.created_at) kept.set(key, e);
      return 1;
    },
    fetch: async (f) => [...kept.values()].filter((e) => (f.kinds as number[]).includes(e.kind)),
  };
  const as = (pubkey: string, clockIsOff = 0): SignerInterface => ({
    getPublicKey: async () => pubkey,
    signEvent: async (u: UnsignedEvent): Promise<Event> => {
      const typed = Math.floor(Date.now() / 1000);
      const at = u.created_at > typed ? u.created_at : 0;
      return { ...u, pubkey, created_at: Math.max(at, ++clock + clockIsOff), id: (++n).toString(16).padStart(64, '0'), sig: '' };
    },
    encrypt: async () => '',
    decrypt: async () => '',
  });
  const events = () => [...kept.values()] as never[];
  let id = '';
  return {
    relay, as, events, kept,
    make: async () => (id = await createGroup(as(ANNA), relay, { name: 'Boat', description: 'plans', isPublic: false })),
    id: () => id,
    owner: () => (resolveOwnership(id, events().filter((e: Event) => e.kind === 39000)) as { ownerPubkey?: string }).ownerPubkey,
    details: () => authoritativeMetadata(resolveTrustedWriters(id, events()), events())?.tags.filter((t) => t[0] !== 'd').sort().map((t) => (t[0] === 'created' ? ['created'] : t)),
    members: async () => (await readGroupMembers(relay, id)).members.slice().sort(),
    hand: (from: string, to: string) => transferGroup(as(from), relay, id, to),
    add: (by: string, who: string) => addGroupMember(as(by), relay, id, who),
    drop: (by: string, who: string) => removeGroupMember(as(by), relay, id, who),
    name: (by: string, name: string) => updateGroupMetadata(as(by), relay, id, { name, about: 'plans' }),
  };
}
const handedToBen = async () => {
  const w = world();
  await w.make();
  await w.add(ANNA, BEN);
  await w.add(ANNA, CARA);
  expect(await w.hand(ANNA, BEN)).toEqual({ ok: true });
  return w;
};
// The day it was made too, or Space would say that its messages once went elsewhere.
const marks = [['about', 'plans'], ['closed'], ['created'], ['private']];

describe('the new owner', () => {
  it('holds every permission from the hand-over itself', async () => {
    const w = await handedToBen();
    expect(w.owner()).toBe(BEN);
    expect(await readGroupAdmins(w.relay, w.id())).toMatchObject({ ok: true, ownerPubkey: BEN, entries: [{ pubkey: BEN, permissions: ALL_PERMISSIONS }] });
  });

  it('can rename it, add and remove people and name admins, and it stays private and closed', async () => {
    const w = await handedToBen();
    expect(await w.name(BEN, 'Ship')).toEqual({ ok: true });
    expect(w.details()).toEqual([...marks, ['name', 'Ship']].sort());
    expect(await w.add(BEN, DAN)).toEqual({ ok: true });
    expect(await w.drop(BEN, CARA)).toEqual({ ok: true });
    expect(await w.members()).toEqual([ANNA, BEN, DAN].sort());
    expect(await setGroupPermissions(w.as(BEN), w.relay, w.id(), DAN, ['add-user'])).toEqual({ ok: true });
    expect((await readGroupAdmins(w.relay, w.id())).entries.map((e) => e.pubkey)).toEqual([BEN, DAN]);
    expect(await w.add(DAN, CARA)).toEqual({ ok: true });
    expect(w.owner()).toBe(BEN);
  });

  it('can, even with a clock an hour behind', async () => {
    const w = await handedToBen();
    const ben = w.as(BEN, -3600);
    expect(await updateGroupMetadata(ben, w.relay, w.id(), { name: 'Ship' })).toEqual({ ok: true });
    expect(await addGroupMember(ben, w.relay, w.id(), DAN)).toEqual({ ok: true });
    expect(w.details()).toContainEqual(['name', 'Ship']);
    expect(await w.members()).toContain(DAN);
  });

  it("starts from the previous owner's newest member list, not an older one of their own as an admin", async () => {
    const w = world();
    await w.make();
    await w.add(ANNA, BEN);
    await setGroupPermissions(w.as(ANNA), w.relay, w.id(), BEN, ['add-user']);
    await w.add(BEN, CARA);
    await w.add(ANNA, DAN);
    await w.hand(ANNA, BEN);
    expect(await w.members()).toEqual([ANNA, BEN, CARA, DAN].sort());
  });
});

describe('who the owner is', () => {
  it('a claim by anyone else changes nothing', async () => {
    const w = await handedToBen();
    const mallory = w.as(MALLORY);
    const claim = (kind: number, tags: string[][]) =>
      mallory.signEvent({ kind, content: '', tags: [['d', w.id()], ...tags], created_at: 0, pubkey: MALLORY } as UnsignedEvent).then((e) => w.relay.publish(e as Event));
    await claim(39000, [['name', 'Mine'], ['public'], ['open'], ['transfer-to', MALLORY]]);
    await claim(39001, [['p', MALLORY, ...ALL_PERMISSIONS]]);
    await claim(39002, [['p', MALLORY]]);
    expect(w.owner()).toBe(BEN);
    expect(w.details()).toEqual([...marks, ['name', 'Boat'], ['transfer-to', BEN]].sort());
    expect(await w.members()).toEqual([ANNA, BEN, CARA].sort());
    expect((await readGroupAdmins(w.relay, w.id())).entries.map((e) => e.pubkey)).toEqual([BEN]);
  });

  it('nobody but the current owner can hand it over, not a member and not the previous owner', async () => {
    const w = await handedToBen();
    for (const who of [ANNA, CARA, MALLORY]) expect((await w.hand(who, CARA)).ok).toBe(false);
    expect(w.owner()).toBe(BEN);
  });

  it('and the previous owner cannot edit it either', async () => {
    const w = await handedToBen();
    expect((await w.name(ANNA, 'Still mine')).ok).toBe(false);
    expect(await w.add(ANNA, DAN)).toEqual({ ok: false, reason: 'not-allowed' });
    expect((await setGroupPermissions(w.as(ANNA), w.relay, w.id(), ANNA, ALL_PERMISSIONS)).ok).toBe(false);
    expect(w.owner()).toBe(BEN);
  });

  it('something the new owner published before it was theirs does not count', async () => {
    const w = world();
    await w.make();
    await w.add(ANNA, BEN);
    const early = await w.as(BEN).signEvent({ kind: 39000, content: '', tags: [['d', w.id()], ['name', 'x'], ['transfer-to', MALLORY]], created_at: 0, pubkey: BEN } as UnsignedEvent);
    await w.relay.publish(early as Event);
    await w.hand(ANNA, BEN);
    expect(w.owner()).toBe(BEN);
    expect(w.details()).toContainEqual(['name', 'Boat']);
  });

  it('a hand-over to something that is not a key leaves it with whoever tried', async () => {
    const w = world();
    await w.make();
    const e = await w.as(ANNA).signEvent({ kind: 39000, content: '', tags: [['d', w.id()], ['name', 'Boat'], ['private'], ['closed'], ['transfer-to', 'npub1abc']], created_at: 0, pubkey: ANNA } as UnsignedEvent);
    await w.relay.publish(e as Event);
    expect(w.owner()).toBe(ANNA);
    expect(await w.name(ANNA, 'Mine again')).toEqual({ ok: true });
  });
});

describe('handing on again', () => {
  it('a hand-over of a hand-over', async () => {
    const w = await handedToBen();
    await w.name(BEN, 'Ship');
    await w.add(BEN, DAN);
    expect(await w.hand(BEN, CARA)).toEqual({ ok: true });
    expect(w.owner()).toBe(CARA);
    expect(await w.members()).toEqual([ANNA, BEN, CARA, DAN].sort());
    expect(await w.name(CARA, 'Liner')).toEqual({ ok: true });
    expect(w.details()).toEqual([...marks, ['name', 'Liner']].sort());
    expect((await w.name(BEN, 'Mine')).ok).toBe(false);
  });

  it('handed back, it keeps what changed meanwhile, also after the first owner renames it', async () => {
    const w = await handedToBen();
    await w.drop(BEN, CARA);
    await w.add(BEN, DAN);
    await w.name(BEN, 'Ship');
    expect(await w.hand(BEN, ANNA)).toEqual({ ok: true });
    const now = [ANNA, BEN, DAN].sort();
    expect([w.owner(), await w.members()]).toEqual([ANNA, now]);
    expect(w.details()).toContainEqual(['name', 'Ship']);

    expect(await w.name(ANNA, 'Boat II')).toEqual({ ok: true });
    expect([w.owner(), await w.members()]).toEqual([ANNA, now]);
    expect(w.details()).toEqual([...marks, ['name', 'Boat II']].sort());
    expect((await w.name(BEN, 'Ship II')).ok).toBe(false);
  });

  it('and over a second time to the same person', async () => {
    const w = await handedToBen();
    await w.hand(BEN, ANNA);
    expect(await w.hand(ANNA, BEN)).toEqual({ ok: true });
    expect(w.owner()).toBe(BEN);
    expect(await w.name(BEN, 'Ship')).toEqual({ ok: true });
    expect(w.details()).toContainEqual(['name', 'Ship']);
  });

  it('only to a member, and not to oneself', async () => {
    const w = await handedToBen();
    expect((await w.hand(BEN, MALLORY)).reason).toMatch(/Add them as a member first/);
    expect((await w.hand(BEN, BEN)).ok).toBe(false);
    expect(w.owner()).toBe(BEN);
  });
});

it('nothing is changed when the project cannot be read', async () => {
  const w = await handedToBen();
  const before = [...w.kept.values()];
  const silent: RelayClient = { ...w.relay, read: async () => ({ events: [], answeredBy: 0 }) };
  expect((await updateGroupMetadata(w.as(BEN), silent, w.id(), { name: 'x' })).ok).toBe(false);
  expect((await transferGroup(w.as(BEN), silent, w.id(), CARA)).ok).toBe(false);
  expect((await addGroupMember(w.as(BEN), silent, w.id(), DAN)).ok).toBe(false);
  expect([...w.kept.values()]).toEqual(before);
});

describe('handed back, then handed on without a rename', () => {
  it('someone removed meanwhile stays removed, someone added stays', async () => {
    const w = await handedToBen();
    await w.drop(BEN, CARA);
    await w.add(BEN, DAN);
    await w.hand(BEN, ANNA);
    expect(await w.members()).toEqual([ANNA, BEN, DAN].sort());
    expect(await w.hand(ANNA, BEN)).toEqual({ ok: true });
    expect(await w.members()).toEqual([ANNA, BEN, DAN].sort());
  });
  it('same, handed on to the person who was added meanwhile', async () => {
    const w = await handedToBen();
    await w.drop(BEN, CARA);
    await w.add(BEN, DAN);
    await w.hand(BEN, ANNA);
    expect(await w.hand(ANNA, DAN)).toEqual({ ok: true });
    expect(w.owner()).toBe(DAN);
    expect(await w.members()).toEqual([ANNA, BEN, DAN].sort());
  });
  it('an admin named by the old era is not an admin again after a rename', async () => {
    const w = world(); await w.make(); await w.add(ANNA, BEN); await w.add(ANNA, CARA);
    await setGroupPermissions(w.as(ANNA), w.relay, w.id(), CARA, ALL_PERMISSIONS);
    await w.hand(ANNA, BEN); await w.hand(BEN, ANNA);
    expect(await w.name(ANNA, 'x')).toEqual({ ok: true });
    expect((await readGroupAdmins(w.relay, w.id())).entries.map((e) => e.pubkey)).toEqual([ANNA]);
  });
});

describe("when the creator's own event was not among those read", () => {
  it("nothing is changed, and a stranger's lists are not taken over", async () => {
    const w = await handedToBen();
    const forged: [number, string[][]][] = [[39000, [['name', 'x']]], [39001, [['p', MALLORY, ...ALL_PERMISSIONS]]], [39002, [['p', MALLORY]]]];
    for (const [kind, tags] of forged) {
      const e = await w.as(MALLORY).signEvent({ kind, content: '', tags: [['d', w.id()], ...tags], created_at: 0, pubkey: MALLORY } as UnsignedEvent);
      await w.relay.publish(e as Event);
    }
    const before = [...w.kept.values()];
    const read = async (f: Record<string, unknown>) => ({
      events: (await w.relay.fetch(f)).filter((e) => !(e.kind === 39000 && e.pubkey === ANNA)),
      answeredBy: 1,
      unanswered: [],
    });
    const partial: RelayClient = { ...w.relay, read, readEvery: read };
    const ben = w.as(BEN);
    expect(await readGroupMembers(partial, w.id())).toEqual({ ok: false, members: [] });
    expect((await addGroupMember(ben, partial, w.id(), DAN)).ok).toBe(false);
    expect((await removeGroupMember(ben, partial, w.id(), CARA)).ok).toBe(false);
    expect((await setGroupPermissions(ben, partial, w.id(), DAN, ['add-user'])).ok).toBe(false);
    expect((await updateGroupMetadata(ben, partial, w.id(), { name: 'x' })).ok).toBe(false);
    expect((await transferGroup(ben, partial, w.id(), CARA)).ok).toBe(false);
    await expect(takeOverProject(ben, partial, w.id())).rejects.toThrow();
    expect([...w.kept.values()]).toEqual(before);
  });
});

it('a hand-over needs an answer from every relay, and names the one that gave none', async () => {
  const w = await handedToBen();
  const relay: RelayClient = { ...w.relay, readEvery: async (f) => ({ events: await w.relay.fetch(f), unanswered: ['wss://slow.example'] }) };
  expect((await transferGroup(w.as(BEN), relay, w.id(), CARA)).reason).toMatch(/slow\.example/);
  expect(w.owner()).toBe(BEN);
});

describe('the new owner opens the project', () => {
  it('its lists become theirs, once, and one slipped into the time before no longer counts', async () => {
    const w = world();
    await w.make();
    for (const who of [BEN, CARA]) await w.add(ANNA, who);
    await setGroupPermissions(w.as(ANNA), w.relay, w.id(), CARA, ['add-user']);
    await w.hand(ANNA, BEN);
    expect(await takeOverProject(w.as(BEN), w.relay, w.id())).toBe(true);
    const handedAt = [...w.kept.values()].find((e) => e.kind === 39000 && e.pubkey === ANNA)!.created_at;
    w.kept.set('slipped in', { kind: 39002, pubkey: CARA, created_at: handedAt, id: 'f'.repeat(64), sig: '', content: '', tags: [['d', w.id()], ['p', CARA], ['p', MALLORY]] });
    expect(await w.members()).toEqual([ANNA, BEN, CARA].sort());
    expect(await takeOverProject(w.as(BEN), w.relay, w.id())).toBe(false);
  });

  it('nobody else writes anything by opening it, nor the owner of one never handed over', async () => {
    const w = await handedToBen();
    for (const who of [ANNA, CARA]) expect(await takeOverProject(w.as(who), w.relay, w.id())).toBe(false);
    const own = world();
    await own.make();
    expect(await takeOverProject(own.as(ANNA), own.relay, own.id())).toBe(false);
  });
});

describe('a previous owner who is made an admin', () => {
  it('renaming the project does not make them the owner again', async () => {
    const w = await handedToBen();
    await w.name(BEN, 'Ship');
    await w.drop(BEN, CARA);
    expect(await setGroupPermissions(w.as(BEN), w.relay, w.id(), ANNA, ['edit-metadata'])).toEqual({ ok: true });
    const res = await w.name(ANNA, 'Ship II');
    expect(res.reason).toMatch(/You handed this project over/);
    expect(w.owner()).toBe(BEN);
    expect(await w.members()).not.toContain(CARA);
  });
  it('control: an admin who never owned it can rename it', async () => {
    const w = await handedToBen();
    await setGroupPermissions(w.as(BEN), w.relay, w.id(), CARA, ['edit-metadata']);
    expect(await w.name(CARA, 'Ship II')).toEqual({ ok: true });
    expect(w.owner()).toBe(BEN);
  });
});

it('the owner cannot be removed from the list, not by themselves either', async () => {
  const w = await handedToBen();
  await takeOverProject(w.as(BEN), w.relay, w.id());
  const before = await w.members();
  expect(await removeGroupMember(w.as(BEN), w.relay, w.id(), BEN)).toEqual({ ok: false, reason: 'is-owner' });
  expect(await w.members()).toEqual(before);
});

it('both lists are signed before either is sent: a no to the second leaves the previous ones in force', async () => {
  const w = await handedToBen();
  const sent: Event[] = [];
  const relay: RelayClient = { ...w.relay, publish: async (e) => { sent.push(e); return w.relay.publish(e); } };
  const ben = w.as(BEN);
  let asked = 0;
  const reluctant = { ...ben, signEvent: async (e: UnsignedEvent) => { if (++asked === 2) throw new Error('User rejected'); return ben.signEvent(e); } };
  await expect(takeOverProject(reluctant, relay, w.id())).rejects.toThrow('User rejected');
  expect(sent).toEqual([]);
  expect(await takeOverProject(ben, relay, w.id())).toBe(true);
  expect(sent.map((e) => e.kind).sort()).toEqual([39001, 39002]);
});

it('with a relay that never answers: no hand-over and no take over, each naming every silent relay; other edits work', async () => {
  const w = await handedToBen();
  const relay: RelayClient = { ...w.relay, readEvery: async (f) => ({ events: await w.relay.fetch(f), unanswered: ['wss://gone.example', 'wss://slow.example'] }) };
  const says = /gone\.example, wss:\/\/slow\.example\. Try again later, or remove them from your relay list in your profile/;
  await expect(takeOverProject(w.as(BEN), relay, w.id())).rejects.toThrow(says);
  expect((await transferGroup(w.as(BEN), relay, w.id(), CARA)).reason).toMatch(says);
  expect((await addGroupMember(w.as(BEN), relay, w.id(), DAN)).ok).toBe(true);
});
