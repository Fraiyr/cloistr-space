/**
 * @fileoverview NDK service for Nostr relay connections
 * Provides relay pool initialization, connection management, and event publishing
 */

import NDK, {
  NDKEvent,
  NDKPublishError,
  NDKRelaySet,
  calculateRelaySetFromEvent,
  NDKSigner,
  NDKUser,
  type NDKEncryptionScheme,
  type NDKFilter,
  type NDKRelay,
  type NostrEvent,
  NDKRelayStatus,
  type NDKSubscription,
} from '@nostr-dev-kit/ndk';
import { probeRelay, type ProbeSubscribe } from './probeRelays';
import type { RelayAnswer } from '../headless';
import type { UnsignedEvent } from 'nostr-tools';
import type { SignerInterface } from '@cloistr/auth';
import { defaultRelays } from '@/config/environment';
import { RelayAuthPolicy } from './authPolicy';
import { HomeSignIn } from './homeSignIn';
import { askPolitely } from './askPolitely';
import { asksForProject, belongsToProject } from './projectRelays';
import { withPublishTimeout } from '../headless';

/**
 * Public relay-list indexers, kept as a SUPPLEMENT to our own relays.
 *
 * These are NDK's own DEFAULT_OUTBOX_RELAYS. They are named here rather than
 * left to the default because the default is the whole bug: NDK builds its
 * outbox pool from `opts.outboxRelayUrls || DEFAULT_OUTBOX_RELAYS`, and Space
 * never passed the option, so every "which relays does this author write to"
 * lookup went to purplepag.es and nos.lol and NEVER to relay.cloistr.xyz --
 * which is the only place Space had put the list, because the Profile relay
 * editor publishes kind:10002 through the same routing it was meant to fix.
 *
 * They stay in the set. A user who arrives with an existing Nostr identity
 * already indexed on purplepag.es is resolved from there today and must keep
 * being resolved from there; dropping these would trade one broken half for
 * the other.
 */
export const PUBLIC_OUTBOX_INDEXERS = ['wss://purplepag.es/', 'wss://nos.lol/'] as const;

/**
 * Relay connection status for UI
 */
export interface RelayStatus {
  url: string;
  status: 'connecting' | 'connected' | 'disconnected' | 'error';
  error?: string;
  /**
   * True for relays we asked for, false for ones the outbox model found on its
   * own while resolving a followed author's relay list.
   *
   * Before outbox, discovered relays were dropped from tracking entirely, which
   * was fine when the pool only ever held what we configured. It is not fine now:
   * most connections are discovered, so dropping them made the status UI report
   * a number with no relationship to how many sockets are actually open.
   */
  configured: boolean;
}

/**
 * NDK service configuration
 */
export interface NdkServiceConfig {
  /** Where projects live: Cloistr's relay. Tests name their own. */
  projectRelayUrls?: readonly string[];
  explicitRelayUrls?: string[];
  autoConnect?: boolean;
  debug?: boolean;
  /**
   * Authenticate to relays beyond the user's own set. Defaults to true; the
   * per-user saved choice is applied later by NdkProvider (authSetting.ts).
   * Backs the single user-facing setting described in ded5c8fc.
   */
  relayAuthEnabled?: boolean;
  /**
   * Public relay-list indexers to consult IN ADDITION to our own relays.
   * Defaults to PUBLIC_OUTBOX_INDEXERS. Configurable so a self-hoster can name
   * indexers that actually carry their users, and so tests can point this at
   * loopback instead of depending on a third party being up.
   */
  outboxIndexerUrls?: string[];
}

/**
 * Adapter that wraps SignerInterface for NDK compatibility
 * NDK requires its own signer interface, this bridges the gap
 */
export class SignerAdapter implements NDKSigner {
  private readonly signer: SignerInterface;
  private cachedUser: NDKUser | null = null;
  private cachedPubkey: string | null = null;

  constructor(
    signer: SignerInterface,
    /** Signing in to a relay was refused; NDK itself only logs that. */
    private readonly onSignInRefused?: (relayUrl: string) => void,
    /** Whether this is still the signer in use. */
    private readonly inUse: () => boolean = () => true,
  ) {
    this.signer = signer;
  }

  /**
   * Synchronous pubkey getter - throws if not ready
   */
  get pubkey(): string {
    if (!this.cachedPubkey) {
      throw new Error('Signer not ready - call blockUntilReady() first');
    }
    return this.cachedPubkey;
  }

  /**
   * Synchronous user getter - throws if not ready
   */
  get userSync(): NDKUser {
    if (!this.cachedUser) {
      throw new Error('Signer not ready - call blockUntilReady() first');
    }
    return this.cachedUser;
  }

  async blockUntilReady(): Promise<NDKUser> {
    if (this.cachedUser && this.cachedPubkey) {
      return this.cachedUser;
    }
    this.cachedPubkey = await this.signer.getPublicKey();
    this.cachedUser = new NDKUser({ pubkey: this.cachedPubkey });
    return this.cachedUser;
  }

  async user(): Promise<NDKUser> {
    return this.blockUntilReady();
  }

  async sign(event: NostrEvent): Promise<string> {
    // Convert NostrEvent to UnsignedEvent format
    const unsigned: UnsignedEvent = {
      kind: event.kind!,
      created_at: event.created_at,
      tags: event.tags as string[][],
      content: event.content,
      pubkey: event.pubkey,
    };

    try {
      const { sig, pubkey } = await this.signer.signEvent(unsigned);
      // Prepared for one person and signed by another, after a switch in between: no
      // server would take it. Said here, not left to them to refuse.
      if (pubkey && unsigned.pubkey && pubkey !== unsigned.pubkey) throw new Error('Another account is signed in now.');
      // Approved after somebody else has signed in here: a relay that does not check
      // which connection it is for would take the next person for this one.
      if (unsigned.kind === 22242 && !this.inUse()) throw new Error('Somebody else has signed in meanwhile.');
      return sig;
    } catch (err) {
      if (unsigned.kind === 22242) this.onSignInRefused?.(unsigned.tags.find((t) => t[0] === 'relay')?.[1] ?? '');
      throw err;
    }
  }

  /**
   * Report which encryption schemes the underlying signer supports.
   *
   * NDK calls this to decide whether to attempt NIP-44 before falling back to
   * NIP-04. Without it, NDK's `isEncryptionEnabled` returns false for nip44 and
   * every `NDKEvent.decrypt()` call that defaults to scheme=nip44 silently fails
   * before trying nip04.
   */
  async encryptionEnabled(scheme?: NDKEncryptionScheme): Promise<NDKEncryptionScheme[]> {
    const schemes: NDKEncryptionScheme[] = ['nip04'];
    if (this.signer.nip44Encrypt) {
      schemes.push('nip44');
    }
    if (scheme) {
      return schemes.includes(scheme) ? [scheme] : [];
    }
    return schemes;
  }

  async encrypt(recipient: NDKUser, value: string, scheme?: NDKEncryptionScheme): Promise<string> {
    if (scheme === 'nip44' && this.signer.nip44Encrypt) {
      return this.signer.nip44Encrypt(recipient.pubkey, value);
    }
    // NIP-04 fallback (also used when scheme is undefined for backward compat)
    return this.signer.encrypt(recipient.pubkey, value);
  }

  async decrypt(sender: NDKUser, value: string, scheme?: NDKEncryptionScheme): Promise<string> {
    if (scheme === 'nip44' && this.signer.nip44Decrypt) {
      return this.signer.nip44Decrypt(sender.pubkey, value);
    }
    // NIP-04 fallback
    return this.signer.decrypt(sender.pubkey, value);
  }

  /**
   * Serialize signer data for storage
   * We don't support full serialization since the underlying signer
   * handles session persistence
   */
  toPayload(): string {
    return JSON.stringify({
      type: 'cloistr-adapter',
      pubkey: this.cachedPubkey,
    });
  }
}

/**
 * NDK service singleton for managing Nostr connections
 */
/** How long a read from the user's own relays may take before it counts as failed. */
export const OWN_RELAY_READ_TIMEOUT_MS = 15_000;
/** A connection this old was no accident. */
export const HOLDS_AFTER_MS = 30_000;
/** How long the other relays may still add something about a project, once ours has answered. */
export const OTHERS_WAIT_MS = 2000;
/** At once the first time, then slower; a relay that is down is not hammered. */
const RECONNECT_AFTER_MS = [250, 2000, 5000, 15_000, 30_000];

export class NdkService {
  private ndk: NDK;
  private statusListeners: Set<(statuses: Map<string, RelayStatus>) => void> = new Set();
  private relayStatuses: Map<string, RelayStatus> = new Map();
  private configuredRelays: Set<string>;
  private isConnecting = false;
  private isConnected = false;
  private readonly authPolicy: RelayAuthPolicy;
  private readonly projectRelays: readonly string[];
  private readonly home: HomeSignIn;
  /** Whether connections are wanted at all. */
  private wanted = false;
  /** How often in a row a connection was lost. By connection: NDK keeps two to the same relay. */
  private readonly lost = new Map<NDKRelay, number>();
  private readonly heard = new WeakSet<NDKRelay>();
  /** Relays that know, or are about to, who is here. */
  private readonly signedInTo = new Set<NDKRelay>();

  constructor(config: NdkServiceConfig = {}) {
    const relayUrls = config.explicitRelayUrls ?? [...defaultRelays];
    this.projectRelays = (config.projectRelayUrls ?? defaultRelays).map((url) => NdkService.normalizeUrl(url));

    // Relays we asked for, as opposed to ones outbox resolution turns up later.
    // Normalize URLs to handle trailing slash inconsistencies.
    this.configuredRelays = new Set(relayUrls.map((url) => NdkService.normalizeUrl(url)));

    // These are the user's own relays, so they are tier 1: always authenticated.
    // Anything the outbox model discovers later is not, and has to earn a
    // signature by having an open subscription. See authPolicy.ts.
    // Built before anyone signs in, so this is the default. NdkProvider applies
    // the signed-in user's saved choice whenever the pubkey changes.
    this.authPolicy = new RelayAuthPolicy([...relayUrls, ...this.projectRelays], config.relayAuthEnabled ?? true);

    this.ndk = new NDK({
      explicitRelayUrls: relayUrls,
      // Where the outbox model LOOKS UP relay lists, which is a different pool
      // from the one it publishes through and defaults to two third-party
      // indexers that have never seen a Cloistr user's list. Without our own
      // relays here the lookup returns nothing for exactly the users who
      // curated a relay list in our app, and NDK falls back to
      // pool.permanentAndConnectedRelays() -- the single explicit relay. See
      // PUBLIC_OUTBOX_INDEXERS.
      outboxRelayUrls: [...relayUrls, ...(config.outboxIndexerUrls ?? PUBLIC_OUTBOX_INDEXERS)],
      // Both of these default to true in NDK and were turned off during the
      // Phase 1 scaffold (c9fb26b) with a note to enable them later. Leaving
      // them off meant every feed query went to explicitRelayUrls only, so a
      // following feed asked one relay for events written to relays it does not
      // carry -- see useFeed.ts, which builds a single authors[] filter.
      // Outbox resolves each author's own write relays instead.
      autoConnectUserRelays: true,
      enableOutboxModel: true,
      relayAuthDefaultPolicy: async (relay, challenge) => {
        if (this.ndk.pool.relays.get(relay.url) === relay && this.isHome(relay)) this.home.challengedBy(relay);
        const signIn = await this.authPolicy.policy(relay, challenge);
        if (signIn) this.signedInTo.add(relay);
        return signIn;
      },
    });
    this.home = new HomeSignIn(
      () => [...this.ndk.pool.relays.values()].find((relay) => this.isHome(relay)),
      () =>
        new Promise((answered) => {
          this.ndk.subscribe(
            [{ kinds: [39002 as number], '#d': ['knock'], limit: 1 }],
            { closeOnEose: true, groupable: false, relaySet: this.getRelaySetFor([...this.projectRelays]) },
            {
              onEvent: () => {},
              // NDK can end a question no relay has answered.
              onEose: (sub?: { eosesSeen?: Set<unknown> }) => {
                if (sub?.eosesSeen?.size) answered();
              },
            },
          );
        }),
      () => this.ndk.signer !== undefined,
    );

    // Initialize relay statuses
    for (const url of relayUrls) {
      const normalized = NdkService.normalizeUrl(url);
      this.relayStatuses.set(normalized, {
        url: normalized,
        status: 'disconnected',
        configured: true,
      });
    }

    // Set up relay event listeners
    this.setupRelayListeners();

    if (config.autoConnect) {
      this.connect();
    }
  }

  private readonly polite = new WeakMap<NDKRelay, ReturnType<typeof askPolitely>>();
  private politely(relay: NDKRelay): ReturnType<typeof askPolitely> {
    const ended = this.polite.get(relay) ?? askPolitely(relay);
    this.polite.set(relay, ended);
    return ended;
  }

  /**
   * Keep hearing from a relay.
   *
   * NDK's event emitter drops an event's only listener when asked to remove any
   * other, and NDK does that after every publish, with one it never added. The pool
   * then no longer heard that a connection was back, and Space took itself to be
   * offline until a reload. With a second listener nothing is dropped.
   */
  private keepHearing(relay: NDKRelay): void {
    if (this.heard.has(relay)) return;
    this.heard.add(relay);
    for (const what of ['connect', 'ready', 'disconnect', 'authed', 'auth', 'notice'] as const) relay.on(what, () => {});
    const ended = this.politely(relay); // now, before it connects
    relay.on('disconnect', () => ended('lost'));
  }

  private setupRelayListeners(): void {
    for (const pool of [this.ndk.pool, this.ndk.outboxPool]) {
      if (!pool?.addRelay) continue;
      for (const what of ['relay:connect', 'relay:disconnect', 'relay:authed'] as const) pool.on(what, () => {});
      for (const relay of pool.relays.values()) this.keepHearing(relay);
      const add = pool.addRelay.bind(pool);
      pool.addRelay = (relay, connect) => {
        this.politely(relay); // before it: adding may connect
        add(relay, connect);
        this.keepHearing(relay); // after it: adding begins with such removals
      };
    }

    this.ndk.pool.on('relay:connect', (relay: NDKRelay) => {
      if (this.isHome(relay)) this.home.connected();
      this.updateRelayStatus(relay.url, 'connected');
      // Not for one that accepts and hangs up: each time it would be every open
      // question, at every relay.
      if (this.lost.has(relay)) setTimeout(() => relay.status >= NDKRelayStatus.CONNECTED && this.askAgain(), 500);
      this.staysUp(relay);
    });
    // Once back, a relay may still want to know who this is before it gives all.
    this.home.onSignIn(() => this.askAgain());

    // Where NDK looks up people's relay lists; the same fault, the same cure.
    this.ndk.outboxPool?.on('relay:disconnect', (relay: NDKRelay) => this.connectAgain(relay));
    this.ndk.outboxPool?.on('relay:connect', (relay: NDKRelay) => this.staysUp(relay));

    this.ndk.pool.on('relay:disconnect', (relay: NDKRelay) => {
      this.updateRelayStatus(relay.url, 'disconnected');
      this.connectAgain(relay);
    });

    // Handle connection errors via notice
    this.ndk.pool.on('notice', (relay: NDKRelay, notice: string) => {
      console.warn(`[NDK] Relay notice from ${relay.url}:`, String(notice).slice(0, 120));
    });
  }

  /**
   * NDK connects again by itself only to a relay that did not know us: it looks
   * for the status "connected", and after a sign-in that is "authenticated". So a
   * relay that restarted stayed gone for everybody signed in to it, until they
   * reloaded.
   */
  private connectAgain(relay: NDKRelay): void {
    const url = NdkService.normalizeUrl(relay.url);
    if (!this.wanted || !(this.configuredRelays.has(url) || this.projectRelays.includes(url))) return;
    const tries = this.lost.get(relay) ?? 0;
    this.lost.set(relay, tries + 1);
    // Where NDK does try, it waits up to a minute, and two at once would dial twice
    // as often. So its try is called off and this one counts.
    const own = relay.connectivity as unknown as { ws?: WebSocket; reconnectTimeout?: ReturnType<typeof setTimeout> };
    clearTimeout(own.reconnectTimeout);
    own.reconnectTimeout = undefined;
    setTimeout(() => {
      // By the socket, not by NDK's status: a sign-in that was under way when the
      // connection went sets that to "asked to sign in" afterwards, and nothing would
      // ever connect again. connect() puts a status without a socket right.
      const alive = own.ws && own.ws.readyState <= 1; // opening or open
      if (this.wanted && !alive) void relay.connect().catch(() => {});
    }, RECONNECT_AFTER_MS[Math.min(tries, RECONNECT_AFTER_MS.length - 1)]);
  }

  /**
   * Close a connection for good, now.
   *
   * A socket takes a while to close, and NDK hears of it through the same handler
   * as for the next one: the old one's end, arriving late, passed for the new one's,
   * which then stayed unused. So it is no longer listened to. Nor is this a relay
   * that fails, to be tried ever more rarely.
   */
  private letGo(relay: NDKRelay): void {
    const own = relay.connectivity as unknown as { ws?: WebSocket; onDisconnect(): void };
    if (own.ws) own.ws.onclose = own.ws.onmessage = own.ws.onerror = own.ws.onopen = null;
    relay.disconnect();
    this.lost.delete(relay);
    own.onDisconnect();
    this.politely(relay)('closed'); // after it: that passes for a lost one
  }

  /** Only a connection that holds starts the count anew: one that accepts and hangs up would be dialled without end. */
  private staysUp(relay: NDKRelay): void {
    const tries = this.lost.get(relay);
    if (tries === undefined) return;
    setTimeout(() => {
      if (relay.status >= NDKRelayStatus.CONNECTED && this.lost.get(relay) === tries) this.lost.delete(relay);
    }, HOLDS_AFTER_MS);
  }

  private isHome(relay: NDKRelay): boolean {
    return NdkService.normalizeUrl(relay.url) === this.projectRelays[0];
  }

  /** Told whenever the relay that holds the projects has learnt who is asking. */
  onProjectSignIn(told: () => void): () => void {
    return this.home.onSignIn(told);
  }

  private static normalizeUrl(url: string): string {
    // Remove trailing slash for consistent comparison
    return url.replace(/\/+$/, '');
  }

  private updateRelayStatus(
    url: string,
    status: RelayStatus['status'],
    error?: string
  ): void {
    // Normalize URL for consistent comparison (NDK may add trailing slash)
    const normalizedUrl = NdkService.normalizeUrl(url);

    // Track discovered relays too, flagged so the UI can tell them apart. They
    // used to be dropped here, which was harmless when the pool only held what
    // we configured and actively misleading once outbox started adding to it.
    this.relayStatuses.set(normalizedUrl, {
      url: normalizedUrl,
      status,
      error,
      configured: this.configuredRelays.has(normalizedUrl),
    });
    this.notifyStatusListeners();
  }

  /**
   * Relay auth policy, for callers that need to update it after construction:
   * `setTrustedRelays` on login or key switch, `setEnabled` from the user
   * setting, `addTrustedRelay` when joining a NIP-29 group.
   */
  getAuthPolicy(): RelayAuthPolicy {
    return this.authPolicy;
  }

  /**
   * Replace the configured relay set.
   *
   * Used once relay preferences resolve (kind:30078 cloistr-relays, falling back
   * to kind:10002), which happens after construction because it needs a pubkey.
   * Updates tier 1 to match, since the user's own relays are exactly the set
   * that should always be authenticated.
   *
   * Does not reconnect on its own -- NDK keeps existing sockets and the caller
   * decides whether a reconnect is warranted.
   *
   * It DOES put the relays into both NDK pools, which is the half this method
   * used to be missing. Updating configuredRelays, the auth tier and the status
   * map changed bookkeeping only: nothing reached NDK, so a user whose resolved
   * relays differed from explicitRelayUrls had them shown in the relay UI as
   * configured while no publish or subscription could ever reach them.
   */
  setConfiguredRelays(urls: string[]): void {
    this.configuredRelays = new Set(urls.map((url) => NdkService.normalizeUrl(url)));
    // Cloistr's relay too, also when the user's list leaves it out: projects are
    // there, and it takes them only from someone who has signed in.
    this.authPolicy.setTrustedRelays([...urls, ...this.projectRelays]);

    // The main pool decides where a publish actually goes. NDK's fallback when
    // an outbox lookup yields nothing is pool.permanentAndConnectedRelays(),
    // and that deliberately EXCLUDES temporary relays -- which is what
    // NDKRelaySet.fromRelayUrls creates -- so relays pulled in for reads can
    // never contribute to a write. Adding them permanently is what makes the
    // fallback honest rather than a silent narrowing to one relay.
    //
    // The outbox pool decides where the lookup ASKS. A user who edits their
    // relay list to somewhere we do not already query would otherwise have the
    // new list written to a relay nobody looks at.
    //
    // connect=true here registers each relay for auto-connect; NDK only dials
    // immediately if the pool is already active, so this is safe before
    // connect() as well as after.
    for (const url of urls) {
      this.ndk.pool?.getRelay(url, true, false);
      this.ndk.outboxPool?.getRelay(url, true, false);
    }

    for (const url of urls) {
      const normalized = NdkService.normalizeUrl(url);
      if (!this.relayStatuses.has(normalized)) {
        this.relayStatuses.set(normalized, {
          url: normalized,
          status: 'disconnected',
          configured: true,
        });
      }
    }

    // Re-flag existing entries: a relay can move between configured and
    // discovered when the user edits their relay list.
    for (const [url, status] of this.relayStatuses) {
      this.relayStatuses.set(url, {
        ...status,
        configured: this.configuredRelays.has(url),
      });
    }

    this.notifyStatusListeners();
  }

  private notifyStatusListeners(): void {
    for (const listener of this.statusListeners) {
      listener(new Map(this.relayStatuses));
    }
  }

  /**
   * Connect to all configured relays
   */
  async connect(): Promise<void> {
    if (this.isConnecting || this.isConnected) {
      return;
    }

    this.isConnecting = true;
    this.wanted = true;

    // Mark all as connecting
    for (const [url] of this.relayStatuses) {
      this.updateRelayStatus(url, 'connecting');
    }

    try {
      await this.ndk.connect();
      this.isConnected = true;
    } catch (error) {
      console.error('[NDK] Connection error:', error);
      // Individual relay errors handled by listeners
    } finally {
      this.isConnecting = false;
    }
  }

  /**
   * Disconnect from all relays
   */
  disconnect(): void {
    this.wanted = false;
    for (const relay of this.ndk.pool.relays.values()) {
      relay.disconnect();
    }
    this.isConnected = false;

    for (const [url] of this.relayStatuses) {
      this.updateRelayStatus(url, 'disconnected');
    }
  }

  /**
   * Set the signer for event signing
   */
  setSigner(signer: SignerInterface | null): void {
    // The connection stays signed in as whoever it was. Left open, the next
    // account would not get its private projects, and might get the last one's.
    // Nor does it ask a second time who this is, when nobody could say so before.
    if (this.ndk.signer || this.home.hasAsked()) {
      for (const relay of this.ndk.pool.relays.values()) {
        if (!this.isHome(relay) || relay.status < NDKRelayStatus.CONNECTED) continue;
        this.letGo(relay); // connectAgain does the rest
        this.signedInTo.delete(relay);
      }
    }
    // The same for every other relay that was told: the person's own, and those
    // where people they follow write. The latter are connected again when needed.
    if (this.ndk.signer) {
      for (const relay of this.signedInTo) {
        this.letGo(relay);
        if (this.configuredRelays.has(NdkService.normalizeUrl(relay.url))) continue;
        for (const pool of [this.ndk.pool, this.ndk.outboxPool]) {
          if (pool?.relays.get(relay.url) === relay) pool.removeRelay(relay.url);
        }
      }
      this.signedInTo.clear();
    }
    if (signer) {
      const adapter: SignerAdapter = new SignerAdapter(signer, (url) => {
        // Not if somebody else has signed in meanwhile.
        if (this.ndk.signer === adapter && this.projectRelays.includes(NdkService.normalizeUrl(url))) this.home.refused();
      }, () => this.ndk.signer === adapter);
      this.ndk.signer = adapter;
      // Emit signer:ready for any pending auth flows
      this.ndk.emit('signer:ready', adapter);
    } else {
      this.ndk.signer = undefined;
    }
  }

  /**
   * Get the underlying NDK instance for advanced usage
   */
  getNdk(): NDK {
    return this.ndk;
  }

  /**
   * Subscribe to relay status changes
   */
  onStatusChange(listener: (statuses: Map<string, RelayStatus>) => void): () => void {
    this.statusListeners.add(listener);
    // Immediately notify with current status
    listener(new Map(this.relayStatuses));

    return () => {
      this.statusListeners.delete(listener);
    };
  }

  /**
   * Get current relay statuses
   */
  getRelayStatuses(): Map<string, RelayStatus> {
    return new Map(this.relayStatuses);
  }

  /**
   * Check if any relay is connected
   */
  hasConnection(): boolean {
    for (const status of this.relayStatuses.values()) {
      if (status.status === 'connected') {
        return true;
      }
    }
    return false;
  }

  /**
   * Fetch events matching filters
   */
  async fetchEvents(filters: NDKFilter | NDKFilter[]): Promise<Set<NDKEvent>> {
    const filterArray = Array.isArray(filters) ? filters : [filters];
    return this.ndk.fetchEvents(filterArray);
  }

  /** The relays this app is configured with (ours), normalized. */
  getOwnRelayUrls(): string[] {
    return Array.from(this.configuredRelays);
  }

  /**
   * A relay set pinned to the user's OWN relays, bypassing the outbox model.
   *
   * Needed because NDK routes any filter carrying `authors` purely by the
   * author's relay list and DOES NOT include explicitRelayUrls -- that is only
   * the no-authors branch (ndk dist/index.js:2652-2692). A connected relay is
   * used only when its URL appears in the author's own kind:10002, matched as
   * an exact string (chooseRelayCombinationForPubkeys, index.js:405).
   *
   * That is correct for finding other people's notes and WRONG for our own
   * app-specific kinds. A kind:33000 contact list exists only on our relay, so
   * routing its query by a relay list resolved from third-party relays can send
   * it everywhere except the one place it lives -- and an unreachable list is
   * indistinguishable from an empty one at the call site.
   *
   * Passing an explicit relaySet skips that calculation entirely
   * (startWithRelays, index.js:9227).
   *
   * Returns undefined when nothing is configured, so callers fall back to
   * NDK's own routing rather than querying an empty set and getting silence.
   */
  getOwnRelaySet(): NDKRelaySet | undefined {
    const urls = Array.from(this.configuredRelays);
    if (urls.length === 0) return undefined;
    return NDKRelaySet.fromRelayUrls(urls, this.ndk);
  }

  /**
   * A relay set for specific URLs, for callers that must override NDK's routing.
   *
   * The global feed needs this: a filter carrying no `authors` is routed to
   * explicitRelayUrls alone (index.js:2652-2692), which for us is one relay --
   * so "global" asked strictly FEWER relays than "following". See
   * services/social/globalRelays.ts.
   *
   * Returns undefined for an empty list rather than an empty set, so a caller
   * falls back to NDK's routing instead of querying nothing and getting silence.
   */
  getRelaySetFor(urls: string[]): NDKRelaySet | undefined {
    if (urls.length === 0) return undefined;
    return NDKRelaySet.fromRelayUrls(urls, this.ndk);
  }

  /**
   * The relays Space already talks to: the user's own, Cloistr's, where everything
   * of a project is, and any connected now.
   *
   * For asking about people the user did not choose. A filter that names an
   * author and carries no relay set makes NDK connect to relays that author
   * picked, which then see the user's address. This set opens nothing new.
   */
  getKnownRelaySet(): NDKRelaySet | undefined {
    const connected = [...this.relayStatuses.values()].filter((s) => s.status === 'connected').map((s) => s.url);
    return this.getRelaySetFor([...new Set([...this.configuredRelays, ...this.projectRelays, ...connected])]);
  }

  /** The user's own relays; for a project also Cloistr's, where all of it is. */
  private ownUrlsFor(filters: NDKFilter | NDKFilter[]): string[] {
    return [...new Set([...this.configuredRelays, ...(asksForProject(filters) ? this.projectRelays : [])])];
  }

  private ownRelaySetFor(filters: NDKFilter | NDKFilter[]): NDKRelaySet | undefined {
    return this.getRelaySetFor(this.ownUrlsFor(filters));
  }

  /**
   * Fetch from the user's own relays only.
   *
   * For kinds that live on OUR relay by construction -- the NIP-0A contact
   * list above all. See getOwnRelaySet for why the default routing loses them.
   */
  async fetchFromOwnRelays(filters: NDKFilter | NDKFilter[]): Promise<Set<NDKEvent>> {
    const filterArray = Array.isArray(filters) ? filters : [filters];
    const relaySet = this.ownRelaySetFor(filterArray);
    if (!relaySet) return this.ndk.fetchEvents(filterArray);
    // Said after a time, not waited for without end: Cloistr's relay may be down
    // while the person's own answer.
    if (asksForProject(filterArray)) return new Set((await this.readFrom(relaySet, filterArray)).events);
    return this.ndk.fetchEvents(filterArray, undefined, relaySet);
  }

  /**
   * Read from the user's own relays, and say how many of them answered.
   *
   * fetchFromOwnRelays resolves empty both when relays answered with nothing
   * and when none answered at all. For a list we are about to replace, those
   * are opposite facts, so this counts end-of-results per relay
   * (NDKSubscription.eosesSeen). NDK can declare the query finished without
   * any relay sending end-of-results, which surfaces here as answeredBy 0.
   * Rejects if nothing settles within OWN_RELAY_READ_TIMEOUT_MS.
   */
  readFromOwnRelays(filters: NDKFilter | NDKFilter[]): Promise<{ events: NDKEvent[]; answeredBy: number }> {
    return this.readFrom(this.ownRelaySetFor(filters), filters);
  }

  /**
   * Ask Space's own default relay, for a user whose relay list leaves it out.
   * Empty, without asking, when it is on the list: they have its answer already.
   */
  async readFromHomeRelay(filters: NDKFilter | NDKFilter[]): Promise<NDKEvent[]> {
    const missing = defaultRelays.map((url) => NdkService.normalizeUrl(url)).filter((url) => !this.configuredRelays.has(url));
    if (missing.length === 0) return [];
    const { events, answeredBy } = await this.readFrom(this.getRelaySetFor(missing), filters);
    if (answeredBy === 0) throw new Error('No answer from the default relay.');
    return events;
  }

  /** What the relay that holds the projects has, without what others add. Throws when it does not say. */
  async readFromProjectRelay(filters: NDKFilter | NDKFilter[]): Promise<NDKEvent[]> {
    const { events, answeredBy } = await this.readFrom(this.getRelaySetFor([...this.projectRelays]), filters);
    if (answeredBy === 0) throw new Error('No answer from the relay that holds the projects.');
    return events;
  }

  /**
   * About a project only Cloistr's relay counts as having answered, and only if it
   * knew who asked: an older member list on another relay, taken for today's, would
   * be written back over it. What others have is still returned, to be shown.
   */
  private async readFrom(
    relaySet: NDKRelaySet | undefined,
    filters: NDKFilter | NDKFilter[],
  ): Promise<{ events: NDKEvent[]; answeredBy: number }> {
    const filterArray = Array.isArray(filters) ? filters : [filters];
    if (!relaySet || !asksForProject(filterArray)) return this.readOnce(relaySet, filterArray);

    const others = this.getRelaySetFor(relaySet.relayUrls.map((u) => NdkService.normalizeUrl(u)).filter((u) => !this.projectRelays.includes(u)));
    const ours = this.home.ask(() => this.readOnce(this.getRelaySetFor([...this.projectRelays]), filterArray, undefined, true));
    // Once ours has answered, the others only add to it: one that is gone must not
    // hold up every project for as long as anybody is waited for. Not if ours never had
    // the project: then all there is comes from them.
    const ofLists = filterArray.some((f) => f.kinds?.some((k) => k >= 39000 && k <= 39003));
    const enough = ours.then(
      ({ answer, asStranger }) => (answer.answeredBy > 0 && !asStranger && (answer.events.length > 0 || !ofLists) ? new Promise<void>((r) => setTimeout(r, OTHERS_WAIT_MS)) : new Promise<void>(() => {})),
      () => new Promise<void>(() => {}),
    );
    const [home, rest] = await Promise.allSettled([
      ours,
      others ? this.readOnce(others, filterArray, enough) : Promise.reject(new Error('There are no others.')),
    ]);
    if (home.status === 'rejected' && rest.status === 'rejected') throw home.reason;
    const events = new Map<string, NDKEvent>();
    const elsewhere = rest.status === 'fulfilled' ? rest.value : { events: [], answeredBy: 0 };
    const here = home.status === 'fulfilled' ? home.value.answer : { events: [], answeredBy: 0 };
    for (const e of [...elsewhere.events, ...here.events]) events.set(e.id, e);
    const counts = home.status === 'fulfilled' && !home.value.asStranger && here.answeredBy > 0;
    return { events: [...events.values()], answeredBy: counts ? here.answeredBy + elsewhere.answeredBy : 0 };
  }

  /**
   * @param enough Ends the reading with what has come until then.
   * @param theirsAlone NDK hands every event to every open question it fits, from
   *   whichever relay it came. Set where it matters who has it.
   */
  private readOnce(
    relaySet: NDKRelaySet | undefined,
    filterArray: NDKFilter[],
    enough?: Promise<void>,
    theirsAlone = false,
  ): Promise<{ events: NDKEvent[]; answeredBy: number }> {
    return new Promise((resolve, reject) => {
      const events = new Map<string, NDKEvent>();
      let settled = false;
      let sub: { stop(): void; eosesSeen?: Set<unknown> } | undefined;
      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        sub?.stop();
        reject(new Error('None of your relays answered.'));
      }, OWN_RELAY_READ_TIMEOUT_MS);
      void enough?.then(() => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        sub?.stop();
        resolve({ events: [...events.values()], answeredBy: sub?.eosesSeen?.size ?? 0 });
      });
      sub = this.ndk.subscribe(
        filterArray,
        { closeOnEose: true, groupable: false, ...(relaySet ? { relaySet } : {}), ...(theirsAlone ? { exclusiveRelay: true } : {}) },
        {
          onEvent: (event: NDKEvent) => {
            events.set(event.id, event);
          },
          onEose: (subscription: { eosesSeen: Set<unknown> }) => {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            resolve({ events: [...events.values()], answeredBy: subscription.eosesSeen.size });
          },
        } as never
      );
    });
  }

  /**
   * Ask each relay in `urls` separately, for a decision that is only safe when
   * EVERY one of them answered. See probeRelays.ts.
   */
  async probeRelays(urls: string[], filter: NDKFilter, timeoutMs?: number): Promise<RelayAnswer[]> {
    const subscribe = this.ndk.subscribe.bind(this.ndk) as unknown as ProbeSubscribe;
    const ofProject = asksForProject(filter);
    return Promise.all(
      urls.map(async (url): Promise<RelayAnswer> => {
        const probe = () => probeRelay(subscribe, url, filter as Record<string, unknown>, timeoutMs);
        if (!ofProject || !this.projectRelays.includes(NdkService.normalizeUrl(url))) return probe();
        // Its "nothing" may be "nothing for a stranger". Taken for an answer, a
        // private project would look half-made, and finishing it would replace its
        // member list with one that holds the owner alone.
        const { answer, asStranger } = await this.home.ask(probe);
        return asStranger ? { url, status: 'failed', reason: 'Not signed in there.' } : answer;
      }),
    );
  }

  /**
   * Where NDK would publish this event: the author's outbox relays, relays
   * for its tagged pubkeys and every connected relay (calculateRelaySetFromEvent),
   * plus the user's own configured relays. For a write that must check every
   * relay it reaches; pair with pinnedRelays.ts so the publish goes only there.
   */
  async publishRelayUrls(template: { kind: number; tags: string[][]; content: string; pubkey: string }): Promise<string[]> {
    const draft = new NDKEvent(this.ndk, { ...template, created_at: Math.floor(Date.now() / 1000) });
    const set = await calculateRelaySetFromEvent(this.ndk, draft);
    const urls = new Set(Array.from(this.configuredRelays));
    // A project's list goes only to Cloistr's relay now, and an older copy may be
    // on any of the others.
    if (belongsToProject(template)) for (const url of this.projectRelays) urls.add(url);
    for (const relay of set.relays) urls.add(NdkService.normalizeUrl(relay.url));
    return Array.from(urls);
  }

  /**
   * Read from each of the user's own relays separately, and say which did not
   * answer.
   *
   * readFromOwnRelays cannot say: NDK ends one query over several relays once
   * enough of them have finished, so a relay that was merely slower looks the
   * same as one that is down. For a list where a missed copy means lost keys,
   * the caller has to know that every relay was heard.
   */
  async readFromEveryOwnRelay(
    filters: NDKFilter | NDKFilter[]
  ): Promise<{ events: NDKEvent[]; unanswered: string[] }> {
    const filterArray = Array.isArray(filters) ? filters : [filters];
    const events = new Map<string, NDKEvent>();
    const unanswered: string[] = [];
    const ask = (url: string) =>
      new Promise<boolean>((resolve) => {
        let sub: { stop(): void } | undefined;
        let done = false;
        const finish = (answered: boolean) => {
          if (done) return;
          done = true;
          clearTimeout(timer);
          sub?.stop();
          resolve(answered);
        };
        const timer = setTimeout(() => finish(false), OWN_RELAY_READ_TIMEOUT_MS);
        sub = this.ndk.subscribe(
          filterArray,
          { closeOnEose: false, groupable: false, relaySet: NDKRelaySet.fromRelayUrls([url], this.ndk) },
          {
            onEvent: (event: NDKEvent) => {
              events.set(event.id, event);
            },
            // NDK can end a query no relay finished; that is not an answer.
            onEose: (s: { eosesSeen: Set<unknown> }) => finish(s.eosesSeen.size > 0),
          } as never
        );
        if (done) sub.stop();
      });
    const ofProject = asksForProject(filterArray);
    await Promise.all(
      this.ownUrlsFor(filterArray).map(async (url) => {
        if (!ofProject || !this.projectRelays.includes(url)) {
          if (!(await ask(url))) unanswered.push(url);
          return;
        }
        const { answer, asStranger } = await this.home.ask(() => ask(url));
        if (!answer || asStranger) unanswered.push(url);
      }),
    );
    return { events: [...events.values()], unanswered };
  }

  /**
   * Subscribe to events matching filters
   */
  subscribe(
    filters: NDKFilter | NDKFilter[],
    opts?: {
      closeOnEose?: boolean;
      groupable?: boolean;
      /**
       * Override NDK's relay routing for this subscription.
       *
       * Added to the OPTIONS OBJECT deliberately rather than as another
       * positional argument: this call already lost a third argument silently
       * once, and opts is forwarded wholesale to ndk.subscribe, which accepts
       * relaySet. No arity change, nothing to drop.
       */
      relaySet?: NDKRelaySet;
    },
    /**
     * Handlers registered AT SUBSCRIBE TIME. NDK auto-starts the subscription
     * inside this call, so anything attached with .on() afterwards can miss a
     * delivery that already happened -- which is only survivable for long-lived
     * streaming subscriptions. One-shot queries must pass handlers here; see
     * subscribeOnce.ts.
     */
    handlers?: {
      onEvent?: (event: NDKEvent) => void;
      onEose?: (sub?: { eosesSeen?: Set<unknown> }) => void;
    }
  ) {
    const filterArray = Array.isArray(filters) ? filters : [filters];
    const routed = asksForProject(filterArray)
      ? { ...opts, relaySet: this.getRelaySetFor([...new Set([...(opts?.relaySet?.relayUrls ?? []).map((u) => NdkService.normalizeUrl(u)), ...this.ownUrlsFor(filterArray)])]) }
      : opts;
    if (!handlers) return this.ndk.subscribe(filterArray, routed);
    const ofProject = asksForProject(filterArray);
    return ofProject || opts?.closeOnEose === false
      ? this.subscribeLasting(filterArray, routed, handlers, ofProject)
      : this.ndk.subscribe(filterArray, routed, handlers);
  }

  /** Questions that stay open. NDK does not ask them again after a connection was lost. */
  private readonly lasting = new Set<() => void>();
  private askAgain(): void {
    for (const ask of [...this.lasting]) ask();
  }

  /**
   * A question that stays open, asked again after every reconnect, so that it goes
   * on and what came meanwhile is not missed. Each event comes once, however often
   * it is asked for.
   *
   * About projects it is also asked again after every sign-in: the relay answers in
   * full only once it knows who asks. It is asked at once all the same, so that
   * what anybody may see shows without delay, but "that was everything" is passed
   * on only after the sign-in has settled: before, an empty answer says nothing.
   */
  private subscribeLasting(
    filters: NDKFilter[],
    opts: { closeOnEose?: boolean; groupable?: boolean; relaySet?: NDKRelaySet } | undefined,
    handlers: { onEvent?: (event: NDKEvent) => void; onEose?: (sub?: { eosesSeen?: Set<unknown> }) => void },
    ofProject: boolean,
  ): NDKSubscription {
    const seen = new Set<string>();
    let current: NDKSubscription | undefined;
    // Asked again on its own: joined to others, NDK sends a question with nothing in it.
    let asked = false;
    let settled = false;
    let told = false;
    let stopped = false;
    const again = () => {
      settled = true;
      ask();
    };
    const stop = () => {
      stopped = true;
      this.lasting.delete(again);
      current?.stop();
    };
    const ask = () => {
      const mine = settled;
      current?.stop();
      current = this.ndk.subscribe(filters, ofProject || asked ? { ...opts, groupable: false } : opts, {
        onEvent: (event: NDKEvent) => {
          if (stopped || seen.has(event.id)) return;
          seen.add(event.id);
          handlers.onEvent?.(event);
        },
        onEose: (sub?: { eosesSeen?: Set<unknown> }) => {
          if (stopped || !mine || told) return;
          told = true;
          if (opts?.closeOnEose) this.lasting.delete(again);
          handlers.onEose?.(sub);
        },
      });
      asked = true;
    };
    this.lasting.add(again);
    settled = !ofProject || !this.home.isPending();
    ask();
    if (!settled) {
      void this.home.settled().then(() => {
        if (stopped || settled) return;
        settled = true;
        ask();
      });
    }
    return { stop } as unknown as NDKSubscription;
  }

  /**
   * Publish an event to relays.
   *
   * NDKPublishError.message is always the generic "Not enough relays received
   * the event", even when the relay sent a specific reason like "restricted:
   * your pubkey is not on the whitelist". Every catch block in the app reads
   * `.message`, so the user never sees the real reason. Unwrap here so all
   * callers benefit without needing to know about NDKPublishError.
   *
   * Bounded by PUBLISH_TIMEOUT_MS. NDK limits each relay to 2.5s, but before
   * any relay is contacted it looks up the author's relay list (outbox), which
   * has no limit. Signing is not covered: callers sign before calling this,
   * and a person approving on a remote signer may need longer than 15s.
   *
   * What belongs to a project goes to Cloistr's relay only, whatever set the
   * caller names. See projectRelays.ts.
   */
  async publish(event: NDKEvent, relaySet?: NDKRelaySet): Promise<Set<NDKRelay>> {
    const ofProject = belongsToProject(event);
    const target = ofProject ? this.getRelaySetFor([...this.projectRelays]) : relaySet;
    // NDK takes an empty set for none, and would send it wherever it likes.
    if (ofProject && !target?.size) throw new Error('There is no relay for projects, so nothing was sent.');
    try {
      return await withPublishTimeout(event.publish(target));
    } catch (err) {
      if (err instanceof NDKPublishError && err.errors.size > 0) {
        // Collect the relay-specific reasons. Each entry in .errors is a
        // Map<NDKRelay, Error>. Dedupe identical messages (common when every
        // relay rejects for the same policy reason).
        const reasons = new Set<string>();
        for (const [, relayErr] of err.errors) {
          const msg = relayErr?.message ?? String(relayErr);
          if (msg) reasons.add(msg);
        }

        if (reasons.size > 0) {
          const unwrapped = new Error([...reasons].join('; '));
          unwrapped.cause = err;
          throw unwrapped;
        }
      }
      throw err;
    }
  }

  /**
   * Create a new NDK event
   */
  createEvent(): NDKEvent {
    return new NDKEvent(this.ndk);
  }

  /**
   * Create an NDKUser from pubkey
   */
  getUser(pubkey: string): NDKUser {
    return new NDKUser({ pubkey });
  }
}

// Export NDK types for convenience
export { NDKEvent, NDKRelaySet, NDKUser, type NDKFilter };
