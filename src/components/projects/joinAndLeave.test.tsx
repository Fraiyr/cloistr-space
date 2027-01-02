/**
 * @fileoverview Joining and leaving as people see it. Both only sent a message
 * nobody was shown: whoever joined waited for nothing, whoever left stayed.
 */
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const ID = `garden-${'a'.repeat(16)}-0a0b0c0d`;
const P = ['1', '2', '3'].map((c) => c.repeat(64));
const w = vi.hoisted(() => ({
  groups: [] as unknown[], left: [] as unknown[], mine: new Map<string, { wants: string }>(), joinGroup: vi.fn(async () => {}),
  addMember: vi.fn(async () => true), removeMember: vi.fn(async () => true), events: [] as unknown[],
}));
vi.mock('@/services/groups', () => ({ useGroups: () => ({ groups: w.groups, left: w.left, isLoading: false, error: null, refresh: vi.fn() }) }));
vi.mock('@/services/groups/useGroups', () => ({ useGroups: () => ({ groups: w.groups, left: w.left }) }));
vi.mock('@/services/groups/useGroupActions', () => ({ useGroupActions: () => ({ joinGroup: w.joinGroup, leaveGroup: vi.fn(), canAct: true }) }));
vi.mock('@/services/groups/useMembershipWishes', () => ({ useMyWishes: () => w.mine, useWishDesk: () => desk }));
const desk = { projects: new Map(), settle: vi.fn(), stillOpen: vi.fn(async () => true), error: null };
vi.mock('@/services/groups/useGroupAdmin', () => ({ useGroupAdmin: () => ({ addMember: w.addMember, removeMember: w.removeMember, isBusy: false, error: null, notice: null }) }));
vi.mock('@/services/groups/useGroupOwner', () => ({ useGroupOwner: () => ({ ownership: { status: 'owner', ownerPubkey: P[0] } }) }));
vi.mock('@/services/groups/useGroupMembers', () => ({
  useGroupMembers: () => ({ members: [{ pubkey: P[0], isAdmin: true, permissions: perms.now }, { pubkey: P[2], isAdmin: false, permissions: [] }], isLoading: false, error: null, unverifiable: false, refresh: vi.fn() }),
}));
const perms = vi.hoisted(() => ({ now: ['add-user', 'remove-user'] as string[] }));
vi.mock('@/services/profile/useAuthorProfiles', () => ({ useAuthorProfiles: () => new Map([[P[1], { name: 'Mia' }], [P[2], { name: 'Leo' }]]) }));
vi.mock('@/services/social/strangerMedia', () => ({ useLoadsMediaOf: () => false }));
vi.mock('@/services/cloistr/useMirrorSign', () => ({ useMirrorSign: () => ({ sign: async () => {}, mirrorMap: new Map() }) }));
vi.mock('@/stores/authStore', () => ({ useAuthStore: () => ({ pubkey: P[0] }) }));
vi.mock('./SharePrivateThread', () => ({ SharePrivateThread: () => null }));
vi.mock('@/services/nostr', () => ({ useNdk: () => ({ fetchFromOwnRelays, isConnected: true }), profilePath: (p: string) => `/p/${p}`, decodeIdentifier: () => null, encodeProfile: (p: string) => `npub${p}`, abbreviate: (x: string) => x.slice(0, 8) }));
const fetchFromOwnRelays = vi.fn(async () => new Set(w.events));

const { GroupMembers } = await import('./GroupMembers');
const { GroupBrowser } = await import('./GroupBrowser');
const { GroupList } = await import('./GroupList');
const wish = (pubkey: string, wants: 'in' | 'out') => ({ id: pubkey, pubkey, groupId: ID, wants, createdAt: 1 });
const project = { group: { identifier: ID, name: 'Garden', pubkey: P[0], isPublic: true }, isMember: true, isAdmin: false };

beforeEach(() => {
  vi.clearAllMocks();
  Object.assign(w, { groups: [], left: [], mine: new Map(), events: [{ id: 'e', kind: 39000, pubkey: `${'a'.repeat(16)}${'0'.repeat(48)}`, content: '', created_at: 1, tags: [['d', ID], ['name', 'Garden'], ['public']] }] });
  perms.now = ['add-user', 'remove-user'];
});

describe('the owner’s Members tab', () => {
  const { settle } = desk;
  const show = () => {
    desk.projects.set(ID, { name: 'Garden', joining: [wish(P[1], 'in')], leaving: [wish(P[2], 'out')] });
    render(<MemoryRouter><GroupMembers groupId={ID} /></MemoryRouter>);
  };

  it('adds who wants in, and takes off who left; each is then decided', async () => {
    show();
    fireEvent.click(screen.getByRole('button', { name: 'Add Mia' }));
    await waitFor(() => expect(settle).toHaveBeenCalledWith(ID, P[1]));
    expect(w.addMember).toHaveBeenCalledWith(P[1]);
    fireEvent.click(screen.getByRole('region', { name: 'Has left' }).querySelector('button')!);
    await waitFor(() => expect(settle).toHaveBeenCalledWith(ID, P[2]));
    expect(w.removeMember).toHaveBeenCalledWith(P[2]);
  });

  it('shows the key beside the name, which anyone can choose', () => {
    show();
    expect(screen.getByRole('region', { name: 'Wants to join' })).toHaveTextContent(/Mia npub2222, asked .*19(69|70)/);
  });

  it('keeps the request when adding did not work', async () => {
    w.addMember.mockResolvedValueOnce(false);
    show();
    fireEvent.click(screen.getByRole('button', { name: 'Add Mia' }));
    await waitFor(() => expect(w.addMember).toHaveBeenCalled());
    expect(settle).not.toHaveBeenCalled();
  });

  it('somebody added by hand has no request left open either', async () => {
    show();
    fireEvent.click(screen.getByRole('button', { name: '+ Add member' }));
    fireEvent.change(screen.getByPlaceholderText(/npub1/), { target: { value: P[1].toUpperCase() } });
    fireEvent.click(screen.getByRole('button', { name: 'Add' }));
    await waitFor(() => expect(settle).toHaveBeenCalledWith(ID, P[1]));
  });

  it('adds nobody whose request was dealt with on another device meanwhile, and says so', async () => {
    desk.stillOpen.mockResolvedValueOnce(false);
    show();
    fireEvent.click(screen.getByRole('button', { name: 'Add Mia' }));
    expect(await screen.findByText(/dealt with that request already, on another device/)).toBeInTheDocument();
    expect(w.addMember).not.toHaveBeenCalled();
  });

  it('can ignore a request without adding anyone', () => {
    show();
    fireEvent.click(screen.getByRole('button', { name: 'Ignore Mia' }));
    expect(settle).toHaveBeenCalledWith(ID, P[1]);
    expect(w.addMember).not.toHaveBeenCalled();
  });

  it('offers neither to someone who may do neither', () => {
    perms.now = [];
    show();
    expect(screen.queryByText(/Wants to join|Has left/)).toBeNull();
  });
});

describe('Browse groups', () => {
  const open = async (onOpenGroup = vi.fn()) => {
    render(<GroupBrowser onOpenGroup={onOpenGroup} />);
    await screen.findByText('Garden');
    return onOpenGroup;
  };

  it('says the request is sent and who decides, and stays there', async () => {
    const onOpen = await open();
    fireEvent.click(screen.getByRole('button', { name: 'Ask to join' }));
    expect(await screen.findByRole('status')).toHaveTextContent('Request sent. The owner has to add you.');
    expect(w.joinGroup).toHaveBeenCalledWith(ID);
    expect(onOpen).not.toHaveBeenCalled();
  });

  it('still says so on the next visit', async () => {
    w.mine = new Map([[ID, { wants: 'in' }]]);
    await open();
    expect(screen.getByRole('status')).toHaveTextContent('Request sent');
  });

  it('says so when it could not be sent, and lets one try again', async () => {
    w.joinGroup.mockRejectedValueOnce(new Error('No relay accepted it.'));
    await open();
    fireEvent.click(screen.getByRole('button', { name: 'Ask to join' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('No relay accepted it.');
    expect(screen.getByRole('button', { name: 'Ask to join' })).toBeEnabled();
  });

  it('opens a project one is in', async () => {
    w.groups = [project];
    const onOpen = await open();
    fireEvent.click(screen.getByRole('button', { name: 'Go to project' }));
    expect(onOpen).toHaveBeenCalledWith(ID);
  });
});

it('a project one left is named under the list, with the way back', async () => {
  w.left = [project];
  render(<GroupList onSelectGroup={vi.fn()} />);
  expect(screen.queryByText('Garden')).toBeNull();
  expect(screen.getByText(/One project you left still lists you/)).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Show' }));
  fireEvent.click(screen.getByRole('button', { name: 'Go back to Garden' }));
  await waitFor(() => expect(w.joinGroup).toHaveBeenCalledWith(ID));
});
