/**
 * @fileoverview Edit the operator's own kind:10030 (NIP-51 emoji list).
 *
 * Headless, per the 2026-09-29 directive: every function here takes a
 * SignerInterface + RelayClient (src/services/headless.ts) and nothing from
 * React. useEmojiListEditor.ts supplies NDK-backed adapters for the UI.
 *
 * THE HAZARD THIS FILE EXISTS TO AVOID (CLAUDE.md failure pattern #4):
 * kind:10030 is a replaceable event. Publishing one that carries only the
 * entry just added REPLACES the operator's whole list -- every other direct
 * entry, and every `a` pointer at a kind:30030 set the operator subscribes
 * to, is gone the moment the new event lands. It looks like it worked, right
 * up until the picker loses everything that wasn't the single thing just
 * added.
 *
 * So every edit here is READ (newest kind:10030, by created_at) -> COMPUTE
 * (preserving every tag this module does not manage) -> PUBLISH-WHOLE. A read
 * that fails throws before anything is computed or published -- publishing a
 * fresh list over a read failure is exactly how you'd wipe the rest of it, the
 * same shape as the group-membership hazard this pattern is named after.
 *
 * "Read failed" and "read succeeded, no list exists" are different facts and
 * are kept separate throughout (ListRead.ok vs ListRead.exists): a brand new
 * operator with no kind:10030 yet is not a relay failure, and starting that
 * operator from an empty list is correct. Collapsing the two would mean a
 * flaky relay connection looks identical to "you have no emoji," and the fix
 * for one of those is "try again" while the fix for the other is "add one."
 *
 * TAGS THIS MODULE MANAGES vs TAGS IT LEAVES ALONE:
 *   - `['emoji', shortcode, url]`          -- custom (NIP-30), managed
 *   - `['emoji_native', shortcode, glyph]` -- unicode favourite, managed
 *     (see emojiSets.ts for why this is a second tag rather than reusing
 *     `emoji`)
 *   - everything else -- `a` pointers at kind:30030 sets, a malformed `emoji`
 *     tag missing its url, any tag a future client invents -- is OTHER. It is
 *     never read, never validated, never reordered; it is carried through to
 *     the republished event byte for byte. "Preserve the a pointers" and
 *     "preserve the tags we don't understand" are the same mechanism here on
 *     purpose: this module has no business judging either.
 */

import { signAndPublish, PublishTimeoutError, type RelayClient, type SignerInterface } from '../headless';
import { getBlossom, type BlobDescriptor } from '../cloistr/blossom';
import { parseSetCoordinates,
  EMOJI_LIST_KIND,
  EMOJI_NATIVE_TAG,
  isManagedEmojiTag,
  type SetCoordinate,
} from './emojiSets';
import { stripImageMetadata } from './stripImageMetadata';

/** Icon uploads use a much smaller ceiling than the server's general upload cap. */
export const MAX_ICON_BYTES = 512 * 1024;
export const ICON_MIME_TYPES = ['image/png', 'image/jpeg', 'image/gif', 'image/webp'];

export type UploadRefusal = 'too-large' | 'wrong-type' | 'unreadable';

/** Only letters, numbers and underscores -- matches the `:shortcode:` convention. */
const SHORTCODE_RE = /^[a-zA-Z0-9_]+$/;

/**
 * A kind:10030 read, with the "did it actually work" question answered
 * SEPARATELY from "what did it find."
 */
export interface ListRead {
  /** False only when the read itself errored or could not reach a relay. */
  ok: boolean;
  /** True when a kind:10030 was found at all (meaningless unless ok is true). */
  exists: boolean;
  /** The newest event's raw tags, or [] when ok && !exists. */
  tags: string[][];
}

export type EditRefusal =
  | 'invalid-shortcode'
  | 'invalid-url'
  | 'invalid-native'
  | 'duplicate-shortcode'
  | 'not-found'
  | 'no-change'
  | 'duplicate-set'
  | 'invalid-set'
  | 'wrong-kind'
  | UploadRefusal;

export type EditResult = { ok: true; tags: string[][] } | { ok: false; reason: EditRefusal };

/** Words an operator can act on, for every refusal that is NOT thrown. */
export const REFUSAL_MESSAGE: Record<EditRefusal, string> = {
  'invalid-shortcode': 'Shortcodes may only contain letters, numbers, and underscores.',
  'invalid-url': 'Custom emoji need an image URL starting with https://.',
  'invalid-native': 'Enter the emoji character to add.',
  'duplicate-shortcode': 'That shortcode is already in your list.',
  'not-found': 'That entry is not in your list.',
  'no-change': 'Nothing to change.',
  'duplicate-set': 'That set is already in your list.',
  'invalid-set':
    'That doesn\u2019t look like an emoji set link. Paste the naddr, or the 30030:pubkey:identifier address, for the set you want to add.',
  'wrong-kind': 'That link isn\u2019t an emoji set (kind 30030).',
  'too-large': 'That image is larger than 512 KB. Pick a smaller one.',
  'wrong-type': 'That file isn\u2019t an image Space can use. Try PNG, JPEG, GIF, or WEBP.',
  unreadable: 'Space could not read that picture, so it was not uploaded. Try another file.',
};

/** Client-side checks before any network call. Pure; exported for tests. */
export function checkIconFile(file: File): { ok: true } | { ok: false; reason: UploadRefusal } {
  if (!ICON_MIME_TYPES.includes(file.type)) return { ok: false, reason: 'wrong-type' };
  if (file.size > MAX_ICON_BYTES) return { ok: false, reason: 'too-large' };
  return { ok: true };
}

/** Read the newest message and bucket its tags. Exported for tests only. */
export function splitManagedTags(tags: string[][]): { entries: string[][]; other: string[][] } {
  const entries: string[][] = [];
  const other: string[][] = [];
  for (const tag of tags) {
    (isManagedEmojiTag(tag) ? entries : other).push(tag);
  }
  return { entries, other };
}

/**
 * Managed entries first (in their edited order), then everything else
 * untouched. The `a` pointers and any tag this module does not recognise are
 * `other` and keep their relative order among themselves.
 */
function rebuild(entries: string[][], other: string[][]): string[][] {
  return [...entries, ...other];
}

function shortcodeOf(tag: string[]): string {
  return tag[1];
}

function hasShortcode(entries: string[][], shortcode: string): boolean {
  return entries.some((tag) => shortcodeOf(tag).toLowerCase() === shortcode.toLowerCase());
}

/**
 * Fetch the operator's own kind:10030, newest by created_at across whatever
 * relays answered.
 *
 * Any number of relays can hand back a stale copy of a replaceable event;
 * "newest" is the only trustworthy answer, never "first" or "last to arrive"
 * -- see the kind:0 fix this repo already shipped for the same reasoning.
 */
export async function readEmojiList(relay: RelayClient, pubkey: string): Promise<ListRead> {
  // relay.fetch resolves empty when no relay answered, which would read as
  // "no list exists" and let the next edit publish a one-entry list over the
  // operator's real one. Only a read that counts who answered can say empty.
  if (!relay.read) return { ok: false, exists: false, tags: [] };
  try {
    const { events, answeredBy } = await relay.read({ kinds: [EMOJI_LIST_KIND], authors: [pubkey] });
    if (answeredBy === 0) return { ok: false, exists: false, tags: [] };
    if (events.length === 0) return { ok: true, exists: false, tags: [] };

    let newest = events[0];
    for (const event of events) {
      if ((event.created_at ?? 0) > (newest.created_at ?? 0)) newest = event;
    }
    return { ok: true, exists: true, tags: newest.tags };
  } catch {
    return { ok: false, exists: false, tags: [] };
  }
}

/** The list after adding a unicode favourite. Pure; exported for tests. */
export function listAfterAddUnicode(read: ListRead, native: string, shortcode: string): EditResult {
  const code = shortcode.trim();
  const glyph = native.trim();
  if (!SHORTCODE_RE.test(code)) return { ok: false, reason: 'invalid-shortcode' };
  if (glyph.length === 0) return { ok: false, reason: 'invalid-native' };

  const { entries, other } = splitManagedTags(read.tags);
  if (hasShortcode(entries, code)) return { ok: false, reason: 'duplicate-shortcode' };

  return { ok: true, tags: rebuild([...entries, [EMOJI_NATIVE_TAG, code, glyph]], other) };
}

/** The list after adding a custom (NIP-30) emoji. Pure; exported for tests. */
export function listAfterAddCustom(read: ListRead, shortcode: string, url: string): EditResult {
  const code = shortcode.trim();
  const href = url.trim();
  if (!SHORTCODE_RE.test(code)) return { ok: false, reason: 'invalid-shortcode' };
  // https only -- a bare host, a data: URI, or http:// all fall through to
  // this refusal. The whole point of refusing to FETCH these is privacy; an
  // insecure URL would be a worse version of the same host-disclosure problem
  // this module's sibling (the picker/mirror pipeline) exists to avoid.
  if (!/^https:\/\//i.test(href)) return { ok: false, reason: 'invalid-url' };

  const { entries, other } = splitManagedTags(read.tags);
  if (hasShortcode(entries, code)) return { ok: false, reason: 'duplicate-shortcode' };

  return { ok: true, tags: rebuild([...entries, ['emoji', code, href]], other) };
}

/** By meaning, not by spelling: another app may have written the key in capitals. */
const pointsAt = (tag: string[], coord: SetCoordinate): boolean =>
  parseSetCoordinates([tag]).some((c) => c.pubkey === coord.pubkey && c.identifier === coord.identifier);

/** The list after adding a reference to someone else's kind:30030 set. Pure; exported for tests. */
export function listAfterAddSet(read: ListRead, coord: SetCoordinate): EditResult {
  const { entries, other } = splitManagedTags(read.tags);
  const value = `${coord.kind}:${coord.pubkey}:${coord.identifier}`;
  const already = other.some((t) => pointsAt(t, coord));
  if (already) return { ok: false, reason: 'duplicate-set' };

  // `a` pointers are OTHER (this module never reorders or judges them), so
  // the new pointer is appended to `other`, not `entries`.
  return { ok: true, tags: rebuild(entries, [...other, ['a', value]]) };
}

/** The list without a set by someone else; their other tags stay as they are. Pure; exported for tests. */
export function listAfterRemoveSet(read: ListRead, coord: SetCoordinate): EditResult {
  const tags = read.tags.filter((t) => !pointsAt(t, coord));
  return tags.length === read.tags.length ? { ok: false, reason: 'not-found' } : { ok: true, tags };
}

/** The list after removing an entry by shortcode. Pure; exported for tests. */
export function listAfterRemove(read: ListRead, shortcode: string): EditResult {
  const { entries, other } = splitManagedTags(read.tags);
  const next = entries.filter((tag) => shortcodeOf(tag).toLowerCase() !== shortcode.toLowerCase());

  if (next.length === entries.length) return { ok: false, reason: 'not-found' };
  return { ok: true, tags: rebuild(next, other) };
}

/** The list after moving an entry one place up or down. Pure; exported for tests. */
export function listAfterMove(
  read: ListRead,
  shortcode: string,
  direction: 'up' | 'down',
): EditResult {
  const { entries, other } = splitManagedTags(read.tags);
  const index = entries.findIndex((tag) => shortcodeOf(tag).toLowerCase() === shortcode.toLowerCase());
  if (index === -1) return { ok: false, reason: 'not-found' };

  const target = direction === 'up' ? index - 1 : index + 1;
  if (target < 0 || target >= entries.length) return { ok: false, reason: 'no-change' };

  const next = [...entries];
  [next[index], next[target]] = [next[target], next[index]];
  return { ok: true, tags: rebuild(next, other) };
}

/** The current list, or a throw: an edit must never start from a failed read. */
async function readForEdit(relay: RelayClient, pubkey: string): Promise<ListRead> {
  const read = await readEmojiList(relay, pubkey);
  if (!read.ok) {
    throw new Error(
      'Could not read your current emoji list, so nothing was changed. ' +
        'Publishing now would have erased the rest of it.',
    );
  }
  return read;
}

/**
 * READ -> compute -> PUBLISH-WHOLE, shared by every edit below.
 *
 * `compute` never sees a failed read: that case throws here, before compute
 * runs, so there is no path from "the read failed" to "we published anyway."
 */
async function editList(
  signer: SignerInterface,
  relay: RelayClient,
  pubkey: string,
  compute: (read: ListRead) => EditResult,
): Promise<EditResult> {
  const read = await readForEdit(relay, pubkey);
  const result = compute(read);
  if (!result.ok) return result;

  // signAndPublish -> publishOrThrow: throws when zero relays accept, so a
  // publish that looks like it succeeded but reached nobody is impossible to
  // mistake for a saved change.
  await signAndPublish(signer, relay, { kind: EMOJI_LIST_KIND, content: '', tags: result.tags });
  return result;
}

export async function addUnicodeEmoji(
  signer: SignerInterface,
  relay: RelayClient,
  native: string,
  shortcode: string,
): Promise<EditResult> {
  const pubkey = await signer.getPublicKey();
  return editList(signer, relay, pubkey, (read) => listAfterAddUnicode(read, native, shortcode));
}

export async function addCustomEmoji(
  signer: SignerInterface,
  relay: RelayClient,
  shortcode: string,
  url: string,
): Promise<EditResult> {
  const pubkey = await signer.getPublicKey();
  return editList(signer, relay, pubkey, (read) => listAfterAddCustom(read, shortcode, url));
}

export async function addEmojiSet(
  signer: SignerInterface,
  relay: RelayClient,
  coord: SetCoordinate,
): Promise<EditResult> {
  const pubkey = await signer.getPublicKey();
  return editList(signer, relay, pubkey, (read) => listAfterAddSet(read, coord));
}

export async function removeEmojiSet(
  signer: SignerInterface,
  relay: RelayClient,
  coord: SetCoordinate,
): Promise<EditResult> {
  const pubkey = await signer.getPublicKey();
  return editList(signer, relay, pubkey, (read) => listAfterRemoveSet(read, coord));
}

/**
 * Upload `file` to our own Blossom and add it as a custom entry.
 *
 * An upload is public at once, so the file, the name and the list are all
 * checked before it (R2). When the icon is not saved after all, that is said.
 * Failures throw, like every other add* function's, for the caller to show.
 */
export async function addUploadedEmoji(
  signer: SignerInterface,
  relay: RelayClient,
  shortcode: string,
  file: File,
): Promise<EditResult> {
  const checked = checkIconFile(file);
  if (!checked.ok) return checked;
  let clean: File;
  try {
    // A photo can carry the place it was taken, and an icon is public.
    const { bytes, type } = stripImageMetadata(new Uint8Array(await file.arrayBuffer()));
    clean = new File([bytes as BlobPart], 'icon', { type });
  } catch {
    return { ok: false, reason: 'unreadable' };
  }

  // Anything that can be refused is refused before the picture is public.
  const pubkey = await signer.getPublicKey();
  const planned = await readForEdit(relay, pubkey);
  const allowed = listAfterAddCustom(planned, shortcode, 'https://not-uploaded-yet');
  if (!allowed.ok) return allowed;

  const uploaded = await getBlossom().upload(signer, clean);
  let result: EditResult;
  try {
    result = await addCustomEmoji(signer, relay, shortcode, uploaded.url);
    if (result.ok) return result;
  } catch (err) {
    const why = err instanceof Error ? err.message : 'The change was not saved.';
    if (err instanceof PublishTimeoutError) throw new Error(`${why} The picture is on Cloistr's server either way.`, { cause: err });
    throw new Error(why + leftBehind(uploaded), { cause: err });
  }
  // The name was taken by another device between the check and the save.
  const left = leftBehind(uploaded);
  if (left) throw new Error(REFUSAL_MESSAGE[result.reason] + left);
  return result;
}

/**
 * What to add when the icon was not saved but its picture is public. Space deletes
 * no files, not even this one: that belongs to Stash alone.
 */
function leftBehind(uploaded: BlobDescriptor): string {
  // It was there before, so nothing new was made public.
  if (uploaded.created === undefined) return '';
  return ` The picture itself is on Cloistr's server and public at ${uploaded.url}, but not in your list. Adding it again uses the same one.`;
}

export async function removeEmojiEntry(
  signer: SignerInterface,
  relay: RelayClient,
  shortcode: string,
): Promise<EditResult> {
  const pubkey = await signer.getPublicKey();
  return editList(signer, relay, pubkey, (read) => listAfterRemove(read, shortcode));
}

export async function moveEmojiEntry(
  signer: SignerInterface,
  relay: RelayClient,
  shortcode: string,
  direction: 'up' | 'down',
): Promise<EditResult> {
  const pubkey = await signer.getPublicKey();
  return editList(signer, relay, pubkey, (read) => listAfterMove(read, shortcode, direction));
}
