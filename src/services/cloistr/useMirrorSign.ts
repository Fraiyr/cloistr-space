/**
 * @fileoverview Mirror signing for custom emoji images.
 *
 * NIP-51 emoji sets reference URLs on arbitrary third-party hosts. The
 * ReactionPicker deliberately refuses to load them directly: doing so would
 * disclose the viewer's IP to strangers' servers every time a picker opens.
 *
 * The mirror endpoint on files.cloistr.xyz solves this properly: sign a batch
 * of source URLs, get back opaque signed links, render those. The client never
 * contacts the origin host.
 *
 * CONTRACT (from cloistr-blossom docs/reference.md):
 *
 *   POST /media/mirror/sign   Nostr auth, t=mirror. Batch of URLs in, signed links out.
 *   GET  /media/mirror        no auth.              Serves the mirrored image.
 *
 * Space is a static SPA, so we cannot hold a signing key client-side. Auth is
 * a kind:24242 event (BUD-06), which is signed by the user's own signer via
 * NDK. The signed link is an opaque bearer token -- identical for every user
 * who mirrors the same URL -- so it identifies content only, never a person.
 *
 * Failure classes from POST /media/mirror/sign and GET /media/mirror:
 *
 *   415  MIRROR_REFUSED     permanent -- will never load; do not retry
 *   502  MIRROR_UNREACHABLE transient -- retry after Retry-After header
 *   403  MIRROR_UNSIGNED    link expired -- re-sign
 *   501  MIRROR_DISABLED    mirroring off on this server -- degrade to text
 *   404                     endpoint absent (pre-mirror server, deploy window,
 *                           or a third-party Blossom impl) -- same as 501:
 *                           degrade to text, do not surface an error state
 *
 * ONE CACHE FOR THE WHOLE APP
 *
 * Every screen that shows custom icons (feed, post detail, icon editor,
 * notifications) shares this module's results. Each hook instance used to keep
 * its own Map, so a link signed on the feed was unknown to the post detail
 * view, which never asked for one at all -- its icons stayed text forever.
 * Requests made in the same tick are batched into ONE signed request, because
 * each request costs a signer round trip.
 *
 * CAPABILITY CHECK
 *
 * GET /.well-known/blossom returns a capabilities document. When it reports
 * features.media_mirror === false we skip mirror entirely and save a signing
 * round trip. Status codes remain the backstop for servers that do not publish
 * capabilities or that return 404 on the capabilities endpoint.
 */

import { useCallback } from "react";
import { create } from "zustand";
import { useNdk } from "@/services/nostr";
import { config } from "@/config/environment";
import type { NDKEvent } from "@nostr-dev-kit/ndk";

const MIRROR_SIGN_PATH = "/media/mirror/sign";
/**
 * How long one signed permission is used. A signature can be a prompt in the
 * person's face, so one serves every picture until it runs out. The server takes
 * at most an hour.
 */
const EXPIRY_SECONDS = 3000;
/** After the person said no, leave them alone this long. */
export const ASK_AGAIN_SECONDS = 1800;
/** A signer that has not answered by now is treated as not answering. */
export const SIGN_TIMEOUT_MS = 30_000;
/** Most links in one request. */
export const MAX_BATCH = 50;

export type MirrorStatus =
  | { state: "ok"; url: string; expiresAt: number }
  | { state: "refused" }       // 415 -- permanent, do not retry
  | { state: "unreachable"; retryAfter: number }  // 502 -- transient
  | { state: "disabled" };     // 501 / 404 / capabilities false -- degrade to text

/** Map from original URL to its mirror result. */
export type MirrorMap = Map<string, MirrorStatus>;

interface SignedItem {
  source: string;
  url: string;
  /** Missing or 0: the link never runs out. */
  expires_at?: number;
}

interface RejectedItem {
  source: string;
  reason: string;
}

interface SignResponse {
  signed: SignedItem[];
  rejected: RejectedItem[];
}

interface UseMirrorSignReturn {
  /**
   * Sign a batch of URLs. Any already-resolved, non-expired entries are
   * skipped; the request only carries URLs we do not yet have a valid link for.
   * Calls made in the same tick, from any screen, share one request.
   *
   * Calling this when the server has returned disabled is a no-op.
   */
  sign: (urls: string[]) => Promise<void>;
  /** Current resolution state, keyed by original URL. Shared app-wide. */
  mirrorMap: MirrorMap;
  /** True while a sign request is in flight. */
  isSigning: boolean;
}

interface MirrorState {
  map: MirrorMap;
  isSigning: boolean;
}

const useMirrorStore = create<MirrorState>(() => ({ map: new Map(), isSigning: false }));

function setEntries(urls: string[], status: (url: string) => MirrorStatus | undefined) {
  useMirrorStore.setState((prev) => {
    const next = new Map(prev.map);
    for (const url of urls) {
      const value = status(url);
      if (value) next.set(url, value);
    }
    return { map: next };
  });
}

/**
 * Check /.well-known/blossom for the features.media_mirror capability.
 *
 * Returns true when the server explicitly advertises the feature as enabled.
 * Returns false when the server says disabled or the endpoint is absent.
 * Returns null when the check itself failed, so the caller shows text now but
 * asks again later instead of turning icons off until the page is reloaded.
 */
async function checkMirrorCapability(baseUrl: string): Promise<boolean | null> {
  try {
    const res = await fetch(`${baseUrl.replace(/\/$/, "")}/.well-known/blossom`, {
      method: "GET",
    });
    if (!res.ok) return false;
    const body = await res.json();
    // The capabilities document uses features.media_mirror (boolean).
    // Any truthy value is treated as enabled; absent key = disabled.
    return body?.features?.media_mirror === true;
  } catch {
    // No usable answer (offline, timeout, not JSON). Not the same as "off".
    return null;
  }
}

type CreateEvent = () => NDKEvent | null;

// Module state, shared by every hook instance.
let disabled = false;
let capability: Promise<boolean | null> | null = null;
const queued = new Set<string>();
const inFlight = new Set<string>();
let flushing: Promise<void> | null = null;
let latestCreateEvent: CreateEvent | null = null;
let permission: { header: string; expiresAt: number } | null = null;
let askAgainAt = 0;
/** Goes up on every reset, so work begun for the previous account stops. */
let generation = 0;

class SignerSilent extends Error {}

/** Reject when the signer never answers, or every later icon would wait on it. */
function signInTime(event: NDKEvent): Promise<unknown> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new SignerSilent('The signer did not answer in time.')), SIGN_TIMEOUT_MS);
  });
  return Promise.race([event.sign(), late]).finally(() => clearTimeout(timer));
}

/** URLs worth sending: not fresh, not permanently refused, not already on their way. */
function needsSigning(url: string, now: number): boolean {
  if (inFlight.has(url)) return false;
  const existing = useMirrorStore.getState().map.get(url);
  if (!existing) return true;
  if (existing.state === "ok" && existing.expiresAt > now + 30) return false;
  if (existing.state === "refused" || existing.state === "disabled") return false;
  if (existing.state === "unreachable" && existing.retryAfter > now) return false;
  return true; // retry window passed, or ok but expiring
}

/** The permission in hand, or a newly signed one; null while the signer is left alone. */
async function permit(createEvent: CreateEvent, now: number): Promise<string | null> {
  if (permission && permission.expiresAt > now + 30) return permission.header;
  if (now < askAgainAt) return null;
  const mine = generation;
  const event = createEvent();
  if (!event) return null;
  const expiresAt = now + EXPIRY_SECONDS;
  // kind:24242, t=mirror, expiration (BUD-06).
  event.kind = 24242;
  event.content = "Mirror media";
  event.tags = [
    ["t", "mirror"],
    ["expiration", String(expiresAt)],
  ];
  try {
    await signInTime(event);
  } catch (err) {
    // A signer that did not answer in time may be back for the next picture.
    if (mine === generation && !(err instanceof SignerSilent)) askAgainAt = Math.floor(Date.now() / 1000) + ASK_AGAIN_SECONDS;
    throw err;
  }
  // Signed as someone who has since signed out: do not use it.
  if (mine !== generation) return null;
  permission = { header: `Nostr ${btoa(JSON.stringify(event.rawEvent()))}`, expiresAt };
  return permission.header;
}

async function signBatch(pending: string[], createEvent: CreateEvent): Promise<void> {
  const mine = generation;
  const now = Math.floor(Date.now() / 1000);
  useMirrorStore.setState({ isSigning: true });
  try {
    const authHeader = await permit(createEvent, now);
    if (mine !== generation) return;
    if (!authHeader) {
      if (now < askAgainAt) setEntries(pending, () => ({ state: "unreachable", retryAfter: askAgainAt }));
      return;
    }

    const baseUrl = config.blossomApiUrl.replace(/\/$/, "");

    const res = await fetch(`${baseUrl}${MIRROR_SIGN_PATH}`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: authHeader,
      },
      body: JSON.stringify({ urls: pending }),
    });
    if (mine !== generation) return;

    // 501 = explicitly disabled. 404 = endpoint absent (pre-mirror server,
    // deploy window, or a third-party Blossom impl that never had it).
    // Both mean: degrade to text, no error state, no retry.
    if (res.status === 501 || res.status === 404) {
      disabled = true;
      setEntries(pending, () => ({ state: "disabled" }));
      return;
    }

    if (res.status === 401 || res.status === 403) {
      permission = null;
      // Our auth event was rejected -- re-signing next call will fix it.
      // Do not update the map so the next sign() attempt will retry.
      return;
    }

    if (res.status === 502) {
      const retryAfterRaw = res.headers.get("Retry-After");
      const retryAfter = retryAfterRaw ? now + parseInt(retryAfterRaw, 10) : now + 60;
      setEntries(pending, () => ({ state: "unreachable", retryAfter }));
      return;
    }

    if (!res.ok) {
      // Unexpected status -- treat as transient.
      setEntries(pending, () => ({ state: "unreachable", retryAfter: now + 60 }));
      return;
    }

    const body: SignResponse = await res.json();
    if (mine !== generation) return;
    const results = new Map<string, MirrorStatus>();
    for (const item of body.signed) {
      results.set(item.source, {
        state: "ok",
        // The server returns a relative path; prefix with our blossom base.
        url: item.url.startsWith("http") ? item.url : `${baseUrl}${item.url}`,
        expiresAt: item.expires_at || Infinity,
      });
    }
    for (const item of body.rejected) {
      // Rejected items are permanent (bad URL, SSRF, type refusal, etc.).
      results.set(item.source, { state: "refused" });
    }
    setEntries([...results.keys()], (url) => results.get(url));
  } catch {
    if (mine !== generation) return;
    // Network failure or a silent signer -- transient.
    const retryAfter = Math.floor(Date.now() / 1000) + 60;
    const known = useMirrorStore.getState().map;
    setEntries(pending, (url) => (known.has(url) ? undefined : { state: "unreachable", retryAfter }));
  } finally {
    if (mine === generation) useMirrorStore.setState({ isSigning: false });
  }
}

/** Send everything queued this tick as one request. */
async function flush(): Promise<void> {
  const mine = generation;
  // Let every caller in this tick add its URLs first.
  await Promise.resolve();
  try {
    if (!capability) capability = checkMirrorCapability(config.blossomApiUrl);
    const capable = await capability;
    if (mine !== generation) return;
    if (!capable) {
      // Only a server's answer turns icons off; a failed check is asked again.
      if (capable === false) disabled = true;
      else capability = null;
      queued.clear();
      return;
    }
    // A signer can take seconds. Links requested meanwhile land in `queued`,
    // so keep going until it is empty or they would never be sent.
    while (mine === generation && queued.size > 0 && !disabled) {
      const createEvent = latestCreateEvent;
      const now = Math.floor(Date.now() / 1000);
      const pending = [...queued].filter((url) => needsSigning(url, now)).slice(0, MAX_BATCH);
      if (pending.length === 0 || !createEvent) {
        queued.clear();
        return;
      }
      pending.forEach((url) => queued.delete(url));
      pending.forEach((url) => inFlight.add(url));
      try {
        await signBatch(pending, createEvent);
      } finally {
        if (mine === generation) pending.forEach((url) => inFlight.delete(url));
      }
    }
  } finally {
    if (mine === generation) flushing = null;
  }
}

function requestSign(urls: string[], createEvent: CreateEvent): Promise<void> {
  if (urls.length === 0 || disabled) return Promise.resolve();
  latestCreateEvent = createEvent;
  const now = Math.floor(Date.now() / 1000);
  for (const url of urls) if (needsSigning(url, now)) queued.add(url);
  if (queued.size === 0) return flushing ?? Promise.resolve();
  if (!flushing) flushing = flush();
  return flushing;
}

/** Forget everything, as a fresh page load would. Called when the account changes. */
export function resetMirrorCache(): void {
  generation += 1;
  disabled = false;
  capability = null;
  queued.clear();
  inFlight.clear();
  flushing = null;
  latestCreateEvent = null;
  permission = null;
  askAgainAt = 0;
  useMirrorStore.setState({ map: new Map(), isSigning: false });
}

export function useMirrorSign(): UseMirrorSignReturn {
  const { createEvent } = useNdk();
  const mirrorMap = useMirrorStore((s) => s.map);
  const isSigning = useMirrorStore((s) => s.isSigning);

  const sign = useCallback(
    async (urls: string[]) => {
      if (!createEvent) return;
      await requestSign(urls, createEvent as CreateEvent);
    },
    [createEvent]
  );

  return { sign, mirrorMap, isSigning };
}
