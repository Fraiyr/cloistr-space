/**
 * @fileoverview Collapse, reply counts and sort order for an opened thread,
 * the same for public and private ones. Collapsed branches and the chosen
 * order last while the thread is open and are kept nowhere.
 */

import { useCallback, useMemo, useState } from 'react';
import { useContactsStore } from '@/stores/contactsStore';
import { countDescendants, sortReplies, trustFrom, type Reaction, type SortMode } from '@/services/threads/replyRanking';

export interface TreeControls<T> {
  mode: SortMode;
  setMode: (mode: SortMode) => void;
  order: (nodes: T[]) => T[];
  isCollapsed: (id: string) => boolean;
  toggle: (id: string) => void;
}

/** `idsOf` gives every id a reaction may name a message by. Pass a stable function. */
export function useTreeControls<T extends { createdAt: number; pubkey: string }>(
  reactions: Reaction[] | undefined,
  idsOf: (node: T) => (string | undefined)[],
): TreeControls<T> {
  const [mode, setMode] = useState<SortMode>('best');
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(new Set());
  const contacts = useContactsStore((s) => s.contacts);
  // The list keeps people who were unfollowed; they get no extra trust.
  const trust = useMemo(
    () => trustFrom(new Set([...contacts.values()].filter((c) => c.isFollowing).map((c) => c.pubkey))),
    [contacts],
  );

  const byTarget = useMemo(() => {
    const out = new Map<string, Reaction[]>();
    for (const r of reactions ?? []) out.set(r.targetId, [...(out.get(r.targetId) ?? []), r]);
    return out;
  }, [reactions]);

  const order = useCallback(
    (nodes: T[]) => sortReplies(nodes, mode, (n) => idsOf(n).flatMap((id) => (id && byTarget.get(id)) || []), trust),
    [mode, byTarget, trust, idsOf],
  );

  const toggle = useCallback(
    (id: string) =>
      setCollapsed((prev) => {
        const next = new Set(prev);
        if (!next.delete(id)) next.add(id);
        return next;
      }),
    [],
  );

  return { mode, setMode, order, isCollapsed: (id) => collapsed.has(id), toggle };
}

const MODES: { mode: SortMode; label: string }[] = [
  { mode: 'best', label: 'Best' },
  { mode: 'newest', label: 'Newest' },
  { mode: 'oldest', label: 'Oldest' },
];

export function SortControl({ mode, setMode }: { mode: SortMode; setMode: (m: SortMode) => void }) {
  return (
    <div role="group" aria-label="Sort replies" className="flex items-center gap-1">
      {MODES.map((m) => (
        <button
          key={m.mode}
          aria-pressed={mode === m.mode}
          onClick={() => setMode(m.mode)}
          className={`min-h-[44px] rounded-full px-3 text-xs sm:min-h-[36px] ${
            mode === m.mode
              ? 'bg-cloistr-primary text-cloistr-dark'
              : 'bg-cloistr-light/5 text-cloistr-light/70 hover:bg-cloistr-light/10'
          }`}
        >
          {m.label}
        </button>
      ))}
    </div>
  );
}

/** Hide or show a comment's replies. Renders nothing when it has none. */
export function BranchToggle({
  node,
  collapsed,
  onToggle,
}: {
  node: Parameters<typeof countDescendants>[0];
  collapsed: boolean;
  onToggle: () => void;
}) {
  const n = countDescendants(node);
  if (n === 0) return null;
  return (
    <button
      aria-expanded={!collapsed}
      onClick={onToggle}
      className="min-h-[44px] px-1 text-xs text-cloistr-light/50 hover:text-cloistr-light sm:min-h-0"
    >
      {collapsed ? 'Show' : 'Hide'} {n} {n === 1 ? 'reply' : 'replies'}
    </button>
  );
}
