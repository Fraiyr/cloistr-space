/**
 * @fileoverview Whose files and messages belong to a project: its members'.
 *
 * Anyone can publish an event carrying a project's `h` tag, so the tag alone
 * says nothing about who sent it. Ask the relays for these authors rather than
 * filtering afterwards: a stranger's flood would otherwise use up the `limit`
 * and push the real ones out.
 *
 * Today's members. The relay keeps only the newest member list, so nothing says
 * who was one when something was posted. What a former member shared is kept
 * apart with everyone else's (useOutsiders), closed and marked. For a project whose id names no owner the list itself can be written
 * by anyone (see trustedWriters.ts), and the Members tab says so.
 */
import { useMemo } from 'react';
import { useGroupMembers } from './useGroupMembers';

export interface ProjectAuthors {
  /** Comma-joined, sorted, so it changes only when the people do. Empty until known. */
  authorsKey: string;
  isLoading: boolean;
  /** The members could not be told, so nothing can be shown as theirs. */
  unknown: boolean;
  /** Anyone could have written the member list; say so wherever it decides. */
  unverifiable: boolean;
  refresh: () => void;
}

export function useProjectAuthors(groupId: string): ProjectAuthors {
  const { members, isLoading, error, unverifiable, refresh } = useGroupMembers(groupId);
  const authorsKey = useMemo(() => members.map((m) => m.pubkey).sort().join(','), [members]);
  return { authorsKey, isLoading, unknown: !isLoading && (Boolean(error) || authorsKey === ''), unverifiable, refresh };
}
