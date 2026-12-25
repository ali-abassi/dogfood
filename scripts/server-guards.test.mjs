// What the running server refuses, and what it says about itself, to anyone but the person at this computer.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { request as httpRequest } from 'node:http';
import { connect, createServer } from 'node:net';
import { networkInterfaces, tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { fileURLToPath } from 'node:url';

const repo = fileURLToPath(new URL('..', import.meta.url));
const data = mkdtempSync(join(tmpdir(), 'dogfood-server-guards-'));
const manifest = join(data, 'projects/tidepool.json');
const checkout = join(data, 'checkout');
let server;
let port;

function freePort() {
  return new Promise(done => {
    const probe = createServer();
    probe.listen(0, '127.0.0.1', () => { const { port: free } = probe.address(); probe.close(() => done(free)); });
  });
}

before(async () => {
  cpSync(join(repo, 'demo'), data, { recursive: true });
  cpSync(join(repo, 'demo'), checkout, { recursive: true });
  writeFileSync(join(checkout, 'design.html'), '<!doctype html><title>Guide</title><script>parent.document.title = "taken over"</script>');
  const project = JSON.parse(readFileSync(manifest, 'utf8'));
  project.source.checkout = checkout;
  writeFileSync(manifest, JSON.stringify(project));
  // Stands in for the browser tool: it takes a second, so a page check is still running when the next request comes.
  mkdirSync(join(data, 'bin'));
  writeFileSync(join(data, 'bin/agent-browser'), '#!/bin/sh\nexec sleep 1\n', { mode: 0o755 });
  port = await freePort();
  const env = { ...process.env, DOGFOOD_DATA: data, DOGFOOD_PORT: String(port), DOGFOOD_BROWSER_SESSION: '', PATH: `${join(data, 'bin')}:${process.env.PATH}` };
  server = spawn(process.execPath, [join(repo, 'server.mjs')], { env, stdio: ['ignore', 'pipe', 'ignore'] });
  await new Promise((done, failed) => {
    server.stdout.on('data', chunk => { if (String(chunk).includes('dogfood: http')) done(); });
    server.on('close', () => failed(new Error('The server did not start.')));
  });
});

after(() => { server.kill(); rmSync(data, { recursive: true, force: true }); });

// fetch chooses its own Host header; a page on another site that points its name at this computer does not.
function send(path, { method = 'GET', headers = {}, body } = {}) {
  return new Promise((done, failed) => {
    const call = httpRequest({ host: '127.0.0.1', port, path, method, agent: false, headers: { Host: `127.0.0.1:${port}`, ...headers } }, response => {
      let text = '';
      response.setEncoding('utf8').on('data', chunk => { text += chunk; }).on('end', () => done({ status: response.statusCode, headers: response.headers, text }));
    });
    call.on('error', failed);
    call.end(body);
  });
}

const json = { 'Content-Type': 'application/json' };
const finding = JSON.stringify({ severity: 'P2', title: 'Planted finding', detail: 'Another site wrote this without being asked.', attachCapture: false });

test('a site that points its own name at this computer can neither read nor write projects', async () => {
  for (const host of ['evil.example', `evil.example:${port}`, '127.0.0.1', `127.0.0.1.evil.example:${port}`]) {
    const read = await send('/api/projects/tidepool', { headers: { Host: host } });
    assert.equal(read.status, 403, host);
    assert.doesNotMatch(read.text, /Tidepool/, host);
  }
  const before = readFileSync(manifest, 'utf8');
  const write = await send('/api/projects/tidepool/pages/home/findings', { method: 'POST', headers: { ...json, Host: `evil.example:${port}`, Origin: `http://127.0.0.1:${port}` }, body: finding });
  assert.equal(write.status, 403);
  assert.equal(readFileSync(manifest, 'utf8'), before);
});

test('every method that can write needs this app as its origin', async () => {
  const before = readFileSync(manifest, 'utf8');
  for (const method of ['POST', 'PUT', 'PATCH', 'DELETE']) {
    for (const origin of [undefined, 'null', 'https://evil.example', `http://127.0.0.1:${port + 1}`]) {
      const headers = origin ? { ...json, Origin: origin } : json;
      assert.equal((await send('/api/projects/tidepool/core-features', { method, headers, body: '{"features":[]}' })).status, 403, `${method} from ${origin}`);
    }
  }
  assert.equal(readFileSync(manifest, 'utf8'), before);
});

test('a project’s own design page is kept from running scripts as the app', async () => {
  const guide = await send('/api/projects/tidepool/design');
  assert.equal(guide.status, 200, guide.text);
  assert.match(guide.text, /taken over/);
  assert.match(guide.headers['content-security-policy'], /^sandbox(?!.*allow-scripts)/);
});

test('answers say what they are, so a browser never guesses a page out of them', async () => {
  for (const path of ['/', '/api/projects', '/api/projects/tidepool/design', '/captures/tidepool/home.png', '/missing']) {
    assert.equal((await send(path)).headers['x-content-type-options'], 'nosniff', path);
  }
});

test('an oversized request is refused and saves nothing', async () => {
  const before = readFileSync(manifest, 'utf8');
  const huge = JSON.stringify({ ...JSON.parse(finding), padding: 'x'.repeat(200_000) });
  const answer = await send('/api/projects/tidepool/pages/home/findings', { method: 'POST', headers: { ...json, Origin: `http://127.0.0.1:${port}` }, body: huge });
  assert.equal(answer.status, 400);
  assert.match(answer.text, /too large/);
  assert.equal(readFileSync(manifest, 'utf8'), before);
});

function refused(address) {
  return new Promise(done => {
    const socket = connect({ host: address, port, timeout: 2000 });
    socket.on('connect', () => { socket.destroy(); done(false); });
    for (const event of ['error', 'timeout']) socket.on(event, () => { socket.destroy(); done(true); });
  });
}

test('other computers on the network cannot connect', async t => {
  const outside = Object.values(networkInterfaces()).flat().filter(item => item.family === 'IPv4' && !item.internal).map(item => item.address);
  if (!outside.length) return t.skip('this computer has no network address');
  assert.equal(await refused('127.0.0.1'), false);
  for (const address of outside) assert.equal(await refused(address), true, 'the server answered on a network address');
});

test('checking all pages twice at once is one check, and a different one has to wait', async () => {
  const start = options => send('/api/projects/tidepool/scan', { method: 'POST', headers: { ...json, Origin: `http://127.0.0.1:${port}` }, body: JSON.stringify(options) });
  const first = await start({});
  assert.equal(first.status, 202, first.text);
  assert.equal((await start({})).text, first.text);
  const other = await start({ tier: 'live' });
  assert.equal(other.status, 409, other.text);
  assert.match(other.text, /already running/);
});
