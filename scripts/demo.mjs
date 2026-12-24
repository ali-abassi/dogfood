// `npm run demo`: opens the bundled Tidepool project from a git-ignored copy, so trying things never changes the
// checkout, and serves its site locally, so page checks read Tidepool. Delete data/demo to start over.
import { once } from 'node:events';
import { cpSync, existsSync, readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const defaultSitePort = 4380;
const sitePort = Number(process.env.DOGFOOD_DEMO_SITE_PORT || defaultSitePort);
// The site listener owns this copy for its lifetime. Another port cannot redirect it.
const data = join(root, 'data', 'demo', sitePort === defaultSitePort ? '' : `site-${sitePort}`);
const siteFiles = new Map([
  ['/', 'index.html'], ['/style.css', 'style.css'],
  ...['classes', 'book', 'account'].flatMap(name => [[`/${name}`, `${name}.html`], [`/${name}.html`, `${name}.html`]]),
]);

if (!Number.isInteger(sitePort) || sitePort < 1 || sitePort > 65535) {
  console.error('DOGFOOD_DEMO_SITE_PORT must be a number from 1 to 65535.');
  process.exit(1);
}

const site = createServer((request, response) => {
  const file = siteFiles.get(new URL(request.url, 'http://localhost').pathname);
  response.writeHead(file ? 200 : 404, { 'Content-Type': file?.endsWith('.css') ? 'text/css; charset=utf-8' : 'text/html; charset=utf-8' });
  response.end(file ? readFileSync(join(root, 'demo', 'site', file)) : 'Not found');
});
// Never point page checks at a different app that already owns the port.
try {
  await once(site.listen(sitePort, '127.0.0.1'), 'listening');
} catch (error) {
  console.error(error.code === 'EADDRINUSE'
    ? `Demo site port ${sitePort} is already in use. Set DOGFOOD_DEMO_SITE_PORT to a free port.`
    : `The demo site could not start on port ${sitePort}: ${error.message}`);
  process.exit(1);
}

if (!existsSync(join(data, 'projects'))) cpSync(join(root, 'demo'), data, { recursive: true, filter: path => path !== join(root, 'demo', 'site') });
process.env.DOGFOOD_DATA = data;
const { configureProject, readProject } = await import('../lib/store.mjs');
const url = `http://127.0.0.1:${sitePort}/`;
if (readProject('tidepool').source.url !== url) configureProject('tidepool', { source: { url } }, 'dogfood demo');
await import('../server.mjs');
