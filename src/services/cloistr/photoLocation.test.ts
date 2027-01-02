import { describe, it, expect, vi } from 'vitest';
import { checkPhoto } from './photoLocation';
import { OTHER, SECRET, photoBytes } from '../social/__fixtures__/photos';

const file = (base64: string, name = 'IMG_1.jpg', type = 'image/jpeg') => new File([photoBytes(base64) as BlobPart], name, { type });

describe('checkPhoto', () => {
  it.each([
    ['a GPS position', SECRET.jpeg],
    ['a GPS position in a PNG', SECRET.png],
    ['a GPS position in a WebP', SECRET.webp],
    ['only a city, in the press format', OTHER.cityOnly],
    ['a place in XMP', OTHER.xmpPlace],
    ['a place in the video of a live photo', OTHER.liveVideo],
  ])('finds %s, and the clean copy no longer has it', async (_what, base64) => {
    const check = await checkPhoto(file(base64));
    if (check.kind !== 'location') throw new Error(check.kind);
    expect(check.clean).toMatchObject({ name: 'IMG_1.jpg', type: 'image/jpeg' });
    expect(await checkPhoto(check.clean)).toEqual({ kind: 'fine' });
  });

  it('finds a place hidden in one frame of an animation', async () => {
    const t = (s: string) => [...s].map((c) => c.charCodeAt(0));
    const le = (n: number) => [n & 255, (n >> 8) & 255, (n >> 16) & 255, 0];
    const chunk = (type: string, data: number[]) => [...t(type), ...le(data.length), ...data, ...(data.length % 2 ? [0] : [])];
    const webp = (inFrame: number[]) => {
      const body = [...t('WEBP'), ...chunk('VP8X', new Array(10).fill(0)), ...chunk('ANMF', [...new Array(16).fill(7), ...chunk('VP8L', [1, 2, 3, 4]), ...inFrame])];
      return new File([Uint8Array.from([...t('RIFF'), ...le(body.length), ...body]) as BlobPart], 'a.webp', { type: 'image/webp' });
    };
    const check = await checkPhoto(webp(chunk('XMP ', t('exif:GPSLatitude="48,51N"'))));
    if (check.kind !== 'location') throw new Error(check.kind);
    expect(await check.clean.text()).not.toContain('GPS');
    expect(await checkPhoto(webp([]))).toEqual({ kind: 'fine' });
  });

  it.each([['a photo that names the phone and not the place', OTHER.plainPhoto], ['a screenshot', OTHER.screenshot]])(
    'leaves %s alone',
    async (_what, base64) => expect(await checkPhoto(file(base64))).toEqual({ kind: 'fine' }),
  );

  it.each([
    ['damaged details', file(OTHER.damaged)],
    ['compressed details', file(OTHER.compressedText)],
    ['a format Space cannot read', new File(['ftypheic'], 'IMG_1.HEIC', { type: 'image/heic' })],
    ['the same, from a browser that does not know it', new File(['ftypheic'], 'IMG_1.HEIC')],
    ['half a photo', new File([photoBytes(OTHER.plainPhoto).subarray(0, 200) as BlobPart], 'a.jpg', { type: 'image/jpeg' })],
  ])('says it does not know for %s', async (_what, f) => expect(await checkPhoto(f)).toEqual({ kind: 'unknown' }));

  it('does not even open other files', async () => {
    const doc = new File(['GPSLatitude'], 'notes.txt', { type: 'text/plain' });
    const read = vi.spyOn(doc, 'arrayBuffer');
    expect(await checkPhoto(doc)).toEqual({ kind: 'fine' });
    expect(await checkPhoto(new File(['<svg/>'], 'a.svg', { type: 'image/svg+xml' }))).toEqual({ kind: 'fine' });
    expect(read).not.toHaveBeenCalled();
  });
});
