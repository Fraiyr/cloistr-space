/**
 * @fileoverview The one thread list and its two detail screens (threads.md 6).
 *
 * Also the new home of what the Sealed tab guaranteed: key offers asked about
 * before being taken, sealed senders shown as unverified keys, and a failed
 * send that keeps the text and says why.
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import type { PublicThreadItem, StandaloneThread } from '@/services/threads';
import type { Reaction } from '@/services/threads/replyRanking';
import { useContactsStore } from '@/stores/contactsStore';
import type { Contact } from '@/types/contacts';
import { shortNpub } from './sealedParts';
import { finalizeEvent, getPublicKey } from 'nostr-tools';
import { hexToBytes } from 'nostr-tools/utils';
import { ThreadKeyStore } from '@/services/threads/threadKeyStore';
import { tryUnwrapMessage } from '@/services/threads/giftWrap';
import { acceptWrapped, type StandaloneMessage } from '@/services/threads/standaloneThreads';
import gateFx from '@/services/threads/__fixtures__/kitGateRequest.json';

// ---------------------------------------------------------------------------
// Mocks
// ---------------------------------------------------------------------------

const ME = 'a'.repeat(64);
const OTHER = 'b'.repeat(64);
const THREAD_PK = 'c'.repeat(64);

let publicFixtures: PublicThreadItem[] = [];
let privateFixtures: StandaloneThread[] = [];
let groupFixtures: { id: string; name: string; isAdmin?: boolean }[] = [];
let reader = makeReader();

const createPublicThread = vi.fn();
const replyToPublicThread = vi.fn();
const archivePublicThread = vi.fn();
const sendMessage = vi.fn();
const sendGateYes = vi.fn();
const authState = vi.hoisted(() => ({ signer: null as unknown, pubkey: 'a'.repeat(64) }));
const fakeSigner = { getPublicKey: async () => ME };
const fakeRelay = {};

function makeReader(over: Record<string, unknown> = {}) {
  return {
    messages: [],
    handoffs: [],
    pendingHandoffs: [] as { wrapId: string; granterPubkey: string }[],
    acceptHandoff: vi.fn(),
    dismissHandoff: vi.fn(),
    isLoading: false,
    error: null,
    refresh: vi.fn(),
    debug: {},
    ...over,
  };
}

vi.mock('@/services/threads', async () => {
  const list = await vi.importActual<typeof import('@/services/threads/publicThreadList')>(
    '@/services/threads/publicThreadList',
  );
  return {
    useAllThreads: () => ({
      publicThreads: publicFixtures,
      privateThreads: privateFixtures,
      groups: groupFixtures,
      allAdminPubkeys: [],
      sealedReader: reader,
      isLoading: false,
      publicReplies,
      error: null,
    }),
    matchesSearch: list.matchesSearch,
    createPublicThread: (...a: unknown[]) => createPublicThread(...a),
    replyToPublicThread: (...a: unknown[]) => replyToPublicThread(...a),
    archivePublicThread: (...a: unknown[]) => archivePublicThread(...a),
    useThreadKeyStore: () => ({ exportHex: (pk: string) => (pk === THREAD_PK ? 'd'.repeat(64) : undefined) }),
    useBucketWriter: () => ({ sendMessage, sendGateYes, canPublish: true }),
  };
});

vi.mock('@/services/nostr', () => ({
  useHeadlessAdapters: () => ({ signer: fakeSigner, relay: fakeRelay }),
}));

const createPrivate = vi.fn();
const archivePrivate = vi.fn();
let canCreate = true;
vi.mock('@/services/threads/useCreatePrivateThread', () => ({
  useCreatePrivateThread: () => ({ create: createPrivate, canCreate }),
  useArchivePrivateThread: () => archivePrivate,
}));
vi.mock('@/services/groups/useGroupMembers', () => ({
  useGroupMembers: () => ({ members: [{ pubkey: ME }, { pubkey: OTHER }], isLoading: false, error: null }),
}));
vi.mock('@/services/profile/useAuthorProfiles', () => ({
  useAuthorProfiles: () => new Map([[OTHER, { displayName: 'Robin' }]]),
}));
vi.mock('@/services/threads/usePublicThread', () => ({ usePublicThread: () => ({ item: null, settled: true }) }));
let publicReactions: Reaction[] = [];
let publicReplies = 'ready';
vi.mock('@/services/threads/useThreadReactions', () => ({ useThreadReactions: () => publicReactions }));

vi.mock('@/services/threads/pendingKeyOffers', () => ({
  usePendingKeyWraps: () => pendingKeyWraps,
  acceptKeyWrap: vi.fn(() => true),
  dismissKeyWrap: vi.fn(),
}));
let pendingKeyWraps: { eventId: string; senderPubkey: string }[] = [];

vi.mock('@/components/auth/AuthProvider', () => ({
  useAuth: () => ({ signer: authState.signer }),
}));

vi.mock('@/stores/authStore', () => ({
  useAuthStore: () => ({ pubkey: authState.pubkey }),
}));

const { ThreadsView } = await import('./ThreadsView');

function Page({ groupId }: { groupId?: string }) {
  return (
    <MemoryRouter initialEntries={['/threads']}>
      <Routes>
        <Route path="/threads" element={<ThreadsView groupId={groupId} />} />
        <Route path="/threads/:id" element={<ThreadsView groupId={groupId} />} />
      </Routes>
    </MemoryRouter>
  );
}

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

function pub(opts: {
  id: string;
  title: string;
  at: number;
  author?: string;
  groupId?: string | null;
  archived?: boolean;
  hidden?: number;
  replies?: { id: string; content: string; at: number }[];
}): PublicThreadItem {
  const groupId = opts.groupId ?? null;
  const author = opts.author ?? OTHER;
  const replies = (opts.replies ?? []).map((r) => ({
    id: r.id,
    pubkey: OTHER,
    groupId: groupId ?? '',
    content: r.content,
    createdAt: r.at,
    rootId: opts.id,
    parentId: opts.id,
    replies: [],
    depth: 1,
  }));
  const thread = {
      root: { id: opts.id, pubkey: author, groupId: groupId ?? '', content: `body of ${opts.title}`, createdAt: opts.at, subject: opts.title },
      replies,
      replyCount: replies.length,
      lastActivity: opts.at,
      status: opts.archived ? 'archived' : 'open',
      hiddenLaterReplies: opts.hidden ?? 0,
  } as PublicThreadItem['thread'];
  return { thread, full: thread, outsiders: new Set(), foldedReplies: 0, folded: false, groupId, rootKind: 11 };
}

function priv(opts: { title: string; at: number; text?: string; approx?: boolean; projectId?: string | null }): StandaloneThread {
  const msg = {
    id: `m-${opts.title}`,
    pubkey: OTHER,
    createdAt: opts.at,
    approxTime: opts.approx,
    threadKey: `sealed:${THREAD_PK}`,
    title: opts.title,
    text: opts.text ?? 'sealed hello',
    from: 'cloistr-orchestrator',
    sealed: true,
    projectId: opts.projectId ?? null,
  };
  return {
    threadKey: `sealed:${THREAD_PK}`,
    title: opts.title,
    sealed: true,
    projectId: opts.projectId ?? null,
    messages: [msg],
    lastActivity: opts.at,
    lastActivityApprox: opts.approx === true,
  };
}

const rowTitles = () =>
  within(screen.getByRole('list', { name: 'Threads' }))
    .getAllByRole('button')
    .map((b) => b.textContent ?? '');

beforeEach(() => {
  publicFixtures = [];
  privateFixtures = [];
  groupFixtures = [];
  pendingKeyWraps = [];
  reader = makeReader();
  createPublicThread.mockReset();
  replyToPublicThread.mockReset();
  archivePublicThread.mockReset();
  sendMessage.mockReset();
  publicReactions = [];
  createPrivate.mockReset();
  canCreate = true;
  publicReplies = 'ready';
  sendGateYes.mockReset();
  authState.signer = null;
  authState.pubkey = ME;
});

// ---------------------------------------------------------------------------
// The list
// ---------------------------------------------------------------------------

describe('ThreadsView list', () => {
  it('interleaves public and private threads by last activity, with a lock on private ones only', () => {
    publicFixtures = [pub({ id: 'p1', title: 'Oldest public', at: 100 }), pub({ id: 'p2', title: 'Newest public', at: 300 })];
    privateFixtures = [priv({ title: 'Middle private', at: 200 })];
    render(<Page />);

    const rows = rowTitles();
    expect(rows[0]).toContain('Newest public');
    expect(rows[1]).toContain('Middle private');
    expect(rows[2]).toContain('Oldest public');
    expect(screen.getAllByLabelText('Private thread')).toHaveLength(1);
    expect(rows[1]).toContain('🔒');
    expect(rows[0]).not.toContain('🔒');
  });

  it('names who started a public thread, and claims no author for a private one', () => {
    publicFixtures = [pub({ id: 'p1', title: 'Seeds', at: 300, author: ME })];
    privateFixtures = [priv({ title: 'Fleet', at: 200 })];
    render(<Page />);

    const rows = rowTitles();
    // The signer of the kind 11 root, in the short npub form ThreadDetail uses.
    expect(rows[0]).toContain(shortNpub(ME));
    // v1 sealed messages carry no seal, so any sender is a claim (threads.md 6):
    // the row must not present one as the thread's author.
    expect(rows[1]).not.toContain('npub1');
  });

  it('keeps archived threads out of the active list, under Archived, and in search', () => {
    publicFixtures = [pub({ id: 'p1', title: 'Live topic', at: 100 }), pub({ id: 'p2', title: 'Old decision', at: 200, archived: true })];
    render(<Page />);

    expect(rowTitles().join()).not.toContain('Old decision');
    fireEvent.click(screen.getByRole('button', { name: 'Archived (1)' }));
    expect(rowTitles()).toHaveLength(1);
    expect(rowTitles()[0]).toContain('Old decision');

    fireEvent.click(screen.getByRole('button', { name: 'Active' }));
    fireEvent.change(screen.getByLabelText('Search threads'), { target: { value: 'decision' } });
    expect(rowTitles()[0]).toContain('Old decision');
  });

  it('searches the text of private messages as well as public posts', () => {
    publicFixtures = [pub({ id: 'p1', title: 'Unrelated', at: 100 })];
    privateFixtures = [priv({ title: 'Fleet', at: 200, text: 'the relay migration is done' })];
    render(<Page />);

    fireEvent.change(screen.getByLabelText('Search threads'), { target: { value: 'migration' } });
    expect(rowTitles()).toHaveLength(1);
    expect(rowTitles()[0]).toContain('Fleet');
  });

  it('says which empty it is when a search finds nothing', () => {
    publicFixtures = [pub({ id: 'p1', title: 'Something', at: 100 })];
    render(<Page />);
    fireEvent.change(screen.getByLabelText('Search threads'), { target: { value: 'zzz' } });
    expect(screen.getByText('No threads match “zzz”.')).toBeInTheDocument();
  });

  it('says there are no threads yet, rather than showing a blank panel', () => {
    render(<Page />);
    expect(screen.getByText('No threads yet. Start one in a project, or on its own.')).toBeInTheDocument();
  });

  it('does not say "no threads yet" when it could not look for private threads', () => {
    reader = makeReader({ handoffLookupUnavailable: true });
    render(<Page />);
    expect(screen.queryByText('No threads yet. Start one in a project, or on its own.')).not.toBeInTheDocument();
    expect(screen.getByRole('alert')).toHaveTextContent('could not look for private threads');
  });

  it('the project is a filter chip, and filters both kinds of thread', () => {
    groupFixtures = [{ id: 'g1', name: 'Garden' }];
    publicFixtures = [pub({ id: 'p1', title: 'In the garden', at: 100, groupId: 'g1' })];
    privateFixtures = [priv({ title: 'Fleet', at: 200 })];
    render(<Page />);

    fireEvent.click(screen.getByRole('button', { name: 'Garden' }));
    expect(rowTitles()).toHaveLength(1);
    expect(rowTitles()[0]).toContain('In the garden');
    fireEvent.click(screen.getByRole('button', { name: 'No project' }));
    expect(rowTitles()[0]).toContain('Fleet');
  });

  it("as a project's tab, shows only that project's threads and no project chips", () => {
    groupFixtures = [{ id: 'g1', name: 'Garden' }, { id: 'g2', name: 'Kitchen' }];
    publicFixtures = [
      pub({ id: 'p1', title: 'In the garden', at: 100, groupId: 'g1' }),
      pub({ id: 'p2', title: 'In the kitchen', at: 200, groupId: 'g2' }),
    ];
    render(<Page groupId="g1" />);

    expect(rowTitles()).toHaveLength(1);
    expect(rowTitles()[0]).toContain('In the garden');
    expect(screen.queryByRole('group', { name: 'Filter by project' })).not.toBeInTheDocument();
  });
});

// ---------------------------------------------------------------------------
// New thread
// ---------------------------------------------------------------------------

describe('ThreadsView new thread', () => {
  it('will not post until a project (or no project) is chosen, then says it is public', async () => {
    groupFixtures = [{ id: 'g1', name: 'Garden' }, { id: 'g2', name: 'Kitchen' }];
    createPublicThread.mockResolvedValue({ accepted: 1 });
    render(<Page />);

    fireEvent.click(screen.getByRole('button', { name: 'New thread' }));
    fireEvent.change(screen.getByLabelText('Title'), { target: { value: 'Seeds' } });
    expect(screen.getByRole('button', { name: 'Post thread' })).toBeDisabled();

    fireEvent.change(screen.getByRole('combobox'), { target: { value: '__none__' } });
    expect(screen.getByText(/Public: anyone who has its link can read it\. It is not listed for others/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Post thread' }));

    await waitFor(() => expect(createPublicThread).toHaveBeenCalledTimes(1));
    expect(createPublicThread.mock.calls[0][2]).toEqual({ title: 'Seeds', body: '', groupId: undefined });
  });

  it("in a project's tab, posts into that project without asking", async () => {
    groupFixtures = [{ id: 'g1', name: 'Garden' }, { id: 'g2', name: 'Kitchen' }];
    createPublicThread.mockResolvedValue({ accepted: 1 });
    render(<Page groupId="g1" />);

    fireEvent.click(screen.getByRole('button', { name: 'New thread' }));
    expect(screen.queryByRole('combobox')).not.toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('Title'), { target: { value: 'Seeds' } });
    fireEvent.click(screen.getByRole('button', { name: 'Post thread' }));

    await waitFor(() => expect(createPublicThread).toHaveBeenCalledTimes(1));
    expect(createPublicThread.mock.calls[0][2]).toMatchObject({ groupId: 'g1' });
  });
});

// ---------------------------------------------------------------------------
// Public thread detail
// ---------------------------------------------------------------------------

describe('ThreadsView public thread', () => {
  it('replies with the root kind and project, and keeps the text when the relay refuses', async () => {
    publicFixtures = [pub({ id: 'p1', title: 'Topic', at: 100, groupId: 'g1' })];
    replyToPublicThread.mockRejectedValue(new Error('No relay accepted the event'));
    render(<Page />);

    fireEvent.click(screen.getByText('Topic'));
    fireEvent.change(screen.getByLabelText('Reply…'), { target: { value: 'my answer' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));

    expect(await screen.findByText('No relay accepted the event')).toBeInTheDocument();
    expect(screen.getByLabelText('Reply…')).toHaveValue('my answer');
    expect(replyToPublicThread.mock.calls[0][2]).toMatchObject({
      rootId: 'p1',
      rootKind: 11,
      parentId: 'p1',
      groupId: 'g1',
    });
  });

  it('offers archive to the owner only after saying it is read-only, searchable and permanent', async () => {
    publicFixtures = [pub({ id: 'p1', title: 'Mine', at: 100, author: ME })];
    archivePublicThread.mockResolvedValue({ accepted: 1 });
    render(<Page />);

    fireEvent.click(screen.getByText('Mine'));
    fireEvent.click(screen.getByRole('button', { name: 'Archive thread' }));
    const dialog = screen.getByRole('alertdialog');
    expect(dialog).toHaveTextContent('read-only');
    expect(dialog).toHaveTextContent('searchable');
    expect(dialog).toHaveTextContent('cannot be deleted');
    expect(archivePublicThread).not.toHaveBeenCalled();

    fireEvent.click(within(dialog).getByRole('button', { name: 'Archive' }));
    await waitFor(() => expect(archivePublicThread).toHaveBeenCalledTimes(1));
    expect(archivePublicThread.mock.calls[0][2]).toMatchObject({ id: 'p1', pubkey: ME });
  });

  it('offers no archive on a thread someone else started', () => {
    publicFixtures = [pub({ id: 'p1', title: 'Theirs', at: 100 })];
    render(<Page />);
    fireEvent.click(screen.getByText('Theirs'));
    expect(screen.queryByRole('button', { name: 'Archive thread' })).not.toBeInTheDocument();
  });

  it('an archived thread is read-only and says how many later replies it hides', () => {
    publicFixtures = [
      pub({ id: 'p1', title: 'Closed', at: 100, archived: true, hidden: 2, replies: [{ id: 'r1', content: 'before the archive', at: 90 }] }),
    ];
    render(<Page />);
    fireEvent.click(screen.getByRole('button', { name: /Archived/ }));
    fireEvent.click(screen.getByText('Closed'));

    expect(screen.getByText('before the archive')).toBeInTheDocument();
    expect(screen.getByText(/2 later replies hidden/)).toBeInTheDocument();
    expect(screen.queryByLabelText('Reply…')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Reply' })).not.toBeInTheDocument();
  });
});

// ---------------------------------------------------------------------------
// Private thread detail: what the Sealed tab used to guarantee
// ---------------------------------------------------------------------------

describe('ThreadsView private thread', () => {
  it('shows the sender as an unverified key, never the name the message claims', () => {
    privateFixtures = [priv({ title: 'Fleet', at: 200, text: 'status green' })];
    render(<Page />);
    fireEvent.click(screen.getByText('Fleet'));

    expect(screen.getByText('status green')).toBeInTheDocument();
    expect(screen.getByText('unverified')).toBeInTheDocument();
    expect(screen.queryByText(/cloistr-orchestrator/)).not.toBeInTheDocument();
  });

  it('shows only the day for a message whose exact time is unknown', () => {
    privateFixtures = [priv({ title: 'Fleet', at: 1_700_000_000, approx: true })];
    render(<Page />);
    fireEvent.click(screen.getByText('Fleet'));

    const approx = screen.getAllByTitle('Exact time not recorded by the sender');
    expect(approx.length).toBeGreaterThan(0);
    expect(approx[0].textContent).toBe(`~${new Date(1_700_000_000 * 1000).toLocaleDateString()}`);
  });

  it('nests a reply under the message it answers', () => {
    const base = priv({ title: 'Fleet', at: 200 });
    const parent = { ...base.messages[0], id: 'w-parent', rumorId: 'a'.repeat(64), text: 'question', createdAt: 200 };
    const other = { ...base.messages[0], id: 'w-other', rumorId: 'c'.repeat(64), text: 'unrelated', createdAt: 250 };
    const child = { ...base.messages[0], id: 'w-child', rumorId: 'b'.repeat(64), parentId: 'a'.repeat(64), text: 'answer', createdAt: 300 };
    privateFixtures = [{ ...base, messages: [parent, other, child] }];
    render(<Page />);
    fireEvent.click(screen.getByText('Fleet'));

    const indent = (text: string) => (screen.getByText(text).closest('[style]') as HTMLElement | null)?.style.marginLeft;
    expect(indent('question')).toBe('0px');
    expect(indent('answer')).toBe('16px');
    expect(indent('unrelated')).toBe('0px');
    // The answer is drawn right under its question, ahead of a later top-level message.
    const order = ['question', 'answer', 'unrelated'].map((t) => screen.getByText(t));
    expect(order[0].compareDocumentPosition(order[1]) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(order[1].compareDocumentPosition(order[2]) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('indents a deep reply by 64px at most, so it stays on a phone screen', () => {
    const base = priv({ title: 'Fleet', at: 200 });
    const id = (n: number) => String(n).repeat(64);
    const messages = Array.from({ length: 9 }, (_, n) => ({
      ...base.messages[0],
      id: `w-${n}`,
      rumorId: id(n),
      parentId: n > 0 ? id(n - 1) : undefined,
      text: `level ${n}`,
      createdAt: 200 + n,
    }));
    privateFixtures = [{ ...base, messages }];
    render(<Page />);
    fireEvent.click(screen.getByText('Fleet'));

    // Nested boxes: the distance from the edge is the SUM of the margins.
    const total = (text: string) => {
      let px = 0;
      for (let el: HTMLElement | null = screen.getByText(text); el; el = el.parentElement) {
        px += parseInt(el.style.marginLeft || '0', 10);
      }
      return px;
    };
    expect([0, 1, 2, 3, 4, 8].map((n) => total(`level ${n}`))).toEqual([0, 16, 32, 48, 64, 64]);
  });

  it("replies sealed to that thread's own key", async () => {
    authState.signer = fakeSigner;
    privateFixtures = [priv({ title: 'Fleet', at: 200 })];
    sendMessage.mockResolvedValue(undefined);
    render(<Page />);
    fireEvent.click(screen.getByText('Fleet'));

    fireEvent.change(screen.getByLabelText('Sealed reply…'), { target: { value: 'ack' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    await waitFor(() => expect(sendMessage).toHaveBeenCalledWith('ack', authState.signer, 'd'.repeat(64), null));
  });

  it('answers the exact private comment whose Reply was clicked, at depth 2', async () => {
    authState.signer = fakeSigner;
    const id = (c: string) => c.repeat(64);
    const base = priv({ title: 'Fleet', at: 200 });
    const msg = (n: number, over: Partial<StandaloneMessage>) => ({
      ...base.messages[0], id: `w-${n}`, text: `level ${n}`, createdAt: 200 + n, rumorKind: 14, verified: true, ...over,
    });
    privateFixtures = [{ ...base, messages: [
      msg(0, { rumorId: id('0'), pubkey: OTHER }),
      msg(1, { rumorId: id('1'), parentId: id('0'), rootId: id('0'), rootPubkey: OTHER, rootKind: 14 }),
      msg(2, { rumorId: id('2'), parentId: id('1'), rootId: id('0'), rootPubkey: OTHER, rootKind: 14, pubkey: OTHER }),
    ] }];
    sendMessage.mockResolvedValue(undefined);
    render(<Page />);
    fireEvent.click(screen.getByText('Fleet'));

    fireEvent.click(screen.getAllByRole('button', { name: 'Reply' })[2]);
    expect(screen.getByText(/Replying to/)).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('Sealed reply…'), { target: { value: 'deeper' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));

    await waitFor(() =>
      expect(sendMessage).toHaveBeenCalledWith('deeper', fakeSigner, 'd'.repeat(64), {
        parentId: id('2'), parentPubkey: OTHER, parentKind: 14, rootId: id('0'), rootPubkey: OTHER, rootKind: 14,
      }),
    );
    await waitFor(() => expect(screen.queryByText(/Replying to/)).toBeNull());
  });

  it('shows a proven sender without the unverified mark, and offers no Reply on an older message', () => {
    const base = priv({ title: 'Fleet', at: 200 });
    privateFixtures = [{ ...base, messages: [
      { ...base.messages[0], id: 'v2', text: 'proven', rumorId: 'e'.repeat(64), verified: true },
      { ...base.messages[0], id: 'v1', text: 'claimed', rumorId: undefined, verified: false },
    ] }];
    render(<Page />);
    fireEvent.click(screen.getByText('Fleet'));

    expect(screen.getAllByText('unverified')).toHaveLength(1);
    expect(screen.getAllByRole('button', { name: 'Reply' })).toHaveLength(1);
    expect(screen.getByText(/Older message/)).toBeInTheDocument();
  });

  it('shows the relay’s reason when a send fails, and keeps the text', async () => {
    authState.signer = fakeSigner;
    privateFixtures = [priv({ title: 'Fleet', at: 200 })];
    sendMessage.mockRejectedValue(new Error('rate-limited: slow down'));
    render(<Page />);
    fireEvent.click(screen.getByText('Fleet'));

    fireEvent.change(screen.getByLabelText('Sealed reply…'), { target: { value: 'ack' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    expect(await screen.findByText('rate-limited: slow down')).toBeInTheDocument();
    expect(screen.getByLabelText('Sealed reply…')).toHaveValue('ack');
  });
});

// ---------------------------------------------------------------------------
// Key offers
// ---------------------------------------------------------------------------

describe('ThreadsView key offers', () => {
  it('asks before taking a handed-off key, and says the sender cannot be verified', () => {
    reader = makeReader({ pendingHandoffs: [{ wrapId: 'w1', granterPubkey: OTHER }] });
    render(<Page />);

    const offer = screen.getByRole('alert');
    expect(offer).toHaveTextContent('Unverified invitation');
    expect(offer).toHaveTextContent('claimed, unverified');
    expect(offer).toHaveTextContent('Space cannot check it');
    expect(reader.acceptHandoff).not.toHaveBeenCalled();
    fireEvent.click(within(offer).getByRole('button', { name: 'Accept key' }));
    expect(reader.acceptHandoff).toHaveBeenCalledWith('w1');
  });

  it("shows a stranger's key-wrap as an offer from a sender Space does not trust", () => {
    pendingKeyWraps = [{ eventId: 'e1', senderPubkey: OTHER }];
    render(<Page />);
    expect(screen.getByRole('alert')).toHaveTextContent('not a sender Space knows to trust');
  });
});

// ---------------------------------------------------------------------------
// Kit gate requests: the operator answers yes from a private thread
// ---------------------------------------------------------------------------
//
// The request is the kit's own (kitGateRequest.json, built by the kit's code),
// unpacked by the real acceptWrapped. The yes is sent by sendGateYes, which has
// the user's own signer sign it; gateRequest.test.ts has the kit's gate judge it.

describe('ThreadsView gate requests', () => {
  const OPERATOR_SK = hexToBytes('66'.repeat(32));
  const OPERATOR_PK = getPublicKey(OPERATOR_SK);
  const FX_THREAD_SK = hexToBytes('11'.repeat(32));
  const YES_BUTTON = { name: /yes, let this change through/i };

  function fxStore() {
    const store = new ThreadKeyStore();
    store.set(gateFx.keys.threadPk, FX_THREAD_SK);
    return store;
  }
  const ctx = () => ({ keyStore: fxStore(), threadIds: new Map([[gateFx.keys.threadPk, 'Fleet']]) });

  // Shown as the thread the mocked key store holds, so the Yes can find its key.
  const asOurs = (m: StandaloneMessage): StandaloneMessage => ({ ...m, threadKey: `sealed:${THREAD_PK}`, title: 'Fleet' });

  function requestMessage(): StandaloneMessage {
    return asOurs(acceptWrapped(tryUnwrapMessage(gateFx.wrap, fxStore())!, ctx())!);
  }

  function messageSaying(plaintext: string, id: string): StandaloneMessage {
    const opened = { ...tryUnwrapMessage(gateFx.wrap, fxStore())!, wrapId: id, plaintext, createdAt: 2_000_000_000 };
    return asOurs(acceptWrapped(opened, ctx())!);
  }

  function signedYes(sk: Uint8Array) {
    return finalizeEvent({ kind: 1111, content: 'yes', tags: [['e', gateFx.request.id]], created_at: 2_000_000_000 }, sk);
  }

  function openThread(messages: StandaloneMessage[]) {
    privateFixtures = [{ ...priv({ title: 'Fleet', at: 200 }), messages }];
    render(<Page />);
    fireEvent.click(screen.getByText('Fleet'));
  }

  it("shows the request's own signed text and sends your signed yes, never composer text", async () => {
    authState.signer = { getPublicKey: async () => OPERATOR_PK };
    sendGateYes.mockResolvedValue(undefined);
    openThread([requestMessage()]);

    // Exactly the text the request's id covers, line breaks and all.
    expect(screen.getByText((_c, el) => el?.tagName === 'P' && el.textContent === gateFx.request.content)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', YES_BUTTON));

    await waitFor(() => expect(sendGateYes).toHaveBeenCalledWith(authState.signer, gateFx.request.id, 'd'.repeat(64)));
    expect(sendMessage).not.toHaveBeenCalled();
    expect(await screen.findByText(/signed yes sent/i)).toBeInTheDocument();
  });

  it('says why it cannot answer when there is no signer', () => {
    openThread([requestMessage()]);
    expect(screen.getByRole('button', YES_BUTTON)).toBeDisabled();
    expect(screen.getByText(/sign in with your own key/i)).toBeInTheDocument();
  });

  it('shows the error and keeps the button when the yes could not be sent', async () => {
    authState.signer = { getPublicKey: async () => OPERATOR_PK };
    sendGateYes.mockRejectedValue(new Error('Your signer returned a reply that does not verify.'));
    openThread([requestMessage()]);

    fireEvent.click(screen.getByRole('button', YES_BUTTON));
    expect(await screen.findByText(/does not verify/)).toBeInTheDocument();
    expect(screen.getByRole('button', YES_BUTTON)).toBeEnabled();
  });

  it('once your signed yes is in the thread, says so instead of asking again', () => {
    authState.signer = { getPublicKey: async () => OPERATOR_PK };
    authState.pubkey = OPERATOR_PK;
    openThread([requestMessage(), messageSaying(JSON.stringify(signedYes(OPERATOR_SK)), 'yes-wrap')]);

    expect(screen.queryByRole('button', YES_BUTTON)).toBeNull();
    expect(screen.getByText(/you sent a signed yes/i)).toBeInTheDocument();
    // The yes reads as what it is, not as raw event JSON.
    expect(screen.getByText(/^Signed yes to request/)).toBeInTheDocument();
    expect(screen.queryByText(/"sig"/)).toBeNull();
  });

  it('a yes you sent does not read as sent by the next account signed in', async () => {
    authState.signer = { getPublicKey: async () => OPERATOR_PK };
    authState.pubkey = OPERATOR_PK;
    sendGateYes.mockResolvedValue(undefined);
    privateFixtures = [{ ...priv({ title: 'Fleet', at: 200 }), messages: [requestMessage()] }];
    const { rerender } = render(<Page />);
    fireEvent.click(screen.getByText('Fleet'));
    fireEvent.click(screen.getByRole('button', YES_BUTTON));
    expect(await screen.findByText(/signed yes sent/i)).toBeInTheDocument();

    authState.pubkey = OTHER;
    rerender(<Page />);
    expect(screen.queryByText(/signed yes sent/i)).toBeNull();
    expect(screen.getByRole('button', YES_BUTTON)).toBeEnabled();
  });

  it("someone else's signed yes does not hide your button", () => {
    authState.signer = { getPublicKey: async () => OPERATOR_PK };
    authState.pubkey = OPERATOR_PK;
    openThread([requestMessage(), messageSaying(JSON.stringify(signedYes(hexToBytes('77'.repeat(32)))), 'other-yes')]);
    expect(screen.getByRole('button', YES_BUTTON)).toBeEnabled();
  });

  it('a "yes" nobody signed does not count as an answer', () => {
    authState.signer = { getPublicKey: async () => OPERATOR_PK };
    authState.pubkey = OPERATOR_PK;
    openThread([requestMessage(), messageSaying('yes', 'plain-yes')]);
    expect(screen.getByRole('button', YES_BUTTON)).toBeEnabled();
  });

  it('a request whose signed text was altered is not offered for a yes', () => {
    authState.signer = { getPublicKey: async () => OPERATOR_PK };
    const original = tryUnwrapMessage(gateFx.wrap, fxStore())!;
    const env = JSON.parse(original.plaintext);
    env.grant_request = { ...env.grant_request, content: 'something else entirely' };
    openThread([messageSaying(JSON.stringify(env), 'tampered')]);
    expect(screen.queryByRole('button', YES_BUTTON)).toBeNull();
    expect(screen.queryByText('something else entirely')).toBeNull();
  });
});

describe('collapsing, counting and sorting replies', () => {
  const id = (n: number) => String(n).repeat(64);
  const like = (targetId: string, pubkey: string, content = '+'): Reaction => ({ targetId, pubkey, content, createdAt: 1 });

  /** root > 1 > (2 > 4, 3): the same shape in both kinds of thread. */
  function openPublic() {
    const node = (n: number, depth: number, replies: unknown[] = []) => ({
      id: id(n), pubkey: OTHER, groupId: '', content: `level ${n}`, createdAt: n, rootId: id(9), parentId: id(9), depth, replies,
    });
    const item = pub({ id: id(9), title: 'Tree', at: 100 });
    item.thread.replies = [node(1, 1, [node(2, 2, [node(4, 3)]), node(3, 2)])] as never;
    publicFixtures = [item];
  }
  function openPrivate(reactions: Reaction[] = []) {
    const base = priv({ title: 'Tree', at: 200 });
    const m = (n: number, parent?: number) => ({
      ...base.messages[0], id: `w-${n}`, text: `level ${n}`, createdAt: n, rumorId: id(n), parentId: parent ? id(parent) : undefined, verified: true,
    });
    privateFixtures = [{ ...base, messages: [m(1), m(2, 1), m(3, 1), m(4, 2)], reactions }];
  }
  const shown = () => screen.getAllByText(/^level \d$/).map((e) => e.textContent);

  it.each([['public', openPublic], ['private', () => openPrivate()]] as const)(
    'hides a %s branch and says how many replies it holds, at any depth',
    (_kind, open) => {
      open();
      render(<Page />);
      fireEvent.click(screen.getByText('Tree'));

      fireEvent.click(screen.getByRole('button', { name: 'Hide 3 replies' }));
      expect(shown()).toEqual(['level 1']);

      fireEvent.click(screen.getByRole('button', { name: 'Show 3 replies' }));
      fireEvent.click(screen.getByRole('button', { name: 'Hide 1 reply' }));
      expect(shown()).toEqual(['level 1', 'level 2', 'level 3']);
      expect(screen.getByRole('button', { name: 'Show 1 reply' })).toHaveAttribute('aria-expanded', 'false');
    },
  );

  it('puts a reply people reacted to first, below the top level too, and shows no number for it', () => {
    openPrivate([like(id(3), 'e'.repeat(64)), like(id(3), 'f'.repeat(64))]);
    const other = { ...privateFixtures[0].messages[0], id: 'w-5', text: 'level 5', createdAt: 5, rumorId: id(5) };
    privateFixtures[0].messages.push(other);
    render(<Page />);
    fireEvent.click(screen.getByText('Tree'));
    expect(shown()).toEqual(['level 1', 'level 3', 'level 2', 'level 4', 'level 5']);
    expect(document.body.textContent).not.toMatch(/point|score|karma|like/i);

    fireEvent.click(screen.getByRole('button', { name: 'Oldest' }));
    expect(shown()).toEqual(['level 1', 'level 2', 'level 4', 'level 3', 'level 5']);
    fireEvent.click(screen.getByRole('button', { name: 'Newest' }));
    expect(shown()).toEqual(['level 5', 'level 1', 'level 3', 'level 2', 'level 4']);
  });

  it('gives no extra weight to someone the viewer unfollowed', () => {
    const [gone, fan] = ['e'.repeat(64), 'f'.repeat(64)];
    useContactsStore.setState({ contacts: new Map([[gone, { pubkey: gone, isFollowing: false } as Contact]]) });
    openPrivate([like(id(2), gone), like(id(3), fan), like(id(3), 'c'.repeat(64))]);
    render(<Page />);
    fireEvent.click(screen.getByText('Tree'));
    expect(shown()).toEqual(['level 1', 'level 3', 'level 2', 'level 4']);
    useContactsStore.setState({ contacts: new Map() });
  });

  it('says whether a public thread has no replies, is loading them, or could not get them', () => {
    publicFixtures = [pub({ id: id(9), title: 'Quiet', at: 100 })];
    const { rerender } = render(<Page />);
    fireEvent.click(screen.getByText('Quiet'));
    expect(screen.getByText('No replies yet.')).toBeInTheDocument();
    publicReplies = 'loading';
    rerender(<Page />);
    expect(screen.getByText('Loading replies…')).toBeInTheDocument();
    publicReplies = 'unreachable';
    rerender(<Page />);
    expect(screen.getByText("Could not load this thread's replies.")).toBeInTheDocument();
  });
});

describe('starting a private thread', () => {
  const compose = () => {
    render(<Page />);
    fireEvent.click(screen.getByRole('button', { name: 'New thread' }));
  };

  it('is the default in a project you run, says how long messages last, and needs a member', async () => {
    groupFixtures = [{ id: 'g1', name: 'Garden', isAdmin: true }];
    createPrivate.mockResolvedValue({ row: {}, notInvited: [] });
    compose();
    expect(screen.getByRole('radio', { name: /Private/ })).toBeChecked();
    expect(screen.getByText(/kept for about two days/)).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('Title'), { target: { value: 'Plans' } });
    fireEvent.change(screen.getByLabelText('Opening post'), { target: { value: 'Hello' } });
    expect(screen.getByRole('button', { name: 'Post thread' })).toBeDisabled();

    fireEvent.click(screen.getByRole('checkbox', { name: 'Robin' }));
    fireEvent.click(screen.getByRole('button', { name: 'Post thread' }));
    await waitFor(() => expect(createPrivate).toHaveBeenCalledWith({ title: 'Plans', body: 'Hello', members: [OTHER] }));
    expect(createPublicThread).not.toHaveBeenCalled();
    await waitFor(() => expect(screen.queryByLabelText('Title')).toBeNull());
  });

  it('says who could not be invited yet', async () => {
    groupFixtures = [{ id: 'g1', name: 'Garden', isAdmin: true }];
    createPrivate.mockResolvedValue({ row: {}, notInvited: [OTHER] });
    compose();
    fireEvent.change(screen.getByLabelText('Title'), { target: { value: 'Plans' } });
    fireEvent.click(screen.getByRole('checkbox', { name: 'Robin' }));
    fireEvent.click(screen.getByRole('button', { name: 'Post thread' }));
    expect(await screen.findByText(/1 of 1 invitations could not be sent yet/)).toBeInTheDocument();
  });

  it('explains why private is off, and still posts publicly', () => {
    groupFixtures = [{ id: 'g1', name: 'Garden', isAdmin: false }];
    compose();
    expect(screen.getByRole('radio', { name: /Private/ })).toBeDisabled();
    expect(screen.getByRole('radio', { name: 'Public' })).toBeChecked();
    expect(screen.getByText(/needs a project you run/)).toBeInTheDocument();
  });

  it('shows a signed invitation by its sender and title', () => {
    reader = makeReader({ pendingHandoffs: [{ wrapId: 'w', granterPubkey: OTHER, verified: true, name: 'Garden plans' }] });
    render(<Page />);
    expect(screen.getByRole('alert').textContent).toMatch(/invited you to a private thread: Garden plans/);
    fireEvent.click(screen.getByRole('button', { name: 'Join' }));
    expect(reader.acceptHandoff).toHaveBeenCalledWith('w');
  });

  it('opens a thread whose messages have expired, and still answers its opening message', async () => {
    authState.signer = fakeSigner;
    const root = { id: 'e'.repeat(64), pubkey: OTHER };
    privateFixtures = [{ ...priv({ title: 'Old', at: 5 }), messages: [], root }];
    sendMessage.mockResolvedValue(undefined);
    render(<Page />);
    fireEvent.click(screen.getByText('Old'));
    expect(screen.getByText(/Nothing from the last two days/)).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('Sealed reply…'), { target: { value: 'still here' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    await waitFor(() =>
      expect(sendMessage).toHaveBeenCalledWith('still here', fakeSigner, 'd'.repeat(64), expect.objectContaining({ parentId: root.id, rootId: root.id, rootKind: 11 })),
    );
  });
});

describe('archiving a private thread', () => {
  const root = { id: 'e'.repeat(64), pubkey: ME };

  it('is offered to the person who started it, and asks first', async () => {
    authState.signer = fakeSigner;
    archivePrivate.mockReset().mockResolvedValue(undefined);
    privateFixtures = [{ ...priv({ title: 'Mine', at: 200 }), root }];
    render(<Page />);
    fireEvent.click(screen.getByText('Mine'));
    fireEvent.click(screen.getByRole('button', { name: 'Archive thread' }));
    expect(archivePrivate).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Archive' }));
    await waitFor(() => expect(archivePrivate).toHaveBeenCalledWith(THREAD_PK));
  });

  it('is not offered to anyone else', () => {
    privateFixtures = [{ ...priv({ title: 'Theirs', at: 200 }), root: { ...root, pubkey: OTHER } }];
    render(<Page />);
    fireEvent.click(screen.getByText('Theirs'));
    expect(screen.queryByRole('button', { name: 'Archive thread' })).toBeNull();
  });

  it('moves the thread under Archived and makes it read-only', () => {
    privateFixtures = [{ ...priv({ title: 'Done', at: 200 }), root, status: 'archived', hiddenLater: 2 }];
    render(<Page />);
    expect(screen.queryByText('Done')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Archived (1)' }));
    fireEvent.click(screen.getByText('Done'));
    expect(screen.getByText('This thread is archived and read-only.')).toBeInTheDocument();
    expect(screen.getByText(/2 later replies hidden/)).toBeInTheDocument();
    expect(screen.queryByLabelText('Sealed reply…')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Reply' })).toBeNull();
  });
});

describe('what is not from a member of the project', () => {
  const PROJECT = `devs-${'d'.repeat(16)}-0a0b0c0d`;
  beforeEach(() => {
    groupFixtures = [{ id: PROJECT, name: 'Developers' }];
  });

  it('a thread is folded away behind a count; shown, it is marked', () => {
    publicFixtures = [
      pub({ id: 'm', title: 'Release plan', at: 1, groupId: PROJECT }),
      { ...pub({ id: 's', title: 'Free coins', at: 9, groupId: PROJECT }), folded: true, outsiders: new Set(['s']) },
    ];
    render(<Page groupId={PROJECT} />);
    expect(rowTitles()).toHaveLength(1);
    expect(screen.getByText(/1 thread from people who are not members \(any more\)/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Show' }));
    expect(rowTitles()[0]).toMatch(/Free coins.*not a member/);
    expect(rowTitles()[1]).not.toMatch(/not a member/);
    expect(screen.queryByText(/member list of this project cannot be verified/)).toBeNull();
  });

  it('so is a reply, inside the thread', () => {
    const full = pub({ id: 'm', title: 'Release plan', at: 1, groupId: PROJECT, replies: [{ id: 'r1', content: 'looks good', at: 2 }, { id: 'r2', content: 'click here', at: 3 }] });
    const thread = { ...full.thread, replies: full.thread.replies.slice(0, 1), replyCount: 1 };
    publicFixtures = [{ ...full, thread, foldedReplies: 1, outsiders: new Set(['r2']) }];
    render(<Page groupId={PROJECT} />);
    fireEvent.click(screen.getByRole('button', { name: /Release plan/ }));
    expect(screen.getByText('looks good')).toBeInTheDocument();
    expect(screen.queryByText('click here')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Show' }));
    expect(screen.getByText('click here')).toBeInTheDocument();
    expect(screen.getAllByText('not a member')).toHaveLength(1);
  });
});
