// 切换项目经理用哪家：无 S.main 降级、右栏三家各种状态按钮、快没额度顶栏提示条（互斥与先不换周期记住）、
// 两步切换窗口（满额提示、link + needTrust、copy 成功与复制失败、打不开、无项目、焦点返回）、
// 当前进展/侧栏/团队页卡片与命令项、连续刷新不换节点、文案按当前工具切换；
// 右栏额度写明「已用」、什么时候查的、新旧四种状态、多久更新一次。
// 末尾几条是团队页的「技能库」（skills.js）：用这里现成的假页面真的画出来（不碰页面的部分在 test/skills-page.test.mjs）。
// 最后一组是选模型：职位弹窗和卡片上的换人弹窗分「最新款」「旧款」、「出了新款自动换上」怎么显示、保存时 pinned 带什么，
// 模型的显示名字不写死（prettyModel），职位卡上的「固定」，替用户挑型号时先取最新款，名单晚到时已经选的不被冲掉。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import { sk, sampleNative } from './skills-sample.mjs';

const REPO = fileURLToPath(new URL('..', import.meta.url));
const PUBLIC = path.join(REPO, 'app/public');

function memoryStorage(init = {}) {
  const m = new Map(Object.entries(init));
  return {
    getItem: (k) => (m.has(k) ? m.get(k) : null),
    setItem: (k, v) => m.set(k, String(v)),
    removeItem: (k) => m.delete(k),
    has: (k) => m.has(k),
    keys: () => [...m.keys()],
  };
}

function createHarness({
  files = ['quota-age.js', 'app.js', 'monitor.js', 'member.js', 'pause.js', 'now.js', 'parts-table.js', 'flow.js', 'team-switch.js', 'skills.js', 'roles.js', 'onboarding.js', 'main-switch.js', 'settings.js'],
  fetchImpl,
  local = {},
  session = {},
  clipboardFail = false,
  reducedMotion = false,
} = {}) {
  const camel = (s) => s.replace(/-([a-z])/g, (_, c) => c.toUpperCase());
  const ids = new Map();

  function matchPart(el, part) {
    const clean = part.replace(/:not\(([^)]+)\)/g, '');
    for (const [, neg] of part.matchAll(/:not\(([^)]+)\)/g)) {
      if (neg === ':disabled' && el.disabled) return false;
    }
    const tagM = /^[a-z][a-z0-9]*/i.exec(clean);
    if (tagM && el.tagName !== tagM[0].toUpperCase()) return false;
    for (const [, id] of clean.matchAll(/#([\w-]+)/g)) if (el.id !== id) return false;
    for (const [, cls] of clean.matchAll(/\.([\w-]+)/g)) if (!el.classList.contains(cls)) return false;
    for (const [, attr, val] of clean.matchAll(/\[([\w-]+)(?:="([^"]*)")?\]/g)) {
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
      this.offsetWidth = 360;
      this.offsetHeight = 200;
      this.scrollTop = 0;
      this.scrollHeight = 0;
      this.selectionStart = 0;
      this.selectionEnd = 0;
    }
    get isConnected() {
      return !!this._root || !!this.parentNode?.isConnected;
    }
    get childElementCount() {
      return this.children.filter((c) => c instanceof El).length;
    }
    get options() {
      return this.querySelectorAll('option');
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
      if (k === 'value') this.value = String(v);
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
        if (stopped || type === 'close' || type === 'cancel' || type === 'focus' || type === 'blur') break;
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
    focus(opts) {
      this._focusOpts = opts;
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
      return { width: 320, height: 32, left: 40, top: 60, right: 360, bottom: 92 };
    }
    getClientRects() {
      return this.hidden ? [] : [this.getBoundingClientRect()];
    }
  }

  const DIALOG_IDS = new Set(['newProjectDlg', 'meetDlg', 'planDlg', 'confirmDlg', 'roleDlg', 'settingsDlg', 'diffDlg', 'mainSwitchDlg']);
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

  for (const cid of ['overviewView', 'projectView', 'rolesView', 'meetingView', 'reportView']) {
    const card = ensureId(cid, 'section');
    const head = new El('header');
    head.className = 'card-head';
    card.append(head);
  }
  const canvas = ensureId('flowCanvas');
  canvas.setAttribute('aria-label', '任务图。拖空白处移动，按住 Command 滚动缩放，把任务拖到另一行就换人。已完成的可以展开到图上，按完成日期一天一块排在正在做的左边，最近做完的挨着正在做；已完成的不能拖去换人。在卡片上按回车或空格看详情，有分工时从第一人开始，按 Tab 依次查看。');
  const world = ensureId('flowWorld');
  world.append(ensureId('flowEdges'), ensureId('flowNodes'));
  canvas.append(ensureId('flowLanes'), world);
  ensureId('view-flow').append(ensureId('flowBar'), canvas, ensureId('flowPanel'), ensureId('flowEmpty'));
  ensureId('obGlobalBanner').hidden = true;
  ensureId('mswGlobalBanner').hidden = true;
  ensureId('jobDetail').hidden = true;
  ensureId('mainSwitchDlg');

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

  const copied = [];
  const localStore = memoryStorage(local);
  const sessionStore = memoryStorage(session);
  const defaultFetch = async () => ({
    ok: true,
    status: 200,
    json: async () => ({ events: [], context: [], tasks: [], config: sampleCfg, defaults: sampleCfg, engines: {} }),
  });

  const ctx = vm.createContext({
    document: doc,
    Node: El,
    CSS: { escape: (x) => String(x) },
    navigator: {
      userAgent: '',
      clipboard: {
        writeText: async (txt) => {
          if (clipboardFail) throw new Error('clipboard denied');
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
    setTimeout: () => 0,
    clearTimeout() {},
    setInterval: () => 0,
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

function sampleRoles(mainEng = 'claude') {
  return [
    { id: 'pm', name: '项目经理', engine: mainEng, engineLabel: mainEng === 'codex' ? 'Codex' : mainEng === 'gemini' ? 'Antigravity' : 'Claude Code', mode: 'self', modeLabel: '项目经理兼任', model: 'claude-opus-5-5', main: true, color: '#e0742f', desc: '统筹任务' },
    { id: 'backend', name: '后端大师', engine: 'codex', engineLabel: 'Codex', mode: 'write', modeLabel: '写代码', model: 'gpt-6.3-astra', color: '#4a5568', desc: '写后台' },
  ];
}

test('index.html 正确引入 main-switch.css、main-switch.js、顶栏提示与切换弹窗', () => {
  const html = fs.readFileSync(path.join(PUBLIC, 'index.html'), 'utf8');
  assert.ok(html.indexOf('/main-switch.css') > html.indexOf('/onboarding.css'));
  assert.ok(html.indexOf('/main-switch.js') > html.indexOf('/onboarding.js'));
  assert.match(html, /id="mswGlobalBanner"/);
  assert.match(html, /id="mainSwitchDlg"/);
});

test('没有 S.main 时整块切换 UI 不出现，页面照旧能用', async () => {
  const h = createHarness();
  const { run, $, textOf } = h;
  run(`
    S.roles = ${JSON.stringify(sampleRoles('claude'))};
    S.projects = [{ name: '甲', dir: '/tmp/a', state: 'off' }];
    current = '甲';
    page = 'project';
    window.mainSwitch.sync();
    renderEngines();
    renderTeam(true);
    views.now.show();
  `);
  await flush();

  assert.equal($('engines').querySelector('.msw-pm-badge'), null);
  assert.equal($('engines').querySelector('.msw-eng-btn'), null);
  assert.equal($('mswGlobalBanner').hidden, true);
  assert.equal($('nowBody').querySelector('.msw-card-eng'), null);
  assert.equal($('team').querySelector('.msw-side-eng'), null);
  assert.equal(run('mainAppName()'), 'Claude 桌面软件');
  assert.equal(run("inMainApp('里')"), '在 Claude 桌面软件里');
  assert.equal(run('window.mainSwitch.commandItems().length'), 0);

  // 团队页 PM 卡保持原有锁定样式
  run("page = 'roles'; views.roles.render();");
  const foot = $('badgeGrid').querySelector('.badge-foot.locked');
  assert.ok(foot, '没有 S.main 时项目经理卡应保持原锁定样式');
  assert.match(foot.getAttribute('title'), /只能用 Claude Code/);
  assert.equal($('badgeGrid').querySelector('.msw-role-btn'), null);
  assert.match(textOf($('nowBody')), /在 Claude 桌面软件中打开本项目文件夹/);
});

test('右栏额度：现在那家带「项目经理」小标，别家按 ready/full/missing/signed-out/off 正确显示按钮或状态', () => {
  const h = createHarness();
  const { run, $, textOf } = h;

  // 场景 1：claude 当前、codex 满额但可用、gemini 正常可用
  run(`
    S.roles = ${JSON.stringify(sampleRoles('claude'))};
    S.main = {
      engine: 'claude',
      since: null,
      from: null,
      options: [
        { engine: 'claude', name: 'Claude Code', current: true, state: 'ready', usedShort: 88, usedLong: 91, resetsAt: Date.now() + 3600000, full: false, off: false },
        { engine: 'codex', name: 'Codex', current: false, state: 'ready', usedShort: 100, usedLong: 40, resetsAt: Date.now() + 7200000, full: true, off: false },
        { engine: 'gemini', name: 'Antigravity', current: false, state: 'ready', usedShort: 12, usedLong: 20, resetsAt: null, full: false, off: false },
      ],
      suggest: null,
    };
    renderEngines();
  `);
  const claudeRow = $('engines').querySelector('[data-engine="claude"]');
  const codexRow = $('engines').querySelector('[data-engine="codex"]');
  const geminiRow = $('engines').querySelector('[data-engine="gemini"]');
  assert.equal(textOf(claudeRow.querySelector('.msw-pm-badge')), '项目经理');
  assert.equal(claudeRow.querySelector('.msw-eng-btn'), null);
  assert.equal(textOf(codexRow.querySelector('.msw-eng-btn')), '换过去', '满了的也允许换过去');
  assert.equal(textOf(geminiRow.querySelector('.msw-eng-btn')), '换过去');

  // 场景 2：codex 没装、gemini 没登录 → 都不显示按钮，照旧写没装/没登录
  run(`
    S.main.options = [
      { engine: 'claude', name: 'Claude Code', current: true, state: 'ready', usedShort: 20, usedLong: 30, resetsAt: null, full: false, off: false },
      { engine: 'codex', name: 'Codex', current: false, state: 'missing', usedShort: null, usedLong: null, resetsAt: null, full: false, off: false },
      { engine: 'gemini', name: 'Antigravity', current: false, state: 'signed-out', usedShort: null, usedLong: null, resetsAt: null, full: false, off: false },
    ];
    renderEngines();
  `);
  assert.equal($('engines').querySelector('[data-engine="codex"] .msw-eng-btn'), null);
  assert.match(textOf($('engines').querySelector('[data-engine="codex"]')), /没装/);
  assert.equal($('engines').querySelector('[data-engine="gemini"] .msw-eng-btn'), null);
  assert.match(textOf($('engines').querySelector('[data-engine="gemini"]')), /没登录/);

  // 场景 3：手动停用 → 不显示按钮
  run(`
    S.enginesOff = { codex: { at: Date.now() } };
    S.main.options[1] = { engine: 'codex', name: 'Codex', current: false, state: 'ready', usedShort: 10, usedLong: 10, resetsAt: null, full: false, off: true };
    renderEngines();
  `);
  assert.equal($('engines').querySelector('[data-engine="codex"] .msw-eng-btn'), null);
  assert.match(textOf($('engines').querySelector('[data-engine="codex"]')), /已停用/);
  assert.equal($('engines').querySelector('[data-engine="codex"] .epause-off').getAttribute('title'), '已手动停用，可在「团队」页重新启用');
});

test('它说账号被停用了：右栏、团队页的开关条、换人弹窗、切换窗口都写「账号被停用」，不写「已停用」；顶栏提示条不说成快没额度', () => {
  const h = createHarness();
  const { run, $, textOf } = h;
  run(`
    S.roles = ${JSON.stringify(sampleRoles('claude'))};
    S.main = {
      engine: 'claude',
      since: null,
      from: null,
      options: [
        { engine: 'claude', name: 'Claude Code', current: true, state: 'ready', usedShort: 20, usedLong: 30, resetsAt: null, full: false, off: false },
        { engine: 'codex', name: 'Codex', current: false, state: 'ready', usedShort: 10, usedLong: 10, resetsAt: null, full: false, off: true, suspended: true },
        { engine: 'gemini', name: 'Antigravity', current: false, state: 'ready', usedShort: 10, usedLong: 15, resetsAt: null, full: false, off: false },
      ],
      suggest: null,
    };
    S.enginesOff = { codex: { at: Date.now() } };
    renderEngines();
  `);
  const row = () => $('engines').querySelector('[data-engine="codex"]');
  assert.match(textOf(row()), /已停用/);

  // 先手动停用、后来才知道是账号被停用：文字跟着换（内容变了要重画）
  run("S.enginesOff = { codex: { at: Date.now(), why: 'suspended' } }; renderEngines();");
  assert.match(textOf(row()), /账号被停用/);
  assert.doesNotMatch(textOf(row()), /已停用/);
  assert.equal(row().querySelector('.msw-eng-btn'), null);
  assert.equal(row().querySelector('.epause-off').getAttribute('title'), 'Codex 说你的账号被停用了，申诉通过了再到「团队」页启用');

  // 团队页的开关条：「启用」照样给，悬停写清什么时候再点
  run("page = 'roles'; views.roles.render();");
  const cap = $('teamSwitchBar').querySelector('[data-engine="codex"]');
  assert.match(textOf(cap.querySelector('.ts-stat')), /^账号被停用 · \d\d-\d\d 起$/);
  const on = cap.querySelector('[data-ts-act="on:codex"]');
  assert.deepEqual([textOf(on), on.disabled, on.getAttribute('title')], ['启用', false, '申诉通过了再启用']);

  // 职位卡上的换人弹窗：那一家选不了，下面写「账号被停用」
  $('badgeGrid').querySelector('[data-role-foot="backend"]').fire('click');
  const seg = $('teamSwitchPop').querySelectorAll('.ts-eng-seg button').find((b) => textOf(b).includes('Codex'));
  assert.equal(textOf(seg.querySelector('.ts-off-sub')), '账号被停用');
  assert.deepEqual([seg.disabled, seg.getAttribute('title')], [true, 'Codex 账号被停用']);
  run('window.teamSwitch.close();');

  // 切换项目经理：写明为什么选不了
  assert.deepEqual({ ...run("window.mainSwitch.engineAction('codex')") }, { kind: 'unavailable', reason: '账号被停用' });
  run('window.mainSwitch.open(null);');
  const pick = $('mainSwitchDlg').querySelectorAll('.msw-pick button').map(textOf);
  assert.ok(pick.includes('Codex（账号被停用）'), pick.join('、'));
  $('mainSwitchDlg').close();

  // 项目经理自己用的那家说账号被停用了：中控停不了它，提示条照实说；反过来换过去的那家是这样，也写明
  run(`
    S.enginesOff = {};
    Object.assign(S.main.options[0], { full: true, suspended: true });
    Object.assign(S.main.options[1], { full: true, off: false, suspended: true });
    S.main.suggest = { engine: 'gemini', reason: 'Claude Code 说账号被停用了' };
    window.mainSwitch.sync();
  `);
  assert.equal($('mswGlobalBanner').hidden, false);
  assert.match(textOf($('mswGlobalBanner')), /Claude Code 说账号被停用了，项目经理可以换到 Antigravity 接着干/);
  run("window.mainSwitch.open('codex');");
  assert.equal(textOf($('mainSwitchDlg').querySelector('.msw-full-warn')), '它说账号被停用了，换过去多半也干不了活');
  $('mainSwitchDlg').close();
});

// 右栏额度的几条测试把页面的时钟固定在这一刻（本机时区），几点几分好核对
const QUOTA_AT = new Date(2026, 11, 21, 15, 30).getTime();
const MIN = 60000;
// 一家的额度：ageMin 分钟前查的，5 小时已用 47%、7 天已用 92%
const quotaOf = (ageMin, more = {}) => ({
  updated: QUOTA_AT - ageMin * MIN,
  short: { used: 47, resetsAt: QUOTA_AT + 90 * MIN },
  long: { used: 92, resetsAt: QUOTA_AT + 3 * 1440 * MIN },
  shortLabel: '5 小时',
  longLabel: '7 天',
  ...more,
});

// Claude Code 是现在的项目经理（没有「换过去」按钮），Codex、Antigravity 能换过去（有按钮）
function quotaPanel(usage) {
  const h = createHarness();
  const draw = (next) => {
    h.run(`S.usage = ${JSON.stringify(next)}; renderEngines();`);
  };
  h.run(`
    Date.now = () => ${QUOTA_AT};
    S.roles = ${JSON.stringify(sampleRoles('claude'))};
    S.main = {
      engine: 'claude',
      options: [
        { engine: 'claude', name: 'Claude Code', current: true, state: 'ready' },
        { engine: 'codex', name: 'Codex', current: false, state: 'ready' },
        { engine: 'gemini', name: 'Antigravity', current: false, state: 'ready' },
      ],
      suggest: null,
    };
  `);
  draw(usage);
  const row = (eng) => h.$('engines').querySelector(`.engine[data-engine="${eng}"]`);
  return {
    ...h,
    draw,
    row,
    text: (eng) => h.textOf(row(eng)).replace(/\s+/g, ' '),
    // 名字下面那一行：小标、什么时候查的、读取失败
    time: (eng) => h.textOf(row(eng).querySelector('.etime')).trim(),
    bars: (eng) => row(eng).querySelectorAll('circle').filter((c) => c.classList.contains('bar')).length,
  };
}

test('右栏额度：每个百分比前写「已用」；新的、旧数据、已过期、还没有数据四种状态分得开，有没有「换过去」按钮都写什么时候查的', () => {
  const html = fs.readFileSync(path.join(PUBLIC, 'index.html'), 'utf8');
  assert.ok(html.indexOf('src="/quota-age.js"') > 0 && html.indexOf('src="/quota-age.js"') < html.indexOf('src="/app.js"'));

  // 新的（没有按钮）、旧数据（有按钮）、已过期（有按钮）
  const p = quotaPanel({ claude: quotaOf(8), codex: quotaOf(45), gemini: quotaOf(180) });
  assert.equal(p.row('claude').querySelector('.msw-eng-btn'), null);
  assert.ok(p.row('codex').querySelector('.msw-eng-btn') && p.row('gemini').querySelector('.msw-eng-btn'));
  assert.equal(p.time('claude'), '8 分钟前查的');
  assert.equal(p.time('codex'), '旧数据 14:45 查的');
  assert.equal(p.time('gemini'), '已过期 12:30 查的');
  for (const [eng, state] of [['claude', 'fresh'], ['codex', 'old'], ['gemini', 'expired']]) {
    assert.ok(p.row(eng).classList.contains(`q-${state}`), `${eng} 应是 q-${state}`);
    assert.match(p.text(eng), /5 小时 已用 47% 约 17:00 恢复/);
    assert.match(p.text(eng), /7 天 已用 92% 12月24日恢复/);
    assert.equal(p.row(eng).querySelectorAll('.eq .dot-row').length, 2, `${eng} 两行额度都应带 .dot-row（由样式画「·」并在换行行首裁掉）`);
    assert.doesNotMatch(p.text(eng), /(?<!已用 )(?<!\d)\d+%/, '百分比前面都要有「已用」');
    assert.equal(p.bars(eng), 2);
    // 位置固定：都在名字那一行的下面单独一行，不在名字行里
    const eb = p.row(eng).querySelector('.eb');
    assert.ok(eb.children[0].classList.contains('eh') && eb.children[1].classList.contains('etime'), `${eng} 的查询时间应紧跟在名字行下面`);
  }
  assert.equal(p.row('claude').querySelector('b').style['--qc'], 'var(--q-ok)');
  assert.equal(p.row('claude').querySelector('.ring').getAttribute('title'), '外圈：5 小时已用；内圈：7 天已用');

  // 昨天查的写「昨天」
  p.draw({ codex: quotaOf(24 * 60) });
  assert.equal(p.time('codex'), '已过期 昨天 15:30 查的');

  // 没查到过：不写百分比，环是虚线
  assert.equal(p.time('claude'), '还没有数据');
  assert.ok(p.row('claude').classList.contains('q-none'));
  assert.doesNotMatch(p.text('claude'), /%/);
  assert.equal(p.bars('claude'), 0);
  assert.ok(p.row('claude').querySelectorAll('circle').every((c) => c.getAttribute('stroke-dasharray') === '2 4'));
});

test('右栏额度：多久更新一次看 Codex 的 auto；过了恢复时间写「已恢复」；读取失败和新旧可以同时出现', () => {
  const how = (codex) => quotaPanel({ codex }).text('codex');
  // 没查到过的那一行
  assert.match(how({ auto: true }), /还没有数据 每 10 分钟自动查一次/);
  assert.match(how({ auto: false }), /还没有数据 用一次 Codex 才更新/);
  assert.match(how(null), /还没有数据 用一次 Codex 才更新/);

  // 悬停提示、「已恢复」后面那句
  const over = { short: { used: 100, resetsAt: QUOTA_AT - MIN } };
  const p = quotaPanel({ claude: quotaOf(8, over), codex: quotaOf(8, { ...over, auto: true }), gemini: quotaOf(8, over) });
  assert.match(p.text('claude'), /5 小时 已恢复 活跃时每 5 分钟自动更新/);
  assert.match(p.text('codex'), /5 小时 已恢复 每 10 分钟自动查一次/);
  assert.match(p.text('gemini'), /5 小时 已恢复 用一次 Antigravity 才更新/);
  assert.ok(p.row('claude').querySelector('.eq .dot-row'), '已恢复这一行也带 .dot-row');
  assert.doesNotMatch(p.text('codex'), /100%/, '过了恢复时间的旧百分比不再写');
  assert.equal(p.row('codex').querySelector('.et').getAttribute('title'), '每 10 分钟自动查一次');
  p.draw({ codex: quotaOf(8, over) });
  assert.match(p.text('codex'), /5 小时 已恢复 用一次 Codex 才更新/);
  assert.equal(p.row('codex').querySelector('.et').getAttribute('title'), '用一次 Codex 才更新');

  // 最近一次查询失败：之前查到的数照旧显示，原因在悬停提示里；一次都没查到过的，原因直接写出来
  p.draw({ codex: quotaOf(45, { auto: true, error: 'Codex 没登录' }), gemini: { updated: null, short: null, long: null, error: '读额度超时，稍后自动重试' } });
  assert.equal(p.time('codex'), '旧数据 14:45 查的 读取失败');
  assert.match(p.text('codex'), /已用 47%/);
  assert.equal(p.row('codex').querySelector('.ewarn').getAttribute('title'), 'Codex 没登录');
  assert.equal(p.time('gemini'), '还没有数据 读取失败');
  assert.match(p.text('gemini'), /读额度超时，稍后自动重试/);
});

test('右栏额度：显示的内容没变时连续刷新不换节点，「8 分钟前」走到「9 分钟前」时重画', () => {
  const p = quotaPanel({ codex: quotaOf(8) });
  const first = p.row('codex');
  p.run(`Date.now = () => ${QUOTA_AT + 20_000}; renderEngines(); renderEngines();`);
  assert.strictEqual(p.row('codex'), first);
  p.run(`Date.now = () => ${QUOTA_AT + MIN}; renderEngines();`);
  assert.notStrictEqual(p.row('codex'), first);
  assert.equal(p.time('codex'), '9 分钟前查的');
});

test('快没额度顶栏提示条：出现、与 Claude 未连上互斥、点先不换记住本周期、下个周期恢复出现、重复 sync 不换节点', () => {
  const h = createHarness();
  const { run, $, textOf, localStore } = h;
  const reset1 = Date.now() + 3600000;
  const reset2 = reset1 + 5 * 3600000;

  run(`
    S.roles = ${JSON.stringify(sampleRoles('claude'))};
    S.main = {
      engine: 'claude',
      since: null,
      from: null,
      options: [
        { engine: 'claude', name: 'Claude Code', current: true, state: 'ready', usedShort: 92, usedLong: 91, resetsAt: ${reset1}, full: false, off: false },
        { engine: 'codex', name: 'Codex', current: false, state: 'ready', usedShort: 40, usedLong: 30, resetsAt: null, full: false, off: false },
        { engine: 'gemini', name: 'Antigravity', current: false, state: 'ready', usedShort: 10, usedLong: 15, resetsAt: null, full: false, off: false },
      ],
      suggest: { engine: 'gemini', reason: 'Claude Code 7 天额度 91%' },
    };
    window.mainSwitch.sync();
  `);

  const banner = $('mswGlobalBanner');
  assert.equal(banner.hidden, false);
  assert.match(textOf(banner), /Claude Code 快没额度了，项目经理可以换到 Antigravity 接着干/);
  const btn1 = banner.querySelector('[data-msw-act="switch"]');
  assert.equal(btn1.textContent, '换过去');
  assert.equal(banner.querySelector('[data-msw-act="dismiss"]').textContent, '先不换');

  // 连续 sync() 不换节点
  run('window.mainSwitch.sync(); window.mainSwitch.sync();');
  assert.strictEqual(banner.querySelector('[data-msw-act="switch"]'), btn1, '连续刷新不应重建提示条按钮');

  // 「Claude Code 还没连上」优先，两者不同时出现
  run(`
    S.setup = {
      engines: { claude: { state: 'signed-out' }, codex: { state: 'ready' }, gemini: { state: 'ready' } },
      steps: { claude: false, project: true, talk: true },
      done: true,
      dismissed: false,
      tips: [],
    };
    page = 'roles';
    window.onboarding.sync();
  `);
  assert.equal($('obGlobalBanner').hidden, false, 'Claude 未连上顶栏应显示');
  assert.equal(banner.hidden, true, 'Claude 未连上时额度切换提示条不应同时出现');

  // Claude 恢复后，切换提示条重新出现
  run(`
    S.setup.engines.claude.state = 'ready';
    S.setup.steps.claude = true;
    window.onboarding.sync();
    window.mainSwitch.sync();
  `);
  assert.equal($('obGlobalBanner').hidden, true);
  assert.equal(banner.hidden, false);

  // 点「先不换」→ 记进 localStorage（键带恢复时间），本周期不再出现
  banner.querySelector('[data-msw-act="dismiss"]').fire('click');
  assert.equal(banner.hidden, true);
  assert.equal(localStore.getItem(`zk.mainSwitch.dismiss.claude.${reset1}`), '1');
  run('window.mainSwitch.sync();');
  assert.equal(banner.hidden, true, '同一周期再次刷新仍不出现');

  // 到了下一个恢复周期（resetsAt 变了）→ 再次出现
  run(`S.main.options[0].resetsAt = ${reset2}; window.mainSwitch.sync();`);
  assert.equal(banner.hidden, false, '新的额度周期应重新出现');
});

test('窗口两步流程：满额黄字警告、取消还焦点、link + needTrust、copy 成功与复制失败、打不开、无项目', async () => {
  const posts = [];
  let openMode = 'link-trust';
  const today1241 = new Date();
  today1241.setHours(12, 41, 0, 0);

  const makeFetch = () => async (url, opts = {}) => {
    const u = String(url);
    if (opts.method === 'POST') {
      const body = opts.body ? JSON.parse(opts.body) : {};
      posts.push({ url: u, body });
      if (u === '/api/main') {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            ok: true,
            project: body.project || null,
            main: {
              engine: body.engine,
              since: Date.now(),
              from: 'claude',
              options: [
                { engine: 'claude', name: 'Claude Code', current: body.engine === 'claude', state: 'ready', usedShort: 95, usedLong: 91, resetsAt: null, full: false, off: false },
                { engine: 'codex', name: 'Codex', current: body.engine === 'codex', state: 'ready', usedShort: 100, usedLong: 50, resetsAt: today1241.getTime(), full: true, off: false },
                { engine: 'gemini', name: 'Antigravity', current: body.engine === 'gemini', state: 'ready', usedShort: 10, usedLong: 15, resetsAt: null, full: false, off: false },
              ],
              suggest: null,
            },
            open: { prompt: '你现在是「甲」的项目经理。先读 /tmp/handoff.md，照里面做。' },
          }),
        };
      }
      if (u.endsWith('/open-main')) {
        if (openMode === 'link-trust') {
          return { ok: true, status: 200, json: async () => ({ ok: true, engine: 'codex', how: 'link', prompt: body.prompt || '', copy: false, needTrust: true }) };
        }
        if (openMode === 'copy') {
          return { ok: true, status: 200, json: async () => ({ ok: true, engine: 'gemini', how: 'folder', prompt: body.prompt || '', copy: true, needTrust: false }) };
        }
        if (openMode === 'fail') {
          return { ok: true, status: 200, json: async () => ({ ok: false, error: '没找到 Antigravity 应用', url: 'https://antigravity.google/download' }) };
        }
      }
    }
    return { ok: true, status: 200, json: async () => ({ events: [], context: [], tasks: [] }) };
  };

  // 1) 完整流程 + link + needTrust + 取消返还焦点
  const h = createHarness({ fetchImpl: makeFetch() });
  const { run, $, doc, textOf, copied } = h;
  run(`
    refresh = async () => true;
    S.roles = ${JSON.stringify(sampleRoles('claude'))};
    S.projects = [{ name: '甲', dir: '/tmp/a', state: 'idle' }];
    current = '甲';
    S.main = {
      engine: 'claude',
      since: null,
      from: null,
      options: [
        { engine: 'claude', name: 'Claude Code', current: true, state: 'ready', usedShort: 88, usedLong: 91, resetsAt: null, full: false, off: false },
        { engine: 'codex', name: 'Codex', current: false, state: 'ready', usedShort: 100, usedLong: 50, resetsAt: ${today1241.getTime()}, full: true, off: false },
        { engine: 'gemini', name: 'Antigravity', current: false, state: 'ready', usedShort: 10, usedLong: 15, resetsAt: null, full: false, off: false },
      ],
      suggest: null,
    };
    renderEngines();
  `);

  const codexBtn = $('engines').querySelector('[data-msw-engine="codex"]');
  codexBtn.focus();
  codexBtn.fire('click');
  const dlg = $('mainSwitchDlg');
  assert.equal(dlg.open, true);
  const step1Text = textOf(dlg);
  assert.match(step1Text, /项目经理换到 Codex/);
  assert.match(step1Text, /已用\s+88%/);
  assert.match(step1Text, /已用\s+91%/);
  assert.match(step1Text, /已用\s+100%/);
  assert.match(step1Text, /进度不会丢，任务图和交接它都看得到/);
  assert.match(step1Text, /写代码、审查的分工不变/);
  assert.match(step1Text, /随时能换回来/);
  assert.match(step1Text, /它现在也满了，约 12:41 恢复/);

  // 点取消：关闭并把焦点还给原来的「换过去」按钮
  dlg.querySelector('[data-close]').fire('click');
  assert.equal(dlg.open, false);
  assert.strictEqual(doc.activeElement, codexBtn, '关掉窗口后焦点应回到原来的按钮');

  // 重新打开并确认切换 → 变成第二步
  codexBtn.fire('click');
  dlg.querySelector('[data-msw-confirm]').fire('click');
  await flush();
  assert.deepEqual(posts.at(-1), { url: '/api/main', body: { engine: 'codex', project: '甲' } });
  assert.equal(dlg.open, true);
  assert.match(textOf(dlg), /换好了。去跟它说第一句/);
  assert.equal(textOf(dlg.querySelector('[data-msw-open]')), '打开 Codex');

  // 点「打开 Codex」：how=link + needTrust=true，且请求体里真的带上了第一句开场白
  dlg.querySelector('[data-msw-open]').fire('click');
  await flush();
  assert.equal(posts.at(-1).url, '/api/projects/%E7%94%B2/open-main');
  assert.equal(posts.at(-1).body.prompt, '你现在是「甲」的项目经理。先读 /tmp/handoff.md，照里面做。', 'open-main 请求必须带上第一句开场白');
  assert.match(textOf(dlg), /第一句已经填好，按回车就行。它会问要不要信任 Yggdrasil 的钩子，点信任。/);

  // 2) copy=true 成功（Antigravity）
  openMode = 'copy';
  dlg.close();
  $('engines').querySelector('[data-msw-engine="gemini"]').fire('click');
  dlg.querySelector('[data-msw-confirm]').fire('click');
  await flush();
  assert.equal(textOf(dlg.querySelector('[data-msw-open]')), '打开 Antigravity');
  dlg.querySelector('[data-msw-open]').fire('click');
  await flush();
  assert.equal(posts.at(-1).body.prompt, '你现在是「甲」的项目经理。先读 /tmp/handoff.md，照里面做。');
  assert.match(copied.at(-1), /你现在是「甲」的项目经理/);
  assert.match(textOf(dlg), /第一句已经复制好。在 Antigravity 里选「[^」]+」文件夹，新开对话，粘贴、回车。/);
  assert.equal(dlg.querySelector('[data-msw-copy]'), null, '自动复制成功时不需要再显示手动复制框');

  // 3) 打不开（ok: false）：写原因 + 给那句话和复制按钮
  openMode = 'fail';
  dlg.querySelector('[data-msw-open]').fire('click');
  await flush();
  assert.match(textOf(dlg), /没找到 Antigravity 应用/);
  assert.match(textOf(dlg), /你现在是「甲」的项目经理/);
  assert.ok(dlg.querySelector('[data-msw-copy]'), '打不开时应提供复制按钮');
  assert.equal(dlg.querySelector('a').getAttribute('href'), 'https://antigravity.google/download');

  // 4) copy=true 但剪贴板复制失败 → 显示第一句话 + 复制按钮
  openMode = 'copy';
  const hFail = createHarness({ fetchImpl: makeFetch(), clipboardFail: true });
  hFail.run(`
    refresh = async () => true;
    S.roles = ${JSON.stringify(sampleRoles('claude'))};
    S.projects = [{ name: '甲', dir: '/tmp/a', state: 'idle' }];
    current = '甲';
    S.main = {
      engine: 'claude',
      options: [
        { engine: 'claude', name: 'Claude Code', current: true, state: 'ready', usedShort: 10, usedLong: 10, resetsAt: null, full: false, off: false },
        { engine: 'gemini', name: 'Antigravity', current: false, state: 'ready', usedShort: 10, usedLong: 10, resetsAt: null, full: false, off: false },
      ],
      suggest: null,
    };
    window.mainSwitch.open('gemini');
  `);
  hFail.$('mainSwitchDlg').querySelector('[data-msw-confirm]').fire('click');
  await flush();
  hFail.$('mainSwitchDlg').querySelector('[data-msw-open]').fire('click');
  await flush();
  const failCopyText = hFail.textOf(hFail.$('mainSwitchDlg'));
  assert.match(failCopyText, /你现在是「甲」的项目经理/);
  assert.ok(hFail.$('mainSwitchDlg').querySelector('[data-msw-copy]'), '复制失败应把那句话显示出来并放复制按钮');

  // 5) 一个项目都没有 → 只显示「换好了」，没有「打开 …」按钮
  const hEmpty = createHarness({ fetchImpl: makeFetch() });
  hEmpty.run(`
    refresh = async () => true;
    S.roles = ${JSON.stringify(sampleRoles('claude'))};
    S.projects = [];
    current = null;
    S.main = {
      engine: 'claude',
      options: [
        { engine: 'claude', name: 'Claude Code', current: true, state: 'ready', usedShort: 10, usedLong: 10, resetsAt: null, full: false, off: false },
        { engine: 'codex', name: 'Codex', current: false, state: 'ready', usedShort: 10, usedLong: 10, resetsAt: null, full: false, off: false },
      ],
      suggest: null,
    };
    window.mainSwitch.open('codex');
  `);
  hEmpty.$('mainSwitchDlg').querySelector('[data-msw-confirm]').fire('click');
  await flush();
  assert.equal(hEmpty.$('mswDlgTitle').textContent, '换好了');
  assert.equal(hEmpty.$('mainSwitchDlg').querySelector('[data-msw-open]'), null);
});

test('当前进展、侧边栏、成员弹窗、团队页卡片、命令项与连续刷新不换节点', async () => {
  const h = createHarness();
  const { run, $, textOf } = h;

  run(`
    S.roles = ${JSON.stringify(sampleRoles('codex'))};
    S.projects = [{ name: '甲', dir: '/tmp/a', state: 'idle' }];
    current = '甲';
    page = 'project';
    S.main = {
      engine: 'codex',
      since: Date.now(),
      from: 'claude',
      options: [
        { engine: 'claude', name: 'Claude Code', current: false, state: 'ready', usedShort: 20, usedLong: 30, resetsAt: null, full: false, off: false },
        { engine: 'codex', name: 'Codex', current: true, state: 'ready', usedShort: 30, usedLong: 25, resetsAt: null, full: false, off: false },
        { engine: 'gemini', name: 'Antigravity', current: false, state: 'ready', usedShort: 10, usedLong: 10, resetsAt: null, full: false, off: false },
      ],
      suggest: null,
    };
    renderEngines();
    renderTeam(true);
    views.now.show();
  `);
  await flush();

  // 连续刷新不换节点（右栏额度 + 右栏成员）
  const engBtn1 = $('engines').querySelector('[data-msw-engine="gemini"]');
  const sideBtn1 = $('team').querySelector('.msw-side-eng');
  assert.ok(engBtn1 && sideBtn1);
  assert.match(textOf(sideBtn1), /Codex/);
  run('renderEngines(); renderEngines(); renderTeam(); renderTeam();');
  assert.strictEqual($('engines').querySelector('[data-msw-engine="gemini"]'), engBtn1, '连续刷新不应重建额度切换按钮');
  assert.strictEqual($('team').querySelector('.msw-side-eng'), sideBtn1, '连续刷新不应重建侧栏项目经理引擎按钮');

  // 点侧栏项目经理名字下面的引擎按钮 → 打开切换窗口，不触发成员弹窗
  sideBtn1.fire('click');
  assert.equal($('mainSwitchDlg').open, true);
  assert.equal($('memberPop').hidden, true);
  $('mainSwitchDlg').close();

  // 点侧栏项目经理行本身 → 打开成员弹窗，里面也有「现在用 Codex」和「换一家」按钮
  $('team').querySelector('.member[data-role="pm"]').fire('click');
  assert.equal($('memberPop').hidden, false);
  assert.match(textOf($('memberPop')), /现在用 Codex/);
  $('memberPop').querySelector('.msw-pop-btn').fire('click');
  assert.equal($('memberPop').hidden, true);
  assert.equal($('mainSwitchDlg').open, true);
  $('mainSwitchDlg').close();

  // 点「当前进展」页项目经理卡片名字下面的引擎按钮 → 打开同一个窗口
  const nowBtn = $('nowBody').querySelector('.msw-card-eng');
  assert.ok(nowBtn);
  assert.equal(textOf(nowBtn).trim(), 'Codex');
  assert.match(nowBtn.getAttribute('aria-label'), /现在用 Codex/);
  nowBtn.fire('click');
  assert.equal($('mainSwitchDlg').open, true);
  $('mainSwitchDlg').close();

  // 点「团队」页项目经理卡片的「换一家」→ 打开同一个窗口，不触发编辑职位弹窗
  run("page = 'roles'; views.roles.render();");
  const roleFoot = $('badgeGrid').querySelector('.msw-role-foot');
  assert.ok(roleFoot);
  assert.match(textOf(roleFoot), /Codex/);
  assert.doesNotMatch(textOf(roleFoot), /现在用/, '工牌底部放不下整句，会被「换一家」压住');
  assert.doesNotMatch(roleFoot.getAttribute('title'), /只能用 Claude Code/);
  roleFoot.querySelector('.msw-role-btn').fire('click');
  assert.equal($('mainSwitchDlg').open, true);
  assert.equal($('roleDlg').open, false);
  $('mainSwitchDlg').close();

  // 命令项：只列非当前的三家（含 WorkBuddy）
  const cmds = run('window.mainSwitch.commandItems()');
  assert.deepEqual(
    Array.from(cmds, (c) => c.label),
    ['项目经理换到 Claude Code', '项目经理换到 Antigravity', '项目经理换到 WorkBuddy'],
  );
});

test('同类文案按 S.main.engine 动态切换（无 S.main 保持 Claude 桌面软件）', async () => {
  const h = createHarness();
  const { run, $, textOf } = h;

  run(`
    S.roles = ${JSON.stringify(sampleRoles('gemini'))};
    S.projects = [{ name: '甲', dir: '/tmp/a', state: 'off', approvals: [{ session: 's1', since: Date.now() }] }];
    current = '甲';
    page = 'project';
    S.main = {
      engine: 'gemini',
      options: [
        { engine: 'claude', name: 'Claude Code', current: false, state: 'ready', usedShort: 10, usedLong: 10, resetsAt: null, full: false, off: false },
        { engine: 'codex', name: 'Codex', current: false, state: 'ready', usedShort: 10, usedLong: 10, resetsAt: null, full: false, off: false },
        { engine: 'gemini', name: 'Antigravity', current: true, state: 'ready', usedShort: 10, usedLong: 10, resetsAt: null, full: false, off: false },
      ],
      suggest: null,
    };
  `);

  assert.equal(run('mainAppName()'), 'Antigravity');
  assert.equal(run("inMainApp('里')"), '在 Antigravity 里');
  assert.equal(run("inMainApp('中')"), '在 Antigravity 中');

  // app.js approvalTag & renderEnvCtx
  const tag = run('approvalTag(S.projects[0])');
  assert.equal(tag.getAttribute('title'), '项目经理在 Antigravity 里等你批准');
  await run('renderEnvCtx()');
  assert.match(textOf($('ctx')), /在 Antigravity 开始对话后显示/);

  // monitor.js eventLine('prompt')
  assert.equal(run("eventLine({ event: 'prompt', t: Date.now() }).text"), '在 Antigravity 里发了消息');

  // now.js sentence & waitCol
  run('views.now.show();');
  await flush();
  const nowText = textOf($('nowBody'));
  assert.match(nowText, /项目经理在 Antigravity 里等你批准/);
  assert.match(nowText, /在 Antigravity 里批准/);
  assert.match(nowText, /下一步：在 Antigravity 中打开本项目文件夹并开始对话/);

  // settings.js 偏好设置
  await run("openSettings('prefs')");
  await flush();
  const stText = textOf($('settingsPrefs'));
  assert.match(stText, /项目经理在 Antigravity 里每答完一轮都弹一次通知/);
  assert.match(stText, /项目经理在 Antigravity 里等你批准超过这么久/);
  assert.match(stText, /项目经理用的模型在 Antigravity 中切换/);
  assert.doesNotMatch(stText, /主控|项目经理 · 在/, '没改过名字的不把「项目经理」写两遍');

  // 切到 Codex 后实时跟着变
  run("S.main.engine = 'codex';");
  assert.equal(run("eventLine({ event: 'prompt', t: Date.now() }).text"), '在 Codex 里发了消息');
  assert.equal(run("approvalTag(S.projects[0]).getAttribute('title')"), '项目经理在 Codex 里等你批准');

  // 去掉 S.main 后退回「Claude 桌面软件」
  run('delete S.main;');
  assert.equal(run('mainAppName()'), 'Claude 桌面软件');
  assert.equal(run("eventLine({ event: 'prompt', t: Date.now() }).text"), '在 Claude 桌面软件里发了消息');
});

test('换好后后台返回 warning 时在弹窗第二步显示出来（有项目与无项目均显示）', async () => {
  const warnMsg = '~/.codex/hooks.json 不是合法 JSON，未写入中控钩子，请修复后再切换一次';
  const fetchImpl = async (url, opts = {}) => {
    if (opts.method === 'POST' && String(url) === '/api/main') {
      const body = JSON.parse(opts.body);
      return {
        ok: true,
        status: 200,
        json: async () => ({
          ok: true,
          project: body.project || null,
          warning: warnMsg,
          main: {
            engine: body.engine,
            options: [
              { engine: 'claude', name: 'Claude Code', current: false, state: 'ready', usedShort: 20, usedLong: 20, resetsAt: null, full: false, off: false },
              { engine: 'codex', name: 'Codex', current: true, state: 'ready', usedShort: 10, usedLong: 10, resetsAt: null, full: false, off: false },
            ],
            suggest: null,
          },
          open: { prompt: '你现在是「甲」的项目经理。先读 /tmp/handoff.md，照里面做。' },
        }),
      };
    }
    return { ok: true, status: 200, json: async () => ({ events: [], context: [], tasks: [] }) };
  };

  // 有项目
  const h1 = createHarness({ fetchImpl });
  h1.run(`
    refresh = async () => true;
    S.roles = ${JSON.stringify(sampleRoles('claude'))};
    S.projects = [{ name: '甲', dir: '/tmp/a', state: 'idle' }];
    current = '甲';
    S.main = {
      engine: 'claude',
      options: [
        { engine: 'claude', name: 'Claude Code', current: true, state: 'ready', usedShort: 20, usedLong: 20, resetsAt: null, full: false, off: false },
        { engine: 'codex', name: 'Codex', current: false, state: 'ready', usedShort: 10, usedLong: 10, resetsAt: null, full: false, off: false },
      ],
      suggest: null,
    };
    window.mainSwitch.open('codex');
  `);
  h1.$('mainSwitchDlg').querySelector('[data-msw-confirm]').fire('click');
  await flush();
  const w1 = h1.$('mainSwitchDlg').querySelector('[data-msw-warning]');
  assert.ok(w1, '有项目时应显示 warning 提示');
  assert.equal(h1.textOf(w1), warnMsg);

  // 无项目
  const h2 = createHarness({ fetchImpl });
  h2.run(`
    refresh = async () => true;
    S.roles = ${JSON.stringify(sampleRoles('claude'))};
    S.projects = [];
    current = null;
    S.main = {
      engine: 'claude',
      options: [
        { engine: 'claude', name: 'Claude Code', current: true, state: 'ready', usedShort: 20, usedLong: 20, resetsAt: null, full: false, off: false },
        { engine: 'codex', name: 'Codex', current: false, state: 'ready', usedShort: 10, usedLong: 10, resetsAt: null, full: false, off: false },
      ],
      suggest: null,
    };
    window.mainSwitch.open('codex');
  `);
  h2.$('mainSwitchDlg').querySelector('[data-msw-confirm]').fire('click');
  await flush();
  const w2 = h2.$('mainSwitchDlg').querySelector('[data-msw-warning]');
  assert.ok(w2, '无项目时也应显示 warning 提示');
  assert.equal(h2.textOf(w2), warnMsg);
});

test('onboarding 与 overview 跟随当前项目经理工具，且老项目无第一句时不误报已复制/已填好', async () => {
  let openResp = { ok: true, engine: 'gemini', how: 'folder', prompt: '', copy: true, needTrust: false };
  const fetchImpl = async (url, opts = {}) => {
    const u = String(url);
    if (u === '/api/overview') {
      return { ok: true, status: 200, json: async () => ({ now: Date.now(), tasks: { blocked: [], doing: [], done: [] } }) };
    }
    if (opts.method === 'POST' && u.endsWith('/open-main')) {
      return { ok: true, status: 200, json: async () => openResp };
    }
    return { ok: true, status: 200, json: async () => ({ events: [], context: [], tasks: [] }) };
  };
  const h = createHarness({
    files: ['quota-age.js', 'app.js', 'monitor.js', 'member.js', 'pause.js', 'now.js', 'team-switch.js', 'onboarding.js', 'main-switch.js', 'overview.js'],
    fetchImpl,
  });
  const { run, $, textOf, copied } = h;

  // 1) 项目经理切到 Codex，Claude Code 没装但 Codex 正常 → 不亮未连上红条、不挡切换提示条、总览照常说「一切正常」
  run(`
    S.roles = ${JSON.stringify(sampleRoles('codex'))};
    S.projects = [{ name: '老项目', dir: '/tmp/old', state: 'off', since: 1700000000000 }];
    current = '老项目';
    S.setup = {
      engines: {
        claude: { state: 'missing', fix: { text: '还没装 Claude Code', command: 'npm i -g @anthropic-ai/claude-code' } },
        codex: { state: 'ready', fix: null },
        gemini: { state: 'ready', fix: null },
      },
      steps: { claude: true, project: true, talk: true },
      done: true,
      dismissed: false,
      tips: [],
    };
    S.main = {
      engine: 'codex',
      options: [
        { engine: 'claude', name: 'Claude Code', current: false, state: 'missing', usedShort: null, usedLong: null, resetsAt: null, full: false, off: false },
        { engine: 'codex', name: 'Codex', current: true, state: 'ready', usedShort: 92, usedLong: 91, resetsAt: Date.now() + 3600000, full: false, off: false },
        { engine: 'gemini', name: 'Antigravity', current: false, state: 'ready', usedShort: 10, usedLong: 10, resetsAt: null, full: false, off: false },
      ],
      suggest: { engine: 'gemini', reason: 'Codex 快没额度了' },
    };
    page = 'overview';
    window.onboarding.sync();
    window.mainSwitch.sync();
    views.overview.update();
  `);
  await flush();
  assert.equal($('obGlobalBanner').hidden, true, 'Codex 正常时不应因为 Claude 没装而亮未连上红条');
  assert.equal($('mswGlobalBanner').hidden, false, '不应压掉快没额度提示条');
  assert.equal(run('window.onboarding.claudeOff()'), false);
  assert.match(textOf($('ovBody')), /一切正常/);

  // 2) 当前项目经理 Codex 退登录（即使 Claude Code 正常）→ 顶栏报 Codex 没连上，总览不写「一切正常」，卡片第 1 步写 Codex
  run(`
    S.setup.engines.claude = { state: 'ready', fix: null };
    S.setup.engines.codex = { state: 'signed-out', fix: { text: '还没登录 Codex', command: 'codex login' } };
    S.setup.steps.claude = false;
    S.setup.done = false;
    page = 'roles';
    window.onboarding.sync();
    window.mainSwitch.sync();
  `);
  assert.equal($('obGlobalBanner').hidden, false);
  assert.match(textOf($('obGlobalBanner')), /Codex 还没连上，项目经理开不了工/);
  assert.equal($('mswGlobalBanner').hidden, true, '未连上提示条优先，互斥收起切换提示条');
  assert.equal(run('window.onboarding.claudeOff()'), true);

  run("page = 'overview'; window.onboarding.onRoute(); views.overview.rerender();");
  await flush();
  const card = $('ovBody').querySelector('.ob-card');
  assert.ok(card);
  assert.match(textOf(card), /连上 Codex/);
  assert.match(textOf(card), /还没登录 Codex/);
  assert.match(textOf(card), /codex login/);
  assert.match(textOf(card), /Claude Code、Antigravity、WorkBuddy 可以以后再接/);
  assert.doesNotMatch(textOf($('ovBody')), /一切正常/);

  // 3) 老项目切到 Antigravity，点「去跟项目经理说」（无第一句，copy: true, prompt: ''）→ 不复制、不说已复制/第一句
  run(`
    S.setup.engines.codex = { state: 'ready', fix: null };
    S.setup.steps = { claude: true, project: true, talk: true };
    S.setup.done = true;
    S.main.engine = 'gemini';
    page = 'project';
    views.now.show();
  `);
  await flush();
  $('nowBody').querySelector('.ob-open-claude').fire('click');
  await flush();
  assert.equal(copied.length, 0, '没有第一句时不应写入剪贴板');
  const agMsg = textOf($('nowBody').querySelector('.ob-opened'));
  assert.match(agMsg, /已打开 Antigravity/);
  assert.match(agMsg, /老项目/);
  assert.doesNotMatch(agMsg, /已复制|第一句|粘贴/);

  // 4) 老项目切到 Codex，点「去跟项目经理说」（无第一句，needTrust: true, prompt: ''）→ 不说已填好/第一句
  openResp = { ok: true, engine: 'codex', how: 'link', prompt: '', copy: false, needTrust: true };
  run("S.main.engine = 'codex'; window.onboarding._state.manualFallback.clear(); views.now.rerender();");
  await flush();
  $('nowBody').querySelector('.ob-open-claude').fire('click');
  await flush();
  const cxMsg = textOf($('nowBody').querySelector('.ob-opened'));
  assert.match(cxMsg, /已打开 Codex，它会问要不要信任 Yggdrasil 的钩子，点信任就能接着说。/);
  assert.doesNotMatch(cxMsg, /已填好|第一句/);
});

test('非项目经理工具过滤掉 self：职位编辑弹窗与团队页卡片快捷换人均不把 self 暴露给别家', () => {
  const h = createHarness();
  const { run, $, textOf } = h;
  run(`
    S.engines = {
      claude: { label: 'Claude Code', modes: ['self', 'write', 'review', 'read'] },
      codex: { label: 'Codex', modes: ['self', 'write', 'review', 'read'] },
      gemini: { label: 'Antigravity', modes: ['self', 'write', 'review', 'plan'] },
    };
    S.main = { engine: 'claude', options: [], suggest: null };
    S.roles = [
      { id: 'pm', name: '项目经理', engine: 'claude', engineLabel: 'Claude Code', mode: 'self', modeLabel: '项目经理兼任', model: 'claude-opus-5-5', main: true, color: '#e0742f', desc: '统筹' },
      { id: 'editor', name: '主编', engine: 'claude', engineLabel: 'Claude Code', mode: 'self', modeLabel: '项目经理兼任', model: 'claude-opus-5-5', color: '#4f4fc4', desc: '内容' },
      { id: 'backend', name: '后端大师', engine: 'codex', engineLabel: 'Codex', mode: 'write', modeLabel: '写代码', model: 'gpt-6.3-astra', color: '#4a5568', desc: '后台' },
    ];
    page = 'roles';
    views.roles.render();
  `);

  // 1) 编辑 Codex 职位（后端大师）：工作方式下拉框不含 self
  const cards = $('badgeGrid').querySelectorAll('.badge-card');
  cards[2].fire('click');
  const selects = $('roleForm').querySelectorAll('select');
  // selects[0] = engine, selects[1] = mode
  const modeOpts = selects[1].querySelectorAll('option').map((o) => o.getAttribute('value'));
  assert.equal(modeOpts.includes('self'), false, '非项目经理工具 Codex 的工作方式不应包含 self');
  $('roleDlg').close();

  // 2) 卡片快捷换人：把「主编」（claude + self）切到 Codex → 立刻弹出工作方式选择框，不含 self，说明不误写由 Codex 直接切换
  const editorFoot = $('badgeGrid').querySelector('[data-role-foot="editor"]');
  editorFoot.fire('click');
  const pop = $('teamSwitchPop');
  const codexSeg = pop.querySelectorAll('.ts-eng-seg button').find((b) => textOf(b).includes('Codex'));
  codexSeg.fire('click');
  const popSelects = pop.querySelectorAll('select');
  const popModeSel = popSelects.at(-1);
  const popModes = popModeSel.querySelectorAll('option').map((o) => o.getAttribute('value'));
  assert.equal(popModes.includes('self'), false, '快捷换人切到非项目经理工具不应提供 self');
  assert.match(textOf(pop), /原来由项目经理兼任，换到 Codex 需要先选一种工作方式/);
  assert.doesNotMatch(textOf(pop), /由 Codex 直接切换为此身份处理/);
  run('window.teamSwitch.close();');

  // 3) 项目经理换成 Codex 后：Codex 允许 self，Claude Code 反而过滤掉 self
  run("S.main.engine = 'codex'; views.roles.invalidate(); views.roles.render();");
  const cardsAfter = $('badgeGrid').querySelectorAll('.badge-card');
  cardsAfter[2].fire('click');
  const codexModesWhenPm = $('roleForm').querySelectorAll('select')[1].querySelectorAll('option').map((o) => o.getAttribute('value'));
  assert.equal(codexModesWhenPm.includes('self'), true, '当前项目经理是 Codex 时，Codex 的工作方式应保留 self');
  $('roleDlg').close();
  cardsAfter[1].fire('click');
  const claudeModesWhenNotPm = $('roleForm').querySelectorAll('select')[1].querySelectorAll('option').map((o) => o.getAttribute('value'));
  assert.equal(claudeModesWhenNotPm.includes('self'), false, '当前项目经理是 Codex 时，Claude Code 的工作方式应过滤掉 self');
  $('roleDlg').close();
});

test('切换中拦截 Esc 与关闭、过时异步响应不串弹窗、缺少 resetsAt 时先不换只记 sessionStorage', async () => {
  const pending = [];
  const fetchImpl = async (url, opts = {}) => {
    if (opts.method === 'POST' && String(url) === '/api/main') {
      const body = JSON.parse(opts.body);
      return new Promise((resolve) => {
        pending.push({
          body,
          finish: (payload) => resolve({ ok: true, status: 200, json: async () => payload }),
        });
      });
    }
    return { ok: true, status: 200, json: async () => ({ events: [], context: [], tasks: [] }) };
  };
  const h = createHarness({ fetchImpl });
  const { run, $, localStore, sessionStore } = h;

  run(`
    refresh = async () => true;
    S.roles = ${JSON.stringify(sampleRoles('claude'))};
    S.projects = [{ name: '甲', dir: '/tmp/a', state: 'idle' }];
    current = '甲';
    S.main = {
      engine: 'claude',
      options: [
        { engine: 'claude', name: 'Claude Code', current: true, state: 'ready', usedShort: 92, usedLong: 91, resetsAt: null, full: false, off: false },
        { engine: 'codex', name: 'Codex', current: false, state: 'ready', usedShort: 20, usedLong: 20, resetsAt: null, full: false, off: false },
        { engine: 'gemini', name: 'Antigravity', current: false, state: 'ready', usedShort: 10, usedLong: 10, resetsAt: null, full: false, off: false },
      ],
      suggest: { engine: 'gemini', reason: '快没额度了' },
    };
    window.mainSwitch.sync();
  `);

  // 1) 无 resetsAt 时点「先不换」只记 sessionStorage，不污染 localStorage
  const banner = $('mswGlobalBanner');
  assert.equal(banner.hidden, false);
  banner.querySelector('[data-msw-act="dismiss"]').fire('click');
  assert.equal(banner.hidden, true);
  assert.equal(sessionStore.getItem('zk.mainSwitch.dismiss.claude.0'), '1', '缺 resetsAt 时应记进 sessionStorage');
  assert.equal(localStore.getItem('zk.mainSwitch.dismiss.claude.0'), null, '缺 resetsAt 时不应永久写入 localStorage');

  // 2) 切换请求进行中：Esc（cancel 事件）被拦下，点取消按钮也不关闭
  run("window.mainSwitch.open('codex');");
  const dlg = $('mainSwitchDlg');
  dlg.querySelector('[data-msw-confirm]').fire('click');
  assert.equal(pending.length, 1);
  const cancelEv = dlg.fire('cancel');
  assert.equal(cancelEv.defaultPrevented, true, '切换进行中应拦截 Esc 取消事件');
  assert.equal(dlg.querySelector('[data-close]').disabled, true, '切换进行中取消按钮点不了');
  assert.equal(dlg.open, true);

  // 3) 即使弹窗被强制关掉并重开切另一家，旧的切换响应回来时按序号丢弃，不覆盖新弹窗
  dlg.close();
  run("window.mainSwitch.open('gemini');");
  assert.equal(h.$('mswDlgTitle').textContent, '项目经理换到 Antigravity');
  pending[0].finish({
    ok: true,
    project: '甲',
    main: { engine: 'codex', options: [], suggest: null },
    open: { prompt: '旧响应' },
  });
  await flush();
  assert.equal(h.$('mswDlgTitle').textContent, '项目经理换到 Antigravity', '过时的切换响应不应覆盖新开的弹窗');
  assert.equal(run("window.mainSwitch._state.step"), 'confirm');
});

// ---------- 团队页「技能库」（skills.js）：在假页面里画出来 ----------
function skillsPage({ reply, skills = [], extra } = {}) {
  const calls = []; // 向后台要技能清单的每一次
  const opened = []; // 「打开文件夹」发给后台的
  const timers = []; // 页面定的「过一会儿再做」（假页面的 setTimeout 本来什么也不做，这里记下来，测试自己放行）
  // at：样例清单的扫描时间，5 分钟前
  const state = { at: Date.now() - 301000, reply: reply || ((u, at) => sampleNative(at)) };
  const json = (data, status = 200) => ({ ok: status < 400, status, json: async () => data });
  const fetchImpl = async (url, opts = {}) => {
    const u = String(url);
    if (u === '/api/skills/native/open') {
      opened.push(JSON.parse(opts.body));
      return json({ ok: true });
    }
    if (u.startsWith('/api/skills/native')) {
      calls.push(u);
      const got = state.reply(u, state.at);
      return got && got.fail ? json({ error: got.fail }, 500) : json(got);
    }
    return json((extra && extra(u, opts)) || { events: [], context: [], tasks: [], engines: {} });
  };
  const hn = createHarness({ fetchImpl });
  let timerId = 0;
  hn.ctx.setTimeout = (fn, ms) => {
    const id = ++timerId;
    timers.push({ id, fn, ms, off: false });
    return id;
  };
  hn.ctx.clearTimeout = (id) => {
    const hit = timers.find((t) => t.id === id);
    if (hit) hit.off = true;
  };
  hn.run(`
    refresh = async () => true;
    S.engines = {
      claude: { label: 'Claude Code', modes: ['self', 'write', 'review', 'read'] },
      codex: { label: 'Codex', modes: ['self', 'write', 'review', 'read'] },
      gemini: { label: 'Antigravity', modes: ['self', 'write', 'review', 'plan'] },
    };
    S.main = { engine: 'claude', options: [], suggest: null };
    S.roles = ${JSON.stringify(sampleRoles('claude'))};
    S.skills = ${JSON.stringify(skills)};
    S.projects = [{ name: '甲', dir: '/work/甲', state: 'off' }];
    current = '甲';
    page = 'roles';
    views.roles.render();
  `);
  const lib = hn.$('skillLib');
  const one = (sel) => lib.querySelector(sel);
  return {
    ...hn,
    lib,
    calls,
    opened,
    timers,
    state,
    // 点开「技能库」标签，等清单读回来
    open: async () => {
      hn.run("views.roles.showTab('skills')");
      await flush();
    },
    // 一次自动刷新（页面约 2 秒一次）
    tick: async () => {
      hn.run('views.roles.render()');
      await flush();
    },
    // 职位、中控技能库那边变了以后的一次刷新
    changed: async () => {
      hn.run('views.roles.invalidate(); views.roles.render()');
      await flush();
    },
    src: (id) => one(`[data-key="src::${id}"]`),
    kind: (id) => one(`[data-key="kind::${id}"]`),
    role: (id) => one(`[data-key="role::${id}"]`),
    row: (key) => one(`.skl-row[data-skill="${key}"]`),
    rows: () => lib.querySelectorAll('.skl-row'),
    keys: () => lib.querySelectorAll('.skl-row').map((r) => r.getAttribute('data-skill')),
    // 一块里的字连起来，不管中间的空白
    flat: (el) => hn.textOf(el).replace(/\s+/g, ''),
  };
}

test('技能库：每家装了多少、分组、摘要一眼看得到；自动刷新时清单没变就不重画，搜索的字、键盘焦点、滚动位置都还在', async () => {
  const p = skillsPage();
  const { lib, $, doc, textOf, flat } = p;
  // 整页的滚动在 .roles-scroll 上
  const scroller = doc.createElement('div');
  scroller.className = 'roles-scroll';
  scroller.append(lib);

  p.run("views.roles.showTab('skills')");
  // 还没读到：占位，不留空白；按钮先点不了
  assert.ok(lib.querySelector('.skl-wait .spin'), '没读到之前应该有占位');
  assert.match(flat(lib.querySelector('.skl-wait')), /正在看每家装了什么技能/);
  assert.equal($('skillRescanBtn').disabled, true);
  await flush();

  assert.deepEqual(p.calls, ['/api/skills/native?project=%E7%94%B2'], '带上当前项目的名字去要');
  assert.deepEqual(lib.querySelectorAll('.skl-src button').map((b) => textOf(b)), ['全部 9', 'Claude Code 4', 'Codex 5', 'Antigravity 4', '当前项目 1', 'Yggdrasil 分配 0']);
  assert.equal(p.src('all').classList.contains('on'), true);
  assert.deepEqual(lib.querySelectorAll('.skl-gh').map((b) => textOf(b)), ['个人 3 个', '项目 1 个', '共用 2 个', '自带 1 个', 'Claude Code 自带 2 个 只有名字，没有本地文件']);
  assert.deepEqual(p.keys(), ['a', 'e', 'i', 'd', 'b', 'c', 'f']);
  // 只有名字的自带技能收成一组名字，不占大行
  assert.deepEqual(lib.querySelectorAll('.skl-nm').map((b) => textOf(b)), ['review', 'init']);
  assert.deepEqual(lib.querySelectorAll('.skl-kind').map((b) => textOf(b)), ['三家都能用 1', '重名 2', '同名不同内容 1', '有问题 1']);
  // 页头：上次扫描的时间、「重新扫描」；「打开技能目录」只在「中控分配」里出现
  assert.equal($('skillScanInfo').textContent, '上次扫描：5 分钟前');
  assert.equal($('skillRescanBtn').hidden, false);
  assert.equal($('skillRescanBtn').disabled, false);
  assert.equal($('newRoleBtn').hidden, true);
  assert.equal($('openSkillsBtn').hidden, true);

  // 一行里：路径把用户目录写成 ~（完整的在提示里）、同名的各带一个分得开的说法、链接和被盖住都写成字
  assert.equal(textOf(p.row('a').querySelector('.skl-p')), '~/.claude/skills/pdf');
  assert.equal(p.row('a').querySelector('.skl-p').getAttribute('title'), '/Users/me/.claude/skills/pdf');
  assert.equal(textOf(p.row('a').querySelector('.skl-dup')), '个人');
  assert.equal(textOf(p.row('b').querySelector('.skl-dup')), '共用');
  assert.match(flat(p.row('c')), /ClaudeCode这边是链接/);
  assert.match(flat(p.row('d')), /没写简介/);
  assert.match(flat(p.row('e')), /文件夹deploy-old.*在Antigravity里被同名的盖住/);
  assert.deepEqual(
    p.row('e').querySelectorAll('.skl-eng').map((m) => [textOf(m), m.getAttribute('title')]),
    [['Claude Code', 'Claude Code 读不到这一份'], ['Codex', 'Codex 读不到这一份'], ['Antigravity', '在 Antigravity 里被同名的盖住']],
  );

  // 搜索：输入就过滤，摘要跟着走（是 0 的不显示）
  const search = lib.querySelector('input');
  search.value = 'pdf';
  search.fire('input');
  assert.deepEqual(p.keys(), ['a', 'b']);
  assert.deepEqual(lib.querySelectorAll('.skl-kind').map((b) => textOf(b)), ['同名不同内容 1']);
  search.focus();
  scroller.scrollTop = 240;
  const first = p.rows()[0];

  // 自动刷新：刚读过，不再去要，什么都不动
  await p.tick();
  await p.tick();
  assert.equal(p.calls.length, 1);
  assert.ok(p.rows()[0] === first, '清单没变，列表不重画');

  // 职位表变了：再读一次；后台给的还是同一份（updated 没变），列表还是不重画
  p.run("S.roles[1].desc = '改过'");
  await p.tick();
  assert.equal(p.calls.length, 2);
  assert.ok(p.rows()[0] === first, 'updated 没变，列表不重画');
  assert.ok(lib.querySelector('input') === search);
  assert.equal(search.value, 'pdf');
  assert.ok(doc.activeElement === search);
  assert.equal(scroller.scrollTop, 240);

  // 清单真的变了：列表重画，搜索框还是原来那个、字还在、焦点还在、滚动位置不动
  p.state.reply = (u, at) => sampleNative(at + 60000);
  await p.changed();
  assert.equal(p.calls.length, 3);
  assert.ok(p.rows()[0] !== first, '清单变了才重画');
  assert.deepEqual(p.keys(), ['a', 'b'], '重画以后搜索还生效');
  assert.ok(lib.querySelector('input') === search);
  assert.equal(search.value, 'pdf');
  assert.ok(doc.activeElement === search);
  assert.equal(scroller.scrollTop, 240);
  assert.equal($('skillScanInfo').textContent, '上次扫描：4 分钟前');

  // 键盘焦点在列表里的按钮上：重画以后回到同一个按钮，且不触发滚动跳动
  lib.querySelector('[data-key="a::copy"]').focus();
  p.state.reply = (u, at) => sampleNative(at + 120000);
  await p.changed();
  assert.equal(doc.activeElement.getAttribute('data-key'), 'a::copy');
  // 页面代码在沙箱里跑，传出来的对象原型和这里的不一样，所以只比字段
  assert.equal(doc.activeElement._focusOpts?.preventScroll, true, '放回焦点不触发滚动跳动');
  assert.equal(lib.contains(doc.activeElement), true, '焦点落在重画后的新按钮上');
});

test('技能库：按职位看写明坐在哪一家、能用几个，能和来源叠加；重名、同名不同内容点进去说得清谁生效；打开文件夹、复制路径', async () => {
  const p = skillsPage();
  const { lib, textOf, flat } = p;
  await p.open();

  assert.deepEqual(lib.querySelectorAll('.skl-rolepick .sk-who').map((b) => textOf(b)), ['项目经理', '后端大师']);
  p.role('backend').fire('click');
  assert.equal(flat(lib.querySelector('.skl-who-line')), '后端大师坐在Codex上，能用5个技能，其中Yggdrasil分配0个');
  assert.deepEqual(p.keys(), ['i', 'd', 'b', 'c', 'f'], '列出来的和那句里的数一致');
  assert.equal(p.role('backend').getAttribute('aria-pressed'), 'true');
  // 换一个坐在别家的职位，结果不一样
  p.role('pm').fire('click');
  assert.equal(flat(lib.querySelector('.skl-who-line')), '项目经理坐在ClaudeCode上，能用4个技能，其中Yggdrasil分配0个');
  assert.deepEqual(p.keys(), ['a', 'c']);
  assert.deepEqual(lib.querySelectorAll('.skl-nm').map((b) => textOf(b)), ['review', 'init']);
  // 和来源叠加：项目经理能用的里面，Codex 也看得到的；这一家的清单怎么得来的写在上面，能展开看扫了哪些目录
  p.src('codex').fire('click');
  assert.deepEqual(p.keys(), ['c']);
  assert.equal(lib.querySelectorAll('.skl-nm').length, 0);
  assert.match(flat(lib.querySelector('.skl-note')), /问Codex得到的/);
  lib.querySelector('[data-key="note::dirs"]').fire('click');
  assert.deepEqual(lib.querySelectorAll('.skl-dirs li').map((li) => flat(li)), ['~/.agents/skills共用2个', '~/.codex/skills个人1个']);
  // 再点一次取消
  p.role('pm').fire('click');
  assert.equal(lib.querySelector('.skl-who-line'), null);
  assert.deepEqual(p.keys(), ['i', 'd', 'b', 'c', 'f']);
  // 当前项目
  p.src('project').fire('click');
  assert.deepEqual(p.keys(), ['d']);
  assert.match(flat(p.row('d')), /Codex、Antigravity会读/);
  assert.match(flat(lib.querySelector('.skl-note')), /当前项目是「甲」/);
  p.src('all').fire('click');

  // 重名：按组显示，各是哪几份、谁生效、依据
  p.kind('conflict').fire('click');
  const cards = lib.querySelectorAll('.skl-cf');
  assert.equal(cards.length, 2);
  assert.equal(p.rows().length, 0);
  assert.match(flat(cards[0]), /^imagegen在Codex里重名两份都在/);
  assert.deepEqual(cards[0].querySelectorAll('.skl-cf-st').map((b) => textOf(b)), ['在用', '在用']);
  assert.match(flat(cards[1]), /^deploy在Antigravity里重名项目（\/work\/甲\/\.agents\/skills\/deploy\/SKILL\.md）生效/);
  assert.deepEqual(cards[1].querySelectorAll('.skl-cf-st').map((b) => textOf(b)), ['生效', '被同名的盖住']);
  assert.match(flat(cards[1]), /依据：项目>全局>自带（同名只留一份生效）/);
  // 选了一家：只看这一家里的重名；正点着的那一类是 0 也留着，好点回去
  p.src('gemini').fire('click');
  assert.equal(lib.querySelectorAll('.skl-cf').length, 1);
  assert.equal(textOf(p.kind('conflict')), '重名 1');
  p.src('claude').fire('click');
  assert.match(flat(lib.querySelector('.skl-body')), /没有对得上的重名/);
  assert.equal(textOf(p.kind('conflict')), '重名 0');
  p.kind('conflict').fire('click');
  assert.equal(p.kind('conflict'), null, '是 0 的不显示');

  // 同名不同内容：各家读的是哪一份
  p.src('all').fire('click');
  p.kind('sameName').fire('click');
  const same = lib.querySelectorAll('.skl-cf');
  assert.equal(same.length, 1);
  assert.match(flat(same[0]), /^pdfClaudeCode、Codex、Antigravity/);
  assert.deepEqual(same[0].querySelectorAll('.skl-cf-st').map((b) => textOf(b)), ['Claude Code 读这一份', 'Codex、Antigravity 读这一份']);
  p.kind('sameName').fire('click');

  // 打开文件夹：只告诉后台是哪一个技能；复制路径：复制的是完整路径
  lib.querySelector('[data-key="a::open"]').fire('click');
  lib.querySelector('[data-key="a::copy"]').fire('click');
  await flush();
  assert.deepEqual(p.opened, [{ key: 'a' }]);
  assert.deepEqual(p.copied, ['/Users/me/.claude/skills/pdf']);

  // 分组可以收起，重画以后还收着
  const head = lib.querySelector('[data-key="group::user"]');
  head.fire('click');
  assert.equal(head.getAttribute('aria-expanded'), 'false');
  assert.equal(lib.querySelector('.skl-rows').hidden, true);
  p.src('claude').fire('click');
  assert.equal(lib.querySelector('[data-key="group::user"]').getAttribute('aria-expanded'), 'false');

  // 有人顶班：写明是谁在顶
  p.state.reply = (u, at) => {
    const data = sampleNative(at + 1000);
    data.roles.backend.covering = { engine: 'gemini', from: at, until: at + 3600000, reason: 'quota' };
    return data;
  };
  await p.changed();
  p.role('backend').fire('click');
  assert.match(flat(lib.querySelector('.skl-who-line')), /^后端大师坐在Codex上，能用5个技能，其中Yggdrasil分配0个。现在由小时工（Antigravity）顶班，约\d{2}:\d{2}换回来$/);
});

test('技能库：「重新扫描」带 refresh=1；后台还在问 Codex 时按钮点不了、写明正在核对，隔 2 秒再要一次，问完才重画；没读到写清原因、能重试', async () => {
  const p = skillsPage();
  const { lib, $, flat } = p;
  await p.open();
  const first = p.rows()[0];
  p.timers.length = 0;

  p.state.reply = (u, at) => (u.includes('refresh=1') ? sampleNative(at, { refreshing: true }) : sampleNative(at + 299000));
  $('skillRescanBtn').fire('click');
  assert.equal($('skillRescanBtn').disabled, true, '扫描中按钮点不了');
  assert.ok($('skillRescanBtn').querySelector('.spin'), '扫描中转圈（现成的 .spin）');
  assert.equal($('skillScanInfo').textContent, '正在扫描…');
  await flush();
  assert.equal(p.calls.at(-1), '/api/skills/native?project=%E7%94%B2&refresh=1');
  assert.equal($('skillScanInfo').textContent, '正在向 Codex 核对…');
  assert.equal($('skillRescanBtn').disabled, true);
  assert.ok(p.rows()[0] === first, '还在问：先给的是旧的那份，列表不动');

  // 这期间的自动刷新不重复去要
  const n = p.calls.length;
  await p.tick();
  await p.changed();
  assert.equal(p.calls.length, n);

  // 2 秒到了再要一次（不带强制重查）：问完了、清单更新了才重画，不再接着要
  const due = p.timers.filter((t) => t.ms === 2000);
  assert.equal(due.length, 1, '隔 2 秒再要一次');
  due[0].fn();
  await flush();
  assert.equal(p.calls.length, n + 1);
  assert.equal(p.calls.at(-1), '/api/skills/native?project=%E7%94%B2');
  assert.ok(p.rows()[0] !== first);
  assert.equal($('skillRescanBtn').disabled, false);
  assert.equal($('skillRescanBtn').querySelector('.spin'), null);
  assert.equal($('skillScanInfo').textContent, '上次扫描：刚刚');
  assert.equal(p.timers.filter((t) => t.ms === 2000).length, 1, '问完就不再接着要');

  // 读到过以后又没读到：清单留着，上面写一句，给重试
  const kept = p.rows()[0];
  p.state.reply = () => ({ fail: '扫描技能时出错了' });
  await p.changed();
  assert.ok(p.rows()[0] === kept);
  assert.match(flat(lib.querySelector('.skl-note')), /没读到最新的技能清单：扫描技能时出错了重试/);
  p.state.reply = (u, at) => sampleNative(at + 299000);
  lib.querySelector('[data-key="note::retry"]').fire('click');
  await flush();
  assert.doesNotMatch(flat(lib.querySelector('.skl-note')), /没读到/);

  // 一开始就没读到：写清原因、给重试，重试读到了就列出来
  const q = skillsPage({ reply: () => ({ fail: '扫描技能时出错了' }) });
  await q.open();
  assert.match(q.flat(q.lib.querySelector('.skl-wait')), /没读到技能清单：扫描技能时出错了/);
  assert.equal(q.rows().length, 0);
  q.state.reply = (u, at) => sampleNative(at);
  q.lib.querySelector('[data-key="body::retry"]').fire('click');
  await flush();
  assert.equal(q.rows().length, 7);
  assert.equal(q.lib.querySelector('.skl-wait'), null);
});

test('技能库的「中控分配」：还是原来那一块，分给职位、搜索照旧；开关保存中自动刷新不重画；切走再回来筛选还在', async () => {
  const saved = [];
  const roles = sampleRoles('claude');
  const skills = [
    { id: 'lint', name: '查格式', description: '提交前查一遍格式' },
    { id: 'ship', name: '上线', description: '' },
  ];
  const p = skillsPage({
    skills,
    extra: (u, opts) => {
      if (u === '/api/state') return { roles, skills, rolesVersion: 7 };
      if (u === '/api/roles' && opts.method === 'POST') {
        saved.push(JSON.parse(opts.body));
        return { roles, version: 8 };
      }
      return null;
    },
  });
  const { lib, $, textOf, flat } = p;
  await p.open();
  assert.equal(textOf(p.src('zk')), 'Yggdrasil 分配 2');
  p.src('zk').fire('click');
  assert.equal($('openSkillsBtn').hidden, false, '「打开技能目录」在这里出现');
  assert.equal(lib.querySelector('.skl-rolepick').hidden, true);
  assert.equal(lib.querySelectorAll('.skl-kind').length, 0);
  assert.deepEqual(lib.querySelectorAll('.skill-item h3').map((x) => textOf(x)), ['查格式', '上线']);
  assert.match(flat(lib.querySelector('.skl-note')), /分配给职位的技能，在合适场景下会自动使用/);

  // 搜索在这里也生效
  const search = lib.querySelector('input');
  search.value = '上线';
  search.fire('input');
  assert.deepEqual(lib.querySelectorAll('.skill-item h3').map((x) => textOf(x)), ['上线']);
  search.value = '';
  search.fire('input');

  // 点一下头像就分配：存的是整张职位表，带版本
  const chip = lib.querySelector('[data-key="lint::backend"]');
  chip.parentElement = chip.parentNode; // 假页面的元素没有 parentElement，roles.js 的开关用到了
  chip.fire('click');
  assert.equal(chip.classList.contains('on'), true);
  // 还在保存：自动刷新不重画，刚点的开关不会闪回去
  p.run('views.roles.invalidate(); views.roles.render();');
  assert.ok(lib.querySelector('[data-key="lint::backend"]') === chip);
  await flush();
  assert.equal(saved.length, 1);
  assert.equal(saved[0].version, 7);
  assert.deepEqual(saved[0].roles.find((r) => r.id === 'backend').skills, ['lint']);
  assert.equal(saved[0].roles.find((r) => r.id === 'pm').skills, undefined);

  // 存完、职位表变了才重画
  p.run("S.roles[1].skills = ['lint']");
  await p.tick();
  const again = lib.querySelector('[data-key="lint::backend"]');
  assert.ok(again !== chip);
  assert.equal(again.classList.contains('on'), true);

  // 切到「职位」再回来：页头的按钮跟着换，筛选还在
  p.run("views.roles.showTab('roles')");
  assert.equal($('skillRescanBtn').hidden, true);
  assert.equal($('skillScanInfo').hidden, true);
  assert.equal($('openSkillsBtn').hidden, true);
  assert.equal($('newRoleBtn').hidden, false);
  p.run("views.roles.showTab('skills')");
  assert.equal(p.src('zk').classList.contains('on'), true);
  assert.equal($('openSkillsBtn').hidden, false);

  // 中控技能库是空的：还是原来那张引导卡
  p.run('S.skills = []');
  await p.tick();
  assert.match(flat(lib.querySelector('.skill-empty')), /技能库还是空的/);
  assert.equal(textOf(p.src('zk')), 'Yggdrasil 分配 0');
});

test('职位编辑面板：写明这个职位一共能用几个技能，点了去技能库、只看这个职位的', async () => {
  const p = skillsPage();
  const { lib, $, textOf, flat } = p;
  // 在「职位」标签里点开后端大师
  $('badgeGrid').querySelectorAll('.badge-card')[1].fire('click');
  const line = () => $('roleForm').querySelector('.role-skills-all');
  assert.equal(line().hidden, true, '还没读到清单时先不写');
  await flush();
  assert.equal(line().hidden, false);
  assert.equal(textOf(line()), '这个职位一共能用 5 个技能');

  line().querySelector('button').fire('click');
  assert.equal($('roleDlg').open, false);
  assert.equal(lib.hidden, false, '跳到了技能库');
  assert.equal(p.role('backend').classList.contains('on'), true);
  assert.equal(flat(lib.querySelector('.skl-who-line')), '后端大师坐在Codex上，能用5个技能，其中Yggdrasil分配0个');
  assert.equal(p.rows().length, 5, '和面板上写的数一致');
});

test('技能库：核对中切走标签会停掉 2 秒轮询、切回立刻续问；职位弹窗读到 refreshing 不偷偷在后台轮询', async () => {
  // 1) 在技能库点重新扫描，后台 refreshing=true，切走停掉轮询，切回立刻续问并恢复按钮
  let step = 0;
  const p = skillsPage({
    reply: (u, at) => {
      if (u.includes('refresh=1')) return sampleNative(at, { refreshing: true });
      return ++step === 1 ? sampleNative(at) : sampleNative(at + 60000, { refreshing: false });
    },
  });
  const { $ } = p;
  await p.open();
  p.timers.length = 0;

  $('skillRescanBtn').fire('click');
  await flush();
  assert.equal($('skillScanInfo').textContent, '正在向 Codex 核对…');
  assert.equal($('skillRescanBtn').disabled, true);
  const poll1 = p.timers.filter((t) => t.ms === 2000 && !t.off);
  assert.equal(poll1.length, 1);

  // 切到「职位」：停掉 2 秒轮询
  p.run("views.roles.showTab('roles')");
  assert.equal(poll1[0].off, true, '切走标签应取消 2 秒轮询');

  // 立刻切回「技能库」（未过 15 秒）：上次还在核对中，应立刻续问而不是卡住
  const beforeCalls = p.calls.length;
  p.run("views.roles.showTab('skills')");
  await flush();
  assert.equal(p.calls.length, beforeCalls + 1, '切回技能库应立刻续问一次');
  assert.equal($('skillRescanBtn').disabled, false, '问完后按钮恢复可点');
  assert.equal($('skillScanInfo').textContent, '上次扫描：4 分钟前');

  // 2) 在「职位」标签点开编辑面板，后台回 refreshing=true：不在职位页留着 2 秒轮询；跳到技能库才续问
  let qStep = 0;
  const q = skillsPage({
    reply: (_u, at) => (++qStep === 1 ? sampleNative(at, { refreshing: true }) : sampleNative(at + 60000, { refreshing: false })),
  });
  q.$('badgeGrid').querySelectorAll('.badge-card')[1].fire('click');
  await flush();
  assert.equal(q.timers.filter((t) => t.ms === 2000 && !t.off).length, 0, '在职位标签里不该留着 2 秒轮询');
  assert.equal(q.textOf(q.$('roleForm').querySelector('.role-skills-all')), '这个职位一共能用 5 个技能');
  const qCalls = q.calls.length;
  q.$('roleForm').querySelector('.role-skills-all button').fire('click');
  await flush();
  assert.equal(q.calls.length, qCalls + 1, '跳进技能库后应立刻续问');
  assert.equal(q.$('skillRescanBtn').disabled, false);
});

test('技能库：在核对 Codex 时切去别的页（showPage）会立刻停掉 2 秒轮询，回到团队页再续问', async () => {
  let step = 0;
  const p = skillsPage({
    reply: (u, at) => {
      if (u.includes('refresh=1')) return sampleNative(at, { refreshing: true });
      return ++step === 1 ? sampleNative(at) : sampleNative(at + 60000, { refreshing: false });
    },
  });
  const { $ } = p;
  await p.open();
  p.timers.length = 0;

  $('skillRescanBtn').fire('click');
  await flush();
  assert.equal($('skillScanInfo').textContent, '正在向 Codex 核对…');
  const polls = p.timers.filter((t) => t.ms === 2000 && !t.off);
  assert.equal(polls.length, 1);

  // 直接切去别的页：立刻停掉 2 秒轮询
  p.run("showPage('overview')");
  assert.equal(polls[0].off, true, '离开团队页应取消 2 秒轮询');
  assert.equal(p.timers.filter((t) => t.ms === 2000 && !t.off).length, 0);

  // 切回团队页（仍停在技能库标签）：立刻续问，问完后恢复可点
  const before = p.calls.length;
  p.run("showPage('roles')");
  await flush();
  assert.equal(p.calls.length, before + 1, '回到团队页应立刻续问一次');
  assert.equal($('skillRescanBtn').hidden, false);
  assert.equal($('skillRescanBtn').disabled, false);
  assert.equal($('skillScanInfo').textContent, '上次扫描：4 分钟前');
});

test('职位编辑面板：换工牌颜色、从头像库选头像、点用默认头像后跳去技能库会提醒有未保存修改', async () => {
  const p = skillsPage();
  const { lib, $, textOf } = p;
  p.run(`
    S.avatarLibrary = [{ file: 'a.webp', name: '图甲', url: '/a.webp', faceUrl: '/a.webp', crop: { card: ['cover', 50, 20], face: ['cover', 50, 20] } }];
    views.roles.showTab('roles');
  `);

  const openBackend = async () => {
    $('badgeGrid').querySelectorAll('.badge-card')[1].fire('click');
    await flush();
    assert.equal($('roleDlg').open, true);
    assert.equal($('roleForm').querySelector('.role-skills-all').hidden, false);
  };
  const jump = () => $('roleForm').querySelector('.role-skills-all button').fire('click');

  // 1) 换工牌颜色 → 弹窗提醒，取消后留在编辑窗口
  await openBackend();
  $('roleForm').querySelectorAll('.colors button')[0].fire('click');
  jump();
  assert.equal($('confirmDlg').open, true, '换工牌颜色后跳走应提醒未保存');
  $('confirmDlg').returnValue = '';
  $('confirmDlg').close();
  await flush();
  assert.equal($('roleDlg').open, true, '取消后留在职位编辑弹窗');
  assert.equal(lib.hidden, true);
  $('roleDlg').close();

  // 2) 从头像库选头像 → 弹窗提醒，取消后留在编辑窗口
  await openBackend();
  $('roleForm').querySelector('.lib button').fire('click');
  jump();
  assert.equal($('confirmDlg').open, true, '从头像库选头像后跳走应提醒未保存');
  $('confirmDlg').returnValue = '';
  $('confirmDlg').close();
  await flush();
  assert.equal($('roleDlg').open, true);
  $('roleDlg').close();

  // 3) 点「用默认头像」→ 弹窗提醒，点确认关闭弹窗并跳到技能库
  await openBackend();
  const resetBtn = $('roleForm').querySelectorAll('.preview button').find((b) => textOf(b) === '用默认头像');
  assert.ok(resetBtn, '应有「用默认头像」按钮');
  resetBtn.fire('click');
  jump();
  assert.equal($('confirmDlg').open, true, '点用默认头像后跳走应提醒未保存');
  $('confirmDlg').returnValue = 'yes';
  $('confirmDlg').close();
  await flush();
  assert.equal($('roleDlg').open, false, '确认后关闭编辑弹窗');
  assert.equal(lib.hidden, false, '确认后跳到技能库');
  assert.equal(p.role('backend').classList.contains('on'), true);
});

test('技能库：关着的技能、上次干活时没加载、Claude Code 别名、没有开头说明、项目没带技能和缺少目录都真的画到页面上', async () => {
  const withExtra = (at) => {
    const d = sampleNative(at);
    d.skills.push(
      sk('j', 'off-tool', { dir: '/Users/me/.codex/skills/off-tool', description: '暂时关着的工具', engines: { claude: null, codex: 'disabled', gemini: null } }),
      sk('k', 'notes', { dir: '/Users/me/.claude/skills/notes', description: '记笔记', loadedLastRun: false, loadedAs: 'anthropic-skills:notes', problems: ['no-frontmatter'], engines: { claude: 'active', codex: null, gemini: null } }),
    );
    return d;
  };
  const p = skillsPage({ reply: (_u, at) => withExtra(at) });
  const { flat } = p;
  await p.open();

  // 关着的技能
  assert.match(flat(p.row('j')), /在Codex里关着/);
  assert.equal(p.row('j').querySelectorAll('.skl-eng')[1].getAttribute('title'), '在 Codex 里关着');
  assert.equal(p.row('j').querySelectorAll('.skl-eng')[1].classList.contains('disabled'), true);

  // 上次干活时没加载、在 Claude Code 里叫、没有开头说明
  const kRow = p.row('k');
  assert.match(flat(kRow.querySelector('.skl-alias')), /在ClaudeCode里叫anthropic-skills:notes/);
  assert.match(flat(kRow), /上次干活时没加载/);
  assert.match(flat(kRow), /没有开头说明/);
  assert.doesNotMatch(flat(kRow), /没有开头那段/);

  // 当前项目自己没带技能：写明「这个项目自己没带技能」，并直接展开列出「没有这个目录」
  const emptyProj = skillsPage({
    reply: (_u, at) => {
      const d = sampleNative(at);
      d.skills = d.skills.filter((s) => s.scope !== 'project');
      d.sources = d.sources.map((src) =>
        src.id === 'project'
          ? {
              ...src,
              dirs: [
                { path: '/work/甲/.agents/skills', kind: 'project', exists: false, count: 0, engines: ['codex', 'gemini'] },
                { path: '/work/甲/.claude/skills', kind: 'project', exists: false, count: 0, engines: ['claude'] },
              ],
            }
          : src,
      );
      return d;
    },
  });
  await emptyProj.open();
  emptyProj.src('project').fire('click');
  assert.match(emptyProj.flat(emptyProj.lib.querySelector('.skl-note')), /这个项目自己没带技能/);
  const dirs = emptyProj.lib.querySelectorAll('.skl-dirs li').map((li) => emptyProj.flat(li));
  assert.equal(dirs.length, 2);
  assert.ok(dirs.every((t) => t.includes('没有这个目录')), '不存在的目录应直接列出来写「没有这个目录」');
});

test('技能库：输入法拼到一半（isComposing 为 true）不过滤，compositionend 之后才过滤', async () => {
  const p = skillsPage();
  await p.open();
  const allKeys = p.keys();
  assert.equal(allKeys.length, 7);

  const search = p.lib.querySelector('input');
  search.value = 'pdf';
  search.fire('input', { isComposing: true });
  assert.deepEqual(p.keys(), allKeys, '拼字过程中列表不应提前过滤');

  search.fire('compositionend');
  assert.deepEqual(p.keys(), ['a', 'b'], '选字结束后才按输入内容过滤');
});

// ---------- 选模型：最新款 / 旧款、「出了新款自动换上」、显示名字 ----------
const EFFORTS5 = ['low', 'medium', 'high', 'xhigh', 'max'];
// 新后台给的名单：每一款带 family（系列）和 latest（是不是这个系列里最新的）；3 分多钟前查的。
// Codex 报的名字中间是横杠（GPT-6.3-Astra），页面上一律照型号写成空格的（GPT-6.3 Astra）
const newCatalog = () => ({
  at: Date.now() - 200000,
  engines: {
    claude: {
      detected: true,
      cli: 'claude',
      version: '2.1.0',
      models: [
        { id: 'claude-opus-5-6', label: 'Opus 5.6', family: 'claude-opus', latest: true, efforts: EFFORTS5 },
        { id: 'claude-haiku-5-5', label: 'Haiku 5.5', family: 'claude-haiku', latest: true, efforts: [] },
        { id: 'claude-opus-5-5', label: 'Opus 5.5', family: 'claude-opus', latest: false, efforts: ['low', 'medium', 'high'] },
      ],
    },
    codex: {
      detected: true,
      cli: 'codex',
      version: '0.200.0',
      models: [
        { id: 'gpt-6.3-astra', label: 'GPT-6.3-Astra', family: 'gpt-astra', latest: true, efforts: ['medium', 'high', 'xhigh'] },
        { id: 'gpt-6.2-astra', label: 'GPT-6.2-Astra', family: 'gpt-astra', latest: false, efforts: ['medium', 'high'] },
      ],
    },
    gemini: {
      detected: true,
      cli: 'agy',
      version: '1.6.0',
      models: [{ id: 'gemini-4-neon-high', label: 'Gemini 4 Neon（High）', family: 'gemini-neon-high', latest: true }],
    },
  },
});
// 旧后台（还没重开）给的名单：没有 family、latest，Claude Code 是一份固定的、带 fixed
const oldCatalog = () => ({
  at: Date.now() - 200000,
  engines: {
    claude: { models: [{ id: 'claude-opus-5-6', label: 'Opus 5.6' }, { id: 'claude-opus-5-5', label: 'Opus 5.5' }], detected: false, fixed: true },
    codex: {
      detected: true,
      cli: 'codex',
      version: '0.190.0',
      models: [
        { id: 'gpt-6.3-astra', label: 'GPT-6.3 Astra', efforts: ['medium', 'high', 'xhigh'] },
        { id: 'gpt-6.2-astra', label: 'GPT-6.2 Astra', efforts: ['medium', 'high'] },
      ],
    },
    gemini: { detected: true, cli: 'agy', version: '1.5.0', models: [{ id: 'gemini-4-neon-high', label: 'Gemini 4 Neon（High）' }] },
  },
});

// 各种情况各一个职位：最新款、旧款没固定（还没轮到换）、旧款固定、最新款固定、兼任（模型在项目经理那边切换）、型号不在名单里
function followRoles() {
  return [
    { id: 'pm', name: '项目经理', engine: 'claude', engineLabel: 'Claude Code', mode: 'self', modeLabel: '项目经理兼任', model: 'claude-opus-5-5', main: true, color: '#e0742f', desc: '统筹' },
    { id: 'backend', name: '后端大师', engine: 'codex', engineLabel: 'Codex', mode: 'write', modeLabel: '写代码', model: 'gpt-6.3-astra', effort: 'xhigh', color: '#4a5568', desc: '写后台' },
    { id: 'reviewer', name: '审查官', engine: 'codex', engineLabel: 'Codex', mode: 'review', modeLabel: '审查', model: 'gpt-6.2-astra', effort: 'high', color: '#2f62d6', desc: '审查' },
    { id: 'checker', name: '核查员', engine: 'codex', engineLabel: 'Codex', mode: 'read', modeLabel: '调研、核查', model: 'gpt-6.2-astra', effort: 'high', pinned: true, color: '#1f8a64', desc: '核对' },
    { id: 'helper', name: '帮手', engine: 'claude', engineLabel: 'Claude Code', mode: 'read', modeLabel: '调研、核查', model: 'claude-opus-5-6', effort: 'high', pinned: true, color: '#8a4fd1', desc: '帮忙' },
    { id: 'editor', name: '主编', engine: 'claude', engineLabel: 'Claude Code', mode: 'self', modeLabel: '项目经理兼任', model: 'claude-opus-5-5', pinned: true, color: '#4f4fc4', desc: '内容' },
    { id: 'scout', name: '探路', engine: 'codex', engineLabel: 'Codex', mode: 'read', modeLabel: '调研、核查', model: 'gpt-5-retired', effort: 'high', color: '#1e8fa8', desc: '探路' },
  ];
}

// 一块里的字原样连起来（页面有的地方直接放字符串，不包成文字节点，textOf 读不到）
const allText = (el) => (el == null ? '' : typeof el === 'string' ? el : el.nodeType === 3 ? el.textContent : [el.textContent, ...(el.children || []).map(allText)].join(''));
// 下拉框里的分组：[[组名, [型号…]], …]
const groupsOf = (sel) => sel.querySelectorAll('optgroup').map((g) => [g.getAttribute('label'), g.querySelectorAll('option').map((o) => o.getAttribute('value'))]);
const valuesOf = (sel) => sel.querySelectorAll('option').map((o) => o.getAttribute('value'));

// 团队页：名单已经拿到（catalog 传 null 就是没拿到）。存职位表、换人发给后台的都记在 posts 里。
// 名单晚到：late 是一开始就没回来；hold() 是从现在起问名单的请求先挂着（比如点了「重新查一遍」）。arrive() 才回来
async function modelPage({ catalog = newCatalog(), roles = followRoles(), models, late = false } = {}) {
  const posts = [];
  const json = (data, status = 200) => ({ ok: status < 400, status, json: async () => data });
  let gate = null;
  const hold = () => {
    let open;
    const wait = new Promise((done) => (open = done));
    gate = { wait, open };
  };
  if (late) hold();
  const fetchImpl = async (url, opts = {}) => {
    const u = String(url);
    if (u.startsWith('/api/models')) {
      if (gate) await gate.wait;
      return catalog ? json(catalog) : json({ error: '查不到' }, 500);
    }
    if (opts.method === 'POST' && (u === '/api/roles' || u === '/api/roles/assign')) {
      posts.push({ url: u, body: JSON.parse(opts.body) });
      return json({ roles, version: 'v2' });
    }
    if (/^\/api\/roles\/[^/]+\/doc$/.test(u)) return json({ text: '', file: '', custom: false, hasDefault: false });
    return json({ events: [], context: [], tasks: [], config: sampleCfg, defaults: sampleCfg, engines: {} });
  };
  const hn = createHarness({ fetchImpl });
  hn.run(`
    refresh = async () => true;
    renderHud = () => {};
    S.engines = {
      claude: { label: 'Claude Code', modes: ['self', 'write', 'review', 'read'] },
      codex: { label: 'Codex', modes: ['self', 'write', 'review', 'read'] },
      gemini: { label: 'Antigravity', modes: ['self', 'write', 'review', 'plan'] },
    };
    S.main = { engine: 'claude', options: [], suggest: null };
    S.models = ${JSON.stringify(models || { claude: 'claude-opus-5-6', codexWrite: 'gpt-6.3-astra', codexReview: 'gpt-6.3-astra', gemini: 'gemini-4-neon-high' })};
    S.roles = ${JSON.stringify(roles)};
    S.rolesVersion = 'v1';
    page = 'roles';
    views.roles.render();
  `);
  await flush(); // 等名单读回来
  const form = () => hn.$('roleForm');
  const pop = hn.$('teamSwitchPop');
  // 职位弹窗里的东西
  const dlg = {
    engine: () => form().querySelectorAll('select')[0],
    sel: () => form().querySelector('.model-pick select'),
    own: () => form().querySelector('.model-pick input'),
    follow: () => form().querySelector('.model-follow'),
    box: () => form().querySelector('.model-follow input'),
    // 模型下面的两句：固定 / 有新款那一句，名单是哪来的那一句
    fixedNote: () => form().querySelectorAll('.model-pick small')[0],
    listNote: () => form().querySelectorAll('.model-pick small')[1],
    effort: () => form().querySelectorAll('select')[3],
    pick: (value) => {
      const s = dlg.sel();
      s.value = value;
      s.fire('change');
    },
    // 换一家工具
    setEngine: (value) => {
      const s = dlg.engine();
      s.value = value;
      s.fire('change');
    },
    // 用户自己点勾选框（真浏览器里点了就有 change）
    setFollow: (on) => {
      dlg.box().checked = on;
      dlg.box().fire('change');
    },
    // 填「自己填…」
    typeOwn: (text) => {
      dlg.pick('__own__');
      dlg.own().value = text;
      dlg.own().fire('input');
    },
    save: async () => {
      form().querySelectorAll('button').find((b) => b.textContent === '保存').fire('click');
      await flush();
      return posts.at(-1);
    },
  };
  // 卡片上的换人弹窗里的东西
  const sw = {
    sel: () => pop.querySelectorAll('select')[0],
    effort: () => pop.querySelectorAll('select')[1] || null,
    box: () => pop.querySelector('.model-follow input'),
    note: () => pop.querySelector('.model-note'),
    open: (id) => hn.$('badgeGrid').querySelector(`[data-role-foot="${id}"]`).fire('click'),
    pick: (value) => {
      const s = sw.sel();
      s.value = value;
      s.fire('change');
    },
    // 换一家工具：点上面那排里的一家（Claude Code、Codex、Antigravity）
    setEngine: (name) => pop.querySelectorAll('.ts-eng-seg button').find((b) => hn.textOf(b).includes(name)).fire('click'),
    // 现在选中的是哪一家
    engineOn: () => hn.textOf(pop.querySelector('.ts-eng-seg .on')),
    setFollow: (on) => {
      sw.box().checked = on;
      sw.box().fire('change');
    },
    // 用不到职位上的模型时，下拉框的位置换成的那一句
    hint: () => pop.querySelector('.ts-model-hint'),
    cancel: () => pop.querySelectorAll('button').find((b) => b.textContent === '取消').fire('click'),
    confirm: async () => {
      pop.querySelectorAll('button').find((b) => b.textContent === '确认更换').fire('click');
      await flush();
      return posts.at(-1);
    },
  };
  return {
    ...hn,
    posts,
    form,
    pop,
    dlg,
    sw,
    hold,
    // 名单回来了（可以顺手换成一份新的）
    arrive: async (next) => {
      if (next) catalog = next;
      const g = gate;
      gate = null;
      g?.open();
      await flush();
    },
    openRole: async (id) => {
      hn.$('badgeGrid').querySelectorAll('.badge-card')[roles.findIndex((r) => r.id === id)].fire('click');
      await flush();
    },
  };
}
// 存整张职位表时每个职位的 pinned
const pinnedOf = (post) => Object.fromEntries(post.body.roles.map((r) => [r.id, r.pinned]));

test('模型的显示名字不写死：GPT 的照型号写，其余先用各家报的名字，没有就照型号推，认不出的原样显示；Antigravity 按思考档位写', () => {
  const { run } = createHarness();
  const pm = (id) => run(`prettyModel(${JSON.stringify(id)})`);

  // 照型号推：没见过的新款也认得
  assert.equal(pm('claude-opus-5-6'), 'Opus 5.6');
  assert.equal(pm('claude-opus-5-7'), 'Opus 5.7');
  assert.equal(pm('claude-sonnet-5-5'), 'Sonnet 5.5');
  assert.equal(pm('claude-fable-5-2'), 'Fable 5.2');
  assert.equal(pm('claude-haiku-4-5-20251001'), 'Haiku 4.5', '日期不写');
  assert.equal(pm('gpt-6.3-astra'), 'GPT-6.3 Astra');
  assert.equal(pm('gpt-6.2-sol'), 'GPT-6.2 Sol');
  assert.equal(pm('gpt-7-nova'), 'GPT-7 Nova');

  // Antigravity：中、高两档只写名字，很高写「（深度思考）」，低写「（低）」；四个名字都照这个来，带不带版本号都一样
  assert.equal(pm('gemini-4-neon-medium'), 'Gemini Neon');
  assert.equal(pm('gemini-4-neon-high'), 'Gemini Neon');
  assert.equal(pm('gemini-4-neon-xhigh'), 'Gemini Neon（深度思考）');
  assert.equal(pm('gemini-4-neon-low'), 'Gemini Neon（低）');
  assert.equal(pm('gemini-helium-medium'), 'Gemini Helium');
  assert.equal(pm('gemini-helium-xhigh'), 'Gemini Helium（深度思考）');
  assert.equal(pm('gemini-carbon-high'), 'Gemini Carbon');
  assert.equal(pm('gemini-5-carbon-xhigh'), 'Gemini Carbon（深度思考）');
  assert.equal(pm('gemini-hydrogen-low'), 'Gemini Hydrogen（低）');

  // 认不出的原样显示
  for (const id of ['my-own-model', 'opus', 'claude-opus-5-5[1m]', 'Custom-Model-2']) assert.equal(pm(id), id);
  assert.equal(pm(''), '');
  assert.equal(pm(undefined), '');

  // 各家报了名字的用它的（名字和型号一样的不算）；Antigravity 带档位的还是照档位写，显示和以前一样。
  // GPT 的先照型号推：Codex 报的名字中间是横杠（GPT-6.3-Astra），页面上还是写空格的
  run(`S.modelLabels = {
    'claude-opus-5-6': 'Claude Opus 5.6',
    'gpt-5.6-terra': 'GPT-5.6-Terra',
    'gpt-6.3-astra': 'GPT-6.3-Astra',
    'gpt-6.2-sol': 'gpt-6.2-sol',
    'gpt-5.5[1m]': 'GPT-5.5（长上下文）',
    'gemini-4-neon-high': 'Gemini 4 Neon（High）',
  };`);
  assert.equal(pm('claude-opus-5-6'), 'Claude Opus 5.6');
  assert.equal(pm('gpt-5.6-terra'), 'GPT-5.6 Terra', 'GPT 的型号先照型号推，不用报上来的带横杠的名字');
  assert.equal(pm('gpt-6.3-astra'), 'GPT-6.3 Astra');
  assert.equal(pm('gpt-6.2-sol'), 'GPT-6.2 Sol');
  assert.equal(pm('gpt-5.5[1m]'), 'GPT-5.5（长上下文）', '照型号推不出来的 GPT 型号，还是用报上来的名字');
  assert.equal(pm('gemini-4-neon-high'), 'Gemini Neon');
  assert.equal(pm('claude-opus-5-7'), 'Opus 5.7', '名单里没有的照样推');

  // 页面代码里不再有写死的对照表、写死的型号名单和示例
  const appSrc = fs.readFileSync(path.join(PUBLIC, 'app.js'), 'utf8');
  const rolesSrc = fs.readFileSync(path.join(PUBLIC, 'roles.js'), 'utf8');
  assert.doesNotMatch(appSrc, /'(claude|gpt|gemini)-[\w.-]+':/, 'prettyModel 不该再有型号对照表');
  assert.doesNotMatch(rolesSrc, /CLAUDE_MODELS/);
  assert.doesNotMatch(rolesSrc, /['"`](claude-(opus|sonnet|haiku|fable)|gpt)-\d/, 'roles.js 里不该写死具体型号');
  assert.doesNotMatch(rolesSrc, /没有查模型列表的办法|常用的几个|缺新模型/);
});

test('职位弹窗：模型分「最新款」「旧款」两组；最新款能勾「出了新款自动换上」，旧款和自己填的换成一句话；保存时 pinned 带对，别的职位的不丢', async () => {
  const p = await modelPage();
  const { dlg, textOf } = p;

  // 1) 后端大师：现在就是最新款、没固定
  await p.openRole('backend');
  assert.deepEqual(groupsOf(dlg.sel()), [['最新款', ['gpt-6.3-astra']], ['旧款', ['gpt-6.2-astra']]]);
  assert.equal(dlg.sel().children.at(-1).getAttribute('value'), '__own__', '「自己填…」在两组外面、最后');
  assert.equal(dlg.sel().value, 'gpt-6.3-astra');
  // Codex 报的名字带横杠：下拉框里照型号写成空格的，和别处显示的一样
  assert.deepEqual(dlg.sel().querySelectorAll('option').map((o) => o.textContent), ['GPT-6.3 Astra', 'GPT-6.2 Astra', '自己填…']);
  assert.equal(p.run("prettyModel('gpt-6.3-astra')"), 'GPT-6.3 Astra');
  // 「模型」两个字连着下拉框；「自己填…」的输入框没有看得见的名字，写在 aria-label 里
  const modelLabel = p.form().querySelectorAll('label').find((l) => l.textContent === '模型');
  assert.ok(dlg.sel().getAttribute('id'));
  assert.equal(modelLabel.getAttribute('for'), dlg.sel().getAttribute('id'));
  assert.equal(dlg.own().getAttribute('aria-label'), '模型的完整名字');
  assert.equal(dlg.follow().tagName, 'LABEL', '勾选框包在 label 里');
  assert.equal(dlg.follow().hidden, false);
  assert.equal(textOf(dlg.follow()), '出了新款自动换上');
  assert.equal(dlg.box().getAttribute('type'), 'checkbox');
  assert.equal(dlg.box().checked, true, '最新款默认勾上');
  assert.equal(dlg.fixedNote().hidden, true);
  // 名单查到了：只写这一句，加「重新查一遍」；不写版本号，也不教人更新工具
  assert.match(allText(dlg.listNote()), /^名单是 Codex 按你的账号给的（3 分钟前查的），出了新款会自动出现在这里。\s*重新查一遍$/);
  assert.equal(dlg.listNote().className, 'model-note');
  // 什么都没动就保存：明确带 pinned: false；别的职位的 pinned 原样带回去
  let post = await dlg.save();
  assert.equal(post.url, '/api/roles');
  assert.equal(post.body.version, 'v1');
  assert.deepEqual(pinnedOf(post), { pm: undefined, backend: false, reviewer: undefined, checker: true, helper: true, editor: true, scout: undefined });
  assert.deepEqual([post.body.roles[1].model, post.body.roles[1].effort], ['gpt-6.3-astra', 'xhigh']);

  // 选旧款：勾选框收起，换成一句话；思考强度跟着这一款能调的走
  await p.openRole('backend');
  dlg.pick('gpt-6.2-astra');
  assert.equal(dlg.follow().hidden, true);
  assert.equal(dlg.fixedNote().hidden, false);
  assert.equal(dlg.fixedNote().textContent, '固定用这一款，不会自动换');
  assert.deepEqual(valuesOf(dlg.effort()), ['medium', 'high']);
  // 再选回最新款：勾选框回来，还勾着
  dlg.pick('gpt-6.3-astra');
  assert.equal(dlg.follow().hidden, false);
  assert.equal(dlg.fixedNote().hidden, true);
  assert.equal(dlg.box().checked, true);
  dlg.pick('gpt-6.2-astra');
  post = await dlg.save();
  assert.deepEqual([post.body.roles[1].model, post.body.roles[1].effort, post.body.roles[1].pinned], ['gpt-6.2-astra', 'high', true]);

  // 最新款但把勾去掉：固定
  await p.openRole('backend');
  dlg.setFollow(false);
  post = await dlg.save();
  assert.deepEqual([post.body.roles[1].model, post.body.roles[1].pinned], ['gpt-6.3-astra', true]);
  // 自己把勾去掉以后，换到旧款再换回来、换一家再换回来，都还是没勾：听用户的
  await p.openRole('backend');
  dlg.setFollow(false);
  dlg.pick('gpt-6.2-astra');
  dlg.pick('gpt-6.3-astra');
  assert.equal(dlg.box().checked, false);
  dlg.setEngine('claude');
  assert.equal(dlg.sel().value, 'claude-opus-5-6');
  assert.equal(dlg.box().checked, false, '换了一家也不替用户勾回去');
  dlg.setEngine('codex');
  assert.equal(dlg.sel().value, 'gpt-6.3-astra');
  assert.equal(dlg.box().checked, false);
  post = await dlg.save();
  assert.deepEqual([post.body.roles[1].engine, post.body.roles[1].model, post.body.roles[1].pinned], ['codex', 'gpt-6.3-astra', true]);

  // 自己填：勾选框收起、写固定；输入框的示例是名单里最新款的第一款，不是写死的
  await p.openRole('backend');
  dlg.pick('__own__');
  assert.equal(dlg.own().hidden, false);
  assert.equal(dlg.own().getAttribute('placeholder'), '模型的完整名字，比如 gpt-6.3-astra');
  assert.equal(dlg.follow().hidden, true);
  assert.equal(dlg.fixedNote().textContent, '固定用这一款，不会自动换');
  dlg.own().value = 'gpt-9-custom';
  dlg.own().fire('input');
  post = await dlg.save();
  assert.deepEqual([post.body.roles[1].model, post.body.roles[1].pinned], ['gpt-9-custom', true]);

  // 2) 审查官：现在用的是旧款、没固定（后台还没轮到给它换）
  await p.openRole('reviewer');
  assert.equal(dlg.sel().value, 'gpt-6.2-astra');
  assert.equal(dlg.follow().hidden, true);
  assert.equal(dlg.fixedNote().hidden, false);
  assert.equal(dlg.fixedNote().textContent, '有新款 GPT-6.3 Astra，稍后会自动换上');
  post = await dlg.save();
  assert.equal(pinnedOf(post).reviewer, false, '没动过下拉框就保存，不能把它变成固定');
  // 动过下拉框、最后还是选了旧款：那就是固定
  await p.openRole('reviewer');
  dlg.pick('gpt-6.3-astra');
  dlg.pick('gpt-6.2-astra');
  assert.equal(dlg.fixedNote().textContent, '固定用这一款，不会自动换');
  post = await dlg.save();
  assert.equal(pinnedOf(post).reviewer, true);

  // 3) 核查员：旧款、已经固定
  await p.openRole('checker');
  assert.equal(dlg.follow().hidden, true);
  assert.equal(dlg.fixedNote().textContent, '固定用这一款，不会自动换');
  post = await dlg.save();
  assert.equal(pinnedOf(post).checker, true);
  // 固定的职位换成最新款：默认勾上（不然存下来还是固定，用户会以为已经跟上了）；直接存就不固定了
  await p.openRole('checker');
  dlg.pick('gpt-6.3-astra');
  assert.equal(dlg.follow().hidden, false);
  assert.equal(dlg.box().checked, true, '改选了别的最新款：默认勾上');
  post = await dlg.save();
  assert.deepEqual([post.body.roles[3].model, post.body.roles[3].pinned], ['gpt-6.3-astra', false]);
  // 换成最新款以后自己把勾去掉：还是固定
  await p.openRole('checker');
  dlg.pick('gpt-6.3-astra');
  dlg.setFollow(false);
  post = await dlg.save();
  assert.deepEqual([post.body.roles[3].model, post.body.roles[3].pinned], ['gpt-6.3-astra', true]);
  // 固定的职位换了一家：落在那家的最新款上，也默认勾上
  await p.openRole('checker');
  dlg.setEngine('claude');
  assert.equal(dlg.sel().value, 'claude-opus-5-6');
  assert.equal(dlg.follow().hidden, false);
  assert.equal(dlg.box().checked, true, '换了一家、选到最新款：默认勾上');
  post = await dlg.save();
  assert.deepEqual([post.body.roles[3].engine, post.body.roles[3].model, post.body.roles[3].pinned], ['claude', 'claude-opus-5-6', false]);

  // 4) 帮手：Claude Code 的最新款、已经固定。Claude Code 和另外两家用同一句说明；思考强度按所选型号给
  await p.openRole('helper');
  assert.deepEqual(groupsOf(dlg.sel()), [['最新款', ['claude-opus-5-6', 'claude-haiku-5-5']], ['旧款', ['claude-opus-5-5']]]);
  assert.equal(dlg.follow().hidden, false);
  assert.equal(dlg.box().checked, false, '还是打开时那一家那一款：照职位现在的，固定的不勾');
  assert.match(allText(dlg.listNote()), /^名单是 Claude Code 按你的账号给的（3 分钟前查的），出了新款会自动出现在这里。\s*重新查一遍$/);
  assert.deepEqual(valuesOf(dlg.effort()), EFFORTS5);
  assert.equal(dlg.effort().parentNode.hidden, false);
  // 什么都没动就保存：还是固定
  post = await dlg.save();
  assert.deepEqual([post.body.roles[4].model, post.body.roles[4].pinned], ['claude-opus-5-6', true]);
  await p.openRole('helper');
  dlg.pick('claude-opus-5-5');
  assert.deepEqual(valuesOf(dlg.effort()), ['low', 'medium', 'high']);
  // 改选了别的最新款：默认勾上。这一款调不了思考强度（efforts 是空的）：那一行收起，保存时不带
  dlg.pick('claude-haiku-5-5');
  assert.equal(dlg.box().checked, true, '改选了别的最新款：默认勾上');
  assert.equal(dlg.effort().parentNode.hidden, true);
  // 选回打开时那一款：照职位现在的，不勾
  dlg.pick('claude-opus-5-6');
  assert.equal(dlg.box().checked, false);
  dlg.pick('claude-haiku-5-5');
  post = await dlg.save();
  assert.deepEqual([post.body.roles[4].model, post.body.roles[4].pinned, 'effort' in post.body.roles[4]], ['claude-haiku-5-5', false, false]);

  // 5) 主编：项目经理兼任、模型在项目经理那边切换：模型那一块连勾选框一起收起，pinned 照原来的
  await p.openRole('editor');
  assert.equal(p.form().querySelector('.model-pick').hidden, true);
  post = await dlg.save();
  assert.equal(pinnedOf(post).editor, true);

  // 6) 探路：职位上的型号不在名单里、没固定：照旧提醒换一个（这时才教人更新工具），不写固定，保存也不变成固定
  await p.openRole('scout');
  assert.equal(dlg.sel().children[0].getAttribute('value'), 'gpt-5-retired');
  assert.equal(dlg.sel().children[0].textContent, 'GPT-5 Retired（不在名单里）', '和下面的说明一样叫「名单」');
  assert.equal(dlg.follow().hidden, true);
  assert.equal(dlg.fixedNote().hidden, true);
  assert.equal(dlg.listNote().className, 'model-note warn');
  assert.match(allText(dlg.listNote()), /^Codex 报上来的、你的账号能用的模型里没有它.*可在终端运行 codex update 更新工具，再点「重新查一遍」。$/);
  post = await dlg.save();
  assert.equal(pinnedOf(post).scout, false);
});

test('卡片上的换人弹窗：分组、勾选框、那两句话和职位弹窗一样；提交时明确带 pinned', async () => {
  const p = await modelPage();
  const { sw, pop, textOf } = p;

  // 1) 后端大师：最新款、没固定
  sw.open('backend');
  assert.equal(pop.hidden, false);
  assert.deepEqual(groupsOf(sw.sel()), [['最新款', ['gpt-6.3-astra']], ['旧款', ['gpt-6.2-astra']]]);
  assert.equal(sw.box().checked, true);
  assert.equal(sw.box().parentNode.tagName, 'LABEL');
  assert.equal(textOf(sw.box().parentNode), '出了新款自动换上');
  assert.equal(sw.note(), null);
  let post = await sw.confirm();
  assert.deepEqual(post, { url: '/api/roles/assign', body: { id: 'backend', engine: 'codex', model: 'gpt-6.3-astra', effort: 'xhigh', pinned: false, version: 'v1' } });

  // 把勾去掉：固定
  sw.open('backend');
  sw.box().checked = false;
  sw.box().fire('change');
  post = await sw.confirm();
  assert.equal(post.body.pinned, true);
  assert.equal(post.body.version, 'v2', '带的是上一次存完的版本');

  // 选旧款：勾选框收起，换成一句话
  sw.open('backend');
  sw.pick('gpt-6.2-astra');
  assert.equal(sw.box(), null);
  assert.equal(sw.note().textContent, '固定用这一款，不会自动换');
  assert.deepEqual(valuesOf(sw.effort()), ['medium', 'high']);
  post = await sw.confirm();
  assert.deepEqual([post.body.model, post.body.effort, post.body.pinned], ['gpt-6.2-astra', 'high', true]);

  // 换一家：落在那家的最新款上，能勾、默认勾着；选了调不了思考强度的那一款，思考强度那一行不显示、也不带
  sw.open('backend');
  pop.querySelectorAll('.ts-eng-seg button').find((b) => textOf(b).includes('Claude Code')).fire('click');
  assert.deepEqual(groupsOf(sw.sel()), [['最新款', ['claude-opus-5-6', 'claude-haiku-5-5']], ['旧款', ['claude-opus-5-5']]]);
  assert.equal(sw.sel().value, 'claude-opus-5-6');
  assert.equal(sw.box().checked, true);
  assert.deepEqual(valuesOf(sw.effort()), EFFORTS5);
  sw.pick('claude-haiku-5-5');
  assert.equal(sw.effort(), null);
  post = await sw.confirm();
  assert.deepEqual([post.body.engine, post.body.model, post.body.pinned, 'effort' in post.body], ['claude', 'claude-haiku-5-5', false, false]);

  // 2) 审查官：旧款、没固定（还没轮到换）：写有新款，没动过就提交不变成固定
  sw.open('reviewer');
  assert.equal(sw.box(), null);
  assert.equal(sw.note().textContent, '有新款 GPT-6.3 Astra，稍后会自动换上');
  post = await sw.confirm();
  assert.deepEqual([post.body.id, post.body.model, post.body.pinned], ['reviewer', 'gpt-6.2-astra', false]);
  // 动过下拉框又选回旧款：固定
  sw.open('reviewer');
  sw.pick('gpt-6.3-astra');
  assert.equal(sw.box().checked, true);
  sw.pick('gpt-6.2-astra');
  assert.equal(sw.note().textContent, '固定用这一款，不会自动换');
  post = await sw.confirm();
  assert.equal(post.body.pinned, true);

  // 3) 核查员：旧款、已经固定；换成最新款时默认勾上（不然存下来还是固定，用户会以为已经跟上了），直接确认就不固定了
  sw.open('checker');
  assert.equal(sw.note().textContent, '固定用这一款，不会自动换');
  sw.pick('gpt-6.3-astra');
  assert.equal(sw.box().checked, true, '改选了别的最新款：默认勾上');
  post = await sw.confirm();
  assert.deepEqual([post.body.id, post.body.model, post.body.pinned], ['checker', 'gpt-6.3-astra', false]);
  // 换成最新款以后自己把勾去掉：还是固定
  sw.open('checker');
  sw.pick('gpt-6.3-astra');
  sw.setFollow(false);
  post = await sw.confirm();
  assert.deepEqual([post.body.id, post.body.model, post.body.pinned], ['checker', 'gpt-6.3-astra', true]);
  // 固定的职位换了一家：落在那家的最新款上，也默认勾上
  sw.open('checker');
  sw.setEngine('Claude Code');
  assert.equal(sw.sel().value, 'claude-opus-5-6');
  assert.equal(sw.box().checked, true, '换了一家、选到最新款：默认勾上');
  post = await sw.confirm();
  assert.deepEqual([post.body.id, post.body.engine, post.body.model, post.body.pinned], ['checker', 'claude', 'claude-opus-5-6', false]);
  // 帮手：最新款、已经固定。还是打开时那一款：照职位现在的，不勾；改选别的最新款默认勾上，选回来又不勾
  sw.open('helper');
  assert.equal(sw.box().checked, false);
  sw.pick('claude-haiku-5-5');
  assert.equal(sw.box().checked, true);
  sw.pick('claude-opus-5-6');
  assert.equal(sw.box().checked, false);
  post = await sw.confirm();
  assert.deepEqual([post.body.id, post.body.model, post.body.pinned], ['helper', 'claude-opus-5-6', true]);
  // 自己动过勾选框以后，再换型号也听用户的
  sw.open('helper');
  sw.setFollow(true);
  sw.pick('claude-haiku-5-5');
  sw.setFollow(false);
  sw.pick('claude-opus-5-5');
  sw.pick('claude-haiku-5-5');
  assert.equal(sw.box().checked, false);
  post = await sw.confirm();
  assert.deepEqual([post.body.id, post.body.model, post.body.pinned], ['helper', 'claude-haiku-5-5', true]);

  // 4) 主编：项目经理兼任、用不到职位上的模型：和职位弹窗一样，下拉框的位置只写一句在哪里切换；型号和 pinned 都照原来的
  sw.open('editor');
  assert.equal(sw.hint().textContent, '在 Claude Code 中切换');
  assert.equal(pop.querySelectorAll('select').length, 0, '不给选模型');
  assert.equal(sw.box(), null);
  assert.equal(sw.note(), null);
  post = await sw.confirm();
  assert.deepEqual([post.body.id, post.body.engine, post.body.model, post.body.pinned], ['editor', 'claude', 'claude-opus-5-5', true]);
  // 切到别家：用得到模型了，下拉框照常显示，落在那家的最新款上；再切回来又用不到了
  sw.open('editor');
  sw.setEngine('Codex');
  assert.equal(sw.hint(), null);
  assert.equal(sw.sel().value, 'gpt-6.3-astra');
  assert.equal(sw.box().checked, true);
  sw.setEngine('Claude Code');
  assert.equal(sw.hint().textContent, '在 Claude Code 中切换');
  assert.equal(sw.box(), null);
  sw.cancel();

  // 5) 探路：型号不在名单里、没固定：列在最前面（两组外面），什么都不写，提交不变成固定
  sw.open('scout');
  assert.equal(sw.sel().children[0].getAttribute('value'), 'gpt-5-retired');
  assert.equal(sw.sel().value, 'gpt-5-retired');
  assert.equal(sw.box(), null);
  assert.equal(sw.note(), null);
  post = await sw.confirm();
  assert.deepEqual([post.body.id, post.body.pinned], ['scout', false]);
});

test('旧后台的名单没有 latest：两处下拉框都不分组、照原样列，不显示勾选框也不报错；保存时 pinned 照职位原来的', async () => {
  const p = await modelPage({ catalog: oldCatalog() });
  const { dlg, sw } = p;

  // 职位弹窗
  await p.openRole('backend');
  assert.deepEqual(groupsOf(dlg.sel()), []);
  assert.deepEqual(valuesOf(dlg.sel()), ['gpt-6.3-astra', 'gpt-6.2-astra', '__own__']);
  assert.equal(dlg.follow().hidden, true);
  assert.equal(dlg.fixedNote().hidden, true);
  assert.match(allText(dlg.listNote()), /^名单是 Codex 按你的账号给的/);
  dlg.pick('gpt-6.2-astra');
  assert.equal(dlg.follow().hidden, true);
  assert.equal(dlg.fixedNote().hidden, true);
  let post = await dlg.save();
  assert.deepEqual(pinnedOf(post), { pm: undefined, backend: false, reviewer: undefined, checker: true, helper: true, editor: true, scout: undefined });
  await p.openRole('checker');
  post = await dlg.save();
  assert.equal(pinnedOf(post).checker, true);
  // 旧后台给 Claude Code 的是一份固定名单：不写「没有查模型列表的办法…」那一句了；名单里没写思考强度的用默认的那几档
  await p.openRole('helper');
  assert.deepEqual(valuesOf(dlg.sel()), ['claude-opus-5-6', 'claude-opus-5-5', '__own__']);
  assert.equal(allText(dlg.listNote()), '');
  assert.deepEqual(valuesOf(dlg.effort()), EFFORTS5);
  p.$('roleDlg').close();

  // 卡片上的换人弹窗
  sw.open('backend');
  assert.deepEqual(groupsOf(sw.sel()), []);
  assert.deepEqual(valuesOf(sw.sel()), ['gpt-6.3-astra', 'gpt-6.2-astra']);
  assert.equal(sw.box(), null);
  assert.equal(sw.note(), null);
  post = await sw.confirm();
  assert.deepEqual([post.body.id, post.body.pinned], ['backend', false]);
  sw.open('checker');
  assert.equal(sw.box(), null);
  post = await sw.confirm();
  assert.deepEqual([post.body.id, post.body.pinned], ['checker', true]);
});

test('名单还没拿到时先用设置里的默认模型；没查到时才写原因和做法；固定了型号的职位卡上有个小小的「固定」', async () => {
  // 1) 名单没拿到（后台出错）：Claude Code 只列设置里的那一款，不再是写死的几款
  const roles = followRoles();
  roles[4] = { ...roles[4], model: 'claude-opus-5-7', pinned: undefined };
  const p = await modelPage({ catalog: null, roles, models: { claude: 'claude-opus-5-7', codexWrite: 'gpt-6.3-astra', codexReview: 'gpt-6.3-astra', gemini: 'gemini-4-neon-high' } });
  await p.openRole('helper');
  assert.deepEqual(valuesOf(p.dlg.sel()), ['claude-opus-5-7', '__own__']);
  assert.equal(p.dlg.sel().querySelectorAll('option')[0].textContent, 'Opus 5.7');
  assert.equal(p.dlg.follow().hidden, true);
  assert.equal(allText(p.dlg.listNote()), '正在问各家能用哪些模型…');

  // 2) 没能查到名单：写原因和做法
  const cat = newCatalog();
  cat.engines.codex = { models: [{ id: 'gpt-6.3-astra', label: 'gpt-6.3-astra', family: 'gpt-astra', latest: true }], detected: false, error: '没登录', cli: 'codex', version: null };
  const q = await modelPage({ catalog: cat });
  await q.openRole('backend');
  assert.equal(q.dlg.listNote().className, 'model-note warn');
  assert.equal(allText(q.dlg.listNote()), '没能从 Codex 查到能用的模型（没登录），先列出设置里的默认模型。可在终端运行 codex update 更新工具，再点「重新查一遍」。');
  assert.equal(q.dlg.sel().querySelectorAll('option')[0].textContent, 'GPT-6.3 Astra', '那家没报名字的照型号推');

  // 3) 职位卡：固定的在型号后面加「固定」，鼠标停上去写「不会自动换成新款」；跟最新款的什么都不加
  const grid = q.$('badgeGrid');
  const tag = grid.querySelector('[data-role-foot="checker"] .pin-tag');
  assert.equal(tag.textContent, '固定');
  assert.equal(tag.getAttribute('title'), '不会自动换成新款');
  const kids = grid.querySelector('[data-role-foot="checker"]').children;
  assert.equal(kids[kids.indexOf(tag) - 1].tagName, 'B', '紧跟在型号后面');
  assert.ok(grid.querySelector('[data-role-foot="helper"] .pin-tag'));
  assert.equal(grid.querySelector('[data-role-foot="backend"] .pin-tag'), null);
  assert.equal(grid.querySelector('[data-role-foot="reviewer"] .pin-tag'), null);
  assert.match(grid.querySelector('[data-role-foot="checker"]').getAttribute('aria-label'), /GPT-6\.2 Astra · 调研、核查（固定，不会自动换成新款）$/);
  assert.doesNotMatch(grid.querySelector('[data-role-foot="backend"]').getAttribute('aria-label'), /固定/);
  // 主编是项目经理兼任、用不到职位上的模型：职位表里固定着也不写「固定」（鼠标停上去、读屏念的也不写）
  const editorFoot = grid.querySelector('[data-role-foot="editor"]');
  assert.equal(editorFoot.querySelector('.pin-tag'), null);
  assert.doesNotMatch(editorFoot.getAttribute('aria-label'), /固定/);
  assert.doesNotMatch(editorFoot.getAttribute('title'), /固定/);
});

test('替用户挑一款时先取最新款里的第一款，不是名单里排第一的：换了工具、职位上没有型号、输入框里的示例', async () => {
  // 名单里旧款排在前面
  const cat = newCatalog();
  cat.engines.codex.models.reverse(); // 6.2（旧）、6.3（最新）
  cat.engines.claude.models.reverse(); // Opus 5.5（旧）、Haiku 5.5（最新）、Opus 5.6（最新）
  const roles = [...followRoles(), { id: 'blank', name: '空位', engine: 'codex', engineLabel: 'Codex', mode: 'read', modeLabel: '调研、核查', model: '', color: '#7b8494', desc: '还没选模型' }];
  const p = await modelPage({ catalog: cat, roles });
  const { dlg, sw } = p;

  // 职位弹窗：换了工具，落在那家最新款里的第一款上；示例也写它
  await p.openRole('backend');
  dlg.setEngine('claude');
  assert.equal(dlg.sel().value, 'claude-haiku-5-5');
  assert.equal(dlg.box().checked, true);
  assert.equal(dlg.own().getAttribute('placeholder'), '模型的完整名字，比如 claude-haiku-5-5');
  // 职位上没有型号：先替它选最新款里的第一款，保存时不固定
  await p.openRole('blank');
  assert.equal(dlg.sel().value, 'gpt-6.3-astra');
  assert.equal(dlg.own().getAttribute('placeholder'), '模型的完整名字，比如 gpt-6.3-astra');
  assert.equal(dlg.box().checked, true);
  let post = await dlg.save();
  assert.deepEqual([post.body.roles[7].model, post.body.roles[7].pinned], ['gpt-6.3-astra', false]);

  // 卡片上的换人弹窗：一样
  sw.open('backend');
  sw.setEngine('Claude Code');
  assert.equal(sw.sel().value, 'claude-haiku-5-5');
  assert.equal(sw.box().checked, true);
  sw.cancel();
  sw.open('blank');
  assert.equal(sw.sel().value, 'gpt-6.3-astra');
  assert.equal(sw.box().checked, true);
  post = await sw.confirm();
  assert.deepEqual([post.body.id, post.body.model, post.body.pinned], ['blank', 'gpt-6.3-astra', false]);

  // 旧后台的名单没标最新款：照旧取第一款
  const o = await modelPage({ catalog: oldCatalog() });
  o.sw.open('backend');
  o.sw.setEngine('Claude Code');
  assert.equal(o.sw.sel().value, 'claude-opus-5-6');
});

test('弹窗先开、名单晚到：已经换的工具、选的型号、填的「自己填…」、动过的勾选框都不被冲掉', async () => {
  // 设置里的默认模型：Claude Code 是 Haiku 5.5（不是名单里排第一的），Codex 写代码和审查各一款
  const models = { claude: 'claude-haiku-5-5', codexWrite: 'gpt-6.3-astra', codexReview: 'gpt-6.2-astra', gemini: 'gemini-4-neon-high' };

  // 1) 职位弹窗，换了工具：名单到了，还是换过去的那一家、那一款，不跳回原来的，也不跳到名单里排第一的
  let p = await modelPage({ late: true, models });
  await p.openRole('backend');
  assert.deepEqual(valuesOf(p.dlg.sel()), ['gpt-6.3-astra', 'gpt-6.2-astra', '__own__'], '名单没到：先列设置里的默认模型');
  assert.deepEqual(groupsOf(p.dlg.sel()), []);
  assert.equal(allText(p.dlg.listNote()), '正在问各家能用哪些模型…');
  assert.equal(p.dlg.follow().hidden, true);
  p.dlg.setEngine('claude');
  assert.equal(p.dlg.sel().value, 'claude-haiku-5-5');
  await p.arrive();
  assert.deepEqual(groupsOf(p.dlg.sel()), [['最新款', ['claude-opus-5-6', 'claude-haiku-5-5']], ['旧款', ['claude-opus-5-5']]], '名单到了');
  assert.equal(p.dlg.engine().value, 'claude');
  assert.equal(p.dlg.sel().value, 'claude-haiku-5-5');
  assert.equal(p.dlg.box().checked, true);
  let post = await p.dlg.save();
  assert.deepEqual([post.body.roles[1].engine, post.body.roles[1].model, post.body.roles[1].pinned], ['claude', 'claude-haiku-5-5', false]);

  // 2) 职位弹窗，填了「自己填…」：名单到了，输入框还开着、填的字还在
  p = await modelPage({ late: true, models });
  await p.openRole('backend');
  p.dlg.typeOwn('gpt-9-custom');
  await p.arrive();
  assert.deepEqual(groupsOf(p.dlg.sel()), [['最新款', ['gpt-6.3-astra']], ['旧款', ['gpt-6.2-astra']]], '名单到了');
  assert.equal(p.dlg.sel().value, '__own__');
  assert.equal(p.dlg.own().hidden, false);
  assert.equal(p.dlg.own().value, 'gpt-9-custom');
  assert.equal(p.dlg.follow().hidden, true);
  assert.equal(p.dlg.fixedNote().textContent, '固定用这一款，不会自动换');
  post = await p.dlg.save();
  assert.deepEqual([post.body.roles[1].model, post.body.roles[1].pinned], ['gpt-9-custom', true]);

  // 3) 职位弹窗，改了勾选框（名单在的时候才有勾选框）：点了「重新查一遍」，等的时候改了勾选框，名单回来不改回去。
  //    每次回来的名单都比原来多一款，下拉框跟着变了才算真的重画过
  p = await modelPage({ models });
  const askAgain = () => {
    p.hold();
    p.dlg.listNote().querySelector('button').fire('click'); // 重新查一遍
  };
  await p.openRole('helper');
  assert.equal(p.dlg.box().checked, false, '固定的职位：不勾');
  askAgain();
  p.dlg.setFollow(true);
  const more = newCatalog();
  more.engines.claude.models.push({ id: 'claude-sonnet-5-5', label: 'Sonnet 5.5', family: 'claude-sonnet', latest: true, efforts: EFFORTS5 });
  await p.arrive(more);
  assert.deepEqual(groupsOf(p.dlg.sel()), [['最新款', ['claude-opus-5-6', 'claude-haiku-5-5', 'claude-sonnet-5-5']], ['旧款', ['claude-opus-5-5']]], '名单回来了');
  assert.equal(p.dlg.sel().value, 'claude-opus-5-6');
  assert.equal(p.dlg.follow().hidden, false);
  assert.equal(p.dlg.box().checked, true, '用户勾上的，名单回来不能照职位原来的改回不勾');
  post = await p.dlg.save();
  assert.deepEqual([post.body.roles[4].model, post.body.roles[4].pinned], ['claude-opus-5-6', false]);
  // 反过来：没固定的职位把勾去掉，名单回来不替他勾回去
  await p.openRole('backend');
  assert.equal(p.dlg.box().checked, true);
  askAgain();
  p.dlg.setFollow(false);
  const wider = newCatalog();
  wider.engines.codex.models.push({ id: 'gpt-6.3-sol', label: 'GPT-6.3-Sol', family: 'gpt-sol', latest: true, efforts: ['medium', 'high'] });
  await p.arrive(wider);
  assert.deepEqual(groupsOf(p.dlg.sel()), [['最新款', ['gpt-6.3-astra', 'gpt-6.3-sol']], ['旧款', ['gpt-6.2-astra']]], '名单回来了');
  assert.equal(p.dlg.sel().value, 'gpt-6.3-astra');
  assert.equal(p.dlg.follow().hidden, false);
  assert.equal(p.dlg.box().checked, false, '用户去掉的勾，名单回来不能勾回去');
  // 再查一遍，这时出了更新的一款、现在这一款成了旧款：用户说过不自动换，还是固定
  askAgain();
  const newer = newCatalog();
  newer.engines.codex.models = [
    { id: 'gpt-6.4-astra', label: 'GPT-6.4-Astra', family: 'gpt-astra', latest: true, efforts: ['medium', 'high', 'xhigh'] },
    { id: 'gpt-6.3-astra', label: 'GPT-6.3-Astra', family: 'gpt-astra', latest: false, efforts: ['medium', 'high', 'xhigh'] },
  ];
  await p.arrive(newer);
  assert.deepEqual(groupsOf(p.dlg.sel()), [['最新款', ['gpt-6.4-astra']], ['旧款', ['gpt-6.3-astra']]]);
  assert.equal(p.dlg.sel().value, 'gpt-6.3-astra');
  assert.equal(p.dlg.fixedNote().textContent, '固定用这一款，不会自动换', '用户说了不自动换：不写「稍后会自动换上」');
  post = await p.dlg.save();
  assert.deepEqual([post.body.roles[1].model, post.body.roles[1].pinned], ['gpt-6.3-astra', true]);

  // 4) 卡片上的换人弹窗，选了别的型号：名单到了还是选的那一款
  p = await modelPage({ late: true, models });
  p.sw.open('backend');
  assert.deepEqual(valuesOf(p.sw.sel()), ['gpt-6.3-astra', 'gpt-6.2-astra']);
  assert.deepEqual(groupsOf(p.sw.sel()), []);
  p.sw.pick('gpt-6.2-astra');
  await p.arrive();
  assert.deepEqual(groupsOf(p.sw.sel()), [['最新款', ['gpt-6.3-astra']], ['旧款', ['gpt-6.2-astra']]], '名单到了');
  assert.equal(p.sw.sel().value, 'gpt-6.2-astra');
  assert.equal(p.sw.note().textContent, '固定用这一款，不会自动换');
  post = await p.sw.confirm();
  assert.deepEqual([post.body.id, post.body.engine, post.body.model, post.body.pinned], ['backend', 'codex', 'gpt-6.2-astra', true]);

  // 5) 卡片上的换人弹窗，换了工具：名单到了还是换过去的那一家、那一款
  p = await modelPage({ late: true, models });
  p.sw.open('reviewer');
  p.sw.setEngine('Claude Code');
  assert.equal(p.sw.sel().value, 'claude-haiku-5-5');
  await p.arrive();
  assert.deepEqual(groupsOf(p.sw.sel()), [['最新款', ['claude-opus-5-6', 'claude-haiku-5-5']], ['旧款', ['claude-opus-5-5']]], '名单到了');
  assert.equal(p.sw.engineOn(), 'Claude Code');
  assert.equal(p.sw.sel().value, 'claude-haiku-5-5');
  assert.equal(p.sw.box().checked, true);
  post = await p.sw.confirm();
  assert.deepEqual([post.body.id, post.body.engine, post.body.model, post.body.pinned], ['reviewer', 'claude', 'claude-haiku-5-5', false]);
});
