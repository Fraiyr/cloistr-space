/**
 * @fileoverview Just enough EXIF to answer two questions about a photo: which
 * way up is it, and does it say where it was taken. Throws on damaged data.
 */

interface Entry {
  tag: number;
  /** The value read as a 16-bit number. */
  short: number;
  /** The value read as a 32-bit number: for a sub-directory, where it starts. */
  long: number;
}

/** EXIF is a TIFF header with a list; some containers put "Exif" before it. */
export const tiffIn = (b: Uint8Array) => (b[0] === 0x45 && b[1] === 0x78 ? b.subarray(6) : b);

function directory(at: number, view: DataView, little: boolean): Entry[] {
  return Array.from({ length: view.getUint16(at, little) }, (_, i) => {
    const entry = at + 2 + i * 12;
    return {
      tag: view.getUint16(entry, little),
      short: view.getUint16(entry + 8, little),
      long: view.getUint32(entry + 8, little),
    };
  });
}

function open(tiff: Uint8Array) {
  const view = new DataView(tiff.buffer, tiff.byteOffset, tiff.byteLength);
  const little = view.getUint16(0) === 0x4949;
  if (!little && view.getUint16(0) !== 0x4d4d) throw new Error('Not EXIF');
  return { view, little };
}

export function firstDirectory(tiff: Uint8Array): Entry[] {
  const { view, little } = open(tiff);
  return directory(view.getUint32(4, little), view, little);
}

/** Latitude, longitude, the same of a destination, or a place name. */
const PLACE_TAGS = new Set([2, 4, 20, 22, 28]);

export function exifHasPlace(tiff: Uint8Array): boolean {
  const { view, little } = open(tiff);
  const gps = firstDirectory(tiff).find((e) => e.tag === 0x8825);
  return gps !== undefined && directory(gps.long, view, little).some((e) => PLACE_TAGS.has(e.tag));
}
