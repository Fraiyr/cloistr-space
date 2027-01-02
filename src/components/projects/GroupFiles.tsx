/**
 * @fileoverview Group files component
 * Displays files shared with a NIP-29 group
 */

import { OwnServerImage } from '@/components/common/OwnServerImage';
import { useState, useCallback, useRef } from 'react';
import { useGroupFiles, type GroupFile } from '@/services/groups/useGroupFiles';
import { useFileUpload } from '@/services/cloistr/useFileUpload';
import { checkPhoto, type PhotoCheck } from '@/services/cloistr/photoLocation';
import { PhotoLocationNotice } from '@/components/common/PhotoLocationNotice';
import { NotAMember, OutsidersLine, UnverifiableMembers } from './ProjectNotices';

interface GroupFilesProps {
  groupId: string;
}

export function GroupFiles({ groupId }: GroupFilesProps) {
  const { files, outsiders, unverifiable, isLoading, error, refresh } = useGroupFiles(groupId);
  const [showOutsiders, setShowOutsiders] = useState(false);
  const listed = showOutsiders ? [...files, ...outsiders].sort((a, b) => b.createdAt - a.createdAt) : files;
  const outside = new Set(outsiders.map((f) => f.id));
  const { upload, isUploading } = useFileUpload();
  const [uploadError, setUploadError] = useState<string | null>(null);

  // One after the other, in the order chosen: each is looked at, and one that says
  // where it was made waits for a decision. None is dropped for another.
  const waiting = useRef<File[]>([]);
  const running = useRef(false);
  const [left, setLeft] = useState(0);
  const [asking, setAsking] = useState<{ file: File; check: PhotoCheck; answer: (upload: boolean, keep: boolean) => void } | null>(null);
  const [keepOriginal, setKeepOriginal] = useState(false);

  const work = useCallback(async () => {
    if (running.current) return;
    running.current = true;
    const failed: string[] = [];
    for (let file = waiting.current.shift(); file; file = waiting.current.shift()) {
      const next = file;
      setLeft(waiting.current.length);
      const check = await checkPhoto(next);
      let keep = false;
      if (check.kind !== 'fine') {
        setKeepOriginal(false);
        const decided = await new Promise<{ upload: boolean; keep: boolean }>((answer) =>
          setAsking({ file: next, check, answer: (upload, keepIt) => answer({ upload, keep: keepIt }) }),
        );
        if (!decided.upload) {
          setAsking(null);
          continue;
        }
        keep = decided.keep;
      }
      // Upload with h-tag for group association. Null means it failed.
      const done = await upload(next, { publishMetadata: true, groupId, keepOriginal: keep });
      setAsking(null);
      if (done) refresh();
      else {
        failed.push(next.name);
        setUploadError(`${failed.map((name) => `"${name}"`).join(', ')} ${failed.length > 1 ? 'were' : 'was'} not uploaded. Try again.`);
      }
    }
    running.current = false;
  }, [upload, groupId, refresh]);

  const handleFileSelect = (e: React.ChangeEvent<HTMLInputElement>) => {
    const chosen = [...(e.target.files ?? [])];
    // Reset input, so the same file can be chosen again
    e.target.value = '';
    if (chosen.length === 0) return;
    if (!running.current) setUploadError(null);
    waiting.current.push(...chosen);
    setLeft(waiting.current.length);
    void work();
  };

  return (
    <div className="flex h-full flex-col">
      {/* Header with upload button */}
      <div className="flex items-center justify-between border-b border-cloistr-light/10 px-4 py-3">
        <h3 className="font-medium text-cloistr-light">Shared Files</h3>
        <label className="cursor-pointer rounded-lg bg-cloistr-primary px-3 py-1.5 text-sm font-medium text-cloistr-primary-fg hover:bg-cloistr-primary/90">
          <input
            type="file"
            multiple
            className="hidden"
            onChange={handleFileSelect}
            disabled={isUploading}
          />
          {isUploading ? 'Uploading...' : 'Upload'}
        </label>
      </div>

      {uploadError && (
        <div className="border-b border-cloistr-error/20 bg-cloistr-error/5 px-4 py-2">
          <p className="text-sm text-cloistr-error">{uploadError}</p>
        </div>
      )}

      {asking && (
        <div className="border-b border-cloistr-light/10 px-4 pt-3">
          <p className="mb-2 truncate text-sm font-medium text-cloistr-light">{asking.file.name}</p>
          {left > 0 && <p className="mb-2 text-xs text-cloistr-light/60">{left === 1 ? 'One more file' : `${left} more files`} after this one.</p>}
          <PhotoLocationNotice
            check={asking.check}
            keepOriginal={keepOriginal}
            onKeepOriginal={setKeepOriginal}
            disabled={isUploading}
          />
          <div className="mb-3 flex justify-end gap-3">
            <button
              onClick={() => asking.answer(false, false)}
              disabled={isUploading}
              className="min-h-[44px] rounded-md border border-cloistr-light/20 px-4 text-sm text-cloistr-light disabled:opacity-50"
            >
              Cancel
            </button>
            <button
              onClick={() => asking.answer(true, keepOriginal)}
              disabled={isUploading}
              className="min-h-[44px] rounded-md bg-cloistr-primary px-4 text-sm font-medium text-cloistr-primary-fg disabled:opacity-50"
            >
              {asking.check.kind === 'location' ? 'Upload photo' : 'Upload anyway'}
            </button>
          </div>
        </div>
      )}

      {unverifiable && <UnverifiableMembers />}

      {/* Files list */}
      <div className="flex-1 overflow-y-auto p-4">
        {!isLoading && !error && (
          <OutsidersLine count={outsiders.length} what="file" open={showOutsiders} onToggle={() => setShowOutsiders((v) => !v)} />
        )}
        {isLoading ? (
          <div className="space-y-3">
            {Array.from({ length: 4 }).map((_, i) => (
              <div key={i} className="flex animate-pulse items-center gap-3 rounded-lg border border-cloistr-light/10 p-3">
                <div className="h-10 w-10 rounded bg-cloistr-light/10" />
                <div className="flex-1 space-y-2">
                  <div className="h-4 w-1/2 rounded bg-cloistr-light/10" />
                  <div className="h-3 w-1/4 rounded bg-cloistr-light/10" />
                </div>
              </div>
            ))}
          </div>
        ) : error ? (
          <div className="flex h-full items-center justify-center">
            <div className="text-center">
              <p className="text-sm text-cloistr-error">{error}</p>
              <button
                onClick={refresh}
                className="mt-2 text-xs text-cloistr-primary underline hover:no-underline"
              >
                Try again
              </button>
            </div>
          </div>
        ) : listed.length === 0 ? (
          <div className="flex h-full items-center justify-center">
            <div className="text-center">
              <div className="mx-auto mb-4 flex h-12 w-12 items-center justify-center rounded-full bg-cloistr-light/10">
                <svg className="h-6 w-6 text-cloistr-light/40" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M7 21h10a2 2 0 002-2V9.414a1 1 0 00-.293-.707l-5.414-5.414A1 1 0 0012.586 3H7a2 2 0 00-2 2v14a2 2 0 002 2z" />
                </svg>
              </div>
              <p className="text-sm text-cloistr-light/60">No files shared yet</p>
              <p className="text-xs text-cloistr-light/30">Upload a file to share with the group</p>
            </div>
          </div>
        ) : (
          <div className="space-y-2">
            {listed.map((file) => (
              <FileRow key={file.id} file={file} notAMember={outside.has(file.id)} />
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

const ROW =
  'flex w-full items-center gap-3 rounded-lg border border-cloistr-light/10 bg-cloistr-light/5 p-3 text-left transition-colors hover:bg-cloistr-light/10';

function FileRow({ file, notAMember }: { file: GroupFile; notAMember: boolean }) {
  const [asking, setAsking] = useState(false);
  const isImage = file.mimeType?.startsWith('image/');
  const sizeStr = file.size ? formatFileSize(file.size) : undefined;
  const dateStr = new Date(file.createdAt * 1000).toLocaleDateString();

  const contents = (
    <>
      {/* Thumbnail or icon */}
      <OwnServerImage
        src={isImage && !notAMember ? file.thumbnail : undefined}
        alt=""
        className="h-10 w-10 shrink-0 rounded object-cover"
        otherwise={
        <div className="flex h-10 w-10 items-center justify-center rounded bg-cloistr-primary/10 text-cloistr-primary">
          <FileIcon mimeType={file.mimeType} />
        </div>
        }
      />

      {/* File info */}
      <div className="flex-1 min-w-0">
        <p className="truncate text-sm font-medium text-cloistr-light">
          {file.name || 'Untitled'}
        </p>
        <div className="flex items-center gap-2 text-xs text-cloistr-light/60">
          {sizeStr && <span>{sizeStr}</span>}
          {sizeStr && <span>-</span>}
          <span>{dateStr}</span>
          {notAMember && <NotAMember />}
          {file.elsewhere && <span className="truncate">- on {file.elsewhere}</span>}
        </div>
      </div>

      {/* Download icon */}
      <svg className="h-5 w-5 text-cloistr-light/40" fill="none" stroke="currentColor" viewBox="0 0 24 24">
        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 16v1a3 3 0 003 3h10a3 3 0 003-3v-1m-4-4l-4 4m0 0l-4-4m4 4V4" />
      </svg>
    </>
  );

  if (!file.elsewhere) {
    return (
      <a href={file.url} target="_blank" rel="noopener noreferrer" className={ROW}>
        {contents}
      </a>
    );
  }
  // On somebody else's server: say whose before going there.
  return (
    <div>
      <button onClick={() => setAsking((a) => !a)} aria-expanded={asking} className={ROW}>
        {contents}
      </button>
      {asking && (
        <div className="px-3 py-2 text-xs text-cloistr-light/70">
          <p>
            This file is on <strong className="break-all">{file.elsewhere}</strong>, not on Cloistr. Opening it shows that
            site your network address.
          </p>
          <a
            href={file.url}
            target="_blank"
            rel="noopener noreferrer"
            className="mt-1 inline-flex min-h-[44px] items-center break-all text-cloistr-primary underline hover:no-underline"
          >
            Open on {file.elsewhere}
          </a>
        </div>
      )}
    </div>
  );
}

function FileIcon({ mimeType }: { mimeType?: string }) {
  if (mimeType?.startsWith('image/')) {
    return (
      <svg className="h-5 w-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 16l4.586-4.586a2 2 0 012.828 0L16 16m-2-2l1.586-1.586a2 2 0 012.828 0L20 14m-6-6h.01M6 20h12a2 2 0 002-2V6a2 2 0 00-2-2H6a2 2 0 00-2 2v12a2 2 0 002 2z" />
      </svg>
    );
  }
  if (mimeType?.startsWith('video/')) {
    return (
      <svg className="h-5 w-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15 10l4.553-2.276A1 1 0 0121 8.618v6.764a1 1 0 01-1.447.894L15 14M5 18h8a2 2 0 002-2V8a2 2 0 00-2-2H5a2 2 0 00-2 2v8a2 2 0 002 2z" />
      </svg>
    );
  }
  if (mimeType?.startsWith('audio/')) {
    return (
      <svg className="h-5 w-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 19V6l12-3v13M9 19c0 1.105-1.343 2-3 2s-3-.895-3-2 1.343-2 3-2 3 .895 3 2zm12-3c0 1.105-1.343 2-3 2s-3-.895-3-2 1.343-2 3-2 3 .895 3 2zM9 10l12-3" />
      </svg>
    );
  }
  if (mimeType === 'application/pdf') {
    return (
      <svg className="h-5 w-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 12h6m-6 4h6m2 5H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586a1 1 0 01.707.293l5.414 5.414a1 1 0 01.293.707V19a2 2 0 01-2 2z" />
      </svg>
    );
  }
  // Default file icon
  return (
    <svg className="h-5 w-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M7 21h10a2 2 0 002-2V9.414a1 1 0 00-.293-.707l-5.414-5.414A1 1 0 0012.586 3H7a2 2 0 00-2 2v14a2 2 0 002 2z" />
    </svg>
  );
}

function formatFileSize(bytes: number): string {
  if (bytes < 1024) return bytes + ' B';
  if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + ' KB';
  if (bytes < 1024 * 1024 * 1024) return (bytes / (1024 * 1024)).toFixed(1) + ' MB';
  return (bytes / (1024 * 1024 * 1024)).toFixed(1) + ' GB';
}
