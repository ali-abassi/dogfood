// In a real browser: the app's own timers redraw the page while someone types, reads and uses the keyboard.
import assert from 'node:assert/strict';
import { cpSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { browserSession, checker, repo, startServer } from '../harness.mjs';

const data = mkdtempSync(join(tmpdir(), 'dogfood-redraw-'));
cpSync(join(repo, 'demo'), data, { recursive: true });
const { browser, evaluate: page } = browserSession('dogfood-redraw');
const { check, passed } = checker();
const pause = ms => new Promise(done => setTimeout(done, ms));
let server;

async function until(expression) {
  for (let attempt = 0; attempt < 60; attempt += 1) {
    if (page(expression)) return;
    await pause(150);
  }
  assert.fail(`Browser state not reached: ${expression}`);
}
async function open(query) {
  browser('open', `${server.url}/?project=tidepool&${query}`);
  await until('!!document.querySelector(".page-workspace")');
}
const click = selector => { browser('scrollintoview', selector); browser('click', selector); };
async function typeSlowly(text) {
  for (const word of text.split(' ')) { browser('keyboard', 'type', `${word} `); await pause(700); }
}
// Stands in for a check of all pages: the app asks for its progress once a second, and each answer is different.
const longCheck = `(() => {
  const real = window.fetch; let scanned = 0; window.progressReads = 0;
  const answer = value => Promise.resolve(new Response(JSON.stringify(value), { status: 200, headers: { 'Content-Type': 'application/json' } }));
  window.fetch = (to, options) => {
    if (String(to).endsWith('/tidepool/scan')) return answer({ job: 'long-check' });
    if (!String(to).endsWith('/jobs/long-check')) return real(to, options);
    scanned = scanned % 8 + 1; window.progressReads += 1;
    return answer({ status: 'running', total: 9, scanned, current: 'Page ' + scanned });
  };
  return true;
})()`;

try {
  server = await startServer(data);
  await check('a bug report typed while all pages are checked keeps every word and the cursor', async () => {
    await open('view=overview');
    page(longCheck);
    click('[data-action="scan-all"]');
    await until('window.progressReads > 0');
    click('.page-sidebar [data-page="book"]');
    click('[data-answer-row="works"]');
    click('[data-action="report-bug"]');
    const before = page('window.progressReads');
    await typeSlowly('Reserve does nothing on a phone');
    assert.ok(page('window.progressReads') >= before + 3, 'the page was redrawn while typing');
    assert.equal(page('document.querySelector("#finding-title").value'), 'Reserve does nothing on a phone ');
    assert.equal(page('document.activeElement.id'), 'finding-title');
    page('(document.querySelector("#finding-title").setSelectionRange(8, 12), true)');
    await pause(2200);
    assert.deepEqual(page('[document.querySelector("#finding-title").selectionStart, document.querySelector("#finding-title").selectionEnd]'), [8, 12]);
  });
  await check('on the board, the timer leaves keyboard focus, selected text and an open section alone', async () => {
    const response = await fetch(`${server.url}/api/projects/tidepool/board/cards`, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: server.url }, body: JSON.stringify({ title: 'Check the booking form', request: 'Read every field and say what is unclear. '.repeat(30), backend: 'codex', intent: 'qa', start: false }) });
    const card = await response.json();
    await open(`view=board&card=${card.id}`);
    await until('!!document.querySelector(".board-full-brief")');
    page('(document.querySelector(".board-full-brief").open = true)');
    page('(document.querySelector("[data-board-action=cancel-saved]").focus(), getSelection().selectAllChildren(document.querySelector(".board-request-text p")), true)');
    const chosen = page('getSelection().toString()');
    assert.ok(chosen.length > 100);
    page('(() => { const real = window.fetch; window.boardReads = 0; window.fetch = (to, options) => { if (String(to).endsWith("/board")) window.boardReads += 1; return real(to, options); }; return true; })()');
    await until('window.boardReads >= 2');
    await pause(400);
    assert.equal(page('document.activeElement.dataset.boardAction'), 'cancel-saved');
    assert.equal(page('getSelection().toString()'), chosen);
    assert.equal(page('document.querySelector(".board-full-brief").open'), true);
  });
  await check('a request saved on this device blocks no other screen, and the board can be left without losing it', async () => {
    await open('view=board');
    await until('!!document.querySelector("[data-board-action=new]")');
    click('[data-board-action="new"]');
    browser('fill', '#board-title', 'Half a request');
    await until('[...document.querySelectorAll("[data-board-draft-status]")].some(node => node.textContent === "Draft saved on this device")');
    click('[data-project-view="overview"]');
    await until('!!document.querySelector("#board-unsaved-prompt")');
    click('[data-action="leave-board-draft"]');
    await until('new URLSearchParams(location.search).get("view") === "overview"');
    browser('reload');
    await until('!!document.querySelector("[data-project-view=plan]")');
    await pause(600);
    click('[data-project-view="plan"]');
    await until('new URLSearchParams(location.search).get("view") === "plan"');
    click('[data-project-view="board"]');
    await until('!!document.querySelector("[data-board-action=new]:not([disabled]), #board-title")');
    if (!page('!!document.querySelector("#board-title")')) click('[data-board-action="new"]');
    assert.equal(page('document.querySelector("#board-title").value'), 'Half a request');
  });
  console.log(`\n${passed()} redraw checks passed.`);
} finally { browser('close'); server?.stop(); }
