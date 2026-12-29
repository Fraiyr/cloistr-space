/**
 * @fileoverview Click-to-load video card for YouTube and other named
 * video-sharing hosts (R4/R5).
 *
 * Nothing -- not even a thumbnail -- is requested from the video host until
 * the viewer clicks. A thumbnail is a request too: `i.ytimg.com` is not
 * `youtube.com`, but it is still a stranger's server learning a viewer opened
 * this post, so no thumbnail is fetched even for YouTube, where one is
 * trivially available.
 */

import { useState } from 'react';
import { displayUrl } from '@/services/social/noteContent';

interface Props {
  href: string;
  host: string;
  embedUrl?: string;
}

/**
 * Re-validated here, not just trusted from the classifier: nothing with an
 * unvalidated id may ever reach an iframe src.
 */
const YOUTUBE_NOCOOKIE_EMBED = /^https:\/\/www\.youtube-nocookie\.com\/embed\/[A-Za-z0-9_-]{11}$/;

export function VideoLinkPreview({ href, host, embedUrl }: Props) {
  const [state, setState] = useState<'card' | 'loaded'>('card');

  if (state === 'loaded') {
    if (embedUrl && YOUTUBE_NOCOOKIE_EMBED.test(embedUrl)) {
      return (
        <div className="aspect-video w-full overflow-hidden rounded-lg bg-black">
          <iframe
            src={embedUrl}
            title={host}
            // The site only, never which page. YouTube refuses to play an embed
            // that sends no referrer at all, so no-referrer is not an option.
            referrerPolicy="strict-origin"
            className="h-full w-full"
            allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture"
            allowFullScreen
          />
        </div>
      );
    }

    // No embed for this host (or an embed url that failed validation) --
    // clicking "watch" and leaving the app is an honest action the viewer
    // chose; an automatic background request was not.
    return (
      <a
        href={href}
        target="_blank"
        rel="noopener noreferrer nofollow"
        className="flex items-center gap-2 rounded-lg border border-cloistr-light/10 bg-cloistr-light/5 px-3 py-2.5 text-sm text-cloistr-primary hover:underline"
      >
        Watch on {host} ↗
      </a>
    );
  }

  return (
    <button
      type="button"
      onClick={() => setState('loaded')}
      className="flex w-full items-center gap-3 rounded-lg border border-cloistr-light/10 bg-cloistr-light/5 px-3 py-2.5 text-left hover:border-cloistr-primary/30 hover:bg-cloistr-light/10"
    >
      <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-md bg-cloistr-light/10">
        <svg className="h-4 w-4 text-cloistr-light/60" fill="currentColor" viewBox="0 0 24 24" aria-hidden="true">
          <path d="M8 5v14l11-7z" />
        </svg>
      </span>
      <span className="min-w-0 flex-1">
        <span className="block truncate text-sm font-medium text-cloistr-light">{host}</span>
        <span className="block truncate text-xs text-cloistr-light/50">{displayUrl(href)}</span>
      </span>
    </button>
  );
}
