import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';

const data = mkdtempSync(join(tmpdir(), 'dogfood-large-plan-'));
after(() => rmSync(data, { recursive: true, force: true }));

// Its own process with a limit: a check that revisits every path never returns, and would hang the test runner with it.
test('a plan of 30 tasks that each wait for all earlier ones can be added to and edited', () => {
  const script = `
    const { initProject } = await import('./lib/project-init.mjs');
    const { addTask, updateTask, workflow } = await import('./lib/tasks.mjs');
    initProject({ id: 'large', checkout: ${JSON.stringify(data)} });
    const ids = Array.from({ length: 30 }, (_, index) => 'step-' + index);
    for (const [index, id] of ids.entries()) addTask('large', { id, title: id, outcome: 'Done.', dependencies: ids.slice(0, index), checks: [{ id: 'runs', command: ['true'] }] }, 'worker');
    updateTask('large', ids[0], { outcome: 'Done differently.' }, 'worker');
    let refused = '';
    try { updateTask('large', ids[0], { dependencies: [ids.at(-1)] }, 'worker'); } catch (error) { refused = error.message; }
    console.log(JSON.stringify({ tasks: workflow('large').tasks.length, refused }));`;
  const run = spawnSync(process.execPath, ['--input-type=module', '-e', script], { encoding: 'utf8', timeout: 40_000, env: { ...process.env, DOGFOOD_DATA: join(data, 'store') } });
  assert.equal(run.signal, null, 'the plan never finished saving');
  assert.deepEqual(JSON.parse(run.stdout), { tasks: 30, refused: 'Task dependencies contain a cycle.' });
});
