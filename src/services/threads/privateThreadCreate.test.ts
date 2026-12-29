/**
 * @fileoverview Starting a private thread, end to end between two people, and
 * the list that keeps its key.
 */

import { describe, it, expect, vi } from 'vitest';
import { finalizeEvent, generateSecretKey, getPublicKey, nip44, type Event, type UnsignedEvent } from 'nostr-tools';
import { bytesToHex, hexToBytes } from 'nostr-tools/utils';
import { computeHandoffBucket, ecdhHex, getWindowId } from './bucketCrypto';
import { openSealedHandoff, tryUnwrapMessage, wrapSealedHandoff, wrapSealedMessageWithKey } from './giftWrap';
import { archivePrivateThread, createPrivateThread } from './privateThreadService';
import { acceptWrapped, groupStandalone, sealedLabels, withQuietThreads } from './standaloneThreads';
import { nestMessages } from './sealedNesting';
import { ThreadKeyStore } from './threadKeyStore';
import { isSpaceThreadId, mergeLists, newThreadId, openThreadsList, usableRows, type ListSigner, type ThreadRow } from './threadsList';
import type { SignerInterface } from '../headless';

const NOW = 1_800_000_000;

/** Like the Cloistr signer: also works out the hand-off mailbox. */
function person() {
  const sk = generateSecretKey();
  const ck = (pk: string) => nip44.v2.utils.getConversationKey(sk, pk);
  const signer = {
    getPublicKey: async () => getPublicKey(sk),
    signEvent: async (e: UnsignedEvent) => finalizeEvent(e, sk),
    nip44Encrypt: async (pk: string, t: string) => nip44.v2.encrypt(t, ck(pk)),
    nip44Decrypt: async (pk: string, t: string) => nip44.v2.decrypt(t, ck(pk)),
  };
  return { sk, pk: getPublicKey(sk), signer };
}
vi.mock('./signerEcdh', () => ({
  signerEcdhTag: async (signer: { sk?: Uint8Array }, member: string, window: number) =>
    signer.sk ? computeHandoffBucket(ecdhHex(signer.sk, member), window) : null,
}));

const alice = person();
const bob = person();
const carol = person();
const asSigner = (p: ReturnType<typeof person>) => ({ ...p.signer, sk: p.sk }) as unknown as SignerInterface;

/** A relay that stores wraps, optionally refusing some. */
function relays(refuse: (e: Event) => boolean = () => false) {
  const stored: Event[] = [];
  const open = async () => ({
    publish: async (e: Event) => {
      if (refuse(e)) throw new Error('refused');
      stored.push(e);
      return '';
    },
    signIn: async () => {},
    close: () => {},
  });
  return { stored, opts: { nowSec: NOW, relayUrls: ['wss://relay.test'], open } as never };
}
const openOuter = (w: Event, p: ReturnType<typeof person>) => {
  try {
    return nip44.v2.decrypt(w.content, nip44.v2.utils.getConversationKey(p.sk, w.pubkey));
  } catch {
    return null;
  }
};
async function invitationFor(p: ReturnType<typeof person>, stored: Event[], granters: string[]) {
  for (const w of stored) {
    const inner = openOuter(w, p);
    const h = inner && (await openSealedHandoff(inner, w.id, p.signer.nip44Decrypt, granters));
    if (h) return h;
  }
  return null;
}

describe('createPrivateThread', () => {
  it('gives the member a proven invitation that opens the thread, and their reply nests under it', async () => {
    const { stored, opts } = relays();
    const saved: ThreadRow[] = [];
    const { row, notInvited } = await createPrivateThread(
      asSigner(alice),
      { title: ' Garden plans ', body: 'Shall we?', members: [bob.pk, alice.pk, bob.pk] },
      async (r) => void saved.push(r),
      opts,
    );
    expect(notInvited).toEqual([]);
    expect(saved).toEqual([row]);

    const invite = await invitationFor(bob, stored, [alice.pk]);
    expect(invite).toMatchObject({ verified: true, granterPubkey: alice.pk, name: 'Garden plans', owner: alice.pk, root: row.root });
    expect(await invitationFor(carol, stored, [alice.pk])).toBeNull();

    const keys = new ThreadKeyStore();
    keys.importHex(row.tpk, invite!.threadSecretHex);
    const ctx = { keyStore: keys, threadIds: new Map([[row.tpk, invite!.name!]]) };
    const read = (events: Event[]) =>
      events.flatMap((w) => {
        const m = tryUnwrapMessage(w, keys, NOW + 5);
        return (m && acceptWrapped(m, ctx)) || [];
      });
    // The member change is in there too, and is not a message.
    expect(read(stored).map((m) => [m.text, m.pubkey, m.verified])).toEqual([['Shall we?', alice.pk, true]]);

    const target = { parentId: row.root!, parentPubkey: alice.pk, parentKind: 11, rootId: row.root!, rootPubkey: alice.pk, rootKind: 11 };
    const reply = await wrapSealedMessageWithKey('Yes', bob.signer, invite!.threadSecretHex, target, NOW + 1);
    const tree = nestMessages(read([...stored, reply.event]));
    expect(tree).toHaveLength(1);
    expect(tree[0].replies.map((r) => r.text)).toEqual(['Yes']);
  });

  it('puts neither the title, the id nor any member in the clear', async () => {
    const { stored, opts } = relays();
    const { row } = await createPrivateThread(asSigner(alice), { title: 'Secret plan', body: 'x', members: [bob.pk] }, async () => {}, opts);
    const clear = JSON.stringify(stored.map((e) => ({ ...e, content: '' })));
    for (const s of ['Secret plan', row.tid!, row.tpk, row.root!, alice.pk, bob.pk]) expect(clear).not.toContain(s);
    expect(isSpaceThreadId(row.tid!)).toBe(true);
  });

  it('publishes nothing when the key could not be saved first', async () => {
    const { stored, opts } = relays();
    const attempt = createPrivateThread(asSigner(alice), { title: 'T', body: '', members: [bob.pk] }, async () => { throw new Error('no relay'); }, opts);
    await expect(attempt).rejects.toThrow('no relay');
    expect(stored).toEqual([]);
  });

  it('names who was not invited, and keeps the thread', async () => {
    const carolsBox = computeHandoffBucket(ecdhHex(alice.sk, carol.pk), getWindowId(NOW));
    const bobsBox = computeHandoffBucket(ecdhHex(alice.sk, bob.pk), getWindowId(NOW));
    const { opts } = relays((e) => e.tags.some((t) => t[1] === carolsBox) && carolsBox !== bobsBox);
    const { notInvited } = await createPrivateThread(asSigner(alice), { title: 'T', body: '', members: [bob.pk, carol.pk] }, async () => {}, opts);
    expect(notInvited).toEqual(carolsBox === bobsBox ? [] : [carol.pk]);
  });

  it('continues the same thread when publishing failed and the person tries again', async () => {
    let down = true;
    const { stored, opts } = relays(() => down);
    const saved: ThreadRow[] = [];
    const draft = { current: null };
    const go = (title: string) =>
      createPrivateThread(asSigner(alice), { title, body: 'x', members: [bob.pk] }, async (r) => void saved.push(r), opts, draft);

    await expect(go('Plans')).rejects.toThrow();
    down = false;
    const { row } = await go('Plans');
    expect(new Set(saved.map((r) => r.tpk)).size).toBe(1);
    expect(row).toMatchObject({ tpk: saved[0].tpk, root: saved[0].root });
    expect(await invitationFor(bob, stored, [alice.pk])).toMatchObject({ root: saved[0].root });

    // Done: the next one is a new thread, even with the same title.
    expect((await go('Plans')).row.tpk).not.toBe(row.tpk);
  });

  it('takes a thread that never got started off the list when another is started instead', async () => {
    let down = true;
    const { opts } = relays(() => down);
    const saved: ThreadRow[] = [];
    const draft = { current: null };
    const go = (title: string) =>
      createPrivateThread(asSigner(alice), { title, body: 'x', members: [bob.pk] }, async (r) => void saved.push(r), opts, draft);
    await expect(go('Tpyo')).rejects.toThrow();
    down = false;
    await go('Typo');
    expect(saved.filter((r) => r.name === 'Tpyo').at(-1)!.left).not.toBeNull();
    expect(saved.at(-1)).toMatchObject({ name: 'Typo', left: null });
  });

  it('needs a title and somebody else', async () => {
    const go = (title: string, members: string[]) =>
      createPrivateThread(asSigner(alice), { title, body: '', members }, async () => {}, relays().opts);
    await expect(go(' ', [bob.pk])).rejects.toThrow(/title/);
    await expect(go('T', [alice.pk])).rejects.toThrow(/at least one/);
  });
});

describe('a sealed hand-off', () => {
  const make = async (from: ReturnType<typeof person>, details: { name: string; owner?: string; root?: string }) => {
    const { event } = await wrapSealedHandoff('space:x', 'd'.repeat(64), details, from.signer, bob.pk, 'ab', NOW);
    return openOuter(event, bob)!;
  };
  it('is refused from anyone the reader does not expect', async () => {
    const inner = await make(carol, { name: 'x' });
    expect(await openSealedHandoff(inner, 'w', bob.signer.nip44Decrypt, [alice.pk])).toBeNull();
  });
  it('is not believed about an owner who did not sign it', async () => {
    const inner = await make(carol, { name: 'x', owner: alice.pk, root: 'e'.repeat(64) });
    const h = await openSealedHandoff(inner, 'w', bob.signer.nip44Decrypt, [carol.pk]);
    expect(h).toMatchObject({ verified: true, granterPubkey: carol.pk });
    expect(h!.owner).toBeUndefined();
    expect(h!.root).toBeUndefined();
  });
  it('is refused when altered', async () => {
    const seal = JSON.parse(await make(alice, { name: 'x' }));
    expect(await openSealedHandoff(JSON.stringify({ ...seal, pubkey: carol.pk }), 'w', bob.signer.nip44Decrypt, [alice.pk, carol.pk])).toBeNull();
    expect(await openSealedHandoff('{"tid":"a","sec":"b","g":"c"}', 'w', bob.signer.nip44Decrypt, [alice.pk])).toBeNull();
  });
});

describe('the threads list', () => {
  const row = (over: Partial<ThreadRow> = {}): ThreadRow => {
    const sk = generateSecretKey();
    return { tpk: getPublicKey(sk), sec: bytesToHex(sk), hist: [], name: 'n', vis: 'private', tid: newThreadId(), added: 10, left: null, ...over };
  };
  function listRelay() {
    const events: Event[] = [];
    let answeredBy = 1;
    return {
      events,
      setAnswered: (n: number) => (answeredBy = n),
      client: {
        publish: async (e: Event) => (events.push(e), 1),
        fetch: async () => events,
        read: async () => ({ events: answeredBy ? events : [], answeredBy }),
      },
    };
  }
  const signer = alice.signer as unknown as ListSigner;

  it('opens on another device with the same rows, and shows relays nothing but its existence', async () => {
    const r = listRelay();
    const mine = row({ name: 'Garden', owner: alice.pk, root: 'e'.repeat(64) });
    const first = openThreadsList(signer, r.client);
    await first.load();
    await first.write({ v: 1, threads: [mine] });
    expect(JSON.stringify(r.events)).not.toContain('Garden');
    expect(JSON.stringify(r.events)).not.toContain(mine.sec);
    expect(usableRows(await openThreadsList(signer, r.client).load())).toEqual([mine]);
  });

  it('refuses to write when no relay answered, so an outage cannot empty it', async () => {
    const r = listRelay();
    r.setAnswered(0);
    const list = openThreadsList(signer, r.client);
    await expect(list.load()).rejects.toThrow(/No relay answered/);
    await expect(list.write({ v: 1, threads: [row()] })).rejects.toThrow(/Refusing to write/);
    expect(r.events).toEqual([]);
  });

  it('never drops a row or an unknown field, and never changes an owner', () => {
    const a = row({ owner: alice.pk, root: 'e'.repeat(64) });
    const b = row();
    const loaded = { v: 1, threads: [{ ...a, later: 'kept' } as ThreadRow, b], extra: 1 };
    const out = mergeLists(loaded, { v: 1, threads: [{ ...a, owner: bob.pk, root: 'f'.repeat(64), hist: ['x'] }] });
    expect(out.threads).toHaveLength(2);
    expect(out.threads[0]).toMatchObject({ owner: alice.pk, root: 'e'.repeat(64), later: 'kept', hist: ['x'] });
    expect(out).toMatchObject({ extra: 1 });
  });

  it('ignores a row whose key is not the thread’s', () => {
    expect(usableRows({ v: 1, threads: [row({ sec: 'd'.repeat(64) }), row({ left: 5 })] })).toEqual([]);
    expect(getPublicKey(hexToBytes('d'.repeat(64)))).toHaveLength(64);
  });

  it('keeps a thread listed after its messages have expired', () => {
    const r = row({ name: 'Garden', owner: alice.pk, root: 'e'.repeat(64) });
    expect(withQuietThreads([], [r])).toMatchObject([
      { title: 'Garden', messages: [], lastActivity: 10, root: { id: 'e'.repeat(64), pubkey: alice.pk } },
    ]);
  });
});

describe('archiving a private thread', () => {
  async function thread() {
    const { stored, opts } = relays();
    const { row } = await createPrivateThread(asSigner(alice), { title: 'T', body: 'hi', members: [bob.pk] }, async () => {}, opts);
    const keys = new ThreadKeyStore();
    keys.importHex(row.tpk, row.sec);
    const read = () => stored.flatMap((w) => tryUnwrapMessage(w, keys, NOW + 100) ?? []);
    const view = (rows: ThreadRow[], messages = read()) =>
      withQuietThreads(
        groupStandalone(messages.flatMap((m) => acceptWrapped(m, { keyStore: keys, threadIds: new Map() }) ?? [])),
        rows,
        sealedLabels(messages, rows, NOW + 100),
      )[0];
    return { stored, opts, row, read, view };
  }

  it('is seen by every member, hides what comes after, and survives the label expiring', async () => {
    const t = await thread();
    expect(t.view([t.row]).status).toBeUndefined();
    const archived = await archivePrivateThread(asSigner(alice), t.row, { ...(t.opts as object), nowSec: NOW + 10 });
    const late = await wrapSealedMessageWithKey('late', bob.signer, t.row.sec, null, NOW + 20);
    t.stored.push(late.event);

    expect(t.view([t.row])).toMatchObject({ status: 'archived', hiddenLater: 1, messages: [{ text: 'hi' }] });
    // Two days on: no wraps left, only the row.
    expect(t.view([archived], [])).toMatchObject({ status: 'archived', messages: [], root: { pubkey: alice.pk } });
  });

  it('cannot be done by a member, nor faked with a label of their own', async () => {
    const t = await thread();
    await expect(archivePrivateThread(asSigner(bob), t.row, t.opts)).rejects.toThrow(/Only the person who started/);
    await archivePrivateThread(asSigner(bob), { ...t.row, owner: bob.pk }, t.opts);
    expect(t.view([t.row]).status).toBeUndefined();
  });

  it('reaches a member who was away through a repeated invitation, from the owner only', async () => {
    const status = { s: 'archived' as const, at: NOW };
    const open = async (from: ReturnType<typeof person>) => {
      const { event } = await wrapSealedHandoff('space:x', 'd'.repeat(64), { name: 'T', owner: alice.pk, root: 'e'.repeat(64), status }, from.signer, bob.pk, 'ab', NOW);
      return openSealedHandoff(openOuter(event, bob)!, 'w', bob.signer.nip44Decrypt, [alice.pk, carol.pk]);
    };
    expect((await open(alice))!.status).toEqual(status);
    expect((await open(carol))!.status).toBeUndefined();
  });

  it('keeps the newest status when two copies of the list meet', () => {
    const base = { tpk: 'a', sec: 'b', hist: [], name: '', vis: 'private' as const, added: 1, left: null };
    const at = (n: number) => ({ v: 1, threads: [{ ...base, status: { s: 'archived' as const, at: n } }] });
    expect(mergeLists(at(5), at(9)).threads[0].status?.at).toBe(9);
    expect(mergeLists(at(9), at(5)).threads[0].status?.at).toBe(9);
    expect(mergeLists(at(9), { v: 1, threads: [base] }).threads[0].status?.at).toBe(9);
  });
});
