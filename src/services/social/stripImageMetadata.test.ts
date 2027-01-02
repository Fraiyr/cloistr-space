/**
 * @fileoverview No upload says where a photo was taken. The files below were
 * made with a GPS position and the word SECRETPLACE in every place each format
 * can hold it, including after the end of the picture.
 */
import { describe, it, expect } from 'vitest';
import { stripImageMetadata } from './stripImageMetadata';
import { SECRET, photoBytes } from './__fixtures__/photos';

const FILES = SECRET;
const bytes = (name: keyof typeof FILES) => photoBytes(FILES[name]);
const text = (b: Uint8Array) => Array.from(b, (c) => String.fromCharCode(c)).join('');

describe('stripImageMetadata', () => {
  it.each(Object.keys(FILES) as (keyof typeof FILES)[])('%s: nothing but the picture is left', (name) => {
    const before = bytes(name);
    expect(text(before)).toContain('SECRETPLACE');
    const { bytes: after } = stripImageMetadata(before);
    expect(text(after)).not.toContain('SECRETPLACE');
    expect(text(after)).not.toMatch(/XMP|tEXt|iTXt/);
    // Doing it again finds nothing more to take.
    expect(stripImageMetadata(after).bytes).toEqual(after);
  });

  it.each(['jpeg', 'progressive', 'png', 'webpanim'] as const)('%s: still says which way up the photo is, and only that', (name) => {
    const after = text(stripImageMetadata(bytes(name)).bytes);
    // eslint-disable-next-line no-control-regex
    expect(after.match(/Exif\x00\x00|eXIf|EXIF/g)).toHaveLength(1);
    expect(after).toContain('\x01\x12\x00\x03\x00\x00\x00\x01\x00\x06');
  });

  it('keeps an animation moving and looping', () => {
    const after = text(stripImageMetadata(bytes('gif')).bytes);
    expect(after).toContain('NETSCAPE2.0');
    expect(after.split('\x21\xf9')).toHaveLength(3);
    expect(text(stripImageMetadata(bytes('webpanim')).bytes).split('ANMF')).toHaveLength(3);
  });

  it('looks inside the frames of an animated WebP too', () => {
    const t = (x: string) => [...x].map((c) => c.charCodeAt(0));
    const le = (n: number) => [n & 255, (n >> 8) & 255, 0, 0];
    const chunk = (name: string, d: number[]) => [...t(name), ...le(d.length), ...d, ...(d.length % 2 ? [0] : [])];
    const frame = chunk('ANMF', [...new Array(16).fill(7), ...chunk('VP8L', [1, 2, 3]), ...chunk('EXIF', t('SECRETPLACE'))]);
    const body = [...t('WEBP'), ...chunk('VP8X', new Array(10).fill(0)), ...frame, ...frame];
    const { bytes: after } = stripImageMetadata(Uint8Array.from([...t('RIFF'), ...le(body.length), ...body]));
    const kept = chunk('ANMF', [...new Array(16).fill(7), ...chunk('VP8L', [1, 2, 3])]);
    const want = [...t('WEBP'), ...chunk('VP8X', new Array(10).fill(0)), ...kept, ...kept];
    expect([...after]).toEqual([...t('RIFF'), ...le(want.length), ...want]);
  });

  it('goes by what the file is, not what it is called', () => {
    expect(stripImageMetadata(bytes('png')).type).toBe('image/png');
    expect(stripImageMetadata(bytes('webp')).type).toBe('image/webp');
  });

  it('refuses a file it cannot read to the end', () => {
    for (const name of Object.keys(FILES) as (keyof typeof FILES)[]) {
      expect(() => stripImageMetadata(bytes(name).subarray(0, 60))).toThrow();
    }
    expect(() => stripImageMetadata(new Uint8Array(10))).toThrow();
    expect(() => stripImageMetadata(new Uint8Array())).toThrow();
  });
});
