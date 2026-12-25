import { platformTools } from './lib/platform-contract.mjs';
import { configureProject, recordNativeCheck } from './lib/store.mjs';
import { portfolioTools } from './lib/portfolio.mjs';
import './lib/env.mjs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readinessTools } from './lib/readiness-tools.mjs';
import { projectMapTools } from './lib/project-map.mjs';
import { newProjectTools } from './lib/new-project.mjs';
import { annotationTools } from './lib/annotations.mjs';
import { workflowTools } from './lib/workflow-tools.mjs';
import { agentBoardTools } from './lib/agent-board-tools.mjs';
import { qaWorkQueueTools } from './lib/qa-work-queue.mjs';
import { readFileSync, realpathSync } from 'node:fs';
import { onboardProject } from './lib/onboard.mjs';
import { scanPage, scanProject } from './lib/scanner.mjs';
import {
  addFeatures, createFinding, createProject, listProjects, pageById, projectView, readProject, recordCapture,
  acceptMeasuredAnswers, updateFeature, recordDeployment, setFixtureSetup, recordVerdicts, registerPage, removePage, retireFeature, saveAudit, setBrowserProfile, setConnections, setCoreFeatures, updateFinding,
} from './lib/store.mjs';
import { auditKeys, captureTiers, checkKeys, connectionProvenance, devices, httpMethods, severities, verdicts } from './lib/schema.mjs';
import { runTests } from './lib/test-runs.mjs';
import { projectReport } from './lib/report.mjs';
import { pendingSuggestions } from './lib/suggestions.mjs';
import { startReview } from './lib/reviews.mjs';
import { addCompetitor, listCompetitors, recordCompetitorSummary, scanCompetitor, summarizeCompetitor } from './lib/competitors.mjs';
import { dataDir } from './lib/paths.mjs';
import { auditDependencyKeys } from './lib/audit-evidence.mjs';
import { pageLiveDebts } from './lib/completion.mjs';
import { freshToolRequest, watchToolList } from './lib/mcp-runtime.mjs';

function competitorOf(competitors, id) {
  return competitors.find(item => item.id === id);
}

// Agents get what each page says and where its screenshots are, not the stored page text.
function competitorPageView(page) {
  if (page.error) return { name: page.name, url: page.url, error: page.error };
  const screenshots = Object.fromEntries(Object.entries(page.captures).map(([device, shot]) => [device, `${dataDir}${shot.path}`]));
  return { name: page.name, url: page.url, title: page.title, description: page.description, headings: page.headings.map(heading => heading.text), screenshots };
}

function competitorView(competitor) {
  const { id, name, url, summary, scan } = competitor;
  return { id, name, url, scannedAt: scan?.scannedAt ?? null, summary, pages: (scan?.pages ?? []).map(competitorPageView) };
}

const supportedVersions = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05'];
const agentPattern = /^[A-Za-z0-9-]{1,40}$/;
// Set for the worker that runs one call. The checks and agents that call starts must not inherit it.
const isWorker = process.env.DOGFOOD_MCP_DIRECT === '1';
delete process.env.DOGFOOD_MCP_DIRECT;
const packageInfo = JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8'));
const verdictValues = [...verdicts];
const verdictSchema = {
  type: 'object',
  properties: {
    status: { type: 'string', enum: verdictValues },
    note: { type: 'string', description: 'Evidence note supporting the verdict; pass, needs_work, and blocked require at least 12 characters.' },
  },
  required: ['status', 'note'],
};
const featureVerdictSchema = { ...verdictSchema, properties: { ...verdictSchema.properties, status: { type: 'string', enum: [...verdictValues, 'awaiting_live'] } } };
const scanProperties = {
  liveUrl: { type: 'string', description: 'Explicit live target URL. Rebase each exact registered path/query/hash onto this origin; keep local configuration unchanged.' },
  browserProfile: { type: 'string', description: 'Chrome profile for this scan, such as Default; leave existing sessions open.' },
  requiredRole: { type: 'string', description: 'Required role; a visible registered roleProof must verify it on both viewports.' },
  fixtures: { type: 'array', items: { type: 'string' }, description: 'Explicit opt-in to named project fixtureSetup commands. Local only; refused for live scans.' },
};
const dependencySchema = { type: 'array', items: { type: 'string', enum: [...auditDependencyKeys] }, minItems: 1, maxItems: 20, description: 'Bounded facts this exact audit question depends on. Unchanged facts and scan context can carry its answer. Human judgments require fingerprint and reviewed captures. Custom questions need explicitly selected dependsOn; without it, auditReuseWarnings explains review-each-scan behavior. loadMs and links must be measured to carry.' };
const projectPageProperties = {
  project: { type: 'string', description: 'Project ID already registered in dogfood.' },
  page: { type: 'string', description: 'Page ID within the selected project.' },
};
const projectPageRequired = ['project', 'page'];
const auditVerdictSchema = {
  type: 'object',
  properties: Object.fromEntries(auditKeys.map(key => [key, {
    type: 'array',
    items: { type: 'object', properties: { id: { type: 'string' }, dependsOn: dependencySchema, ...verdictSchema.properties }, required: ['id', ...verdictSchema.required] },
  }])),
};
const connectionsSchema = {
  type: 'array',
  items: {
    type: 'object',
    properties: {
      id: { type: 'string' }, name: { type: 'string' }, method: { type: 'string', enum: [...httpMethods] },
      endpoint: { type: 'string' }, sends: { type: 'string' }, receives: { type: 'string' }, source: { type: 'string' },
      provenance: { type: 'string', enum: [...connectionProvenance] },
    },
    required: ['id', 'name', 'method', 'endpoint', 'sends', 'receives', 'source', 'provenance'],
  },
};

function objectSchema(properties, required, extra = {}) {
  return { type: 'object', properties, required, ...extra };
}

function byAgent(agent) {
  if (typeof agent !== 'string' || !agentPattern.test(agent)) throw new Error('Agent name must contain 1–40 letters, numbers, or hyphens.');
  return `agent:${agent}`;
}

function projectList() {
  return listProjects().map(project => ({
    ...project,
    completePages: projectView(readProject(project.id)).pages.filter(page => page.progress.complete).length,
  }));
}

// The tool an agent calls next for each unmet requirement, so it never has to guess.
// What resolves each unmet requirement: the screenshots, the page check, the six answers, and blocking bugs.
const requirementTools = {
  capture: 'dogfood_scan_page',
  scan: 'dogfood_scan_page',
  design: 'dogfood_ai_review or dogfood_record_verdicts with checks.design',
  purpose: 'dogfood_ai_review or dogfood_record_verdicts with checks.purpose',
  ease: 'dogfood_ai_review or dogfood_record_verdicts with checks.ease, then the accessibility questions with dogfood_record_verdicts',
  safety: 'dogfood_record_verdicts with the security and scraping questions',
  speed: 'dogfood_scan_page for the load time, then dogfood_record_verdicts with the seo questions',
  works: 'dogfood_add_features for what people can do here, then dogfood_record_verdicts with features after trying each one; dogfood_add_issue for bugs',
  issues: 'dogfood_resolve_issue (after retesting the fix)',
};

function requirementTool(id) {
  if (id.startsWith('feature:')) return 'dogfood_record_verdicts with features';
  if (id.startsWith('audit:')) return 'dogfood_record_verdicts with audit';
  return requirementTools[id] ?? 'dogfood_page';
}

function pageEvidenceSummary(page) {
  return {
    auditReuseWarnings: page.auditReuseWarnings ?? [],
    liveDebt: pageLiveDebts(page).map(feature => ({ feature: feature.id, name: feature.name, ...feature.liveDebt })),
    measuredAnswers: (page.measuredAnswers ?? []).map(({ key, id, question, status, note }) => ({ key, id, question, status, note })),
  };
}

function pageOutcome(page, issue) {
  const outcome = {
    page: page.id,
    name: page.name,
    status: page.progress.status,
    complete: page.progress.complete,
    accepted: page.progress.accepted ?? false,
    checkoutFingerprint: page.progress.checkoutFingerprint ?? null,
    acceptanceMissing: (page.progress.acceptanceRequirements ?? []).filter(item => !item.met),
    changedSinceReview: page.progress.changedSinceReview,
    ...pageEvidenceSummary(page),
    answers: page.progress.answers.map(({ id, name, status, summary }) => ({ id, name, status, summary })),
    missing: page.progress.requirements.filter(item => !item.met).map(({ id, label, missing }) => ({ id, label, missing, tool: requirementTool(id) })),
  };
  return issue ? { ...outcome, issue } : outcome;
}

function pageOutcomeFrom(project, pageId, issue) {
  return pageOutcome(pageById(projectView(project), pageId), issue);
}

function savePage(pageId, save) {
  return pageOutcomeFrom(save(), pageId);
}

function nextPages({ project }) {
  return projectView(readProject(project)).pages.filter(page => !page.progress.complete).map(page => pageOutcome(page));
}

// A stored relative checkout starts at Dogfood's folder; the one an agent sends starts at the agent's.
function fromAgentFolder(input) {
  const checkout = typeof input?.checkout === 'string' && input.checkout.trim();
  return checkout ? { ...input, checkout: resolve(checkout) } : input;
}

function createDogfoodProject(input) {
  const project = createProject(fromAgentFolder(input));
  return { project: project.id, name: project.name, pageCount: project.pages.length };
}

function register({ project, page }) {
  return savePage(page.id, () => registerPage(project, page));
}

function addPageFeatures({ project, page, agent, features }) {
  return savePage(page, () => addFeatures(project, page, features, byAgent(agent)));
}

function keepExistingQuestions(audit, currentAudit) {
  return Object.fromEntries(Object.entries(audit).map(([key, rows]) => {
    const existing = currentAudit[key] ?? [];
    return [key, rows.map(row => questionInput(row, existing.find(item => item.id === row.id)))];
  }));
}

function questionInput(row, previous = {}) {
  return row.question === undefined || previous.question === row.question ? { ...previous, ...row } : row;
}

function checklist({ project, page, agent, audit }) {
  const current = pageById(readProject(project), page);
  return savePage(page, () => saveAudit(project, page, { audit: keepExistingQuestions(audit, current.audit) }, byAgent(agent)));
}

function complete({ project, page }) {
  const current = pageById(projectView(readProject(project)), page);
  if (!current.progress.complete) {
    const missing = current.progress.requirements.filter(item => !item.met).map(item => `- ${item.id}: ${item.missing}`).join('\n');
    throw new Error(missing);
  }
  return `Page ${current.name} QA is complete with status ${current.progress.status}.`;
}

function capture({ project, page, ...input }) {
  return savePage(page, () => recordCapture(project, page, input));
}

function addIssue({ project, page, agent, severity, title, detail, attachCapture = false }) {
  const saved = createFinding(project, page, { severity, title, detail, attachCapture }, byAgent(agent));
  const finding = pageById(saved, page).findings.at(-1);
  return pageOutcomeFrom(saved, page, finding.id);
}

function resolveIssue({ project, page, agent, issue, note }) {
  return savePage(page, () => updateFinding(project, page, issue, { status: 'resolved', note }, byAgent(agent)));
}

async function runPageTests({ project, page }) {
  const { run } = await runTests(project, page);
  return { run };
}

function onboardWithOptionalReview({ confirmAiReviewUsage, ...input }) {
  return onboardProject({ ...input, aiReview: confirmAiReviewUsage === true });
}

async function scanRegisteredPage({ project, page, ...options }) {
  await scanPage(project, page, options);
  return pageOutcomeFrom(readProject(project), page);
}

async function scanEntireProject({ project, ...options }) {
  const result = await scanProject(project, undefined, options);
  return { project, scanned: result.scanned, failed: result.failed, changed: result.changed };
}

async function reviewPage({ project, page, confirmUsage }) {
  if (confirmUsage !== true) throw new Error('This review sends the screenshot to a model provider and spends usage; pass confirmUsage: true to continue.');
  return startReview(project, page);
}

const definitions = [
  {
    name: 'dogfood_onboard_project',
    description: 'Create a project from one HTTP(S) URL, discover same-site pages from rendered links and the sitemap, then scan each page into validated desktop and mobile evidence. Prefer this over manual project and page registration.',
    inputSchema: objectSchema({
      url: { type: 'string', description: 'HTTP or HTTPS URL of the product to onboard.' },
      name: { type: 'string', description: 'Optional project name; its slug becomes the project ID.' },
      id: { type: 'string', description: 'Optional project ID seed used when name is not provided.' },
      browserProfile: { type: 'string', description: 'Optional Chrome profile name such as Default for signed-in scans.' },
      confirmAiReviewUsage: { type: 'boolean', description: 'Optional: true also runs the AI review on every scanned page so each arrives with suggested features. It sends screenshots to DeepSeek and costs under a tenth of a cent per page.' },
    }, ['url']),
    run: onboardWithOptionalReview,
  },
  {
    name: 'dogfood_scan_page',
    description: 'Rescan one registered page at desktop and mobile sizes, save validated screenshots and measured facts, and return its compact QA outcome. Prefer this over recording captures by hand.',
    inputSchema: objectSchema({ ...projectPageProperties, ...scanProperties }, projectPageRequired),
    run: scanRegisteredPage,
  },
  {
    name: 'dogfood_scan_project',
    description: 'Rescan every page of a project at desktop and mobile sizes, and list which pages changed visually since the previous scan.',
    inputSchema: objectSchema({ project: projectPageProperties.project, ...scanProperties }, ['project']),
    run: scanEntireProject,
  },
  {
    name: 'dogfood_suggestions',
    description: 'List the AI review\'s suggested features that pages do not list yet, across the whole project. Add the ones that match the page with dogfood_add_features.',
    inputSchema: objectSchema({ project: projectPageProperties.project }, ['project']),
    run: ({ project }) => pendingSuggestions(project),
  },
  {
    name: 'dogfood_report',
    description: 'Get a Markdown QA report for a project: what needs attention, every page with what it still misses, open issues, and what the evidence does not prove. Use it to report QA status to a person.',
    inputSchema: objectSchema({ project: projectPageProperties.project }, ['project']),
    run: ({ project }) => projectReport(project),
  },
  {
    name: 'dogfood_projects',
    description: 'List registered dogfood projects with page totals and the number whose evidence-based QA completion gate is satisfied.',
    inputSchema: objectSchema({}, []),
    run: projectList,
  },
  {
    name: 'dogfood_create_project',
    description: 'Create an empty project from a checkout or URL. Use dogfood_init for checkout-first planning, or dogfood_onboard_project to discover an existing site.',
    inputSchema: objectSchema({
      id: { type: 'string', description: 'Lowercase project ID using letters, numbers, and hyphens.' },
      name: { type: 'string', description: 'Human-readable product or project name.' },
      description: { type: 'string', description: 'Short description of the product being checked.' },
      url: { type: 'string', description: 'HTTP or HTTPS URL of the product.' },
      environment: { type: 'string', description: 'Environment under review, such as local, preview, or production.' },
      servesCheckout: { type: 'boolean', description: 'Explicit declaration that this environment runs the checkout. Loopback is inferred; does not independently prove deployment.' },
      checkout: { type: 'string', description: 'Optional local checkout path; needed only for focused tests.' },
      browserProfile: { type: 'string', description: 'Optional Chrome profile name (for example Default) so scans see signed-in pages.' },
      guidelines: { type: 'array', items: { type: 'string' }, description: 'Optional project-specific QA guidance.' },
      signedOutMarkers: { type: 'array', items: { type: 'string' }, description: 'Optional phrases that mean a signed-out screen (default: Sign in, Log in, Try the workspace); a scan of a signed-in page showing one fails instead of passing.' },
    }, ['id', 'name']),
    run: createDogfoodProject,
  },
  {
    name: 'dogfood_register_page',
    description: 'Register or update one page and its feature inventory, route, test plan, and explicit untested boundary before collecting QA evidence.',
    inputSchema: objectSchema({
      project: projectPageProperties.project,
      page: objectSchema({
        id: { type: 'string', description: 'Stable lowercase page ID using letters, numbers, and hyphens.' },
        name: { type: 'string', description: 'Human-readable page name.' },
        group: { type: 'string', description: 'Navigation group such as Public or Account.' },
        route: { type: 'string', description: 'Route checked within the product.' },
        url: { type: 'string', description: 'Optional full page URL when the route alone does not locate it, for example https://app.example/#/billing in a hash-routed app. Scans open this URL.' },
        requiredRole: { type: 'string', description: 'Role needed to see the real page. A roleProof and explicit profile/fixture are required.' },
        roleProof: objectSchema({ selector: { type: 'string' }, expectedText: { type: 'string' } }, ['selector', 'expectedText']),
        fixture: { type: 'array', items: { type: 'string' }, description: 'Named local prerequisites that must be explicitly opted in during scans.' },
        signedIn: { type: 'boolean', description: 'Optional: true when the page needs a signed-in visitor; a scan that lands signed out fails its captures instead of passing.' },
        expectedStatus: { type: 'integer', description: 'Optional: the HTTP status the page itself is meant to answer with, such as 404 for a not-found page, so a scan does not count it as a failed request.' },
        features: { type: 'array', items: objectSchema({ id: { type: 'string' }, name: { type: 'string' }, expected: { type: 'string' }, requiresLive: { type: 'boolean' } }, ['id', 'name']) },
        tests: { type: 'array', items: objectSchema({ id: { type: 'string' }, label: { type: 'string' }, file: { type: 'string' }, reason: { type: 'string' } }, ['id', 'label', 'file', 'reason']) },
        untestedNote: { type: 'string', description: 'A clear boundary that this page QA does not cover.' },
      }, ['id', 'name', 'group', 'route', 'features', 'untestedNote']),
    }, ['project', 'page']),
    run: register,
  },
  {
    name: 'dogfood_add_features',
    description: 'Add features to a page, for example ones dogfood_ai_review suggested; names already listed are skipped. Returns the page’s compact QA outcome.',
    inputSchema: objectSchema({
      ...projectPageProperties,
      agent: { type: 'string', description: 'Agent name used to attribute the added features.' },
      features: {
        type: 'array',
        description: 'Features to add, each with a name and one sentence of expected behavior.',
        items: objectSchema({ name: { type: 'string' }, expected: { type: 'string' }, requiresLive: { type: 'boolean' } }, ['name']),
      },
    }, ['project', 'page', 'agent', 'features']),
    run: addPageFeatures,
  },
  {
    name: 'dogfood_set_core_features',
    description: 'Set the project\'s core features: its main capabilities as a person would name them (for example Brand import, Research search, Slideshow maker), each mapped to the pages that deliver it. Replaces the whole list, in order; keep it short (about 5–15). Each feature\'s status rolls up from its pages.',
    inputSchema: objectSchema({
      project: projectPageProperties.project,
      agent: { type: 'string', description: 'Agent name used to attribute the change.' },
      features: {
        type: 'array',
        description: 'Core features in display order.',
        items: objectSchema({
          id: { type: 'string', description: 'Lowercase id with letters, numbers and dashes.' },
          name: { type: 'string', description: 'The feature as a person names it, 2–80 characters.' },
          summary: { type: 'string', description: 'One sentence on what it lets people do, up to 240 characters.' },
          pageIds: { type: 'array', items: { type: 'string' }, description: 'IDs of the pages that deliver this feature.' },
        }, ['id', 'name', 'pageIds']),
      },
    }, ['project', 'agent', 'features']),
    run: ({ project, agent, features }) => {
      const saved = projectView(setCoreFeatures(project, features, byAgent(agent)));
      return { project, coreFeatures: saved.coreFeatures.map(({ id, name, status, pageIds }) => ({ id, name, status, pageIds })) };
    },
  },
  {
    name: 'dogfood_competitors',
    description: 'List the project\'s competitors (at most five): each one\'s AI summary (what they do, who it is for, pricing, how they sell, key features, and how they compare with this project) and its scanned pages with title, description, headings, and full-page screenshot files you can open.',
    inputSchema: objectSchema({ project: projectPageProperties.project }, ['project']),
    run: ({ project }) => ({ project, competitors: listCompetitors(project).map(competitorView) }),
  },
  {
    name: 'dogfood_add_competitor',
    description: 'Add a competitor by its website and scan it now: dogfood finds its key pages (the landing page, then pricing, features, product, about), takes full-page computer and phone screenshots, and records what each page says. Takes a minute or two. A project keeps at most five competitors.',
    inputSchema: objectSchema({ project: projectPageProperties.project, url: { type: 'string', description: 'The competitor\'s website, http(s).' }, name: { type: 'string', description: 'Optional display name; defaults to the host name.' } }, ['project', 'url']),
    run: async ({ project, url, name }) => {
      const added = addCompetitor(project, { url, name }).at(-1);
      return competitorView(competitorOf(await scanCompetitor(project, added.id), added.id));
    },
  },
  {
    name: 'dogfood_scan_competitor',
    description: 'Rescan a competitor\'s key pages, replacing its screenshots and page text. Takes a minute or two.',
    inputSchema: objectSchema({ project: projectPageProperties.project, competitor: { type: 'string', description: 'Competitor ID from dogfood_competitors.' } }, ['project', 'competitor']),
    run: async ({ project, competitor }) => competitorView(competitorOf(await scanCompetitor(project, competitor), competitor)),
  },
  {
    name: 'dogfood_summarize_competitor',
    description: 'Have the AI summarize a scanned competitor from its page text and compare it with this project\'s vision.md. Spends DeepSeek usage (well under a cent).',
    inputSchema: objectSchema({ project: projectPageProperties.project, competitor: { type: 'string', description: 'Competitor ID from dogfood_competitors.' } }, ['project', 'competitor']),
    run: async ({ project, competitor }) => competitorView(competitorOf(await summarizeCompetitor(project, competitor), competitor)),
  },
  {
    name: 'dogfood_record_competitor_summary',
    description: 'Record your own summary of a scanned competitor, instead of paying for dogfood_summarize_competitor: read its pages first (dogfood_competitors gives titles, headings and screenshot files; open the screenshots), compare with the project\'s vision.md, and write only what the pages show.',
    inputSchema: objectSchema({
      project: projectPageProperties.project,
      competitor: { type: 'string', description: 'Competitor ID from dogfood_competitors.' },
      agent: { type: 'string', description: 'Agent name used to attribute the summary.' },
      summary: objectSchema({
        whatTheyDo: { type: 'string', description: 'One or two sentences on what the product does.' },
        whoItsFor: { type: 'string', description: 'Who they sell to, as specifically as the pages say.' },
        pricing: { type: 'string', description: 'Plans and prices as stated, or that the pages do not say.' },
        howTheySell: { type: 'string', description: 'Their main promise and the proof they lean on.' },
        keyFeatures: { type: 'array', items: { type: 'string' }, description: 'Up to 8 short phrases.' },
        theyDoBetter: { type: 'array', items: { type: 'string' }, description: 'Up to 4: where they are ahead of this project.' },
        weDoBetter: { type: 'array', items: { type: 'string' }, description: 'Up to 4: where this project is ahead.' },
        ideasToTake: { type: 'array', items: { type: 'string' }, description: 'Up to 4 specific ideas worth using.' },
      }, ['whatTheyDo', 'whoItsFor', 'pricing', 'howTheySell', 'keyFeatures', 'theyDoBetter', 'weDoBetter', 'ideasToTake']),
    }, ['project', 'competitor', 'agent', 'summary']),
    run: ({ project, competitor, agent, summary }) => competitorView(competitorOf(recordCompetitorSummary(project, competitor, summary, byAgent(agent)), competitor)),
  },
  {
    name: 'dogfood_set_browser_profile',
    description: 'Set the Chrome profile a project\'s scans sign in with (for example Default). Use it when scans of signed-in pages capture a sign-in or passphrase screen because the saved session expired; then rescan. Never type a password to get past a sign-in screen.',
    inputSchema: objectSchema({ project: projectPageProperties.project, browserProfile: { type: 'string', description: 'Chrome profile name or path, such as Default.' } }, ['project', 'browserProfile']),
    run: ({ project, browserProfile }) => ({ project, browserProfile: setBrowserProfile(project, browserProfile).source.browserProfile }),
  },
  {
    name: 'dogfood_remove_page',
    description: 'Remove a page registered by mistake (a duplicate, a redirect, or a route that does not exist). Needs a reason; the page\'s screenshots and history stay on disk. Never edit the manifest by hand instead.',
    inputSchema: objectSchema({
      ...projectPageProperties,
      agent: { type: 'string', description: 'Agent name used to attribute the removal.' },
      reason: { type: 'string', description: 'Why the page should not be in the project, in 12–400 characters.' },
    }, ['project', 'page', 'agent', 'reason']),
    run: ({ project, page, agent, reason }) => {
      const saved = removePage(project, page, reason, byAgent(agent));
      return { project, removed: page, pageCount: saved.pages.length };
    },
  },
  {
    name: 'dogfood_set_fixture_setup',
    description: 'Configure named local fixture setup commands for an existing project, retaining history. Commands are explicit argv arrays and run only when a scan opts in to them; refused on live targets. Do not put credentials in command arguments.',
    inputSchema: objectSchema({ project: projectPageProperties.project, agent: { type: 'string' }, fixtureSetup: { type: 'object', additionalProperties: objectSchema({ argv: { type: 'array', items: { type: 'string' } }, cwd: { type: 'string' }, timeoutMs: { type: 'integer' } }, ['argv']) } }, ['project', 'agent', 'fixtureSetup']),
    run: ({ project, agent, fixtureSetup }) => {
      const saved = setFixtureSetup(project, fixtureSetup, byAgent(agent));
      return { project, fixtureSetup: saved.fixtureSetup, updated: saved.fixtureSetupUpdated };
    },
  },
  {
    name: 'dogfood_accept_measured',
    description: 'Accept the current scan’s objective answer candidates in one attributed write. Candidates are visible on dogfood_page; human keyboard, contrast, security, clarity and indexing intent remain judgment calls.',
    inputSchema: objectSchema({ ...projectPageProperties, agent: { type: 'string' } }, [...projectPageRequired, 'agent']),
    run: ({ project, page, agent }) => savePage(page, () => acceptMeasuredAnswers(project, page, byAgent(agent))),
  },
  {
    name: 'dogfood_update_feature',
    description: 'Edit a feature’s name, expected behavior or requiresLive declaration. Material expectation changes invalidate its earlier verdict and retain history; use retire_feature for obsolete behavior.',
    inputSchema: objectSchema({ ...projectPageProperties, agent: { type: 'string' }, feature: { type: 'string' }, input: objectSchema({ name: { type: 'string' }, expected: { type: 'string' }, requiresLive: { type: 'boolean' } }, []) }, [...projectPageRequired, 'agent', 'feature', 'input']),
    run: ({ project, page, agent, feature, input }) => savePage(page, () => updateFeature(project, page, feature, input, byAgent(agent))),
  },
  {
    name: 'dogfood_record_deployment',
    description: 'Record an explicit reported deployment receipt and activate awaiting_live features as pending to-dos. Preserves local URL; does not deploy or independently prove a deployed revision. Verify debt with a fresh live scan and explicit feature verdict.',
    inputSchema: objectSchema({ project: projectPageProperties.project, agent: { type: 'string' }, input: objectSchema({ id: { type: 'string' }, url: { type: 'string' }, revision: { type: 'string' }, note: { type: 'string' } }, ['url']) }, ['project', 'agent', 'input']),
    run: ({ project, agent, input }) => {
      const saved = recordDeployment(project, input, byAgent(agent));
      return { project, deployment: saved.deployments.at(-1), liveDebt: projectView(saved).pages.flatMap(page => page.features.filter(feature => feature.liveDebt?.state === 'pending').map(feature => ({ page: page.id, feature: feature.id, ...feature.liveDebt }))) };
    },
  },
  {
    name: 'dogfood_retire_feature',
    description: 'Retire a feature the page no longer has because its UI was redesigned away, so the completion gate stops waiting on it. Needs a reason; the feature and its last verdict stay in the manifest. Never mark a still-present feature retired to pass the gate.',
    inputSchema: objectSchema({
      ...projectPageProperties,
      agent: { type: 'string', description: 'Agent name used to attribute the retirement.' },
      feature: { type: 'string', description: 'The feature id, as dogfood_page lists it.' },
      reason: { type: 'string', description: 'What replaced it or why it no longer applies, in 12–400 characters.' },
    }, ['project', 'page', 'agent', 'feature', 'reason']),
    run: ({ project, page, agent, feature, reason }) => {
      const saved = retireFeature(project, page, feature, reason, byAgent(agent));
      return { project, page, retired: feature, featureCount: pageById(saved, page).features.length };
    },
  },
  {
    name: 'dogfood_page',
    description: 'Read one registered page with its capture, verdicts, findings, connection map, test plan, and derived completion requirements.',
    inputSchema: objectSchema(projectPageProperties, projectPageRequired),
    run: ({ project, page }) => pageById(projectView(readProject(project)), page),
  },
  {
    name: 'dogfood_next',
    description: 'Find the next pages needing QA in registered site order and inspect each page’s status plus every missing evidence requirement.',
    inputSchema: objectSchema({ project: projectPageProperties.project }, ['project']),
    run: nextPages,
  },
  {
    name: 'dogfood_record_capture',
    description: 'Attach one absolute PNG screenshot (desktop or mobile) as page evidence, or record why capture is blocked. Prefer dogfood_scan_page, which takes both screenshots and measures the page in one step.',
    inputSchema: objectSchema({
      ...projectPageProperties,
      device: { type: 'string', enum: devices, description: 'Which screenshot this is: desktop or mobile.' },
      file: { type: 'string', description: 'Absolute PNG path. For rendered evidence provide all rendered fields (file, sourceUrl, viewport, actor, tier, fullPage), or provide blockedReason instead.' },
      sourceUrl: { type: 'string', description: 'HTTP(S) capture URL. For rendered evidence provide all rendered fields, or provide blockedReason instead.' },
      viewport: { type: 'string', description: 'Viewport the page was opened at, such as 1440 × 900, not the size of the image file. For rendered evidence provide all rendered fields, or provide blockedReason instead.' },
      actor: { type: 'string', description: 'Person or agent who captured the page. For rendered evidence provide all rendered fields, or provide blockedReason instead.' },
      tier: { type: 'string', enum: [...captureTiers], description: 'Evidence provenance tier. For rendered evidence provide all rendered fields, or provide blockedReason instead.' },
      fullPage: { type: 'boolean', description: 'Whether the screenshot covers the full page. For rendered evidence provide all rendered fields, or provide blockedReason instead.' },
      checkoutFingerprint: { type: 'string', description: 'Fingerprint read before testing; recording rejects a changed checkout.' },
      blockedReason: { type: 'string', description: 'Reason capture is blocked; provide this instead of all rendered fields (file, sourceUrl, viewport, actor, tier, fullPage).' },
    }, [...projectPageRequired, 'device']),
    run: capture,
  },
  {
    name: 'dogfood_record_verdicts',
    description: 'Record partial evidence-backed verdicts; each changed verdict is attributed to the named agent. checks answers Looks right (design), Clear purpose (purpose), and Easy to use (ease); features are what people can do here (Works as expected); audit questions answer Safe (security, scraping), Fast & findable (seo), and Easy to use (accessibility).',
    inputSchema: objectSchema({
      ...projectPageProperties,
      agent: { type: 'string', description: 'Agent name used to attribute each changed verdict.' },
      checkoutFingerprint: { type: 'string', description: 'Fingerprint read before testing; recording rejects a changed checkout.' },
      checks: objectSchema(Object.fromEntries(checkKeys.map(key => [key, verdictSchema])), []),
      features: { type: 'array', items: objectSchema({ id: { type: 'string' }, ...featureVerdictSchema.properties }, ['id', ...featureVerdictSchema.required]) },
      audit: auditVerdictSchema,
    }, ['project', 'page', 'agent']),
    run: ({ project, page, agent, checks, features, audit, checkoutFingerprint }) => savePage(page, () => recordVerdicts(project, page, { checks, features, audit, ...(checkoutFingerprint === undefined ? {} : { checkoutFingerprint }) }, byAgent(agent))),
  },
  {
    name: 'dogfood_set_connections',
    description: 'Map the page request and every observed API or data exchange, including method, endpoint, sent and returned information, and evidence provenance.',
    inputSchema: objectSchema({ ...projectPageProperties, connections: connectionsSchema }, ['project', 'page', 'connections']),
    run: ({ project, page, connections }) => savePage(page, () => setConnections(project, page, connections)),
  },
  {
    name: 'dogfood_set_checklist',
    description: `Edit the ${auditKeys.join(', ')} checklist questions and verdicts while retaining this page’s existing connection map; changed verdicts need agent attribution.`,
    inputSchema: objectSchema({
      ...projectPageProperties,
      agent: { type: 'string', description: 'Agent name used to attribute changed checklist verdicts.' },
      audit: objectSchema(Object.fromEntries(auditKeys.map(key => [key, {
        type: 'array',
        items: objectSchema({ id: { type: 'string' }, question: { type: 'string' }, dependsOn: dependencySchema, ...verdictSchema.properties }, ['id', 'question', ...verdictSchema.required]),
      }])), auditKeys),
    }, ['project', 'page', 'agent', 'audit']),
    run: checklist,
  },
  {
    name: 'dogfood_add_issue',
    description: 'Record a reproducible page issue with priority, observed behavior, and reproduction detail, optionally attaching the current validated capture as evidence.',
    inputSchema: objectSchema({
      ...projectPageProperties,
      agent: { type: 'string', description: 'Agent name used to attribute the finding.' },
      severity: { type: 'string', enum: severities, description: 'Issue priority.' },
      title: { type: 'string', description: 'Concise issue title.' },
      detail: { type: 'string', description: 'Observed behavior and steps to reproduce.' },
      attachCapture: { type: 'boolean', description: 'Optional, default false: attach the current desktop screenshot as evidence.' },
    }, ['project', 'page', 'agent', 'severity', 'title', 'detail']),
    run: addIssue,
  },
  {
    name: 'dogfood_resolve_issue',
    description: 'Resolve an existing page issue only after retesting it, with a written note describing the result and attribution to the named agent.',
    inputSchema: objectSchema({
      ...projectPageProperties,
      agent: { type: 'string', description: 'Agent name used to attribute the resolution.' },
      issue: { type: 'string', description: 'Finding ID, for example QA-001.' },
      note: { type: 'string', description: 'Retest evidence explaining why the finding is resolved.' },
    }, ['project', 'page', 'agent', 'issue', 'note']),
    run: resolveIssue,
  },
  {
    name: 'dogfood_run_tests',
    description: 'Run only this page’s configured focused tests from its project checkout and return the persisted run report with case-level results.',
    inputSchema: objectSchema(projectPageProperties, projectPageRequired),
    run: runPageTests,
  },
  {
    name: 'dogfood_ai_review',
    description: 'Ask the AI to look at the current desktop and mobile screenshots. It answers Looks right, Clear purpose, and Easy to use (a person\'s or agent\'s verdict still outranks it) and suggests features an agent can add with dogfood_add_features. This sends the images to a model provider and spends usage, so explicit confirmation is required.',
    inputSchema: objectSchema({
      ...projectPageProperties,
      confirmUsage: { type: 'boolean', description: 'Set true to confirm sending the screenshot to a model provider and spending usage.' },
    }, ['project', 'page', 'confirmUsage']),
    run: reviewPage,
  },
  {
    name: 'dogfood_complete',
    description: 'Check whether the page\'s screenshots and page check are current, all six answers are answered, and no blocking bug is open; an agent must call this before reporting a page\'s QA as done.',
    inputSchema: objectSchema(projectPageProperties, projectPageRequired),
    run: complete,
  },
];

definitions.push(...platformTools.map(tool => ({ ...tool, run: runPlatformTool(tool.name) })));
function runPlatformTool(name) {
  if (name === 'dogfood_configure_project') return ({ project, by, source, ...input }) => configureProject(project, { ...input, source: fromAgentFolder(source) }, byAgent(by));
  return ({ project, page, ...input }) => recordNativeCheck(project, page, input);
}
definitions.push(...workflowTools);
definitions.push(...qaWorkQueueTools);
definitions.push(...agentBoardTools, ...readinessTools, ...projectMapTools, ...newProjectTools, ...annotationTools, ...portfolioTools);

const toolList = definitions.map(({ run, ...tool }) => tool);
const tools = new Map(definitions.map(definition => [definition.name, definition]));

// Checked before a tool runs, so an agent learns every missing argument at once.
function missingArguments(tool, args) {
  return tool.inputSchema.required.filter(name => args[name] === undefined || args[name] === '');
}

function rpcError(id, code, message) {
  return { jsonrpc: '2.0', id, error: { code, message } };
}

function initialize({ protocolVersion }) {
  return {
    protocolVersion: supportedVersions.includes(protocolVersion) ? protocolVersion : supportedVersions[0],
    capabilities: { tools: { listChanged: true } },
    serverInfo: { name: 'dogfood', version: packageInfo.version },
  };
}

function errorMessage(error) {
  return error instanceof Error ? error.message : String(error);
}

function toolResult(value) {
  return { content: [{ type: 'text', text: typeof value === 'string' ? value : JSON.stringify(value, null, 2) }] };
}

async function runTool(tool, args) {
  const missing = missingArguments(tool, args);
  if (missing.length) throw new Error(`Missing required arguments: ${missing.join(', ')}.`);
  return tool.run(args);
}

async function callTool(request, signal) {
  return isWorker ? directToolCall(request) : freshResponse(request, signal);
}

async function directToolCall(request) {
  const params = request.params ?? {};
  const tool = tools.get(params.name);
  if (!tool) return rpcError(request.id, -32602, `Unknown tool: ${params.name}`);
  try {
    return { jsonrpc: '2.0', id: request.id, result: toolResult(await runTool(tool, params.arguments ?? {})) };
  } catch (error) {
    return { jsonrpc: '2.0', id: request.id, result: { ...toolResult(errorMessage(error)), isError: true } };
  }
}

function initializeResponse(request) {
  return { jsonrpc: '2.0', id: request.id, result: initialize(request.params ?? {}) };
}

function pingResponse(request) {
  return { jsonrpc: '2.0', id: request.id, result: {} };
}

function listToolsResponse(request) {
  if (!isWorker) return freshResponse(request);
  return { jsonrpc: '2.0', id: request.id, result: { tools: toolList } };
}

async function freshResponse(request, signal) {
  try { return await freshToolRequest(request, signal); }
  catch (error) { return rpcError(request.id, -32603, errorMessage(error)); }
}

const methods = new Map([
  ['initialize', initializeResponse],
  ['ping', pingResponse],
  ['tools/list', listToolsResponse],
]);

async function responseFor(request) {
  const handler = methods.get(request.method);
  if (!handler) return rpcError(request.id, -32601, `Unknown method: ${request.method}`);
  return handler(request);
}

function parseLine(line) {
  try {
    return { request: JSON.parse(line) };
  } catch {
    return { error: rpcError(null, -32700, 'Parse error') };
  }
}

function writeMessage(message) {
  process.stdout.write(`${JSON.stringify(message)}\n`);
}

function invalidRequest(request) {
  return request === null || typeof request !== 'object' || Array.isArray(request);
}

function observeNotification(request) {
  if (request.method === 'notifications/initialized') clientReady = true;
  if (request.method === 'notifications/cancelled') openCalls.get(request.params?.requestId)?.abort();
}

// Tool calls run one at a time, in the order they came. Everything else is answered at once, so a client can ping or cancel
// while a long check runs. A cancelled call gets no answer.
const openCalls = new Map();
let lastCall = Promise.resolve();
function queueCall(request) {
  const cancel = new AbortController();
  openCalls.set(request.id, cancel);
  lastCall = lastCall.then(async () => {
    const response = cancel.signal.aborted ? null : await callTool(request, cancel.signal);
    openCalls.delete(request.id);
    if (!cancel.signal.aborted) writeMessage(response);
  });
}

async function processLine(line) {
  if (!line.trim()) return;
  const parsed = parseLine(line);
  if (parsed.error) return writeMessage(parsed.error);
  const request = parsed.request;
  if (invalidRequest(request)) return writeMessage(rpcError(null, -32600, 'Invalid request'));
  observeNotification(request);
  if (!Object.hasOwn(request, 'id')) return;
  return answer(request);
}

async function answer(request) {
  if (request.method === 'tools/call') return queueCall(request);
  writeMessage(await responseFor(request));
}

// A message ends at a newline and nowhere else. readline also splits at U+2028 and U+2029, which a text may hold.
async function* messageLines(input) {
  let rest = '';
  for await (const chunk of input.setEncoding('utf8')) {
    const lines = chunk.split('\n');
    lines[0] = rest + lines[0];
    rest = lines.pop();
    yield* lines;
  }
  yield rest;
}

async function main() {
  const stopWatching = isWorker ? () => {} : watchToolList(toolList, () => {
    if (clientReady) writeMessage({ jsonrpc: '2.0', method: 'notifications/tools/list_changed' });
  });
  try { for await (const line of messageLines(process.stdin)) processLine(line); }
  finally { stopWatching(); }
}

let clientReady = false;

// One call from a shell, for an agent whose MCP client has not loaded dogfood yet:
//   node mcp.mjs dogfood_next '{"project":"shop"}'
async function callOnce([name, json = '{}']) {
  const tool = tools.get(name);
  if (!tool) throw new Error(`Unknown tool: ${name}. Tools: ${[...tools.keys()].join(', ')}.`);
  process.stdout.write(`${toolResult(await runTool(tool, JSON.parse(json))).content[0].text}\n`);
}

export function toolDefinitions() {
  return toolList;
}

export async function runNamedTool(name, args = {}) {
  const tool = tools.get(name);
  if (!tool) throw new Error(`Unknown tool: ${name}.`);
  return runTool(tool, args);
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const oneShot = process.argv.slice(2);
  (oneShot.length ? callOnce(oneShot) : main()).catch(error => {
    process.stderr.write(`${errorMessage(error)}\n`);
    process.exitCode = 1;
  });
}
