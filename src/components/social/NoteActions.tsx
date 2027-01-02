/**
 * @fileoverview React, repost, quote, zap and share for one post, on its own
 * page and in lists that do not run the feed.
 */

import { useState, useMemo, useCallback, useEffect, useRef, type ComponentProps } from 'react';
import { Link } from 'react-router-dom';
import { useNdk, subscribeStream, notePath } from '@/services/nostr';
import { useNoteActions } from '@/services/social';
import { useEmojiSets } from '@/services/social/useEmojiSets';
import { isRenderable, reactionPayload, type EmojiEntry } from '@/services/social/emojiSets';
import { useMirrorSign } from '@/services/cloistr/useMirrorSign';
import { useContextMenuTrigger } from '@cloistr/ui';
import { useAuthStore } from '@/stores/authStore';
import { ReactionPicker } from './ReactionPicker';
import { EmojiListEditor } from './EmojiListEditor';
import { RepostMenu } from './RepostMenu';
import { QuoteComposer } from './QuoteComposer';
import { ShareMenu, ownRelayHints } from './ShareMenu';
import { ZapButton } from './ZapButton';
import type { NoteEngagementSeen } from '@/services/social/useListEngagement';
import { OWN_REACTION_WAIT_MS, useEngagementRelays } from '@/services/social/useEngagementRelays';
import type { AuthorProfile } from '@/services/profile/useAuthorProfiles';
import { REACTION_KIND, REPOST_KIND, type Note } from '@/types/social';
import type { NDKEvent } from '@nostr-dev-kit/ndk';

/**
 * The picker with the user's own icons, fetched when it opens. Fetching them
 * per post would cost a list of thirty posts thirty subscriptions.
 */
function OwnReactionPicker(props: Pick<ComponentProps<typeof ReactionPicker>, 'onPick' | 'onClose' | 'onManage'>) {
  const { emoji, isLoading } = useEmojiSets();
  const { sign, mirrorMap, isSigning } = useMirrorSign();
  useEffect(() => {
    const urls = emoji.flatMap((e) => (!isRenderable(e) && typeof e.url === 'string' ? [e.url] : []));
    if (urls.length > 0) void sign(urls);
  }, [emoji, sign]);
  return <ReactionPicker emoji={emoji} isLoading={isLoading} mirrorMap={mirrorMap} isMirroring={isSigning} {...props} />;
}

/**
 * Track whether the current user has reacted to / reposted a specific note,
 * and which of their events to reference in a NIP-09 retraction.
 *
 * Only needed in views that don't run useFeed (which carries the same
 * tracking). The subscription is cheap: authors:[pubkey] + #e:[noteId]
 * is at most a handful of events from the relay's perspective.
 *
 * The event id lives in a ref, not state, because it does not trigger a
 * re-render on its own — the boolean flag does that. The ref is what
 * survives into the undo handler without a stale-closure hazard.
 */
function useNoteOwnEngagement(noteId: string, seen: NoteEngagementSeen | undefined) {
  const { subscribe, isConnected, service } = useNdk();
  const { pubkey } = useAuthStore();
  const relays = useEngagementRelays();
  const [settledHere, setSettledHere] = useState(false);

  // Null until this screen learns or does something; then it overrides `seen`,
  // which still lists an event that has just been undone.
  const [reactedHere, setReacted] = useState<boolean | null>(null);
  const [repostedHere, setReposted] = useState<boolean | null>(null);
  const listed = seen !== undefined;
  const ownReactionIdRef = useRef<string | undefined>(undefined);
  const ownRepostIdRef = useRef<string | undefined>(undefined);
  // `seen` goes on listing an event for a while after it was undone.
  const undoneRef = useRef(new Set<string>());
  const stillThere = (id: string | undefined) => (id && !undoneRef.current.has(id) ? id : undefined);

  useEffect(() => {
    // A list asks once for all its notes and passes the answer in.
    if (listed || !subscribe || !isConnected || !pubkey) return;

    const sub = subscribeStream(
      subscribe,
      [{ kinds: [REACTION_KIND, REPOST_KIND], '#e': [noteId], authors: [pubkey] }],
      {
        onEvent: (event: NDKEvent) => {
          if (!event.id) return;
          if (event.kind === REACTION_KIND) {
            setReacted(true);
            ownReactionIdRef.current = event.id;
          } else if (event.kind === REPOST_KIND) {
            setReposted(true);
            ownRepostIdRef.current = event.id;
          }
        },
        onEose: () => setSettledHere(true),
      },
      { closeOnEose: false, relaySet: service?.getRelaySetFor(relays) }
    );
    const late = setTimeout(() => setSettledHere(true), OWN_REACTION_WAIT_MS);

    return () => {
      clearTimeout(late);
      sub.stop();
    };
  }, [listed, subscribe, isConnected, pubkey, noteId, relays, service]);

  return {
    settled: seen ? seen.settled : settledHere,
    reacted: reactedHere ?? Boolean(seen?.ownReactionId),
    setReacted,
    reposted: repostedHere ?? Boolean(seen?.ownRepostId),
    setReposted,
    getOwnReactionId: () => stillThere(ownReactionIdRef.current) ?? stillThere(seen?.ownReactionId),
    setOwnReactionId: (id: string | undefined) => {
      ownReactionIdRef.current = id;
    },
    getOwnRepostId: () => stillThere(ownRepostIdRef.current) ?? stillThere(seen?.ownRepostId),
    setOwnRepostId: (id: string | undefined) => {
      ownRepostIdRef.current = id;
    },
    /** From the tap on, not from the relay's answer: what is sent meanwhile is another event. */
    markUndone: (id: string, undone: boolean) => void (undone ? undoneRef.current.add(id) : undoneRef.current.delete(id)),
  };
}

/**
 * Action row for the featured (root) note in a thread.
 *
 * React with undo, repost / quote / undo-repost, and share. Same discipline
 * as the feed: optimistic update on tap, visible revert on failure. Same
 * "still loading" message when we know the user reacted but not with which
 * event — that is a distinct state from "did not react" and must not look
 * identical.
 *
 * NOT shown on reply cards: clicking a reply navigates to its own thread,
 * where it becomes the featured note and gets this row.
 *
 * In a list of posts, `seen` carries what one shared query found, and a link
 * to the replies is shown.
 */
export function NoteActions(props: NoteActionsProps) {
  // What was tapped here belongs to the account that tapped it.
  const { pubkey } = useAuthStore();
  return <ActionRow key={pubkey ?? 'signed-out'} {...props} />;
}

interface NoteActionsProps {
  note: Note;
  authorProfile?: AuthorProfile;
  seen?: NoteEngagementSeen;
}

function ActionRow({ note, authorProfile, seen }: NoteActionsProps) {
  const { react, repost, undo, canAct } = useNoteActions();
  const { relayStatuses } = useNdk();
  const quoteHints = useMemo(() => ownRelayHints(relayStatuses), [relayStatuses]);

  const [pickerOpen, setPickerOpen] = useState(false);
  const [quoting, setQuoting] = useState(false);
  const [emojiEditorOpen, setEmojiEditorOpen] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);

  const {
    settled,
    reacted,
    setReacted,
    reposted,
    setReposted,
    getOwnReactionId,
    setOwnReactionId,
    getOwnRepostId,
    setOwnRepostId,
    markUndone,
  } = useNoteOwnEngagement(note.id, seen);
  const counts = seen ?? note.engagement;

  const handleReact = useCallback(
    async (entry?: EmojiEntry) => {
      if (!canAct) return;

      // Tapping a filled heart retracts it. We need the id of our own kind:7
      // to name in the kind:5 — a boolean "I reacted" is not enough.
      if (!entry && reacted) {
        const reactionId = getOwnReactionId();
        if (!reactionId) {
          // We know the user reacted (relay returned their kind:7) but the
          // echo has not supplied its id yet. Saying so beats doing nothing.
          setActionError(
            'Cannot undo this reaction yet — still loading which one was yours.'
          );
          return;
        }

        setActionError(null);
        setReacted(false);

        markUndone(reactionId, true);
        try {
          await undo(reactionId);
        } catch (err) {
          // Revert visibly. A heart left empty after a failed retraction
          // claims something that did not happen.
          setReacted(true);
          markUndone(reactionId, false);
          setActionError(
            err instanceof Error
              ? `Reaction not removed. ${err.message}`
              : 'Reaction not removed.'
          );
        }
        return;
      }

      // A second reaction to the same post would be published for good.
      if (!settled && !reacted) {
        setActionError('Still checking whether you already reacted. Try again in a moment.');
        return;
      }

      setActionError(null);
      setReacted(true);

      const payload = entry ? reactionPayload(entry) : null;
      try {
        const outcome = await react(note.id, note.pubkey, payload?.content, payload?.tags);
        // Record what we just sent so undo can reference it at once, before
        // the relay echo comes back.
        setOwnReactionId(outcome.eventId);
      } catch (err) {
        setReacted(false);
        setActionError(
          err instanceof Error ? `Reaction not sent. ${err.message}` : 'Reaction not sent.'
        );
      }
    },
    [canAct, react, undo, settled, reacted, getOwnReactionId, setReacted, setOwnReactionId, markUndone, note.id, note.pubkey]
  );

  const handleRepost = useCallback(async () => {
    if (!canAct) return;

    if (reposted) {
      const repostId = getOwnRepostId();
      if (!repostId) {
        setActionError(
          'Cannot undo this repost yet — still loading which one was yours.'
        );
        return;
      }

      setActionError(null);
      setReposted(false);

      markUndone(repostId, true);
      try {
        await undo(repostId);
      } catch (err) {
        setReposted(true);
        markUndone(repostId, false);
        setActionError(
          err instanceof Error
            ? `Repost not removed. ${err.message}`
            : 'Repost not removed.'
        );
      }
      return;
    }

    if (!settled) {
      setActionError('Still checking whether you already reposted this. Try again in a moment.');
      return;
    }

    setActionError(null);
    setReposted(true);

    try {
      const outcome = await repost(note.id, note.pubkey);
      setOwnRepostId(outcome.eventId);
    } catch (err) {
      setReposted(false);
      setActionError(
        err instanceof Error ? `Repost not sent. ${err.message}` : 'Repost not sent.'
      );
    }
  }, [canAct, repost, undo, settled, reposted, getOwnRepostId, setReposted, setOwnRepostId, markUndone, note.id, note.pubkey]);

  // Plain click sends the default heart. Hold, right-click or ArrowDown
  // open the emoji picker.
  const { handlers: reactHandlers } = useContextMenuTrigger({
    onOpen: () => setPickerOpen(true),
    onActivate: () => void handleReact(),
    disabled: !canAct,
  });

  return (
    <div className="mt-3 space-y-2">
      <div className="flex flex-wrap items-center gap-5">
        {seen && (
          <Link
            to={notePath(note.id, [], note.pubkey)}
            aria-label={`Reply to this post (${seen.replies} ${seen.replies === 1 ? 'reply' : 'replies'})`}
            className="flex items-center gap-1.5 text-sm text-cloistr-light/40 hover:text-cloistr-primary"
          >
            <svg className="h-5 w-5" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M8 12h.01M12 12h.01M16 12h.01M21 12c0 4.418-4.03 8-9 8a9.863 9.863 0 01-4.255-.949L3 20l1.395-3.72C3.512 15.042 3 13.574 3 12c0-4.418 4.03-8 9-8s9 3.582 9 8z" />
            </svg>
            {seen.replies > 0 && seen.replies}
          </Link>
        )}
        <RepostMenu
          isReposted={reposted}
          canAct={canAct}
          count={counts.reposts}
          onToggle={() => void handleRepost()}
          onQuote={() => setQuoting(true)}
        />

        <div className="relative">
          <button
            {...reactHandlers}
            disabled={!canAct}
            aria-disabled={!canAct}
            aria-haspopup="menu"
            aria-label={`React to this post (${counts.reactions})`}
            aria-expanded={pickerOpen}
            title={
              canAct
                ? 'Click to react. Hold or right-click to choose an emoji.'
                : undefined
            }
            className={`flex items-center gap-2 text-sm ${
              !canAct
                ? 'cursor-not-allowed text-cloistr-light/20'
                : reacted
                  ? 'text-cloistr-error'
                  : 'text-cloistr-light/40 hover:text-cloistr-error'
            }`}
          >
            <svg
              className="h-5 w-5"
              fill={reacted ? 'currentColor' : 'none'}
              stroke="currentColor"
              viewBox="0 0 24 24"
            >
              <path
                strokeLinecap="round"
                strokeLinejoin="round"
                strokeWidth={2}
                d="M4.318 6.318a4.5 4.5 0 000 6.364L12 20.364l7.682-7.682a4.5 4.5 0 00-6.364-6.364L12 7.636l-1.318-1.318a4.5 4.5 0 00-6.364 0z"
              />
            </svg>
            {counts.reactions > 0 && counts.reactions}
          </button>

          {pickerOpen && (
            <OwnReactionPicker
              onPick={(entry) => {
                setPickerOpen(false);
                void handleReact(entry);
              }}
              onClose={() => setPickerOpen(false)}
              onManage={() => setEmojiEditorOpen(true)}
            />
          )}
        </div>

        <ZapButton
          eventId={note.id}
          eventPubkey={note.pubkey}
          address={authorProfile}
          canAct={canAct}
          zapAmountSats={counts.zapAmount}
          relays={quoteHints}
        />

        <ShareMenu noteId={note.id} authorPubkey={note.pubkey} />
      </div>

      {actionError && (
        <div
          role="alert"
          className="flex items-start gap-2 rounded bg-cloistr-error/10 p-2 text-xs text-cloistr-error"
        >
          <span>{actionError}</span>
          <button
            onClick={() => setActionError(null)}
            aria-label="Dismiss"
            className="ml-auto shrink-0 opacity-60 hover:opacity-100"
          >
            ×
          </button>
        </div>
      )}

      {quoting && (
        <QuoteComposer note={note} relays={quoteHints} onDone={() => setQuoting(false)} />
      )}

      {emojiEditorOpen && <EmojiListEditor isOpen onClose={() => setEmojiEditorOpen(false)} />}
    </div>
  );
}
