// Drawing the page again changes only what its markup now says differently. Everything else stays as the person left it:
// typed text, the cursor, selected text, opened sections and keyboard focus.
// What is typed or chosen inside data-keep lives only on the page, so drawing never resets it. The rows around it still
// follow the data: a question that is gone leaves the form, and an untouched answer shows the newest one.
const onPage = new WeakMap();
const drawnFrom = new WeakMap();
let waiting = null;

function parse(html) {
  const template = document.createElement('template');
  template.innerHTML = html;
  return template.content;
}

function link(markup, node) {
  onPage.set(markup, node);
  drawnFrom.set(node, markup);
  return node;
}

function linkAll(markup, node) {
  [...markup.childNodes].forEach((child, index) => linkAll(child, node.childNodes[index]));
  return link(markup, node);
}

function draw(markup) { return linkAll(markup, document.importNode(markup, true)); }

// What an element is, whatever it says now: its ID, or its name and data attributes.
function identity(node) {
  if (node.nodeType !== 1) return node.nodeName;
  if (node.id) return `${node.nodeName}#${node.id}`;
  const own = [...node.attributes].filter(({ name }) => name === 'name' || name.startsWith('data-'));
  return [node.nodeName, ...own.map(({ name, value }) => `${name}=${value}`)].join(' ');
}

// Of two rows that are the same kind of thing, the one with more unchanged parts is the same row.
function likeness(old, next) {
  const parts = [...old.childNodes];
  return [...next.childNodes].filter(child => parts.some(part => part.isEqualNode(child))).length;
}

function sameThing(free, next) {
  const kind = identity(next);
  const [first, ...others] = [...free].filter(old => identity(old) === kind);
  return others.reduce((best, old) => (likeness(old, next) > likeness(best, next) ? old : best), first);
}

// Unchanged elements find themselves again first, so a list that grew or lost a row keeps the others.
function pairUp(olds, nexts) {
  const free = new Set(olds), found = new Map();
  for (const match of [next => [...free].find(old => old.isEqualNode(next)), next => sameThing(free, next)]) {
    for (const next of nexts.filter(item => !found.has(item))) {
      const old = match(next);
      if (old) { found.set(next, old); free.delete(old); }
    }
  }
  return { found, gone: free };
}

function updateAttributes(node, old, next) {
  for (const { name } of [...old.attributes]) if (!next.hasAttribute(name)) node.removeAttribute(name);
  for (const { name, value } of next.attributes) if (old.getAttribute(name) !== value) node.setAttribute(name, value);
}

function update(old, next) {
  if (old.isEqualNode(next)) { next.replaceWith(old); return; }
  const node = link(next, onPage.get(old));
  if (next.nodeType !== 1) { node.data = next.data; return; }
  updateAttributes(node, old, next);
  updateChildren(node, old, next);
}

// Other code took parts away here, or wrote its own text, since the last drawing.
function rewritten(node, old) {
  return [...old.childNodes].some(child => !onPage.get(child).isConnected)
    || [...node.childNodes].some(child => child.nodeType === 3 && !drawnFrom.has(child));
}

function nextDrawn(node) {
  while (node && !drawnFrom.has(node)) node = node.nextSibling;
  return node;
}

function putInPlace(parent, place, old, next) {
  const node = old ? onPage.get(old) : draw(next);
  if (node !== place) parent.insertBefore(node, place);
  if (old) update(old, next);
  return node;
}

function updateChildren(node, old, next) {
  const nexts = [...next.childNodes];
  if (rewritten(node, old)) { node.replaceChildren(...nexts.map(draw)); return; }
  const { found, gone } = pairUp([...old.childNodes], nexts);
  gone.forEach(child => onPage.get(child).remove());
  let place = nextDrawn(node.firstChild);
  for (const child of nexts) place = nextDrawn(putInPlace(node, place, found.get(child), child).nextSibling);
}

function showMarkup(field, markup) {
  if (field.checked !== markup.checked) field.checked = markup.checked;
  if (field.value !== markup.value) field.value = markup.value;
}

// Fields and forms the app remembers show what it remembers, except the field being typed in.
function settleField(field) {
  if (field !== document.activeElement && !field.closest('[data-keep]')) showMarkup(field, drawnFrom.get(field) ?? field);
}

function settle(root) {
  root.querySelectorAll('input:not([type="file"]), select, textarea').forEach(settleField);
  root.querySelectorAll('form[data-dirty]:not([data-keep])').forEach(form => { form.dataset.dirty = drawnFrom.get(form).dataset.dirty; });
}

function focusTarget(focused) {
  if (focused === document.body) return waiting;
  return focused.isConnected ? focused : document.getElementById(focused.id);
}

// A button that is switched off while it works loses the focus; it gets it back once it is on again.
function keepFocus(focused) {
  const target = focusTarget(focused);
  waiting = null;
  if (!target) return;
  if (target.matches(':disabled')) waiting = target;
  else if (target !== document.activeElement) target.focus({ preventScroll: true });
}

function recordOf(root) {
  if (!drawnFrom.has(root)) { link(root.cloneNode(false), root); root.replaceChildren(); }
  return drawnFrom.get(root);
}

export function redraw(root, html) {
  const record = recordOf(root), next = parse(html), focused = document.activeElement ?? document.body;
  updateChildren(root, record, next);
  record.replaceChildren(...next.childNodes);
  settle(root);
  keepFocus(focused);
}

// One element by itself, for a part that changes with every key press.
export function redrawElement(node, html) {
  const old = drawnFrom.get(node), next = parse(html).firstChild;
  if (!old) return;
  old.replaceWith(next);
  update(old, next);
}

export function drawAfresh(root, html) {
  const focusedId = document.activeElement?.id;
  drawnFrom.delete(root);
  redraw(root, html);
  if (focusedId) document.getElementById(focusedId)?.focus({ preventScroll: true });
}
