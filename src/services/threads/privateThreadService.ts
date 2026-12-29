/**
 * @fileoverview Start a private thread (threads.md P4, the slice Space needs).
 *
 * The user's own list is written FIRST: a published thread whose key was lost
 * is unreadable for ever, while a listed thread nobody was told about is only
 * empty. After that a failed hand-off is reported, never fatal.
 *
 * Pure: no React, no NDK.
 */

import { STATUS_LABEL_KIND, THREAD_ROOT_KIND, buildStatusLabelTags } from '@cloistr/threads';
import { generateSecretKey, getPublicKey } from 'nostr-tools';
import { bytesToHex } from 'nostr-tools/utils';
import type { SignerInterface } from '../headless';
import { wrapSealedRumor } from './giftWrap';
import { publishKeyHandoffViaSigner, type ThreadPublishOptions } from './threadPublish';
import { publishWrap } from './wrapRelay';
import { newThreadId, type ThreadRow } from './threadsList';

const ADD_MEMBER_KIND = 9000;

export interface CreatedThread {
  row: ThreadRow;
  /** Members whose key did not go out. The caller can send it again. */
  notInvited: string[];
}

export async function createPrivateThread(
  signer: SignerInterface,
  input: { title: string; body: string; members: string[] },
  /** Saves the row in the user's list; rejects when it could not be saved. */
  saveRow: (row: ThreadRow) => Promise<void>,
  opts: ThreadPublishOptions = {},
): Promise<CreatedThread> {
  const title = input.title.trim();
  if (!title) throw new Error('A thread needs a title.');
  const owner = await signer.getPublicKey();
  const members = [...new Set(input.members)].filter((m) => m !== owner);
  if (members.length === 0) throw new Error('Choose at least one person for this thread.');

  const now = opts.nowSec ?? Math.floor(Date.now() / 1000);
  const sk = generateSecretKey();
  const sec = bytesToHex(sk);
  const sealed = { ...opts, nowSec: now };

  const root = await wrapSealedRumor(
    { kind: THREAD_ROOT_KIND, content: input.body.trim(), tags: [['title', title]] },
    signer,
    sec,
    now,
  );
  const row: ThreadRow = {
    tpk: getPublicKey(sk),
    sec,
    hist: [],
    name: title,
    vis: 'private',
    tid: newThreadId(),
    owner,
    root: root.rumorId,
    members,
    added: now,
    left: null,
  };
  await saveRow(row);
  await publishWrap(root.event, root.oneTimeSk, sealed);

  const added = await wrapSealedRumor(
    { kind: ADD_MEMBER_KIND, content: '', tags: members.map((m) => ['p', m]) },
    signer,
    sec,
    now,
  );
  await publishWrap(added.event, added.oneTimeSk, sealed);

  const notInvited: string[] = [];
  for (const m of members) {
    try {
      await publishKeyHandoffViaSigner(row.tid!, sec, signer, m, {
        ...sealed,
        details: { name: title, owner, root: root.rumorId },
      });
    } catch {
      notInvited.push(m);
    }
  }
  return { row, notInvited };
}

/**
 * Archive a private thread: read-only from now on for everyone in it. Readers
 * honour only the person who started it, so anyone else is refused here.
 * Returns the row to save; the label itself expires, the row does not.
 */
export async function archivePrivateThread(
  signer: SignerInterface,
  row: ThreadRow,
  opts: ThreadPublishOptions = {},
): Promise<ThreadRow> {
  if (!row.root || (await signer.getPublicKey()) !== row.owner) {
    throw new Error('Only the person who started a thread can archive it');
  }
  const now = opts.nowSec ?? Math.floor(Date.now() / 1000);
  const { event, oneTimeSk } = await wrapSealedRumor(
    { kind: STATUS_LABEL_KIND, content: '', tags: buildStatusLabelTags(row.root, 'archived') },
    signer,
    row.sec,
    now,
  );
  await publishWrap(event, oneTimeSk, opts);
  return { ...row, status: { s: 'archived', at: now } };
}
