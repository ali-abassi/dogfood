// Acceptance: screenshots on both devices, what the page check measured (in plain words under the
// answer it affects), accessibility, expected behavior, adding an app, and the first-run welcome
// (needs agent-browser).
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';

const repo = fileURLToPath(new URL('../..', import.meta.url));
const data = mkdtempSync(join(tmpdir(), 'dogfood-ui2-proof-'));
const empty = mkdtempSync(join(tmpdir(), 'dogfood-ui2-empty-'));
cpSync(join(repo, 'demo'), data, { recursive: true });
process.env.DOGFOOD_DATA = data;
const store = await import(join(repo, 'lib/store.mjs'));

const facts = (overrides = {}) => ({
  loadMs: 1830, consoleErrors: ['Warning: slot list failed to parse'], pageErrors: [], failedRequests: [], horizontalOverflow: false,
  requests: [{ method: 'GET', url: 'https://tidepool.example/api/slots?day=sat', status: 200 }],
  links: [{ href: 'https://tidepool.example/classes', text: 'Classes' }, { href: 'https://instagram.com/tidepool', text: 'Instagram' }],
  seo: { title: 'Book a lesson · Tidepool', description: 'Pick a class and a time.', canonical: null, robots: null, lang: 'en', h1Count: 1 },
  accessibility: { imagesWithoutAlt: 0, unlabeledFields: 2, unnamedButtons: 1 },
  headers: { 'x-frame-options': 'DENY', 'content-security-policy': null },
  ...overrides,
});
store.recordScan('tidepool', 'book', {
  sourceUrl: 'https://tidepool.example/book', actor: 'Signed-out visitor', tier: 'automated',
  desktop: { file: join(repo, 'demo/captures/tidepool/book.png'), viewport: '1440 × 900', facts: facts() },
  mobile: { file: join(repo, 'demo/captures/tidepool/book.png'), viewport: '390 × 844', facts: facts({ pageErrors: ['TypeError: slots is undefined'], failedRequests: [{ method: 'POST', url: 'https://tidepool.example/api/hold', status: 503 }], horizontalOverflow: true }) },
});
const manifestFile = join(data, 'projects/tidepool.json');
const manifest = JSON.parse(readFileSync(manifestFile, 'utf8'));
manifest.pages.find(item => item.id === 'book').features[0].expected = 'Lists all four classes with their ages.';
// A page whose mobile view was never captured, and never scanned.
Object.assign(manifest.pages.find(item => item.id === 'home'), { scan: null });
manifest.pages.find(item => item.id === 'home').captures.mobile = { state: 'blocked', reason: 'Not captured yet.' };
writeFileSync(manifestFile, JSON.stringify(manifest, null, 2));

// A competitor already scanned and summarized; the demo screenshot stands in for its page.
const rivalShots = join(data, 'captures/tidepool/competitors/rival-example');
mkdirSync(rivalShots, { recursive: true });
for (const file of ['landing.png', 'landing-mobile.png']) cpSync(join(repo, 'demo/captures/tidepool/book.png'), join(rivalShots, file));
const rivalShot = file => ({ path: `/captures/tidepool/competitors/rival-example/${file}`, pixelWidth: 1440, pixelHeight: 900 });
mkdirSync(join(data, 'competitors'), { recursive: true });
writeFileSync(join(data, 'competitors/tidepool.json'), JSON.stringify({ competitors: [{
  id: 'rival-example', name: 'Rival Swim', url: 'https://rival.example/', addedAt: '2026-09-29T08:00:00.000Z',
  scan: { scannedAt: '2026-09-29T08:00:00.000Z', pages: [{ id: 'landing', name: 'Home', url: 'https://rival.example/', title: 'Rival Swim', description: 'Swim lessons near you.', siteName: 'Rival Swim', headings: [{ level: 1, text: 'Book in seconds' }], text: 'Lessons from $12.', captures: { desktop: rivalShot('landing.png'), mobile: rivalShot('landing-mobile.png') } }] },
  summary: { whatTheyDo: 'Swim lessons booked online.', whoItsFor: 'Parents.', pricing: 'From $12 a lesson.', howTheySell: 'Speed.', keyFeatures: ['Book a lesson'], theyDoBetter: ['Weekend classes'], weDoBetter: ['Age-matched classes'], ideasToTake: ['Show prices up front'], summarizedAt: '2026-09-29T08:05:00.000Z', scannedAt: '2026-09-29T08:00:00.000Z' },
}] }));

const guideCheckout = join(data, 'guide-checkout');
mkdirSync(guideCheckout);
writeFileSync(join(guideCheckout, 'design.html'), '<!doctype html><html lang="en"><head><title>Guide security fixture</title></head><body><main><h1>Guide fixture</h1><script>window.guideScriptRan=true</script><button onclick="window.guideEventRan=true">Example control</button></main></body></html>');
store.createProject({ id: 'zz-guide-security', name: 'ZZ Guide security fixture', checkout: guideCheckout });

const session = process.env.DOGFOOD_BROWSER_SESSION || `dogfood-ui2-proof-${process.pid}`;
let passed = 0;
const servers = [];
// Synchronous browser commands block socket-close handling. Keep native fixture
// requests off the idle keepalive pool (Node 22 can reuse a server-closed socket).
const fixtureRequest = { headers: { Connection: 'close' } };

async function freePort() {
  return new Promise(done => { const probe = createServer(); probe.listen(0, '127.0.0.1', () => { const { port } = probe.address(); probe.close(() => done(port)); }); });
}

async function startServer(dataDir) {
  const port = await freePort();
  const url = `http://127.0.0.1:${port}`;
  servers.push(spawn(process.execPath, [join(repo, 'server.mjs')], { env: { ...process.env, DOGFOOD_PORT: String(port), DOGFOOD_DATA: dataDir }, stdio: 'ignore' }));
  for (let attempt = 0; attempt < 50; attempt += 1) {
    try {
      const response = await fetch(`${url}/api/projects`, fixtureRequest);
      await response.arrayBuffer();
      if (response.ok) return url;
    } catch { /* starting */ }
    await new Promise(done => setTimeout(done, 100));
  }
  throw new Error('server did not start');
}

const browser = (...args) => execFileSync('agent-browser', ['--session', session, ...args], { encoding: 'utf8', timeout: 60_000 });
function page(expression) {
  const value = JSON.parse(browser('eval', `JSON.stringify(${expression})`).trim());
  return typeof value === 'string' ? JSON.parse(value) : value;
}
const settle = () => browser('wait', '700');
const click = selector => page(`(document.querySelector(${JSON.stringify(selector)})?.click(), true)`);
const text = selector => page(`document.querySelector(${JSON.stringify(selector)})?.textContent ?? ''`);
function check(name, body) {
  body();
  passed += 1;
  console.log(`ok ${passed} - ${name}`);
}

// Replaces window.fetch for the listed API paths and records what the app sent.
function stubApi(responses) {
  page(`(() => {
    const responses = ${JSON.stringify(responses)};
    window.__calls = [];
    const real = window.fetch.bind(window);
    window.fetch = (input, options = {}) => {
      const path = new URL(String(input), location.href).pathname;
      const key = (options.method || 'GET') + ' ' + path;
      if (!(key in responses)) return real(input, options);
      window.__calls.push({ key, body: options.body ? JSON.parse(options.body) : null });
      const [status, body] = responses[key];
      return Promise.resolve(new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } }));
    };
    return true;
  })()`);
}

try {
  const url = await startServer(data);
  const project = await (await fetch(`${url}/api/projects/tidepool`, fixtureRequest)).json();
  browser('open', url);
  browser('set', 'viewport', '1440', '900');
  settle();

  const overviewMark = (pageId, answer) => page(`document.querySelector('[data-overview-page="${pageId}"] [data-answer-mark][aria-label^="${answer}:"]')?.getAttribute('aria-label')`);
  check('the overview shows what the page check found: errors under Works as expected, sideways scrolling under Easy to use', () => {
    assert.equal(overviewMark('book', 'Works as expected'), 'Works as expected: Needs work');
    assert.equal(overviewMark('book', 'Easy to use'), 'Easy to use: Needs work');
  });

  click('[data-page="book"]');
  settle();
  check('the page shows the computer and the phone screenshot side by side', () => {
    assert.equal(page(`Boolean(document.querySelector('.report-screen-desktop img'))`), true);
    assert.equal(page(`Boolean(document.querySelector('.report-screen-mobile img'))`), true);
    const [desktop, mobile] = page(`['desktop', 'mobile'].map(device => document.querySelector('.report-screen-' + device).getBoundingClientRect().width)`);
    assert.ok(mobile < desktop, 'the phone screenshot is shown narrower than the computer one');
  });
  check('Check again is a quiet link and the report keeps one blue button', () => {
    assert.equal(page(`Boolean(document.querySelector('.report-section-heading button[data-action="scan"]'))`), true);
    assert.ok(page(`document.querySelectorAll('.page-workspace .save-button').length`) <= 1, 'one filled blue button per view');
  });
  const answerText = (id, selector = `[data-answer-detail="${id}"]`) => {
    click(`[data-answer-row="${id}"]`);
    settle();
    const content = text(selector);
    click('[data-action="back-to-report"]');
    settle();
    return content;
  };
  check('the page check\'s measurements appear in plain words under the answer they affect', () => {
    const works = answerText('works');
    for (const expected of ['TypeError: slots is undefined', 'https://tidepool.example/api/hold', '503']) assert.ok(works.includes(expected), `Works as expected should show ${expected}`);
    const speed = answerText('speed');
    assert.match(speed, /Load time on a computer\s*1\.8 s/);
    assert.ok(speed.includes('Book a lesson · Tidepool'), 'the page title');
    const ease = answerText('ease');
    assert.match(ease, /Scrolls sideways on a phone\s*Yes/);
    assert.match(ease, /Buttons without a name\s*1/);
    const safety = answerText('safety');
    assert.match(safety, /Cannot be hidden inside another site\s*Yes/, 'x-frame-options: DENY');
    assert.match(safety, /Limits which scripts can run\s*No/, 'no content security policy');
  });
  check('things people can do show what should happen', () => {
    assert.ok(answerText('works').includes('Lists all four classes with their ages.'));
  });
  check('About this page gives its title and description, links split by site, and the APIs it calls', () => {
    click('.report-info-link'); settle();
    const about = text('[data-about]');
    for (const expected of ['Book a lesson · Tidepool', 'Pick a class and a time.', 'Classes', '/classes', 'Instagram', 'https://instagram.com/tidepool', 'GET /api/slots']) assert.ok(about.includes(expected), `About should show ${expected}`);
    assert.match(about, /On this site · 1/);
    assert.match(about, /Elsewhere · 1/);
    assert.equal(page(`document.querySelector('[data-about] [data-links]').open`), false, 'links are folded');
    click('[data-action=back-to-report]'); settle();
  });
  check('Easy to use includes the accessibility questions', () => {
    assert.match(answerText('ease'), /keyboard/i);
  });

  const rescanned = structuredClone(project);
  stubApi({ 'POST /api/projects/tidepool/pages/book/scan': [200, rescanned] });
  click('.report-section-heading button[data-action="scan"]');
  settle();
  check('Check again posts to the page scan API', () => {
    const calls = page('window.__calls');
    assert.deepEqual(calls.map(item => item.key), ['POST /api/projects/tidepool/pages/book/scan']);
  });

  click('[data-page="home"]');
  settle();
  check('a page without a phone screenshot says why', () => {
    assert.match(text('.report-screen-mobile'), /Not captured yet/);
  });

  click('[data-project-view="competitors"]');
  settle();
  check('Competitors lists each competitor with its screenshot and what they do, under a form to add another', () => {
    assert.match(text('.competitor-card'), /Rival Swim/);
    assert.match(text('.competitor-card'), /Swim lessons booked online/);
    assert.equal(page(`Boolean(document.querySelector('.competitor-card img'))`), true);
    assert.equal(page(`document.querySelector('#competitor-url')?.type`), 'url');
  });
  click('[data-competitor-id="rival-example"]');
  settle();
  check('a competitor shows its summary compared with the project, then each page with both screenshots and its headings', () => {
    const detail = text('.competitor-detail');
    for (const expected of ['What they do', 'From $12 a lesson.', 'They do better', 'Weekend classes', 'We do better', 'Book in seconds']) assert.ok(detail.includes(expected), `detail should show ${expected}`);
    assert.equal(page(`document.querySelectorAll('.competitor-page .screen-frame img').length`), 2);
  });
  click('[data-action="close-competitor"]');
  settle();

  click('[data-project-view="overview"]');
  settle();
  click('[data-action="add-project"]');
  settle();
  click('[data-project-entry="existing"]');
  settle();
  check('Existing app opens a form asking only for the URL, with optional name and signed-in profile', () => {
    assert.equal(page(`document.querySelector('#add-project-form input[type="url"]')?.required`), true);
    assert.equal(page(`Boolean(document.querySelector('#add-project-form input[name="name"]'))`), true);
    assert.equal(page(`Boolean(document.querySelector('#add-project-form input[name="browserProfile"]'))`), true);
  });
  stubApi({ 'POST /api/onboard': [202, { job: 'job-1' }], 'GET /api/jobs/job-1': [200, { status: 'done', total: 5, scanned: 5, current: null, projectId: 'tidepool', error: '' }] });
  page(`(() => { const form = document.querySelector('#add-project-form'); form.querySelector('input[type="url"]').value = 'https://tidepool.example/'; form.querySelector('input[name="name"]').value = 'Tidepool'; form.querySelector('input[name="browserProfile"]').value = 'Default'; form.requestSubmit(); return true; })()`);
  browser('wait', '2500');
  check('submitting Add project starts onboarding, follows its progress, and opens the new project', () => {
    const calls = page('window.__calls');
    assert.deepEqual(calls[0], { key: 'POST /api/onboard', body: { url: 'https://tidepool.example/', name: 'Tidepool', browserProfile: 'Default' } });
    assert.ok(calls.some(item => item.key === 'GET /api/jobs/job-1'));
    assert.equal(page(`Boolean(document.querySelector('section[aria-label="Project overview"]'))`), true);
    assert.equal(page(`document.querySelector('#project-select')?.value`), 'tidepool');
  });

  browser('set', 'viewport', '390', '844');
  click('[data-page="book"]');
  settle();
  check('the report and its answers fit a phone screen', () => {
    assert.equal(page('document.documentElement.scrollWidth <= window.innerWidth + 1'), true);
    for (const id of ['works', 'speed', 'safety']) {
      click(`[data-answer-row="${id}"]`);
      settle();
      assert.equal(page('document.documentElement.scrollWidth <= window.innerWidth + 1'), true, `${id} scrolls sideways`);
      click('[data-action="back-to-report"]');
      settle();
    }
  });

  const guideUrl = `${url}/api/projects/zz-guide-security/design`;
  const guideResponse = await fetch(guideUrl, fixtureRequest);
  check('standalone project HTML guides have a response-level sandbox', () => {
    assert.equal(guideResponse.status, 200);
    assert.equal(guideResponse.headers.get('content-security-policy'), 'sandbox allow-same-origin');
  });
  browser('open', guideUrl);
  browser('wait', 'h1');
  check('standalone guide scripts and inline events cannot run on the Dogfood origin', () => {
    assert.equal(page('window.guideScriptRan === undefined'), true);
    click('button');
    assert.equal(page('window.guideEventRan === undefined'), true);
  });

  const emptyUrl = await startServer(empty);
  browser('set', 'viewport', '1440', '900');
  browser('open', emptyUrl);
  settle();
  click('[data-project-entry="existing"]');
  settle();
  check('with no projects yet, the app opens on Add project instead of an error', () => {
    assert.equal(page(`Boolean(document.querySelector('#add-project-form input[type="url"]'))`), true);
    assert.doesNotMatch(page('document.body.textContent'), /could not open/i);
  });
  page(`(() => { const form = document.querySelector('#add-project-form'); form.querySelector('input[type="url"]').value = 'ftp://nope'; form.requestSubmit(); return true; })()`);
  settle();
  check('an invalid URL is explained without starting onboarding', () => {
    assert.match(page(`document.querySelector('#add-project-form [role="alert"]')?.textContent ?? ''`), /http:\/\/ or https:\/\//);
    assert.equal(page(`document.querySelector('#add-project-form button[type="submit"]')?.disabled`), false);
  });

  const errors = browser('errors').trim();
  check('no page errors were thrown', () => assert.ok(!/error/i.test(errors) || /no errors/i.test(errors), errors));
  console.log(`\n${passed} checks passed`);
} catch (error) {
  console.error(`FAILED after ${passed} passing checks:`, error.message);
  process.exitCode = 1;
} finally {
  if (!process.env.DOGFOOD_BROWSER_SESSION) { try { browser('close'); } catch { /* already closed */ } }
  servers.forEach(server => server.kill());
  rmSync(data, { recursive: true, force: true });
  rmSync(empty, { recursive: true, force: true });
}
