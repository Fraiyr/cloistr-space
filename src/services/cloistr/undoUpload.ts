/**
 * @fileoverview Take back a file this very upload just put on our server.
 *
 * The only delete in Space. Nobody has seen the address yet, and it refuses
 * anything the server already held or might have held, so it can never remove a
 * file someone keeps (their Stash included).
 */

import { config } from '@/config/environment';
import type { SignerInterface } from '../headless';
import { blossomAuthHeader, type BlobDescriptor } from './upload';

export async function undoUpload(signer: SignerInterface, uploaded: BlobDescriptor): Promise<void> {
  if (uploaded.created !== true) throw new Error('Not a file this upload created.');
  const response = await fetch(`${config.blossomApiUrl.replace(/\/$/, '')}/${uploaded.sha256}`, {
    method: 'DELETE',
    headers: { Authorization: await blossomAuthHeader(signer, 'delete', uploaded.sha256) },
  });
  if (!response.ok && response.status !== 404) throw new Error(`The server refused (${response.status}).`);
}
