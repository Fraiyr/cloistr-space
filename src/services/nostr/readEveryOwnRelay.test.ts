/**
 * @fileoverview readFromEveryOwnRelay names each relay that did not answer.
 * NDK ends a query over several relays before all have finished, which reads
 * as "every relay was heard" when one was not.
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import { NdkService } from './ndk';

type Opts = { relaySet: { relays: Set<{ url: string }> } };
type Handlers = { onEvent: (e: unknown) => void; onEose: (s: { eosesSeen: Set<unknown> }) => void };

function read(answer: (url: string, h: Handlers) => void) {
  const stopped: string[] = [];
  const subscribe = (_f: unknown, opts: Opts, h: Handlers) => {
    const [{ url }] = [...opts.relaySet.relays];
    queueMicrotask(() => answer(url, h));
    return { stop: () => stopped.push(url) };
  };
  const pool = { relays: new Map(['wss://a.test/', 'wss://b.test/'].map((url) => [url, { url }])) };
  const debug = Object.assign(() => {}, { extend: () => debug }) as unknown as { extend: () => unknown };
  const self = Object.assign(Object.create(NdkService.prototype), { configuredRelays: new Set(['wss://a.test/', 'wss://b.test/']), ndk: { subscribe, pool, debug } });
  return { stopped, result: NdkService.prototype.readFromEveryOwnRelay.call(self as never, { kinds: [33310] }) };
}
const done = (h: Handlers) => h.onEose({ eosesSeen: new Set(['r']) });

afterEach(() => vi.useRealTimers());

describe('readFromEveryOwnRelay', () => {
  it('gathers what every relay holds, once each', async () => {
    const { result, stopped } = read((url, h) => {
      h.onEvent({ id: 'same' });
      h.onEvent({ id: url });
      done(h);
    });
    const { events, unanswered } = await result;
    expect(events.map((e) => e.id).sort()).toEqual(['same', 'wss://a.test/', 'wss://b.test/']);
    expect(unanswered).toEqual([]);
    expect(stopped).toHaveLength(2);
  });

  it('names a relay that never answers, and one NDK gave up on', async () => {
    vi.useFakeTimers();
    const { result } = read((url, h) => {
      if (url.includes('b.test')) h.onEose({ eosesSeen: new Set() });
    });
    await vi.advanceTimersByTimeAsync(60_000);
    expect((await result).unanswered.sort()).toEqual(['wss://a.test/', 'wss://b.test/']);
  });
});
