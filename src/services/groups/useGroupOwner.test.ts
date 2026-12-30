/**
 * @fileoverview A transfer replaces the project's whole kind:39000, so what it
 * leaves out is gone: a private project used to become public by changing hands.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { act, renderHook, waitFor } from '@testing-library/react';

const ME = '1234567890abcdef'.repeat(4);
const NEXT = 'bb'.repeat(32);
const GROUP = `my-project-${ME.slice(0, 16)}-0a0b0c0d`;
const stored = { id: '1', kind: 39000, pubkey: ME, created_at: 5, content: '', tags: [['d', GROUP], ['name', 'P'], ['about', 'a'], ['private'], ['closed'], ['relay', 'wss://r']] };
const ndk = vi.hoisted(() => ({ found: [] as unknown[], published: [] as { tags: string[][] }[] }));
const api = {
  isConnected: true,
  fetchFromOwnRelays: async () => new Set(ndk.found),
  fetchEvents: async () => new Set(ndk.found),
  createEvent: () => ({ kind: 0, content: '', tags: [] as string[][] }),
  publish: async (e: { tags: string[][] }) => {
    ndk.published.push(e);
    return new Set(['r']);
  },
};
vi.mock('@/services/nostr', async (original) => ({ ...(await original<object>()), useNdk: () => api }));
vi.mock('@/stores/authStore', () => ({ useAuthStore: () => ({ pubkey: ME }) }));
const { useGroupOwner } = await import('./useGroupOwner');

const transfer = async () => {
  const { result } = renderHook(() => useGroupOwner(GROUP));
  await waitFor(() => expect(result.current.isLoading).toBe(false));
  await act(async () => result.current.transferOwnership(NEXT));
  return result;
};

beforeEach(() => {
  ndk.found = [stored];
  ndk.published = [];
});

it('a transferred project stays private and closed', async () => {
  await transfer();
  const [{ tags }] = ndk.published;
  expect(tags).toEqual(expect.arrayContaining([['transfer-to', NEXT], ['name', 'P'], ['about', 'a'], ['private'], ['closed'], ['relay', 'wss://r']]));
  expect(tags.filter((t) => t[0] === 'name')).toHaveLength(1);
});

describe('when the project cannot be read', () => {
  it('nothing is transferred', async () => {
    const { result } = renderHook(() => useGroupOwner(GROUP));
    await waitFor(() => expect(result.current.isOwner).toBe(true));
    ndk.found = [];
    await act(async () => result.current.transferOwnership(NEXT));
    expect(ndk.published).toEqual([]);
    expect(result.current.notice).toMatch(/Nothing was changed/);
  });
});
