import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { after, test } from 'node:test';

const directory = realpathSync(mkdtempSync(join(tmpdir(), 'dogfood-mcp-connection-')));
const data = join(directory, 'data'), checkout = join(directory, 'shop');
const entry = resolve('mcp.mjs');
after(() => rmSync(directory, { recursive: true, force: true }));
mkdirSync(checkout);
writeFileSync(join(checkout, 'app.txt'), 'one\n');
const git = (...args) => execFileSync('git', ['-C', checkout, '-c', 'user.name=Test', '-c', 'user.email=test@example.com', ...args], { stdio: 'pipe' });
git('init', '-q'); git('add', '.'); git('commit', '-qm', 'baseline');

// Speaks newline-delimited JSON-RPC as an MCP client does, from the folder its agent works in.
function connect(cwd, more = {}) {
  const env = { ...process.env, DOGFOOD_DATA: data, ...more };
  for (const key of ['DOGFOOD_NATIVE_REQUEST', 'DOGFOOD_PROJECT', 'DOGFOOD_REQUEST_ID']) if (!more[key]) delete env[key];
  const child = spawn(process.execPath, [entry], { cwd, env, stdio: ['pipe', 'pipe', 'ignore'] });
  const waiting = new Map(), answers = [];
  let buffer = '', nextId = 0;
  child.stdout.setEncoding('utf8');
  child.stdout.on('data', chunk => {
    const lines = (buffer + chunk).split('\n');
    buffer = lines.pop();
    for (const message of lines.map(line => JSON.parse(line))) { answers.push(message); waiting.get(message.id)?.(message); }
  });
  const send = message => child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`);
  function request(method, params, id = ++nextId) {
    return new Promise((done, fail) => {
      const timer = setTimeout(() => fail(new Error(`No answer to ${method}.`)), 10_000);
      waiting.set(id, message => { clearTimeout(timer); done(message); });
      send({ id, method, params });
    });
  }
  async function call(name, input, id) {
    const { result } = await request('tools/call', { name, arguments: input }, id);
    const { text } = result.content[0];
    return result.isError ? { error: text } : JSON.parse(text);
  }
  return { answers, raw: bytes => child.stdin.write(bytes), send, request, call, close: () => new Promise(done => { child.once('close', done); child.stdin.end(); }) };
}

async function connected(cwd, more, use) {
  const peer = connect(cwd, more);
  try { return await use(peer); } finally { await peer.close(); }
}

test('a relative checkout is the folder the agent works in, never the Dogfood folder', async () => {
  await connected(checkout, {}, async ({ call }) => {
    assert.equal((await call('dogfood_init', { checkout: '.', id: 'shop' })).source.checkout, checkout);
    await call('dogfood_create_project', { id: 'made', name: 'Made', checkout: '.' });
    assert.equal(JSON.parse(readFileSync(join(data, 'projects', 'made.json'), 'utf8')).source.checkout, checkout);
    assert.equal((await call('dogfood_configure_project', { project: 'made', by: 'agent', source: { checkout: '../shop' } })).source.checkout, checkout);
    assert.match((await call('dogfood_create_project', { id: 'empty', name: 'Empty', checkout: '' })).error, /URL or local checkout is required/);
  });
});

test('an agent in its request worktree cannot approve its own work over MCP, but can post evidence', async () => {
  const board = join(data, 'agent-board', 'shop.json');
  const card = await connected(checkout, {}, async ({ call }) => {
    await call('dogfood_init', { checkout: '.', id: 'shop' });
    return call('dogfood_agent_request', { project: 'shop', title: 'Greeting', request: 'Add a greeting.', backend: 'codex' });
  });
  const worktree = join(directory, 'request');
  git('worktree', 'add', '-q', worktree, '-b', 'request');
  const document = JSON.parse(readFileSync(board, 'utf8'));
  document.cards[0].checkout = worktree;
  writeFileSync(board, JSON.stringify(document));
  const approve = ({ call }) => call('dogfood_set_active_projects', { agent: 'worker', input: { projects: ['shop'] } });
  assert.match((await connected(worktree, {}, approve)).error, /explicit operator action/);
  const comment = ({ call }) => call('dogfood_agent_comment', { project: 'shop', card: card.id, text: 'Checked the greeting.', send: false });
  assert.equal((await connected(worktree, { DOGFOOD_NATIVE_REQUEST: '1' }, comment)).comments.at(-1).by, 'agent');
  assert.deepEqual((await connected(checkout, {}, approve)).projects, ['shop'], 'the operator still can');
});

test('a folder removed under a running server is named as the reason', async () => {
  const gone = join(directory, 'gone');
  mkdirSync(gone);
  await connected(gone, {}, async ({ request }) => {
    await request('ping');
    rmSync(gone, { recursive: true });
    const { error } = await request('tools/call', { name: 'dogfood_projects', arguments: {} });
    assert.match(error.message, /folder .* is gone/);
  });
});

test('a line or paragraph separator inside a text does not cut the message in two', async () => {
  await connected(checkout, {}, async ({ call }) => {
    await call('dogfood_init', { checkout: '.', id: 'shop' });
    const text = 'first\u2028second\u2029third';
    const card = await call('dogfood_agent_request', { project: 'shop', title: 'Pasted text', request: text, backend: 'codex' });
    assert.equal((await call('dogfood_agent_card', { project: 'shop', card: card.id })).request, text);
  });
});

test('messages are read whole however their bytes arrive', async () => {
  const peer = connect(checkout);
  const message = id => JSON.stringify({ jsonrpc: '2.0', id, method: `é🐶 ${id}` });
  const pieces = Buffer.from(`${message('pieces')}\n`), middle = pieces.indexOf(Buffer.from('🐶')) + 2;
  peer.raw(pieces.subarray(0, middle));
  await new Promise(done => setTimeout(done, 300));
  peer.raw(pieces.subarray(middle));
  peer.raw(`${message('windows')}\r\n\n${message('together')}\n${message('unfinished line')}`);
  await peer.close();
  assert.deepEqual(peer.answers.map(({ id, error }) => [id, error.message]), ['pieces', 'windows', 'together', 'unfinished line'].map(id => [id, `Unknown method: é🐶 ${id}`]));
});

async function until(condition, label) {
  for (const deadline = Date.now() + 10_000; !condition();) {
    assert.ok(Date.now() < deadline, label);
    await new Promise(done => setTimeout(done, 50));
  }
}

// A check that notes its process and waits until the file `go` appears.
async function claimedCheck(call, id) {
  const started = join(directory, `${id}-started`), go = join(directory, `${id}-go`);
  await call('dogfood_init', { checkout: '.', id: 'shop' });
  const command = ['sh', '-c', `echo $$ > '${started}'; until [ -f '${go}' ]; do sleep 0.1; done`];
  await call('dogfood_add_task', { project: 'shop', agent: 'worker', input: { id, title: id, outcome: 'It ends.', checks: [{ id: 'waits', command, timeoutSeconds: 30 }] } });
  await call('dogfood_claim_task', { project: 'shop', agent: 'worker', task: id });
  return { started, go, input: { project: 'shop', agent: 'worker', task: id } };
}

test('a ping is answered while a check runs, and tool calls keep their order', async () => {
  await connected(checkout, {}, async ({ answers, call, request }) => {
    const { started, go, input } = await claimedCheck(call, 'long');
    const verified = call('dogfood_verify_task', input, 'verify');
    const accepted = call('dogfood_accept_task', input, 'accept');
    await until(() => existsSync(started), 'the check starts');
    await request('ping', undefined, 'ping');
    writeFileSync(go, '');
    assert.equal((await verified).passed, true);
    assert.equal((await accepted).status, 'accepted');
    assert.deepEqual(answers.slice(-3).map(message => message.id), ['ping', 'verify', 'accept']);
  });
});

test('a cancelled call stops its check, a waiting one never starts, and neither is answered', async () => {
  await connected(checkout, {}, async ({ answers, call, send }) => {
    const { started, input } = await claimedCheck(call, 'cancelled');
    const start = (id, name, args) => send({ id, method: 'tools/call', params: { name, arguments: args } });
    const cancel = requestId => send({ method: 'notifications/cancelled', params: { requestId } });
    start('verify', 'dogfood_verify_task', input);
    start('waiting', 'dogfood_update_task', { ...input, input: { handoff: 'Never saved.' } });
    await until(() => existsSync(started) && readFileSync(started, 'utf8').trim(), 'the check starts');
    cancel('waiting');
    cancel('verify');
    const { claimed } = await call('dogfood_context', { project: 'shop' });
    assert.deepEqual(claimed.map(task => [task.id, task.handoff, task.receipt]), [['cancelled', '', null]]);
    assert.ok(!answers.some(message => ['verify', 'waiting'].includes(message.id)));
    const pid = Number(readFileSync(started, 'utf8'));
    await until(() => { try { process.kill(pid, 0); return false; } catch { return true; } }, 'the check stops');
  });
});

test('a client newer than Dogfood is offered the newest version Dogfood speaks', async () => {
  await connected(checkout, {}, async ({ request }) => {
    const agreed = async protocolVersion => (await request('initialize', { protocolVersion })).result.protocolVersion;
    assert.equal(await agreed('2099-01-01'), '2025-11-25');
    assert.equal(await agreed('2024-11-05'), '2024-11-05');
  });
});

test('a check over MCP gets the environment it gets from the command line', async () => {
  await connected(checkout, {}, async ({ call }) => {
    await call('dogfood_init', { checkout: '.', id: 'shop' });
    const input = { id: 'plain', title: 'Plain', outcome: 'It runs.', checks: [{ id: 'env', command: ['sh', '-c', 'env | grep ^DOGFOOD_MCP; true'] }] };
    await call('dogfood_add_task', { project: 'shop', agent: 'worker', input });
    await call('dogfood_claim_task', { project: 'shop', agent: 'worker', task: 'plain' });
    const { checks } = await call('dogfood_verify_task', { project: 'shop', agent: 'worker', task: 'plain' });
    assert.equal(checks[0].stdout, '');
  });
});
