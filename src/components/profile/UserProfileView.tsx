/**
 * @fileoverview Somebody else's profile: who they are, what they posted.
 *
 * Reached from an author name in the feed, or from a NIP-19 link pasted from
 * another client. The route parameter may be an npub, an nprofile carrying
 * relay hints, or a bare hex pubkey -- see identifiers.ts for why bare hex is
 * only accepted where the route tells us what it means.
 */

import { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { useParams, useNavigate, Navigate } from 'react-router-dom';
import {
  decodeIdentifier,
  decodeHexAs,
  encodeProfile,
  abbreviate,
  notePath,
  SecretKeyPastedError,
} from '@/services/nostr';
import { useAuthorProfiles } from '@/services/profile/useAuthorProfiles';
import { useNip05 } from '@/services/profile/useNip05';
import type { Nip05State } from '@/services/profile/useNip05';
import { useAuthorNotes } from '@/services/profile/useAuthorNotes';
import { useFollow, FOLLOW_BLOCKED_MESSAGE } from '@/services/profile/useFollow';
import { NoteContent, OVER_CARD_LINK } from '@/components/social/NoteContent';
import { NoteActions } from '@/components/social/NoteActions';
import { useListEngagement } from '@/services/social/useListEngagement';
import { FollowCounts } from './FollowCounts';
import { Avatar } from '@/components/social/Avatar';
import { useIsChosen, useLoadsMediaOf } from '@/services/social/strangerMedia';
import { isPublicHttps } from '@/services/social/publicUrl';

/** An address to link to; anything else (javascript:, a path in Space) is not one. */
function webAddress(text: string | undefined): string | null {
  const t = text?.trim();
  return t && /^https?:\/\//i.test(t) && URL.canParse(t) ? t : null;
}

/**
 * Verification badge for a NIP-05 address. Three distinguishable states:
 *   VERIFIED   - green check
 *   UNVERIFIED - amber cross (said they are X; confirmed they are not)
 *   UNKNOWN    - grey question (network or CORS failure; could not check)
 */
function Nip05Badge({ state }: { state: Nip05State | null }) {
  if (state === null) return null;
  if (state === 'verified') {
    return (
      <span
        title="NIP-05 verified"
        className="inline-block shrink-0 text-cloistr-success"
        aria-label="verified"
      >
        ✓
      </span>
    );
  }
  if (state === 'unverified') {
    return (
      <span
        title="NIP-05 address does not match this pubkey"
        className="inline-block shrink-0 text-cloistr-warning"
        aria-label="not verified"
      >
        ✗
      </span>
    );
  }
  return (
    <span
      title="NIP-05 could not be checked (network or CORS)"
      className="inline-block shrink-0 text-cloistr-light/30"
      aria-label="verification unknown"
    >
      ?
    </span>
  );
}

export function UserProfileView() {
  const { id = '' } = useParams();

  // Decoding can THROW for an nsec, and that must not reach an error boundary
  // as a generic crash -- the user needs to be told what they just pasted.
  const resolved = useMemo(() => {
    try {
      return { value: decodeIdentifier(id) ?? decodeHexAs(id, 'profile'), secret: false };
    } catch (e) {
      if (e instanceof SecretKeyPastedError) return { value: null, secret: true };
      throw e;
    }
  }, [id]);

  if (resolved.secret) {
    return (
      <div className="mx-auto max-w-2xl p-4">
        <div className="rounded-lg border border-cloistr-error/40 bg-cloistr-error/10 p-4">
          <h1 className="font-medium text-cloistr-error">That is a private key</h1>
          <p className="mt-2 text-sm text-cloistr-light/80">
            You pasted an <code>nsec</code>, which is your secret key, not a link. It has not been
            used or stored. If you pasted it anywhere else, treat it as compromised and rotate it.
          </p>
        </div>
      </div>
    );
  }

  if (!resolved.value || resolved.value.type !== 'profile') {
    return <Navigate to="/social" replace />;
  }

  // Keyed: nothing of one person's page may carry over to the next.
  return <ProfileBody key={resolved.value.pubkey} pubkey={resolved.value.pubkey} />;
}

function ProfileBody({ pubkey }: { pubkey: string }) {
  const navigate = useNavigate();
  const profiles = useAuthorProfiles(useMemo(() => [pubkey], [pubkey]));
  const chosen = useIsChosen(pubkey);
  const [theirRelays, setTheirRelays] = useState(false);
  const { notes, isLoading } = useAuthorNotes(pubkey, chosen || theirRelays);
  const follow = useFollow(pubkey);
  const engagement = useListEngagement(useMemo(() => notes.map((n) => n.id), [notes]));

  const profile = profiles.get(pubkey);
  // Checking asks a server this person named.
  const [checkAddress, setCheckAddress] = useState(false);
  const checking = chosen || checkAddress;
  const nip05State = useNip05(checking ? profile?.nip05 : undefined, pubkey);
  const name = profile?.displayName || profile?.name || abbreviate(encodeProfile(pubkey));

  return (
    <div className="mx-auto max-w-2xl space-y-6 p-4">
      {isPublicHttps(profile?.banner) && <Banner key={profile!.banner} src={profile!.banner!} pubkey={pubkey} />}
      <header className="flex flex-wrap items-start gap-4">
        <Avatar pubkey={pubkey} name={name} picture={profile?.picture} className="h-16 w-16 shrink-0 text-lg" />

        <div className="min-w-0 flex-1">
          <h1 className="truncate text-xl font-medium text-cloistr-light">{name}</h1>
          {profile?.nip05 && (
            <p className="flex items-center gap-1.5 text-sm text-cloistr-light/60">
              <span className="truncate">{profile.nip05}</span>
              {checking ? (
                <Nip05Badge state={nip05State} />
              ) : (
                <button onClick={() => setCheckAddress(true)} className="shrink-0 text-xs text-cloistr-primary underline hover:no-underline">
                  Check this address
                </button>
              )}
            </p>
          )}
          {profile?.lud16 && (
            <p className="truncate text-sm text-cloistr-light/50">
              &#x26A1; {profile.lud16}
            </p>
          )}
          <p className="mt-1 break-all font-mono text-xs text-cloistr-light/40">
            {abbreviate(encodeProfile(pubkey), 12)}
          </p>
          {webAddress(profile?.website) && (
            <a
              href={webAddress(profile?.website)!}
              target="_blank"
              rel="noopener noreferrer nofollow"
              className="block truncate text-sm text-cloistr-primary hover:underline"
            >
              {profile!.website!.trim().replace(/^https?:\/\//, '')}
            </a>
          )}
          {profile?.about && (
            <div className="mt-2">
              <NoteContent content={profile.about} compact />
            </div>
          )}
        </div>

        <FollowButton follow={follow} />
      </header>

      <FollowCounts key={pubkey} pubkey={pubkey} />

      {/* Said once, at the top, rather than silently disabling the button. */}
      {follow.blockedReason && follow.blockedReason !== 'self' && (
        <p role="status" className="text-xs text-cloistr-light/50">
          {FOLLOW_BLOCKED_MESSAGE[follow.blockedReason]}
        </p>
      )}

      {follow.error && (
        <div
          role="alert"
          className="flex items-start justify-between gap-3 rounded-lg border border-cloistr-error/30 bg-cloistr-error/5 p-3 text-sm text-cloistr-light/80"
        >
          <span>{follow.error}</span>
          <button
            onClick={follow.dismissError}
            className="shrink-0 text-xs text-cloistr-primary underline"
          >
            Dismiss
          </button>
        </div>
      )}

      <section>
        <h2 className="mb-2 text-sm font-medium text-cloistr-light/60">Notes</h2>

        {isLoading && notes.length === 0 && (
          <p className="text-sm text-cloistr-light/50">Loading notes…</p>
        )}

        {/* "Nothing here" and "we could not reach a relay" are different, and
            this only knows the first once loading has settled. */}
        {!isLoading && notes.length === 0 && (
          <p className="text-sm text-cloistr-light/50">
            No notes found for this person on the relays we can reach.
          </p>
        )}

        {/* Cards, not list rows. The operator could not tell where one post
            ended and the next began -- borders and spacing are the fix, and
            they are not decoration. */}
        <ul className="space-y-3">
          {notes.map((note) => (
            <li key={note.id}>
              <article className="relative rounded-lg border border-cloistr-light/10 bg-cloistr-light/5 p-4">
                <Link
                  to={notePath(note.id, [], note.pubkey)}
                  aria-label="Open this post"
                  className="absolute inset-0 z-0"
                />
                <div className={OVER_CARD_LINK}>
                  <NoteContent content={note.content} media={note.media} author={note.pubkey} />
                  <p className="mt-2 text-xs text-cloistr-light/40">
                    {new Date(note.createdAt * 1000).toLocaleString()}
                  </p>
                </div>
                <div className="relative z-10">
                  <NoteActions note={note} authorProfile={profile} seen={engagement(note.id)} />
                </div>
              </article>
            </li>
          ))}
        </ul>

        {!chosen && !theirRelays && !isLoading && (
          <button
            onClick={() => setTheirRelays(true)}
            className="mt-3 min-h-[44px] text-sm text-cloistr-primary underline hover:no-underline"
          >
            Look for more on this person&apos;s own relays
          </button>
        )}
      </section>

      <button
        onClick={() => navigate(-1)}
        className="text-sm text-cloistr-primary underline hover:no-underline"
      >
        Back
      </button>
    </div>
  );
}

/**
 * By itself only where this person's pictures load by themselves. Otherwise when asked
 * for: the server it is on would learn who opened this profile.
 */
function Banner({ src, pubkey }: { src: string; pubkey: string }) {
  const loads = useLoadsMediaOf(pubkey);
  const [state, setState] = useState<'offered' | 'shown' | 'failed'>('offered');
  if (state === 'shown' || (loads && state === 'offered')) {
    return (
      <img
        src={src}
        alt=""
        referrerPolicy="no-referrer"
        className="h-32 w-full rounded-lg object-cover sm:h-44"
        onError={() => setState('failed')}
      />
    );
  }
  return (
    <button
      onClick={() => setState('shown')}
      disabled={state === 'failed'}
      className="min-h-[44px] w-full rounded-lg bg-cloistr-primary/10 px-3 text-xs text-cloistr-light/60 enabled:hover:text-cloistr-light"
    >
      {state === 'failed' ? 'Banner could not be loaded' : `Show banner from ${new URL(src).hostname}`}
    </button>
  );
}

function FollowButton({ follow }: { follow: ReturnType<typeof useFollow> }) {
  // Nothing to offer on your own profile, so nothing is shown -- a disabled
  // "Follow" on yourself is noise, not information.
  if (follow.blockedReason === 'self') return null;

  const disabled = follow.blockedReason !== null || follow.isBusy;

  return (
    <button
      onClick={() => void follow.toggle()}
      disabled={disabled}
      aria-disabled={disabled}
      className={`shrink-0 rounded px-3 py-1.5 text-sm ${
        disabled
          ? 'cursor-not-allowed bg-cloistr-light/10 text-cloistr-light/30'
          : follow.isFollowing
            ? 'border border-cloistr-light/20 text-cloistr-light/80 hover:border-cloistr-error/50 hover:text-cloistr-error'
            : 'bg-cloistr-primary text-cloistr-dark'
      }`}
    >
      {follow.isBusy ? 'Saving…' : follow.isFollowing ? 'Following' : 'Follow'}
    </button>
  );
}
