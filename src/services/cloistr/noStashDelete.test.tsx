/**
 * @fileoverview Nothing on Space's home page can delete a file. (The Files page is Stash itself.)
 *
 * Stash's delete route removes the bytes and leaves Stash listing a file nobody
 * can open. A comparison ("is this one in Stash?") cannot guard it: the list
 * may be loading, failed, cut at 500, or name the file unreadably (audit of
 * !299). So there is no delete, and this presses everything to prove it. The
 * real hooks and client run; only the network is replaced.
 */
import { it, expect, vi, beforeEach } from 'vitest';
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
vi.mock('@/services/cloistr', () => ({}));
vi.mock('@/components/activity/FileUploadModal', () => ({ FileUploadModal: () => null }));
vi.mock('@/components/contacts', () => ({ ImportContactsCard: () => null, RecoverContactsCard: () => null, ConflictResolutionPanel: () => null }));

const { RecentFilesWidget } = await import('@/components/activity/ActivityDashboard');
const { clearStoredSession } = await import('@/services/activity/fileSources');

const methods: string[] = [];
const asked: string[] = [];
beforeEach(() => {
  clearStoredSession();
  methods.length = 0;
  asked.length = 0;
  for (const yes of ['confirm', 'alert', 'open']) vi.stubGlobal(yes, () => true);
  vi.stubGlobal('navigator', { ...navigator, share: undefined, clipboard: { writeText: async () => {} } });
  vi.stubGlobal('fetch', async (u: string, o?: { method?: string }) => {
    methods.push(o?.method ?? 'GET');
    asked.push(u);
    return { ok: true, json: async () => [{ sha256: H }] };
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

it('no button on the home page deletes, and Space asks Stash for nothing itself', async () => {
  render(<MemoryRouter><RecentFilesWidget /></MemoryRouter>);
  const pressed = await pressEverything();
  expect(pressed).toContain('File actions');
  expect(pressed.join()).not.toMatch(/delete/i);
  expect(methods).toContain('GET');
  expect(methods).not.toContain('DELETE');
  expect(asked.filter((u) => !u.startsWith('https://files.example/list/'))).toEqual([]);
});

/** A sealed drive would look empty in a list Space made; only Stash can show one. */
it('no code in Space asks Stash for files or folders', () => {
  const src = join(__dirname, '../..');
  const found = (readdirSync(src, { recursive: true }) as string[])
    .filter((f) => /\.tsx?$/.test(f) && !/\.test\./.test(f))
    .filter((f) => /\/api\/(files|folders|shares|quota)\b/.test(readFileSync(join(src, f), 'utf8')));
  expect(found).toEqual([]);
});

it('no client in Space can send one: only documents, which are not files, have a delete', () => {
  const src = join(__dirname, '../..');
  const senders = (readdirSync(src, { recursive: true }) as string[])
    .filter((f) => /\.tsx?$/.test(f) && !/\.test\./.test(f))
    .filter((f) => /method:\s*['"`]DELETE/i.test(readFileSync(join(src, f), 'utf8')));
  expect(senders).toEqual(['services/cloistr/docs.ts']);
});
