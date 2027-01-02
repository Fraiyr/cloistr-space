import { Page, expect } from '@playwright/test';
import { finalizeEvent, generateSecretKey, getPublicKey, type EventTemplate } from 'nostr-tools';

// A throwaway key. Space checks what an extension signs, so the stand-in signs for real.
const KEY = generateSecretKey();

export class AuthHelper {
  readonly page: Page;

  static readonly MOCK_PUBKEY = getPublicKey(KEY);

  private canSign = false;

  constructor(page: Page) {
    this.page = page;
  }

  /**
   * Mock authentication state to bypass login for testing
   * This sets up localStorage and window.nostr to simulate authenticated state
   */
  async mockAuthenticatedState() {
    const mockPubkey = AuthHelper.MOCK_PUBKEY;

    if (!this.canSign) {
      this.canSign = true;
      await this.page.exposeFunction('__signForTest', (event: EventTemplate) => finalizeEvent(event, KEY));
      // What it signs is valid, so no real relay may get it: one that has nothing and keeps nothing.
      await this.page.routeWebSocket((url) => url.hostname !== 'localhost', (ws) =>
        ws.onMessage((raw) => {
          const [type, what] = JSON.parse(String(raw));
          if (type === 'REQ') ws.send(JSON.stringify(['EOSE', what]));
          if (type === 'EVENT') ws.send(JSON.stringify(['OK', what.id, true, '']));
        })
      );
    }
    await this.page.addInitScript((pubkey) => {
      // Mock window.nostr FIRST (before app loads)
      // This is what connectNip07() from collab-common checks
      (window as any).nostr = {
        getPublicKey: async () => pubkey,
        signEvent: (event: any) => (window as any).__signForTest(event),
        nip04: {
          encrypt: async (_pubkey: string, _plaintext: string) => 'mock-encrypted',
          decrypt: async (_pubkey: string, _ciphertext: string) => 'mock-decrypted',
        },
        getRelays: async () => ({}),
      };

      // The shared session is the only thing Space restores from.
      document.cookie = 'cloistr_auth_method=nip07; path=/';
      document.cookie = `cloistr_auth_pubkey=${pubkey}; path=/`;

      // Pre-populate Zustand auth store state (cloistr-space-auth)
      const zustandState = {
        state: {
          isAuthenticated: true,
          pubkey: pubkey,
          isLoading: false,
          signerType: 'nip07',
          bunkerUrl: null,
          profile: null,
        },
        version: 0
      };
      localStorage.setItem('cloistr-space-auth', JSON.stringify(zustandState));
    }, mockPubkey);
  }

  /**
   * Mock unauthenticated state
   */
  async mockUnauthenticatedState() {
    await this.page.addInitScript(() => {
      localStorage.removeItem('cloistr-space-auth');
      document.cookie = 'cloistr_auth_method=; path=/; max-age=0';
      document.cookie = 'cloistr_auth_pubkey=; path=/; max-age=0';
      localStorage.removeItem('cloistr-space-client-id');
      delete window.nostr;
    });
  }

  /**
   * Mock network conditions (offline/slow connection)
   */
  async mockNetworkConditions(condition: 'offline' | 'slow' | 'normal' = 'normal') {
    if (condition === 'offline') {
      await this.page.context().setOffline(true);
    } else if (condition === 'slow') {
      await this.page.route('**/*', (route) => {
        // Delay responses by 2-5 seconds to simulate slow connection
        setTimeout(() => route.continue(), Math.random() * 3000 + 2000);
      });
    } else {
      await this.page.context().setOffline(false);
    }
  }

  /**
   * Mock relay connection states
   */
  async mockRelayStates(states: Record<string, 'connected' | 'disconnected' | 'connecting'>) {
    await this.page.addInitScript((relayStates) => {
      window.__mockRelayStates = relayStates;
    }, states);
  }

  /**
   * Verify user is authenticated and redirected properly
   */
  async expectAuthenticated() {
    await expect(this.page).not.toHaveURL(/.*\/login/);

    // Should be on main app routes
    await expect(this.page).toHaveURL(/\/(activity|projects|social)/);
  }

  /**
   * Verify user needs to authenticate
   */
  async expectUnauthenticated() {
    await expect(this.page).toHaveURL(/.*\/login/);
  }
}