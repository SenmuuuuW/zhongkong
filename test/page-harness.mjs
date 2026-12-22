// 页面测试用的假测试台：不开浏览器，把 app/public 里的脚本按先后放进一个假页面里跑。
// 从 test/formations-page.test.mjs 的 createHarness 搬来，多认一个 addEventListener 的 once。
// 选择器只认标签、#编号、.类名、[属性]、逗号分开的几组、空格隔开的上下级；点不了的按钮 fire('click') 照样会触发，正好查页面自己拦没拦。
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const PUBLIC = fileURLToPath(new URL('../app/public', import.meta.url));
export const read = (name) => fs.readFileSync(path.join(PUBLIC, name), 'utf8');

export const okJson = (body) => ({ ok: true, status: 200, json: async () => body });
export const badJson = (status, error, more = {}) => ({ ok: false, status, json: async () => ({ error, ...more }) });
// 等页面把手上的请求都处理完
export const settle = async () => {
  for (let i = 0; i < 8; i++) await new Promise((r) => setImmediate(r));
};

function memoryStorage(init = {}) {
  const m = new Map(Object.entries(init));
  return {
    getItem: (k) => (m.has(k) ? m.get(k) : null),
    setItem: (k, v) => m.set(k, String(v)),
    removeItem: (k) => m.delete(k),
  };
}

export function createHarness({ files, fetchImpl }) {
  const camel = (s) => s.replace(/-([a-z])/g, (_, c) => c.toUpperCase());
  const ids = new Map();

  function matchPart(el, part) {
    const tagM = /^[a-z][a-z0-9]*/i.exec(part);
    if (tagM && el.tagName !== tagM[0].toUpperCase()) return false;
    const bare = part.replace(/\[[^\]]*\]/g, ''); // 属性值里的点和井号不是类名、编号
    for (const [, id] of bare.matchAll(/#([\w-]+)/g)) if (el.id !== id) return false;
    for (const [, cls] of bare.matchAll(/\.([\w-]+)/g)) if (!el.classList.contains(cls)) return false;
    for (const [, attr, val] of part.matchAll(/\[([\w-]+)(?:="([^"]*)")?\]/g)) {
      if (val !== undefined) {
        if (el.getAttribute(attr) !== val) return false;
      } else if (!el.hasAttr(attr)) return false;
    }
    return true;
  }

  function queryAll(roots, sel) {
    const out = [];
    const seen = new Set();
    const push = (el) => {
      if (!seen.has(el)) {
        seen.add(el);
        out.push(el);
      }
    };
    for (const group of String(sel || '').split(',').map((s) => s.trim()).filter(Boolean)) {
      const parts = group.split(/\s+/);
      let cur = roots;
      for (let i = 0; i < parts.length; i++) {
        const hit = cur.filter((el) => matchPart(el, parts[i]));
        if (i === parts.length - 1) hit.forEach(push);
        else cur = hit.flatMap((el) => el.all());
      }
    }
    return out;
  }

  class El {
    constructor(tag = 'div') {
      this.tagName = String(tag).toUpperCase();
      this.id = '';
      this.children = [];
      this.parentNode = null;
      this._root = false;
      this.attrs = {};
      this.dataset = {};
      this.listeners = {};
      this.style = {
        setProperty(k, v) {
          this[k] = String(v);
        },
      };
      this.className = '';
      this.textContent = '';
      this.hidden = false;
      this.disabled = false;
      this.open = false;
      this.value = '';
      this.checked = false;
      this.offsetTop = 0;
      this.offsetWidth = 800;
      this.offsetHeight = 600;
      this.scrollTop = 0;
      this.scrollLeft = 0;
      this.scrollHeight = 0;
    }
    get isConnected() {
      return !!this._root || !!this.parentNode?.isConnected;
    }
    get classList() {
      const names = () => this.className.split(/\s+/).filter(Boolean);
      const put = (list) => {
        this.className = [...new Set(list)].join(' ');
      };
      return {
        add: (...c) => put([...names(), ...c]),
        remove: (...c) => put(names().filter((x) => !c.includes(x))),
        toggle: (c, force) => {
          const on = force === undefined ? !names().includes(c) : !!force;
          put(on ? [...names(), c] : names().filter((x) => x !== c));
          return on;
        },
        contains: (c) => names().includes(c),
      };
    }
    setAttribute(k, v) {
      this.attrs[k] = String(v);
      if (k === 'class') this.className = String(v);
      if (k === 'id') {
        this.id = String(v);
        ids.set(this.id, this);
      }
      if (k.startsWith('data-')) this.dataset[camel(k.slice(5))] = String(v);
      if (k === 'hidden' || k === 'disabled') this[k] = true;
    }
    getAttribute(k) {
      if (k in this.attrs) return this.attrs[k];
      if (k === 'id' && this.id) return this.id;
      return null;
    }
    removeAttribute(k) {
      delete this.attrs[k];
      if (k.startsWith('data-')) delete this.dataset[camel(k.slice(5))];
      if (k === 'hidden' || k === 'disabled') this[k] = false;
    }
    hasAttr(k) {
      if (k === 'open') return 'open' in this.attrs || !!this.open;
      return k.startsWith('data-') ? camel(k.slice(5)) in this.dataset : k in this.attrs;
    }
    addEventListener(type, fn, opts) {
      const list = (this.listeners[type] ||= []);
      if (!opts?.once) return void list.push(fn);
      const run = (e) => {
        this.listeners[type] = this.listeners[type].filter((x) => x !== run);
        fn(e);
      };
      list.push(run);
    }
    fire(type, ev = {}) {
      let stopped = false;
      const event = {
        target: this,
        currentTarget: this,
        defaultPrevented: false,
        preventDefault() {
          this.defaultPrevented = true;
        },
        stopPropagation() {
          stopped = true;
        },
        ...ev,
      };
      let cur = this;
      while (cur) {
        event.currentTarget = cur;
        for (const fn of cur.listeners[type] || []) fn(event);
        if (stopped || ['close', 'cancel', 'focus', 'blur', 'scroll', 'pointerenter', 'pointerleave'].includes(type)) break;
        cur = cur.parentNode;
      }
      return event;
    }
    append(...kids) {
      for (const k of kids) {
        if (k instanceof El) {
          k.remove();
          k.parentNode = this;
        }
        this.children.push(k);
      }
    }
    prepend(...kids) {
      for (const k of [...kids].reverse()) {
        if (k instanceof El) {
          k.remove();
          k.parentNode = this;
        }
        this.children.unshift(k);
      }
    }
    replaceChildren(...kids) {
      for (const k of this.children) if (k instanceof El) k.parentNode = null;
      this.children = [];
      this.append(...kids);
    }
    remove() {
      if (this.parentNode) this.parentNode.children = this.parentNode.children.filter((c) => c !== this);
      this.parentNode = null;
    }
    all() {
      return this.children.flatMap((c) => (c instanceof El ? [c, ...c.all()] : []));
    }
    contains(node) {
      return node === this || this.all().includes(node);
    }
    closest(sel) {
      const parts = String(sel || '').split(',').map((s) => s.trim()).filter(Boolean);
      let cur = this;
      while (cur) {
        if (parts.some((p) => matchPart(cur, p))) return cur;
        cur = cur.parentNode;
      }
      return null;
    }
    querySelectorAll(sel) {
      return queryAll(this.all(), sel);
    }
    querySelector(sel) {
      return this.querySelectorAll(sel)[0] || null;
    }
    showModal() {
      this.open = true;
    }
    close() {
      this.open = false;
      this.fire('close');
    }
    scrollIntoView() {}
    focus() {
      if (doc.activeElement === this) return;
      const prev = doc.activeElement;
      doc.activeElement = this;
      if (prev) prev.fire('blur');
      this.fire('focus');
    }
    blur() {
      if (doc.activeElement !== this) return;
      doc.activeElement = null;
      this.fire('blur');
    }
    select() {}
    getBoundingClientRect() {
      return { width: 800, height: 600, left: 0, top: 0, right: 800, bottom: 600 };
    }
  }

  const DIALOG_IDS = new Set(['newProjectDlg', 'meetDlg', 'planDlg', 'confirmDlg', 'roleDlg', 'settingsDlg', 'diffDlg', 'formationDlg']);
  const ensureId = (id) => {
    if (!ids.has(id)) {
      const el = new El(DIALOG_IDS.has(id) ? 'dialog' : 'div');
      el.id = id;
      el.attrs.id = id;
      el._root = true;
      if (id === 'newProjectForm') {
        el.elements = { folder: new El('input'), name: new El('input'), idea: new El('textarea') };
        el.reset = () => {};
      }
      ids.set(id, el);
    }
    return ids.get(id);
  };
  // 页面骨架里本来就有的弹窗：app.js 载入时给它们接上「取消」
  for (const id of DIALOG_IDS) ensureId(id);

  const body = new El('body');
  body._root = true;
  const allDocNodes = () => {
    const seen = new Set();
    const out = [];
    const walk = (el) => {
      if (!el || seen.has(el)) return;
      seen.add(el);
      out.push(el);
      for (const c of el.children) if (c instanceof El) walk(c);
    };
    walk(body);
    for (const el of ids.values()) walk(el);
    return out;
  };

  const doc = {
    body,
    documentElement: new El('html'),
    activeElement: null,
    hidden: false,
    getElementById: (id) => ensureId(id),
    createElement: (tag) => new El(tag),
    createElementNS: (_ns, tag) => new El(tag),
    createTextNode: (text) => ({ nodeType: 3, textContent: String(text) }),
    querySelector: (sel) => (sel.includes('zk-token') ? { content: 'tok' } : queryAll(allDocNodes(), sel)[0] || null),
    querySelectorAll: (sel) => queryAll(allDocNodes(), sel),
    addEventListener() {},
  };

  const ctx = vm.createContext({
    document: doc,
    Node: El,
    CSS: { escape: (x) => String(x) },
    navigator: { userAgent: '' },
    localStorage: memoryStorage(),
    sessionStorage: memoryStorage(),
    location: { hash: '', pathname: '/', search: '' },
    innerWidth: 1280,
    innerHeight: 800,
    fetch: fetchImpl,
    URLSearchParams,
    ResizeObserver: class ResizeObserver { observe() {} },
    MutationObserver: class MutationObserver { observe() {} },
    setTimeout: () => 0,
    clearTimeout() {},
    setInterval: () => 0,
    clearInterval() {},
    requestAnimationFrame: (fn) => (fn(), 0),
    cancelAnimationFrame() {},
    matchMedia: () => ({ matches: true }),
    console,
  });
  vm.runInContext('globalThis.window = globalThis; window.addEventListener = () => {}; window.history = { replaceState() {} };', ctx);
  for (const file of files) vm.runInContext(read(file), ctx, { filename: file });

  const textOf = (el) => {
    if (!el) return '';
    if (el.nodeType === 3) return el.textContent;
    return [el.textContent, ...(el.children || []).map(textOf)].filter(Boolean).join(' ');
  };
  return { doc, $: ensureId, textOf, run: (code) => vm.runInContext(code, ctx) };
}
