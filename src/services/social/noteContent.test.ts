/**
 * @fileoverview Tests for note content parsing.
 *
 * Note content is a plain string authored by a stranger and delivered by a
 * relay -- the most untrusted input in the app. The security cases here are not
 * hypothetical: this is the same class as the malformed `p` tag that crashed
 * the members panel, and as the 46 profiles found carrying `website` values
 * with no URL scheme.
 */

import { describe, it, expect } from 'vitest';
import { parseNoteContent, isSafeUrl, classifyUrl, displayUrl, describedMedia, firstLinkUrl } from './noteContent';

describe('isSafeUrl', () => {
  it('accepts http and https', () => {
    expect(isSafeUrl('https://example.test/a')).toBe(true);
    expect(isSafeUrl('http://example.test/a')).toBe(true);
  });

  it('REJECTS javascript:', () => {
    // The reason nothing here emits HTML. A note author must never be able to
    // put script in an href.
    expect(isSafeUrl('javascript:alert(1)')).toBe(false);
  });

  it('rejects data: and vbscript:', () => {
    expect(isSafeUrl('data:text/html,<script>alert(1)</script>')).toBe(false);
    expect(isSafeUrl('vbscript:msgbox')).toBe(false);
  });

  it('rejects schemes nobody thought of', () => {
    // The point of an allowlist. A denylist is a list of attacks you have
    // already heard about.
    expect(isSafeUrl('file:///etc/passwd')).toBe(false);
    expect(isSafeUrl('ftp://example.test')).toBe(false);
    expect(isSafeUrl('chrome://settings')).toBe(false);
  });

  it('rejects an unparseable URL', () => {
    expect(isSafeUrl('https://')).toBe(false);
    expect(isSafeUrl('not a url')).toBe(false);
  });
});

describe('classifyUrl', () => {
  it('recognises images, including with a query string', () => {
    expect(classifyUrl('https://x.test/a.jpg')).toBe('image');
    expect(classifyUrl('https://x.test/a.PNG?w=100')).toBe('image');
    expect(classifyUrl('https://x.test/a.webp#frag')).toBe('image');
  });

  it('recognises video', () => {
    expect(classifyUrl('https://x.test/a.mp4')).toBe('video');
  });

  it('treats anything else as a link', () => {
    expect(classifyUrl('https://x.test/article')).toBe('link');
    // A path segment that merely contains an extension-like string is not one.
    expect(classifyUrl('https://x.test/a.jpg.html')).toBe('link');
  });
});

describe('parseNoteContent', () => {
  it('returns plain text unchanged', () => {
    expect(parseNoteContent('just words')).toEqual([{ type: 'text', value: 'just words' }]);
  });

  it('preserves the text around a link', () => {
    const segments = parseNoteContent('see https://x.test/a now');

    expect(segments).toEqual([
      { type: 'text', value: 'see ' },
      { type: 'link', href: 'https://x.test/a', label: 'x.test/a' },
      { type: 'text', value: ' now' },
    ]);
  });

  it('renders an image URL as an image', () => {
    expect(parseNoteContent('https://x.test/cat.jpg')).toEqual([
      { type: 'image', src: 'https://x.test/cat.jpg' },
    ]);
  });

  it('does not swallow a trailing full stop into the URL', () => {
    // "see https://x.test/page." should link the page, not a URL ending in a
    // full stop that 404s.
    const segments = parseNoteContent('read https://x.test/page.');

    expect(segments[1]).toEqual({ type: 'link', href: 'https://x.test/page', label: 'x.test/page' });
    expect(segments[2]).toEqual({ type: 'text', value: '.' });
  });

  it('keeps balanced parentheses inside a URL', () => {
    // Wikipedia does this constantly. Trimming blindly would break every one.
    const url = 'https://en.wikipedia.test/wiki/Nostr_(protocol)';
    const segments = parseNoteContent(url);

    expect(segments).toEqual([{ type: 'link', href: url, label: displayUrl(url) }]);
  });

  it('trims an unbalanced closing bracket', () => {
    const segments = parseNoteContent('(see https://x.test/a)');

    expect(segments[1]).toMatchObject({ type: 'link', href: 'https://x.test/a' });
  });

  it('drops an unsafe URL rather than linking it', () => {
    // It stays as TEXT. Silently removing it would hide what the author wrote.
    const segments = parseNoteContent('click javascript:alert(1) here');

    expect(segments.every((s) => s.type === 'text')).toBe(true);
  });

  it('recognises hashtags', () => {
    const segments = parseNoteContent('about #nostr today');

    expect(segments[1]).toEqual({ type: 'hashtag', tag: 'nostr' });
  });

  it('does not treat a mid-word hash as a tag', () => {
    // "C#" and "issue#3" are not hashtags.
    expect(parseNoteContent('I write C#').every((s) => s.type === 'text')).toBe(true);
  });

  it('recognises nostr entities with and without the prefix', () => {
    const npub = 'npub1' + 'q'.repeat(58);
    expect(parseNoteContent(`hi nostr:${npub}`)[1]).toEqual({ type: 'entity', id: npub });
    expect(parseNoteContent(`hi ${npub}`)[1]).toEqual({ type: 'entity', id: npub });
  });

  it('does not run an entity match past its end into prose', () => {
    // Bech32 excludes b, i, o and 1 in the data part, so a following word
    // cannot be absorbed.
    const npub = 'npub1' + 'q'.repeat(58);
    const segments = parseNoteContent(`${npub} said hello`);

    expect(segments[0]).toEqual({ type: 'entity', id: npub });
    expect(segments[1]).toEqual({ type: 'text', value: ' said hello' });
  });

  it('does not tear a URL apart at something inside it that looks like a tag', () => {
    // The earliest-then-longest rule. Without it the URL would be split and
    // both halves rendered broken.
    const segments = parseNoteContent('https://x.test/a#section');

    expect(segments).toHaveLength(1);
    expect(segments[0]).toMatchObject({ type: 'link' });
  });

  it('handles several things in one note', () => {
    const segments = parseNoteContent('pic https://x.test/a.png and #tag and https://y.test/b');

    expect(segments.map((s) => s.type)).toEqual(['text', 'image', 'text', 'hashtag', 'text', 'link']);
  });

  it('preserves newlines as text', () => {
    // Line breaks are content. The renderer applies whitespace-pre-wrap.
    expect(parseNoteContent('one\n\ntwo')).toEqual([{ type: 'text', value: 'one\n\ntwo' }]);
  });

  it('returns nothing for empty content', () => {
    expect(parseNoteContent('')).toEqual([]);
  });

  it('survives content that is only punctuation', () => {
    expect(() => parseNoteContent('!!!???...')).not.toThrow();
  });
});

describe('displayUrl', () => {
  it('drops the scheme but keeps the host', () => {
    // The host is the part a reader needs to judge whether to click.
    expect(displayUrl('https://example.test/path')).toBe('example.test/path');
  });

  it('truncates a very long URL', () => {
    const long = `https://example.test/${'a'.repeat(200)}`;
    expect(displayUrl(long).length).toBeLessThan(60);
  });
});

describe('media the URL alone does not reveal', () => {
  const HASH = 'a'.repeat(64);

  it('shows an extensionless Blossom address as an image', () => {
    expect(classifyUrl(`https://files.test/${HASH}`)).toBe('image');
  });

  it('does not mistake a page whose path contains a hash for an image', () => {
    expect(classifyUrl(`https://explorer.test/tx/${HASH}`)).toBe('link');
    expect(classifyUrl(`https://files.test/${HASH}.pdf`)).toBe('link');
  });

  it("uses the author's imeta description for an extensionless file", () => {
    const url = 'https://cdn.test/watch/123';
    const media = describedMedia([['imeta', `url ${url}`, 'm video/mp4']]);
    expect(parseNoteContent(`look ${url}`, media)).toEqual([
      { type: 'text', value: 'look ' },
      { type: 'video', src: url },
    ]);
  });

  it('adds described media the text never mentions, and only once when it does', () => {
    const url = 'https://cdn.test/a.jpg';
    const media = describedMedia([['imeta', `url ${url}`, 'm image/jpeg']]);
    expect(parseNoteContent('', media)).toEqual([{ type: 'image', src: url }]);
    expect(parseNoteContent(url, media)).toEqual([{ type: 'image', src: url }]);
  });

  it('refuses an unsafe described URL', () => {
    expect(describedMedia([['imeta', 'url javascript:alert(1)', 'm image/png'], ['imeta']])).toEqual([]);
  });

  it('gives described media no link card', () => {
    const url = 'https://cdn.test/watch/123';
    expect(firstLinkUrl(url, [{ url, mimeType: 'image/png' }])).toBeNull();
  });
});

describe('video-sharing hosts (R4/R5)', () => {
  it('classifies a youtube.com watch URL as a video-embed with a validated id', () => {
    const url = 'https://www.youtube.com/watch?v=dQw4w9WgXcQ';
    expect(parseNoteContent(url)).toEqual([
      { type: 'video-embed', href: url, host: 'YouTube video', embedUrl: 'https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ' },
    ]);
  });

  it('classifies a youtu.be short link the same way', () => {
    const url = 'https://youtu.be/dQw4w9WgXcQ';
    expect(parseNoteContent(url)).toEqual([
      { type: 'video-embed', href: url, host: 'YouTube video', embedUrl: 'https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ' },
    ]);
  });

  it('rejects a video id that is not exactly 11 characters of [A-Za-z0-9_-]', () => {
    // Never let a malformed id anywhere near an iframe src.
    const url = 'https://www.youtube.com/watch?v=not-eleven-chars';
    expect(parseNoteContent(url)).toEqual([{ type: 'link', href: url, label: displayUrl(url) }]);
  });

  it('a YouTube link with no video id -- a channel -- stays an ordinary link', () => {
    const url = 'https://www.youtube.com/channel/UCabc123';
    expect(parseNoteContent(url)).toEqual([{ type: 'link', href: url, label: displayUrl(url) }]);
  });

  it('a YouTube playlist link stays an ordinary link', () => {
    const url = 'https://www.youtube.com/playlist?list=PLabc123';
    expect(parseNoteContent(url)).toEqual([{ type: 'link', href: url, label: displayUrl(url) }]);
  });

  it('classifies vimeo/rumble/odysee/twitch as a video-embed with no embed url', () => {
    for (const [url, label] of [
      ['https://vimeo.com/123456', 'Vimeo video'],
      ['https://rumble.com/v1abcde', 'Rumble video'],
      ['https://odysee.com/@someone/video', 'Odysee video'],
      ['https://www.twitch.tv/someone', 'Twitch'],
    ] as const) {
      expect(parseNoteContent(url)).toEqual([{ type: 'video-embed', href: url, host: label }]);
    }
  });
});

describe('njump.me / primal.net wrapping (R8)', () => {
  it('classifies an njump.me event link as an entity, not a webpage link', () => {
    const note = 'note1' + 'q'.repeat(58);
    expect(parseNoteContent(`https://njump.me/${note}`)).toEqual([{ type: 'entity', id: note }]);
  });

  it('classifies a primal.net event link (/e/<id>) as an entity', () => {
    const nevent = 'nevent1' + 'q'.repeat(58);
    expect(parseNoteContent(`https://primal.net/e/${nevent}`)).toEqual([{ type: 'entity', id: nevent }]);
  });

  it('classifies a www.primal.net event link (/e/<id>) as an entity', () => {
    const nevent = 'nevent1' + 'q'.repeat(58);
    expect(parseNoteContent(`https://www.primal.net/e/${nevent}`)).toEqual([{ type: 'entity', id: nevent }]);
  });

  it('classifies a primal.net profile link (/p/<id>) as an entity', () => {
    const npub = 'npub1' + 'q'.repeat(58);
    expect(parseNoteContent(`https://primal.net/p/${npub}`)).toEqual([{ type: 'entity', id: npub }]);
  });

  it('does not match a look-alike wrapper host', () => {
    const note = 'note1' + 'q'.repeat(58);
    const url = `https://njump.me.evil.com/${note}`;
    expect(parseNoteContent(url)).toEqual([{ type: 'link', href: url, label: displayUrl(url) }]);
  });

  it('does not treat an unrecognized njump.me path as an entity', () => {
    const url = 'https://njump.me/about';
    expect(parseNoteContent(url)).toEqual([{ type: 'link', href: url, label: displayUrl(url) }]);
  });
});

describe('Cloistr link cards (R9)', () => {
  it('classifies a docs.cloistr.xyz URL as a cloistr card', () => {
    const url = 'https://docs.cloistr.xyz/d/abc123';
    expect(parseNoteContent(url)).toEqual([{ type: 'cloistr', href: url, label: 'Docs', icon: 'file' }]);
  });

  it('matches every named subdomain', () => {
    const cases: Array<[string, string]> = [
      ['https://pages.cloistr.xyz/p/1', 'Cloistr Pages'],
      ['https://stash.cloistr.xyz/s/1', 'Stash'],
      ['https://tasks.cloistr.xyz/t/1', 'Tasks'],
      ['https://files.cloistr.xyz/f/1', 'Files'],
      ['https://drive.cloistr.xyz/f/1', 'Drive'],
    ];
    for (const [url, label] of cases) {
      expect(parseNoteContent(url)).toEqual([expect.objectContaining({ type: 'cloistr', label })]);
    }
  });

  it('does NOT match a look-alike hostname', () => {
    const evil = 'https://evil-cloistr.xyz/d/1';
    expect(parseNoteContent(evil)).toEqual([{ type: 'link', href: evil, label: displayUrl(evil) }]);

    const evil2 = 'https://docs.cloistr.xyz.evil.com/d/1';
    expect(parseNoteContent(evil2)).toEqual([{ type: 'link', href: evil2, label: displayUrl(evil2) }]);
  });

  it('an image on files.cloistr.xyz stays an image, not a cloistr card', () => {
    const url = 'https://files.cloistr.xyz/cat.jpg';
    expect(parseNoteContent(url)).toEqual([{ type: 'image', src: url }]);
  });
});

describe('twitter/x links are deliberately plain (R6)', () => {
  it('stays a generic link, not a special card -- this is the deliberate fallback, not an oversight', () => {
    const url = 'https://x.com/someone/status/123';
    expect(parseNoteContent(url)).toEqual([{ type: 'link', href: url, label: displayUrl(url) }]);
    expect(classifyUrl(url)).toBe('link');
  });
});
