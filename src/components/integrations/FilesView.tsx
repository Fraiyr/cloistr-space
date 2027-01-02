/**
 * @fileoverview The /files page: Stash's own file list, in a frame.
 *
 * Only Stash can show a sealed drive, whose names and sizes no server knows;
 * Space never holds the key to it. So Space lists nothing itself here. The
 * frame is for looking; adding and sorting files happens in Stash.
 */

import { config } from '@/config/environment';
import { StashEmbedFrame } from './StashEmbedFrame';

export function FilesView() {
  return (
    <div className="flex h-full flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h1 className="text-xl font-semibold text-cloistr-light">Files</h1>
        <a
          href={config.driveApiUrl}
          target="_blank"
          rel="noopener noreferrer"
          className="inline-flex min-h-[44px] items-center rounded-lg bg-cloistr-primary px-4 text-sm font-medium text-cloistr-primary-fg hover:bg-cloistr-primary/90"
        >
          Upload or organise in Stash
        </a>
      </div>
      <StashEmbedFrame mode="browse" />
    </div>
  );
}
