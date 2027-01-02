/**
 * @fileoverview A project from before ids named their owner cannot be changed:
 * the relay refuses it for everybody. Space says so and offers no control that
 * could only fail.
 */
import { expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

const ME = 'a'.repeat(64);
const ALL = ['add-user', 'remove-user', 'edit-metadata', 'delete-event', 'add-permission', 'remove-permission'];
const group = { identifier: 'old-one', name: 'Old one', description: '', picture: '' };
vi.mock('@/stores/authStore', () => ({ useAuthStore: () => ({ pubkey: ME }) }));
vi.mock('@/services/groups', () => ({ useGroups: () => ({ groups: [{ group }] }) }));
vi.mock('@/services/groups/useGroups', () => ({ useGroups: () => ({ groups: [{ group }] }) }));
vi.mock('@/services/groups/useGroupMembers', () => ({
  useGroupMembers: () => ({ members: [{ pubkey: ME, isAdmin: true, permissions: ALL }], isLoading: false, error: null, unverifiable: true, refresh: () => {} }),
}));
vi.mock('@/services/groups/useGroupAdmin', () => ({ useGroupAdmin: () => ({ isBusy: false, notice: null, error: null }) }));
vi.mock('@/services/groups/useGroupOwner', () => ({
  useGroupOwner: () => ({ ownership: { status: 'legacy' }, isLoading: false, isOwner: false }),
  useTakeOverFailure: () => null,
}));
vi.mock('@/services/profile/useAuthorProfiles', () => ({ useAuthorProfiles: () => new Map() }));
vi.mock('./SharePrivateThread', () => ({ SharePrivateThread: () => null }));
vi.mock('./FinishProjectSetup', () => ({ FinishProjectSetup: () => null }));
const { GroupSettings } = await import('./GroupSettings');
const { GroupMembers } = await import('./GroupMembers');

it('Settings says it is read-only and offers a new project with its name', () => {
  const create = vi.fn();
  render(<GroupSettings groupId="old-one" canAdmin onCreateNew={create} />);
  expect(screen.getByText(/This older project is read-only: it can still be opened, but not renamed or changed/)).toBeTruthy();
  expect(screen.queryByText('Save details')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: /Create a new project/ }));
  expect(create).toHaveBeenCalledWith('Old one');
});

it('Members offers no change, to an admin either', () => {
  render(<MemoryRouter><GroupMembers groupId="old-one" /></MemoryRouter>);
  expect(screen.getByText(/read-only now/)).toBeTruthy();
  expect(screen.queryByText('+ Add member')).toBeNull();
  expect(screen.queryByRole('button', { name: /^Remove/ })).toBeNull();
  expect(screen.queryByRole('button', { name: /Permissions/ })).toBeNull();
});
