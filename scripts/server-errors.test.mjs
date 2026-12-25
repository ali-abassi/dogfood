// The real server when something behind a request fails: it answers with an error and keeps running.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { request as httpRequest } from 'node:http';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { fileURLToPath } from 'node:url';

const repo = fileURLToPath(new URL('..', import.meta.url));
const folder = mkdtempSync(join(tmpdir(), 'dogfood-server-errors-'));
const gitConfig = join(folder, 'gitconfig');
let child, port, output = '';
after(() => { child?.kill(); rmSync(folder, { recursive: true, force: true }); });

async function freePort() {
  const server = createServer();
  await new Promise(done => { server.listen(0, '127.0.0.1', done); });
  const free = server.address().port;
  await new Promise(done => { server.close(done); });
  return free;
}

before(async () => {
  mkdirSync(join(folder, 'data')); writeFileSync(gitConfig, '');
  port = await freePort();
  child = spawn(process.execPath, [join(repo, 'server.mjs')], { env: { ...process.env, DOGFOOD_DATA: join(folder, 'data'), DOGFOOD_PORT: String(port), GIT_CONFIG_GLOBAL: gitConfig } });
  await new Promise((done, fail) => {
    const read = chunk => { output += chunk; if (output.includes('dogfood: http')) done(); };
    child.stdout.on('data', read); child.stderr.on('data', read);
    child.once('exit', () => fail(new Error(output)));
  });
});

// Node's fetch normalizes addresses and hides a 1xx answer, so this sends exactly what is given.
function call(method, path, body) {
  return new Promise((done, fail) => {
    const host = `127.0.0.1:${port}`;
    const request = httpRequest({ host: '127.0.0.1', port, method, path, agent: false, headers: { host, origin: `http://${host}`, 'Content-Length': Buffer.byteLength(body ?? '') } }, response => {
      let text = '';
      response.setEncoding('utf8').on('data', chunk => { text += chunk; });
      response.on('end', () => done({ status: response.statusCode, text }));
    });
    request.on('error', fail);
    request.end(body);
  });
}
const startProject = name => call('POST', '/api/projects', JSON.stringify({ name, idea: 'Track watering days.' }));

test('a git command that fails behind a request is answered as an error and never ends the server', async () => {
  // git exits with 1: the person's global ignore file covers the README that a new project commits.
  writeFileSync(join(folder, 'ignore'), 'README.md\n'); writeFileSync(gitConfig, `[core]\n\texcludesFile = ${join(folder, 'ignore')}\n`);
  assert.equal((await startProject('Plant diary')).status, 500);
  // git exits with 128: the person's settings file is damaged.
  writeFileSync(gitConfig, '[core\n');
  assert.equal((await startProject('Garden diary')).status, 500);
  assert.equal(child.exitCode, null);
  assert.equal((await call('GET', '/api/projects')).status, 200);
});

test('an address that is no path and a body that cannot be read are refused in plain words', async () => {
  const printed = output.length;
  assert.equal((await call('GET', '//')).status, 404);
  const empty = await call('POST', '/api/projects', 'null');
  assert.equal(empty.status, 400); assert.match(empty.text, /must be a JSON object/);
  const large = await call('POST', '/api/projects', JSON.stringify({ name: 'x'.repeat(3_000_000) }));
  assert.equal(large.status, 400); assert.match(large.text, /too large/);
  assert.equal(output.slice(printed), '');
});
