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

const shot = (id, page) => store.recordCapture(id, page, { device: 'desktop', file: picture(), sourceUrl: 'http://localhost:4400/', viewport: '40 × 20', actor: 'QA agent', tier: 'real', fullPage: true });
const block = (id, page) => store.recordCapture(id, page, { device: 'desktop', blockedReason: 'The preview server was down during this check.' });
const report = (id, title) => store.createFinding(id, 'home', { severity: 'P2', title, detail: 'Open the page and look at the header.', attachCapture: true }, 'agent:qa');
function edited(id, change) {
  const value = store.readProject(id);
  change(value.pages[0]);
  store.writeProject(value);
}

test('the project checker accepts the states dogfood itself writes', () => {
  payment([waiting, wrong])('found-broken-before-release');
  payment([waiting])('edited-before-release');
  store.updateFeature('edited-before-release', 'home', 'pay', { expected: 'Takes a payment and emails a receipt' }, 'agent:qa');
  payment([waiting])('broken-after-proof');
  store.recordDeployment('broken-after-proof', { url: 'https://shop.example', revision: 'release-1' }, 'agent:qa');
  edited('broken-after-proof', page => Object.assign(page.features[0].liveDebt, { state: 'verified', verifiedAt: new Date().toISOString() }));
  project('blocked-after-bug'); shot('blocked-after-bug', 'home'); report('blocked-after-bug', 'The header overlaps the menu'); block('blocked-after-bug', 'home');
  const result = run('check-projects.mjs');
  assert.equal(result.status, 0, result.stderr);
});

test('the project checker refuses a pass that still waits for the live site', () => {
  payment([waiting])('passed-too-early');
  edited('passed-too-early', page => { page.features[0].status = 'pass'; });
  assert.match(run('check-projects.mjs', 'passed-too-early').stderr, /deferred live debt cannot have a passing verdict/);
  rmSync(manifest('passed-too-early.json'));
});

test('a bug may only show a picture of its own page', () => {
  project('pictures'); project('neighbour'); shot('neighbour', 'home');
  for (const id of ['cart', 'home-mobile', 'home-2']) store.registerPage('pictures', { id, name: id, group: 'Pages', route: `/${id}`, features: [] });
  shot('pictures', 'home'); shot('pictures', 'cart'); shot('pictures', 'home-mobile'); report('pictures', 'The header overlaps the menu');
  const verdict = evidence => { edited('pictures', page => { page.findings[0].evidence = evidence; }); return run('check-projects.mjs', 'pictures').stderr; };
  assert.equal(verdict('captures/pictures/home.png'), '');
  assert.match(verdict('captures/pictures/nothing.png'), /finding evidence file missing/);
  const others = ['captures/pictures/cart.png', 'captures/pictures/home-mobile.png', 'captures/neighbour/home.png', 'projects/pictures.json', 'captures', '../../../../../../../../etc/hosts'];
  for (const evidence of others) assert.match(verdict(evidence), /finding evidence belongs to another page/, evidence);
  copyFileSync(manifest('../captures/pictures/cart.png'), manifest('../captures/pictures/home-2.png'));
  block('pictures', 'cart');
  for (const other of ['cart', 'home-2']) assert.match(verdict(`captures/pictures/${other}.png`), /finding evidence belongs to another page/, `also while the page ${other} has no picture`);
  rmSync(manifest('pictures.json'));
});

test('a copy of a project file is left alone, whatever its name, and never replaces the project', () => {
  project('shop');
  const old = JSON.parse(readFileSync(manifest('shop.json'), 'utf8'));
  old.version = 5;
  writeFileSync(manifest('shop.json'), JSON.stringify(old));
  for (const copy of ['shop copy.json', 'shop-backup.json']) copyFileSync(manifest('shop.json'), manifest(copy));
  const backup = readFileSync(manifest('shop-backup.json'), 'utf8');
  shot('shop', 'home'); report('shop', 'A bug filed after the backup');
  assert.equal(store.listProjects().filter(item => item.id === 'shop').length, 1);
  const migrated = run('migrate.mjs');
  assert.equal(migrated.status, 0, migrated.stderr);
  assert.match(migrated.stdout, /^shop: migrated 1 pages from version 5/m);
  assert.equal(store.readProject('shop').pages[0].findings[0].title, 'A bug filed after the backup');
  assert.equal(readFileSync(manifest('shop-backup.json'), 'utf8'), backup);
  assert.throws(() => store.readProject('shop-backup'), /shop-backup\.json holds project shop/);
  const checked = run('check-projects.mjs');
  assert.equal(checked.stdout.match(/^shop: /gm)?.length, 1);
  assert.deepEqual(checked.stderr.match(/^warning: .*? was not checked/gm), ['warning: shop copy.json was not checked', 'warning: shop-backup.json was not checked']);
});

test('the command in the outside-edit notice checks the file on screen, from any folder', () => {
  project('edited');
  writeFileSync(manifest('edited.json'), readFileSync(manifest('edited.json'), 'utf8').replace('"untested"', '"fine"'));
  const { integrity, checkCommand } = store.projectView(store.readProject('edited'));
  assert.equal(integrity, 'edited-outside');
  const { DOGFOOD_DATA: _, ...env } = process.env;
  const result = spawnSync('sh', ['-c', checkCommand], { cwd: tmpdir(), env, encoding: 'utf8' });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /edited\/home/);
  rmSync(manifest('edited.json'));
});

test('a mistyped data folder is an error for the migration, not a silent success', () => {
  const result = spawnSync(process.execPath, [fileURLToPath(new URL('migrate.mjs', import.meta.url))], { encoding: 'utf8', env: { ...process.env, DOGFOOD_DATA: join(data, 'dtaa') } });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /No projects folder at .*dtaa/);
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
