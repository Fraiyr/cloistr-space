Status: REQUIREMENTS DRAFT
Owner: cloistr-space
Tier: d
Signed-requirements:
Signed-design:

# Opt-in algorithmic feeds — design

Draft, written on the recommended answers in `requirements.md` section 6,
before the operator has signed. If an answer changes, the sections
marked with that question change with it. Requirement IDs (AF*, R-PRIV*) refer
to `requirements.md`.

## 1. Shape

All logic is pure TypeScript under `src/services/feeds/`, taking the existing
`SignerInterface` (`@cloistr/auth/core`) and `RelayClient`
(`src/services/headless.ts`), the same shape as
`src/services/crdt/contactsService.ts` (AF25). React hooks in
`src/hooks/feeds/` wrap these modules; the UI in `src/components/feeds/` only
calls hooks.

```
src/services/feeds/
  types.ts           FeedRef, FeedInfo, FeedRun, FeedOutcome, FeedPrefs
  directory.ts       discover + vet feed announcements (AF6, AF7)
  request.ts         build, sign (one-time key), publish, await answer (R-PRIV3-6, AF12, AF15, AF16, AF16a)
  results.ts         parse, fetch, verify, filter (AF17-AF21)
  prefs.ts           opt-in + subscription list, encrypted to self (AF2, AF3, AF9, AF10)
  health.ts          per-feed health record, circuit breaker (AF14)
  cache.ts           last good result per feed, on device (AF13)
  index.ts           the headless surface (section 9)
```

A feed is identified by its NIP-89 address: `FeedRef = "31990:<dvm-pubkey>:<d>"`.

## 2. Turning it on and off (AF2, AF3, AF5, Q1)

- `prefs.ts` stores one addressable event: kind 30078, `d=cloistr-space:feeds`,
  content NIP-44-encrypted to the user's own key:
  `{ v: 1, enabled, subscriptions: [{ ref, personalised }], consentedAt }`.
  Kind 30078 is already an own-relay kind, so it goes only to Cloistr's relay
  (`relayRouting.ts` OWN_RELAY_KINDS). Nothing about it is readable by anyone else
  (AF10, Q6).
- Read-before-replace follows `contactsService.ts`: `read()` with `answeredBy`;
  a failed read publishes nothing; "no event" creates only on an explicit opt-in.
- While `enabled` is false or the event cannot be read, **no module in
  `services/feeds/` makes a network call**. The hook short-circuits before any
  directory or request call; a test asserts a spy `RelayClient` sees zero calls
  (AF2, AF5).
- Opt-in: the disclosure (R-PRIV1, verbatim from requirements) is shown in a
  modal with "Turn on" and "Not now". "Turn on" writes `enabled: true`.
- Opt-out: writes `enabled: false` (the subscription list is kept so turning it
  back on restores it), cancels in-flight requests (their one-time keys are
  dropped, so a late answer cannot be decrypted or matched), and clears
  `cache.ts` and `health.ts` for this user on this device.
- A second device that reads `enabled: true` shows a one-time banner, "Feeds are
  on for your account. Opening a feed sends a request to a service outside
  Cloistr.", before the first request from that device.
- Without the signer's `nip44Encrypt` the prefs cannot be written; the section
  says so and stays off rather than storing them in the clear.

## 3. Directory: finding and vetting feeds (AF6, AF7, Q5)

- Read kind 31990 with `#k: ["5300"]` from a fixed directory relay set
  (`wss://nos.lol`, `wss://relay.primal.net`, `wss://relay.damus.io`,
  `wss://relay.snort.social`, plus Cloistr's relay), limit 500 each, deduped by
  `(pubkey, d)`, newest wins. This is an explicit relay set, never the
  own-relay rule: **Space's task cards also use kind 31990**, so the directory
  filter must always carry `#k` and must never be routed through
  `OWN_RELAY_KINDS` (add a test that a `#k=5300` 31990 read does not go to own
  relays only).
- Parse content defensively: `name`, `about`, `image`/`picture`,
  `amount`, `personalized`, `encryptionSupported`, announced `relays`. Missing
  name means not listable.
- **Vetting**, computed client-side from data Space already loads, a feed is
  *vetted* when any of:
  1. Cloistr recommends it: a kind 31989 event, `d=5300`, authored by Cloistr's
     published curator key, whose `a` tags list the feed. (Standard NIP-89, so
     other clients can use Cloistr's list too.) Initial list: the 21 feeds that
     answered the 2026-12-29 test, and Cloistr's own feed when it ships.
  2. Someone the user follows publishes a kind 31989 `d=5300` listing it.
  3. The user follows the announcer's pubkey.
  
  This is narrower than "in the user's web of trust" in AF7: a real WoT check
  needs per-viewer trust scores, and cloistr-wot is internal and global today.
  When a public per-viewer WoT read exists, it becomes rule 4.
- Unvetted feeds appear only under "Show all", each marked "Not vetted".
- Each `FeedInfo` carries the health summary from `health.ts`.

## 4. Requests (R-PRIV2-R-PRIV7, AF11, AF12, AF15, AF16, AF16a, Q2, Q3)

`requestFeed(ref, { personalised, userPubkey?, topic? }, relay)`:

1. **One-time key.** `generateSecretKey()` from nostr-tools, held only in the
   closure of this call and dropped when it settles (R-PRIV3). The user's signer
   is not involved.
2. Tags: `["p", dvm]`, `["relays", ...answerRelays]`,
   `["param","max_results","100"]`, `["expiration", now+120]`. If
   personalised: `["param","user", userPubkey]` and `["param","p", userPubkey]`
   (both forms; requirements R-PRIV4). If a topic was typed: `["i", topic,
   "text"]`. Nothing else, ever (R-PRIV7).
3. If personalised and the announcement says `encryptionSupported`, the `i` and
   `param` tags are NIP-04-encrypted with the one-time key to the DVM and moved
   into `content`, plus `["encrypted"]` (R-PRIV5). The UI copy says "hidden
   from relays", never "private".
4. `answerRelays` = the feed's announced relays (first 4) + Cloistr's relay. The
   request is published only there (R-PRIV6). For Cloistr's own feed DVM, only
   Cloistr's relay.
4a. **Separate connections (R-PRIV8).** The request, the answer subscription
   (step 5) and the post fetches (section 5) use a dedicated nostr-tools pool,
   not Space's NDK instance, so they never share a socket that has signed in as
   the user. If a relay sends an AUTH challenge on that pool, it is answered only
   with the one-time key of the request in flight; for post fetches, which have
   no request key, the pool makes a fresh one-time key per resolve. The pool is
   closed when the request settles. A test asserts no AUTH event signed by the
   user's key is ever sent on this pool.
5. Subscribe on the same relays: kinds `[6300, 7000]`, `authors: [dvm]`,
   `#e: [requestId]`, `since: now - 10`. **A result from any other author, or
   not tagged with our request id, is ignored (AF16a).** Every incoming event is
   checked with `verifyFresh` from `@cloistr/threads` (a clean-copy id and
   signature check; nostr-tools caches verification on the object).
6. Timing (AF12): state `waiting` at once; `slow` after 10 s; `no-answer` after
   30 s, at which point the subscription stays open for a further 60 s so a late
   answer still renders if the user is still on that feed; then it closes.
7. Feedback (AF15, AF16): `processing` / `partial` keep the state at `waiting`
   with the DVM's text; `error` becomes `dvm-error` carrying the DVM's message
   verbatim, rendered in quotation marks with "the feed said:"; `payment-required`
   becomes `payment-required` with the amount in sats if given, and **nothing is
   paid** (Q3). No wallet code is reachable from this module.
8. Requests happen only from a user action: opening a feed tab, pull-to-refresh,
   Retry, or Try in browse (AF11). No timers, no prefetch.

`FeedOutcome` is one of `ok`, `slow`, `no-answer`, `dvm-error`,
`payment-required`, `unreadable`, `empty`, each recorded in `health.ts`.

## 5. Results (AF17-AF22)

`resolveResult(resultEvent, { mutes, relay })`:

1. **Parse** `content` (AF20): try `JSON.parse`; if that fails and the text
   matches the unbracketed form (`[..],[..]`), retry wrapped in `[ ]`; if the
   result is an object holding one array, use that array. Keep only `["e", id,
   hint?]` with a 64-hex id and `["a", "k:pubkey:d", hint?]`. Anything else is
   dropped. Nothing parseable → `unreadable`. Cap at 100 refs (AF19).
2. **Ignore any event bodies** the DVM includes (AF17).
3. **Fetch**, over the separate pool of section 4 step 4a, by id and by address from the result's relay hints, the feed's
   relays, and the user's read relays, in one batched filter per relay (ids are
   chunked by 50). The 2026-12-29 test found a quarter of posts were not on the
   big three relays, so hints matter.
4. **Verify** every fetched event with `verifyFresh` (AF18); for `e` refs also
   check the id matches the one asked for; for `a` refs check kind, pubkey and d.
   Failures and not-found are dropped and counted (`dropped.unverified`,
   `dropped.missing`), shown to nobody except in a debug line.
5. **Kinds** (AF19): keep 1, 6, 16 (generic repost), 30023; drop the rest.
6. **Mutes** (AF21): `applyMutes(events, mutes)` from
   `services/moderation/muteList.ts` drops events whose author is muted, whose
   thread root (`e` root) is muted, that carry a muted hashtag, or whose content
   contains a muted word (case-insensitive, whole-word); reposts are checked
   against the reposted author too. Applied before anything renders.
7. Return events in the DVM's order, plus the drop counts.

### Mute list (dependency: social FD6)

Uses the shared mute support cloistr-space builds under social-spec FD6, which
this design assumes exposes a pure read of the user's kind 10000 list (public
tags and the encrypted private part) and a pure `applyMutes(events, mutes)`
covering people, threads, hashtags and words, reposts included. This feature
builds no mute code of its own. Until FD6 lands, the feeds section does not ship
(AF21 is not optional).

## 6. Health and cache (AF13, AF14)

- `health.ts`: `localStorage["cloistr-space:feed-health:<viewer>"]`, per
  `FeedRef` the last 10 `{ at, outcome, ms }`. `notResponding` = last 3 outcomes
  all in `{no-answer, dvm-error, unreadable}`. Shown as a badge in browse and on
  the tab. A not-responding feed can still be opened by the user; nothing is
  hidden from them, only labelled and sorted last.
- `cache.ts`: last `ok` result per subscribed feed (the resolved events, not the
  ids alone, so it shows instantly), through the existing `services/cache`
  store, keyed by viewer and `FeedRef`, with its time. Shown with "Updated 3 min
  ago" while a fresh request runs (AF13). Cleared on opt-out (section 2).

## 7. UI

### Route and navigation (AF1, AF23)

- Route `/feeds` (and `/feeds/:ref`) in `src/App.tsx`; nav entry "Feeds" in
  `SpaceNavLinks.tsx` after Social. Phone: the same drawer entry.
- Off: `FeedsIntro` (what it is, one paragraph, and "Turn on").
- On: a header row of tabs, one per subscribed feed in the user's order, then
  "Browse". The row scrolls horizontally inside its own container
  (`overflow-x: auto`, no page overflow; G17). Long-press or the "⋯" on a tab:
  Move left, Move right, Unsubscribe.
- An info button in the header reopens the disclosure (R-PRIV1).

### Browse (AF6-AF9)

- One column on phones, a two-column grid from 768 px.
- Card: picture, name, "by <announcer name>", about (3 lines, expandable),
  badges: `Anonymous` or `Can be personalised`, `Free` or `Asks for N sats`,
  health (`Answered in 1.2 s` / `Slow` / `Not responding`), `Not vetted` when
  applicable. Buttons: Try, Subscribe (or Subscribed ✓).
- Subscribing to a feed that announces `personalized` asks once: "Personalise
  this feed? It will know it is your feed." Default No (R-PRIV4).
- Filter toggle "Show all" (AF7).

### A feed (AF12-AF16, AF22)

- Source line at the top: "Chosen by Trending on Primal 24h · anonymous request
  · updated 2 min ago" (or "· knows it's you" when personalised).
- States: waiting (skeleton cards), slow ("Still waiting for this feed"),
  no-answer ("This feed didn't answer." + Retry), payment-required ("This feed
  asks for 21 sats. Cloistr doesn't pay feeds yet."), dvm-error ("The feed said:
  “…”" + Retry), unreadable ("This feed sent something Space can't read."),
  empty ("Nothing here right now").
- Posts render with the Social feed's `NoteCard` and actions unchanged.
- Pull-to-refresh on touch, a Refresh button otherwise.

### Phone (AF23, AF24)

- 360 px is the design width: the disclosure modal is a full-height sheet with
  the text wrapping, buttons stacked, each at least 44 px tall.
- No hover-only controls.

## 8. What does not change (AF4, AF5)

- `useFeed.ts`, the Following / WoT / Global filters, the default-feed choice and
  the Activity widget are untouched, except that `useFeed` later adopts
  `applyMutes` as social FD6 (a separate MR).
- No feeds code is imported by the Social route.
- Tests: the Social feed's existing tests pass unchanged; a new test asserts the
  default feed selector offers no algorithmic feed.

## 9. Headless surface (AF25, AF26)

```ts
// src/services/feeds/index.ts
getFeedPrefs(signer, relay): Promise<FeedPrefsRead>
setEnabled(signer, relay, enabled: boolean): Promise<PrefsWrite>
subscribe(signer, relay, ref, { personalised }): Promise<PrefsWrite>
unsubscribe(signer, relay, ref): Promise<PrefsWrite>
listFeeds(relay, { viewerPubkey, follows, showAll }): Promise<FeedInfo[]>
requestFeed(ref, opts, relay): AsyncIterable<FeedRunState>   // ends in a FeedOutcome
resolveResult(result, { mutes, relay }): Promise<ResolvedFeed>
// mute read and applyMutes come from the FD6 shared module
```

Every function refuses (`{ ok: false, reason: 'disabled' }`) when prefs say off,
except `getFeedPrefs` and `setEnabled`.

Proof (AF26): `scripts/feeds-headless-proof.mjs`, run by a fleet role signing
through the Cloistr signer over NIP-46: opt in, list feeds, subscribe to one
vetted feed, request it, resolve with the role's own mute list (seeded with one
author known to appear in that feed's results), assert that author is absent and
every returned event verifies, unsubscribe, opt out, and assert a final call
returns `disabled`. Exit 0 only if all hold.

## 10. Relay routing changes

New rows in `src/services/nostr/relayRouting.ts`:

| Kind | What | Route |
|---|---|---|
| 5300 | Feed request | explicit: feed's announced relays + Cloistr's relay |
| 6300 / 7000 | Feed result / feedback | explicit: same set as the request |
| 31990 with `#k=5300` | Feed announcements | explicit: the directory relay set (section 3) |
| 31989 `d=5300` | Feed recommendations | explicit: directory relay set |
| 10000 | Mute list | outbox |

`OWN_RELAY_KINDS` keeps 31990 for task cards; the directory read passes its own
relay set so it never falls into that rule.

## 11. Tests that must fail first

Each written before its fix and shown failing (repo practice):

1. Feature off → a spy `RelayClient` records zero calls across every exported
   function (AF2).
2. A kind 6300 from a different author, or without our `e`, is ignored (AF16a).
3. The spec's own unbracketed example parses; garbage yields `unreadable`
   without throwing (AF20).
4. A result id whose fetched event has a bad signature, or a mismatched id, is
   dropped (AF18).
5. With FD6's mute support, a muted author, a muted hashtag, a muted word, and a
   repost of a muted author are all absent from resolved results (AF21).
6. No answer: `slow` at 10 s, `no-answer` at 30 s, a late answer at 45 s still
   resolves (AF12), using fake timers.
7. `payment-required` produces the state and no other network call (AF16).
8. A request event's tags are exactly the allowed set; a personalised request
   adds only the two user params; the signer of every request is a pubkey seen
   once (R-PRIV3, R-PRIV7).
9. Opt-out clears cache and health and drops in-flight requests (AF3).
10. A 31990 read with `#k=5300` is not routed to own relays only (section 3).
11. The default-feed selector offers no algorithmic feed (AF4).
12. On the separate pool, an AUTH challenge is answered only with a one-time key,
    never the user's (R-PRIV8).

## 12. Cloistr's own feed DVM (Q4)

Specified in its own service repo (`cloistr-feeds`) once Q4 is signed, through
`architecture/new-service-flow.md`. What Space needs from it, nothing more:

- A NIP-89 kind 31990 announcement with `k=5300`, `encryptionSupported: true`,
  `personalized: true`, no `amount`, and `relays: [Cloistr's relay]`.
- Answers on Cloistr's relay within 2 s at p90, at least 20 posts, never asks for
  payment.
- Listed in Cloistr's kind 31989 recommendation, first.

Space needs no special code for it: it is a vetted feed like any other, which is
also the proof that the protocol path is honest.
