const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

/**
 * Minimal, dependency-free DOM & browser API harness for testing public/js/*.js in node:vm.
 */
function createDomSandbox({
  url = 'http://localhost:3000/',
  localStorageData = {},
  sessionStorageData = {},
  reducedMotion = true,
  fetchImpl = null,
} = {}) {
  const parsedUrl = new URL(url);
  const windowListeners = new Map();
  const docListeners = new Map();

  function addListener(map, type, fn) {
    if (!map.has(type)) map.set(type, new Set());
    map.get(type).add(fn);
  }
  function removeListener(map, type, fn) {
    if (map.has(type)) map.get(type).delete(fn);
  }
  function emitListeners(map, type, event) {
    const set = map.get(type);
    if (!set) return;
    for (const fn of [...set]) fn(event);
  }

  class FakeClassList {
    constructor(el) {
      this.el = el;
      this._set = new Set();
    }
    _syncFromAttr(val) {
      this._set = new Set(String(val || '').split(/\s+/).filter(Boolean));
    }
    _syncToAttr() {
      this.el._attrs.set('class', [...this._set].join(' '));
    }
    add(...names) {
      for (const n of names) if (n) this._set.add(n);
      this._syncToAttr();
    }
    remove(...names) {
      for (const n of names) this._set.delete(n);
      this._syncToAttr();
    }
    contains(name) {
      return this._set.has(name);
    }
    toggle(name, force) {
      const shouldAdd = force === undefined ? !this._set.has(name) : Boolean(force);
      if (shouldAdd) this._set.add(name);
      else this._set.delete(name);
      this._syncToAttr();
      return shouldAdd;
    }
  }

  class FakeTextNode {
    constructor(text, ownerDoc = null) {
      this.nodeType = 3;
      this.ownerDocument = ownerDoc;
      this.parentNode = null;
      this.nodeValue = String(text == null ? '' : text);
    }
    get textContent() { return this.nodeValue; }
    set textContent(v) { this.nodeValue = String(v == null ? '' : v); }
  }

  class FakeFragment {
    constructor(ownerDoc = null) {
      this.nodeType = 11;
      this.ownerDocument = ownerDoc;
      this._childNodes = [];
    }
    get childNodes() { return this._childNodes; }
    get children() { return this._childNodes.filter((c) => c.nodeType === 1); }
    appendChild(child) {
      if (child.nodeType === 11) {
        for (const c of [...child._childNodes]) this.appendChild(c);
        child._childNodes = [];
        return child;
      }
      child.parentNode = this;
      this._childNodes.push(child);
      return child;
    }
  }

  class FakeElement {
    constructor(tagName = 'div', ownerDoc = null) {
      this.nodeType = 1;
      this.tagName = String(tagName).toUpperCase();
      this.ownerDocument = ownerDoc;
      this._childNodes = [];
      this.parentNode = null;
      this._attrs = new Map();
      this._listeners = new Map();
      this._innerHTML = '';
      this.classList = new FakeClassList(this);
      this.dataset = new Proxy({}, {
        get: (_, prop) => {
          const attr = 'data-' + String(prop).replace(/[A-Z]/g, (m) => '-' + m.toLowerCase());
          return this._attrs.has(attr) ? this._attrs.get(attr) : undefined;
        },
        set: (_, prop, val) => {
          const attr = 'data-' + String(prop).replace(/[A-Z]/g, (m) => '-' + m.toLowerCase());
          this._attrs.set(attr, String(val));
          return true;
        },
      });
      this.style = {
        _props: {},
        setProperty(k, v) { this._props[k] = String(v); },
        getPropertyValue(k) { return this._props[k] || ''; },
      };
      this._value = '';
      this.disabled = false;
      this.files = [];
      this.muted = false;
      this.defaultMuted = false;
      this.volume = 1;
      this.currentTime = 0;
      this.duration = 3;
      this.offsetWidth = 100;
      this.offsetHeight = 100;
      this.clientLeft = 0;
      this.offsetParent = {};
      this.focused = false;
    }
    get value() { return this._value; }
    set value(v) {
      this._value = String(v == null ? '' : v);
      if (this._value === '' && this.getAttribute('type') === 'file') {
        this.files = [];
      }
    }
    contains(node) {
      let cur = node;
      while (cur) {
        if (cur === this) return true;
        cur = cur.parentNode;
      }
      return false;
    }
    get id() { return this._attrs.get('id') || ''; }
    set id(v) { this._attrs.set('id', String(v)); }
    get className() { return this._attrs.get('class') || ''; }
    set className(v) {
      this._attrs.set('class', String(v));
      this.classList._syncFromAttr(v);
    }
    get src() { return this._attrs.get('src') || ''; }
    set src(v) { this._attrs.set('src', String(v)); }
    get href() { return this._attrs.get('href') || ''; }
    set href(v) { this._attrs.set('href', String(v)); }
    get childNodes() { return this._childNodes; }
    get children() { return this._childNodes.filter((c) => c.nodeType === 1); }
    get textContent() {
      return this._childNodes.map((c) => c.textContent).join('');
    }
    set textContent(v) {
      const str = String(v == null ? '' : v);
      this._innerHTML = '';
      this._childNodes = str ? [new FakeTextNode(str, this.ownerDocument)] : [];
      if (this._childNodes[0]) this._childNodes[0].parentNode = this;
    }
    get innerHTML() { return this._innerHTML; }
    set innerHTML(v) {
      this._innerHTML = String(v == null ? '' : v);
      this._childNodes = [];
    }
    setAttribute(k, v) {
      const key = String(k).toLowerCase();
      const val = String(v);
      this._attrs.set(key, val);
      if (key === 'class') this.classList._syncFromAttr(val);
    }
    getAttribute(k) {
      const key = String(k).toLowerCase();
      return this._attrs.has(key) ? this._attrs.get(key) : null;
    }
    hasAttribute(k) {
      return this._attrs.has(String(k).toLowerCase());
    }
    removeAttribute(k) {
      const key = String(k).toLowerCase();
      this._attrs.delete(key);
      if (key === 'class') this.classList._syncFromAttr('');
    }
    appendChild(child) {
      if (child.nodeType === 11) {
        for (const c of [...child._childNodes]) this.appendChild(c);
        child._childNodes = [];
        return child;
      }
      if (child.parentNode) {
        const idx = child.parentNode._childNodes.indexOf(child);
        if (idx !== -1) child.parentNode._childNodes.splice(idx, 1);
      }
      child.parentNode = this;
      this._childNodes.push(child);
      return child;
    }
    replaceChild(newChild, oldChild) {
      const idx = this._childNodes.indexOf(oldChild);
      if (idx === -1) return oldChild;
      oldChild.parentNode = null;
      if (newChild.nodeType === 11) {
        const incoming = [...newChild._childNodes];
        newChild._childNodes = [];
        for (const c of incoming) c.parentNode = this;
        this._childNodes.splice(idx, 1, ...incoming);
      } else {
        if (newChild.parentNode) {
          const pIdx = newChild.parentNode._childNodes.indexOf(newChild);
          if (pIdx !== -1) newChild.parentNode._childNodes.splice(pIdx, 1);
        }
        newChild.parentNode = this;
        this._childNodes.splice(idx, 1, newChild);
      }
      return oldChild;
    }
    prepend(child) {
      if (typeof child === 'string') return;
      if (child.parentNode) {
        const idx = child.parentNode._childNodes.indexOf(child);
        if (idx !== -1) child.parentNode._childNodes.splice(idx, 1);
      }
      child.parentNode = this;
      this._childNodes.unshift(child);
    }
    addEventListener(type, fn) { addListener(this._listeners, type, fn); }
    removeEventListener(type, fn) { removeListener(this._listeners, type, fn); }
    dispatchEvent(evt) {
      evt = evt || { type: 'event' };
      if (!evt.target) evt.target = this;
      if (!evt.currentTarget) evt.currentTarget = this;
      if (!evt.preventDefault) evt.preventDefault = () => {};
      emitListeners(this._listeners, evt.type, evt);
    }
    click() {
      this.dispatchEvent({ type: 'click', target: this, currentTarget: this, preventDefault() {} });
    }
    focus() { this.focused = true; }
    scrollIntoView() {}
    play() { return Promise.resolve(); }
    pause() {}
    getBoundingClientRect() {
      return { left: 0, top: 0, width: 120, height: 40, right: 120, bottom: 40 };
    }
    matches(selector) {
      return matchesSingleSelector(this, selector);
    }
    closest(selector) {
      let cur = this;
      while (cur) {
        if (matchesSelectorList(cur, selector)) return cur;
        cur = cur.parentNode;
      }
      return null;
    }
    querySelector(selector) {
      return this.querySelectorAll(selector)[0] || null;
    }
    querySelectorAll(selector) {
      const results = [];
      const walk = (node) => {
        for (const ch of node.children) {
          if (matchesSelectorList(ch, selector)) results.push(ch);
          walk(ch);
        }
      };
      walk(this);
      return results;
    }
  }

  function matchesSingleSelector(el, rawSel) {
    let sel = String(rawSel || '').trim();
    if (!sel) return false;
    // Handle descendant combinators like "#heroPortrait img"
    const parts = sel.split(/\s+/);
    if (parts.length > 1) {
      const last = parts[parts.length - 1];
      if (!matchesCompound(el, last)) return false;
      let cur = el.parentNode;
      let idx = parts.length - 2;
      while (cur && idx >= 0) {
        if (matchesCompound(cur, parts[idx])) idx--;
        cur = cur.parentNode;
      }
      return idx < 0;
    }
    return matchesCompound(el, sel);
  }

  function matchesCompound(el, compound) {
    let rest = compound;
    const tagMatch = rest.match(/^[a-zA-Z0-9_-]+/);
    if (tagMatch) {
      if (el.tagName !== tagMatch[0].toUpperCase()) return false;
      rest = rest.slice(tagMatch[0].length);
    }
    while (rest.length > 0) {
      if (rest[0] === '#') {
        const m = rest.match(/^#([a-zA-Z0-9_-]+)/);
        if (!m || el.id !== m[1]) return false;
        rest = rest.slice(m[0].length);
      } else if (rest[0] === '.') {
        const m = rest.match(/^\.([a-zA-Z0-9_-]+)/);
        if (!m || !el.classList.contains(m[1])) return false;
        rest = rest.slice(m[0].length);
      } else if (rest[0] === '[') {
        const m = rest.match(/^\[([a-zA-Z0-9_-]+)(?:([*^$]?=)"?([^"\]]*)"?)?\]/);
        if (!m) return false;
        const [, attr, op, val] = m;
        const actual = el.getAttribute(attr);
        if (!op) {
          if (actual === null) return false;
        } else if (op === '=') {
          if (actual !== val) return false;
        } else if (op === '^=') {
          if (!actual || !actual.startsWith(val)) return false;
        }
        rest = rest.slice(m[0].length);
      } else {
        return false;
      }
    }
    return true;
  }

  function matchesSelectorList(el, selector) {
    return String(selector || '')
      .split(',')
      .some((part) => matchesSingleSelector(el, part.trim()));
  }

  const documentElement = new FakeElement('html');
  documentElement.setAttribute('data-theme', 'dark');
  const head = new FakeElement('head');
  const body = new FakeElement('body');
  documentElement.appendChild(head);
  documentElement.appendChild(body);

  const document = {
    documentElement,
    head,
    body,
    activeElement: body,
    hidden: false,
    createElement(tag) {
      return new FakeElement(tag, document);
    },
    createTextNode(text) {
      return new FakeTextNode(text, document);
    },
    createDocumentFragment() {
      return new FakeFragment(document);
    },
    getElementById(id) {
      return documentElement.querySelector('#' + id);
    },
    querySelector(sel) {
      return documentElement.querySelector(sel);
    },
    querySelectorAll(sel) {
      return documentElement.querySelectorAll(sel);
    },
    addEventListener(type, fn) { addListener(docListeners, type, fn); },
    removeEventListener(type, fn) { removeListener(docListeners, type, fn); },
    dispatchEvent(evt) { emitListeners(docListeners, evt.type, evt); },
  };
  documentElement.ownerDocument = document;
  head.ownerDocument = document;
  body.ownerDocument = document;

  const makeStorage = (init) => {
    const store = new Map(Object.entries(init || {}).map(([k, v]) => [k, String(v)]));
    return {
      getItem(k) { return store.has(k) ? store.get(k) : null; },
      setItem(k, v) { store.set(k, String(v)); },
      removeItem(k) { store.delete(k); },
      clear() { store.clear(); },
    };
  };

  const localStorage = makeStorage(localStorageData);
  const sessionStorage = makeStorage(sessionStorageData);

  const locationObj = {
    protocol: parsedUrl.protocol,
    hostname: parsedUrl.hostname,
    host: parsedUrl.host,
    origin: parsedUrl.origin,
    pathname: parsedUrl.pathname,
    search: parsedUrl.search,
    hash: parsedUrl.hash,
    _href: parsedUrl.href,
    get href() { return this._href; },
    set href(v) { this._href = String(v); },
  };

  const history = {
    replaceState(_, __, nextUrl) {
      const resolved = new URL(nextUrl, locationObj.origin);
      locationObj.pathname = resolved.pathname;
      locationObj.search = resolved.search;
      locationObj.hash = resolved.hash;
      locationObj._href = resolved.href;
    },
    pushState(_, __, nextUrl) {
      const resolved = new URL(nextUrl, locationObj.origin);
      locationObj.pathname = resolved.pathname;
      locationObj.search = resolved.search;
      locationObj.hash = resolved.hash;
      locationObj._href = resolved.href;
    },
  };

  const timers = [];
  const intervals = [];

  const sandbox = {
    document,
    localStorage,
    sessionStorage,
    location: locationObj,
    history,
    URL,
    URLSearchParams,
    Event: class Event { constructor(type) { this.type = type; } },
    matchMedia: () => ({ matches: reducedMotion }),
    fetch: fetchImpl || (() => Promise.resolve({ ok: false, status: 503, json: async () => ({}) })),
    navigator: {
      clipboard: {
        writeText: async () => {},
      },
    },
    scrollTo: () => {},
    requestAnimationFrame: (fn) => setTimeout(fn, 0),
    cancelAnimationFrame: (id) => clearTimeout(id),
    setTimeout: (fn, ms) => {
      const id = setTimeout(fn, ms);
      timers.push(id);
      return id;
    },
    clearTimeout: (id) => clearTimeout(id),
    setInterval: (fn, ms) => {
      const id = setInterval(fn, ms);
      intervals.push(id);
      return id;
    },
    clearInterval: (id) => clearInterval(id),
    console,
    addEventListener(type, fn) { addListener(windowListeners, type, fn); },
    removeEventListener(type, fn) { removeListener(windowListeners, type, fn); },
    dispatchEvent(evt) { emitListeners(windowListeners, evt.type, evt); },
    scrollY: 0,
    innerWidth: 1280,
    innerHeight: 800,
    FileReader: class FakeFileReader {
      readAsDataURL(file) {
        this.result = file._dataUrl || 'data:image/png;base64,iVBORw0KGgo=';
        if (typeof this.onload === 'function') this.onload();
      }
    },
  };
  sandbox.window = sandbox;
  sandbox.globalThis = sandbox;

  const context = vm.createContext(sandbox);

  function addEl(tag, attrs = {}, parent = body) {
    const el = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs)) {
      if (k === 'textContent') el.textContent = v;
      else el.setAttribute(k, v);
    }
    parent.appendChild(el);
    return el;
  }

  function runScript(relPath) {
    const full = path.join(__dirname, '..', '..', relPath);
    const code = fs.readFileSync(full, 'utf8');
    vm.runInContext(code, context, { filename: full });
  }

  function emitDoc(type, evt = {}) {
    emitListeners(docListeners, type, evt);
  }

  function emitWin(type, evt = {}) {
    emitListeners(windowListeners, type, evt);
  }

  function cleanup() {
    for (const id of timers) clearTimeout(id);
    for (const id of intervals) clearInterval(id);
  }

  return {
    window: sandbox,
    document,
    head,
    body,
    localStorage,
    sessionStorage,
    location: locationObj,
    addEl,
    runScript,
    emitDoc,
    emitWin,
    cleanup,
  };
}

module.exports = { createDomSandbox };
