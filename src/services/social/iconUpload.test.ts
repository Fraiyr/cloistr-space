/**
 * @fileoverview An upload is public the moment it lands, so nothing refused or
 * unsaved may leave a picture behind (review of !290). Real Blossom client;
 * only the network and relay are replaced.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { addUploadedEmoji } from './emojiListService';
import { undoUpload } from '../cloistr/undoUpload';
import { OK_GIF } from './__fixtures__/gif';

vi.mock('@/config/environment', () => ({ config: { blossomApiUrl: 'https://files.example' } }));
const ME = 'a'.repeat(64);
const signed: { kind: number; tags: string[][] }[] = [];
const signer = {
  getPublicKey: async () => ME,
  signEvent: async (e: { kind: number; tags: string[][] }) => {
    signed.push(e);
    return { ...e, id: 'i', sig: 's' };
  },
};
const DOG = ['emoji', 'dog', 'https://x.example/d.png'];
const relay = ({ answeredBy = 1, tags = [DOG], accepts = 1 as number | Error, later = undefined as string[][] | undefined } = {}) => {
  let reads = 0;
  return {
    read: async () => {
      const now = reads++ > 0 && later ? later : tags;
      return { events: [{ kind: 10030, pubkey: ME, created_at: 1, content: '', tags: now, id: 'x', sig: 's' }], answeredBy };
    },
    fetch: async () => [],
    publish: vi.fn(async () => {
      if (accepts instanceof Error) throw accepts;
      return accepts;
    }),
  };
};
let head: number | Error = 404;
let del = 200;
let calls: string[] = [];
beforeEach(() => {
  head = 404;
  del = 200;
  calls = [];
  signed.length = 0;
  vi.stubGlobal('fetch', async (url: string, o: { method: string; body?: Blob }) => {
    calls.push(o.method);
    if (o.method === 'HEAD') {
      if (head instanceof Error) throw head;
      return { ok: head === 200, status: head };
    }
    if (o.method === 'DELETE') return { ok: del < 300, status: del };
    return { ok: true, status: 200, text: async () => JSON.stringify({ url: url.replace('/upload', '/new') }) };
  });
});
const add = (code: string, r: ReturnType<typeof relay>) =>
  addUploadedEmoji(signer as never, r as never, code, new File([OK_GIF as BlobPart], 'me.gif', { type: 'image/gif' })).then(
    (v) => (v.ok ? 'saved' : v.reason),
    (e: Error) => e.message,
  );

describe('before the picture is public', () => {
  it.each([
    ['a name that cannot be used', 'my cat', relay(), 'invalid-shortcode'],
    ['a name already in the list', 'dog', relay(), 'duplicate-shortcode'],
    ['a list nobody could read', 'cat', relay({ answeredBy: 0 }), 'Could not read your current emoji list'],
  ])('%s is refused with nothing uploaded', async (_what, code, r, says) => {
    expect(await add(code, r)).toContain(says);
    expect(calls).toEqual([]);
    expect(r.publish).not.toHaveBeenCalled();
  });
});

describe('when the icon is not saved after all', () => {
  it('the picture is taken back', async () => {
    expect(await add('cat', relay({ accepts: 0 }))).toMatch(/^No relay accepted it[^]*connection\.$/);
    expect(calls).toEqual(['HEAD', 'PUT', 'DELETE']);
    expect(signed.at(-1)!.tags).toEqual(expect.arrayContaining([['t', 'delete'], ['x', expect.stringMatching(/^[0-9a-f]{64}$/)]]));
  });

  it('and when another device took the name meanwhile', async () => {
    expect(await add('cat', relay({ later: [['emoji', 'cat', 'https://x.example/c.png']] }))).toBe('duplicate-shortcode');
    expect(calls.at(-1)).toBe('DELETE');
  });

  it('it says so if the picture could not be taken back', async () => {
    del = 500;
    expect(await add('cat', relay({ accepts: 0 }))).toContain('is still public at https://files.example/new');
  });

  it('a picture the server already had is never deleted', async () => {
    head = 200;
    expect(await add('cat', relay({ accepts: 0 }))).toMatch(/No relay accepted it/);
    expect(calls).toEqual(['HEAD']);
  });

  it.each([['did not say', 503], ['could not be asked', new Error('offline')]])('nor one the server %s it had', async (_what, answer) => {
    head = answer;
    expect(await add('cat', relay({ accepts: 0 }))).toContain('is still public at');
    expect(calls).toEqual(['HEAD', 'PUT']);
  });

  it('it stays when the save may still arrive, or the icon would point at nothing', async () => {
    const { PublishTimeoutError } = await import('../headless');
    expect(await add('cat', relay({ accepts: new PublishTimeoutError(15000) }))).toMatch(/may still arrive[^]*The picture stays/);
    expect(calls).not.toContain('DELETE');
  });
});

it('saves a good one, and deletes nothing', async () => {
  expect(await add('cat', relay())).toBe('saved');
  expect(calls).toEqual(['HEAD', 'PUT']);
});

it('undoUpload refuses anything it is not sure this upload created', async () => {
  for (const created of [undefined, false]) {
    await expect(undoUpload(signer as never, { sha256: 'a', url: '', size: 1, mimeType: '', uploaded: 0, created })).rejects.toThrow();
  }
  expect(calls).toEqual([]);
});
