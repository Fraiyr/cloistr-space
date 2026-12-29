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
  /** A photo, but Space cannot read what is in it. */
  | { kind: 'unknown' };

const PHOTO_NAME = /\.(jpe?g|png|webp|gif|heic|heif|avif|tiff?|dng|cr[23]|nef|arw|jxl)$/i;
/** Drawings and icons have no place for a location. */
const NOT_PHOTO = /^image\/(svg|bmp|x-icon|vnd\.microsoft\.icon)/;

export const isPhoto = (file: File) =>
  file.type ? file.type.startsWith('image/') && !NOT_PHOTO.test(file.type) : PHOTO_NAME.test(file.name);

/** Names used for a place in XMP and in the video a "live" photo carries. */
const PLACE_WORDS =
  /GPS(Dest)?(Latitude|Longitude)|photoshop:(City|State|Country)|Iptc4xmpCore:Location|LocationCreated|LocationShown|\xa9xyz|location\.ISO6709/;
/** City, area, state, country in the older press format (IPTC). */
// eslint-disable-next-line no-control-regex
const IPTC_PLACE = /\x1c\x02[\x5a\x5c\x5f\x65]/;

/** Throws when a piece cannot be read, so it cannot be ruled out. */
function saysWhere(piece: Uint8Array): boolean {
  const text = new TextDecoder('latin1').decode(piece);
  if (PLACE_WORDS.test(text)) return true;
  // Only in the block that holds it: three bytes turn up by chance elsewhere.
  if (text.startsWith('\xff\xed') && IPTC_PLACE.test(text)) return true;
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
  if (!isPhoto(file)) return { kind: 'fine' };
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
