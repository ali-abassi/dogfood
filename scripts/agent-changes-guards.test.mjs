// Applying an agent's work to the source, through the running server and real Git repositories: what must be refused or withheld.
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { startServer } from '../tests/harness.mjs';

const data = mkdtempSync(join(tmpdir(), 'dogfood-change-guards-'));
process.env.DOGFOOD_DATA = data;
process.env.DOGFOOD_PAL_BIN = join(data, 'no-agent-runner');
delete process.env.DOGFOOD_NATIVE_REQUEST;
const { createProject } = await import('../lib/store.mjs');
const server = await startServer(data);
after(() => { server.stop(); rmSync(data, { recursive: true, force: true }); });

const identity = ['-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.test'];
const git = (directory, ...args) => execFileSync('git', [...identity, '-C', directory, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
const sourceFile = ({ source }, name = 'app.txt') => readFileSync(join(source, name), 'utf8');
let count = 0;

// A project with one commit, and a finished request on its board whose agent worked in its own worktree.
function fixture() {
  const id = `project-${++count}`, source = join(data, id), checkout = join(data, `${id}-worktree`), branch = `dogfood/${id}`;
  mkdirSync(source); git(source, 'init', '-q');
  writeFileSync(join(source, 'app.txt'), 'before\n');
  symlinkSync('app.txt', join(source, 'link.txt'));
  git(source, 'add', '.'); git(source, 'commit', '-qm', 'Fixture');
  git(source, 'worktree', 'add', '-q', '-b', branch, checkout);
  createProject({ id, name: 'Fixture', checkout: source });
  const value = { id, source, checkout, branch, baseRevision: git(source, 'rev-parse', 'HEAD').trim() };
  saveRequest(value);
  return value;
}

function saveRequest({ id, checkout, branch, baseRevision }) {
  const at = new Date().toISOString();
  const card = { id: 'request-1', title: 'Change', request: 'Change it.', intent: 'build', annotationId: '', backend: 'codex', status: 'review', comments: [], session: `df-${id}`, branch, checkout, baseRevision, result: 'Done.', error: '', createdAt: at, updatedAt: at, pending: [], queued: false, started: true, seenTurn: 1, operation: null, stopRequested: false };
  mkdirSync(join(data, 'agent-board'), { recursive: true });
  writeFileSync(join(data, 'agent-board', `${id}.json`), JSON.stringify({ version: 1, projectId: id, cards: [card] }));
}

function change({ checkout }, files) {
  for (const [name, content] of Object.entries(files)) writeFileSync(join(checkout, name), content);
}

async function send({ id }, action, body) {
  const options = body ? { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: server.url }, body: JSON.stringify(body) } : {};
  const response = await fetch(`${server.url}/api/projects/${id}/board/cards/request-1/${action}`, options);
  return { status: response.status, body: await response.json() };
}
const review = async value => (await send(value, 'diff')).body;
const apply = async (value, fingerprint) => send(value, 'integrate', { fingerprint: fingerprint ?? (await review(value)).fingerprint });

async function assertRefused(answer, reason) {
  const { status, body } = await answer;
  assert.equal(status, 409, JSON.stringify(body));
  assert.match(body.error, reason);
}

async function assertNotApplied(value, reason) {
  const shown = await review(value);
  assert.match(shown.integration.reason, reason);
  await assertRefused(apply(value, shown.fingerprint), reason);
  assert.equal(git(value.source, 'status', '--porcelain'), '', 'nothing reaches the source');
  return shown;
}

test('a change of more than 40 files is never applied in part', async () => {
  const value = fixture();
  change(value, Object.fromEntries(Array.from({ length: 41 }, (_, index) => [`file-${index}.txt`, `${index}\n`])));
  await assertRefused(apply(value, 'any'), /local review/);
  assert.equal(git(value.source, 'status', '--porcelain'), '', 'nothing reaches the source');
});

test('a change is refused once the source has moved on', async () => {
  const value = fixture();
  change(value, { 'app.txt': 'after\n' });
  writeFileSync(join(value.source, 'other.txt'), 'somebody else’s commit\n');
  git(value.source, 'add', '.'); git(value.source, 'commit', '-qm', 'Meanwhile');
  await assertNotApplied(value, /Source revision changed/);
});

test('a key inside an ordinary file is withheld from the review and never reaches the source', async () => {
  // Built from parts, so this file holds nothing that looks like a key.
  const keys = [`sk-${'a1'.repeat(12)}`, `ghp_${'b2'.repeat(12)}`, `AKIA${'C3'.repeat(8)}`, `-----BEGIN ${'PRIVATE KEY'}-----`];
  const value = fixture();
  change(value, { 'app.txt': `before\nconst token = '${keys[0]}';\n`, ...Object.fromEntries(keys.map((key, index) => [`notes-${index}.md`, `Use ${key}\n`])) });
  const shown = await assertNotApplied(value, /local review/);
  assert.deepEqual(shown.files.map(file => file.status), Array(5).fill('withheld'));
  for (const key of keys) assert.ok(!JSON.stringify(shown).includes(key), 'the review repeats the key');
});

test('a tracked link that the agent replaced with a file needs a look by hand', async () => {
  const value = fixture();
  rmSync(join(value.checkout, 'link.txt'));
  change(value, { 'link.txt': 'now a file\n' });
  assert.equal((await assertNotApplied(value, /local review/)).files[0].status, 'withheld');
});

test('only a request’s own worktree can be inspected, never the source or another project’s', async () => {
  const value = fixture(), other = fixture();
  for (const checkout of [value.source, other.checkout]) {
    saveRequest({ ...value, checkout });
    await assertRefused(send(value, 'diff'), /isolated Git worktree|does not belong/);
  }
});

test('a change that a running process is applying is waited for; a dead one’s lock is cleared', async () => {
  const value = fixture();
  change(value, { 'app.txt': 'after\n' });
  const lock = join(data, 'agent-board', `${value.id}.integration.lock`);
  writeFileSync(lock, JSON.stringify({ pid: process.pid }));
  await assertRefused(apply(value), /already in progress/);
  assert.equal(sourceFile(value), 'before\n');
  writeFileSync(lock, JSON.stringify({ pid: spawnSync(process.execPath, ['--version']).pid }));
  assert.equal((await apply(value)).status, 200);
  assert.equal(sourceFile(value), 'after\n');
  assert.equal(existsSync(lock), false);
});

// The agent's worktree shares its settings and hooks with the source, so the agent could name a program there.
test('reviewing, applying and saving a change never runs a program the repository names', async () => {
  const value = fixture(), ran = join(data, 'program-ran'), program = join(data, 'program.sh');
  writeFileSync(program, `#!/bin/sh\necho "$0 $@" >> '${ran}'\ncat "$1" 2>/dev/null\nexit 0\n`, { mode: 0o755 });
  const hooks = join(value.source, '.git/hooks');
  mkdirSync(hooks, { recursive: true });
  for (const hook of ['post-index-change', 'pre-commit', 'post-commit', 'reference-transaction']) symlinkSync(program, join(hooks, hook));
  for (const [key, setting] of Object.entries({ 'core.fsmonitor': program, 'diff.external': program, 'diff.fixture.textconv': program })) git(value.source, 'config', key, setting);
  writeFileSync(join(value.source, '.git/info/attributes'), '*.txt diff=fixture\n');
  rmSync(ran, { force: true });
  change(value, { 'app.txt': 'after\n', 'new.txt': 'new\n' });
  const { integration } = (await apply(value)).body;
  const saved = await send(value, 'save-source', { integrationId: integration.id });
  assert.equal(saved.body.integration.sourceSaved, true);
  assert.equal(existsSync(ran), false, existsSync(ran) ? readFileSync(ran, 'utf8') : '');
});

test('a change already saved to the source cannot be released as if it never happened', async () => {
  const value = fixture();
  change(value, { 'app.txt': 'after\n' });
  const { integration } = (await apply(value)).body;
  assert.equal((await send(value, 'save-source', { integrationId: integration.id })).status, 200);
  await assertRefused(send(value, 'release-integration', { integrationId: integration.id }), /already been saved/);
  assert.equal(git(value.source, 'show', 'HEAD:app.txt'), 'after\n');
});
