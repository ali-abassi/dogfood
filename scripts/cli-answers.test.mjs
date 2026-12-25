import assert from 'node:assert/strict';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { after, test } from 'node:test';

const directory = realpathSync(mkdtempSync(join(tmpdir(), 'dogfood-cli-answers-')));
const checkout = join(directory, 'shop');
const env = { ...process.env, DOGFOOD_DATA: join(directory, 'data'), DOGFOOD_AGENT: 'worker' };
for (const key of ['DOGFOOD_PROJECT', 'DOGFOOD_NATIVE_REQUEST', 'DOGFOOD_REQUEST_ID']) delete env[key];
after(() => rmSync(directory, { recursive: true, force: true }));
mkdirSync(join(checkout, 'docs/plans'), { recursive: true });
writeFileSync(join(checkout, 'docs/plans/2026-01-01-launch.md'), '# Launch\n');
execFileSync('git', ['-C', checkout, 'init', '-q']);
execFileSync('git', ['-C', checkout, 'add', '.']);
execFileSync('git', ['-C', checkout, '-c', 'user.name=Test', '-c', 'user.email=test@example.com', 'commit', '-qm', 'baseline']);

function dogfood(args, input, node = []) {
  const run = spawnSync(process.execPath, [...node, resolve('bin/dogfood.mjs'), ...args, '--json'], { cwd: checkout, env, encoding: 'utf8', input: JSON.stringify(input) });
  return { status: run.status, stderr: run.stderr, answer: run.stdout && JSON.parse(run.stdout) };
}
dogfood(['init', '--id', 'shop']);

test('a link that leads nowhere does not stop the handoff', () => {
  symlinkSync('/nonexistent/place', join(checkout, 'latest-build'));
  symlinkSync('loop', join(checkout, 'loop'));
  symlinkSync('/nonexistent/plan.md', join(checkout, 'docs/plans/2026-02-02-gone.md'));
  for (const command of ['context', 'next']) {
    const { status, stderr, answer } = dogfood([command]);
    assert.equal(status, 0, stderr);
    assert.equal(answer.docs.plan, 'docs/plans/2026-01-01-launch.md');
  }
});

test('a saved change exits 0 even when the last check failed, and a failed check exits 1', () => {
  dogfood(['task', 'add', '--input', '-'], { id: 'pay', title: 'Pay', outcome: 'A visitor can pay.', checks: [{ id: 'fails', command: ['false'] }] });
  dogfood(['task', 'claim', 'pay']);
  assert.equal(dogfood(['verify', 'pay']).status, 1);
  const updated = dogfood(['task', 'update', 'pay', '--input', '-'], { handoff: 'The card form is next.' });
  assert.equal(updated.answer.handoff, 'The card form is next.');
  assert.equal(updated.status, 0);
  assert.equal(dogfood(['task', 'claim', 'pay']).status, 0, 'claiming your own task again is safe');
});

test('a scan or a test run that did not succeed exits 1', () => {
  const program = (path, source) => { mkdirSync(join(path, '..'), { recursive: true }); writeFileSync(path, `#!/usr/bin/env node\n${source}\n`, { mode: 0o700 }); };
  program(join(directory, 'bin/agent-browser'), `const refused = process.argv.some(value => value.startsWith('http'));
console.log(JSON.stringify(refused ? { success: false, error: 'net::ERR_CONNECTION_REFUSED' } : { success: true, data: {} }));`);
  program(join(checkout, 'node_modules/.bin/vitest'), 'process.exit(1);');
  env.PATH = `${join(directory, 'bin')}:${env.PATH}`;
  mkdirSync(join(checkout, 'src'));
  writeFileSync(join(checkout, 'src/home.test.ts'), '');
  dogfood(['attach-url', 'http://127.0.0.1:9']);
  const tests = [{ id: 'home', label: 'Home', file: 'src/home.test.ts', reason: 'Home has to open for a visitor.' }];
  dogfood(['tool', 'dogfood_register_page', '--input', '-'], { project: 'shop', page: { id: 'home', name: 'Home', group: 'Public', route: '/', features: [{ id: 'read', name: 'Read the page' }], tests, untestedNote: 'Nothing else was checked.' } });
  const scan = dogfood(['scan']);
  assert.deepEqual(scan.answer?.failed?.map(item => item.page), ['home'], scan.stderr);
  assert.equal(scan.status, 1);
  const run = dogfood(['tool', 'dogfood_run_tests', '--input', '-'], { project: 'shop', page: 'home' });
  assert.notEqual(run.answer?.run?.status, 'passed', run.stderr);
  assert.equal(run.status, 1);
});

test('a request whose task checks failed exits 1', () => {
  const git = (...args) => execFileSync('git', ['-C', checkout, ...args], { encoding: 'utf8' }).trim();
  const request = dogfood(['board', 'create', '--input', '-'], { title: 'Refund', request: 'Add refunds.', backend: 'codex' }).answer;
  const owner = `request:${request.id}`;
  dogfood(['task', 'add', '--input', '-'], { id: 'refund', title: 'Refund', outcome: 'A visitor gets money back.', checks: [{ id: 'fails', command: ['false'] }] });
  dogfood(['task', 'claim', 'refund', '--agent', owner]);
  const worktree = join(directory, 'request'), file = join(env.DOGFOOD_DATA, 'agent-board/shop.json');
  git('worktree', 'add', '-q', worktree, '-b', 'request');
  const board = JSON.parse(readFileSync(file, 'utf8'));
  Object.assign(board.cards[0], { status: 'review', taskId: 'refund', checkout: worktree, baseRevision: git('rev-parse', 'HEAD'), turn: 1, seenTurn: 1 });
  writeFileSync(file, JSON.stringify(board));
  const verified = dogfood(['board', 'verify-task', request.id]);
  assert.match(verified.answer?.comments?.at(-1).text ?? verified.stderr, /did not pass/);
  assert.equal(verified.status, 1);
});

test('doctor asks for the Node version package.json asks for', () => {
  const as = version => ['--import', `data:text/javascript,Object.defineProperty(process,"versions",{value:{...process.versions,node:"${version}"}})`];
  assert.equal(dogfood(['doctor'], undefined, as('22.11.0')).answer.node.ok, false);
  assert.equal(dogfood(['doctor'], undefined, as('22.12.0')).answer.node.ok, true);
});

async function until(condition, label) {
  for (const deadline = Date.now() + 10_000; !condition();) {
    assert.ok(Date.now() < deadline, label);
    await new Promise(done => setTimeout(done, 50));
  }
}

test('Ctrl-C on a verification stops its check too and records nothing', async () => {
  const started = join(directory, 'started');
  dogfood(['task', 'add', '--input', '-'], { id: 'slow', title: 'Slow', outcome: 'It ends.', checks: [{ id: 'waits', command: ['sh', '-c', `echo $$ > '${started}'; exec sleep 30`] }] });
  dogfood(['task', 'claim', 'slow']);
  const verify = spawn(process.execPath, [resolve('bin/dogfood.mjs'), 'verify', 'slow'], { cwd: checkout, env, stdio: 'ignore' });
  const closed = new Promise(done => verify.once('close', (code, signal) => done(signal)));
  await until(() => existsSync(started) && readFileSync(started, 'utf8').trim(), 'the check starts');
  verify.kill('SIGINT');
  assert.equal(await closed, 'SIGINT');
  const check = Number(readFileSync(started, 'utf8'));
  await until(() => { try { process.kill(check, 0); return false; } catch { return true; } }, 'the check stops');
  assert.equal(dogfood(['context']).answer.claimed.find(task => task.id === 'slow').receipt, null);
});

test('the handoff asks Git about the source once', () => {
  const git = execFileSync('sh', ['-c', 'command -v git'], { encoding: 'utf8' }).trim();
  const programs = join(directory, 'counted'), log = join(directory, 'git.log');
  mkdirSync(programs);
  writeFileSync(join(programs, 'git'), `#!/bin/sh\necho "$*" >> '${log}'\nexec '${git}' "$@"\n`, { mode: 0o700 });
  const usual = env.PATH;
  env.PATH = `${programs}:${usual}`;
  const { answer } = dogfood(['context', '--project', 'shop']);
  env.PATH = usual;
  assert.ok(answer.project.checkoutFingerprint);
  const calls = readFileSync(log, 'utf8').trim().split('\n');
  assert.equal(calls.length, 3, calls.join('\n'));
});
