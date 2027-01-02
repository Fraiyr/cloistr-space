import { expect } from '@playwright/test';
import { test } from './helpers/fixtures';

test.describe('Authentication', () => {
  test('redirects to login when not authenticated', async ({ page, authHelper, loginPage }) => {
    await authHelper.mockUnauthenticatedState();

    // Try to access protected route
    await page.goto('/activity');

    // Should redirect to login
    await authHelper.expectUnauthenticated();
    await loginPage.expectLoginPage();
  });

  // The login page is a "Sign in with Cloistr" button over @cloistr/ui's
  // shared sign-in dialog. (These three tests used to look for a private-key
  // field, a key generator and an extension button, which the shared sign-in
  // replaced; they had never run in a pipeline, so nobody saw them break.)
  test('login page displays correctly', async ({ authHelper, loginPage }) => {
    await authHelper.mockUnauthenticatedState();

    await loginPage.goto();

    await loginPage.expectLoginPage();
    await expect(loginPage.signInButton).toBeVisible();
    await expect(loginPage.signInButton).toBeEnabled();
  });

  test('sign-in button opens the shared sign-in dialog', async ({ page, authHelper, loginPage }) => {
    await authHelper.mockUnauthenticatedState();

    await loginPage.goto();
    await loginPage.signInButton.click();

    await expect(page.getByRole('heading', { name: 'Sign in or create an account' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Create an account' })).toBeVisible();
    await expect(page.getByText('Other ways to sign in')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Close' })).toBeVisible();
  });

  test('extension login option works when available', async ({ page, authHelper, loginPage }) => {
    await authHelper.mockUnauthenticatedState();

    await loginPage.goto();

    // Check if extension login exists
    const hasExtensionButton = await loginPage.extensionLoginButton.count() > 0;

    if (hasExtensionButton) {
      await expect(loginPage.extensionLoginButton).toBeVisible();
      await expect(loginPage.extensionLoginButton).toBeEnabled();

      // Mock window.nostr availability
      await page.addInitScript(() => {
        window.nostr = {
          async getPublicKey() {
            throw new Error('Not allowed');
          },
          async signEvent() {
            throw new Error('Not allowed');
          }
        };
      });

      // Extension button should be clickable
      await loginPage.extensionLoginButton.click();

      // May show loading state or immediate success
      await page.waitForTimeout(100);
    }
  });

  test('new visitors are sent to the signer for an identity', async ({ authHelper, loginPage }) => {
    await authHelper.mockUnauthenticatedState();

    await loginPage.goto();

    await expect(loginPage.newIdentityLink).toBeVisible();
    await expect(loginPage.newIdentityLink).toHaveAttribute('href', /^https:\/\/signer\./);
  });

  test('prevents access to protected routes without auth', async ({ page, authHelper }) => {
    await authHelper.mockUnauthenticatedState();

    const protectedRoutes = ['/activity', '/projects', '/social'];

    for (const route of protectedRoutes) {
      await page.goto(route);

      // Should redirect to login for each protected route
      await expect(page).toHaveURL(/.*\/login/);
    }
  });

  test('authenticated state allows access to protected routes', async ({ page, authHelper, activityDashboard }) => {
    await authHelper.mockAuthenticatedState();

    const protectedRoutes = [
      { path: '/activity', urlPattern: /.*\/activity$/ },
      { path: '/projects', urlPattern: /.*\/projects$/ },
      { path: '/social', urlPattern: /.*\/social$/ }
    ];

    for (const route of protectedRoutes) {
      await page.goto(route.path);

      // Should be able to access protected routes
      await expect(page).toHaveURL(route.urlPattern);
      await expect(activityDashboard.mainContent).toBeVisible();
    }
  });

  test('handles authentication state persistence', async ({ page, authHelper, activityDashboard }) => {
    // Set authenticated state
    await authHelper.mockAuthenticatedState();

    await page.goto('/activity');
    await authHelper.expectAuthenticated();

    // Reload the page
    await page.reload();

    // Should remain authenticated
    await authHelper.expectAuthenticated();
    await expect(activityDashboard.mainContent).toBeVisible();
  });

  test('handles authentication errors gracefully', async ({ page, authHelper, loginPage }) => {
    await authHelper.mockUnauthenticatedState();

    await loginPage.goto();

    // Mock authentication failure
    await page.addInitScript(() => {
      // Override any auth methods to fail
      window.nostr = {
        async getPublicKey() {
          throw new Error('Extension not available');
        },
        async signEvent() {
          throw new Error('Signing failed');
        }
      };
    });

    // Try extension login if available
    if (await loginPage.extensionLoginButton.count() > 0) {
      await loginPage.extensionLoginButton.click();

      // Should handle error gracefully - either show error message or stay on login
      await expect(page).toHaveURL(/.*\/login/);
    }
  });

  test('logout functionality works when available', async ({ page, authHelper, activityDashboard }) => {
    await authHelper.mockAuthenticatedState();

    await page.goto('/activity');
    await authHelper.expectAuthenticated();

    // Look for logout button (might be in header, sidebar, or dropdown)
    const logoutButton = page.getByRole('button', { name: /logout|sign out/i });

    if (await logoutButton.count() > 0) {
      await logoutButton.click();

      // Should redirect to login after logout
      await authHelper.expectUnauthenticated();
    }
  });

  test('a page has one main area, and the skip link moves the keyboard to its content', async ({ page, authHelper }) => {
    await authHelper.mockAuthenticatedState();
    for (const path of ['/activity', '/projects', '/social', '/threads', '/profile']) {
      await page.goto(path);
      await expect(page.locator('#main-content')).toBeVisible();
      await expect(page.getByRole('main')).toHaveCount(1);
    }
    await page.getByRole('link', { name: 'Skip to main content' }).focus();
    await page.keyboard.press('Enter');
    await expect(page.locator('#main-content')).toBeFocused();
  });
});
