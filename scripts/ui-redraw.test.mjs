// The app draws itself again whenever a check, an agent or a timer reports something. None of that may disturb the person.
// Each case runs the real screens against a real server, types, lets a redraw land, and types on.
import assert from 'node:assert/strict';
import { cpSync, mkdtempSync, readdirSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { repo, startServer } from '../tests/harness.mjs';
import { choose, click, find, openApp, type, until } from '../tests/small-page.mjs';

let server, app;

before(async () => {
  const data = mkdtempSync(join(tmpdir(), 'dogfood-ui-redraw-'));
  cpSync(join(repo, 'demo'), data, { recursive: true });
  server = await startServer(data);
  app = await openApp(server.url, '/?project=tidepool&view=overview');
});
after(() => server?.stop());

async function send(path, method, body) {
  const response = await fetch(`/api/projects/tidepool${path}`, { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  assert.ok(response.ok, await response.clone().text());
  return response.json();
}
const settled = () => new Promise(done => setTimeout(done, 60));

// What each timer changes on the page when it reports, one after the other.
let reports = 0;
const polls = {
  'check all pages': () => { reports += 1; app.state.scanAll = { running: true, total: 9, scanned: reports, current: `Page ${reports}`, error: '' }; app.state.message = `Checked page ${reports}`; },
  'an agent writes to the project': async () => { reports += 1; app.state.project = await send('/pages/account/findings', 'POST', { title: `Agent finding ${reports}`, severity: 'P2', detail: 'Reported while the person was typing something else.', attachCapture: false }); },
};

const addBug = () => send('/pages/book/findings', 'POST', { title: 'The booking button does nothing', severity: 'P1', detail: 'Pressed Reserve twice on a phone and nothing happened.', attachCapture: false });
const plan = () => until(() => document.querySelector('[data-action="add-task"]'), 'the plan loaded');
const forms = [
  ['Report a bug', 'works', 'book', () => click('[data-action="report-bug"]'), '#finding-title'],
  ['Bug details', 'works', 'book', () => click('[data-action="report-bug"]'), '#finding-detail'],
  ['Mark fixed', 'works', 'book', () => click('[data-finding-action="resolve"]'), '#retest-note'],
  ['Add a thing', 'works', 'book', () => click('[data-action="add-thing"]'), '#thing-expected'],
  ['Update answers', 'works', 'book', () => click('[data-action="edit-things"]'), '#things-form textarea'],
  ['Answer questions', 'safety', 'classes', () => click('[data-action="answer-questions"]'), '#security-inputs-note'],
  ['Update answer', 'design', 'book', () => click('[data-action="edit-answer"]'), '#answer-note'],
  ['Remove page', 'page-info', 'book', () => click('[data-action="remove-page"]'), '#remove-reason'],
  ['Plan task', 'plan', null, async () => { await plan(); click('[data-action="add-task"]'); }, '#task-outcome'],
  ['Discovery', 'discovery', null, () => until(() => document.querySelector('#discovery-idea'), 'discovery loaded'), '#discovery-idea'],
  ['New project idea', 'add-project', null, () => {}, '#new-project-idea'],
  ['App address', 'add-project', null, () => click('[data-project-entry="existing"]'), '#product-url'],
  ['Competitor address', 'competitors', null, () => until(() => document.querySelector('#competitor-url'), 'competitors loaded'), '#competitor-url'],
  ['Page search', 'overview', null, () => {}, '#page-search'],
  ['Board search', 'board', null, () => until(() => document.querySelector('#board-search'), 'the board loaded'), '#board-search'],
];

for (const [name, view, pageId, openForm, field] of forms) {
  test(`${name}: typing goes on through every redraw`, async () => {
    if (name === 'Mark fixed') await addBug();
    app.state.projectEntry = 'idea';
    await app.loadProject('tidepool', { view, pageId });
    await openForm();
    await settled();
    find(field).value = '';
    type(field, 'first ');
    const typedIn = find(field);
    for (const poll of Object.values(polls)) {
      await poll();
      app.render();
      type(field, 'more ');
    }
    assert.equal(find(field).value, 'first more more ');
    assert.equal(document.activeElement, typedIn);
  });
}

test('an open form follows the data around the typing: a question that is gone leaves it, an untouched answer is the newest', async () => {
  const features = await send('/pages/account/features', 'POST', { features: [{ name: 'Read the story', expected: 'The story opens.' }, { name: 'Meet the team', expected: 'Names are shown.' }] });
  const [story, team] = features.pages.find(page => page.id === 'account').features.slice(-2);
  await app.loadProject('tidepool', { view: 'works', pageId: 'account' });
  click('[data-action="edit-things"]');
  type(`#thing-${team.id}-note`, 'The third name has no photo on a phone.');
  choose(`#thing-${team.id}-status`, 'needs_work');
  const project = await send('/pages/account/verdicts', 'PATCH', { features: [{ id: story.id, status: 'pass', note: 'Opened the story from the header.' }] });
  app.state.project = project;
  app.render();
  assert.equal(find(`#thing-${story.id}-note`).value, 'Opened the story from the header.');
  assert.equal(find(`#thing-${story.id}-status`).value, 'pass');
  const account = project.pages.find(page => page.id === 'account');
  account.features = account.features.filter(feature => feature.id !== story.id);
  app.render();
  assert.equal(document.querySelector(`#thing-${story.id}-note`), null);
  assert.equal(find(`#thing-${team.id}-note`).value, 'The third name has no photo on a phone.');
  assert.equal(find(`#thing-${team.id}-status`).value, 'needs_work');
  click('#things-form button[type="submit"]');
  await until(() => !document.querySelector('#things-form'), 'the form saved');
  const saved = app.state.project.pages.find(page => page.id === 'account').features;
  assert.equal(saved.find(feature => feature.id === team.id).note, 'The third name has no photo on a phone.');
  assert.equal(saved.find(feature => feature.id === story.id).note, 'Opened the story from the header.');
});

test('every form says where its text lives: data-keep on the page, or remembered by the app', () => {
  const remembered = ['competitor-form', 'add-project-form'];
  const views = join(repo, 'public/js/views');
  const all = readdirSync(views).flatMap(file => [...readFileSync(join(views, file), 'utf8').matchAll(/<form id="([\w-]+)"[^>]*/g)]);
  const unmarked = all.filter(([tag, id]) => !/ data-(keep|dirty)/.test(tag) && !remembered.includes(id)).map(([, id]) => id);
  assert.ok(all.length >= 16);
  assert.deepEqual(unmarked, []);
});

async function canvas() {
  const { redraw } = await import('../public/js/redraw.mjs');
  const root = document.createElement('div');
  document.body.append(root);
  return { root, redraw };
}

test('an opened section stays open, and unchanged parts are not touched', async () => {
  const { root, redraw } = await canvas();
  const draw = count => redraw(root, `<p>${count} working</p><details><summary>Receipt</summary><p>Same text</p></details><ul><li><button data-card="a">A</button></li></ul>`);
  draw(1);
  const details = root.querySelector('details'), button = root.querySelector('button'), text = root.querySelector('details p').firstChild;
  details.open = true;
  button.focus();
  draw(2);
  assert.equal(root.querySelector('p').textContent, '2 working');
  assert.equal(root.querySelector('details'), details);
  assert.equal(details.open, true);
  assert.equal(root.querySelector('details p').firstChild, text, 'text someone may have selected is the same text');
  assert.equal(document.activeElement, button);
});

test('of two rows that look alike, the one the person is in is kept when another goes or changes', async () => {
  const { root, redraw } = await canvas();
  const row = (title, state) => `<li><strong>${title}</strong><small>${state}</small><textarea data-keep></textarea></li>`;
  redraw(root, `<ul>${row('Slow page', 'open')}${row('Broken link', 'open')}${row('Typo', 'open')}</ul>`);
  const note = root.querySelectorAll('textarea')[1];
  note.value = 'Checked the link again';
  redraw(root, `<ul>${row('Broken link', 'seen by an agent')}${row('Typo', 'open')}</ul>`);
  assert.equal(root.querySelectorAll('li')[0].querySelector('textarea'), note);
  assert.equal(note.value, 'Checked the link again');
  assert.equal(root.querySelectorAll('textarea')[1].value, '');
});

test('a part that other code emptied or wrote into is drawn again, once', async () => {
  const { root, redraw } = await canvas();
  const draw = text => redraw(root, `<div><p class="error">${text}</p></div>`);
  draw('');
  root.querySelector('p').textContent = 'Add a title';
  draw('Add a title');
  assert.equal(root.textContent, 'Add a title');
  root.querySelector('div').replaceChildren();
  draw('Saved');
  assert.equal(root.textContent, 'Saved');
});

test('a button that is switched off while it works gets the keyboard back afterwards', async () => {
  const { root, redraw } = await canvas();
  const draw = off => redraw(root, `<button data-action="refresh" ${off ? 'disabled' : ''}>Refresh</button>`);
  draw(false);
  root.querySelector('button').focus();
  draw(true);
  document.activeElement = document.body;
  draw(false);
  assert.equal(document.activeElement, root.querySelector('button'));
});
