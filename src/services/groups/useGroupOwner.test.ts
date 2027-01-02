/**
 * @fileoverview The hand-over control, over the real groupService (its rules:
 * handover.test.ts). A transfer replaces the project's whole kind:39000, so what it
 * leaves out is gone: a private project used to become public by changing hands.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { act, renderHook, waitFor } from '@testing-library/react';
import { npubEncode } from 'nostr-tools/nip19';

const ME = '1234567890abcdef'.repeat(4);
const NEXT = 'bb'.repeat(32);
const GROUP = `my-project-${ME.slice(0, 16)}-0a0b0c0d`;
const stored = { id: '1', kind: 39000, pubkey: ME, created_at: 5, content: '', tags: [['d', GROUP], ['name', 'P'], ['about', 'a'], ['private'], ['closed'], ['relay', 'wss://r']] };
const lists = [
  { ...stored, id: '2', kind: 39001, tags: [['d', GROUP], ['p', ME, 'add-user']] },
  { ...stored, id: '3', kind: 39002, tags: [['d', GROUP], ['p', ME], ['p', NEXT]] },
];
const ndk = vi.hoisted(() => ({ found: [] as unknown[], published: [] as { tags: string[][] }[] }));
const api = { isConnected: true, fetchFromOwnRelays: async () => new Set(ndk.found) };
const adapters = {
  signer: { getPublicKey: async () => ME, signEvent: async (e: object) => ({ ...e, id: 'x', sig: '' }) },
  relay: {
    fetch: async () => ndk.found,
    publish: async (e: { tags: string[][] }) => {
      ndk.published.push(e);
      return 1;
    },
  },
};
vi.mock('@/services/nostr', async (original) => ({ ...(await original<object>()), useNdk: () => api, useHeadlessAdapters: () => adapters }));
vi.mock('@/stores/authStore', () => ({
  useAuthStore: (pick?: (s: { pubkey: string }) => unknown) => (pick ? pick({ pubkey: ME }) : { pubkey: ME }),
}));
const { useGroupOwner, useTakeOver, useTakeOverFailure } = await import('./useGroupOwner');

const transfer = async (to = NEXT) => {
  const { result } = renderHook(() => useGroupOwner(GROUP));
  await waitFor(() => expect(result.current.isLoading).toBe(false));
  await act(async () => result.current.transferOwnership(to));
  return result;
};

beforeEach(() => {
  ndk.found = [stored, ...lists];
  ndk.published = [];
});

it('a transferred project stays private and closed', async () => {
  await transfer();
  const [{ tags }] = ndk.published;
  expect(tags).toEqual(expect.arrayContaining([['transfer-to', NEXT], ['name', 'P'], ['about', 'a'], ['private'], ['closed'], ['relay', 'wss://r']]));
  expect(tags.filter((t) => t[0] === 'name')).toHaveLength(1);
});

it('accepts an npub, and publishes the key it names', async () => {
  await transfer(npubEncode(NEXT));
  expect(ndk.published[0].tags).toContainEqual(['transfer-to', NEXT]);
});

it('publishes nothing for something that is not a person', async () => {
  const result = await transfer('Ben');
  expect(ndk.published).toEqual([]);
  expect(result.current.notice).toMatch(/npub/);
});

describe('when the project cannot be read', () => {
  it('nothing is transferred', async () => {
    const { result } = renderHook(() => useGroupOwner(GROUP));
    await waitFor(() => expect(result.current.isOwner).toBe(true));
    ndk.found = [];
    await act(async () => result.current.transferOwnership(NEXT));
    expect(ndk.published).toEqual([]);
    expect(result.current.notice).toMatch(/nothing was changed/);
  });
});

describe('the new owner opens a project handed to them', () => {
  const FROM = 'fedcba9876543210'.repeat(4);
  const ID = `other-${FROM.slice(0, 16)}-0a0b0c0d`;
  const by = (kind: number, tags: string[][]) => ({ ...stored, id: `h${kind}`, pubkey: FROM, kind, tags: [['d', ID], ...tags] });
  const open = () =>
    renderHook(() => {
      useTakeOver(ID, () => {});
      return useTakeOverFailure(ID);
    });

  it('says why its lists could not be saved in their name, and does it when asked again, once for everybody who waits', async () => {
    ndk.found = [by(39000, [['name', 'P'], ['transfer-to', ME]]), by(39001, [['p', FROM, 'add-user']]), by(39002, [['p', FROM], ['p', ME]])];
    Object.assign(adapters.relay, { readEvery: async () => ({ events: ndk.found, unanswered: ['wss://gone.example'] }) });
    const done = [vi.fn(), vi.fn()];
    const first = open();
    renderHook(() => useTakeOver(ID, done[0]));
    renderHook(() => useTakeOver(ID, done[1]));
    await waitFor(() => expect(first.result.current?.reason).toMatch(/gone\.example/));
    expect(ndk.published).toEqual([]);

    Object.assign(adapters.relay, { readEvery: async () => ({ events: ndk.found, unanswered: [] }) });
    act(() => first.result.current!.tryAgain());
    await waitFor(() => expect(ndk.published).toHaveLength(2));
    expect(first.result.current).toBeNull();
    // The Members tab too, which was not the one that did it.
    await waitFor(() => expect(done.map((d) => d.mock.calls.length)).toEqual([1, 1]));
  });
});
