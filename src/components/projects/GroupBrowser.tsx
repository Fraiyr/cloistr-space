/**
 * @fileoverview Group browser component
 * Browse and join public NIP-29 groups
 */

import { Avatar } from '@/components/social/Avatar';
import { useState, useCallback, useEffect } from 'react';
import { useNdk } from '@/services/nostr';
import { useGroupActions } from '@/services/groups/useGroupActions';
import { useGroups } from '@/services/groups/useGroups';
import { useMyWishes } from '@/services/groups/useMembershipWishes';
import { extractOwnerPrefix, isAboutProject } from '@/services/groups/ownership';
import { authoritativeMetadata, resolveTrustedWriters } from '@/services/groups/trustedWriters';
import { GROUP_METADATA_KIND, type Group } from '@/types/groups';
import type { NDKEvent } from '@nostr-dev-kit/ndk';

interface GroupBrowserProps {
  /** Go to a project the reader is in. */
  onOpenGroup?: (groupId: string) => void;
  onClose?: () => void;
}

export function GroupBrowser({ onOpenGroup, onClose }: GroupBrowserProps) {
  const { fetchFromOwnRelays, isConnected } = useNdk();
  const { joinGroup, canAct } = useGroupActions();
  const [groups, setGroups] = useState<Group[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [joiningId, setJoiningId] = useState<string | null>(null);
  const [joinError, setJoinError] = useState<string | null>(null);
  /** Asked just now, before the relay has sent the request back. */
  const [asked, setAsked] = useState<ReadonlySet<string>>(new Set());
  const [searchQuery, setSearchQuery] = useState('');
  const { groups: mine, left } = useGroups();
  const myWishes = useMyWishes();
  const isIn = (id: string) =>
    mine.some((m) => m.group.identifier === id) || (asked.has(id) && left.some((m) => m.group.identifier === id));

  // Fetch public groups
  useEffect(() => {
    if (!fetchFromOwnRelays || !isConnected) return;

    // Capture reference for TypeScript narrowing
    // Pin to own relays: kind:39000 lives on the group's relay. See relayRouting.ts.
    const doFetch = fetchFromOwnRelays;
    let cancelled = false;

    async function loadGroups() {
      setIsLoading(true);
      setError(null);

      try {
        const events = await doFetch({
          kinds: [GROUP_METADATA_KIND],
          limit: 100,
        });

        if (cancelled) return;

        // Which of several events speaks for a project. An id that names its
        // creator is followed from there: the newest by its owner today. Anyone
        // can publish a kind:39000 carrying another project's id plus a `public`
        // tag, and this is the PUBLIC directory: unchecked, that would list a
        // private project here under a name and picture of their choosing. Ids
        // from before that scheme have nobody to check against and are taken as
        // they come, as in useGroups.
        const byId = new Map<string, NDKEvent[]>();
        const speaking: NDKEvent[] = [];
        events.forEach((event: NDKEvent) => {
          const identifier = event.tags.find((t) => t[0] === 'd')?.[1];
          if (!identifier || !isAboutProject(identifier, event)) return;
          if (!extractOwnerPrefix(identifier)) speaking.push(event);
          else byId.set(identifier, [...(byId.get(identifier) ?? []), event]);
        });
        for (const [identifier, all] of byId) {
          const event = authoritativeMetadata(resolveTrustedWriters(identifier, all), all);
          if (event) speaking.push(event);
        }

        const publicGroups: Group[] = [];
        speaking.forEach((event) => {
          const identifier = event.tags.find((t) => t[0] === 'd')![1];
          const name = event.tags.find((t) => t[0] === 'name')?.[1];
          const isPublic = event.tags.some((t) => t[0] === 'public');
          if (!name || !isPublic) return;

          publicGroups.push({
            id: event.id ?? '',
            pubkey: event.pubkey,
            identifier,
            name,
            description: event.tags.find((t) => t[0] === 'about')?.[1] || event.content || undefined,
            picture: event.tags.find((t) => t[0] === 'picture')?.[1],
            isPublic: true,
            isOpen: event.tags.some((t) => t[0] === 'open'),
            relay: event.relay?.url || '',
            createdAt: event.created_at ?? 0,
          });
        });

        // Sort by creation date, newest first
        publicGroups.sort((a, b) => b.createdAt - a.createdAt);
        setGroups(publicGroups);
      } catch (err) {
        if (!cancelled) {
          setError(err instanceof Error ? err.message : 'Failed to load groups');
        }
      } finally {
        if (!cancelled) {
          setIsLoading(false);
        }
      }
    }

    loadGroups();

    return () => {
      cancelled = true;
    };
  }, [fetchFromOwnRelays, isConnected]);

  const handleJoin = useCallback(async (group: Group) => {
    if (!canAct || joiningId) return;

    setJoiningId(group.identifier);
    setJoinError(null);
    try {
      await joinGroup(group.identifier);
      setAsked((prev) => new Set(prev).add(group.identifier));
    } catch (err) {
      setJoinError(err instanceof Error ? err.message : 'Your request was not sent.');
    } finally {
      setJoiningId(null);
    }
  }, [canAct, joiningId, joinGroup]);

  const filteredGroups = groups.filter((group) => {
    if (!searchQuery.trim()) return true;
    const query = searchQuery.toLowerCase();
    return (
      group.name.toLowerCase().includes(query) ||
      group.description?.toLowerCase().includes(query)
    );
  });

  return (
    <div className="flex h-full flex-col">
      {/* Header */}
      <div className="flex items-center justify-between border-b border-cloistr-light/10 px-4 py-3">
        <h2 className="font-semibold text-cloistr-light">Browse Groups</h2>
        {onClose && (
          <button
            onClick={onClose}
            className="rounded p-1 text-cloistr-light/40 hover:bg-cloistr-light/10 hover:text-cloistr-light"
          >
            <svg className="h-5 w-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
            </svg>
          </button>
        )}
      </div>

      {/* Search */}
      <div className="border-b border-cloistr-light/10 p-4">
        <input
          type="text"
          value={searchQuery}
          onChange={(e) => setSearchQuery(e.target.value)}
          placeholder="Search groups..."
          className="w-full rounded-lg border border-cloistr-light/10 bg-cloistr-light/5 px-3 py-2 text-sm text-cloistr-light placeholder:text-cloistr-light/40 focus:border-cloistr-primary/50 focus:outline-none"
        />
      </div>

      {joinError && (
        <p role="alert" className="border-b border-cloistr-light/10 px-4 py-2 text-sm text-cloistr-error">
          {joinError}
        </p>
      )}

      {/* Groups list */}
      <div className="flex-1 overflow-y-auto p-4">
        {isLoading ? (
          <div className="space-y-4">
            {Array.from({ length: 5 }).map((_, i) => (
              <div key={i} className="flex animate-pulse items-start gap-3 rounded-lg border border-cloistr-light/10 p-4">
                <div className="h-12 w-12 rounded-lg bg-cloistr-light/10" />
                <div className="flex-1 space-y-2">
                  <div className="h-4 w-1/3 rounded bg-cloistr-light/10" />
                  <div className="h-3 w-2/3 rounded bg-cloistr-light/10" />
                </div>
              </div>
            ))}
          </div>
        ) : error ? (
          <div className="flex h-full items-center justify-center">
            <div className="text-center">
              <p className="text-sm text-cloistr-error">{error}</p>
            </div>
          </div>
        ) : filteredGroups.length === 0 ? (
          <div className="flex h-full items-center justify-center">
            <div className="text-center">
              <p className="text-sm text-cloistr-light/60">
                {searchQuery ? 'No groups match your search' : 'No public groups found'}
              </p>
            </div>
          </div>
        ) : (
          <div className="space-y-3">
            {filteredGroups.map((group) => (
              <div
                key={group.identifier}
                className="flex items-start gap-3 rounded-lg border border-cloistr-light/10 bg-cloistr-light/5 p-4"
              >
                <Avatar
                  square
                  pubkey={group.pubkey}
                  name={group.name}
                  picture={group.picture}
                  className="h-12 w-12 shrink-0"
                  fallback={
                    <svg className="h-6 w-6" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M17 20h5v-2a3 3 0 00-5.356-1.857M17 20H7m10 0v-2c0-.656-.126-1.283-.356-1.857M7 20H2v-2a3 3 0 015.356-1.857M7 20v-2c0-.656.126-1.283.356-1.857m0 0a5.002 5.002 0 019.288 0M15 7a3 3 0 11-6 0 3 3 0 016 0zm6 3a2 2 0 11-4 0 2 2 0 014 0zM7 10a2 2 0 11-4 0 2 2 0 014 0z" />
                    </svg>
                  }
                />
                <div className="flex-1 min-w-0">
                  <div className="flex items-center gap-2">
                    <h3 className="font-medium text-cloistr-light truncate">{group.name}</h3>
                    {group.isOpen && (
                      <span className="rounded bg-cloistr-success/20 px-1.5 py-0.5 text-xs text-cloistr-success">
                        Takes new members
                      </span>
                    )}
                  </div>
                  {group.description && (
                    <p className="mt-1 text-sm text-cloistr-light/60 line-clamp-2">
                      {group.description}
                    </p>
                  )}
                </div>
                {isIn(group.identifier) ? (
                  <button
                    onClick={() => onOpenGroup?.(group.identifier)}
                    className="min-h-[44px] shrink-0 rounded-lg px-3 text-sm font-medium text-cloistr-primary hover:bg-cloistr-primary/10"
                  >
                    Go to project
                  </button>
                ) : !extractOwnerPrefix(group.identifier) ? (
                  <p className="w-28 shrink-0 text-right text-xs text-cloistr-light/60">Older project: nobody can be added any more.</p>
                ) : asked.has(group.identifier) || myWishes.get(group.identifier)?.wants === 'in' ? (
                  <p role="status" className="w-28 shrink-0 text-right text-xs text-cloistr-light/70">
                    Request sent. The owner has to add you.
                  </p>
                ) : (
                  <button
                    onClick={() => void handleJoin(group)}
                    disabled={!canAct || joiningId !== null}
                    className="min-h-[44px] shrink-0 rounded-lg bg-cloistr-primary px-3 text-sm font-medium text-cloistr-primary-fg hover:bg-cloistr-primary/90 disabled:opacity-50"
                  >
                    {joiningId === group.identifier ? 'Asking…' : 'Ask to join'}
                  </button>
                )}
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
