import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { useAuthStore } from '@/stores/authStore';

const calls: string[] = [];
vi.mock('@cloistr/ui', () => ({ endSignerSession: async (url: string) => void calls.push(`signer ${url}`) }));
vi.mock('@/config/environment', () => ({ config: { signerUrl: 'https://signer.example' } }));
const logout = async () => void calls.push('space');
vi.mock('./AuthProvider', () => ({ useAuth: () => ({ logout }) }));
const { SessionTimeoutWarning } = await import('./SessionTimeoutWarning');

beforeEach(() => {
  vi.useFakeTimers();
  calls.length = 0;
  useAuthStore.getState().login('ab'.repeat(32), 'nip46');
});
afterEach(() => vi.useRealTimers());

describe('the session timeout', () => {
  const at = (ms: number) => {
    useAuthStore.setState({ sessionExpiresAt: Date.now() + ms });
    render(<SessionTimeoutWarning />);
    act(() => void vi.advanceTimersByTime(10));
  };

  it('ends only Space when it runs out: the person may be working in another app', () => {
    at(0);
    expect(calls[0]).toBe('space');
    expect(calls.join()).not.toContain('signer');
  });

  // Telling only Space left the signer's session alive, and a reload signed the
  // person back in.
  it('ends the session at the signer too when the person chooses to log out', () => {
    at(30_000);
    fireEvent.click(screen.getByRole('button', { name: 'Log out' }));
    expect(calls).toEqual(['signer https://signer.example', 'space']);
  });

  it('but not when they stay', () => {
    at(30_000);
    fireEvent.click(screen.getByRole('button', { name: 'Stay logged in' }));
    expect(calls).toEqual([]);
  });
});
