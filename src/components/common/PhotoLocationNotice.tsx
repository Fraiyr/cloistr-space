/**
 * @fileoverview Shown at an upload when a photo says where it was taken, or
 * when Space cannot tell. Nothing for any other file.
 */

import type { PhotoCheck } from '@/services/cloistr/photoLocation';

interface Props {
  check: PhotoCheck | null;
  keepOriginal: boolean;
  onKeepOriginal: (keep: boolean) => void;
  disabled?: boolean;
}

export function PhotoLocationNotice({ check, keepOriginal, onKeepOriginal, disabled }: Props) {
  if (!check || check.kind === 'fine') return null;
  const thing = 'what' in check && check.what ? check.what : 'photo';
  return (
    <div
      role="status"
      className="mb-4 space-y-2 rounded-lg border border-cloistr-warning/30 bg-cloistr-warning/5 px-4 py-3 text-sm text-cloistr-light/80"
    >
      {check.kind === 'unknown' ? (
        <p>
          Space could not check whether this {thing} says where it was {thing === 'photo' ? 'taken' : 'recorded'}. Anyone with
          the file&apos;s address can open it, so upload it only if that is all right.
        </p>
      ) : check.kind === 'stays' ? (
        <p>
          This {thing} says where it was recorded, and Space cannot remove that. Anyone with the file&apos;s address will be
          able to see it, so upload it only if that is all right.
        </p>
      ) : (
        <>
          <p>
            {keepOriginal
              ? "This photo says where it was taken. Anyone with the file's address will be able to see that."
              : 'This photo says where it was taken. Space will remove that before uploading, with other hidden details such as the date and phone model. The picture itself does not change.'}
          </p>
          <label className="flex min-h-[44px] cursor-pointer items-center gap-2 text-cloistr-light">
            <input
              type="checkbox"
              checked={keepOriginal}
              disabled={disabled}
              onChange={(e) => onKeepOriginal(e.target.checked)}
              className="h-5 w-5"
            />
            Keep original file, with the location
          </label>
        </>
      )}
    </div>
  );
}
