/**
 * @fileoverview Manage the operator's own kind:10030 emoji list.
 *
 * Reachable from the reaction picker's "Customize" entry (ReactionPicker.tsx).
 * There is no app-wide Settings page in this codebase yet (checked: only
 * GroupSettings.tsx exists, and that is per-project), so the picker is
 * currently the only entry point -- add a second one here if a Settings view
 * is ever built.
 *
 * SAME PRIVACY RULE AS THE PICKER: a custom entry's own url is never put in
 * an <img>. Its picture is shown only from the copy on Cloistr's file server
 * (CustomEmoji, via useMirrorSign); until that copy exists it shows as
 * `:shortcode:` text.
 */

import { useEffect, useRef, useState, type FormEvent } from 'react';
import { isRenderable, isOwnFile, resolveIcon } from '@/services/social/emojiSets';
import { useMirrorSign } from '@/services/cloistr/useMirrorSign';
import { config } from '@/config/environment';
import { shortNpub } from '@/components/threads/sealedParts';
import { useEmojiListEditor } from '@/services/social/useEmojiListEditor';

interface Props {
  isOpen: boolean;
  onClose: () => void;
}

export function EmojiListEditor({ isOpen, onClose }: Props) {
  const {
    entries,
    isLoading,
    loadFailed,
    isBusy,
    error,
    notice,
    reload,
    addUnicode,
    addCustom,
    addUploaded,
    addSet,
    removeSet,
    sets,
    remove,
    moveUp,
    moveDown,
    dismiss,
  } = useEmojiListEditor();

  const { sign, mirrorMap } = useMirrorSign();

  const [nativeInput, setNativeInput] = useState('');
  const [nativeShortcode, setNativeShortcode] = useState('');
  const [customShortcode, setCustomShortcode] = useState('');
  const [customUrl, setCustomUrl] = useState('');
  const [uploadShortcode, setUploadShortcode] = useState('');
  const [uploadFile, setUploadFile] = useState<File | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const [setInput, setSetInput] = useState('');

  const modalRef = useRef<HTMLDivElement>(null);

  // Pre-sign every not-our-own custom url so the picture, if it resolves,
  // is ready by the time it renders rather than one mirror round trip late.
  useEffect(() => {
    const urls = entries
      .filter((e) => e.url && !isOwnFile(e.url, config.blossomApiUrl))
      .map((e) => e.url as string);
    if (urls.length > 0) void sign(urls);
  }, [entries, sign]);

  useEffect(() => {
    if (!isOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [isOpen, onClose]);

  if (!isOpen) return null;

  const submitUnicode = async (e: FormEvent) => {
    e.preventDefault();
    await addUnicode(nativeInput, nativeShortcode);
    setNativeInput('');
    setNativeShortcode('');
  };

  const submitCustom = async (e: FormEvent) => {
    e.preventDefault();
    await addCustom(customShortcode, customUrl);
    setCustomShortcode('');
    setCustomUrl('');
  };

  const submitUpload = async (e: FormEvent) => {
    e.preventDefault();
    if (!uploadFile) return;
    // Refused: what was typed and chosen stays, to be put right.
    if (!(await addUploaded(uploadShortcode, uploadFile))) return;
    setUploadShortcode('');
    setUploadFile(null);
    if (fileInput.current) fileInput.current.value = '';
  };

  const submitSet = async (e: FormEvent) => {
    e.preventDefault();
    // Cleared first: whatever happens next, a secret key pasted here by mistake
    // does not stay on screen.
    const pasted = setInput;
    setSetInput('');
    await addSet(pasted);
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center overflow-y-auto bg-black/60 p-4 backdrop-blur-sm"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        ref={modalRef}
        role="dialog"
        aria-modal="true"
        aria-label="Customize your reaction emoji"
        className="my-auto max-h-[90dvh] w-full max-w-md overflow-y-auto rounded-lg border border-cloistr-light/10 bg-cloistr-dark p-6 shadow-xl"
      >
        <div className="mb-4 flex items-center justify-between">
          <h2 className="text-lg font-semibold text-cloistr-light">Your reaction emoji</h2>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close"
            className="text-cloistr-light/50 hover:text-cloistr-light"
          >
            &times;
          </button>
        </div>

        {(error || notice) && (
          <div
            role={error ? 'alert' : 'status'}
            className={`mb-3 flex items-start justify-between gap-2 rounded px-3 py-2 text-sm ${
              error
                ? 'bg-cloistr-error/10 text-cloistr-error'
                : 'bg-cloistr-primary/10 text-cloistr-primary'
            }`}
          >
            <span>{error ?? notice}</span>
            <button type="button" onClick={dismiss} className="shrink-0 opacity-70 hover:opacity-100">
              &times;
            </button>
          </div>
        )}

        {isLoading && <p className="text-sm text-cloistr-light/40">Loading your list…</p>}

        {!isLoading && loadFailed && (
          <div className="mb-3 rounded bg-cloistr-error/10 px-3 py-2 text-sm text-cloistr-error">
            Could not load your current list.
            <button type="button" onClick={reload} className="ml-2 underline">
              Try again
            </button>
          </div>
        )}

        {!isLoading && !loadFailed && (
          <ul className="mb-4 divide-y divide-cloistr-light/10" aria-label="Your emoji">
            {entries.length === 0 && (
              <li className="py-2 text-sm text-cloistr-light/40">
                You have no emoji of your own yet. Add one below.
              </li>
            )}
            {entries.map((entry, index) => {
              const resolution = entry.url ? resolveIcon(entry, mirrorMap, config.blossomApiUrl) : null;
              return (
              <li key={entry.shortcode} className="flex flex-wrap items-center gap-2 py-2">
                <span className="flex w-8 justify-center text-lg" aria-hidden="true">
                  {isRenderable(entry) ? (
                    entry.native
                  ) : resolution && (resolution.kind === 'own' || resolution.kind === 'mirrored') ? (
                    <img
                      referrerPolicy="no-referrer"
                      src={resolution.url}
                      alt={`:${entry.shortcode}:`}
                      className="h-7 w-7 rounded object-contain"
                      loading="lazy"
                    />
                  ) : null}
                </span>
                <span className="min-w-0 flex-1 truncate text-sm text-cloistr-light/80">
                  :{entry.shortcode}:
                  {resolution?.kind === 'text' && (
                    <span className="text-cloistr-light/40"> (image not loaded yet)</span>
                  )}
                </span>
                <button
                  type="button"
                  disabled={isBusy || index === 0}
                  onClick={() => moveUp(entry.shortcode)}
                  aria-label={`Move :${entry.shortcode}: up`}
                  className="min-h-[44px] min-w-[44px] rounded px-1.5 py-0.5 text-cloistr-light/60 hover:bg-cloistr-light/10 disabled:opacity-30"
                >
                  ↑
                </button>
                <button
                  type="button"
                  disabled={isBusy || index === entries.length - 1}
                  onClick={() => moveDown(entry.shortcode)}
                  aria-label={`Move :${entry.shortcode}: down`}
                  className="min-h-[44px] min-w-[44px] rounded px-1.5 py-0.5 text-cloistr-light/60 hover:bg-cloistr-light/10 disabled:opacity-30"
                >
                  ↓
                </button>
                <button
                  type="button"
                  disabled={isBusy}
                  onClick={() => remove(entry.shortcode)}
                  aria-label={`Remove :${entry.shortcode}:`}
                  className="min-h-[44px] rounded px-1.5 py-0.5 text-cloistr-error/70 hover:bg-cloistr-error/10 disabled:opacity-30"
                >
                  Remove
                </button>
              </li>
              );
            })}
          </ul>
        )}

        {sets.length > 0 && (
          <ul className="mb-4 divide-y divide-cloistr-light/10" aria-label="Sets by other people">
            {sets.map((set) => (
              <li key={`${set.pubkey}:${set.identifier}`} className="flex items-center gap-2 py-2">
                <span className="min-w-0 flex-1 truncate text-sm text-cloistr-light/80">
                  {set.identifier || 'Unnamed set'}{' '}
                  <span className="text-xs text-cloistr-light/50">set by {shortNpub(set.pubkey)}</span>
                </span>
                <button
                  type="button"
                  disabled={isBusy}
                  onClick={() => void removeSet(set)}
                  aria-label={`Remove the set ${set.identifier || 'without a name'}`}
                  className="min-h-[44px] rounded px-1.5 py-0.5 text-cloistr-error/70 hover:bg-cloistr-error/10 disabled:opacity-30"
                >
                  Remove
                </button>
              </li>
            ))}
          </ul>
        )}

        <form onSubmit={submitUnicode} className="mb-3 flex flex-wrap items-end gap-2">
          <div className="flex-1">
            <label className="mb-1 block text-xs text-cloistr-light/50" htmlFor="emoji-native-input">
              Emoji character
            </label>
            <input
              id="emoji-native-input"
              type="text"
              value={nativeInput}
              onChange={(e) => setNativeInput(e.target.value)}
              placeholder="🔥"
              maxLength={16}
              disabled={isBusy}
              className="w-full rounded border border-cloistr-light/20 bg-cloistr-dark px-2 py-1.5 text-sm text-cloistr-light"
            />
          </div>
          <div className="flex-1">
            <label className="mb-1 block text-xs text-cloistr-light/50" htmlFor="emoji-native-shortcode">
              Shortcode
            </label>
            <input
              id="emoji-native-shortcode"
              type="text"
              value={nativeShortcode}
              onChange={(e) => setNativeShortcode(e.target.value)}
              placeholder="fire"
              disabled={isBusy}
              className="w-full rounded border border-cloistr-light/20 bg-cloistr-dark px-2 py-1.5 text-sm text-cloistr-light"
            />
          </div>
          <button
            type="submit"
            disabled={isBusy || !nativeInput.trim() || !nativeShortcode.trim()}
            className="min-h-[44px] rounded bg-cloistr-primary px-3 py-1.5 text-sm text-white disabled:opacity-40"
          >
            Add
          </button>
        </form>

        <form onSubmit={submitCustom} className="mb-3 flex flex-wrap items-end gap-2">
          <div className="flex-1">
            <label className="mb-1 block text-xs text-cloistr-light/50" htmlFor="emoji-custom-shortcode">
              Shortcode
            </label>
            <input
              id="emoji-custom-shortcode"
              type="text"
              value={customShortcode}
              onChange={(e) => setCustomShortcode(e.target.value)}
              placeholder="party"
              disabled={isBusy}
              className="w-full rounded border border-cloistr-light/20 bg-cloistr-dark px-2 py-1.5 text-sm text-cloistr-light"
            />
          </div>
          <div className="flex-[2]">
            <label className="mb-1 block text-xs text-cloistr-light/50" htmlFor="emoji-custom-url">
              Image URL (https://)
            </label>
            <input
              id="emoji-custom-url"
              type="text"
              value={customUrl}
              onChange={(e) => setCustomUrl(e.target.value)}
              placeholder="https://example.com/party.png"
              disabled={isBusy}
              className="w-full rounded border border-cloistr-light/20 bg-cloistr-dark px-2 py-1.5 text-sm text-cloistr-light"
            />
          </div>
          <button
            type="submit"
            disabled={isBusy || !customShortcode.trim() || !customUrl.trim()}
            className="min-h-[44px] rounded bg-cloistr-primary px-3 py-1.5 text-sm text-white disabled:opacity-40"
          >
            Add
          </button>
        </form>

        <form onSubmit={submitUpload} className="mb-3 flex flex-wrap items-end gap-2">
          <div className="flex-1">
            <label className="mb-1 block text-xs text-cloistr-light/50" htmlFor="emoji-upload-shortcode">
              Shortcode
            </label>
            <input
              id="emoji-upload-shortcode"
              type="text"
              value={uploadShortcode}
              onChange={(e) => setUploadShortcode(e.target.value)}
              placeholder="selfie"
              disabled={isBusy}
              className="w-full rounded border border-cloistr-light/20 bg-cloistr-dark px-2 py-1.5 text-sm text-cloistr-light"
            />
          </div>
          <div className="flex-[2]">
            <label className="mb-1 block text-xs text-cloistr-light/50" htmlFor="emoji-upload-file">
              Upload a picture
            </label>
            <input
              id="emoji-upload-file"
              ref={fileInput}
              type="file"
              accept="image/png,image/jpeg,image/gif,image/webp"
              onChange={(e) => setUploadFile(e.target.files?.[0] ?? null)}
              disabled={isBusy}
              className="block w-full min-h-[44px] text-sm text-cloistr-light file:mr-2 file:rounded file:border-0 file:bg-cloistr-light/10 file:px-2 file:py-1.5 file:text-cloistr-light"
            />
          </div>
          <button
            type="submit"
            disabled={isBusy || !uploadShortcode.trim() || !uploadFile}
            aria-describedby="emoji-upload-public"
            className="min-h-[44px] rounded bg-cloistr-primary px-3 py-1.5 text-sm text-white disabled:opacity-40"
          >
            Upload
          </button>
          <p id="emoji-upload-public" className="w-full text-xs text-cloistr-light/60">
            The picture will be public. It stays on Cloistr&rsquo;s file server even if you remove the icon.
          </p>
        </form>

        <form onSubmit={submitSet} className="flex flex-wrap items-end gap-2">
          <div className="min-w-0 flex-1">
            <label className="mb-1 block text-xs text-cloistr-light/50" htmlFor="emoji-set-input">
              Add someone else&rsquo;s set (naddr or 30030:pubkey:identifier)
            </label>
            <input
              id="emoji-set-input"
              type="text"
              value={setInput}
              onChange={(e) => setSetInput(e.target.value)}
              placeholder="naddr1… or 30030:pubkey:identifier"
              disabled={isBusy}
              className="w-full rounded border border-cloistr-light/20 bg-cloistr-dark px-2 py-1.5 text-sm text-cloistr-light"
            />
          </div>
          <button
            type="submit"
            disabled={isBusy || !setInput.trim()}
            className="min-h-[44px] rounded bg-cloistr-primary px-3 py-1.5 text-sm text-white disabled:opacity-40"
          >
            Add set
          </button>
        </form>

        <p className="mt-3 text-[11px] text-cloistr-light/30">
          Pictures are shown from a copy on Cloistr's file server, never loaded
          from the host they came from. Until a copy exists, an icon shows as
          its :name:.
        </p>
      </div>
    </div>
  );
}
