/**
 * @fileoverview Keeps the relay connections of an open page alive.
 *
 * Space has no idle sign-out. It had one, after 30 minutes, and it protected
 * nobody: opening Space again signed the person straight back in from their
 * session at the signer, and only what they had been writing was lost. On a
 * shared computer, sign out. (Measured 2026-12-31.)
 */

import { useEffect } from 'react';
import { useNdk } from '@/services/nostr';

/**
 * Relay reconnection when the tab becomes visible again.
 *
 * Must be rendered inside NdkProvider.
 *
 * When a mobile browser comes back from the background every open tab wakes at
 * the same moment, and sockets that were idle during the suspension are often
 * dead. Without an explicit reconnect the relay pool appears connected (the
 * status has not been updated yet) but drops all messages silently.
 *
 * Calling reconnect() on visibilitychange forces the NDK pool to re-establish
 * its sockets. It is safe to call unconditionally: NdkProvider's reconnect
 * calls service.disconnect() then service.connect(), and NdkService.connect()
 * is idempotent. The extra connect attempt on a healthy connection costs one
 * relay round-trip and nothing else.
 */
export function SessionManager() {
  const { reconnect } = useNdk();

  useEffect(() => {
    const handleVisibilityChange = () => {
      if (document.visibilityState === 'visible') {
        reconnect().catch((err) => {
          console.warn('[SessionManager] Relay reconnect on visibilitychange failed:', err);
        });
      }
    };

    document.addEventListener('visibilitychange', handleVisibilityChange);
    return () => document.removeEventListener('visibilitychange', handleVisibilityChange);
  }, [reconnect]);

  return null;
}
