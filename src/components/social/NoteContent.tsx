/**
 * @fileoverview Render note content: images, links, mentions, hashtags.
 *
 * Posts were rendering as unformatted text with raw URLs. This turns them into
 * something readable, without ever handing control to whoever wrote the note.
 *
 * NOTHING HERE EMITS HTML. The obvious way to make links clickable is to build
 * an HTML string and use dangerouslySetInnerHTML, which hands script execution
 * to a stranger. parseNoteContent returns a typed list and React renders it as
 * elements, so a hostile note is at worst ugly.
 */

import { isPublicHttps } from '@/services/social/publicUrl';
import { useMemo, useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { parseNoteContent, displayUrl, type Segment } from '@/services/social/noteContent';
import { decodeIdentifier, profilePath, notePath, abbreviate } from '@/services/nostr';
import { useAuthorProfiles } from '@/services/profile/useAuthorProfiles';
import { VideoLinkPreview } from './VideoLinkPreview';
import { CloistrLinkCard } from './CloistrLinkCard';
import { QuoteCard } from './QuoteCard';
import type { MediaAttachment } from '@/types/social';

interface Props {
  content: string;
  /** Media the post's imeta tags describe (Note.media). */
  media?: MediaAttachment[];
  /** Show media as a small link instead of inline, for dense contexts. */
  compact?: boolean;
}

/**
 * Classes for note content laid over a card-wide "open this post" link: the
 * text lets clicks through to it, and anything interactive keeps its own.
 */
export const OVER_CARD_LINK =
  'relative z-10 pointer-events-none [&_a]:pointer-events-auto [&_img]:pointer-events-auto [&_video]:pointer-events-auto [&_button]:pointer-events-auto [&_iframe]:pointer-events-auto';

export function NoteContent({ content, media, compact = false }: Props) {
  const segments = useMemo(() => parseNoteContent(content, media), [content, media]);

  // Mentioned pubkeys, so an npub can render as a name instead of gibberish.
  const mentioned = useMemo(() => {
    const out: string[] = [];
    for (const s of segments) {
      if (s.type !== 'entity') continue;
      try {
        const decoded = decodeIdentifier(s.id);
        if (decoded?.type === 'profile') out.push(decoded.pubkey);
      } catch {
        // An unparseable entity renders as its own text. Never throws here --
        // decodeIdentifier throws only for nsec, which is caught below too.
      }
    }
    return out;
  }, [segments]);

  const profiles = useAuthorProfiles(mentioned);

  return (
    <div className="space-y-2">
      {/* whitespace-pre-wrap: line breaks are content the author chose, and
          collapsing them turns a structured post into a wall. break-words stops
          a long unbroken URL widening the card and then the page. */}
      <p className="whitespace-pre-wrap break-words text-sm text-cloistr-light">
        {segments.map((segment, i) => (
          <SegmentView key={i} segment={segment} profiles={profiles} compact={compact} />
        ))}
      </p>

      {!compact && <Media segments={segments} />}
      {!compact && <Cards segments={segments} />}
    </div>
  );
}

function SegmentView({
  segment,
  profiles,
  compact,
}: {
  segment: Segment;
  profiles: Map<string, { name?: string; displayName?: string }>;
  compact: boolean;
}) {
  switch (segment.type) {
    case 'text':
      return <>{segment.value}</>;

    case 'link':
      return (
        <a
          href={segment.href}
          target="_blank"
          // noopener: without it the opened page gets a handle on ours via
          // window.opener and can navigate it somewhere else.
          rel="noopener noreferrer nofollow"
          className="text-cloistr-primary hover:underline"
        >
          {segment.label}
        </a>
      );

    case 'hashtag':
      return (
        <Link to={`/t/${encodeURIComponent(segment.tag)}`} className="text-cloistr-primary hover:underline">
          #{segment.tag}
        </Link>
      );

    case 'entity':
      return <EntityView id={segment.id} profiles={profiles} compact={compact} />;

    // Media is pulled out below the text rather than rendered mid-sentence, so
    // it does not break the flow of a paragraph. A compact view has no media
    // block, so it names the file here: a post that is only a picture would
    // otherwise render as nothing at all.
    case 'image':
    case 'video':
      return compact ? (
        <a
          href={segment.src}
          target="_blank"
          rel="noopener noreferrer nofollow"
          className="text-cloistr-primary hover:underline"
        >
          {segment.type === 'image' ? '[picture]' : '[video]'}
        </a>
      ) : null;

    // Both are block-level cards (a <div>/<button>/<iframe> cannot nest
    // inside this component's <p>), so the real card renders in Cards below;
    // compact names the link here the same way image/video do above.
    case 'video-embed':
      return compact ? (
        <a href={segment.href} target="_blank" rel="noopener noreferrer nofollow" className="text-cloistr-primary hover:underline">
          {segment.host}
        </a>
      ) : null;

    case 'cloistr':
      return compact ? (
        <a href={segment.href} target="_blank" rel="noopener noreferrer nofollow" className="text-cloistr-primary hover:underline">
          {segment.label}
        </a>
      ) : null;

    default:
      return null;
  }
}

function EntityView({
  id,
  profiles,
  compact,
}: {
  id: string;
  profiles: Map<string, { name?: string; displayName?: string }>;
  compact: boolean;
}) {
  let decoded: ReturnType<typeof decodeIdentifier>;
  try {
    decoded = decodeIdentifier(id);
  } catch {
    // decodeIdentifier throws for an nsec. Someone pasting their key into a
    // NOTE has already published it, so there is nothing to protect here --
    // but we must not render it as a link, and must not crash the feed.
    return <span className="text-cloistr-error">[private key redacted]</span>;
  }

  if (decoded?.type === 'profile') {
    const p = profiles.get(decoded.pubkey);
    const name = p?.displayName || p?.name || abbreviate(id, 10);
    return (
      <Link to={profilePath(decoded.pubkey, decoded.relays)} className="text-cloistr-primary hover:underline">
        @{name}
      </Link>
    );
  }

  if (decoded?.type === 'event') {
    // Non-compact: a block-level QuoteCard, rendered in Cards below (it
    // cannot nest inside this component's <p>). Compact keeps the plain link.
    if (!compact) return null;
    return (
      <Link
        to={notePath(decoded.id, decoded.relays, decoded.author)}
        className="text-cloistr-primary hover:underline"
      >
        {abbreviate(id, 10)}
      </Link>
    );
  }

  // An naddr or something we do not route yet stays as text rather than
  // becoming a link to nowhere.
  return <span className="text-cloistr-light/60">{abbreviate(id, 10)}</span>;
}

function Media({ segments }: { segments: Segment[] }) {
  // Each file once, even when the text links it twice.
  const images = new Map(segments.flatMap((s) => (s.type === 'image' ? [[s.src, s.guessed === true] as const] : [])));
  const videos = [...new Set(segments.flatMap((s) => (s.type === 'video' && isPublicHttps(s.src) ? [s.src] : [])))];

  if (images.size === 0 && videos.length === 0) return null;

  return (
    <div className={`grid gap-2 ${images.size > 1 ? 'grid-cols-2' : 'grid-cols-1'}`}>
      {[...images].map(([src, guessed]) => (
        <RemoteImage key={src} src={src} guessed={guessed} />
      ))}
      {videos.map((src) => (
        <video key={src} src={src} controls preload="metadata" className="max-h-96 w-full rounded-lg bg-black" />
      ))}
    </div>
  );
}

/** True when a nostr: entity id decodes to an event (a quote), not a profile/naddr. */
function isQuoteEntity(id: string): boolean {
  try {
    return decodeIdentifier(id)?.type === 'event';
  } catch {
    return false;
  }
}

/**
 * Block-level cards (video embeds, Cloistr links, quote previews) rendered
 * below the text, same reason Media is: a <div>/<button>/<iframe> cannot
 * nest inside this component's <p>.
 */
function Cards({ segments }: { segments: Segment[] }) {
  const hasCards = segments.some(
    (s) => s.type === 'video-embed' || s.type === 'cloistr' || (s.type === 'entity' && isQuoteEntity(s.id))
  );
  if (!hasCards) return null;

  const items: ReactNode[] = segments.map((segment, i) => {
    if (segment.type === 'video-embed') {
      return <VideoLinkPreview key={i} href={segment.href} host={segment.host} embedUrl={segment.embedUrl} />;
    }
    if (segment.type === 'cloistr') {
      return <CloistrLinkCard key={i} href={segment.href} label={segment.label} icon={segment.icon} />;
    }
    if (segment.type === 'entity') {
      let decoded: ReturnType<typeof decodeIdentifier>;
      try {
        decoded = decodeIdentifier(segment.id);
      } catch {
        return null;
      }
      if (decoded?.type === 'event') {
        return <QuoteCard key={i} noteId={decoded.id} relayHints={decoded.relays} author={decoded.author} />;
      }
    }
    return null;
  });

  return <div className="space-y-2">{items}</div>;
}

function RemoteImage({ src, guessed }: { src: string; guessed: boolean }) {
  const [failed, setFailed] = useState(false);

  // A dead image host is ordinary -- one turned up in the operator's own
  // console tonight -- and a broken-image glyph with no explanation reads as
  // our bug. Say what happened and leave the URL reachable. When only the URL's
  // shape suggested a picture, it may never have been one: show a plain link.
  if (failed || !isPublicHttps(src)) {
    return (
      <a
        href={src}
        target="_blank"
        rel="noopener noreferrer nofollow"
        className="block rounded-lg border border-cloistr-light/10 bg-cloistr-light/5 p-3 text-xs text-cloistr-light/50 hover:text-cloistr-light/80"
      >
        {guessed || !failed ? displayUrl(src) : 'Image could not be loaded — open it directly'}
      </a>
    );
  }

  return (
    <img
      src={src}
      alt=""
      loading="lazy"
      // referrerPolicy: an image host should not learn which note the viewer is
      // reading. It cannot be stopped from seeing the IP, but the referrer is
      // free to withhold.
      referrerPolicy="no-referrer"
      onError={() => setFailed(true)}
      className="max-h-96 w-full rounded-lg object-contain"
    />
  );
}
