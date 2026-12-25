// Saving answers through the app's real form and a real server: only what the person changed is written.
import assert from 'node:assert/strict';
import { cpSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { repo, startServer } from '../tests/harness.mjs';
import { choose, click, find, openApp, type, until } from '../tests/small-page.mjs';

let server, app;

before(async () => {
  const data = mkdtempSync(join(tmpdir(), 'dogfood-ui-answers-'));
  cpSync(join(repo, 'demo'), data, { recursive: true });
  server = await startServer(data);
  app = await openApp(server.url, '/?project=tidepool&view=overview');
});
after(() => server?.stop());

async function api(path, body) {
  const options = body ? { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : {};
  return (await fetch(`/api/projects/tidepool${path}`, options)).json();
}
async function saved(pageId) { return (await api('')).pages.find(page => page.id === pageId); }
async function openForm(view, pageId, button, form) {
  await app.loadProject('tidepool', { view, pageId });
  click(button);
  find(form);
}
async function save(form) {
  click(`${form} button[type="submit"]`);
  await until(() => !document.querySelector(form), 'the form closed after saving');
}
const question = (page, id) => page.audit.security.find(row => row.id === id);
const safe = page => page.progress.answers.find(answer => answer.id === 'safety').status;

test('changing one question leaves a newer answer, and the stale ones, as they were', async () => {
  const first = await saved('classes');
  assert.equal(safe(first), 'recheck');
  await openForm('safety', 'classes', '[data-action="answer-questions"]', '#questions-form');
  await api('/pages/classes/verdicts', { audit: { security: [{ id: 'private-data', status: 'needs_work', note: 'Changing the id in the link shows another booking.' }] } });
  const newer = question(await saved('classes'), 'private-data');
  find('#security-inputs-note').value = '';
  type('#security-inputs-note', 'Tried empty and very long names; both were refused.');
  await save('#questions-form');
  const page = await saved('classes');
  assert.match(question(page, 'inputs').note, /both were refused/);
  assert.deepEqual(question(page, 'private-data'), newer);
  assert.deepEqual(question(page, 'headers'), question(first, 'headers'));
  assert.equal(safe(page), 'needs_work');
});

test('saving the form unchanged confirms the answers as shown, except one given since it opened', async () => {
  await openForm('safety', 'classes', '[data-action="answer-questions"]', '#questions-form');
  await api('/pages/classes/verdicts', { audit: { security: [{ id: 'inputs', status: 'needs_work', note: 'A very long name breaks the enrolment form.' }] } });
  const newer = question(await saved('classes'), 'inputs');
  await save('#questions-form');
  const page = await saved('classes');
  assert.deepEqual(question(page, 'inputs'), newer);
  assert.equal(question(page, 'headers').by, 'person');
  assert.equal(question(page, 'headers').status, 'pass');
});

test('an answer to one thing people can do leaves the others alone', async () => {
  const [thing] = (await saved('book')).features;
  await openForm('works', 'book', '[data-action="edit-things"]', '#things-form');
  await api('/pages/book/verdicts', { features: [{ id: thing.id, status: 'needs_work', note: 'The booking is saved twice on a slow phone.' }] });
  await save('#things-form');
  assert.equal((await saved('book')).features[0].note, 'The booking is saved twice on a slow phone.');
  await openForm('works', 'book', '[data-action="edit-things"]', '#things-form');
  choose(`#thing-${thing.id}-status`, 'pass');
  await save('#things-form');
  assert.equal((await saved('book')).features[0].status, 'pass');
});
