/**
 * @fileoverview Following and follower counts on a profile, each opening the
 * people behind it (social-spec PR4).
 */

import { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { abbreviate, encodeProfile, profilePath } from '@/services/nostr';
import { useAuthorProfiles } from '@/services/profile/useAuthorProfiles';
import { useFollowLists } from '@/services/profile/useFollowLists';

const PAGE = 50;

export function FollowCounts({ pubkey }: { pubkey: string }) {
  const { following, followers, followersCapped, settled } = useFollowLists(pubkey);
  const [open, setOpen] = useState<'following' | 'followers' | null>(null);
  const button = (which: 'following' | 'followers', count: string, label: string, disabled: boolean) => (
    <button
      onClick={() => setOpen((o) => (o === which ? null : which))}
      aria-expanded={open === which}
      disabled={disabled}
      className="min-h-[44px] text-sm text-cloistr-light/60 enabled:hover:text-cloistr-light"
    >
      <span className="font-medium text-cloistr-light">{count}</span> {label}
    </button>
  );
  return (
    <section aria-label="Following and followers">
      <div className="flex gap-6">
        {button('following', following ? String(following.length) : settled ? '?' : '…', 'following', !following?.length)}
        {button(
          'followers',
          followersCapped ? `${followers.length}+` : settled || followers.length > 0 ? String(followers.length) : '…',
          followers.length === 1 ? 'follower found' : 'followers found',
          followers.length === 0,
        )}
      </div>
      {open && <People pubkeys={open === 'following' ? following ?? [] : followers} />}
    </section>
  );
}

function People({ pubkeys }: { pubkeys: string[] }) {
  const [shown, setShown] = useState(PAGE);
  const page = useMemo(() => pubkeys.slice(0, shown), [pubkeys, shown]);
  const profiles = useAuthorProfiles(page);
  return (
    <div className="mt-2 max-h-80 overflow-auto rounded-lg border border-cloistr-light/10">
      <ul>
        {page.map((pk) => {
          const p = profiles.get(pk);
          return (
            <li key={pk}>
              <Link
                to={profilePath(pk)}
                className="flex min-h-[44px] items-center px-3 text-sm text-cloistr-light hover:bg-cloistr-light/5"
              >
                <span className="truncate">{p?.displayName || p?.name || abbreviate(encodeProfile(pk))}</span>
              </Link>
            </li>
          );
        })}
      </ul>
      {pubkeys.length > shown && (
        <button onClick={() => setShown((n) => n + PAGE)} className="min-h-[44px] w-full text-sm text-cloistr-primary">
          Show more
        </button>
      )}
    </div>
  );
}
