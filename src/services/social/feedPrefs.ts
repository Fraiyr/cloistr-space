/**
 * @fileoverview Which Social tab (Following / WoT / Global) a person starts on.
 *
 * Headless, per the 2026-09-29 directive: no React. Kind 30078, addressable,
 * `d` = "cloistr-space-social-prefs". Public and unencrypted by design -- a
 * tab choice is not a secret worth the extra round trip.
 *
 * Same hazard as emojiListService.ts (CLAUDE.md failure pattern #4): this
 * event is addressable, so a replacement that carries only `defaultFeedMode`
 * would erase every other key a future client stores alongside it, and a
 * replacement with a stale `created_at` can lose a race against another
 * device's write. So every save here is READ (newest event) -> COMPUTE
 * (merge into the existing content/tags) -> PUBLISH-WHOLE, with a `created_at`
 * forced strictly past the one it replaces. A read that fails publishes
 * nothing.
 */

import type { UnsignedEvent } from 'nostr-tools';
import { publishOrThrow, type RelayClient, type SignerInterface } from '../headless';
import type { FeedMode } from '@/types/social';

export const FEED_PREFS_KIND = 30078;
export const FEED_PREFS_D_TAG = 'cloistr-space-social-prefs';

function isFeedMode(value: unknown): value is FeedMode {
  return value === 'following' || value === 'wot' || value === 'global';
}

/** A plain JSON object, not an array and not null. */
function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function localKey(pubkey: string): string {
  return `cloistr:feed-mode-pref:${pubkey}`;
}

/** localStorage, or undefined where merely touching it throws. */
function safeLocalStorage(): Storage | undefined {
  try {
    return typeof localStorage === 'undefined' ? undefined : localStorage;
  } catch {
    return undefined;
  }
}

/** The locally remembered tab, or null if there is none or storage refused. */
export function readLocal(pubkey: string): FeedMode | null {
  const store = safeLocalStorage();
  if (!store) return null;
  try {
    const raw = store.getItem(localKey(pubkey));
    return isFeedMode(raw) ? raw : null;
  } catch {
    return null;
  }
}

/** Remember the tab locally. Swallows a blocked/full store -- see saveSnapshot. */
export function writeLocal(pubkey: string, mode: FeedMode): void {
  const store = safeLocalStorage();
  if (!store) return;
  try {
    store.setItem(localKey(pubkey), mode);
  } catch {
    // Blocked or full storage. The choice still applies for this session.
  }
}

/**
 * A kind:30078 read, with "did it work" answered separately from "what did it
 * find" -- see emojiListService.ListRead for the same split and why it matters.
 */
interface PrefsEventRead {
  /** False only when the read itself errored or no relay answered. */
  ok: boolean;
  exists: boolean;
  /** Whatever JSON.parse produced, or null when absent or not valid JSON. */
  content: unknown;
  tags: string[][];
  createdAt: number;
}

async function readPrefsEvent(relay: RelayClient, pubkey: string): Promise<PrefsEventRead> {
  const empty: PrefsEventRead = { ok: false, exists: false, content: null, tags: [], createdAt: 0 };
  if (!relay.read) return empty;

  try {
    const { events, answeredBy } = await relay.read({
      kinds: [FEED_PREFS_KIND],
      authors: [pubkey],
      '#d': [FEED_PREFS_D_TAG],
    });
    if (answeredBy === 0) return empty;
    if (events.length === 0) return { ok: true, exists: false, content: null, tags: [], createdAt: 0 };

    let newest = events[0];
    for (const event of events) {
      if ((event.created_at ?? 0) > (newest.created_at ?? 0)) newest = event;
    }

    let content: unknown = null;
    try {
      content = JSON.parse(newest.content);
    } catch {
      content = null;
    }

    return { ok: true, exists: true, content, tags: newest.tags, createdAt: newest.created_at ?? 0 };
  } catch {
    return empty;
  }
}

/** The default tab a remote read found, or null for "no preference stored". */
function modeFromContent(content: unknown): FeedMode | null {
  if (!isPlainObject(content)) return null;
  const mode = content.defaultFeedMode;
  return isFeedMode(mode) ? mode : null;
}

export interface RemotePrefRead {
  /** False only when the read itself failed -- distinct from "no preference". */
  ok: boolean;
  /** null covers: no event, unparsable content, or an unrecognised mode value. */
  mode: FeedMode | null;
}

/** Read the person's newest preference event from their own relays. */
export async function loadRemote(relay: RelayClient, pubkey: string): Promise<RemotePrefRead> {
  const read = await readPrefsEvent(relay, pubkey);
  if (!read.ok) return { ok: false, mode: null };
  return { ok: true, mode: modeFromContent(read.content) };
}

/**
 * Save the chosen tab, preserving every other key in the content and every
 * other tag. Throws -- never publishes -- when the read fails or when the
 * existing content is not a JSON object, since blindly overwriting either
 * case is how you lose data that belongs to a future client.
 */
export async function savePref(
  signer: SignerInterface,
  relay: RelayClient,
  mode: FeedMode,
): Promise<{ published: boolean }> {
  const pubkey = await signer.getPublicKey();
  const read = await readPrefsEvent(relay, pubkey);
  if (!read.ok) {
    throw new Error('Could not read your current preferences, so nothing was saved.');
  }

  let content: Record<string, unknown>;
  if (!read.exists) {
    content = {};
  } else if (isPlainObject(read.content)) {
    content = read.content;
  } else {
    throw new Error(
      'Your saved preferences are not in the expected format, so nothing was changed.',
    );
  }

  if (content.defaultFeedMode === mode) {
    return { published: false };
  }

  const tags = read.exists ? read.tags : [['d', FEED_PREFS_D_TAG]];
  const nextContent = { ...content, defaultFeedMode: mode };
  // Strictly later than the event being replaced, not just "now": two saves
  // within the same second must still order correctly for every reader.
  const createdAt = Math.max(Math.floor(Date.now() / 1000), read.createdAt + 1);

  const unsigned: UnsignedEvent = {
    kind: FEED_PREFS_KIND,
    content: JSON.stringify(nextContent),
    tags,
    created_at: createdAt,
    pubkey,
  };
  const signed = await signer.signEvent(unsigned);
  await publishOrThrow(relay, signed);
  return { published: true };
}
