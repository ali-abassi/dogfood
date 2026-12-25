// The files in the projects folder: copies a person makes, older versions, and every state dogfood itself writes.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';

const data = mkdtempSync(join(tmpdir(), 'dogfood-files-'));
process.env.DOGFOOD_DATA = data;
const store = await import('../lib/store.mjs');
const { encodePng } = await import('../lib/diff.mjs');
after(() => rmSync(data, { recursive: true, force: true }));

const manifest = name => join(data, 'projects', name);
const run = (script, ...args) => spawnSync(process.execPath, [fileURLToPath(new URL(script, import.meta.url)), ...args], { encoding: 'utf8' });
const wrong = { status: 'needs_work', note: 'It fails with an error on the live site.' };
const waiting = { status: 'awaiting_live', note: 'Needs a real card on the live site.' };

function project(id, features = []) {
  store.createProject({ id, name: id, url: 'http://localhost:4400' });
  store.registerPage(id, { id: 'home', name: 'Home', group: 'Pages', route: '/', features });
}
const payment = verdicts => id => {
  project(id, [{ id: 'pay', name: 'Pay', expected: 'Takes a payment', requiresLive: true }]);
  for (const verdict of verdicts) store.recordVerdicts(id, 'home', { features: [{ id: 'pay', ...verdict }] }, 'agent:qa');
};
function picture() {
  const pixels = Buffer.from(Array.from({ length: 40 * 20 * 3 }, (_, index) => index * 7 % 256)), file = join(data, 'picture.png');
  writeFileSync(file, encodePng(40, 20, pixels));
  return file;
}

test('the project checker accepts the states dogfood itself writes', () => {
  payment([waiting, wrong])('found-broken-before-release');
  payment([waiting])('edited-before-release');
  store.updateFeature('edited-before-release', 'home', 'pay', { expected: 'Takes a payment and emails a receipt' }, 'agent:qa');
  project('blocked-after-bug');
  const capture = { device: 'desktop', file: picture(), sourceUrl: 'http://localhost:4400/', viewport: '40 × 20', actor: 'QA agent', tier: 'real', fullPage: true };
  store.recordCapture('blocked-after-bug', 'home', capture);
  store.createFinding('blocked-after-bug', 'home', { severity: 'P2', title: 'The header overlaps the menu', detail: 'Open the page and look at the header.', attachCapture: true }, 'agent:qa');
  store.recordCapture('blocked-after-bug', 'home', { device: 'desktop', blockedReason: 'The preview server was down during this check.' });
  const result = run('check-projects.mjs');
  assert.equal(result.status, 0, result.stderr);
  const project2 = store.readProject('blocked-after-bug');
  project2.pages[0].findings[0].evidence = 'captures/blocked-after-bug/nothing.png';
  store.writeProject(project2);
  assert.match(run('check-projects.mjs', 'blocked-after-bug').stderr, /finding evidence file missing/);
});

test('a copy of a project file made in the file manager does not stop the others', () => {
  project('shop');
  copyFileSync(manifest('shop.json'), manifest('shop copy.json'));
  assert.ok(store.listProjects().some(item => item.id === 'shop'));
  assert.match(run('check-projects.mjs', 'shop').stdout, /shop: 1 pages/);
  assert.equal(run('migrate.mjs').status, 0);
  rmSync(manifest('shop copy.json'));
});

test('migration keeps a question whose id is a word JavaScript also uses, and goes on to the next project', () => {
  project('older'); project('zebra');
  for (const id of ['older', 'zebra']) {
    const old = JSON.parse(readFileSync(manifest(`${id}.json`), 'utf8'));
    old.version = 5;
    old.pages[0].audit.security.push({ id: 'constructor', question: 'Is the constructor safe to call twice?', status: 'untested', note: '' });
    writeFileSync(manifest(`${id}.json`), JSON.stringify(old));
  }
  const result = run('migrate.mjs');
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /zebra: migrated 1 pages from version 5/);
  assert.equal(store.readProject('older').pages[0].audit.security.at(-1).question, 'Is the constructor safe to call twice?');
});
