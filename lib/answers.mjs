import { requiredDevices } from './project-platform.mjs';
import { nativeAnswerPart } from './native-evidence.mjs';
import { featureAwaitsLive, pageLiveDebts } from './completion.mjs';

// The six things every page answers for its owner, in the order they are shown (user-stated,
// 2026-09-26: "think of the user as non technical, they want to know if their app is working").
export const answerDefinitions = [
  { id: 'design', name: 'Looks right', question: 'Does it look finished and match the rest of the app?' },
  { id: 'purpose', name: 'Clear purpose', question: 'Is it clear why this page exists?' },
  { id: 'ease', name: 'Easy to use', question: 'Can people find and do things easily, on a phone and a computer?' },
  { id: 'safety', name: 'Safe', question: 'Is it protected from hackers and from people copying its data?' },
  { id: 'speed', name: 'Fast & findable', question: 'Does it load quickly and show up properly in search?' },
  { id: 'works', name: 'Works as expected', question: 'Does everything you can do here work, with no bugs?' },
];

// The AI's scale says below 7 "a visitor must guess or the page looks broken", which is what
// Needs work means to an owner; 7 and above is usable, and the reason names any friction.
const aiGoodScore = 7;
// ponytail: one load-time bar for both devices; revisit when scans time real networks, not localhost.
const slowLoadMs = 3000;
const deviceWords = { desktop: 'computer', mobile: 'phone' };
const unjudged = {
  design: 'Check with AI, or compare the page with the rest of your app.',
  purpose: 'Check with AI, or say what this page is for.',
  ease: 'Check with AI, or try the page on a phone and a computer.',
};
const noScreenshots = 'Take screenshots first; then the AI or you can answer.';

function part(status, text, source = {}) {
  return { status, text, ...source };
}

function counted(count, singular, pluralForm) {
  return `${count} ${count === 1 ? singular : pluralForm}`;
}

function seconds(ms) {
  return ms < 100 ? 'under 0.1 s' : `${(ms / 1000).toFixed(1)} s`;
}

function unjudgedText(page, key) {
  return requiredDevices(page).some(device => page.captures[device].state === 'rendered') ? platformUnjudged(page, key) : noScreenshots;
}

function aiJudgment(ai, key) { return ai?.dimensions?.[key]; }

function aiPart(page, key, ai) {
  const judgment = aiJudgment(ai, key);
  if (!judgment) return part('untested', unjudgedText(page, key));
  if (partialAi(ai)) return partialAiPart(judgment, ai);
  return part(judgment.score >= aiGoodScore ? 'pass' : 'needs_work', `AI visual opinion: ${judgment.reason}`, { source: 'ai', at: ai.at });
}

function partialAi(ai) { return ai.coverage?.complete === false; }

function partialAiPart(judgment, ai) {
  return part('partial', `AI visual opinion: ${judgment.reason} Not reviewed: ${ai.coverage.notReviewedDevices.join(', ')}.`, { source: 'ai', at: ai.at });
}

// A person's or agent's verdict wins; otherwise the AI review of the current screenshots answers.
function judgedPart(page, key, ai) {
  const verdict = page.checks[key];
  if (verdict.status === 'untested') return aiPart(page, key, ai);
  return part(verdict.status, verdict.note, { source: 'verdict', by: verdict.by, at: verdict.at });
}

function checklistPart(rows, topic) {
  const needs = rows.find(row => row.status === 'needs_work');
  if (needs) return part('needs_work', `Needs work: ${needs.question}`, { source: 'checklist' });
  const blocked = rows.find(row => row.status === 'blocked');
  if (blocked) return part('blocked', `Blocked: ${blocked.question}`, { source: 'checklist' });
  const answered = rows.filter(row => row.status === 'pass').length;
  if (answered === rows.length) return part('pass', `All ${counted(rows.length, `${topic} question`, `${topic} questions`)} answered.`, { source: 'checklist' });
  const status = answered ? 'partial' : 'untested';
  return part(status, `${answered} of ${counted(rows.length, `${topic} question`, `${topic} questions`)} answered.`, { source: 'checklist' });
}

function sidewaysPart(scan) {
  const device = Object.keys(scan?.viewports ?? {}).find(name => scan.viewports[name].horizontalOverflow);
  return device ? part('needs_work', `Scrolls sideways on a ${deviceWords[device]}.`, { source: 'scan', at: scan.scannedAt }) : null;
}

function unnamedPart(scan) {
  if (!scan) return null;
  const total = Object.keys(scan.viewports).reduce((sum, name) => sum + Object.values(scan.viewports[name].accessibility).reduce((a, b) => a + b, 0), 0);
  return total ? part('needs_work', `${counted(total, 'image, field, or button has', 'images, fields, or buttons have')} no name a screen reader can read.`, { source: 'scan', at: scan.scannedAt }) : null;
}

function loadPart(scan) {
  if (!scan) return part('untested', 'Not timed yet. Check the page to measure it.');
  const times = Object.keys(scan.viewports).map(name => [name, scan.viewports[name].loadMs]);
  if (times.some(([, ms]) => ms === null)) return part('untested', 'The load time was not measured.', { source: 'scan', at: scan.scannedAt });
  const [slowDevice, slowest] = times.reduce((worst, entry) => (entry[1] > worst[1] ? entry : worst));
  if (slowest > slowLoadMs) return part('needs_work', `Takes ${seconds(slowest)} to load on a ${deviceWords[slowDevice]}.`, { source: 'scan', at: scan.scannedAt });
  return part('pass', `Loads in ${times.map(([name, ms]) => `${seconds(ms)} on a ${deviceWords[name]}`).join(' and ')}.`, { source: 'scan', at: scan.scannedAt });
}

function brokenText(broken) {
  return `${broken[0].name} does not work as expected${broken.length > 1 ? ` (and ${broken.length - 1} more)` : ''}.`;
}

function blockedText(blocked) {
  return `${blocked[0].name} is blocked${blocked.length > 1 ? ` (and ${blocked.length - 1} more)` : ''}.`;
}

function workingText(count) {
  return count === 1 ? 'The one thing you can do here works.' : `All ${count} things you can do here work.`;
}

const fromThings = { source: 'things' };

// A thing that is broken or blocked decides the part; anything else counts what passed.
function decidedFeaturesPart(features) {
  const broken = features.filter(item => item.status === 'needs_work');
  if (broken.length) return part('needs_work', brokenText(broken), fromThings);
  const blocked = features.filter(item => item.status === 'blocked');
  if (blocked.length) return part('blocked', blockedText(blocked), fromThings);
  return null;
}

function featuresPart(features) {
  if (!features.length) return part('untested', 'Nothing listed to check yet. Add what people can do here.');
  const decided = decidedFeaturesPart(features);
  if (decided) return decided;
  const checked = features.filter(item => item.status === 'pass').length;
  if (features.some(item => item.liveDebt?.state === 'pending')) return unfinishedFeaturesPart(features, checked);
  if (checked === features.length) return part('pass', workingText(checked), fromThings);
  return unfinishedFeaturesPart(features, checked);
}

function unfinishedFeaturesPart(features, checked) {
  const deferred = features.filter(featureAwaitsLive);
  const pending = pageLiveDebts({ features }).filter(feature => feature.liveDebt.state === 'pending');
  if (pending.length) return part('untested', `Live verification pending after deployment: ${pending.map(item => item.name).join(', ')}.`, { ...fromThings, liveDebt: pending });
  if (deferred.length + checked === features.length) return part('awaiting_live', `Awaiting deployment and live verification: ${deferred.map(item => item.name).join(', ')}.`, { ...fromThings, liveDebt: deferred });
  return part(checked ? 'partial' : 'untested', `${checked} of ${counted(features.length, 'thing', 'things')} you can do here checked.`, fromThings);
}

function bugsPart(findings) {
  const open = findings.filter(item => item.status === 'open');
  return open.length ? part('needs_work', `${counted(open.length, 'open bug', 'open bugs')}: ${open[0].title}`, { source: 'bugs' }) : null;
}

function errorsPart(scan) {
  if (!scan) return null;
  const total = Object.keys(scan.viewports).reduce((sum, name) => sum + scan.viewports[name].pageErrors.length + scan.viewports[name].failedRequests.length, 0);
  return total ? part('needs_work', `The page check found ${counted(total, 'error', 'errors')}.`, { source: 'scan', at: scan.scannedAt }) : null;
}

const testsParts = {
  failed: qa => part('needs_work', 'The automated tests fail.', { source: 'tests', at: qa.latest.finishedAt }),
  passed: qa => part('pass', 'The automated tests pass.', { source: 'tests', at: qa.latest.finishedAt }),
};

// A result stands for the test files it ran, and a pass only for the code it ran on. Only acceptance knows the current
// code, so results from before dogfood kept both still count until then.
function testsOutdated({ tests, latest }, fingerprint) {
  if (latest.files && String(latest.files) !== String(testFiles(tests))) return true;
  return latest.status === 'passed' && Boolean(fingerprint) && latest.fingerprint !== fingerprint;
}

export function testFiles(tests) {
  return tests.map(test => test.file).sort();
}

function outdatedTestsText(latest) {
  if (latest.fingerprint === null) return 'Files in the checkout changed while the automated tests ran, so the result fits no one version. Run them again, and let git ignore files that the tests write.';
  return 'The automated tests have not run on the current code and list of tests. Run them again.';
}

function testsPart(qa, fingerprint) {
  if (!qa.tests.length) return null;
  return (qa.latest && testResultPart(qa, fingerprint)) ?? part('untested', 'The automated tests have not run yet.');
}

function testResultPart(qa, fingerprint) {
  if (testsOutdated(qa, fingerprint)) return part('untested', outdatedTestsText(qa.latest), { source: 'tests', at: qa.latest.finishedAt });
  return testsParts[qa.latest.status]?.(qa);
}

const partsFor = {
  design: (page, ai) => [judgedPart(page, 'design', ai)],
  purpose: (page, ai) => [judgedPart(page, 'purpose', ai)],
  ease: (page, ai) => [judgedPart(page, 'ease', ai), sidewaysPart(page.scan), unnamedPart(page.scan), checklistPart(page.audit.accessibility, 'accessibility')],
  safety: page => [checklistPart(page.audit.security, 'security'), checklistPart(page.audit.scraping, 'copying')],
  speed: page => [loadPart(page.scan), checklistPart(page.audit.seo, 'search')],
  works: (page, ai, fingerprint) => [featuresPart(page.features), bugsPart(page.findings), errorsPart(page.scan), testsPart(page.qa, fingerprint)],
};

function answerStatus(parts) {
  const failure = ['needs_work', 'blocked'].find(status => parts.some(item => item.status === status));
  if (failure) return failure;
  if (parts.every(item => ['pass', 'awaiting_live'].includes(item.status))) return parts.every(item => item.status === 'pass') ? 'pass' : 'awaiting_live';
  return parts.some(item => item.status !== 'untested') ? 'partial' : 'untested';
}

// The one-line summary leads with what is wrong, then with what is waiting, then with what is left to check.
function leadPart(parts) {
  return ['needs_work', 'blocked', 'untested', 'partial', 'awaiting_live'].map(status => parts.find(item => item.status === status)).find(Boolean) ?? parts[0];
}

// `ai` is the current AI review ({ dimensions, at }) or null when there is none for these screenshots. `fingerprint` is
// the current code, or null when the answers need not match it.
export function pageAnswers(page, ai, fingerprint = null) {
  return answerDefinitions.map(definition => {
    const parts = answerParts(page, ai, definition.id, fingerprint).filter(Boolean);
    return { ...platformDefinition(page, definition), status: answerStatus(parts), summary: leadPart(parts).text, parts };
  });
}

function answerParts(page, ai, key, fingerprint) {
  if (page.platform !== 'ios') return partsFor[key](page, ai, fingerprint);
  if (key === 'speed') return [nativeAnswerPart(page, 'launch')];
  const parts = partsFor[key]({ ...page, scan: null }, ai, fingerprint);
  if (key === 'ease') parts.push(nativeAnswerPart(page, 'accessibility'));
  if (key === 'works') parts.push(nativeAnswerPart(page, 'logs'));
  return parts;
}
function platformDefinition(page, definition) {
  if (page.platform === 'ios' && definition.id === 'speed') return { ...definition, name: 'Launch timing', question: 'Has launch time been measured on this device?' };
  if (definition.id === 'ease') return { ...definition, question: `Can people find and do things easily on the required ${requiredDevices(page).join(' and ')} devices?` };
  return definition;
}

function platformUnjudged(page, key) {
  if (key !== 'ease') return unjudged[key];
  return `Check with AI, or try the page on ${requiredDevices(page).map(device => deviceWords[device]).join(' and ')}.`;
}
