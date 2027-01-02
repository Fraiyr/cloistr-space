import { describe, it, expect } from 'vitest';
import { finalizeEvent, generateSecretKey, getPublicKey, nip19, nip44, type UnsignedEvent } from 'nostr-tools';
import { hexToBytes } from 'nostr-tools/utils';
import { derivedThreadId, parseThreadId, privateAddresses, privateThreadId, publicThreadId } from './threadAddress';
import { computeThreadBucket } from './bucketCrypto';
import { openSealedHandoff, wrapSealedHandoff } from './giftWrap';
import { mergeLists } from './threadsList';

const secret = 'd'.repeat(64);

describe('a private thread’s address', () => {
  it('is the same for every member who holds the key', () => {
    expect(privateThreadId({ sec: secret })).toBe(privateThreadId({ sec: secret, hist: [] }));
    expect(privateThreadId({ sec: 'e'.repeat(64) })).not.toBe(privateThreadId({ sec: secret }));
  });

  it('still opens for someone invited after the key was changed, who is sent no old key', async () => {
    const [alice, bob] = [generateSecretKey(), generateSecretKey()];
    const ck = (sk: Uint8Array, pk: string) => nip44.v2.utils.getConversationKey(sk, pk);
    const owner = getPublicKey(alice);
    const shared = privateThreadId({ sec: secret });
    // The owner's row after a change of key.
    const row = { name: 'T', owner, root: 'f'.repeat(64), sec: 'e'.repeat(64), hist: [secret], addr: shared };
    expect(privateThreadId(row)).toBe(shared);

    const { event } = await wrapSealedHandoff(
      'space:x', row.sec, { name: row.name, owner, root: row.root, addr: privateThreadId(row) },
      {
        getPublicKey: async () => owner,
        signEvent: async (e: UnsignedEvent) => finalizeEvent(e, alice),
        nip44Encrypt: async (pk, t) => nip44.v2.encrypt(t, ck(alice, pk)),
      },
      getPublicKey(bob), 'ab', 1_800_000_000,
    );
    const inner = nip44.v2.decrypt(event.content, ck(bob, event.pubkey));
    const invite = (await openSealedHandoff(inner, 'w', async (pk, t) => nip44.v2.decrypt(t, ck(bob, pk)), [owner]))!;

    expect(privateThreadId({ sec: invite.threadSecretHex, addr: invite.addr })).toBe(shared);
    expect(JSON.stringify(invite)).not.toContain(secret);
    expect(event.content).not.toContain(shared);
  });

  it('never changes once known, whatever a later copy of the list says', () => {
    const base = { tpk: 'a', sec: secret, hist: [], name: '', vis: 'private' as const, added: 1, left: null };
    const out = mergeLists({ v: 1, threads: [{ ...base, addr: '1'.repeat(32) }] }, { v: 1, threads: [{ ...base, addr: '2'.repeat(32) }] });
    expect(out.threads[0].addr).toBe('1'.repeat(32));
  });

  it('gives away nothing a relay could match it to', () => {
    const id = privateThreadId({ sec: secret });
    expect(id).toMatch(/^[0-9a-f]{32}$/);
    const tpk = getPublicKey(hexToBytes(secret));
    for (const known of [secret, tpk]) {
      expect(known).not.toContain(id);
      expect(id).not.toContain(known.slice(0, 8));
    }
    expect(id.startsWith(computeThreadBucket(secret, 20000) + computeThreadBucket(secret, 20001))).toBe(false);
  });
});

describe('parseThreadId', () => {
  const root = { id: 'a'.repeat(64), pubkey: 'b'.repeat(64) };
  it('reads both kinds back', () => {
    expect(parseThreadId(publicThreadId(root, 11))).toEqual({ type: 'public', rootId: root.id });
    expect(parseThreadId(nip19.noteEncode(root.id))).toEqual({ type: 'public', rootId: root.id });
    expect(parseThreadId(privateThreadId({ sec: secret }))).toEqual({ type: 'private', id: privateThreadId({ sec: secret }) });
  });
  it('refuses anything else', () => {
    for (const bad of ['', 'x', secret, nip19.npubEncode(root.pubkey), 'nevent1junk']) expect(parseThreadId(bad)).toBeNull();
  });
});

describe('two private threads under one address', () => {
  const [mine, evil, later] = ['1', '2', '3'].map((c) => c.repeat(64));
  const id = (sec: string) => derivedThreadId(sec);

  it('the one whose own key gives it has it, whatever an invitation claims and however old', () => {
    const got = privateAddresses([{ key: 'evil', sec: evil, addr: id(mine), added: 1 }, { key: 'mine', sec: mine, added: 9 }]);
    expect(got.get('mine')).toBe(id(mine));
    expect(got.get('evil')).toBe(id(evil));
  });

  it('a first key counts after a key change', () => {
    const got = privateAddresses([{ key: 'evil', sec: evil, addr: id(mine), added: 1 }, { key: 'mine', sec: later, hist: [mine], added: 9 }]);
    expect(got.get('mine')).toBe(id(mine));
  });

  it('of two that only claim it, the one held longer has it', () => {
    const got = privateAddresses([{ key: 'evil', sec: evil, addr: id(mine), added: 9 }, { key: 'invited', sec: later, addr: id(mine), added: 1 }]);
    expect(got.get('invited')).toBe(id(mine));
    expect(got.get('evil')).toBe(id(evil));
  });
});
