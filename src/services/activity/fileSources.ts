/**
 * @fileoverview Which files to show on the home page, besides those announced
 * with a kind:1063 event.
 *
 * Stash knows a user's files by name and lists them for a request the user
 * signed. The file store under it (files.cloistr.xyz) also lists by signed
 * request, but holds nameless pieces: parts of encrypted files, document
 * states, and files already deleted in Stash. Those are not files anyone would
 * recognise, so that list only answers one question here: does a file Space
 * announced still exist?
 *
 * A source that fails is said to have failed, never shown as an empty list.
 */

import type { SignerInterface } from '@/services/headless';
import { config } from '@/config/environment';
import { getDrive } from '@/services/cloistr/drive';
import type { FileMetadata } from '@/types/activity';

/** Blossom/Nostr HTTP auth kind (BUD-01). */
const BLOSSOM_AUTH_KIND = 24242;

export interface StashFiles {
  files: FileMetadata[];
  /** How many have a name only Stash can read. */
  unnamed: number;
}

export async function listStashFiles(signer: SignerInterface, pubkey: string): Promise<StashFiles> {
  const drive = getDrive();
  const all = await drive.listFiles(pubkey, undefined, signer);
  const named = all.filter((f) => f.name);
  return {
    unnamed: all.length - named.length,
    files: named.map((f) => ({
      id: `drive:${f.sha256}`,
      pubkey,
      name: f.name,
      // The stored bytes of an encrypted file are unreadable outside Stash.
      url: f.encrypted ? config.driveApiUrl : drive.getDownloadUrl(f.sha256),
      mimeType: f.mimeType || 'application/octet-stream',
      size: f.size,
      hash: f.sha256,
      inStash: true,
      createdAt: f.createdAt || 0,
    })),
  };
}

/** A Blossom list could not be authorised: the signer refused or failed. */
export class BlossomListNotSigned extends Error {
  constructor(cause: unknown) {
    super(
      'Space needs your approval to list your files there, and did not get it' +
        (cause instanceof Error && cause.message ? ` (${cause.message})` : '')
    );
    this.name = 'BlossomListNotSigned';
  }
}

async function listAuthHeader(signer: SignerInterface): Promise<string> {
  const now = Math.floor(Date.now() / 1000);
  let event;
  try {
    event = await signer.signEvent({
      kind: BLOSSOM_AUTH_KIND,
      pubkey: await signer.getPublicKey(),
      created_at: now,
      content: 'list',
      tags: [
        ['t', 'list'],
        ['expiration', String(now + 300)],
      ],
    });
  } catch (err) {
    throw new BlossomListNotSigned(err);
  }
  return `Nostr ${btoa(JSON.stringify(event))}`;
}

export interface StoredFiles {
  hashes: Set<string>;
  /** Seconds. Says nothing about files made since. */
  at: number;
}

async function fetchStored(signer: SignerInterface, pubkey: string): Promise<StoredFiles> {
  const base = config.blossomApiUrl.replace(/\/$/, '');
  const at = Math.floor(Date.now() / 1000);
  const response = await fetch(`${base}/list/${pubkey}`, {
    headers: { Authorization: await listAuthHeader(signer) },
  });
  if (!response.ok) throw new Error(`Cloistr Files refused the list (${response.status}).`);
  const body = (await response.json()) as { sha256?: string }[] | { blobs?: { sha256?: string }[] };
  const blobs = Array.isArray(body) ? body : (body?.blobs ?? []);
  return { hashes: new Set(blobs.flatMap((b) => b.sha256 ?? [])), at };
}

/** One signed list per key per session; failures are not kept. */
const storedSession = new Map<string, Promise<StoredFiles>>();

export function listStored(signer: SignerInterface, pubkey: string): Promise<StoredFiles> {
  const cached = storedSession.get(pubkey);
  if (cached) return cached;
  const read = fetchStored(signer, pubkey);
  storedSession.set(pubkey, read);
  read.catch(() => {
    if (storedSession.get(pubkey) === read) storedSession.delete(pubkey);
  });
  return read;
}

/** On Cloistr's own file store, so listStored can say whether it still exists. */
export const isOnOurStore = (f: FileMetadata): boolean =>
  Boolean(f.hash) && f.url.startsWith(`${config.blossomApiUrl.replace(/\/$/, '')}/`);

/** Gone from the store it was announced on. */
export const isGone = (f: FileMetadata, stored: StoredFiles): boolean =>
  isOnOurStore(f) && f.createdAt < stored.at && !stored.hashes.has(f.hash!);

/** Forget this session's lists (logout, tests). */
export function clearStoredSession(): void {
  storedSession.clear();
}

/**
 * Merge file lists, newest first, one entry per content hash. Earlier lists
 * win on a tie, so a NIP-94 event (with its name and thumbnail) beats the
 * Stash entry for the same content.
 */
export function mergeFiles(lists: FileMetadata[][], limit: number): FileMetadata[] {
  const byKey = new Map<string, FileMetadata>();
  for (const list of lists) {
    for (const f of list) {
      const key = f.hash ?? f.id;
      if (!byKey.has(key)) byKey.set(key, f);
    }
  }
  return [...byKey.values()].sort((a, b) => b.createdAt - a.createdAt).slice(0, limit);
}
