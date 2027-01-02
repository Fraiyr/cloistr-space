/**
 * @fileoverview A filter that names an author, with no relay set, makes NDK
 * connect to relays that author picked, and those see the reader's address. So
 * every file that asks by author is listed here with why it may. A new one fails
 * until somebody has thought about it: name a relay set (getKnownRelaySet), or
 * give the reason it needs none.
 */
import { expect, it } from 'vitest';

const sources = import.meta.glob<string>(['/src/**/*.{ts,tsx}', '!/src/**/*.test.{ts,tsx}'], { query: '?raw', import: 'default', eager: true });
const code = (text: string) => text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|\s)\/\/[^\n]*/g, '$1');

/** Asks by author on a relay set it names. */
const NAMED = [
  '/src/services/groups/useGroupChat.ts',
  '/src/services/groups/useGroupFiles.ts',
  '/src/services/groups/useMembershipWishes.ts',
  '/src/services/profile/useAuthorNotes.ts',
  '/src/services/profile/useFollowLists.ts',
  '/src/services/social/useEmojiSets.ts',
  '/src/services/social/useNoteThread.ts',
  '/src/services/social/useQuotedNote.ts',
  '/src/services/threads/useAllThreads.ts',
];
/** Names only the reader, or people the reader chose. */
const CHOSEN: Record<string, string> = {
  '/src/components/social/NoteActions.tsx': 'the reader',
  '/src/services/activity/useCalendar.ts': 'the reader',
  '/src/services/activity/useMentions.ts': 'the reader',
  '/src/services/activity/useRecentFiles.ts': 'the reader',
  '/src/services/crdt/nip0a.ts': 'the reader',
  '/src/services/profile/askForProfiles.ts': 'whoever calls it has to say whose relays; checked below',
  '/src/services/profile/useProfile.ts': 'the reader',
  '/src/services/social/emojiListService.ts': 'the reader',
  '/src/services/social/feedPrefs.ts': 'the reader',
  '/src/services/social/useListEngagement.ts': 'the reader, on a relay set it names',
  '/src/services/social/useFeed.ts': 'the reader and people they follow; web of trust names its relays (needsExplicitRelays)',
  '/src/services/social/useWotAuthors.ts': 'a list of people it hands on, not a question',
  '/src/services/social/wotGraph.ts': "follow lists, over the reader's own relays (RelayClient.read)",
};
const ASKS = /\bauthors: (?!Set<|string)|\bauthors\s*[,}][^;]*?\bkinds\b|\bkinds\b[^;]*?\bauthors\s*[,}]|\{ \.\.\.baseFilter, authors \}/;

it('every file that asks by author is listed, with its reason', () => {
  const asks = Object.entries(sources).filter(([, text]) => ASKS.test(code(text))).map(([path]) => path).sort();
  expect(asks.length).toBeGreaterThan(10);
  expect(asks.filter((p) => !NAMED.includes(p) && !(p in CHOSEN)), 'asks by author, not listed').toEqual([]);
  expect([...NAMED, ...Object.keys(CHOSEN)].filter((p) => !asks.includes(p)), 'listed, but does not ask').toEqual([]);
});

it('and one that may name a stranger gives a relay set to each of its subscriptions', () => {
  for (const path of NAMED) {
    const text = code(sources[path]);
    expect(text, path).toMatch(/getKnownRelaySet\(\)|getOwnRelaySet\(\)/);
    // Each call whose filters carry authors, written there or in a variable.
    for (const m of text.matchAll(/subscribe(?:Stream|Once)\(/g)) {
      let end = m.index + m[0].length;
      for (let depth = 1; depth > 0; end++) depth += text[end] === '(' ? 1 : text[end] === ')' ? -1 : 0;
      const call = text.slice(m.index, end);
      // The reader's own icon list: `owner` is the signed-in account there.
      if (path.endsWith('/useEmojiSets.ts') && /kinds: \[EMOJI_LIST_KIND\], authors: \[owner\]/.test(call)) continue;
      if (/\bauthors\b|\bfilters?\b/.test(call)) expect(call, path).toMatch(/\brelaySet\b|\bopts\b/);
    }
  }
});

it("asks a person's own relays for a name only if the reader chose that person", () => {
  const callers = Object.entries(sources).filter(([path, text]) => /\baskForProfiles\(/.test(code(text)) && !path.endsWith('/askForProfiles.ts'));
  expect(callers.map(([path]) => path)).toEqual(['/src/services/profile/useAuthorProfiles.ts']);
  const asks = [...code(callers[0][1]).matchAll(/\bask\((unresolved.*)\);/g)].map((m) => m[1]);
  expect(asks).toEqual(['unresolved.filter((pubkey) => chosen.has(pubkey)), \'their own\'', 'unresolved.filter((pubkey) => !chosen.has(pubkey)), known']);
  expect(code(callers[0][1])).toContain('const known = service?.getKnownRelaySet();');
});
