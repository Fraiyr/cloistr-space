/**
 * @fileoverview Nothing on Space's home or Files page can delete a file.
 *
 * Stash's delete route removes the bytes and leaves Stash listing a file nobody
 * can open. A comparison ("is this one in Stash?") cannot guard it: the list
 * may be loading, failed, cut at 500, or name the file unreadably (audit of
 * !299). So there is no delete, and this presses everything to prove it. The
 * real hooks and client run; only the network is replaced.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { MemoryRouter } from 'react-router-dom';

const ME = 'ab'.repeat(32);
const H = 'd1'.repeat(32);
const signer = { getPublicKey: async () => ME, signEvent: async (e: object) => ({ ...e, id: 'id', sig: 'sig' }) };
const relay = {};
const subscribe = vi.fn();
const announced = {
  id: 'ev1', pubkey: ME, kind: 1063, created_at: 100,
  tags: [['url', `https://files.example/${H}`], ['m', 'text/plain'], ['x', H], ['name', 'both.txt']],
};
vi.mock('@/config/environment', () => ({ config: { blossomApiUrl: 'https://files.example', driveApiUrl: 'https://stash.example', tasksUrl: '' } }));
vi.mock('@/services/nostr', () => ({
  useNdk: () => ({ subscribe, isConnected: true }),
  useHeadlessAdapters: () => ({ signer, relay }),
  subscribeStream: (_s: unknown, _f: unknown, h: { onEvent?: (e: unknown) => void; onEose?: (s: unknown) => void }) => {
    queueMicrotask(() => {
      h.onEvent?.(announced);
      h.onEose?.({ eosesSeen: new Set(['r']) });
    });
    return { stop: () => {} };
  },
}));
vi.mock('@/stores/authStore', () => ({ useAuthStore: () => ({ pubkey: ME, isAuthenticated: true }) }));
vi.mock('@/components/auth/AuthProvider', () => ({ useAuth: () => ({ pubkey: ME, isAuthenticated: true, signer }) }));
vi.mock('@/services/activity', async () => ({
  useRecentFiles: (await import('@/services/activity/useRecentFiles')).useRecentFiles,
  useCalendar: () => ({ items: [] }),
  useMentions: () => ({ items: [] }),
}));
vi.mock('@/services/activity/useTaskCards', () => ({ useTaskCards: () => ({ items: [] }) }));
vi.mock('@/services/profile', () => ({ useAuthorProfiles: () => new Map() }));
vi.mock('@/services/cloistr', async () => ({
  getDrive: (await import('./drive')).getDrive,
  useDrive: (await import('./useDrive')).useDrive,
}));
vi.mock('@/components/activity/FileUploadModal', () => ({ FileUploadModal: () => null }));
vi.mock('@/components/contacts', () => ({ ImportContactsCard: () => null, RecoverContactsCard: () => null, ConflictResolutionPanel: () => null }));

const { RecentFilesWidget } = await import('@/components/activity/ActivityDashboard');
const { FileBrowser } = await import('@/components/integrations/FileBrowser');
const { clearStoredSession } = await import('@/services/activity/fileSources');

const base = { sha256: H, size: 3, created_at: 90, file_id: 'a' };
const files = (...f: object[]) => async () => ({ ok: true, json: async () => ({ files: f }) });
const states: [string, () => Promise<unknown>][] = [
  ['lists it', files({ ...base, name: 'both.txt' })],
  ['has it in the trash', files({ ...base, name: 'both.txt', deleted_at: 95 })],
  ['cannot be read for its name', files({ ...base, encrypted: true })],
  ['does not have it', files()],
  ['fails', async () => ({ ok: false, statusText: 'Bad Gateway' })],
  ['is still answering', () => new Promise(() => {})],
];

const methods: string[] = [];
let stash = states[0][1];
beforeEach(() => {
  clearStoredSession();
  methods.length = 0;
  for (const yes of ['confirm', 'alert', 'open']) vi.stubGlobal(yes, () => true);
  vi.stubGlobal('navigator', { ...navigator, share: undefined, clipboard: { writeText: async () => {} } });
  vi.stubGlobal('fetch', async (u: string, o?: { method?: string }) => {
    methods.push(o?.method ?? 'GET');
    if (u.includes('/list/')) return { ok: true, json: async () => [{ sha256: H }] };
    if (u.includes('/api/folders')) return { ok: true, status: 200, json: async () => ({ folders: [{ id: 'f1', name: 'Work', created_at: 1 }] }) };
    return u.includes('/api/files') ? stash() : { ok: false, statusText: 'no' };
  });
});
const settle = () => act(async () => void (await new Promise((r) => setTimeout(r, 40))));

/** Press everything, open the menus again, and press what they hold. */
async function pressEverything(): Promise<string[]> {
  await settle();
  const pressed: string[] = [];
  const name = (e: HTMLElement) => e.getAttribute('aria-label') || e.title || e.textContent || '';
  const buttons = () => screen.queryAllByRole('button');
  for (const label of [...new Set(buttons().map(name))]) {
    const press = async (l: string) => {
      const b = buttons().find((x) => name(x) === l);
      if (!b) return;
      pressed.push(l);
      fireEvent.click(b);
      await settle();
    };
    const before = buttons().map(name);
    await press(label);
    for (const inside of buttons().map(name).filter((n) => !before.includes(n))) {
      if (!buttons().some((b) => name(b) === inside)) await press(label);
      await press(inside);
    }
  }
  return pressed;
}

describe.each(states)('when Stash %s', (_state, answer) => {
  it.each([
    ['home page', () => <RecentFilesWidget />, 'File actions'],
    ['Files page', () => <FileBrowser />, 'Refresh'],
  ])('no button on the %s deletes', async (_page, page, expected) => {
    stash = answer;
    render(<MemoryRouter>{page()}</MemoryRouter>);
    const pressed = await pressEverything();
    expect(pressed).toContain(expected);
    expect(methods).toContain('GET');
    expect(methods).not.toContain('DELETE');
    expect(pressed.join()).not.toMatch(/delete/i);
  });
});

it('no client in Space can send one: only documents, which are not files, have a delete', () => {
  const src = join(__dirname, '../..');
  const senders = (readdirSync(src, { recursive: true }) as string[])
    .filter((f) => /\.tsx?$/.test(f) && !/\.test\./.test(f))
    .filter((f) => /method:\s*['"`]DELETE/i.test(readFileSync(join(src, f), 'utf8')));
  expect(senders).toEqual(['services/cloistr/docs.ts']);
});
