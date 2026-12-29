# Algorithmic feeds — research notes (2026-12-29)

Sources are linked inline. Where something could not be confirmed from a source
it says so.

## 1. The protocol

### NIP-90 (data vending machines)

- Text: <https://github.com/nostr-protocol/nips/blob/master/90.md>. It now opens:
  "`unrecommended`: this got totally out of control, prefer use-case-specific
  microstandards" and is labelled `draft` `unrecommended` `optional`.
- The kind registry, <https://github.com/nostr-protocol/data-vending-machines>,
  was archived on 2026-09-07 (read-only).
- Request kinds 5000-5999; result is request kind + 1000; feedback is kind 7000.
- Request tags, all optional: `i` (input: url / event / job / text), `output`,
  `param` (key/value), `bid` (msats), `relays` (where to publish the answer),
  `p` (preferred provider; others may still answer).
- Result: `content` is the payload; tags `request` (stringified request), `e`
  (request id), `p` (customer pubkey), optional `amount` (+ bolt11). Results and
  feedback are signed by the provider.
- Feedback statuses: `payment-required`, `processing`, `error`, `success`,
  `partial`. A provider MUST use `payment-required` when payment is needed.
- **Who signs a request is not specified.** Any key may.
- **Encryption** (lines 73-75, verbatim): "Encryption for private tags will use
  NIP-04 - Encrypted Direct Message encryption, using the user's private and
  service provider's public key for the shared secret". NIP-04 is the old DM
  scheme, not NIP-44. Encryption hides params from relays only; the provider
  decrypts them.

### Kind 5300 (content discovery)

<https://github.com/nostr-protocol/data-vending-machines/blob/master/kinds/5300.md>

- Input is optional and interpreted by the DVM.
- One defined param: `p`, "pubkey of the user to generate recommendations for
  (optional, defaults to the user sending the job request)".
- Output: "A `content` JSON-stringified list of tags. Tags SHOULD be `a` or `e`."
  The doc's own example is not valid JSON (comma-joined arrays with no outer
  brackets).
- In practice clients send `["param","user",<pubkey>]` (Amethyst, Coracle), not
  the documented `p` param. Our requests should send both forms.

### NIP-89 (handler announcements)

- <https://github.com/nostr-protocol/nips/blob/master/89.md>: kind 31990 handler
  info with `k` tags for supported kinds; kind 31989 recommendations (`d` = kind,
  `a` tags pointing at 31990s). The NIP warns clients to use spam prevention when
  querying 31990 by `#k`.
- DVM announcement fields per
  <https://github.com/nostr-protocol/data-vending-machines/blob/master/nip89.md>:
  `name`, `image`, `about`, `encryptionSupported`. Real announcements also carry
  `amount`, `personalized`, `nip90Params` (seen in the wild, not in that doc).
- **Collision in Space:** Space already uses kind 31990 for its task cards
  (`src/types/activity.ts:50`, `src/services/activity/taskCards.ts:5`) and routes
  31990 to own relays (`src/services/nostr/relayRouting.ts:68,111`). A DVM
  directory reader must filter on `#k=5300` and never route third-party 31990
  reads through the own-relay rule.

### Activity and alternatives

- Measured October 2026: 1,352 DVM requests from 144 pubkeys in 7 days, 1,104 of
  them kind 5300, **none with a bid**
  (<https://dev.to/agentbox_ai/is-anyone-paying-ai-agents-on-nostr-i-measured-1352-dvm-job-requests-0-had-a-bid-3pni>;
  relay caps make these lower bounds).
- Alternatives seen: NIP-51 starter packs (kind 39089), Coracle/Welshman custom
  feeds (kind 31890, unconfirmed), a NIP-50 sort extension proposal (PR #2283,
  state unverified), and a proposal for publisher-signed replaceable "feed"
  events that clients subscribe to instead of request/response (cites latency,
  interest leakage and payment complexity). None has replaced 5300.

## 2. Other clients (read from source)

Cloned commits: amethyst `3a3755c`, quartz `548e204`, nostrudel `c42f656`,
applesauce `ca76193`, primal-web-app `17de99f`, primal-android-app `3d55fd8`,
coracle `93f92cb`, welshman `aa655bd`.

| Client | Key that signs | How the user is named | Fires a request | Payment | Notice |
|---|---|---|---|---|---|
| Amethyst | the user's own | author + `param user`, `max_results 200`, no encryption | opening a DVM screen; favourited feeds re-request on their own; 20 s timeout | shows "Pay N sats" / "Zap N sats", user taps | none found |
| noStrudel | the user's own | author only, `expiration` +1 day | button press only ("DVM feeds require you to sign an event") | invoice card or zap button | that one line |
| Coracle (Welshman) | the user's own when logged in; a one-time key only for guests | `param user` | when a DVM filter is in a feed | not handled | none |
| Primal | none: not NIP-90 on the client | `user_pubkey` sent in plain to Primal's caching server | adding from the marketplace | none | none |

Evidence (file:line, with links at those commits):

- Amethyst signer: [Account.kt:4818](https://github.com/vitorpamplona/amethyst/blob/3a3755c66405a280086dbbe791b11df7a92b6e7b/commons/src/commonMain/kotlin/com/vitorpamplona/amethyst/commons/model/Account.kt#L4818);
  tags: [DvmContentDiscoveryRequestEvent.kt:62-74](https://github.com/vitorpamplona/quartz/blob/548e20443ae852a9325bd5ed20b276afd301d1ad/quartz/src/commonMain/kotlin/com/vitorpamplona/quartz/nip90Dvms/contentDiscoveryRequest/DvmContentDiscoveryRequestEvent.kt#L62-L74);
  payment: [DvmContentDiscoveryScreen.kt:391-464](https://github.com/vitorpamplona/amethyst/blob/3a3755c66405a280086dbbe791b11df7a92b6e7b/commonsUI/src/commonMain/kotlin/com/vitorpamplona/amethyst/commons/ui/screen/loggedIn/dvms/DvmContentDiscoveryScreen.kt#L391-L464);
  only the addressed DVM may fill the feed: [DvmContentDiscoveryResponseFilter.kt:42-60](https://github.com/vitorpamplona/amethyst/blob/3a3755c66405a280086dbbe791b11df7a92b6e7b/commons/src/commonMain/kotlin/com/vitorpamplona/amethyst/commons/dvms/dal/DvmContentDiscoveryResponseFilter.kt#L42-L60).
- noStrudel request: [feed.tsx:84-94](https://github.com/hzrd149/nostrudel/blob/c42f6567728b7d200f14316e7d76c0ff51dd47b0/src/views/feeds/dvm/feed.tsx#L84-L94);
  notice: [feed.tsx:126-131](https://github.com/hzrd149/nostrudel/blob/c42f6567728b7d200f14316e7d76c0ff51dd47b0/src/views/feeds/dvm/feed.tsx#L126-L131);
  payment: [feed-status.tsx:110-125](https://github.com/hzrd149/nostrudel/blob/c42f6567728b7d200f14316e7d76c0ff51dd47b0/src/views/feeds/dvm/components/feed-status.tsx#L110-L125).
- Welshman ephemeral default: [request.ts:161](https://github.com/coracle-social/welshman/blob/aa655bd6aae025bcc082af08c65c76cbc80a6432/packages/feeds/src/request.ts#L161),
  overridden by the user signer at [plugins/feeds.ts:120](https://github.com/coracle-social/welshman/blob/aa655bd6aae025bcc082af08c65c76cbc80a6432/packages/app/src/plugins/feeds.ts#L120);
  tags: [request.ts:178-194](https://github.com/coracle-social/welshman/blob/aa655bd6aae025bcc082af08c65c76cbc80a6432/packages/feeds/src/request.ts#L178-L194).
  Its result query does not pin the author to the DVM.
- Primal: no 5300/6300/7000 anywhere; feeds come from caching-server verbs
  `get_featured_dvm_feeds` / `dvm_feed_info`
  ([feed.ts:575-603](https://github.com/PrimalHQ/primal-web-app/blob/17de99fb281ca56531604772763732c6ec189022/src/lib/feed.ts#L575-L603)).

**What this means for us:** no client asks for consent in plain words, none uses
a one-time key for a signed-in user, none encrypts. Defaulting to one-time keys
and a real disclosure (requirements R-PRIV1, R-PRIV3) would be distinctive, and
costs nothing in compatibility because the protocol does not care who signs.
Two clients do not check that a result came from the DVM that was asked; we must
(design: accept only results authored by the addressed DVM and `e`-tagged to our
request).

## 3. Directories

- dvmdash.live reads announcements from relays; stats at stats.dvmdash.live.
- Snort and Phoenix list DVM trending; noStrudel has favourite DVM feeds.

## 4. Live test (2026-12-29)

Script: `/tmp/claude-1000/s/977547013411/scratchpad/dvm/probe.mjs` (and
`probe2.mjs`); raw results `results_run1.json`, `results_run2.json`,
`results_amethyst.json` in the same folder. All requests signed by a freshly
generated throwaway key; nothing paid.

### Discovery

Kind 31990 with `#k=5300`, limit 500 per relay:

| Relay | Announcements |
|---|---|
| nos.lol | 500 (hit the limit) |
| relay.primal.net | 90 |
| relay.damus.io | 71 |
| relay.snort.social | 32 |
| purplepag.es | 0 |
| relay.nostr.band | dead (handshake timeout) |
| nostr.wine | refused (HTTP 403) |

532 distinct announcements from 527 pubkeys. Most are fresh and look automated.

### Probe

45 DVMs probed: the 40 most recently updated plus 5 well-known names
("For You", "Trending Notes on nostr…", "Trending 6h (botkora)", "Popular
Images", "Trending now…").

| Run | Request shape | Probed | Answered (kind 6300) |
|---|---|---|---|
| 1 | spec example (`i`=trending text, `max_results 20`) | 45 | **21** |
| 2 (5 min later) | same | 28 | 21 (the same 21) |
| 3 | Amethyst shape (no `i`, `param user`, `max_results 200`), no damus | the 24 silent | **0** |

- **Every one of the 21 that answered is run by Primal**: 15 topic "Reads" feeds
  (Bitcoin, Technology, News, Art, …) and 6 "Trending on Primal" windows (1h to
  7d). Nothing else answered.
- Latency of the 21: median 1.2 s, p90 1.5 s in run 1; median 1.7 s, p90 6.1 s in
  run 2. Slowest 6.7 s.
- Results held 46-50 items each; our `max_results` was ignored.
- **Signatures:** 0 of the sampled posts failed verification.
- **Missing posts:** of 105 sampled ids, 79 were found on damus / nos.lol /
  primal, 26 were not (one feed had 0 of 5). Most likely those posts live on
  relays we did not query; fetching must use the relay hints in the result.
- **Payment:** one DVM ("Nexsusa API Services") replied `payment-required` with
  no amount. One silent DVM announced `amount: 21000`. All answering feeds were
  free.
- The silent 24 include "For You" (100 days old), "Trending Notes on nostr…"
  (152 days old), "One per follow", "Popular from npubs you…", "Top Zapped
  notes", "Latest Longform Notes".
- damus.io rate-limit-banned the throwaway key partway through run 1, which is
  why run 3 avoided it. All 48 publishes in run 3 were accepted (nos.lol, primal,
  and each DVM's announced relays).

**Caveats:** ~487 announcements were not probed. Only two request shapes were
tried. A DVM that listens only on damus could have been missed in run 3.

**Conclusion:** the browse list cannot be "every announcement". Over 95% of what
is announced does not answer, and every working feed today belongs to one
company. That is the case for vetting (AF7), for client-side health tracking
(AF14), and for Cloistr running its own feed (requirements section 5).

## 5. Our own pieces

- Space feed: `src/services/social/useFeed.ts`; modes following / wot / global,
  where `wot` is currently the same as `following` (`useFeed.ts:536-542`).
- **Space has no mute handling at all** (no kind 10000 anywhere in `src/`;
  `docs/social-gap-analysis.md:115-117`).
- Navigation: `src/components/layout/SpaceNavLinks.tsx:3-49`; phone gets a
  hamburger drawer below 768 px, no bottom nav.
- Headless pattern: `src/services/headless.ts` (`SignerInterface`, `RelayClient`)
  and `src/services/crdt/contactsService.ts`.
- cloistr-relay `internal/algo`: scorer for wot-ranked / engagement / trending /
  personalized (WoT 0.7 + recency 0.3, etc.; engagement from kinds 7, 6, 1 and
  9735 counted per event with 4 COUNT queries each, cached 5 min, capped at 500
  events). Built only when `ALGO_ENABLED`, then discarded (`_ = algoHandler`);
  only reachable through the RSS/Atom `?algo=` route. `UserPreferences` is
  always nil, so mutes and personalisation never apply. `MaxEventsToScore` is
  never set from config and would truncate to zero (latent bug).
- cloistr-wot: global PageRank over kind-3 follows, anchored on the Cloistr owner
  key, recomputed hourly; `/api/v1/score/{pubkey}`, `/api/v1/top`; ClusterIP
  only. Not per-viewer. 1 replica, requests 100m CPU / 256Mi.
