import { useEffect, useState } from 'react';
import { checkPhoto, type PhotoCheck } from './photoLocation';

/** Null while there is no file or it is still being looked at. */
export function usePhotoCheck(file: File | null): PhotoCheck | null {
  const [done, setDone] = useState<{ file: File; check: PhotoCheck } | null>(null);
  useEffect(() => {
    if (!file) return;
    let current = true;
    void checkPhoto(file).then((check) => current && setDone({ file, check }));
    return () => {
      current = false;
    };
  }, [file]);
  return done && done.file === file ? done.check : null;
}
