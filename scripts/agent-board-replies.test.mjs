// What a person reads on a card, from what the agent command really printed. The agent command itself is a stand-in.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';

const data = mkdtempSync(join(tmpdir(), 'dogfood-replies-'));
const checkout = join(data, 'checkout'), sessions = join(data, 'sessions'), pal = join(data, 'pal');
Object.assign(process.env, { DOGFOOD_DATA: data, DOGFOOD_PAL_BIN: pal, FAKE_PAL_HOME: sessions });
const git = (...args) => execFileSync('git', ['-C', checkout, ...args], { stdio: 'ignore' });
mkdirSync(checkout); mkdirSync(sessions);
git('init', '-q'); writeFileSync(join(checkout, 'app.txt'), 'original\n'); git('add', '.');
git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.test', 'commit', '-qm', 'initial');
writeFileSync(pal, `#!/usr/bin/env node
const fs = require('node:fs'), path = require('node:path'), args = process.argv.slice(2), option = key => args[args.indexOf(key) + 1];
const name = args[0] === 'start' ? option('-n') : args[1], file = path.join(process.env.FAKE_PAL_HOME, name + '.json');
if (args[0] === 'start') {
  const cwd = path.join(process.env.FAKE_PAL_HOME, name);
  require('node:child_process').execFileSync('git', ['-C', option('-C'), 'worktree', 'add', cwd, option('--worktree')], { stdio: 'ignore' });
  fs.writeFileSync(file, JSON.stringify({ name, cwd, status: 'running', turns: [{ n: 1, status: 'running' }] }));
  console.log(JSON.stringify({ session: name, turn: 1, status: 'running' }));
} else {
  const meta = JSON.parse(fs.readFileSync(file, 'utf8'));
  const bytes = Buffer.from(JSON.stringify(args[0] === 'read' ? { session: name, status: meta.status, turn: meta.turns.at(-1), reply: meta.reply } : { ...meta, reply: undefined }));
  // A pipe delivers a long reply in pieces that end anywhere; here the first piece ends inside the first accented character.
  const cut = bytes.findIndex(byte => byte > 127) + 1;
  process.stdout.write(bytes.subarray(0, cut)); setTimeout(() => process.stdout.write(bytes.subarray(cut)), cut ? 300 : 0);
}
`, { mode: 0o700 });
const { createProject } = await import('../lib/store.mjs');
const { agentBoard, createAgentCard, dispatchAgentBoard } = await import('../lib/agent-board.mjs');
createProject({ id: 'shop', name: 'Shop', checkout });
after(() => rmSync(data, { recursive: true, force: true }));

const card = id => agentBoard('shop').cards.find(item => item.id === id);
const start = () => createAgentCard('shop', { title: 'Change it', request: 'Change it.', backend: 'codex', start: true });
async function until(ready) {
  const deadline = Date.now() + 30_000;
  while (Date.now() < deadline) { await dispatchAgentBoard('shop'); if (ready()) return; await new Promise(done => setTimeout(done, 20)); }
  assert.fail('The card did not get there');
}
async function answered(reply) {
  const { id, session } = start();
  await until(() => card(id).checkout);
  const file = join(sessions, `${session}.json`), meta = JSON.parse(readFileSync(file, 'utf8'));
  writeFileSync(file, JSON.stringify({ ...meta, status: 'done', turns: [{ n: 1, status: 'done' }], reply }));
  await until(() => card(id).status !== 'running');
  return card(id);
}

test('a start that Git refuses says why on the card', async () => {
  git('branch', 'dogfood');
  try {
    const { id } = start();
    await until(() => card(id).status === 'attention');
    assert.match(card(id).error, /refs\/heads\/dogfood/);
  } finally { git('branch', '-D', 'dogfood'); }
});

test('a question the agent left out of "decision" still waits for the person, with its text', async () => {
  const packet = { status: 'needs_input', summary: 'Which account should checkout use?', decision: null, checks: [] };
  const asked = await answered(`\`\`\`dogfood-result\n${JSON.stringify(packet)}\n\`\`\``);
  assert.equal(asked.status, 'attention');
  assert.equal(asked.comments.at(-1).outcome.decision, 'Which account should checkout use?');
});

test('a reply keeps every character, also where the output of the agent command is split', async () => {
  const { comments } = await answered('Größe geändert: 日本語');
  assert.match(JSON.stringify(comments), /Größe geändert: 日本語/);
});
