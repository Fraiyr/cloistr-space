Status: REQUIREMENTS DRAFT
Owner: cloistr-space
Tier: d
Signed-requirements:
Signed-design:

# Opt-in algorithmic feeds — tasks

Nothing here starts until the operator signs `requirements.md` section 6.
Owner: cloistr-space unless stated. Each task is one MR with its fail-first tests
(`design.md` section 11).

## Space

- [ ] 1. Dependency, not this feature's task: the shared mute support under social FD6 must have landed.
- [ ] 2. Relay routing rows for 5300 / 6300 / 7000 / 31989 / feed 31990 / 10000, with test 10.
- [ ] 3. `prefs.ts`: encrypted opt-in and subscription list, read-before-replace, with tests 1 and 9.
- [ ] 4. `directory.ts`: discovery and vetting, Cloistr's 31989 list read.
- [ ] 5. `request.ts`: one-time key, separate un-signed-in pool, tags, encryption, answer matching, timing, feedback, with tests 2, 6, 7, 8, 12.
- [ ] 6. `results.ts`: parse, fetch, verify, kinds, mutes, with tests 3, 4 and 5.
- [ ] 7. `health.ts` and `cache.ts`.
- [ ] 8. Hooks and UI: route, nav, intro and disclosure, browse, feed view, phone layout; test 11; Playwright at 360 px and desktop.
- [ ] 9. Headless proof script run by a fleet role through the Cloistr signer (AF26).

Task 2 has no dependencies; 3-7 depend only on 2 and run in parallel (6 also
needs 1); 8 and 9 need 3-7.

## Cloistr (not Space)

- [ ] 11. Publish Cloistr's kind 31989 `d=5300` recommendation listing the vetted feeds, from a Cloistr curator key. Owner: cloistr-orchestrator to assign; needs the key decision.
- [ ] 12. If Q4 is signed: `cloistr-feeds` service spec and build (requirements section 5), new-service-flow. Owner: to be assigned. Also fixes cloistr-relay `internal/algo` `MaxEventsToScore` never being set, when the scorer moves to a shared package.

## Proof of done

- Every AF and R-PRIV requirement maps to a test or a screenshot in the final MR.
- Live: with the feature on, open one Primal feed and Cloistr's feed (if built), on a phone-width browser and on desktop; a muted author known to appear in the feed is absent; the Social feed is unchanged.
- Off: a fresh account loads Space and makes no request to any DVM relay (network log).
