/**
 * @fileoverview Does a video or a voice memo say where it was recorded? Phones and
 * cameras write that beside the footage, in the file's description.
 *
 * MP4, MOV, M4A and 3GP are a row of boxes, each with its length. All are read but
 * the footage itself, so a file of several gigabytes takes no longer than a short one.
 */

const LARGEST_DESCRIPTION = 64 * 2 ** 20;
const MOST_BOXES = 20_000;
/** The footage, and what says nothing. */
const SKIPPED = new Set(['mdat', 'wide']);
const STARTS = new Set(['ftyp', 'moov', 'mdat', 'wide', 'free', 'skip', 'pnot']);

/** A box of its own for the place: QuickTime's, 3GP's, and tracks of GoPro and of Android's camera. */
const PLACE_BOX = /[\0-\x20][^]{3}(\xa9xyz|loci\0{4}|gpmd|camm)/;
/** Titles that run along with the footage: drones write their position there, people subtitles. */
const TEXT_TRACK = /hdlr[^]{8}(sbtl|subt|text)/;

const latin1 = (b: Uint8Array) => new TextDecoder('latin1').decode(b);

/**
 * @param saysWhere What is looked for in photos too: a camera can put a whole
 *   preview picture, with its details, into the description.
 * @returns whether it names a place. Throws when that cannot be told.
 */
export async function videoSaysWhere(file: File, saysWhere: (piece: Uint8Array) => boolean): Promise<boolean> {
  const read = async (from: number, to: number) => new Uint8Array(await file.slice(from, to).arrayBuffer());
  let unclear = false;
  let described = false;
  let at = 0;
  for (let n = 0; at < file.size; n++) {
    if (n > MOST_BOXES) throw new Error('Too many parts');
    const head = await read(at, at + 16);
    if (head.length < 8) throw new Error('Cut short');
    const view = new DataView(head.buffer, head.byteOffset, head.byteLength);
    const type = latin1(head.subarray(4, 8));
    if (n === 0 && !STARTS.has(type)) throw new Error('Not a video Space can read');
    let size = view.getUint32(0);
    if (size === 1) size = head.length < 16 ? 0 : Number(view.getBigUint64(8));
    else if (size === 0) size = file.size - at; // to the end
    if (size < 8 || at + size > file.size) throw new Error('Cut short');
    if (type === 'moov') described = true;
    if (!SKIPPED.has(type)) {
      if (size > LARGEST_DESCRIPTION) throw new Error('Too large to look through');
      const piece = await read(at, at + size);
      const text = latin1(piece);
      if (PLACE_BOX.test(text)) return true;
      try {
        if (saysWhere(piece)) return true;
      } catch {
        unclear = true;
      }
      if (TEXT_TRACK.test(text)) unclear = true;
    }
    at += size;
  }
  if (unclear || !described) throw new Error('Not clear');
  return false;
}
