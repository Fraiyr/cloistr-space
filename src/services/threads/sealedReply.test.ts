/**
 * @fileoverview Private replies written by Space open as proven, nested messages.
 *
 * Space used to send {p, a, ts}: no parent, and an author anyone could claim.
 */

import { describe, it, expect } from 'vitest';
import { finalizeEvent, generateSecretKey, getEventHash, getPublicKey, nip44, type Event, type UnsignedEvent } from 'nostr-tools';
import { hexToBytes } from 'nostr-tools/utils';
import { wrapSealedMessageWithKey, tryUnwrapMessage, type SealedReplyTarget, type SealingSigner } from './giftWrap';
import { publishSealedMessage } from './threadPublish';
import { acceptWrapped, type StandaloneMessage } from './standaloneThreads';
import { nestMessages } from './sealedNesting';
import { ThreadKeyStore } from './threadKeyStore';

const NOW = 1_800_000_000;
const threadSecret = 'd'.repeat(64);
const threadPk = getPublicKey(hexToBytes(threadSecret));
const keyStore = new ThreadKeyStore();
keyStore.set(threadPk, hexToBytes(threadSecret));

function signerOf(sk: Uint8Array): SealingSigner {
  return {
    getPublicKey: async () => getPublicKey(sk),
    signEvent: async (e: UnsignedEvent) => finalizeEvent(e, sk),
    nip44Encrypt: async (pk, text) => nip44.v2.encrypt(text, nip44.v2.utils.getConversationKey(sk, pk)),
  };
}
const alice = generateSecretKey();
const bob = generateSecretKey();

function open(wrap: Event): StandaloneMessage {
  const m = tryUnwrapMessage(wrap, keyStore, NOW + 10);
  expect(m).not.toBeNull();
  return acceptWrapped(m!, { keyStore, threadIds: new Map() })!;
}
const answering = (m: StandaloneMessage): SealedReplyTarget => ({
  parentId: m.rumorId!,
  parentPubkey: m.pubkey,
  parentKind: m.rumorKind!,
  rootId: m.rootId ?? m.rumorId!,
  rootPubkey: m.rootPubkey ?? m.pubkey,
  rootKind: m.rootKind ?? m.rumorKind!,
});
const send = async (sk: Uint8Array, text: string, to: StandaloneMessage | null, at: number) =>
  open((await wrapSealedMessageWithKey(text, signerOf(sk), threadSecret, to && answering(to), at)).event);

describe('a sealed message from Space', () => {
  it('nests three levels deep, each sender proven', async () => {
    const root = await send(alice, 'root', null, NOW);
    const reply = await send(bob, 'reply', root, NOW + 1);
    const deeper = await send(alice, 'deeper', reply, NOW + 2);

    expect([root, reply, deeper].map((m) => [m.pubkey, m.verified])).toEqual([
      [getPublicKey(alice), true],
      [getPublicKey(bob), true],
      [getPublicKey(alice), true],
    ]);
    expect(deeper.rootId).toBe(root.rumorId);
    expect(deeper.rootPubkey).toBe(getPublicKey(alice));

    const tree = nestMessages([deeper, reply, root]);
    expect(tree.map((n) => n.text)).toEqual(['root']);
    expect(tree[0].replies.map((n) => n.text)).toEqual(['reply']);
    expect(tree[0].replies[0].replies.map((n) => n.text)).toEqual(['deeper']);
  });

  it("nests a kit answer that names the kit's own id for our message", async () => {
    const ours = await send(alice, 'question', null, NOW);
    expect(ours.kitId).not.toBe(ours.rumorId);
    const kit = await send(bob, 'answer', { ...ours, rumorId: ours.kitId }, NOW + 1);

    const tree = nestMessages([ours, kit]);
    expect(tree).toHaveLength(1);
    expect(tree[0].replies.map((n) => n.text)).toEqual(['answer']);
  });

  it('puts only the bucket and the expiry in the clear', async () => {
    const root = await send(alice, 'root', null, NOW);
    const { event } = await wrapSealedMessageWithKey('hush', signerOf(bob), threadSecret, answering(root), NOW);
    expect(event.tags.map((t) => t[0])).toEqual(['t', 'expiration']);
    const clear = JSON.stringify({ ...event, content: '' });
    for (const secret of [root.rumorId!, root.pubkey, getPublicKey(bob), threadPk]) expect(clear).not.toContain(secret);
  });
});

describe('a signer that misbehaves sends nothing', () => {
  const published: Event[] = [];
  const opts = { nowSec: NOW, relayUrls: ['wss://relay.test'], open: async () => ({ publish: async (e: Event) => { published.push(e); return ''; }, signIn: async () => {}, close: () => {} }) };
  const attempt = (over: Partial<SealingSigner>) =>
    publishSealedMessage('x', { ...signerOf(alice), ...over }, threadSecret, null, opts as never);

  it('refuses a sign-in that cannot encrypt', async () => {
    await expect(attempt({ nip44Encrypt: undefined })).rejects.toThrow(/cannot encrypt/);
  });
  it('refuses a seal signed by another key, or altered', async () => {
    await expect(attempt({ signEvent: async (e) => finalizeEvent(e, bob) })).rejects.toThrow(/does not check out/);
    await expect(attempt({ signEvent: async (e) => finalizeEvent({ ...e, content: 'other' }, alice) })).rejects.toThrow(/does not check out/);
    await expect(
      attempt({ signEvent: async (e) => ({ ...e, id: getEventHash(e), sig: '0'.repeat(128) }) }),
    ).rejects.toThrow(/does not check out/);
  });
  it('refuses text encrypted to the wrong key', async () => {
    const wrong = getPublicKey(bob);
    await expect(
      attempt({ nip44Encrypt: async (_pk, t) => nip44.v2.encrypt(t, nip44.v2.utils.getConversationKey(alice, wrong)) }),
    ).rejects.toThrow(/cannot open/);
    expect(published).toEqual([]);
  });
  it('publishes the reply only inside a gift wrap, with nothing about it in the clear', async () => {
    published.length = 0;
    const target = answering(await send(bob, 'question', null, NOW));
    await publishSealedMessage('for members only', signerOf(alice), threadSecret, target, opts as never);

    // One event, a gift wrap: never the kind 1111 reply itself, nor its seal.
    expect(published.map((e) => e.kind)).toEqual([1059]);
    const [wrap] = published;
    expect(wrap.pubkey).not.toBe(getPublicKey(alice));
    expect(wrap.tags.map((t) => t[0])).toEqual(['t', 'expiration']);
    const sent = JSON.stringify(published);
    for (const secret of ['for members only', getPublicKey(alice), threadPk, target.parentId, target.parentPubkey]) {
      expect(sent).not.toContain(secret);
    }
    // And it is the real message, not merely something unreadable.
    expect(open(wrap)).toMatchObject({ text: 'for members only', verified: true, parentId: target.parentId });
  });
});
