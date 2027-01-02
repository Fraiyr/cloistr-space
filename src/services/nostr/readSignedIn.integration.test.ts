/**
 * @vitest-environment node
 *
 * @fileoverview Reading a private project over real connections, from a relay
 * that gives it only to members who have signed in and says nothing about it to
 * anybody else. Binds to 127.0.0.1; no outward traffic.
 */
import type { NDKEvent, NDKFilter } from '@nostr-dev-kit/ndk';
import type { SignerInterface } from '@cloistr/auth';
import { finalizeEvent, generateSecretKey, getPublicKey, type Event, type UnsignedEvent } from 'nostr-tools';
import { WebSocketServer, type WebSocket } from 'ws';
import { afterEach, expect, it } from 'vitest';
import { NdkService } from './ndk';
import { checkProjectSetup } from '../groups/projectSetup';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const [ownerSk, memberSk, strangerSk] = [0, 1, 2].map(() => generateSecretKey());
const member = getPublicKey(memberSk);
const make = (kind: number, content: string, tags: string[][]) => finalizeEvent({ kind, content, tags, created_at: 10 }, ownerSk);
const publicOne = make(9, 'for all', [['h', 'open']]);
const secret = make(9, 'for members', [['h', 'closed']]);
const list = make(39002, '', [['d', 'closed'], ['p', member]]);
const owner = getPublicKey(ownerSk);
const GARDEN = `garden-${owner.slice(0, 16)}-0a0b0c0d`;
const gardenList = make(39002, '', [['d', GARDEN], ['p', owner], ['p', member]]);

interface Relay { url: string; drop: () => void; close: () => void; say: (e: Event) => void; keep: (e: Event) => void }
/** Until then the relay hears nothing. */
let slowUntil = 0;
const closing: (() => void)[] = [];
afterEach(() => {
  slowUntil = 0;
  closing.splice(0).forEach((c) => c());
});

/** When it asks who somebody is: on connecting, beside its first answer about a project (as ours will), or never. */
type Asks = 'at once' | 'beside the answer' | 'never';
async function relay(asks: Asks = 'beside the answer'): Promise<Relay> {
  const wss = new WebSocketServer({ host: '127.0.0.1', port: 0 });
  const sockets = new Set<WebSocket>();
  const live = new Set<(e: Event) => void>();
  const mine: Event[] = [];
  const me: Relay = { url: '', keep: (e) => void mine.push(e), say: (e) => live.forEach((l) => l(e)), drop: () => sockets.forEach((s) => s.terminate()), close: () => { sockets.forEach((s) => s.terminate()); wss.close(); } };
  wss.on('connection', (ws) => {
    sockets.add(ws);
    let who = '';
    let asked = asks === 'never';
    const challenge = () => {
      if (!asked) ws.send(JSON.stringify(['AUTH', `c${Math.random()}`]));
      asked = true;
    };
    if (asks === 'at once') challenge();
    ws.on('message', (raw: Buffer) => void setTimeout(() => heard(raw), Math.max(0, slowUntil - Date.now())));
    const heard = (raw: Buffer) => {
      let message: [string, never, ...NDKFilter[]];
      try {
        message = JSON.parse(raw.toString());
      } catch {
        return; // as a real relay does, but for a notice
      }
      const [type, a, ...filters] = message;
      if (type === 'AUTH') {
        who = (a as Event).pubkey;
        ws.send(JSON.stringify(['OK', (a as Event).id, true, '']));
      } else if (type === 'REQ') {
        for (const e of mine.length ? mine : [publicOne, secret, list, gardenList]) {
          const wanted = filters.some((f) => f.kinds?.includes(e.kind) && ['#h', '#d'].every((k) => !(k in f) || (f as Record<string, string[]>)[k].includes(e.tags.find((t) => t[0] === k[1])?.[1] ?? '')));
          if (wanted && (e === publicOne || mine.length > 0 || who === member || who === owner)) ws.send(JSON.stringify(['EVENT', a, e]));
        }
        ws.send(JSON.stringify(['EOSE', a]));
        if (filters.some((f) => '#h' in f || f.kinds?.some((k) => k >= 39000 && k <= 39003))) challenge();
        live.add((e) => ws.readyState === ws.OPEN && filters.some((f) => f.kinds?.includes(e.kind)) && ws.send(JSON.stringify(['EVENT', a, e])));
      }
    };
  });
  await new Promise((r) => wss.on('listening', r));
  me.url = `ws://127.0.0.1:${(wss.address() as { port: number }).port}`;
  closing.push(me.close);
  return me;
}

/** A signer that takes its time, as one reached over a relay does. */
const signer = (sk: Uint8Array, ms: number) => ({
  getPublicKey: async () => getPublicKey(sk),
  signEvent: async (e: UnsignedEvent) => {
    await sleep(ms);
    return finalizeEvent(e, sk);
  },
}) as unknown as SignerInterface;

async function space(at: Relay, sk: Uint8Array | null, ms = 700, more: string[] = []) {
  const service = new NdkService({ explicitRelayUrls: [at.url, ...more], projectRelayUrls: [at.url], outboxIndexerUrls: [at.url], autoConnect: false });
  closing.push(() => service.disconnect());
  if (sk) service.setSigner(signer(sk, ms));
  await service.connect();
  return service;
}
function listen(service: NdkService, filters: NDKFilter[]) {
  const log: string[] = [];
  const sub = service.subscribe(filters, { closeOnEose: false }, {
    onEvent: (e: NDKEvent) => void log.push(e.content || 'list'),
    onEose: () => void log.push('that was all'),
  });
  return { log, sub };
}
const CHATS: NDKFilter[] = [{ kinds: [9], '#h': ['open', 'closed'] }];

it.each(['at once', 'beside the answer'] as Asks[])('asked who it is %s, it shows what anybody may see right away, the rest after signing in, and only then says that was all', async (asks) => {
  const service = await space(await relay(asks), memberSk);
  const { log } = listen(service, CHATS);
  await sleep(350);
  expect(log).toEqual(['for all']);
  await sleep(1500);
  expect(log).toEqual(['for all', 'for members', 'that was all']);
}, 20_000);

it('a single question waits for the sign-in', async () => {
  const service = await space(await relay(), memberSk);
  const asked = { kinds: [39002], '#d': ['closed'] } as NDKFilter;
  const [fetched, read, every] = await Promise.all([service.fetchFromOwnRelays(asked), service.readFromOwnRelays(asked), service.readFromEveryOwnRelay(asked)]);
  expect([fetched.size, read.events.length, every.events.length]).toEqual([1, 1, 1]);
}, 20_000);

it('a relay that restarts is connected and signed in to again, and projects are read again, each event once', async () => {
  const at = await relay();
  const service = await space(at, memberSk, 100);
  const { log } = listen(service, CHATS);
  await sleep(1200);
  let signIns = 0;
  service.onProjectSignIn(() => signIns++);
  for (const lost of [1, 2]) {
    at.drop();
    await sleep(3200);
    expect(signIns).toBe(lost);
    expect(service.hasConnection()).toBe(true);
  }
  expect(log.sort()).toEqual(['for all', 'for members', 'that was all']);
  expect((await service.readFromOwnRelays({ kinds: [9], '#h': ['closed'] })).events).toHaveLength(1);
}, 20_000);

it('closed on purpose, it stays closed', async () => {
  const service = await space(await relay(), memberSk, 50);
  await sleep(600);
  service.disconnect();
  await sleep(1200);
  expect(service.hasConnection()).toBe(false);
}, 20_000);

it('an ordinary live question goes on after a restart', async () => {
  const at = await relay();
  const service = await space(at, memberSk, 50);
  await sleep(500);
  const got: string[] = [];
  service.subscribe([{ kinds: [1] }], { closeOnEose: false, relaySet: service.getOwnRelaySet() }, { onEvent: (e: NDKEvent) => void got.push(e.content) });
  await sleep(300);
  at.drop();
  await sleep(2000);
  at.say(finalizeEvent({ kind: 1, content: 'news', tags: [], created_at: 20 }, ownerSk));
  await sleep(300);
  expect(got).toEqual(['news']);
}, 20_000);

it('a stranger gets only what is public', async () => {
  const { log } = listen(await space(await relay(), strangerSk, 50), CHATS);
  await sleep(2500);
  expect(log).toEqual(['for all', 'that was all']);
}, 20_000);

it('a relay that asks nobody who they are costs a moment, not the whole wait', async () => {
  const { log } = listen(await space(await relay('never'), memberSk), [{ kinds: [9], '#h': ['open'] }]);
  await sleep(900);
  expect(log).toEqual(['for all', 'that was all']);
}, 20_000);

it('stopped while it waits, it says nothing more', async () => {
  const service = await space(await relay(), memberSk);
  const { log, sub } = listen(service, CHATS);
  await sleep(300);
  sub.stop();
  await sleep(1500);
  expect(log).toEqual(['for all']);
}, 20_000);

it('the next account signs in as itself, and gets nothing of the last one’s', async () => {
  const service = await space(await relay(), memberSk, 50);
  await sleep(600);
  expect((await service.readFromOwnRelays({ kinds: [9], '#h': ['closed'] })).events).toHaveLength(1);
  let signIns = 0;
  service.onProjectSignIn(() => signIns++);
  service.setSigner(signer(strangerSk, 50));
  await sleep(1500);
  expect(signIns).toBe(1);
  expect((await service.readFromOwnRelays({ kinds: [9], '#h': ['closed'] })).events).toHaveLength(0);
  service.setSigner(signer(memberSk, 50));
  await sleep(1500);
  expect((await service.readFromOwnRelays({ kinds: [9], '#h': ['closed'] })).events).toHaveLength(1);
}, 20_000);

it('asked for the first time, the relay’s "nothing" is not taken for an answer', async () => {
  const at = await relay();
  const service = await space(at, memberSk, 300);
  const [answer] = await service.probeRelays([at.url], { kinds: [39002], '#d': ['closed'] });
  expect(answer).toMatchObject({ status: 'answered' });
  expect(answer.status === 'answered' && answer.events).toHaveLength(1);
}, 20_000);

it('a signer that refuses: no list is not "there is no list"', async () => {
  const at = await relay();
  const service = await space(at, null);
  service.setSigner({ ...signer(memberSk, 0), signEvent: async () => { throw new Error('refused'); } } as SignerInterface);
  await sleep(400);
  const [answer] = await service.probeRelays([at.url], { kinds: [39002], '#d': ['closed'] });
  expect(answer.status).toBe('failed');
}, 20_000);

it('a slow relay: a stranger\'s "nothing" is not an answer', async () => {
  const at = await relay();
  slowUntil = Date.now() + 6000;
  const service = await space(at, memberSk, 1500);
  const [answer] = await service.probeRelays([at.url], { kinds: [39002], '#d': ['closed'] });
  slowUntil = 0;
  expect(answer.status === 'failed' || answer.events.length === 1, JSON.stringify(answer)).toBe(true);
}, 30_000);
it('the same, and another relay that still has the old details: is it offered to finish it?', async () => {
  const old = finalizeEvent({ kind: 39000, content: '', tags: [['d', GARDEN], ['name', 'Garden'], ['private']], created_at: 5 }, ownerSk);
  const at = await relay();
  slowUntil = Date.now() + 6000;
  const service = await space(at, ownerSk, 1500);
  const check = await checkProjectSetup(owner, async (filter) => [...(await service.probeRelays([at.url], filter as NDKFilter)), { url: 'wss://other.example', status: 'answered', events: [old] }], GARDEN);
  slowUntil = 0;
  expect(check.status).toBe('complete');
}, 30_000);
it('signed out and in as somebody else while the signer of the first is still asked', async () => {
  const at = await relay();
  const service = await space(at, memberSk, 1500);
  await sleep(900); // the first one's approval is open
  service.setSigner(null);
  service.setSigner(signer(strangerSk, 50));
  const { log } = listen(service, CHATS);
  await sleep(4000);
  expect(log).toEqual(['for all', 'that was all']);
  expect((await service.readFromOwnRelays({ kinds: [9], '#h': ['closed'] })).events).toHaveLength(0);
}, 30_000);
it('signed out: nothing of the last account is given any more', async () => {
  const at = await relay();
  const service = await space(at, memberSk, 50);
  await sleep(700);
  service.setSigner(null);
  await sleep(1500);
  expect((await service.readFromOwnRelays({ kinds: [9], '#h': ['closed'] })).events).toHaveLength(0);
}, 30_000);

it('a slow relay: every way of reading asks again once it is known who asks', async () => {
  const at = await relay();
  slowUntil = Date.now() + 6000;
  const service = await space(at, memberSk, 50);
  const asked = { kinds: [39002], '#d': ['closed'] } as NDKFilter;
  const [read, every] = await Promise.all([service.readFromOwnRelays(asked), service.readFromEveryOwnRelay(asked)]);
  expect([read.events.length, read.answeredBy > 0, every.events.length, every.unanswered]).toEqual([1, true, 1, []]);
}, 30_000);

it('another relay with an older list does not stand in for ours: shown, but no ground for an edit', async () => {
  const at = await relay();
  const other = await relay('never');
  other.keep(make(39002, 'older list', [['d', 'closed'], ['p', member]]));
  // Ours answers, but the person says no in their signer.
  const service = await space(at, null, 0, [other.url]);
  service.setSigner({ ...signer(memberSk, 0), signEvent: async () => { throw new Error('refused'); } } as SignerInterface);
  const asked = { kinds: [39002], '#d': ['closed'] } as NDKFilter;
  const read = await service.readFromOwnRelays(asked);
  expect(read.events.map((e) => e.content)).toEqual(['older list']);
  expect(read.answeredBy).toBe(0);
  expect((await service.readFromEveryOwnRelay(asked)).unanswered).toEqual([at.url]);
}, 30_000);

it('nobody signed in: answered at once, not after the whole wait', async () => {
  const service = await space(await relay(), null);
  const since = Date.now();
  expect((await service.fetchFromOwnRelays({ kinds: [9], '#h': ['open'] })).size).toBe(1);
  expect(Date.now() - since).toBeLessThan(2000);
}, 20_000);
