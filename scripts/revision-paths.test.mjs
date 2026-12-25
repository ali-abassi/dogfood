import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, truncateSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { after, test } from 'node:test';
import { checkoutRevision } from '../lib/revision.mjs';

const directory = realpathSync(mkdtempSync(join(tmpdir(), 'dogfood-revision-paths-')));
after(() => rmSync(directory, { recursive: true, force: true }));

function git(checkout, ...args) {
  return execFileSync('git', ['-C', checkout, '-c', 'user.name=Test', '-c', 'user.email=test@example.com', ...args], { stdio: 'pipe' });
}

function commit(checkout, message) { git(checkout, 'add', '-A'); git(checkout, 'commit', '-qm', message); }

function repository(name) {
  const checkout = join(directory, name);
  mkdirSync(join(checkout, 'lib'), { recursive: true });
  git(checkout, 'init', '-q');
  for (const [file, content] of [['app.txt', 'one\n'], ['notes', 'notes\n'], ['lib/part.txt', 'part\n']]) writeFileSync(join(checkout, file), content);
  symlinkSync('lib', join(checkout, 'shortcut'));
  commit(checkout, 'baseline');
  return checkout;
}

function known(checkout, label) {
  const { fingerprint } = checkoutRevision(checkout);
  assert.ok(fingerprint, `${label}: the source is still known`);
  return fingerprint;
}

// Each case puts something Git lists but does not describe into a checkout, then changes it.
const cases = {
  'a separate repository inside': {
    put(checkout) { git(directory, 'clone', '-q', repository('library'), join(checkout, 'vendor')); },
    change: checkout => writeFileSync(join(checkout, 'vendor/app.txt'), 'edited\n'),
  },
  'a commit in a separate repository inside': {
    put(checkout) { git(directory, 'clone', '-q', repository('other-library'), join(checkout, 'vendor')); },
    change(checkout) { git(join(checkout, 'vendor'), 'commit', '-q', '--allow-empty', '-m', 'next'); },
  },
  'a repository inside with no commit yet': {
    put(checkout) { mkdirSync(join(checkout, 'draft')); git(join(checkout, 'draft'), 'init', '-q'); writeFileSync(join(checkout, 'draft/new.txt'), 'one\n'); },
    change: checkout => writeFileSync(join(checkout, 'draft/new.txt'), 'two\n'),
  },
  'a tracked file replaced by a folder': {
    put(checkout) { rmSync(join(checkout, 'notes')); mkdirSync(join(checkout, 'notes')); writeFileSync(join(checkout, 'notes/first.txt'), 'one\n'); },
    change: checkout => writeFileSync(join(checkout, 'notes/first.txt'), 'two\n'),
  },
  'a tracked folder replaced by a file': {
    put(checkout) { rmSync(join(checkout, 'lib'), { recursive: true }); writeFileSync(join(checkout, 'lib'), 'one\n'); },
    change: checkout => writeFileSync(join(checkout, 'lib'), 'two\n'),
  },
  'a tracked link replaced by a folder': {
    put(checkout) { rmSync(join(checkout, 'shortcut')); mkdirSync(join(checkout, 'shortcut')); writeFileSync(join(checkout, 'shortcut/first.txt'), 'one\n'); },
    change: checkout => writeFileSync(join(checkout, 'shortcut/first.txt'), 'two\n'),
  },
  'a file this user cannot read': {
    put(checkout) { writeFileSync(join(checkout, 'locked.txt'), 'one\n'); chmodSync(join(checkout, 'locked.txt'), 0); },
    change(checkout) { const file = join(checkout, 'locked.txt'); chmodSync(file, 0o600); writeFileSync(file, 'longer\n'); chmodSync(file, 0); },
  },
  'a file too big to load': {
    put(checkout) { writeFileSync(join(checkout, 'video.bin'), ''); truncateSync(join(checkout, 'video.bin'), 3 * 2 ** 30); },
    change: checkout => truncateSync(join(checkout, 'video.bin'), 3 * 2 ** 30 + 1),
  },
};

for (const [label, { put, change }] of Object.entries(cases)) {
  test(`the source stays known with ${label}, and changing it counts`, () => {
    const checkout = repository(label.replaceAll(' ', '-'));
    const before = known(checkout, 'before');
    put(checkout);
    const added = known(checkout, 'added');
    assert.notEqual(added, before);
    change(checkout);
    assert.notEqual(known(checkout, 'changed'), added);
  });
}

test('another worktree of the same project never touches this checkout\'s evidence', () => {
  const checkout = repository('shop'), worktree = join(checkout, '.claude/worktrees/feature');
  const env = { ...process.env, DOGFOOD_DATA: join(directory, 'data') };
  for (const key of ['DOGFOOD_PROJECT', 'DOGFOOD_NATIVE_REQUEST', 'DOGFOOD_REQUEST_ID']) delete env[key];
  const dogfood = (args, input) => spawnSync(process.execPath, [resolve('bin/dogfood.mjs'), ...args, '--agent', 'worker', '--json'], { cwd: checkout, env, encoding: 'utf8', input: JSON.stringify(input) });
  dogfood(['init', '--id', 'shop']);
  const clean = checkoutRevision(checkout);
  git(checkout, 'worktree', 'add', '-q', worktree, '-b', 'feature');
  assert.deepEqual(checkoutRevision(checkout), clean);
  for (const id of ['first', 'second']) {
    dogfood(['task', 'add', '--input', '-'], { id, title: id, outcome: 'The app file is there.', checks: [{ id: 'there', command: ['test', '-f', 'app.txt'] }] });
    dogfood(['task', 'claim', id]);
    const verified = dogfood(['verify', id]);
    assert.equal(verified.status, 0, verified.stderr);
  }
  writeFileSync(join(worktree, 'app.txt'), 'work of another agent\n');
  commit(worktree, 'feature');
  assert.equal(dogfood(['task', 'accept', 'first']).status, 0, 'work in the other worktree changes nothing here');
  writeFileSync(join(checkout, 'app.txt'), 'edited here\n');
  assert.match(dogfood(['task', 'accept', 'second']).stderr, /changed/i, 'an edit here still asks for a new check');
});

test('a project without a commit is told that is what is missing', () => {
  const checkout = join(directory, 'uncommitted');
  mkdirSync(checkout);
  git(checkout, 'init', '-q');
  const env = { ...process.env, DOGFOOD_DATA: join(directory, 'data-uncommitted') };
  const dogfood = (args, input) => spawnSync(process.execPath, [resolve('bin/dogfood.mjs'), ...args, '--project', 'uncommitted', '--agent', 'worker'], { cwd: checkout, env, encoding: 'utf8', input: JSON.stringify(input) });
  dogfood(['init', '--id', 'uncommitted']);
  dogfood(['task', 'add', '--input', '-'], { id: 'first', title: 'First', outcome: 'It runs.', checks: [{ id: 'runs', command: ['true'] }] });
  dogfood(['task', 'claim', 'first']);
  const { status, stderr } = dogfood(['verify', 'first']);
  assert.equal(status, 2);
  assert.match(stderr, /at least one commit/);
  assert.ok(stderr.includes(checkout));
});
