/**
 * @fileoverview What a project's Files and Chat say about who posted: that the
 * member list cannot be checked, and that some things are not from members.
 */

import { useState } from 'react';

/**
 * A project whose id names no owner. The relay takes changes to a project only
 * from its owner, so for these it refuses everybody's.
 */
export function OlderProject({ onCreate }: { onCreate?: () => void }) {
  return (
    <div role="status" className="space-y-2 rounded-lg border border-cloistr-warning/30 bg-cloistr-warning/10 p-3 text-sm text-cloistr-light/80">
      <p>This older project is read-only: it can still be opened, but not renamed or changed. Create a new project to go on.</p>
      {onCreate && (
        <button onClick={onCreate} className="min-h-[44px] text-sm text-cloistr-primary underline hover:no-underline">
          Create a new project with this name
        </button>
      )}
    </div>
  );
}

/** For an id from before project ids named their owner. */
export function UnverifiableMembers() {
  return (
    <div role="status" className="border-b border-cloistr-warning/30 bg-cloistr-warning/10 px-4 py-2 text-xs text-cloistr-light/80">
      The member list of this project cannot be verified, so anyone could have added themselves and posted here.
    </div>
  );
}

/** One line for what is not from members; closed until asked for. */
export function OutsidersLine({ count, what, open, onToggle }: { count: number; what: 'message' | 'file' | 'thread' | 'reply'; open: boolean; onToggle: () => void }) {
  if (count === 0) return null;
  return (
    <p className="mb-3 text-xs text-cloistr-light/60">
      {count} {count === 1 ? what : what === 'reply' ? 'replies' : `${what}s`} from people who are not members (any more).{' '}
      <button onClick={onToggle} aria-expanded={open} className="min-h-[44px] px-1 text-cloistr-primary underline hover:no-underline">
        {open ? 'Hide' : 'Show'}
      </button>
    </p>
  );
}

export function NotAMember() {
  return <span className="shrink-0 rounded bg-cloistr-warning/20 px-1.5 py-0.5 text-xs text-cloistr-light">not a member</span>;
}

/** Until 2027-01-01; see projectRelays.ts. They cannot be called back. */
const EARLIER = 'Earlier messages were also sent to other public relays.';

/**
 * What a project does not hide. Marking one private only keeps it off the Browse
 * page: relays give its chat, threads, files and member list to anyone who asks.
 */
export function WhoCanRead({ existing = false }: { existing?: boolean }) {
  return (
    <p className="text-xs text-cloistr-light/70">
      Listed or not, anyone who knows how can read a project&apos;s chat, public threads, files and member list. For
      something confidential, start a private thread.{existing && ` ${EARLIER}`}
    </p>
  );
}

const noticeKey = (groupId: string) => `cloistr:not-private-seen:${groupId}`;

export function closeNotPrivate(groupId: string): void {
  try {
    localStorage.setItem(noticeKey(groupId), '1');
  } catch {
    // Blocked storage: it shows again on the next visit.
  }
}

function wasClosed(groupId: string): boolean {
  try {
    return localStorage.getItem(noticeKey(groupId)) === '1';
  } catch {
    return false;
  }
}

/** For the owner of a project marked private, which Space never said hides nothing. Key by project. */
export function NotPrivate({ groupId }: { groupId: string }) {
  const [closed, setClosed] = useState(() => wasClosed(groupId));
  if (closed) return null;
  return (
    <div role="status" className="flex items-start gap-3 border-b border-cloistr-warning/30 bg-cloistr-warning/10 px-4 py-2 text-sm text-cloistr-light/80">
      <p className="flex-1">
        This project is marked private, but anyone who knows how can read its chat, files and member list. Space should have
        told you. It is only kept off the Browse page. {EARLIER} For something confidential, start a private thread.
      </p>
      <button
        onClick={() => {
          closeNotPrivate(groupId);
          setClosed(true);
        }}
        className="min-h-[44px] shrink-0 px-2 text-cloistr-primary hover:underline"
      >
        Close
      </button>
    </div>
  );
}
