import { configureProject, recordNativeCheck } from './lib/store.mjs';
import { portfolioRoutes } from './lib/portfolio.mjs';
import './lib/env.mjs';
import { dataStoreIdentity } from './lib/store-identity.mjs';
import { readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import { join, relative } from 'node:path';
import { capturesDir, dataDir, root } from './lib/paths.mjs';
import { servedImagePattern } from './lib/schema.mjs';
import { onboard, onboardingPlan } from './lib/onboard.mjs';
import { currentReview, startReview } from './lib/reviews.mjs';
import { scanPage, scanProject } from './lib/scanner.mjs';
import { projectReport } from './lib/report.mjs';
import { pendingSuggestions } from './lib/suggestions.mjs';
import { acceptMeasuredAnswers, updateFeature, addFeatures, addFeaturesToPages, createFinding, listProjects, projectView, readProject, recordVerdicts, removePage, setCoreFeatures, updateFinding, validationError } from './lib/store.mjs';
import { designGuide, projectDocs } from './lib/project-docs.mjs';
import { captureHistory } from './lib/history.mjs';
import { qaAgentConfigured, qaAgentRuns, startQaAgent } from './lib/qa-agent.mjs';
import { addCompetitor, listCompetitors, removeCompetitor, scanCompetitor, summarizeCompetitor } from './lib/competitors.mjs';
import { runTests, testOverview } from './lib/test-runs.mjs';
import { workflow, addTask, claimTask, updateTask, verifyTask, acceptTask, context } from './lib/tasks.mjs';
import { projectReadiness } from './lib/project-readiness.mjs';
import { readinessRoutes } from './lib/readiness-tools.mjs';
import { projectMapRoutes } from './lib/project-map.mjs';
import { newProjectRoutes } from './lib/new-project.mjs';
import { annotationRoutes } from './lib/annotations.mjs';
import { agentBoardRoutes, startAgentBoardDispatcher } from './lib/agent-board.mjs';
import { qaWorkQueueRoutes } from './lib/qa-work-queue.mjs';

const publicDir = join(root, 'public');
const port = Number(process.env.DOGFOOD_PORT || 4321);
if (!Number.isInteger(port) || port < 1 || port > 65535) {
  console.error(`DOGFOOD_PORT must be a number from 1 to 65535, not "${process.env.DOGFOOD_PORT}".`);
  process.exit(1);
}
const localHosts = new Set([`127.0.0.1:${port}`, `localhost:${port}`]);
const localOrigins = new Set([...localHosts].map(host => `http://${host}`));
// Edits made in the app are attributed to the person using it; agents write through the MCP server.
const person = 'person';
const jobs = new Map();
let dispatcherStarted = false;
const assets = new Map([
  ['/', ['index.html', 'text/html; charset=utf-8']],
  ['/styles.css', ['styles.css', 'text/css; charset=utf-8']],
  ['/favicon.svg', ['favicon.svg', 'image/svg+xml']],
  ['/logo.svg', ['logo.svg', 'image/svg+xml']],
]);

function send(response, status, body, type = 'application/json; charset=utf-8') {
  // Another site must not be able to frame the app and trick a click on Start or Apply.
  if (!response.hasHeader('Content-Security-Policy')) response.setHeader('Content-Security-Policy', "frame-ancestors 'self'");
  response.writeHead(status, { 'Content-Type': type, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
  response.end(type.startsWith('application/json') ? JSON.stringify(body) : body);
}

async function requestJson(request, maximum = 100_000) {
  // Known up front for every browser and fetch request: stopping in the middle of the body would reset the connection instead.
  if (Number(request.headers['content-length']) > maximum) throw validationError('Request is too large.');
  const chunks = []; let length = 0;
  for await (const chunk of request) {
    length += chunk.length;
    if (length > maximum) throw validationError('Request is too large.');
    chunks.push(chunk);
  }
  return jsonObject(Buffer.concat(chunks).toString('utf8'));
}

function jsonObject(text) {
  let value;
  try { value = JSON.parse(text); }
  catch { throw validationError('Request body is not valid JSON.'); }
  if (value === null || typeof value !== 'object') throw validationError('Request body must be a JSON object.');
  return value;
}

async function startTests(projectId, pageId) {
  const { run, project } = await runTests(projectId, pageId);
  return { run, project: projectView(project) };
}

async function scanProjectPage(projectId, pageId, options = {}) {
  await scanPage(projectId, pageId, options);
  return projectView(readProject(projectId));
}

function backgroundJob(id) {
  const job = jobs.get(id);
  if (!job) throw Object.assign(new Error('Job not found.'), { status: 404 });
  return job;
}

// Onboarding scans every page, so it runs in the background and the app polls its progress.
// Pages that fail are reported in `failed`; the job still finishes with its project.
function startOnboarding(input) {
  const plan = onboardingPlan(input);
  const id = randomUUID();
  const job = { status: 'running', total: null, scanned: 0, current: '', projectId: null, failed: [], error: '' };
  jobs.set(id, job);
  onboard(plan, progress => Object.assign(job, progress)).then(
    result => Object.assign(job, { status: 'done', total: result.pageCount, scanned: result.scanned, current: '', projectId: result.project, failed: result.failed, reviewed: result.reviewed, reviewFailed: result.reviewFailed }),
    error => Object.assign(job, { status: 'failed', error: error.message }),
  );
  return { job: id };
}

function runningProjectScan(projectId) {
  return [...jobs].find(([, job]) => job.kind === 'scan' && job.projectId === projectId && job.status === 'running')?.[0];
}

// Rescanning every page also runs in the background; the job lists what changed visually.
// A second request while one runs joins it, so two tabs cannot scan the same pages at once.
function startProjectScan(projectId, options = {}) {
  readProject(projectId);
  const running = runningProjectScan(projectId);
  if (running) return joinedScan(running, options);
  const id = randomUUID();
  const job = { kind: 'scan', options, status: 'running', total: null, scanned: 0, current: '', projectId, failed: [], changed: [], error: '' };
  jobs.set(id, job);
  scanProject(projectId, progress => Object.assign(job, progress), options).then(
    result => Object.assign(job, { status: 'done', total: result.scanned + result.failed.length, scanned: result.scanned, current: '', projectId, failed: result.failed, changed: result.changed }),
    error => Object.assign(job, { status: 'failed', error: error.message }),
  );
  return { job: id };
}

function joinedScan(id, options) {
  if (JSON.stringify(jobs.get(id).options) !== JSON.stringify(options)) throw Object.assign(new Error('A different page check is already running for this project. Wait for it before changing the target or setup.'), { status: 409 });
  return { job: id };
}

function runningCompetitorScan(projectId, competitorId) {
  return [...jobs].find(([, job]) => job.kind === 'competitor' && job.projectId === projectId && job.competitorId === competitorId && job.status === 'running')?.[0];
}

// A competitor scan reads several of their pages at two sizes, so it runs in the background like a project scan.
function startCompetitorScan(projectId, competitorId) {
  if (!listCompetitors(projectId).some(item => item.id === competitorId)) throw Object.assign(new Error(`Competitor ${competitorId} does not exist.`), { status: 404 });
  const running = runningCompetitorScan(projectId, competitorId);
  if (running) return { job: running };
  const id = randomUUID();
  const job = { kind: 'competitor', status: 'running', total: null, scanned: 0, current: '', projectId, competitorId, error: '' };
  jobs.set(id, job);
  scanCompetitor(projectId, competitorId, progress => Object.assign(job, progress)).then(
    () => Object.assign(job, { status: 'done', current: '' }),
    error => Object.assign(job, { status: 'failed', error: error.message }),
  );
  return { job: id };
}

// A failed summary is the model provider's failure, not a bad request.
async function competitorSummary(projectId, competitorId) {
  try { return await summarizeCompetitor(projectId, competitorId); }
  catch (error) { error.status ??= 502; throw error; }
}

const competitorPath = '/api/projects/([a-z0-9-]+)/competitors/([a-z0-9-]+)';
const pagePath = '/api/projects/([a-z0-9-]+)/pages/([a-z0-9-]+)';
const withBody = handler => async (params, request) => projectView(handler(...params, await requestJson(request), person));

function addPageFeatures(projectId, pageId, input, by) {
  return addFeatures(projectId, pageId, input.features, by);
}
const taskPath = '/api/projects/([a-z0-9-]+)/tasks/([a-z0-9-]+)';
const scanOptions = request => request.headers['content-type']?.startsWith('application/json') ? requestJson(request) : {};
const routes = [
  ['GET', '/api/health', () => ({ app: 'dogfood', agentBoardDispatcher: dispatcherStarted, dataStoreIdentity: dataStoreIdentity() })],
  ...agentBoardRoutes(requestJson),
  ...qaWorkQueueRoutes(requestJson),
  ...readinessRoutes(requestJson),
  ...projectMapRoutes(),
  ...newProjectRoutes(requestJson),
  ...annotationRoutes(requestJson),
  ...portfolioRoutes(requestJson),
  ['POST', '/api/projects/([a-z0-9-]+)/configure', async ([id], request) => projectView(configureProject(id, await requestJson(request), person))],
  ['POST', '/api/projects/([a-z0-9-]+)/pages/([a-z0-9-]+)/native-check', async ([id, page], request) => projectView(recordNativeCheck(id, page, await requestJson(request)))],
  ['GET', '/api/projects/([a-z0-9-]+)/workflow', ([id]) => ({ ...workflow(id), plannedPages: projectReadiness(id).pages })],
  ['GET', '/api/projects/([a-z0-9-]+)/context', ([id]) => context(id)],
  ['POST', '/api/projects/([a-z0-9-]+)/tasks', async ([id], request) => addTask(id, await requestJson(request), person)],
  ['PATCH', taskPath, async ([id, task], request) => updateTask(id, task, await requestJson(request), person)],
  ['POST', `${taskPath}/claim`, ([id, task]) => claimTask(id, task, person)],
  ['POST', `${taskPath}/verify`, ([id, task]) => verifyTask(id, task, person)],
  ['POST', `${taskPath}/accept`, ([id, task]) => acceptTask(id, task, person)],
  ['POST', '/api/onboard', (params, request) => requestJson(request).then(startOnboarding), 202],
  ['GET', '/api/jobs/([a-f0-9-]+)', ([id]) => backgroundJob(id)],
  ['GET', '/api/projects', () => listProjects()],
  ['GET', '/api/projects/([a-z0-9-]+)', ([id]) => projectView(readProject(id))],
  ['POST', '/api/projects/([a-z0-9-]+)/scan', async ([id], request) => startProjectScan(id, await scanOptions(request)), 202],
  ['GET', '/api/projects/([a-z0-9-]+)/report', ([id]) => projectReport(id), 200, 'text/markdown; charset=utf-8'],
  ['GET', '/api/projects/([a-z0-9-]+)/suggestions', ([id]) => pendingSuggestions(id)],
  ['GET', '/api/projects/([a-z0-9-]+)/docs', ([id]) => projectDocs(readProject(id))],
  ['GET', '/api/projects/([a-z0-9-]+)/design', ([id]) => designGuide(readProject(id)), 200, 'text/html; charset=utf-8'],
  ['PUT', '/api/projects/([a-z0-9-]+)/core-features', async ([id], request) => projectView(setCoreFeatures(id, (await requestJson(request)).features, person))],
  ['POST', '/api/projects/([a-z0-9-]+)/features', async ([id], request) => projectView(addFeaturesToPages(id, (await requestJson(request)).pages, person))],
  ['GET', '/api/projects/([a-z0-9-]+)/qa-agent', ([id]) => ({ configured: qaAgentConfigured(), runs: qaAgentRuns(id) })],
  ['GET', '/api/projects/([a-z0-9-]+)/competitors', ([id]) => listCompetitors(id)],
  ['POST', '/api/projects/([a-z0-9-]+)/competitors', async ([id], request) => addCompetitor(id, await requestJson(request))],
  ['POST', `${competitorPath}/remove`, ([id, competitorId]) => removeCompetitor(id, competitorId)],
  ['POST', `${competitorPath}/scan`, ([id, competitorId]) => startCompetitorScan(id, competitorId), 202],
  ['POST', `${competitorPath}/summary`, ([id, competitorId]) => competitorSummary(id, competitorId)],
  ['POST', `${pagePath}/remove`, withBody((projectId, pageId, input, by) => removePage(projectId, pageId, input.reason, by))],
  ['GET', `${pagePath}/history`, params => captureHistory(...params)],
  ['POST', `${pagePath}/qa-agent`, async params => ({ configured: true, runs: await startQaAgent(...params) })],
  ['GET', `${pagePath}/visual-review`, params => currentReview(...params)],
  ['POST', `${pagePath}/visual-review`, params => startReview(...params)],
  ['GET', `${pagePath}/qa-runs`, params => testOverview(...params)],
  ['POST', `${pagePath}/qa-runs`, params => startTests(...params)],
  ['POST', `${pagePath}/scan`, async (params, request) => scanProjectPage(...params, await scanOptions(request))],
  ['POST', `${pagePath}/accept-measured`, ([id, page]) => projectView(acceptMeasuredAnswers(id, page, person))],
  ['PATCH', `${pagePath}/features/([a-z0-9-]+)`, withBody(updateFeature)],
  ['POST', `${pagePath}/features`, withBody(addPageFeatures)],
  ['PATCH', `${pagePath}/verdicts`, withBody(recordVerdicts)],
  ['POST', `${pagePath}/findings`, withBody(createFinding)],
  ['PUT', `${pagePath}/findings/([A-Za-z0-9-]+)`, withBody(updateFinding)],
].map(([method, pattern, handler, status = 200, type = 'application/json; charset=utf-8']) => ({ method, pattern: new RegExp(`^${pattern}$`), handler, status, type }));

async function apiResponse(request, pathname) {
  for (const route of routes) {
    const match = request.method === route.method && pathname.match(route.pattern);
    if (match) return { status: route.status, type: route.type, body: await route.handler(match.slice(1), request) };
  }
  return null;
}

const jsModulePattern = /^\/js\/(?:views\/)?[a-z0-9-]+\.mjs$/;

function staticFile(pathname) {
  if (assets.has(pathname)) {
    const [file, type] = assets.get(pathname);
    return { path: join(publicDir, file), type };
  }
  if (jsModulePattern.test(pathname)) return { path: join(publicDir, pathname.slice(1)), type: 'text/javascript; charset=utf-8' };
  if (servedImagePattern.test(pathname)) return { path: join(capturesDir, pathname.slice('/captures/'.length)), type: 'image/png' };
  return null;
}

function rejectedRequest(request) {
  if (!localHosts.has(request.headers.host)) return 'Local host required.';
  // Only reads skip the origin check, so a new write method can never slip past it.
  if (['GET', 'HEAD'].includes(request.method)) return null;
  if (!localOrigins.has(request.headers.origin)) return 'Local origin required.';
  return null;
}

function sendApi(response, api) {
  if (api.type.startsWith('text/html')) response.setHeader('Content-Security-Policy', 'sandbox allow-same-origin');
  return send(response, api.status, api.body, api.type);
}

// A request line such as "GET //" is no valid address, so it matches nothing here.
function requestPath(request) { return URL.parse(request.url, 'http://localhost')?.pathname ?? ''; }

async function handleRequest(request, response) {
  const rejection = rejectedRequest(request);
  if (rejection) return send(response, 403, { error: rejection });
  const pathname = requestPath(request);
  const api = await apiResponse(request, pathname);
  if (api) return sendApi(response, api);
  const asset = request.method === 'GET' && staticFile(pathname);
  if (asset) return send(response, 200, readFileSync(asset.path), asset.type);
  return send(response, 404, { error: 'Not found' });
}

// A failed command also has a `status`, its exit code; Node refuses to send 1 and browsers wait for more after 128.
function isErrorStatus(status) { return Number.isInteger(status) && status >= 400 && status <= 599; }
function errorResponse(error) {
  if (error.code === 'ENOENT') return [404, 'Not found'];
  if (isErrorStatus(error.status)) return [error.status, error.message];
  console.error(error);
  return [500, 'dogfood could not complete the request.'];
}

function handle(request, response) {
  handleRequest(request, response).catch(error => {
    const [status, message] = errorResponse(error);
    // An error thrown here would end the server, and headers can only be sent once.
    if (response.headersSent) response.destroy();
    else send(response, status, { error: message });
  });
}

const server = createServer(handle);
server.on('error', error => {
  console.error(error.code === 'EADDRINUSE'
    ? `Port ${port} is already in use; dogfood may already be running at http://127.0.0.1:${port}. Set DOGFOOD_PORT to a free port, such as ${port === 4322 ? 4323 : 4322}.`
    : `dogfood could not start on port ${port}: ${error.message}`);
  process.exit(1);
});
server.listen(port, '127.0.0.1', () => {
  startAgentBoardDispatcher();
  dispatcherStarted = true;
  console.log(`dogfood: http://127.0.0.1:${port} · data: ${relative(root, dataDir) || '.'}`);
});
