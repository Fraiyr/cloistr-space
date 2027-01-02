/**
 * @fileoverview Parse note content into renderable segments.
 *
 * Note content is a plain string authored by a stranger and delivered by a
 * relay. It is the most untrusted input in the app, so this module's job is to
 * decide what each fragment IS, and to refuse anything it cannot vouch for.
 *
 * WHY A PARSER RATHER THAN dangerouslySetInnerHTML: the obvious way to make
 * links clickable is to build an HTML string. That hands script execution to
 * whoever wrote the note. Nothing here emits HTML; it emits a typed list that
 * React renders as elements, so a malicious note is at worst ugly.
 *
 * SCHEME ALLOWLIST, NOT DENYLIST. Only http and https survive. `javascript:`,
 * `data:` and `vbscript:` are the obvious attacks, but the reason to allowlist
 * is the ones nobody has thought of -- a denylist is a list of attacks you have
 * already heard about.
 */

import type { MediaAttachment } from '@/types/social';

const SCHEME_OK = /^https?:\/\//i;

/** Extensions we will render inline. */
const IMAGE_EXT = /\.(jpe?g|png|gif|webp|avif|bmp|svg)(\?|#|$)/i;
const VIDEO_EXT = /\.(mp4|webm|ogg|mov|m4v)(\?|#|$)/i;

/**
 * A Blossom blob address with no extension: the whole path is one sha256.
 *
 * Whole path, not "contains a hash": a block explorer's /tx/<hash> is a page.
 * Checked by shape alone, because asking the host what the file is would
 * already be contacting a stranger's server.
 */
const BLOSSOM_HASH_PATH = /^\/[0-9a-f]{64}$/i;

/**
 * NIP-19 entities, with or without a `nostr:` prefix.
 *
 * Bech32 is [023456789acdefghjklmnpqrstuvwxyz] -- no b, i, o or 1 in the data
 * part -- so this cannot run past the end of an identifier into ordinary prose.
 */
const NOSTR_ENTITY = /(?:nostr:)?((?:npub|nprofile|note|nevent|naddr)1[023456789acdefghjklmnpqrstuvwxyz]+)/gi;

/** A URL, stopping before trailing punctuation that is almost certainly prose. */
const URL_PATTERN = /https?:\/\/[^\s<>"']+/gi;

/** `#tag`, not preceded by a word character so `C#` and `#1` behave. */
const HASHTAG = /(^|\s)#([\p{L}\p{N}_-]{1,64})/gu;

/** A bare NIP-19 id, the part njump.me/primal.net wrap in a path segment. */
const WRAPPED_NOSTR_ID = /^(npub|nprofile|note|nevent|naddr)1[023456789acdefghjklmnpqrstuvwxyz]+$/i;

/**
 * njump.me/<id> or primal.net/e|p/<id> wrap a NIP-19 id in an ordinary-looking
 * URL (R8). Extracted here, before the generic link classification, so the
 * rest of the pipeline treats it exactly like a bare `nostr:` reference --
 * EntityView does not know or care that the id arrived wrapped in a URL.
 *
 * Exact hostname match only (primal.net also answers on www): `njump.me.evil.com` and `www.njump.me` are not
 * this host, by design -- a wrapper host gets to decide what it wraps, and a
 * look-alike domain is not that host.
 */
function wrappedEntityId(host: string, pathname: string): string | null {
  if (host === 'njump.me') {
    const id = pathname.slice(1).split('/')[0];
    return WRAPPED_NOSTR_ID.test(id) ? id : null;
  }
  if (host === 'primal.net' || host === 'www.primal.net') {
    const [kind, id] = pathname.slice(1).split('/');
    return (kind === 'e' || kind === 'p') && id && WRAPPED_NOSTR_ID.test(id) ? id : null;
  }
  return null;
}

/**
 * Video-sharing hosts that get a click-to-load card instead of a bare link
 * (R4/R5). Nothing -- not even a thumbnail -- is requested from any of these
 * until the viewer clicks; a thumbnail is a stranger's server learning a
 * viewer opened this post just as much as the full page would be.
 */
interface VideoHost {
  label: string;
  test: (host: string) => boolean;
  /** Only YouTube gets an actual embed; the rest link out on click. */
  embed: boolean;
}

const VIDEO_HOSTS: VideoHost[] = [
  { label: 'YouTube video', test: (h) => h === 'youtu.be' || h === 'youtube.com' || h.endsWith('.youtube.com'), embed: true },
  { label: 'Vimeo video', test: (h) => h === 'vimeo.com' || h.endsWith('.vimeo.com'), embed: false },
  { label: 'Rumble video', test: (h) => h === 'rumble.com' || h.endsWith('.rumble.com'), embed: false },
  { label: 'Odysee video', test: (h) => h === 'odysee.com' || h.endsWith('.odysee.com'), embed: false },
  { label: 'Twitch', test: (h) => h === 'twitch.tv' || h.endsWith('.twitch.tv'), embed: false },
];

/** 11 characters of [A-Za-z0-9_-] -- anything else is not a real YouTube video id, and must never reach an iframe src. */
const YOUTUBE_ID = /^[A-Za-z0-9_-]{11}$/;

/** Null for a channel, playlist, or any other YouTube URL that names no single video. */
function extractYouTubeId(url: URL): string | null {
  if (url.hostname.toLowerCase() === 'youtu.be') {
    const id = url.pathname.slice(1).split('/')[0];
    return YOUTUBE_ID.test(id) ? id : null;
  }
  const v = url.searchParams.get('v');
  if (v && YOUTUBE_ID.test(v)) return v;
  const embed = url.pathname.match(/^\/(?:embed|shorts|live)\/([^/?#]+)/);
  return embed && YOUTUBE_ID.test(embed[1]) ? embed[1] : null;
}

/**
 * Cloistr's own subdomains (R9), keyed by the FULL hostname so
 * `evil-cloistr.xyz` and `docs.cloistr.xyz.evil.com` never match -- only the
 * exact string wins.
 */
const CLOISTR_SERVICES: Record<string, { label: string; icon: string }> = {
  'pages.cloistr.xyz': { label: 'Cloistr Pages', icon: 'file-text' },
  'stash.cloistr.xyz': { label: 'Stash', icon: 'folder' },
  'tasks.cloistr.xyz': { label: 'Tasks', icon: 'check-square' },
  'docs.cloistr.xyz': { label: 'Docs', icon: 'file' },
  'files.cloistr.xyz': { label: 'Files', icon: 'paperclip' },
  'drive.cloistr.xyz': { label: 'Drive', icon: 'hard-drive' },
};

export type Segment =
  | { type: 'text'; value: string }
  | { type: 'link'; href: string; label: string }
  /** `guessed`: only the URL's shape says image, so a failed load is not "a broken picture". */
  | { type: 'image'; src: string; guessed?: true }
  | { type: 'video'; src: string }
  | { type: 'entity'; id: string }
  | { type: 'hashtag'; tag: string }
  /** YouTube/Vimeo/Rumble/Odysee/Twitch. `embedUrl` is set only when the id was validated (YouTube). */
  | { type: 'video-embed'; href: string; host: string; embedUrl?: string }
  /** One of Cloistr's own subdomains. Built from the URL string alone -- nothing fetched. */
  | { type: 'cloistr'; href: string; label: string; icon: string };

interface Match {
  start: number;
  end: number;
  segment: Segment;
}

/** True for a URL we are willing to put in an href or src. */
export function isSafeUrl(url: string): boolean {
  if (!SCHEME_OK.test(url)) return false;
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    // An unparseable URL is not one we should hand to the browser.
    return false;
  }
}

/**
 * Classify a safe URL by what it points at.
 *
 * The author's own description (the `m` field of an imeta tag) wins over the
 * URL: it is the only thing that can say an extensionless file is a video.
 */
export function classifyUrl(url: string, mimeType?: string): 'image' | 'video' | 'link' {
  if (mimeType?.startsWith('image/')) return 'image';
  if (mimeType?.startsWith('video/')) return 'video';
  if (IMAGE_EXT.test(url)) return 'image';
  if (VIDEO_EXT.test(url)) return 'video';
  if (mimeType) return 'link'; // described as something we do not show inline
  return isBareHash(url) ? 'image' : 'link';
}

/** A bare hash is probably an image, but may be a video, a PDF or ciphertext. */
function isBareHash(url: string): boolean {
  try {
    return BLOSSOM_HASH_PATH.test(new URL(url).pathname);
  } catch {
    return false;
  }
}

/** The media a post describes in its NIP-92 `imeta` tags. */
export function describedMedia(tags: string[][]): MediaAttachment[] {
  const media: MediaAttachment[] = [];
  for (const tag of tags) {
    if (tag[0] !== 'imeta') continue;
    const url = tag.find((t) => t.startsWith('url '))?.slice(4).trim();
    if (!url || !isSafeUrl(url) || media.some((m) => m.url === url)) continue;
    media.push({ url, mimeType: tag.find((t) => t.startsWith('m '))?.slice(2).trim().toLowerCase() });
  }
  return media;
}

function urlSegment(url: string, mimeType?: string): Segment {
  const kind = classifyUrl(url, mimeType);
  if (kind === 'image') {
    return !mimeType && isBareHash(url) ? { type: 'image', src: url, guessed: true } : { type: 'image', src: url };
  }
  if (kind === 'video') {
    return { type: 'video', src: url };
  }

  // Not media (an image on files.cloistr.xyz already returned above -- an
  // extension or imeta tag wins over the hostname). Check the more specific
  // non-media card types before falling back to a plain link.
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return { type: 'link', href: url, label: displayUrl(url) };
  }
  const host = parsed.hostname.toLowerCase();

  const wrapped = wrappedEntityId(host, parsed.pathname);
  if (wrapped) return { type: 'entity', id: wrapped };

  const video = VIDEO_HOSTS.find((v) => v.test(host));
  if (video) {
    if (video.embed) {
      const id = extractYouTubeId(parsed);
      // A YouTube URL with no video id -- a channel, a playlist -- stays an
      // ordinary link; there is nothing to load on click.
      if (id) return { type: 'video-embed', href: url, host: video.label, embedUrl: `https://www.youtube-nocookie.com/embed/${id}` };
    } else {
      return { type: 'video-embed', href: url, host: video.label };
    }
  }

  const cloistr = CLOISTR_SERVICES[host];
  if (cloistr) return { type: 'cloistr', href: url, label: cloistr.label, icon: cloistr.icon };

  // twitter.com/x.com and every other ordinary page: the generic link card,
  // deliberately -- it already satisfies "label only, no fetch" (R6).
  return { type: 'link', href: url, label: displayUrl(url) };
}

/**
 * Trailing punctuation is almost always prose, not part of the URL.
 *
 * "see https://x.test/page." should link the page, not a URL ending in a full
 * stop. Closing brackets are only trimmed when unbalanced, so a URL that
 * legitimately contains parentheses -- Wikipedia does this constantly --
 * survives intact.
 */
function trimTrailingPunctuation(url: string): string {
  let end = url.length;

  while (end > 0) {
    const ch = url[end - 1];
    if ('.,;:!?'.includes(ch)) {
      end--;
      continue;
    }
    if (ch === ')' || ch === ']') {
      const open = ch === ')' ? '(' : '[';
      const slice = url.slice(0, end);
      const opens = slice.split(open).length - 1;
      const closes = slice.split(ch).length - 1;
      if (closes > opens) {
        end--;
        continue;
      }
    }
    break;
  }

  return url.slice(0, end);
}

/** Shorten a URL for display without hiding where it goes. */
export function displayUrl(url: string, max = 48): string {
  const stripped = url.replace(/^https?:\/\//i, '');
  return stripped.length <= max ? stripped : `${stripped.slice(0, max)}…`;
}

/**
 * Split note content into segments, in order.
 *
 * Overlapping matches are resolved by taking the EARLIEST, then the LONGEST.
 * Without that, a URL containing something that looks like a hashtag would be
 * torn in half and rendered as two broken pieces.
 *
 * `media` is what the post's imeta tags describe (see describedMedia). It is
 * the only other source of media, so each file is classified once, here. A
 * described file the text never mentions is added at the end.
 */
export function parseNoteContent(content: string, media: MediaAttachment[] = []): Segment[] {
  if (!content && media.length === 0) return [];

  const mimeByUrl = new Map(media.map((m) => [m.url, m.mimeType]));
  const inText = new Set<string>();
  const matches: Match[] = [];

  for (const m of content.matchAll(URL_PATTERN)) {
    const raw = trimTrailingPunctuation(m[0]);
    if (!isSafeUrl(raw)) continue;

    inText.add(raw);
    matches.push({
      start: m.index,
      end: m.index + raw.length,
      segment: urlSegment(raw, mimeByUrl.get(raw)),
    });
  }

  for (const m of content.matchAll(NOSTR_ENTITY)) {
    matches.push({
      start: m.index,
      end: m.index + m[0].length,
      segment: { type: 'entity', id: m[1] },
    });
  }

  for (const m of content.matchAll(HASHTAG)) {
    // m[1] is the leading space, which belongs to the surrounding text.
    const start = m.index + m[1].length;
    matches.push({
      start,
      end: start + m[2].length + 1,
      segment: { type: 'hashtag', tag: m[2] },
    });
  }

  matches.sort((a, b) => a.start - b.start || b.end - b.start - (a.end - a.start));

  const segments: Segment[] = [];
  let cursor = 0;

  for (const match of matches) {
    // Dropped rather than nested: a match inside another match has already been
    // rendered as part of it.
    if (match.start < cursor) continue;

    if (match.start > cursor) {
      segments.push({ type: 'text', value: content.slice(cursor, match.start) });
    }
    segments.push(match.segment);
    cursor = match.end;
  }

  if (cursor < content.length) {
    segments.push({ type: 'text', value: content.slice(cursor) });
  }

  for (const m of media) {
    if (inText.has(m.url) || !isSafeUrl(m.url)) continue;
    const segment = urlSegment(m.url, m.mimeType);
    if (segment.type === 'link' && segments.length > 0) segments.push({ type: 'text', value: '\n' });
    segments.push(segment);
  }

  return segments;
}

/**
 * Return the href of the first non-media link segment in the content, or null.
 *
 * Used by the note card to render a link preview without re-parsing the content
 * a second time in the component. Only link-type segments are returned; image
 * and video segments are rendered inline by the Media block and should not get
 * a duplicate card.
 */
export function firstLinkUrl(content: string, media: MediaAttachment[] = []): string | null {
  const segments = parseNoteContent(content, media);
  for (const s of segments) {
    if (s.type === 'link') return s.href;
  }
  return null;
}
