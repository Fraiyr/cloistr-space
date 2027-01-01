/**
 * @fileoverview A person's or a project's picture, or their initials.
 *
 * Straight from their host only for people whose media loads by itself (see
 * strangerMedia.ts). For anyone else only the copy on Cloistr's own server, and
 * initials until there is one. Never direct.
 */

import { useEffect, useState, type ReactNode } from 'react';
import { useMirrorSign } from '@/services/cloistr/useMirrorSign';
import { useLoadsMediaOf } from '@/services/social/strangerMedia';
import { isPublicHttps } from '@/services/social/publicUrl';

interface Props {
  /** Who chose the picture: the person, or for a project whoever wrote its details. */
  pubkey: string;
  name: string;
  picture?: string;
  /** Size and text classes, e.g. "h-10 w-10 text-sm". */
  className: string;
  /** Rounded corners instead of a circle, for a project. */
  square?: boolean;
  /** Instead of the initials. */
  fallback?: ReactNode;
}

export function Avatar(props: Props) {
  const direct = useLoadsMediaOf(props.pubkey);
  if (!isPublicHttps(props.picture)) return <Face {...props} />;
  return direct ? <Face {...props} src={props.picture} /> : <MirroredFace {...props} picture={props.picture} />;
}

function MirroredFace({ picture, ...props }: Props & { picture: string }) {
  const { sign, mirrorMap } = useMirrorSign();
  useEffect(() => {
    void sign([picture]);
  }, [picture, sign]);
  const copy = mirrorMap.get(picture);
  return <Face {...props} src={copy?.state === 'ok' ? copy.url : undefined} />;
}

function Face({ name, className, src, square, fallback }: Omit<Props, 'picture'> & { src?: string }) {
  const [failed, setFailed] = useState<string | null>(null);
  const shape = square ? 'rounded-lg' : 'rounded-full';
  if (src && failed !== src) {
    return (
      <img
        src={src}
        alt=""
        loading="lazy"
        referrerPolicy="no-referrer"
        onError={() => setFailed(src)}
        className={`${shape} object-cover ${className}`}
      />
    );
  }
  return (
    <div className={`flex items-center justify-center ${shape} bg-cloistr-primary/20 font-medium text-cloistr-primary ${className}`}>
      {fallback ?? (name || '??').slice(0, 2).toUpperCase()}
    </div>
  );
}
