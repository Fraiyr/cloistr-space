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

const t = (s: string) => [...s].map((c) => c.charCodeAt(0));
const u32 = (n: number) => [(n >>> 24) & 255, (n >> 16) & 255, (n >> 8) & 255, n & 255];

describe('a PNG with its details written out as digits', () => {
  const chunk = (type: string, data: number[]) => [...u32(data.length), ...t(type), ...data, 0, 0, 0, 0];
  const png = (data: number[]) =>
    new File([Uint8Array.from([0x89, ...t('PNG\r\n\x1a\n'), ...chunk('IHDR', new Array(13).fill(1)), ...chunk('tEXt', data), ...chunk('IEND', [])])], 'a.png', { type: 'image/png' });
  const written = (name: string, bytes: number[], length = bytes.length) =>
    t(`Raw profile type ${name}\0\n${name}\n      ${length}\n${bytes.map((b) => b.toString(16).padStart(2, '0')).join('').replace(/(.{72})/g, '$1\n')}\n`);
  // Big-endian TIFF: one entry pointing at a GPS list that holds a latitude.
  const entry = (tag: number, value: number) => [tag >> 8, tag & 255, 0, 4, 0, 0, 0, 1, ...u32(value)];
  const exif = (tag: number) => [...t('Exif\0\0MM'), 0, 42, ...u32(8), 0, 1, ...entry(tag, 26), ...u32(0), 0, 1, ...entry(2, 0), ...u32(0)];

  it.each([
    ['a place', written('exif', exif(0x8825)), 'location'],
    ['a place in XMP', written('xmp', t('<x exif:GPSLatitude="48,51N"/>')), 'location'],
    ['a city in the press format', written('iptc', [0x1c, 2, 0x5a, 0, 5, ...t('Paris')]), 'location'],
    ['details without a place', written('exif', exif(0x0110)), 'fine'],
    ['something cut short', written('exif', exif(0x8825), 900), 'unknown'],
    ['something that is not digits', t('Raw profile type exif\0 what?'), 'unknown'],
  ])('%s', async (_what, data, kind) => expect((await checkPhoto(png(data))).kind).toBe(kind));
});

describe('videos and voice memos', () => {
  const box = (type: string, data: number[]) => [...u32(data.length + 8), ...t(type), ...data];
  const ftyp = box('ftyp', t('isom0000isom'));
  const track = (handler: string) => box('trak', box('hdlr', [...new Array(8).fill(0), ...t(handler), ...new Array(12).fill(0)]));
  const film = (moov: number[], { type = 'video/mp4', name = 'a.mp4', footage = t('\xa9xyz+48.8583GPSLatitude') } = {}) =>
    new File([Uint8Array.from([...ftyp, ...box('mdat', footage), ...box('moov', [...track('vide'), ...moov])])], name, { type });

  it.each([
    ['the place an iPhone writes', film(box('meta', t('com.apple.quicktime.location.ISO6709+48.8583+002.2945/')))],
    ['the place Android writes', film(box('udta', box('\xa9xyz', [0, 18, 0x15, 0xc7, ...t('+48.8583+002.2945/')])))],
    ['the place a 3GP holds', film(box('udta', box('loci', [0, 0, 0, 0, ...t('home')])), { type: 'video/3gpp', name: 'a.3gp' })],
    ['a track of positions', film(box('stsd', box('gpmd', [0, 0])))],
    ['a place in a preview picture', film(box('udta', [...photoBytes(SECRET.jpeg)]))],
    ['the same without a type from the browser', film(box('udta', box('\xa9xyz', t('+48'))), { type: '', name: 'a.MOV' })],
  ])('finds %s, and cannot take it out', async (_what, file) => expect(await checkPhoto(file)).toEqual({ kind: 'stays', what: 'video' }));

  it('finds it in a voice memo', async () =>
    expect(await checkPhoto(film(box('udta', box('\xa9xyz', t('+48'))), { type: 'audio/x-m4a', name: 'a.m4a' }))).toEqual({ kind: 'stays', what: 'recording' }));

  it('asks nothing about sound that has no field for it', async () => {
    for (const [name, type] of [['a.mp3', 'audio/mpeg'], ['a.aac', 'audio/aac'], ['a.ogg', 'audio/ogg']])
      expect(await checkPhoto(new File(['ID3GPSLatitude'], name, { type }))).toEqual({ kind: 'fine' });
  });

  it('asks nothing about a video that names no place, whatever the footage looks like', async () => expect(await checkPhoto(film([]))).toEqual({ kind: 'fine' }));

  it.each([
    ['running text, where drones write their position', film(track('sbtl'))],
    ['a kind Space cannot read', new File(['\x1a\x45\xdf\xa3webm....'], 'a.webm', { type: 'video/webm' })],
    ['half a video', new File([Uint8Array.from([...ftyp, ...box('mdat', new Array(50).fill(1)).slice(0, 30)])], 'a.mp4', { type: 'video/mp4' })],
    ['one without a description', new File([Uint8Array.from([...ftyp, ...box('mdat', [1])])], 'a.mp4', { type: 'video/mp4' })],
    ['an empty file', new File([], 'a.mp4', { type: 'video/mp4' })],
  ])('does not know for %s', async (_what, file) => expect(await checkPhoto(file)).toEqual({ kind: 'unknown', what: 'video' }));

  it('never reads the footage', async () => {
    const file = film([], { footage: new Array(5000).fill(1) });
    const read: number[] = [];
    const slice = file.slice.bind(file);
    file.slice = (a = 0, b = 0) => {
      read.push(b - a);
      return slice(a, b);
    };
    expect(await checkPhoto(file)).toEqual({ kind: 'fine' });
    expect(Math.max(...read)).toBeLessThan(200);
  });
});

describe('by any sign of what it is', () => {
  const t = (s: string) => [...s].map((c) => c.charCodeAt(0));
  const made = (bytes: number[], name: string, type = '') => new File([Uint8Array.from(bytes)], name, { type });
  const octets = 'application/octet-stream';

  it.each([
    ['called nothing in particular', file(SECRET.jpeg, 'home.jpg', octets)],
    ['with no telling name either', file(SECRET.jpeg, 'download', octets)],
    ['called a text', file(SECRET.jpeg, 'notes.txt', 'text/plain')],
    ['that is a PNG, with no telling name', file(SECRET.png, 'download', octets)],
  ])('a photo %s is still looked into', async (_what, f) => expect((await checkPhoto(f)).kind).toBe('location'));

  it.each([
    ['by its type', made([1, 2, 3], 'a', 'video/mp4')],
    ['by its name', made([1, 2, 3], 'party.MOV', octets)],
    ['by how it begins', made([0, 0, 0, 24, ...t('ftypisom....')], 'download')],
    ['a WebM', made([0x1a, 0x45, 0xdf, 0xa3, 1], 'a', octets)],
    ['an empty one', made([], 'a.webm')],
  ])('a video, %s, is left to the person', async (_what, f) => expect(await checkPhoto(f)).toEqual({ kind: 'unknown', what: 'video' }));

  it.each([
    ['a PDF', made(t('%PDF-1.7'), 'a.pdf', 'application/pdf')],
    ['an empty text', made([], 'a.txt', 'text/plain')],
  ])('%s is none of them', async (_what, f) => expect(await checkPhoto(f)).toEqual({ kind: 'fine' }));
});

describe('a place written out as text', () => {
  const t = (s: string) => [...s].map((c) => c.charCodeAt(0));
  const u32 = (n: number) => [0, 0, n >> 8, n & 255];
  const chunk = (type: string, data: number[]) => [...u32(data.length), ...t(type), ...data, 0, 0, 0, 0];

  it('as digits in a PNG, and then nothing behind them: Space does not know', async () => {
    const png = [0x89, ...t('PNG\r\n\x1a\n'), ...chunk('IHDR', new Array(13).fill(1)), ...chunk('tEXt', t('Raw profile type exif\0\nexif\n  4\n45786966\n')), ...chunk('IEND', [])];
    expect(await checkPhoto(new File([Uint8Array.from(png)], 'a.png', { type: 'image/png' }))).toEqual({ kind: 'unknown' });
  });

  it('in two bytes a letter: found, and taken out', async () => {
    const plain = [...photoBytes(OTHER.plainPhoto)];
    const xmp = [...t('http://ns.adobe.com/xap/1.0/\0'), ...t('<x exif:GPSLatitude="51,30N"/>').flatMap((c) => [c, 0])];
    const check = await checkPhoto(new File([Uint8Array.from([...plain.slice(0, 2), 0xff, 0xe1, 0, xmp.length + 2, ...xmp, ...plain.slice(2)])], 'a.jpg', { type: 'image/jpeg' }));
    if (check.kind !== 'location') throw new Error(check.kind);
    expect((await check.clean.text()).replace(/\0/g, '')).not.toContain('GPS');
  });
});
