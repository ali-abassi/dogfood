// Leaving a screen with unsaved work, and the Overview while nobody touches it, through the real screens and a real server.
import assert from 'node:assert/strict';
import { cpSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { repo, startServer } from '../tests/harness.mjs';
import { click, find, hurryTimers, openApp, type, until } from '../tests/small-page.mjs';

let server, app;
const contextReads = [];

before(async () => {
  const data = mkdtempSync(join(tmpdir(), 'dogfood-ui-leaving-'));
  cpSync(join(repo, 'demo'), data, { recursive: true });
  server = await startServer(data);
  app = await openApp(server.url, '/?project=tidepool&view=overview');
  const read = globalThis.fetch;
  globalThis.fetch = (to, options) => { if (String(to).endsWith('/context')) contextReads.push(to); return read(to, options); };
});
after(() => server?.stop());

const leave = '[data-project-view="overview"]';

const drafts = [
  ['Discovery', { view: 'discovery' }, () => until(() => document.querySelector('#discovery-idea'), 'discovery loaded'), '#discovery-idea'],
  ['Pin feedback', { view: 'screens', pageId: 'home' }, () => click('[data-annotation-action="new"]'), '#annotation-title'],
  ['New project idea', { view: 'add-project' }, () => {}, '#new-project-idea'],
  ['Plan task', { view: 'plan' }, async () => { await until(() => document.querySelector('[data-action="add-task"]'), 'the plan loaded'); click('[data-action="add-task"]'); }, '#task-title'],
  ['Report a bug', { view: 'works', pageId: 'book' }, () => click('[data-action="report-bug"]'), '#finding-title'],
];

for (const [name, destination, open, field] of drafts) {
  test(`${name}: Discard throws the text away and lets the person leave`, async () => {
    app.state.projectEntry = 'idea';
    await app.loadProject('tidepool', destination);
    await open();
    const before = find(field).value;
    type(field, 'half a thought');
    click(leave);
    assert.equal(app.state.view, destination.view, 'leaving asks first');
    assert.match(find(field).value, /half a thought/);
    click('[data-action="discard-changes"]');
    assert.equal(document.querySelector('.unsaved-prompt'), null);
    assert.equal(document.querySelector(field)?.value ?? before, before);
    click(leave);
    assert.equal(app.state.view, 'overview');
  });
}

test('opening another form asks before it replaces one with text in it', async () => {
  await app.loadProject('tidepool', { view: 'works', pageId: 'book' });
  click('[data-action="add-thing"]');
  type('#thing-name', 'Pay for a lesson');
  click('[data-action="report-bug"]');
  assert.equal(find('#thing-name').value, 'Pay for a lesson');
  assert.ok(find('.unsaved-prompt'));
});

test('What needs you next keeps reading while the Overview is open', async () => {
  hurryTimers(100);
  app.state.addingThing = false;
  await app.loadProject('tidepool', { view: 'overview' });
  const before = contextReads.length;
  await until(() => contextReads.length >= before + 4, 'four more readings');
});
