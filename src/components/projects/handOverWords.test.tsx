import { fireEvent, render, screen } from '@testing-library/react';
import { expect, it, vi } from 'vitest';

const ME = 'a'.repeat(64);
vi.mock('@/services/groups/useGroupAdmin', () => ({
  useGroupAdmin: () => ({ isBusy: false, error: null, notice: null, dismiss: () => {}, updateMetadata: vi.fn() }),
}));
vi.mock('@/services/groups/useGroupOwner', () => ({
  useGroupOwner: () => ({ isOwner: true, isLoading: false, isBusy: false, error: null, notice: null, dismiss: () => {}, transferOwnership: vi.fn(), ownership: { status: 'owner', pubkey: ME } }),
}));
vi.mock('@/services/groups/useGroups', () => ({
  useGroups: () => ({ groups: [{ group: { identifier: 'garden-aaaaaaaaaaaaaaaa-0a0b0c0d', name: 'Garden', isPublic: true }, isAdmin: true, isOwner: true }] }),
}));
vi.mock('./FinishProjectSetup', () => ({ FinishProjectSetup: () => null }));
import { GroupSettings } from './GroupSettings';

it('says before a hand-over who loses what', () => {
  render(<GroupSettings groupId="garden-aaaaaaaaaaaaaaaa-0a0b0c0d" canAdmin />);
  fireEvent.click(screen.getByRole('button', { name: /Transfer ownership/ }));
  expect(screen.getByText(/You and all other admins lose your rights.*only admin/)).toBeInTheDocument();
  expect(screen.getByText(/only the new owner can hand it back/)).toBeInTheDocument();
});
