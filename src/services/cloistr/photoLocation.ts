/**
 * @fileoverview Does a photo say where it was taken? An uploaded file can be
 * opened by anyone with its address, and a phone writes the place into every
 * picture without showing it.
 */

import { exifHasPlace, tiffIn } from '../social/exif';
import { stripImageMetadata } from '../social/stripImageMetadata';

export type PhotoCheck =
  /** Not a photo, or a photo that does not say where it was taken: leave it alone. */
  | { kind: 'fine' }
  /** It says so. `clean` is the same picture without that. */
  | { kind: 'location'; clean: File }
  /** Space cannot read what is in it. A photo, unless it says otherwise. */
  | { kind: 'unknown'; what?: 'video' };

const PHOTO_NAME = /\.(jpe?g|png|webp|gif|heic|heif|avif|tiff?|dng|cr[23]|nef|arw|jxl)$/i;
/** Drawings and icons have no place for a location. */
const NOT_PHOTO = /^image\/(svg|bmp|x-icon|vnd\.microsoft\.icon)/;

const VIDEO_NAME = /\.(mp4|m4v|mov|qt|3gp|3g2|mkv|webm|avi|mts|m2ts)$/i;
/** How a file begins: JPEG, PNG, GIF, TIFF and raw photos, WebP, then the iPhone's and newer formats. */
// eslint-disable-next-line no-control-regex
const PHOTO_BYTES = /^(\xff\xd8\xff|\x89PNG|GIF8|II\*\0|MM\0\*|RIFF.{4}WEBP|.{4}ftyp(hei|hev|mif1|msf1|avi))/s;
// eslint-disable-next-line no-control-regex
const VIDEO_BYTES = /^(.{4}(ftyp(?!M4A)|moov|mdat|wide)|\x1a\x45\xdf\xa3|RIFF.{4}AVI )/s;

/**
 * By any sign of it: what the browser calls it, its name, how it begins. A browser
 * that does not know a file calls it "application/octet-stream" or nothing.
 */
async function sortOf(file: File): Promise<'photo' | 'video' | null> {
  const start = new TextDecoder('latin1').decode(await file.slice(0, 16).arrayBuffer());
  if (PHOTO_BYTES.test(start)) return 'photo';
  if (file.type.startsWith('audio/')) return null;
  if (file.type.startsWith('video/') || VIDEO_BYTES.test(start)) return 'video';
  if (file.type.startsWith('image/')) return NOT_PHOTO.test(file.type) ? null : 'photo';
  return VIDEO_NAME.test(file.name) ? 'video' : PHOTO_NAME.test(file.name) ? 'photo' : null;
}

/** Names used for a place in XMP and in the video a "live" photo carries. */
const PLACE_WORDS =
  /GPS(Dest)?(Latitude|Longitude)|photoshop:(City|State|Country)|Iptc4xmpCore:Location|LocationCreated|LocationShown|\xa9xyz|location\.ISO6709/;
/** City, area, state, country in the older press format (IPTC). */
// eslint-disable-next-line no-control-regex
const IPTC_PLACE = /\x1c\x02[\x5a\x5c\x5f\x65]/;

/** Throws when a piece cannot be read, so it cannot be ruled out. */
function saysWhere(piece: Uint8Array): boolean {
  const text = new TextDecoder('latin1').decode(piece);
  // Also where every letter takes two bytes (UTF-16).
  // eslint-disable-next-line no-control-regex
  if (PLACE_WORDS.test(text) || PLACE_WORDS.test(text.replace(/\0/g, ''))) return true;
  // Only in the block that holds it: three bytes turn up by chance elsewhere.
  if (text.startsWith('\xff\xed') && IPTC_PLACE.test(text)) return true;
  // A photo's details written into a PNG as digits.
  if (text.includes('Raw profile type ')) throw new Error('Written as digits');
  // Compressed text: what it says is not visible here.
  // eslint-disable-next-line no-control-regex
  if (/^.{4}(zTXt|iTXt[^\0]*\0\x01)/s.test(text)) throw new Error('Compressed text');
  for (const m of text.matchAll(/Exif\0\0|eXIf|EXIF.{4}/gs)) {
    const at = m.index + m[0].length;
    if (exifHasPlace(tiffIn(piece.subarray(at)))) return true;
  }
  return false;
}

export async function checkPhoto(file: File): Promise<PhotoCheck> {
  const sort = await sortOf(file).catch(() => 'photo' as const);
  if (!sort) return { kind: 'fine' };
  // Phones write the place into videos too; Space does not look into those yet.
  if (sort === 'video') return { kind: 'unknown', what: 'video' };
  try {
    const { bytes, removed } = stripImageMetadata(new Uint8Array(await file.arrayBuffer()));
    let unreadable = false;
    const found = removed.some((piece) => {
      try {
        return saysWhere(piece);
      } catch {
        unreadable = true;
        return false;
      }
    });
    if (!found) return { kind: unreadable ? 'unknown' : 'fine' };
    const clean = new File([bytes as BlobPart], file.name, { type: file.type, lastModified: file.lastModified });
    return { kind: 'location', clean };
  } catch {
    return { kind: 'unknown' };
  }
}
