import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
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
