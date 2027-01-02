import { expect, test as base } from '@playwright/test';
import { LoginPage } from '../pages/LoginPage';
import { ActivityDashboard } from '../pages/ActivityDashboard';
import { ProjectsView } from '../pages/ProjectsView';
import { SocialFeed } from '../pages/SocialFeed';
import { AuthHelper } from './auth';

// Extend basic test by providing page object model fixtures
export const test = base.extend<{
  loginPage: LoginPage;
  activityDashboard: ActivityDashboard;
  projectsView: ProjectsView;
  socialFeed: SocialFeed;
  authHelper: AuthHelper;
}>({
  // Nothing outside this machine is asked anything. Relays have nothing and keep
  // nothing, the signer knows nobody, everything else is not found.
  page: async ({ page, context }, use) => {
    const outside = (url: URL) => url.hostname !== 'localhost';
    await context.routeWebSocket(outside, (ws) =>
      ws.onMessage((raw) => {
        const [type, what] = JSON.parse(String(raw));
        if (type === 'REQ') ws.send(JSON.stringify(['EOSE', what]));
        if (type === 'EVENT') ws.send(JSON.stringify(['OK', what.id, true, '']));
      })
    );
    await context.route(outside, (route) => {
      const session = new URL(route.request().url()).pathname.endsWith('/session');
      return route.fulfill({
        status: session ? 200 : 404,
        contentType: 'application/json',
        headers: {
          'access-control-allow-origin': 'http://localhost:5173',
          'access-control-allow-credentials': 'true',
          'access-control-allow-headers': 'authorization, content-type',
          'access-control-allow-methods': 'GET, POST, PUT, DELETE, OPTIONS',
        },
        body: JSON.stringify(session ? { authenticated: false } : {}),
      });
    });
    // Answered by the stand-ins, a request has no server address and a relay no socket.
    const reached: Promise<string | null>[] = [];
    page.on('response', (response) => {
      const url = new URL(response.url());
      if (!/^https?:$/.test(url.protocol) || !outside(url)) return;
      reached.push(response.serverAddr().then((from) => from && url.hostname, () => null));
    });
    page.on('websocket', (ws) => {
      if (outside(new URL(ws.url()))) reached.push(Promise.resolve(new URL(ws.url()).hostname));
    });
    await use(page);
    expect((await Promise.all(reached)).filter(Boolean), 'servers outside this machine that were reached').toEqual([]);
  },

  loginPage: async ({ page }, use) => {
    await use(new LoginPage(page));
  },

  activityDashboard: async ({ page }, use) => {
    await use(new ActivityDashboard(page));
  },

  projectsView: async ({ page }, use) => {
    await use(new ProjectsView(page));
  },

  socialFeed: async ({ page }, use) => {
    await use(new SocialFeed(page));
  },

  authHelper: async ({ page }, use) => {
    await use(new AuthHelper(page));
  },
});

export { expect } from '@playwright/test';