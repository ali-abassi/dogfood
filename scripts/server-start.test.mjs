// The real server under conditions a new user meets: a taken port, a damaged project file, the bundled demo.
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';

const repo = fileURLToPath(new URL('..', import.meta.url));
const folder = mkdtempSync(join(tmpdir(), 'dogfood-server-'));
const children = [];
after(() => { for (const child of children) child.kill(); rmSync(folder, { recursive: true, force: true }); });

async function listening() {
  const server = createServer();
  await new Promise(done => { server.listen(0, '127.0.0.1', done); });
  return server;
}

async function freePort() {
  const server = await listening();
  const { port } = server.address();
  await new Promise(done => { server.close(done); });
  return port;
}

// Runs a script until the server is ready or it exits, whichever comes first.
function run(script, env) {
  const child = spawn(process.execPath, [join(script.root ?? repo, script.file ?? script)], { env: { ...process.env, ...env } });
  children.push(child);
  let output = '';
  return new Promise(done => {
    const read = chunk => { output += chunk; if (output.includes('dogfood: http')) done({ child, output, code: null }); };
    child.stdout.on('data', read);
    child.stderr.on('data', read);
    child.on('close', code => done({ child, output, code }));
  });
}

test('a port in use or an invalid port is explained without a stack trace', async () => {
  const taken = await listening();
  try {
    const busy = await run('server.mjs', { DOGFOOD_DATA: join(folder, 'busy'), DOGFOOD_PORT: String(taken.address().port) });
    assert.equal(busy.code, 1);
    assert.match(busy.output, /already in use.*DOGFOOD_PORT/s);
    assert.doesNotMatch(busy.output, /node:net|at Server/);
    const invalid = await run('server.mjs', { DOGFOOD_DATA: join(folder, 'busy'), DOGFOOD_PORT: 'abc' });
    assert.equal(invalid.code, 1);
    assert.match(invalid.output, /DOGFOOD_PORT must be/);
    assert.doesNotMatch(invalid.output, /node:net|RangeError/);
  } finally { taken.close(); }
});

test('a damaged project file is named in the error, and no other site can frame the app', async () => {
  const data = join(folder, 'damaged');
  mkdirSync(join(data, 'projects'), { recursive: true });
  const port = await freePort();
  await run('server.mjs', { DOGFOOD_DATA: data, DOGFOOD_PORT: String(port) });
  for (const content of ['{"id":"broken",', '[]', '{"id":"broken"}', 'null']) {
    writeFileSync(join(data, 'projects/broken.json'), content);
    const response = await fetch(`http://127.0.0.1:${port}/api/projects`);
    assert.equal(response.status, 500);
    assert.match((await response.json()).error, /broken\.json/, content);
  }
  const page = await fetch(`http://127.0.0.1:${port}/`);
  assert.match(page.headers.get('content-security-policy') ?? '', /frame-ancestors 'self'/);
});

test('the demo leaves the checkout clean and checks its own site, never github.com', async () => {
  const root = join(folder, 'clone');
  const files = execFileSync('git', ['ls-files', '-coz', '--exclude-standard'], { cwd: repo, encoding: 'utf8' }).split('\0').filter(Boolean);
  for (const file of new Set(files)) cpSync(join(repo, file), join(root, file));
  const git = (...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.test', ...args], { cwd: root, encoding: 'utf8' });
  git('init', '-q'); git('add', '-A'); git('commit', '-qm', 'clone');
  const [port, sitePort] = [await freePort(), await freePort()];
  const taken = await listening();
  try {
    for (const value of [String(taken.address().port), '0', 'abc']) {
      const failed = await run({ root, file: 'scripts/demo.mjs' }, { DOGFOOD_PORT: String(port), DOGFOOD_DEMO_SITE_PORT: value });
      assert.equal(failed.code, 1, failed.output);
      assert.match(failed.output, /DOGFOOD_DEMO_SITE_PORT/);
      assert.doesNotMatch(failed.output, /dogfood: http|RangeError/);
      assert.equal(existsSync(join(root, 'data/demo')), false);
    }
  } finally { taken.close(); }
  await run({ root, file: 'scripts/demo.mjs' }, { DOGFOOD_PORT: String(port), DOGFOOD_DEMO_SITE_PORT: String(sitePort) });
  const url = `http://127.0.0.1:${port}`;
  // Starting a second site must not redirect this demo, even if its board then fails to start.
  const second = await run({ root, file: 'scripts/demo.mjs' }, {
    DOGFOOD_PORT: String(port), DOGFOOD_DEMO_SITE_PORT: String(await freePort()),
  });
  assert.equal(second.code, 1, second.output);
  assert.match(second.output, /already in use.*DOGFOOD_PORT/s);
  // `npm start` would open the user's own board, not the demo.
  assert.doesNotMatch(second.output, /npm start/);
  const project = await (await fetch(`${url}/api/projects/tidepool`)).json();
  assert.equal(project.source.url, `http://127.0.0.1:${sitePort}/`);
  // The staff page is deliberately blocked in the demo; the site has no file for it.
  for (const page of project.pages.filter(item => item.id !== 'admin')) {
    const address = new URL(page.route, project.source.url);
    assert.equal(address.hostname, '127.0.0.1', page.id);
    assert.match(await (await fetch(address)).text(), /Tidepool/, page.id);
  }
  const saved = await fetch(`${url}/api/projects/tidepool/core-features`, { method: 'PUT', headers: { origin: url, 'content-type': 'application/json' }, body: JSON.stringify({ features: [] }) });
  assert.equal(saved.status, 200, await saved.text());
  assert.equal(git('status', '--porcelain'), '');
});
