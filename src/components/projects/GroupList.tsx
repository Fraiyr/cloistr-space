/**
 * @fileoverview Group list component
 * Displays user's NIP-29 groups with membership status
 */

import { Avatar } from '@/components/social/Avatar';
import { useState } from 'react';
import { useGroups } from '@/services/groups';
import { useGroupActions } from '@/services/groups/useGroupActions';
import type { GroupMembership } from '@/types/groups';

interface GroupListProps {
  onSelectGroup: (groupId: string) => void;
  selectedGroupId?: string;
}

export function GroupList({ onSelectGroup, selectedGroupId }: GroupListProps) {
  const { groups, left, isLoading, error, refresh } = useGroups();

  if (isLoading) {
    return (
      <div className="space-y-2 p-4">
        {Array.from({ length: 3 }).map((_, i) => (
          <div key={i} className="flex animate-pulse items-center gap-3 rounded-lg p-3">
            <div className="h-10 w-10 rounded-lg bg-cloistr-light/10" />
            <div className="flex-1 space-y-2">
              <div className="h-4 w-3/4 rounded bg-cloistr-light/10" />
              <div className="h-3 w-1/2 rounded bg-cloistr-light/10" />
            </div>
          </div>
        ))}
      </div>
    );
  }

  if (error) {
    return (
      <div className="p-4">
        <div className="rounded-lg border border-cloistr-error/20 bg-cloistr-error/5 p-4 text-center">
          <p className="text-sm text-cloistr-error">{error}</p>
          <button
            onClick={refresh}
            className="mt-2 text-xs text-cloistr-error underline hover:no-underline"
          >
            Try again
          </button>
        </div>
      </div>
    );
  }

  if (groups.length === 0) {
    return (
      <div className="p-4">
        <div className="rounded-lg border border-cloistr-light/10 bg-cloistr-light/5 p-8 text-center">
          <div className="mx-auto mb-4 flex h-12 w-12 items-center justify-center rounded-full bg-cloistr-light/10">
            <svg className="h-6 w-6 text-cloistr-light/40" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M17 20h5v-2a3 3 0 00-5.356-1.857M17 20H7m10 0v-2c0-.656-.126-1.283-.356-1.857M7 20H2v-2a3 3 0 015.356-1.857M7 20v-2c0-.656.126-1.283.356-1.857m0 0a5.002 5.002 0 019.288 0M15 7a3 3 0 11-6 0 3 3 0 016 0zm6 3a2 2 0 11-4 0 2 2 0 014 0zM7 10a2 2 0 11-4 0 2 2 0 014 0z" />
            </svg>
          </div>
          <h3 className="mb-2 font-medium text-cloistr-light">No groups yet</h3>
          <p className="text-sm text-cloistr-light/60">
            Join or create a group to collaborate with others
          </p>
        </div>
        <LeftProjects left={left} />
      </div>
    );
  }

  return (
    <div className="space-y-1 p-2">
      {groups.map((membership) => (
        <GroupRow
          key={membership.group.identifier}
          membership={membership}
          isSelected={selectedGroupId === membership.group.identifier}
          onClick={() => onSelectGroup(membership.group.identifier)}
        />
      ))}
      <LeftProjects left={left} />
    </div>
  );
}

/** Left by the reader, while the member list, which only the owner writes, still has them. */
function LeftProjects({ left }: { left: GroupMembership[] }) {
  const { joinGroup, canAct } = useGroupActions();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  if (left.length === 0) return null;

  const goBack = async (groupId: string) => {
    setBusy(true);
    setError(null);
    try {
      await joinGroup(groupId);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'That was not sent.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="px-3 pt-2 text-xs text-cloistr-light/60">
      <p>
        {left.length === 1 ? 'One project you left still lists you' : `${left.length} projects you left still list you`} as a
        member. The owner has to take you off.{' '}
        <button onClick={() => setOpen((v) => !v)} aria-expanded={open} className="min-h-[44px] px-1 text-cloistr-primary underline hover:no-underline">
          {open ? 'Hide' : 'Show'}
        </button>
      </p>
      {open &&
        left.map((m) => (
          <div key={m.group.identifier} className="flex items-center justify-between gap-2">
            <span className="truncate text-sm text-cloistr-light/80">{m.group.name}</span>
            <button
              onClick={() => void goBack(m.group.identifier)}
              disabled={!canAct || busy}
              aria-label={`Go back to ${m.group.name}`}
              className="min-h-[44px] shrink-0 px-2 text-sm text-cloistr-primary hover:underline disabled:opacity-50"
            >
              Go back
            </button>
          </div>
        ))}
      {error && <p role="alert" className="text-cloistr-error">{error}</p>}
    </div>
  );
}

function GroupRow({
  membership,
  isSelected,
  onClick,
}: {
  membership: GroupMembership;
  isSelected: boolean;
  onClick: () => void;
}) {
  const { group, isAdmin } = membership;

  return (
    <button
      onClick={onClick}
      className={`flex w-full items-center gap-3 rounded-lg p-3 text-left transition-colors ${
        isSelected
          ? 'bg-cloistr-primary/20 text-cloistr-light'
          : 'text-cloistr-light/80 hover:bg-cloistr-light/5'
      }`}
    >
      <Avatar
        square
        pubkey={group.pubkey}
        name={group.name}
        picture={group.picture}
        className="h-10 w-10 shrink-0"
        fallback={
          <svg className="h-5 w-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M17 20h5v-2a3 3 0 00-5.356-1.857M17 20H7m10 0v-2c0-.656-.126-1.283-.356-1.857M7 20H2v-2a3 3 0 015.356-1.857M7 20v-2c0-.656.126-1.283.356-1.857m0 0a5.002 5.002 0 019.288 0M15 7a3 3 0 11-6 0 3 3 0 016 0zm6 3a2 2 0 11-4 0 2 2 0 014 0zM7 10a2 2 0 11-4 0 2 2 0 014 0z" />
          </svg>
        }
      />
      <div className="flex-1 min-w-0">
        <div className="flex items-center gap-2">
          <span className="truncate font-medium">{group.name}</span>
          {isAdmin && (
            <span className="rounded bg-cloistr-primary/20 px-1.5 py-0.5 text-xs text-cloistr-primary">
              Admin
            </span>
          )}
        </div>
        {group.description && (
          <p className="truncate text-xs text-cloistr-light/60">{group.description}</p>
        )}
      </div>
      <div className="flex items-center gap-1">
        {group.isPublic ? (
          <svg className="h-4 w-4 text-cloistr-light/40" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M3.055 11H5a2 2 0 012 2v1a2 2 0 002 2 2 2 0 012 2v2.945M8 3.935V5.5A2.5 2.5 0 0010.5 8h.5a2 2 0 012 2 2 2 0 104 0 2 2 0 012-2h1.064M15 20.488V18a2 2 0 012-2h3.064M21 12a9 9 0 11-18 0 9 9 0 0118 0z" />
          </svg>
        ) : (
          <svg className="h-4 w-4 text-cloistr-light/40" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 15v2m-6 4h12a2 2 0 002-2v-6a2 2 0 00-2-2H6a2 2 0 00-2 2v6a2 2 0 002 2zm10-10V7a4 4 0 00-8 0v4h8z" />
          </svg>
        )}
      </div>
    </button>
  );
}
