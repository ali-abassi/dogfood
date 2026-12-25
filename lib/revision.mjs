import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { lstatSync, readFileSync, readlinkSync, realpathSync } from 'node:fs';
import { resolve } from 'node:path';

function git(checkout, args) {
  return execFileSync('git', ['-C', checkout, ...args], { encoding: 'buffer', stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: 64 * 1024 * 1024,
    env: { ...process.env, GIT_OPTIONAL_LOCKS: '0' } });
}

// A file this user cannot read, or one too big to load, counts by its size and when it last changed.
function contents(file, stat) {
  try { return readFileSync(file); }
  catch { return `${stat.size} ${stat.mtimeMs}`; }
}

// HEAD covers unchanged tracked files. Read only changed paths and nonignored untracked files. A changed path that is now
// a folder, or under what is now a file, is gone: Git lists what replaced it by itself.
function fileState(file) {
  try {
    const stat = lstatSync(file);
    if (stat.isSymbolicLink()) return { type: 'link', mode: '', bytes: readlinkSync(file) };
    if (stat.isFile()) return { type: 'file', mode: String(stat.mode & 0o111), bytes: contents(file, stat) };
  } catch (error) {
    if (!['ENOENT', 'ENOTDIR'].includes(error.code)) throw error;
  }
  return { type: 'deleted', mode: '', bytes: '' };
}

// Git lists an untracked repository as a folder and does not look inside. It counts as a submodule does, by its commit and
// edits, or file by file while it has no commit.
function repositoryState(directory) {
  const known = repositoryRevision(directory, true).fingerprint;
  if (known) return { type: 'repository', mode: '', bytes: known };
  const digest = createHash('sha256');
  for (const name of paths(directory, ['ls-files', '-z', '--cached', '--others', '--exclude-standard'])) hashPath(digest, directory, name);
  return { type: 'repository', mode: '', bytes: digest.digest('hex') };
}

function paths(directory, args) {
  return git(directory, args).toString().split('\0').filter(Boolean).sort();
}

function hashPath(digest, directory, name) {
  const state = (name.endsWith('/') ? repositoryState : fileState)(resolve(directory, name));
  const bytes = Buffer.isBuffer(state.bytes) ? state.bytes : Buffer.from(state.bytes);
  digest.update('\0file\0').update(name).update('\0').update(state.type).update('\0').update(state.mode)
    .update('\0').update(String(bytes.length)).update('\0').update(bytes);
}

function hashChanged(digest, directory, changed, modules) {
  for (const name of changed) if (!modules.has(name)) hashPath(digest, directory, name);
}

function fingerprint(directory, revision) {
  const changed = paths(directory, ['diff', '--name-only', '-z', '--no-renames', '--no-ext-diff', '--no-textconv', '--ignore-submodules=none', 'HEAD']);
  const { untracked, gitlinks } = listedFiles(directory);
  const modules = new Set(gitlinks.map(entry => entry.name));
  const digest = createHash('sha256').update(revision);
  hashChanged(digest, directory, changed, modules);
  for (const name of untracked) hashPath(digest, directory, name);
  const nested = submoduleState(directory, digest, gitlinks);
  return { fingerprint: digest.digest('hex'), dirty: Boolean(changed.length || untracked.length || nested) };
}

// One listing gives both answers: `-t` marks untracked files with "?" and index entries with their status.
function listedFiles(directory) {
  const entries = git(directory, ['ls-files', '-z', '-t', '--others', '--exclude-standard', '--stage']).toString().split('\0');
  const untracked = withoutWorktrees(directory, entries.filter(entry => entry.startsWith('? ')).map(entry => entry.slice(2)).sort());
  const gitlinks = entries.filter(entry => entry.slice(2).startsWith('160000 ') && !entry.startsWith('? ')).map(entry => {
    const separator = entry.indexOf('\t');
    return { name: entry.slice(separator + 1), gitlink: entry.slice(2, separator).split(' ')[1] };
  }).sort((a, b) => a.name.localeCompare(b.name));
  return { untracked, gitlinks };
}

// Another worktree of this repository holds other work, not this checkout's source.
function withoutWorktrees(directory, untracked) {
  if (!untracked.some(name => name.endsWith('/'))) return untracked;
  const worktrees = new Set(git(directory, ['worktree', 'list', '--porcelain']).toString().split('\n'));
  return untracked.filter(name => !worktrees.has(`worktree ${resolve(directory, name)}`));
}

function submoduleState(directory, digest, gitlinks) {
  let dirty = false;
  for (const entry of gitlinks) {
    const child = repositoryRevision(resolve(directory, entry.name), true);
    digest.update('\0submodule\0').update(entry.name).update('\0').update(entry.gitlink).update('\0')
      .update(child.fingerprint || 'uninitialized');
    dirty ||= Boolean(child.dirty);
  }
  return dirty;
}

function repositoryRevision(checkout, requireExactRoot) {
  try {
    const requested = realpathSync(resolve(checkout));
    const answer = git(requested, ['rev-parse', '--show-toplevel', 'HEAD']).toString().trimEnd();
    const split = answer.lastIndexOf('\n');
    const directory = realpathSync(answer.slice(0, split));
    if (requireExactRoot && requested !== directory) return { revision: null, fingerprint: null, dirty: null };
    const revision = answer.slice(split + 1);
    return { revision, ...fingerprint(directory, revision) };
  } catch { return { revision: null, fingerprint: null, dirty: null }; }
}

export function checkoutRevision(checkout) {
  return repositoryRevision(checkout, false);
}
