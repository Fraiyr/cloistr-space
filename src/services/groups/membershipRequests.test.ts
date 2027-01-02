import { finalizeEvent, generateSecretKey, getPublicKey } from 'nostr-tools';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { decidedShelf, newestWishes, openWishes, parseWish, seenShelf, type MembershipWish } from './membershipRequests';

const sk = generateSecretKey();
const G = 'devs-1';
const NOW = 1_800_000_000;
const ask = (kind: number, at = NOW, tags = [['h', G]]) => finalizeEvent({ kind, content: '', created_at: at, tags }, sk);
const wish = (pubkey: string, wants: 'in' | 'out', createdAt: number): MembershipWish => ({ id: `${pubkey}-${createdAt}`, pubkey, groupId: G, wants, createdAt });

describe('reading a wish', () => {
  it('takes a signed request to join or leave', () => {
    expect(parseWish(ask(9021), NOW)).toMatchObject({ pubkey: getPublicKey(sk), groupId: G, wants: 'in' });
    expect(parseWish(ask(9022), NOW)).toMatchObject({ wants: 'out' });
  });

  it('refuses one in somebody else’s name, of another kind, without a project, or dated far ahead', () => {
    expect(parseWish({ ...ask(9022), pubkey: 'a'.repeat(64) }, NOW)).toBeNull();
    expect(parseWish(ask(9), NOW)).toBeNull();
    expect(parseWish(ask(9021, NOW, []), NOW)).toBeNull();
    expect(parseWish(ask(9022, NOW + 3600), NOW)).toBeNull();
  });
});

describe('what is open for the owner', () => {
  const members = new Set(['owner', 'in', 'gone', 'back']);
  const all = [
    wish('new', 'in', 2), wish('in', 'in', 1), wish('gone', 'in', 1), wish('gone', 'out', 5), wish('back', 'out', 1), wish('back', 'in', 3),
    wish('changed-mind', 'in', 1), wish('changed-mind', 'out', 2), wish('owner', 'out', 9),
  ];

  it('is who wants in and is not in, and who left and still is; only the newest word counts', () => {
    const open = openWishes(all, members, new Set(), 'owner');
    expect(open.joining.map((w) => w.pubkey)).toEqual(['new']);
    expect(open.leaving.map((w) => w.pubkey)).toEqual(['gone']);
  });

  it('is not what was decided already, until that person asks again', () => {
    const handled = new Set(['new-2']);
    expect(openWishes(all, members, handled, 'owner').joining).toEqual([]);
    expect(openWishes([...all, wish('new', 'in', 7)], members, handled, 'owner').joining).toHaveLength(1);
  });

  it('keeps someone in who left and came back within one second, in either order', () => {
    const two = [wish('x', 'out', 4), wish('x', 'in', 4)];
    for (const w of [two, [...two].reverse()]) expect(newestWishes(w, 'pubkey').get('x')?.wants).toBe('in');
  });
});

describe('what was decided', () => {
  beforeEach(() => localStorage.clear());

  it('is remembered per account, apart from what was seen', () => {
    decidedShelf.write('me', new Set(['a']));
    expect([...decidedShelf.read('me')]).toEqual(['a']);
    expect(decidedShelf.read('other').size + seenShelf.read('me').size).toBe(0);
  });

  it('does not break the page when the browser refuses storage or holds rubbish', () => {
    localStorage.setItem('cloistr:decided-wishes:me', '{no');
    expect(decidedShelf.read('me').size).toBe(0);
    const full = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('full');
    });
    expect(() => decidedShelf.write('me', new Set(['a']))).not.toThrow();
    full.mockRestore();
  });
});
