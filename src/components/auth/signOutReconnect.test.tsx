/**
 * @fileoverview Signing out while Space is still reconnecting is final.
 *
 * After a reload Space reconnects to the signer in the background. A sign-out
 * during that used to be undone when the reconnect finished: nothing asked
 * whether anyone had signed out meanwhile.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { useAuthStore } from '@/stores/authStore';

const ME = 'a1'.repeat(32);
const NEXT = 'b2'.repeat(32);
const KEY = 'cloistr-space-session';
const mine = JSON.stringify({ method: 'nip46', bunkerUrl: 'bunker://x', clientSecretKey: '11' });

const ui = vi.hoisted(() => ({ marker: false, shared: null as { method: string; pubkey: string } | null, saved: [] as unknown[] }));
type Pending = { resolve: (s: unknown) => void; reject: (e: unknown) => void };
const pending: Pending[] = [];
const disconnect = vi.fn(async () => {});
const signer = { getPublicKey: async () => ME, disconnect };

vi.mock('@cloistr/auth', () => ({
  connectNip07: vi.fn(),
  connectNip46: () => new Promise((resolve, reject) => pending.push({ resolve, reject })),
  isNip07Supported: () => false,
  isValidBunkerUrl: () => true,
  useNostrAuth: () => sharedAuth,
}));
const sharedAuth = {
  authState: { isConnected: false, isConnecting: false, isSwitching: false, pubkey: null, activePubkey: null, method: null },
  signer: null,
  disconnect: async () => {},
};
vi.mock('@cloistr/ui', async (original) => ({
  ...(await original<object>()),
  getSharedSession: () => ui.shared,
  saveSharedSession: (s: unknown) => void ui.saved.push(s),
  clearSharedSession: () => void (ui.shared = null),
  isSignedOut: () => ui.marker,
  useIdentityChange: () => {},
}));
vi.mock('@/services/cache', () => ({ clearAll: vi.fn(async () => {}) }));

const { AuthProvider, useAuth } = await import('./AuthProvider');

function Controls() {
  const { logout, retrySignerConnection, signerError } = useAuth();
  return (
    <>
      <button onClick={() => void logout()}>Sign out</button>
      <button onClick={() => void retrySignerConnection()}>Retry</button>
      {signerError ? <p>signer unreachable</p> : null}
    </>
  );
}
const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 20)); });
const click = (name: string) => fireEvent.click(screen.getByRole('button', { name }));

async function reload() {
  localStorage.setItem(KEY, mine);
  useAuthStore.getState().login(ME, 'nip46');
  render(<AuthProvider><Controls /></AuthProvider>);
  await settle();
  expect(pending).toHaveLength(1);
}
function expectSignedOut() {
  expect(useAuthStore.getState()).toMatchObject({ isAuthenticated: false, pubkey: null, isLoading: false });
  expect(ui.saved).toEqual([]);
  expect(disconnect).toHaveBeenCalled();
}

beforeEach(() => {
  localStorage.clear();
  pending.length = 0;
  Object.assign(ui, { marker: false, shared: { method: 'nip46', pubkey: ME }, saved: [] });
  disconnect.mockClear();
  useAuthStore.setState(useAuthStore.getInitialState());
});

describe('signing out during a reconnect', () => {
  it.each([
    ['the signer has not confirmed yet', true],
    ['the signer already confirmed, so the shared marker is gone again', false],
  ])('stays signed out when it finishes: %s', async (_when, marker) => {
    await reload();
    click('Sign out');
    ui.marker = marker;
    await act(async () => pending[0].resolve(signer));
    await settle();
    expectSignedOut();
    expect(localStorage.getItem(KEY)).toBeNull();
  });

  it('stays signed out when a retry finishes', async () => {
    await reload();
    await act(async () => pending[0].reject(Object.assign(new Error('slow'), { code: 'TIMEOUT' })));
    await settle();
    expect(screen.getByText('signer unreachable')).toBeInTheDocument();
    click('Retry');
    await settle();
    click('Sign out');
    await act(async () => pending[1].resolve(signer));
    await settle();
    expectSignedOut();
    expect(screen.queryByText('signer unreachable')).toBeNull();
  });

  it('a retry that fails after the sign-out does not bring its error back', async () => {
    await reload();
    await act(async () => pending[0].reject(Object.assign(new Error('slow'), { code: 'TIMEOUT' })));
    await settle();
    click('Retry');
    await settle();
    click('Sign out');
    await act(async () => pending[1].reject(Object.assign(new Error('bad'), { code: 'INVALID_BUNKER_URL' })));
    await settle();
    expect(screen.queryByText('signer unreachable')).toBeNull();
  });

  it.each([
    ['the marker appears', () => (ui.marker = true)],
    ['the shared session is gone', () => (ui.shared = null)],
  ])('holds for a sign-out in another Cloistr app: %s', async (_how, elsewhere) => {
    await reload();
    elsewhere();
    await act(async () => pending[0].resolve(signer));
    await settle();
    expectSignedOut();
  });

  it("does not replace or erase someone else's new session", async () => {
    await reload();
    click('Sign out');
    const theirs = JSON.stringify({ method: 'nip46', bunkerUrl: 'bunker://y', clientSecretKey: '22' });
    localStorage.setItem(KEY, theirs);
    act(() => useAuthStore.getState().login(NEXT, 'nip46'));
    await act(async () => pending[0].reject(Object.assign(new Error('bad'), { code: 'INVALID_BUNKER_URL' })));
    await settle();
    expect(localStorage.getItem(KEY)).toBe(theirs);
    expect(useAuthStore.getState().pubkey).toBe(NEXT);
  });
});

describe('a reconnect nobody interrupted', () => {
  it.each([['normally', false], ['after an older sign-out the signer never confirmed', true]])('signs back in %s', async (_when, marker) => {
    // The marker outlives a later sign-in by bunker or extension.
    ui.marker = marker;
    await reload();
    await act(async () => pending[0].resolve(signer));
    await settle();
    expect(useAuthStore.getState()).toMatchObject({ isAuthenticated: true, pubkey: ME });
    expect(disconnect).not.toHaveBeenCalled();
  });
});
