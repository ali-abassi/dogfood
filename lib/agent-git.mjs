import { execFileSync } from 'node:child_process';
import { realpathSync } from 'node:fs';
import { validationError } from './store.mjs';

// Every Git command of the board runs here. The person's settings stay in force, except the ones that change what a diff,
// patch or commit is: with diff.noprefix, for example, a reviewed patch would change a different file.
const settings = {
  'apply.ignoreWhitespace': 'no', 'apply.whitespace': 'nowarn', 'color.diff': 'false', 'color.ui': 'false', 'commit.gpgsign': 'false',
  'core.fsmonitor': 'false', 'core.hooksPath': '/dev/null', 'core.quotepath': 'true', 'core.safecrlf': 'false',
  'diff.autoRefreshIndex': 'true', 'diff.context': '3', 'diff.dstPrefix': 'b/', 'diff.mnemonicPrefix': 'false',
  'diff.noprefix': 'false', 'diff.orderFile': '/dev/null', 'diff.srcPrefix': 'a/',
};
const pinned = Object.entries(settings).flatMap(([key, value]) => ['-c', `${key}=${value}`]);
const diffOptions = ['--no-ext-diff', '--no-textconv', '--no-renames'];
// Set by Git for its own hooks and aliases; they would point these commands at another repository.
const redirects = /^GIT_(?:DIR|WORK_TREE|INDEX_FILE|COMMON_DIR|OBJECT_DIRECTORY|NAMESPACE|PREFIX|DIFF_OPTS)$/;
const timeout = 30_000;

function environment(more) {
  const inherited = Object.entries(process.env).filter(([key]) => !redirects.test(key));
  return { ...Object.fromEntries(inherited), GIT_OPTIONAL_LOCKS: '0', ...more };
}
function withDiffOptions([command, ...rest]) { return command === 'diff' ? [command, ...diffOptions, ...rest] : [command, ...rest]; }
function reason(error) {
  if (error.code === 'ENOENT') return 'Git is not installed or not on the PATH.';
  if (error.code === 'ETIMEDOUT') return `it took longer than ${timeout / 1000} seconds.`;
  return String(error.stderr || error.message).trim().split('\n').slice(0, 3).join(' ');
}
// A failed command carries its exit code as `status`, the field the server reads as an HTTP status, so it moves to exitCode.
function failure(error, directory) {
  const message = `Git could not finish in ${directory}: ${reason(error)}`;
  return Object.assign(validationError(message), { status: 409, exitCode: error.status, stdout: error.stdout });
}

export function git(directory, args, { env, ...options } = {}) {
  const command = ['--no-pager', '--literal-pathspecs', ...pinned, '-C', directory, ...withDiffOptions(args)];
  try { return execFileSync('git', command, { encoding: 'utf8', timeout, maxBuffer: 64 * 1024 * 1024, stdio: ['pipe', 'pipe', 'pipe'], ...options, env: environment(env) }); }
  catch (error) { throw failure(error, directory); }
}

function sameFolder(path, wanted) { try { return realpathSync(path) === wanted; } catch { return false; } }
// Git keeps listing a worktree whose folder was deleted by hand; that entry only means it is not the one we look for.
export function registeredWorktree(source, directory) {
  const wanted = realpathSync(directory);
  return git(source, ['worktree', 'list', '--porcelain', '-z']).split('\0')
    .some(line => line.startsWith('worktree ') && sameFolder(line.slice(9), wanted));
}
