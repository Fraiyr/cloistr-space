/**
 * @fileoverview Group files hook
 * Fetches and manages files shared with a NIP-29 group
 * Uses kind:1063 (NIP-94) with h-tag for group association, from members only
 */

import { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import { useNdk, subscribeStream } from '@/services/nostr';
import { config } from '@/config/environment';
import { useProjectAuthors } from './useProjectAuthors';
import { useOutsiders } from './useOutsiders';
import type { NDKEvent, NDKSubscription } from '@nostr-dev-kit/ndk';

const FILE_METADATA_KIND = 1063;

export interface GroupFile {
  id: string;
  pubkey: string;
  groupId: string;
  url: string;
  mimeType?: string;
  hash?: string;
  size?: number;
  name?: string;
  summary?: string;
  /** Only when it is on Cloistr's file server; another host would learn who looks. */
  thumbnail?: string;
  /** The host the file is on, when that is not Cloistr's file server. */
  elsewhere?: string;
  createdAt: number;
}

interface UseGroupFilesReturn {
  files: GroupFile[];
  /** From people who are not members, or not any more. */
  outsiders: GroupFile[];
  /** The project's id names no owner, so its member list can be anybody's. */
  unverifiable: boolean;
  isLoading: boolean;
  error: string | null;
  refresh: () => void;
}

function webUrl(value: string | undefined): URL | null {
  try {
    const url = new URL(value ?? '');
    return url.protocol === 'https:' || url.protocol === 'http:' ? url : null;
  } catch {
    return null;
  }
}
const isOurs = (url: URL) => url.origin === new URL(config.blossomApiUrl).origin;

/**
 * Parse a kind:1063 event with h-tag into GroupFile
 */
function parseGroupFile(event: NDKEvent): GroupFile | null {
  const groupId = event.tags.find((t) => t[0] === 'h')?.[1];
  const url = webUrl(event.tags.find((t) => t[0] === 'url')?.[1]);
  const thumb = webUrl(event.tags.find((t) => t[0] === 'thumb')?.[1]);

  if (!groupId || !url) return null;

  return {
    id: event.id ?? '',
    pubkey: event.pubkey,
    groupId,
    url: url.href,
    elsewhere: isOurs(url) ? undefined : url.host,
    mimeType: event.tags.find((t) => t[0] === 'm')?.[1],
    hash: event.tags.find((t) => t[0] === 'x')?.[1],
    size: parseInt(event.tags.find((t) => t[0] === 'size')?.[1] || '0', 10) || undefined,
    name: event.tags.find((t) => t[0] === 'name')?.[1] || event.content || undefined,
    summary: event.tags.find((t) => t[0] === 'summary')?.[1],
    thumbnail: thumb && isOurs(thumb) ? thumb.href : undefined,
    createdAt: event.created_at ?? 0,
  };
}

/**
 * Hook for fetching files shared with a group
 */
export function useGroupFiles(groupId: string): UseGroupFilesReturn {
  const { subscribe, service, isConnected } = useNdk();
  const people = useProjectAuthors(groupId);
  const { authorsKey, refresh: refreshPeople } = people;
  const [files, setFiles] = useState<GroupFile[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const subscriptionRef = useRef<NDKSubscription | null>(null);
  const seenIdsRef = useRef(new Set<string>());
  const [refreshKey, setRefreshKey] = useState(0);

  const refresh = useCallback(() => {
    seenIdsRef.current.clear();
    setFiles([]);
    setIsLoading(true);
    setError(null);
    setRefreshKey((k) => k + 1);
    refreshPeople();
  }, [refreshPeople]);

  // Track whether we have the prerequisites
  const canSubscribe = Boolean(subscribe && isConnected && groupId && authorsKey);

  useEffect(() => {
    if (!canSubscribe || !subscribe) {
      return;
    }

    // Clear seen IDs for fresh subscription
    seenIdsRef.current.clear();

    try {
      // Subscribe to kind:1063 with h-tag for this group
      const sub = subscribeStream(subscribe, [
        {
          kinds: [FILE_METADATA_KIND],
          '#h': [groupId],
          authors: authorsKey.split(','),
          limit: 100,
        },
      ], {
        onEvent: (event: NDKEvent) => {
        const id = event.id;
        if (!id || seenIdsRef.current.has(id)) return;
        seenIdsRef.current.add(id);

        const file = parseGroupFile(event);
        if (!file || file.groupId !== groupId) return;

        setFiles((prev) => {
          // Check for duplicate
          if (prev.some((f) => f.id === file.id)) return prev;
          // Add and sort by creation date, newest first
          return [...prev, file].sort((a, b) => b.createdAt - a.createdAt);
        });
      },
        onEose: () => {
        setIsLoading(false);
      },
      // Project events live on the project's relay (relayRouting.ts). Naming it
      // also keeps NDK from connecting to relays each member picked.
      }, { relaySet: service?.getOwnRelaySet() });

      if (!sub) {
        throw new Error('Failed to subscribe');
      }

      subscriptionRef.current = sub;


    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to fetch files');
      setIsLoading(false);
    }

    return () => {
      subscriptionRef.current?.stop();
      subscriptionRef.current = null;
    };
  }, [canSubscribe, subscribe, service, groupId, authorsKey, refreshKey]);

  const outsiders = useOutsiders(groupId, FILE_METADATA_KIND, authorsKey, parseGroupFile);

  // Also here: a relay may send what was not asked for, and someone may have
  // been removed since.
  const theirs = useMemo(() => {
    const authors = new Set(authorsKey.split(','));
    return files.filter((f) => f.groupId === groupId && authors.has(f.pubkey));
  }, [files, authorsKey, groupId]);

  return {
    files: theirs,
    outsiders,
    unverifiable: people.unverifiable,
    isLoading: people.isLoading || (!people.unknown && isLoading),
    error: people.unknown ? 'Could not tell who is in this project, so its files are not shown.' : error,
    refresh,
  };
}
