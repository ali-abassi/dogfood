// Apply and Save against real repositories set up the way people have them: their own Git settings, name, worktrees and habits.
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';

const data = mkdtempSync(join(tmpdir(), 'dogfood-board-git-'));
const gitConfig = join(data, 'gitconfig');
Object.assign(process.env, { DOGFOOD_DATA: data, GIT_CONFIG_GLOBAL: gitConfig, GIT_CONFIG_NOSYSTEM: '1' });
const { initProject } = await import('../lib/project-init.mjs');
const { inspectAgentChanges } = await import('../lib/agent-changes.mjs');
const { validateSessionCheckout } = await import('../lib/agent-session.mjs');
const { integrateAgentCard, saveAgentCardSource, startAgentBoardDispatcher } = await import('../lib/agent-board.mjs');
after(() => rmSync(data, { recursive: true, force: true }));

let count = 0;
const person = '[user]\n\tname = Sam Example\n\temail = sam@example.test\n';
function settings(more = '') { writeFileSync(gitConfig, `${person}${more}`); }
function git(directory, ...args) { return execFileSync('git', ['-C', directory, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }); }
function write(directory, files) {
  for (const [name, text] of Object.entries(files)) { mkdirSync(join(directory, name, '..'), { recursive: true }); writeFileSync(join(directory, name), text); }
}
// A repository with the same file in two folders, and a request whose agent worked in its own worktree.
function request(files = {}) {
  settings();
  const id = `project-${++count}`, source = join(data, id), checkout = join(data, `${id}-worktree`), branch = `${id}-branch`;
  mkdirSync(source); git(source, 'init', '-q');
  write(source, { 'app.txt': 'before\n', 'src/app.txt': 'before\n', ...files });
  git(source, 'add', '.'); git(source, 'commit', '-qm', 'Fixture');
  const baseRevision = git(source, 'rev-parse', 'HEAD').trim();
  git(source, 'worktree', 'add', '-q', '-b', branch, checkout);
  initProject({ id, name: 'Shop', checkout: source });
  const card = { id: 'card-1', title: 'Change it', request: 'Change it.', checkout, branch, baseRevision, status: 'review', backend: 'codex', comments: [], pending: [] };
  mkdirSync(join(data, 'agent-board'), { recursive: true });
  writeFileSync(join(data, 'agent-board', `${id}.json`), JSON.stringify({ version: 1, projectId: id, cards: [card] }));
  return { id, source, checkout, card };
}
function apply(value) {
  const review = inspectAgentChanges(value.id, value.card);
  assert.equal(review.integration.available, true, review.integration.reason);
  value.card = integrateAgentCard(value.id, 'card-1', { fingerprint: review.fingerprint });
  return review;
}
function save(value) { return saveAgentCardSource(value.id, 'card-1', { integrationId: value.card.integration.id }).integration; }
function saved(value, name) { return git(value.source, 'show', `HEAD:${name}`); }

const hostile = {
  'diff.noprefix': '[diff]\n\tnoprefix = true\n',
  'colors, context, whitespace, external diff, signing and hooks': `[color]\n\tui = always\n\tdiff = always\n[diff]\n\tcontext = 0\n\tmnemonicPrefix = true\n\texternal = false\n\tignoreSubmodules = all\n[apply]\n\twhitespace = fix\n\tignoreWhitespace = change\n[commit]\n\tgpgsign = true\n[core]\n\thooksPath = ${join(data, 'hooks')}\n\tquotepath = false\n[status]\n\tshowUntrackedFiles = no\n`,
};
for (const [name, config] of Object.entries(hostile)) {
  test(`the reviewed file is the one that changes, whatever the person set: ${name}`, () => {
    const value = request({ 'src/list.txt': 'one\ntwo\nthree\nfour\nfive\n' });
    write(value.checkout, { 'src/app.txt': 'after \n', 'src/new.txt': 'new\n', 'src/list.txt': 'one\ntwo\nTHREE\nfour\nfive\n', 'src/größe.txt': 'neu\n' });
    settings(config); mkdirSync(join(data, 'hooks'), { recursive: true });
    for (const hook of ['reference-transaction', 'pre-commit', 'post-index-change']) writeFileSync(join(data, 'hooks', hook), '#!/bin/sh\nexit 1\n', { mode: 0o755 });
    apply(value);
    assert.equal(readFileSync(join(value.source, 'app.txt'), 'utf8'), 'before\n');
    assert.equal(readFileSync(join(value.source, 'src/app.txt'), 'utf8'), 'after \n');
    const receipt = save(value);
    settings();
    assert.equal(receipt.sourceSaved, true); assert.equal(receipt.continuationReady, true);
    assert.equal(git(value.source, 'ls-tree', '-r', '-z', '--name-only', 'HEAD').split('\0').filter(Boolean).join(), 'app.txt,src/app.txt,src/größe.txt,src/list.txt,src/new.txt');
    assert.equal(saved(value, 'app.txt'), 'before\n'); assert.equal(saved(value, 'src/app.txt'), 'after \n');
    assert.equal(git(value.source, 'status', '--porcelain'), '');
  });
}

test('the saved commit carries the name and address the person set for all their repositories', () => {
  const value = request(); write(value.checkout, { 'app.txt': 'after\n' });
  apply(value); save(value);
  assert.equal(git(value.source, 'log', '-1', '--format=%an <%ae> %cn <%ce>').trim(), 'Sam Example <sam@example.test> Sam Example <sam@example.test>');
  const other = request(); write(other.checkout, { 'app.txt': 'after\n' });
  apply(other); writeFileSync(gitConfig, ''); save(other);
  assert.equal(git(other.source, 'log', '-1', '--format=%an <%ae>').trim(), 'Dogfood <local@dogfood.invalid>');
});

test('a worktree folder that was deleted by hand does not break other requests, and a missing one of its own is explained', () => {
  const value = request(), other = join(data, `${value.id}-other`);
  git(value.source, 'worktree', 'add', '-q', '-b', `${value.id}-other`, other); renameSync(other, `${other}-moved`);
  validateSessionCheckout(value.card, { cwd: value.checkout }, value.source);
  write(value.checkout, { 'app.txt': 'after\n' });
  apply(value); assert.equal(save(value).sourceSaved, true);
  const gone = request(); renameSync(gone.checkout, `${gone.checkout}-moved`);
  assert.throws(() => inspectAgentChanges(gone.id, gone.card), error => error.status === 409 && /worktree folder of this request is gone/.test(error.message));
  renameSync(gone.source, `${gone.source}-moved`);
  assert.throws(() => inspectAgentChanges(gone.id, gone.card), error => error.status === 409 && /source folder of this project is not at/.test(error.message));
});

test('variables that Git sets for its own hooks do not point the board at another repository', () => {
  const value = request(), other = request(); write(value.checkout, { 'app.txt': 'after\n' });
  process.env.GIT_DIR = join(other.source, '.git');
  try { assert.equal(inspectAgentChanges(value.id, value.card).files[0].path, 'app.txt'); }
  finally { delete process.env.GIT_DIR; }
});

const habits = {
  'moved a file with git and edited it': value => { git(value.checkout, 'mv', 'src/app.txt', 'src/main.txt'); write(value.checkout, { 'src/main.txt': 'moved and edited\n' }); return ['src/main.txt', 'moved and edited\n']; },
  'staged a file and edited it again': value => { write(value.checkout, { 'app.txt': 'draft\n' }); git(value.checkout, 'add', 'app.txt'); write(value.checkout, { 'app.txt': 'final\n' }); return ['app.txt', 'final\n']; },
  'committed its work': value => { write(value.checkout, { 'app.txt': 'committed\n' }); git(value.checkout, 'commit', '-qam', 'Agent commit'); return ['app.txt', 'committed\n']; },
  'removed a file with git and wrote it again': value => { git(value.checkout, 'rm', '-q', 'app.txt'); write(value.checkout, { 'app.txt': 'rewritten\n' }); return ['app.txt', 'rewritten\n']; },
};
for (const [habit, work] of Object.entries(habits)) {
  test(`a request can be applied, saved and continued after its agent ${habit}`, () => {
    const value = request(), agentHead = () => git(value.checkout, 'rev-parse', 'HEAD').trim();
    const [name, text] = work(value), own = agentHead();
    apply(value);
    const receipt = save(value);
    assert.equal(receipt.continuationReady, true); assert.equal(saved(value, name), text);
    assert.equal(agentHead(), receipt.savedRevision); assert.equal(git(value.checkout, 'status', '--porcelain'), '');
    assert.match(git(value.checkout, 'reflog', '--format=%H'), new RegExp(own), 'the agent\'s own commit stays reachable');
  });
}

test('a change that the patch cannot show is withheld instead of offered', () => {
  const kept = request({ 'local.txt': 'keep me\n' });
  git(kept.checkout, 'rm', '-q', '--cached', 'local.txt'); write(kept.checkout, { '.gitignore': 'local.txt\n' });
  const review = inspectAgentChanges(kept.id, kept.card);
  assert.match(review.files.find(file => file.path === 'local.txt').omittedReason, /stopped tracking this file/);
  assert.equal(review.integration.available, false);
  // A "-diff" attribute hides the lines from a plain diff; the review and the patch still carry them.
  const quiet = request({ '.gitattributes': '*.lock -diff\n', 'deps.lock': 'one\n' });
  write(quiet.checkout, { 'deps.lock': 'two\n' });
  assert.match(apply(quiet).files[0].patch, /-one\n\+two/); save(quiet);
  assert.equal(saved(quiet, 'deps.lock'), 'two\n');
});

test('work of the person that Git was told to overlook is refused with a reason and never overwritten', () => {
  const value = request(); write(value.checkout, { 'app.txt': 'after\n' });
  git(value.source, 'update-index', '--assume-unchanged', 'app.txt'); write(value.source, { 'app.txt': 'my own local value\n' });
  const { fingerprint } = inspectAgentChanges(value.id, value.card);
  assert.throws(() => integrateAgentCard(value.id, 'card-1', { fingerprint }), error => error.status === 409 && /app\.txt/.test(error.message));
  assert.equal(readFileSync(join(value.source, 'app.txt'), 'utf8'), 'my own local value\n');
});

test('an ignored file of the person where the change needs a folder is refused with a reason and kept', () => {
  const value = request({ '.gitignore': 'cache\n' }); write(value.source, { cache: 'my own notes\n' });
  write(value.checkout, { '.gitignore': '\n', 'cache/x.txt': 'from the agent\n' });
  const { fingerprint } = inspectAgentChanges(value.id, value.card);
  assert.throws(() => integrateAgentCard(value.id, 'card-1', { fingerprint }), error => error.status === 409 && /in the place of a folder/.test(error.message));
  assert.equal(readFileSync(join(value.source, 'cache'), 'utf8'), 'my own notes\n');
});

function indexLock(directory) { return `${git(directory, 'rev-parse', '--path-format=absolute', '--git-path', 'index').trim()}.lock`; }
test('index locks left by a server that was killed during a save are cleared, those of a running Git command are kept', () => {
  const value = request(); write(value.checkout, { 'app.txt': 'after\n' }); apply(value);
  const ended = spawnSync(process.execPath, ['-e', '']).pid;
  for (const directory of [value.source, value.checkout]) writeFileSync(indexLock(directory), `dogfood ${ended}\n`);
  startAgentBoardDispatcher()();
  git(value.source, 'add', 'app.txt');
  for (const directory of [value.source, value.checkout]) writeFileSync(indexLock(directory), `dogfood ${ended}\n`);
  assert.equal(save(value).continuationReady, true);
  assert.equal(existsSync(indexLock(value.source)), false);
});

test('Ctrl-C in the middle of a save finishes it, records it and leaves no lock behind', () => {
  const value = request(); write(value.checkout, { 'app.txt': 'after\n' }); apply(value);
  // A git that presses Ctrl-C for the person right after the commit has become the branch head.
  const bin = join(data, 'bin'), real = execFileSync('which', ['git'], { encoding: 'utf8' }).trim();
  mkdirSync(bin, { recursive: true });
  writeFileSync(join(bin, 'git'), `#!/bin/sh\n'${real}' "$@"\ncode=$?\ncase "$*" in *update-ref*) kill -INT $PPID;; esac\nexit $code\n`); chmodSync(join(bin, 'git'), 0o755);
  const program = `const { saveAgentCardSource } = await import(${JSON.stringify(new URL('../lib/agent-board.mjs', import.meta.url).href)});saveAgentCardSource(${JSON.stringify(value.id)}, 'card-1', { integrationId: ${JSON.stringify(value.card.integration.id)} });setInterval(() => {}, 1000);`;
  const run = spawnSync(process.execPath, ['--input-type=module', '-e', program], { encoding: 'utf8', timeout: 60_000, env: { ...process.env, PATH: `${bin}:${process.env.PATH}` } });
  assert.equal(run.signal, 'SIGINT', run.stderr);
  const [card] = JSON.parse(readFileSync(join(data, 'agent-board', `${value.id}.json`), 'utf8')).cards;
  assert.equal(card.integration.sourceSaved, true); assert.equal(card.integration.savedRevision, git(value.source, 'rev-parse', 'HEAD').trim());
  assert.equal(existsSync(indexLock(value.source)), false); assert.equal(existsSync(indexLock(value.checkout)), false);
});
