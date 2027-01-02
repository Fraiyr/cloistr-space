/**
 * @fileoverview NIP-51 emoji sets, resolved for the reaction picker.
 *
 * TWO HOPS, and this is the part that surprises people. kind:10030 (the user's
 * emoji list) does not usually contain the emoji. It contains `a` tags pointing
 * at kind:30030 sets, which hold them -- so a client that reads kind:10030,
 * finds no `emoji` tags, and concludes the user has none will be wrong for
 * almost everybody who has configured any.
 *
 * RENDERING POLICY: unicode is rendered; custom entries are shown as their
 * `:shortcode:` text and their images are NEVER fetched.
 *
 * That is a privacy decision, not a robustness one. NIP-51 sets are shared, so
 * a user's list routinely references sets published by strangers, and every
 * entry is an image URL on a host we do not control. Rendering them would fire
 * a request to each of those hosts at the moment the picker opens, disclosing
 * the user's IP -- and the fact that they were about to react -- to whoever
 * published the set. For a product whose pitch is escaping Big Tech, silently
 * loading third-party assets chosen by strangers is a regression against the
 * pitch. (Dead hosts are also a problem, but they are the visible symptom of
 * the smaller half.)
 *
 * Crucially this does NOT cost the user the feature. NIP-25 lets a reaction
 * carry `:shortcode:` as content plus a matching `["emoji", shortcode, url]`
 * tag, so we can publish a custom reaction faithfully -- other clients render
 * it from the tag -- while never loading the image ourselves. The two-hop
 * resolution therefore earns its keep even under a unicode-only picker.
 *
 * The upgrade path, when we want images, is to proxy them through our own
 * Blossom at files.cloistr.xyz, which we already run. That is separate work.
 *
 * OPERATOR'S OWN UNICODE FAVOURITES (emoji_native)
 *
 * NIP-51 only defines an `emoji` tag for CUSTOM (NIP-30) emoji -- shortcode
 * plus an image URL. There is no standard tag for "I like this unicode glyph,
 * put it near the top of my picker," so a kind:10030 editor that wants to let
 * the operator curate unicode favourites has to invent something.
 *
 * Reusing `emoji` for a unicode entry was considered and rejected. Every other
 * piece of this module keys the custom/unicode distinction off whether an
 * entry HAS a url (isRenderable, reactionPayload, the mirror-sign pipeline in
 * useMirrorSign) -- not off which tag name produced it. Writing
 * `['emoji', 'heart', '❤️']` would mean one of: teach every one of
 * those call sites to detect "this url is actually a glyph" (fragile, and the
 * detection would have to run forever, on every future caller), or accept that
 * such an entry gets silently handed to the mirror-sign flow, which expects an
 * http(s) image URL and would try to "resolve" a glyph as one.
 *
 * So this is a second, Cloistr-specific tag instead:
 *
 *   ['emoji_native', <shortcode>, <character>]
 *
 * on the user's OWN kind:10030 only -- never on a shared kind:30030 set, which
 * stays exactly what NIP-30 says it is. The format stays compatible with other
 * clients in the sense that matters: NIP-51 clients already have to skip tags
 * they don't recognise to parse a list written by a client ahead of them, so
 * an unrecognised `emoji_native` tag changes nothing about how another client
 * reads our `emoji` tags or our `a` pointers. It simply means other clients
 * don't (yet) show the unicode half of what we publish -- the same way we
 * don't show whatever private extension THEY might be writing today.
 */

import { decodeIdentifier } from '../nostr/identifiers';
import type { MirrorMap } from '../cloistr/useMirrorSign';

export const EMOJI_LIST_KIND = 10030;
export const EMOJI_SET_KIND = 30030;

export interface EmojiEntry {
  /** Bare shortcode, no surrounding colons. */
  shortcode: string;
  /** Image URL for custom emoji. Absent for unicode. Never fetched by us. */
  url?: string;
  /** The literal character, for unicode entries. */
  native?: string;
  /** From the user's own list, not a set or a post by someone else. */
  mine?: boolean;
}

/** A `30030:<pubkey>:<identifier>` coordinate from an `a` tag. */
export interface SetCoordinate {
  kind: number;
  pubkey: string;
  identifier: string;
}

/**
 * What we offer when the user has no kind:10030 at all, which is most people.
 *
 * An empty picker is indistinguishable from a broken one, and "you have no
 * emoji" is a strange thing to tell someone who never opted into a spec they
 * have not heard of.
 */
export const FALLBACK_EMOJI: EmojiEntry[] = [
  { shortcode: 'heart', native: '❤️' },
  { shortcode: '+1', native: '👍' },
  { shortcode: '-1', native: '👎' },
  { shortcode: 'joy', native: '😂' },
  { shortcode: 'thinking', native: '🤔' },
  { shortcode: 'fire', native: '🔥' },
  { shortcode: 'tada', native: '🎉' },
  { shortcode: 'eyes', native: '👀' },
  { shortcode: 'pray', native: '🙏' },
  { shortcode: 'rocket', native: '🚀' },
  { shortcode: 'zap', native: '⚡' },
  { shortcode: 'sad', native: '😢' },
];

/**
 * Read `["emoji", shortcode, url]` tags.
 *
 * Malformed tags are skipped rather than partially accepted: an entry with a
 * shortcode and no URL cannot be rendered OR published correctly, so admitting
 * it only moves the failure somewhere less obvious.
 */
export function parseEmojiTags(tags: string[][]): EmojiEntry[] {
  const out: EmojiEntry[] = [];

  for (const tag of tags) {
    if (tag[0] !== 'emoji') continue;
    const shortcode = tag[1];
    const url = tag[2];
    if (typeof shortcode !== 'string' || shortcode.length === 0) continue;
    if (typeof url !== 'string' || url.length === 0) continue;
    out.push({ shortcode, url });
  }

  return out;
}

/** The tag name for the operator's own unicode favourites. See the docblock above. */
export const EMOJI_NATIVE_TAG = 'emoji_native';

/** True for a well-formed `['emoji', shortcode, url]` tag. */
function isCustomEmojiTag(tag: string[]): boolean {
  return (
    tag[0] === 'emoji' &&
    typeof tag[1] === 'string' &&
    tag[1].length > 0 &&
    typeof tag[2] === 'string' &&
    tag[2].length > 0
  );
}

/** True for a well-formed `['emoji_native', shortcode, character]` tag. */
function isNativeEmojiTag(tag: string[]): boolean {
  return (
    tag[0] === EMOJI_NATIVE_TAG &&
    typeof tag[1] === 'string' &&
    tag[1].length > 0 &&
    typeof tag[2] === 'string' &&
    tag[2].length > 0
  );
}

/**
 * True for any direct-entry tag the emoji list editor manages.
 *
 * Exported so emojiListService can preserve everything ELSE (malformed
 * `emoji` tags, `a` pointers, and anything neither of us recognises) byte for
 * byte rather than re-deriving this module's idea of "well-formed" a second
 * time in a different file.
 */
export function isManagedEmojiTag(tag: string[]): boolean {
  return isCustomEmojiTag(tag) || isNativeEmojiTag(tag);
}

/**
 * Read a user's own direct entries -- both custom (`emoji`) and unicode
 * (`emoji_native`) -- in the order they appear on the event.
 *
 * This is NOT the same as `mergeEmoji(parseUnicode(tags), parseEmojiTags(tags))`:
 * that would group all unicode before all custom (or vice versa) regardless of
 * how the user ordered their list. The editor's reorder feature is only
 * visible to the picker if entries come back in tag order, so this walks the
 * tag array once and keeps whichever order is actually on the event.
 */
export function parseDirectEmoji(tags: string[][]): EmojiEntry[] {
  const out: EmojiEntry[] = [];

  for (const tag of tags) {
    if (isCustomEmojiTag(tag)) out.push({ shortcode: tag[1], url: tag[2], mine: true });
    else if (isNativeEmojiTag(tag)) out.push({ shortcode: tag[1], native: tag[2] });
  }

  return out;
}

/**
 * Parse a `kind:pubkey:identifier` coordinate string.
 *
 * Returns `'wrong-kind'` (not `null`) when the string is coordinate-shaped
 * with a well-formed pubkey but a kind other than 30030, so a caller that
 * wants to tell "not a coordinate at all" apart from "a coordinate for the
 * wrong kind" can -- the two deserve different plain-words refusals.
 */
function parseBareCoordinate(raw: string): SetCoordinate | 'wrong-kind' | null {
  const parts = raw.split(':');
  if (parts.length < 2) return null;
  // Everything after the second colon: an identifier may hold colons itself.
  const [kindStr, pubkey, ...identifier] = parts;
  const kind = Number(kindStr);
  if (!pubkey || pubkey.length !== 64 || !/^[0-9a-f]+$/i.test(pubkey) || Number.isNaN(kind)) return null;
  if (kind !== EMOJI_SET_KIND) return 'wrong-kind';
  // Relays compare letter by letter, and events carry keys in lower case.
  return { kind, pubkey: pubkey.toLowerCase(), identifier: identifier.join(':') };
}

/**
 * Read `a` tags that point at kind:30030 sets.
 *
 * Other `a` tags are ignored rather than assumed: a kind:10030 may reference
 * other kinds, and fetching those would be both wasted and confusing.
 */
export function parseSetCoordinates(tags: string[][]): SetCoordinate[] {
  const out: SetCoordinate[] = [];

  for (const tag of tags) {
    if (tag[0] !== 'a' || typeof tag[1] !== 'string') continue;
    const coord = parseBareCoordinate(tag[1]);
    if (coord && coord !== 'wrong-kind') out.push(coord);
  }

  return out;
}

/** Why a pasted set reference was refused. */
export type SetInputRefusal = 'invalid-set' | 'wrong-kind';

export type SetInputResult = { ok: true; coord: SetCoordinate } | { ok: false; reason: SetInputRefusal };

/**
 * Parse a user-pasted emoji-set reference: an naddr, a `nostr:` URI wrapping
 * one, or a bare `30030:<pubkey>:<identifier>` coordinate.
 *
 * Throws SecretKeyPastedError (from decodeIdentifier) if the input is an
 * nsec -- that case must never be swallowed into an ordinary refusal.
 */
export function parseEmojiSetInput(raw: string): SetInputResult {
  const trimmed = raw.trim();
  const bare = parseBareCoordinate(trimmed);
  if (bare === 'wrong-kind') return { ok: false, reason: 'wrong-kind' };
  if (bare) return { ok: true, coord: bare };

  const decoded = decodeIdentifier(trimmed);
  if (!decoded || decoded.type !== 'address') return { ok: false, reason: 'invalid-set' };
  if (decoded.kind !== EMOJI_SET_KIND) return { ok: false, reason: 'wrong-kind' };
  return { ok: true, coord: { kind: decoded.kind, pubkey: decoded.pubkey, identifier: decoded.identifier } };
}

/** True for the plain address of a file on our own server: https, `/<64 hex>`, nothing else. */
export function isOwnFile(url: string, blossomApiUrl: string): boolean {
  try {
    const { origin } = new URL(blossomApiUrl);
    return origin.startsWith('https://') && url.startsWith(`${origin}/`) && /^[0-9a-f]{64}$/.test(url.slice(origin.length + 1));
  } catch {
    return false; // an unparsable "url" is never ours
  }
}

/** How an icon entry may be shown: as our own picture, a mirrored one, or text. */
export type IconResolution =
  | { kind: 'own'; url: string }
  | { kind: 'mirrored'; url: string }
  | { kind: 'text' };

/**
 * The one place "is this safe to show as a picture" is decided. Used by
 * CustomEmoji, ReactionPicker and EmojiListEditor so none of them re-derives
 * the rule independently.
 *
 * Only the user's OWN icon is shown straight from our server. Anyone can put a
 * file there, up to 100 MB, so someone else's goes through the mirror, which
 * limits its size, like an icon from any other host.
 */
export function resolveIcon(entry: EmojiEntry, mirrorMap: MirrorMap, blossomApiUrl: string): IconResolution {
  if (!entry.url) return { kind: 'text' };
  if (entry.mine && isOwnFile(entry.url, blossomApiUrl)) return { kind: 'own', url: entry.url };
  const mirrored = mirrorMap.get(entry.url);
  if (mirrored?.state === 'ok') return { kind: 'mirrored', url: mirrored.url };
  return { kind: 'text' };
}

/**
 * Combine entries, first occurrence winning.
 *
 * Order is deliberate at the call site: the user's own direct tags come before
 * entries from sets they merely subscribe to, so a shortcode they defined
 * themselves is not shadowed by a stranger's set that happens to use the same
 * name.
 */
export function mergeEmoji(...groups: EmojiEntry[][]): EmojiEntry[] {
  const seen = new Set<string>();
  const out: EmojiEntry[] = [];

  for (const group of groups) {
    for (const entry of group) {
      if (seen.has(entry.shortcode)) continue;
      seen.add(entry.shortcode);
      out.push(entry);
    }
  }

  return out;
}

/** True for entries we will render as a glyph. */
export function isRenderable(entry: EmojiEntry): boolean {
  return typeof entry.native === 'string' && entry.native.length > 0;
}

/**
 * The NIP-25 content and tags for reacting with an entry.
 *
 * Unicode reacts with the character itself. A custom emoji reacts with
 * `:shortcode:` plus the emoji tag that tells the receiving client where the
 * image lives -- which is how we stay faithful to the spec while declining to
 * load that image ourselves.
 */
export function reactionPayload(entry: EmojiEntry): { content: string; tags: string[][] } {
  if (entry.native) {
    return { content: entry.native, tags: [] };
  }

  return {
    content: `:${entry.shortcode}:`,
    tags: entry.url ? [['emoji', entry.shortcode, entry.url]] : [],
  };
}

/**
 * The custom icon a kind:7 reaction carries, if any (NIP-30): content is
 * exactly `:shortcode:` and an `emoji` tag names that shortcode's image.
 * Returns null for unicode reactions, "+", and a `:name:` with no tag.
 */
export function reactionCustomEmoji(content: string, tags: string[][]): EmojiEntry | null {
  const m = /^:([A-Za-z0-9_-]+):$/.exec(content.trim());
  if (!m) return null;
  const tag = tags.find((t) => t[0] === 'emoji' && t[1] === m[1] && typeof t[2] === 'string' && t[2]);
  return tag ? { shortcode: m[1], url: tag[2] } : null;
}
