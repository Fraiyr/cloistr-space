/**
 * @vitest-environment node
 *
 * @fileoverview Reading a private project over real connections, from a relay
 * that gives it only to members who have signed in and says nothing about it to
 * anybody else. Binds to 127.0.0.1; no outward traffic.
 */
import { NDKRelaySet, type NDKEvent, type NDKFilter } from '@nostr-dev-kit/ndk';
import type { SignerInterface } from '@cloistr/auth';
import { finalizeEvent, generateSecretKey, getPublicKey, type Event, type UnsignedEvent } from 'nostr-tools';
import { WebSocketServer, type WebSocket } from 'ws';
import { afterEach, expect, it, vi } from 'vitest';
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

interface Relay { url: string; drop: () => void; close: () => void; say: (e: Event) => void; keep: (e: Event) => void; dialled: number; questions: number; /** Questions it still answers; after that it refuses. */ allowance?: number; hangsUp?: boolean; /** Takes any sign-in, also one for another connection. */ trusting?: boolean; signedIn: string[] }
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
  const me: Relay = { url: '', dialled: 0, signedIn: [], questions: 0, keep: (e) => void mine.push(e), say: (e) => live.forEach((l) => l(e)), drop: () => sockets.forEach((s) => s.terminate()), close: () => { sockets.forEach((s) => s.terminate()); wss.close(); } };
  wss.on('connection', (ws) => {
    me.dialled++;
    if (me.hangsUp) return void setTimeout(() => ws.terminate(), 20);
    sockets.add(ws);
    let who = '';
    let asked = asks === 'never';
    const mineToAsk = `c${Math.random()}`;
    const challenge = () => {
      if (!asked) ws.send(JSON.stringify(['AUTH', mineToAsk]));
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
        // As a real relay does: only for the question asked on this very connection.
        const fits = (a as Event).tags.some((t) => t[0] === 'challenge' && (t[1] === mineToAsk || me.trusting));
        if (fits) me.signedIn.push((who = (a as Event).pubkey));
        ws.send(JSON.stringify(['OK', (a as Event).id, fits, fits ? '' : 'error: failed to authenticate']));
      } else if (type === 'EVENT') {
        ws.send(JSON.stringify(['OK', (a as Event).id, true, '']));
      } else if (type === 'REQ') {
        me.questions++;
        if (me.allowance !== undefined && me.allowance-- <= 0) return ws.send(JSON.stringify(['CLOSED', a, 'rate-limited: there is a bug in the client, no one should be making so many requests']));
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

it('a switch of accounts while something asks in the same moment: told once that the next person has signed in', async () => {
  const service = await space(await relay(), strangerSk, 50);
  const { log } = listen(service, CHATS);
  await sleep(1200);
  let told = 0;
  service.onProjectSignIn(() => told++);
  service.setSigner(signer(memberSk, 1500));
  service.subscribe([{ kinds: [1] }], { closeOnEose: false, relaySet: service.getOwnRelaySet() }, { onEvent: () => {} });
  await sleep(7000);
  expect(told).toBe(1);
  expect(log).toContain('for members');
}, 30_000);

it('signed out when the relay asked, and signed in later without a reload', async () => {
  const service = await space(await relay(), null);
  const { log } = listen(service, CHATS);
  await sleep(1000);
  expect(log).toEqual(['for all', 'that was all']);
  service.setSigner(signer(memberSk, 50));
  await sleep(2500);
  expect(log).toContain('for members');
}, 20_000);

it('down when the page opens, and back after everybody has given up waiting: still no stranger’s answer', async () => {
  const at = await relay();
  at.hangsUp = true;
  const service = await space(at, memberSk, 300);
  setTimeout(() => (at.hangsUp = false), 9000);
  const [answer] = await service.probeRelays([at.url], { kinds: [39002], '#d': ['closed'] }, 20_000);
  expect(answer.status === 'failed' || answer.events.length === 1, JSON.stringify(answer)).toBe(true);
}, 60_000);

it('a relay that accepts and hangs up is dialled ever more rarely, and bothers no other relay', async () => {
  const at = await relay();
  const well = await relay('never');
  at.hangsUp = true;
  const service = await space(at, memberSk, 50, [well.url]);
  listen(service, CHATS);
  await sleep(500);
  const before = well.questions;
  await sleep(20_000);
  // Two connections to it. NDK by itself dials 12 times in this time; without a count
  // that lasts it was 28.
  expect(at.dialled).toBeLessThan(20);
  expect(well.questions - before).toBeLessThan(3);
}, 30_000);

it('a relay that asks nobody: a cut connection is back within seconds, also after a switch of accounts', async () => {
  const at = await relay('never');
  const service = await space(at, memberSk, 50);
  const { log } = listen(service, CHATS);
  await sleep(1000);
  at.drop();
  await sleep(1500);
  at.say(make(9, 'after the cut', [['h', 'open']]));
  await sleep(300);
  expect(log).toContain('after the cut');
  service.setSigner(signer(strangerSk, 50));
  await sleep(4000);
  const next = listen(service, CHATS);
  await sleep(1500);
  expect(next.log).toContain('for all');
}, 30_000);

it('switched back and forth, the last one has their own within moments, not after an ever longer wait', async () => {
  const service = await space(await relay(), memberSk, 50);
  await sleep(600);
  for (const sk of [strangerSk, memberSk, strangerSk, memberSk]) {
    service.setSigner(signer(sk, 50));
    await sleep(500);
  }
  const { log } = listen(service, CHATS);
  await sleep(2000);
  expect(log).toContain('for members');
}, 20_000);

it.each([
  ['the relay restarts', (_s: NdkService, at: Relay) => at.drop()],
  ['the account is switched', (s: NdkService) => s.setSigner(signer(memberSk, 50))],
] as [string, (s: NdkService, at: Relay) => void][])('having sent something, it still notices that the connection is back: %s', async (_what, cut) => {
  const at = await relay();
  const service = await space(at, memberSk, 50);
  const event = service.createEvent();
  Object.assign(event, { kind: 1, content: 'sent', tags: [] });
  await service.publish(event);
  let back = 0;
  service.getNdk().pool.on('relay:connect', () => back++);
  cut(service, at);
  await sleep(3500);
  expect(back).toBeGreaterThan(0);
  expect([...service.getRelayStatuses().values()].map((r) => r.status)).toEqual(['connected']);
}, 20_000);

it.each([[900, 50, 1500], [300, 50, 1500], [900, 50, 4000], [900, 400, 1200], [100, 0, 3000]])(
  'the first person approves only after somebody else is here (switch after %i ms, signers %i and %i ms): never sent, even to a relay that would take it',
  async (after, fast, slow) => {
    const at = await relay();
    at.trusting = true;
    const service = await space(at, memberSk, slow);
    await sleep(after);
    service.setSigner(null);
    service.setSigner(signer(strangerSk, fast));
    const { log } = listen(service, CHATS);
    await sleep(slow + 1500);
    expect(at.signedIn).not.toContain(member);
    expect(at.signedIn).toContain(getPublicKey(strangerSk));
    expect(log).not.toContain('for members');
    expect((await service.readFromOwnRelays({ kinds: [9], '#h': ['closed'] })).events).toHaveLength(0);
  }, 30_000);

it.each([['one of the person’s own', true], ['one found on the way', false]])('another relay that knew the first person, %s, does not take the next one for them', async (_what, own) => {
  const home = await relay();
  const other = await relay('at once');
  const service = await space(home, memberSk, 50, own ? [other.url] : []);
  const ask = () => {
    const log: string[] = [];
    service.subscribe([{ kinds: [9], '#h': ['closed'] }], { closeOnEose: false, relaySet: NDKRelaySet.fromRelayUrls([other.url], service.getNdk()) }, { onEvent: (e: NDKEvent) => void log.push(e.content) });
    return log;
  };
  ask();
  // The sign-in, not the clock: a busy machine takes its time.
  await vi.waitFor(() => expect(other.signedIn).toContain(member), 10_000);
  await sleep(300); // and the other connection's, if there is one
  other.signedIn.length = 0;
  service.setSigner(signer(strangerSk, 50));
  const log = ask();
  await vi.waitFor(() => expect(other.signedIn).toContain(getPublicKey(strangerSk)), 10_000);
  await sleep(1000); // long enough for something wrong to come after it
  expect([...new Set(other.signedIn)]).toEqual([getPublicKey(strangerSk)]); // on one connection or two
  expect(log).toEqual([]);
}, 30_000);

it('refused for asking too much, a question waits and is asked again, ever more rarely, until it is answered', async () => {
  const at = await relay('never');
  const service = await space(at, null);
  await sleep(300);
  at.allowance = 0;
  const before = at.questions;
  const live = listen(service, [{ kinds: [9], '#h': ['open'] }]);
  const gone = listen(service, [{ kinds: [9], '#h': ['open'], limit: 7 }]);
  await sleep(400);
  gone.sub.stop();
  await sleep(6500);
  expect(live.log).toEqual([]);
  // One is still wanted: after about 1, 3 and 7 s, not without end.
  expect(at.questions - before).toBeLessThanOrEqual(2 + 3);
  expect(at.questions - before).toBeGreaterThanOrEqual(2 + 2);
  at.allowance = undefined;
  await vi.waitFor(() => expect(live.log).toEqual(['for all', 'that was all']), 12_000);
  at.say(make(9, 'later', [['h', 'open']]));
  await vi.waitFor(() => expect(live.log).toContain('later'), 3000);
  expect(gone.log).toEqual([]);
}, 40_000);

it('a reading refused at first has its answer a moment later', async () => {
  const at = await relay('never');
  const service = await space(at, null);
  await sleep(300);
  at.allowance = 0;
  const reading = service.readFromOwnRelays({ kinds: [9], '#h': ['open'], limit: 3 });
  await sleep(300);
  at.allowance = undefined;
  expect((await reading).events.map((e) => e.content)).toEqual(['for all']);
}, 15_000);

it('after a restart the open questions come a few at a time, and all of them', async () => {
  const at = await relay('never');
  const service = await space(at, null);
  const logs = Array.from({ length: 40 }, (_, n) => listen(service, [{ kinds: [9], '#h': ['open'], limit: n + 1 }]).log);
  await vi.waitFor(() => expect(logs.every((l) => l.includes('that was all'))).toBe(true), 5000);
  const before = at.questions;
  const back = new Promise((r) => service.getNdk().pool.once('relay:connect', r));
  at.drop();
  await back;
  await sleep(800);
  expect(at.questions - before).toBeLessThan(20);
  await vi.waitFor(() => expect(at.questions - before).toBeGreaterThanOrEqual(40), 6000);
  at.say(make(9, 'after it', [['h', 'open']]));
  await vi.waitFor(() => expect(logs.every((l) => l.includes('after it'))).toBe(true), 3000);
}, 30_000);

it('signing in is not a restart: all is asked at once on the new connection', async () => {
  const at = await relay('at once');
  const service = await space(at, null);
  const logs = Array.from({ length: 40 }, (_, n) => listen(service, [{ kinds: [9], '#h': ['open'], limit: n + 1 }]).log);
  await vi.waitFor(() => expect(logs.every((l) => l.includes('that was all'))).toBe(true), 5000);
  const before = at.questions;
  const back = new Promise((r) => service.getNdk().pool.once('relay:connect', r));
  service.setSigner(signer(memberSk, 50));
  await back;
  await sleep(800);
  expect(at.questions - before).toBeGreaterThanOrEqual(40);
}, 20_000);
