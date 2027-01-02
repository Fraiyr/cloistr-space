/**
 * Serves the built page (dist/) as its image does: every unknown path is the app,
 * and /config.js holds the addresses. They belong to nobody: the tests answer for them.
 */
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join, normalize } from 'node:path';

const PORT = 5173;
const ROOT = join(process.cwd(), 'dist');
const DOMAIN = 'cloistr.test';
const at = (name) => `https://${name}.${DOMAIN}`;
const CONFIG = {
  relayUrl: `wss://relay.${DOMAIN}`,
  blossomUrl: at('files'),
  discoveryUrl: at('discover'),
  signerUrl: at('signer'),
  environment: 'staging',
  baseDomain: DOMAIN,
  services: { files: at('stash'), tasks: at('tasks'), docs: at('docs'), 'docs-api': at('docs-api') },
};
const TYPES = { '.html': 'text/html', '.js': 'application/javascript', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.woff2': 'font/woff2' };

createServer(async (req, res) => {
  const path = normalize(decodeURIComponent(new URL(req.url, 'http://localhost').pathname));
  const send = (type, body) => res.writeHead(200, { 'Content-Type': type }).end(body);
  if (path === '/config.js') return send(TYPES['.js'], `window.__CLOISTR_CONFIG__=${JSON.stringify(CONFIG)};`);
  const file = extname(path) ? await readFile(join(ROOT, path)).catch(() => null) : null;
  if (file) return send(TYPES[extname(path)] ?? 'application/octet-stream', file);
  if (extname(path)) return res.writeHead(404).end();
  return send(TYPES['.html'], await readFile(join(ROOT, 'index.html')));
}).listen(PORT, () => console.log(`dist/ on http://localhost:${PORT}`));
