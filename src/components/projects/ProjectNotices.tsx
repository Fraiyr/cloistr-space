/**
 * @fileoverview What a project's Files and Chat say about who posted: that the
 * member list cannot be checked, and that some things are not from members.
 */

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
