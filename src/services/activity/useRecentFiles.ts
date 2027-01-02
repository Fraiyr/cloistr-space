/**
 * @fileoverview Files the person shared from Space: public files, announced with
 * a kind:1063 (NIP-94) event. Not what is in Stash, which Stash shows itself.
 */

import { useState, useEffect, useCallback, useRef } from 'react';
import type { NDKFilter } from '@nostr-dev-kit/ndk';
import { useNdk, useHeadlessAdapters, subscribeStream, type NDKEvent } from '@/services/nostr';
import { useAuthStore } from '@/stores/authStore';
import { listStored, isGone, isOnOurStore, newestFiles, type StoredFiles } from './fileSources';
import { trackAnswers, useUnreachable, withReachability, NO_RELAY_ANSWERED } from './widgetReads';
import type { FileMetadata, WidgetState } from '@/types/activity';

/** NIP-94 File Metadata kind */
const FILE_METADATA_KIND = 1063;

/** Maximum files to display */
const MAX_FILES = 10;

/** The last part of an address, unless it is only the file's hash. */
function readableName(url: string): string {
  const last = url.split(/[?#]/)[0].split('/').pop() ?? '';
  return !last || /^[0-9a-f]{64}(\.\w+)?$/i.test(last) ? 'Unnamed file' : last;
}

/** Parse a kind:1063 event into FileMetadata */
function parseFileEvent(event: NDKEvent): FileMetadata | null {
  const tags = event.tags;

  // Required: url tag
  const urlTag = tags.find((t) => t[0] === 'url');
  if (!urlTag?.[1]) return null;

  // Get filename from tag or infer from URL
  const nameTag = tags.find((t) => t[0] === 'name');
  const url = urlTag[1];
  const name = nameTag?.[1] || readableName(url);

  // MIME type
  const mimeTag = tags.find((t) => t[0] === 'm' || t[0] === 'mime');
  const mimeType = mimeTag?.[1] || 'application/octet-stream';

  // Size
  const sizeTag = tags.find((t) => t[0] === 'size');
  const size = sizeTag?.[1] ? parseInt(sizeTag[1], 10) : undefined;

  // Hash
  const hashTag = tags.find((t) => t[0] === 'x');
  const hash = hashTag?.[1];

  // Thumbnail
  const thumbTag = tags.find((t) => t[0] === 'thumb');
  const thumbnail = thumbTag?.[1];

  // Dimensions
  const dimTag = tags.find((t) => t[0] === 'dim');
  let dimensions: FileMetadata['dimensions'];
  if (dimTag?.[1]) {
    const [w, h] = dimTag[1].split('x').map(Number);
    if (w && h) dimensions = { width: w, height: h };
  }

  // Blurhash
  const blurhashTag = tags.find((t) => t[0] === 'blurhash');
  const blurhash = blurhashTag?.[1];

  // Group association
  const groupTag = tags.find((t) => t[0] === 'h');
  const groupId = groupTag?.[1];

  return {
    id: event.id,
    pubkey: event.pubkey,
    name,
    url,
    mimeType,
    size,
    hash,
    thumbnail,
    dimensions,
    blurhash,
    groupId,
    createdAt: event.created_at || Math.floor(Date.now() / 1000),
  };
}

interface UseRecentFilesOptions {
  /** Limit number of files */
  limit?: number;
  /** Filter by group */
  groupId?: string;
  /** Auto-subscribe on mount */
  autoSubscribe?: boolean;
  /**
   * Leave out announced files that no longer exist (default: on, except for a
   * group's files). Needs a signed request, so this runs only where shown.
   */
  checkStored?: boolean;
}

/**
 * Hook for subscribing to recent files
 * Returns files sorted by most recent first
 */
export function useRecentFiles(options: UseRecentFilesOptions = {}): WidgetState<FileMetadata> & {
  refresh: () => void;
  /** Said beside the files when the list may not be all of them. */
  notice: string | null;
} {
  const { limit = MAX_FILES, groupId, autoSubscribe = true, checkStored = !groupId } = options;
  const { signer } = useHeadlessAdapters();
  const { subscribe, service, isConnected } = useNdk();
  const unreachable = useUnreachable(isConnected);
  const { pubkey, isAuthenticated } = useAuthStore();

  const [state, setState] = useState<WidgetState<FileMetadata>>({
    items: [],
    isLoading: true,
    error: null,
    lastUpdated: null,
  });

  const subscriptionRef = useRef<{ unsubscribe: () => void } | null>(null);
  const filesMapRef = useRef<Map<string, FileMetadata>>(new Map());

  const startSubscription = useCallback(() => {
    if (!subscribe || !isConnected || !pubkey) {
      // Not connected is not "nothing here": stay loading, and useUnreachable
      // turns it into an error if the connection does not come.
      setState((prev) => ({ ...prev, isLoading: true }));
      return;
    }

    // Clean up existing subscription
    subscriptionRef.current?.unsubscribe();
    filesMapRef.current.clear();

    setState((prev) => ({ ...prev, isLoading: true, error: null }));

    // Build filter for user's files
    const filter: NDKFilter = {
      kinds: [FILE_METADATA_KIND as number],
      authors: [pubkey],
      limit: limit * 2, // Fetch extra for deduplication
    };

    // Add group filter if specified
    if (groupId) {
      filter['#h'] = [groupId];
    }

    try {
      const tracked = trackAnswers({
        onEvent: (event: NDKEvent) => {
        const file = parseFileEvent(event);
        if (!file) return;

        filesMapRef.current.set(file.id, file);

        // All of them: some may turn out to be deleted. mergeFiles limits.
        const sortedFiles = Array.from(filesMapRef.current.values())
          .sort((a, b) => b.createdAt - a.createdAt);

        setState({
          items: sortedFiles,
          isLoading: false,
          error: null,
          lastUpdated: Date.now(),
        });
      },
        onEose: () => {
        setState((prev) => ({
          ...prev,
          isLoading: false,
          lastUpdated: Date.now(),
        }));
      },
      }, () =>
        // Nobody answered: an error, never "nothing here". Items that did arrive stay.
        setState((prev) => ({ ...prev, isLoading: false, error: prev.items.length ? prev.error : NO_RELAY_ANSWERED }))
      );
      const subscription = subscribeStream(subscribe, [filter], tracked.handlers, {
        closeOnEose: false,
        // By author alone NDK would ask only the person's own list, and a project's
        // files are on Cloistr's relay.
        relaySet: service?.getKnownRelaySet(),
      });




      subscriptionRef.current = {
        unsubscribe: () => {
          tracked.cancel();
          subscription.stop();
        },
      };
    } catch (err) {
      setState({
        items: [],
        isLoading: false,
        error: err instanceof Error ? err.message : 'Failed to fetch files',
        lastUpdated: Date.now(),
      });
    }
  }, [subscribe, service, isConnected, pubkey, limit, groupId]);

  // Auto-subscribe on mount
  useEffect(() => {
    let timeoutId: ReturnType<typeof setTimeout> | null = null;

    if (autoSubscribe && isAuthenticated && isConnected) {
      // Defer to avoid sync setState in effect
      timeoutId = setTimeout(() => {
        startSubscription();
      }, 0);
    }

    return () => {
      if (timeoutId) clearTimeout(timeoutId);
      subscriptionRef.current?.unsubscribe();
    };
  }, [autoSubscribe, isAuthenticated, isConnected, startSubscription]);

  const [run, setRun] = useState(0);

  // Announced files that have since been deleted. Asked only when there is one
  // to ask about: the request may need the user's approval. A refusal is not
  // kept, so refresh asks again.
  const [stored, setStored] = useState<{ for: string; list: StoredFiles | null; failed: boolean } | null>(null);
  const hasAnnounced = state.items.some(isOnOurStore);
  useEffect(() => {
    if (!checkStored || !hasAnnounced || !pubkey || !signer) return;
    let cancelled = false;
    listStored(signer, pubkey).then(
      (list) => !cancelled && setStored({ for: pubkey, list, failed: false }),
      () => !cancelled && setStored({ for: pubkey, list: null, failed: true }),
    );
    return () => {
      cancelled = true;
    };
  }, [checkStored, hasAnnounced, pubkey, signer, run]);

  const refresh = useCallback(() => {
    startSubscription();
    setRun((n) => n + 1);
  }, [startSubscription]);

  const relays = withReachability(state, unreachable);
  const known = stored && stored.for === pubkey ? stored : null;
  const announced = known?.list ? relays.items.filter((f) => !isGone(f, known.list!)) : relays.items;
  const items = newestFiles(announced, limit);
  // Not shown until checked, or a deleted file would flash up and vanish.
  const checking = checkStored && Boolean(signer) && hasAnnounced && !known;
  const isLoading = checking || (items.length === 0 && relays.isLoading);
  const notice =
    relays.error ?? (known?.failed ? 'Space could not check whether all of these files still exist.' : null);
  return {
    items,
    isLoading,
    // With files to show, a source that failed does not hide them; the notice says so.
    error: items.length === 0 && !isLoading ? relays.error : null,
    notice: items.length > 0 ? notice : null,
    lastUpdated: relays.lastUpdated,
    refresh,
  };
}
