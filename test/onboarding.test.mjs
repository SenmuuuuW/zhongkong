// 新手引导：无 setup 降级、总览三步上手与 4 格演示、没装/没登录展示、例子带入新建弹窗、先不看与设置重看、
// 项目页「去跟项目经理说」（成功与失败手动三步）、老用户静默、每页小提示一次一条且看过不再出、点一下就装和登录。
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
  files = ['app.js', 'monitor.js', 'member.js', 'now.js', 'team-switch.js', 'onboarding.js', 'overview.js', 'settings.js'],
  fetchImpl,
  local = {},
  session = {},
  reducedMotion = false,
  platform = '',
} = {}) {
  const camel = (s) => s.replace(/-([a-z])/g, (_, c) => c.toUpperCase());
  const ids = new Map();

  function matchPart(el, part) {
    const tagM = /^[a-z]+/i.exec(part);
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
      this.offsetWidth = 320;
      this.offsetHeight = 200;
      this.scrollTop = 0;
      this.scrollHeight = 0;
      this.scrolled = false;
      this.selectionStart = 0;
      this.selectionEnd = 0;
    }
    get isConnected() {
      return !!this._root || !!this.parentNode?.isConnected;
    }
    get childElementCount() {
      return this.children.filter((c) => c instanceof El).length;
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
    hasAttribute(k) {
      return this.hasAttr(k);
    }
    addEventListener(type, fn) {
      (this.listeners[type] ||= []).push(fn);
    }
    fire(type, ev = {}) {
      for (const fn of this.listeners[type] || []) fn({ target: this, currentTarget: this, preventDefault() {}, stopPropagation() {}, ...ev });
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
    replaceChildren(...kids) {
      for (const k of this.children) {
        if (!(k instanceof El)) continue;
        k.dropFocus();
        k.parentNode = null;
      }
      this.children = [];
      this.append(...kids);
    }
    remove() {
      if (this.parentNode) {
        this.dropFocus();
        this.parentNode.children = this.parentNode.children.filter((c) => c !== this);
      }
      this.parentNode = null;
    }
    // 浏览器里节点一离开页面（搬家也算）就丢焦点
    dropFocus() {
      if (doc.activeElement && this.contains(doc.activeElement)) doc.activeElement = null;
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
    focus() {
      doc.activeElement = this;
    }
    blur() {
      if (doc.activeElement === this) doc.activeElement = null;
    }
    select() {}
    setSelectionRange(start, end) {
      this.selectionStart = start;
      this.selectionEnd = end;
    }
    getBoundingClientRect() {
      return { width: 200, height: 32, left: 40, top: 60, right: 240, bottom: 92 };
    }
    getClientRects() {
      return this.hidden ? [] : [this.getBoundingClientRect()];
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
        const folder = new El('input');
        const name = new El('input');
        const idea = new El('textarea');
        el.elements = { folder, name, idea };
        el.reset = () => {
          folder.value = '';
          name.value = '';
          idea.value = '';
        };
      }
      ids.set(id, el);
    }
    return ids.get(id);
  };

  // 预建 4 个有小提示的页面卡片头部，测试提示条插在 .card-head 下面
  for (const cid of ['overviewView', 'projectView', 'rolesView', 'meetingView', 'reportView']) {
    const card = ensureId(cid, 'section');
    const head = new El('header');
    head.className = 'card-head';
    card.append(head);
  }
  ensureId('rolesView').append(ensureId('teamSwitchBar'));
  ensureId('obGlobalBanner').hidden = true;

  const body = new El('body');
  body._root = true;
  const docEl = new El('html');
  if (platform) docEl.dataset.platform = platform;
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

  // 可控假定时器：推进时间以测试 4 秒完成收起、6 秒演示步骤
  let nowMs = 0;
  let nextTimerId = 1;
  const timers = new Map();
  const fakeSetTimeout = (fn, ms = 0) => {
    const id = nextTimerId++;
    timers.set(id, { at: nowMs + Math.max(0, Number(ms) || 0), fn });
    return id;
  };
  const fakeClearTimeout = (id) => {
    timers.delete(id);
  };
  const advanceTimers = (ms) => {
    const target = nowMs + ms;
    while (true) {
      let earliest = null;
      for (const [id, t] of timers.entries()) {
        if (t.at <= target && (!earliest || t.at < earliest.at)) earliest = { id, ...t };
      }
      if (!earliest) break;
      timers.delete(earliest.id);
      nowMs = earliest.at;
      earliest.fn();
    }
    nowMs = target;
  };

  // 每秒走一次的那种（计时）：不自己跑，测试里用 tick() 走一秒
  const intervals = [];
  const tick = () => {
    for (const x of intervals) if (x.ms === 1000) x.fn();
  };

  const copied = [];
  const localStore = memoryStorage(local);
  const sessionStore = memoryStorage(session);
  const defaultFetch = async () => ({ ok: true, status: 200, json: async () => ({ now: Date.now(), tasks: { blocked: [], doing: [], done: [] }, events: [], context: [] }) });

  const ctx = vm.createContext({
    document: doc,
    Node: El,
    CSS: { escape: (x) => String(x) },
    navigator: {
      userAgent: '',
      clipboard: {
        writeText: async (txt) => {
          copied.push(txt);
        },
      },
    },
    localStorage: localStore,
    sessionStorage: sessionStore,
    location: { hash: '', pathname: '/', search: '' },
    innerWidth: 1280,
    innerHeight: 800,
    fetch: fetchImpl || defaultFetch,
    URLSearchParams,
    matchMedia: (q) => ({ matches: reducedMotion && String(q).includes('prefers-reduced-motion') }),
    ResizeObserver: class ResizeObserver { observe() {} },
    MutationObserver: class MutationObserver { observe() {} },
    setTimeout: fakeSetTimeout,
    clearTimeout: fakeClearTimeout,
    setInterval: (fn, ms) => intervals.push({ fn, ms }),
    clearInterval() {},
    requestAnimationFrame: (fn) => (fn(), 0),
    cancelAnimationFrame() {},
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
    copied,
    advanceTimers,
    tick,
    $: ensureId,
    textOf,
    run: (code) => vm.runInContext(code, ctx),
  };
}

const sampleCfg = {
  notify: { mac: true, jobs: true, claudeDone: false, quiet: { enabled: false, from: '22:00', to: '08:00' } },
  sidebar: { enabled: true },
  failover: { warnAt: 85, enabled: true, cooldownMin: 60, order: ['claude', 'codex', 'gemini'], writeOrder: ['gemini', 'codex', 'claude'] },
  pause: { threshold: 90 },
  projects: { ignore: [] },
  research: { webFetchDomains: [] },
  watchdog: { mainSilentMin: 30, jobSilentMin: 30, permissionRemindMin: 10 },
};

const flush = () => new Promise((r) => setTimeout(r, 15));

test('index.html 按要求顺序引入 onboarding.css 与 onboarding.js', () => {
  const html = fs.readFileSync(path.join(PUBLIC, 'index.html'), 'utf8');
  const ovCss = html.indexOf('/overview.css');
  const obCss = html.indexOf('/onboarding.css');
  const obJs = html.indexOf('/onboarding.js');
  const ovJs = html.indexOf('/overview.js');
  assert.ok(ovCss >= 0 && obCss > ovCss, 'onboarding.css 应在 overview.css 后面');
  assert.ok(obJs >= 0 && ovJs > obJs, 'onboarding.js 应在 overview.js 前面');
  assert.match(html, /id="obGlobalBanner"/);
});

test('没有 S.setup 时整块引导不出现，页面照旧能用', async () => {
  const fetchImpl = async (url) => {
    if (String(url) === '/api/config') return { ok: true, status: 200, json: async () => ({ config: sampleCfg, defaults: sampleCfg }) };
    return { ok: true, status: 200, json: async () => ({ now: Date.now(), tasks: { blocked: [], doing: [], done: [] }, events: [], context: [] }) };
  };
  const h = createHarness({ fetchImpl });
  const { run, $, doc, textOf } = h;

  run(`
    S.roles = [{ id: 'pm', name: '项目经理', engine: 'claude', mode: 'self', main: true }];
    S.projects = [];
    page = 'overview';
    window.onboarding.sync();
    views.overview.update();
  `);
  await flush();

  // 总览退回原来的「还没有项目」
  assert.equal($('ovBody').querySelector('.ob-card'), null);
  assert.match(textOf($('ovBody')), /还没有项目/);
  // 顶栏无 Claude 提示
  assert.equal($('obGlobalBanner').hidden, true);
  // 团队页三家无「没装 / 没登录」小标签
  run("teamSwitch.renderBar($('teamSwitchBar'));");
  assert.equal($('teamSwitchBar').querySelector('.ob-eng-tag'), null);
  // 项目页「未运行」退回原「下一步」提示，无「去跟项目经理说」按钮
  run(`
    S.projects = [{ name: '甲', dir: '/tmp/a', state: 'off' }];
    current = '甲';
    page = 'project';
    views.now.show();
  `);
  await flush();
  assert.equal($('nowBody').querySelector('.ob-open-claude'), null);
  assert.match(textOf($('nowBody')), /下一步：/);
  assert.equal($('nowBody').querySelectorAll('[data-block]').length, 0, '从没开过工：只有「下一步」那一块');
  // 页面小提示不出现
  run("showPage('roles'); showPage('meeting'); showPage('report');");
  assert.equal(doc.querySelectorAll('.ob-page-tip').length, 0);
  // 设置页不出现新手引导行
  await run("openSettings('prefs')");
  await flush();
  assert.equal($('settingsPrefs').querySelector('.ob-settings-sec'), null);
});

test('三步依次展开、没装/没登录展示（总览 + 团队页 + 全局顶栏）、三步做完 4 秒后收走', async () => {
  const posts = [];
  let currentSetup = {
    engines: {
      claude: { state: 'missing', version: '', checkedAt: 1, fix: { text: '还没装 Claude Code', command: 'npm i -g @anthropic-ai/claude-code', url: '' } },
      codex: { state: 'missing', version: '', checkedAt: 1, fix: { text: '还没装 Codex 命令行', command: 'npm install -g @openai/codex', url: '' } },
      gemini: { state: 'signed-out', version: '1.2.0', checkedAt: 1, fix: { text: '还没登录 Antigravity', command: 'agy login', url: '' } },
    },
    steps: { claude: false, project: false, talk: false },
    done: false,
    dismissed: false,
    tips: [],
  };
  const fetchImpl = async (url, opts = {}) => {
    const u = String(url);
    if (opts.method === 'POST') {
      posts.push({ url: u, body: opts.body ? JSON.parse(opts.body) : null });
      if (u === '/api/setup/check') {
        currentSetup = {
          ...currentSetup,
          engines: { ...currentSetup.engines, claude: { state: 'ready', version: '2.1.0', checkedAt: 2, fix: null } },
          steps: { claude: true, project: false, talk: false },
        };
        return { ok: true, status: 200, json: async () => currentSetup };
      }
      return { ok: true, status: 200, json: async () => ({ ok: true }) };
    }
    return { ok: true, status: 200, json: async () => ({ now: Date.now(), tasks: { blocked: [], doing: [], done: [] } }) };
  };
  const h = createHarness({ fetchImpl });
  const { run, $, textOf, advanceTimers } = h;

  run(`
    S.roles = [{ id: 'pm', name: '项目经理', engine: 'claude', mode: 'self', main: true }];
    S.projects = [];
    S.setup = ${JSON.stringify(currentSetup)};
    page = 'overview';
    window.onboarding.sync();
    views.overview.update();
  `);
  await flush();

  // 第 1 步展开，其余折叠；显示没装文案、命令与副说明；全局顶栏显示 Claude 未连上
  const card = $('ovBody').querySelector('.ob-card');
  assert.ok(card, '应显示三步上手卡片');
  assert.match(textOf(card), /三步，派出第一件事/);
  assert.equal(card.querySelectorAll('.ob-step-body').length, 1, '同一时间只有当前步展开');
  assert.ok(card.querySelector('[data-ob-step="claude"]').classList.contains('is-active'));
  assert.match(textOf(card), /还没装 Claude Code/);
  assert.match(textOf(card), /npm i -g @anthropic-ai\/claude-code/);
  assert.match(textOf(card), /Codex、Antigravity、WorkBuddy 可以以后再接/);
  // 总览上卡片正说着同一件事，顶上不重复；去别的页面才出现
  assert.equal($('obGlobalBanner').hidden, true);
  run("page = 'roles'; window.onboarding.onRoute();");
  assert.equal($('obGlobalBanner').hidden, false);
  assert.match(textOf($('obGlobalBanner')), /Claude Code 还没连上，项目经理开不了工/);

  // 团队页三家状态标签与弹层：codex 没装、gemini 没登录；点「怎么接上」展开修复命令和重新检查
  run("page = 'roles'; teamSwitch.renderBar($('teamSwitchBar'));");
  const bar = $('teamSwitchBar');
  const codexCap = bar.querySelector('[data-engine="codex"]');
  const geminiCap = bar.querySelector('[data-engine="gemini"]');
  assert.match(textOf(codexCap), /没装/);
  assert.match(textOf(codexCap), /怎么接上/);
  assert.match(textOf(geminiCap), /没登录/);
  codexCap.querySelector('.ob-eng-how').fire('click');
  const pop = $('teamSwitchPop');
  assert.equal(pop.hidden, false);
  assert.match(textOf(pop), /还没装 Codex 命令行/);
  assert.match(textOf(pop), /npm install -g @openai\/codex/);
  assert.match(textOf(pop), /重新检查/);

  // 回到总览，点第 1 步「重新检查」→ Claude 就绪 → 自动进到第 2 步，顶栏消失
  run("page = 'overview'; views.overview.rerender();");
  const recheckBtn = $('ovBody').querySelectorAll('button').find((b) => textOf(b).includes('重新检查'));
  recheckBtn.fire('click');
  await flush();
  assert.ok(posts.some((p) => p.url === '/api/setup/check'));
  assert.equal($('obGlobalBanner').hidden, true, 'Claude 连上后全局顶栏应消失');
  const step1 = $('ovBody').querySelector('[data-ob-step="claude"]');
  const step2 = $('ovBody').querySelector('[data-ob-step="project"]');
  assert.ok(step1.classList.contains('is-done'));
  assert.match(textOf(step1), /已连上/);
  assert.ok(step2.classList.contains('is-active'));
  assert.equal($('ovBody').querySelectorAll('.ob-step-body').length, 1);

  // 第 2 步完成 → 自动展开第 3 步
  run(`
    S.projects = [{ name: '记账小网页', dir: '/tmp/book', desc: '做一个记账小网页', state: 'off' }];
    S.setup.steps.project = true;
    window.onboarding.sync();
    views.overview.update();
  `);
  const step3 = $('ovBody').querySelector('[data-ob-step="talk"]');
  assert.ok($('ovBody').querySelector('[data-ob-step="project"]').classList.contains('is-done'));
  assert.ok(step3.classList.contains('is-active'));
  assert.match(textOf(step3), /去跟项目经理说/);
  assert.match(textOf(step3), /第一句可以这样说/);
  // 刚建好、没说过话：标题直接说下一步；说过话的用原来的说法
  assert.match(run("window.onboarding.offTitle(S.projects[0])"), /跟项目经理说一句就开工/);
  assert.equal(run("window.onboarding.offTitle({ name: '乙', state: 'off', since: 1 })"), '');

  // 第 3 步完成 → 变成一行完成横条，4 秒后自己收走
  run(`
    S.setup.steps.talk = true;
    S.setup.done = true;
    window.onboarding.sync();
    views.overview.update();
  `);
  assert.ok($('ovBody').querySelector('.ob-done-banner'), '三步做完应换成完成横条');
  assert.match(textOf($('ovBody')), /上手完成，剩下的交给项目经理/);
  advanceTimers(4100);
  assert.equal($('ovBody').querySelector('.ob-done-banner'), null, '约 4 秒后完成横条应自己收走');
  assert.equal($('ovBody').querySelector('.ob-card'), null);
});

test('3 个例子能带进新建项目弹窗，并原地展开「看看它怎么干活」4 格演示（含减少动态效果）', async () => {
  const setup = {
    engines: { claude: { state: 'ready', version: '2.1.0', checkedAt: 1, fix: null }, codex: { state: 'unknown', version: '', checkedAt: 1, fix: null }, gemini: { state: 'unknown', version: '', checkedAt: 1, fix: null } },
    steps: { claude: true, project: false, talk: false },
    done: false,
    dismissed: false,
    tips: [],
  };

  // 普通模式：点例子填好名字和想法；点「看看它怎么干活」依次亮起
  const h = createHarness();
  const { run, $, textOf, advanceTimers } = h;
  run(`
    S.roles = [
      { id: 'pm', name: '项目经理', engine: 'claude', mode: 'self', main: true },
      { id: 'designer', name: '设计师', engine: 'gemini', mode: 'plan' },
      { id: 'frontend', name: '前端大师', engine: 'codex', mode: 'write' },
      { id: 'reviewer', name: '审查官', engine: 'codex', mode: 'review' },
    ];
    S.setup = ${JSON.stringify(setup)};
    page = 'overview';
    window.onboarding.sync();
    views.overview.update();
  `);
  await flush();

  const exBtns = $('ovBody').querySelectorAll('.ob-example-btn');
  assert.equal(exBtns.length, 3);
  assert.deepEqual(
    exBtns.map((b) => b.textContent),
    ['做一个记账小网页', '写一条产品介绍短视频的脚本', '整理一份租房对比表'],
  );

  exBtns[0].fire('click');
  assert.equal($('newProjectDlg').open, true);
  assert.equal($('newProjectForm').elements.name.value, '记账小网页');
  assert.match($('newProjectForm').elements.idea.value, /记账小网页/);

  // 演示默认收起、不自动播放；点开后从第 1 格依次亮到第 4 格
  assert.equal($('ovBody').querySelector('.ob-demo-box'), null);
  const toggle = $('ovBody').querySelector('.ob-demo-toggle');
  toggle.fire('click');
  const demo = $('ovBody').querySelector('.ob-demo-box');
  assert.ok(demo);
  assert.match(textOf(demo), /这是演示/);
  assert.equal(demo.querySelectorAll('.ob-demo-panel.lit').length, 1);
  advanceTimers(1500);
  assert.equal(demo.querySelectorAll('.ob-demo-panel.lit').length, 2);
  advanceTimers(3000);
  assert.equal(demo.querySelectorAll('.ob-demo-panel.lit').length, 4);

  // 减少动态效果：点开立刻 4 格全亮
  const h2 = createHarness({ reducedMotion: true });
  h2.run(`
    S.roles = [{ id: 'pm', name: '项目经理', engine: 'claude', mode: 'self', main: true }];
    S.setup = ${JSON.stringify(setup)};
    page = 'overview';
    window.onboarding.sync();
    views.overview.update();
  `);
  await flush();
  h2.$('ovBody').querySelector('.ob-demo-toggle').fire('click');
  assert.equal(h2.$('ovBody').querySelectorAll('.ob-demo-panel.lit').length, 4, '减少动态效果时 4 格应直接全部亮起');
});

test('「先不看」收起并提示，在设置里「重新看一遍」可找回（含已 done 用户重看）', async () => {
  const posts = [];
  const fetchImpl = async (url, opts = {}) => {
    const u = String(url);
    if (u === '/api/config') return { ok: true, status: 200, json: async () => ({ config: sampleCfg, defaults: sampleCfg }) };
    if (opts.method === 'POST') {
      posts.push({ url: u, body: opts.body ? JSON.parse(opts.body) : null });
      return { ok: true, status: 200, json: async () => ({ ok: true }) };
    }
    return { ok: true, status: 200, json: async () => ({ now: Date.now(), tasks: { blocked: [], doing: [], done: [] } }) };
  };
  const h = createHarness({ fetchImpl });
  const { run, $, textOf } = h;

  run(`
    S.roles = [{ id: 'pm', name: '项目经理', engine: 'claude', mode: 'self', main: true }];
    S.setup = {
      engines: { claude: { state: 'ready' }, codex: { state: 'ready' }, gemini: { state: 'ready' } },
      steps: { claude: true, project: false, talk: false },
      done: false,
      dismissed: false,
      tips: ['roles'],
    };
    page = 'overview';
    window.onboarding.sync();
    views.overview.update();
  `);
  await flush();

  // 点「先不看」
  $('ovBody').querySelector('.ob-dismiss').fire('click');
  await flush();
  assert.equal($('ovBody').querySelector('.ob-card'), null);
  assert.match(textOf($('toasts')), /可以在设置里重新打开/);
  assert.ok(posts.some((p) => p.url === '/api/setup/dismiss' && p.body?.dismissed === true));

  // 在设置里点「重新看一遍」：清掉 dismissed 和 tips，回到总览显示卡片
  posts.length = 0;
  run("showPage('roles');");
  await run("openSettings('prefs')");
  await flush();
  const reopenBtn = $('settingsPrefs').querySelector('.ob-settings-sec button');
  assert.equal(reopenBtn.textContent, '重新看一遍');
  reopenBtn.fire('click');
  await flush();
  assert.equal($('settingsDlg').open, false);
  assert.equal(run('page'), 'overview');
  assert.ok(posts.some((p) => p.url === '/api/setup/dismiss' && p.body?.dismissed === false));
  assert.ok(posts.some((p) => p.url === '/api/setup/tips' && p.body?.reset === true));
  assert.ok($('ovBody').querySelector('.ob-card'), '重新看一遍后总览应重新显示三步卡片');

  // 已经 done 的老用户，在设置点「重新看一遍」：卡片显示三步全打勾 + 看看它怎么干活
  run(`
    S.projects = [{ name: '甲', dir: '/tmp/a', state: 'idle' }];
    S.setup = {
      engines: { claude: { state: 'ready' }, codex: { state: 'ready' }, gemini: { state: 'ready' } },
      steps: { claude: true, project: true, talk: true },
      done: true,
      dismissed: false,
      tips: ['flow', 'roles'],
    };
    window.onboarding.sync();
  `);
  await run("openSettings('prefs')");
  await flush();
  $('settingsPrefs').querySelector('.ob-settings-sec button').fire('click');
  await flush();
  const card = $('ovBody').querySelector('.ob-card');
  assert.ok(card, '已 done 用户重看时应显示卡片');
  assert.equal(card.querySelectorAll('.ob-step.is-done').length, 3, '三步都应打勾');
  assert.ok(card.querySelector('.ob-demo-toggle'), '应带「看看它怎么干活」按钮');
});

test('项目页「去跟项目经理说」：打开成功提示、打开失败展开三步手动做法、首次与已聊过项目区分', async () => {
  let shouldFail = false;
  const openBodies = [];
  const fetchImpl = async (url, opts = {}) => {
    const u = String(url);
    if (opts.method === 'POST' && u.endsWith('/open-claude')) {
      if (shouldFail) {
        return { ok: false, status: 400, json: async () => ({ error: '没找到 Claude 桌面软件，先下载安装', url: 'https://claude.ai/download', dir: '/Users/me/General/记账小网页' }) };
      }
      openBodies.push(JSON.parse(opts.body));
      return { ok: true, status: 200, json: async () => ({ ok: true }) };
    }
    return { ok: true, status: 200, json: async () => ({ events: [], context: [], tasks: [] }) };
  };
  const h = createHarness({ fetchImpl });
  const { run, $, textOf, copied } = h;

  run(`
    S.roles = [{ id: 'pm', name: '项目经理', engine: 'claude', mode: 'self', main: true }];
    S.setup = {
      engines: { claude: { state: 'ready' }, codex: { state: 'unknown' }, gemini: { state: 'unknown' } },
      steps: { claude: true, project: true, talk: false },
      done: false,
      dismissed: false,
      tips: [],
    };
    S.projects = [
      { name: '记账小网页', dir: '/Users/me/General/记账小网页', desc: '做一个记账小网页', state: 'off' },
      { name: '空白项目', dir: '/Users/me/General/空白项目', desc: '', state: 'off' },
      { name: '老项目', dir: '/Users/me/General/老项目', desc: '旧需求', state: 'off', since: 1700000000000 },
    ];
    current = '记账小网页';
    page = 'project';
    views.now.show();
  `);
  await flush();

  // 从没聊过且填了想法：有按钮 + 第一句提示 + 复制
  assert.match(textOf($('nowBody')), /去跟项目经理说/);
  assert.match(textOf($('nowBody')), /第一句可以这样说/);
  assert.match(textOf($('nowBody')), /按我写的想法开始/);
  // 从没开过工：整页只有这一块引导，没有别的块，也不重复；只有「已自动接入项目」这种动态不算开过工
  const onlyGuide = () => {
    const text = textOf($('nowBody'));
    assert.equal($('nowBody').querySelectorAll('[data-block]').length, 0);
    assert.equal(text.split('去跟项目经理说').length - 1, 1);
    assert.equal(text.split('第一句可以这样说').length - 1, 1);
    assert.doesNotMatch(text, /暂无|没有等你处理的事|任务图还是空的|下一步：/);
  };
  onlyGuide();
  run("MON.events = [{ t: Date.now(), event: 'project', action: 'register', text: '已自动接入项目：记账小网页' }]; views.now.rerender();");
  onlyGuide();
  $('nowBody').querySelector('.ob-prompt-box button').fire('click');
  await flush();
  assert.match(copied[0], /按我写的想法开始/);

  // 点打开成功：第一句话一起带过去，告诉用户接着会看到什么；没弹出来能自己展开手动步骤
  $('nowBody').querySelector('.ob-open-claude').fire('click');
  await flush();
  assert.deepEqual(openBodies, [{ prompt: copied[0] }]);
  assert.match(textOf($('nowBody').querySelector('.ob-opened')), /点信任.*按回车就开工/);
  assert.equal($('nowBody').querySelector('.ob-manual'), null);
  $('nowBody').querySelector('.ob-opened button').fire('click');
  await flush();
  assert.match(textOf($('nowBody').querySelector('.ob-manual')), /手动打开也很快.*点 Code.*记账小网页/);

  // 点打开失败：不弹红错框，在按钮下方展开三步手动做法 + 路径 + 复制路径
  shouldFail = true;
  $('nowBody').querySelector('.ob-open-claude').fire('click');
  await flush();
  const manual = $('nowBody').querySelector('.ob-manual');
  assert.ok(manual, '失败时应在按钮下面展开手动做法');
  const mText = textOf(manual);
  assert.match(mText, /没找到 Claude 桌面软件.*去下载/);
  assert.equal(manual.querySelector('a').getAttribute('href'), 'https://claude.ai/download');
  assert.match(mText, /打开 Claude 桌面软件/);
  assert.match(mText, /点 Code/);
  assert.match(mText, /选这个文件夹/);
  assert.match(mText, /\/Users\/me\/General\/记账小网页/);
  assert.equal($('toasts').querySelector('.toast.err'), null, '失败时不弹错误框');
  manual.querySelector('button').fire('click');
  await flush();
  assert.equal(copied.at(-1), '/Users/me/General/记账小网页');

  // 没填想法的项目：提示句为「我想做……，先问我几个问题再开始」
  run("current = '空白项目'; views.now.reset(); views.now.update(true);");
  await flush();
  assert.match(textOf($('nowBody')), /我想做……，先问我几个问题再开始/);

  // 已经聊过的项目：只留按钮，没有「第一句可以这样说」
  run("current = '老项目'; views.now.reset(); views.now.update(true);");
  await flush();
  assert.ok($('nowBody').querySelector('.ob-open-claude'));
  assert.equal($('nowBody').querySelector('.ob-prompt-box'), null, '已聊过的项目不显示第一句提示');
  assert.deepEqual($('nowBody').querySelectorAll('[data-block]').map((el) => el.dataset.block), ['main'], '开过工的项目照旧有项目经理那张卡');
  shouldFail = false;
  $('nowBody').querySelector('.ob-open-claude').fire('click');
  await flush();
  assert.deepEqual(openBodies.at(-1), {}, '聊过的项目不替用户填话');
});

test('老用户（更新前已 done）不出现卡片和小提示；新用户小提示一次只出一条，点知道了或离开页面不再出', async () => {
  const tipPosts = [];
  const fetchImpl = async (url, opts = {}) => {
    const u = String(url);
    if (opts.method === 'POST' && u === '/api/setup/tips') {
      tipPosts.push(JSON.parse(opts.body));
      return { ok: true, status: 200, json: async () => ({ ok: true }) };
    }
    return { ok: true, status: 200, json: async () => ({ now: Date.now(), tasks: { blocked: [], doing: [], done: [] } }) };
  };

  // 1) 老用户：localStorage 没走过未完成态，S.setup.done 一上来就是 true → 卡片与 4 个页面小提示都不出现
  const oldH = createHarness({ fetchImpl });
  oldH.run(`
    S.projects = [{ name: '甲', dir: '/tmp/a', state: 'idle' }];
    current = '甲';
    S.setup = {
      engines: { claude: { state: 'ready' }, codex: { state: 'ready' }, gemini: { state: 'ready' } },
      steps: { claude: true, project: true, talk: true },
      done: true,
      dismissed: false,
      tips: [],
    };
    page = 'overview';
    window.onboarding.sync();
    views.overview.update();
  `);
  await flush();
  assert.equal(oldH.$('ovBody').querySelector('.ob-card'), null, '老用户不出现三步卡片');
  assert.equal(oldH.$('ovBody').querySelector('.ob-done-banner'), null, '老用户不出现完成横条');
  oldH.run("showPage('roles');");
  assert.equal(oldH.doc.querySelectorAll('.ob-page-tip').length, 0, '老用户团队页不出现小提示');
  oldH.run("showPage('meeting');");
  assert.equal(oldH.doc.querySelectorAll('.ob-page-tip').length, 0, '老用户会议室不出现小提示');
  oldH.run("showPage('report');");
  assert.equal(oldH.doc.querySelectorAll('.ob-page-tip').length, 0, '老用户报表页不出现小提示');
  oldH.run("showPage('project'); showView('flow');");
  assert.equal(oldH.doc.querySelectorAll('.ob-page-tip').length, 0, '老用户任务图不出现小提示');

  // 2) 更新后走上手的用户：一次只出一条，点「知道了」或离开页面就记下不再出
  const newH = createHarness({ fetchImpl });
  newH.run(`
    S.projects = [{ name: '甲', dir: '/tmp/a', state: 'idle' }];
    current = '甲';
    S.setup = {
      engines: { claude: { state: 'ready' }, codex: { state: 'ready' }, gemini: { state: 'ready' } },
      steps: { claude: true, project: true, talk: false },
      done: false,
      dismissed: false,
      tips: [],
    };
    page = 'overview';
    window.onboarding.sync();
  `);
  assert.equal(newH.doc.querySelectorAll('.ob-page-tip').length, 0, '总览页不出现小提示');

  // 进入团队页 → 出现团队提示，点「知道了」→ 记下且不再出现
  newH.run("showPage('roles');");
  assert.equal(newH.doc.querySelectorAll('.ob-page-tip').length, 1);
  assert.match(newH.textOf(newH.$('rolesView').querySelector('.ob-page-tip')), /每个职位都能换人、换工具/);
  newH.$('rolesView').querySelector('.ob-page-tip button').fire('click');
  assert.equal(newH.doc.querySelectorAll('.ob-page-tip').length, 0);
  assert.deepEqual(tipPosts.at(-1), { id: 'roles' });
  newH.run("showPage('overview'); showPage('roles');");
  assert.equal(newH.doc.querySelectorAll('.ob-page-tip').length, 0, '点过「知道了」不再出现');

  // 进入会议室不点「知道了」，直接切到用量报表 → 会议室记下，报表出现，始终最多一条
  newH.run("showPage('meeting');");
  assert.equal(newH.doc.querySelectorAll('.ob-page-tip').length, 1);
  assert.match(newH.textOf(newH.$('meetingView').querySelector('.ob-page-tip')), /拿不准的事/);
  newH.run("showPage('report');");
  assert.equal(newH.doc.querySelectorAll('.ob-page-tip').length, 1, '同一时间最多一条提示');
  assert.deepEqual(tipPosts.at(-1), { id: 'meeting' });
  assert.match(newH.textOf(newH.$('reportView').querySelector('.ob-page-tip')), /每天早上自动整理/);
  // 再回会议室不再出现
  newH.run("showPage('meeting');");
  assert.equal(newH.doc.querySelectorAll('.ob-page-tip').length, 0, '离开页面已记下，回来不再出');
  assert.deepEqual(tipPosts.at(-1), { id: 'report' });

  // 完成上手后（done: true），因这台电脑走过上手，任务图仍会首次展示小提示
  newH.run(`
    S.setup.steps.talk = true;
    S.setup.done = true;
    window.onboarding.sync();
    showPage('project');
    showView('flow');
  `);
  assert.equal(newH.doc.querySelectorAll('.ob-page-tip').length, 1);
  assert.match(newH.textOf(newH.$('projectView').querySelector('.ob-page-tip')), /从左往右看/);
  newH.run("showView('now');");
  assert.equal(newH.doc.querySelectorAll('.ob-page-tip').length, 0);
  assert.deepEqual(tipPosts.at(-1), { id: 'flow' });
});

test('已 done 且 Claude 掉登录：点「去看看」展开第 1 步修复、顶上横条收起，连上后恢复三步全勾且不消失', async () => {
  const fetchImpl = async (url, opts = {}) => {
    const u = String(url);
    if (opts.method === 'POST' && u === '/api/setup/check') {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          engines: {
            claude: { state: 'ready', version: '2.1.0', checkedAt: 2, fix: null },
            codex: { state: 'ready', version: '1.0.0', checkedAt: 2, fix: null },
            gemini: { state: 'ready', version: '1.2.0', checkedAt: 2, fix: null },
          },
          steps: { claude: true, project: true, talk: true },
          done: true,
          dismissed: false,
          tips: ['flow', 'roles'],
        }),
      };
    }
    return { ok: true, status: 200, json: async () => ({ now: Date.now(), tasks: { blocked: [], doing: [], done: [] } }) };
  };
  const h = createHarness({ fetchImpl });
  const { run, $, textOf } = h;

  run(`
    S.roles = [{ id: 'pm', name: '项目经理', engine: 'claude', mode: 'self', main: true }];
    S.projects = [{ name: '甲', dir: '/tmp/a', state: 'idle' }];
    S.setup = {
      engines: {
        claude: { state: 'signed-out', version: '2.1.0', checkedAt: 1, fix: { text: '还没登录 Claude Code', command: 'claude login', url: '' } },
        codex: { state: 'ready', version: '1.0.0', checkedAt: 1, fix: null },
        gemini: { state: 'ready', version: '1.2.0', checkedAt: 1, fix: null },
      },
      steps: { claude: false, project: true, talk: true },
      done: true,
      dismissed: false,
      tips: ['flow', 'roles'],
    };
    page = 'overview';
    window.onboarding.sync();
    views.overview.update();
  `);
  await flush();

  // 还没点「去看看」：顶上横条显示，总览无卡片
  assert.equal($('obGlobalBanner').hidden, false);
  assert.equal($('ovBody').querySelector('.ob-card'), null);
  assert.doesNotMatch(textOf($('ovBody')), /一切正常/, 'Claude Code 没连上时不能说一切正常');

  // 点「去看看」：总览卡片展开第 1 步（有命令和重新检查），第 2/3 步打勾，顶上横条收起
  $('obGlobalBanner').querySelector('button').fire('click');
  await flush();
  assert.equal(run('page'), 'overview');
  assert.equal($('obGlobalBanner').hidden, true, '卡片正展开第 1 步时顶上横条应收起');
  const card = $('ovBody').querySelector('.ob-card');
  assert.ok(card, '应显示引导卡片');
  const step1 = card.querySelector('[data-ob-step="claude"]');
  assert.ok(step1.classList.contains('is-active'), '第 1 步应展开');
  assert.equal(step1.classList.contains('is-done'), false, '第 1 步不能误画成已连上');
  assert.match(textOf(step1), /还没登录 Claude Code/);
  assert.match(textOf(step1), /claude login/);
  const recheckBtn = step1.querySelectorAll('button').find((b) => textOf(b).includes('重新检查'));
  assert.ok(recheckBtn, '第 1 步应有「重新检查」按钮');
  assert.ok(card.querySelector('[data-ob-step="project"]').classList.contains('is-done'));
  assert.ok(card.querySelector('[data-ob-step="talk"]').classList.contains('is-done'));

  // 点「重新检查」连上后：重看模式卡片恢复成三步全勾，不自己消失
  recheckBtn.fire('click');
  await flush();
  const cardAfter = $('ovBody').querySelector('.ob-card');
  assert.ok(cardAfter, '连上后重看模式卡片不应自己消失');
  assert.equal(cardAfter.querySelectorAll('.ob-step.is-done').length, 3, '应恢复三步全勾');
  assert.match(textOf(cardAfter.querySelector('[data-ob-step="claude"]')), /已连上/);
  assert.match(textOf($('ovBody')), /一切正常/);
  assert.equal($('obGlobalBanner').hidden, true);
});

test('同样状态连续 sync() 三次，全局横条里的按钮保持同一个节点不重建', () => {
  const h = createHarness();
  const { run, $ } = h;

  run(`
    S.roles = [{ id: 'pm', name: '项目经理', engine: 'claude', mode: 'self', main: true }];
    S.projects = [{ name: '甲', dir: '/tmp/a', state: 'idle' }];
    S.setup = {
      engines: {
        claude: { state: 'signed-out', version: '2.1.0', checkedAt: 1, fix: { text: '还没登录 Claude Code', command: 'claude login', url: '' } },
        codex: { state: 'ready' },
        gemini: { state: 'ready' },
      },
      steps: { claude: false, project: true, talk: true },
      done: true,
      dismissed: false,
      tips: [],
    };
    page = 'roles';
    window.onboarding.sync();
  `);

  const btn1 = $('obGlobalBanner').querySelector('button');
  assert.ok(btn1, '横条应渲染「去看看」按钮');
  run('window.onboarding.sync();');
  const btn2 = $('obGlobalBanner').querySelector('button');
  run('window.onboarding.sync();');
  const btn3 = $('obGlobalBanner').querySelector('button');
  assert.strictEqual(btn2, btn1, '第 2 次 sync() 不应重建横条按钮');
  assert.strictEqual(btn3, btn1, '第 3 次 sync() 不应重建横条按钮');
});

test('空项目页连续刷新不重建卡片、点演示与重新检查可更新，停在总览或有项目时不留 #projectEmpty', async () => {
  let checkCount = 0;
  const fetchImpl = async (url, opts = {}) => {
    const u = String(url);
    if (opts.method === 'POST' && u === '/api/setup/check') {
      checkCount++;
      return {
        ok: true,
        status: 200,
        json: async () => ({
          engines: {
            claude: { state: 'ready', version: '2.1.0', checkedAt: 2, fix: null },
            codex: { state: 'unknown', version: '', checkedAt: 2, fix: null },
            gemini: { state: 'unknown', version: '', checkedAt: 2, fix: null },
          },
          steps: { claude: true, project: false, talk: false },
          done: false,
          dismissed: false,
          tips: [],
        }),
      };
    }
    return { ok: true, status: 200, json: async () => ({ now: Date.now(), tasks: { blocked: [], doing: [], done: [] } }) };
  };
  const h = createHarness({ fetchImpl });
  const { run, $, textOf } = h;

  run(`
    S.roles = [{ id: 'pm', name: '项目经理', engine: 'claude', mode: 'self', main: true }];
    S.projects = [];
    S.setup = {
      engines: {
        claude: { state: 'missing', version: '', checkedAt: 1, fix: { text: '还没装 Claude Code', command: 'npm i -g @anthropic-ai/claude-code', url: '' } },
        codex: { state: 'unknown', version: '', checkedAt: 1, fix: null },
        gemini: { state: 'unknown', version: '', checkedAt: 1, fix: null },
      },
      steps: { claude: false, project: false, talk: false },
      done: false,
      dismissed: false,
      tips: [],
    };
    page = 'overview';
    window.onboarding.sync();
    renderHead();
  `);

  // 停在总览时，不要在 #projectEmpty 里偷偷再画一份
  assert.equal($('projectEmpty').hidden, true);
  assert.equal($('projectEmpty').children.length, 0, '停在总览时 #projectEmpty 应为空');

  // 切到空项目页：绘制卡片，连续 renderHead() 节点不换
  run("showPage('project');");
  assert.equal($('projectEmpty').hidden, false);
  const card1 = $('projectEmpty').querySelector('.ob-card');
  assert.ok(card1, '空项目页应显示引导卡片');
  run('renderHead(); renderHead();');
  const card2 = $('projectEmpty').querySelector('.ob-card');
  assert.strictEqual(card2, card1, '同样状态下连续刷新不应重建卡片节点');

  // 点「看看它怎么干活」：空项目页卡片更新并展开演示
  card2.querySelector('.ob-demo-toggle').fire('click');
  const demo = $('projectEmpty').querySelector('.ob-demo-box');
  assert.ok(demo, '空项目页点演示按钮后应出现演示区');
  assert.match(textOf(demo), /这是演示/);

  // 点「重新检查」：空项目页卡片跟着进到第 2 步
  const recheckBtn = $('projectEmpty').querySelectorAll('button').find((b) => textOf(b).includes('重新检查'));
  assert.ok(recheckBtn);
  recheckBtn.fire('click');
  await flush();
  assert.equal(checkCount, 1);
  assert.ok($('projectEmpty').querySelector('[data-ob-step="claude"]').classList.contains('is-done'));
  assert.ok($('projectEmpty').querySelector('[data-ob-step="project"]').classList.contains('is-active'));

  // 切回总览或有了项目后：#projectEmpty 清空
  run("S.projects = [{ name: '甲', dir: '/tmp/a', state: 'off' }]; current = '甲'; renderHead();");
  assert.equal($('projectEmpty').hidden, true);
  assert.equal($('projectEmpty').children.length, 0, '有项目时应清空 #projectEmpty');
});

// ---------- 样板 ----------
const steps = (...titles) => titles.map((title, i) => ({ key: `k${i}`, title, who: 'pm', after: i ? [`k${i - 1}`] : [], desc: '' }));
const ARTICLE = {
  id: 'article', label: '写一篇文章', note: '从定读者到定稿', name: '我的文章', idea: '写一篇文章，讲清一件事。',
  tasks: steps('定读者和要点', '查资料', '写初稿', '核对事实', '定稿'), firstPrompt: '按任务图开始写文章，先问我写给谁看',
};
const VIDEO = { ...ARTICLE, id: 'video-script', label: '一条短视频脚本', name: '短视频脚本', tasks: steps('定主题', '写分镜', '定稿'), firstPrompt: '按任务图开始写脚本' };
const PM = { id: 'pm', name: '项目经理', engine: 'claude', mode: 'self', main: true };
const setupAt = (project) => ({
  engines: { claude: { state: 'ready' }, codex: { state: 'unknown' }, gemini: { state: 'unknown' } },
  steps: { claude: true, project, talk: false }, done: false, dismissed: false, tips: [],
});
const asTasks = (sample) => sample.tasks.map((t, i) => ({ id: `t${i + 1}`, title: t.title, who: t.who, status: 'todo', after: i ? [`t${i}`] : [], updated: '2026-12-21T01:00:00Z' }));
// samples 是函数：返回 /api/samples 的回应。log 记下发出去的请求
function sampleHarness(samples) {
  const log = [];
  const fetchImpl = async (url, opts = {}) => {
    const u = String(url);
    const body = opts.body ? JSON.parse(opts.body) : null;
    log.push({ method: opts.method || 'GET', url: u, body });
    if (u === '/api/samples') return samples();
    if (u === '/api/projects') return { ok: true, status: 200, json: async () => ({ name: body.name || '旧文件夹', dir: '/tmp/x' }) };
    return { ok: true, status: 200, json: async () => ({ ok: true, now: Date.now(), tasks: { blocked: [], doing: [], done: [] }, events: [], context: [] }) };
  };
  return { ...createHarness({ fetchImpl }), log };
}
const samplesOk = async () => ({ ok: true, status: 200, json: async () => ({ samples: [ARTICLE, VIDEO, { id: 'broken', label: '坏的' }, null] }) });
const startAt = (project) => `
  refresh = async () => true;
  S.roles = [${JSON.stringify(PM)}];
  S.setup = ${JSON.stringify(setupAt(project))};
`;

test('样板：第二步的例子标「样板 · N 步」，点了填好，建项目时带上编号；换成已有文件夹、点普通例子时不带', async () => {
  const { run, $, textOf, log } = sampleHarness(samplesOk);
  run(`${startAt(false)} S.projects = []; page = 'overview'; window.onboarding.sync(); views.overview.update();`);
  await flush();
  const btns = () => $('ovBody').querySelectorAll('.ob-example-btn');
  assert.deepEqual(btns().map(textOf), ['写一篇文章 样板 · 5 步', '一条短视频脚本 样板 · 3 步', '做一个记账小网页', '整理一份租房对比表'], '脚本用样板的，坏了的那份跳过');

  const f = $('newProjectForm').elements;
  btns()[0].fire('click');
  assert.equal($('newProjectDlg').open, true);
  assert.equal(f.name.value, '我的文章');
  assert.equal(f.idea.value, '写一篇文章，讲清一件事。');
  assert.equal($('npSample').hidden, false);
  assert.match($('npSample').textContent, /先放好 5 件事/);

  const submit = async () => {
    $('newProjectForm').fire('submit');
    await flush();
    return log.filter((x) => x.method === 'POST' && x.url === '/api/projects').at(-1).body;
  };
  run("setNpSrc('folder')");
  assert.equal($('npSample').hidden, true);
  f.folder.value = '/tmp/old';
  assert.equal('sample' in (await submit()), false, '已有的文件夹不放样板的任务');

  run("showPage('overview')");
  btns()[2].fire('click');
  assert.equal($('npSample').hidden, true);
  assert.deepEqual(await submit(), { name: '记账小网页', idea: '做一个记账小网页，能记每天的收入和支出，按分类看这个月花了多少钱。' });

  run("showPage('overview')");
  btns()[0].fire('click');
  assert.deepEqual(await submit(), { name: '我的文章', idea: '写一篇文章，讲清一件事。', sample: 'article' });
});

test('样板：建好后任务图里有 5 件事，仍然提示跟项目经理说第一句，用样板写好的那句；重新载入页面后也一样', async () => {
  const created = (sample) => `
    S.projects = [{ name: '我的文章', dir: '/tmp/w', desc: '写一篇文章', state: 'off' }];
    S.setup.steps.project = true;
    T = { project: '我的文章', type: 'code', tasks: ${JSON.stringify(asTasks(sample))} };
    current = '我的文章';
    page = 'project';
    window.onboarding.sync();
    views.now.show();
  `;
  const first = sampleHarness(samplesOk);
  first.run(`${startAt(false)} window.onboarding.sync(); window.onboarding.onProjectCreated({ name: '我的文章' }, { idea: '写一篇文章', sample: 'article' }); ${created(ARTICLE)}`);
  await flush();
  const reloaded = sampleHarness(samplesOk);
  reloaded.run(`${startAt(true)} ${created(ARTICLE)}`);
  await flush();
  // 引导早就走完的人，从「＋」用样板新建的
  const finished = sampleHarness(samplesOk);
  finished.run(`${startAt(true)} S.setup.steps.talk = true; S.setup.done = true; ${created(ARTICLE)}`);
  await flush();
  for (const h of [first, reloaded, finished]) {
    const now = h.$('nowBody');
    assert.equal(now.querySelectorAll('.stop').length, 5, '进度线上已经有 5 件事');
    assert.match(h.textOf(now), /项目建好了，跟项目经理说一句就开工/);
    assert.equal(h.textOf(now.querySelector('.ob-prompt-text')), ARTICLE.firstPrompt);
  }
  first.$('nowBody').querySelector('.ob-open-claude').fire('click');
  await flush();
  assert.deepEqual(first.log.find((x) => x.url.endsWith('/open-claude')).body, { prompt: ARTICLE.firstPrompt });

  // 开始做了就算说过话；自己排的任务照旧算说过话
  first.run("T.tasks[0].status = 'doing'");
  assert.equal(first.run('window.onboarding.talkedBefore(S.projects[0])'), true);
  reloaded.run("T.tasks[0].title = '自己写的'");
  assert.equal(reloaded.run('window.onboarding.talkedBefore(S.projects[0])'), true);
});

test('样板：后台没有这个接口时还是原来 3 个例子，只问一次', async () => {
  const { run, $, textOf, log } = sampleHarness(async () => ({ ok: false, status: 404, json: async () => ({ error: '没有这个接口' }) }));
  run(`${startAt(false)} S.projects = []; page = 'overview'; window.onboarding.sync(); views.overview.update();`);
  await flush();
  run('window.onboarding.sync(); window.onboarding.sync();');
  await flush();
  assert.deepEqual($('ovBody').querySelectorAll('.ob-example-btn').map(textOf), ['做一个记账小网页', '写一条产品介绍短视频的脚本', '整理一份租房对比表']);
  assert.equal(log.filter((x) => x.url === '/api/samples').length, 1);
  assert.equal($('toasts').children.length, 0, '不报错');
});

// 引导走完的人点左栏「＋」
async function plusHarness(samples, pm = PM) {
  const h = sampleHarness(samples);
  h.run(`${startAt(true)}
    S.roles = [${JSON.stringify(pm)}];
    S.setup.steps.talk = true;
    S.setup.done = true;
    S.projects = [{ name: '旧', dir: '/tmp/o', state: 'idle' }];
    current = '旧';
    window.onboarding.sync();
  `);
  await flush();
  h.$('newProjectBtn').fire('click');
  const f = h.$('newProjectForm').elements;
  return {
    ...h,
    f,
    btns: () => h.$('npSamples').children,
    texts: () => [f.name.value, f.idea.value],
    pressed: () => h.$('npSamples').children.map((b) => b.getAttribute('aria-pressed')),
    submit: async () => {
      h.$('newProjectForm').fire('submit');
      await flush();
      return h.log.filter((x) => x.method === 'POST' && x.url === '/api/projects').at(-1).body;
    },
  };
}

test('新建弹窗「从样板开始」：引导走完的人也有；点了填好、再点取消，用户写过改过的都留着', async () => {
  const { $, run, doc, textOf, f, btns, texts, pressed, submit } = await plusHarness(samplesOk);
  assert.equal($('newProjectDlg').open, true);
  assert.equal($('npSampleRow').hidden, false);
  assert.deepEqual(btns().map(textOf), ['写一篇文章 5 步', '一条短视频脚本 3 步']);
  assert.deepEqual(pressed(), ['false', 'false']);
  assert.equal($('npSample').hidden, true);
  assert.deepEqual(texts(), ['', '']);

  const first = btns()[0];
  first.focus();
  first.fire('click');
  assert.deepEqual(texts(), [ARTICLE.name, ARTICLE.idea]);
  assert.deepEqual(pressed(), ['true', 'false']);
  assert.equal($('npSample').hidden, false);
  assert.equal($('npSample').textContent, '用的是样板，建好后任务图里会先放好 5 件事。');
  assert.equal(doc.activeElement, btns()[0], '点了以后焦点还在这个按钮上');

  // 换一个：上一个样板填的、没改过的跟着换；再点一次取消，清掉
  btns()[1].fire('click');
  assert.deepEqual(texts(), [VIDEO.name, VIDEO.idea]);
  assert.deepEqual(pressed(), ['false', 'true']);
  assert.match($('npSample').textContent, /先放好 3 件事/);
  btns()[1].fire('click');
  assert.deepEqual(texts(), ['', '']);
  assert.deepEqual(pressed(), ['false', 'false']);
  assert.equal($('npSample').hidden, true);

  // 填好以后改过想法：换样板、取消都不动它
  btns()[0].fire('click');
  f.idea.value = '写给新手看的';
  btns()[1].fire('click');
  assert.deepEqual(texts(), [VIDEO.name, '写给新手看的']);
  btns()[1].fire('click');
  assert.deepEqual(texts(), ['', '写给新手看的']);

  // 先写了名称再点：名称留着，只填空着的想法
  f.name.value = '周末随笔';
  f.idea.value = '';
  btns()[0].fire('click');
  assert.deepEqual(texts(), ['周末随笔', ARTICLE.idea]);
  assert.deepEqual(await submit(), { name: '周末随笔', idea: ARTICLE.idea, sample: 'article' });

  // 从引导的例子打开：点样板时，没改过的例子换成样板的；取消样板又回到例子
  run("openNewProject({ name: '记账小网页', idea: '记每天花了多少' })");
  assert.deepEqual(texts(), ['记账小网页', '记每天花了多少']);
  btns()[0].fire('click');
  assert.deepEqual(texts(), [ARTICLE.name, ARTICLE.idea]);
  btns()[0].fire('click');
  assert.deepEqual(texts(), ['记账小网页', '记每天花了多少']);
  run("setNpSrc('folder')");
  assert.deepEqual(texts(), ['', '']);
  run("setNpSrc('new')");
  assert.deepEqual(texts(), ['记账小网页', '记每天花了多少']);

  // 再打开是空的，没有选中的样板
  $('newProjectBtn').fire('click');
  assert.deepEqual(texts(), ['', '']);
  assert.deepEqual(pressed(), ['false', 'false']);
});

test('新建弹窗：切到「用已有的文件夹」整行收起、不带样板，名字跟着文件夹走；切回来样板还选着', async () => {
  const { $, run, f, btns, texts, pressed, submit } = await plusHarness(samplesOk);
  const useFolder = () => {
    run("setNpSrc('folder')");
    f.folder.value = '/Users/me/旧稿子';
    f.folder.fire('change');
  };
  btns()[0].fire('click');
  useFolder();
  assert.equal($('npSampleRow').hidden, true);
  assert.equal($('npSample').hidden, true);
  assert.deepEqual(texts(), ['旧稿子', '']);
  run("setNpSrc('new')");
  assert.equal($('npSampleRow').hidden, false);
  assert.deepEqual(pressed(), ['true', 'false']);
  assert.deepEqual(texts(), [ARTICLE.name, ARTICLE.idea]);
  useFolder();
  assert.deepEqual(await submit(), { name: '旧稿子', idea: '', folder: '/Users/me/旧稿子' });
});

test('新建弹窗：后台没有样板接口、一份样板都没有时整行不出现；刚才没连上的，打开弹窗时再读一次', async () => {
  for (const samples of [async () => ({ ok: false, status: 404, json: async () => ({}) }), async () => ({ ok: true, status: 200, json: async () => ({ samples: [] }) })]) {
    const { $, f, submit } = await plusHarness(samples);
    await flush();
    assert.equal($('npSampleRow').hidden, true);
    assert.equal($('npSamples').children.length, 0);
    assert.equal($('npSample').hidden, true);
    f.name.value = '甲';
    assert.deepEqual(await submit(), { name: '甲', idea: '' });
  }
  let asked = 0;
  const late = await plusHarness(async () => {
    if (!asked++) throw new Error('断网');
    return samplesOk();
  });
  assert.equal(late.$('npSampleRow').hidden, true);
  await flush();
  assert.equal(late.$('npSampleRow').hidden, false);
  assert.equal(late.btns().length, 2);
  assert.equal(asked, 2);
});

test('新建弹窗：想法框的提示写跟项目经理说（用改过的名字），不提工具名；样板那行在项目名称上面、窄了能换行', async () => {
  const { f } = await plusHarness(samplesOk, { ...PM, name: '老王' });
  assert.match(f.idea.placeholder, /老王会照着它帮你规划步骤；也可以先空着，之后跟老王说。$/);
  assert.doesNotMatch(f.idea.placeholder, /Claude|Codex|Antigravity/);

  const html = fs.readFileSync(path.join(PUBLIC, 'index.html'), 'utf8');
  const at = ['id="npSrc"', 'id="npSampleRow"', '<span>项目名称</span>', 'id="npSample"'].map((s) => html.indexOf(s));
  assert.ok(at.every((n, i) => n > (at[i - 1] ?? 0)), '先后：文件夹从哪来、样板、项目名称、样板提示');
  assert.match(html, /<span id="npSampleLabel">从样板开始<\/span>/);
  assert.match(fs.readFileSync(path.join(PUBLIC, 'style.css'), 'utf8'), /\.np-samples \{[^}]*flex-wrap: wrap/);
  assert.match(fs.readFileSync(path.join(PUBLIC, 'onboarding.css'), 'utf8'), /\.ob-example-btn\[aria-pressed="true"\] \{\s*background: var\(--accent-soft\)/);
});

// ---------- 设置里的两个开关 ----------
test('设置：「没验过不许合并」「高危命令先问我」能开关并保存；后台还没有这两项时整块不出现', async () => {
  const cfg = { ...sampleCfg, adopt: { requireCheck: true }, guard: { enabled: true } };
  const saved = [];
  const open = async (config) => {
    const h = createHarness({
      fetchImpl: async (url, opts = {}) => {
        if (opts.method === 'POST') saved.push(JSON.parse(opts.body));
        return { ok: true, status: 200, json: async () => ({ config, defaults: config }) };
      },
    });
    h.run(`refresh = async () => true; S.roles = [${JSON.stringify({ ...PM, name: '老王' })}];`);
    await h.run("openSettings('prefs')");
    await flush();
    return h;
  };
  const h = await open(cfg);
  const prefs = h.$('settingsPrefs');
  const text = h.textOf(prefs);
  assert.match(text, /没验过不许合并/);
  assert.match(text, /高危命令先问我/);
  assert.match(text, /老王要删项目外的文件/, '用户改过名就用改过的名字');
  assert.match(text, /它防的是手滑，不是保险箱；你在 Claude Code 里选了全部放行时还会不会弹，官方没写明。/);
  assert.doesNotMatch(text, /沙箱/);
  const field = (name) => prefs.querySelectorAll('input[data-field]').find((el) => el.dataset.field === name);
  assert.equal(field('adopt.requireCheck').checked, true);
  field('guard.enabled').checked = false;
  field('guard.enabled').fire('change');
  assert.equal(h.run('views.settings.dirty()'), true);
  prefs.querySelector('.st-form').fire('submit');
  await flush();
  assert.deepEqual(saved, [{ 'guard.enabled': false }]);

  // 「派一次活，自己走完」也是：后台有这一项才出现，能开关并保存
  assert.doesNotMatch(text, /派一次活/);
  const runs = await open({ ...cfg, formations: { enabled: false, clones: 3 } });
  const runPrefs = runs.$('settingsPrefs');
  assert.match(runs.textOf(runPrefs), /派一次活，自己走完/);
  assert.match(runs.textOf(runPrefs), /打开后在「阵型」页挑一件任务就能开打：写、审、改、验收自己走完，最后给你一页验收单，收不收你来定。也可以只给任务选好阵型，由老王来派。/);
  const sw = runPrefs.querySelectorAll('input[data-field]').find((el) => el.dataset.field === 'formations.enabled');
  assert.equal(sw.checked, false);
  sw.checked = true;
  sw.fire('change');
  runPrefs.querySelector('.st-form').fire('submit');
  await flush();
  assert.deepEqual(saved[1], { 'formations.enabled': true });
  // 蜂群同时带几个分身：一个数字框，只存改过的这一项
  const clones = runPrefs.querySelectorAll('input[data-field]').find((el) => el.dataset.field === 'formations.clones');
  assert.deepEqual(['value', 'min', 'max'].map((k) => clones.getAttribute(k)), ['3', '2', '5']);
  assert.match(runs.textOf(runPrefs), /蜂群同时带几个分身 选了蜂群或探路，主将最多同时开几个分身（2～5 个）。带得越多，额度用得越快。 个/);
  clones.value = '5';
  clones.fire('input');
  runPrefs.querySelector('.st-form').fire('submit');
  await flush();
  assert.deepEqual(saved[2], { 'formations.clones': 5 });

  const old = await open(sampleCfg);
  assert.doesNotMatch(old.textOf(old.$('settingsPrefs')), /没验过不许合并|高危命令|派一次活|分身/);
  assert.equal(old.run('views.settings.dirty()'), false);
});

// ---------- 点一下就装、点一下就登录 ----------
const lacking = (command, state = 'missing') => ({ state, version: '', checkedAt: 5, fix: { text: '还没装，在命令行里装', command, url: '' } });
const READY = { state: 'ready', version: '1.0', checkedAt: 5, fix: null };
// 什么都没装、Git 有的新电脑；带 install 字段就是后台会替用户装
const bare = (over = {}) => ({
  engines: { claude: lacking('claude 的安装命令'), codex: lacking('codex 的安装命令'), gemini: lacking('antigravity 的安装命令') },
  git: READY,
  steps: { claude: false, project: false, talk: false },
  done: false,
  dismissed: false,
  tips: [],
  install: null,
  login: null,
  ...over,
});
const secondsAgo = (n) => new Date(Date.now() - n * 1000).toISOString();
const installOf = (tool, status, more = {}) => ({ tool, status, startedAt: secondsAgo(32), endedAt: status === 'running' ? null : secondsAgo(0), line: '', why: '', manual: null, ...more });

// 用户看得到的字：收起的、只给读屏用的不算
const seen = (el) => {
  const walk = (x) => {
    if (typeof x === 'string') return x;
    if (x.nodeType === 3) return x.textContent;
    return x.hidden || x.className.includes('ob-sr-only') ? '' : [x.textContent, ...x.children.map(walk)].join(' ');
  };
  return walk(el).replace(/\s+/g, ' ').trim();
};
const btn = (root, text) =>
  root.querySelectorAll('button').find((b) => {
    for (let x = b; x; x = x.parentNode) if (x.hidden) return false;
    return seen(b) === text;
  });

// reply(地址, 内容)：POST 的回应，{ error, status } 是没成
async function setupHarness(setup, { reply = () => ({ ok: true }), ...opts } = {}) {
  const posts = [];
  const fetchImpl = async (url, o = {}) => {
    const u = String(url);
    let data = u === '/api/config' ? { config: sampleCfg, defaults: sampleCfg } : { now: Date.now(), tasks: { blocked: [], doing: [], done: [] }, events: [], context: [], checks: [], items: [] };
    if (o.method === 'POST') {
      const body = o.body ? JSON.parse(o.body) : null;
      posts.push({ url: u, body });
      data = await reply(u, body);
    }
    return { ok: !data.error, status: data.error ? data.status || 400 : 200, json: async () => data };
  };
  const h = createHarness({ ...opts, fetchImpl });
  // 和每 2 秒的刷新一样：换上新的状态，引导先跟上，再画总览
  const put = (next) => h.run(`S.setup = ${JSON.stringify(next)}; window.onboarding.sync(); views.overview.update();`);
  h.run(`refresh = async () => true; S.roles = [${JSON.stringify(PM)}]; S.projects = []; page = 'overview';`);
  put(setup);
  await flush();
  return { ...h, posts, put, step1: () => h.$('ovBody').querySelector('[data-ob-step="claude"]'), step2: () => h.$('ovBody').querySelector('[data-ob-step="project"]') };
}

test('点一下就装：从没装到可以用全程只点按钮；连点只发一次，每个状态都写明在干什么、接着点哪里', async () => {
  let now = bare();
  const reply = (u, body) => {
    if (u === '/api/setup/install') now = { ...now, install: installOf(body.tool, 'running', { line: 'Downloading 1/3' }) };
    if (u === '/api/setup/login') now = { ...now, login: { tool: body.tool, startedAt: secondsAgo(0) } };
    return now;
  };
  const { posts, put, step1, step2, run, tick, $ } = await setupHarness(now, { reply });
  const sent = (url) => posts.filter((p) => p.url === url);
  const plain = () => assert.doesNotMatch(seen(step1()), /命令行|CLI|PATH|进程|Gemini|复制命令/, '不用碰命令，也没有看不懂的词');

  // 没装：连点两下，再点一下换上来的那个，只发一次
  const install = btn(step1(), '安装 Claude Code');
  assert.ok(install.classList.contains('primary'));
  assert.match(seen(step1()), /用官方安装命令，一两分钟/);
  plain();
  install.fire('click');
  install.fire('click');
  const starting = step1().querySelector('[data-ob-act="install"]');
  assert.equal(starting.disabled, true);
  assert.equal(seen(starting), '正在开始…');
  starting.fire('click');
  await flush();
  assert.deepEqual(sent('/api/setup/install'), [{ url: '/api/setup/install', body: { tool: 'claude' } }]);

  // 正在装：秒数、最后一行输出、停止；没有百分比
  const box = step1().querySelector('.ob-run');
  assert.match(seen(box), /^正在装 Claude Code · 已经 3\d 秒 停止 Downloading 1\/3$/);
  assert.doesNotMatch(seen(step1()), /%/);
  plain();
  // 输出换了、秒数走了，都只改字，这一块还是原来的节点；读屏只读「正在装」，不读秒数
  now = { ...now, install: { ...now.install, line: 'Downloading 3/3' } };
  put(now);
  run("dur = () => '47 秒'");
  tick();
  assert.ok(step1().querySelector('.ob-run') === box, '不整块重画');
  assert.match(seen(box), /^正在装 Claude Code · 已经 47 秒 停止 Downloading 3\/3$/);
  assert.equal(box.querySelector('.ob-run-time').closest('[aria-live]'), null);
  assert.equal(step1().querySelector('[data-ob-setup="claude"]').querySelector('.ob-sr-only').textContent, '正在装 Claude Code');
  assert.match(fs.readFileSync(path.join(PUBLIC, 'onboarding.css'), 'utf8'), /\.ob-run-line \{[^}]*text-overflow: ellipsis;[^}]*white-space: nowrap/, '输出太长时省略，只占一行');

  // 装好了、还没查过：旧的「没装」不当真，不又冒出安装按钮
  now = { ...now, install: installOf('claude', 'done') };
  put(now);
  assert.match(seen(step1()), /装好了，正在确认能不能用…/);
  assert.equal(btn(step1(), '安装 Claude Code'), undefined);

  // 没登录：点登录，连点只发一次，然后等着自己打勾
  now = { ...now, engines: { ...now.engines, claude: { ...lacking('claude 的登录命令', 'signed-out'), checkedAt: Date.now() } } };
  put(now);
  assert.match(seen(step1()), /会打开终端和浏览器，照着登录就行/);
  plain();
  const login = btn(step1(), '登录');
  assert.ok(login.classList.contains('primary'));
  login.fire('click');
  login.fire('click');
  await flush();
  assert.deepEqual(sent('/api/setup/login'), [{ url: '/api/setup/login', body: { tool: 'claude' } }]);
  assert.match(seen(step1()), /登录好了这里会自己打勾/);
  assert.ok(btn(step1(), '重新打开'));
  assert.ok(btn(step1(), '重新检查'));
  plain();

  // 后台隔一会儿查一次，各家都会变成「正在检查」：页面不跟着闪
  const waiting = step1().querySelector('.ob-setup-wait');
  put({ ...now, engines: Object.fromEntries(Object.keys(now.engines).map((e) => [e, { state: 'checking', version: '', checkedAt: 5, fix: { text: '正在检查', command: 'zk setup --check' } }])) });
  assert.ok(step1().querySelector('.ob-setup-wait') === waiting, '检查途中不重画');
  assert.match(seen(step1()), /以后再装：Codex、Antigravity/);

  // 能用了：自己打勾，收成一行，进第二步
  now = { ...now, engines: { ...now.engines, claude: { ...READY, checkedAt: Date.now() } }, steps: { claude: true, project: false, talk: false }, install: null, login: null };
  put(now);
  assert.ok(step1().classList.contains('is-done'));
  assert.equal(seen(step1()), '连上 Claude Code 已连上');
  assert.ok(step2().classList.contains('is-active'));
  assert.equal(run('window.onboarding._state.announceEl.textContent'), 'Claude Code 可以用了');
  assert.equal($('toasts').children.length, 0, '全程没有报错');
});

test('没装上：写明原因、能再试；「自己动手装」默认收起，展开、焦点、选中的字刷新后都还在；后台来的字只当文字', async () => {
  const html = '<img src=x onerror=alert(1)>';
  const failed = bare({
    install: installOf('claude', 'failed', { why: `网断了 ${html}`, line: html, manual: { text: `也可以自己装 ${html}`, command: `curl ${html} | bash`, url: 'javascript:alert(1)' } }),
  });
  const reply = (_u, body) => ({ ...failed, install: installOf(body.tool, 'running', { line: html }) });
  const { posts, put, step1, run, doc, copied, $ } = await setupHarness(failed, { reply });

  assert.ok(seen(step1()).includes(`网断了 ${html}`));
  assert.ok(btn(step1(), '再试一次'));
  const fold = btn(step1(), '自己动手装');
  assert.equal(fold.getAttribute('aria-expanded'), 'false');
  assert.doesNotMatch(seen(step1()), /curl/, '命令默认收着');
  fold.fire('click');
  assert.equal(fold.getAttribute('aria-expanded'), 'true');
  assert.ok(seen(step1()).includes(`也可以自己装 ${html}`));
  assert.ok(seen(step1()).includes(`curl ${html} | bash`));
  assert.match(seen(step1()), /搜「终端」打开/);
  assert.equal(step1().querySelector('img'), null);
  assert.equal(step1().querySelector('a'), null, '不是网址的不做成链接');

  const copy = btn(step1(), '复制命令');
  copy.focus();
  copy.fire('click');
  await flush();
  assert.deepEqual(copied, [`curl ${html} | bash`]);

  // 数据刷新、整张卡片重画：展开着的、焦点、选中的字都还在
  const code = step1().querySelector('.ob-cmd-code');
  let back = null;
  doc.getSelection = () => ({ rangeCount: 1, isCollapsed: false, anchorNode: code, anchorOffset: 2, focusNode: code, focusOffset: 9, setBaseAndExtent: (...a) => (back = a) });
  put(failed);
  const card = $('ovBody').querySelector('.ob-card');
  run('views.overview.rerender()');
  assert.ok($('ovBody').querySelector('.ob-card') !== card, '这次确实整块重画了');
  assert.ok(doc.activeElement === copy, '焦点还在「复制命令」上');
  assert.ok(back?.[0] === code && back[2] === code, '选中的还是那段命令');
  assert.deepEqual([back[1], back[3]], [2, 9]);
  assert.equal(btn(step1(), '自己动手装').getAttribute('aria-expanded'), 'true');
  assert.match(seen(step1()), /curl/);

  btn(step1(), '再试一次').fire('click');
  await flush();
  assert.deepEqual(posts, [{ url: '/api/setup/install', body: { tool: 'claude' } }]);
  assert.equal(step1().querySelector('.ob-run-line').textContent, html);
  assert.equal(step1().querySelector('img'), null);
  assert.equal(btn(step1(), '自己动手装'), undefined);
  assert.doesNotMatch(fs.readFileSync(path.join(PUBLIC, 'onboarding.js'), 'utf8'), /\.innerHTML|insertAdjacentHTML/);
});

test('停止、请求没成：原因写在按钮下面，不弹提示，按钮和焦点都回来，还能再点', async () => {
  const running = bare({ install: installOf('claude', 'running') });
  let answer = { ...running, install: installOf('claude', 'stopped') };
  const { posts, put, step1, doc, $ } = await setupHarness(running, { reply: () => answer });
  assert.equal(step1().querySelector('.ob-run-line').hidden, true, '还没有输出时不留空行');
  btn(step1(), '停止').fire('click');
  await flush();
  assert.deepEqual(posts, [{ url: '/api/setup/install/stop', body: {} }]);
  assert.match(seen(step1()), /已经停下，随时可以再装/);

  answer = { error: '正在装 Codex，装好再装这个', status: 409 };
  const again = btn(step1(), '安装 Claude Code');
  again.focus();
  again.fire('click');
  assert.ok(step1().contains(doc.activeElement), '按钮暂时不能点时，焦点不丢到页面顶上');
  await flush();
  const err = step1().querySelector('.ob-setup-err');
  assert.equal(err.textContent, '正在装 Codex，装好再装这个');
  assert.equal(err.getAttribute('role'), 'alert');
  const retry = btn(step1(), '安装 Claude Code');
  assert.equal(retry.disabled, false);
  assert.ok(doc.activeElement === retry);
  // 按钮点不成时，自己动手的办法还在
  btn(step1(), '自己动手装').fire('click');
  assert.match(seen(step1()), /claude 的安装命令/);

  answer = running;
  retry.fire('click');
  await flush();
  assert.ok(step1().querySelector('.ob-run'));
  assert.equal(step1().querySelector('.ob-setup-err'), null);

  put(bare());
  answer = { error: '没查成，请稍后再试' };
  btn(step1(), '重新检查').fire('click');
  await flush();
  assert.equal(step1().querySelector('.ob-setup-err').textContent, '没查成，请稍后再试');
  assert.equal(btn(step1(), '重新检查').disabled, false);
  assert.equal($('toasts').children.length, 0);
});

test('缺 Git：第一步多一行，不缺就不出现；别的正在装时不能点并写明原因；装好打勾后收走', async () => {
  assert.doesNotMatch(seen((await setupHarness(bare())).step1()), /Git/);

  let now = bare({ git: lacking('git 的安装命令') });
  const reply = (_u, body) => (now = { ...now, install: installOf(body.tool, 'done') });
  const { posts, put, step1, step2, advanceTimers } = await setupHarness(now, { reply });
  const git = () => step1().querySelector('[data-ob-setup="git"]');
  assert.match(seen(git()), /^还差 Git 安装 Git 用来存每次改动/);

  // 同一时间只能装一个
  put({ ...now, install: installOf('claude', 'running') });
  const off = btn(git(), '安装 Git');
  assert.equal(off.disabled, true);
  assert.equal(off.getAttribute('title'), '正在装 Claude Code，装好再装这个');
  assert.match(seen(git()), /正在装 Claude Code，装好再装这个/);
  assert.equal(step1().querySelector('[data-ob-setup="codex"]').querySelector('[data-ob-act="install"]').disabled, true);
  off.fire('click');
  await flush();
  assert.deepEqual(posts, []);

  // Mac：命令只是弹出系统窗口，接着去窗口里点
  put(now);
  btn(git(), '安装 Git').fire('click');
  await flush();
  assert.deepEqual(posts, [{ url: '/api/setup/install', body: { tool: 'git' } }]);
  assert.match(seen(git()), /在弹出的系统窗口里点「安装」，装好这里会自己打勾/);
  assert.ok(btn(git(), '重新打开'));

  // Claude Code 先连上了：照样进第二步，Git 那一行还在
  now = { ...now, engines: { ...now.engines, claude: READY }, steps: { claude: true, project: false, talk: false } };
  put(now);
  assert.ok(step1().classList.contains('is-done'));
  assert.ok(step2().classList.contains('is-active'));
  assert.match(seen(git()), /系统窗口/);

  put({ ...now, git: READY, install: null });
  assert.match(seen(git()), /^Git 装好了$/);
  advanceTimers(4100);
  assert.doesNotMatch(seen(step1()), /Git/);

  // Windows 没有那个系统窗口
  const gitRunning = bare({ git: lacking('git 的安装命令'), install: installOf('git', 'running') });
  assert.match(seen((await setupHarness(gitRunning)).step1()), /正在装 Git.*在弹出的系统窗口里点「安装」/);
  const win = seen((await setupHarness(gitRunning, { platform: 'win' })).step1());
  assert.match(win, /正在装 Git/);
  assert.doesNotMatch(win, /系统窗口/);
});

test('以后再装：默认收起，写明是哪两家；展开和焦点刷新后还在；接上的先打勾再收走，都能用就整行不出现', async () => {
  let now = bare();
  const { posts, put, step1, run, doc, advanceTimers } = await setupHarness(now);
  const later = () => step1().querySelector('.ob-later');
  const fold = later().querySelector('.ob-fold');
  assert.equal(seen(later()), '以后再装：Codex、Antigravity');
  assert.equal(fold.getAttribute('aria-expanded'), 'false');
  fold.fire('click');
  assert.match(seen(later()), /Codex 没装 安装 Codex 用官方安装命令，一两分钟 重新检查 Antigravity 没装 安装 Antigravity/);

  const one = btn(later(), '安装 Antigravity');
  one.focus();
  run('views.overview.rerender()');
  put(now);
  assert.ok(doc.activeElement === one, '焦点还在原来那个按钮上');
  assert.equal(later().querySelector('.ob-fold').getAttribute('aria-expanded'), 'true');
  one.fire('click');
  await flush();
  assert.deepEqual(posts, [{ url: '/api/setup/install', body: { tool: 'gemini' } }]);

  now = { ...now, engines: { ...now.engines, codex: READY } };
  put(now);
  assert.match(seen(later()), /Codex 可以用/);
  advanceTimers(4100);
  assert.match(seen(later()), /^以后再装：Antigravity /);
  assert.doesNotMatch(seen(later()), /Codex/);

  const both = await setupHarness(bare({ engines: { claude: lacking('x'), codex: READY, gemini: READY } }));
  assert.doesNotMatch(seen(both.step1()), /以后再装/);
});

test('后台还不会替用户装（没有 install 字段）：引导、小窗、系统检查照旧，显示命令和复制按钮', async () => {
  const old = bare({ git: lacking('git 的安装命令') });
  delete old.install;
  delete old.login;
  const { run, $, step1 } = await setupHarness(old);
  assert.match(seen(step1()), /claude 的安装命令 复制命令/);
  assert.match(seen(step1()), /Codex、Antigravity、WorkBuddy 可以以后再接，接上后写代码和查资料会分给它们/);
  assert.ok(btn(step1(), '重新检查').classList.contains('primary'));
  assert.doesNotMatch(seen(step1()), /安装 Claude Code|Git|以后再装/);
  assert.equal(step1().querySelector('[data-ob-setup]'), null);
  assert.equal(run('window.onboarding.setupCheck()'), null, '系统检查照旧写文字');
  run("page = 'roles'; teamSwitch.renderBar($('teamSwitchBar'));");
  $('teamSwitchBar').querySelector('[data-engine="codex"]').querySelector('.ob-eng-how').fire('click');
  assert.match(seen($('teamSwitchPop')), /codex 的安装命令 复制命令/);
  assert.equal($('teamSwitchPop').querySelector('[data-ob-setup]'), null);
});

test('团队页「怎么接上」小窗和设置的系统检查用同一套按钮：一处点了两处都跟着变，接上后小窗自己收起', async () => {
  let now = bare();
  const { run, $, put, posts, textOf } = await setupHarness(now, {
    files: ['app.js', 'monitor.js', 'member.js', 'now.js', 'team-switch.js', 'onboarding.js', 'overview.js', 'history.js', 'settings.js'],
    reply: (_u, body) => (now = { ...now, install: installOf(body.tool, 'running') }),
  });
  run("S.health = [{ id: 'setup', title: '三家能不能用', detail: '后台写的文字' }]; page = 'roles'; teamSwitch.renderBar($('teamSwitchBar'));");
  $('teamSwitchBar').querySelector('[data-engine="codex"]').querySelector('.ob-eng-how').fire('click');
  const pop = $('teamSwitchPop');
  await run("openSettings('check')");
  await flush();
  const all = seen($('settingsCheck'));
  assert.match(all, /三家能不能用 需留意 Claude Code 没装 安装 Claude Code/);
  assert.equal(all.split('三家能不能用').length, 2, '同一项不列两遍');
  assert.doesNotMatch(all, /后台写的文字|还差 Git/);

  const sys = () => $('settingsCheck').querySelector('.ob-tools');
  btn(pop, '安装 Codex').fire('click');
  await flush();
  assert.deepEqual(posts.filter((p) => p.url.startsWith('/api/setup/install')), [{ url: '/api/setup/install', body: { tool: 'codex' } }]);
  assert.match(seen(pop), /正在装 Codex · 已经/);
  assert.match(seen(sys()), /正在装 Codex · 已经/);
  assert.equal(btn(sys(), '安装 Claude Code').disabled, true);

  now = { ...now, engines: { ...now.engines, codex: lacking('codex 的登录命令', 'signed-out') }, install: null };
  put(now);
  assert.match(seen(pop), /登录 会打开终端和浏览器，照着登录就行/);
  assert.match(seen(sys()), /Codex 没登录 登录/);

  put({ ...now, engines: { ...now.engines, codex: READY } });
  assert.equal(pop.hidden, true);
  assert.match(textOf($('toasts')), /Codex 可以用了/);
  assert.match(seen(sys()), /Codex 可以用/);
});

test('团队页的开关条：你停用的、账号被停用的，没登录也有「启用」；没登录自动停用的没有，登录好会自己启用', async () => {
  const out = lacking('登录命令', 'signed-out');
  const { run, $, textOf } = await setupHarness(bare({ engines: { claude: READY, codex: out, gemini: out } }));
  const acts = (enginesOff) => {
    run(`page = 'roles'; S.enginesOff = ${JSON.stringify(enginesOff)}; teamSwitch.renderBar($('teamSwitchBar'));`);
    return ['codex', 'gemini'].map((e) => {
      const cap = $('teamSwitchBar').querySelector(`[data-engine="${e}"]`);
      assert.match(textOf(cap), /没登录.*怎么接上/);
      return cap.querySelectorAll('.ts-act').map((b) => [textOf(b), b.getAttribute('data-ts-act'), b.disabled]);
    });
  };
  assert.deepEqual(acts({ codex: { at: 1 }, gemini: { at: 1, why: 'suspended' } }), [[['启用', 'on:codex', false]], [['启用', 'on:gemini', false]]]);
  assert.deepEqual(acts({ codex: { at: 1, auto: 'signed-out' }, gemini: { at: 1, auto: 'signed-out' } }), [[], []]);
});

test('右侧额度面板的「没装」点一下就弹出安装小窗，不用先去团队页；装好登录后小窗自己收起', async () => {
  let now = bare();
  const { run, $, put, posts, textOf } = await setupHarness(now, {
    files: ['app.js', 'monitor.js', 'member.js', 'pause.js', 'now.js', 'team-switch.js', 'onboarding.js', 'overview.js'],
    reply: (_u, body) => (now = { ...now, install: installOf(body.tool, 'running') }),
  });
  run("page = 'overview'; S.enginesOff = { codex: { auto: 'missing', at: 1 }, gemini: { at: 1 } };");
  const badge = run("enginePauseNote('codex')");
  assert.equal(textOf(badge).replace(/\s+/g, ''), '没装安装');
  assert.equal(badge.getAttribute('aria-label'), 'Codex 没装，点一下安装');
  assert.equal(run("enginePauseNote('gemini')").tagName.toLowerCase(), 'div', '自己停用的不给安装入口');
  run('document').body.append(badge);
  badge.fire('click');
  const pop = $('teamSwitchPop');
  assert.equal(pop.hidden, false);
  btn(pop, '安装 Codex').fire('click');
  await flush();
  assert.deepEqual(posts.filter((p) => p.url.startsWith('/api/setup/install')), [{ url: '/api/setup/install', body: { tool: 'codex' } }]);
  assert.match(seen(pop), /正在装 Codex · 已经/);
  put({ ...now, install: null, engines: { ...now.engines, codex: READY } });
  assert.equal(pop.hidden, true);
});
