import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';

const data = mkdtempSync(join(tmpdir(), 'dogfood-test-results-'));
process.env.DOGFOOD_DATA = join(data, 'data');
const store = await import('../lib/store.mjs');
const { runTests } = await import('../lib/test-runs.mjs');
after(() => rmSync(data, { recursive: true, force: true }));

// An app whose own tests pass while app.js says "works". Its vitest stands in for the real one, which the app would bring.
const app = join(data, 'app');
mkdirSync(join(app, 'node_modules/.bin'), { recursive: true });
mkdirSync(join(app, 'src'));
const write = (name, text) => writeFileSync(join(app, name), text);
const git = (...args) => execFileSync('git', ['-C', app, '-c', 'user.name=Test', '-c', 'user.email=test@example.com', ...args]);
write('.gitignore', 'node_modules\n');
write('app.js', 'works');
write('src/app.test.ts', '');
write('src/other.test.ts', '');
write('node_modules/.bin/vitest', `#!/usr/bin/env node
const fs = require('node:fs');
const passed = fs.readFileSync('app.js', 'utf8') === 'works';
if (fs.existsSync('writes-files')) fs.writeFileSync('coverage.json', String(Math.random()));
const file = process.argv[3], output = process.argv.find(arg => arg.startsWith('--outputFile=')).slice(13);
fs.writeFileSync(output, JSON.stringify({ success: passed, numTotalTests: 1, numPassedTests: Number(passed), numFailedTests: Number(!passed),
  testResults: [{ name: process.cwd() + '/' + file, assertionResults: [{ fullName: 'it works', status: passed ? 'passed' : 'failed', failureMessages: [] }] }] }));
process.exit(passed ? 0 : 1);
`);
chmodSync(join(app, 'node_modules/.bin/vitest'), 0o755);
git('init', '-q');
git('add', '.');
git('commit', '-qm', 'first');

const plan = file => [{ id: 'main', label: 'Main flow', file, reason: 'The main flow must keep working.' }];
const register = file => store.registerPage('app', { id: 'home', name: 'Home', group: 'Pages', route: '/', features: [{ id: 'use', name: 'Use it' }], tests: plan(file) });
store.createProject({ id: 'app', name: 'App', url: 'http://localhost:4000', checkout: app });
register('src/app.test.ts');

const page = () => store.projectView(store.readProject('app')).pages[0];
const testsPart = () => page().progress.answers.find(answer => answer.id === 'works').parts.find(part => /automated tests/.test(part.text));
const auditHasTests = () => page().progress.requirements.find(item => item.id === 'works');

test('a passing test result counts only for the code and the test files it ran', async () => {
  assert.match(testsPart().text, /have not run yet/);
  await runTests('app', 'home');
  assert.deepEqual([testsPart().status, testsPart().text], ['pass', 'The automated tests pass.']);

  write('app.js', 'broken');
  git('commit', '-qam', 'second');
  assert.deepEqual([testsPart().status, testsPart().text], ['untested', 'The automated tests have not run on the current code and list of tests. Run them again.']);
  assert.doesNotMatch(auditHasTests().missing, /automated tests/, 'finishing an audit still does not depend on the code version');
  await runTests('app', 'home');
  assert.deepEqual([testsPart().status, testsPart().text], ['needs_work', 'The automated tests fail.']);

  write('app.js', 'works');
  await runTests('app', 'home');
  assert.equal(testsPart().status, 'pass');
  register('src/other.test.ts');
  assert.equal(testsPart().status, 'untested', 'other test files, not run yet');
  register('src/app.test.ts');
  assert.equal(testsPart().status, 'pass', 'the files that ran');
});

test('tests that write files into the checkout say so instead of passing', async () => {
  write('writes-files', '');
  await runTests('app', 'home');
  assert.equal(testsPart().status, 'untested');
  assert.match(testsPart().text, /changed while the automated tests ran.*let git ignore files that the tests write/);
  write('.gitignore', 'node_modules\ncoverage.json\n');
  await runTests('app', 'home');
  assert.equal(testsPart().status, 'pass');
});
