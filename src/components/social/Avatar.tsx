/**
 * @fileoverview A person's picture in a feed, or their initials.
 *
 * Straight from their host only for people whose media loads by itself (see
 * strangerMedia.ts). For anyone else only the copy on Cloistr's own server, and
 * initials until there is one. Never direct.
 */

import { useEffect, useState } from 'react';
import { useMirrorSign } from '@/services/cloistr/useMirrorSign';
import { useLoadsMediaOf } from '@/services/social/strangerMedia';

interface Props {
  pubkey: string;
  name: string;
  picture?: string;
  /** Size and text classes, e.g. "h-10 w-10 text-sm". */
  className: string;
}

export function Avatar(props: Props) {
  const direct = useLoadsMediaOf(props.pubkey);
  if (!props.picture) return <Face {...props} />;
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

function Face({ name, className, src }: Omit<Props, 'picture'> & { src?: string }) {
  const [failed, setFailed] = useState<string | null>(null);
  if (src && failed !== src) {
    return (
      <img
        src={src}
        alt=""
        loading="lazy"
        referrerPolicy="no-referrer"
        onError={() => setFailed(src)}
        className={`rounded-full object-cover ${className}`}
      />
    );
  }
  return (
    <div className={`flex items-center justify-center rounded-full bg-cloistr-primary/20 font-medium text-cloistr-primary ${className}`}>
      {(name || '??').slice(0, 2).toUpperCase()}
    </div>
  );
}
