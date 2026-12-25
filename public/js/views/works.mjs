import { readJson } from '../api.mjs';
import { answerMarkMarkup, escapeHtml, plural, verdictByMarkup } from '../format.mjs';
import { activePage, state } from '../state.mjs';
import { render } from '../app.mjs';
import { answerFor, answerPanelMarkup, backMarkup } from './answer.mjs';
import { findingsMarkup } from './issues.mjs';
import { qaMarkup } from './tests.mjs';

function liveDebtNote(feature) {
  if (!feature.liveDebt || feature.liveDebt.state === 'verified') return '';
  const label = feature.liveDebt.state === 'pending' ? 'To do after deploy' : 'Awaiting live verification';
  return `<p class="live-debt-note"><strong>${label}</strong> · ${escapeHtml(feature.liveDebt.reason)}</p>`;
}

function thingMarkup(feature) {
  const expected = feature.expected || 'What should happen is not written down yet.';
  const debt = liveDebtNote(feature);
  const note = feature.note ? `<p class="thing-note">${escapeHtml(feature.note)}</p>` : '';
  return `<li class="thing" data-thing>${answerMarkMarkup(feature.name, feature.status)}<div><strong class="thing-name">${escapeHtml(feature.name)}</strong><p class="thing-expected">${escapeHtml(expected)}</p>${note}${debt}${verdictByMarkup(feature.by, feature.at)}</div></li>`;
}

function thingOptions(status, feature) {
  const deferred = feature.requiresLive && feature.liveDebt?.state !== 'pending' ? [['awaiting_live', 'Awaiting live verification']] : [];
  return [['untested', 'Not checked'], ['pass', 'Good'], ['needs_work', 'Needs work'], ['blocked', 'Blocked'], ...deferred].map(([value, label]) => `<option value="${value}" ${status === value ? 'selected' : ''}>${label}</option>`).join('');
}

function thingEditorMarkup(feature) {
  const id = `thing-${feature.id}`;
  return `<div class="question-edit" data-thing-row data-id="${escapeHtml(feature.id)}"><label for="${escapeHtml(id)}-status">${escapeHtml(feature.name)}</label><select id="${escapeHtml(id)}-status" data-at="${escapeHtml(feature.at ?? '')}">${thingOptions(feature.status, feature)}</select><label class="sr-only" for="${escapeHtml(id)}-note">What happened when you tried it?</label><textarea id="${escapeHtml(id)}-note" rows="2" maxlength="1200" aria-describedby="things-error" placeholder="What happened when you tried it? Describe the result or the reason live verification must wait.">${escapeHtml(feature.note)}</textarea></div>`;
}

function thingsFormMarkup(page) {
  return `<form id="things-form" data-keep class="questions-form">${page.features.map(thingEditorMarkup).join('')}<div id="things-error" class="form-error" role="alert" hidden></div><div class="form-actions"><button class="save-button" type="submit">Save answers</button><button class="text-button" type="button" data-action="cancel-things">Cancel</button></div></form>`;
}

function addThingMarkup() {
  if (!state.addingThing) return '<button type="button" class="link-button" data-action="add-thing">Add a thing people can do</button>';
  return `<form id="add-thing-form" data-keep class="finding-form" novalidate><label for="thing-name">What can people do here?</label><input id="thing-name" name="name" required maxlength="80" placeholder="For example: Book a lesson for a child"><label for="thing-expected">What should happen when it works?</label><input id="thing-expected" name="expected" required maxlength="200" placeholder="For example: the booking is confirmed and an email arrives"><label class="capture-choice"><input type="checkbox" name="requiresLive"> Can only be proven after deployment</label><div id="add-thing-error" class="form-error" role="alert" hidden></div><div class="form-actions"><button class="save-button" type="submit">Add</button><button class="text-button" type="button" data-action="cancel-add-thing">Cancel</button></div></form>`;
}

export function remainingSuggestions(page, review) {
  const names = new Set(page.features.map(feature => feature.name.toLowerCase()));
  return (review?.analysis?.suggestedFeatures || []).filter(item => !names.has(String(item.name).toLowerCase()));
}

function suggestionMarkup(item, index) {
  return `<label class="suggested-feature" data-suggestion="${escapeHtml(item.name)}"><input type="checkbox" name="suggested-feature" value="${index}" data-keep checked><span><strong>${escapeHtml(item.name)}</strong><small>${escapeHtml(item.expected)}</small></span></label>`;
}

function suggestionsMarkup(page) {
  const remaining = remainingSuggestions(page, state.visual.result?.review);
  if (!remaining.length) return '';
  return `<section class="page-suggestions" aria-label="Suggested by the AI"><h3>The AI thinks people can also do these</h3><div class="suggested-list">${remaining.map(suggestionMarkup).join('')}</div><button type="button" class="text-button" data-action="add-suggested-features">Add ${plural(remaining.length, 'thing', 'things')}</button></section>`;
}

function thingsMarkup(page) {
  const body = state.thingsEditing ? thingsFormMarkup(page) : page.features.length ? `<ul class="things">${page.features.map(thingMarkup).join('')}</ul>` : '<p class="muted">Nothing is listed yet. Add what a person should be able to do, then try it and record what happened.</p>';
  const update = page.features.length && !state.thingsEditing ? '<button type="button" class="text-button" data-action="edit-things">Update answers</button>' : '';
  return `<section class="content-panel" aria-label="Things you can do here"><div class="panel-heading"><h2>Things you can do here</h2>${update}</div>${body}${addThingMarkup()}${suggestionsMarkup(page)}</section>`;
}

function scanErrorsMarkup(page) {
  const problems = page.progress.scanProblems.filter(problem => !problem.endsWith('scrolls sideways'));
  if (!problems.length) return '';
  return `<section class="content-panel" aria-label="Measured by the page check"><h2>Measured by the page check</h2><ul class="plain-list">${problems.map(problem => `<li>${escapeHtml(problem)}</li>`).join('')}</ul></section>`;
}

export function worksMarkup(page) {
  const answer = answerFor(page, 'works');
  const tests = page.qa.tests.length ? qaMarkup(page) : '';
  return `<section class="answer-detail" data-answer-detail="works">${backMarkup(page)}<h1 id="answer-heading" tabindex="-1">${escapeHtml(answer.name)}</h1><p class="answer-question">${escapeHtml(answer.question)}</p>${answerPanelMarkup(page, answer)}${thingsMarkup(page)}${findingsMarkup(page)}${scanErrorsMarkup(page)}${tests}</section>`;
}

export async function addThing(form) {
  const page = activePage();
  const data = new FormData(form);
  const button = form.querySelector('button[type="submit"]');
  if (button.disabled) return;
  button.disabled = true;
  button.textContent = 'Adding…';
  try {
    state.project = await readJson(`/api/projects/${state.project.id}/pages/${page.id}/features`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ features: [{ name: String(data.get('name')).trim(), expected: String(data.get('expected')).trim(), requiresLive: data.has('requiresLive') }] }),
    });
    Object.assign(state, { addingThing: false, message: 'Added' });
    render();
  } catch (error) {
    button.disabled = false;
    button.textContent = 'Add';
    const box = form.querySelector('#add-thing-error');
    box.hidden = false;
    box.textContent = error.message;
  }
}
