/**
 * @fileoverview A project's files and chat hold what its members put there.
 * Anyone can publish an event with its `h` tag; a stranger's used to be listed,
 * and its thumbnail fetched from any host as soon as the tab opened.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react';
import { config } from '@/config/environment';

const [ANNA, BEN, STRANGER] = ['a', 'b', 'e'].map((c) => c.repeat(64));
const ID = `boat-${ANNA.slice(0, 16)}-0a0b0c0d`;
type Sent = { id: string; pubkey: string; kind: number; content: string; created_at: number; tags: string[][] };
const world = vi.hoisted(() => ({ project: [] as unknown[], events: [] as unknown[], filters: [] as { authors?: string[] }[], opts: [] as unknown[] }));

const OWN = { own: true, relayUrls: [] };
const ndk = {
  isConnected: true,
  service: { getOwnRelaySet: () => OWN, getKnownRelaySet: () => OWN },
  subscribe: () => ({ stop: () => {} }),
  fetchFromOwnRelays: async () => new Set(world.project),
  publish: async () => {},
  createEvent: () => null,
};
vi.mock('@/services/nostr', async (original) => ({
  ...(await original<object>()),
  useNdk: () => ndk,
  // A relay that ignores the authors asked for.
  subscribeStream: (_: unknown, filters: { authors?: string[] }[], h: { onEvent: (e: unknown) => void; onEose?: () => void }, opts: unknown) => {
    world.filters.push(...filters);
    world.opts.push(opts);
    queueMicrotask(() => {
      world.events.forEach((e) => h.onEvent(e));
      h.onEose?.();
    });
    return { stop: () => {} };
  },
}));
vi.mock('@/services/cloistr/useFileUpload', () => ({ useFileUpload: () => ({ upload: async () => {}, isUploading: false }) }));
vi.mock('@/stores/authStore', () => ({ useAuthStore: () => ({ pubkey: BEN }) }));

const { GroupFiles } = await import('@/components/projects/GroupFiles');
const { useGroupChat } = await import('./useGroupChat');
const { GroupChat } = await import('@/components/projects/GroupChat');
const { useGroupMembers } = await import('./useGroupMembers');

let n = 0;
const event = (kind: number, pubkey: string, tags: string[][], content = ''): Sent => ({ id: `e${++n}`, kind, pubkey, content, created_at: 100 + n, tags });
const file = (by: string, name: string, url: string, thumb?: string, group = ID) =>
  event(1063, by, [['h', group], ['name', name], ['url', url], ['m', 'image/png'], ...(thumb ? [['thumb', thumb]] : [])]);
const OURS = `${config.blossomApiUrl.replace(/\/$/, '')}/`;

beforeEach(() => {
  Element.prototype.scrollIntoView = () => {};
  world.project = [
    event(39000, ANNA, [['d', ID], ['name', 'Boat']]),
    event(39001, ANNA, [['d', ID], ['p', ANNA, 'add-user']]),
    event(39002, ANNA, [['d', ID], ['p', ANNA], ['p', BEN]]),
    event(39002, STRANGER, [['d', ID], ['p', STRANGER]]),
  ];
  world.events = [];
  world.filters = [];
  world.opts = [];
});
afterEach(cleanup);

describe('files', () => {
  it("lists members' files and not a stranger's, and asks the project's relay for members only", async () => {
    world.events = [file(ANNA, 'plan.png', `${OURS}aa.png`), file(STRANGER, 'invoice.png', 'https://evil.example/x', 'https://evil.example/t.png')];
    render(<GroupFiles groupId={ID} />);
    expect(await screen.findByText('plan.png')).toBeTruthy();
    expect(screen.queryByText('invoice.png')).toBeNull();
    // The second question is for the one line about everyone else.
    expect(world.filters.map((f) => f.authors)).toEqual([[ANNA, BEN], undefined]);
    expect(world.opts).toEqual([{ relaySet: OWN }, { closeOnEose: false, relaySet: OWN }]);
  });

  it('draws a thumbnail only from our file server', async () => {
    world.events = [file(ANNA, 'ours.png', `${OURS}aa.png`, `${OURS}aa-small.png`), file(ANNA, 'theirs.png', `${OURS}bb.png`, 'https://track.example/t.png')];
    const { container } = render(<GroupFiles groupId={ID} />);
    await screen.findByText('theirs.png');
    expect([...container.querySelectorAll('img')].map((i) => i.src)).toEqual([`${OURS}aa-small.png`]);
  });

  it("a member's file on another host says which before there is a link to it", async () => {
    world.events = [file(BEN, 'elsewhere.png', 'https://host.example/f.png')];
    const { container } = render(<GroupFiles groupId={ID} />);
    fireEvent.click(await screen.findByRole('button', { name: /elsewhere\.png.*on host\.example/ }));
    expect(screen.getByText(/not on Cloistr/).textContent).toMatch(/host\.example/);
    expect(screen.getByRole('link', { name: 'Open on host.example' }).getAttribute('href')).toBe('https://host.example/f.png');
    fireEvent.click(screen.getByRole('button', { name: /elsewhere\.png/ }));
    expect(container.querySelectorAll('a')).toHaveLength(0);
  });

  it('leaves out an address that is not a web address, and a file of another project', async () => {
    world.events = [file(ANNA, 'script', 'javascript:alert(1)'), file(ANNA, 'other', `${OURS}cc.png`, undefined, 'other-project'), file(ANNA, 'good', `${OURS}dd.png`)];
    render(<GroupFiles groupId={ID} />);
    await screen.findByText('good');
    expect(screen.queryByText('script')).toBeNull();
    expect(screen.queryByText('other')).toBeNull();
  });

  it('shows nothing, and says so, when the members could not be told', async () => {
    world.project = [];
    world.events = [file(STRANGER, 'invoice.png', 'https://evil.example/x')];
    render(<GroupFiles groupId={ID} />);
    expect(await screen.findByText(/Could not tell who is in this project/)).toBeTruthy();
    expect(world.filters).toEqual([]);
  });
});

describe('chat', () => {
  const says = (by: string, text: string) => event(9, by, [['h', ID]], text);

  it("holds members' messages and not a stranger's", async () => {
    world.events = [says(ANNA, 'hello'), says(STRANGER, 'click here'), says(BEN, 'hi')];
    const { result } = renderHook(() => useGroupChat(ID));
    await waitFor(() => expect(result.current.messages.map((m) => m.content)).toEqual(['hello', 'hi']));
    expect(world.filters.map((f) => f.authors)).toContainEqual([ANNA, BEN]);
    expect(result.current.outsiders.map((m) => m.content)).toEqual(['click here']);
  });

  it('and leaves out someone removed since, once the members are read again', async () => {
    world.events = [says(ANNA, 'hello'), says(BEN, 'hi')];
    const { result } = renderHook(() => useGroupChat(ID));
    await waitFor(() => expect(result.current.messages).toHaveLength(2));
    world.project = [...world.project.slice(0, 2), event(39002, ANNA, [['d', ID], ['p', ANNA]])];
    act(() => result.current.refresh());
    await waitFor(() => expect(result.current.messages.map((m) => m.content)).toEqual(['hello']));
  });
});

describe('what is not from a member', () => {
  it('is one closed line; opened, each is marked, and it has no thumbnail', async () => {
    world.events = [file(ANNA, 'plan.png', `${OURS}aa.png`), file(STRANGER, 'invoice.png', `${OURS}x.png`, `${OURS}t.png`)];
    const { container } = render(<GroupFiles groupId={ID} />);
    expect((await screen.findByText(/1 file from people who are not members \(any more\)/)).textContent).toMatch(/Show/);
    expect(screen.queryByText('invoice.png')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Show' }));
    expect(screen.getByRole('link', { name: /invoice\.png.*not a member/ })).toBeTruthy();
    expect(screen.getByRole('link', { name: /plan\.png/ }).textContent).not.toMatch(/not a member/);
    expect(container.querySelectorAll('img')).toHaveLength(0);
    fireEvent.click(screen.getByRole('button', { name: 'Hide' }));
    expect(screen.queryByText('invoice.png')).toBeNull();
  });

  it('in the chat too, in its place in time', async () => {
    const at = (by: string, text: string) => event(9, by, [['h', ID]], text);
    world.events = [at(ANNA, 'first'), at(STRANGER, 'second'), at(BEN, 'third')];
    const { container } = render(<GroupChat groupId={ID} groupName="Boat" />);
    await screen.findByText('third');
    expect(screen.queryByText('second')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Show' }));
    expect(container.textContent).toMatch(/first.*not a member.*second.*third/);
    expect(screen.getAllByText('not a member')).toHaveLength(1);
  });
});

it('says so where the member list could be anybody’s', async () => {
  world.project = [event(39000, ANNA, [['d', 'old-project'], ['name', 'Old']]), event(39002, STRANGER, [['d', 'old-project'], ['p', STRANGER]])];
  render(<GroupFiles groupId="old-project" />);
  expect(await screen.findByText(/member list of this project cannot be verified/)).toBeTruthy();
});

it("another project does not start with the last one's members", async () => {
  const seen: string[] = [];
  const { result, rerender } = renderHook(({ id }) => {
    const r = useGroupMembers(id);
    seen.push(`${id}:${r.members.length}:${r.isLoading}`);
    return r;
  }, { initialProps: { id: ID } });
  await waitFor(() => expect(result.current.members).toHaveLength(2));
  seen.length = 0;
  world.project = [];
  rerender({ id: 'other-project' });
  expect(seen[0]).toBe('other-project:0:true');
  await waitFor(() => expect(result.current.isLoading).toBe(false));
  expect(seen.some((x) => x.startsWith('other-project:2'))).toBe(false);
});
