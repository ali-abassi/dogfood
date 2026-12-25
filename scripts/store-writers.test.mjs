import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';

const data = mkdtempSync(join(tmpdir(), 'dogfood-writers-'));
process.env.DOGFOOD_DATA = data;
const storeFile = new URL('../lib/store.mjs', import.meta.url).href;
const store = await import(storeFile);
after(() => rmSync(data, { recursive: true, force: true }));

const checkout = join(data, 'app');
mkdirSync(checkout);
writeFileSync(join(checkout, 'app.js'), 'export const app = 1;\n');
const git = (...args) => execFileSync('git', ['-C', checkout, '-c', 'user.name=Test', '-c', 'user.email=test@example.com', ...args]);
git('init', '-q');
git('add', '.');
git('commit', '-qm', 'fixture');

// Each body runs in its own process, and all of them start at the same moment.
async function together(bodies, name = 'small') {
  const go = join(data, `go-${bodies.length}-${name}`);
  const runs = bodies.map(body => new Promise(done => {
    const script = `import { existsSync } from 'node:fs'; const store = await import(${JSON.stringify(storeFile)});
process.stdout.write('ready'); while (!existsSync(${JSON.stringify(go)})) await new Promise(next => setTimeout(next, 5));
let refused = 0; const change = action => { try { action(); } catch (error) { refused += 1; console.error(error.message); } };
for (let round = 1; round <= 4; round += 1) { ${body} }
process.exitCode = refused;`;
    const child = spawn(process.execPath, ['--input-type=module', '-e', script], { env: process.env });
    let said = '';
    child.stderr.on('data', chunk => { said += chunk; });
    child.stdout.once('data', () => { ready += 1; if (ready === bodies.length) writeFileSync(go, ''); });
    child.on('exit', code => done({ refused: code, said }));
  }));
  let ready = 0;
  return Promise.all(runs);
}

const note = 'Tried it in the running app and it worked.';

test('eight agents recording verdicts at once in a git checkout are all heard', async () => {
  store.createProject({ id: 'busy', name: 'Busy', url: 'http://localhost:4000', checkout });
  const features = Array.from({ length: 8 }, (_, index) => ({ id: `thing-${index}`, name: `Thing ${index}` }));
  store.registerPage('busy', { id: 'home', name: 'Home', group: 'Pages', route: '/', features });
  const runs = await together(features.map(feature => `change(() => store.recordVerdicts('busy', 'home', { features: [{ id: '${feature.id}', status: 'pass', note: '${note} Round ' + round }] }, 'agent:test'));`));
  assert.deepEqual(runs.map(run => run.refused), Array(8).fill(0), runs.map(run => run.said).join(''));
  assert.deepEqual(store.readProject('busy').pages[0].features.map(feature => feature.note), Array(8).fill(`${note} Round 4`));
});

test('eight agents recording verdicts at once in a large project are all heard', async () => {
  store.createProject({ id: 'large', name: 'Large', url: 'http://localhost:4000' });
  const features = Array.from({ length: 40 }, (_, index) => ({ id: `thing-${index}`, name: `Thing ${index}`, expected: 'It is saved, shown again after a reload and sent to the rest of the team.' }));
  store.registerPage('large', { id: 'page-0', name: 'Page', group: 'Pages', route: '/', features });
  const project = store.readProject('large');
  project.pages = Array.from({ length: 100 }, (_, index) => ({ ...project.pages[0], id: `page-${index}` }));
  store.writeProject(project);
  const runs = await together(Array.from({ length: 8 }, (_, index) => `change(() => store.recordVerdicts('large', 'page-${index}', { features: [{ id: 'thing-1', status: 'pass', note: '${note} Round ' + round }] }, 'agent:test'));`), 'large');
  assert.deepEqual(runs.map(run => run.refused), Array(8).fill(0), runs.map(run => run.said).join(''));
  assert.deepEqual(store.readProject('large').pages.slice(0, 8).map(page => page.features[1].note), Array(8).fill(`${note} Round 4`));
});

test('pages, features, settings and test results changed at the same moment all land', async () => {
  store.createProject({ id: 'setup', name: 'Setup', url: 'http://localhost:4000' });
  const page = id => ({ id, name: id, group: 'Pages', route: `/${id}` });
  for (const id of ['home', ...[1, 2, 3, 4].map(round => `old-${round}`)]) store.registerPage('setup', page(id));
  const runs = await together([
    `change(() => store.registerPage('setup', { id: 'new-' + round, name: 'New', group: 'Pages', route: '/new' }));`,
    `change(() => store.removePage('setup', 'old-' + round, 'This page was retired from the app.', 'person'));`,
    `change(() => store.addFeaturesToPages('setup', { home: [{ name: 'Feature ' + round }] }, 'person'));`,
    `change(() => store.setCoreFeatures('setup', [{ id: 'core-' + round, name: 'Core', pageIds: ['home'] }], 'person'));`,
    `change(() => store.setBrowserProfile('setup', 'Profile ' + round));`,
    `change(() => store.configureProject('setup', { description: 'Description ' + round }, 'person'));`,
    `change(() => store.recordTestRun('setup', 'home', { id: 'run-' + round, status: 'passed' }));`,
  ]);
  assert.deepEqual(runs.map(run => run.refused), Array(7).fill(0), runs.map(run => run.said).join(''));
  const project = store.readProject('setup');
  assert.deepEqual(project.pages.map(item => item.id).sort(), ['home', 'new-1', 'new-2', 'new-3', 'new-4']);
  assert.equal(project.removedPages.length, 4);
  assert.equal(project.pages[0].features.length, 4);
  assert.deepEqual([project.coreFeatures[0].id, project.source.browserProfile, project.description, project.pages[0].qa.latest.id], ['core-4', 'Profile 4', 'Description 4', 'run-4']);
});
