/**
 * @fileoverview Space never undoes a sign-out.
 *
 * Not one made while it is still asking the extension after a reload, and not
 * one made in another Cloistr app while Space was closed: a login that older
 * versions saved here used to bring the person back, in every app.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { useAuthStore } from '@/stores/authStore';

const ME = 'a1'.repeat(32);
const NEXT = 'b2'.repeat(32);
const OLD_KEY = 'cloistr-space-session';

const ui = vi.hoisted(() => ({ marker: false, shared: null as { method: string; pubkey: string; bunkerUrl?: string } | null, cleared: 0, saved: [] as unknown[], look: () => {}, signedOutAt: 0 }));
type Pending = { resolve: (s: unknown) => void; reject: (e: unknown) => void };
const pending: Pending[] = [];
const disconnect = vi.fn(async () => {});
const signer = { getPublicKey: async () => ME, disconnect };

vi.mock('@cloistr/auth', () => ({
  connectNip07: () => new Promise((resolve, reject) => pending.push({ resolve, reject })),
  isNip07Supported: () => true,
  useNostrAuth: () => sharedAuth,
}));
const sharedAuth = {
  authState: { isConnected: false, isConnecting: false, isSwitching: false, pubkey: null as string | null, activePubkey: null as string | null, method: null as string | null },
  signer: null,
  disconnect: async () => {},
};
vi.mock('@cloistr/ui', async (original) => ({
  ...(await original<object>()),
  getSharedSession: () => ui.shared,
  saveSharedSession: (s: unknown) => void ui.saved.push(s),
  clearSharedSession: () => {
    ui.shared = null;
    ui.cleared++;
  },
  // The library's rule, over this file's marker instead of a cookie.
  watchForSignOut: () => {
    const marked = ui.marker;
    return () => marked || !ui.marker;
  },
  checkSharedSave: () => 'ok',
  onSignedOutElsewhere: (savedAt: () => number | null, signOutHere: () => void) => {
    ui.look = () => {
      const at = savedAt();
      if (at !== null && ui.signedOutAt > at) signOutHere();
    };
    return () => (ui.look = () => {});
  },
  useIdentityChange: () => {},
}));
vi.mock('@/services/cache', () => ({ clearAll: vi.fn(async () => {}) }));

const { AuthProvider, useAuth } = await import('./AuthProvider');

function Controls() {
  const { logout, retrySignerConnection, signerError, error } = useAuth();
  return (
    <>
      <button onClick={() => void logout()}>Sign out</button>
      <button onClick={() => void retrySignerConnection()}>Retry</button>
      {signerError ? <p>signer unreachable</p> : null}
      {error ? <p role="alert">{error}</p> : null}
    </>
  );
}
const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 20)); });
const click = (name: string) => fireEvent.click(screen.getByRole('button', { name }));

async function reload() {
  // What a reload keeps: who it was, not that they are signed in.
  useAuthStore.setState({ pubkey: ME, method: 'nip07' });
  render(<AuthProvider><Controls /></AuthProvider>);
  await settle();
  expect(pending).toHaveLength(1);
  // Opening renews the session it found, which drops a stale bunker cookie.
  expect(ui.saved.splice(0)).toEqual([{ method: 'nip07', pubkey: ME }]);
}
function expectSignedOut() {
  expect(useAuthStore.getState()).toMatchObject({ isAuthenticated: false, pubkey: null, isLoading: false });
  expect(ui.saved).toEqual([]);
  expect(disconnect).toHaveBeenCalled();
}

beforeEach(() => {
  localStorage.clear();
  pending.length = 0;
  Object.assign(ui, { marker: false, shared: { method: 'nip07', pubkey: ME }, saved: [], cleared: 0, look: () => {}, signedOutAt: 0 });
  Object.assign(sharedAuth.authState, { isConnected: false, pubkey: null, activePubkey: null, method: null });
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
    await act(async () => pending[1].reject(Object.assign(new Error('bad'), { code: 'TIMEOUT' })));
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
    ui.shared = { method: 'nip46', pubkey: NEXT };
    act(() => useAuthStore.getState().login(NEXT, 'nip46'));
    await act(async () => pending[0].resolve(signer));
    await settle();
    expect(useAuthStore.getState()).toMatchObject({ isAuthenticated: true, pubkey: NEXT });
    expect(ui.saved).toEqual([]);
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

describe('signed out in another Cloistr app while Space was closed', () => {
  it.each([
    ['extension', { method: 'nip07' }],
    ['bunker', { method: 'nip46', bunkerUrl: 'bunker://x', clientSecretKey: '11' }],
  ])('opening Space does not bring back an old saved %s login, and forgets it', async (_kind, login) => {
    ui.shared = null;
    localStorage.setItem(OLD_KEY, JSON.stringify(login));
    useAuthStore.setState({ pubkey: ME, method: 'nip07' });
    render(<AuthProvider><Controls /></AuthProvider>);
    await settle();
    expect(pending).toHaveLength(0);
    expect(useAuthStore.getState()).toMatchObject({ isAuthenticated: false, isLoading: false });
    expect(ui.saved).toEqual([]);
    expect(localStorage.getItem(OLD_KEY)).toBeNull();
  });

  it('nor does it keep the bunker address that login left behind', async () => {
    ui.shared = null;
    useAuthStore.setState({ pubkey: ME, method: 'nip46', signerUrl: 'bunker://x?secret=s' });
    render(<AuthProvider><Controls /></AuthProvider>);
    await settle();
    expect(useAuthStore.getState().signerUrl).toBeNull();
    expect(ui.cleared).toBe(1);
  });

  it('while a shared bunker session in use is left alone', async () => {
    ui.shared = { method: 'nip46', pubkey: ME, bunkerUrl: 'bunker://x' };
    render(<AuthProvider><Controls /></AuthProvider>);
    await settle();
    expect(ui.cleared).toBe(0);
    expect(ui.saved).toEqual([]);
  });

  it('no login is saved where a sign-out elsewhere cannot reach it', async () => {
    await reload();
    await act(async () => pending[0].resolve(signer));
    await settle();
    expect(localStorage.getItem(OLD_KEY)).toBeNull();
  });
});

describe('the page is open while, in another Cloistr app,', () => {
  const signedInByExtension = async () => {
    await reload();
    await act(async () => pending[0].resolve(signer));
    await settle();
    expect(useAuthStore.getState().isAuthenticated).toBe(true);
    ui.saved = [];
  };
  const look = async () => {
    await act(async () => ui.look());
    await settle();
  };

  it('the person signs out: an extension login here ends too', async () => {
    await signedInByExtension();
    await look();
    expect(useAuthStore.getState().isAuthenticated).toBe(true); // nothing has happened yet
    ui.shared = null;
    ui.signedOutAt = Date.now() + 1000;
    await look();
    expectSignedOut();
    expect(ui.cleared).toBe(0);
  });

  it("someone else signs in: this page lets go, and leaves the new person's session alone", async () => {
    await signedInByExtension();
    ui.shared = { method: 'nip46', pubkey: NEXT };
    await look();
    expectSignedOut();
    expect(ui.cleared).toBe(0);
    expect(ui.shared).toEqual({ method: 'nip46', pubkey: NEXT });
  });

  it('either happens and the shared provider drops its connection: so does Space', async () => {
    ui.shared = { method: 'nip46', pubkey: ME };
    Object.assign(sharedAuth.authState, { isConnected: true, pubkey: ME, activePubkey: ME, method: 'nip46' });
    const { rerender } = render(<AuthProvider><Controls /></AuthProvider>);
    await settle();
    expect(useAuthStore.getState()).toMatchObject({ isAuthenticated: true, pubkey: ME });

    ui.shared = { method: 'nip46', pubkey: NEXT };
    sharedAuth.authState = { ...sharedAuth.authState, isConnected: false, pubkey: null, activePubkey: null };
    rerender(<AuthProvider><Controls /></AuthProvider>);
    await settle();
    expect(useAuthStore.getState()).toMatchObject({ isAuthenticated: false, pubkey: null });
    expect(ui.cleared).toBe(0);
  });
});

describe('the extension now holds another key', () => {
  const other = { ...signer, getPublicKey: async () => NEXT };
  function expectNobodySignedInAsNext() {
    expectSignedOut(); // nothing saved to the shared session either
    expect(ui.shared).toEqual({ method: 'nip07', pubkey: ME }); // the other apps keep who they had
    expect(ui.cleared).toBe(0);
    expect(screen.getByRole('alert')).toHaveTextContent('Your extension is now using another account. Switch it back');
  }

  it('opening Space does not sign anyone in as that key, here or in the other apps, and says why', async () => {
    await reload();
    await act(async () => pending[0].resolve(other));
    await settle();
    expectNobodySignedInAsNext();
  });

  it('nor does trying again after the extension did not answer, which ends the login shown meanwhile', async () => {
    await reload();
    await act(async () => pending[0].reject(Object.assign(new Error('slow'), { code: 'TIMEOUT' })));
    await settle();
    expect(useAuthStore.getState()).toMatchObject({ isAuthenticated: true, pubkey: ME });
    click('Retry');
    await settle();
    await act(async () => pending[1].resolve(other));
    await settle();
    expectNobodySignedInAsNext();
  });

  it('a key written in capitals is the same key', async () => {
    await reload();
    await act(async () => pending[0].resolve({ ...signer, getPublicKey: async () => ME.toUpperCase() }));
    await settle();
    expect(useAuthStore.getState()).toMatchObject({ isAuthenticated: true, pubkey: ME });
  });
});
