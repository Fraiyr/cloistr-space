/**
 * @fileoverview No relay but Cloistr's gets anything of a project, and it is
 * always among those asked. The real service and NDK run; only what would leave
 * is caught.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { NDKEvent, type NDKFilter, type NDKRelaySet } from '@nostr-dev-kit/ndk';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { defaultRelays } from '@/config/environment';
import { NdkService } from './ndk';
import { asksForProject, belongsToProject } from './projectRelays';

const HOME = defaultRelays[0].replace(/\/+$/, '');
const MINE = ['wss://mine.example', 'wss://other.example'];
const hosts = (set?: NDKRelaySet) => (set ? [...set.relays].map((r) => r.url.replace(/\/+$/, '')).sort() : 'wherever NDK thinks');

let service: NdkService;
let asked: { filters: NDKFilter[]; set: ReturnType<typeof hosts> }[];
beforeEach(() => {
  service = new NdkService({ autoConnect: false });
  service.setConfiguredRelays(MINE); // somebody whose own list leaves Cloistr's relay out
  asked = [];
  vi.spyOn(service.getNdk(), 'subscribe').mockImplementation(((filters: NDKFilter[], opts?: { relaySet?: NDKRelaySet }) => {
    asked.push({ filters, set: hosts(opts?.relaySet) });
    return { stop: () => {} };
  }) as never);
});

async function sent(kind: number, tags: string[][], named?: string[]) {
  const event = new NDKEvent(service.getNdk(), { kind, tags, content: 'x', created_at: 1, pubkey: 'a'.repeat(64) });
  let to: ReturnType<typeof hosts> | undefined;
  vi.spyOn(event, 'publish').mockImplementation(async (set) => {
    to = hosts(set);
    return new Set();
  });
  await service.publish(event, named && service.getRelaySetFor(named));
  return to;
}

describe('what is sent', () => {
  it.each([
    ['a chat message', 9, [['h', 'g'], ['p', 'b'.repeat(64)]]], ['a file', 1063, [['h', 'g'], ['url', 'u']]], ['a thread', 11, [['h', 'g']]], ['an answer', 1111, [['E', 'x'], ['h', 'g']]],
    ['archiving a thread', 1985, [['L', 'x'], ['e', 'x'], ['h', 'g']]], ['a meeting', 31923, [['d', 'x'], ['h', 'g']]], ['a reaction', 7, [['e', 'x'], ['h', 'g']]],
    ['the details', 39000, [['d', 'g']]], ['the admins', 39001, [['d', 'g']]], ['the members', 39002, [['d', 'g'], ['p', 'b'.repeat(64)]]], ['the roles', 39003, [['d', 'g']]],
    ['asking to join', 9021, [['h', 'g']]], ['leaving', 9022, [['h', 'g']]], ['deleting the details', 5, [['a', `39000:${'a'.repeat(64)}:g`]]],
  ] as [string, number, string[][]][])('%s goes to Cloistr’s relay only, even when the caller names others', async (_what, kind, tags) => {
    expect(await sent(kind, tags)).toEqual([HOME]);
    expect(await sent(kind, tags, [...MINE, HOME])).toEqual([HOME]);
  });

  it('a post that has nothing to do with a project still goes where it did', async () => {
    expect(await sent(1, [['p', 'b'.repeat(64)], ['t', 'h']])).toBe('wherever NDK thinks');
    expect(await sent(5, [['e', 'x'], ['a', `30023:${'a'.repeat(64)}:g`]], MINE)).toEqual([...MINE].sort());
  });
});

describe('what is asked', () => {
  const all = [HOME, ...MINE].sort();

  it.each([[{ kinds: [9], '#h': ['g'] }], [{ kinds: [39002], '#p': ['a'] }], [{ kinds: [9021, 9022], authors: ['a'] }]])('%j asks Cloistr’s relay beside the person’s own', async (filter) => {
    service.subscribe([filter as NDKFilter], { relaySet: service.getOwnRelaySet() });
    service.subscribe([filter as NDKFilter]);
    void service.readFromOwnRelays(filter as NDKFilter).catch(() => {});
    void service.readFromEveryOwnRelay(filter as NDKFilter).catch(() => {});
    await new Promise((r) => setTimeout(r, 0));
    expect(asked.slice(0, 2).map((a) => a.set)).toEqual([all, all]);
    // The two readings: Cloistr's relay by itself, whose answer alone counts, and the others.
    const read = asked.slice(2).map((a) => a.set as string[]);
    expect(read.every((set) => !set.includes(HOME) || set.length === 1)).toBe(true);
    expect(read.flat().sort()).toEqual([...all, ...all].sort());
  });

  it('anything else asks whom it asked before', () => {
    service.subscribe([{ kinds: [1] }], { relaySet: service.getOwnRelaySet() });
    service.subscribe([{ kinds: [1] }]);
    expect(asked.map((a) => a.set)).toEqual([[...MINE].sort(), 'wherever NDK thinks']);
  });

  it('and Space signs in to Cloistr’s relay, which takes projects only from someone who has', async () => {
    expect(service.getAuthPolicy().getState().trusted.map((u) => u.replace(/\/+$/, ''))).toContain(HOME);
  });
});

it('tells a project’s events and questions from others', () => {
  expect(belongsToProject({ kind: 1, tags: [['hashtag', 'h'], ['e', 'h']] })).toBe(false);
  expect(asksForProject([{ kinds: [1] }, { '#h': ['g'] }])).toBe(true);
  expect(asksForProject({ kinds: [1, 0] })).toBe(false);
  expect(asksForProject({ authors: ['a'] })).toBe(false);
});

it('nothing in Space sends an event past the one place that decides this', () => {
  const src = join(__dirname, '../..');
  const files = (readdirSync(src, { recursive: true }) as string[]).filter((f) => /\.tsx?$/.test(f) && !/\.test\./.test(f));
  const text = (f: string) => readFileSync(join(src, f), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|\s)\/\/[^\n]*/g, '$1');
  // Whatever it is called: only the service, or a client made from it, is told to publish.
  const past = files.filter((f) => [...text(f).matchAll(/([\w$\])!?]+)\s*\??\.\s*publish(?:Replaceable)?\s*\(/g)].some(([, who]) => !['service', 'source', 'relay'].includes(who)));
  // wrapRelay: private threads, sealed, to Cloistr's relay alone.
  expect(past.sort()).toEqual(['services/nostr/ndk.ts', 'services/threads/wrapRelay.ts']);
  // And nobody else makes an event that could send itself, or a connection of its own.
  const makes = files.filter((f) => /new NDK\w*\(|new Relay\(|SimplePool|new WebSocket\(/.test(text(f)));
  expect(makes.sort()).toEqual(['services/nostr/ndk.ts', 'services/threads/wrapRelay.ts']);
});

it('the start page asks Cloistr’s relay for one’s meetings, files and mentions, whatever one’s own list says', () => {
  const known = hosts(service.getKnownRelaySet());
  expect(known).toEqual([HOME, ...MINE].sort());
  const src = join(__dirname, '../activity');
  for (const file of ['useCalendar.ts', 'useRecentFiles.ts']) expect(readFileSync(join(src, file), 'utf8'), file).toMatch(/relaySet: service\?\.getKnownRelaySet\(\)/);
  expect(readFileSync(join(src, 'useMentions.ts'), 'utf8')).toMatch(/const own = \[\.\.\.defaultRelays, /);
});

describe('a reading that an edit builds on', () => {
  type Answer = { id: string }[] | 'silent';
  function answers(home: Answer, others: Answer) {
    vi.mocked(service.getNdk().subscribe).mockImplementation(((_f: unknown, opts: { relaySet: NDKRelaySet }, h: { onEvent: (e: unknown) => void; onEose: (s: unknown) => void }) => {
      const answer = hosts(opts.relaySet).includes(HOME) ? home : others;
      if (answer !== 'silent') queueMicrotask(() => { answer.forEach((e) => h.onEvent(e)); h.onEose({ eosesSeen: new Set(['r']) }); });
      return { stop: () => {} };
    }) as never);
    return service.readFromOwnRelays({ kinds: [39002], '#d': ['g'] } as never);
  }

  it('takes both when Cloistr’s relay answers', async () => {
    expect(await answers([{ id: 'today' }], [{ id: 'old' }])).toMatchObject({ answeredBy: 2, events: [{ id: 'old' }, { id: 'today' }] });
  });

  it('counts nobody when Cloistr’s relay is silent, though another has an older list', async () => {
    vi.useFakeTimers();
    try {
      const read = answers('silent', [{ id: 'old' }]);
      await vi.advanceTimersByTimeAsync(20_000);
      expect(await read).toMatchObject({ answeredBy: 0, events: [{ id: 'old' }] });
    } finally {
      vi.useRealTimers();
    }
  });
});
