/**
 * @fileoverview Takes everything out of a picture file that is not the picture:
 * where and when a photo was taken, the camera, the author, comments, embedded
 * previews and anything after the end of the image.
 *
 * Keeps a list of what is needed rather than removing what is known to be bad,
 * so a kind of metadata nobody thought of is dropped too. Works on the file
 * itself instead of redrawing it, which would lose animation and quality.
 */

type Out = Uint8Array[];

export interface StrippedImage {
  bytes: Uint8Array;
  type: string;
}

const ascii = (b: Uint8Array, at: number, n: number) => String.fromCharCode(...b.subarray(at, at + n));

function join(parts: Out): Uint8Array {
  const all = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    all.set(p, at);
    at += p.length;
  }
  return all;
}

/** Past the end of the file means it is cut short or not what it says. */
function take(b: Uint8Array, from: number, to: number): Uint8Array {
  if (to > b.length || to < from) throw new Error('Truncated image');
  return b.subarray(from, to);
}

const PNG_KEEP = new Set([
  'IHDR', 'PLTE', 'IDAT', 'IEND', 'tRNS', 'gAMA', 'cHRM', 'sRGB', 'iCCP', 'cICP', 'sBIT', 'bKGD', 'pHYs', 'acTL', 'fcTL', 'fdAT',
]);

function png(b: Uint8Array): Uint8Array {
  const view = new DataView(b.buffer, b.byteOffset, b.byteLength);
  const out: Out = [take(b, 0, 8)];
  for (let at = 8; ; ) {
    take(b, at, at + 8);
    const type = ascii(b, at + 4, 4);
    const chunk = take(b, at, at + 12 + view.getUint32(at));
    if (PNG_KEEP.has(type)) out.push(chunk);
    if (type === 'IEND') return join(out);
    at += chunk.length;
  }
}

/** 1 to 8, from the photo's own metadata: which way up it is shown. */
function orientation(exif: Uint8Array): number {
  try {
    const tiff = exif.subarray(6);
    const view = new DataView(tiff.buffer, tiff.byteOffset, tiff.byteLength);
    const little = ascii(tiff, 0, 2) === 'II';
    const ifd = view.getUint32(4, little);
    for (let i = 0; i < view.getUint16(ifd, little); i++) {
      const entry = ifd + 2 + i * 12;
      if (view.getUint16(entry, little) !== 0x0112) continue;
      const value = view.getUint16(entry + 8, little);
      return value >= 1 && value <= 8 ? value : 1;
    }
  } catch {
    // Damaged metadata; the picture itself may be fine.
  }
  return 1;
}

/** A metadata block that says which way up the photo is, and nothing else. */
const orientationOnly = (value: number) =>
  Uint8Array.from([
    0xff, 0xe1, 0, 34, 0x45, 0x78, 0x69, 0x66, 0, 0, // APP1, length, "Exif"
    0x4d, 0x4d, 0, 42, 0, 0, 0, 8, 0, 1, // big-endian, one entry
    0x01, 0x12, 0, 3, 0, 0, 0, 1, 0, value, 0, 0, // orientation
    0, 0, 0, 0,
  ]);

function jpeg(b: Uint8Array): Uint8Array {
  const out: Out = [take(b, 0, 2)];
  let at = 2;
  let turned = false;
  for (;;) {
    take(b, at, at + 2);
    if (b[at] !== 0xff) throw new Error('Not a JPEG marker');
    if (b[at + 1] === 0xff) {
      at++; // padding
      continue;
    }
    const marker = b[at + 1];
    if (marker === 0xd9) {
      out.push(take(b, at, at + 2));
      return join(out);
    }
    take(b, at, at + 4);
    const end = at + 2 + b[at + 2] * 256 + b[at + 3];
    const segment = take(b, at, end);
    const isApp = marker >= 0xe0 && marker <= 0xef;
    if (marker === 0xe1 && ascii(b, at + 4, 4) === 'Exif' && !turned) {
      const value = orientation(segment.subarray(4));
      if (value !== 1) {
        out.push(orientationOnly(value));
        turned = true;
      }
    }
    // Colour depends on these two; every other APP block and comment goes.
    const colour =
      (marker === 0xe2 && ascii(b, at + 4, 11) === 'ICC_PROFILE') || (marker === 0xee && ascii(b, at + 4, 5) === 'Adobe');
    if (colour || (!isApp && marker !== 0xfe)) out.push(segment);
    at = end;
    if (marker !== 0xda) continue;

    // The compressed picture runs to the next real marker.
    while (at + 1 < b.length && !(b[at] === 0xff && b[at + 1] !== 0 && !(b[at + 1] >= 0xd0 && b[at + 1] <= 0xd7))) at++;
    out.push(take(b, end, at));
  }
}

function gif(b: Uint8Array): Uint8Array {
  const table = (flags: number) => (flags & 0x80 ? 3 * 2 ** ((flags & 7) + 1) : 0);
  const blocksEnd = (from: number) => {
    let at = from;
    while (take(b, at, at + 1)[0] !== 0) at += 1 + b[at];
    return at + 1;
  };
  take(b, 0, 13);
  let at = 13 + table(b[10]);
  const out: Out = [take(b, 0, at)];
  for (;;) {
    const kind = take(b, at, at + 1)[0];
    if (kind === 0x3b) {
      out.push(take(b, at, at + 1));
      return join(out);
    }
    let end: number;
    let keep = true;
    if (kind === 0x2c) {
      take(b, at, at + 10);
      end = blocksEnd(at + 11 + table(b[at + 9]));
    } else if (kind === 0x21) {
      end = blocksEnd(at + 2);
      const loops = b[at + 1] === 0xff && ['NETSCAPE2.0', 'ANIMEXTS1.0'].includes(ascii(b, at + 3, 11));
      keep = b[at + 1] === 0xf9 || loops;
    } else {
      throw new Error('Not a GIF block');
    }
    const block = take(b, at, end);
    if (keep) out.push(block);
    at = end;
  }
}

const WEBP_KEEP = new Set(['VP8X', 'VP8 ', 'VP8L', 'ALPH', 'ANIM', 'ANMF', 'ICCP']);

/** One frame of an animation is a small container of its own, and can hide the same things. */
function webpFrame(frame: Uint8Array): Uint8Array {
  const view = new DataView(frame.buffer, frame.byteOffset, frame.byteLength);
  const end = 8 + view.getUint32(4, true);
  const out: Out = [take(frame, 0, 24).slice()];
  for (let at = 24; at < end; ) {
    take(frame, at, at + 8);
    const size = view.getUint32(at + 4, true);
    const chunk = take(frame, at, at + 8 + size + (size % 2));
    if (['ALPH', 'VP8 ', 'VP8L'].includes(ascii(frame, at, 4))) out.push(chunk);
    at += chunk.length;
  }
  const bytes = join(out);
  new DataView(bytes.buffer).setUint32(4, bytes.length - 8, true);
  return bytes;
}

function webp(b: Uint8Array): Uint8Array {
  const view = new DataView(b.buffer, b.byteOffset, b.byteLength);
  const total = 8 + view.getUint32(4, true);
  take(b, 0, total);
  const out: Out = [b.slice(0, 12)];
  for (let at = 12; at < total; ) {
    take(b, at, at + 8);
    const size = view.getUint32(at + 4, true);
    take(b, at, at + 8 + size);
    const chunk = b.slice(at, at + 8 + size + (size % 2));
    const type = ascii(b, at, 4);
    // Its header also lists which metadata follows: none, now.
    if (type === 'VP8X') chunk[8] &= ~0x0c;
    if (WEBP_KEEP.has(type)) out.push(type === 'ANMF' ? webpFrame(chunk) : chunk);
    at += chunk.length;
  }
  const bytes = join(out);
  new DataView(bytes.buffer).setUint32(4, bytes.length - 8, true);
  return bytes;
}

/** Throws when the file is not a whole PNG, JPEG, GIF or WebP: then nothing about it is known, so it must not be sent. */
export function stripImageMetadata(b: Uint8Array): StrippedImage {
  if (ascii(b, 0, 8) === '\x89PNG\r\n\x1a\n') return { bytes: png(b), type: 'image/png' };
  if (b[0] === 0xff && b[1] === 0xd8) return { bytes: jpeg(b), type: 'image/jpeg' };
  if (['GIF87a', 'GIF89a'].includes(ascii(b, 0, 6))) return { bytes: gif(b), type: 'image/gif' };
  if (ascii(b, 0, 4) === 'RIFF' && ascii(b, 8, 4) === 'WEBP') return { bytes: webp(b), type: 'image/webp' };
  throw new Error('Not a picture Space can read');
}
