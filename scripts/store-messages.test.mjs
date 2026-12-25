import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';

const data = mkdtempSync(join(tmpdir(), 'dogfood-messages-'));
process.env.DOGFOOD_DATA = data;
const store = await import('../lib/store.mjs');
const { projectReport } = await import('../lib/report.mjs');
after(() => rmSync(data, { recursive: true, force: true }));
const run = (...args) => spawnSync(process.execPath, args, { cwd: new URL('..', import.meta.url), env: process.env, encoding: 'utf8' });
const attention = id => projectReport(id).split('## Needs attention')[1].split('## ')[0].trim();

test('a project from an earlier version says to migrate, and opens after that', () => {
  store.createProject({ id: 'old', name: 'Old', url: 'http://localhost:4000' });
  store.registerPage('old', { id: 'home', name: 'Home', group: 'Pages', route: '/' });
  const project = store.readProject('old');
  project.version = 3;
  const untested = { status: 'untested', note: '' };
  project.pages[0].checks = { connected: untested, highlighted: untested, obvious: untested, accurate: untested, clear: untested };
  store.writeProject(project);
  const gate = run('scripts/gate.mjs', 'old');
  assert.equal(gate.status, 2);
  assert.match(gate.stderr + gate.stdout, /Project old was saved by an earlier version of dogfood\. Run npm run migrate/);
  assert.equal(run('scripts/migrate.mjs').status, 0);
  assert.equal(store.projectView(store.readProject('old')).pages.length, 1);
});

test('the report never says that nothing needs work while a page still needs its check', () => {
  store.createProject({ id: 'empty', name: 'Empty', url: 'http://localhost:4000' });
  assert.equal(attention('empty'), '- No pages yet. Add the first one, then check it.');
  store.registerPage('empty', { id: 'home', name: 'Home', group: 'Pages', route: '/' });
  store.recordScanAttempt('empty', 'home', 'failed', 'nothing answered at its address');
  assert.match(attention('empty'), /^- Home: The latest page check failed: nothing answered at its address\. Check it again\./);
});
