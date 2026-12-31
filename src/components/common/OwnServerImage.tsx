/**
 * @fileoverview A picture on Cloistr's own file server, and nothing else.
 *
 * For addresses that come from an event, such as a file's thumbnail: whoever
 * wrote it could name any host, and loading it tells that host who is looking.
 */
import { useState, type ReactNode } from 'react';
import { config } from '@/config/environment';

export function isOnOwnServer(address: string | undefined): address is string {
  try {
    return new URL(address ?? '').origin === new URL(config.blossomApiUrl).origin;
  } catch {
    return false;
  }
}

/** `otherwise`: shown for any other host, and when the picture does not load. */
export function OwnServerImage({ src, alt, className, otherwise }: { src?: string; alt: string; className: string; otherwise: ReactNode }) {
  const [failed, setFailed] = useState<string | null>(null);
  if (!isOnOwnServer(src) || failed === src) return <>{otherwise}</>;
  return (
    <img src={src} alt={alt} loading="lazy" referrerPolicy="no-referrer" onError={() => setFailed(src)} className={className} />
  );
}
