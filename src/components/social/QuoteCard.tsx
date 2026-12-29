/**
 * @fileoverview Quote preview card for a nostr:nevent/note reference (R7),
 * including one that arrived wrapped in an njump.me/primal.net URL (R8).
 *
 * Plain text only -- never a recursive NoteContent render. A quoted note
 * quoting a quoting note is a real event shape on this relay set, and
 * recursion needs its own depth cap, which is its own design problem
 * (design.md, Rejected).
 */

import { Link } from 'react-router-dom';
import { useQuotedNote } from '@/services/social/useQuotedNote';
import { useAuthorProfiles } from '@/services/profile/useAuthorProfiles';
import { profilePath, notePath, abbreviate } from '@/services/nostr';

interface Props {
  noteId: string;
  relayHints?: string[];
  author?: string;
}

const PREVIEW_CHARS = 140;

export function QuoteCard({ noteId, relayHints = [], author }: Props) {
  const { note, isLoading, notFound, unavailable } = useQuotedNote(noteId, author);
  const profiles = useAuthorProfiles(note ? [note.pubkey] : []);

  if (isLoading) {
    return (
      <div className="rounded-lg border border-cloistr-light/10 bg-cloistr-light/5 p-3 text-sm text-cloistr-light/50">
        Loading post…
      </div>
    );
  }

  if (unavailable) {
    return (
      <div className="rounded-lg border border-cloistr-light/10 bg-cloistr-light/5 p-3 text-sm text-cloistr-light/60">
        This is not a public post, so it can&apos;t be shown here
      </div>
    );
  }

  // notFound is read from the hook's own settled flag, never inferred from
  // `note === null` -- null is also the state before the first relay answers
  // (CLAUDE.md failure pattern #1/#2).
  if (notFound || !note) {
    return (
      <div className="rounded-lg border border-cloistr-light/10 bg-cloistr-light/5 p-3 text-sm text-cloistr-light/60">
        This post could not be found
      </div>
    );
  }

  const profile = profiles.get(note.pubkey);
  const name = profile?.displayName || profile?.name || abbreviate(note.pubkey, 8);
  const preview = note.content.length > PREVIEW_CHARS ? `${note.content.slice(0, PREVIEW_CHARS)}…` : note.content;

  return (
    <div className="relative rounded-lg border border-cloistr-light/10 bg-cloistr-light/5 p-3">
      {/* Overlay link, same pattern SocialFeed uses: click anywhere on the
          card that isn't an inner link goes to the thread. The avatar/name
          link below is its own <a>, so it cannot nest inside this one. */}
      <Link to={notePath(note.id, relayHints, note.pubkey)} aria-label="Open this post" className="absolute inset-0 z-0" />
      <div className="relative z-10 flex items-center gap-2 pointer-events-none [&_a]:pointer-events-auto">
        <Link to={profilePath(note.pubkey)} aria-label={`${name}'s profile`}>
          {profile?.picture ? (
            <img src={profile.picture} alt="" referrerPolicy="no-referrer" className="h-6 w-6 rounded-full object-cover" />
          ) : (
            <div className="flex h-6 w-6 items-center justify-center rounded-full bg-cloistr-primary/20 text-[10px] font-medium text-cloistr-primary">
              {name.slice(0, 2).toUpperCase()}
            </div>
          )}
        </Link>
        <Link to={profilePath(note.pubkey)} className="truncate text-sm font-medium text-cloistr-light hover:underline">
          {name}
        </Link>
      </div>
      <p className="relative z-10 mt-1 whitespace-pre-wrap break-words text-sm text-cloistr-light/80">{preview}</p>
    </div>
  );
}
