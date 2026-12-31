/**
 * @fileoverview What people who are not members posted under a project's id:
 * strangers, and members who have left since. The two cannot be told apart, so
 * neither is mixed in with the members' and neither disappears without a word.
 *
 * Asked for apart from the members' (useProjectAuthors.ts), so a flood of these
 * uses up its own limit and nobody else's.
 */
import { useEffect, useMemo, useState } from 'react';
import { useNdk, subscribeStream, type NDKEvent } from '@/services/nostr';

const LIMIT = 200;

export function useOutsiders<T extends { id: string; pubkey: string; groupId: string; createdAt: number }>(
  groupId: string,
  kind: number,
  /** Members, comma-joined; '' while they are not known, and then nobody is an outsider. */
  authorsKey: string,
  /** Must be the same function at every render. */
  parse: (event: NDKEvent) => T | null,
): T[] {
  const { subscribe, service, isConnected } = useNdk();
  const [found, setFound] = useState<Map<string, T>>(new Map());
  const known = authorsKey !== '';

  useEffect(() => {
    if (!subscribe || !isConnected || !groupId || !known) return;
    const sub = subscribeStream(
      subscribe,
      [{ kinds: [kind], '#h': [groupId], limit: LIMIT }],
      {
        onEvent: (event: NDKEvent) => {
          const item = parse(event);
          if (item) setFound((prev) => (prev.has(item.id) ? prev : new Map(prev).set(item.id, item)));
        },
      },
      { closeOnEose: false, relaySet: service?.getOwnRelaySet() },
    );
    return () => sub?.stop();
  }, [subscribe, service, isConnected, groupId, kind, known, parse]);

  return useMemo(() => {
    if (!known) return [];
    const members = new Set(authorsKey.split(','));
    return [...found.values()]
      .filter((x) => x.groupId === groupId && !members.has(x.pubkey))
      .sort((a, b) => a.createdAt - b.createdAt);
  }, [found, known, authorsKey, groupId]);
}
