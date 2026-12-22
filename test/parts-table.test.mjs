// 任务图「分工表」视图（app/public/parts-table.js）的纯函数和页面交互测试。
// 假页面测试台照 test/nav-layout.test.mjs 的 createHarness 搭，补了事件冒泡方便测键盘方向键。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const REPO = fileURLToPath(new URL('..', import.meta.url));
const PUBLIC = path.join(REPO, 'app/public');

function memoryStorage(init = {}) {
  const m = new Map(Object.entries(init));
  return {
    getItem: (k) => (m.has(k) ? m.get(k) : null),
    setItem: (k, v) => m.set(k, String(v)),
    removeItem: (k) => m.delete(k),
    has: (k) => m.has(k),
  };
}

function createHarness({
  files = ['app.js', 'monitor.js', 'member.js', 'now.js', 'parts-table.js', 'flow.js'],
  fetchImpl,
  local = {},
  session = {},
} = {}) {
  const camel = (s) => s.replace(/-([a-z])/g, (_, c) => c.toUpperCase());
  const ids = new Map();

  function matchPart(el, part) {
    const tagM = /^[a-z][a-z0-9]*/i.exec(part);
    if (tagM && el.tagName !== tagM[0].toUpperCase()) return false;
    for (const [, id] of part.matchAll(/#([\w-]+)/g)) if (el.id !== id) return false;
    for (const [, cls] of part.matchAll(/\.([\w-]+)/g)) if (!el.classList.contains(cls)) return false;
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
      if (parts.length === 1) {
        for (const el of roots) if (matchPart(el, parts[0])) push(el);
      } else {
        let cur = roots;
        for (let i = 0; i < parts.length; i++) {
          const hit = cur.filter((el) => matchPart(el, parts[i]));
          if (i === parts.length - 1) hit.forEach(push);
          else cur = hit.flatMap((el) => el.all());
        }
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
      this.scrolled = false;
      this.selectionStart = 0;
      this.selectionEnd = 0;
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
    addEventListener(type, fn) {
      (this.listeners[type] ||= []).push(fn);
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
        if (stopped || type === 'close' || type === 'cancel' || type === 'focus' || type === 'blur' || type === 'scroll' || type === 'pointerenter' || type === 'pointerleave') break;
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
    after(...kids) {
      if (!this.parentNode) return;
      const i = this.parentNode.children.indexOf(this);
      for (const k of kids) {
        if (k instanceof El) {
          k.remove();
          k.parentNode = this.parentNode;
        }
        this.parentNode.children.splice(i + 1, 0, k);
      }
    }
    insertBefore(node, ref) {
      if (node instanceof El) {
        node.remove();
        node.parentNode = this;
      }
      const i = ref ? this.children.indexOf(ref) : -1;
      if (i < 0) this.children.push(node);
      else this.children.splice(i, 0, node);
      return node;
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
    scrollIntoView() {
      this.scrolled = true;
    }
    focus(opts) {
      this._focusOpts = opts;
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
    matches(sel) {
      if (sel === ':focus-visible') return doc.focusVisible !== false && doc.activeElement === this;
      if (String(sel).includes(':')) return false;
      return String(sel).split(',').some((part) => matchPart(this, part.trim()));
    }
    select() {}
    setSelectionRange(start, end) {
      this.selectionStart = start;
      this.selectionEnd = end;
    }
    getBoundingClientRect() {
      return { width: 800, height: 600, left: 0, top: 0, right: 800, bottom: 600 };
    }
  }

  const DIALOG_IDS = new Set(['newProjectDlg', 'meetDlg', 'planDlg', 'confirmDlg', 'roleDlg', 'settingsDlg', 'diffDlg']);
  const ensureId = (id, tag) => {
    if (!ids.has(id)) {
      const el = new El(tag || (DIALOG_IDS.has(id) ? 'dialog' : 'div'));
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

  const canvas = ensureId('flowCanvas');
  canvas.setAttribute('aria-label', '任务图。拖空白处移动，按住 Command 滚动缩放，把任务拖到另一行就换人。已完成的可以展开到图上，按完成日期一天一块排在正在做的左边，最近做完的挨着正在做；已完成的不能拖去换人。在卡片上按回车或空格看详情，有分工时从第一人开始，按 Tab 依次查看。');
  const world = ensureId('flowWorld');
  world.append(ensureId('flowEdges'), ensureId('flowNodes'));
  canvas.append(ensureId('flowLanes'), world);
  ensureId('view-flow').append(ensureId('flowBar'), canvas, ensureId('flowPanel'), ensureId('flowEmpty'));

  const body = new El('body');
  body._root = true;
  const docEl = new El('html');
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
    documentElement: docEl,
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

  const localStore = memoryStorage(local);
  const sessionStore = memoryStorage(session);
  const defaultFetch = async () => ({ ok: true, status: 200, json: async () => ({ items: [], events: [], skills: [], uses: [], checks: [], context: [], tasks: {} }) });

  const ctx = vm.createContext({
    document: doc,
    Node: El,
    CSS: { escape: (x) => String(x) },
    navigator: { userAgent: '' },
    localStorage: localStore,
    sessionStorage: sessionStore,
    location: { hash: '', pathname: '/', search: '' },
    innerWidth: 1280,
    innerHeight: 800,
    fetch: fetchImpl || defaultFetch,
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
  for (const file of files) {
    vm.runInContext(fs.readFileSync(path.join(PUBLIC, file), 'utf8'), ctx, { filename: file });
  }

  const textOf = (el) => {
    if (!el) return '';
    if (el.nodeType === 3) return el.textContent;
    return [el.textContent, ...(el.children || []).map(textOf)].filter(Boolean).join(' ');
  };

  return {
    ctx,
    doc,
    localStore,
    sessionStore,
    $: ensureId,
    textOf,
    run: (code) => vm.runInContext(code, ctx),
    json: (code) => JSON.parse(vm.runInContext(`JSON.stringify(${code})`, ctx)),
  };
}

const ROLES = [
  { id: 'pm', name: '项目经理', engine: 'claude', mode: 'self', main: true },
  { id: 'backend', name: '后端大师', engine: 'codex', mode: 'write', model: 'gpt-6.3-astra' },
  { id: 'frontend', name: '前端大师', engine: 'claude', mode: 'write' },
  { id: 'temp', name: '小时工', engine: 'claude', mode: 'self' },
  { id: 'reviewer', name: '审查官', engine: 'claude', mode: 'review' },
  { id: 'partner', name: '后端搭档', engine: 'gemini', mode: 'write' },
];
const WHO_NAME = { main: '项目经理', backend: '后端大师', frontend: '前端大师', reviewer: '审查官', partner: '后端搭档', temp: '小时工', user: '你', ghost: '已删职位' };
const localIso = (day, hour = 12, min = 0) => new Date(2026, 11, day, hour, min).toISOString();
const NOW_MS = new Date(2026, 11, 21, 15, 0).getTime();

const seg = (key, who, part, extra = {}) => ({
  key,
  who,
  name: WHO_NAME[who] || who,
  engine: who === 'main' || who === 'frontend' || who === 'reviewer' || who === 'temp' ? 'claude' : who === 'partner' ? 'gemini' : 'codex',
  model: who === 'main' ? null : 'gpt-6.3-astra',
  part,
  mode: ['check', 'merge', 'discard', 'direct', 'accept'].includes(part) ? null : part === 'review' ? 'review' : 'write',
  round: 1,
  jobId: ['check', 'merge', 'discard', 'direct', 'accept'].includes(part) ? null : key,
  coveringFor: null,
  coveringName: null,
  status: 'done',
  started: new Date(2026, 11, 21, 10, 0).getTime(),
  ended: new Date(2026, 11, 21, 10, 5).getTime(),
  ms: 300000,
  changes: 0,
  mustFix: null,
  suggestions: 0,
  outcome: null,
  needsHuman: false,
  summary: '',
  tokens: null,
  ...extra,
});
const person = (who, extra = {}) => ({
  who,
  name: WHO_NAME[who] || who,
  engine: who === 'main' ? 'claude' : 'codex',
  parts: ['write'],
  ms: 0,
  approxMs: 0,
  tokens: null,
  jobs: 0,
  ...extra,
});
const task = (n, status = 'todo', extra = {}) => ({
  id: 't' + n,
  title: '任务' + n,
  status,
  who: 'backend',
  after: [],
  updated: localIso(21, 12, n % 60),
  ...extra,
});
const okJson = (body) => ({ ok: true, status: 200, json: async () => body });

function tableHarness({ partsData = { updated: localIso(21, 14), tasks: {} }, detailData = () => null, local = { 'zk.flowGroup': 'table' } } = {}) {
  const asked = [];
  const state = { partsData, hold: null };
  const h = createHarness({
    local,
    fetchImpl: async (url) => {
      const u = decodeURIComponent(String(url));
      const one = /\/parts\/([^/]+)$/.exec(u);
      if (one) {
        asked.push(u);
        const body = detailData(one[1]);
        return body ? okJson(body) : { ok: false, status: 404, json: async () => ({ error: '没有' }) };
      }
      if (u.endsWith('/parts')) {
        asked.push(u);
        if (state.hold) return state.hold;
        return state.partsData ? okJson(state.partsData) : { ok: false, status: 500, json: async () => ({ error: '坏了' }) };
      }
      return okJson({ events: [], context: [], tasks: [] });
    },
  });
  h.run(`
    globalThis.clock = ${NOW_MS};
    Date.now = () => clock;
    S.roles = ${JSON.stringify(ROLES)};
    S.projects = [{ name: '甲', state: 'idle', dir: '/tmp/a' }];
    current = '甲';
    page = 'project';
    MON.project = '甲';
    MON.fetched = clock;
    MON.events = [];
    T = { project: '甲', type: 'code', tasks: [] };
  `);
  return Object.assign(h, { asked, state });
}

test('纯函数：行的顺序和分组（正在做/待验收/已卡住 → 还没开始 → 已完成按天），未动过的待开始默认收起，已完成默认只展开最近一天', () => {
  const { json } = createHarness();
  const tasks = [
    task(1, 'doing'),
    task(2, 'review'),
    task(3, 'blocked'),
    task(4, 'todo', { after: ['t5'] }), // 没人动过，收进「还没开始的」
    task(5, 'todo'), // 有人动过，直接显示在待开始里
    task(6, 'todo'), // 没人动过
    task(7, 'done', { statusSince: localIso(21, 9, 0) }),
    task(8, 'done', { statusSince: localIso(21, 14, 0) }),
    task(9, 'done', { statusSince: localIso(20, 18, 0) }),
    task(10, 'done', { statusSince: localIso(19, 10, 0) }),
    task(11, 'done', { statusSince: undefined, updated: undefined }), // 时间未知
  ];
  const partsByTask = {
    t1: { parts: [seg('j1', 'backend', 'write', { status: 'running', ended: null })], people: [person('backend', { ms: 60000, jobs: 1 })] },
    t5: { parts: [seg('j5', 'reviewer', 'review')], people: [person('reviewer', { ms: 60000, jobs: 1 })] },
    t10: { parts: [seg('j10', 'partner', 'write')], people: [person('partner', { ms: 60000, jobs: 1 })] },
  };
  const m = json(`zkPartsTable.buildPartsTable({
    tasks: ${JSON.stringify(tasks)},
    partsByTask: ${JSON.stringify(partsByTask)},
    roles: ${JSON.stringify(ROLES)},
    now: ${NOW_MS},
  })`);
  assert.deepEqual(
    m.groups.map((g) => [g.key, g.label, g.total, g.shown, g.open]),
    [
      ['active', '', 3, 3, true],
      ['todo', '', 1, 1, true],
      ['todo:empty', '还没开始的', 2, 0, false],
      ['day:2026-12-21', '今天', 2, 2, true],
      ['day:2026-12-20', '昨天', 1, 0, false],
      ['day:2026-12-19', '12 月 19 日', 1, 0, false],
      ['day:', '时间未知', 1, 0, false],
    ],
  );
  // 进行中段排序沿用 taskOrder（已卡住 → 待验收 → 进行中），今天按完成时间倒序（t8 → t7）
  assert.deepEqual(m.rows.map((r) => r.id), ['t3', 't2', 't1', 't5', 't8', 't7']);
  // partner 只在收起的 12 月 19 日出现，所以默认不出这一列
  assert.deepEqual(m.columns.map((c) => c.who), ['backend', 'reviewer']);

  // 展开 12 月 19 日和「还没开始的」后，t4/t6 和 partner 列出现
  const m2 = json(`zkPartsTable.buildPartsTable({
    tasks: ${JSON.stringify(tasks)},
    partsByTask: ${JSON.stringify(partsByTask)},
    roles: ${JSON.stringify(ROLES)},
    openGroups: new Map([['todo:empty', true], ['day:2026-12-19', true]]),
    now: ${NOW_MS},
  })`);
  assert.deepEqual(m2.rows.map((r) => r.id), ['t3', 't2', 't1', 't5', 't6', 't4', 't8', 't7', 't10']);
  assert.deepEqual(m2.columns.map((c) => c.who), ['backend', 'reviewer', 'partner']);
});

test('纯函数：列顺序（项目经理第一、职位表顺序、已删职位、你、小时工最后）、空列不出现、只看某人、再看 20 件、合计', () => {
  const { json } = createHarness();
  const tasks = [
    task(1, 'doing'),
    task(2, 'doing'),
    ...Array.from({ length: 45 }, (_, i) => task(10 + i, 'done', { statusSince: localIso(21, 8 + Math.floor(i / 60), i % 60) })),
  ];
  const partsByTask = {
    t1: {
      parts: [
        seg('c1', 'temp', 'cover', { coveringFor: 'backend', coveringName: '后端大师', ms: 60000 }),
        seg('u1', 'user', 'accept', { engine: null, model: null, ms: 0, summary: '已完成' }),
        seg('g1', 'ghost', 'write', { ms: 120000 }),
        seg('m1', 'main', 'direct', { ms: 180000, approx: true }),
        seg('r1', 'reviewer', 'review', { ms: 60000 }),
        seg('b1', 'backend', 'write', { ms: 240000, tokens: 21000 }),
      ],
      people: [
        person('main', { parts: ['direct'], ms: 0, approxMs: 180000, tokens: 12000, jobs: 0 }),
        person('backend', { parts: ['write'], ms: 240000, approxMs: 0, tokens: 21000, jobs: 1 }),
        person('reviewer', { parts: ['review'], ms: 60000, approxMs: 0, tokens: null, jobs: 1 }),
        person('ghost', { parts: ['write'], ms: 120000, approxMs: 0, tokens: null, jobs: 1 }),
        person('user', { parts: ['accept'], ms: 0, approxMs: 0, tokens: null, jobs: 0 }),
        person('temp', { parts: ['cover'], ms: 60000, approxMs: 0, tokens: 5000, jobs: 1 }),
      ],
    },
    t2: {
      parts: [seg('f1', 'frontend', 'write')],
      people: [person('frontend', { ms: 60000, tokens: 8000, jobs: 1 })],
    },
  };
  const m = json(`zkPartsTable.buildPartsTable({
    tasks: ${JSON.stringify(tasks)},
    partsByTask: ${JSON.stringify(partsByTask)},
    roles: ${JSON.stringify(ROLES)},
    now: ${NOW_MS},
  })`);
  // 尽管 ROLES 里 temp 在 reviewer 前面，列顺序仍严格让 main 第一、temp 最后；partner 没干活不出列
  assert.deepEqual(m.columns.map((c) => c.who), ['main', 'backend', 'frontend', 'reviewer', 'ghost', 'user', 'temp']);
  // 合计从 people 直接累加，和「花了多少」口径一致
  assert.deepEqual(
    { people: m.rows[0].total.people, ms: m.rows[0].total.ms, approxMs: m.rows[0].total.approxMs, tokens: m.rows[0].total.tokens, jobs: m.rows[0].total.jobs },
    { people: 6, ms: 480000, approxMs: 180000, tokens: 38000, jobs: 4 },
  );
  // 今天 45 件：默认先列 20 件，剩 25 件
  const today = m.groups.find((g) => g.key === 'day:2026-12-21');
  assert.deepEqual([today.total, today.shown, today.remaining], [45, 20, 25]);
  // 再看 20 件 → 40 件，剩 5 件
  const m40 = json(`zkPartsTable.buildPartsTable({
    tasks: ${JSON.stringify(tasks)},
    partsByTask: ${JSON.stringify(partsByTask)},
    roles: ${JSON.stringify(ROLES)},
    dayLimits: new Map([['2026-12-21', 40]]),
    now: ${NOW_MS},
  })`);
  const today40 = m40.groups.find((g) => g.key === 'day:2026-12-21');
  assert.deepEqual([today40.total, today40.shown, today40.remaining], [45, 40, 5]);
  // 正好 20 件和 21 件边界
  const m20 = json(`zkPartsTable.buildPartsTable({ tasks: ${JSON.stringify(tasks.slice(2, 22))}, partsByTask: {}, roles: ${JSON.stringify(ROLES)}, now: ${NOW_MS} })`);
  assert.deepEqual([m20.groups[0].total, m20.groups[0].shown, m20.groups[0].remaining], [20, 20, 0]);
  const m21 = json(`zkPartsTable.buildPartsTable({ tasks: ${JSON.stringify(tasks.slice(2, 23))}, partsByTask: {}, roles: ${JSON.stringify(ROLES)}, now: ${NOW_MS} })`);
  assert.deepEqual([m21.groups[0].total, m21.groups[0].shown, m21.groups[0].remaining], [21, 20, 1]);
  // 只看 frontend → 只留 t2，只出现 frontend 列
  const mf = json(`zkPartsTable.buildPartsTable({
    tasks: ${JSON.stringify(tasks)},
    partsByTask: ${JSON.stringify(partsByTask)},
    roles: ${JSON.stringify(ROLES)},
    onlyWho: 'frontend',
    now: ${NOW_MS},
  })`);
  assert.deepEqual(mf.rows.map((r) => r.id), ['t2']);
  assert.deepEqual(mf.columns.map((c) => [c.who, c.filtered]), [['frontend', true]]);
  assert.equal(mf.onlyWhoName, '前端大师');
});

test('纯函数：账本推算/共用标签、接替说法不含工具名、一格最多 3 行多了「还有 N 段」', () => {
  const { json } = createHarness();
  const covLines = json(`zkPartsTable.cellLines({
    who: 'temp',
    parts: [${JSON.stringify(seg('c1', 'temp', 'cover', { coveringFor: 'backend', coveringName: '后端大师', shared: ['t142', 't143'], inferred: true }))}],
    ms: 60000, approxMs: 0, tokens: 12000, covering: '后端大师', shared: ['t142', 't143'], inferred: true,
  })`);
  assert.equal(covLines.length, 3);
  assert.equal(covLines[0].label, '小时工 接替后端大师');
  assert.equal(covLines[1].text, '写代码 · 1 分 0 秒 · 1.2 万');
  assert.equal(covLines[2].text, '和 t142、t143 一起 · 按账本归入');
  assert.doesNotMatch(JSON.stringify(covLines), /Claude Code|Codex|Antigravity/);

  // 2 段接替（1 段运行中 + 1 段已完成）：工作内容不丢失，同一职位不重复写接替名
  const twoCoverSame = json(`zkPartsTable.cellLines({
    who: 'temp',
    parts: [
      ${JSON.stringify(seg('c2', 'temp', 'cover', { mode: 'review', status: 'running', ended: null, coveringFor: 'backend', coveringName: '后端大师' }))},
      ${JSON.stringify(seg('c1', 'temp', 'cover', { mode: 'write', coveringFor: 'backend', coveringName: '后端大师' }))},
    ],
    ms: 60000, approxMs: 0, tokens: 0, covering: '后端大师', shared: [], inferred: false,
  })`);
  assert.equal(twoCoverSame[0].label, '小时工 接替后端大师 · 审查');
  assert.equal(twoCoverSame[1].label, '写代码');
  const twoCoverDiff = json(`zkPartsTable.cellLines({
    who: 'temp',
    parts: [
      ${JSON.stringify(seg('c2', 'temp', 'cover', { mode: 'review', status: 'running', ended: null, coveringFor: 'backend', coveringName: '后端大师' }))},
      ${JSON.stringify(seg('c1', 'temp', 'cover', { mode: 'write', coveringFor: 'frontend', coveringName: '前端大师' }))},
    ],
    ms: 60000, approxMs: 0, tokens: 0, covering: '后端大师、前端大师', shared: [], inferred: false,
  })`);
  assert.equal(twoCoverDiff[0].label, '小时工 接替后端大师 · 审查');
  assert.equal(twoCoverDiff[1].label, '小时工 接替前端大师 · 写代码');

  const manyLive = json(`zkPartsTable.cellLines({
    who: 'backend',
    parts: [
      ${JSON.stringify(seg('w1', 'backend', 'write', { status: 'running', ended: null }))},
      ${JSON.stringify(seg('w2', 'backend', 'rework', { status: 'running', ended: null }))},
      ${JSON.stringify(seg('w3', 'backend', 'rework', { status: 'running', ended: null }))},
      ${JSON.stringify(seg('w4', 'backend', 'rework', { status: 'running', ended: null }))},
    ],
    ms: 0, approxMs: 0, tokens: 0, covering: '', shared: [], inferred: false,
  })`);
  assert.equal(manyLive.length, 3);
  assert.deepEqual(manyLive[2], { kind: 'more', count: 2, text: '还有 2 段' });

  const sum = json(`zkPartsTable.cellSummary({
    who: 'backend',
    parts: [
      ${JSON.stringify(seg('w1', 'backend', 'write'))},
      ${JSON.stringify(seg('w2', 'backend', 'rework', { round: 1 }))},
      ${JSON.stringify(seg('w3', 'backend', 'rework', { round: 2 }))},
    ],
    ms: 0, approxMs: 0, tokens: 0, covering: '', shared: [], inferred: false,
  })`);
  assert.match(sum.text, /^写代码、返工 2 次，已完成$/);
});

test('工具栏切换与持久化：分工表隐藏画布/缩放/小横条/动态栏，切回按进度和按人一切照旧', async () => {
  const { run, $, textOf, localStore } = tableHarness({
    local: {},
    partsData: {
      updated: localIso(21, 14),
      tasks: {
        t1: { parts: [seg('j1', 'backend', 'write', { tokens: 21000 })], people: [person('backend', { ms: 300000, tokens: 21000, jobs: 1 })] },
      },
    },
  });
  await run(`T.tasks = [${JSON.stringify(task(1, 'doing'))}, ${JSON.stringify(task(2, 'done', { statusSince: localIso(21, 11) }))}]; showView('flow'); views.flow.update();`);
  assert.deepEqual($('flowBar').querySelectorAll('[data-group]').map((b) => textOf(b)), ['按进度', '按人', '分工表']);
  assert.equal($('flowCanvas').hidden, false);

  // 切到分工表
  $('flowBar').querySelector('[data-group="table"]').fire('click');
  assert.equal(localStore.getItem('zk.flowGroup'), 'table');
  assert.equal($('view-flow').classList.contains('is-table'), true);
  assert.equal($('flowCanvas').hidden, true);
  assert.equal($('flowCanvas').querySelector('.flow-zoom').hidden, true);
  assert.equal($('flowCanvas').querySelector('.flow-donebar').hidden, true);
  assert.equal($('flowEmpty').hidden, true);
  assert.equal($('view-flow').querySelector('.flow-ticker').hidden, true);
  assert.equal($('flowTable').hidden, false);
  assert.ok($('flowTable').querySelector('table.pt-table'));

  // 刷新后回来还是分工表
  const again = tableHarness({ local: { 'zk.flowGroup': localStore.getItem('zk.flowGroup') } });
  await again.run(`T.tasks = [${JSON.stringify(task(1, 'doing'))}]; showView('flow'); views.flow.update();`);
  assert.equal(again.$('flowBar').querySelector('[data-group="table"]').getAttribute('aria-pressed'), 'true');
  assert.equal(again.$('flowTable').hidden, false);
  assert.equal(again.$('flowCanvas').hidden, true);

  // 切回按进度和按人
  $('flowBar').querySelector('[data-group="progress"]').fire('click');
  assert.equal($('flowCanvas').hidden, false);
  assert.equal($('flowTable').hidden, true);
  assert.equal($('flowNodes').children.length, 1);
  $('flowBar').querySelector('[data-group="person"]').fire('click');
  assert.equal($('flowLanes').children.length, 1);
});

test('表格交互：点表头筛选与取消、点格子定位到面板那个人、悬停浮层小卡、再看 20 件、键盘方向键与无障碍语义', async () => {
  const partsData = {
    updated: localIso(21, 14),
    tasks: {
      t1: {
        parts: [
          seg('w1', 'backend', 'write', { started: new Date(2026, 11, 21, 10, 0).getTime(), ended: new Date(2026, 11, 21, 10, 5).getTime(), changes: 3, tokens: 21000 }),
          seg('r1', 'reviewer', 'review', { started: new Date(2026, 11, 21, 10, 6).getTime(), ended: new Date(2026, 11, 21, 10, 8).getTime(), ms: 120000, mustFix: 0, suggestions: 2 }),
        ],
        people: [
          person('backend', { ms: 300000, tokens: 21000, jobs: 1 }),
          person('reviewer', { parts: ['review'], ms: 120000, jobs: 1 }),
        ],
      },
      t2: {
        parts: [seg('r2', 'reviewer', 'review', { status: 'running', started: NOW_MS - 125000, ended: null, ms: 125000 })],
        people: [person('reviewer', { parts: ['review'], ms: 125000, jobs: 1 })],
      },
    },
  };
  const h = tableHarness({ partsData, detailData: (id) => ({ taskId: id, ...partsData.tasks[id], detail: {}, main: null }) });
  const { run, $, doc, textOf } = h;
  const manyDone = Array.from({ length: 25 }, (_, i) => task(10 + i, 'done', { statusSince: localIso(21, 9, i) }));
  await run(`T.tasks = [${JSON.stringify(task(1, 'doing'))}, ${JSON.stringify(task(2, 'review'))}, ...${JSON.stringify(manyDone)}]; showView('flow'); views.flow.update();`);

  const table = $('flowTable').querySelector('table.pt-table');
  assert.ok(table && table.querySelector('thead') && table.querySelector('tbody'));
  assert.equal(table.querySelector('th.pt-col-task').getAttribute('scope'), 'col');
  assert.equal(table.querySelector('tr.pt-tr th.pt-col-task').getAttribute('scope'), 'row');
  assert.ok(table.querySelector('td.pt-group-cell'));
  assert.equal(table.querySelector('th.pt-group-cell'), null);
  assert.equal(table.querySelectorAll('[tabindex="0"]').length, 1);
  assert.equal(table.querySelector('[tabindex="0"]').dataset.ptKey, 'col:backend');

  // 格子 aria-label 和空单元格留空
  const t1BackendCell = table.querySelector('[data-pt-key="cell:t1:backend"]');
  assert.match(t1BackendCell.getAttribute('aria-label'), /^t1，后端大师，写代码，已完成，5 分 0 秒 · 2\.1 万$/);
  const t2BackendTd = table.querySelector('tr.pt-tr[data-task="t2"]').querySelectorAll('td.pt-td')[0];
  assert.equal(t2BackendTd.children.length, 0, '没干过的格子完全留空');

  // 正在做的格子带 .spin 和 data-clock
  const t2RevCell = table.querySelector('[data-pt-key="cell:t2:reviewer"]');
  assert.ok(t2RevCell.classList.contains('is-live'));
  assert.ok(t2RevCell.querySelector('.spin') && t2RevCell.querySelector('[data-clock]'));

  // 悬停浮层小卡：显示每段的起止时间、多久、结果，离开/滚动/Esc 关闭
  t1BackendCell.fire('pointerenter');
  const tip = doc.body.querySelector('.pt-tip');
  assert.ok(tip && !tip.hidden);
  assert.match(textOf(tip), /后端大师.*t1.*写代码.*10:00–10:05.*5 分 0 秒.*改了 3 个文件/);
  t1BackendCell.fire('pointerleave');
  assert.equal(tip.hidden, true);
  t1BackendCell.fire('pointerenter');
  assert.equal(tip.hidden, false);
  $('flowTable').querySelector('.pt-scroll').fire('scroll');
  assert.equal(tip.hidden, true);
  t1BackendCell.fire('pointerenter');
  t1BackendCell.fire('keydown', { key: 'Escape' });
  assert.equal(tip.hidden, true);

  // 方向键导航：t2 是待验收在第一行，t1 是进行中在第二行。t1 标题 → ArrowRight 到后端大师 → ArrowRight 到审查官 → ArrowUp 到 t2 审查官
  const t1Title = table.querySelector('[data-pt-key="task:t1"]');
  t1Title.focus();
  t1Title.fire('keydown', { key: 'ArrowRight' });
  assert.equal(doc.activeElement, t1BackendCell);
  t1BackendCell.fire('keydown', { key: 'ArrowRight' });
  assert.equal(doc.activeElement, table.querySelector('[data-pt-key="cell:t1:reviewer"]'));
  doc.activeElement.fire('keydown', { key: 'ArrowUp' });
  assert.equal(doc.activeElement, t2RevCell);
  assert.equal(t1Title.getAttribute('tabindex'), '-1');
  assert.equal(t1BackendCell.getAttribute('tabindex'), '-1');
  assert.equal(t2RevCell.getAttribute('tabindex'), '0');
  assert.equal(table.querySelectorAll('[tabindex="0"]').length, 1);

  // 点表头只看后端大师：重画后从 $('flowTable') 重新取当前表格
  table.querySelector('[data-pt-key="col:backend"]').fire('click');
  const filtered = $('flowTable').querySelector('table.pt-table');
  assert.equal(filtered.querySelectorAll('tr.pt-tr').length, 1);
  assert.equal(filtered.querySelector('th.pt-col-who[data-who="backend"]').classList.contains('is-filter'), true);
  assert.equal(filtered.querySelector('[data-pt-key="col:backend"]').getAttribute('aria-pressed'), 'true');
  const chip = $('flowBar').querySelector('.pt-filter');
  assert.ok(chip);
  assert.match(textOf(chip), /只看 后端大师/);
  chip.fire('click');
  assert.equal($('flowBar').querySelector('.pt-filter'), null);
  assert.equal($('flowTable').querySelectorAll('tr.pt-tr').length, 22); // t1, t2 + 今天前 20 件

  // 点「再看剩下 5 件」展开全部 25 件
  const moreBtn = $('flowTable').querySelector('[data-pt-key="more:2026-12-21"]');
  assert.match(textOf(moreBtn), /再看剩下 5 件/);
  moreBtn.fire('click');
  assert.equal($('flowTable').querySelectorAll('tr.pt-tr').length, 27);
  assert.equal($('flowTable').querySelector('[data-pt-key="more:2026-12-21"]'), null);

  // 点格子打开任务面板并标出那个人；点标题打开面板不标出具体人
  $('flowTable').querySelector('[data-pt-key="cell:t1:reviewer"]').fire('click');
  assert.equal($('flowPanel').hidden, false);
  assert.equal($('flowPanel').dataset.id, 't1');
  assert.equal($('flowPanel').querySelector('.pp.on').dataset.pp, 'reviewer');
  $('flowTable').querySelector('[data-pt-key="task:t1"]').fire('click');
  assert.equal($('flowPanel').querySelector('.pp.on'), null);
});

test('排队中悬停小卡不重复排队中并显示排队原因，20 件不出按钮、21 件显示再看剩下 1 件', async () => {
  const partsData = {
    updated: localIso(21, 14),
    tasks: {
      t1: {
        parts: [seg('q1', 'backend', 'write', { status: 'queued', jobId: 'j-q1', started: new Date(2026, 11, 21, 10, 0).getTime(), ended: null, ms: 0 })],
        people: [person('backend', { jobs: 1 })],
      },
    },
  };
  const h = tableHarness({ partsData });
  const { run, $, doc, textOf } = h;
  const done20 = Array.from({ length: 20 }, (_, i) => task(10 + i, 'done', { statusSince: localIso(21, 9, i) }));
  await run(`S.jobs = [{ id: 'j-q1', project: '甲', status: 'queued', queueReason: 'off' }]; T.tasks = [${JSON.stringify(task(1, 'doing'))}, ...${JSON.stringify(done20)}]; showView('flow'); views.flow.update();`);
  assert.equal($('flowTable').querySelector('[data-pt-key="more:2026-12-21"]'), null);
  $('flowTable').querySelector('[data-pt-key="cell:t1:backend"]').fire('pointerenter');
  const tip = doc.body.querySelector('.pt-tip');
  assert.match(textOf(tip), /10:00 · 排队中：工具停用/);
  assert.doesNotMatch(textOf(tip), /排队中 · 排队中/);

  await run(`T.tasks.push(${JSON.stringify(task(30, 'done', { statusSince: localIso(21, 10, 0) }))}); views.flow.update();`);
  assert.match(textOf($('flowTable').querySelector('[data-pt-key="more:2026-12-21"]')), /再看剩下 1 件/);
});

test('自动刷新不闪不跳：数据没变和轮询在途不重画；数据变了保住滚动、展开组、筛选、焦点和跨半夜日期', async () => {
  const partsData = {
    updated: localIso(21, 14),
    tasks: {
      t1: { parts: [seg('w1', 'backend', 'write')], people: [person('backend', { ms: 60000, jobs: 1 })] },
      t2: { parts: [seg('r1', 'reviewer', 'review')], people: [person('reviewer', { ms: 60000, jobs: 1 })] },
    },
  };
  const h = tableHarness({ partsData });
  const { run, $, doc, textOf, state } = h;
  await run(`T.tasks = [${JSON.stringify(task(1, 'doing'))}, ${JSON.stringify(task(3, 'done', { statusSince: localIso(21, 10) }))}, ${JSON.stringify(task(2, 'done', { statusSince: localIso(19, 12) }))}]; showView('flow'); views.flow.update();`);

  // 展开 12 月 19 日（因为有今天的 t3，12 月 19 日默认收起），设置滚动位置和键盘焦点
  assert.equal($('flowTable').querySelectorAll('tr.pt-tr').length, 2);
  $('flowTable').querySelector('[data-pt-key="group:day:2026-12-19"]').fire('click');
  assert.equal($('flowTable').querySelectorAll('tr.pt-tr').length, 3);
  const scroller = $('flowTable').querySelector('.pt-scroll');
  scroller.scrollLeft = 180;
  scroller.scrollTop = 90;
  const cell = $('flowTable').querySelector('[data-pt-key="cell:t1:backend"]');
  cell.focus();
  const tableBefore = scroller.querySelector('table.pt-table');

  // 数据没变再刷新：table 节点原地不动
  await run('views.flow.update();');
  assert.strictEqual(scroller.querySelector('table.pt-table'), tableBefore);

  // 有人干活时发起 5 秒轮询：在途和返回相同数据时都不应重画表格
  let releasePoll;
  state.hold = new Promise((r) => (releasePoll = () => r(okJson(partsData))));
  run("S.projects[0].state = 'working'; clock += 6000; views.flow.update();");
  await new Promise((r) => setImmediate(r));
  assert.equal(run("Boolean(partsOf.get('甲').reading && partsOf.get('甲').loaded)"), true);
  assert.strictEqual(scroller.querySelector('table.pt-table'), tableBefore, '轮询进行中不应重画表格');
  state.hold = null;
  releasePoll();
  await new Promise((r) => setImmediate(r));
  await new Promise((r) => setImmediate(r));
  assert.equal(run("partsOf.get('甲').reading"), null);
  await run('views.flow.update();');
  assert.strictEqual(scroller.querySelector('table.pt-table'), tableBefore, '轮询返回相同数据时不应重画表格');

  // 数据变了重画：保住滚动位置、展开的组、焦点和 roving tabindex
  await run("T.tasks[0].title = '改过标题'; views.flow.update();");
  assert.notStrictEqual(scroller.querySelector('table.pt-table'), tableBefore);
  assert.equal(scroller.scrollLeft, 180);
  assert.equal(scroller.scrollTop, 90);
  assert.equal($('flowTable').querySelectorAll('tr.pt-tr').length, 3, '12 月 19 日仍展开');
  assert.equal(doc.activeElement.dataset.ptKey, 'cell:t1:backend');
  assert.equal(scroller.querySelectorAll('[tabindex="0"]').length, 1);
  assert.equal(doc.activeElement.getAttribute('tabindex'), '0');

  // 开启只看筛选后再触发数据变化：保住筛选、工具栏芯片和表头焦点
  $('flowTable').querySelector('[data-pt-key="col:backend"]').fire('click');
  assert.equal($('flowTable').querySelectorAll('tr.pt-tr').length, 1);
  await run("T.tasks[0].title = '又改标题'; views.flow.update();");
  assert.equal($('flowTable').querySelectorAll('tr.pt-tr').length, 1);
  assert.match(textOf($('flowBar').querySelector('.pt-filter')), /只看 后端大师/);
  assert.equal(doc.activeElement.dataset.ptKey, 'col:backend');

  // 取消筛选并跨过半夜：2026-12-21 从「今天」变成「昨天」
  $('flowBar').querySelector('.pt-filter').fire('click');
  await run(`clock = ${new Date(2026, 11, 22, 0, 5).getTime()}; views.flow.update();`);
  assert.match(textOf($('flowTable').querySelector('[data-pt-key="group:day:2026-12-21"]')), /昨天 1/);
});

test('145 件任务量级和 views.flow.focus 跳转展开收起组、取消冲突筛选', async () => {
  const tasks = [];
  const partsTasks = {};
  const whoPool = ['main', 'backend', 'frontend', 'reviewer', 'partner', 'temp'];
  for (let i = 1; i <= 145; i++) {
    const day = i <= 40 ? 21 : i <= 85 ? 20 : 19;
    tasks.push(task(i, i <= 3 ? 'doing' : 'done', { statusSince: localIso(day, 9 + (i % 10), i % 60) }));
    const w1 = whoPool[i % whoPool.length];
    const w2 = whoPool[(i + 1) % whoPool.length];
    partsTasks['t' + i] = {
      parts: [seg('a' + i, w1, w1 === 'main' ? 'direct' : 'write'), seg('b' + i, w2, w2 === 'main' ? 'merge' : 'review')],
      people: [person(w1, { ms: 60000, jobs: 1 }), person(w2, { ms: 30000, jobs: 1 })],
    };
  }
  const h = tableHarness({ partsData: { updated: localIso(21, 14), tasks: partsTasks } });
  const { run, $ } = h;
  await run(`T.tasks = ${JSON.stringify(tasks)}; showView('flow'); views.flow.update();`);
  // 正在做 3 件 + 今天前 20 件 = 23 行
  assert.equal($('flowTable').querySelectorAll('tr.pt-tr').length, 23);

  // 筛选为只看 backend，再从外部 focus 一个只有 frontend/reviewer 做且在收起日期里的 t122
  $('flowTable').querySelector('[data-pt-key="col:backend"]').fire('click');
  run("views.flow.focus('t122');");
  assert.equal($('flowBar').querySelector('.pt-filter'), null, '应自动取消冲突的只看筛选');
  assert.equal($('flowPanel').hidden, false);
  assert.equal($('flowPanel').dataset.id, 't122');
  const row122 = $('flowTable').querySelector('tr.pt-tr[data-task="t122"]');
  assert.ok(row122, '应自动展开 12 月 19 日并滚到 t122');
  assert.equal(row122.scrolled, true);
});

test('关面板焦点放回表格原格、表格里 Esc 关面板、切回按进度焦点仍回卡片', async () => {
  const partsData = {
    updated: localIso(21, 14),
    tasks: {
      t1: {
        parts: [seg('w1', 'backend', 'write')],
        people: [person('backend', { ms: 300000, jobs: 1 })],
      },
      t2: {
        parts: [seg('r1', 'reviewer', 'review')],
        people: [person('reviewer', { parts: ['review'], ms: 120000, jobs: 1 })],
      },
    },
  };
  const h = tableHarness({ partsData, detailData: (id) => ({ taskId: id, ...partsData.tasks[id], detail: {}, main: null }) });
  const { run, $, doc, textOf } = h;
  await run(`T.tasks = [${JSON.stringify(task(1, 'doing'))}, ${JSON.stringify(task(2, 'review'))}]; showView('flow'); views.flow.update();`);

  // 1. 从 cell:t1:backend 键盘打开面板，面板里按 Esc：焦点回到 cell:t1:backend，tabindex="0" 只有它一个
  const cell = $('flowTable').querySelector('[data-pt-key="cell:t1:backend"]');
  cell.focus();
  cell.fire('click', { detail: 0 });
  assert.equal($('flowPanel').hidden, false);
  assert.equal($('flowPanel').contains(doc.activeElement), true);
  doc.activeElement.fire('keydown', { key: 'Escape' });
  assert.equal($('flowPanel').hidden, true);
  assert.equal(doc.activeElement, cell);
  assert.equal($('flowTable').querySelectorAll('[tabindex="0"]').length, 1);
  assert.equal(cell.getAttribute('tabindex'), '0');

  // 2. 从 task:t1 键盘打开再按 Esc：焦点回到 task:t1
  const titleBtn = $('flowTable').querySelector('[data-pt-key="task:t1"]');
  titleBtn.focus();
  titleBtn.fire('click', { detail: 0 });
  assert.equal($('flowPanel').hidden, false);
  assert.equal($('flowPanel').contains(doc.activeElement), true);
  doc.activeElement.fire('keydown', { key: 'Escape' });
  assert.equal($('flowPanel').hidden, true);
  assert.equal(doc.activeElement, titleBtn);

  // 3. 打开后筛掉 t1（只看 reviewer）再在面板里按 Esc：落到表里仍在的停靠点，不掉到 body 也不取消筛选
  cell.focus();
  cell.fire('click', { detail: 0 });
  assert.equal($('flowPanel').hidden, false);
  $('flowTable').querySelector('[data-pt-key="col:reviewer"]').fire('click');
  assert.equal($('flowTable').querySelector('[data-pt-key="task:t1"]'), null);
  const closeBtn = $('flowPanel').querySelector('button');
  closeBtn.focus();
  closeBtn.fire('keydown', { key: 'Escape' });
  assert.equal($('flowPanel').hidden, true);
  assert.match(textOf($('flowBar').querySelector('.pt-filter')), /只看 审查官/);
  assert.equal($('flowTable').contains(doc.activeElement), true);
  assert.equal(doc.activeElement.dataset.ptKey, 'col:reviewer');
  assert.equal($('flowTable').querySelectorAll('[tabindex="0"]').length, 1);
  $('flowBar').querySelector('.pt-filter').fire('click');

  // 4. 焦点在格子上、面板开着：小卡开着时 Esc 只收小卡；再按 Esc 关面板且焦点留在原格
  const curCell = $('flowTable').querySelector('[data-pt-key="cell:t1:backend"]');
  curCell.fire('click');
  assert.equal($('flowPanel').hidden, false);
  // 点格子打开面板时焦点会进那个人的分工；模拟把焦点移回表格格子上再测表格自己的 Esc
  curCell.focus();
  assert.equal(doc.activeElement, curCell);
  curCell.fire('pointerenter');
  const tip = doc.body.querySelector('.pt-tip');
  assert.ok(tip && !tip.hidden);
  curCell.fire('keydown', { key: 'Escape' });
  assert.equal(tip.hidden, true);
  assert.equal($('flowPanel').hidden, false);
  curCell.fire('keydown', { key: 'Escape' });
  assert.equal($('flowPanel').hidden, true);
  assert.equal(doc.activeElement, curCell);

  // 表格隐藏时 focusBack 返回 false
  run('partsTable.hide()');
  assert.equal(run("partsTable.focusBack('t1', 'backend')"), false);

  // 5. 切回「按进度」：关面板焦点照旧回到图上的卡
  $('flowBar').querySelector('[data-group="progress"]').fire('click');
  const card = $('flowNodes').querySelector('.node[data-id="t1"]');
  card.focus();
  card.fire('keydown', { key: 'Enter' });
  assert.equal($('flowPanel').hidden, false);
  assert.equal($('flowPanel').contains(doc.activeElement), true);
  doc.activeElement.fire('keydown', { key: 'Escape' });
  assert.equal($('flowPanel').hidden, true);
  assert.equal(doc.activeElement, card);
});

test('分工表样式与脚本登记：仅用 CSS 变量、无新动画、index.html 登记顺序正确', () => {
  const html = fs.readFileSync(path.join(PUBLIC, 'index.html'), 'utf8');
  assert.ok(html.indexOf('/parts-table.js') > 0 && html.indexOf('/parts-table.js') < html.indexOf('/flow.js'));
  const css = fs.readFileSync(path.join(PUBLIC, 'flow.css'), 'utf8');
  const block = css.slice(css.indexOf('/* 分工表 */'));
  assert.match(block, /^\/\* 分工表 \*\//);
  assert.doesNotMatch(block, /#[0-9a-f]{3,8}\b|rgba?\(|animation|backdrop-filter/i);
  assert.match(block, /position:\s*sticky;\s*left:\s*0/);
  assert.match(block, /position:\s*sticky;\s*top:\s*0/);
  assert.match(block, /@container proj \(max-width: 599px\)/);
  assert.match(fs.readFileSync(path.join(PUBLIC, 'win.css'), 'utf8'), /\.pt-scroll \{ scrollbar-gutter: stable; \}/);
});
