import { createContext, useContext, useEffect, useState, useCallback, useRef, type ReactNode } from 'react';
import {
  connectNip07,
  isNip07Supported,
  useNostrAuth,
  type SignerInterface,
} from '@cloistr/auth';
import {
  getSharedSession,
  saveSharedSession,
  clearSharedSession,
  withSignerRetry,
  classifySignerError,
  useIdentityChange,
  beginRestore,
  checkSharedSave,
  onSignedOutElsewhere,
  watchForSignOut,
  type RestoreToken,
  type SharedSession,
} from '@cloistr/ui';
import { useSharedSessionMaybe } from '@cloistr/ui/components';
import { useAuthStore } from '@/stores/authStore';
import { config } from '@/config/environment';
import { resetMirrorCache } from '@/services/cloistr/useMirrorSign';
import { useContactsStore } from '@/stores/contactsStore';
import { clearAll as clearCache } from '@/services/cache';
import { clearTaskCardsCache } from '@/services/activity/useTaskCards';
import { clearStoredSession } from '@/services/activity/fileSources';
import { clearTriedWraps } from '@/services/threads/triedWraps';

interface AuthContextValue {
  pubkey: string | null;
  isAuthenticated: boolean;
  isLoading: boolean;
  error: string | null;
  signer: SignerInterface | null;
  nip07Available: boolean;
  logout: () => Promise<void>;
  signEvent: (event: object) => Promise<object>;
  /**
   * Non-null when a signing or signer-connection attempt failed.
   * The session is still valid; this is a connectivity problem, not an auth
   * problem. See SignerErrorOverlay, which renders SignerRecovery on this state.
   */
  signerError: unknown | null;
  /** Clear the error after the user has acknowledged or retried. */
  clearSignerError: () => void;
  /**
   * Clear the error so the person can try again, and ask an extension that did
   * not answer once more. The shared provider reconnects every other signer.
   */
  retrySignerConnection: () => Promise<void>;
}

const AuthContext = createContext<AuthContextValue | null>(null);

/**
 * Where older versions of Space kept a login of their own. Never read: it knew
 * nothing of a sign-out in another Cloistr app, so opening Space brought the
 * person back in, here and, through the shared session, everywhere. Deleted on
 * opening; the shared session is the only word on who is signed in.
 */
const OLD_LOGIN_KEY = 'cloistr-space-session';

/**
 * Drop what such a login left behind. A bunker address holds the secret that
 * lets anyone with it ask to connect, so it must not outlive its session.
 */
function forgetOldLogin(restore: RestoreToken): void {
  localStorage.removeItem(OLD_LOGIN_KEY);
  // Never read; older versions kept the bunker address in it.
  if (useAuthStore.getState().signerUrl?.startsWith('bunker:')) useAuthStore.setState({ signerUrl: null });
  const session = getSharedSession();
  // Both remove the shared bunker cookie, whose name only the library knows.
  if (!session) clearSharedSession();
  else if (session.method === 'nip07') saveSharedSession(session, { restore });
}

/** The shared session is no longer the one a restore set out to bring back. */
const OVERTAKEN = ['signed-out', 'given-up', 'moved', 'gone'];

/** Only reloading asks the extension again, so the message says to. */
const EXTENSION_CHANGED =
  'Your extension is now using another account. Switch it back and reload this page, or sign in again.';

/** How long a connected shared session may take to reach Space's store. */
export const MIRROR_WAIT_MS = 5000;

export function AuthProvider({ children }: { children: ReactNode }) {
  // Select specific state values to avoid re-render on every state change
  const pubkey = useAuthStore((state) => state.pubkey);
  const isAuthenticated = useAuthStore((state) => state.isAuthenticated);
  const isLoading = useAuthStore((state) => state.isLoading);

  // Get stable action references (these don't change between renders).
  // Select each action directly rather than snapshotting useAuthStore.getState()
  // into a ref: zustand action identities are stable for the store's lifetime,
  // so a plain selector already gives referential stability without reading a
  // React ref during render (react-hooks/refs flagged the ref.current reads
  // below, since they fed straight into effect/callback dependency arrays).
  const storeLogin = useAuthStore((state) => state.login);
  const storeLogout = useAuthStore((state) => state.logout);
  const setLoading = useAuthStore((state) => state.setLoading);

  const [signer, setSigner] = useState<SignerInterface | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [nip07Available, setNip07Available] = useState(false);
  /** When the extension login this page restored itself began, if it has one. */
  const [extensionSince, setExtensionSince] = useState<number | null>(null);
  /**
   * Signer connectivity error — distinct from session validity.
   *
   * Session = who you are (backend JWT + shared SSO). Only a genuine expiry
   * means "sign in again". Signer reachability = can we reach your bunker over
   * relays RIGHT NOW. Transient. Retry.
   *
   * This state is set on retryable and needs-user signing failures. It is
   * never set by a genuine session expiry. Setting it must NEVER also clear
   * the session (shared cookies or authStore).
   */
  const [signerError, setSignerError] = useState<unknown | null>(null);

  // SSO bridge: SharedAuthProvider (@cloistr/ui) restores the cross-subdomain
  // signer session into @cloistr/auth's context, but space gates on its OWN
  // local store — which the SSO path never populated, so a user logged in on
  // another *.cloistr.xyz app still hit space's /login wall (the "SSO doesn't
  // maintain across pages" bug). Mirror the shared session (pubkey + method +
  // the live signer) into the local store so AuthGuard passes and writes work.
  // Safe against the mount race because @cloistr/ui 0.12.5's isResolving gate
  // holds children unmounted until the SSO restore settles, so `shared` is
  // already resolved by the time this provider mounts.
  const shared = useNostrAuth();
  useEffect(() => {
    const { isConnected, pubkey: sharedPubkey, method } = shared.authState;
    if (isConnected && sharedPubkey && !isAuthenticated) {
      // Deferred a tick rather than called synchronously here: storeLogin
      // writes through to authStore's persisted (localStorage) state, not
      // just local React state, so this is really "update an external
      // system" (category 3 in the set-state-in-effect guidance) rather than
      // the derived-render-state case the rule mainly targets. The condition
      // is self-limiting regardless -- storeLogin flips isAuthenticated,
      // which is this same effect's own dependency, so it re-runs once more
      // and then no-ops.
      queueMicrotask(() => {
        setSigner(shared.signer);
        storeLogin(sharedPubkey, method ?? 'nip46', config.signerUrl);
      });
    }
  }, [shared.authState, shared.signer, isAuthenticated, storeLogin]);

  // Key-switcher: when the user switches identities in the Header's account
  // menu, @cloistr/auth 0.2.0 updates authState.activePubkey and re-points
  // `signer` to the new key's signer. Space has its own local authStore and
  // contactsStore that don't observe the shared session, so we bridge the
  // change here. On every activePubkey change after the initial mount we:
  //   1. Update the local authStore so all pubkey-scoped hooks (useGroups,
  //      useFeed, useContactsSync) re-scope to the new identity.
  //   2. Replace the local signer state so NdkProvider picks up the new signer.
  //   3. Reset contactsStore for the new key: contacts, CRDT entries and
  //      pending changes, and mark it unread. Clearing only the contacts map
  //      left the CRDT holding the previous key's follows, which the new key's
  //      next sync then published -- under the new key, linking the two.
  const prevActivePubkeyRef = useRef<string | null>(null);
  const resetContacts = useContactsStore((s) => s.resetFor);
  // Every identity change -- sign-in, key switch, SSO restore, cross-tab --
  // starts an empty, unread contact list owned by the new key. The switch
  // bridge below handles key switches it can see; this also covers Header
  // sign-in and restores that never pass through it. Contacts are
  // per-identity, and another key's entries must never reach this one.
  useIdentityChange(
    useCallback(
      (event: { pubkey: string }) => {
        if (useContactsStore.getState().owner === event.pubkey) return;
        resetContacts(event.pubkey);
        resetMirrorCache();
      },
      [resetContacts]
    )
  );
  useEffect(() => {
    const { activePubkey, isConnected, method, isSwitching } = shared.authState;

    // Skip: not yet connected, or switch still in flight
    if (!isConnected || isSwitching || !activePubkey) return;

    // Skip initial population (handled by the SSO bridge above)
    if (prevActivePubkeyRef.current === null) {
      prevActivePubkeyRef.current = activePubkey;
      return;
    }

    // Skip if the key hasn't actually changed
    if (prevActivePubkeyRef.current === activePubkey) return;

    prevActivePubkeyRef.current = activePubkey;

    // 1. Update signer for the new key
    setSigner(shared.signer);

    // 2. Re-scope local authStore — useGroups/useFeed/useContactsSync all
    //    read pubkey from here and will re-subscribe when it changes.
    storeLogin(activePubkey, method ?? 'nip46', config.signerUrl);

    // 3. Start an empty, unread contact list owned by the new key, unless
    //    useIdentityChange already did -- resetting again would mark a list
    //    the new key's sync has just read as unread.
    if (useContactsStore.getState().owner !== activePubkey) {
      resetContacts(activePubkey);
      resetMirrorCache();
    }
  }, [shared.authState, shared.signer, storeLogin, resetContacts]);

  // Check for NIP-07 extension on mount
  useEffect(() => {
    const checkExtension = () => {
      setNip07Available(isNip07Supported());
    };

    // Check immediately and after a short delay (extensions may load late)
    checkExtension();
    const timeout = setTimeout(checkExtension, 500);
    return () => clearTimeout(timeout);
  }, []);

  const { disconnect: disconnectShared, signer: sharedSigner } = shared;
  /**
   * Forget who was signed in, in this page only. The shared session is not
   * touched: after a sign-in elsewhere it is the next person's.
   */
  const forgetHere = useCallback(() => {
    storeLogout();
    // Kept by person, so nobody else is shown them; but signed out means gone.
    clearTaskCardsCache();
    clearStoredSession();
    setSigner(null);
    setExtensionSince(null);
    setError(null);
    setSignerError(null);
    // Clear IndexedDB cache so the next user does not inherit this one's feed.
    void clearCache();
    clearTriedWraps();
    // And the in-memory contact list, CRDT and pending changes with it, so
    // the next key to sign in in this tab starts from nothing.
    useContactsStore.getState().resetFor(null);
    resetMirrorCache();

    // A signer Space connected itself is not the shared session's to close.
    if (signer?.disconnect && signer !== sharedSigner) {
      Promise.resolve(signer.disconnect()).catch((err) => console.warn('Error during signer disconnect:', err));
    }
  }, [signer, sharedSigner, storeLogout]);

  /**
   * Ask the extension again for the session the shared cookies name. Only for
   * an extension: the shared provider restores every signer reached over a
   * relay, and the bridge above brings that here.
   */
  const restoreExtension = useCallback(
    async (began: SharedSession, restore: RestoreToken = beginRestore()) => {
      // Nobody has signed out since, or in as someone else, in any Cloistr app.
      const notSignedOut = watchForSignOut();
      const stillSignedIn = () => notSignedOut() && getSharedSession()?.pubkey === began.pubkey;
      let late: SignerInterface | undefined;
      try {
        late = await connectNip07();
        const extensionPubkey = (await late.getPublicKey()).toLowerCase();
        if (stillSignedIn() && extensionPubkey !== began.pubkey.toLowerCase()) {
          // The person chose another account in their extension. Taking it up here
          // would sign them in as it in every Cloistr app, without being asked.
          // The shared session stays as it is: the other apps still have it.
          void Promise.resolve(late.disconnect?.()).catch(() => {});
          forgetHere();
          setError(EXTENSION_CHANGED);
          return;
        }
        const session: SharedSession = { method: 'nip07', pubkey: extensionPubkey };
        if (stillSignedIn() && !OVERTAKEN.includes(checkSharedSave(session, { restore }))) {
          saveSharedSession(session, { restore });
          setSigner(late);
          storeLogin(extensionPubkey, 'nip07');
          setExtensionSince(restore.at);
          return;
        }
      } catch (err) {
        if (stillSignedIn()) {
          console.error('[Auth] The extension did not answer:', err);
          // Still signed in; it could not be reached. Keep the person where
          // they were, with a way to try again, rather than at the sign-in page.
          if (classifySignerError(err) !== 'terminal' && useAuthStore.getState().pubkey === began.pubkey) {
            storeLogin(began.pubkey, 'nip07');
            setExtensionSince(restore.at);
            setSignerError(err);
          }
          return;
        }
      }
      // Signed out meanwhile. Whoever has signed in since is left alone.
      if (late?.disconnect) void Promise.resolve(late.disconnect()).catch(() => {});
      if (!useAuthStore.getState().isAuthenticated) storeLogout();
    },
    [storeLogin, storeLogout, forgetHere],
  );

  // Restore an extension session on mount.
  useEffect(() => {
    const restoreSession = async () => {
      try {
        const restore = beginRestore();
        forgetOldLogin(restore);
        const session = getSharedSession();
        if (session?.method === 'nip07' && isNip07Supported()) await restoreExtension(session, restore);
        else if (session) {
          // Seen only if the shared provider cannot restore it either. The shared
          // session stays: a signer that is locked or slow comes back.
          setError('We could not restore your previous session. Please sign in again.');
        }
      } finally {
        // However this ends, the UI must leave the loading state. A missed call
        // renders an eternal spinner, which looks like a slow network, which is
        // why the operator once waited instead of reloading.
        setLoading(false);
      }
    };

    restoreSession();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []); // Run only on mount - actions are stable refs

  /**
   * Signed out means now. Nothing here waits for the network: the next person
   * at this screen must not see this one's projects while a signer is slow.
   */
  const logoutHandler = useCallback(async () => {
    localStorage.removeItem(OLD_LOGIN_KEY);
    // The shared session too, in memory as well as the cookie: the SSO bridge
    // above signs Space back in while it still says connected. It clears its
    // state first and tells its own signers in the background.
    clearSharedSession();
    void disconnectShared().catch((err) => console.warn('Error during shared sign-out:', err));
    forgetHere();
  }, [disconnectShared, forgetHere]);

  // Signed out, or someone else signed in, in another Cloistr app or tab while
  // this page is open. The shared provider notices and drops its connection;
  // Space keeps its own login and has to follow.
  const { isConnected: sharedConnected, isSwitching } = shared.authState;
  const wasSharedRef = useRef(false);
  useEffect(() => {
    const was = wasSharedRef.current;
    if (!isSwitching) wasSharedRef.current = sharedConnected;
    if (was && !sharedConnected && !isSwitching && useAuthStore.getState().isAuthenticated) queueMicrotask(forgetHere);
  }, [sharedConnected, isSwitching, forgetHere]);

  // An extension login restored above is Space's alone: the shared provider
  // does not know it, so nobody else looks.
  useEffect(() => {
    if (!isAuthenticated || sharedConnected || extensionSince === null) return;
    return onSignedOutElsewhere(() => {
      const now = getSharedSession()?.pubkey;
      if (!now || now === useAuthStore.getState().pubkey) return extensionSince;
      queueMicrotask(forgetHere);
      return null;
    }, forgetHere);
  }, [isAuthenticated, sharedConnected, extensionSince, forgetHere]);

  const retrySignerConnection = useCallback(async () => {
    setSignerError(null);
    const session = getSharedSession();
    if (session?.method === 'nip07') await restoreExtension(session);
  }, [restoreExtension]);

  const clearSignerError = useCallback(() => {
    setSignerError(null);
  }, []);

  const signEvent = useCallback(async (event: object): Promise<object> => {
    if (!signer) {
      throw new Error('Not authenticated');
    }
    // Type boundary between app and collab-common signer interface
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const signerFn = signer as any;
    try {
      return (await withSignerRetry(() => signerFn.signEvent(event))) as object;
    } catch (err) {
      // withSignerRetry rethrows after exhausting retries (for retryable
      // errors) or immediately (for terminal/needs-user). Record the error so
      // SignerErrorOverlay can surface it. Session state is untouched.
      setSignerError(err);
      throw err;
    }
  }, [signer]);

  // A shared restore still in flight is LOADING, not signed out. Every sign-in
  // goes through the shared LoginModal, so a reload depends on the shared
  // provider reconnecting the signer, and that provider lets the app render
  // before it finishes (its gate lifts once a backend token exists). Without
  // this, the restore above finds only the cookie, reports signed out, and
  // AuthGuard redirects a deep link to /login (#325 bug 2).
  //
  // isConnecting counts only with a shared session: a first sign-in also runs
  // under isConnecting, and the overlay must not cover the modal then.
  // isConnected-but-not-mirrored covers the bridge's queued storeLogin.
  //
  // The mirror wait is bounded: if storeLogin never lands, the user reaches the
  // login page after MIRROR_WAIT_MS rather than an endless spinner. The other
  // two waits are bounded by the shared provider (its safety cap and connect
  // timeouts).
  const sharedSession = useSharedSessionMaybe();
  const awaitingMirror = !isAuthenticated && shared.authState.isConnected && !!shared.authState.pubkey;
  const [mirrorTimedOut, setMirrorTimedOut] = useState(false);
  useEffect(() => {
    if (!awaitingMirror) {
      const reset = setTimeout(() => setMirrorTimedOut(false), 0);
      return () => clearTimeout(reset);
    }
    const timer = setTimeout(() => {
      console.warn('[Auth] Shared session connected but never reached Space; showing sign-in.');
      setMirrorTimedOut(true);
    }, MIRROR_WAIT_MS);
    return () => clearTimeout(timer);
  }, [awaitingMirror]);
  const sharedRestorePending =
    !isAuthenticated &&
    (!!sharedSession?.isResolving ||
      (shared.authState.isConnecting && !!sharedSession?.hasSharedSession) ||
      (awaitingMirror && !mirrorTimedOut));

  return (
    <AuthContext.Provider
      value={{
        pubkey,
        isAuthenticated,
        isLoading: isLoading || sharedRestorePending,
        error,
        signer,
        nip07Available,
        logout: logoutHandler,
        signEvent,
        signerError,
        clearSignerError,
        retrySignerConnection,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth() {
  const context = useContext(AuthContext);
  if (!context) {
    throw new Error('useAuth must be used within AuthProvider');
  }
  return context;
}
