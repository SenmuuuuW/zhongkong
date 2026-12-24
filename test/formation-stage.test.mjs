// 「阵型」页舞台上的几种画法（app/public/formation-stage.js）：赛马、图纸、逐件、循环、带分身的蜂群和探路。
// 假页面测试台照 test/formations-page.test.mjs 的 createHarness 搭，数据照 GET /api/formations 的格式编。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const PUBLIC = fileURLToPath(new URL('../app/public', import.meta.url));
const read = (name) => fs.readFileSync(path.join(PUBLIC, name), 'utf8');
const FILES = ['app.js', 'monitor.js', 'diff-view.js', 'runs.js', 'formation-stage.js', 'formation-open.js', 'formations.js'];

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
  const observers = []; // 页面上在量宽窄的，测试里自己叫它量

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
    ResizeObserver: class ResizeObserver {
      constructor(measure) {
        this.measure = measure;
        observers.push(this);
      }
      observe(el) {
        this.el = el;
      }
      disconnect() {
        this.el = null;
      }
    },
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
  return { doc, $: ensureId, textOf, observers, run: (code) => vm.runInContext(code, ctx) };
}

// ---------- 假数据 ----------
const NOW_MS = Date.parse('2026-12-22T08:20:00.000Z');
const ROLES = [
  { id: 'pm', name: '项目经理', engine: 'claude', mode: 'self', main: true },
  { id: 'backend', name: '后端大师', engine: 'codex', mode: 'write', avatarUrl: '/avatars/ai-chatgpt-backend.webp' },
  { id: 'frontend', name: '前端大师', engine: 'claude', mode: 'write', avatarUrl: '/avatars/ai-claude-frontend.webp' },
  { id: 'reviewer', name: '审查官', engine: 'claude', mode: 'review', avatarUrl: '/avatars/ai-claude-reviewer.webp' },
  { id: 'temp', name: '小时工', engine: 'claude', mode: 'self', avatarUrl: '/avatars/ai-claude-temp.webp' },
];
// 现在开打会是谁上场
const WRITER = { role: 'backend', name: '后端大师', engine: 'codex', model: 'gpt-6.3-astra', queued: false };
const OTHER = { role: 'frontend', name: '前端大师', engine: 'claude', model: 'claude-opus-5-6', queued: false };
const REVIEWER = { role: 'reviewer', name: '审查官', engine: 'claude', model: 'claude-opus-5-6', queued: false };
// 一份阵型，照接口给的样子：seat 是一个位置，act 是一步
const seat = (key, name, does, cast, more = {}) => ({ key, name, does, clones: false, prefer: null, differs: null, cast, note: '', ...more });
const act = (n, what, seats = [], more = {}) => ({ n, do: what, seats, say: '', ...more });
const plan = (name, hard, seats, steps, stops = {}) => ({
  v: 1, name, hard, line: `${name}怎么打。`, use: '', avoid: '', gain: '', proof: { text: '没比过', url: null }, kind: '及格线', from: { text: '自己写的', url: null },
  seats, steps, stops: { rounds: null, stale: null, items: null, budget: null, lines: [], ...stops }, mine: false, blocked: '',
});
const LEAD = seat('writer', '主将', 'write', { ...WRITER, engine: 'claude', model: 'claude-opus-5-6' }, { clones: true });
const FORMATIONS = [
  plan('单挑', '不难，直接做', [seat('writer', '甲', 'write', WRITER)], [act(1, 'write', ['writer'])]),
  plan('写审改', '错不起', [seat('writer', '甲', 'write', WRITER), seat('reviewer', '乙', 'review', REVIEWER)], [act(1, 'write', ['writer']), act(2, 'review', ['reviewer']), act(3, 'fix', ['writer'])]),
  plan('循环', '改来改去老不对', [seat('writer', '甲', 'write', WRITER)], [act(1, 'write', ['writer']), act(2, 'check', [], { to: 1 })], { rounds: 4, stale: 2 }),
  plan('蜂群', '活太大，拆得开', [LEAD], [act(1, 'lead', ['writer'])]),
  plan('探路', '项目太大，怕改漏', [LEAD], [act(1, 'scout', ['writer'])]),
  plan('赛马', '说不准哪条路对', [seat('writer', '甲', 'write', WRITER), seat('writer2', '乙', 'write', OTHER, { differs: 'writer' }), seat('reviewer', '裁判', 'review', REVIEWER)], [act(1, 'race', ['writer', 'writer2']), act(2, 'pick', ['reviewer'])]),
  plan('图纸', '自己也没想清楚', [seat('reader', '画图的', 'read', REVIEWER), seat('writer', '甲', 'write', WRITER)], [act(1, 'plan', ['reader']), act(2, 'ok'), act(3, 'write', ['writer'])]),
  plan('逐件', '一长串事，怕做歪', [seat('reader', '工头', 'read', OTHER), seat('writer', '甲', 'write', WRITER), seat('reviewer', '乙', 'review', REVIEWER)],
    [act(1, 'split', ['reader']), act(2, 'write', ['writer']), act(3, 'review', ['reviewer']), act(4, 'fix', ['writer']), act(5, 'each', [], { from: 2, to: 4 })], { items: 5 }),
];
const planOf = (name) => FORMATIONS.find((f) => f.name === name).steps;
const DATA = { enabled: true, formations: FORMATIONS, broken: [], seats: { writer: WRITER, reviewer: REVIEWER }, runs: [], totals: {} };
const RUN = {
  id: 'run-1222-160000-ab12', project: '甲', taskId: 't2', taskTitle: '正在写的', formation: '循环', status: 'running', reason: null,
  started: '2026-12-22T08:00:00.000Z', ended: null, maxTokens: 3000000, checks: ['全套测试'],
  seats: { writer: { role: '后端大师' }, reviewer: { role: '审查官' } }, steps: [],
  cost: { fresh: 820000, cached: 0, jobs: 2, running: 1, unmetered: 0, byStep: [] }, receipt: null,
};
const ENDED = { ended: '2026-12-22T08:12:00.000Z', cost: { ...RUN.cost, running: 0 } };
const step = (n, more = {}) => ({ step: n, seat: 'writer', jobId: null, last: null, state: 'planned', note: null, engine: null, cover: false, ...more });
const DID = { jobId: 'cx-1', last: 'cx-1', engine: 'codex' };
const WRITING = { ...DID, state: 'running' };
// 验完的一轮：跑了 total 条测试，过了 passed 条，全过了那条验收命令才算过
const tested = (passed, total, more = {}) => ({ ...DID, state: 'done', checks: { passed: Number(passed === total), total: 1 }, tests: { passed, total }, ...more });
// 数不出测试的一轮：一共 total 条验收命令，过了 passed 条
const judged = (passed, total, more = {}) => ({ ...DID, state: 'done', checks: { passed, total }, tests: null, ...more });
const SKIP = { state: 'skipped', note: '第 3 轮就过了' };
const loop = (rounds, more = {}) => ({ ...RUN, plan: planOf('循环'), steps: [0, 1, 2, 3].map((i) => step(i + 1, { do: i ? 'again' : 'write', ...rounds[i] })), ...more });
const swarm = (lead, more = {}) => ({ ...RUN, formation: '蜂群', plan: planOf('蜂群'), steps: [step(1, { do: 'lead', ...DID, ...lead })], ...more });
const clone = (name, state, doing) => ({ name, state, fresh: 1200, ...(doing ? { doing } : {}) });

const settle = async () => {
  for (let i = 0; i < 6; i++) await new Promise((r) => setImmediate(r));
};

// 打开「阵型」页。state.data 是 /api/formations 这次回什么，中途改了再 tick 就换
function pageHarness({ data = DATA, files = FILES, setup = '' } = {}) {
  const state = { data };
  const copy = (v) => JSON.parse(JSON.stringify(v));
  const h = createHarness({
    files,
    fetchImpl: async (url) => (String(url) === '/api/formations'
      ? { ok: true, status: 200, json: async () => copy(state.data) }
      : { ok: false, status: 404, json: async () => ({ error: '没有这个接口' }) }),
  });
  h.run(`
    globalThis.clock = ${NOW_MS};
    Date.now = () => clock;
    S.roles = ${JSON.stringify(ROLES)};
    S.projects = [{ name: '甲', state: 'idle', dir: '/tmp/a' }];
    current = '甲';
    ${setup}
  `);
  const page = h.$('fmBody');
  const all = (sel) => page.querySelectorAll(sel);
  const one = (sel) => page.querySelector(sel);
  // 一行字分成几段的，段和段之间测试台会多加一个空格
  const text = (el) => h.textOf(el).replaceAll('， ', '，');
  const num = (el, key) => (el ? Number(el.style[key]) : null);
  return Object.assign(h, {
    state, page, all, one,
    text: (sel) => text(one(sel)),
    texts: (sel) => all(sel).map(text),
    stage: () => one('.fm-stage'),
    // 走到哪一句（后面跟着的项目、任务不看）
    where: () => text(one('.fm-where')).split(' 项目：')[0],
    // 验收卡：圈里的字、底下一行、颜色、圆环满了多少（没画是 null）
    gate: () => [h.textOf(one('.fs-num')), text(one('.fs-line')), one('.fs-gate').className.replace('portrait fm-fig fs-gate', '').trim(), num(one('.fs-arc'), '--arc')],
    // 哪条线亮着
    way: () => one('.fs-road').className.replace('fs-road', '').trim(),
    // 每一轮给读屏的那句话；每根柱子的样子、柱子下面的字、标签、画到多满（没有柱子是 null）
    says: () => all('.fs-round').map((li) => h.textOf(li.querySelector('.fs-say'))),
    bars: () => all('.fs-round').map((li) => [
      li.className.replace('fs-round', '').trim(), h.textOf(li.querySelector('.fs-score')), li.querySelectorAll('.st-chip').map(h.textOf).join('、'), num(li.querySelector('.fs-fill'), '--part'),
    ]),
    card: (name) => all('.fm-card').find((b) => h.textOf(b.querySelector('b')) === name),
    open: async () => {
      h.$('formationsBtn').fire('click');
      await settle();
    },
    // 过了 6 秒又刷新一次：有局在跑，会重新读
    tick: async (next) => {
      if (next) state.data = next;
      h.run('clock += 6000; views.formations.update()');
      await settle();
    },
  });
}
const withRun = (...runs) => ({ ...DATA, runs });
// 台上放这一局；在跑的自己就在台上，走完的、停下的要点一下
async function show(run, opts) {
  const h = pageHarness({ data: withRun(run), ...opts });
  await h.open();
  if (run.status !== 'running') h.one('.fm-row').fire('click');
  assert.doesNotMatch(h.textOf(h.stage()), /undefined|null|NaN|\[object/);
  return h;
}
// 没有局，只是看这个阵型
async function look(name, opts) {
  const h = pageHarness(opts);
  await h.open();
  h.card(name).fire('click');
  return h;
}
const EMPTY = ['is-empty', '', '', null];
const LIVE = ['is-live', '正在做', '', null];

// ---------- 循环 ----------
test('循环，没有局：人照样站着，验收卡写「过了就停」，四根虚线空柱，下面一句说清怎么走', async () => {
  const h = await look('循环');
  assert.equal(h.where(), '现在派活，会是他们上场');
  assert.deepEqual(h.texts('.fm-who'), ['写 后端大师 Codex', '过了就停 验收']);
  assert.deepEqual([h.way(), h.gate()], ['', ['过了就停', '', 'is-idle', null]]);
  assert.deepEqual(h.texts('.fs-go'), ['交卷']);
  assert.deepEqual(h.texts('.fs-back'), ['没过，再改']);
  assert.deepEqual(h.bars(), [EMPTY, EMPTY, EMPTY, EMPTY]);
  assert.deepEqual(h.says(), ['第 1 轮', '第 2 轮', '第 3 轮', '第 4 轮']);
  assert.equal(h.text('.fs-hint'), '没过就换一个新对话接着改，最多 4 轮，留最好的那一轮');
});

test('循环，第 1 轮正在写：写的人和第 1 根柱子有光环、转着圈，验收卡写还没验', async () => {
  const h = await show(loop([WRITING]));
  assert.equal(h.where(), '第 1 轮，最多 4 轮');
  assert.equal(h.texts('.fm-who')[0], '写 后端大师 Codex 正在做');
  assert.equal(h.one('.fs-side').className, 'fm-step fs-side is-running');
  assert.deepEqual([h.way(), h.gate()], ['', ['还没验', '写完自动验收', '', null]]);
  assert.deepEqual(h.bars(), [LIVE, EMPTY, EMPTY, EMPTY]);
  assert.deepEqual(h.says(), ['第 1 轮，正在做', '第 2 轮，还没开始', '第 3 轮，还没开始', '第 4 轮，还没开始']);
  assert.deepEqual(h.all('.fs-round').map((li) => [li.getAttribute('aria-current'), li.querySelectorAll('.spin').length]), [['step', 1], [null, 0], [null, 0], [null, 0]]);
  assert.equal(h.one('.fs-hint'), null, '有局在跑就不用讲规则了');
  assert.doesNotMatch(h.textOf(h.stage()).replace(/Claude Code|Codex/g, ''), /[a-z]/i, '不露出英文状态名、局号');
});

test('循环，第 1 轮正在验收：圆环转着，去的那条线亮着，还是第 1 轮，不跳到第 2 轮', async () => {
  const h = await show(loop([{ ...DID, state: 'done' }]));
  assert.equal(h.where(), '第 1 轮，最多 4 轮');
  assert.deepEqual(h.texts('.fm-who'), ['写 后端大师 Codex 做完了', '第 1 轮 验收 正在验收']);
  assert.ok(h.one('.fs-dial').classList.contains('is-busy'));
  assert.deepEqual(h.all('.fs-side').map((el) => el.className), ['fm-step fs-side is-done', 'fm-step fs-side is-running']);
  assert.equal(h.way(), 'is-go');
  assert.deepEqual(h.bars()[0], ['is-live', '正在验收', '', null]);
  assert.equal(h.says()[0], '第 1 轮，正在验收');

  // 停下来了、那一轮却没验：不说正在验收
  const off = await show(loop([{ ...DID, state: 'done' }], { ...ENDED, status: 'stopped', reason: '你叫停的' }));
  assert.deepEqual([off.gate(), off.bars()[0], off.says()[0]], [['没验', '停在第 1 轮', 'is-stop', null], ['', '没验', '', null], '第 1 轮，没验']);

  // 写到一半被停掉的那一轮，后台记成 failed：写停下了，不写没做成、不标红
  const cut = await show(loop([tested(3, 8, { best: true }), { ...DID, state: 'failed', note: '你叫停的' }], { ...ENDED, status: 'stopped', reason: '你叫停的' }));
  assert.deepEqual([cut.bars()[1], cut.says()[1], cut.texts('.fm-who')[0]], [['', '停下了', '', null], '第 2 轮，停下了', '再改 后端大师 Codex 停下了']);
});

test('循环，第 3 轮正在写、第 2 轮最好：看得出第几轮、哪一轮最好、过了几条；台上是第 3 轮的人', async () => {
  const h = await show(loop([tested(3, 8), tested(5, 8, { best: true }), WRITING]));
  assert.equal(h.where(), '第 3 轮，最多 4 轮');
  assert.equal(h.texts('.fm-who')[0], '再改 后端大师 Codex 正在做');
  assert.deepEqual([h.way(), h.gate()], ['is-back', ['5 / 8', '过了 5 条，还差 3 条', '', 62.5]]);
  assert.deepEqual(h.bars(), [['', '3 / 8', '', 0.375], ['is-best', '5 / 8', '最好', 0.625], LIVE, EMPTY]);
  assert.deepEqual(h.says(), ['第 1 轮，过了 8 条里的 3 条', '第 2 轮，过了 8 条里的 5 条，现在最好', '第 3 轮，正在做', '第 4 轮，还没开始']);
  // 柱子、圆环、箭头只给眼睛看
  for (const sel of ['.fs-col', '.fs-dial', '.fs-num', '.fs-go', '.fs-back', '.fs-drop']) assert.ok(h.all(sel).every((el) => el.getAttribute('aria-hidden') === 'true'), sel);
});

test('循环，第 2 轮撤掉了：画淡、写「撤掉了」', async () => {
  const h = await show(loop([tested(5, 8, { best: true }), tested(3, 8, { undone: true }), WRITING]));
  assert.deepEqual(h.bars().slice(0, 2), [['is-best', '5 / 8', '最好', 0.625], ['is-undone', '3 / 8', '撤掉了', 0.375]]);
  assert.equal(h.says()[1], '第 2 轮，过了 8 条里的 3 条，撤掉了');
  assert.equal(h.gate()[0], '3 / 8', '验收卡写最近验完的那一轮');
});

test('循环，有一轮不算数：命令全过了也不算过，标红，原因鼠标放上去、读屏都看得到', async () => {
  const why = '动了原有的测试：改了 test/a.test.mjs';
  const h = await show(loop([tested(8, 8, { barred: why })], { ...ENDED, status: 'blocked', reason: `第 1 轮${why}` }));
  assert.deepEqual(h.bars()[0], ['is-barred', '8 / 8', '不算数', 1]);
  assert.equal(h.says()[0], `第 1 轮，8 条全过了，不算数：${why}`);
  assert.deepEqual([h.one('.fs-col').getAttribute('title'), h.one('.fs-marks .st-chip').getAttribute('title'), h.one('.fs-gate').getAttribute('title')], [why, why, why]);
  assert.deepEqual(h.gate(), ['8 / 8', '停在第 1 轮', 'is-bad', 100], '没有能留的那一轮，就只写停在第几轮');

  // 代码写坏、只跑起来 1 条的那轮也不算数，撤掉了接着改
  const again = await show(loop([tested(5, 8, { best: true }), tested(1, 1, { barred: '测试从 8 条变成了 1 条', undone: true }), WRITING]));
  assert.deepEqual(again.bars()[1], ['is-undone is-barred', '1 / 1', '不算数、撤掉了', 0.125]);
  assert.deepEqual(again.gate(), ['1 / 1', '第 2 轮不算数', 'is-bad', 12.5]);
  assert.equal(again.says()[1], '第 2 轮，1 条全过了，撤掉了，不算数：测试从 8 条变成了 1 条');
  assert.deepEqual(again.texts('.run-note'), ['第 2 轮不算数：测试从 8 条变成了 1 条'], '局没停、上面没写原因，下面写一行，不用鼠标也看得到');
  assert.deepEqual(h.texts('.run-note'), [], '上面的「原因」写过了，不再写一遍');
});

test('循环，全过了：柱子和验收卡变绿，剩下的写「不用了」，走了几轮就写几轮', async () => {
  const h = await show(loop([tested(3, 8), tested(5, 8), tested(8, 8, { best: true }), SKIP], { ...ENDED, status: 'done' }));
  assert.equal(h.where(), '共 3 轮');
  assert.deepEqual([h.way(), h.gate()], ['is-ok', ['8 / 8', '第 3 轮全过了', 'is-ok', 100]]);
  assert.deepEqual(h.bars().slice(2), [['is-best is-ok', '8 / 8', '最好', 1], ['is-empty is-skipped', '不用了', '', null]]);
  assert.ok(h.one('.fs-round.is-ok .st-chip').classList.contains('st-done'));
  assert.deepEqual(h.says().slice(2), ['第 3 轮，8 条全过了，最好，留的是这一轮', '第 4 轮，不用了']);
  assert.deepEqual(h.texts('.run-note'), [], '第 4 轮为什么不用做看得出来，下面不再写一行');
});

test('循环，停下叫人：验收卡写清停在第几轮、留的是第几轮', async () => {
  const rounds = [tested(3, 8), tested(5, 8, { best: true }), tested(4, 8, { undone: true }), tested(4, 8, { undone: true })];
  const h = await show(loop(rounds, { ...ENDED, status: 'blocked', reason: '连着 2 轮没比第 2 轮更好' }));
  assert.equal(h.where(), '停在第 4 轮，最多 4 轮');
  assert.deepEqual([h.way(), h.gate()], ['', ['4 / 8', '停在第 4 轮，留的是第 2 轮', 'is-stop', 50]]);
  assert.equal(h.says()[1], '第 2 轮，过了 8 条里的 5 条，最好，留的是这一轮');
  assert.equal(h.text('.run-why'), '原因： 连着 2 轮没比第 2 轮更好');

  // 没做成的那一轮
  const broken = await show(loop([tested(3, 8, { best: true }), { ...DID, state: 'failed', note: '没返回结果' }], { ...ENDED, status: 'blocked', reason: '没返回结果' }));
  assert.deepEqual([broken.where(), broken.gate()[1], broken.bars()[1], broken.says()[1]], ['停在第 2 轮，最多 4 轮', '停在第 2 轮，留的是第 1 轮', ['is-failed', '没做成', '', null], '第 2 轮，没做成']);
  assert.deepEqual(broken.texts('.run-note'), [], '和上面写的「原因」一样，不再写一遍');

  // 副本没能换回最好的那一轮：不说留的是它，和上面写的「先别采纳」不打架
  const stuck = await show(loop(rounds, { ...ENDED, status: 'blocked', reason: '先别采纳：副本没能换回第 2 轮的内容' }));
  assert.deepEqual([stuck.gate()[1], stuck.says()[1], stuck.bars()[1][2]], ['停在第 4 轮', '第 2 轮，过了 8 条里的 5 条，最好', '最好']);
});

test('循环，4 轮都没过、后台还在收尾：说一声，不亮「没过，再改」那条线', async () => {
  const h = await show(loop([tested(3, 8), tested(5, 8, { best: true }), tested(4, 8, { undone: true }), tested(4, 8, { undone: true })]));
  assert.deepEqual([h.way(), h.gate()], ['', ['4 / 8', '4 轮都没过，正在收尾', '', 50]]);
  assert.equal(h.where(), '第 4 轮，最多 4 轮');
});

test('循环，过了的那一轮总是满格：撤掉的那一轮多写了几条测试，也不会把它压矮', async () => {
  const h = await show(loop([tested(5, 8), tested(3, 13, { undone: true }), tested(8, 8, { best: true })], { ...ENDED, status: 'done' }));
  assert.deepEqual([h.bars()[2], h.gate()], [['is-best is-ok', '8 / 8', '最好', 1], ['8 / 8', '第 3 轮全过了', 'is-ok', 100]]);
  assert.deepEqual(h.bars()[0], ['', '5 / 8', '', 5 / 13]);
});

test('循环，登记了好几条验收命令：矮的那根也可能最好，说清命令过了几条', async () => {
  const two = (passed, cmds, more) => tested(passed, 8, { checks: { passed: cmds, total: 2 }, ...more });
  const h = await show(loop([two(5, 0, { undone: true }), two(4, 1, { best: true }), WRITING]));
  assert.deepEqual(h.says().slice(0, 2), ['第 1 轮，过了 8 条里的 5 条，验收命令过了 0 / 2，撤掉了', '第 2 轮，过了 8 条里的 4 条，验收命令过了 1 / 2，现在最好']);
  assert.deepEqual(h.all('.fs-col').slice(0, 3).map((el) => el.getAttribute('title')), ['验收命令过了 0 / 2', '验收命令过了 1 / 2', null]);
});

test('循环，一条都没过：柱子还在，和没走到的虚线空柱分得开；圆环不画，免得留个点', async () => {
  const h = await show(loop([tested(0, 8, { best: true }), WRITING]));
  assert.deepEqual(h.bars().slice(0, 1), [['is-best', '0 / 8', '最好', 0]]);
  assert.deepEqual(h.gate(), ['0 / 8', '过了 0 条，还差 8 条', '', null]);
  assert.equal(h.says()[0], '第 1 轮，过了 8 条里的 0 条，现在最好');
  assert.match(read('formation-stage.css'), /\.fs-fill \{[^}]*min-height: \dpx/);
});

test('循环，数不出测试的：只有一条命令就写过了、没过，好几条的写过了几条命令', async () => {
  const one = await show(loop([judged(0, 1, { best: true }), WRITING]));
  assert.deepEqual([one.bars()[0], one.gate(), one.says()[0]], [['is-best', '没过', '最好', 0], ['没过', '验收命令没过', '', null], '第 1 轮，没过，现在最好']);
  const ok = await show(loop([judged(0, 1), judged(1, 1, { best: true })], { ...ENDED, status: 'done' }));
  assert.deepEqual([ok.bars()[1], ok.gate(), ok.says()[1]], [['is-best is-ok', '过了', '最好', 1], ['过了', '第 2 轮全过了', 'is-ok', 100], '第 2 轮，过了，最好，留的是这一轮']);
  assert.doesNotMatch(ok.textOf(ok.stage()), /[01] \/ 1/);

  const three = await show(loop([judged(1, 3, { best: true }), WRITING]));
  assert.deepEqual([three.bars()[0], three.gate(), three.says()[0]],
    [['is-best', '命令 1 / 3', '最好', 1 / 3], ['1 / 3', '过了 1 条命令，还差 2 条', '', (1 / 3) * 100], '第 1 轮，过了 3 条命令里的 1 条，现在最好']);

  // 有的轮数得出、有的数不出：数不出的那轮只写没过
  const mixed = await show(loop([tested(3, 8, { best: true }), judged(1, 3, { undone: true }), WRITING]));
  assert.deepEqual(mixed.bars()[1], ['is-undone', '没过', '撤掉了', 0]);
});

test('循环，柱子高低：某一轮只跑起来 1 条测试，不会显得很高，也不说全过了；测试全过、别的命令没过，不算过', async () => {
  const h = await show(loop([tested(5, 8, { best: true }), tested(1, 1, { checks: { passed: 0, total: 1 }, undone: true }), WRITING]));
  assert.deepEqual(h.bars().slice(0, 2), [['is-best', '5 / 8', '最好', 0.625], ['is-undone', '1 / 1', '撤掉了', 0.125]]);
  assert.deepEqual([h.gate(), h.says()[1]], [['1 / 1', '只跑起来 1 条，还有 1 条命令没过', '', 12.5], '第 2 轮，只跑起来 1 条，还有 1 条命令没过，撤掉了']);

  const half = await show(loop([tested(8, 8, { checks: { passed: 1, total: 2 }, best: true }), WRITING]));
  assert.deepEqual([half.bars()[0], half.gate(), half.says()[0]],
    [['is-best', '8 / 8', '最好', 1], ['8 / 8', '8 条测试全过，还有 1 条命令没过', '', 100], '第 1 轮，8 条测试全过，还有 1 条命令没过，现在最好']);
  assert.equal(half.way(), 'is-back');
});

test('循环，派出去了还在排队：写排队中，没有光环、不转圈', async () => {
  const h = await show(loop([WRITING]), { setup: "S.jobs = [{ id: 'cx-1', status: 'queued', queueReason: 'pause' }];" });
  assert.deepEqual([h.bars()[0], h.says()[0]], [['', '排队中', '', null], '第 1 轮，排队中：额度暂停']);
  assert.equal(h.one('.fs-side').className, 'fm-step fs-side');
  assert.equal(h.stage().querySelectorAll('.spin').length, 0);
});

// ---------- 蜂群 ----------
const says = (h) => h.texts('.fs-clone .fs-say');
const looks = (h) => h.all('.fs-clone').map((li) => li.className.replace('fs-clone', '').trim());

test('蜂群，没有局：主将站着，下面三张虚线小卡，一句说清怎么打', async () => {
  const h = await look('蜂群');
  assert.equal(h.textOf(h.card('蜂群')), '蜂群 活太大，拆得开 蜂群怎么打。');
  assert.deepEqual(h.texts('.fm-who'), ['主将 后端大师 Claude Code'], '职位平时用的是 Codex，带分身的由 Claude Code 上，这是特意的，不写接替');
  assert.ok(h.one('.fs-lead .tag').classList.contains('main'), '用现有的标签样式');
  assert.deepEqual([looks(h), h.one('.fs-clones').getAttribute('aria-hidden')], [['is-ghost', 'is-ghost', 'is-ghost'], 'true']);
  assert.equal(h.all('.fs-wire').length, 3);
  assert.equal(h.text('.fs-hint'), '能拆开的活，拆成几块同时做，做完主将检查');
  assert.equal(h.one('.fs-hub'), null);

  // 要先排队的、没按「最好」来的，照后台说的写
  const note = '它额度快满了，要等一会儿';
  const busy = await look('蜂群', { data: { ...DATA, formations: FORMATIONS.map((f) => (f.name === '蜂群' ? { ...f, seats: [{ ...LEAD, cast: { ...LEAD.cast, queued: true }, note }] } : f)) } });
  assert.deepEqual([busy.where(), busy.texts('.fm-who')], ['现在派活要先排队，轮到了由他们上场', [`主将 后端大师 Claude Code ${note}`]]);
});

test('探路：和蜂群一样带分身，但分身是去看的，字不一样', async () => {
  const h = await look('探路');
  assert.deepEqual([h.texts('.fm-who'), h.all('.fs-clone.is-ghost').length, h.text('.fs-hint')], [['主将 后端大师 Claude Code'], 3, '先派分身分头去看，只看不动手。看清了，主将自己来写']);

  const scout = (lead, more) => swarm({ do: 'scout', ...lead }, { formation: '探路', plan: planOf('探路'), ...more });
  const on = await show(scout({ state: 'running', clones: [clone('入口', 'done'), clone('测试', 'running', 'Reading a.js')] }));
  assert.deepEqual([on.text('.fs-hub'), says(on)], ['派了 2 个分身去看，看完 1 个', ['入口，看完了', '测试，正在看：在看 a.js']]);
  assert.equal((await show(scout({ state: 'running' }))).text('.fs-hub'), '还没派分身去看');
  assert.equal((await show(scout({ state: 'done' }, { ...ENDED, status: 'done' }))).text('.fs-hub'), '一个分身都没派，主将自己看、自己写');
});

// ---------- 赛马 ----------
const lanes = (h) => h.all('.fs-lane').map((li) => li.className.replace('fs-lane', '').trim());
const laneSays = (h) => h.all('.fs-lane').map((li) => h.textOf(li.querySelector('.fs-say')));
const race = (a, b, judge, more = {}) => ({
  ...RUN, formation: '赛马', plan: planOf('赛马'), seats: { writer: { role: '后端大师' }, writer2: { role: '前端大师' }, reviewer: { role: '审查官' } },
  seatNames: { writer: '甲', writer2: '乙', reviewer: '裁判' },
  steps: [step(1, { do: 'race', ...DID, ...a }), step(2, { do: 'race', seat: 'writer2', jobId: 'cc-2', last: 'cc-2', engine: 'claude', ...b }), step(3, { do: 'pick', seat: 'reviewer', ...judge })], ...more,
});

test('赛马，没有局：两条并排的道，终点是裁判，一句说清谁赢', async () => {
  const h = await look('赛马');
  assert.deepEqual([lanes(h), laneSays(h)], [['', ''], ['甲 后端大师 Codex', '乙 前端大师 Claude Code']]);
  assert.equal(h.text('.fs-judge'), '裁判 审查官 Claude Code');
  assert.equal(h.text('.fs-hint'), '各写各的，互相看不见。验收过得多的赢；一样多，由裁判来比');
  assert.equal(h.all('.fm-line').length, 0);
});

test('赛马，在跑：每条道写在写还是写完、验收过了几条；还没挑，谁也不压暗', async () => {
  const h = await show(race({ state: 'done', copy: { passed: 3, total: 3, picked: false } }, { state: 'running', copy: null }, {}));
  assert.equal(h.where(), '2 份同时在写');
  assert.deepEqual([lanes(h), laneSays(h)], [['is-done', 'is-running'], ['甲 后端大师 Codex，写完了，验收过了 3 / 3', '乙 前端大师 Claude Code，正在写']]);
  assert.deepEqual([h.text('.fs-judge'), h.one('.fs-hint'), h.one('.fs-why')], ['裁判 审查官 Claude Code 还没开始', null, null]);
});

test('赛马，挑完了：挑中的亮起来、写为什么，另一条压暗', async () => {
  const done = (passed, picked) => ({ state: 'done', copy: { passed, total: 3, picked } });
  const h = await show(race(done(2, false), done(3, true), { state: 'done', jobId: 'cc-3', last: 'cc-3', engine: 'claude' }, { ...ENDED, status: 'done', picked: { step: 2, why: '多过了一条' } }));
  assert.equal(h.where(), '2 份里挑了一份');
  assert.deepEqual(lanes(h), ['is-done is-out', 'is-done is-picked']);
  assert.deepEqual(laneSays(h), ['甲 后端大师 Codex，写完了，验收过了 2 / 3，没选中', '乙 前端大师 Claude Code，写完了，验收过了 3 / 3，选中了']);
  assert.deepEqual(h.all('.fs-lane').map((li) => h.textOf(li.querySelector('.fs-why'))), ['', '选它：多过了一条']);

  // 后台只说挑了第几步、没记在那一份上，也认得出
  const bare = await show(race({ state: 'done' }, { state: 'done' }, { state: 'done' }, { ...ENDED, status: 'done', picked: { step: 1, why: '' } }));
  assert.deepEqual([lanes(bare), bare.one('.fs-why')], [['is-done is-picked', 'is-done is-out'], null]);
});

// ---------- 图纸 ----------
test('图纸：先图纸，中间一道「你」，再是写的人；等点头时图纸全文摊开，点过了写点过头了', async () => {
  const PAPER = '做成以后：多一个按钮\n\n  不做：换颜色';
  const draw = (more, write = {}) => ({
    ...RUN, formation: '图纸', plan: planOf('图纸'), seats: { reader: { role: '审查官' }, writer: { role: '后端大师' } }, seatNames: { reader: '画图的', writer: '甲' },
    steps: [step(1, { do: 'plan', seat: 'reader', jobId: 'cc-1', last: 'cc-1', engine: 'claude', state: 'done' }), step(2, { do: 'ok', seat: null, state: write.state ? 'done' : 'planned' }), step(3, { do: 'write', ...write })], ...more,
  });
  const h = await look('图纸');
  assert.deepEqual(h.texts('.fm-who'), ['图纸 审查官 Claude Code', '你 你点头', '写 后端大师 Codex']);
  assert.equal(h.one('.run-ask'), null);

  const ask = await show(draw({ waiting: { step: 2, text: PAPER } }));
  assert.equal(ask.where(), '第 2 步，共 3 步');
  assert.deepEqual(ask.texts('.fm-who'), ['图纸 审查官 Claude Code 做完了', '你 你点头 等你点头', '写 后端大师 Codex 还没开始']);
  assert.equal(ask.all('.fm-step')[1].className, 'fm-step fm-you is-running');
  assert.equal(ask.one('.run-ask-text').textContent, PAPER, '换行和缩进都在');
  assert.ok(ask.stage().children.indexOf(ask.one('.run-ask')) < ask.stage().children.indexOf(ask.one('.fm-line')), '摆在几个人上面，先看到它');

  const on = await show(draw({}, { ...WRITING }));
  assert.deepEqual([on.texts('.fm-who').slice(1), on.one('.run-ask')], [['你 你点头 点过头了', '写 后端大师 Codex 正在做'], null]);

  // 后台没把「你点头」单列成一步的，也画得出这一道
  const run = draw({ waiting: { step: 1, text: PAPER } });
  const bare = await show({ ...run, steps: [run.steps[0], { ...run.steps[2], step: 2 }] });
  assert.deepEqual(bare.texts('.fm-who'), ask.texts('.fm-who'));
});

// ---------- 逐件 ----------
const items = (h) => h.all('.fs-item').map((li) => li.className.replace('fs-item', '').trim());
const itemSays = (h) => h.all('.fs-item').map((li) => h.textOf(li.querySelector('.fs-say')));
const long = (steps, more = {}) => ({
  ...RUN, formation: '逐件', plan: planOf('逐件'), seats: { reader: { role: '前端大师' }, writer: { role: '后端大师' }, reviewer: { role: '审查官' } }, seatNames: { reader: '工头', writer: '甲', reviewer: '乙' },
  steps: [['split', 'reader', null, 'done'], ...steps].map(([what, who, item, state], i) => step(i + 1, { do: what, seat: who, state, ...(item ? { item } : {}), ...(state === 'planned' || state === 'skipped' ? {} : { jobId: `j-${i}`, last: `j-${i}`, engine: who === 'writer' ? 'codex' : 'claude' }) })),
  ...more,
});

test('逐件，还没拆：画出「拆成几件，一件一件来」的样子，第一件里站着写、审、改的人', async () => {
  const h = await look('逐件');
  assert.equal(h.text('.fs-boss'), '拆单 前端大师 Claude Code');
  assert.deepEqual(items(h), ['is-open is-ghost', 'is-ghost', 'is-ghost']);
  assert.deepEqual(h.texts('.fs-part'), ['写 后端大师 Codex', '审 审查官 Claude Code', '改 后端大师 Codex']);
  assert.equal(h.text('.fs-hint'), '拆成几件，一件一件来，最多 5 件。审过了再做下一件');
});

test('逐件，在跑：做完的打勾收起，现在这件展开写到哪一步，没轮到的写着要走哪几步', async () => {
  const titles = ['改首页', '改文案', '改按钮'];
  const h = await show(long([['write', 'writer', 1, 'done'], ['review', 'reviewer', 1, 'done'], ['fix', 'writer', 1, 'skipped'], ['write', 'writer', 2, 'done'], ['review', 'reviewer', 2, 'running']], { items: titles }));
  assert.equal(h.where(), '第 2 件，共 3 件');
  assert.deepEqual(items(h), ['is-done', 'is-open is-live', '']);
  assert.deepEqual(itemSays(h), ['第 1 件：改首页，做完了', '第 2 件：改文案，正在做，写 后端大师 Codex 做完了、审 审查官 Claude Code 正在做、改 后端大师 Codex 还没开始', '第 3 件：改按钮，还没轮到']);
  assert.deepEqual([h.all('.fs-parts').length, h.all('.fs-item')[0].querySelectorAll('.is-ok').length, h.texts('.fs-item-todo')], [1, 1, ['写 审 改']]);
  assert.equal(h.one('.fs-hint'), null);

  const each = (n) => [['write', 'writer', n, 'done'], ['review', 'reviewer', n, 'done'], ['fix', 'writer', n, 'skipped']];
  const done = await show(long([...each(1), ...each(2), ...each(3)], { ...ENDED, status: 'done', items: titles }));
  assert.deepEqual([done.where(), items(done), done.all('.fs-parts').length], ['共 3 件', ['is-done', 'is-done', 'is-done'], 0]);

  const stuck = await show(long([...each(1), ['write', 'writer', 2, 'failed']], { ...ENDED, status: 'blocked', reason: '没返回结果', items: titles }));
  assert.deepEqual([stuck.where(), items(stuck)], ['停在第 2 件，共 3 件', ['is-done', 'is-failed is-open', '']]);
});

test('蜂群，一个分身都没有：在做的写还没带，走完的写主将自己做完了；中途换过人、断过的另说', async () => {
  const h = await show(swarm({ state: 'running' }));
  assert.equal(h.where(), '项目：甲 任务： 正在写的', '只有一步，不写第几步');
  assert.equal(h.texts('.fm-who')[0], '主将 后端大师 Codex 正在做');
  assert.equal(h.one('.fs-lead').className, 'fm-step fs-lead is-running');
  assert.deepEqual([h.text('.fs-hub'), h.one('.fs-hub').querySelectorAll('.spin').length, h.all('.fs-clone').length, h.one('.fs-hint')], ['还没带分身', 1, 0, null]);

  const done = await show(swarm({ state: 'done' }, { ...ENDED, status: 'done' }));
  assert.deepEqual([done.text('.fs-hub'), done.all('.fs-clone').length], ['一个分身都没带，主将自己做完了', 0]);

  // 接着做的那张单开不了分身，不能说「还没带」，也不能说是主将做完的
  const moved = { jobId: 'cc-1', last: 'cx-2' };
  const on = await show(swarm({ ...moved, state: 'running' }));
  assert.deepEqual([on.text('.fs-hub'), on.one('.fs-hub').querySelectorAll('.spin').length], ['中途换了人或断过，后面是一个人接着做', 0]);
  assert.equal((await show(swarm({ ...moved, state: 'done' }, { ...ENDED, status: 'done' }))).text('.fs-hub'), '一个分身都没带，中途换了人或断过');

  // 没做成、半路停掉的，两句都不说
  for (const [state, status] of [['failed', 'blocked'], ['running', 'stopped']]) {
    assert.equal((await show(swarm({ state }, { ...ENDED, status, reason: '没返回结果' }))).one('.fs-hub'), null, status);
  }
});

test('蜂群，带着三个分身：各写在做什么；用的是主将那张图；一人一条线，正在做的画在最上面', async () => {
  const h = await show(swarm({ state: 'running', clones: [clone('登录页', 'running', '改登录按钮'), clone('接口', 'done'), clone('文案', 'running')] }));
  assert.equal(h.text('.fs-hub'), '带了 3 个分身，做完 1 个');
  assert.deepEqual(looks(h), ['is-running', 'is-done', 'is-running']);
  assert.deepEqual(says(h), ['登录页，正在做：改登录按钮', '接口，做完了', '文案，正在做']);
  assert.deepEqual(h.texts('.fs-card'), ['登录页 改登录按钮 正在做', '接口 做完了', '文案 正在做']);
  assert.deepEqual(h.all('.fs-card').map((el) => [el.getAttribute('aria-hidden'), el.querySelector('.fm-st').children[0].className]), [['true', 'spin'], ['true', 'pl-mk is-ok'], ['true', 'spin']]);
  assert.deepEqual(h.all('.fig').map((el) => el.children[0].src), Array(4).fill('/avatars/ai-chatgpt-backend.webp'));
  assert.deepEqual(h.all('.fs-wire').map((el) => el.className), ['fs-wire is-done', 'fs-wire is-running', 'fs-wire is-running']);
  assert.equal(h.one('.fs-wires').getAttribute('aria-hidden'), 'true');
  assert.deepEqual(['--wide', '--mid', '--slim'].map((k) => h.one('.fs-clones').style[k]), ['3', '3', '2'], '窄的时候一行两张');
});

test('蜂群，分身在做什么：Claude Code 报的英文换成中文，认不出的照原样写', async () => {
  const doing = ['Reading lib/a.mjs', 'Writing b.txt', 'Editing 设置.js', 'Searching for TODO', 'Finding **/*.md', 'Reading file', 'Running a command', 'Thinking hard'];
  const h = await show(swarm({ state: 'running', clones: doing.map((d, i) => clone(`第 ${i + 1} 块`, 'running', d)) }));
  assert.deepEqual(h.texts('.fs-doing'), ['在看 lib/a.mjs', '在写 b.txt', '在改 设置.js', '在搜 TODO', '在找 **/*.md', '在看文件', '在跑命令', 'Thinking hard']);
  assert.equal(says(h)[0], '第 1 块，正在做：在看 lib/a.mjs');
});

test('蜂群，整局停掉了：没写完的分身写停下了，不写没做成、不标红', async () => {
  const h = await show(swarm({ state: 'failed', note: '你叫停的', clones: [clone('登录页', 'done'), clone('接口', 'failed')] }, { ...ENDED, status: 'stopped', reason: '你叫停的' }));
  assert.deepEqual([looks(h), says(h)], [['is-done', 'is-stopped'], ['登录页，做完了', '接口，停下了']]);
});

test('蜂群，有没做成的：标出来，线也是红的', async () => {
  const h = await show(swarm({ state: 'running', clones: [clone('登录页', 'done'), clone('接口', 'failed')] }));
  assert.deepEqual([looks(h), says(h)], [['is-done', 'is-failed'], ['登录页，做完了', '接口，没做成']]);
  assert.equal(h.all('.fs-card')[1].querySelector('.fm-st').children[0].className, 'pl-mk is-bad');
  assert.equal(h.all('.fs-wire')[1].className, 'fs-wire is-failed');
});

test('蜂群，25 个：画 20 个，写还有 5 个；超过 6 个换成小的横卡，分几行排', async () => {
  const many = (n) => Array.from({ length: n }, (_, i) => clone(`第 ${i + 1} 块`, i < 4 ? 'done' : 'running', i < 4 ? '' : '写代码'));
  const h = await show(swarm({ state: 'running', clones: many(20), clonesMore: 5 }));
  assert.equal(h.text('.fs-hub'), '带了 25 个分身', '没列全的不知道一共做完几个，就不写');
  assert.deepEqual([h.all('.fs-clone').length, h.all('.fs-wire').length, h.text('.fs-more')], [20, 20, '还有 5 个']);
  assert.ok(h.one('.fs-clones').classList.contains('is-many'));
  assert.deepEqual(['--wide', '--mid', '--slim'].map((k) => h.one('.fs-clones').style[k]), ['4', '3', '2']);
  assert.deepEqual(h.texts('.fs-card').slice(3, 5), ['第 4 块 做完了', '第 5 块 写代码']);
  assert.equal(says(h)[4], '第 5 块，正在做：写代码');

  // 后台一次给了 25 个也只画 20 个
  const all = await show(swarm({ state: 'running', clones: many(25) }));
  assert.deepEqual([all.text('.fs-hub'), all.all('.fs-clone').length, all.text('.fs-more')], ['带了 25 个分身，做完 4 个', 20, '还有 5 个']);

  // 6 个还是竖的小卡、排一排；7 个分两行，4 + 3
  const six = await show(swarm({ state: 'running', clones: many(6) }));
  assert.deepEqual([six.one('.fs-clones').className, six.one('.fs-clones').style['--wide'], six.one('.fs-more')], ['fs-clones', '6', null]);
  const seven = await show(swarm({ state: 'running', clones: many(7) }));
  assert.deepEqual([seven.one('.fs-clones').className, seven.one('.fs-clones').style['--wide']], ['fs-clones is-many', '4']);
});

test('蜂群，连线跟着小卡的实际位置走：第一行直接弯过去，第二行顺着正中往下，过了上一行再弯', async () => {
  const h = await show(swarm({ state: 'running', clones: [clone('一', 'done'), clone('二', 'done'), clone('三', 'done')] }));
  const place = (el, left, top, width, height) => Object.assign(el, { offsetLeft: left, offsetTop: top, offsetWidth: width, offsetHeight: height });
  const watch = h.observers.at(-1);
  assert.strictEqual(watch.el, h.one('.fs-swarm'));
  const lines = () => h.all('.fs-wire').map((el) => el.getAttribute('d'));

  // 还没量到位置的（测试台里没有 offsetLeft）也不会画出坏的线
  watch.measure();
  assert.ok(lines().every((d) => !/NaN|undefined|Infinity/.test(d)));

  place(h.one('.fs-hub'), 200, 300, 200, 26);
  const [a, b, c] = h.all('.fs-clone');
  place(a, 100, 366, 100, 80);
  place(b, 400, 366, 100, 90);
  place(c, 250, 476, 100, 80);
  watch.measure();
  assert.deepEqual(lines(), [
    'M300 326V326C300 346 150 346 150 366',
    'M300 326V326C300 346 450 346 450 366',
    'M300 326V456C300 466 300 466 300 476',
  ]);

  // 换了内容重画、换到别的阵型：旧的那张不再盯着
  await h.tick(withRun(swarm({ state: 'running', clones: [clone('一', 'done')] })));
  const next = h.observers.at(-1);
  assert.deepEqual([watch.el, next.el === h.one('.fs-swarm')], [null, true]);
  h.card('单挑').fire('click');
  assert.deepEqual([next.el, h.observers.at(-1) === next, h.all('.fm-line').length], [null, true, 1]);
});

// ---------- 都要守的 ----------
test('名字、正在做什么、原因里有尖括号：原样当文字放；太长的鼠标放上去看全', async () => {
  const bad = '<img src=x onerror=alert(1)><script>alert(2)</script>';
  const strange = (h) => h.page.all().filter((el) => el.tagName === 'SCRIPT' || (el.tagName === 'IMG' && !el.src.startsWith('/avatars/')));
  const h = await show(swarm({ state: 'running', clones: [clone(bad, 'running', bad)] }));
  assert.deepEqual([says(h), h.texts('.fs-card'), strange(h)], [[`${bad}，正在做：${bad}`], [`${bad} ${bad} 正在做`], []]);
  assert.deepEqual([h.one('.fs-card b').getAttribute('title'), h.one('.fs-doing').getAttribute('title')], [bad, bad]);

  const rounds = await show(loop([tested(1, 8, { barred: bad })], { ...ENDED, status: 'blocked', reason: bad }));
  assert.deepEqual([rounds.says()[0], strange(rounds)], [`第 1 轮，过了 8 条里的 1 条，不算数：${bad}`, []]);

  const js = read('formation-stage.js').replace(/^\s*\/\/.*$/gm, '');
  assert.doesNotMatch(js, /innerHTML|outerHTML|insertAdjacentHTML/);
  assert.doesNotMatch(js, /setInterval|setTimeout/, '跟着页面的刷新走，不另起定时器');
});

test('字段缺了不报错，也不写 undefined', async () => {
  const odd = await show({ id: 'a', formation: '循环', status: 'running', steps: [{}, null, { state: 'odd' }, { state: 'done', checks: { passed: 1 } }, { state: 'planned', tests: {} }] });
  assert.equal(odd.all('.fs-round').length, 4, '整条都坏的当没有');
  assert.equal((await show({ id: 'a', formation: '循环', status: 'running' })).all('.fs-round').length, 0);
  assert.equal((await show({ id: 'a', formation: '循环', status: 'odd', steps: [{}] })).all('.fs-round').length, 1);

  const bare = await show(swarm({ state: 'running', clones: [null, {}, { name: 7, state: 'odd' }] }));
  assert.deepEqual([says(bare), looks(bare)], [['分身 1', '7'], ['', '']]);
  assert.equal((await show(swarm({ state: 'running', clones: '不是名单' }))).text('.fs-hub'), '还没带分身');
  assert.equal((await show({ id: 'a', formation: '蜂群', status: 'running', steps: [{}] })).all('.fs-lead').length, 1);
});

test('单挑、写审改没有专门的画法：画出来的和没有这个文件时一模一样', async () => {
  const review = { ...step(2, { ...DID, state: 'running', engine: 'claude' }), seat: 'reviewer' };
  const cases = [
    [null, '单挑'], [null, '写审改'],
    [{ ...RUN, formation: '写审改', steps: [step(1, { ...DID, state: 'done' }), review, step(3)] }],
    [{ ...RUN, ...ENDED, formation: '写审改', status: 'blocked', reason: '没返回结果', steps: [step(1, { ...DID, state: 'done' }), { ...review, state: 'failed', note: '没返回结果' }, step(3)] }],
    [{ ...RUN, ...ENDED, formation: '单挑', status: 'done', steps: [step(1, { ...DID, state: 'done' })] }],
  ];
  // 一棵树上的标签、类名、属性、样式、文字；「已耗时」自己走字，不比
  const tree = (el) => (el.nodeType === 3 ? el.textContent
    : [el.tagName, el.className, el.attrs, Object.entries(el.style).filter(([, v]) => typeof v === 'string'), el.src ?? '', el.className === 'run-when' ? '' : el.textContent, el.children.map(tree)]);
  const stage = async ([run, name], files) => {
    const h = pageHarness({ data: run ? withRun(run) : DATA, files });
    await h.open();
    (run ? h.one('.fm-row') : h.card(name)).fire('click');
    assert.ok(h.all('.fm-step').length, '台上站着人');
    return tree(h.stage());
  };
  for (const one of cases) assert.deepEqual(await stage(one, FILES), await stage(one, FILES.filter((f) => f !== 'formation-stage.js')));

  // 看的是每一步在做什么，不看阵型叫什么：认不出的动作也退回排成一行
  const h = pageHarness();
  for (const steps of [['write'], ['write', 'review', 'fix'], ['plan', 'ok', 'write'], ['write', 'review', 'check'], ['跳舞'], []]) {
    assert.equal(h.run(`window.formationStage.draw(${JSON.stringify({ steps: steps.map((d) => ({ do: d })), stops: {} })}, null, [{}])`), null, steps.join());
  }
});

test('别人写的阵型，名字没见过：照样按每一步在做什么来画', async () => {
  const mine = [['新跑法', '赛马', '.fs-lane'], ['新拆法', '逐件', '.fs-item'], ['新绕法', '循环', '.fs-round']];
  const h = pageHarness({ data: { ...DATA, formations: mine.map(([name, like]) => ({ ...FORMATIONS.find((f) => f.name === like), name, mine: true })) } });
  await h.open();
  for (const [name, , sel] of mine) {
    h.card(name).fire('click');
    assert.ok(h.all(sel).length > 1, name);
  }
});

test('刷新：没变不重画；变了的那根柱子从旧的高度长到新的，别的不动；人像还是原来那张，不会闪', async () => {
  const moved = (h) => h.all('.is-new').map((el) => [el.className, el.style['--from']]);
  const h = await show(loop([tested(3, 8, { best: true }), WRITING]));
  const drawn = h.one('.fs-loop');
  const portrait = h.one('.fm-fig');
  assert.deepEqual(moved(h), [], '第一次画不动');
  await h.tick();
  assert.strictEqual(h.one('.fs-loop'), drawn, '没变就不重画');

  // 第 2 轮验完了
  const next = loop([tested(3, 8), tested(5, 8, { best: true }), WRITING]);
  await h.tick(withRun(next));
  assert.notStrictEqual(h.one('.fs-loop'), drawn);
  assert.deepEqual(moved(h), [['fs-arc is-new', '37.5'], ['fs-fill is-new', '0']]);
  assert.ok(h.all('.fs-round')[1].querySelector('.is-new'), '动的是第 2 根');
  assert.strictEqual(h.one('.fm-fig'), portrait);

  // 只是又花了点用量：重画了也不动
  await h.tick(withRun({ ...next, cost: { ...next.cost, fresh: 990000 } }));
  assert.deepEqual(moved(h), []);
  assert.strictEqual(h.one('.fm-fig'), portrait);

  // 换到别的局：直接就是它的样子
  const other = { ...loop([tested(8, 8, { best: true })], { ...ENDED, status: 'done' }), id: 'run-1222-150000-cd34' };
  await h.tick(withRun(next, other));
  h.all('.fm-row')[1].fire('click');
  assert.deepEqual([h.gate()[0], moved(h)], ['8 / 8', []]);
});

test('刷新：新开出来的分身才有出现的过渡，原来的不动', async () => {
  const two = [clone('登录页', 'running', '看代码'), clone('接口', 'running')];
  const h = await show(swarm({ state: 'running', clones: two }));
  assert.deepEqual(looks(h), ['is-running', 'is-running'], '第一次画不动');
  const [mini] = h.all('.fs-mini');
  await h.tick(withRun(swarm({ state: 'running', clones: [{ ...two[0], doing: '改登录按钮' }, two[1], clone('文案', 'running')] })));
  assert.deepEqual(looks(h), ['is-running', 'is-running', 'is-running is-new']);
  assert.equal(says(h)[0], '登录页，正在做：改登录按钮');
  assert.strictEqual(h.all('.fs-mini')[0], mini, '小像还是原来那张，不会闪');
});

test('样式和引入：只用现有的颜色变量，不写死颜色；会动的只有这几样，系统设了减少动态效果就都不动', () => {
  const css = read('formation-stage.css').replace(/\/\*[\s\S]*?\*\//g, '');
  assert.doesNotMatch(css, /#[0-9a-f]{3,8}\b|\b(?:rgb|hsl)a?\(/i);
  assert.doesNotMatch(css, /transition|backdrop-filter/);
  assert.deepEqual([...new Set([...css.matchAll(/animation:\s*([\w-]+)/g)].map((m) => m[1]))].sort(), ['fs-grow', 'fs-sweep', 'member-in', 'spin']);
  assert.match(read('style.css'), /prefers-reduced-motion: reduce\) \{\s*\*, \*::before, \*::after \{ animation: none !important;/);
  // 变量要么是 style.css 里现成的，要么在这个文件里定，要么是 formation-stage.js 量好、数好填进来的
  const known = new Set([
    ...[...`${read('style.css')}\n${css}`.matchAll(/(--[\w-]+)\s*:/g)].map((m) => m[1]),
    ...[...read('formation-stage.js').matchAll(/'(--[\w-]+)'/g)].map((m) => m[1]),
  ]);
  assert.deepEqual([...css.matchAll(/var\((--[\w-]+)/g)].map((m) => m[1]).filter((name) => !known.has(name)), []);

  const html = read('index.html');
  assert.ok(html.indexOf('href="/formations.css"') > 0 && html.indexOf('href="/formations.css"') < html.indexOf('href="/formation-stage.css"'));
  const order = ['runs', 'formation-stage', 'formations'].map((f) => html.indexOf(`<script src="/${f}.js">`));
  assert.ok(order.every((at, i) => at > (order[i - 1] ?? 0)), '要排在它用到的 runs.js 后面');
});
