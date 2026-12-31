/**
 * @fileoverview One custom icon, shown as a picture only through our mirror.
 *
 * A custom icon's url points at whoever uploaded it. Loading it directly would
 * tell that host every viewer's IP, so the picture comes from the copy on
 * Cloistr's file server (useMirrorSign). Until that copy is ready -- or if
 * mirroring is off, refused or unreachable -- the icon shows as `:name:` text.
 * The original url is never put in an <img>.
 */

import { useEffect } from 'react';
import { useMirrorSign } from '@/services/cloistr/useMirrorSign';

interface CustomEmojiProps {
  shortcode: string;
  url: string;
  /** Size classes for the picture, e.g. "h-5 w-5". */
  className?: string;
}

export function CustomEmoji({ shortcode, url, className = 'h-5 w-5' }: CustomEmojiProps) {
  const { sign, mirrorMap } = useMirrorSign();
  const result = mirrorMap.get(url);

  useEffect(() => {
    void sign([url]);
  }, [sign, url]);

  if (result?.state === 'ok') {
    return (
      <img
        referrerPolicy="no-referrer"
        src={result.url}
        alt={`:${shortcode}:`}
        title={`:${shortcode}:`}
        className={`inline-block rounded object-contain align-middle ${className}`}
        loading="lazy"
      />
    );
  }
  return <span>:{shortcode}:</span>;
}
