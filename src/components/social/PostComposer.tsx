/**
 * @fileoverview The form for a post: text and up to four pictures.
 *
 * A picture in a post is public, like any uploaded file. One that says where it
 * was taken is shown with that, and the place is removed unless the person keeps
 * it (see photoLocation.ts). Whatever fails, text and pictures stay.
 */

import { useEffect, useRef, useState, type ChangeEvent } from 'react';
import { useCompose } from '@/services/social';
import { PhotoLocationNotice } from '@/components/common/PhotoLocationNotice';
import { checkPhoto, type PhotoCheck } from '@/services/cloistr/photoLocation';

const MAX_PICTURES = 4;
/** What every browser shows. Asked for these, an iPhone converts its own format. */
const TYPES = ['image/jpeg', 'image/png', 'image/gif', 'image/webp'];

interface Picture {
  file: File;
  check: PhotoCheck;
  keepOriginal: boolean;
}

export function PostComposer({ onPosted }: { onPosted: () => void }) {
  const { post, isPosting, error, canPost } = useCompose();
  const [text, setText] = useState('');
  const [pictures, setPictures] = useState<Picture[]>([]);
  const [refused, setRefused] = useState<string | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const disabled = !canPost || isPosting;

  const choose = async (e: ChangeEvent<HTMLInputElement>) => {
    const chosen = [...(e.target.files ?? [])];
    e.target.value = ''; // so the same one can be chosen again
    const fit = chosen.filter((f) => TYPES.includes(f.type));
    const added = await Promise.all(fit.map(async (file) => ({ file, check: await checkPhoto(file), keepOriginal: false })));
    const room = MAX_PICTURES - pictures.length;
    setRefused(
      fit.length < chosen.length
        ? 'Only JPEG, PNG, GIF and WebP pictures can be added.'
        : added.length > room
          ? `A post can have ${MAX_PICTURES} pictures.`
          : null,
    );
    setPictures((prev) => [...prev, ...added].slice(0, MAX_PICTURES));
  };

  const send = async () => {
    if (disabled || (!text.trim() && pictures.length === 0)) return;
    try {
      await post(text, {
        media: pictures.map((p) => p.file),
        keepOriginal: pictures.filter((p) => p.keepOriginal).map((p) => p.file),
      });
    } catch {
      return; // useCompose says why
    }
    setText('');
    setPictures([]);
    setRefused(null);
    onPosted();
  };

  return (
    <div className="rounded-lg border border-cloistr-light/10 bg-cloistr-light/5 p-4">
      <textarea
        value={text}
        onChange={(e) => setText(e.target.value)}
        placeholder="What's on your mind?"
        rows={3}
        disabled={disabled}
        className="w-full resize-none rounded-lg border border-cloistr-light/10 bg-transparent p-3 text-sm text-cloistr-light placeholder-cloistr-light/40 focus:border-cloistr-primary focus:outline-none disabled:opacity-50"
      />
      {pictures.length > 0 && (
        <ul aria-label="Pictures in this post" className="mt-3 space-y-3">
          {pictures.map((p) => (
            <li key={`${p.file.name}:${p.file.lastModified}:${p.file.size}`}>
              <div className="mb-2 flex items-center gap-3">
                <Preview file={p.file} />
                <span className="min-w-0 flex-1 truncate text-sm text-cloistr-light/80">{p.file.name}</span>
                <button
                  onClick={() => setPictures((prev) => prev.filter((o) => o !== p))}
                  disabled={isPosting}
                  aria-label={`Remove ${p.file.name}`}
                  className="min-h-[44px] px-2 text-sm text-cloistr-light/60 hover:text-cloistr-light disabled:opacity-50"
                >
                  Remove
                </button>
              </div>
              <PhotoLocationNotice
                check={p.check}
                keepOriginal={p.keepOriginal}
                onKeepOriginal={(keep) => setPictures((prev) => prev.map((o) => (o === p ? { ...p, keepOriginal: keep } : o)))}
                disabled={isPosting}
              />
            </li>
          ))}
        </ul>
      )}
      {(error ?? refused) && (
        <p role="alert" className="mt-2 text-sm text-cloistr-error">
          {error ?? refused}
        </p>
      )}
      <div className="mt-3 flex items-center justify-between">
        <input ref={input} type="file" accept={TYPES.join(',')} multiple hidden aria-label="Pictures for this post" onChange={(e) => void choose(e)} />
        <button
          onClick={() => input.current?.click()}
          disabled={disabled || pictures.length >= MAX_PICTURES}
          aria-label="Add pictures"
          title={pictures.length >= MAX_PICTURES ? `A post can have ${MAX_PICTURES} pictures` : 'Add pictures'}
          className="flex h-11 w-11 items-center justify-center rounded-lg text-cloistr-light/60 hover:bg-cloistr-light/5 hover:text-cloistr-light disabled:opacity-50"
        >
          <svg className="h-5 w-5" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 16l4.586-4.586a2 2 0 012.828 0L16 16m-2-2l1.586-1.586a2 2 0 012.828 0L20 14m-6-6h.01M6 20h12a2 2 0 002-2V6a2 2 0 00-2-2H6a2 2 0 00-2 2v12a2 2 0 002 2z" />
          </svg>
        </button>
        <button
          onClick={() => void send()}
          disabled={disabled || (!text.trim() && pictures.length === 0)}
          className="rounded-lg bg-cloistr-primary px-4 py-2 text-sm font-medium text-cloistr-primary-fg hover:bg-cloistr-primary/90 disabled:opacity-50"
        >
          {isPosting ? 'Posting...' : 'Post'}
        </button>
      </div>
    </div>
  );
}

/** The chosen file itself, from this device. */
function Preview({ file }: { file: File }) {
  const img = useRef<HTMLImageElement>(null);
  useEffect(() => {
    const url = URL.createObjectURL(file);
    if (img.current) img.current.src = url;
    return () => URL.revokeObjectURL(url);
  }, [file]);
  return <img ref={img} alt="" referrerPolicy="no-referrer" className="h-16 w-16 shrink-0 rounded-lg object-cover" />;
}
