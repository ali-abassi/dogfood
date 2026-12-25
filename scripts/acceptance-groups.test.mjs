// CI runs the acceptance suites in groups, side by side. No suite may fall between them, and a failure must still show.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';

const repo = fileURLToPath(new URL('..', import.meta.url));
const copy = mkdtempSync(join(tmpdir(), 'dogfood-acceptance-groups-'));
after(() => rmSync(copy, { recursive: true, force: true }));

const runner = (root, ...args) => spawnSync(process.execPath, [join(root, 'tests/run-acceptance.mjs'), ...args], { encoding: 'utf8' });
const listed = (root, group) => runner(root, group, '--list').stdout.trim().split('\n');
const suiteFiles = root => readdirSync(join(root, 'tests/acceptance')).filter(name => name.endsWith('.mjs')).map(name => `tests/acceptance/${name}`).sort();

test('the CI jobs together run every acceptance suite once', () => {
  const workflow = readFileSync(join(repo, '.github/workflows/ci.yml'), 'utf8');
  const groups = /^ +group: \[(.+)\]$/m.exec(workflow)[1].split(', ');
  assert.deepEqual(groups.flatMap(group => listed(repo, group)).sort(), suiteFiles(repo));
  assert.match(workflow, /test:acceptance -- \$\{\{ matrix\.group \}\}/);
  // Only the job that installs ffmpeg can record the report-card suite.
  assert.ok(listed(repo, /if: matrix\.group == '(.+)'/.exec(workflow)[1]).includes('tests/acceptance/report-card.mjs'));
});

test('a new suite joins a group by itself, and a failing one stops its group with an error', () => {
  mkdirSync(join(copy, 'tests/acceptance'), { recursive: true });
  copyFileSync(join(repo, 'tests/run-acceptance.mjs'), join(copy, 'tests/run-acceptance.mjs'));
  for (const file of suiteFiles(repo)) writeFileSync(join(copy, file), `console.log('ran ${file}');\n`);
  writeFileSync(join(copy, 'tests/acceptance/brand-new.mjs'), 'console.log("ran brand-new");\n');
  assert.ok(listed(copy, 'everything-else').includes('tests/acceptance/brand-new.mjs'));
  const passing = runner(copy);
  assert.equal(passing.status, 0, passing.stderr);
  assert.equal(passing.stdout.match(/^ran /gm).length, suiteFiles(copy).length);

  writeFileSync(join(copy, 'tests/acceptance/changes.mjs'), 'process.exitCode = 1;\n');
  const failing = runner(copy, 'changes-and-onboarding');
  assert.equal(failing.status, 1);
  assert.doesNotMatch(failing.stdout, /ran tests\/acceptance\/onboard-ai/);
});

test('a group nobody knows is an error, not a run of nothing', () => {
  const answer = runner(repo, 'scaner');
  assert.equal(answer.status, 1);
  assert.match(answer.stderr, /Unknown group scaner/);
});
