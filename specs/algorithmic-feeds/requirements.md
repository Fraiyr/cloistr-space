Status: REQUIREMENTS DRAFT
Owner: cloistr-space
Tier: d
Signed-requirements:
Signed-design:

# Opt-in algorithmic feeds (Nostr DVMs) — requirements

Awaiting the operator's signature. This feature contacts third parties on the
user's behalf, so it is tier (d): nothing here is built until the operator signs
the decisions in section 6.

Operator, 2026-12-29: "I'd like to add a new section (I think nostr was calling
these DVMs) where people can opt-in to an algorithmic feed."

Card #611. Written by cloistr-r-and-d. Built afterwards by cloistr-space.

## 1. What a feed DVM is, in one paragraph

A data vending machine (DVM, NIP-90) is a bot on Nostr that does a job when asked.
Feed DVMs do one job: "give me posts I might like". The app publishes a small
request event (kind 5300) to some relays. The DVM sees it, picks posts by its own
rules (trending, topic, "what my follows liked"), and publishes a result event
(kind 6300) containing a list of post ids. The app then fetches those posts
itself. DVMs advertise themselves with a NIP-89 announcement (kind 31990, tagged
`k=5300`), which is how an app finds them. Some ask for payment with a kind 7000
`payment-required` reply.

## 2. What we found (research, 2026-12-29)

Full notes with links: `research.md` in this folder. The short version:

- **NIP-90 is officially demoted.** Its text now opens with "`unrecommended`:
  this got totally out of control, prefer use-case-specific microstandards", and
  the kind registry repo was archived on 2026-09-07. Nothing has replaced it for
  feeds, and it is still what clients use: an independent count in October 2026
  saw 1,104 feed requests (kind 5300) in a week, none offering payment.
- **The request format is loose.** Input is free text the DVM interprets. The one
  defined parameter is `p`, "whose recommendations to generate", which defaults
  to the signer. The result is a JSON list of `e`/`a` tags; the spec's own example
  is malformed JSON, so parsing has to be defensive.
- **The signer is not fixed by the spec.** Any key can sign a request. That is
  what makes a one-time key possible (R-PRIV3).
- **Encryption is weak and optional.** Encrypted params use NIP-04 (the old,
  deprecated DM scheme), only for DVMs that announce `encryptionSupported`. It
  hides the request from relays, never from the DVM.
- **Other clients:** Amethyst (a discovery tab), noStrudel (favourite DVM feeds),
  Primal (a "feed marketplace"), Coracle (feeds built from lists and DVMs), Snort
  (trending via DVM, shows payment invoices). See `research.md` for what each
  does with keys and payment.
- **Live test:** see section 2.1.

### 2.1 Live test of feed DVMs

Measured 2026-12-29 with a throwaway key, nothing paid (`research.md` section 4).

- Public relays carry **532 feed-DVM announcements** from 527 pubkeys.
- We asked **45** of them for a feed. **21 answered, and every one of the 21 is
  run by Primal** (15 topic "Reads" feeds, 6 "Trending on Primal" windows).
  The other 24 stayed silent, again on a second try 5 minutes later, and again
  when asked in Amethyst's request format (0 of 24).
- Working feeds answered in about **1-2 seconds** (median 1.2 s, p90 1.5-6 s),
  with 46-50 posts each. None of the sampled posts had a bad signature; about a
  quarter of sampled posts were not on the three big relays we checked, so posts
  must be fetched using the relay hints in the result.
- **Payment:** one DVM asked to be paid, without naming a price. Every feed that
  worked was free.
- Other clients (read from their source): Amethyst, noStrudel and Coracle all
  sign feed requests with the user's own key when signed in, none encrypts, and
  none shows a plain-words privacy notice. Primal does not use NIP-90 at all on
  the client; it sends the user's pubkey to its own server.

What this means: the browse list cannot simply be "every announcement" (over
95% do not answer), and today every working feed belongs to one company.

## 3. Requirements

IDs are stable; the design and tasks refer to them.

### 3.1 Placement and opt-in

| ID | Requirement |
|---|---|
| AF1 | Algorithmic feeds live in their own section of Space ("Feeds"), reached from the main navigation. They are never mixed into the Social feed. |
| AF2 | The section is **off** until the user turns it on. Until then Space sends nothing to any DVM, fetches no DVM announcements, and shows only an explanation and a "Turn on" button. |
| AF3 | Turning it on shows the disclosure in R-PRIV1 first, in plain words, and needs an explicit confirm. Turning it off stops all requests at once and clears the cached results on this device. |
| AF4 | An algorithmic feed can **never** become the user's default feed. The Social feed's Following / WoT / Global choice (social-spec FD1) is untouched and stays the default. Nothing in this feature changes what the user sees on Activity or Social. |
| AF5 | Space works exactly as today with the feature off, with every DVM dead, or with no network path to any third party (optional-features philosophy). |

### 3.2 Browse, try, subscribe, unsubscribe

| ID | Requirement |
|---|---|
| AF6 | **Browse**: a list of available feeds, each with name, picture, description, who runs it, whether it asks for payment, whether it is personalised, and how it has behaved for this user (answered, slow, silent). |
| AF7 | The browse list is spam-resistant. By default it shows only feeds whose announcer is inside the user's web of trust, or recommended (NIP-89 kind 31989) by someone the user follows, or on Cloistr's own short curated list. Everything else sits behind "Show all", clearly labelled unvetted. |
| AF8 | **Try**: open a feed once without subscribing. |
| AF9 | **Subscribe**: keep a feed in the user's list so it shows as a tab in the section. **Unsubscribe** removes it. The order of subscribed feeds is the user's. |
| AF10 | The subscription list follows the user to another device, and is **private**: stored encrypted to the user's own key, so nobody can read which feeds they use. |
| AF11 | A feed refreshes only when the user opens it or pulls to refresh. No background polling: every request is a disclosure, so it happens only on a user action. |

### 3.3 Privacy: what a request reveals, and to whom

| ID | Requirement |
|---|---|
| R-PRIV1 | Before opt-in, Space says in plain words: "When you open one of these feeds, Space sends a request to a service run by someone else. That service, and the public relays the request passes through, can see that the request was made and when. Those relays, and the relays Space then fetches the posts from, also see your device's network address, as every website you visit does. If you choose a personalised feed, the service also learns whose feed it is, and can work out who you follow. Cloistr does not control these services." The same summary is one tap away inside the section at all times. |
| R-PRIV2 | Each feed's card states which of these it learns: nothing about you (anonymous), your public key (personalised), any topic you typed. |
| R-PRIV3 | **One-time keys by default.** Every request is signed by a fresh key made for that request and thrown away after the result arrives. This hides the user's Nostr identity from the feed service and the relays. It does not hide the device's network address (R-PRIV1), and it only holds together with R-PRIV8. |
| R-PRIV4 | A **personalised** request has to name the user (whose feed to build: the documented `p` param, and the `param user` form clients actually send), even when a one-time key signs it. This is a separate per-feed choice with its own one-line warning: "This feed will know it is your feed." Off unless the user picks it. |
| R-PRIV5 | Where the DVM announces `encryptionSupported`, personalised requests are encrypted so the relays carrying them cannot read the parameters. The copy never claims this hides anything from the DVM itself, and never calls it private. |
| R-PRIV6 | Requests go only to relays the DVM announced plus Cloistr's relay; never to the user's full relay list. Requests to Cloistr's own feed DVM (section 5) go only to Cloistr's relay. |
| R-PRIV7 | Space never sends the user's mute list, follow list, DMs, or anything not listed in R-PRIV2 to a DVM. |
| R-PRIV8 | **One-time-key traffic never travels over a connection signed in as the user.** A relay connection that has signed in (NIP-42) as the user ties everything sent on it to the user, which would undo R-PRIV3. So a one-time-key request, the wait for its answer, and the fetch of the result's posts each use a relay connection that has not signed in as the user. Where a relay requires sign-in before it accepts a write (Cloistr's relay does, `AUTH_POLICY=auth-write`), that separate connection signs in as the one-time key and nothing else. A personalised request names the user anyway (R-PRIV4), so this rule is about anonymous requests, but it applies to both so the two paths cannot be confused. |

### 3.4 Slow, dead and paid DVMs

| ID | Requirement |
|---|---|
| AF12 | A request shows progress at once. After 10 s with no result it says "Still waiting for this feed"; after 30 s it stops waiting, says the feed did not answer, and offers Retry. A late answer that arrives afterwards is still shown if the user is on that feed. |
| AF13 | The last good result for each subscribed feed is cached on the device and shown immediately (marked with its age) while a fresh one is requested. |
| AF14 | Space keeps a per-feed health record on the device (answered / slow / silent, last N attempts). A feed that failed its last 3 attempts is marked "not responding" in browse and on its tab. This is the client-side circuit breaker of the anti-fragile architecture. |
| AF15 | `processing` and `partial` feedback (kind 7000) are shown as progress. `error` shows the DVM's message as the DVM's own words, not ours. |
| AF16 | **Paid feeds are never paid automatically.** v1 shows the price the DVM asks ("This feed asks for 21 sats per refresh") and does not pay. Payment is a later, separately signed decision (Q3). |

### 3.5 Results

| ID | Requirement |
|---|---|
| AF16a | Only a result **signed by the DVM that was asked** and tagged to our request is accepted. Anyone can publish a kind 6300; two of the clients we read do not check this. |
| AF17 | A result is treated as a list of ids and addresses only. Space ignores any event bodies or text a DVM includes, and fetches every post itself from the hinted relays and the user's relays. |
| AF18 | Every fetched post has its id recomputed and its signature verified on a clean copy before display. Anything that fails, or that cannot be found, is dropped silently and counted. |
| AF19 | Only kinds Space already renders in the Social feed are shown (notes, reposts, quotes, long-form). Other kinds are dropped. A result is capped at 100 items. |
| AF20 | Parsing is defensive: a malformed result (including the spec's own unbracketed example) is repaired if unambiguous, otherwise rejected as "this feed sent something unreadable", never a crash. |
| AF21 | **Muted people stay hidden.** The user's NIP-51 mute list (kind 10000: people, threads, hashtags, words) is applied to every result before display, so a muted person never appears through a DVM. Depends on the shared mute support cloistr-space builds under social-spec FD6; this feature uses it and does not build its own. |
| AF22 | Posts in an algorithmic feed render with the same card, actions and moderation as the Social feed. Each feed tab names its source ("from Trending Notes by …") so the user always knows a third party chose these. |

### 3.6 Phone layout

| ID | Requirement |
|---|---|
| AF23 | "Feeds" is a drawer entry like the other sections (there is no bottom nav). Subscribed feeds are a horizontally scrolling row of tabs that never overflows the screen (the social-gap-analysis G17 failure). Browse is a single column. Every control is at least 44 px. |
| AF24 | The disclosure and per-feed privacy line read in full on a 360 px wide screen without horizontal scroll. |

### 3.7 Headless parity

| ID | Requirement |
|---|---|
| AF25 | Everything the UI does (list feeds, try, subscribe, unsubscribe, request, verify and mute-filter results) is a library call taking the existing `SignerInterface` and `RelayClient`, in the same shape as `src/services/crdt/contactsService.ts`. The UI is one caller; a headless client is the other. No second copy for scripts. |
| AF26 | Proof of parity: a fleet role, signing through the Cloistr signer, subscribes to a feed, requests it, receives verified mute-filtered posts and unsubscribes, with no browser. |

## 4. Out of scope for v1

- Paying DVMs (AF16, Q3).
- Publishing our own NIP-89 recommendations (kind 31989) from Space.
- Feeds of kinds other than 5300 (search 5302, people 5301).
- Mixing algorithmic posts into the Social feed (AF1, AF4).

## 5. Should Cloistr run its own feed DVM?

**Recommendation: yes, as phase 2, built alongside the Space section and
featured first once it answers.**

Why:

- Without it, on day one every feed that works comes from one company (Primal).
  "The first real alternative to Big Tech" opening its feeds section onto one
  company's servers is the wrong first impression.
- It is the only feed that sends **nothing to a stranger**. Requests to it go
  only to Cloistr's relay (R-PRIV6), so a user can try algorithmic feeds without
  the disclosure applying to anyone outside Cloistr.
- It is where our trust work becomes visible: a feed ranked by web of trust is a
  real difference from "trending by raw engagement", which is what spam games.
- Because it is a normal NIP-90 feed, Amethyst, noStrudel and Coracle users can
  use it too.

What exists and what does not:

- cloistr-relay's `internal/algo` scorer (WoT, engagement, recency, trending,
  personalised weights) is built and tested but reachable only through an RSS
  route. Its engagement counting is 4 database queries per post, capped at 500
  posts, which is fine for RSS and too slow for a feed service. It has a latent
  bug (`MaxEventsToScore` is never set, so it would score zero posts).
- cloistr-wot computes trust for the whole network once an hour, anchored on
  Cloistr's own key. It is **not** per-user, so a "your network" feed would need
  follows-of-follows computed per request from the user's public follow list.
- **Our relay mostly holds Cloistr users' posts.** A trending feed built only
  from it would be thin. The DVM must read recent posts and reactions from a few
  public relays as well, limited to authors cloistr-wot already ranks.

Shape: a small separate Go service (`cloistr-feeds`, created through
`new-service-flow.md`, Atlas role plus ArgoCD Application from day one), not
inside the relay. The scorer moves out of the relay into a shared Go package both
use. Two feeds to start: "Trusted trending" (anonymous, WoT-weighted, last 24 h)
and "Your network" (personalised, follows and follows-of-follows). It announces
itself with NIP-89, answers kind 5300 on Cloistr's relay, and never asks for
payment.

Cost (estimates, not measured):

- **Size:** one new small service, one moved and batched scorer, a rolling 48 h
  ingest from 3-5 public relays, and its NIP-89 announcement.
- **Running:** one small pod (estimate 200m CPU / 256-512 MiB), a rolling 48 h
  table in the shared Postgres (estimate under 1 GB, kept small by only storing
  posts from ranked authors), and outbound connections to 3-5 public relays.
  Nothing paid to anyone.
- **Ongoing:** spam pressure on a trending feed is the real long-term cost; WoT
  weighting is the defence, and it needs watching.

Space does not wait for it: the section works on day one with the 21 Primal
feeds through the vetted browse list (AF7), and Cloistr's feed joins the top of
the list when it ships.

## 6. Decisions for the operator

Each has a recommended answer. Q1-Q3 and Q5-Q6 shape the Space build; Q4 is a
new service.

| # | Decision | Recommended answer |
|---|---|---|
| Q1 | A separate "Feeds" section, off until turned on, never the default feed (AF1-AF5). | **Yes**, as you described. |
| Q2 | Requests signed by a one-time key by default; a personalised feed is a separate per-feed choice that tells the DVM it is you (R-PRIV3, R-PRIV4). | **Yes.** No other client does this for signed-in users, and it costs nothing in compatibility. |
| Q3 | Paid feeds: show the price, never pay in v1 (AF16). | **Yes.** Only one feed asked for money and none named a price, so there is nothing to pay for yet. |
| Q4 | Cloistr runs its own feed DVM (section 5). | **Yes, phase 2**, one small new service and one small pod. Space ships first with the vetted third-party feeds. |
| Q5 | Browse shows only vetted feeds by default (in your web of trust, recommended by someone you follow, or on Cloistr's short list), the rest behind "Show all" (AF7). Cloistr's list starts as the feeds that answered our test. | **Yes.** Over 95% of announcements do not answer. |
| Q6 | The subscription list syncs across devices, encrypted to the user's own key (AF10). | **Yes**, rather than device-only. Nobody can read which feeds a user follows. |

One dependency, not a decision: Space has no mute support today. AF21 depends on
the shared mute support cloistr-space builds under social-spec FD6.
