/**
 * @fileoverview Does a file Space announced (kind:1063) still exist?
 *
 * The file store (files.cloistr.xyz) lists by signed request, but holds nameless
 * pieces: parts of encrypted files, document states, and files already deleted in
 * Stash. Those are not files anyone would recognise, so its list answers this one
 * question and is never shown. What is in Stash, only Stash shows.
 */

import type { SignerInterface } from '@/services/headless';
import { config } from '@/config/environment';
import type { FileMetadata } from '@/types/activity';

/** Blossom/Nostr HTTP auth kind (BUD-01). */
const BLOSSOM_AUTH_KIND = 24242;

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

/** Newest first, one entry per content: the same file announced twice is one file. */
export function newestFiles(files: FileMetadata[], limit: number): FileMetadata[] {
  const byKey = new Map<string, FileMetadata>();
  for (const f of [...files].sort((a, b) => b.createdAt - a.createdAt)) {
    const key = f.hash ?? f.id;
    if (!byKey.has(key)) byKey.set(key, f);
  }
  return [...byKey.values()].slice(0, limit);
}
