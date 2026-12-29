/**
 * @fileoverview Choose who a new private thread is for, from one project.
 */

import { useMemo } from 'react';
import { useAuthStore } from '@/stores/authStore';
import { useGroupMembers } from '@/services/groups/useGroupMembers';
import { useAuthorProfiles } from '@/services/profile/useAuthorProfiles';
import { shortNpub } from './sealedParts';

export function MemberPicker({
  groupId,
  selected,
  onChange,
}: {
  groupId: string;
  selected: string[];
  onChange: (members: string[]) => void;
}) {
  const { pubkey } = useAuthStore();
  const { members, isLoading, error } = useGroupMembers(groupId);
  const others = useMemo(() => members.map((m) => m.pubkey).filter((pk) => pk !== pubkey), [members, pubkey]);
  const profiles = useAuthorProfiles(others);

  if (isLoading) return <p className="text-xs text-cloistr-light/50">Loading the project&apos;s members…</p>;
  if (error) return <p className="text-xs text-cloistr-error">Could not load the project&apos;s members.</p>;
  if (others.length === 0) {
    return <p className="text-xs text-cloistr-light/60">This project has no other members to invite yet.</p>;
  }
  return (
    <fieldset>
      <legend className="text-xs text-cloistr-light/60">Who is it for?</legend>
      <ul className="max-h-48 overflow-auto">
        {others.map((pk) => {
          const p = profiles.get(pk);
          return (
            <li key={pk}>
              <label className="flex min-h-[44px] items-center gap-2 text-sm text-cloistr-light">
                <input
                  type="checkbox"
                  checked={selected.includes(pk)}
                  onChange={(e) => onChange(e.target.checked ? [...selected, pk] : selected.filter((x) => x !== pk))}
                />
                <span className="truncate">{p?.displayName || p?.name || shortNpub(pk)}</span>
              </label>
            </li>
          );
        })}
      </ul>
    </fieldset>
  );
}
