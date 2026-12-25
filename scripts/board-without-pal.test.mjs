// What a new user has: no pal. Requests save, starting explains itself, and the request can be handed to another agent.
import assert from 'node:assert/strict';
import { execFileSync, execSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';

const data = mkdtempSync(join(tmpdir(), "dogfood no pal's-"));
after(() => rmSync(data, { recursive: true, force: true }));
process.env.DOGFOOD_DATA = data;
process.env.DOGFOOD_PAL_BIN = join(data, 'missing');
const git = (...args) => execFileSync('git', ['-C', data, ...args], { stdio: 'ignore' });
git('init', '-q');
writeFileSync(join(data, 'app.txt'), 'original\n');
git('add', 'app.txt'); git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.test', 'commit', '-qm', 'Fixture');
const store = await import('../lib/store.mjs');
const board = await import('../lib/agent-board.mjs');
store.createProject({ id: 'new-user', name: 'New user', checkout: data });

test('without pal, a request saves, starting names the way forward, and that command works', () => {
  const card = board.createAgentCard('new-user', { title: 'Greeting', request: 'Add a clear greeting.', backend: 'claude', intent: 'discovery' });
  assert.equal(card.status, 'todo');
  assert.throws(() => board.runAgentCard('new-user', card.id), /not publicly available yet.*board show CARD/);
  for (const agent of board.agentBoard('new-user').agents) { assert.equal(agent.available, false); assert.doesNotMatch(agent.reason, /install/i); }
  const { DOGFOOD_DATA, ...elsewhere } = process.env;
  const shown = execSync(`${board.agentBoard('new-user').command} board show ${card.id} --project new-user`, { cwd: tmpdir(), env: elsewhere, encoding: 'utf8' });
  assert.match(shown, /Add a clear greeting/);
});
