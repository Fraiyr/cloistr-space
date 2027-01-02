/**
 * @fileoverview For whoever may change the member list: who wants to join, and
 * who has left and is still on it.
 */

import { Link } from 'react-router-dom';
import { Avatar } from '@/components/social/Avatar';
import { abbreviate, encodeProfile, profilePath } from '@/services/nostr';
import type { MembershipWish } from '@/services/groups/membershipRequests';
import type { AuthorProfile } from '@/types/social';

/** Anyone can ask, so a flood of them must not bury the members. */
const MAX_SHOWN = 20;

interface Action {
  label: string;
  primary?: boolean;
  onClick: (pubkey: string) => void;
}

interface Props {
  joining: MembershipWish[];
  leaving: MembershipWish[];
  profiles: ReadonlyMap<string, AuthorProfile>;
  nameOf: (pubkey: string) => string;
  isBusy: boolean;
  /** Left out when the reader may not add, or may not remove. */
  onAdd?: (pubkey: string) => void;
  onRemove?: (pubkey: string) => void;
  onIgnore: (pubkey: string) => void;
}

export function MembershipWishes({ joining, leaving, profiles, nameOf, isBusy, onAdd, onRemove, onIgnore }: Props) {
  const list = (title: string, wishes: MembershipWish[], actions: Action[]) =>
    wishes.length > 0 && (
      <section aria-label={title} className="border-b border-cloistr-light/10 px-4 py-3">
        <h4 className="mb-2 text-sm font-medium text-cloistr-light">
          {title} ({wishes.length})
        </h4>
        <ul className="space-y-2">
          {wishes.slice(0, MAX_SHOWN).map((w) => {
            const name = nameOf(w.pubkey);
            return (
              <li key={w.pubkey} className="flex flex-wrap items-center gap-2">
                <Avatar pubkey={w.pubkey} name={name} picture={profiles.get(w.pubkey)?.picture} className="h-8 w-8 shrink-0 text-xs" />
                <Link to={profilePath(w.pubkey)} className="min-w-0 flex-1 truncate text-sm text-cloistr-light hover:underline">
                  {name}{' '}
                  {/* Anyone can take a member's name and picture; the key they cannot. */}
                  <span className="text-xs text-cloistr-light/60">
                    {abbreviate(encodeProfile(w.pubkey))}
                    {/* An old date beside a request tells an owner that another admin may have dealt with it. */}
                    {`, ${w.wants === 'in' ? 'asked' : 'left'} ${new Date(w.createdAt * 1000).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' })}`}
                  </span>
                </Link>
                {actions.map((a) => (
                  <button
                    key={a.label}
                    onClick={() => a.onClick(w.pubkey)}
                    disabled={isBusy}
                    aria-label={`${a.label} ${name}`}
                    className={`min-h-[44px] rounded px-3 text-sm disabled:opacity-50 ${
                      a.primary
                        ? 'bg-cloistr-primary text-cloistr-primary-fg hover:bg-cloistr-primary/90'
                        : 'text-cloistr-light/70 hover:bg-cloistr-light/10'
                    }`}
                  >
                    {a.label}
                  </button>
                ))}
              </li>
            );
          })}
        </ul>
        {wishes.length > MAX_SHOWN && (
          <p className="mt-2 text-xs text-cloistr-light/60">And {wishes.length - MAX_SHOWN} more after these.</p>
        )}
      </section>
    );

  return (
    <>
      {onAdd && list('Wants to join', joining, [{ label: 'Add', primary: true, onClick: onAdd }, { label: 'Ignore', onClick: onIgnore }])}
      {onRemove && list('Has left', leaving, [{ label: 'Remove', primary: true, onClick: onRemove }])}
    </>
  );
}
