// 「看一局怎么跑」（app/public/runs.js）：任务面板里那一块的页面测试，数据是照后台 /api/runs 的格式编的。
// 假页面测试台照 test/parts-table.test.mjs 的 createHarness 搭。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const REPO = fileURLToPath(new URL('..', import.meta.url));
const PUBLIC = path.join(REPO, 'app/public');
const BEFORE = ['app.js', 'monitor.js', 'member.js', 'now.js', 'parts-table.js', 'flow.js']; // 没有这一块时的页面
const FILES = ['app.js', 'monitor.js', 'member.js', 'now.js', 'parts-table.js', 'runs.js', 'flow.js'];

function memoryStorage(init = {}) {
  const m = new Map(Object.entries(init));
  return {
    getItem: (k) => (m.has(k) ? m.get(k) : null),
    setItem: (k, v) => m.set(k, String(v)),
    removeItem: (k) => m.delete(k),
  };
}

function createHarness({ files, fetchImpl }) {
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
    matches(sel) {
      if (sel === ':focus-visible') return doc.activeElement === this;
      if (String(sel).includes(':')) return false;
      return String(sel).split(',').some((part) => matchPart(this, part.trim()));
    }
    select() {}
    getBoundingClientRect() {
      return { width: 800, height: 600, left: 0, top: 0, right: 800, bottom: 600 };
    }
  }

  const DIALOG_IDS = new Set(['newProjectDlg', 'meetDlg', 'planDlg', 'confirmDlg', 'roleDlg', 'settingsDlg', 'diffDlg']);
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

  const canvas = ensureId('flowCanvas');
  canvas.setAttribute('aria-label', '任务图。按住 Command 滚动缩放，把任务拖到另一行就换人。');
  const world = ensureId('flowWorld');
  world.append(ensureId('flowEdges'), ensureId('flowNodes'));
  canvas.append(ensureId('flowLanes'), world);
  ensureId('view-flow').append(ensureId('flowBar'), canvas, ensureId('flowPanel'), ensureId('flowEmpty'));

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
  for (const file of files) vm.runInContext(fs.readFileSync(path.join(PUBLIC, file), 'utf8'), ctx, { filename: file });

  const textOf = (el) => {
    if (!el) return '';
    if (el.nodeType === 3) return el.textContent;
    return [el.textContent, ...(el.children || []).map(textOf)].filter(Boolean).join(' ');
  };
  return { doc, $: ensureId, textOf, run: (code) => vm.runInContext(code, ctx) };
}

const ROLES = [
  { id: 'pm', name: '项目经理', engine: 'claude', mode: 'self', main: true },
  { id: 'backend', name: '后端大师', engine: 'codex', mode: 'write' },
  { id: 'reviewer', name: '审查官', engine: 'claude', mode: 'review' },
];
const NOW_MS = Date.parse('2026-12-22T08:20:00.000Z');
const TASK = { id: 't9', title: '任务9', status: 'doing', who: 'backend', after: [], updated: '2026-12-22T08:00:00.000Z' };
const FULL_TEXT = '验收单｜写审改｜第一行\n结论：必须看改动\n  缩进的一行';
// 派活时定下来的那份样例
const RUN = {
  id: 'run-1222-160000-ab12', formation: '写审改', status: 'running', reason: '', taskId: 't9',
  started: '2026-12-22T08:00:00.000Z', ended: null, maxTokens: 3000000, checks: ['全套测试'],
  seats: { writer: { role: '后端大师' }, reviewer: { role: '审查官' } },
  steps: [
    { step: 1, seat: 'writer', jobId: 'cc-1222-160000-aaaa', last: 'cc-1222-160000-aaaa', state: 'done', note: '' },
    { step: 2, seat: 'reviewer', jobId: 'gm-1222-161000-bbbb', state: 'running' },
    { step: 3, seat: 'writer', jobId: null, state: 'planned' },
  ],
  cost: { fresh: 820000, cached: 9100000, jobs: 2, running: 1, unmetered: 0, byStep: [{ step: 1, seat: 'writer', fresh: 700000, cached: 8000000, jobs: 1 }] },
  receipt: { look: ['动了测试文件'], text: FULL_TEXT },
};
const DONE = { ...RUN, status: 'done', ended: '2026-12-22T08:12:03.000Z', cost: { ...RUN.cost, running: 0 } };
// 每种阵型难在哪，/api/formations 给的（只列用得到的两个字段）
const HARD = [{ name: '单挑', hard: '不难，直接做' }, { name: '写审改', hard: '错不起' }, { name: '循环', hard: '改来改去老不对' }, { name: '蜂群', hard: '活太大，拆得开' }];

const okJson = (body) => ({ ok: true, status: 200, json: async () => body });
const settle = async () => {
  for (let i = 0; i < 6; i++) await new Promise((r) => setImmediate(r));
};

// runs：/api/runs 这次回哪几局，null 是没有这个接口（404），中途改 state.runs 就换；给函数就按地址回，能晚点再回。
// asked 记下问过的地址，clock 是页面上的钟。点「保存」改的是 state.tasks，给一局回话的不改什么，saved 记下发了什么。
// state.formations 是阵型名单里每一种难在哪
function runsHarness(runs, files = FILES) {
  const asked = [];
  const saved = [];
  const copy = (v) => JSON.parse(JSON.stringify(v));
  const state = { runs, tasks: [copy(TASK)], formations: HARD, reads: 0 };
  const h = createHarness({
    files,
    fetchImpl: async (url, opts = {}) => {
      const u = decodeURIComponent(String(url));
      if (opts.method === 'POST') {
        const body = JSON.parse(opts.body);
        saved.push([u, body]);
        if (u.startsWith('/api/runs/')) return okJson({ ok: true, message: '收到，马上去办' });
        Object.assign(state.tasks.find((t) => u.endsWith('/' + t.id)), body);
        return okJson({});
      }
      if (u === '/api/formations') {
        state.reads += 1;
        return state.formations ? okJson({ formations: copy(state.formations) }) : { ok: false, status: 404, json: async () => ({ error: '没有这个接口' }) };
      }
      if (u === '/api/projects/甲/tasks') return okJson({ type: 'code', tasks: copy(state.tasks) });
      if (!u.startsWith('/api/runs')) return okJson({ events: [], context: [], tasks: [] });
      asked.push(u);
      const list = typeof state.runs === 'function' ? await state.runs(u) : state.runs;
      if (!list) return { ok: false, status: 404, json: async () => ({ error: '没有这个接口' }) };
      return okJson({ enabled: true, runs: copy(list) });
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
    T = { project: '甲', type: 'code', tasks: [${JSON.stringify(TASK)}] };
    globalThis.opened = [];
    openJob = (id) => opened.push(id);
  `);
  const panel = h.$('flowPanel');
  return Object.assign(h, {
    asked,
    saved,
    state,
    panel,
    box: () => panel.querySelector('.run'),
    // 打开任务图、点开这件任务
    open: async () => {
      h.run("showView('flow')");
      await h.run('views.flow.update()');
      h.run("views.flow.focus('t9')");
      await settle();
      assert.equal(panel.hidden, false);
    },
    // 页面过了 ms 毫秒又刷新一次
    tick: async (ms) => {
      h.run(`clock += ${ms}`);
      await h.run('views.flow.update()');
      await settle();
    },
    // 任务图有变化：没有局在跑时，这才会重新读
    touch: () => h.run('T.tasks[0].updated = new Date(clock).toISOString()'),
  });
}

test('没有局、没有这个接口：面板和现在一模一样，不报错、不留空块、不猛问；接口后来有了就出现', async () => {
  const look = (h) => ({ text: h.textOf(h.panel), kids: h.panel.children.filter((k) => !k.hidden).map((k) => k.className) });
  const before = runsHarness([], BEFORE);
  await before.open();
  assert.equal(before.asked.length, 0);
  assert.equal(before.box(), null);

  const none = runsHarness([]);
  await none.open();
  assert.deepEqual(look(none), look(before));
  assert.deepEqual([none.box().hidden, none.box().children.length], [true, 0]);
  assert.deepEqual(none.asked, ['/api/runs?project=甲&task=t9']);
  await none.tick(6000);
  assert.equal(none.asked.length, 1, '没有局在跑、任务图也没变：不再问');
  none.touch();
  await none.tick(6000);
  assert.equal(none.asked.length, 2, '任务图变了才重新读');

  const old = runsHarness(null);
  await old.open();
  assert.deepEqual(look(old), look(before));
  assert.equal(old.$('toasts').children.length, 0, '没有接口不弹出错提示');
  for (let i = 0; i < 4; i++) await old.tick(6000);
  assert.equal(old.asked.length, 1, '没读到的 1 分钟内不再问');
  old.state.runs = [RUN];
  await old.tick(61000);
  assert.equal(old.asked.length, 2);
  assert.equal(old.box().hidden, false);
});

test('四种状态：头上写阵型、状态、多久了、花了多少；停下的写原因；走完了才有验收单；页面上没有英文', async () => {
  const show = async (run) => {
    const h = runsHarness([run]);
    await h.open();
    assert.equal(h.box().hidden, false);
    assert.doesNotMatch(h.textOf(h.box()), /[a-z]/i, `${run.status}：不露出英文`);
    return { ...h, el: h.box(), head: h.textOf(h.box().querySelector('.run-head')) };
  };

  const going = await show(RUN);
  assert.match(going.head, /^写审改 正在跑 已耗时 .+ 用量 82 万，占上限 300 万的 27%$/);
  assert.equal(going.el.querySelector('.run-when').dataset.since, RUN.started, '用时自己一秒一跳，不用重画');
  assert.match(going.textOf(going.el), /还有 1 项在跑，做完再算用量/);
  assert.equal(going.el.querySelector('.run-receipt'), null, '还在跑：后台给了验收单也先不显示');
  // 挂在标题下面、「分工」上面
  assert.deepEqual([going.panel.children.indexOf(going.el), going.panel.children.indexOf(going.panel.querySelector('details.parts'))], [1, 2]);

  const done = await show(DONE);
  assert.equal(done.head, '写审改 走完了 用时 12 分 3 秒 用量 82 万，占上限 300 万的 27%');
  assert.equal(done.textOf(done.el.querySelector('.run-verdict')), '必须看改动');
  assert.deepEqual(done.el.querySelectorAll('.run-look li').map(done.textOf), ['动了测试文件']);

  const clean = await show({ ...DONE, receipt: { look: [], text: FULL_TEXT } });
  assert.equal(clean.textOf(clean.el.querySelector('.run-verdict')), '可以直接采纳');
  assert.equal(clean.el.querySelector('.run-look'), null);

  const stuck = await show({ ...RUN, status: 'blocked', reason: '审查两次都没返回结果' });
  assert.match(stuck.head, /^写审改 停在半路 20 分钟前 开始 /);
  const why = stuck.el.querySelector('.run-why');
  assert.equal(stuck.textOf(why), '原因： 审查两次都没返回结果');
  assert.ok(why.classList.contains('warn'));
  assert.equal(stuck.el.children.indexOf(why), 1, '原因紧跟在头一行下面，在每一步上面');
  assert.equal(stuck.el.querySelector('.run-receipt'), null, '没走完：不写「可以直接采纳」这类结论');

  const off = await show({ ...RUN, status: 'stopped', reason: '你叫停的' });
  assert.match(off.head, /^写审改 已停止 /);
  assert.equal(off.textOf(off.el.querySelector('.run-why')), '原因： 你叫停的');

  // 哪一步的话和这一局的原因一模一样，就不再写一遍；不一样的照写
  const notes = async (note) => {
    const { el, textOf } = await show({ ...RUN, status: 'stopped', reason: '你叫停的', steps: [RUN.steps[0], { ...RUN.steps[1], state: 'failed', note }] });
    return el.querySelectorAll('.run-note').map(textOf);
  };
  assert.deepEqual([await notes('你叫停的'), await notes('额度用完')], [[], ['第 2 步停下了：额度用完']]);

  // 后台把停掉的那一步也记成 failed：是停下了，不写没做成，也不标红
  const cut = await show({ ...RUN, status: 'stopped', reason: '你叫停的', steps: [RUN.steps[0], { ...RUN.steps[1], state: 'failed', note: '你叫停的' }] });
  const cell = cut.el.querySelectorAll('.run-step')[1];
  assert.match(cut.textOf(cell), /^第 2 步 审查官 停下了/);
  assert.deepEqual([cell.className, cell.querySelector('.run-st').children[0].className], ['run-step is-stopped', 'pl-mk is-skip']);
});

test('五种步骤状态：从左到右一步一格，记号形状各不同；跳过和没做成的写原因；点一格打开那项外派任务', async () => {
  const steps = [
    { step: 1, seat: 'writer', jobId: 'cc-1', last: 'cc-1b', state: 'done', note: '' },
    { step: 2, seat: 'reviewer', jobId: 'gm-2', state: 'running' },
    { step: 3, seat: 'writer', jobId: null, state: 'planned' },
    { step: 4, seat: 'reviewer', jobId: null, state: 'skipped', note: '没有必须修的，不用再审' },
    { step: 5, seat: 'writer', jobId: 'cc-5', state: 'failed', note: '额度用完' },
  ];
  const h = runsHarness([{ ...RUN, steps }]);
  await h.open();
  const cells = h.box().querySelectorAll('.run-step');
  assert.deepEqual(cells.map(h.textOf), [
    '第 1 步 后端大师 做完了 用量 70 万',
    '第 2 步 审查官 正在做',
    '第 3 步 后端大师 还没开始',
    '第 4 步 审查官 跳过',
    '第 5 步 后端大师 没做成',
  ]);
  assert.deepEqual(cells.map((c) => c.querySelector('.run-st').children[0].className), ['pl-mk is-ok', 'spin', 'pl-mk is-queued', 'pl-mk is-skip', 'pl-mk is-bad']);
  assert.deepEqual(cells.map((c) => c.getAttribute('aria-current')), [null, 'step', null, null, null]);
  assert.deepEqual(h.box().querySelectorAll('.run-note').map(h.textOf), ['第 4 步跳过：没有必须修的，不用再审', '第 5 步没做成：额度用完']);

  // 派出去过的是按钮（键盘能按），还没派的不是
  assert.deepEqual(cells.map((c) => c.tagName), ['BUTTON', 'BUTTON', 'DIV', 'DIV', 'BUTTON']);
  for (const c of cells) if (c.tagName === 'BUTTON') c.fire('click');
  assert.equal(h.run('opened.join()'), 'cc-1b,gm-2,cc-5', '换过人的看最后那一项');
});

test('循环：一步叫一轮，格子里写过了几条，标出最好的、撤掉的、不算数的；没验过的不写', async () => {
  const round = (step, state, more) => ({ step, do: step === 1 ? 'write' : 'again', seat: 'writer', jobId: state === 'skipped' ? null : `cx-${step}`, state, ...more });
  const score = (passed, total) => ({ checks: { passed: Number(passed === total), total: 1 }, tests: { passed, total } });
  const plan = [{ n: 1, do: 'write', seats: ['writer'], say: '' }, { n: 2, do: 'check', seats: [], say: '', to: 1 }];
  const show = async (run, steps) => {
    const h = runsHarness([{ ...run, formation: '循环', plan, steps }]);
    await h.open();
    const all = (sel) => h.box().querySelectorAll(sel);
    return { ...h, all, texts: (sel) => all(sel).map(h.textOf) };
  };
  const why = '动了原有的测试：改了 test/a.test.mjs';
  const going = await show(RUN, [
    round(1, 'done', { ...score(5, 8), best: true }), round(2, 'done', { ...score(3, 8), undone: true }),
    round(3, 'done', { ...score(8, 8), barred: why }), round(4, 'running'),
  ]);
  assert.equal(going.all('.run-steps')[0].getAttribute('aria-label'), '每一轮');
  assert.deepEqual(going.texts('.run-step'), [
    '第 1 轮 后端大师 做完了 5 / 8 最好 用量 70 万', '第 2 轮 后端大师 做完了 3 / 8 撤掉了', '第 3 轮 后端大师 做完了 8 / 8 不算数', '第 4 轮 后端大师 正在做',
  ]);
  assert.deepEqual(going.all('.run-score .st-chip').map((el) => [el.className, el.getAttribute('title')]),
    [['st-chip st-doing', null], ['st-chip st-todo', null], ['st-chip st-blocked', why]], '不算数的原因鼠标放上去看');

  const over = { note: '第 2 轮就过了' };
  const done = await show(DONE, [round(1, 'done', score(3, 8)), round(2, 'done', { ...score(8, 8), best: true }), round(3, 'skipped', over), round(4, 'skipped', over)]);
  assert.deepEqual(done.texts('.run-step').slice(1), ['第 2 轮 后端大师 做完了 8 / 8 最好', '第 3 轮 后端大师 跳过', '第 4 轮 后端大师 跳过']);
  assert.equal(done.all('.run-score .st-chip')[0].className, 'st-chip st-done', '全过了的变绿');
  assert.deepEqual(done.texts('.run-note'), [], '后面几轮为什么不用做看得出来，下面不再写');
});

test('蜂群：格子里写带了几个分身、做完几个；没列全的只写带了几个，还没开出来的不写', async () => {
  const cell = async (more) => {
    const h = runsHarness([{ ...RUN, formation: '蜂群', steps: [{ step: 1, seat: 'writer', jobId: 'cx-1', state: 'running', ...more }] }]);
    await h.open();
    return h.box().querySelectorAll('.run-step').map(h.textOf);
  };
  const clones = ['done', 'done', 'running'].map((state, i) => ({ name: `第 ${i + 1} 块`, state }));
  assert.deepEqual(await cell({ clones }), ['第 1 步 后端大师 正在做 带了 3 个分身，做完 2 个 用量 70 万']);
  assert.deepEqual(await cell({ clones, clonesMore: 5 }), ['第 1 步 后端大师 正在做 带了 8 个分身 用量 70 万']);
  assert.deepEqual(await cell({}), ['第 1 步 后端大师 正在做 用量 70 万']);
  // 探路的分身只看不动手
  assert.deepEqual(await cell({ do: 'scout', clones }), ['第 1 步 后端大师 正在做 派了 3 个分身去看，看完 2 个 用量 70 万']);
});

test('各写一份的写是谁那份、验收过了几条、选中了哪份；一件一件做的写第几件', async () => {
  const cells = async (run) => {
    const h = runsHarness([{ ...RUN, ...run, cost: { fresh: 0 } }]);
    await h.open();
    return h.box().querySelectorAll('.run-step').map(h.textOf);
  };
  const seatNames = { writer: '甲', writer2: '乙', reviewer: '裁判' };
  const seats = { writer: { role: '后端大师' }, writer2: { role: '项目经理' }, reviewer: { role: '审查官' } };
  const race = (step, seat, copy) => ({ step, do: 'race', seat, jobId: `cx-${step}`, state: 'done', copy });
  assert.deepEqual(await cells({ formation: '赛马', seats, seatNames, picked: { step: 2, why: '过得多' }, steps: [
    race(1, 'writer', { passed: 2, total: 3, picked: false }), race(2, 'writer2', { passed: 3, total: 3, picked: true }), { step: 3, do: 'pick', seat: 'reviewer', jobId: 'cc-3', state: 'done' },
  ] }), ['甲那份 后端大师 做完了 验收过了 2 / 3', '乙那份 项目经理 做完了 验收过了 3 / 3 选中了', '第 3 步 审查官 做完了']);

  const one = (step, act, item, state) => ({ step, do: act, item, seat: act === 'review' ? 'reviewer' : 'writer', jobId: null, state });
  assert.deepEqual(await cells({ formation: '逐件', items: ['改首页', '改文案'], steps: [one(1, 'write', 1, 'done'), one(2, 'review', 1, 'done'), one(3, 'write', 2, 'running')] }),
    ['第 1 件「写」 后端大师 做完了', '第 1 件「审」 审查官 做完了', '第 2 件「写」 后端大师 正在做']);
});

test('图纸画好了，等你点头：面板里摊开全文；照做、补一句、不做，各发各的；回过话就不再问', async () => {
  const PAPER = '做成以后：首页多一个按钮\n\n  不做：<img src=x onerror=alert(1)>';
  const ASK = {
    ...RUN, formation: '图纸', receipt: null, seats: { reader: { role: '审查官' }, writer: { role: '后端大师' } },
    plan: [{ n: 1, do: 'plan', seats: ['reader'], say: '' }, { n: 2, do: 'ok', seats: [], say: '' }, { n: 3, do: 'write', seats: ['writer'], say: '' }],
    steps: [{ step: 1, do: 'plan', seat: 'reader', jobId: 'gm-1', state: 'done' }, { step: 2, do: 'ok', state: 'planned' }, { step: 3, do: 'write', seat: 'writer', jobId: null, state: 'planned' }],
    waiting: { step: 2, text: PAPER },
  };
  const url = `/api/runs/${ASK.id}/answer`;
  const start = async () => {
    const h = runsHarness([ASK]);
    await h.open();
    const ask = () => h.box().querySelector('.run-ask');
    return Object.assign(h, {
      ask,
      btns: () => ask().querySelectorAll('button').map(h.textOf),
      tap: async (text) => {
        ask().querySelectorAll('button').find((b) => h.textOf(b) === text).fire('click');
        await settle();
      },
    });
  };

  const h = await start();
  assert.match(h.textOf(h.box().querySelector('.run-head')), /^图纸 等你点头 /, '不写正在跑');
  assert.deepEqual(h.box().querySelectorAll('.run-step').map(h.textOf), ['第 1 步 审查官 做完了 用量 70 万', '第 2 步 你 等你点头', '第 3 步 后端大师 还没开始']);
  assert.equal(h.ask().querySelector('pre').textContent, PAPER, '换行和缩进都在，尖括号只当文字');
  assert.equal(h.ask().querySelectorAll('img').length, 0);
  assert.deepEqual(h.btns(), ['照这个做', '补一句再做', '不做了']);
  await h.tap('照这个做');
  assert.deepEqual(h.saved, [[url, { go: true, note: '', step: 2 }]]);
  assert.deepEqual([h.btns(), h.textOf(h.ask().querySelector('.run-ask-told'))], [[], '收到，马上去办']);

  const more = await start();
  await more.tap('补一句再做');
  const line = () => more.ask().querySelector('input');
  assert.equal(more.doc.activeElement, line(), '点开就能写');
  await more.tap('就这么做');
  assert.deepEqual([more.saved, more.textOf(more.ask().querySelector('.form-error'))], [[], '先写一句。不用补的话，点「不补了」。']);
  line().value = '按钮放左边';
  line().fire('input');
  more.touch();
  await more.tick(6000);
  assert.equal(line().value, '按钮放左边', '写到一半刷新，字还在');
  await more.tap('就这么做');
  assert.deepEqual(more.saved, [[url, { go: true, note: '按钮放左边', step: 2 }]]);

  const no = await start();
  const sure = async (yes) => {
    await no.tap('不做了');
    const d = no.$('confirmDlg');
    assert.deepEqual([d.open, no.$('confirmTitle').textContent], [true, '这一局不做了？']);
    d.returnValue = yes ? 'yes' : '';
    d.close();
    await settle();
  };
  await sure(false);
  assert.deepEqual(no.saved, [], '先问一句，不答应什么都不发');
  await sure(true);
  assert.deepEqual(no.saved, [[url, { go: false, step: 2 }]]);
});

test('花了多少：不到 1%、还没有数、没有用量记录', async () => {
  const head = async (cost, maxTokens = 3000000) => {
    const h = runsHarness([{ ...DONE, cost, maxTokens }]);
    await h.open();
    return [h.textOf(h.box().querySelector('.run-cost')), h.box().querySelectorAll('.cost-note').map(h.textOf)];
  };
  assert.deepEqual(await head({ fresh: 1000 }), ['用量 1,000，占上限 300 万的不到 1%', []]);
  assert.deepEqual(await head({ fresh: 820000 }, null), ['用量 82 万', []]);
  assert.deepEqual(await head({ fresh: 0, running: 1, unmetered: 2 }), ['上限 300 万', ['还有 1 项在跑，做完再算用量', '有 2 项外派没有用量记录，没算进来']]);
  assert.deepEqual(await head(undefined, null), ['', []]);
});

test('字段缺了就不显示那一项，不报错，也不写 undefined', async () => {
  const show = async (...runs) => {
    const h = runsHarness(runs);
    await h.open();
    assert.doesNotMatch(h.textOf(h.box()), /undefined|null|NaN|\[object/);
    return { ...h, el: h.box() };
  };
  const bare = await show({ id: 'a' });
  assert.equal(bare.textOf(bare.el), '这一局 去阵型页看');

  const odd = await show({ id: 'a', formation: '单挑', status: 'odd', started: '不是时间', seats: null, steps: [null, {}, { step: 2, seat: 'x', state: 'odd' }], cost: {}, receipt: null });
  assert.equal(odd.textOf(odd.el), '单挑 第 1 步 第 2 步 去阵型页看', '认不出的状态不写');

  assert.equal((await show({ id: 'a', status: 'blocked' })).el.querySelector('.run-why'), null);
  assert.equal((await show({ id: 'a', status: 'done' })).el.querySelector('.run-receipt'), null);
  assert.equal((await show({ id: 'a', status: 'done', receipt: {} })).el.querySelector('.run-receipt'), null);
  const noLook = await show({ id: 'a', status: 'done', receipt: { text: '只有全文' } });
  assert.equal(noLook.el.querySelector('.run-verdict'), null, '后台没说要不要看：不写「可以直接采纳」');
  assert.ok(noLook.el.querySelector('.run-text'));
  // 整条都坏的当没有
  assert.equal((await show(null, { formation: '单挑' })).el.hidden, true);
});

test('好几局：默认看最近一局，能切过去；切过去后刷新、来了新的一局都不跳走；切回最近一局就跟着最新的', async () => {
  const r3 = { ...RUN, id: 'run-3' };
  const r2 = { ...DONE, id: 'run-2', formation: '单挑' };
  const r1 = { ...RUN, id: 'run-1', status: 'stopped', reason: '你叫停的' };
  const h = runsHarness([r3, r2, r1]);
  await h.open();
  const tabs = () => h.box().querySelectorAll('.run-pick button');
  const on = () => tabs().filter((b) => b.getAttribute('aria-pressed') === 'true').map(h.textOf).join();
  const head = () => h.textOf(h.box().querySelector('.run-head'));
  assert.deepEqual(tabs().map(h.textOf), ['第 3 局', '第 2 局', '第 1 局']);
  assert.equal(on(), '第 3 局');
  assert.match(head(), /^写审改 正在跑/);

  tabs()[1].focus();
  tabs()[1].fire('click');
  assert.equal(on(), '第 2 局');
  assert.match(head(), /^单挑 走完了/);
  assert.equal(h.doc.activeElement, tabs()[1], '键盘焦点留在刚按的按钮上');
  await h.tick(6000);
  assert.equal(on(), '第 2 局');

  h.state.runs = [{ ...RUN, id: 'run-4' }, r3, r2, r1];
  await h.tick(6000);
  assert.equal(tabs().length, 4);
  assert.equal(on(), '第 2 局', '正在看以前的一局，来了新的也不跳走');

  tabs()[0].fire('click');
  assert.equal(on(), '第 4 局');
  h.state.runs = [{ ...RUN, id: 'run-5' }, ...h.state.runs];
  await h.tick(6000);
  assert.equal(on(), '第 5 局');

  const one = runsHarness([RUN]);
  await one.open();
  assert.equal(one.box().querySelector('.run-pick'), null, '只有一局不出现切换');
});

test('去阵型页看：把正在看的这一局交给「阵型」页，补上项目、任务名和每一步实际是哪一家', async () => {
  const h = runsHarness([{ ...DONE, id: 'run-2' }, { ...RUN, id: 'run-1', status: 'stopped', outcome: 'discarded' }]);
  await h.open();
  h.run(`
    S.jobs = [{ id: 'cc-1222-160000-aaaa', kind: 'claude', coveringFor: 'codex' }, { id: 'gm-1222-161000-bbbb', kind: 'gemini' }];
    globalThis.staged = [];
    views.formations = { show: (run) => staged.push(run) };
  `);
  const go = () => h.box().querySelector('.run-go').fire('click');
  go();
  h.box().querySelectorAll('.run-pick button')[1].fire('click');
  go();
  const staged = JSON.parse(h.run('JSON.stringify(staged)'));
  assert.deepEqual(staged.map((r) => [r.id, r.status, r.outcome ?? null, r.project, r.taskTitle]),
    [['run-2', 'done', null, '甲', '任务9'], ['run-1', 'stopped', 'discarded', '甲', '任务9']]);
  assert.deepEqual(staged[0].steps.map((s) => [s.step, s.engine, s.cover]), [[1, 'claude', true], [2, 'gemini', false], [3, null, false]]);
});

test('刷新：跟着页面的节奏、在跑时隔 5 秒才再读；没变不重画；变了也留住展开的全文、滚动位置和键盘焦点', async () => {
  const live = runsHarness([RUN]);
  await live.open();
  const drawn = live.box().querySelector('.run-head');
  await live.tick(2100);
  assert.equal(live.asked.length, 1);
  await live.tick(6000);
  assert.equal(live.asked.length, 2);
  assert.strictEqual(live.box().querySelector('.run-head'), drawn, '读回来一样：原地不动');

  const h = runsHarness([DONE]);
  await h.open();
  const fold = () => h.box().querySelector('.run-text').querySelector('.fold-h');
  const full = () => h.box().querySelector('pre');
  assert.deepEqual([fold().getAttribute('aria-expanded'), full()], ['false', null]);
  fold().focus();
  fold().fire('click');
  assert.equal(fold().getAttribute('aria-expanded'), 'true');
  assert.equal(full().textContent, FULL_TEXT, '全文原样，换行和缩进都在');
  full().scrollTop = 40;
  await h.tick(6000);
  assert.equal(h.asked.length, 1, '走完了、任务图没变：不再问');

  // 任务图变了：整个面板跟着重画，这一块也换了新数
  const old = full();
  h.state.runs = [{ ...DONE, cost: { ...DONE.cost, fresh: 900000 } }];
  h.touch();
  await h.tick(6000);
  assert.equal(h.asked.length, 2);
  assert.match(h.textOf(h.box().querySelector('.run-head')), /用量 90 万，占上限 300 万的 30%/);
  assert.equal(h.panel.querySelectorAll('.run').length, 1);
  assert.notStrictEqual(full(), old);
  assert.deepEqual([fold().getAttribute('aria-expanded'), full().textContent, full().scrollTop], ['true', FULL_TEXT, 40]);
  assert.equal(h.doc.activeElement, fold());
  fold().fire('click');
  assert.equal(full(), null);
});

test('正在改任务的字时，这一块照常更新，输入框不被重画', async () => {
  const h = runsHarness([RUN]);
  await h.open();
  const desc = h.panel.querySelector('textarea');
  desc.value = '改了一半';
  desc.fire('input');
  h.state.runs = [{ ...DONE, receipt: { look: [], text: '' } }];
  h.touch();
  await h.tick(6000);
  assert.match(h.textOf(h.box()), /走完了.*可以直接采纳/);
  assert.strictEqual(h.panel.querySelector('textarea'), desc);
  assert.equal(desc.value, '改了一半');
});

test('切换任务、切换项目：晚到的旧请求不会把上一件的局画到现在这件上', async () => {
  // 每个请求都先挂着，reply 放行哪个哪个才回来
  const start = async () => {
    const waiting = new Map();
    const h = runsHarness((u) => new Promise((done) => waiting.set(u, done)));
    h.run("T.tasks.push({ ...T.tasks[0], id: 't10', title: '任务10' })");
    await h.open();
    return Object.assign(h, {
      reply: async (project, task, formation) => {
        waiting.get(`/api/runs?project=${project}&task=${task}`)([{ ...RUN, id: `run-${project}-${task}`, formation }]);
        await settle();
      },
      focus: async (id) => {
        h.run(`views.flow.focus('${id}')`);
        await settle();
      },
      // 面板上画着哪件任务的哪一局；藏着是 null
      shown: () => {
        assert.equal(h.panel.querySelectorAll('.run').length, 1);
        return h.box().hidden ? null : [h.box().dataset.project, h.box().dataset.runs, h.textOf(h.box().querySelector('.run-name'))].join(' ');
      },
    });
  };

  const h = await start();
  await h.focus('t10');
  await h.reply('甲', 't9', '上一件的');
  assert.equal(h.shown(), null, '现在这件的还没读回来：先空着，不拿上一件的顶');
  await h.reply('甲', 't10', '这一件的');
  assert.equal(h.shown(), '甲 t10 这一件的');
  await h.focus('t9');
  assert.equal(h.shown(), '甲 t9 上一件的', '晚到的那份记在它自己名下，切回去看得到');

  // 现在这件的先回来，旧的后到
  const later = await start();
  await later.focus('t10');
  await later.reply('甲', 't10', '这一件的');
  await later.reply('甲', 't9', '上一件的');
  assert.equal(later.shown(), '甲 t10 这一件的');

  // 换项目：两个项目都有 t9，只有任务号一样
  for (const oldFirst of [true, false]) {
    const p = await start();
    p.run(`
      S.projects.push({ name: '乙', state: 'idle', dir: '/tmp/b' });
      current = '乙';
      T = { project: '乙', type: 'code', tasks: [${JSON.stringify(TASK)}] };
    `);
    await p.run('views.flow.update()');
    assert.equal(p.panel.hidden, true, '换了项目，面板先关上');
    await p.focus('t9');
    if (oldFirst) {
      await p.reply('甲', 't9', '甲的');
      assert.equal(p.shown(), null);
      await p.reply('乙', 't9', '乙的');
    } else {
      await p.reply('乙', 't9', '乙的');
      await p.reply('甲', 't9', '甲的');
    }
    assert.equal(p.shown(), '乙 t9 乙的');
    await p.tick(6000);
    assert.equal(p.shown(), '乙 t9 乙的');
  }
});

// ---------- 任务面板的「怎么做」 ----------
// formations：后台说能选哪几种，总开关关着是空的；null 当旧后台，没有这一项
async function howHarness(task = {}, formations = ['单挑', '写审改']) {
  const h = runsHarness([]);
  Object.assign(h.state.tasks[0], task);
  h.run(`S.formations = ${JSON.stringify(formations)}; Object.assign(T.tasks[0], ${JSON.stringify(task)});`);
  await h.open();
  const how = () => h.panel.querySelector('.how-pick');
  const btns = () => how().querySelectorAll('button');
  return Object.assign(h, {
    how,
    btns,
    shown: () => !!how() && !how().parentNode.hidden,
    on: () => {
      const list = btns().filter((b) => b.getAttribute('aria-pressed') === 'true');
      assert.deepEqual(btns().filter((b) => b.classList.contains('on')), list, '看得见的选中和读屏读到的一样');
      return list.map((b) => h.textOf(b.querySelector('b'))).join();
    },
    press: (box, name) => h.panel.querySelector(box).children.find((b) => h.textOf(b).includes(name)).fire('click'),
    save: async () => {
      h.panel.querySelectorAll('button').find((b) => b.textContent === '保存').fire('click');
      await settle();
    },
  });
}

test('怎么做：在「负责人」下面，每一种都写难在哪，默认项目经理定；总开关关着、旧后台没有这一项时面板和原来一样', async () => {
  const h = await howHarness({}, ['单挑', '写审改', '循环', '蜂群', '新加的']);
  assert.equal(h.shown(), true);
  assert.deepEqual(h.btns().map(h.textOf), ['项目经理定', '单挑 不难，直接做', '写审改 错不起', '循环 改来改去老不对', '蜂群 活太大，拆得开', '新加的'], '名单里没写难处的只有名字');
  h.touch();
  await h.tick(6000);
  assert.equal(h.state.reads, 1, '读一次存着用');
  assert.equal(h.on(), '项目经理定');
  assert.ok(h.btns().every((b) => b.tagName === 'BUTTON' && b.getAttribute('type') === 'button'), '是按钮，键盘能选');
  const at = (sel) => h.panel.children.indexOf(h.panel.querySelector(sel).parentNode);
  assert.deepEqual([at('.how-pick'), at('.st-pick')], [at('.who-pick') + 1, at('.who-pick') + 2]);
  assert.equal((await howHarness({ formation: '写审改' })).on(), '写审改');

  const plain = await howHarness({}, []);
  for (const off of [[], null]) {
    const x = await howHarness({ formation: '写审改' }, off);
    assert.equal(x.how(), null);
    assert.equal(x.textOf(x.panel), plain.textOf(plain.panel));
    assert.doesNotMatch(x.textOf(x.panel), /怎么做/);
    await x.save();
    assert.equal('formation' in x.saved[0][1], false, '看不见的不跟着存');
  }
});

test('怎么做：负责人不是写代码的职位、任务已完成时不出现；在面板里改负责人和状态，跟着出现或藏起', async () => {
  for (const task of [{ who: 'pm' }, { who: 'reviewer' }, { who: 'user' }, { status: 'done' }]) assert.equal((await howHarness(task)).shown(), false, JSON.stringify(task));
  assert.equal((await howHarness({ who: 'codex' })).shown(), true, '老任务的负责人写的是工具名，按职位算');

  const h = await howHarness({ formation: '单挑' });
  for (const [box, name, shown] of [['.who-pick', '审查官', false], ['.who-pick', '后端大师', true], ['.st-pick', '已完成', false], ['.st-pick', '进行中', true]]) {
    h.press(box, name);
    assert.equal(h.shown(), shown, name);
  }
  assert.equal(h.on(), '单挑', '藏过再出来，选的还在');
  h.press('.who-pick', '审查官');
  await h.save();
  assert.equal(h.saved[0][1].who, 'reviewer');
  assert.equal('formation' in h.saved[0][1], false);
});

test('怎么做：点保存才存，没保存的刷新不冲掉；存了以后刷新还在；选回项目经理定就是清掉；开关一关整栏消失', async () => {
  const h = await howHarness();
  const btn = h.btns()[2];
  btn.focus();
  h.press('.how-pick', '写审改');
  assert.equal(h.on(), '写审改');
  assert.equal(h.doc.activeElement, btn, '键盘焦点留在刚按的按钮上');
  btn.blur();
  h.touch();
  await h.tick(6000);
  assert.strictEqual(h.btns()[2], btn, '没保存的改动还在，面板不重画');
  assert.equal(h.on(), '写审改');
  assert.deepEqual(h.saved, [], '点了不马上存');

  await h.save();
  assert.deepEqual([h.saved.length, h.saved[0][0], h.saved[0][1].formation], [1, '/api/projects/甲/tasks/t9', '写审改']);
  assert.notStrictEqual(h.btns()[2], btn, '存好了，按后台给的重画');
  assert.equal(h.on(), '写审改');
  h.touch();
  await h.tick(6000);
  assert.equal(h.on(), '写审改');

  h.press('.how-pick', '项目经理定');
  await h.save();
  assert.equal(h.saved[1][1].formation, '');
  assert.equal(h.on(), '项目经理定');

  await h.save();
  assert.equal('formation' in h.saved[2][1], false, '没动过就不提交，不盖掉别的窗口刚选的');

  h.run('S.formations = []');
  await h.tick(6000);
  assert.equal(h.how(), null);
});

test('内容里有 <script> 时按文字显示', async () => {
  const evil = '<script>alert(1)</script><b>粗</b>';
  const check = async (run, count) => {
    const h = runsHarness([run]);
    await h.open();
    h.box().querySelector('.fold-h')?.fire('click');
    assert.equal(h.textOf(h.box()).split(evil).length - 1, count);
    assert.equal(h.box().querySelectorAll('script').length, 0);
  };
  await check({ ...RUN, status: 'blocked', formation: evil, reason: evil, seats: { reviewer: { role: evil } }, steps: [{ step: 1, seat: 'reviewer', state: 'skipped', note: `没审 ${evil}` }] }, 4);
  await check({ ...DONE, receipt: { look: [evil], text: evil } }, 2);
  // 假页面不会解析标签，所以再看一眼源码：没有把字当网页塞进去的写法，也没有自己另起定时器
  assert.doesNotMatch(fs.readFileSync(path.join(PUBLIC, 'runs.js'), 'utf8'), /innerHTML|outerHTML|insertAdjacentHTML|setInterval|setTimeout/);
});

test('引入的先后和样式：只用现成的颜色变量，不加动画；面板窄了改成从上到下', () => {
  const html = fs.readFileSync(path.join(PUBLIC, 'index.html'), 'utf8');
  assert.ok(html.indexOf('/monitor.css') < html.indexOf('/runs.css'));
  assert.ok(html.indexOf('/monitor.js') < html.indexOf('/runs.js') && html.indexOf('/runs.js') < html.indexOf('/flow.js'));
  const css = fs.readFileSync(path.join(PUBLIC, 'runs.css'), 'utf8');
  assert.doesNotMatch(css, /#[0-9a-f]{3,8}\b|rgba?\(|animation|transition|backdrop-filter/i);
  const base = fs.readFileSync(path.join(PUBLIC, 'style.css'), 'utf8');
  for (const [, name] of css.matchAll(/var\((--[\w-]+)/g)) assert.ok(base.includes(`${name}:`), `${name} 不是现成的变量`);
  assert.match(css, /\.run \{ container: run \/ inline-size;/);
  assert.match(css, /@container run \(max-width: 240px\) \{\s*\.run-steps \{ grid-template-columns: minmax\(0, 1fr\);/);
});
