/**
 * @fileoverview Says so when a newer Space has been released than the one this
 * tab runs. A tab can stay open for weeks, and goes on working the way it was
 * loaded: also in how it sends things. It never reloads by itself, which would
 * cost whatever somebody is writing.
 */

import { useEffect, useState } from 'react';

export const CHECK_EVERY_MS = 10 * 60_000;

async function releasedCommit(): Promise<string | null> {
  try {
    const res = await fetch('/version.json', { cache: 'no-store' });
    if (!res.ok) return null;
    const { commit } = (await res.json()) as { commit?: unknown };
    return typeof commit === 'string' && commit && commit !== 'unknown' ? commit : null;
  } catch {
    return null; // Offline, or a server that has no such file: nothing to say.
  }
}

export function NewVersionNotice() {
  const [newer, setNewer] = useState(false);

  useEffect(() => {
    let loaded: string | null = null;
    let gone = false;
    const check = async () => {
      const now = await releasedCommit();
      if (gone || !now) return;
      loaded ??= now;
      if (now !== loaded) setNewer(true);
    };
    const look = () => {
      if (document.visibilityState === 'visible') void check();
    };
    void check();
    const timer = setInterval(() => void check(), CHECK_EVERY_MS);
    document.addEventListener('visibilitychange', look);
    return () => {
      gone = true;
      clearInterval(timer);
      document.removeEventListener('visibilitychange', look);
    };
  }, []);

  if (!newer) return null;
  return (
    <div role="status" className="flex items-center justify-center gap-3 border-b border-cloistr-primary/30 bg-cloistr-primary/10 px-4 text-sm text-cloistr-light">
      <p>There is a new version of Space. Finish what you are writing, then reload.</p>
      <button onClick={() => window.location.reload()} className="min-h-[44px] shrink-0 px-2 font-medium text-cloistr-primary hover:underline">
        Reload
      </button>
    </div>
  );
}
