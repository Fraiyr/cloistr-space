/**
 * @vitest-environment node
 *
 * @fileoverview Another relay keeps an outdated copy of a project, since a project
 * is written to Cloistr's relay alone. However fast it answers, and however slowly
 * ours does, no edit may be built on that copy: it would drop everybody added
 * since. Real service, real connections; binds to 127.0.0.1.
 */
import type { NDKEvent, NDKFilter } from '@nostr-dev-kit/ndk';
import { finalizeEvent, generateSecretKey, getPublicKey, type Event, type UnsignedEvent } from 'nostr-tools';
import { WebSocketServer } from 'ws';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { makeNdkRelay } from '../nostr/ndkAdapters';
import { NdkService } from '../nostr/ndk';
import type { SignerInterface } from '../headless';
import { addGroupMember, removeGroupMember, setGroupPermissions, takeOverProject, transferGroup, updateGroupMetadata } from './groupService';

const [ownerSk, heirSk] = [generateSecretKey(), generateSecretKey()];
const [OWNER, HEIR] = [ownerSk, heirSk].map(getPublicKey);
const [ANNA, BEN, CARA, NEW] = ['a', 'b', 'c', 'd'].map((c) => c.repeat(64));
const ID = `garden-${OWNER.slice(0, 16)}-0a0b0c0d`;
const at = (created_at: number, kind: number, tags: string[][], sk = ownerSk) => finalizeEvent({ kind, content: '', created_at, tags: [['d', ID], ...tags] }, sk);
const people = (...p: string[]) => p.map((x) => ['p', x]);
const admin = (p: string) => ['p', p, 'add-user', 'remove-user', 'edit-metadata'];

const first = at(10, 39000, [['name', 'Garden'], ['public']]);
const OLD = [first, at(10, 39001, [admin(OWNER)]), at(10, 39002, people(OWNER, ANNA))];
const TODAY = [at(50, 39000, [['name', 'Garden club'], ['private']]), at(50, 39001, [admin(OWNER), admin(BEN)]), at(50, 39002, people(OWNER, ANNA, BEN, CARA, HEIR))];

const closing: (() => void)[] = [];
afterEach(() => closing.splice(0).forEach((c) => c()));

async function relay(kept: Event[], delayMs: number | 'silent') {
  const wss = new WebSocketServer({ host: '127.0.0.1', port: 0 });
  const got: Event[] = [];
  wss.on('connection', (ws) =>
    ws.on('message', (raw: Buffer) => {
      let message: [string, never, ...NDKFilter[]];
      try {
        message = JSON.parse(raw.toString());
      } catch {
        return;
      }
      const [type, a, ...filters] = message;
      if (type === 'EVENT') {
        got.push(a);
        ws.send(JSON.stringify(['OK', (a as Event).id, true, '']));
      } else if (type === 'REQ' && delayMs !== 'silent') {
        setTimeout(() => {
          for (const e of kept) if (filters.some((f) => f.kinds?.includes(e.kind) && (!f['#d'] || f['#d'].includes(ID)))) ws.send(JSON.stringify(['EVENT', a, e]));
          ws.send(JSON.stringify(['EOSE', a]));
        }, delayMs);
      }
    }),
  );
  await new Promise((r) => wss.on('listening', r));
  closing.push(() => {
    wss.clients.forEach((c) => c.terminate());
    wss.close();
  });
  return { url: `ws://127.0.0.1:${(wss.address() as { port: number }).port}`, got };
}

async function world(home: Event[], delayMs: number | 'silent', other: Event[] = OLD) {
  const ours = await relay(home, delayMs);
  // Two of them: NDK ends a question soon after the second answer, without ours.
  const theirs = await relay(other, 0);
  const more = await relay(other, 0);
  const service = new NdkService({ explicitRelayUrls: [theirs.url, more.url, ours.url], projectRelayUrls: [ours.url], outboxIndexerUrls: [], autoConnect: false, relayAuthEnabled: false });
  closing.push(() => service.disconnect());
  await service.connect();
  await new Promise((r) => setTimeout(r, 200));
  const client = makeNdkRelay({
    createEvent: () => service.createEvent(),
    publish: (e: NDKEvent) => service.publish(e),
    fetchFromOwnRelays: (f) => service.fetchFromOwnRelays(f),
    readFromOwnRelays: (f) => service.readFromOwnRelays(f),
    readFromHomeRelay: (f) => service.readFromHomeRelay(f),
    readFromEveryOwnRelay: (f) => service.readFromEveryOwnRelay(f),
  });
  const written = (kind: number) => ours.got.filter((e) => e.kind === kind).sort((x, y) => x.created_at - y.created_at).at(-1);
  return { client, ours, theirs, written };
}
const as = (sk: Uint8Array) => ({ getPublicKey: async () => getPublicKey(sk), signEvent: async (e: UnsignedEvent) => finalizeEvent(e, sk) }) as unknown as SignerInterface;
const names = (e?: Event) => (e?.tags ?? []).filter((t) => t[0] === 'p').map((t) => t[1]).sort();

let w: Awaited<ReturnType<typeof world>>;
describe('our relay answers 3 s after two with an older copy', () => {
  beforeEach(async () => void (w = await world(TODAY, 3000)));

  it('adding somebody keeps everybody', async () => {
    expect((await addGroupMember(as(ownerSk), w.client, ID, NEW)).ok).toBe(true);
    expect(names(w.written(39002))).toEqual([OWNER, ANNA, BEN, CARA, HEIR, NEW].sort());
    expect(w.theirs.got).toEqual([]);
  }, 40_000);

  it('removing somebody removes nobody else', async () => {
    expect((await removeGroupMember(as(ownerSk), w.client, ID, ANNA)).ok).toBe(true);
    expect(names(w.written(39002))).toEqual([OWNER, BEN, CARA, HEIR].sort());
  }, 40_000);

  it('naming an admin keeps the admins', async () => {
    expect((await setGroupPermissions(as(ownerSk), w.client, ID, CARA, ['add-user'])).ok).toBe(true);
    expect(names(w.written(39001))).toEqual([OWNER, BEN, CARA].sort());
  }, 40_000);

  it('changing the name keeps what else stands there today', async () => {
    expect((await updateGroupMetadata(as(ownerSk), w.client, ID, { name: 'Roses' })).ok).toBe(true);
    expect(w.written(39000)?.tags).toEqual(expect.arrayContaining([['name', 'Roses'], ['private']]));
    expect(w.written(39000)?.tags).not.toContainEqual(['public']);
  }, 40_000);

  it('handing on carries today’s details', async () => {
    expect((await transferGroup(as(ownerSk), w.client, ID, HEIR)).ok).toBe(true);
    expect(w.written(39000)?.tags).toEqual(expect.arrayContaining([['name', 'Garden club'], ['private'], ['transfer-to', HEIR]]));
  }, 60_000);
});

it('a new owner takes over today’s lists, not the older ones', async () => {
  const handed = at(60, 39000, [['name', 'Garden club'], ['private'], ['transfer-to', HEIR]]);
  w = await world([handed, ...TODAY.slice(1)], 3000);
  expect(await takeOverProject(as(heirSk), w.client, ID)).toBe(true);
  expect(names(w.written(39002))).toEqual(expect.arrayContaining([ANNA, BEN, CARA, HEIR].sort()));
  expect(names(w.written(39001))).toEqual([HEIR]); // by design: a new owner names their own admins
}, 60_000);

describe('our relay says nothing at all, the others have their older copy', () => {
  beforeEach(async () => void (w = await world(TODAY, 'silent')));

  it.each([
    ['adding', () => addGroupMember(as(ownerSk), w.client, ID, NEW)], ['removing', () => removeGroupMember(as(ownerSk), w.client, ID, ANNA)],
    ['naming an admin', () => setGroupPermissions(as(ownerSk), w.client, ID, ANNA, ['add-user'])], ['changing the details', () => updateGroupMetadata(as(ownerSk), w.client, ID, { name: 'Other' })],
    ['handing on', () => transferGroup(as(ownerSk), w.client, ID, ANNA)], ['taking over', () => takeOverProject(as(ownerSk), w.client, ID)],
  ] as [string, () => Promise<boolean | { ok: boolean }>][])('%s writes nothing and does not claim it did', async (_what, edit) => {
    const done = await edit().catch(() => false as const);
    expect(typeof done === 'object' ? done.ok : done).toBe(false);
    expect([...w.ours.got, ...w.theirs.got]).toEqual([]);
  }, 90_000);
});

it('a project that is only on other relays moves to ours with its first edit, whole', async () => {
  w = await world([], 0, TODAY);
  expect((await addGroupMember(as(ownerSk), w.client, ID, NEW)).ok).toBe(true);
  expect(names(w.written(39002))).toEqual([OWNER, ANNA, BEN, CARA, HEIR, NEW].sort());
  // The rest of it is found as before; ours gets the details with the next change to them.
  expect((await updateGroupMetadata(as(ownerSk), w.client, ID, { name: 'Roses' })).ok).toBe(true);
  expect(w.written(39000)?.tags).toEqual(expect.arrayContaining([['name', 'Roses'], ['private']]));
}, 40_000);
