/**
 * @fileoverview The one place that watches who wants in or out: what the bell
 * counts, and that an ignored request stays ignored on every device while its
 * author learns nothing.
 */
import { act, render, screen } from '@testing-library/react';
import { finalizeEvent, generateSecretKey, getPublicKey, type Event } from 'nostr-tools';
import { beforeEach, expect, it, vi } from 'vitest';
import { useWishDesk } from '@/services/groups/useMembershipWishes';

const mySk = generateSecretKey();
const ME = getPublicKey(mySk);
const ID = `garden-${'a'.repeat(16)}-0a0b0c0d`;
const sk = generateSecretKey();
const MIA = getPublicKey(sk);
const ask = (kind: number, at: number, h = ID) => finalizeEvent({ kind, content: '', created_at: at, tags: [['h', h]] }, sk);

const w = vi.hoisted(() => ({
  sent: [] as unknown[], stored: [] as unknown[], answeredBy: 1, groups: [] as unknown[], filters: [] as unknown[][], reads: 0,
}));
vi.mock('@/services/nostr', () => ({
  useNdk: () => ({ subscribe: sub, isConnected: true, service: srv }),
  useHeadlessAdapters: () => ({ relay }),
  subscribeStream: (_s: unknown, filters: unknown[], h: { onEvent: (e: unknown) => void }) => {
    w.filters.push(filters);
    (w.sent as Event[]).forEach((e) => h.onEvent(e));
    return { stop: () => {} };
  },
}));
const sub = () => {};
const srv = { getOwnRelaySet: () => undefined };
const relay = {
  publish: async (e: Event) => { w.stored.push(e); return 1; },
  fetch: async () => [],
  read: async () => { w.reads++; return { events: w.stored as Event[], answeredBy: w.answeredBy }; },
};
const signer = {
  getPublicKey: async () => ME,
  signEvent: async (e: Parameters<typeof finalizeEvent>[0]) => finalizeEvent(e, mySk),
  nip44Encrypt: async (_p: string, t: string) => `sealed:${btoa(t)}`,
  nip44Decrypt: async (_p: string, t: string) => atob(t.slice(7)),
};
vi.mock('@/components/auth/AuthProvider', () => ({ useAuth: () => ({ signer }) }));
const who = vi.hoisted(() => ({ me: '' }));
vi.mock('@/stores/authStore', () => ({ useAuthStore: () => ({ pubkey: who.me }) }));
vi.mock('@/services/groups/useGroups', () => ({ useGroups: () => ({ groups: w.groups }) }));
const taken = vi.hoisted(() => [] as string[]);
vi.mock('@/services/groups/useGroupOwner', () => ({ useTakeOver: (id: string) => void taken.push(id) }));
const { MembershipWishesProvider, RETRY_MS } = await import('./MembershipWishesProvider');
// `Event` is a Nostr event in this file.
const Event_ = window.Event;

const project = (over = {}) => ({ group: { identifier: ID, name: 'Garden' }, isOwner: true, permissions: [], memberPubkeys: [ME], ...over });
const stillOpen: boolean[] = [];
function Desk() {
  const d = useWishDesk();
  const p = d.projects.get(ID);
  return (
    <>
      <p data-testid="desk">{`${d.unseen} unseen, in ${p?.joining.length ?? 0}, out ${p?.leaving.length ?? 0}`}</p>
      <button onClick={() => d.settle(ID, MIA)}>decide</button>
      <button onClick={d.markSeen}>seen</button>
      <p>{d.error}</p>
      <button onClick={() => void d.stillOpen(ID, MIA).then((x) => stillOpen.push(x))}>still open?</button>
    </>
  );
}
const open = async () => {
  const r = render(<MembershipWishesProvider><Desk /></MembershipWishesProvider>);
  await act(async () => void (await new Promise((x) => setTimeout(x, 20))));
  return r;
};
const desk = () => screen.getByTestId('desk').textContent;
const press = async (name: string) => act(async () => { screen.getByText(name).click(); await new Promise((x) => setTimeout(x, 20)); });

beforeEach(() => {
  localStorage.clear();
  who.me = ME;
  Object.assign(w, { sent: [ask(9021, 100)], stored: [], answeredBy: 1, groups: [project()], filters: [], reads: 0 });
});

it('the owner is told who wants in, until they have seen it; it stays to be decided', async () => {
  const { unmount } = await open();
  expect(desk()).toBe('1 unseen, in 1, out 0');
  await press('seen');
  expect(desk()).toBe('0 unseen, in 1, out 0');
  unmount();
  await open();
  expect(desk()).toBe('0 unseen, in 1, out 0');
});

it('and who left', async () => {
  w.sent = [ask(9022, 200), ask(9021, 100)];
  w.groups = [project({ memberPubkeys: [ME, MIA] })];
  await open();
  expect(desk()).toBe('1 unseen, in 0, out 1');
});

it('decided on one device is decided on the next, and the relay holds nothing that says whom', async () => {
  const { unmount } = await open();
  await press('decide');
  expect(desk()).toBe('0 unseen, in 0, out 0');
  const [kept] = w.stored as Event[];
  expect(kept.kind).toBe(30078);
  expect(JSON.stringify(kept)).not.toContain(MIA);
  expect(JSON.stringify(kept)).not.toContain((w.sent as Event[])[0].id);
  expect(JSON.stringify(kept.tags)).not.toMatch(/wish|ignor|decid|garden/i);
  unmount();
  localStorage.clear(); // another device
  await open();
  expect(desk()).toBe('0 unseen, in 0, out 0');
});

it('asking again after that is a new request', async () => {
  const { unmount } = await open();
  await press('decide');
  unmount();
  w.sent = [ask(9021, 100), ask(9021, 300)];
  await open();
  expect(desk()).toBe('1 unseen, in 1, out 0');
});

it('writes nothing over a record it could not read, and says what that means', async () => {
  w.answeredBy = 0;
  await open();
  await press('decide');
  expect(w.stored).toEqual([]);
  expect(desk()).toBe('0 unseen, in 0, out 0');
  expect(screen.getByText(/Decided on this device. Your others may show that request again/)).toBeInTheDocument();
});

it('keeps what a later version stored in the same record', async () => {
  w.stored = [finalizeEvent({ kind: 30078, created_at: 5, tags: [['d', 'cloistr-space-state']], content: `sealed:${btoa(JSON.stringify({ decidedWishes: ['old'], later: 1 }))}` }, mySk)];
  await open();
  await press('decide');
  const newest = (w.stored as Event[]).at(-1)!;
  expect(JSON.parse(atob(newest.content.slice(7)))).toEqual({ later: 1, decidedWishes: ['old', (w.sent as Event[])[0].id] });
});

it('reads the record only when there is a request, sparing an approval', async () => {
  w.sent = [];
  await open();
  expect(w.reads).toBe(0);
});

it.each([
  ['is a plain member', { isOwner: false }], ['has not read the member list yet', { memberPubkeys: undefined }],
  ['holds a project whose id names no owner', { group: { identifier: 'oldone', name: 'Old' } }],
])('asks about nothing for someone who %s', async (_who, over) => {
  w.groups = [project(over)];
  await open();
  expect(w.filters).toEqual([]);
  expect(desk()).toBe('0 unseen, in 0, out 0');
});

it('added on the phone and removed on the laptop, nobody stands there wanting to join again', async () => {
  // The phone adds her, which settles her request.
  const phone = await open();
  await press('decide');
  phone.unmount();
  // The laptop was open all along and never saw the request: she was a member.
  localStorage.clear();
  w.groups = [project({ memberPubkeys: [ME, MIA] })];
  const { rerender } = await open();
  expect(desk()).toBe('0 unseen, in 0, out 0');
  // It removes her. Never shown on the way, not even for a moment.
  w.groups = [project()];
  const shown: (string | null)[] = [];
  const watch = new MutationObserver(() => shown.push(desk()));
  watch.observe(document.body, { subtree: true, childList: true, characterData: true });
  rerender(<MembershipWishesProvider><Desk /></MembershipWishesProvider>);
  await act(async () => void (await new Promise((x) => setTimeout(x, 20))));
  watch.disconnect();
  expect([...shown, desk()].every((t) => t === '0 unseen, in 0, out 0')).toBe(true);
});

it('somebody asking many times takes one place in the record, not everybody else’s', async () => {
  w.sent = Array.from({ length: 40 }, (_, n) => ask(9021, 100 + n));
  await open();
  await press('decide');
  expect(desk()).toBe('0 unseen, in 0, out 0');
  const newest = (w.stored as Event[]).at(-1)!;
  expect(JSON.parse(atob(newest.content.slice(7))).decidedWishes).toEqual([(w.sent as Event[]).at(-1)!.id]);
});

it('a laptop that HAD shown the request does not show it again after the phone added and removed her', async () => {
  const { rerender } = await open();
  expect(desk()).toBe('1 unseen, in 1, out 0');
  const laptop = async (groups: unknown[]) => {
    w.groups = groups;
    const shown: (string | null)[] = [];
    const watch = new MutationObserver(() => shown.push(desk()));
    watch.observe(document.body, { subtree: true, childList: true, characterData: true });
    rerender(<MembershipWishesProvider><Desk /></MembershipWishesProvider>);
    await act(async () => void (await new Promise((x) => setTimeout(x, 30))));
    watch.disconnect();
    return [...shown, desk()];
  };
  // The phone adds her: its decision goes into the record, the list now has her.
  w.stored = [finalizeEvent({ kind: 30078, created_at: 5, tags: [['d', 'cloistr-space-state']], content: `sealed:${btoa(JSON.stringify({ decidedWishes: [(w.sent as Event[])[0].id] }))}` }, mySk)];
  expect((await laptop([project({ memberPubkeys: [ME, MIA] })])).at(-1)).toBe('0 unseen, in 0, out 0');
  // And removes her. She must not stand here with an Add button, not for a moment.
  expect((await laptop([project()])).every((t) => t === '0 unseen, in 0, out 0')).toBe(true);
});

it('nor when it slept through both', async () => {
  await open();
  expect(desk()).toBe('1 unseen, in 1, out 0');
  w.stored = [finalizeEvent({ kind: 30078, created_at: 5, tags: [['d', 'cloistr-space-state']], content: `sealed:${btoa(JSON.stringify({ decidedWishes: [(w.sent as Event[])[0].id] }))}` }, mySk)];
  const now = vi.spyOn(Date, 'now');
  const see = vi.spyOn(document, 'visibilityState', 'get');
  const turn = (state: DocumentVisibilityState, at: number) => {
    see.mockReturnValue(state);
    now.mockReturnValue(at);
    document.dispatchEvent(new Event_('visibilitychange'));
  };
  await act(async () => { turn('hidden', 1000); turn('visible', 1000 + 120_000); now.mockRestore(); await new Promise((x) => setTimeout(x, 30)); });
  see.mockRestore();
  expect(desk()).toBe('0 unseen, in 0, out 0');
});

it('a record that could not be read is asked for again, not taken for read', async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  try {
    w.answeredBy = 0;
    w.stored = [finalizeEvent({ kind: 30078, created_at: 5, tags: [['d', 'cloistr-space-state']], content: `sealed:${btoa(JSON.stringify({ decidedWishes: [(w.sent as Event[])[0].id] }))}` }, mySk)];
    render(<MembershipWishesProvider><Desk /></MembershipWishesProvider>);
    await act(async () => void (await vi.advanceTimersByTimeAsync(100)));
    expect(desk()).toBe('1 unseen, in 1, out 0'); // shown meanwhile: the owner can decide
    w.answeredBy = 1;
    await act(async () => void (await vi.advanceTimersByTimeAsync(RETRY_MS + 100)));
    expect(desk()).toBe('0 unseen, in 0, out 0');
  } finally {
    vi.useRealTimers();
  }
});

it('a page that missed both decisions in plain sight finds out before it acts', async () => {
  await open();
  expect(desk()).toBe('1 unseen, in 1, out 0');
  w.stored = [finalizeEvent({ kind: 30078, created_at: 5, tags: [['d', 'cloistr-space-state']], content: `sealed:${btoa(JSON.stringify({ decidedWishes: [(w.sent as Event[])[0].id] }))}` }, mySk)];
  await press('still open?');
  expect(stillOpen.splice(0)).toEqual([false]);
  expect(desk()).toBe('0 unseen, in 0, out 0');
});

it.each([
  ['no relay answers: ever more rarely', null, 5], ['the person said no in their signer: not again by itself', 'REMOTE_ERROR', 1], ['their signer does not answer in time: that is no no', 'TIMEOUT', 5],
] as const)('while %s', async (_what, says, asks) => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  const decrypt = vi.spyOn(signer, 'nip44Decrypt');
  try {
    w.stored = [finalizeEvent({ kind: 30078, created_at: 5, tags: [['d', 'cloistr-space-state']], content: 'sealed:e30=' }, mySk)];
    if (says) decrypt.mockRejectedValue(Object.assign(new Error('no'), { code: says }));
    else w.answeredBy = 0;
    render(<MembershipWishesProvider><Desk /></MembershipWishesProvider>);
    // Ten minutes: after 30 s, 1, 2 and 4 min; every 30 s it would have been twenty.
    for (let min = 0; min < 20; min++) await act(async () => void (await vi.advanceTimersByTimeAsync(30_000)));
    expect(w.reads).toBe(asks);
  } finally {
    decrypt.mockRestore();
    vi.useRealTimers();
  }
});

it('two decisions at once are both kept', async () => {
  const other = generateSecretKey();
  w.sent = [ask(9021, 100), finalizeEvent({ kind: 9021, content: '', created_at: 101, tags: [['h', ID]] }, other)];
  function Two() {
    const d = useWishDesk();
    return <button onClick={() => [MIA, getPublicKey(other)].forEach((p) => d.settle(ID, p))}>both</button>;
  }
  render(<MembershipWishesProvider><Two /></MembershipWishesProvider>);
  await act(async () => void (await new Promise((x) => setTimeout(x, 20))));
  await press('both');
  const newest = (w.stored as Event[]).reduce((a, b) => (b.created_at > a.created_at ? b : a));
  expect(JSON.parse(atob(newest.content.slice(7))).decidedWishes.sort()).toEqual((w.sent as Event[]).map((e) => e.id).sort());
});

it('asks about every project of someone who has many, ten to a question', async () => {
  const ids = Array.from({ length: 23 }, (_, n) => `p${n}-${'a'.repeat(16)}-0a0b0c0d`);
  w.groups = ids.map((identifier) => project({ group: { identifier, name: identifier } }));
  w.sent = [];
  await open();
  expect(w.filters.map((f) => f.length)).toEqual([10, 10, 3]);
  expect(w.filters.flat().flatMap((f) => (f as { '#h': string[] })['#h']).sort()).toEqual([...ids].sort());
});

it('shows the next account nothing of this one', async () => {
  const { rerender } = await open();
  expect(desk()).toBe('1 unseen, in 1, out 0');
  await press('decide');
  who.me = 'f'.repeat(64);
  rerender(<MembershipWishesProvider><Desk /></MembershipWishesProvider>);
  expect(localStorage.getItem(`cloistr:decided-wishes:${who.me}`)).toBeNull();
  who.me = ME;
  rerender(<MembershipWishesProvider><Desk /></MembershipWishesProvider>);
  await act(async () => void (await new Promise((x) => setTimeout(x, 20))));
  expect(desk()).toBe('0 unseen, in 0, out 0');
});

it('a project handed to someone is taken over when they open Space, on whatever page; one of somebody else’s is not', async () => {
  taken.length = 0;
  const other = `other-${'b'.repeat(16)}-0a0b0c0d`;
  w.groups = [project(), project({ isOwner: false, group: { identifier: other, name: 'Other' } })];
  await open();
  expect([...new Set(taken)]).toEqual([ID]);
});
