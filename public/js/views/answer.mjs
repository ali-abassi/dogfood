import { isNative, requiredDevices, deviceName } from '../platform.mjs';
import { nativeEvidenceMarkup } from './native-evidence.mjs';
import { measuredAnswersMarkup } from './measured.mjs';
import { readJson } from '../api.mjs';
import { answerMarkMarkup, escapeHtml, secondsLabel, sourceLabel, verdictByMarkup } from '../format.mjs';
import { activePage, answerWords, displayAnswerStatus, primaryClass, questionTopics, state } from '../state.mjs';
import { render } from '../app.mjs';

// Which checklist topics each answer asks, and which answers a person can judge directly.
const answerTopics = { ease: ['accessibility'], safety: ['security', 'scraping'], speed: ['seo'] };
const judged = new Set(['design', 'purpose', 'ease']);

export function answerFor(page, id) {
  return page.progress.answers.find(answer => answer.id === id);
}

export function backMarkup(page) {
  return `<button type="button" class="back-button" data-action="back-to-report">‹ ${escapeHtml(page.name)}</button>`;
}

function partMarkup(part) {
  return `<li>${answerMarkMarkup(sourceLabel(part), part.status)}<div><p>${escapeHtml(part.text)}</p><small>${escapeHtml(sourceLabel(part))}</small></div></li>`;
}

// More than one piece of evidence goes into an answer; the lead one is already the answer line above.
function partsMarkup(answer, lead) {
  const others = answer.parts.filter(part => part !== lead);
  if (!others.length) return '';
  return `<ul class="answer-parts" aria-label="Also part of this answer">${others.map(partMarkup).join('')}</ul>`;
}

// The AI can answer the three judged questions, so their detail offers it when it has not looked yet.
function aiCanAnswer(page, answer) {
  return judged.has(answer.id) && page.progress.aiReview !== 'current' && requiredDevices(page).some(device => page.captures[device].state === 'rendered');
}

function aiCheckMarkup(page, answer) {
  if (!aiCanAnswer(page, answer)) return '';
  const label = state.visual.running ? 'Checking with AI…' : 'Check with AI (under a tenth of a cent)';
  return `<button type="button" class="text-button" data-action="run-visual" ${state.visual.running ? 'disabled' : ''}>${label}</button>`;
}

function editAnswerMarkup(answer) {
  if (!judged.has(answer.id)) return '';
  if (state.answerEditing) return answerFormMarkup(answer);
  return `<button type="button" class="${primaryClass()}" data-action="edit-answer">Update answer</button>`;
}

// A Recheck answer names why it is stale and offers to check the page again.
function nativeRecheckMarkup(page, answer) { return displayAnswerStatus(page, answer) === 'recheck' ? '<p class="recheck-note">The app source or captured state changed. Record a fresh app check, then confirm this answer still holds.</p>' : ''; }
function recheckMarkup(page, answer) { return isNative(page) ? nativeRecheckMarkup(page, answer) : webRecheckMarkup(page, answer); }
function webRecheckMarkup(page, answer) {
  if (displayAnswerStatus(page, answer) !== 'recheck' || state.answerEditing) return '';
  const label = state.scan.running ? 'Checking the page…' : 'Check again';
  return `<p class="recheck-note">The screenshots changed since this answer. Check the page again, then confirm it still holds.</p><div class="form-actions"><button type="button" class="text-button" data-action="scan" ${state.scan.running ? 'disabled' : ''}>${label}</button></div>`;
}

export function answerPanelMarkup(page, answer) {
  const lead = answer.parts.find(part => part.text === answer.summary) ?? answer.parts[0];
  const shown = displayAnswerStatus(page, answer);
  const error = state.visual.error ? `<p class="form-error" role="alert">${escapeHtml(state.visual.error)}</p>` : '';
  const actions = state.answerEditing ? editAnswerMarkup(answer) : `<div class="form-actions">${editAnswerMarkup(answer)}${aiCheckMarkup(page, answer)}</div>${error}`;
  return `<section class="answer-panel content-panel" aria-label="The answer"><div class="answer-verdict">${answerMarkMarkup(answer.name, shown)}<strong>${escapeHtml(answerWords[shown])}</strong></div><p class="answer-text">${escapeHtml(answer.summary)}</p>${lead.source ? `<p class="answer-source" data-answer-source>${escapeHtml(sourceLabel(lead))}</p>` : ''}${recheckMarkup(page, answer)}${partsMarkup(answer, lead)}${actions}</section>`;
}

function answerFormMarkup(answer) {
  const current = activePage().checks[answer.id];
  const choice = (value, label) => `<label class="choice"><input type="radio" name="status" value="${value}" ${current.status === value ? 'checked' : ''} required> ${label}</label>`;
  return `<form id="answer-form" data-keep class="answer-form" novalidate data-answer="${escapeHtml(answer.id)}"><fieldset><legend>Your answer to “${escapeHtml(answer.question)}”</legend><div class="choices">${choice('pass', 'Good')}${choice('needs_work', 'Needs work')}${choice('blocked', 'Blocked')}</div></fieldset><label for="answer-note">What did you see, or what do you need?</label><p id="answer-note-help" class="form-help">Describe what you checked, what happened, or what is blocking you. At least 12 characters.</p><textarea id="answer-note" name="note" rows="4" maxlength="1200" aria-describedby="answer-note-help answer-error" placeholder="For example: the Book button is hard to find on a phone.">${escapeHtml(current.note)}</textarea><div id="answer-error" class="form-error" role="alert" hidden></div><div class="form-actions"><button class="save-button" type="submit">Save answer</button><button class="text-button" type="button" data-action="cancel-answer">Cancel</button></div></form>`;
}

function questionTopic(topic) { return isNative(activePage()) ? ({ security: 'App safety', scraping: 'Privacy', seo: 'App readiness', accessibility: 'Accessibility' }[topic]) : questionTopics[topic]; }
function questionMarkup(row, topic, warning) {
  const note = row.note ? `<p class="question-note">${escapeHtml(row.note)}</p>` : '';
  const status = row.status === 'untested' ? 'untested' : row.status;
  return `<li class="question" data-question>${answerMarkMarkup(row.question, status)}<div><strong>${escapeHtml(row.question)}</strong><span class="question-topic">${escapeHtml(questionTopic(topic))} · ${escapeHtml(answerWords[status])}</span>${note}${verdictByMarkup(row.by, row.at)}${auditSourceMarkup(row, warning)}</div></li>`;
}

function auditSourceMarkup(row, warning) {
  const scan = row.verifiedBy === 'scan' ? '<small class="verdict-by">Verified by page check</small>' : '';
  const carried = row.carriedFrom ? `<small class="verdict-by">Carried from ${escapeHtml(new Date(row.carriedFrom.scannedAt).toLocaleString())}; checked facts unchanged.</small>` : '';
  const reuse = warning ? '<small class="verdict-by" data-audit-reuse>Review again after each check; this answer has no selected evidence for reuse.</small>' : '';
  return `${scan}${carried}${reuse}`;
}

function questionOptions(status) {
  return [['untested', 'Not checked'], ['pass', 'Good'], ['needs_work', 'Needs work'], ['blocked', 'Blocked']].map(([value, label]) => `<option value="${value}" ${status === value ? 'selected' : ''}>${label}</option>`).join('');
}

function questionEditorMarkup(row, topic) {
  const id = `${topic}-${row.id}`;
  return `<div class="question-edit" data-question-row data-topic="${escapeHtml(topic)}" data-id="${escapeHtml(row.id)}"><label for="${escapeHtml(id)}-status">${escapeHtml(row.question)}</label><select id="${escapeHtml(id)}-status" data-at="${escapeHtml(row.at ?? '')}">${questionOptions(row.status)}</select><label class="sr-only" for="${escapeHtml(id)}-note">What did you see?</label><textarea id="${escapeHtml(id)}-note" rows="2" maxlength="1200" aria-describedby="questions-error" placeholder="What did you see? Needed for Good, Needs work, or Blocked.">${escapeHtml(row.note)}</textarea></div>`;
}

function questionsFormMarkup(page, topics) {
  const rows = topics.flatMap(topic => page.audit[topic].map(row => questionEditorMarkup(row, topic))).join('');
  return `<form id="questions-form" data-keep class="questions-form">${rows}<div id="questions-error" class="form-error" role="alert" hidden></div><div class="form-actions"><button class="save-button" type="submit">Save answers</button><button class="text-button" type="button" data-action="cancel-questions">Cancel</button></div></form>`;
}

function questionsMarkup(page, topics) {
  if (state.questionsEditing) return `<section class="content-panel" aria-label="Questions"><h2>Questions</h2>${questionsFormMarkup(page, topics)}</section>`;
  const warnings = page.auditReuseWarnings ?? [];
  const rows = topics.flatMap(topic => page.audit[topic].map(row => questionMarkup(row, topic, warnings.find(item => item.key === topic && item.id === row.id)))).join('');
  const primary = judged.has(state.view) ? 'text-button' : primaryClass();
  return `<section class="content-panel" aria-label="Questions"><div class="panel-heading"><h2>Questions</h2><button type="button" class="${primary}" data-action="answer-questions">Answer questions</button></div><ul class="questions">${rows}</ul></section>`;
}

function factMarkup(label, value) {
  return `<div><dt>${escapeHtml(label)}</dt><dd>${escapeHtml(value)}</dd></div>`;
}

// "en" means nothing to most people; the browser knows the language's name.
function languageName(code) {
  if (!code) return 'Not set';
  try { return new Intl.DisplayNames(['en'], { type: 'language' }).of(code) ?? code; } catch { return code; }
}

function presentOrMissing(value) {
  return value ? `Present: ${value}` : 'Missing';
}

function speedFactsMarkup(page) {
  if (isNative(page)) return nativeEvidenceMarkup(page);
  if (!page.scan) return '<section class="content-panel" aria-label="Measured"><h2>Measured</h2><p class="muted">Not measured yet. Check the page to time it.</p></section>';
  const devices = requiredDevices(page), desktop = page.scan.viewports[devices[0]];
  const times = devices.map(device => factMarkup(`Load time on a ${deviceName(device, page).toLowerCase()}`, secondsLabel(page.scan.viewports[device].loadMs))).join('');
  return `<section class="content-panel" aria-label="Measured"><h2>Measured</h2><dl class="facts">${times}${factMarkup('Page title', presentOrMissing(desktop.seo.title))}${factMarkup('Search description', presentOrMissing(desktop.seo.description))}${factMarkup('Main headings on the page', String(desktop.seo.h1Count))}${factMarkup('Page language', languageName(desktop.seo.lang))}</dl></section>`;
}

const headerWords = { 'content-security-policy': 'Limits which scripts can run', 'strict-transport-security': 'Always uses a secure connection', 'x-frame-options': 'Cannot be hidden inside another site', 'x-content-type-options': 'Files are read only as their real type', 'referrer-policy': 'Limits what other sites learn about visitors' };

function safetyFactsMarkup(page) {
  if (!page.scan) return '';
  const headers = page.scan.viewports[requiredDevices(page)[0]].headers;
  const rows = Object.entries(headerWords).map(([name, words]) => factMarkup(words, headers[name] ? 'Yes' : 'No')).join('');
  return `<details class="content-panel fact-disclosure"><summary>Protections the page asks browsers for</summary><dl class="facts">${rows}</dl></details>`;
}

function easeFactsMarkup(page) {
  if (!page.scan) return '';
  const devices = requiredDevices(page);
  const counts = page.scan.viewports[devices.at(-1)].accessibility;
  const overflow = devices.map(device => factMarkup(`Scrolls sideways on a ${deviceName(device, page).toLowerCase()}`, page.scan.viewports[device].horizontalOverflow ? 'Yes' : 'No')).join('');
  return `<section class="content-panel" aria-label="Measured"><h2>Measured</h2><dl class="facts">${overflow}${factMarkup('Images without a description', String(counts.imagesWithoutAlt))}${factMarkup('Fields without a label', String(counts.unlabeledFields))}${factMarkup('Buttons without a name', String(counts.unnamedButtons))}</dl></section>`;
}

function currentAnalysis() {
  const result = state.visual.result;
  return result?.review && !result.stale ? result.review.analysis : null;
}

function purposeFactsMarkup(id, analysis) {
  if (id !== 'purpose') return '';
  return `<dl class="facts">${factMarkup('What the page seems to be for', analysis.pagePurpose)}${factMarkup('The main thing to do', analysis.primaryAction)}</dl>`;
}

function improvementsMarkup(analysis) {
  const improvements = analysis.improvements ?? [];
  if (!improvements.length) return '';
  return `<h3>What would make it better</h3><ul>${improvements.map(item => `<li>${escapeHtml(item)}</li>`).join('')}</ul>`;
}

// The AI's own words about this answer, from its check of the current screenshots.
function aiNotesMarkup(id) {
  const analysis = currentAnalysis();
  if (!analysis) return '';
  const reason = analysis.dimensions[id] ? `<p>${escapeHtml(analysis.dimensions[id].reason)}</p>` : '';
  return `<section class="content-panel ai-notes" aria-label="What the AI saw"><h2>What the AI saw</h2>${reason}${purposeFactsMarkup(id, analysis)}${improvementsMarkup(analysis)}</section>`;
}

function designRulesMarkup() {
  const rules = state.project.guidelines ?? [];
  if (!rules.length) return '';
  return `<details class="content-panel fact-disclosure"><summary>This app’s design rules</summary><ul>${rules.map(rule => `<li>${escapeHtml(rule)}</li>`).join('')}</ul></details>`;
}

const evidenceFor = {
  design: page => `${aiNotesMarkup('design')}${designRulesMarkup(page)}`,
  purpose: () => aiNotesMarkup('purpose'),
  ease: page => `${aiNotesMarkup('ease')}${easeFactsMarkup(page)}${measuredAnswersMarkup(page)}${questionsMarkup(page, answerTopics.ease)}`,
  safety: page => `${questionsMarkup(page, answerTopics.safety)}${safetyFactsMarkup(page)}`,
  speed: page => `${speedFactsMarkup(page)}${measuredAnswersMarkup(page)}${questionsMarkup(page, answerTopics.speed)}`,
};

export function answerDetailMarkup(page) {
  const answer = answerFor(page, state.view);
  return `<section class="answer-detail" data-answer-detail="${escapeHtml(answer.id)}">${backMarkup(page)}<h1 id="answer-heading" tabindex="-1">${escapeHtml(answer.name)}</h1><p class="answer-question">${escapeHtml(answer.question)}</p>${answerPanelMarkup(page, answer)}${evidenceFor[answer.id](page)}</section>`;
}

function showFormError(form, selector, message, field) {
  const box = form.querySelector(selector);
  box.hidden = false;
  box.textContent = message;
  if (!field) form.querySelector('.form-actions')?.insertAdjacentElement('beforebegin', box);
  if (field) {
    field.setAttribute('aria-invalid', 'true');
    if (field.tagName === 'TEXTAREA') field.insertAdjacentElement('afterend', box);
    field.focus();
  }
  box.scrollIntoView({ block: 'nearest' });
}

async function patchVerdicts(body) {
  const page = activePage();
  return readJson(`/api/projects/${state.project.id}/pages/${page.id}/verdicts`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
}

async function submitVerdicts(form, errorSelector, body, message) {
  const button = form.querySelector('button[type="submit"]');
  const label = button.textContent;
  if (button.disabled) return;
  button.disabled = true;
  button.textContent = 'Saving…';
  try {
    state.project = await patchVerdicts(await body());
    Object.assign(state, { answerEditing: false, questionsEditing: false, thingsEditing: false, message });
    render();
  } catch (error) {
    button.disabled = false;
    button.textContent = label;
    showFormError(form, errorSelector, error.message);
  }
}

export async function saveAnswer(form) {
  const data = new FormData(form);
  const note = String(data.get('note') ?? '').trim();
  if (!data.get('status')) return showFormError(form, '#answer-error', 'Choose Good, Needs work, or Blocked.', form.querySelector('input[name="status"]'));
  if (note.length < 12) return showFormError(form, '#answer-error', 'Write at least 12 characters about what you saw or need.', form.querySelector('textarea'));
  form.querySelector('input[name="status"]').removeAttribute('aria-invalid');
  form.querySelector('textarea').removeAttribute('aria-invalid');
  const checks = { [form.dataset.answer]: { status: data.get('status'), note } };
  await submitVerdicts(form, '#answer-error', () => ({ checks }), 'Answer saved');
}

function rowChanged(row) {
  const select = row.querySelector('select'), note = row.querySelector('textarea');
  const shown = Math.max(0, [...select.options].findIndex(option => option.defaultSelected));
  return select.selectedIndex !== shown || note.value !== note.defaultValue;
}

async function savedPage() {
  const project = await readJson(`/api/projects/${state.project.id}`);
  return project.pages.find(page => page.id === activePage().id);
}

// Save sends the answers the person changed. Saving without a change confirms the answers as shown, except one that
// someone else has given since the form opened.
async function rowsToSave(form, selector, savedRow) {
  const rows = [...form.querySelectorAll(selector)];
  const changed = rows.filter(rowChanged);
  if (changed.length) return changed;
  const page = await savedPage();
  return rows.filter(row => stillAsShown(savedRow(page, row), row.querySelector('select')));
}

function stillAsShown(saved, select) { return Boolean(saved) && (saved.at ?? '') === select.dataset.at; }

function rowAnswer(row) {
  return { id: row.dataset.id, status: row.querySelector('select').value, note: row.querySelector('textarea').value };
}

async function changedQuestions(form) {
  const audit = {};
  const rows = await rowsToSave(form, '[data-question-row]', (page, row) => page.audit[row.dataset.topic].find(item => item.id === row.dataset.id));
  for (const row of rows) (audit[row.dataset.topic] ??= []).push(rowAnswer(row));
  return { audit };
}

async function changedThings(form) {
  const rows = await rowsToSave(form, '[data-thing-row]', (page, row) => page.features.find(item => item.id === row.dataset.id));
  return { features: rows.map(rowAnswer) };
}

function incompleteEvidenceRow(row) {
  const note = row.querySelector('textarea');
  return row.querySelector('select').value !== 'untested' && note.value.trim().length < 12;
}

function hasIncompleteEvidence(form, rows, errorSelector) {
  const evidence = [...form.querySelectorAll(rows)];
  evidence.forEach(row => row.querySelector('textarea').removeAttribute('aria-invalid'));
  const row = evidence.find(incompleteEvidenceRow);
  if (!row) return false;
  showFormError(form, errorSelector, 'Write at least 12 characters about what you checked or need for each Good, Needs work, or Blocked answer.', row.querySelector('textarea'));
  return true;
}

export async function saveQuestions(form) {
  if (hasIncompleteEvidence(form, '[data-question-row]', '#questions-error')) return;
  await submitVerdicts(form, '#questions-error', () => changedQuestions(form), 'Answers saved');
}

export async function saveThings(form) {
  if (hasIncompleteEvidence(form, '[data-thing-row]', '#things-error')) return;
  await submitVerdicts(form, '#things-error', () => changedThings(form), 'Answers saved');
}
