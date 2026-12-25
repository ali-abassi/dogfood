import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, rmdirSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { crc32, deflateSync } from 'node:zlib';

const data = mkdtempSync(join(tmpdir(), 'dogfood-pictures-'));
process.env.DOGFOOD_DATA = data;
const storeFile = new URL('../lib/store.mjs', import.meta.url).href;
const store = await import(storeFile);
const { checkoutRevision } = await import('../lib/revision.mjs');
const { captureHistory } = await import('../lib/history.mjs');
after(() => rmSync(data, { recursive: true, force: true }));

function chunk(type, body) {
  const length = Buffer.alloc(4), crc = Buffer.alloc(4);
  length.writeUInt32BE(body.length);
  crc.writeUInt32BE(crc32(Buffer.concat([Buffer.from(type), body])));
  return Buffer.concat([length, Buffer.from(type), body, crc]);
}

// A striped picture; another `look` is a page that looks completely different.
function picture(look, width = 40) {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(30, 4);
  header.set([8, 2], 8);
  const rows = Buffer.concat(Array.from({ length: 30 }, (_, y) => Buffer.from([0, ...Array.from({ length: width * 3 }, (_, x) => ((x + y) * (look * 7 + 1)) % 251)])));
  const file = join(data, `look-${look}-${width}.png`);
  writeFileSync(file, Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), chunk('IHDR', header), chunk('IDAT', deflateSync(rows)), chunk('IEND', Buffer.alloc(0))]));
  return file;
}

const facts = () => ({
  loadMs: 300, consoleErrors: [], pageErrors: [], failedRequests: [], horizontalOverflow: false, requests: [],
  seo: { title: 'Shop', description: 'A shop.', canonical: null, robots: null, lang: 'en', h1Count: 1 },
  accessibility: { imagesWithoutAlt: 0, unlabeledFields: 0, unnamedButtons: 0 }, headers: {},
});
const origin = 'http://localhost:4000';
const capture = (look, device = 'desktop') => ({ device, file: picture(look), viewport: '40 × 30', sourceUrl: `${origin}/`, actor: 'Signed-out visitor', tier: 'real', fullPage: true });
const scan = (route, desktop, mobile) => ({
  sourceUrl: `${origin}${route}`, actor: 'Signed-out visitor', tier: 'automated',
  desktop: { file: picture(desktop), viewport: '40 × 30', facts: facts() }, mobile: { file: picture(mobile, 20), viewport: '20 × 30', facts: facts() },
});
const page = (project, id = 'home') => store.readProject(project).pages.find(item => item.id === id);
const hash = file => createHash('sha256').update(readFileSync(file)).digest('hex');
const inPlace = record => hash(join(data, record.path)) === record.sha256;
const files = project => readdirSync(join(data, 'captures', project), { recursive: true }).filter(name => /png/.test(name)).sort();

function project(id, source = { url: origin }, route = '/') {
  store.createProject({ id, name: id, ...source });
  store.registerPage(id, { id: 'home', name: 'Home', group: 'Pages', route });
}

function checkout(id) {
  const directory = join(data, `${id}-app`);
  mkdirSync(directory);
  writeFileSync(join(directory, 'app.js'), 'export const app = 1;\n');
  const git = (...args) => execFileSync('git', ['-C', directory, '-c', 'user.name=Test', '-c', 'user.email=test@example.com', ...args]);
  git('init', '-q');
  git('add', '.');
  git('commit', '-qm', 'fixture');
  return directory;
}

// The project file cannot be written, as on a full disk.
function whileSavingFails(id, action) {
  const blocked = join(data, `projects/${id}.json.${process.pid}.tmp`);
  mkdirSync(blocked);
  try { action(); } finally { rmdirSync(blocked); }
}

test('a screenshot whose record cannot be saved leaves the old picture, its record and the history as they were', () => {
  project('refused');
  store.recordScan('refused', 'home', scan('/', 1, 2));
  const before = { page: page('refused'), files: files('refused') };
  whileSavingFails('refused', () => {
    assert.throws(() => store.recordCapture('refused', 'home', capture(3)), /EISDIR/);
    assert.throws(() => store.recordScan('refused', 'home', scan('/', 4, 5)), /EISDIR/);
  });
  assert.deepEqual({ page: page('refused'), files: files('refused') }, before);
  assert.ok(inPlace(page('refused').captures.desktop) && inPlace(page('refused').captures.mobile));
});

test('a page check refused because the code changed meanwhile keeps both old pictures', () => {
  const directory = checkout('edited');
  project('edited', { url: origin, checkout: directory });
  store.recordScan('edited', 'home', scan('/', 1, 2));
  const input = { ...scan('/', 3, 4), checkoutFingerprint: checkoutRevision(directory).fingerprint };
  Object.defineProperty(input, 'actor', { get() { writeFileSync(join(directory, 'app.js'), 'export const app = 2;\n'); return 'Signed-out visitor'; } });
  assert.throws(() => store.recordScan('edited', 'home', input), /checkout changed during its page check/);
  assert.ok(inPlace(page('edited').captures.desktop) && inPlace(page('edited').captures.mobile));
  assert.deepEqual(files('edited'), ['home-mobile.png', 'home.png']);
});

test('a native check whose record cannot be saved leaves the old screen', () => {
  const directory = checkout('native');
  project('native', { platform: 'ios', bundleId: 'com.example.Native', checkout: directory }, '/home');
  const check = look => ({ file: picture(look), sourceUrl: 'ios://com.example.Native/home', actor: 'Test operator', sourceFingerprint: checkoutRevision(directory).fingerprint,
    app: { bundleId: 'com.example.Native', version: '1.0', build: '7' }, device: { simulatorUDID: '12345678-1234-1234-1234-123456789012', name: 'iPhone', os: 'iOS' }, build: { sourceProof: 'unknown', note: 'The installed build is not matched to source.' } });
  store.recordNativeCheck('native', 'home', check(1));
  whileSavingFails('native', () => assert.throws(() => store.recordNativeCheck('native', 'home', check(2)), /EISDIR/));
  assert.ok(inPlace(page('native').captures.mobile));
  assert.deepEqual(files('native'), ['home-mobile.png']);
});

// Runs one recordCapture in a process that is killed just before its nth change to a file; '' once it got to the end.
function killedAt(step, id) {
  const script = `import fs from 'node:fs'; import { syncBuiltinESMExports } from 'node:module';
let left = ${step};
for (const name of ['writeFileSync', 'renameSync', 'copyFileSync']) { const real = fs[name]; fs[name] = (...args) => { if (left === 0) process.kill(process.pid, 'SIGKILL'); left -= 1; return real(...args); }; }
syncBuiltinESMExports();
const store = await import(${JSON.stringify(storeFile)});
store.recordCapture(${JSON.stringify(id)}, 'home', ${JSON.stringify(capture(2))});`;
  return spawnSync(process.execPath, ['--input-type=module', '-e', script], { env: process.env, encoding: 'utf8' }).signal ?? '';
}

// The lock a killed process leaves behind counts as abandoned after ten seconds; this does not wait for that.
function abandonLock(id) {
  const lock = join(data, `projects/${id}.json.lock`);
  if (existsSync(lock)) utimesSync(lock, 1, 1);
}

test('a crash at any moment of saving a screenshot loses no picture and never leaves the wrong one', () => {
  const first = hash(picture(1)), second = hash(picture(2));
  const hashes = id => files(id).map(name => hash(join(data, 'captures', id, name)));
  let finished = false, step = 0;
  for (; !finished; step += 1) {
    const id = `crash-${step}`;
    project(id);
    store.recordCapture(id, 'home', capture(1));
    finished = !killedAt(step, id);
    abandonLock(id);
    store.setConnections(id, 'home', [{ id: 'any', name: 'Any later save', method: 'GET', endpoint: '/api', sends: 'Nothing', receives: 'Records', source: 'The route', provenance: 'manual' }]);
    const record = page(id).captures.desktop;
    assert.ok(inPlace(record), `killed before file change ${step}: the picture in place is the recorded one`);
    assert.ok(hashes(id).includes(first), `killed before file change ${step}: the first picture is still kept`);
    assert.ok(!finished || record.sha256 === second, 'a save that ran to its end recorded the second picture');
  }
  assert.ok(step > 5, 'it was killed at several moments');
});

test('the pages /features and /features/mobile keep their own pictures, and an unchanged site stays checked', () => {
  store.createProject({ id: 'pair', name: 'Pair', url: origin });
  const ids = ['features', 'features-mobile'];
  const routes = { features: '/features', 'features-mobile': '/features/mobile' };
  const looks = { features: [1, 2], 'features-mobile': [3, 4] };
  for (const id of ids) store.registerPage('pair', { id, name: id, group: 'Pages', route: routes[id], features: [{ id: 'read', name: 'Read it' }] });
  const check = id => store.recordScan('pair', id, scan(routes[id], ...looks[id]));
  ids.forEach(check);
  const pictures = () => ids.flatMap(id => Object.values(page('pair', id).captures));
  assert.equal(new Set(pictures().map(record => record.path)).size, 4);
  assert.ok(pictures().every(inPlace));
  const paths = pictures().map(record => record.path);
  ids.forEach(check);
  assert.deepEqual(ids.map(id => Object.values(page('pair', id).scan.changes).map(change => change.changed)), [[false, false], [false, false]]);
  assert.deepEqual(pictures().map(record => record.path), paths, 'a page keeps its files');
  assert.deepEqual(ids.map(id => Object.values(captureHistory('pair', id)).map(shots => shots.length)), [[2, 2], [2, 2]], 'and its own history');
});

test('two pages that already share a file each get their own at the next check', () => {
  store.createProject({ id: 'shared', name: 'Shared', url: origin });
  for (const id of ['features', 'features-mobile']) store.registerPage('shared', { id, name: id, group: 'Pages', route: `/${id}` });
  store.recordScan('shared', 'features', scan('/features', 1, 2));
  store.recordScan('shared', 'features-mobile', scan('/features-mobile', 3, 4));
  const project = store.readProject('shared');
  const path = '/captures/shared/features-mobile.png';
  writeFileSync(join(data, path), readFileSync(join(data, project.pages[1].captures.desktop.path)));
  project.pages[1].captures.desktop.path = path;
  store.writeProject(project);
  assert.ok(!inPlace(page('shared', 'features').captures.mobile) && inPlace(page('shared', 'features-mobile').captures.desktop), 'as earlier versions left it');
  store.createFinding('shared', 'features-mobile', { severity: 'P3', title: 'The logo is cut off', detail: 'Open the page on a computer and look at the top left.', attachCapture: true }, 'person');
  store.recordScan('shared', 'features-mobile', scan('/features-mobile', 3, 4));
  store.recordScan('shared', 'features', scan('/features', 1, 2));
  for (const id of ['features', 'features-mobile']) assert.ok(Object.values(page('shared', id).captures).every(inPlace), id);
  const { captures, findings } = page('shared', 'features-mobile');
  assert.equal(`/${findings[0].evidence}`, captures.desktop.path, 'the bug still shows its own page');
});

const gate = (...args) => spawnSync(process.execPath, ['scripts/gate.mjs', '--verbose', ...args], { cwd: new URL('..', import.meta.url), env: process.env, encoding: 'utf8' });

function goodPage(id) {
  store.createProject({ id, name: id, url: origin });
  store.registerPage(id, { id: 'home', name: 'Home', group: 'Pages', route: '/', features: [{ id: 'read', name: 'Read it' }] });
  store.recordScan(id, 'home', scan('/', 1, 2));
  judge(id);
}

function judge(id) {
  const good = { status: 'pass', note: 'Looked at it on both screens.' };
  store.recordVerdicts(id, 'home', { checks: { design: good, purpose: good, ease: good }, features: [{ id: 'read', ...good }],
    audit: Object.fromEntries(Object.entries(page(id).audit).map(([key, rows]) => [key, rows.map(row => ({ id: row.id, ...good }))])) }, 'agent:test');
}

test('a page is not accepted once its screenshot file is gone or is another picture', () => {
  goodPage('gone');
  assert.equal(gate('--accept', 'gone').status, 0);
  const file = join(data, page('gone').captures.mobile.path), bytes = readFileSync(file);
  writeFileSync(file, readFileSync(picture(9, 20)));
  assert.equal(gate('--accept', 'gone').status, 1, 'another picture');
  rmSync(file);
  const missing = gate('gone');
  assert.equal(missing.status, 1, 'no picture');
  assert.match(missing.stdout, /mobile: the screenshot file is missing or changed since it was recorded\. Check the page again\./);
  writeFileSync(file, bytes);
  assert.equal(gate('--accept', 'gone').status, 0, 'the recorded picture is back');
});

// Six Good answers, then something else happens to the screenshots, then a page check that sees `look`.
function answersAfter(id, between, look) {
  goodPage(id);
  between(id);
  store.recordScan(id, 'home', scan('/', ...look));
  const { answers, accepted } = store.projectView(store.readProject(id)).pages[0].progress;
  return { accepted, recheck: answers.filter(answer => answer.status === 'recheck').map(answer => answer.id) };
}

test('a redesign is noticed even when other screenshots came between two page checks', () => {
  const block = id => ['desktop', 'mobile'].forEach(device => store.recordCapture(id, 'home', { device, blockedReason: 'The sign-in service was down.' }));
  const byHand = id => store.recordCapture(id, 'home', { ...capture(5), environment: 'local' });
  const lost = id => Object.values(page(id).captures).forEach(record => rmSync(join(data, record.path)));
  const looksDifferent = ['design', 'purpose', 'ease', 'safety', 'works'];
  assert.deepEqual(answersAfter('direct', () => {}, [5, 6]), { accepted: false, recheck: looksDifferent });
  assert.deepEqual(answersAfter('blocked', block, [5, 6]), { accepted: false, recheck: looksDifferent });
  assert.deepEqual(answersAfter('by-hand', byHand, [5, 6]), { accepted: false, recheck: looksDifferent });
  assert.deepEqual(answersAfter('lost', lost, [5, 6]), { accepted: false, recheck: looksDifferent });
  assert.deepEqual(answersAfter('same-blocked', block, [1, 2]), { accepted: true, recheck: [] }, 'nothing changed, so nothing to review again');
  assert.deepEqual(answersAfter('same-lost', lost, [1, 2]), { accepted: true, recheck: [] });
});

test('a redesign is noticed in a web project that was once an iOS project', () => {
  const directory = checkout('switched');
  project('switched', { platform: 'ios', bundleId: 'com.example.Native', checkout: directory }, '/home');
  store.recordNativeCheck('switched', 'home', { file: picture(1), sourceUrl: 'ios://com.example.Native/home', actor: 'Test operator', sourceFingerprint: checkoutRevision(directory).fingerprint,
    app: { bundleId: 'com.example.Native', version: '1.0', build: '7' }, device: { simulatorUDID: '12345678-1234-1234-1234-123456789012', name: 'iPhone', os: 'iOS' }, build: { sourceProof: 'unknown', note: 'The installed build is not matched to source.' } });
  const saved = store.readProject('switched');
  saved.source = { url: origin, environment: 'Local', captureDevices: ['desktop', 'mobile'] };
  store.writeProject(saved);
  store.recordScan('switched', 'home', scan('/home', 1, 2));
  store.addFeatures('switched', 'home', [{ name: 'Read' }], 'person');
  judge('switched');
  store.recordScan('switched', 'home', scan('/home', 5, 6));
  const { answers } = store.projectView(store.readProject('switched')).pages[0].progress;
  assert.equal(answers.find(answer => answer.id === 'design').status, 'recheck');
});
