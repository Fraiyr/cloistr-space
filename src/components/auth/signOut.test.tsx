/**
 * @fileoverview Signing out takes effect at once, in this tab.
 *
 * It used to wait for the signer to answer "disconnect" before clearing
 * anything, and never told the shared session, which the SSO bridge then
 * mirrored straight back into Space. Either way the next person at the screen
 * saw the previous one's projects and chat (card #612, item 5).
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { create } from 'zustand';
import { useAuthStore } from '@/stores/authStore';

const ME = 'a1'.repeat(32);
const signerDisconnect = vi.fn();
const shared = create(() => ({ connected: true }));
const signer = { getPublicKey: async () => ME, disconnect: signerDisconnect };
// As @cloistr/auth does it: its state first, its signers in the background.
const sharedDisconnect = vi.fn(async () => {
  shared.setState({ connected: false });
  void Promise.resolve(signerDisconnect()).catch(() => {});
});

vi.mock('@cloistr/auth', () => ({
  connectNip07: vi.fn(),
  connectNip46: vi.fn(),
  isNip07Supported: () => false,
  isValidBunkerUrl: () => false,
  useNostrAuth: () => {
    const on = shared((s) => s.connected);
    return {
      authState: { isConnected: on, isConnecting: false, isSwitching: false, pubkey: on ? ME : null, activePubkey: on ? ME : null, method: on ? 'nip46' : null },
      signer: on ? signer : null,
      disconnect: sharedDisconnect,
    };
  },
}));
vi.mock('@cloistr/ui', async (original) => ({
  ...(await original<object>()),
  getSharedSession: () => null,
  saveSharedSession: vi.fn(),
  clearSharedSession: vi.fn(),
  useIdentityChange: () => {},
}));
vi.mock('@/services/cache', () => ({ clearAll: vi.fn(async () => {}) }));
const forgotten = vi.hoisted(() => ({ tasks: vi.fn(), files: vi.fn() }));
vi.mock('@/services/activity/useTaskCards', () => ({ clearTaskCardsCache: forgotten.tasks }));
vi.mock('@/services/activity/fileSources', () => ({ clearStoredSession: forgotten.files }));

const { AuthProvider, useAuth } = await import('./AuthProvider');
const { AuthGuard } = await import('./AuthGuard');

function SignOut() {
  const { logout } = useAuth();
  return <button onClick={() => void logout()}>Sign out</button>;
}
const signOut = () => fireEvent.click(screen.getByRole('button', { name: 'Sign out' }));
async function signedIn() {
  render(
    <MemoryRouter initialEntries={['/projects']}>
      <AuthProvider>
        <SignOut />
        <Routes>
          <Route path="/login" element={<p>sign in page</p>} />
          <Route path="/projects" element={<AuthGuard><p>my private project</p></AuthGuard>} />
        </Routes>
      </AuthProvider>
    </MemoryRouter>,
  );
  expect(await screen.findByText('my private project')).toBeInTheDocument();
}
const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 50)); });

beforeEach(() => {
  shared.setState({ connected: true });
  sharedDisconnect.mockClear();
  signerDisconnect.mockReset().mockResolvedValue(undefined);
  useAuthStore.setState(useAuthStore.getInitialState());
});

describe('signing out', () => {
  it('clears the screen without waiting for a signer that never answers', async () => {
    signerDisconnect.mockReturnValue(new Promise(() => {}));
    await signedIn();
    signOut();
    await settle();
    expect(screen.queryByText('my private project')).toBeNull();
    expect(screen.getByText('sign in page')).toBeInTheDocument();
  });

  it('is not undone by the shared session', async () => {
    await signedIn();
    signOut();
    await settle();
    expect(useAuthStore.getState().isAuthenticated).toBe(false);
    expect(screen.queryByText('my private project')).toBeNull();
    expect(sharedDisconnect).toHaveBeenCalled();
  });

  it('still tells the signer, once, and survives it failing', async () => {
    signerDisconnect.mockRejectedValue(new Error('relay gone'));
    await signedIn();
    signOut();
    await settle();
    expect(signerDisconnect).toHaveBeenCalledTimes(1);
    expect(screen.getByText('sign in page')).toBeInTheDocument();
  });
});

it('forgets the tasks and the file list it kept', async () => {
  await signedIn();
  signOut();
  await settle();
  expect(forgotten.tasks).toHaveBeenCalled();
  expect(forgotten.files).toHaveBeenCalled();
});
