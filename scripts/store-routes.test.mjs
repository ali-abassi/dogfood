import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';

const data = mkdtempSync(join(tmpdir(), 'dogfood-routes-'));
process.env.DOGFOOD_DATA = data;
const store = await import('../lib/store.mjs');
const { checkedViewportFacts } = await import('../lib/scans.mjs');
const { projectReport } = await import('../lib/report.mjs');
after(() => rmSync(data, { recursive: true, force: true }));

test('a project opens, reports and records a release even when one page has a broken address', () => {
  store.createProject({ id: 'links', name: 'Links', url: 'http://localhost:4000', checkout: process.cwd() });
  const routes = { home: '/', logo: '//', broken: 'http://', about: '//about' };
  for (const [id, route] of Object.entries(routes)) store.registerPage('links', { id, name: id, group: 'Pages', route });
  const view = store.projectView(store.readProject('links'));
  assert.deepEqual(view.pages.map(page => page.progress.status), Array(4).fill('untested'));
  const handMade = store.readProject('links');
  delete handMade.pages[1].route;
  handMade.pages[2].captures.desktop = { state: 'rendered', fullPage: true, sha256: 'a'.repeat(64) };
  assert.equal(store.projectView(handMade).pages.length, 4, 'also with fields missing from a project written by hand');
  assert.match(projectReport('links'), /broken/);
  store.updateFeature('links', store.addFeatures('links', 'about', [{ name: 'Pay' }], 'person').pages[3].id, 'pay', { requiresLive: true }, 'person');
  store.recordVerdicts('links', 'about', { features: [{ id: 'pay', status: 'pass', note: 'Paid once in the local build.' }] }, 'person');
  store.recordDeployment('links', { url: 'https://links.example' }, 'person');
});

const facts = methods => ({
  loadMs: 300, consoleErrors: [], pageErrors: [], failedRequests: [], horizontalOverflow: false,
  requests: methods.map(method => ({ method, url: 'http://localhost:4000/api', status: 200 })),
  seo: { h1Count: 1 }, accessibility: { imagesWithoutAlt: 0, unlabeledFields: 0, unnamedButtons: 0 }, headers: {},
});

test('a page may use any HTTP method and still be checked', () => {
  const methods = ['GET', 'HEAD', 'OPTIONS', 'PROPFIND', 'QUERY', 'patch', 'M-SEARCH'];
  assert.deepEqual(checkedViewportFacts(facts(methods)).requests.map(request => request.method), methods);
  for (const method of ['', 'GET /x', '<b>', 'A'.repeat(41), 7, null]) assert.throws(() => checkedViewportFacts(facts([method])), /request method is invalid/);
});
