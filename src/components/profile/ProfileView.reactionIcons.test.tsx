/**
 * @fileoverview R11: a visible "Reaction icons" section on the Profile page
 * that opens the emoji list editor. Before this, EmojiListEditor.tsx's own
 * docblock said the picker was the only entry point -- this is the second
 * one SC-R5 asked for.
 */

import { render, screen, fireEvent } from '@testing-library/react';
import { describe, it, expect, vi } from 'vitest';

// Stable references: ProfileView re-seeds its drafts whenever these change identity.
const stable = vi.hoisted(() => ({ profile: {}, relays: [], relayListRead: 'found', existing: { status: 'found' } }));
vi.mock('@/services/profile', () => ({
  useProfile: () => ({
    ...stable,
    isLoading: false,
    isSaving: false,
    error: null,
    reload: vi.fn(),
    saveProfile: vi.fn(),
    saveRelays: vi.fn(),
  }),
}));

vi.mock('@/services/nostr', () => ({
  useRelayAuthEnabled: () => true,
  saveRelayAuthEnabled: () => true,
  useHeadlessAdapters: () => ({ signer: null, relay: null }),
}));

vi.mock('@/stores/authStore', () => {
  const state = { pubkey: null };
  return { useAuthStore: (pick?: (s: typeof state) => unknown) => (pick ? pick(state) : state) };
});

const mirror = vi.hoisted(() => ({ sign: vi.fn(), mirrorMap: new Map() }));
vi.mock('@/services/cloistr/useMirrorSign', () => ({
  useMirrorSign: () => mirror,
}));

import { ProfileView } from './ProfileView';

describe('Profile "Reaction icons" section', () => {
  it('is visible, alongside Details/Relays/Privacy', () => {
    render(<ProfileView />);
    expect(screen.getByRole('heading', { name: 'Reaction icons' })).toBeInTheDocument();
  });

  it('opens the emoji list editor dialog when its button is clicked', () => {
    render(<ProfileView />);
    expect(screen.queryByRole('dialog')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: /manage your reaction icons/i }));

    expect(screen.getByRole('dialog', { name: /customize your reaction emoji/i })).toBeInTheDocument();
  });
});
