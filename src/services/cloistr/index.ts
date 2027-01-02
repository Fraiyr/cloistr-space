/**
 * @fileoverview Cloistr service clients
 * Blossom media uploads and Docs. Files in Stash are shown by Stash itself
 * (components/integrations/StashEmbedFrame): Space has no client for them.
 */

export { BlossomClient, getBlossom, cdnUrl } from './blossom';
export type { BlobDescriptor, UploadProgressCallback } from './blossom';

export { useFileUpload } from './useFileUpload';
export type { UploadState, UseFileUploadReturn, UploadOptions } from './useFileUpload';


export { DocsClient, getDocs } from './docs';

export { useDocs } from './useDocs';

export { useMirrorSign } from './useMirrorSign';
export type { MirrorMap, MirrorStatus } from './useMirrorSign';
