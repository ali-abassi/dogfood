import { requiredDevices } from './project-platform.mjs';
import { nativeCheckCurrent } from './native-evidence.mjs';
import { blockingSeverities, evidenceNote, notCaptured } from './schema.mjs';
import { auditRowFresh } from './audit-evidence.mjs';

// A page's QA is complete only when its screenshots and page check are current, all six answers
// are answered, and no blocking bug is open. The app, the API, the MCP server, and the checker all
// read this one gate.
const captureRequirements = [
  {
    id: 'capture',
    label: 'Required device screenshots',
    met: (page, fingerprint) => requiredDevices(page).every(device => validatedCapture(page.captures[device]) && (!fingerprint || !page.captures[device].fingerprint || page.captures[device].fingerprint === fingerprint)),
    missing: page => requiredDevices(page).filter(device => !validatedCapture(page.captures[device])).map(device => captureGap(device, page.captures[device])).join(' '),
  },
  {
    id: 'scan',
    label: 'Page check of the current screenshots',
    met: (page, fingerprint) => currentPageCheck(page, fingerprint),
    missing: scanGap,
  },
];

function currentPageCheck(page, fingerprint) {
  if (page.platform === 'ios') return nativeCheckCurrent(page, fingerprint);
  if (!scanProfileCurrent(page)) return false;
  return scanMatchesCaptures(page) && scanFingerprintCurrent(page.scan, fingerprint);
}
function scanFingerprintCurrent(scan, fingerprint) {
  return !fingerprint || !scan?.fingerprint || scan.fingerprint === fingerprint;
}
function scanProfileCurrent(page) {
  if (!page.scan?.profileHash) return !page.profileRequired;
  return page.scan.profileHash === page.evidenceProfile;
}

function scanGap(page) {
  if (page.platform === 'ios') return 'Record the mobile screen and a native check with verified build source, app identity, and device provenance.';
  return webScanGap(page);
}
function webScanGap(page) {
  const attempt = page.scanAttempt || {};
  if (attempt.status === 'failed') return `The latest page check failed: ${attempt.reason}. Check it again.`;
  if (attempt.status === 'started') return 'The latest page check did not finish. Check it again.';
  if (page.scan) return 'The screenshots or checkout changed after the last check; check the page again.';
  return 'Check the page to measure errors, requests, speed, search tags, and accessibility.';
}

const issuesRequirement = {
  id: 'issues',
  label: 'No open bug that blocks the page',
  met: page => !blockingFindings(page).length,
  missing: page => `Open: ${blockingFindings(page).map(item => item.id).join(', ')}.`,
};

function answered(answer) {
  return answer.status === 'pass' || answer.status === 'needs_work';
}

function freshRow(row, fingerprint, changedAt) {
  if (row.status !== 'pass') return true;
  if (fingerprintChanged(row, fingerprint)) return false;
  return !Number.isFinite(changedAt) || Date.parse(row.at) >= changedAt;
}

function fingerprintChanged(row, fingerprint) {
  return Boolean(fingerprint && row.fingerprint) && row.fingerprint !== fingerprint;
}

function rowRequirement(page, row, prefix, fingerprint, changedAt) {
  const live = prefix === 'feature' ? liveFeatureRequirement(row) : null;
  if (live) return live;
  const fresh = rowFreshness(page, row, prefix, fingerprint, changedAt);
  return rowVerdictRequirement(row, prefix, fresh);
}

function liveFeatureRequirement(row) {
  const label = row.name;
  if (featureAwaitsLive(row)) return { id: `feature:${row.id}`, label: `${label} awaiting live verification`, met: true, missing: '', debt: true };
  if (row.liveDebt?.state === 'pending') return { id: `feature:${row.id}`, label: `${label} live verification pending`, met: false, missing: `${label} needs explicit verification against a fresh live scan after deployment.`, debt: true };
  return null;
}

function rowFreshness(page, row, prefix, fingerprint, changedAt) {
  return prefix.startsWith('audit:') ? auditFresh(page, row, fingerprint) : freshRow(row, fingerprint, changedAt);
}

function rowVerdictRequirement(row, prefix, fresh) {
  const label = row.name ?? row.question;
  const met = answered(row) && fresh;
  const missing = answered(row) ? `${label} changed since its Good verdict. Check it again.`
    : `${label} needs a pass or needs work verdict.`;
  return { id: `${prefix}:${row.id}`, label: `${label} answered`, met, missing, stale: answered(row) && !fresh };
}

function rowRequirements(page, rows, prefix, fingerprint, changedAt) {
  return rows.map(row => rowRequirement(page, row, prefix, fingerprint, changedAt));
}

function auditFresh(page, row, fingerprint) {
  return row.status !== 'pass' || auditRowFresh(page, row, fingerprint);
}

function answerRequirement(answer) {
  const met = answered(answer) || answer.status === 'awaiting_live';
  return { id: answer.id, label: `${answer.name} answered`, met, missing: met ? '' : answer.summary };
}

function debtMetadataValid(debt) {
  if (!validDebtReason(debt)) return false;
  return typeof debt.by === 'string' && Boolean(debt.by.trim()) && Number.isFinite(Date.parse(debt.at));
}

function validDebtReason(debt) {
  return Boolean(debt && typeof debt.reason === 'string' && debt.reason.trim().length >= evidenceNote.minimum);
}

export function featureAwaitsLive(feature) {
  return feature.requiresLive === true && feature.status === 'awaiting_live' && feature.liveDebt?.state === 'awaiting_deploy' && debtMetadataValid(feature.liveDebt);
}

export function pageLiveDebts(page) {
  return (page.features ?? []).filter(feature => ['awaiting_deploy', 'pending'].includes(feature.liveDebt?.state));
}

function reviewed(entry) {
  return entry.status !== 'untested';
}

function validatedCapture(capture) {
  return capture.state === 'rendered' && capture.fullPage && Boolean(capture.sha256) && !capture.lost;
}

function captureGap(device, capture) {
  if (capture.state === 'blocked') return `${device}: ${capture.reason}`;
  if (capture.lost) return `${device}: the screenshot file is missing or changed since it was recorded. Check the page again.`;
  return `${device}: record a full-page screenshot through dogfood so it is validated.`;
}

// A scan vouches only for the screenshots it took; replacing either makes it stale.
function scanMatchesCaptures(page) {
  return Boolean(page.scan) && (!page.scanAttempt || page.scanAttempt.status === 'passed')
    && requiredDevices(page).every(device => page.scan.captureSha256?.[device] === page.captures[device].sha256);
}

// Measured failures that mean the page needs work regardless of any reviewer's verdict.
export function scanProblems(scan) {
  if (!scan) return [];
  return Object.entries(scan.viewports).flatMap(([device, facts]) => viewportProblems(device, facts));
}

const deviceWords = { desktop: 'On a computer', mobile: 'On a phone' };

function viewportProblems(device, facts) {
  const where = deviceWords[device];
  const problems = [
    ...facts.pageErrors.map(message => `${where}: the page crashed with “${message}”`),
    ...facts.failedRequests.map(request => `${where}: loading ${request.url} failed (${request.status})`),
  ];
  return facts.horizontalOverflow ? [...problems, `${where}: the page scrolls sideways`] : problems;
}

export function auditRows(page) {
  return Object.values(page.audit).flat();
}

function blockingFindings(page) {
  return page.findings.filter(item => item.status === 'open' && blockingSeverities.has(item.severity));
}

function checkedRequirement(item, page, fingerprint) {
  const met = item.met(page, fingerprint);
  return { id: item.id, label: item.label, met, missing: met ? '' : item.missing(page) };
}

export function pageCompletion(page, answers, fingerprint = null) {
  const changedAt = Date.parse(page.nativeCheck?.checkedAt ?? page.scan?.lastChangedAt);
  const rows = [
    ...rowRequirements(page, page.features, 'feature', fingerprint, changedAt),
    ...Object.entries(page.audit).flatMap(([key, entries]) => rowRequirements(page, entries, `audit:${key}`, fingerprint, changedAt)),
  ];
  const results = [...captureRequirements.map(item => checkedRequirement(item, page, fingerprint)), ...answers.map(answerRequirement), ...rows, checkedRequirement(issuesRequirement, page)];
  return { complete: results.every(item => item.met), requirements: results,
    staleCount: results.filter(item => item.stale).length, liveDebtCount: pageLiveDebts(page).length };
}

export function pageAcceptance(page, answers, completion) {
  const requirements = [
    { id: 'audit', label: 'Audit complete', met: completion.complete, missing: 'Finish every page check, feature, and checklist question.' },
    { id: 'answers', label: 'All six answers good or explicitly awaiting live verification', met: answers.every(answer => ['pass', 'awaiting_live'].includes(answer.status)), missing: 'Every answer must be Good or explicitly awaiting live verification.' },
    { id: 'findings', label: 'No open bugs', met: page.findings.every(item => item.status !== 'open'), missing: 'Resolve every open bug, including P2 and P3.' },
  ];
  return { accepted: requirements.every(item => item.met), requirements };
}

// Status is what the six answers say; completion is whether all of them are answered.
// The first matching rule wins. A page is good only when its QA is complete and every answer is good.
function explicitBlocked(capture) { return capture.state === 'blocked' && capture.reason !== notCaptured.reason; }

const statusRules = [
  ['blocked', page => requiredDevices(page).some(device => explicitBlocked(page.captures[device]))],
  ['needs_work', (page, answers) => answers.some(answer => answer.status === 'needs_work')],
  ['in_review', (page, answers) => answers.some(answer => answer.status === 'recheck')],
  ['awaiting_live', (page, answers, completion) => completion.complete && answers.some(answer => answer.status === 'awaiting_live')],
  ['pass', (page, answers, completion) => completion.complete && answers.every(answer => answer.status === 'pass')],
  ['in_review', (page, answers) => answers.some(answer => answer.status !== 'untested')],
];

// True when the page was reviewed and a scan since then found it looks different, so the
// verdicts may describe a page that no longer exists. Informational: it does not block completion.
export function changedSinceReview(page) {
  const lastChangedAt = Date.parse(page.scan?.lastChangedAt);
  if (!Number.isFinite(lastChangedAt)) return false;
  const strict = [...Object.values(page.checks), ...page.features].filter(entry => !featureAwaitsLive(entry));
  return strict.some(entry => reviewed(entry) && Date.parse(entry.at) < lastChangedAt)
    || auditRows(page).some(entry => reviewed(entry) && !auditRowFresh(page, entry, page.scan?.fingerprint));
}

export function pageStatus(page, answers, completion) {
  return statusRules.find(([, applies]) => applies(page, answers, completion))?.[0] ?? 'untested';
}

// Whether every given page passes the gate above, with one line per page naming what is missing.
// Other tools (for example an agent runner's check step) run it through `npm run gate` instead of reimplementing it.
// No pages is not a pass: there is nothing to vouch for.
export function pagesGate(pages, mode = 'audit', { verbose = false } = {}) {
  if (!['audit', 'acceptance'].includes(mode)) throw new Error(`Unknown gate mode: ${mode}`);
  return { complete: gateComplete(pages, mode), lines: pages.flatMap(page => gateLines(page, mode, verbose)) };
}

function gateComplete(pages, mode) {
  return pages.length > 0 && pages.every(page => mode === 'audit' ? page.progress.complete : page.progress.accepted);
}

function gateCounts(page) {
  const stale = page.progress.staleCount ?? page.progress.requirements.filter(item => item.stale).length;
  const debt = page.progress.liveDebtCount ?? pageLiveDebts(page).length;
  return `stale: ${stale}, live debt: ${debt}`;
}

function gateLines(page, mode, verbose) {
  const passed = mode === 'audit' ? page.progress.complete : page.progress.accepted;
  const requirements = mode === 'audit' ? page.progress.requirements : page.progress.acceptanceRequirements;
  const line = gateSummary(page, mode, passed);
  if (!verbose || passed) return [line];
  return [line, ...requirements.filter(item => !item.met).map(item => `  - ${item.id}: ${item.missing}`)];
}

function gateSummary(page, mode, passed) {
  const result = passed ? `${mode === 'audit' ? 'complete' : 'accepted'} (${page.progress.status})` : page.progress.status;
  return `${passed ? '✓' : '✗'} ${page.name} [${page.id}]: ${result}; ${gateCounts(page)}`;
}
