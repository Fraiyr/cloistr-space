/**
 * @fileoverview Tests for NIP-51 emoji set parsing.
 *
 * The two-hop shape is the thing worth pinning: a kind:10030 with no `emoji`
 * tags is NOT an empty list, it is a list that points elsewhere, and treating
 * those as the same is the specific mistake this feature invites.
 */

import { describe, it, expect } from 'vitest';
import { nip19 } from 'nostr-tools';
import { SecretKeyPastedError } from '../nostr/identifiers';
import type { MirrorMap } from '../cloistr/useMirrorSign';
import {
  parseEmojiTags,
  parseDirectEmoji,
  parseSetCoordinates,
  parseEmojiSetInput,
  mergeEmoji,
  isRenderable,
  isManagedEmojiTag,
  isOwnFile,
  resolveIcon,
  reactionPayload,
  FALLBACK_EMOJI,
  EMOJI_SET_KIND,
  EMOJI_NATIVE_TAG,
  type EmojiEntry,
} from './emojiSets';

const PK = 'a'.repeat(64);
const OTHER = 'b'.repeat(64);

describe('parseEmojiTags', () => {
  it('reads shortcode and url', () => {
    expect(parseEmojiTags([['emoji', 'party', 'https://x.test/p.png']])).toEqual([
      { shortcode: 'party', url: 'https://x.test/p.png' },
    ]);
  });

  it('ignores non-emoji tags', () => {
    expect(parseEmojiTags([['p', PK], ['d', 'set'], ['emoji', 'ok', 'https://x.test/o.png']])).toEqual([
      { shortcode: 'ok', url: 'https://x.test/o.png' },
    ]);
  });

  it('skips tags missing a url', () => {
    // Half an entry can be neither rendered nor published correctly. Admitting
    // it just relocates the failure to the publish path.
    expect(parseEmojiTags([['emoji', 'lonely'], ['emoji', '', 'https://x.test/e.png']])).toEqual([]);
  });

  it('returns empty for a list with no emoji tags', () => {
    // Note what this does NOT mean: a kind:10030 whose emoji live in `a`-tagged
    // sets returns [] here and is not empty. See parseSetCoordinates.
    expect(parseEmojiTags([['a', `${EMOJI_SET_KIND}:${PK}:mine`]])).toEqual([]);
  });
});

describe('parseDirectEmoji', () => {
  it('reads unicode favourites from emoji_native tags', () => {
    expect(parseDirectEmoji([[EMOJI_NATIVE_TAG, 'fire', '🔥']])).toEqual([
      { shortcode: 'fire', native: '🔥' },
    ]);
  });

  it('reads both emoji_native and emoji tags, in the order they appear on the event', () => {
    // This is the property the editor's reorder feature depends on: grouping
    // by tag type instead of walking the array in order would make a reorder
    // invisible to the picker.
    const found = parseDirectEmoji([
      ['emoji', 'party', 'https://x.test/p.png'],
      [EMOJI_NATIVE_TAG, 'fire', '🔥'],
      ['emoji', 'wave', 'https://x.test/w.png'],
    ]);
    expect(found.map((e) => e.shortcode)).toEqual(['party', 'fire', 'wave']);
    expect(found[1]).toEqual({ shortcode: 'fire', native: '🔥' });
  });

  it('ignores a-pointers and unrecognised tags', () => {
    expect(
      parseDirectEmoji([
        ['a', `${EMOJI_SET_KIND}:${PK}:mine`],
        ['future_thing', 'whatever'],
      ]),
    ).toEqual([]);
  });

  it('skips an emoji_native tag missing its character, same as a malformed emoji tag', () => {
    expect(parseDirectEmoji([[EMOJI_NATIVE_TAG, 'lonely']])).toEqual([]);
  });
});

describe('isManagedEmojiTag', () => {
  it('accepts well-formed emoji and emoji_native tags', () => {
    expect(isManagedEmojiTag(['emoji', 'party', 'https://x.test/p.png'])).toBe(true);
    expect(isManagedEmojiTag([EMOJI_NATIVE_TAG, 'fire', '🔥'])).toBe(true);
  });

  it('rejects a-pointers, unknown tags, and malformed emoji tags', () => {
    expect(isManagedEmojiTag(['a', `${EMOJI_SET_KIND}:${PK}:mine`])).toBe(false);
    expect(isManagedEmojiTag(['future_thing', 'x'])).toBe(false);
    expect(isManagedEmojiTag(['emoji', 'lonely'])).toBe(false);
  });
});

describe('parseSetCoordinates', () => {
  it('extracts kind:30030 coordinates', () => {
    expect(parseSetCoordinates([['a', `${EMOJI_SET_KIND}:${PK}:mine`]])).toEqual([
      { kind: EMOJI_SET_KIND, pubkey: PK, identifier: 'mine' },
    ]);
  });

  it('ignores a-tags for other kinds', () => {
    // A kind:10030 can reference other kinds. Fetching those wastes a round
    // trip and yields events the picker cannot use.
    expect(parseSetCoordinates([['a', `30000:${PK}:people`]])).toEqual([]);
  });

  it('rejects a malformed pubkey', () => {
    expect(parseSetCoordinates([['a', `${EMOJI_SET_KIND}:short:mine`]])).toEqual([]);
  });

  it('tolerates a missing identifier', () => {
    expect(parseSetCoordinates([['a', `${EMOJI_SET_KIND}:${PK}`]])).toEqual([
      { kind: EMOJI_SET_KIND, pubkey: PK, identifier: '' },
    ]);
  });

  it('finds every set in a list', () => {
    const found = parseSetCoordinates([
      ['a', `${EMOJI_SET_KIND}:${PK}:one`],
      ['emoji', 'direct', 'https://x.test/d.png'],
      ['a', `${EMOJI_SET_KIND}:${OTHER}:two`],
    ]);

    expect(found.map((c) => c.identifier)).toEqual(['one', 'two']);
  });
});

describe('mergeEmoji', () => {
  it('keeps the first occurrence of a shortcode', () => {
    // Callers pass the user's own entries first, so a shortcode they defined is
    // not shadowed by a stranger's set that reuses the name.
    const mine: EmojiEntry[] = [{ shortcode: 'fire', url: 'https://mine.test/f.png' }];
    const theirs: EmojiEntry[] = [{ shortcode: 'fire', url: 'https://theirs.test/f.png' }];

    expect(mergeEmoji(mine, theirs)[0].url).toBe('https://mine.test/f.png');
  });

  it('concatenates distinct entries', () => {
    const merged = mergeEmoji(
      [{ shortcode: 'a', native: 'A' }],
      [{ shortcode: 'b', native: 'B' }],
      [{ shortcode: 'c', native: 'C' }]
    );

    expect(merged.map((e) => e.shortcode)).toEqual(['a', 'b', 'c']);
  });
});

describe('isRenderable', () => {
  it('accepts unicode entries', () => {
    expect(isRenderable({ shortcode: 'fire', native: '🔥' })).toBe(true);
  });

  it('rejects image-backed entries', () => {
    // This is the privacy gate. If it ever returns true for a url-only entry,
    // the picker starts fetching images from hosts strangers chose.
    expect(isRenderable({ shortcode: 'party', url: 'https://x.test/p.png' })).toBe(false);
  });

  it('rejects every fallback-shaped entry that lacks a glyph', () => {
    expect(FALLBACK_EMOJI.every(isRenderable)).toBe(true);
  });
});

const BLOSSOM = 'https://files.cloistr.xyz';
const OWN_URL = `https://files.cloistr.xyz/${'ab'.repeat(32)}`;
const STRANGER_URL = 'https://evil-stranger.test/x.png';

describe('isOwnFile', () => {
  it('is true only for the plain https address of a file on our server', () => {
    expect(isOwnFile(OWN_URL, BLOSSOM)).toBe(true);
    for (const url of [
      'https://files.cloistr.xyz/abc123',
      `${OWN_URL}.png`,
      `${OWN_URL}?w=9999`,
      `${OWN_URL}#x`,
      OWN_URL.replace('https', 'http'),
      OWN_URL.replace('://', '://me@'),
      OWN_URL.replace('.xyz/', '.xyz:8443/'),
      `https://files.cloistr.xyz/list/${'ab'.repeat(32)}`,
      `https://files.cloistr.xyz.evil.test/${'ab'.repeat(32)}`,
      STRANGER_URL,
      'not a url',
    ]) {
      expect(isOwnFile(url, BLOSSOM)).toBe(false);
    }
  });
});

describe('resolveIcon', () => {
  it("shows the user's own icon straight from our server", () => {
    expect(resolveIcon({ shortcode: 'mine', url: OWN_URL, mine: true }, new Map(), BLOSSOM)).toEqual({ kind: 'own', url: OWN_URL });
  });

  it("sends a stranger's icon through the mirror even when it is on our server", () => {
    expect(resolveIcon({ shortcode: 'big', url: OWN_URL }, new Map(), BLOSSOM)).toEqual({ kind: 'text' });
    const signed: MirrorMap = new Map([[OWN_URL, { state: 'ok', url: 'https://files.cloistr.xyz/media/mirror?u=y', expiresAt: 0 }]]);
    expect(resolveIcon({ shortcode: 'big', url: OWN_URL }, signed, BLOSSOM)).toMatchObject({ kind: 'mirrored' });
  });

  it('resolves a non-own entry mirrored "ok" to the mirrored url', () => {
    const entry: EmojiEntry = { shortcode: 'party', url: STRANGER_URL };
    const mirrorMap: MirrorMap = new Map([
      [STRANGER_URL, { state: 'ok', url: 'https://files.cloistr.xyz/media/mirror?u=x', expiresAt: 0 }],
    ]);
    expect(resolveIcon(entry, mirrorMap, BLOSSOM)).toEqual({
      kind: 'mirrored',
      url: 'https://files.cloistr.xyz/media/mirror?u=x',
    });
  });

  it('resolves to text for a non-own, non-mirrored entry', () => {
    const entry: EmojiEntry = { shortcode: 'party', url: STRANGER_URL };
    expect(resolveIcon(entry, new Map(), BLOSSOM)).toEqual({ kind: 'text' });
  });

  it('resolves to text for a unicode entry with no url', () => {
    const entry: EmojiEntry = { shortcode: 'fire', native: '🔥' };
    expect(resolveIcon(entry, new Map(), BLOSSOM)).toEqual({ kind: 'text' });
  });
});

describe('a set whose identifier holds colons', () => {
  it('is read back whole', () => {
    const address = `30030:${'b'.repeat(64)}:pack:v2:final`;
    expect(parseSetCoordinates([['a', address]])).toEqual([{ kind: 30030, pubkey: 'b'.repeat(64), identifier: 'pack:v2:final' }]);
    expect(parseEmojiSetInput(address)).toMatchObject({ ok: true, coord: { identifier: 'pack:v2:final' } });
  });
});

describe('parseEmojiSetInput', () => {
  const PUBKEY = 'a'.repeat(64);

  it('accepts a bare 30030:pubkey:identifier coordinate', () => {
    expect(parseEmojiSetInput(`${EMOJI_SET_KIND}:${PUBKEY}:party-pack`)).toEqual({
      ok: true,
      coord: { kind: EMOJI_SET_KIND, pubkey: PUBKEY, identifier: 'party-pack' },
    });
  });

  it('accepts an naddr for a kind:30030 set', () => {
    const naddr = nip19.naddrEncode({ kind: EMOJI_SET_KIND, pubkey: PUBKEY, identifier: 'party-pack' });
    expect(parseEmojiSetInput(naddr)).toEqual({
      ok: true,
      coord: { kind: EMOJI_SET_KIND, pubkey: PUBKEY, identifier: 'party-pack' },
    });
  });

  it('accepts the same naddr behind a nostr: URI', () => {
    const naddr = nip19.naddrEncode({ kind: EMOJI_SET_KIND, pubkey: PUBKEY, identifier: 'party-pack' });
    expect(parseEmojiSetInput(`nostr:${naddr}`)).toEqual({
      ok: true,
      coord: { kind: EMOJI_SET_KIND, pubkey: PUBKEY, identifier: 'party-pack' },
    });
  });

  it('refuses a bare coordinate for the wrong kind as wrong-kind, not invalid-set', () => {
    expect(parseEmojiSetInput(`30000:${PUBKEY}:people`)).toEqual({ ok: false, reason: 'wrong-kind' });
  });

  it('refuses an naddr for the wrong kind as wrong-kind', () => {
    const naddr = nip19.naddrEncode({ kind: 1, pubkey: PUBKEY, identifier: 'x' });
    expect(parseEmojiSetInput(naddr)).toEqual({ ok: false, reason: 'wrong-kind' });
  });

  it('refuses unparseable input as invalid-set', () => {
    expect(parseEmojiSetInput('not a link at all')).toEqual({ ok: false, reason: 'invalid-set' });
  });

  it('throws SecretKeyPastedError for an nsec rather than refusing quietly', () => {
    const nsec = nip19.nsecEncode(new Uint8Array(32).fill(1));
    expect(() => parseEmojiSetInput(nsec)).toThrow(SecretKeyPastedError);
  });
});

describe('reactionPayload', () => {
  it('reacts with the character for unicode', () => {
    expect(reactionPayload({ shortcode: 'fire', native: '🔥' })).toEqual({
      content: '🔥',
      tags: [],
    });
  });

  it('reacts with :shortcode: plus the emoji tag for custom', () => {
    // We decline to LOAD the image; we do not decline to publish it. NIP-25
    // lets the receiving client render it from this tag, so the user loses
    // nothing by our refusing to fetch.
    expect(reactionPayload({ shortcode: 'party', url: 'https://x.test/p.png' })).toEqual({
      content: ':party:',
      tags: [['emoji', 'party', 'https://x.test/p.png']],
    });
  });

  it('omits the tag when there is no url to point at', () => {
    expect(reactionPayload({ shortcode: 'bare' })).toEqual({ content: ':bare:', tags: [] });
  });
});
