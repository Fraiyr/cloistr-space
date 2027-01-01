/**
 * @fileoverview Opening a thread by its address (specs/thread-address).
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useLocation, useNavigate } from 'react-router-dom';
import type { PublicThreadItem, StandaloneThread } from '@/services/threads';
import { privateThreadId, publicThreadId, threadPath } from '@/services/threads/threadAddress';

const ME = 'a'.repeat(64);
const OTHER = 'b'.repeat(64);
const TPK = 'c'.repeat(64);
const SECRET = 'd'.repeat(64);
const w = vi.hoisted(() => ({
  publicThreads: [] as unknown[], privateThreads: [] as unknown[], loading: false, restored: true, list: 'ready', keys: {} as Record<string, string>,
  found: { item: null as unknown, settled: true, members: 'none' }, asked: [] as (string | null)[],
}));

vi.mock('@/services/threads', async () => ({
  useAllThreads: () => ({ publicThreads: w.publicThreads, privateThreads: w.privateThreads, groups: [], allAdminPubkeys: [], sealedReader: { pendingHandoffs: [], isLoading: w.loading }, isLoading: w.loading, publicReplies: 'ready', error: null }),
  matchesSearch: () => true,
  useThreadKeyStore: () => ({ exportHex: (pk: string) => w.keys[pk] }),
  useBucketWriter: () => ({ sendMessage: vi.fn(), sendGateYes: vi.fn(), canPublish: true }),
  createPublicThread: vi.fn(), replyToPublicThread: vi.fn(), archivePublicThread: vi.fn(),
}));
vi.mock('@/services/threads/usePublicThread', () => ({ usePublicThread: (id: string | null) => { w.asked.push(id); return w.found; } }));
vi.mock('@/services/threads/useThreadReactions', () => ({ useThreadReactions: () => [] }));
vi.mock('@/services/threads/useThreadsList', () => ({ useThreadRows: () => ({ rows: [], status: w.list }) }));
vi.mock('@/services/threads/useThreadKeyStore', () => ({ useThreadKeysRestored: () => w.restored }));
vi.mock('@/services/threads/useCreatePrivateThread', () => ({ useCreatePrivateThread: () => ({ create: vi.fn(), canCreate: false }), useArchivePrivateThread: () => vi.fn() }));
vi.mock('@/services/threads/pendingKeyOffers', () => ({ usePendingKeyWraps: () => [], acceptKeyWrap: vi.fn(), dismissKeyWrap: vi.fn() }));
vi.mock('@/services/nostr', () => ({ useHeadlessAdapters: () => ({ signer: {}, relay: {} }) }));
vi.mock('@/components/auth/AuthProvider', () => ({ useAuth: () => ({ signer: {} }) }));
vi.mock('@/stores/authStore', () => ({ useAuthStore: () => ({ pubkey: ME }) }));

const { ThreadsView } = await import('./ThreadsView');
const { ACCESS_WAIT_MS } = await import('./UnlistedThread');

const pub = (title: string): PublicThreadItem => {
  const thread = { root: { id: 'e'.repeat(64), pubkey: OTHER, groupId: '', content: `body of ${title}`, createdAt: 5, subject: title }, replies: [], replyCount: 0, lastActivity: 5, status: 'open', hiddenLaterReplies: 0 };
  return { thread, full: thread, outsiders: new Set(), foldedReplies: 0, folded: false, groupId: null, rootKind: 11 } as unknown as PublicThreadItem;
};
const priv = (title: string): StandaloneThread => ({
  threadKey: `sealed:${TPK}`, title, sealed: true, projectId: null, lastActivity: 9, lastActivityApprox: false,
  messages: [{ id: 'm', pubkey: OTHER, createdAt: 9, threadKey: `sealed:${TPK}`, title, text: 'secret words', from: null, sealed: true, projectId: null, verified: true, rumorId: 'f'.repeat(64) }],
});
const publicPath = threadPath(publicThreadId({ id: 'e'.repeat(64), pubkey: OTHER }, 11));
const privatePath = threadPath(privateThreadId({ sec: SECRET }));

function Where() {
  const nav = useNavigate();
  return <><output data-testid="at">{useLocation().pathname + useLocation().hash}</output><button onClick={() => nav(-1)}>browser back</button></>;
}
function openAt(path: string) {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <Where />
      <Routes>
        <Route path="/threads" element={<ThreadsView />} />
        <Route path="/threads/:id" element={<ThreadsView />} />
      </Routes>
    </MemoryRouter>,
  );
}
const at = () => screen.getByTestId('at').textContent;

beforeEach(() => {
  Object.assign(w, { publicThreads: [], privateThreads: [], loading: false, restored: true, list: 'ready', keys: {}, found: { item: null, settled: true, members: 'none' }, asked: [] });
});
afterEach(() => vi.useRealTimers());

describe('a thread’s own address', () => {
  it('appears when a thread is opened, and Back returns to the list', () => {
    w.publicThreads = [pub('Hello')];
    w.privateThreads = [priv('Plans')];
    w.keys = { [TPK]: SECRET };
    openAt('/threads');
    fireEvent.click(screen.getByText('Hello'));
    expect(at()).toBe(publicPath);
    fireEvent.click(screen.getByText('browser back'));
    fireEvent.click(screen.getByText('Plans'));
    expect(at()).toBe(privatePath);
    fireEvent.click(screen.getByText('← Back'));
    expect(at()).toBe('/threads');
  });

  it('opens a private thread for a member', () => {
    w.privateThreads = [priv('Plans')];
    w.keys = { [TPK]: SECRET };
    openAt(privatePath);
    expect(screen.getByRole('heading', { name: 'Plans' })).toBeInTheDocument();
    expect(screen.getByText('secret words')).toBeInTheDocument();
  });

  it('keeps a private thread’s id out of the path, which a web server logs; there it opens nothing', () => {
    expect(privatePath).toMatch(/^\/threads#[0-9a-f]{32}$/);
    w.privateThreads = [priv('Plans')];
    w.keys = { [TPK]: SECRET };
    openAt(privatePath.replace('#', '/'));
    expect(screen.queryByText('secret words')).toBeNull();
  });

  it('opens a public thread that is not in the viewer’s list', () => {
    w.found = { item: pub('Elsewhere'), settled: true, members: 'none' };
    openAt(publicPath);
    expect(screen.getByRole('heading', { name: 'Elsewhere' })).toBeInTheDocument();
    expect(w.asked).toContain('e'.repeat(64));
  });

  it.each([['none', null], ['known', null], ['asking', /Checking who is a member/], ['unknown', /cannot tell who is a member/], ['unverifiable', /cannot be verified/]])(
    'when the project’s members are %s, says what that means for the marks',
    (members, says) => {
      w.found = { item: pub('Elsewhere'), settled: true, members };
      openAt(publicPath);
      expect(screen.getByRole('heading', { name: 'Elsewhere' })).toBeInTheDocument();
      if (says) expect(screen.getByText(says)).toBeInTheDocument();
      else expect(screen.queryByText(/member/)).toBeNull();
    },
  );

  it('shows one plain page without access, the same as for an address that never existed, and asks no relay', () => {
    const { container, unmount } = openAt(privatePath);
    const withoutAccess = container.innerHTML.replace(privatePath, '');
    expect(screen.getByRole('heading', { name: "This thread can't be opened" })).toBeInTheDocument();
    expect(w.asked.every((x) => x === null)).toBe(true);
    unmount();
    const never = openAt(`/threads#${'0'.repeat(32)}`);
    expect(never.container.innerHTML.replace(`/threads#${'0'.repeat(32)}`, '')).toBe(withoutAccess);
  });

  it.each([['keys are being restored', { restored: false }], ['the list is loading', { list: 'loading' }], ['messages are loading', { loading: true }]])(
    'does not claim no access while %s, and does not wait for ever',
    (_why, state) => {
      vi.useFakeTimers();
      Object.assign(w, state);
      openAt(privatePath);
      expect(screen.getByText('Opening thread…')).toBeInTheDocument();
      act(() => void vi.advanceTimersByTime(ACCESS_WAIT_MS));
      expect(screen.getByRole('heading', { name: "This thread can't be opened" })).toBeInTheDocument();
    },
  );

  it('copies the full address, and shows it when copying is refused', async () => {
    const writeText = vi.fn().mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error('denied'));
    vi.stubGlobal('navigator', { ...navigator, clipboard: { writeText } });
    w.privateThreads = [priv('Plans')];
    w.keys = { [TPK]: SECRET };
    openAt(privatePath);
    fireEvent.click(screen.getByRole('button', { name: 'Copy link' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Link copied' })).toBeInTheDocument());
    expect(writeText).toHaveBeenCalledWith(`${window.location.origin}${privatePath}`);
    fireEvent.click(screen.getByRole('button', { name: 'Link copied' }));
    await waitFor(() => expect(screen.getByText(`${window.location.origin}${privatePath}`)).toBeInTheDocument());
    vi.unstubAllGlobals();
  });
});
