/**
 * @fileoverview One opened thread, public or private (threads.md 3.3, 6).
 *
 * Public: signed kind 11 / 1111 events, so the author shown is the signer.
 * Replies nest NIP-22 style; the owner can archive, after which the thread is
 * read-only and replies dated after the label are hidden and counted.
 *
 * Private: the sealed messages whose key the user holds. A v2 message is
 * signed by its author inside the encryption, so its sender is shown as proven;
 * a v1 sender is an unverified key. The envelope's `from` is never promoted to
 * a name. v2 messages nest by the parent pointer sealed inside them
 * (sealedNesting.ts); v1 ones have no id to point at, so they sit at the top
 * level and cannot be answered directly.
 *
 * A kit gate request in a private thread shows the request's own signed text
 * and a Yes button. The yes is an event signed by the user's own signer, sent
 * as the whole text of a message (gateRequest.ts); only a yes signed by the
 * signed-in key marks the request answered.
 */

import { NotAMember, OutsidersLine } from '@/components/projects/ProjectNotices';
import { useState, useCallback, useMemo, type ReactNode } from 'react';
import { useAuthStore } from '@/stores/authStore';
import { useHeadlessAdapters } from '@/services/nostr';
import {
  replyToPublicThread,
  archivePublicThread,
  useThreadKeyStore,
  useBucketWriter,
  type PublicThreadItem,
  type StandaloneThread,
} from '@/services/threads';
import { nestMessages, type MessageNode } from '@/services/threads/sealedNesting';
import type { SealedReplyTarget } from '@/services/threads/giftWrap';
import { THREAD_KIND } from '@/services/threads/threadEvents';
import { THREAD_ROOT_KIND } from '@cloistr/threads';
import type { GateRequest, GateYesSigner } from '@/services/threads/gateRequest';
import { useAuth } from '@/components/auth/AuthProvider';
import { useArchivePrivateThread } from '@/services/threads/useCreatePrivateThread';
import { useThreadReactions } from '@/services/threads/useThreadReactions';
import { UnverifiedSender, shortNpub } from './sealedParts';
import { BranchToggle, SortControl, useTreeControls, type TreeControls } from './treeControls';

type Node = PublicThreadItem['thread']['replies'][number];

const publicIds = (n: Node) => [n.id];
/** A fleet reaction may name a message by the kit's own id for it. */
const sealedIds = (n: MessageNode) => [n.rumorId, n.kitId];

/** The root and every reply, oldest first: what a public thread's reactions can name. */
function threadIds(thread: PublicThreadItem['thread']): string[] {
  const all: { id: string; createdAt: number }[] = [thread.root];
  const walk = (nodes: Node[]) => nodes.forEach((n) => (all.push(n), walk(n.replies)));
  walk(thread.replies);
  return all.sort((a, b) => a.createdAt - b.createdAt).map((n) => n.id);
}

export function PublicThreadDetail({
  item,
  onBack,
  repliesState = 'ready',
  path,
}: {
  item: PublicThreadItem;
  onBack: () => void;
  repliesState?: 'loading' | 'ready' | 'unreachable';
  /** The thread's own address, for Copy link. */
  path?: string;
}) {
  const { groupId, rootKind, outsiders } = item;
  const [showOutsiders, setShowOutsiders] = useState(false);
  const thread = showOutsiders ? item.full : item.thread;
  const { root } = thread;
  const { pubkey } = useAuthStore();
  const { signer, relay } = useHeadlessAdapters();
  const archived = thread.status === 'archived';
  const isOwner = Boolean(pubkey) && pubkey === root.pubkey;
  const reactions = useThreadReactions(useMemo(() => threadIds(thread), [thread]));
  const tree = useTreeControls<Node>(reactions, publicIds);

  const [replyTo, setReplyTo] = useState<{ id: string; pubkey: string } | null>(null);
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  const submit = useCallback(async () => {
    if (!signer || !relay || !text.trim()) return;
    const parent = replyTo ?? { id: root.id, pubkey: root.pubkey };
    setBusy(true);
    setErr(null);
    try {
      await replyToPublicThread(
        signer,
        relay,
        {
          rootId: root.id,
          rootPubkey: root.pubkey,
          rootKind,
          parentId: parent.id,
          parentPubkey: parent.pubkey,
          groupId: groupId ?? undefined,
        },
        text,
      );
      setText('');
      setReplyTo(null);
    } catch (e) {
      // The text stays: a failed send must not cost the user what they wrote.
      setErr(e instanceof Error ? e.message : 'Could not post the reply');
    } finally {
      setBusy(false);
    }
  }, [signer, relay, text, replyTo, root.id, root.pubkey, rootKind, groupId]);

  const archive = async () => {
    if (signer && relay) await archivePublicThread(signer, relay, root);
  };

  return (
    <div className="space-y-4">
      <DetailHeader onBack={onBack} title={root.subject || 'Untitled thread'}>
        <span className="shrink-0 rounded bg-cloistr-light/10 px-1.5 py-0.5 text-xs text-cloistr-light/70">Public</span>
        {archived && (
          <span className="shrink-0 rounded bg-cloistr-warning/15 px-1.5 py-0.5 text-xs text-cloistr-warning">Archived</span>
        )}
        {path && <CopyLink path={path} />}
      </DetailHeader>

      {isOwner && !archived && <ArchiveControl onArchive={archive} disabled={!signer || !relay} />}

      <div className="space-y-2">
        <Message author={<Author pubkey={root.pubkey} outsider={outsiders.has(root.id)} />} createdAt={root.createdAt} text={root.content} />
        <OutsidersLine count={item.foldedReplies} what="reply" open={showOutsiders} onToggle={() => setShowOutsiders((v) => !v)} />
        {thread.replies.length > 1 && <SortControl mode={tree.mode} setMode={tree.setMode} />}
        {thread.replies.length === 0 && (
          <p className="text-xs text-cloistr-light/50">
            {repliesState === 'loading'
              ? 'Loading replies…'
              : repliesState === 'unreachable'
                ? "Could not load this thread's replies."
                : 'No replies yet.'}
          </p>
        )}
        {tree.order(thread.replies).map((node) => (
          <ReplyTree
            key={node.id}
            node={node}
            tree={tree}
            outsiders={outsiders}
            onSelect={archived ? undefined : (n) => setReplyTo({ id: n.id, pubkey: n.pubkey })}
          />
        ))}
      </div>

      {thread.hiddenLaterReplies > 0 && (
        <p className="text-xs text-cloistr-light/50">
          {thread.hiddenLaterReplies} later {thread.hiddenLaterReplies === 1 ? 'reply' : 'replies'} hidden: posted after
          the thread was archived.
        </p>
      )}

      {err && <p className="text-xs text-cloistr-error">{err}</p>}

      {archived ? (
        <p className="text-xs text-cloistr-light/50">This thread is archived and read-only.</p>
      ) : (
        <ReplyBox
          value={text}
          onChange={setText}
          onSend={() => void submit()}
          busy={busy}
          disabledReason={!signer || !relay ? 'Sign in to reply.' : null}
          context={
            replyTo && <ReplyingTo pubkey={replyTo.pubkey} onClear={() => setReplyTo(null)} />
          }
          placeholder="Reply…"
        />
      )}
    </div>
  );
}

export function PrivateThreadDetail({
  thread,
  onBack,
  path,
}: {
  thread: StandaloneThread;
  onBack: () => void;
  path?: string;
}) {
  const { pubkey } = useAuthStore();
  const keyStore = useThreadKeyStore();
  const { sendMessage, canPublish } = useBucketWriter();
  const { signer } = useAuth();
  const archiveThread = useArchivePrivateThread();
  const archived = thread.status === 'archived';
  const threadPk = thread.threadKey.slice('sealed:'.length);

  // Requests the signed-in key has already said a signed yes to. Anyone's
  // yes is shown as what it is, but only your own one stops asking you.
  const answeredByMe = useMemo(
    () =>
      new Set(
        thread.messages
          .filter((m) => m.gateYes && pubkey && m.gateYes.signer === pubkey)
          .map((m) => m.gateYes!.requestId),
      ),
    [thread.messages, pubkey],
  );
  const gate: GateContext = { answeredByMe, signer, threadPk, pubkey };

  const nodes = useMemo(() => nestMessages(thread.messages), [thread.messages]);
  const tree = useTreeControls<MessageNode>(thread.reactions, sealedIds);

  const [replyTo, setReplyTo] = useState<MessageNode | null>(null);
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  const send = useCallback(async () => {
    const secret = keyStore.exportHex(threadPk);
    if (!pubkey || !signer || !secret || !text.trim()) return;
    setBusy(true);
    setErr(null);
    try {
      await sendMessage(text.trim(), signer, secret, replyTo ? replyTarget(replyTo) : openingTarget(thread));
      setText('');
      setReplyTo(null);
    } catch (e) {
      // The text stays, and the relay's own reason is shown.
      setErr(e instanceof Error ? e.message : 'Failed to send');
    } finally {
      setBusy(false);
    }
  }, [keyStore, threadPk, pubkey, signer, text, replyTo, thread, sendMessage]);

  return (
    <div className="space-y-4">
      <DetailHeader onBack={onBack} title={thread.title}>
        <span className="shrink-0 rounded bg-cloistr-light/10 px-1.5 py-0.5 text-xs text-cloistr-light/70">🔒 Private</span>
        {archived && (
          <span className="shrink-0 rounded bg-cloistr-warning/15 px-1.5 py-0.5 text-xs text-cloistr-warning">Archived</span>
        )}
        {path && <CopyLink path={path} />}
      </DetailHeader>

      {thread.root && thread.root.pubkey === pubkey && !archived && (
        <ArchiveControl onArchive={() => archiveThread(threadPk)} disabled={!signer || !canPublish} />
      )}

      <p className="text-xs text-cloistr-light/50">
        {nodes.length === 0
          ? 'Nothing from the last two days is on the relays. Private messages are kept for about two days for now.'
          : 'Private messages are kept for about two days for now.'}
      </p>
      {nodes.length > 1 && <SortControl mode={tree.mode} setMode={tree.setMode} />}
      <ol className="space-y-2">
        {tree.order(nodes).map((node) => (
          <li key={node.id}>
            <SealedReplyTree node={node} tree={tree} gate={gate} onSelect={archived ? undefined : setReplyTo} />
          </li>
        ))}
      </ol>

      {err && <p className="text-xs text-cloistr-error">{err}</p>}

      {(thread.hiddenLater ?? 0) > 0 && (
        <p className="text-xs text-cloistr-light/50">
          {thread.hiddenLater} later {thread.hiddenLater === 1 ? 'reply' : 'replies'} hidden: posted after the thread was
          archived.
        </p>
      )}
      {archived ? (
        <p className="text-xs text-cloistr-light/50">This thread is archived and read-only.</p>
      ) : (
        <ReplyBox
          value={text}
          onChange={setText}
          onSend={() => void send()}
          busy={busy}
          disabledReason={
            !pubkey || !signer ? 'Sign in to reply.' : !canPublish ? 'Not connected to a relay yet, so this cannot be sent.' : null
          }
          context={replyTo && <ReplyingTo pubkey={replyTo.pubkey} onClear={() => setReplyTo(null)} />}
          placeholder="Sealed reply…"
        />
      )}
    </div>
  );
}

/** What a reply to this message carries: the message itself, and its exchange's root. */
function replyTarget(m: MessageNode): SealedReplyTarget | null {
  if (!m.rumorId) return null;
  const parent = { parentId: m.rumorId, parentPubkey: m.pubkey, parentKind: m.rumorKind ?? THREAD_KIND };
  return m.rootId
    ? { ...parent, rootId: m.rootId, rootPubkey: m.rootPubkey, rootKind: m.rootKind }
    : { ...parent, rootId: m.rumorId, rootPubkey: m.pubkey, rootKind: parent.parentKind };
}

/** A message to the thread as a whole answers its opening message, still named after that has expired. */
function openingTarget(thread: StandaloneThread): SealedReplyTarget | null {
  if (!thread.root) return null;
  const { id, pubkey } = thread.root;
  return { parentId: id, parentPubkey: pubkey, parentKind: THREAD_ROOT_KIND, rootId: id, rootPubkey: pubkey, rootKind: THREAD_ROOT_KIND };
}

function ReplyingTo({ pubkey, onClear }: { pubkey: string; onClear: () => void }) {
  return (
    <>
      Replying to {shortNpub(pubkey)}{' '}
      <button onClick={onClear} className="text-cloistr-light/40 hover:text-cloistr-light">
        clear
      </button>
    </>
  );
}

/** Archive, with a confirmation. The same for public and private threads. */
function ArchiveControl({ onArchive, disabled }: { onArchive: () => Promise<void>; disabled: boolean }) {
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  const archive = async () => {
    setBusy(true);
    setErr(null);
    try {
      await onArchive();
      setConfirming(false);
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Could not archive the thread');
    } finally {
      setBusy(false);
    }
  };

  if (!confirming) {
    return (
      <button onClick={() => setConfirming(true)} className="text-xs text-cloistr-light/60 hover:text-cloistr-light">
        Archive thread
      </button>
    );
  }
  return (
    <div
      role="alertdialog"
      aria-label="Archive this thread?"
      className="rounded border border-cloistr-warning/40 bg-cloistr-warning/10 p-3 text-sm text-cloistr-light"
    >
      <p className="font-medium">Archive this thread?</p>
      <p className="mt-1 text-xs text-cloistr-light/70">
        It becomes read-only and leaves the active list. It stays searchable, and it cannot be deleted.
      </p>
      {err && <p className="mt-1 text-xs text-cloistr-error">{err}</p>}
      <div className="mt-2 flex gap-2">
        <button
          onClick={() => void archive()}
          disabled={busy || disabled}
          className="rounded bg-cloistr-primary px-3 py-1 text-xs text-cloistr-dark disabled:opacity-50"
        >
          {busy ? 'Archiving…' : 'Archive'}
        </button>
        <button
          onClick={() => setConfirming(false)}
          className="rounded px-3 py-1 text-xs text-cloistr-light/60 hover:bg-cloistr-light/5 hover:text-cloistr-light"
        >
          Cancel
        </button>
      </div>
    </div>
  );
}

function CopyLink({ path }: { path: string }) {
  const [state, setState] = useState<'idle' | 'copied' | 'failed'>('idle');
  const url = `${window.location.origin}${path}`;
  return (
    <span className="ml-auto shrink-0 text-xs text-cloistr-light/60" role="status">
      {state === 'failed' ? (
        <span className="break-all">{url}</span>
      ) : (
        <button
          onClick={() => void navigator.clipboard.writeText(url).then(() => setState('copied'), () => setState('failed'))}
          className="min-h-[44px] px-2 hover:text-cloistr-light sm:min-h-0"
        >
          {state === 'copied' ? 'Link copied' : 'Copy link'}
        </button>
      )}
    </span>
  );
}

function DetailHeader({ onBack, title, children }: { onBack: () => void; title: string; children?: ReactNode }) {
  return (
    <div className="flex items-center gap-3">
      <button onClick={onBack} className="shrink-0 text-xs text-cloistr-light/60 hover:text-cloistr-light">
        ← Back
      </button>
      <h2 className="min-w-0 truncate text-base font-medium text-cloistr-light">{title}</h2>
      {children}
    </div>
  );
}

/**
 * One level's own indent. Replies are nested boxes, so their margins add up:
 * each box adds only its own step, and none past level 4, keeping the total at
 * 64px. (Giving each box its full depth's indent pushed level 8 out by 416px,
 * past the edge of a phone.)
 */
function indentStep(depth: number): string {
  return depth >= 1 && depth <= 4 ? '16px' : '0px';
}

/** Who wrote it; marked when they are not in the project. */
function Author({ pubkey, outsider }: { pubkey: string; outsider: boolean }) {
  return (
    <>
      {shortNpub(pubkey)} {outsider && <NotAMember />}
    </>
  );
}

function ReplyTree({
  node,
  tree,
  outsiders,
  onSelect,
}: {
  node: Node;
  tree: TreeControls<Node>;
  outsiders: ReadonlySet<string>;
  onSelect?: (n: Node) => void;
}) {
  const collapsed = tree.isCollapsed(node.id);
  return (
    <div style={{ marginLeft: indentStep(node.depth) }} className="space-y-2">
      <Message
        author={<Author pubkey={node.pubkey} outsider={outsiders.has(node.id)} />}
        createdAt={node.createdAt}
        text={node.content}
        onReply={onSelect && (() => onSelect(node))}
        actions={<BranchToggle node={node} collapsed={collapsed} onToggle={() => tree.toggle(node.id)} />}
      />
      {!collapsed &&
        tree.order(node.replies).map((child) => (
          <ReplyTree key={child.id} node={child} tree={tree} outsiders={outsiders} onSelect={onSelect} />
        ))}
    </div>
  );
}

interface GateContext {
  answeredByMe: Set<string>;
  signer: GateYesSigner | null;
  threadPk: string;
  pubkey: string | null;
}

function SealedReplyTree({
  node,
  tree,
  gate,
  onSelect,
}: {
  node: MessageNode;
  tree: TreeControls<MessageNode>;
  gate: GateContext;
  onSelect?: (n: MessageNode) => void;
}) {
  const request = node.grantRequest;
  const collapsed = tree.isCollapsed(node.id);
  return (
    <div style={{ marginLeft: indentStep(node.depth) }} className="space-y-2">
      <Message
        // A signed yes names the key that signed it, and so does a v2 seal.
        author={
          node.gateYes ? (
            shortNpub(node.gateYes.signer)
          ) : node.verified ? (
            shortNpub(node.pubkey)
          ) : (
            <UnverifiedSender pubkeyHex={node.pubkey} />
          )
        }
        createdAt={node.createdAt}
        approx={node.approxTime === true}
        text={request ? null : node.text}
        onReply={node.rumorId && onSelect ? () => onSelect(node) : undefined}
        actions={<BranchToggle node={node} collapsed={collapsed} onToggle={() => tree.toggle(node.id)} />}
      >
        {request && (
          <GateRequestCard
            // Per account: one key's "sent" must not show for the next key signed in.
            key={gate.pubkey ?? 'signed-out'}
            request={request}
            answered={gate.answeredByMe.has(request.id)}
            signer={gate.signer}
            threadPk={gate.threadPk}
          />
        )}
        {!node.rumorId && (
          <p className="mt-1 text-xs text-cloistr-light/40">Older message: it can&apos;t be replied to directly.</p>
        )}
      </Message>
      {!collapsed &&
        tree
          .order(node.replies)
          .map((child) => <SealedReplyTree key={child.id} node={child} tree={tree} gate={gate} onSelect={onSelect} />)}
    </div>
  );
}

/**
 * A kit gate asking the user to let one exact change through. Shows the
 * request's own signed text, never the envelope body around it: the yes signs
 * the request's id, and the id covers that text, so it is what is approved.
 */
function GateRequestCard({
  request,
  answered,
  signer,
  threadPk,
}: {
  request: GateRequest;
  answered: boolean;
  signer: GateYesSigner | null;
  threadPk: string;
}) {
  const keyStore = useThreadKeyStore();
  const { sendGateYes, canPublish } = useBucketWriter();
  const [busy, setBusy] = useState(false);
  const [sent, setSent] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  const sayYes = useCallback(async () => {
    const secret = keyStore.exportHex(threadPk);
    if (!signer || !secret || busy) return;
    setBusy(true);
    setErr(null);
    try {
      await sendGateYes(signer, request.id, secret);
      setSent(true);
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Could not send your yes');
    } finally {
      setBusy(false);
    }
  }, [keyStore, threadPk, signer, busy, sendGateYes, request.id]);

  return (
    <div className="mt-1 text-sm text-cloistr-light">
      <p className="whitespace-pre-wrap break-words">{request.text}</p>
      {answered || sent ? (
        <p className="mt-2 text-xs text-cloistr-light/60">
          {answered ? 'You sent a signed yes to this.' : 'Signed yes sent. The gate checks it on the next push.'}
        </p>
      ) : (
        <div className="mt-2">
          {err && <p className="mb-1 text-xs text-cloistr-error">{err}</p>}
          {!signer && (
            <p className="mb-1 text-xs text-cloistr-light/60">
              Sign in with your own key to answer this. A yes only counts when your own signer signs it.
            </p>
          )}
          <button
            onClick={() => void sayYes()}
            disabled={!signer || !canPublish || busy}
            className="rounded bg-cloistr-primary px-3 py-1 text-xs text-cloistr-dark disabled:opacity-50"
          >
            {busy ? 'Signing…' : 'Yes, let this change through'}
          </button>
        </div>
      )}
    </div>
  );
}

function Message({
  author,
  createdAt,
  approx = false,
  text,
  onReply,
  actions,
  children,
}: {
  author: ReactNode;
  createdAt: number;
  approx?: boolean;
  text: string | null;
  onReply?: () => void;
  actions?: ReactNode;
  children?: ReactNode;
}) {
  return (
    <div className="rounded border border-cloistr-light/10 bg-cloistr-light/5 p-3">
      <div className="flex items-center justify-between gap-2 text-xs text-cloistr-light/50">
        <span className="font-mono">{author}</span>
        <SentAt at={createdAt} approx={approx} />
      </div>
      {text !== null && <p className="mt-1 whitespace-pre-wrap break-words text-sm text-cloistr-light">{text}</p>}
      {children}
      <div className="mt-1 flex flex-wrap items-center gap-3">
        {onReply && (
          <button
            onClick={onReply}
            className="min-h-[44px] px-1 text-xs text-cloistr-light/50 hover:text-cloistr-light sm:min-h-0"
          >
            Reply
          </button>
        )}
        {actions}
      </div>
    </div>
  );
}

/**
 * An approximate time is a wrap's randomised one, up to a day early, so a
 * clock time would be precise-looking and wrong: show the day only.
 */
export function SentAt({ at, approx }: { at: number; approx: boolean }) {
  const d = new Date(at * 1000);
  if (!approx) return <>{d.toLocaleString()}</>;
  return <span title="Exact time not recorded by the sender">~{d.toLocaleDateString()}</span>;
}

/** A reply box that says why it cannot send rather than vanishing. */
function ReplyBox({
  value,
  onChange,
  onSend,
  busy,
  disabledReason,
  context,
  placeholder,
}: {
  value: string;
  onChange: (v: string) => void;
  onSend: () => void;
  busy: boolean;
  disabledReason: string | null;
  context?: ReactNode;
  placeholder: string;
}) {
  return (
    <div className="space-y-2 border-t border-cloistr-light/10 pt-3">
      {context && <div className="text-xs text-cloistr-light/60">{context}</div>}
      {disabledReason && <p className="text-xs text-cloistr-light/50">{disabledReason}</p>}
      <div className="flex gap-2">
        <input
          type="text"
          value={value}
          placeholder={placeholder}
          aria-label={placeholder}
          disabled={Boolean(disabledReason)}
          onChange={(e) => onChange(e.target.value)}
          onKeyDown={(e) => e.key === 'Enter' && value.trim() && !busy && onSend()}
          className="min-w-0 flex-1 rounded border border-cloistr-light/10 bg-cloistr-light/5 p-2 text-sm text-cloistr-light disabled:opacity-50"
        />
        <button
          onClick={onSend}
          disabled={busy || !value.trim() || Boolean(disabledReason)}
          className="rounded bg-cloistr-primary px-4 text-sm text-cloistr-dark disabled:opacity-50"
        >
          {busy ? '…' : 'Send'}
        </button>
      </div>
    </div>
  );
}
