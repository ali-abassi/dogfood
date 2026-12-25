// Enough of a web page to run the app's own front end in Node: it draws the real markup, takes typing, clicks and submits.
// Layout, styles and a browser's finer rules need the suites in tests/acceptance.
const voidTags = new Set(['IMG', 'INPUT', 'BR', 'HR', 'META', 'LINK', 'BASE', 'SOURCE']);
const entities = { amp: '&', lt: '<', gt: '>', quot: '"', '#39': "'", nbsp: ' ' };
const decode = text => text.replace(/&(amp|lt|gt|quot|#39|nbsp);/g, (_, name) => entities[name]);
const tokens = /<!--[\s\S]*?-->|<\/([a-z0-9-]+)\s*>|<([a-z0-9-]+)((?:\s+[^\s=>/]+(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+))?)*)\s*(\/?)>|([^<]+)/gi;
const attributePattern = /([^\s=>/]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+)))?/g;

class SmallNode {
  parentNode = null;
  childNodes = [];
  listeners = new Map();
  constructor(nodeName, nodeType) { Object.assign(this, { nodeName, nodeType }); }
  get firstChild() { return this.childNodes[0] ?? null; }
  get nextSibling() { const all = this.parentNode?.childNodes ?? []; return all[all.indexOf(this) + 1] ?? null; }
  get ancestors() { return this.parentNode ? [this, ...this.parentNode.ancestors] : [this]; }
  get isConnected() { return this.ancestors.includes(document.body); }
  get textContent() { return this.childNodes.map(child => child.textContent).join(''); }
  set textContent(text) { this.replaceChildren(...(text ? [new SmallText(String(text))] : [])); }
  contains(node) { return Boolean(node?.ancestors.includes(this)); }
  remove() {
    if (!this.parentNode) return;
    if (this.contains(document.activeElement)) document.activeElement = document.body;
    this.parentNode.childNodes.splice(this.parentNode.childNodes.indexOf(this), 1);
    this.parentNode = null;
  }
  insertBefore(node, place) {
    node.remove();
    this.childNodes.splice(place ? this.childNodes.indexOf(place) : this.childNodes.length, 0, node);
    node.parentNode = this;
    return node;
  }
  append(...nodes) { nodes.forEach(node => this.insertBefore(node, null)); }
  replaceChildren(...nodes) { [...this.childNodes].forEach(child => child.remove()); this.append(...nodes); }
  replaceWith(node) { const parent = this.parentNode, place = this.nextSibling; this.remove(); parent.insertBefore(node, place); }
  cloneNode(deep) {
    const copy = this.copy();
    if (deep) copy.append(...this.childNodes.map(child => child.cloneNode(true)));
    return copy;
  }
  copy() { return new SmallNode(this.nodeName, this.nodeType); }
  same(other) { return this.nodeName === other.nodeName; }
  isEqualNode(other) {
    return this.same(other) && this.childNodes.length === other.childNodes.length && this.childNodes.every((child, index) => child.isEqualNode(other.childNodes[index]));
  }
  querySelectorAll(selector) { return this.childNodes.flatMap(child => child.nodeType === 1 ? [...(child.matches(selector) ? [child] : []), ...child.querySelectorAll(selector)] : []); }
  querySelector(selector) { return this.querySelectorAll(selector)[0] ?? null; }
  addEventListener(type, listener) { this.listeners.set(type, [...(this.listeners.get(type) ?? []), listener]); }
}

class SmallText extends SmallNode {
  constructor(data) { super('#text', 3); this.data = data; }
  get textContent() { return this.data; }
  copy() { return new SmallText(this.data); }
  same(other) { return this.nodeName === other.nodeName && this.data === other.data; }
}

const dataName = key => `data-${key.replace(/[A-Z]/g, letter => `-${letter.toLowerCase()}`)}`;
const dataset = node => new Proxy({}, {
  get: (_, key) => node.getAttribute(dataName(key)) ?? undefined,
  set: (_, key, value) => { node.setAttribute(dataName(key), value); return true; },
});

class SmallElement extends SmallNode {
  own = new Map();
  dataset = dataset(this);
  classList = { add: name => { this.className = `${this.className} ${name}`.trim(); }, remove: name => { this.className = this.className.split(/\s+/).filter(item => item !== name).join(' '); } };
  constructor(nodeName) { super(nodeName, 1); }
  copy() { const copy = createElement(this.nodeName); this.own.forEach((value, name) => copy.own.set(name, value)); return copy; }
  same(other) { return super.same(other) && this.own.size === other.own.size && [...this.own].every(([name, value]) => other.own.get(name) === value); }
  get attributes() { return [...this.own].map(([name, value]) => ({ name, value })); }
  getAttribute(name) { return this.own.get(name) ?? null; }
  hasAttribute(name) { return this.own.has(name); }
  setAttribute(name, value) { this.own.set(name, String(value)); }
  removeAttribute(name) { this.own.delete(name); }
  toggle(name, on) { if (on) this.setAttribute(name, ''); else this.removeAttribute(name); }
  get id() { return this.getAttribute('id') ?? ''; }
  get name() { return this.getAttribute('name') ?? ''; }
  get className() { return this.getAttribute('class') ?? ''; }
  set className(value) { this.setAttribute('class', value); }
  get disabled() { return this.hasAttribute('disabled'); }
  set disabled(on) { this.toggle('disabled', on); }
  get hidden() { return this.hasAttribute('hidden'); }
  set hidden(on) { this.toggle('hidden', on); }
  get open() { return this.hasAttribute('open'); }
  set open(on) { this.toggle('open', on); }
  get form() { return this.closest('form'); }
  get elements() { return { namedItem: name => this.querySelectorAll('input, select, textarea').find(field => field.name === name || field.id === name) ?? null }; }
  set innerHTML(html) { this.replaceChildren(...parse(html)); }
  insertAdjacentHTML(_, html) { [...parse(html)].reverse().forEach(node => this.insertBefore(node, this.firstChild)); }
  insertAdjacentElement(where, node) { this.parentNode.insertBefore(node, where === 'beforebegin' ? this : this.nextSibling); }
  matches(selector) { return selector.split(/,(?![^([]*[)\]])/).some(part => matchesPath(this, part.trim().split(/\s+(?![^[]*\])/))); }
  closest(selector) { return this.ancestors.find(node => node.nodeType === 1 && node.matches(selector)) ?? null; }
  focus() { if (this.isConnected && !this.matches(':disabled')) document.activeElement = this; }
  scrollIntoView() {}
  getBoundingClientRect() { return { top: 0, left: 0, width: 100, height: 100 }; }
}

class SmallTemplate extends SmallElement {
  content = new SmallNode('#document-fragment', 11);
  set innerHTML(html) { this.content.replaceChildren(...parse(html)); }
}

// A field drawn again starts with the cursor in front, and one whose text is set has it at the end, as in a browser.
class SmallField extends SmallElement {
  typed = null;
  cursor = 0;
  get type() { return this.getAttribute('type') ?? this.nodeName.toLowerCase(); }
  get defaultValue() { return this.nodeName === 'TEXTAREA' ? this.textContent : this.getAttribute('value') ?? (this.ticks ? 'on' : ''); }
  get value() { return this.typed ?? this.defaultValue; }
  set value(text) { this.typed = String(text); this.cursor = this.typed.length; }
  get ticks() { return ['checkbox', 'radio'].includes(this.type); }
  get checked() { return this.ticks ? this.ticked ?? this.hasAttribute('checked') : undefined; }
  set checked(on) {
    if (on && this.type === 'radio') this.form.querySelectorAll('input').filter(field => field.name === this.name).forEach(field => { field.ticked = false; });
    this.ticked = on;
  }
}

class SmallSelect extends SmallElement {
  chosen = null;
  get options() { return this.querySelectorAll('option'); }
  get selectedIndex() { const all = this.options, at = all.indexOf(this.chosen); return at >= 0 ? at : Math.max(0, all.findLastIndex(option => option.defaultSelected)); }
  get value() { return this.options[this.selectedIndex]?.value ?? ''; }
  set value(value) { this.chosen = this.options.find(option => option.value === value) ?? null; }
}

class SmallOption extends SmallElement {
  get value() { return this.getAttribute('value') ?? this.textContent; }
  get defaultSelected() { return this.hasAttribute('selected'); }
}

const kinds = { INPUT: SmallField, TEXTAREA: SmallField, SELECT: SmallSelect, OPTION: SmallOption, TEMPLATE: SmallTemplate };
function createElement(name) { const tag = name.toUpperCase(); return new (kinds[tag] ?? SmallElement)(tag); }

function elementFrom(name, text) {
  const node = createElement(name);
  for (const [, key, double, single, bare] of text.matchAll(attributePattern)) node.setAttribute(key, decode(double ?? single ?? bare ?? ''));
  return node;
}

function closeTag(inside, name) { return inside.ancestors.find(node => node.nodeName === name.toUpperCase())?.parentNode ?? inside; }

function readToken(inside, [, closed, opened, attributes, self, text]) {
  if (closed) return closeTag(inside, closed);
  if (opened) return place(inside, elementFrom(opened, attributes), self);
  if (text) inside.append(new SmallText(decode(text)));
  return inside;
}

function parse(html) {
  const top = new SmallNode('#document-fragment', 11);
  let inside = top;
  for (const token of String(html).matchAll(tokens)) inside = readToken(inside, token);
  return [...top.childNodes];
}

function place(parent, node, self) {
  parent.append(node);
  return self || voidTags.has(node.nodeName) ? parent : node;
}

const states = { ':checked': node => Boolean(node.checked), ':disabled': node => node.disabled || Boolean(node.closest('fieldset[disabled]')) };
const rules = [
  [/^#([\w-]+)/, (node, [, id]) => node.id === id],
  [/^\.([\w-]+)/, (node, [, name]) => node.className.split(/\s+/).includes(name)],
  [/^\[([\w-]+)\]/, (node, [, name]) => node.hasAttribute(name)],
  [/^\[([\w-]+)=["']?([^"'\]]*)["']?\]/, (node, [, name, value]) => node.getAttribute(name) === value],
  [/^:not\(([^)]*)\)/, (node, [, inner]) => !node.matches(inner)],
  [/^:[a-z]+/, (node, [name]) => states[name](node)],
  [/^[a-z][a-z0-9]*/i, (node, [tag]) => node.nodeName === tag.toUpperCase()],
];

function matchesOne(node, selector) {
  if (!selector) return true;
  const [pattern, test] = rules.find(([item]) => item.test(selector)) ?? [];
  if (!pattern) throw new Error(`small-page does not know the selector ${selector}`);
  const found = pattern.exec(selector);
  return test(node, found) && matchesOne(node, selector.slice(found[0].length));
}

function matchesPath(node, path) {
  if (!matchesOne(node, path.at(-1))) return false;
  if (path.length === 1) return true;
  return node.ancestors.slice(1).some(parent => parent.nodeType === 1 && matchesPath(parent, path.slice(0, -1)));
}

class SmallFormData {
  constructor(form) { this.items = form.querySelectorAll('input, select, textarea').filter(field => field.name && !field.disabled && field.checked !== false).map(field => [field.name, field.value]); }
  get(name) { return this.items.find(([key]) => key === name)?.[1] ?? null; }
  getAll(name) { return this.items.filter(([key]) => key === name).map(([, value]) => value); }
  has(name) { return this.items.some(([key]) => key === name); }
  [Symbol.iterator]() { return this.items[Symbol.iterator](); }
}

export function fire(node, type, more = {}) {
  const event = { type, target: node, preventDefault() {}, ...more };
  for (const place of [...node.ancestors, document]) (place.listeners.get(type) ?? []).forEach(listener => listener(event));
}

export function find(selector) {
  const node = document.querySelector(selector);
  if (!node) throw new Error(`Nothing on the page matches ${selector}`);
  return node;
}

export function click(selector) {
  const node = find(selector);
  if (node.matches(':disabled')) throw new Error(`${selector} is switched off`);
  node.focus();
  fire(node, 'click');
  if (node.nodeName === 'BUTTON' && node.getAttribute('type') !== 'button' && node.form) fire(node.form, 'submit', { submitter: node });
}

// Types where the cursor is, one word at a time if called again, as a person does.
export function type(selector, text) {
  const field = find(selector), at = field.cursor;
  field.focus();
  field.value = field.value.slice(0, at) + text + field.value.slice(at);
  field.cursor = at + text.length;
  fire(field, 'input');
}

export function choose(selector, value) {
  const field = find(selector);
  field.focus();
  if (field.ticks) field.checked = value; else field.value = value;
  fire(field, 'change');
}

const wait = globalThis.setTimeout;
export async function until(ready, what) {
  for (let attempt = 0; attempt < 3000; attempt += 1) {
    if (ready()) return;
    await new Promise(done => wait(done, 10));
  }
  throw new Error(`Never happened: ${what}`);
}

let pace = 1;
// From here on the app's timers run this many times faster.
export function hurryTimers(times) { pace = times; }

// Puts the page in place and starts the app on it, talking to a real dogfood server. The app's timers never hold a test open.
export async function openApp(url, search) {
  const body = createElement('body');
  const app = elementFrom('div', ' id="app"');
  const real = globalThis.fetch;
  const top = Object.assign(new SmallNode('#document', 9), { body, documentElement: createElement('html'), createElement, importNode: (node, deep) => node.cloneNode(deep) });
  top.getElementById = id => (id ? body.querySelectorAll('[id]').find(node => node.id === id) ?? null : null);
  globalThis.document = top;
  top.activeElement = body;
  top.append(body); body.append(app);
  const location = new URL(search, url);
  const storage = new Map();
  Object.assign(globalThis, {
    window: globalThis, location, FormData: SmallFormData,
    addEventListener() {}, scrollTo() {}, scrollBy() {}, matchMedia: () => ({ matches: false }),
    history: { replaceState: (_, __, to) => { location.href = new URL(to, url).href; } },
    localStorage: { getItem: key => storage.get(key) ?? null, setItem: (key, value) => storage.set(key, value) },
    setTimeout: (run, time = 0) => wait(run, time / pace).unref(),
    fetch: (to, options = {}) => real(new URL(to, url), { ...options, headers: { ...options.headers, Origin: url } }),
  });
  const { loadProject, render } = await import('../public/js/app.mjs');
  const { state } = await import('../public/js/state.mjs');
  await until(() => state.project, 'the app opened a project');
  return { state, render, loadProject };
}
