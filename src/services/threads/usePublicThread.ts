/**
 * @fileoverview One public thread by its root id, for an address that is not
 * in the user's own list: a project they are not in, or no project at all.
 */

import { useEffect, useMemo, useState } from 'react';
import type { NDKFilter } from '@nostr-dev-kit/ndk';
import { STATUS_LABEL_KIND, STATUS_NAMESPACE, THREAD_ROOT_KIND, type PublicEvent } from '@cloistr/threads';
import { useNdk, subscribeStream, type NDKEvent } from '@/services/nostr';
import { useProjectAuthors } from '@/services/groups/useProjectAuthors';
import { verifyFresh } from '../nostr/verifyFresh';
import { THREAD_KIND } from './threadEvents';
import { admitPublicEvent, foldPublicThreads, type PublicThreadItem } from './publicThreadList';

export const FIND_WAIT_MS = 10_000;

/**
 * Whether the thread's project says who its members are. 'none': it is in no project.
 * 'unverifiable': there is a list, but anyone could have written it.
 */
export type MembersKnown = 'none' | 'asking' | 'known' | 'unverifiable' | 'unknown';

export function usePublicThread(rootId: string | null): { item: PublicThreadItem | null; settled: boolean; members: MembersKnown } {
  const { subscribe, isConnected } = useNdk();
  const [state, setState] = useState<{ rootId: string; events: Map<string, PublicEvent> } | null>(null);
  const [settledFor, setSettledFor] = useState<string | null>(null);

  useEffect(() => {
    if (!rootId || !subscribe || !isConnected) return;
    const filters: NDKFilter[] = [
      { ids: [rootId] },
      { kinds: [THREAD_KIND], '#E': [rootId] },
      { kinds: [STATUS_LABEL_KIND], '#L': [STATUS_NAMESPACE], '#e': [rootId] },
    ];
    const sub = subscribeStream(subscribe, filters, {
      onEvent: (event: NDKEvent) => {
        const { id, pubkey, content, tags, sig } = event;
        const kind = event.kind ?? 0;
        const created_at = event.created_at ?? 0;
        if (![THREAD_ROOT_KIND, THREAD_KIND, STATUS_LABEL_KIND].includes(kind)) return;
        if (!sig || !verifyFresh({ id, pubkey, content, tags, sig, kind, created_at })) return;
        setState((prev) => {
          const events = prev?.rootId === rootId ? prev.events : new Map<string, PublicEvent>();
          return { rootId, events: new Map(events).set(id, { id, pubkey, content, tags, kind, created_at }) };
        });
      },
      onEose: () => setSettledFor(rootId),
    });
    const late = setTimeout(() => setSettledFor(rootId), FIND_WAIT_MS);
    return () => {
      clearTimeout(late);
      sub?.stop();
    };
  }, [rootId, subscribe, isConnected]);

  const root = rootId && state?.rootId === rootId ? state.events.get(rootId) : undefined;
  const projectId = root?.tags.find((t) => t[0] === 'h')?.[1] ?? '';
  const { authorsKey, isLoading, unknown, unverifiable } = useProjectAuthors(projectId);
  const members: MembersKnown = !projectId ? 'none' : isLoading ? 'asking' : unknown ? 'unknown' : unverifiable ? 'unverifiable' : 'known';

  const item = useMemo(() => {
    if (!rootId || state?.rootId !== rootId) return null;
    const events = [...state.events.values()];
    // Whoever holds the address may read it: the thread is public.
    const memberGroups = new Set(events.flatMap((e) => e.tags.filter((t) => t[0] === 'h').map((t) => t[1])));
    const comments = events
      .filter((e) => e.kind !== STATUS_LABEL_KIND)
      .flatMap((e) => admitPublicEvent(e, { memberGroups, me: null }) ?? []);
    const labels = events.filter((e) => e.kind === STATUS_LABEL_KIND);
    // Without a list nobody is marked, and the page says so.
    const membersOf = new Map(projectId && authorsKey ? [[projectId, new Set(authorsKey.split(','))] as const] : []);
    return foldPublicThreads(comments, labels, membersOf).find((t) => t.thread.root.id === rootId) ?? null;
  }, [rootId, state, projectId, authorsKey]);

  return { item, settled: rootId !== null && settledFor === rootId, members };
}
