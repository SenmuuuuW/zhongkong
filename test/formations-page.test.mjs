// 「阵型」页（app/public/formations.js）和它的只读接口 GET /api/formations。
// 接口用 test/formation-fixture.mjs 搭的临时中控；页面用假测试台，照 test/runs-page.test.mjs 的 createHarness 搭，数据照接口的格式编。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import { api } from './fixture.mjs';
import { setup } from './formation-fixture.mjs';

// 这台机器上真实的 Codex 会话记录不能影响测试
process.env.CODEX_HOME = path.join(os.tmpdir(), `zk-test-no-codex-${process.pid}`);

const PUBLIC = fileURLToPath(new URL('../app/public', import.meta.url));
const read = (name) => fs.readFileSync(path.join(PUBLIC, name), 'utf8');

// ---------- 接口 ----------
async function server(t) {
  const f = await setup(t);
  const request = await api(f);
  let n = 0;
  return {
    ...f,
    request,
    get: async () => {
      const { code, body } = await request('/api/formations');
      assert.equal(code, 200);
      return body;
    },
    // 写一局的记录。局号自己排：同一秒开好几局，随机的那几位可能撞上
    run: (more) => f.planned({ id: `run-0102-000000-${String(++n).padStart(4, '0')}`, ...more }),
    // 一局里的一张单。没写 usage 就是没有用量记录
    job: (run, id, more = {}) => f.C.saveJob({
      id, kind: 'claude', mode: 'write', project: run.project, taskId: run.taskId, run: run.id, step: 1, seat: 'writer', role: { id: 'backend', name: '后端大师' },
      status: 'done', started: '2026-01-02T00:00:01.000Z', ended: '2026-01-02T00:10:00.000Z', ...more,
    }),
  };
}

test('接口：一局都没有时也给开放的阵型和现在会上场的人，总开关关着也照给；没带通行码不给', async (t) => {
  const f = await server(t);
  const model = (id) => f.C.findRole(id).model;
  const rest = {
    formations: [{ name: '单挑', steps: ['write'] }, { name: '写审改', steps: ['write', 'review', 'fix'] }, { name: '循环', steps: ['write', 'again', 'again', 'again'] }, { name: '蜂群', steps: ['lead'] }],
    seats: {
      writer: { role: 'backend', name: '后端大师', engine: 'codex', model: model('backend') },
      reviewer: { role: 'reviewer', name: '审查官', engine: 'claude', model: model('reviewer') },
    },
    runs: [],
    totals: { 单挑: { done: 0, avgFresh: null }, 写审改: { done: 0, avgFresh: null }, 循环: { done: 0, avgFresh: null }, 蜂群: { done: 0, avgFresh: null } },
  };
  assert.deepEqual(await f.get(), { enabled: true, ...rest });
  f.config({ formations: { enabled: false } });
  assert.deepEqual(await f.get(), { enabled: false, ...rest });
  assert.equal((await f.request('/api/formations', 'GET', null, { withToken: false })).code, 403);
});

test('接口：现在会上场的人和真派活同一套算法，改名、顶班、冷却、暂停都算进去；只看不派，什么都不留下', async (t) => {
  const f = await server(t);
  const { C } = f;
  const relay = await f.mod('relay');
  const seats = async () => (await f.get()).seats;
  const until = Date.now() + 3600000;

  C.saveRoles(C.loadRoles().map((r) => (r.id === 'backend' ? { ...r, name: '写手' } : r)));
  relay.setCover('backend', { engine: 'gemini', from: 'codex', until, reason: '它的 5 小时额度已用 90%', by: 'user' });
  assert.deepEqual((await seats()).writer, { role: 'backend', name: '写手', engine: 'gemini', model: C.loadConfig().gemini.model });
  relay.clearCover('backend');

  // 额度用完、还在冷却：不许换人时照常派原来那家，许了就换
  relay.setCooldown('codex', { until, reason: '额度用完' });
  assert.equal((await seats()).writer.engine, 'codex');
  f.config({ failover: { enabled: true } });
  assert.equal((await seats()).writer.engine, 'gemini');
  relay.clearCooldown('codex');

  // 7 天额度到了、又不许换人：要先排队
  C.writeJSON(path.join(C.STATE, 'usage-claude.json'), { updated: Date.now(), rate_limits: { seven_day: { used_percentage: 95, resets_at: Math.floor(until / 1000) } } });
  f.config({ pause: { threshold: 90 } });
  assert.deepEqual((await seats()).reviewer, { role: 'reviewer', name: '审查官', engine: 'claude', model: C.findRole('reviewer').model, queued: true });
  assert.deepEqual([C.readJobs(), f.R.readRuns(), C.listInbox(true)], [[], [], []], '不留单子、不开局、不进待处理');

  // 职位删掉了、改成干别的了：开不了局，这个位置就是空的
  C.saveRoles(C.loadRoles().filter((r) => r.id !== 'reviewer').map((r) => (r.id === 'backend' ? { ...r, mode: 'read' } : r)));
  assert.deepEqual(await seats(), { writer: null, reviewer: null });
});

test('接口：在跑和走完的局带上项目、任务名、每一步实际是哪一家；不露派活单、对话号、进程号、验收单全文和本机路径', async (t) => {
  const f = await server(t);
  const worktree = path.join(f.project, '.zk-worktrees', 'cx-1');
  const second = f.C.addTask('甲', { title: `改好 ${path.join(f.project, 'a.txt')}`, who: 'backend' }).id;
  const live = f.run({ formation: '写审改', task: '派活单全文别露出来', session: 'secret-session', pid: 987654321, worktree, started: '2026-01-03T00:00:00.000Z',
    steps: [{ step: 1, seat: 'writer', jobId: 'cx-1', state: 'done' }, { step: 2, seat: 'reviewer', jobId: 'cc-2', state: 'running' }] });
  // 第 1 步做到一半换了人
  f.job(live, 'cx-1', { kind: 'codex', status: 'failed', substitutedBy: 'gm-1' });
  f.job(live, 'gm-1', { kind: 'gemini', coveringFor: 'codex', substituteFor: 'cx-1', usage: { input: 30, output: 10 } });
  f.job(live, 'cc-2', { mode: 'review', step: 2, seat: 'reviewer', role: { id: 'reviewer', name: '审查官' }, status: 'running', ended: null });
  const done = f.run({ taskId: second, started: '2026-01-02T00:00:00.000Z', steps: [{ step: 1, seat: 'writer', jobId: 'cx-9', state: 'done' }] });
  f.job(done, 'cx-9', { kind: 'codex', usage: { input: 100, cached: 40, output: 10 } });
  f.R.updateRun(done.id, { status: 'done', ended: '2026-01-02T01:00:00.000Z', receipt: { look: ['动了测试文件'], text: `验收单全文 ${worktree}` } });

  const body = await f.get();
  assert.deepEqual(body.runs.map((r) => [r.id, r.project, r.formation, r.status, r.taskTitle]), [
    [live.id, '甲', '写审改', 'running', '做个小功能'],
    [done.id, '甲', '单挑', 'done', `改好 项目目录${path.sep}a.txt`],
  ]);
  const [a, b] = body.runs;
  assert.deepEqual(a.steps.map((s) => [s.step, s.state, s.last, s.engine, s.cover]),
    [[1, 'done', 'gm-1', 'gemini', true], [2, 'running', 'cc-2', 'claude', false], [3, 'planned', null, null, false]]);
  assert.deepEqual([a.cost.running, a.receipt], [1, null]);
  assert.deepEqual([b.cost.fresh, b.cost.cached, b.receipt], [70, 40, { look: ['动了测试文件'] }]);
  const text = JSON.stringify(body);
  for (const secret of ['派活单全文', '验收单全文', 'secret-session', '987654321', JSON.stringify(f.root).slice(1, -1)]) assert.equal(text.includes(secret), false, secret);
});

test('接口：战绩只数走完的局，平均只用用量记录齐全的算；单子又变了会重算；没挂项目的不算', async (t) => {
  const f = await server(t);
  // usages：这一局几张单各花多少，null 是没有用量记录
  const play = (status, usages, more) => {
    const run = f.run({ status, ...more });
    usages.forEach((used, i) => f.job(run, `cc-${run.id}-${i}`, used == null ? {} : { usage: { input: used - 1, output: 1 } }));
    return run;
  };
  play('done', [100, 20]);
  const later = play('done', [60]);
  play('done', [500, null]);
  for (const status of ['running', 'blocked', 'stopped']) play(status, [999]);
  play('done', [999], { project: null, taskId: null });
  play('done', [null], { formation: '写审改' });

  const totals = async () => (await f.get()).totals;
  const now = { 单挑: { done: 3, avgFresh: 90 }, 写审改: { done: 1, avgFresh: null }, 循环: { done: 0, avgFresh: null }, 蜂群: { done: 0, avgFresh: null } };
  assert.deepEqual(await totals(), now);
  assert.deepEqual(await totals(), now, '再问一次还是这个数');
  f.C.updateJob(`cc-${later.id}-0`, { usage: { input: 70, output: 10 } });
  assert.equal((await totals()).单挑.avgFresh, 100);
  assert.equal((await f.get()).runs.length, 7, '没挂项目的那局不列');
});

test('接口：最多列 20 局，在跑的再早也在内；一次请求只把外派记录读一遍', async (t) => {
  const f = await server(t);
  const day = (n) => `2026-02-${String(n).padStart(2, '0')}T00:00:00.000Z`;
  const live = f.run({ started: day(1) });
  const rest = Array.from({ length: 24 }, (_, i) => f.run({ status: 'done', started: day(i + 2) }));
  const list = t.mock.method(fs, 'readdirSync');
  const { runs, totals } = await f.get();
  assert.equal(list.mock.calls.filter((c) => c.arguments[0] === f.C.JOBS).length, 1);
  assert.deepEqual(runs.map((r) => r.id), [...rest.slice(-19).reverse(), live].map((r) => r.id));
  assert.equal(totals.单挑.done, 24, '没列出来的也算进战绩');
});

// ---------- 页面 ----------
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

const NOW_MS = Date.parse('2026-12-22T08:20:00.000Z');
const ROLES = [
  { id: 'pm', name: '项目经理', engine: 'claude', mode: 'self', main: true },
  { id: 'backend', name: '后端大师', engine: 'codex', mode: 'write', avatarUrl: '/avatars/ai-chatgpt-backend.webp' },
  { id: 'frontend', name: '前端大师', engine: 'claude', mode: 'write', avatarUrl: '/avatars/ai-claude-frontend.webp' },
  { id: 'reviewer', name: '审查官', engine: 'claude', mode: 'review', avatarUrl: '/avatars/ai-claude-reviewer.webp' },
  { id: 'temp', name: '小时工', engine: 'claude', mode: 'self', avatarUrl: '/avatars/ai-claude-temp.webp' },
];
// 每个职位在别家的样子，后台算好的
const ROLE_AVATARS = { backend: { claude: { avatarUrl: '/avatars/ai-claude-backend.webp' }, gemini: { avatarUrl: '/avatars/ai-gemini-backend.webp' } } };
const PROJECTS = [{ name: '甲', state: 'idle', dir: '/tmp/a' }, { name: '乙', state: 'idle', dir: '/tmp/b' }];
const TASKS = {
  甲: [
    { id: 't1', title: '早做完的', status: 'done', who: 'backend' },
    { id: 't2', title: '正在写的', status: 'doing', who: 'backend', formation: '单挑' },
    { id: 't3', title: '审一遍', status: 'todo', who: 'reviewer' },
    { id: 't4', title: '要你定的', status: 'todo', who: 'user' },
    { id: 't5', title: '加个按钮', status: 'todo', who: 'frontend' },
  ],
  乙: [{ id: 't1', title: '早做完的', status: 'done', who: 'backend' }],
  丙: [
    { id: 't1', title: '做到一半停了', status: 'blocked', who: 'backend', jobs: ['cx-1222-160000-ab12'] },
    { id: 't2', title: '还没动过就卡住', status: 'blocked', who: 'backend' },
  ],
};
const DATA = {
  enabled: true,
  formations: [{ name: '单挑', steps: ['write'] }, { name: '写审改', steps: ['write', 'review', 'fix'] }],
  seats: {
    writer: { role: 'backend', name: '后端大师', engine: 'codex', model: 'gpt-6.3-astra' },
    reviewer: { role: 'reviewer', name: '审查官', engine: 'claude', model: 'claude-opus-5-6' },
  },
  runs: [],
  totals: { 单挑: { done: 0, avgFresh: null }, 写审改: { done: 0, avgFresh: null } },
};
const LIVE = {
  id: 'run-1222-160000-ab12', project: '甲', taskId: 't2', taskTitle: '正在写的', formation: '写审改', status: 'running', reason: null,
  started: '2026-12-22T08:00:00.000Z', ended: null, maxTokens: 3000000, checks: ['全套测试'],
  seats: { writer: { role: '后端大师' }, reviewer: { role: '审查官' } },
  steps: [
    { step: 1, seat: 'writer', jobId: 'cx-1', last: 'cx-1', state: 'done', note: null, engine: 'codex', cover: false },
    { step: 2, seat: 'reviewer', jobId: 'cc-2', last: 'cc-2', state: 'running', note: null, engine: 'claude', cover: false },
    { step: 3, seat: 'writer', jobId: null, last: null, state: 'planned', note: null, engine: null, cover: false },
  ],
  cost: { fresh: 820000, cached: 9100000, jobs: 2, running: 1, unmetered: 0, byStep: [] },
  receipt: null,
};
const SOLO = {
  ...LIVE, id: 'run-1222-140000-cd34', project: '乙', taskId: 't7', taskTitle: '修登录页', formation: '单挑', status: 'done',
  started: '2026-12-22T06:00:00.000Z', ended: '2026-12-22T06:12:03.000Z', steps: LIVE.steps.slice(0, 1),
  cost: { fresh: 300000, cached: 0, jobs: 1, running: 0, unmetered: 0, byStep: [] }, receipt: { look: [] },
};
// 审的人没返回结果，停在半路；那件任务后来删掉了
const STUCK = {
  ...LIVE, id: 'run-1222-120000-ef56', taskId: 't6', taskTitle: null, status: 'blocked', reason: '审查两次都没返回结果',
  started: '2026-12-22T04:00:00.000Z', ended: '2026-12-22T04:30:00.000Z',
  steps: [LIVE.steps[0], { ...LIVE.steps[1], state: 'failed', note: '没返回结果' }, LIVE.steps[2]], cost: { ...LIVE.cost, running: 0, unmetered: 1 },
};
const withRuns = (...runs) => ({ ...DATA, runs });

const okJson = (body) => ({ ok: true, status: 200, json: async () => body });
const badJson = (status, error) => ({ ok: false, status, json: async () => ({ error }) });
const settle = async () => {
  for (let i = 0; i < 6; i++) await new Promise((r) => setImmediate(r));
};

// data：/api/formations 这次回什么，null 是没有这个接口（404），中途改 state.data 就换；state.fail 写了字，保存就报这个错。
// saved 记下发了什么，went() 是页面叫别处去做的事（看任务、刷新、打开设置、新建项目）
function pageHarness({ data = DATA, projects = PROJECTS, current = '甲' } = {}) {
  const asked = [];
  const saved = [];
  const state = { data, fail: '' };
  const copy = (v) => JSON.parse(JSON.stringify(v));
  const h = createHarness({
    files: ['app.js', 'monitor.js', 'runs.js', 'formations.js'],
    fetchImpl: async (url, opts = {}) => {
      const u = decodeURIComponent(String(url));
      if (opts.method === 'POST') {
        saved.push([u, JSON.parse(opts.body)]);
        return state.fail ? badJson(400, state.fail) : okJson({});
      }
      asked.push(u);
      if (u === '/api/formations') return state.data ? okJson(copy(state.data)) : badJson(404, '没有这个接口');
      return okJson({ type: 'code', tasks: copy(TASKS[/^\/api\/projects\/(.+)\/tasks$/.exec(u)[1]]) });
    },
  });
  h.run(`
    globalThis.clock = ${NOW_MS};
    Date.now = () => clock;
    S.roles = ${JSON.stringify(ROLES)};
    S.roleAvatars = ${JSON.stringify(ROLE_AVATARS)};
    S.projects = ${JSON.stringify(projects)};
    current = ${JSON.stringify(current)};
    globalThis.went = [];
    goTo = (to) => went.push(to);
    refresh = () => went.push('刷新');
    openNewProject = () => went.push('新建项目');
    window.openSettings = async () => went.push('打开设置');
  `);
  const page = h.$('fmBody');
  const all = (sel, root = page) => root.querySelectorAll(sel);
  const texts = (sel, root) => all(sel, root).map(h.textOf);
  return Object.assign(h, {
    asked, saved, state, page, all, texts,
    dlg: h.$('formationDlg'),
    went: () => JSON.parse(h.run('JSON.stringify(went)')),
    reads: () => asked.filter((u) => u === '/api/formations').length,
    text: (sel, root = page) => h.textOf(root.querySelector(sel)),
    button: (text, root) => all('button', root).find((b) => h.textOf(b) === text),
    card: (name) => all('.fm-card').find((b) => h.textOf(b.querySelector('b')) === name),
    // 按下的是哪张阵型卡；台上每个人写的字；台上用的是哪几张图
    on: () => all('.fm-card').filter((b) => b.getAttribute('aria-pressed') === 'true').map((b) => h.textOf(b.querySelector('b'))).join(),
    cast: () => texts('.fm-who'),
    figs: () => all('.fig').map((el) => el.children[0]?.src),
    open: async () => {
      h.$('formationsBtn').fire('click');
      await settle();
    },
    // 页面过了 ms 毫秒又刷新一次
    tick: async (ms) => {
      h.run(`clock += ${ms}; views.formations.update()`);
      await settle();
    },
  });
}

test('左边栏点「阵型」进得来；中控重启、页面重新载入后还回到这一页；骨架和脚本都挂上了', async () => {
  const h = pageHarness();
  await h.open();
  assert.equal(h.run('page'), 'formations');
  assert.deepEqual(['formationsView', 'overviewView', 'projectView'].map((id) => h.$(id).hidden), [false, true, true]);
  assert.ok(h.$('formationsBtn').classList.contains('on'));
  h.run('saveForReload()');
  assert.equal(JSON.parse(h.run('JSON.stringify(takeResume())')).page, 'formations');
  assert.ok(h.run("RESUME_PAGES.includes('formations')"));

  const html = read('index.html');
  assert.match(html, /id="formationsView" hidden>[\s\S]*?<h1>阵型<\/h1>[\s\S]*?id="fmBody"/);
  assert.match(html, /<dialog id="formationDlg"[^>]*aria-labelledby="fmDlgTitle"/);
  assert.match(html, /<link rel="stylesheet" href="\/formations\.css"/);
  const order = ['app', 'monitor', 'runs', 'formations'].map((f) => html.indexOf(`<script src="/${f}.js">`));
  assert.ok(order.every((at, i) => at > (order[i - 1] ?? 0)), '要排在它用到的几个脚本后面');
});

test('选阵型：后台名单里有的能选，别的写「还没开放」、点不了；名单里多一种，它就变成能选', async () => {
  const h = pageHarness();
  await h.open();
  const open = () => h.all('.fm-card').filter((b) => !b.disabled).map(h.textOf);
  const later = () => h.all('.fm-card').filter((b) => b.disabled);
  assert.deepEqual(open(), ['单挑 一个 AI 从头做到尾。 适合：不难的活，先用它。', '写审改 一个写，一个审，再改一次。 适合：错不起的活。']);
  assert.deepEqual(later().map(h.textOf), [
    '循环 还没开放 做完就查，不行再改。', '蜂群 还没开放 拆开一起做。', '赛马 还没开放 几家各做一份，留最好的。',
    '攻防 还没开放 一个写，一个专门挑错。', '图纸 还没开放 先画清楚，你点头再动手。',
  ]);
  assert.ok(later().every((b) => !b.listeners.click));

  h.state.data = { ...DATA, formations: [...DATA.formations, { name: '循环', steps: ['write', 'again', 'again'] }, { name: '新打法', steps: ['write', 'fix'] }] };
  await h.open();
  assert.deepEqual(open().slice(2), ['循环 做完就查，不行再改。 适合：能自动判对错的活。', '新打法 写、改']);
  assert.equal(later().length, 4);
  h.card('循环').fire('click');
  assert.deepEqual([h.on(), h.cast()], ['循环', ['写 后端大师 Codex', '再改 后端大师 Codex', '再改 后端大师 Codex']]);
});

test('没有在跑的局：台上是现在派活会上场的人，选哪种就换成哪种；刷新不跳走，没变不重画，键盘焦点不丢', async () => {
  const h = pageHarness();
  await h.open();
  assert.deepEqual([h.on(), h.text('.run-name'), h.text('.fm-where'), h.cast()], ['单挑', '单挑', '现在派活，会是他们上场', ['写 后端大师 Codex']]);

  h.card('写审改').focus();
  h.card('写审改').fire('click');
  assert.deepEqual([h.on(), h.text('.run-name'), h.cast()], ['写审改', '写审改', ['写 后端大师 Codex', '审 审查官 Claude Code', '改 后端大师 Codex']]);
  assert.deepEqual(h.figs(), ['/avatars/ai-chatgpt-backend.webp', '/avatars/ai-claude-reviewer.webp', '/avatars/ai-chatgpt-backend.webp']);
  assert.equal(h.all('.fm-arrow').length, 2, '几步之间用箭头连着');
  assert.equal(h.all('.fm-engine')[0].getAttribute('title'), 'GPT-6.3 Astra');
  assert.equal(h.doc.activeElement, h.card('写审改'));

  const parts = ['.fm-card', '.fm-step', '.fm-empty', '.fm-score'];
  const drawn = parts.map((sel) => h.page.querySelector(sel));
  await h.tick(6000);
  assert.equal(h.on(), '写审改');
  parts.forEach((sel, i) => assert.strictEqual(h.page.querySelector(sel), drawn[i], `${sel} 没变就不重画`));
  assert.equal(h.reads(), 1, '没有局在跑、什么都没变：不再问');

  // 职位表改了：重新读，台上跟着换，选中的还是写审改
  h.state.data = { ...DATA, seats: { ...DATA.seats, writer: { ...DATA.seats.writer, name: '写手' } } };
  h.run("S.rolesVersion = '改过一次'");
  await h.tick(6000);
  assert.deepEqual([h.reads(), h.on(), h.cast()[0]], [2, '写审改', '写 写手 Codex']);

  // 在别的页面时不读
  h.run("showPage('overview'); S.rolesVersion = '又改一次'");
  await h.tick(6000);
  assert.equal(h.reads(), 2);
});

test('有局在跑：不用点就是它，正在做的突出、做完的打勾、没轮到的变淡；写清项目、任务、第几步、花了多少，能点过去看任务', async () => {
  const h = pageHarness({ data: withRuns(LIVE, SOLO) });
  await h.open();
  assert.equal(h.on(), '写审改');
  assert.match(h.textOf(h.card('写审改')), /^写审改 正在跑 /);
  assert.match(h.text('.run-head'), /^写审改 正在跑 已耗时 .+ 用量 82 万，占上限 300 万的 27%$/);
  assert.equal(h.text('.fm-where'), '第 2 步，共 3 步 项目：甲 任务： 正在写的');
  assert.deepEqual(h.cast(), ['写 后端大师 Codex 做完了', '审 审查官 Claude Code 正在做', '改 后端大师 Codex 还没开始']);
  const steps = h.all('.fm-step');
  assert.deepEqual(steps.map((s) => s.className), ['fm-step is-done', 'fm-step is-running', 'fm-step is-planned']);
  assert.deepEqual(steps.map((s) => s.getAttribute('aria-current')), [null, 'step', null]);
  assert.deepEqual(h.all('.fm-st').map((s) => s.children[0].className), ['pl-mk is-ok', 'spin', 'pl-mk is-queued'], '记号形状各不同，旁边都有字');
  assert.doesNotMatch(h.textOf(h.page).replace(/Claude Code|Codex|AI/g, ''), /[a-z]/i, '不露出英文状态名、局号、路径');

  h.button('正在写的').fire('click');
  assert.deepEqual(h.went(), [{ project: '甲', view: 'flow', task: 't2' }]);

  // 在跑时隔 5 秒读一次；刚走完的先留在台上，看得到结果
  await h.tick(2100);
  assert.equal(h.reads(), 1);
  h.state.data = withRuns({ ...LIVE, status: 'done', ended: '2026-12-22T08:20:06.000Z', steps: LIVE.steps.map((s) => ({ ...s, state: 'done', engine: s.engine || 'codex' })) }, SOLO);
  await h.tick(6000);
  assert.equal(h.reads(), 2);
  assert.match(h.text('.run-head'), /^写审改 走完了 用时 20 分 6 秒 /);
  assert.equal(h.text('.fm-where'), '共 3 步 项目：甲 任务： 正在写的');
  assert.equal(h.all('.fm-step.is-done').length, 3);

  // 离开再进来：没有在跑的，回到现在会上场的人
  h.run("showPage('overview')");
  await h.open();
  assert.equal(h.text('.fm-where'), '现在派活，会是他们上场');
});

test('循环停下来：写停在最后做完的那一轮，不算还没开始的', async () => {
  const round = (step, state) => ({ ...LIVE.steps[0], step, state, ...(state === 'planned' ? { jobId: null, last: null, engine: null } : {}) });
  const loop = { ...STUCK, formation: '循环', reason: '连着 2 轮没比第 1 轮更好', steps: [round(1, 'done'), round(2, 'done'), round(3, 'done'), round(4, 'planned')] };
  const h = pageHarness({ data: withRuns(loop) });
  await h.open();
  h.all('.fm-row')[0].fire('click');
  assert.match(h.text('.fm-where'), /^停在第 3 步，共 4 步 /);
});

test('最近几局：一行一局，点一行舞台换成那一局，刷新也不跳走；停在半路的写停在第几步、为什么', async () => {
  const h = pageHarness({ data: withRuns(LIVE, SOLO, STUCK) });
  await h.open();
  const rows = () => h.all('.fm-row');
  const on = () => rows().map((b) => b.getAttribute('aria-pressed'));
  assert.deepEqual(rows().map(h.textOf), [
    '写审改 正在写的 甲 正在跑 用量 82 万 20 分钟前',
    '单挑 修登录页 乙 走完了 用量 30 万 2 小时前',
    '写审改 任务找不到了 甲 停在半路 用量 82 万（没算全） 4 小时前',
  ]);
  assert.deepEqual(on(), ['true', 'false', 'false']);

  rows()[2].focus();
  rows()[2].fire('click');
  assert.deepEqual(on(), ['false', 'false', 'true']);
  assert.match(h.text('.run-head'), /^写审改 停在半路 用时 30 分 0 秒 /);
  assert.equal(h.text('.fm-where'), '停在第 2 步，共 3 步 项目：甲 任务找不到了');
  assert.equal(h.text('.run-why'), '原因： 审查两次都没返回结果');
  assert.deepEqual(h.cast(), ['写 后端大师 Codex 做完了', '审 审查官 Claude Code 没做成', '改 后端大师 Codex 还没开始']);
  assert.deepEqual([...h.texts('.run-note'), ...h.texts('.cost-note')], ['第 2 步没做成：没返回结果', '有 1 项外派没有用量记录，没算进来']);

  // 在跑的那一局又花了：列表跟着变，正看着的不跳走，焦点还在那一行
  const [old] = rows();
  h.state.data = withRuns({ ...LIVE, cost: { ...LIVE.cost, fresh: 900000 } }, SOLO, STUCK);
  await h.tick(6000);
  assert.equal(h.textOf(rows()[0]), '写审改 正在写的 甲 正在跑 用量 90 万 20 分钟前');
  assert.notStrictEqual(rows()[0], old);
  assert.deepEqual(on(), ['false', 'false', 'true']);
  assert.equal(h.doc.activeElement, rows()[2]);

  // 换一局，阵型跟着换；点阵型卡，看这种阵型在跑的，没有就是现在会上场的人
  rows()[1].fire('click');
  assert.deepEqual([h.on(), h.text('.fm-where'), h.cast()], ['单挑', '共 1 步 项目：乙 任务： 修登录页', ['写 后端大师 Codex 做完了']]);
  h.card('写审改').fire('click');
  assert.match(h.text('.run-head'), /^写审改 正在跑 /);
  h.card('单挑').fire('click');
  await h.tick(6000);
  assert.deepEqual([h.on(), h.text('.fm-where')], ['单挑', '现在派活，会是他们上场'], '别的阵型在跑也不抢台');

  // 项目归档了：点不过去，只写名字
  h.run("S.projects = S.projects.filter((p) => p.name !== '乙')");
  rows()[1].fire('click');
  assert.equal(h.text('.fm-where'), '共 1 步 项目：乙 任务： 修登录页');
  assert.equal(h.button('修登录页'), undefined);
});

test('由别家顶上的：用实际那一家的全身像和名字，写明小时工接替；还没轮到的「改」跟着写的那位走', async () => {
  const steps = [{ ...LIVE.steps[0], last: 'gm-1', engine: 'gemini', cover: true }, ...LIVE.steps.slice(1)];
  const h = pageHarness({ data: withRuns({ ...LIVE, steps }) });
  await h.open();
  assert.deepEqual(h.cast(), ['写 后端大师 Antigravity 小时工接替 做完了', '审 审查官 Claude Code 正在做', '改 后端大师 Antigravity 小时工接替 还没开始']);
  assert.deepEqual(h.figs(), ['/avatars/ai-gemini-backend.webp', '/avatars/ai-claude-reviewer.webp', '/avatars/ai-gemini-backend.webp']);

  // 没有局、现在派活就会换人的，也一样
  const soon = pageHarness({ data: { ...DATA, seats: { ...DATA.seats, writer: { ...DATA.seats.writer, engine: 'claude', model: 'claude-opus-5-5' } } } });
  await soon.open();
  assert.deepEqual([soon.cast(), soon.figs()], [['写 后端大师 Claude Code 小时工接替'], ['/avatars/ai-claude-backend.webp']]);
});

test('在排队的不说「正在做」；现在派活要排队、位置上没有人，都写清楚', async () => {
  const h = pageHarness({ data: withRuns(LIVE) });
  h.run("S.jobs = [{ id: 'cc-2', status: 'queued', queueReason: 'pause' }]");
  await h.open();
  assert.equal(h.cast()[1], '审 审查官 Claude Code 排队中：额度暂停');
  assert.equal(h.all('.fm-step')[1].className, 'fm-step', '没有光环');

  const wait = pageHarness({ data: { ...DATA, seats: { ...DATA.seats, writer: { ...DATA.seats.writer, queued: true } } } });
  await wait.open();
  assert.equal(wait.text('.fm-where'), '现在派活要先排队，轮到了由他们上场');

  const gone = pageHarness({ data: { ...DATA, seats: { writer: null, reviewer: null } } });
  await gone.open();
  assert.deepEqual([gone.text('.fm-where'), gone.cast()], ['「写」现在没有人能上场 去团队页补上', ['写 没有人']]);
  gone.button('去团队页补上').fire('click');
  assert.equal(gone.run('page'), 'roles');
});

test('总开关关着：照样能进能看，最上面写明还没打开、带去设置的按钮；「用在任务上」点不了，写明原因', async () => {
  const h = pageHarness({ data: { ...withRuns(SOLO), enabled: false } });
  await h.open();
  const tip = h.page.querySelector('.fm-tip');
  assert.deepEqual([tip.hidden, h.textOf(tip)], [false, '自动走完还没打开 阵型可以先看，打开以后才能用在任务上。 去设置打开']);
  assert.equal(h.page.children.find((el) => !el.hidden), tip, '在最上面');
  assert.equal(h.texts('.fm-row').length, 1);
  h.card('写审改').fire('click');
  assert.equal(h.cast().length, 3);
  const use = h.button('用在任务上');
  assert.deepEqual([use.disabled, use.getAttribute('aria-describedby'), h.textOf(h.$('fmUseWhy'))],
    [true, 'fmUseWhy', '要先在设置里打开「派一次活，自己走完」，才能用在任务上。']);

  const sw = h.doc.createElement('input');
  sw.setAttribute('data-field', 'formations.enabled');
  h.$('settingsDlg').append(sw);
  h.button('去设置打开').fire('click');
  await settle();
  assert.deepEqual(h.went(), ['打开设置']);
  assert.equal(h.doc.activeElement, sw, '直接停在那个开关上');

  h.state.data = DATA;
  h.run("S.formations = ['单挑', '写审改']");
  await h.tick(6000);
  assert.deepEqual([tip.hidden, h.on(), h.button('用在任务上').disabled], [true, '写审改', false], '打开了就能用，选中的还是那个');
});

test('用在任务上：只列能选「怎么做」的，还没开工的在前；选一件保存，只写这件任务的做法，不开局', async () => {
  const h = pageHarness();
  await h.open();
  h.card('写审改').fire('click');
  assert.equal(h.textOf(h.$('fmUseWhy')), '挑一件任务，以后派这件活就按「写审改」来。这里不开局，不花额度。');
  h.button('用在任务上').fire('click');
  await settle();
  assert.equal(h.dlg.open, true);
  assert.equal(h.text('h3', h.dlg), '把「写审改」用在哪件任务上');
  assert.deepEqual(h.asked, ['/api/formations', '/api/projects/甲/tasks'], '默认是当前项目');
  const tasks = () => h.all('.fm-tasks button', h.dlg);
  assert.deepEqual(tasks().map(h.textOf), ['加个按钮 待开始 · 前端大师', '正在写的 进行中 · 后端大师 · 现在是单挑']);
  const save = h.button('保存', h.dlg);
  assert.equal(save.disabled, true, '还没挑就不能保存');

  tasks()[1].fire('click');
  assert.deepEqual(tasks().map((b) => b.getAttribute('aria-pressed')), ['false', 'true']);
  assert.equal(h.text('.fm-note', h.dlg), '这件已经开工了，这次不变，下次再派才照着走。');
  const [first] = tasks();
  first.fire('click');
  assert.strictEqual(tasks()[0], first, '挑选时不重画，列表不会跳');
  assert.deepEqual([h.text('.fm-note', h.dlg), save.disabled], ['', false]);

  save.fire('click');
  save.fire('click');
  await settle();
  assert.deepEqual(h.saved, [['/api/projects/甲/tasks/t5', { formation: '写审改' }]], '连点两下也只存一次，别的什么都不发');
  assert.deepEqual(h.$('toasts').children.map(h.textOf), ['「加个按钮」定好了：写审改']);
  assert.equal(h.dlg.open, false);
  assert.deepEqual(h.went(), ['刷新']);
});

test('用在任务上：做到一半停了的，提醒跟项目经理说一声；没动过的不用', async () => {
  const h = pageHarness({ projects: [{ name: '丙', state: 'idle', dir: '/tmp/c' }], current: '丙' });
  await h.open();
  h.button('用在任务上').fire('click');
  await settle();
  const [half, idle] = h.all('.fm-tasks button', h.dlg);
  half.fire('click');
  assert.equal(h.text('.fm-note', h.dlg), '这件之前做到一半停了。定好以后跟项目经理说一声，让它重新开。');
  idle.fire('click');
  assert.equal(h.text('.fm-note', h.dlg), '');
});

test('用在任务上：没选项目先选，没有能用的任务、没有项目都说得清下一步；没存上写明原因，还能再存', async () => {
  const h = pageHarness({ current: null });
  await h.open();
  h.button('用在任务上').fire('click');
  await settle();
  const select = h.dlg.querySelector('select');
  const choose = async (name) => {
    select.value = name;
    select.fire('change');
    await settle();
  };
  assert.deepEqual(h.texts('option', h.dlg), ['先选一个项目', '甲', '乙']);
  assert.equal(h.text('.fm-empty', h.dlg), '先在上面选一个项目。');
  assert.equal(h.asked.length, 1, '没选项目就不去读任务');
  await choose('乙');
  assert.equal(h.text('.fm-empty', h.dlg), '「乙」里没有能用的任务：要还没做完、负责人是写代码的职位。先在任务图里加一件，或者换个项目。');
  await choose('甲');
  h.all('.fm-tasks button', h.dlg)[0].fire('click');

  h.state.fail = '任务图正忙，稍后再试';
  h.button('保存', h.dlg).fire('click');
  await settle();
  assert.deepEqual([h.text('.form-error', h.dlg), h.dlg.open], ['任务图正忙，稍后再试', true]);
  h.state.fail = '';
  h.button('保存', h.dlg).fire('click');
  await settle();
  assert.deepEqual([h.saved.at(-1), h.dlg.open], [['/api/projects/甲/tasks/t5', { formation: '单挑' }], false]);

  // 「取消」只关掉，什么都不存
  h.button('用在任务上').fire('click');
  await settle();
  h.button('取消', h.dlg).fire('click');
  assert.deepEqual([h.dlg.open, h.saved.length], [false, 2]);

  const none = pageHarness({ projects: [], current: null });
  await none.open();
  none.button('用在任务上').fire('click');
  assert.equal(none.text('.dlg-text', none.dlg), '还没有项目。先建一个，加上要做的任务，再回来选怎么打。');
  none.button('新建项目', none.dlg).fire('click');
  assert.deepEqual([none.dlg.open, none.went()], [false, ['新建项目']]);
});

test('没有局、没读到：页面不空、不报错，说得清下一步；没读到的 1 分钟内不再问，点「重试」马上再读', async () => {
  const h = pageHarness();
  await h.open();
  assert.equal(h.text('.fm-list'), '还没有开过局。点下面的「用在任务上」挑一件活，再跟项目经理说开工，就会照着走。');
  const off = pageHarness({ data: { ...DATA, enabled: false } });
  await off.open();
  assert.equal(off.text('.fm-list'), '还没有开过局。先打开「派一次活，自己走完」，再把阵型用在任务上。');

  // 页面更新了、后台还没重开过：没有这个接口
  const old = pageHarness({ data: null });
  await old.open();
  assert.deepEqual(old.page.children.filter((el) => !el.hidden).map(old.textOf), ['没读到阵型：中控更新过了，重新打开中控就能看到 重试']);
  for (let i = 0; i < 4; i++) await old.tick(6000);
  assert.equal(old.reads(), 1);
  old.state.data = DATA;
  old.button('重试').fire('click');
  await settle();
  assert.deepEqual([old.page.querySelector('.fm-state').hidden, old.cast()], [true, ['写 后端大师 Codex']]);

  // 读到过、后来没读到：上次的还留着
  old.state.data = null;
  await old.open();
  assert.equal(old.text('.fm-state'), '没读到最新的，下面是上次的。 重试');
  assert.deepEqual(old.cast(), ['写 后端大师 Codex']);
});

test('战绩：只写真实的数，固定写「还没攒够」，不下结论，不写做对率', async () => {
  const h = pageHarness({ data: { ...DATA, formations: [...DATA.formations, { name: '循环', steps: ['write'] }], totals: { 单挑: { done: 3, avgFresh: 820000 }, 写审改: { done: 1, avgFresh: null } } } });
  await h.open();
  assert.deepEqual(h.texts('.fm-score li'), ['单挑 走完 3 局，平均一局用量 82 万', '写审改 走完 1 局，用量记录不全，算不出平均', '循环 还没走完过']);
  const note = '还没攒够，现在看不出哪种更好';
  const text = h.textOf(h.page);
  assert.ok(text.includes(note));
  assert.doesNotMatch(text.replace(note, ''), /更好|更省|做对|%/);
});

test('别处写来的字里有尖括号：原样当文字放，不变成页面元素', async () => {
  const bad = '<img src=x onerror=alert(1)><script>alert(2)</script>';
  const h = pageHarness({ data: withRuns({ ...STUCK, project: bad, taskTitle: bad, reason: bad, formation: bad }) });
  await h.open();
  h.all('.fm-row')[0].fire('click');
  for (const sel of ['.run-name', '.fm-where', '.run-why', '.fm-row']) assert.ok(h.text(sel).includes(bad), sel);
  assert.deepEqual(h.page.all().filter((el) => el.tagName === 'SCRIPT' || (el.tagName === 'IMG' && !el.src.startsWith('/avatars/'))), []);

  const js = read('formations.js').replace(/^\s*\/\/.*$/gm, '');
  assert.doesNotMatch(js, /innerHTML|outerHTML|insertAdjacentHTML/);
  assert.doesNotMatch(js, /setInterval|setTimeout/, '跟着页面的刷新走，不另起定时器');
});

test('样式：只用现有的颜色变量，不写死颜色；不加会动的效果', () => {
  const css = read('formations.css').replace(/\/\*[\s\S]*?\*\//g, '');
  assert.doesNotMatch(css, /#[0-9a-f]{3,8}\b|\b(?:rgb|hsl)a?\(/i);
  assert.doesNotMatch(css, /animation|transition|backdrop-filter/);
  // --fm-w 是舞台上一个人多宽，在这个文件里定；--eng 是那一家的颜色，formations.js 从 ENGINE_COLOR 拿
  const known = new Set(['--fm-w', '--eng', ...[...read('style.css').matchAll(/(--[\w-]+)\s*:/g)].map((m) => m[1])]);
  assert.deepEqual([...css.matchAll(/var\((--[\w-]+)/g)].map((m) => m[1]).filter((name) => !known.has(name)), []);
});
