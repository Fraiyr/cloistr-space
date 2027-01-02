/**
 * @fileoverview The list of private threads holds the only durable copy of a
 * thread's key. These are the ways one was lost, or another member's word was
 * taken for the owner's (found in review, 2026-12-29).
 */
import { it, expect, vi } from 'vitest';
import { renderHook, waitFor, act } from '@testing-library/react';
import { finalizeEvent, generateSecretKey, getPublicKey, nip44, type Event } from 'nostr-tools';
import { bytesToHex } from 'nostr-tools/utils';
const h0 = vi.hoisted(() => ({ signer: null as unknown, relay: null as unknown }));
vi.mock('@/components/auth/AuthProvider', () => ({ useAuth: () => ({ signer: h0.signer }) }));
vi.mock('@/services/nostr', () => ({ useHeadlessAdapters: () => ({ relay: h0.relay }), useNdk: () => ({ isConnected: true }) }));
import { useAuthStore } from '@/stores/authStore';
import { sealedLabels } from './standaloneThreads';
import type { UnwrappedMessage } from './giftWrap';
import { useThreadsListSync, useThreadRows, useSaveThreadRow, noteInvitation } from './useThreadsList';
import { openThreadsList, type ThreadRow } from './threadsList';
let stored: Event[] = [];
const person = () => { const sk = generateSecretKey(); const me = getPublicKey(sk); const ck = (pk: string) => nip44.v2.utils.getConversationKey(sk, pk);
  return { me, signer: { getPublicKey: async () => me, signEvent: async (e: never) => finalizeEvent(e, sk),
  nip44Encrypt: async (pk: string, t: string) => nip44.v2.encrypt(t, ck(pk)), nip44Decrypt: async (pk: string, t: string) => nip44.v2.decrypt(t, ck(pk)) } }; };
const relay = { publish: async (e: Event) => { await new Promise((r) => setTimeout(r, 20)); stored = [e]; return 1; }, fetch: async () => stored, read: async () => ({ events: stored, answeredBy: 1 }) };
const row = (o = {}): ThreadRow => { const k = generateSecretKey(); return { tpk: getPublicKey(k), sec: bytesToHex(k), hist: [], name: 'n', vis: 'private', added: 1, left: null, ...o }; };
const mount = async () => { stored = []; const p = person(); h0.signer = p.signer; h0.relay = relay; useAuthStore.setState({ pubkey: p.me } as never);
  const h = renderHook(() => { useThreadsListSync(); return { ...useThreadRows(), save: useSaveThreadRow() }; }); await waitFor(() => expect(h.result.current.status).toBe('ready'));
  const onRelay = async () => (await openThreadsList(p.signer as never, relay as never).load()).threads.map((t) => t.tpk); return { h, p, onRelay }; };
it('a stale device keeps a thread another device saved', async () => {
  const { h, p, onRelay } = await mount();
  const other = openThreadsList(p.signer as never, relay as never); await other.load(); const t = row(); await other.write({ v: 1, threads: [t] });
  await act(() => h.result.current.save(row()));
  expect(await onRelay()).toContain(t.tpk);
});
it('two saves at once in one tab keep both', async () => {
  const { h, onRelay } = await mount(); const [a, b] = [row(), row()];
  await act(async () => { await Promise.all([h.result.current.save(a), h.result.current.save(b)]); });
  expect((await onRelay()).sort()).toEqual([a.tpk, b.tpk].sort());
});
it('a non-owner cannot archive by claiming ownership in an invitation', async () => {
  const { h } = await mount(); const t = row({ owner: 'a'.repeat(64), root: 'e'.repeat(64) });
  await act(() => h.result.current.save(t));
  await act(async () => { noteInvitation(t.tpk, { name: 'n', owner: 'b'.repeat(64), root: 'f'.repeat(64), status: { s: 'archived', at: 9_999_999_999 } }); await new Promise((r) => setTimeout(r, 300)); });
  const r = h.result.current.rows.find((x) => x.tpk === t.tpk)!;
  expect(r.owner).toBe('a'.repeat(64)); expect(r.status).toBeUndefined();
});

it('refuses to save when one relay did not answer, and names it', async () => {
  const { h } = await mount();
  const before = stored;
  h0.relay = { ...relay, readEvery: async () => ({ events: stored, unanswered: ['wss://slow.test/'] }) };
  const p = person(); h0.signer = p.signer;
  const list = openThreadsList(p.signer as never, h0.relay as never);
  await expect(list.load()).rejects.toThrow(/slow\.test did not answer/);
  await expect(list.write({ v: 1, threads: [row()] })).rejects.toThrow(/Refusing to write/);
  expect(stored).toBe(before);
  h.unmount();
});
it("never puts one account's key in another's list", async () => {
  const { h, p, onRelay } = await mount();
  const save = h.result.current.save;
  const next = person();
  await act(async () => {
    const pending = save(row());
    useAuthStore.setState({ pubkey: next.me } as never);
    await expect(pending).rejects.toThrow(/switched accounts/);
  });
  useAuthStore.setState({ pubkey: p.me } as never);
  expect(await onRelay()).toEqual([]);
});
it('a save in the same second as the last still replaces it', async () => {
  const { h } = await mount();
  await act(() => h.result.current.save(row()));
  const first = stored[0].created_at;
  await act(() => h.result.current.save(row()));
  expect(stored[0].created_at).toBeGreaterThan(first);
});
it('the owner can archive through a repeated invitation, but not from the future', async () => {
  const { h } = await mount();
  const owner = 'a'.repeat(64); const root = 'e'.repeat(64); const t = row({ owner, root });
  await act(() => h.result.current.save(t));
  const say = async (at: number) => act(async () => { noteInvitation(t.tpk, { name: 'n', owner, root, status: { s: 'archived', at } }); await new Promise((r) => setTimeout(r, 300)); });
  const status = () => h.result.current.rows.find((x) => x.tpk === t.tpk)!.status;
  const now = Math.floor(Date.now() / 1000);
  await say(now + 86_400);
  expect(status()).toBeUndefined();
  await say(now);
  expect(status()).toEqual({ s: 'archived', at: now });
});
it('ignores a sealed label dated in the future', () => {
  const t = row({ owner: 'a'.repeat(64), root: 'e'.repeat(64) });
  const label = (createdAt: number) => ({ threadId: t.tpk, authorHex: t.owner, verified: true, parentId: t.root, label: 'archived', createdAt }) as unknown as UnwrappedMessage;
  expect(sealedLabels([label(5000)], [t], 1000).size).toBe(0);
  expect(sealedLabels([label(1000)], [t], 1000).get(t.tpk)).toEqual({ s: 'archived', at: 1000 });
});
