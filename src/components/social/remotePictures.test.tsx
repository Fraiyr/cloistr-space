/**
 * @fileoverview Faces and project pictures: from their own host only when the
 * reader follows whoever chose them; otherwise nothing leaves for that host.
 */
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { cleanup, render } from '@testing-library/react';
import { config } from '@/config/environment';
import { useContactsStore } from '@/stores/contactsStore';
import { useAuthStore } from '@/stores/authStore';

const mirror = vi.hoisted(() => ({ map: new Map<string, { state: string; url?: string }>(), asked: [] as string[] }));
vi.mock('@/services/cloistr/useMirrorSign', () => ({
  useMirrorSign: () => ({ sign: async (u: string[]) => void mirror.asked.push(...u), mirrorMap: mirror.map, isSigning: false }),
}));
const { Avatar } = await import('./Avatar');
const { OwnServerImage } = await import('@/components/common/OwnServerImage');

const [ME, FRIEND, STRANGER] = ['a', 'b', 'e'].map((c) => c.repeat(64));
const PIC = 'https://track.example/me.png';
const sources = (ui: React.ReactElement) => [...render(ui).container.querySelectorAll('img')].map((i) => i.src);
beforeEach(() => {
  mirror.map = new Map();
  useAuthStore.setState({ pubkey: ME });
  useContactsStore.setState({ contacts: new Map([[FRIEND, { pubkey: FRIEND, isFollowing: true }]]) as never });
});
afterEach(cleanup);

it('loads a followed person’s picture, and one’s own', () => {
  for (const who of [FRIEND, ME]) expect(sources(<Avatar pubkey={who} name="x" picture={PIC} className="" />)).toEqual([PIC]);
});

it('shows initials for anyone else, or Cloistr’s copy once there is one', () => {
  const { container } = render(<Avatar pubkey={STRANGER} name="robin" picture={PIC} className="" />);
  expect(container.querySelector('img')).toBeNull();
  expect(container.textContent).toBe('RO');
  mirror.map = new Map([[PIC, { state: 'ok', url: 'https://files.example/copy' }]]);
  expect(sources(<Avatar pubkey={STRANGER} name="robin" picture={PIC} className="" />)).toEqual(['https://files.example/copy']);
});

it('never loads an address inside the reader’s own network, whoever posted it', () => {
  expect(sources(<Avatar pubkey={FRIEND} name="x" picture="https://192.168.1.1/logout" className="" />)).toEqual([]);
  expect(sources(<Avatar pubkey={FRIEND} name="x" picture="http://img.example/a.png" className="" />)).toEqual([]);
});

it('takes a thumbnail only from Cloistr’s file server', () => {
  const ours = `${config.blossomApiUrl.replace(/\/$/, '')}/aa.png`;
  expect(sources(<OwnServerImage src={ours} alt="" className="" otherwise="icon" />)).toEqual([ours]);
  for (const src of [PIC, `${config.blossomApiUrl.replace(/\/$/, '')}.evil.example/a.png`, undefined]) {
    expect(sources(<OwnServerImage src={src} alt="" className="" otherwise="icon" />)).toEqual([]);
  }
});
