/**
 * @fileoverview Switching accounts in the header, without signing out, starts the
 * page afresh: nothing one person typed may be on another's screen. It is done
 * once, around every page, so a form added later is covered as well.
 */
import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import type { ReactNode } from 'react';

const auth = vi.hoisted(() => ({ isAuthenticated: true, pubkey: 'a'.repeat(64) as string | null, logout: async () => {} }));
vi.mock('@/components/auth/AuthProvider', () => ({ useAuth: () => ({ ...auth }) }));
vi.mock('@cloistr/ui/components', async (original) => ({
  ...(await original<object>()),
  Header: () => null,
  Footer: () => null,
  AppShell: ({ children }: { children: ReactNode }) => <>{children}</>,
  AppShellToggle: () => null,
}));
vi.mock('./MembershipWishesProvider', () => ({ MembershipWishesProvider: ({ children }: { children: ReactNode }) => <div data-testid="wishes">{children}</div> }));
vi.mock('./SpaceNotifications', () => ({ SpaceNotificationProvider: ({ children }: { children: ReactNode }) => <>{children}</> }));
vi.mock('@/components/common/Toast', () => ({ ToastContainer: () => null }));
vi.mock('@/services/nostr', () => ({ useRelayPrefsSync: () => {} }));
vi.mock('@/services/threads/useThreadKeyStore', () => ({ useThreadKeyLoader: () => {} }));
vi.mock('@/services/threads/useThreadKeyGrant', () => ({ useHandoffResender: () => {} }));
vi.mock('@/services/threads/useThreadsList', () => ({ useThreadsListSync: () => {} }));
vi.mock('@/services/crdt', () => ({ useContactsSync: () => {} }));

const { MainLayout } = await import('./MainLayout');
afterEach(cleanup);

const page = () => (
  <MemoryRouter>
    <Routes>
      <Route element={<MainLayout />}>
        <Route path="/" element={<textarea aria-label="Draft" />} />
      </Route>
    </Routes>
  </MemoryRouter>
);
const draft = () => (screen.getByLabelText('Draft') as HTMLTextAreaElement).value;

it("the second account does not see the first one's unsent text", () => {
  const { rerender } = render(page());
  fireEvent.change(screen.getByLabelText('Draft'), { target: { value: 'for my eyes only' } });

  // The same person: a redraw keeps what they are writing.
  rerender(page());
  expect(draft()).toBe('for my eyes only');

  auth.pubkey = 'b'.repeat(64);
  rerender(page());
  expect(draft()).toBe('');
});

it('the pages and the header’s bell get the same word on who wants to join', () => {
  render(page());
  expect(screen.getByTestId('wishes')).toContainElement(screen.getByLabelText('Draft'));
  expect(screen.getByTestId('wishes')).toContainElement(document.querySelector('#main-content'));
});
