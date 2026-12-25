// What the board gives an agent and what it takes from one, through the running server and a fake agent runner.
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { startServer } from '../tests/harness.mjs';

const data = mkdtempSync(join(tmpdir(), 'dogfood-board-guards-'));
const checkout = join(data, 'checkout'), sessions = join(data, 'sessions'), runner = join(data, 'pal');
const git = (directory, ...args) => execFileSync('git', ['-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.test', '-C', directory, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
mkdirSync(checkout); mkdirSync(sessions);
git(checkout, 'init', '-q'); writeFileSync(join(checkout, 'app.txt'), 'before\n'); git(checkout, 'add', '.'); git(checkout, 'commit', '-qm', 'Fixture');

// Starts a worktree like the real runner, and keeps the environment it was given.
writeFileSync(runner, `#!/usr/bin/env node
const fs = require('node:fs'), path = require('node:path'), { execFileSync } = require('node:child_process');
const args = process.argv.slice(2), option = name => args[args.indexOf(name) + 1], home = ${JSON.stringify(sessions)};
const name = args[0] === 'start' ? option('-n') : args[1], file = path.join(home, name + '.json');
if (args[0] === 'start') {
  const cwd = path.join(home, name);
  execFileSync('git', ['-C', option('-C'), 'worktree', 'add', cwd, option('--worktree')], { stdio: 'ignore' });
  fs.writeFileSync(path.join(home, name + '.env'), JSON.stringify(process.env));
  fs.writeFileSync(file, JSON.stringify({ name, cwd, status: 'running', turns: [{ n: 1, status: 'running' }] }));
  console.log(JSON.stringify({ session: name, turn: 1, status: 'running' }));
} else {
  const session = JSON.parse(fs.readFileSync(file, 'utf8'));
  console.log(JSON.stringify(args[0] === 'read' ? { session: name, status: session.status, turn: session.turns.at(-1), reply: session.reply } : session));
}
`, { mode: 0o700 });

// As if the person started Dogfood from a terminal that itself belongs to an agent with rights of its own.
Object.assign(process.env, { DOGFOOD_DATA: data, DOGFOOD_PAL_BIN: runner, PAL_SESSION: 'outer', PAL_ROLE: 'lead', PAL_DEPTH: '1', PAL_CAN_DELEGATE: '1' });
delete process.env.DOGFOOD_NATIVE_REQUEST;
const { createProject } = await import('../lib/store.mjs');
createProject({ id: 'shop', name: 'Shop', checkout });
const server = await startServer(data);
after(() => { server.stop(); rmSync(data, { recursive: true, force: true }); });

async function send(path, body) {
  const options = body ? { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: server.url }, body: JSON.stringify(body) } : {};
  const response = await fetch(`${server.url}/api/projects/shop/board${path}`, options);
  return { status: response.status, body: await response.json() };
}
const card = async id => (await send('')).body.cards.find(item => item.id === id);

async function until(id, ready) {
  for (let attempt = 0; attempt < 600; attempt += 1) {
    const current = await card(id);
    if (ready(current)) return current;
    await new Promise(resolve => setTimeout(resolve, 50));
  }
  assert.fail(`The request never got there: ${JSON.stringify(await card(id))}`);
}

async function runningRequest() {
  const { status, body } = await send('/cards', { title: 'Improve the greeting', request: 'Add a clear greeting.', backend: 'codex', start: true });
  assert.equal(status, 201, JSON.stringify(body));
  return until(body.id, item => item.status === 'running' && item.checkout);
}

function finishTurn({ session }, reply) {
  const file = join(sessions, `${session}.json`), state = JSON.parse(readFileSync(file, 'utf8'));
  writeFileSync(`${file}.new`, JSON.stringify({ ...state, status: 'done', turns: [{ n: 1, status: 'done' }], reply }));
  renameSync(`${file}.new`, file);
}

test('an agent is started without its operator’s rights and cannot apply or save its own work', async () => {
  const request = await runningRequest();
  const given = JSON.parse(readFileSync(join(sessions, `${request.session}.env`), 'utf8'));
  assert.deepEqual(Object.keys(given).filter(key => key.startsWith('PAL_')), []);
  writeFileSync(join(request.checkout, 'app.txt'), 'after\n');
  finishTurn(request, 'Done.');
  await until(request.id, item => item.status === 'review');
  const { fingerprint } = (await send(`/cards/${request.id}/diff`)).body;
  const input = join(data, 'reviewed.json');
  for (const [action, value] of [['integrate', { fingerprint }], ['save-source', { integrationId: 'any' }], ['release-integration', { integrationId: 'any' }]]) {
    writeFileSync(input, JSON.stringify(value));
    // Outside its worktree only the environment says that this is the agent.
    const answer = spawnSync(process.execPath, [join(import.meta.dirname, '../bin/dogfood.mjs'), 'board', action, request.id, '--project', 'shop', '--input', input], { cwd: tmpdir(), env: given, encoding: 'utf8' });
    assert.notEqual(answer.status, 0, `${action}: ${answer.stdout}`);
    assert.match(answer.stderr, /explicit operator action/, action);
  }
  assert.equal(git(checkout, 'status', '--porcelain'), '');
});

test('nothing is applied, saved or released while the agent is still working', async () => {
  const request = await runningRequest();
  writeFileSync(join(request.checkout, 'app.txt'), 'half finished\n');
  const { fingerprint } = (await send(`/cards/${request.id}/diff`)).body;
  for (const [action, value] of [['integrate', { fingerprint }], ['save-source', { integrationId: 'any' }], ['release-integration', { integrationId: 'any' }]]) {
    const { status, body } = await send(`/cards/${request.id}/${action}`, value);
    assert.equal(status, 409, action);
    assert.match(body.error, /Wait for all running and queued work/, action);
  }
  assert.equal(readFileSync(join(checkout, 'app.txt'), 'utf8'), 'before\n');
});

test('a key in an agent’s reply is neither stored nor shown', async () => {
  // Built from parts, so this file holds nothing that looks like a key.
  const keys = [`sk-${'a1'.repeat(12)}`, `ghp_${'b2'.repeat(12)}`, `person:${'c3'.repeat(6)}@`];
  const request = await runningRequest();
  finishTurn(request, `Used ${keys[0]} and ${keys[1]} against https://${keys[2]}api.example.test/v1.`);
  const done = await until(request.id, item => item.status === 'review');
  assert.match(done.result, /Used \[redacted\] and \[redacted\] against https:\/\/\[redacted\]@api\.example\.test/);
  const stored = readFileSync(join(data, 'agent-board/shop.json'), 'utf8');
  for (const key of keys) assert.ok(!stored.includes(key) && !JSON.stringify(done).includes(key), 'a key is kept');
});
