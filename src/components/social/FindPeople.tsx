/**
 * @fileoverview What someone who follows nobody sees above their feed: bring
 * in an existing list, open a person by address, or look at suggestions.
 */

import { useState, type FormEvent } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { ImportContactsCard } from '@/components/contacts';
import { decodeIdentifier, encodeProfile, abbreviate, profilePath } from '@/services/nostr';
import { useAuthorProfiles } from '@/services/profile/useAuthorProfiles';
import { WOT_SEED } from '@/config/wotSeed';

const SUGGESTED = WOT_SEED.slice(0, 8);

export function FindPeople() {
  const navigate = useNavigate();
  const [value, setValue] = useState('');
  const [error, setError] = useState<string | null>(null);
  const profiles = useAuthorProfiles(SUGGESTED);

  const open = (e: FormEvent) => {
    e.preventDefault();
    try {
      const found = decodeIdentifier(value);
      if (found?.type === 'profile') {
        navigate(profilePath(found.pubkey, found.relays));
        return;
      }
      setError("That doesn't look like a person's address. It starts with npub1 or nprofile1.");
    } catch {
      // Only a pasted secret key throws. Never keep it on screen.
      setValue('');
      setError('That was a secret key. Never paste it anywhere but your signer.');
    }
  };

  return (
    <section
      aria-label="Find people to follow"
      className="space-y-3 rounded-lg border border-cloistr-light/10 bg-cloistr-light/5 p-4"
    >
      <h3 className="font-medium text-cloistr-light">Find people to follow</h3>
      <p className="text-sm text-cloistr-light/60">
        You don&apos;t follow anyone here yet. Follow a few people and this feed fills with them and the people they follow.
      </p>
      <ImportContactsCard />
      <form onSubmit={open} className="flex gap-2">
        <input
          value={value}
          onChange={(e) => {
            setValue(e.target.value);
            setError(null);
          }}
          aria-label="Someone's npub address"
          placeholder="npub1…"
          className="min-h-[44px] min-w-0 flex-1 rounded border border-cloistr-light/10 bg-transparent px-3 text-sm text-cloistr-light"
        />
        <button
          type="submit"
          disabled={!value.trim()}
          className="min-h-[44px] shrink-0 rounded bg-cloistr-primary px-4 text-sm text-cloistr-primary-fg disabled:opacity-50"
        >
          Open
        </button>
      </form>
      {error && (
        <p role="alert" className="text-xs text-cloistr-error">
          {error}
        </p>
      )}
      {SUGGESTED.length > 0 && (
        <ul aria-label="Suggested people" className="flex flex-wrap gap-2">
          {SUGGESTED.map((pk) => {
            const p = profiles.get(pk);
            return (
              <li key={pk}>
                <Link
                  to={profilePath(pk)}
                  className="flex min-h-[44px] items-center rounded-full bg-cloistr-light/10 px-3 text-sm text-cloistr-light hover:bg-cloistr-light/20"
                >
                  {p?.displayName || p?.name || abbreviate(encodeProfile(pk))}
                </Link>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
