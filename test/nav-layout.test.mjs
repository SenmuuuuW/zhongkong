// 方案 B 导航与页面组织、记录页四分页、#inbox=/#decision= 直达、待处理的回复框与选项按钮、设置系统检查分页、全局右栏口径、任务图 S4 与交接记录 M3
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

function createHarness({ files = ['app.js', 'monitor.js', 'member.js'], fetchImpl, local = {}, session = {} } = {}) {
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
      const event = { target: this, currentTarget: this, defaultPrevented: false, preventDefault() { this.defaultPrevented = true; }, stopPropagation() {}, ...ev };
      for (const fn of this.listeners[type] || []) fn(event);
      if (type === 'click' && !event.defaultPrevented && this.tagName === 'SUMMARY' && this.parentNode?.tagName === 'DETAILS') {
        this.parentNode.open = !this.parentNode.open;
        this.parentNode.fire('toggle');
      }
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
      for (const k of kids.reverse()) {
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

  // 预建「记录」页四个分页按钮，方便测试 syncRecTabs
  const recTabs = ensureId('recTabs');
  for (const [rv, label] of [['decisions', '决定记录'], ['calls', '执行记录'], ['events', '事件日志'], ['skills', '技能记录']]) {
    const b = new El('button');
    b.setAttribute('data-rv', rv);
    b.textContent = label;
    recTabs.append(b);
  }
  const canvas = ensureId('flowCanvas');
  canvas.setAttribute('aria-label', '任务图。拖空白处移动，按住 Command 滚动缩放，把任务拖到另一行就换人。');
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
  const defaultFetch = async () => ({ ok: true, status: 200, json: async () => ({ items: [], events: [], skills: [], uses: [], checks: [], context: [], tasks: [] }) });

  const ctx = vm.createContext({
    document: doc,
    Node: El,
    CSS: { escape: (x) => String(x) },
    navigator: { userAgent: '' },
    localStorage: localStore,
    sessionStorage: sessionStore,
    location: { hash: '', pathname: '/', search: '' },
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
  };
}

test('方案 B 左栏三块骨架、无待处理浮层、改名与 M6/S7 样式到位', () => {
  const html = fs.readFileSync(path.join(PUBLIC, 'index.html'), 'utf8');
  const css = fs.readFileSync(path.join(PUBLIC, 'style.css'), 'utf8');

  // 无待处理独立入口与浮层
  assert.doesNotMatch(html, /id="inboxBtn"|id="inboxPanel"|id="historyBtn"|id="decisionsBtn"/);
  // 顶部 4 项：总览（带件数）、团队、会议室、用量报表
  const topBlock = html.match(/<div class="side-actions">([\s\S]*?)<\/div>/)?.[1] || '';
  assert.match(topBlock, /id="overviewBtn"[\s\S]*总览[\s\S]*id="inboxCount"/);
  assert.match(topBlock, /id="rolesBtn"[\s\S]*团队/);
  assert.match(topBlock, /id="meetingBtn"[\s\S]*会议室[\s\S]*id="meetingDot"/);
  assert.match(topBlock, /id="reportBtn"[\s\S]*用量报表/);
  // 中间项目区：标题行带搜索、新建项目图标按钮
  assert.match(html, /class="side-label side-proj-head"[\s\S]*id="searchBtn"[\s\S]*id="newProjectBtn"/);
  // 底部固定：记录、设置（带红点）
  const footBlock = html.match(/<div class="side-foot">([\s\S]*?)<\/div>/)?.[1] || '';
  assert.match(footBlock, /id="recordsBtn"[\s\S]*记录/);
  assert.match(footBlock, /id="settingsBtn"[\s\S]*设置[\s\S]*id="settingsDot"/);
  // 记录页四个分页顺序：决定记录 | 执行记录 | 事件日志 | 技能记录
  const rvOrder = [...html.matchAll(/data-rv="([^"]+)"/g)].map((m) => m[1]);
  assert.deepEqual(rvOrder, ['decisions', 'calls', 'events', 'skills']);
  // 新建项目想法框 4 行高（S5）
  assert.match(html, /<textarea name="idea" rows="4"/);

  // 样式：左栏新样式、次要按钮、换行隔断、展开全文、M6 窄窗项目头、S7 团队页说明不截断
  assert.match(css, /\.side-proj-head\b/);
  assert.match(css, /\.side-dot\b/);
  assert.match(css, /\.btn\.secondary\b/);
  assert.match(css, /\.acts-break\b/);
  assert.match(css, /\.inbox-detail\b/);
  assert.match(css, /#projectView[\s\S]*container:\s*proj/);
  assert.match(css, /@container proj[\s\S]*\.meet-label\s*\{\s*display:\s*none;/);
  assert.match(css, /\.roles-page \.head-title \.sub[\s\S]*white-space:\s*normal/);
});

test('记录页四个分页切换（决定记录 / 执行记录 / 事件日志 / 技能记录）与重启恢复', () => {
  const h = createHarness({ files: ['app.js', 'monitor.js', 'member.js', 'history.js', 'decisions.js'] });
  const { run, $, sessionStore } = h;

  run("openRecords('decisions')");
  assert.equal(run('page'), 'decisions');
  assert.equal(run('recTab()'), 'decisions');
  assert.equal($('recordsView').hidden, false);
  assert.equal($('decisionsView').hidden, false);
  assert.equal($('historyView').hidden, true);
  assert.equal($('decActs').hidden, false);

  for (const tab of ['calls', 'events', 'skills']) {
    run(`openRecords(${JSON.stringify(tab)})`);
    assert.equal(run('page'), 'history');
    assert.equal(run('views.history.tab()'), tab);
    assert.equal(run('recTab()'), tab);
    assert.equal($('recordsView').hidden, false);
    assert.equal($('historyView').hidden, false);
    assert.equal($('decisionsView').hidden, true);
    assert.equal($('decActs').hidden, true);
  }

  // 重启自愈记住「记录」页当前分页
  run('saveForReload()');
  const saved = JSON.parse(sessionStore.getItem('zk.resume'));
  assert.equal(saved.page, 'history');
  assert.equal(saved.tab, 'skills');
  assert.deepEqual(JSON.parse(run('JSON.stringify(takeResume())')), saved);
});

test('#inbox= 直达总览：展开那一条、滚到那一行并闪烁；#decision= 直达记录页决定记录并高亮', async () => {
  const fetchImpl = async (url) => {
    if (String(url) === '/api/overview') {
      return { ok: true, status: 200, json: async () => ({ now: Date.now(), tasks: { blocked: [], doing: [], done: [] } }) };
    }
    if (String(url).startsWith('/api/decisions')) {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          items: [{ id: 'dec-42', level: 'big', status: 'active', project: '甲', what: '统一导航结构', why: '更清晰', t: Date.now() }],
        }),
      };
    }
    return { ok: true, status: 200, json: async () => ({ items: [] }) };
  };
  // 用真的 overview.js：那一行由它画、由它滚
  const h = createHarness({ files: ['app.js', 'monitor.js', 'member.js', 'overview.js', 'decisions.js'], fetchImpl });
  const { run, $, textOf } = h;

  // views 是 app.js 里的 const，从 ctx 上取不到，要用 run(...)。先更新一次：followLink 也是刷新过一次才跳
  run(`
    S.projects = [{ name: '甲', state: 'idle' }];
    S.inbox = [
      { id: 'in-98', status: 'open', project: '甲', title: '前面那一条' },
      { id: 'in-99', status: 'open', project: '甲', title: '确认方案', detail: ${JSON.stringify('很长的说明。'.repeat(40) + '最后一句')} },
      { id: 'in-100', status: 'open', project: '甲', title: '后面那一条' },
    ];
    page = 'project';
    views.overview.update();
  `);
  const waitRows = () => $('ovBody').querySelectorAll('[data-inbox-id]');
  const scrolledTo = () => waitRows().filter((el) => el.scrolled).map((el) => el.dataset.inboxId);

  await run("goTo({ inbox: 'in-99', flash: true })");
  assert.equal(run('page'), 'overview');
  assert.equal($('overviewView').hidden, false);
  assert.equal(run("inboxOpen.has('in-99')"), true, '直达的那条待处理应自动展开全文');
  // 总览的数据读回来才画得出这一行，画好以后再滚过去
  await new Promise((r) => setTimeout(r, 10));
  assert.deepEqual(waitRows().map((el) => el.dataset.inboxId), ['in-98', 'in-99', 'in-100']);
  assert.deepEqual(scrolledTo(), ['in-99'], '应滚动到目标那一行');
  const target = waitRows()[1];
  assert.match(textOf(target), /最后一句/, '目标那一条的全文已展开');
  assert.equal(target.classList.contains('notify-flash'), true, '应高亮闪烁目标行');

  // 已经在总览上，再从通知点另一条：马上滚过去
  await run("goTo({ inbox: 'in-100' })");
  assert.deepEqual(scrolledTo(), ['in-100']);

  await run("goTo({ decision: 'dec-42', flash: true })");
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(run('page'), 'decisions');
  assert.equal(run('recTab()'), 'decisions');
  assert.equal($('recordsView').hidden, false);
  assert.equal($('decisionsView').hidden, false);
  const row = $('decBody').querySelector('[data-id="dec-42"]');
  assert.ok(row, '应渲染出目标决定记录行');
  assert.equal(row.scrolled, true, '应滚动到目标决定记录行');
  assert.equal(row.classList.contains('notify-flash'), true, '应高亮闪烁目标行');
});

test('等你处理：回复框打字后重画，字和光标还在；连着发两次只发一个请求；选项按钮连点、点了甲又点乙只发一个请求，没发成再一起恢复', async () => {
  const tick = () => new Promise((r) => setTimeout(r, 10));
  const reply = (status, body) => ({ ok: status < 400, status, json: async () => body });
  // 发出去的请求先不回，由下面决定什么时候回、回什么
  const posts = [];
  const fetchImpl = async (url, opts = {}) => {
    if (opts.method === 'POST') {
      return new Promise((resolve) => {
        posts.push({ url: String(url), body: JSON.parse(opts.body), answer: (status, body) => resolve(reply(status, body)) });
      });
    }
    return reply(200, { now: Date.now(), tasks: { blocked: [], doing: [], done: [] } });
  };
  const h = createHarness({ files: ['app.js', 'monitor.js', 'member.js', 'overview.js'], fetchImpl });
  const { run, $, doc } = h;
  // 每 2 秒的刷新在这里只让总览跟着更新（整套刷新要后台的全部数据）
  run(`
    refresh = async () => { views.overview.update(); return true; };
    S.projects = [{ name: '甲', state: 'idle' }];
    S.inbox = [
      { id: 'in-1', status: 'open', project: '甲', title: '用哪个方案', canReply: true, options: ['方案 A'] },
      { id: 'in-2', status: 'open', project: '甲', title: '要不要换人', choices: [
        { label: '交给小时工', action: 'cover', engine: 'claude', kind: 'primary' },
        { label: '不换', action: 'none', kind: 'secondary' },
      ] },
      { id: 'in-3', status: 'open', project: '甲', title: '合并了导航改动', choices: [
        { label: '撤回', action: 'decision-revert', decisionId: 'dec-1' },
        { label: '知道了', action: 'none' },
      ] },
    ];
    views.overview.update();
  `);
  await tick();
  // 来了一条新的待处理：「等你处理」整块重画
  const redraw = (id) => run(`S.inbox.push({ id: '${id}', status: 'open', project: '甲', title: '新来的一条' }); views.overview.update();`);

  // 打了一半的字、光标的位置，重画后都还在
  const replyInput = () => $('ovBody').querySelectorAll('input[data-reply]').find((el) => el.dataset.reply === 'ov:in-1') || null;
  const typed = replyInput();
  typed.value = '先用 A，下周再看';
  typed.fire('input');
  typed.focus();
  typed.setSelectionRange(2, 4);
  redraw('in-4');
  const input = replyInput();
  assert.ok(input && input !== typed, '这一块应重画过');
  assert.equal(input.value, '先用 A，下周再看', '打了一半的字还在');
  assert.ok(doc.activeElement === input, '光标还在这个回复框里');
  assert.deepEqual([input.selectionStart, input.selectionEnd], [2, 4], '光标还在原来的位置');

  // 连按两次回车，再点一下「发送」：只发一个请求
  input.fire('keydown', { key: 'Enter' });
  input.fire('keydown', { key: 'Enter' });
  input.parentNode.querySelector('button').fire('click');
  assert.deepEqual(posts.map((p) => [p.url, p.body]), [['/api/inbox/in-1/answer', { answer: '先用 A，下周再看' }]]);
  posts[0].answer(200, { ok: true, delivery: 'idle', deliveryText: '已记下' });
  await tick();
  assert.equal(replyInput(), null, '发出去以后这一条收起');

  // 选项按钮：连点、点了甲又点乙，只发第一次点的；这一条的几个按钮一起禁用，别的条不受影响
  posts.length = 0;
  const choice = (label) => $('ovBody').querySelectorAll('button').find((b) => b.textContent === label);
  const [cover, none] = [choice('交给小时工'), choice('不换')];
  cover.fire('click');
  cover.fire('click');
  none.fire('click');
  assert.deepEqual(posts.map((p) => [p.url, p.body.index]), [['/api/inbox/in-2/choose', 0]]);
  assert.deepEqual([cover.disabled, none.disabled, choice('知道了').disabled], [true, true, false]);
  // 还没回就重画了：新画的按钮也禁用着，点了不发
  redraw('in-5');
  const redrawn = [choice('交给小时工'), choice('不换')];
  assert.ok(redrawn[0] !== cover && redrawn[1] !== none, '这一块应重画过');
  assert.deepEqual(redrawn.map((b) => b.disabled), [true, true]);
  redrawn[1].fire('click');
  assert.equal(posts.length, 1);
  // 没发成：一起恢复，可以再点；发成了就不恢复，等刷新把这一条收走
  posts[0].answer(500, { error: '没安排上，请稍后重试' });
  await tick();
  assert.deepEqual(redrawn.map((b) => b.disabled), [false, false]);
  redrawn[1].fire('click');
  assert.deepEqual(posts.map((p) => p.body.index), [0, 1]);
  posts[1].answer(200, { ok: true });
  await tick();
  assert.deepEqual(redrawn.map((b) => b.disabled), [true, true]);

  // 撤回类：确认框里点了确认才禁用、才发；点取消什么都不做
  posts.length = 0;
  const dlg = $('confirmDlg');
  const pair = () => [choice('撤回').disabled, choice('知道了').disabled];
  choice('撤回').fire('click');
  assert.equal(dlg.open, true);
  assert.deepEqual(pair(), [false, false]);
  dlg.close();
  await tick();
  assert.equal(posts.length, 0);
  assert.deepEqual(pair(), [false, false]);
  choice('撤回').fire('click');
  dlg.returnValue = 'yes';
  dlg.close();
  await tick();
  assert.deepEqual(posts.map((p) => [p.url, p.body.index]), [['/api/inbox/in-3/choose', 0]]);
  assert.deepEqual(pair(), [true, true]);
});

test('没发出去的回复：这一条还开着才算没保存；在项目页写了一半、到总览处理掉以后，藏着的旧回复框不拦自动重新载入', () => {
  const { run, $ } = createHarness();
  // 项目页「当前进展」里的回复框：切到别的页以后整页藏着、不再重画，旧框和里面的字一直留在页面上
  run(`
    S.inbox = [{ id: 'in-1', status: 'open', project: '甲', title: '用哪个方案', canReply: true }];
    $('view-now').append(inboxReplyBox(S.inbox[0], 'now'));
  `);
  const box = $('view-now').querySelector('input[data-reply]');
  box.value = '先用 A';
  box.fire('input');
  // 页面上由捕获阶段的 input 事件记下「用户打过字」，这里直接记
  run('typedFields').add(box);
  assert.equal(run('hasUnsavedInput()'), true, '这一条还开着：写了一半的字算没保存');
  run('S.inbox = []');
  assert.equal(box.value, '先用 A');
  assert.equal(run('hasUnsavedInput()'), false, '这一条处理掉了：旧框里的字不再拦着');
});

test('设置的「系统检查」分页：显示检查清单与对话容量、红点随 S.health 亮灭、未改偏好不拦自动重载、24 小时制时间选择', async () => {
  const cfg = {
    notify: { mac: true, jobs: true, claudeDone: false, quiet: { enabled: true, from: '22:00', to: '08:00' } },
    sidebar: { enabled: true },
    failover: { warnAt: 85, enabled: true, cooldownMin: 60, order: ['claude', 'codex', 'gemini'], writeOrder: ['gemini', 'codex', 'claude'] },
    pause: { threshold: 90 },
    projects: { ignore: [] },
    research: { webFetchDomains: ['github.com'] },
    watchdog: { mainSilentMin: 30, jobSilentMin: 30, permissionRemindMin: 10 },
  };
  const fetchImpl = async (url) => {
    const u = String(url);
    if (u === '/api/config') return { ok: true, status: 200, json: async () => ({ config: cfg, defaults: cfg }) };
    if (u === '/api/history/health') return { ok: true, status: 200, json: async () => ({ checks: [{ key: 'env', ok: true, title: '运行环境', detail: '正常' }] }) };
    if (u === '/api/history/contexts') return { ok: true, status: 200, json: async () => ({ items: [{ kind: 'session', project: '甲', used: 85, window: 100, t: Date.now() }] }) };
    return { ok: true, status: 200, json: async () => ({ items: [] }) };
  };
  const h = createHarness({ files: ['app.js', 'monitor.js', 'member.js', 'history.js', 'settings.js'], fetchImpl });
  const { run, $, textOf } = h;

  run("S.roles = [{ id: 'pm', name: '项目经理', engine: 'claude', mode: 'self', main: true }]; S.projects = [{ name: '甲', state: 'idle' }];");
  run("S.health = [{ id: 'model:backend', title: '后端大师的模型不能用', detail: '不在可用列表' }]; renderSide();");
  assert.equal($('settingsDot').hidden, false, 'S.health 有异常时左栏设置按钮亮红点');

  await run("openSettings('check')");
  // 等 checks 与 contexts 两个异步请求完成画完
  await new Promise((r) => setTimeout(r, 10));
  assert.equal($('settingsDlg').open, true);
  assert.equal($('settingsCheck').hidden, false);
  assert.equal($('settingsPrefs').hidden, true);
  assert.equal($('settingsCheckDot').hidden, false);

  const checkText = textOf($('settingsCheck'));
  assert.match(checkText, /检查清单/);
  assert.match(checkText, /复制检查结果/);
  assert.match(checkText, /后端大师的模型不能用/);
  assert.match(checkText, /运行环境/);
  assert.match(checkText, /对话容量/);
  assert.match(checkText, /85%/);

  // 重启自愈记下设置弹窗开着「系统检查」分页；偏好设置没改过时不拦自动重载
  assert.deepEqual(JSON.parse(run('JSON.stringify(views.settings.snapshot())')), { tab: 'check' });
  assert.equal(run('views.settings.dirty()'), false);
  assert.equal(run('hasUnsavedInput()'), false, '只开着设置看系统检查、没改偏好，不拦自动重载');

  // 免打扰时间为 24 小时制下拉框，不含 <input type="time">
  const prefs = $('settingsPrefs');
  const timeSelects = prefs.querySelectorAll('select.st-time-input');
  assert.equal(timeSelects.length, 4, '开始/结束的时分共 4 个 24 小时制下拉框');
  assert.equal(prefs.querySelectorAll('input[type="time"]').length, 0);

  // 改过一项偏好、还没保存：先不自动重载；改回原样就不算
  const jobsSwitch = prefs.querySelectorAll('input[data-field]').find((el) => el.dataset.field === 'notify.jobs');
  const flip = (on) => {
    jobsSwitch.checked = on;
    jobsSwitch.fire('change');
  };
  flip(false);
  assert.equal(run('views.settings.dirty()'), true);
  assert.equal(run('hasUnsavedInput()'), true, '偏好改过没保存，先不自动重载');
  flip(true);
  assert.equal(run('views.settings.dirty()'), false);
  assert.equal(run('hasUnsavedInput()'), false);

  run('S.health = []; renderSide(); views.settings.update();');
  assert.equal($('settingsDot').hidden, true);
  assert.equal($('settingsCheckDot').hidden, true);
});

test('总览页右栏按全部项目算、隐藏项目信息与对话容量、写「N 人工作中」；项目页只算当前项目', async () => {
  const h = createHarness({ files: ['app.js', 'monitor.js', 'member.js'] });
  const { run, $, textOf } = h;

  run(`
    S.roles = [
      { id: 'pm', name: '项目经理', engine: 'claude', mode: 'self', main: true },
      { id: 'backend', name: '后端大师', engine: 'codex', mode: 'write', model: 'gpt-6.3-astra' },
    ];
    S.projects = [
      { name: '甲', state: 'idle', dir: '/tmp/a' },
      { name: '乙', state: 'idle', dir: '/tmp/b' },
    ];
    S.jobs = [
      { id: 'cx-1', project: '乙', role: { id: 'backend' }, kind: 'codex', mode: 'write', status: 'running', title: '修接口', started: new Date().toISOString() },
      { id: 'cx-2', project: '甲', role: { id: 'backend' }, kind: 'codex', mode: 'write', status: 'done', title: '旧任务', started: new Date().toISOString(), ended: new Date().toISOString() },
    ];
    current = '甲';
    page = 'overview';
  `);

  assert.equal(run('hudAll()'), true);
  await run('(async () => { renderTeam(true); renderJobs(); await renderEnvCtx(); })()');
  assert.equal($('teamNote').textContent, '1 人工作中', '总览页算全部项目，乙项目在跑的后端大师算工作中');
  assert.match(textOf($('team')), /乙 · 修接口/);
  assert.equal($('scopeSeg').hidden, true, '全局页隐藏「本项目 / 全部」切换');
  assert.match(textOf($('jobList')), /修接口/);
  assert.match(textOf($('jobList')), /旧任务/);
  assert.equal($('envSec').hidden, true, '全局页隐藏项目信息');
  assert.equal($('ctxSec').hidden, true, '全局页隐藏对话容量');

  // 切到项目「甲」：右栏只算甲，后端大师空闲，项目信息与对话容量显示
  run("page = 'project'; scope = 'project';");
  assert.equal(run('hudAll()'), false);
  await run('(async () => { renderTeam(true); renderJobs(); await renderEnvCtx(); })()');
  assert.equal($('teamNote').textContent, '全部空闲');
  assert.equal($('scopeSeg').hidden, false);
  assert.doesNotMatch(textOf($('jobList')), /修接口/);
  assert.equal($('envSec').hidden, false);
  assert.equal($('ctxSec').hidden, false);
});

// ---------- 右栏成员：平时只露核心几位，空闲的收成一行 ----------
function teamHarness({ roles, local } = {}) {
  const h = createHarness({ files: ['app.js', 'monitor.js', 'member.js'], local });
  const list = roles || [
    { id: 'pm', name: '老张', engine: 'claude', mode: 'self', main: true },
    { id: 'backend', name: '写后台的', engine: 'codex', mode: 'write' },
    { id: 'writer', name: '文案高手', engine: 'gemini', mode: 'copy' },
    { id: 'frontend', name: '前端大师', engine: 'gemini', mode: 'write' },
    { id: 'reviewer', name: '审查官', engine: 'codex', mode: 'review' },
    { id: 'research', name: '调研员', engine: 'codex', mode: 'read' },
    { id: 'temp', name: '小时工', engine: 'claude', mode: 'self' },
  ];
  h.run(`
    S.roles = ${JSON.stringify(list)};
    S.projects = [{ name: '甲', state: 'idle', dir: '/tmp/a' }, { name: '乙', state: 'idle', dir: '/tmp/b' }];
    S.jobs = [];
    current = '甲';
    page = 'project';
    T = { project: '甲', type: 'code', tasks: [] };
    const job = (id, role, status, more = {}) => ({ id, project: '甲', role: { id: role }, kind: 'codex', mode: 'read', status, title: '查资料', started: new Date(Date.now() - 300000).toISOString(), ...more });
    let clock = 0;
    const realNow = Date.now;
    Date.now = () => realNow() + clock;
  `);
  const rows = () => h.$('team').querySelectorAll('.member');
  return Object.assign(h, {
    rows,
    row: (id) => rows().find((el) => el.dataset.role === id),
    shown: () => rows().filter((el) => !el.hidden).map((el) => el.dataset.role),
    idle: () => h.$('team').querySelectorAll('.team-idle').filter((el) => !el.hidden),
  });
}

test('右栏成员默认只露核心几位（按职位 id 认，改过名字也对），其余收成「还有 N 位空闲」，展开状态记得住', () => {
  const h = teamHarness();
  const { run, textOf, shown, idle, rows, localStore } = h;
  run('renderTeam()');
  assert.deepEqual(shown(), ['pm', 'backend', 'frontend', 'reviewer']);
  assert.equal(idle().length, 1);
  assert.match(textOf(idle()[0]), /还有 3 位空闲/);
  const btn = idle()[0].querySelector('button');
  assert.equal(btn.getAttribute('aria-expanded'), 'false');
  assert.equal(btn.title, '文案高手、调研员、小时工', '悬停看得到收起来的是谁');
  const faces = btn.querySelector('.ti-faces');
  assert.equal(faces.getAttribute('aria-hidden'), 'true');
  assert.equal(faces.querySelectorAll('.av').length, 3);

  // 点一下展开，顺序不变；刷新不换节点，焦点还在
  const nodes = rows();
  btn.focus();
  btn.fire('click');
  assert.deepEqual(shown(), ['pm', 'backend', 'writer', 'frontend', 'reviewer', 'research', 'temp']);
  assert.equal(btn.getAttribute('aria-expanded'), 'true');
  assert.match(textOf(btn), /收起空闲的 3 位/);
  assert.equal(localStore.getItem('zk.teamIdle'), '[""]');
  run('renderTeam(); renderTeam();');
  assert.ok(rows().every((el, i) => el === nodes[i]), '每 2 秒的刷新不重画成员');
  assert.strictEqual(idle()[0].querySelector('button'), btn);
  assert.strictEqual(h.doc.activeElement, btn);

  // 下次打开还是展开的；再点收起
  const again = teamHarness({ local: { 'zk.teamIdle': localStore.getItem('zk.teamIdle') } });
  again.run('renderTeam()');
  assert.equal(again.shown().length, 7);
  btn.fire('click');
  assert.deepEqual(shown(), ['pm', 'backend', 'frontend', 'reviewer']);
  assert.equal(localStore.getItem('zk.teamIdle'), '[]');
});

test('空闲的人一开工就露出来，做完一分钟后再收回；手上有活额度却停了、顶班、出错的也露着', () => {
  const h = teamHarness();
  const { run, textOf, shown, idle, row } = h;
  const core = ['pm', 'backend', 'frontend', 'reviewer'];
  const withOne = (id) => assert.ok(shown().includes(id), `${id} 应露在外面`);
  run('renderTeam()');
  const node = row('research');

  run("S.jobs = [job('cx-1', 'research', 'running')]; renderTeam();");
  assert.deepEqual(shown(), ['pm', 'backend', 'frontend', 'reviewer', 'research']);
  assert.strictEqual(row('research'), node, '露出来的是原来那个节点');
  assert.match(textOf(idle()[0]), /还有 2 位空闲/);

  // 刚做完：先留着，不闪；过了一分钟才收
  run("S.jobs = [job('cx-1', 'research', 'done', { ended: new Date(Date.now()).toISOString() })]; renderTeam();");
  withOne('research');
  run('clock += 30000; renderTeam();');
  withOne('research');
  run('clock += 40000; renderTeam();');
  assert.deepEqual(shown(), core);

  // 光是那一家额度停了、手上没活，不冒出来；手上有进行中的任务才露
  run("S.jobs = []; S.pauses = { codex: { paused: true, window: '5h', pct: 95 } }; renderTeam();");
  assert.deepEqual(shown(), core);
  run("T.tasks = [{ id: 't1', who: 'research', status: 'doing', title: '查资料' }]; renderTeam();");
  withOne('research');
  run("T.tasks = []; S.pauses = {}; clock += 61000; renderTeam();");
  assert.deepEqual(shown(), core);

  // 排队、顶班中
  run("S.jobs = [job('cx-2', 'research', 'queued', { queueReason: 'pause' })]; renderTeam();");
  withOne('research');
  run("S.jobs = []; S.covers = { writer: { engine: 'codex', until: Date.now() + 3600000 } }; renderTeam();");
  withOne('writer');
  run('S.covers = {}; clock += 61000; renderTeam();');
  assert.deepEqual(shown(), core);

  // 出错的露着并写明；重试过、放弃了、过了一天的不算
  const failed = (more = '') => run(`S.jobs = [job('cx-3', 'research', 'failed', { ended: new Date(Date.now() - 120000).toISOString()${more} })]; clock += 61000; renderTeam();`);
  failed();
  withOne('research');
  assert.match(textOf(row('research')), /空闲 · 上一件已失败/);
  for (const more of [", retriedBy: 'cx-4'", ", substitutedBy: 'cx-4'", ", outcome: 'discarded'", ', ended: new Date(Date.now() - 2 * 86400000).toISOString()']) {
    failed(more);
    assert.deepEqual(shown(), core, more);
  }
  // 要人处理的：待处理还开着就一直露着，处理完了才收
  run("S.jobs = [job('cx-5', 'research', 'failed', { needsHuman: true, ended: new Date(Date.now() - 2 * 86400000).toISOString() })]; S.inbox = [{ id: 'i5', jobId: 'cx-5', status: 'open', title: '需要人工干预' }]; clock += 61000; renderTeam();");
  withOne('research');
  assert.match(textOf(row('research')), /上一件需要人工干预/);
  run('S.inbox = []; clock += 61000; renderTeam();');
  assert.deepEqual(shown(), core);

  // 换到别的项目：不沿用上一个项目的，马上按新的算
  run("S.jobs = [job('cx-6', 'research', 'running')]; renderTeam(); current = '乙'; T = { project: '乙', tasks: [] }; renderTeam();");
  assert.deepEqual(shown(), core);
});

test('做完的人正被鼠标指着、弹窗开着时先不收，挪开以后再收', () => {
  const h = teamHarness();
  const { run, $, shown, row } = h;
  run("S.jobs = [job('cx-1', 'research', 'running')]; renderTeam(); S.jobs = []; clock += 61000;");
  let hover = true;
  $('team').matches = (sel) => sel === ':hover' && hover;
  run('renderTeam()');
  assert.ok(shown().includes('research'));
  hover = false;
  row('research').classList.add('on');
  run('renderTeam()');
  assert.ok(shown().includes('research'), '弹窗开着');
  row('research').classList.remove('on');
  run('renderTeam()');
  assert.ok(!shown().includes('research'));
});

test('整理过分组的保持分组和顺序，只把每组里空闲的收起；自己折叠的整组照旧；整理时全部显示', () => {
  const roles = [
    { id: 'writer', name: '文案高手', engine: 'gemini', mode: 'copy', group: '写东西' },
    { id: 'frontend', name: '前端大师', engine: 'gemini', mode: 'write', group: '写东西' },
    { id: 'research', name: '调研员', engine: 'codex', mode: 'read', group: '查东西' },
    { id: 'checker', name: '核查员', engine: 'codex', mode: 'read', group: '查东西' },
    { id: 'pm', name: '项目经理', engine: 'claude', mode: 'self', main: true },
  ];
  const h = teamHarness({ roles });
  const { run, $, textOf, shown, idle, rows, localStore } = h;
  const heads = () => $('team').querySelectorAll('.team-group');
  run('renderTeam()');
  assert.deepEqual(heads().map((el) => textOf(el.querySelector('.tg-name'))), ['写东西', '查东西', '未分组']);
  assert.deepEqual(shown(), ['frontend', 'pm']);
  assert.deepEqual(idle().map(textOf).map((s) => s.match(/还有 \d 位空闲/)[0]), ['还有 1 位空闲', '还有 2 位空闲']);

  // 只展开「查东西」这一组
  idle()[1].querySelector('button').fire('click');
  assert.deepEqual(shown(), ['frontend', 'research', 'checker', 'pm']);
  assert.equal(localStore.getItem('zk.teamIdle'), '["查东西"]');

  // 自己折叠的整组：人和「还有 N 位空闲」都不出现
  heads()[0].fire('click');
  assert.deepEqual(shown(), ['research', 'checker', 'pm']);
  assert.equal(idle().length, 1);

  // 整理：全部显示，没有「还有 N 位空闲」；完成后恢复
  $('teamEditBtn').fire('click');
  assert.deepEqual(rows().filter((el) => !el.hidden).map((el) => el.dataset.role), roles.map((r) => r.id));
  assert.equal(idle().length, 0);
  $('teamEditBtn').fire('click');
  assert.deepEqual(shown(), ['research', 'checker', 'pm']);
});

test('右栏「还有 N 位空闲」的样式：一行不折行、键盘焦点看得见，动画只在没开「减少动态效果」时有', () => {
  const css = fs.readFileSync(path.join(PUBLIC, 'style.css'), 'utf8');
  assert.match(css, /\.ti-text \{[^}]*white-space: nowrap/);
  assert.match(css, /\.ti-btn:focus-visible \{[^}]*outline/);
  assert.match(css, /@media \(prefers-reduced-motion: no-preference\) \{\s*\.member\.member-in \{ animation/);
});

function flowHarness(options = {}) {
  const h = createHarness({ files: ['app.js', 'monitor.js', 'member.js', 'now.js', 'flow.js'], ...options });
  h.run(`
    S.roles = [
      { id: 'pm', name: '项目经理', engine: 'claude', mode: 'self', main: true },
      { id: 'backend', name: '后端大师', engine: 'codex', mode: 'write', model: 'gpt-6.3-astra' },
      { id: 'frontend', name: '前端大师', engine: 'codex', mode: 'write' },
    ];
    S.projects = [{ name: '甲', state: 'idle', dir: '/tmp/a' }];
    current = '甲';
    page = 'project';
    MON.project = '甲';
    MON.fetched = Date.now();
    MON.events = [];
    T = { project: '甲', type: 'code', tasks: [] };
    const task = (n, status = 'todo', after = [], who = 'backend', title = '任务' + n) =>
      ({ id: 't' + n, status, after: after.map((id) => 't' + id), who, title, updated: '2026-12-20T12:00:00Z' });
  `);
  return h;
}

test('任务图只按未完成的前置分步，忽略已删除的依赖，成环也能排完', () => {
  const { run } = flowHarness();
  run(`T.tasks = [task(1, 'done'), task(2, 'doing', [1]), task(3, 'review', [2]), task(4, 'blocked'),
    task(5, 'todo', [1, 99]), task(6, 'todo', [2]), task(7, 'todo', [5]), task(8, 'todo', [6, 7]),
    task(9, 'todo', [8]), task(10, 'todo', [11]), task(11, 'todo', [10]), task(12, 'todo', [], 'user')];
    const levels = taskLevels(T.tasks);`);
  assert.equal(run('levels.has("t1")'), false);
  assert.equal(run('T.tasks.slice(1,9).map(t => levels.get(t.id)).join()'), '0,0,0,1,2,2,3,4');
  assert.ok(run('["t10","t11"].every(id => Number.isFinite(levels.get(id)))'));
  assert.equal(run('taskOrder(T.tasks).slice(0,5).map(t => t.id).join()'), 't4,t3,t2,t12,t5');
});

test('当前进展的进度线从左往右走：做完的在左、正在做的接着、没轮到的在右，长标签不出边', async () => {
  const { run, $, textOf } = flowHarness();
  run(`T.tasks = [task(1, 'done'), task(2, 'done'), task(3, 'todo', [4]), task(4, 'doing', [2]), task(5, 'doing', [2], 'frontend')];
    views.now.show()`);
  await new Promise((r) => setImmediate(r));
  const rail = $('nowBody').querySelector('.rail');
  assert.deepEqual(rail.querySelectorAll('.stop').map(textOf), ['t1', 't2', 't4', 't5', 't3']);
  assert.equal(rail.querySelector('.fill').style.width, '25%');
  for (const cap of rail.querySelectorAll('.cap')) {
    const half = Math.min(40, textOf(cap).length * 0.9);
    const left = parseFloat(cap.style.left);
    assert.ok(left - half >= 0 && left + half <= 100, textOf(cap));
  }
});

test('119 件已完成只占一张窄卡，三个窗口的首屏都从正在做、可以开始排起，工具条只列非零状态', async () => {
  for (const width of [872, 712, 470]) {
    const { run, $, textOf } = flowHarness();
    $('flowCanvas').getBoundingClientRect = () => ({ width, height: 600, left: 0, top: 0, right: width, bottom: 600 });
    await run(`T.tasks = Array.from({length:119}, (_,i) => task(i+1, 'done', i ? [i] : []));
      T.tasks.push(task(120,'doing',[119],'pm'), task(121), task(122,'todo',[120]),
        task(123,'todo',[122]), task(124,'todo',[123]), task(125,'todo',[121]));
      views.flow.show(); views.flow.update()`);
    assert.equal($('flowNodes').children.length, 6);
    assert.equal($('flowLanes').children.length, 0);
    assert.equal($('flowEdges').querySelectorAll('.hit').length, 4);
    const world = $('flowWorld');
    assert.deepEqual(world.querySelectorAll('.cn').map(textOf), ['正在做', '可以开始', '接着做', '再往后']);
    assert.deepEqual(world.querySelectorAll('.col-count').map(textOf), ['1', '1', '2', '1', '1']);
    assert.equal(world.querySelectorAll('.done-preview').length, 3);
    assert.match(textOf(world.querySelector('.done-heading')), /已完成 119/);
    assert.deepEqual($('flowBar').querySelector('.legend').children.map(textOf), ['待开始 5', '进行中 1', '已完成 119']);
    const scale = Number(world.style.transform.match(/scale\((.+)\)/)[1]);
    assert.ok(scale >= 0.85);
    assert.match(world.style.transform, /translate\(12px, 12px\)/);
    const second = world.querySelectorAll('.col-head')[1];
    assert.ok(12 + (parseFloat(second.style.left) + parseFloat($('flowCanvas').style['--node-w'])) * scale <= width);
    $('flowCanvas').fire('wheel', { deltaX: 180, deltaY: 80 });
    const moved = world.style.transform;
    await run('T.tasks[119].title = "新标题"; views.flow.update()');
    assert.equal(world.style.transform, moved);
  }
});

test('按人只画有活的泳道，切换分组能记住，冻结入口在列菜单里', async () => {
  const { run, $, textOf, localStore } = flowHarness();
  const open = `T.tasks = [task(1,'doing',[],'pm'), task(2), task(3), task(4,'done',[],'frontend')];
    views.flow.show(); views.flow.update()`;
  await run(open);
  const groupBtn = (value) => $('flowBar').querySelector(`[data-group="${value}"]`);
  assert.equal(groupBtn('progress').getAttribute('aria-pressed'), 'true');
  groupBtn('person').fire('click');
  assert.equal(localStore.getItem('zk.flowGroup'), 'person');
  assert.equal($('flowLanes').children.length, 2);
  const again = flowHarness({ local: { 'zk.flowGroup': localStore.getItem('zk.flowGroup') } });
  await again.run(open);
  assert.equal(again.$('flowLanes').children.length, 2);
  groupBtn('progress').fire('click');
  assert.equal($('flowLanes').children.length, 0);
  assert.equal(localStore.getItem('zk.flowGroup'), 'progress');
  const menu = $('flowWorld').querySelector('.col-menu');
  const more = $('flowWorld').querySelector('.col-more');
  assert.ok(menu.hidden);
  more.fire('click');
  assert.equal(menu.hidden, false);
  assert.equal(textOf(menu.querySelector('button')), '冻结此列');
  $('flowCanvas').fire('keydown', { key: 'Escape' });
  assert.ok(menu.hidden);
});

test('省掉可间接到达的线，悬停或聚焦突出整条链，选中端点恢复可断开的直连', async () => {
  const { run, $ } = flowHarness();
  await run(`T.tasks = [task(1,'doing'), task(2,'todo',[1]), task(3,'todo',[1,2]), task(4,'todo',[3]), task(5)];
    views.flow.show(); views.flow.update()`);
  const edges = $('flowEdges');
  const hits = () => edges.querySelectorAll('.hit').map((p) => p.dataset.from + '>' + p.dataset.to);
  const node = (n) => $('flowNodes').querySelector(`[data-id="t${n}"]`);
  assert.deepEqual(hits(), ['t1>t2','t2>t3','t3>t4']);
  node(2).fire('pointerenter');
  assert.equal(edges.querySelectorAll('.hot').length, 3);
  assert.ok(node(5).classList.contains('dim'));
  assert.ok(node(4).classList.contains('related'));
  node(2).fire('pointerleave');
  assert.equal(edges.querySelectorAll('.hot').length, 0);
  node(3).fire('focus');
  assert.equal(edges.querySelectorAll('.hot').length, 3);
  node(3).fire('keydown', { key: 'Enter' });
  assert.ok(hits().includes('t1>t3'));
  assert.match(edges.querySelectorAll('.hit').find((p) => p.dataset.from === 't1' && p.dataset.to === 't3').getAttribute('d'), / V/);
  $('flowCanvas').fire('keydown', { key: 'Escape' });
  assert.ok(!hits().includes('t1>t3'));
  await run("T.tasks = [task(1,'todo',[2]), task(2,'todo',[1]), task(3,'todo',[1,2])]; views.flow.update()");
  assert.ok(hits().includes('t1>t3') || hits().includes('t2>t3'));
});

test('任务图和当前进展顺序一致，等待显示标题或件数，提示包含全部标题', async () => {
  const { run, $, textOf } = flowHarness();
  await run(`T.tasks = [task(1,'done'), task(2,'todo',[1,4,99]), task(3,'todo',[2,4]), task(4,'doing',[1],'pm','体验 2：第一批'), task(5)];
    views.flow.show(); views.flow.update()`);
  const nodes = $('flowNodes');
  assert.deepEqual(nodes.children.map((n) => n.dataset.id), ['t4','t5','t2','t3']);
  assert.doesNotMatch(textOf(nodes.children[0]), /进行中/);
  assert.match(textOf(nodes.children[0]), /项目经理/);
  assert.equal(textOf(nodes.children[2].querySelector('.wait')), '等「体验 2：第一批」');
  const wait = nodes.children[3].querySelector('.wait');
  assert.equal(textOf(wait), '等 2 件');
  assert.match(wait.getAttribute('title'), /任务2[\s\S]*体验 2：第一批/);
  run('views.now.show()');
  await new Promise((r) => setImmediate(r));
  const now = $('nowBody');
  assert.deepEqual(now.querySelectorAll('.stop').map(textOf), ['t1','t4','t5','t2','t3']);
  assert.deepEqual(now.querySelectorAll('.next small').map(textOf), ['可以开始','等「体验 2：第一批」','等 2 件']);
});

test('全部做完仍可智能加任务，历史按完成日分组，点一行或从通知直达打开详情', async () => {
  const { run, $, textOf } = flowHarness();
  await run(`T.tasks = Array.from({length:20}, (_,i) => task(i+1, 'done'));
    T.tasks[0].statusSince = '2026-12-17T12:00:00Z';
    T.tasks[0].updated = '2026-12-21T12:00:00Z';
    views.flow.show(); views.flow.update()`);
  assert.equal($('flowNodes').children.length, 0);
  assert.ok(parseFloat($('flowEmpty').style.left) > 0);
  assert.match(textOf($('flowEmpty')), /都做完了 智能加任务/);
  $('flowEmpty').querySelector('button').fire('click');
  assert.ok($('planDlg').open);
  $('planDlg').close();
  await run("T.tasks.push(task(21,'done')); views.flow.update()");
  assert.equal($('flowNodes').children.length, 0);
  const history = $('flowWorld').querySelector('.flow-done');
  assert.equal(history.querySelectorAll('.done-preview').length, 3);
  history.fire('click');
  const panel = $('flowPanel');
  assert.equal(panel.hidden, false);
  assert.equal(panel.querySelectorAll('.done-row').length, 21);
  assert.equal(panel.querySelectorAll('h4').length, 2);
  assert.match(textOf(panel.querySelector('.done-row')), /任务21.*后端大师/);
  panel.scrollTop = 120;
  await run("MON.events.push({ t: Date.now(), event: 'stop' }); views.flow.update()");
  assert.equal(panel.scrollTop, 120);
  history.fire('click');
  assert.equal(panel.hidden, true);
  history.fire('click');
  assert.equal(panel.hidden, false);
  panel.querySelector('.done-row').fire('click');
  assert.equal(panel.dataset.id, 't21');
  run("views.flow.focus('t1')");
  assert.equal(panel.dataset.id, 't1');
  assert.equal(panel.hidden, false);
  assert.equal($('flowNodes').children.length, 0);
});

test('按人拖动改派、拉线、断线撤销、按列冻结和编辑沿用任务接口', async () => {
  const posts = [];
  const { run, $, doc, textOf, ctx } = flowHarness({ local: { 'zk.flowGroup': 'person' } });
  const tasks = run("[task(1,'doing',[],'pm'), task(2), task(3,'done',[1]), task(4,'todo',[3])]");
  const flush = () => new Promise((r) => setImmediate(r));
  const canvas = $('flowCanvas');
  canvas.setPointerCapture = () => {};
  const node = (id) => $('flowNodes').querySelector(`[data-id="${id}"]`);
  const pointer = { clientX: 200, clientY: 90, button: 0, pointerId: 1 };
  const respond = async (url, { body }) => {
    const action = url.split('/').at(-1);
    const patch = body && JSON.parse(body);
    if (patch) {
      posts.push([action, patch]);
      if (action === 'freeze') tasks.filter((t) => patch.ids.includes(t.id)).forEach((t) => t.frozen = patch.frozen);
      else Object.assign(tasks.find((t) => t.id === action), patch);
    }
    return { ok: true, json: async () => ({ tasks, ids: patch?.ids }) };
  };
  ctx.fetch = respond;
  ctx.requestAnimationFrame = () => 1;
  ctx.fixtureTasks = tasks;
  await run('T.tasks = fixtureTasks; views.flow.show(); views.flow.update()');
  const second = $('flowLanes').children[1];
  const drop = { ...pointer, clientY: 12 + parseFloat(second.style.top) + 30 };
  node('t1').fire('pointerdown', pointer);
  canvas.fire('pointermove', drop);
  assert.ok(second.classList.contains('drop'));
  canvas.fire('pointerup', drop);
  await flush();
  assert.deepEqual(posts.at(-1), ['t1', { who: 'backend' }]);
  // 已完成的 t3 把 t1、t4 串起来；虽然不画这两条边，反向拉线仍然会成环。
  doc.elementFromPoint = () => node('t1');
  node('t4').querySelector('.port.out').fire('pointerdown', pointer);
  assert.equal(canvas.querySelector('.link-tip').textContent, '会互相等待');
  canvas.fire('pointerup', pointer);
  assert.equal(posts.length, 1);
  doc.elementFromPoint = () => node('t2');
  node('t1').querySelector('.port.out').fire('pointerdown', pointer);
  canvas.fire('pointerup', pointer);
  await flush();
  assert.deepEqual(posts.at(-1), ['t2', { after: ['t1'] }]);
  const hit = $('flowEdges').querySelector('path.hit');
  canvas.fire('pointerdown', { ...pointer, target: hit });
  canvas.fire('pointerup', pointer);
  $('flowWorld').querySelector('.edge-cut').fire('click');
  await flush();
  assert.deepEqual(posts.at(-1), ['t2', { after: [] }]);
  $('toasts').querySelector('.toast-act').fire('click');
  await flush();
  assert.deepEqual(posts.at(-1), ['t2', { after: ['t1'] }]);
  const head = $('flowWorld').querySelectorAll('.col-head')[1];
  head.querySelector('.col-more').fire('click');
  head.querySelector('.col-btn').fire('click');
  await flush();
  assert.deepEqual(posts.at(-1), ['freeze', { ids: ['t4'], frozen: true }]);
  assert.ok(node('t4').classList.contains('frozen'));
  assert.ok($('flowWorld').querySelector('.col-more.cold'));
  node('t2').fire('keydown', { key: 'Enter' });
  $('flowPanel').querySelector('input').value = '新名称';
  $('flowPanel').querySelector('.panel-acts .primary').fire('click');
  await flush();
  assert.equal(posts.at(-1)[1].title, '新名称');
  assert.match(textOf(node('t2')), /新名称/);
});

test('任务变更只过渡移动和新增的卡片，缩放取消过渡，减少动态效果时不启动', async () => {
  const { run, $, ctx } = flowHarness();
  const motions = [];
  ctx.Node.prototype.animate = function (frames, options) {
    const motion = { id: this.dataset.id, frames, options, cancel() { this.cancelled = true; } };
    motions.push(motion);
    return motion;
  };
  ctx.matchMedia = () => ({ matches: false });
  await run("T.tasks = [task(1, 'doing'),task(2),task(3,'todo',[2])]; views.flow.show(); views.flow.update()");
  await run("T.tasks[1].after = ['t1']; T.tasks.push(task(4)); views.flow.update()");
  assert.deepEqual(motions.map((m) => m.id), ['t4','t2','t3']);
  assert.equal(motions[0].frames[0].opacity, 0);
  assert.match(motions[1].frames[0].transform, /translate/);
  assert.equal(motions[1].options.duration, 220);
  ctx.matchMedia = () => ({ matches: true });
  await run("T.tasks.push(task(5)); views.flow.update()");
  assert.equal(motions.length, 3);
  $('flowCanvas').fire('wheel', { ctrlKey: true, deltaY: 24, clientX: 200, clientY: 180 });
  assert.ok(motions.every((m) => m.cancelled));
});

test('当前进展 M3 去掉交接记录的 Markdown 和「。；还剩」，保留等你处理', async () => {
  const { run, $, textOf } = flowHarness();
  run("T.tasks = Array.from({length:21}, (_,i) => task(i+1, 'done'));");
  // 当前进展 M3：交接记录去掉 Markdown 和「。；还剩」，且展示「等你处理」共用部件
  run(`
    MON.context = [{ t: Date.now(), role: { id: 'backend' }, engine: 'codex', task: '## 实现 **接口**', status: 'done', summary: '改好了 \`a.js\`。', open: '1. **补测试**' }];
    S.inbox = [{ id: 'in-1', status: 'open', project: '甲', title: '选方案', detail: '说明', canReply: true, options: ['方案 A'] }];
  `);
  run('views.now.show();');
  await new Promise((r) => setTimeout(r, 10));
  const nowText = textOf($('nowBody'));
  assert.match(nowText, /交接记录/);
  assert.match(nowText, /等你处理/);
  assert.match(nowText, /改好了 a\.js；还剩：1\. 补测试/);
  assert.doesNotMatch(nowText, /\*\*|`|##|。；还剩|共享上下文|待你处理/);
  assert.ok($('nowBody').querySelector('input[data-reply]'), '项目页等你处理应能直接回复');
});

const nowBlocks = ($) => $('nowBody').querySelectorAll('[data-block]').map((el) => el.dataset.block);
async function paintNow(run) {
  run('views.now.reset(); views.now.show();');
  await new Promise((r) => setTimeout(r, 10));
}

test('当前进展：有内容的块才出现，空了就不显示，不写「暂无」；块的先后固定', async () => {
  const { run, $, textOf } = flowHarness();
  const text = () => textOf($('nowBody'));
  const EMPTY = /暂无|没有等你处理的事|任务图还是空的|换人接着做时从这里接上/;

  // 开着对话、什么都还没有：只有项目经理那张卡
  await paintNow(run);
  assert.deepEqual(nowBlocks($), ['main']);
  assert.doesNotMatch(text(), EMPTY);
  assert.doesNotMatch(text(), /外派任务|交接记录|等你处理|接下来|动态/);
  assert.match(text(), /项目经理现在空闲/);

  // 有任务：进度线和「接下来」出来，没有事等你处理就不写那个标题；两块时用占满剩下几列的排法
  run("T.tasks = [task(1, 'doing', [], 'pm'), task(2)]");
  await paintNow(run);
  assert.deepEqual(nowBlocks($), ['route', 'main', 'wait']);
  assert.ok($('nowBody').querySelector('.now-cols').classList.contains('pair'));
  assert.match(text(), /t1 项目经理在做/);
  assert.match(text(), /接下来/);
  assert.doesNotMatch(text(), /等你处理/);

  // 外派、待处理、动态、交接记录都有了
  run(`
    S.jobs = [{ id: 'cx-1', project: '甲', role: { id: 'backend' }, kind: 'codex', mode: 'write', status: 'done', title: '写接口', started: new Date().toISOString(), ended: new Date().toISOString() }];
    S.inbox = [{ id: 'in-1', status: 'open', project: '甲', title: '选方案' }];
    MON.events = [{ t: Date.now(), event: 'adopt', role: { id: 'backend' } }];
    MON.context = [{ t: Date.now(), role: { id: 'backend' }, engine: 'codex', task: '写接口', status: 'done', summary: '写好了' }];
  `);
  await paintNow(run);
  assert.deepEqual(nowBlocks($), ['route', 'main', 'dispatch', 'wait', 'feed']);
  assert.equal($('nowBody').querySelector('.now-cols').classList.contains('pair'), false);
  assert.match(text(), /等项目经理验收/);
  assert.match(text(), /项目经理问你/);
  assert.match(text(), /交接记录/);
  assert.match(text(), /动态/);

  // 又都空了：直接不显示
  run('T.tasks = []; S.jobs = []; S.inbox = []; MON.events = []; MON.context = [];');
  await paintNow(run);
  assert.deepEqual(nowBlocks($), ['main']);
  assert.doesNotMatch(text(), EMPTY);
});

test('当前进展：块多了少了时原来的块滑过去、新来的淡入；减少动态效果、换项目时直接摆好，也不带上一个项目的交接记录', async () => {
  const { run, $, ctx, textOf } = flowHarness();
  const motions = [];
  ctx.Node.prototype.animate = function (frames) {
    motions.push([this.dataset.block, Object.keys(frames[0])[0]]);
  };
  ctx.Node.prototype.getBoundingClientRect = function () {
    return { left: 0, top: Math.max(0, this.parentNode?.children.indexOf(this) ?? 0) * 100, width: 100, height: 100 };
  };
  ctx.matchMedia = () => ({ matches: false });
  run("MON.events = [{ t: Date.now(), event: 'adopt', role: { id: 'backend' } }]; MON.context = [{ t: Date.now(), role: { id: 'backend' }, engine: 'codex', task: '甲的活', status: 'done', summary: '好了' }];");
  await paintNow(run);
  assert.deepEqual(nowBlocks($), ['main', 'feed']);
  assert.deepEqual(motions, [], '第一次画直接摆好');

  run("T.tasks = [task(1, 'doing', [], 'pm')]");
  await paintNow(run);
  assert.deepEqual(motions, [['route', 'opacity'], ['feed', 'transform']], '项目经理那块没动，不加动画');

  motions.length = 0;
  ctx.matchMedia = () => ({ matches: true });
  run('T.tasks = []');
  await paintNow(run);
  assert.deepEqual(motions, []);

  ctx.matchMedia = () => ({ matches: false });
  ctx.fetch = async () => {
    throw new Error('断网');
  };
  run("S.projects.push({ name: '乙', state: 'idle', dir: '/tmp/b' }); current = '乙'; T = { project: '乙', type: 'code', tasks: [] };");
  await paintNow(run);
  assert.deepEqual(motions, []);
  assert.deepEqual(nowBlocks($), ['main']);
  assert.doesNotMatch(textOf($('nowBody')), /甲的活/);
});

test('当前进展的列在三种宽度下都有位置：缺一块时另一块占满剩下的列，窄到一列时不会多出一列', () => {
  const css = fs.readFileSync(path.join(PUBLIC, 'monitor.css'), 'utf8');
  const media = (px) => css.slice(css.indexOf(`@media (max-width: ${px}px)`)).split('\n}')[0];
  assert.match(css, /\.now-cols\.pair > section:last-child \{ grid-column: 2 \/ -1; \}/);
  assert.match(media(1100), /\.now-cols > section:nth-child\(3\) \{ grid-column: 1 \/ -1; \}/);
  assert.match(media(760), /\.now-cols\.pair > section:last-child \{ grid-column: 1; \}/);
});

// ---------- 验收单、交接卡、高危命令 ----------
const minsAgo = (n) => new Date(Date.now() - n * 60000).toISOString();
const doneJob = (extra = {}) => ({
  id: 'cx-1', project: '甲', role: { id: 'backend' }, kind: 'codex', mode: 'write', status: 'done', taskId: 't1',
  title: '改导航', task: '改导航', model: 'gpt-6.3-astra', started: minsAgo(30), ended: minsAgo(12), changes: ['a.js', 'b.css'], ...extra,
});
// 新的在后面；同一条命令先没过、后来过了
const CHECKS = [
  { kind: 'run', cmd: 'node --test', code: 1, ms: 900, at: Date.now() - 10 * 60000 },
  { kind: 'seen', note: '深色下看过，没有错位', at: Date.now() - 8 * 60000 },
  { kind: 'run', cmd: 'node --check a.js', code: 0, ms: 300, at: Date.now() - 6 * 60000 },
  { kind: 'run', cmd: 'node --test', code: 0, ms: 64000, at: Date.now() - 2 * 60000 },
];
const TAIL = '\u001b[32m# pass 12\u001b[0m\n<img src=x onerror=alert(1)>';
const settle = () => new Promise((r) => setTimeout(r, 10));
// 外派详情接口带输出末尾；asked 记下问过哪些地址
function jobApi(job, asked = []) {
  return async (url) => {
    asked.push(String(url));
    const body = String(url).includes('/log?') ? { text: '', next: 0 }
      : String(url).startsWith('/api/jobs/') ? { job: { ...job, checks: job.checks?.map((c) => (c.kind === 'run' ? { ...c, tail: TAIL } : c)) }, result: '改好了', hasDiff: false, maxFollowRound: 0 }
        : { items: [], events: [], context: [], tasks: [] };
    return { ok: true, status: 200, json: async () => body };
  };
}

test('没有新字段时：当前进展、进程、任务图、外派详情都和以前一样，不多出空块', async () => {
  const job = doneJob({ sessionId: 's' });
  const { run, $, textOf } = flowHarness({ fetchImpl: jobApi(job) });
  run(`globalThis.mdView = (t) => h('div', { text: t || '' }); T.tasks = [task(1, 'review')]; S.jobs = [${JSON.stringify(job)}, ${JSON.stringify(doneJob({ id: 'cc-2', kind: 'claude', coveringFor: 'codex', status: 'running', ended: null, taskId: 't2' }))}];`);
  await paintNow(run);
  const now = $('nowBody');
  assert.equal(now.querySelector('.box2.mini').tagName, 'BUTTON', '整张卡照旧是一个按钮');
  assert.match(textOf(now.querySelector('.hand')), /后端大师的任务由小时工接替/);
  run("openProcess('t1')");
  await run("openJob('cx-1')");
  run('views.flow.show()');
  await run('views.flow.update()');
  for (const id of ['nowBody', 'monPanel', 'jobDetail', 'flowNodes']) {
    assert.equal($(id).querySelectorAll('.checks, .handoff, .ck-brief').length, 0, id);
    assert.doesNotMatch(textOf($(id)), /还没验|验收单|没验就合了/, id);
  }
});

test('验收单：待验收的卡片列出每条检查，新的在上，点开才去读输出，文字原样显示；重画后展开和焦点都在', async () => {
  const job = doneJob({ checks: CHECKS });
  const asked = [];
  const { run, $, doc, textOf } = flowHarness({ fetchImpl: jobApi(job, asked) });
  run(`T.tasks = [task(1, 'review')]; S.jobs = [${JSON.stringify(job)}];`);
  await paintNow(run);
  const now = $('nowBody');
  const rows = () => now.querySelectorAll('.ck');
  const says = (row) => [textOf(row.querySelector('b')), textOf(row.querySelector('.ck-what')), textOf(row.querySelector('time'))];
  assert.deepEqual(rows().map(says), [
    ['通过', 'node --test', '2 分钟前'],
    ['通过', 'node --check a.js', '6 分钟前'],
    ['人工看过', '深色下看过，没有错位', '8 分钟前'],
  ]);
  now.querySelector('.ck-rest').querySelector('button').fire('click');
  assert.deepEqual(says(rows()[3]), ['没过', 'node --test', '10 分钟前']);
  assert.ok(rows()[3].classList.contains('old'), '同一条命令后来又跑过：前面那次变淡');
  assert.ok(!asked.some((u) => u.startsWith('/api/jobs/')), '没点开不读输出');

  const btn = () => rows()[0].querySelector('button');
  assert.equal(btn().getAttribute('aria-expanded'), 'false');
  btn().focus();
  btn().fire('click');
  assert.equal(btn().getAttribute('aria-expanded'), 'true');
  assert.match(textOf(rows()[0]), /读取中/);
  await settle();
  const out = () => rows()[0].querySelector('.ck-out');
  assert.equal(out().textContent, '# pass 12\n<img src=x onerror=alert(1)>', '去掉颜色控制符，标签当文字显示');
  assert.equal(out().querySelectorAll('img').length, 0);
  assert.match(textOf(rows()[0]), /用时 1 分 4 秒/);

  const before = btn();
  out().scrollTop = 40;
  await run("S.jobs[0].mustFix = 0; views.now.update()");
  assert.notEqual(btn(), before, '应重画过');
  assert.equal(btn().getAttribute('aria-expanded'), 'true');
  assert.equal(doc.activeElement, btn(), '键盘焦点还在这一条上');
  assert.equal(out().scrollTop, 40);
  assert.equal(asked.filter((u) => u === '/api/jobs/cx-1').length, 1, '读过一次就记着');
  // 上半张照旧点开看经过；进程里也有同一张验收单
  now.querySelector('.card-open').fire('click');
  assert.equal($('monPanel').hidden, false);
  assert.equal($('monPanel').querySelectorAll('.ck').length, 4);
  const inPanel = $('monPanel').querySelector('.ck').querySelector('button');
  inPanel.focus();
  run('renderMonPanel()');
  assert.notEqual(doc.activeElement, inPanel);
  assert.ok($('monPanel').contains(doc.activeElement), '面板跟着刷新时，焦点留在面板里');
});

test('验收单：没有检查写「还没验」，没改动、已处理的不写；没验就合了写明原因；读不到输出时说清楚', async () => {
  const { run, $, textOf, ctx } = flowHarness({ fetchImpl: jobApi(doneJob()) });
  const card = async (job) => {
    run(`T.tasks = []; S.jobs = [${JSON.stringify(job)}];`);
    await paintNow(run);
    return $('nowBody').querySelector('.box2.mini');
  };
  assert.match(textOf(await card(doneJob({ checks: [] }))), /等项目经理验收.*还没验/);
  for (const extra of [{ changes: [] }, { outcome: 'discarded' }, { outcome: 'adopted' }, { mode: 'review' }, { status: 'failed' }])
    assert.doesNotMatch(textOf(await card(doneJob({ checks: [], ...extra }))), /还没验/, JSON.stringify(extra));
  const adopted = await card(doneJob({ outcome: 'adopted', checks: CHECKS, unchecked: '只改了一个错字' }));
  assert.equal(textOf(adopted.querySelector('.ck-warn')), '没验就合了：只改了一个错字');
  assert.equal(adopted.querySelectorAll('.ck').length, 0, '处理过的卡不再列检查');

  ctx.fetch = async () => ({ ok: false, status: 500, json: async () => ({}) });
  const failed = await card(doneJob({ id: 'cx-9', checks: CHECKS }));
  failed.querySelector('.ck').querySelector('button').fire('click');
  await settle();
  assert.match(textOf(failed.querySelector('.ck-out')), /没读到输出/);
});

test('验收单：外派详情里直接带输出；做完以后才来的检查只换这一块，正在写的补充要求不动', async () => {
  const job = doneJob({ sessionId: 's', checks: [] });
  const asked = [];
  const { run, $, textOf } = flowHarness({ fetchImpl: jobApi(job, asked) });
  run(`globalThis.mdView = (t) => h('div', { text: t || '' }); S.jobs = [${JSON.stringify(job)}];`);
  await run("openJob('cx-1')");
  const sheet = $('jobDetail');
  assert.match(textOf(sheet), /验收单 .*还没验/);
  const box = sheet.querySelector('textarea');
  box.value = '再补一条';
  job.checks = CHECKS;
  run(`S.jobs = [${JSON.stringify(job)}]; syncJobChecks();`);
  assert.equal(sheet.querySelectorAll('.ck').length, 4);
  assert.doesNotMatch(textOf(sheet), /还没验/);
  assert.equal(sheet.querySelector('textarea'), box, '输入框没被重画');

  await run("openJob('cx-1')");
  asked.length = 0;
  sheet.querySelector('.ck').querySelector('button').fire('click');
  assert.match(textOf(sheet.querySelector('.ck-out')), /# pass 12/);
  assert.equal(asked.length, 0, '详情接口已经带了输出，不用再问');
});

test('任务图：待验收的卡片写一句验没验过，点开的面板里列出每条', async () => {
  const { run, $, textOf } = flowHarness({ fetchImpl: jobApi(doneJob()) });
  const brief = async (checks) => {
    run(`T.tasks = [task(1, 'review')]; S.jobs = [${JSON.stringify(doneJob({ checks }))}];`);
    run('views.flow.show()');
    await run('views.flow.update()');
    return textOf($('flowNodes').querySelector('.ck-brief'));
  };
  assert.equal(await brief([]), '还没验');
  assert.equal(await brief(CHECKS.slice(0, 1)), '1 条没过');
  assert.equal(await brief(CHECKS), '2 条通过', '同一条命令按最后一次算');
  assert.equal(await brief(CHECKS.slice(1, 2)), '人工看过');
  assert.equal($('flowNodes').querySelector('.node').querySelectorAll('button').length, 0, '卡片本身是按钮，里面不再放按钮');
  await brief(CHECKS);
  $('flowNodes').querySelector('.node').fire('keydown', { key: 'Enter' });
  assert.equal($('flowPanel').querySelectorAll('.ck').length, 4);
});

test('验收单：命令过了、但检查时自己改动了副本的写「不算数」并列出文件；不算进「N 条通过」，只剩这种的写「要重验」', async () => {
  const moved = { kind: 'run', cmd: 'npm run build', code: 0, ms: 2000, at: Date.now() - 3 * 60000, changed: ['dist/app.js', '<b>x</b>.css'] };
  const { run, $, textOf } = flowHarness({ fetchImpl: jobApi(doneJob({ checks: [moved] })) });
  run(`T.tasks = [task(1, 'review')]; S.jobs = [${JSON.stringify(doneJob({ checks: [moved] }))}];`);
  await paintNow(run);
  const row = $('nowBody').querySelector('.ck');
  assert.equal(textOf(row.querySelector('b')), '不算数');
  assert.ok(row.classList.contains('void') && !row.classList.contains('ok'));
  assert.doesNotMatch(textOf($('nowBody')), /通过/);
  row.querySelector('button').fire('click');
  await settle();
  assert.match(textOf(row.querySelector('.fold-body')), /^npm run build 检查时改动了这几个文件，要再验一次：dist\/app\.js、<b>x<\/b>\.css /, '紧跟在命令下面，文件名当文字显示');

  // 没过的还是没过；没改动文件的照旧通过，也不写那一句
  assert.equal(run("checkState({ kind: 'run', code: 1, changed: ['a.js'] })[1]"), '没过');
  assert.equal(run("checkState({ kind: 'run', code: 0, changed: [] })[1]"), '通过');

  const brief = async (checks) => {
    run(`S.jobs = [${JSON.stringify(doneJob({ checks }))}]; views.flow.show();`);
    await run('views.flow.update()');
    const el = $('flowNodes').querySelector('.ck-brief');
    return [textOf(el), el.className];
  };
  assert.deepEqual(await brief([moved]), ['要重验', 'ck-brief void']);
  assert.deepEqual(await brief([CHECKS[1], moved]), ['要重验', 'ck-brief void'], '只有人工看过和不算数的，也要重验');
  assert.deepEqual(await brief([...CHECKS, moved]), ['要重验', 'ck-brief void'], '副本变了，前面通过的也不算数');
  assert.deepEqual(await brief([moved, ...CHECKS]), ['2 条通过', 'ck-brief ok'], '之后又验过别的，仍算通过');
  assert.deepEqual(await brief([CHECKS[0], moved]), ['1 条没过', 'ck-brief bad']);
  assert.deepEqual(await brief([moved, { ...moved, changed: undefined, at: moved.at + 60000 }]), ['1 条通过', 'ck-brief ok'], '再验一次过了就好了');
});

test('交接卡：当前进展、进程、外派详情都是一行「谁停下 → 谁接着写」，点开看文件数和最后一句，重画后不收起', async () => {
  const handoffCard = {
    fromEngine: 'codex', toEngine: 'claude', roleId: 'backend', why: '额度用完了', at: minsAgo(3),
    files: ['?? src/a.js', ' M "lib/写到 一半.mjs"', 'R  old.css -> css/c.css'], filesCount: 12, lastWords: '**下一步**：<b>补测试</b>', kept: 'copy',
  };
  const job = doneJob({ id: 'cc-1', kind: 'claude', coveringFor: 'codex', status: 'running', ended: null, changes: undefined, handoffCard });
  const { run, $, doc, textOf } = flowHarness({ fetchImpl: jobApi(job) });
  run(`globalThis.mdView = (t) => h('div', { text: t || '' }); T.tasks = [task(1, 'doing')]; S.jobs = [${JSON.stringify(job)}];`);
  await paintNow(run);
  const line = (el) => textOf(el.querySelector('.ho-txt')).replace(/\s+/g, ' ');
  const now = $('nowBody');
  assert.equal(line(now), '后端大师的额度用完 → 小时工接着写');
  assert.equal(now.querySelector('.hand'), null, '同一件事不说两遍');
  assert.ok(now.querySelector('.box2.live').querySelector('.handoff'), '在正在干活的那张卡里');

  const btn = () => now.querySelector('.handoff').querySelector('button');
  btn().focus();
  btn().fire('click');
  const more = () => textOf(now.querySelector('.handoff').querySelector('.fold-body'));
  assert.match(more(), /12 个文件：a\.js、写到 一半\.mjs、c\.css 等/);
  assert.match(more(), /在同一份副本里接着做/);
  assert.match(more(), /停下前最后一句 下一步：<b>补测试<\/b>/);
  const before = btn();
  await run("S.jobs[0].statusNote = '变了'; views.now.update()");
  assert.notEqual(btn(), before);
  assert.equal(doc.activeElement, btn());
  assert.match(more(), /12 个文件/);

  run("openProcess('t1')");
  assert.equal(line($('monPanel')), '后端大师的额度用完 → 小时工接着写');
  await run("openJob('cc-1')");
  assert.equal(line($('jobDetail')), '后端大师的额度用完 → 小时工接着写');
  assert.doesNotMatch(textOf($('jobDetail')), /的任务由小时工接替/);

  // 换到别家、只读的活、只带派活单、没有文件和最后一句
  const other = { ...handoffCard, toEngine: 'gemini', why: 'Codex 已停用', files: [], filesCount: 0, lastWords: '', kept: 'brief' };
  run(`S.engines = { gemini: { label: 'Antigravity' } }; S.jobs = [${JSON.stringify({ ...job, mode: 'review', handoffCard: other })}]`);
  await paintNow(run);
  assert.equal(line(now), '后端大师的 Codex 已停用 → 小时工（Antigravity）接着做');
  assert.match(more(), /没有文件/);
  assert.match(more(), /只带派活单，重新开始/);
  assert.doesNotMatch(more(), /最后一句/);
});

test('高危命令：动态里一行写清命令、原因、是先问还是拦下，命令原样显示；当前进展和事件日志都看得到', () => {
  const { run } = flowHarness();
  run("S.roles[0].name = '老王'");
  const line = (e) => {
    run(`globalThis.L = eventLine(${JSON.stringify({ event: 'guard', t: Date.now(), ...e })})`);
    return [run('L.who.name'), run('L.text'), run('L.cls')];
  };
  assert.deepEqual(line({ command: 'rm -rf **build** `x`', reason: '删项目外的文件夹', decision: 'ask' }), ['老王', '要跑高危命令，先问你：rm -rf **build** `x`（删项目外的文件夹）', 'ask']);
  assert.deepEqual(line({ command: 'git push --force', reason: '强推', decision: 'deny' }), ['老王', '要跑高危命令，已拦下：git push --force（强推）', 'bad']);
  assert.equal(line({})[1], '要跑高危命令，先问你', '字段缺了也不报错');
  run("globalThis.L = eventLine({ event: 'setup-install', t: Date.now(), tool: 'claude', ok: true, text: '装好了 Claude Code' })");
  assert.deepEqual([run('L.who.name'), run('L.text'), run('L.cls')], ['中控', '装好了 Claude Code', 'good']);
  assert.equal(run("importantEvent({ event: 'guard' })"), true);
  assert.match(fs.readFileSync(path.join(PUBLIC, 'history.js'), 'utf8'), /\['ask,answered,permission,guard', '待处理与批准'\]/);
});

test('验收单和交接卡的样式：一行不撑宽、颜色走变量、没有表格，减少动态效果时不转箭头', () => {
  const css = fs.readFileSync(path.join(PUBLIC, 'monitor.css'), 'utf8');
  const block = css.slice(css.indexOf('/* 点开看更多的一行'), css.indexOf('/* 进程：一件任务'));
  assert.match(block, /\.ck-what \{[^}]*min-width: 0[^}]*text-overflow: ellipsis/);
  assert.match(block, /\.ho-txt \{[^}]*overflow-wrap: anywhere/);
  assert.match(block, /\.ck-warn \{[^}]*var\(--st-review\)/);
  assert.match(block, /\.ck\.void \.fold-h b \{ color: var\(--st-review\); \}/);
  assert.match(block, /\.ck-moved \{[^}]*overflow-wrap: anywhere[^}]*var\(--st-review\)/);
  assert.match(css, /\.node \.ck-brief:is\(\.none, \.void\) \{ color: var\(--st-review\)/);
  assert.doesNotMatch(block, /display: (table|grid; grid-template)/);
  assert.deepEqual([...block.matchAll(/#[0-9a-f]{3,8}\b/g)].map((m) => m[0]).filter((c) => c !== '#fff'), []);
  assert.match(fs.readFileSync(path.join(PUBLIC, 'style.css'), 'utf8'), /@media \(prefers-reduced-motion: reduce\) \{\s*\*, \*::before, \*::after \{ animation: none !important; transition: none !important; \}/);
});

// ---------- 一直动的动画要省电 ----------
// 带 infinite 的动画必须用 steps() 分格走，用到的 @keyframes 只能动透明度和位移。sheets：[文件名, 内容]；
// seen 是一共找到几处，bad 里每条写明哪个文件哪一行
function costlyLoops(sheets) {
  const clean = sheets.map(([file, css]) => [file, css.replace(/\/\*[\s\S]*?\*\//g, (c) => c.replace(/[^\n]/g, ' '))]);
  const at = (file, css, i) => `${file}:${css.slice(0, i).split('\n').length}`;
  const frames = new Map(); // 名字 → 动了不该动的属性（没有就是空的）
  for (const [file, css] of clean) {
    for (const m of css.matchAll(/@keyframes\s+([\w-]+)\s*\{((?:[^{}]*\{[^{}]*\})*)\s*\}/g)) {
      const props = [...m[2].matchAll(/\{([^{}]*)\}/g)].flatMap(([, body]) => body.split(';').map((d) => d.split(':')[0].trim()).filter(Boolean));
      const extra = [...new Set(props)].filter((p) => p !== 'opacity' && p !== 'transform');
      frames.set(m[1], [...(frames.get(m[1]) || []), ...extra.map((p) => `@keyframes ${m[1]}（${at(file, css, m.index)}）动了 ${p}`)]);
    }
  }
  let seen = 0;
  const bad = [];
  for (const [file, css] of clean) {
    for (const m of css.matchAll(/(?<![\w-])animation(?:-iteration-count)?\s*:\s*([^;}]+)/g)) {
      // 一条里可以写几个动画，用逗号隔开；括号里的逗号不算
      for (const one of m[1].split(/,(?![^(]*\))/).map((s) => s.trim())) {
        if (!/\binfinite\b/.test(one)) continue;
        seen++;
        const where = at(file, css, m.index);
        const name = one.split(/\s+/).find((w) => frames.has(w));
        if (!/\bsteps\(/.test(one)) bad.push(`${where} 没有 steps(…)：${one}`);
        if (!name) bad.push(`${where} 找不到用的 @keyframes：${one}`);
        else bad.push(...frames.get(name).map((why) => `${where} ${why}`));
      }
    }
  }
  return { seen, bad };
}

test('一直动的动画省电：都用 steps() 分格走，关键帧只动透明度和位移', () => {
  // 先确认真的查得出来，写在注释里的、只放一次的不算
  assert.deepEqual(costlyLoops([['x.css', [
    '/* animation: a 1s linear infinite; */',
    '.a { animation: in 0.2s cubic-bezier(0, 1, 1, 0) both, a 1s steps(5) infinite; }',
    '.b { animation: b 1s linear infinite; }',
    '.c { animation: c 1s ease-out; }',
    '@keyframes a { 50% { box-shadow: none; opacity: 0; } }',
    '@keyframes b { to { opacity: 0; } }',
    '@keyframes c { to { color: red; } }',
  ].join('\n')]]), { seen: 2, bad: ['x.css:2 @keyframes a（x.css:5）动了 box-shadow', 'x.css:3 没有 steps(…)：b 1s linear infinite'] });

  const files = fs.readdirSync(PUBLIC).filter((f) => f.endsWith('.css'));
  const { seen, bad } = costlyLoops(files.map((f) => [`app/public/${f}`, fs.readFileSync(path.join(PUBLIC, f), 'utf8')]));
  assert.ok(seen >= 10, `只找到 ${seen} 处一直动的动画，多半是没认出来`);
  assert.equal(bad.length, 0, `这几处会一直占 CPU，照 style.css 里 .dot.working 下面那段改：\n${bad.join('\n')}`);
});

// ---------- 一件任务花了多少 ----------
const COST = {
  total: 4540000, cached: 51200000, parts: { main: 1200000, first: 0, review: 540000, redo: 1620000, failed: 1180000 },
  engines: { claude: 1340000, codex: 3200000, gemini: 0 }, inferred: 380000, jobs: 9, unmetered: 1, running: 2,
};
const COST_TEXT = '花了多少 454 万 另有重复读取 5,120 万 项目经理 120 万 审查 54 万 返工和接替 162 万 没做成 118 万 Claude Code 134 万 Codex 320 万 '
  + '项目经理这部分有 38 万是按前后文推算的 有 1 项外派没有用量记录，没算进来 还有 2 项在跑，做完再算';
const okJson = (body) => ({ ok: true, status: 200, json: async () => body });
// 甲有 t1、t2、t3。reply(第几次)：记账接口这次回什么；asked 记下问过的地址；clock 是页面上的钟
function costHarness(reply) {
  const asked = [];
  const h = flowHarness({
    fetchImpl: async (url) => {
      if (!String(url).endsWith('/ledger')) return okJson({ items: [], events: [], context: [], tasks: [] });
      asked.push(decodeURIComponent(String(url)));
      return reply(asked.length);
    },
  });
  h.run("T.tasks = [task(1, 'doing'), task(2, 'doing'), task(3, 'doing')]; globalThis.clock = Date.now(); Date.now = () => clock;");
  return Object.assign(h, {
    asked,
    cost: (panel) => h.$(panel).querySelector('.cost'),
    // 在任务图里点开一件
    pick: async (id) => {
      if (!h.$('flowNodes').children.length) {
        h.run('views.flow.show()');
        await h.run('views.flow.update()');
      }
      h.$('flowNodes').querySelector(`[data-id="${id}"]`).fire('keydown', { key: 'Enter' });
    },
  });
}

test('花了多少：在「进程」上面默认收成一行，展开看重复读取、五段、按工具分和三句说明，为 0 的不列；同一个项目 1 分钟内只读一次', async () => {
  const running = { ...COST, total: 0, cached: 0, parts: {}, engines: {}, inferred: 0, unmetered: 0, running: 1 };
  const unmetered = { ...COST, total: 0, cached: 0, parts: {}, engines: {}, inferred: 0, unmetered: 2, running: 0 };
  const { run, $, textOf, asked, cost, pick } = costHarness(() => okJson({ updated: '2026-12-21T09:00:00Z', tasks: { t1: COST, t2: running, t4: unmetered } }));
  run("T.tasks.push(task(4, 'doing'))");
  await pick('t1');
  await settle();
  const box = cost('flowPanel');
  assert.equal(box.tagName, 'DETAILS');
  assert.equal(box.hidden, false);
  assert.equal(box.open, false, '默认折叠成一行');
  assert.equal($('flowPanel').children.indexOf(box), 1, '紧跟在标题后面、进程前面');
  assert.ok($('flowPanel').children.indexOf($('flowPanel').querySelector('.proc-wrap')) > 1, '排在进程上面');
  assert.equal(textOf(box.querySelector('summary')), '花了多少 454 万');
  assert.equal(textOf(box.querySelector('.cost-body').children[0]), '另有重复读取 5,120 万', '展开内容第一行保留重复读取');
  assert.doesNotMatch(textOf(box.querySelector('.cost-body')), /合计/, '展开后不再重复写合计');
  assert.equal(textOf(box), COST_TEXT);
  assert.deepEqual(box.querySelector('.cost-bar').children.map((el) => [el.className, el.style.flex]),
    [['cost-main', '1200000'], ['cost-review', '540000'], ['cost-redo', '1620000'], ['cost-failed', '1180000']]);

  await pick('t2');
  assert.equal(textOf(cost('flowPanel').querySelector('summary')), '花了多少 还在跑，做完再算');
  assert.equal(textOf(cost('flowPanel')), '花了多少 还在跑，做完再算 还有 1 项在跑，做完再算', '一笔都没记上、还在跑：不写「合计 0」');
  await pick('t4');
  assert.equal(textOf(cost('flowPanel').querySelector('summary')), '花了多少 没有用量记录');
  assert.equal(textOf(cost('flowPanel')), '花了多少 没有用量记录 有 2 项外派没有用量记录，没算进来');
  await pick('t3');
  assert.deepEqual([cost('flowPanel').hidden, textOf(cost('flowPanel'))], [true, ''], '没有这件任务的数据：整块不出现');
  assert.deepEqual(asked, ['/api/projects/甲/ledger']);
  run('clock += 61000');
  await pick('t1');
  assert.equal(asked.length, 2);
  assert.equal(textOf(cost('flowPanel')), COST_TEXT, '再读的时候先放着上次的数字');

  assert.equal(run("[0, 3200, 12345, 380000, 51200000].map(tokenText).join('、')"), '0、3,200、1.2 万、38 万、5,120 万');
  run("S.roles[0].name = '老王'");
  await pick('t1');
  assert.match(textOf(cost('flowPanel')), /老王 120 万.*老王这部分有 38 万是按前后文推算的/, '项目经理改过名字时写改过的');
});

test('花了多少：读到一半换了任务，只画现在这件的；正在写的字、光标都不动', async () => {
  const later = Promise.withResolvers();
  const { $, doc, textOf, asked, cost, pick } = costHarness(() => later.promise);
  await pick('t1');
  assert.equal(cost('flowPanel').hidden, true, '还没读到：不占地方');
  await pick('t2');
  const desc = $('flowPanel').querySelector('textarea');
  desc.value = '改到一半';
  desc.focus();
  const second = { ...COST, total: 20000, parts: { ...COST.parts, main: 0, first: 20000, review: 0, redo: 0, failed: 0 }, engines: { codex: 20000 } };
  later.resolve(okJson({ updated: '2026-12-21T09:00:00Z', tasks: { t1: COST, t2: second } }));
  await settle();
  assert.equal($('flowPanel').querySelectorAll('.cost').length, 1);
  assert.match(textOf(cost('flowPanel')), /2\.0 万 另有重复读取 .*首次 2\.0 万/);
  assert.doesNotMatch(textOf(cost('flowPanel')), /454/);
  assert.equal($('flowPanel').querySelector('textarea'), desc, '输入框没被重画');
  assert.equal(desc.value, '改到一半');
  assert.equal(doc.activeElement, desc);
  assert.equal(asked.length, 1, '两件任务要的是同一份账');
});

test('任务图面板：点开「花了多少」后照常跟着刷新；改了还没保存的不冲掉', async () => {
  const { $, doc, run, cost, pick } = costHarness(() => okJson({ updated: '2026-12-21T09:00:00Z', tasks: { t1: COST } }));
  await pick('t1');
  await settle();
  const refresh = async (note) => {
    run(`T.tasks[0].note = '${note}'`);
    await run('views.flow.update()');
  };
  const summary = cost('flowPanel').querySelector('summary');
  summary.focus();
  summary.fire('click');
  assert.equal(cost('flowPanel').open, true);
  await refresh('第一次');
  assert.notEqual(cost('flowPanel').querySelector('summary'), summary, '焦点在折叠按钮上也重画');
  assert.equal(cost('flowPanel').open, true, '重画后还开着');
  assert.equal(doc.activeElement, cost('flowPanel').querySelector('summary'), '焦点放回去');

  // 选了负责人还没保存：按钮重画后焦点不在面板里，也不能冲掉
  const picked = $('flowPanel').querySelector('.who-pick').children[0];
  picked.fire('click');
  doc.activeElement?.blur?.();
  const box = cost('flowPanel');
  await refresh('第二次');
  assert.equal(cost('flowPanel'), box, '没保存的改动还在，面板不重画');
  assert.equal($('flowPanel').querySelector('.who-pick').children[0].className, 'on');
});

test('花了多少：旧后台没有接口、读失败、还没算过时整块不出现，不报错，1 分钟内也不再问', async () => {
  const replies = {
    404: () => ({ ok: false, status: 404, json: async () => ({ error: '没有这个接口' }) }),
    500: () => ({ ok: false, status: 500, json: async () => ({}) }),
    断网: () => { throw new Error('Failed to fetch'); },
    还没算过: () => okJson({ updated: null, tasks: {} }),
  };
  for (const [name, reply] of Object.entries(replies)) {
    const { run, $, textOf, asked, cost, pick } = costHarness(reply);
    run("openProcess('t1')");
    await settle();
    run('renderMonPanel()');
    assert.deepEqual([cost('monPanel').hidden, textOf(cost('monPanel'))], [true, ''], name);
    await pick('t1');
    await settle();
    assert.deepEqual([cost('flowPanel').hidden, textOf(cost('flowPanel'))], [true, ''], name);
    assert.equal(asked.length, 1, name);
    assert.equal(textOf($('toasts')), '', name);
  }
});

test('花了多少：「当前进展」里点开的面板也有，排在进程上面，跟着刷新重画时不重读、不闪，展开状态与焦点都留住；和任务图共用一份', async () => {
  const again = Promise.withResolvers();
  const { run, $, doc, textOf, asked, cost, pick } = costHarness((n) => (n === 1 ? okJson({ updated: '2026-12-21T09:00:00Z', tasks: { t1: COST } }) : again.promise));
  run("openProcess('t1'); renderMonPanel(); renderMonPanel()");
  await settle();
  const d1 = cost('monPanel');
  const monKids = $('monPanel').children;
  const costIdx = monKids.indexOf(d1);
  const procIdx = monKids.findIndex((el) => el.className === 'block-title' && el.textContent === '进程');
  assert.ok(costIdx >= 0 && procIdx > costIdx, '当前进展面板里「花了多少」应排在「进程」上面');
  assert.equal(d1.tagName, 'DETAILS');
  assert.equal(d1.open, false, '默认折叠成一行');
  assert.equal(textOf(d1), COST_TEXT);

  // 点开并把键盘焦点留在 summary 上：重画和晚到数据刷新后仍展开且焦点还在
  const s1 = d1.querySelector('summary');
  s1.focus();
  s1.fire('click');
  assert.equal(d1.open, true);
  run('renderMonPanel()');
  const d2 = cost('monPanel');
  assert.notStrictEqual(d2, d1, '面板整块重画');
  assert.equal(d2.open, true, '面板重画后仍保持展开');
  assert.strictEqual(doc.activeElement, d2.querySelector('summary'), '面板重画后键盘焦点留在 summary 上');
  assert.equal(textOf(d2), COST_TEXT, '重画完马上就有，不用等');
  assert.equal(asked.length, 1);

  run('clock += 61000; renderMonPanel(); renderMonPanel()');
  assert.equal(asked.length, 2);
  const d3 = cost('monPanel');
  assert.equal(d3.open, true);
  assert.strictEqual(doc.activeElement, d3.querySelector('summary'));
  assert.equal(textOf(d3), COST_TEXT, '再读的时候先放着上次的数字');
  again.resolve(okJson({ updated: '2026-12-21T09:05:00Z', tasks: { t1: { ...COST, total: 3120000, cached: 0 } } }));
  await settle();
  assert.equal(d3.open, true, '晚到数据刷新后不把用户点开的合上');
  assert.equal(textOf(d3.querySelector('summary')), '花了多少 312 万');
  assert.strictEqual(doc.activeElement, d3.querySelector('summary'), '晚到数据刷新后焦点仍留在 summary 上');

  // 用户手动合上后，下次重画保持合上；同时验证读失败时仍保留上次的数字
  d3.querySelector('summary').fire('click');
  run('renderMonPanel()');
  assert.equal(cost('monPanel').open, false);

  // 任务图面板共用同一份账，点开后更新重画也保持展开
  await pick('t1');
  const f1 = cost('flowPanel');
  assert.equal($('flowPanel').children.indexOf(f1), 1, '任务图面板里排在进程上面');
  assert.equal(textOf(f1.querySelector('summary')), '花了多少 312 万');
  assert.equal(asked.length, 2);
  f1.querySelector('summary').fire('click');
  assert.equal(f1.open, true);
  doc.activeElement = null;
  run("T.tasks[0].title = '改过的标题';");
  await run('views.flow.update()');
  assert.equal(cost('flowPanel').open, true, '任务图面板重画后仍保持展开');
});

test('花了多少：再读失败时保留上次的数字', async () => {
  const fail = Promise.withResolvers();
  const { run, textOf, asked, cost } = costHarness((n) => (n === 1 ? okJson({ updated: '2026-12-21T09:00:00Z', tasks: { t1: COST } }) : fail.promise));
  run("openProcess('t1')");
  await settle();
  assert.equal(textOf(cost('monPanel')), COST_TEXT);
  run('clock += 61000; renderMonPanel()');
  assert.equal(asked.length, 2);
  fail.resolve({ ok: false, status: 500, json: async () => ({}) });
  await settle();
  run('renderMonPanel()');
  assert.equal(textOf(cost('monPanel')), COST_TEXT, '这次没读到：留着上次的');
});

test('花了多少的样式：五段各用一个现有的颜色变量，段和段之间留缝，很小的一段也看得见', () => {
  const css = fs.readFileSync(path.join(PUBLIC, 'flow.css'), 'utf8');
  const block = css.slice(css.indexOf('/* 花了多少'), css.indexOf('/* 冻结 */'));
  const colors = [...block.matchAll(/^\.cost-(\w+) \{ --cp: (var\(--[\w-]+\)); \}/gm)].map((m) => [m[1], m[2]]);
  assert.deepEqual(colors.map(([k]) => k), ['main', 'first', 'review', 'redo', 'failed']);
  assert.equal(new Set(colors.map(([, v]) => v)).size, 5);
  assert.match(block, /\.cost-bar \{[^}]*gap: 2px/);
  assert.match(block, /\.cost-bar i \{[^}]*min-width: 3px/);
  assert.doesNotMatch(block, /#[0-9a-f]{3,8}\b/);
});

// ---------- 对话在甲里、活记在乙名下：两边都看得到；等外派时不写「空闲」 ----------
const awayJob = (extra = {}) => ({
  id: 'cx-7', project: '乙', fromProject: '甲', session: 's-1', role: { id: 'backend' }, kind: 'codex', mode: 'write', status: 'running', taskId: 't1',
  title: '改派活的归属', task: '改派活的归属', started: minsAgo(3), ...extra,
});
// 甲和乙各有一个 t1。look(名字)：切到那个项目，任务图一起换
function awayHarness(jobs, options = {}) {
  const h = flowHarness({ fetchImpl: jobApi({}), ...options });
  h.run(`
    S.projects = [{ name: '甲', state: 'idle', dir: '/tmp/a' }, { name: '乙', state: 'idle', dir: '/tmp/b' }];
    S.jobs = ${JSON.stringify(jobs)};
    const GRAPHS = { 甲: [task(1, 'review', [], 'backend', '甲的登录页')], 乙: [task(1, 'doing', [], 'backend', '乙的派活规矩')] };
    const look = (name) => { current = name; T = { project: name, type: 'code', tasks: GRAPHS[name] }; };
    look('甲');
  `);
  const member = (id) => {
    h.run('renderTeam(true)');
    return h.$('team').querySelectorAll('.member').find((el) => el.dataset.role === id);
  };
  return Object.assign(h, {
    member,
    pm: () => h.textOf(member('pm').querySelector('.ms')),
    cards: () => h.textOf(h.$('nowBody').querySelector('.dispatch-col')),
    say: () => h.textOf(h.$('nowBody').querySelector('.say')),
    records: () => (h.run('renderJobs()'), h.textOf(h.$('jobList'))),
  });
}

test('外派记在别的项目：发起的项目页有这张卡，写着「记在 乙」，成员算工作中，外派记录里也有；乙的页面照旧', async () => {
  const { run, $, ctx, textOf, member, cards, say, records } = awayHarness([awayJob()]);
  await paintNow(run);
  assert.match(cards(), /1 项进行中/);
  assert.match(cards(), /改派活的归属/);
  assert.match(cards(), /记在 乙\s+·\s+t1/);
  assert.doesNotMatch(cards(), /甲的登录页|看任务进程/, '那是乙的 t1，不能当成甲的');
  assert.match(textOf($('nowBody').querySelector('.say-sub')), /后端大师正在写代码（记在 乙 · t1）/);
  assert.ok(member('backend').classList.contains('busy'));
  assert.match(textOf(member('backend')), /记在 乙 · 改派活的归属/);
  assert.equal($('teamNote').textContent, '1 人工作中');
  assert.match(records(), /改派活的归属 后端大师 · 记在 乙 · /);

  // 派出去、交回来的纸飞机，在发起的项目页也飞
  ctx.setTimeout = (fn) => (fn(), 0);
  run("globalThis.flown = []; plane = (j, back) => flown.push(j.id + (back ? ' 回' : ' 去')); firstLoad = false; flyPlanes(); S.jobs[0].status = 'done'; flyPlanes(); S.jobs[0].status = 'running';");
  assert.equal(run("flown.join('、')"), 'cx-7 去、cx-7 回');
  ctx.setTimeout = () => 0;

  // 对话关了、任务图是空的，也不当成没开过工的新项目
  run("S.projects[0].state = 'off'; T.tasks = [];");
  await paintNow(run);
  assert.deepEqual(nowBlocks($), ['main', 'dispatch']);

  run("look('乙')");
  await paintNow(run);
  assert.match(cards(), /t1 乙的派活规矩/);
  assert.match(cards(), /看任务进程/);
  assert.ok(member('backend').classList.contains('busy'));
  assert.doesNotMatch(cards() + records() + textOf($('team')), /记在/);
  assert.match(say(), /项目经理现在空闲/, '在等的是甲的项目经理，不是乙的');
});

test('甲和乙都有 t1：点卡片看外派详情，点「记在 乙」后面的任务号、点动态都到乙去看；乙不在列表里时不乱开', async () => {
  const { run, $, textOf, cards } = awayHarness([awayJob({ status: 'done', ended: minsAgo(1) })]);
  run("globalThis.opened = []; openJob = async (id) => opened.push(id); selectProject = async (name) => look(name);");
  await paintNow(run);
  assert.doesNotMatch(cards(), /甲的登录页/);
  const card = $('nowBody').querySelector('.box2.mini');
  card.querySelector('.card-open').fire('click');
  assert.equal(run('opened.join()'), 'cx-7');
  assert.equal(textOf($('monPanel')), '', '没有打开甲的 t1');

  card.querySelector('.away-note').querySelector('button').fire('click');
  await settle();
  assert.equal(run('current'), '乙');
  assert.match(textOf($('monPanel')), /乙的派活规矩/);

  // 动态里的任务号带上项目名，点了也去乙
  run(`look('甲'); closeMonPanel();
    globalThis.feed = feedList(feedItems([{ t: Date.now(), event: 'return', status: 'done', project: '乙', fromProject: '甲', job: 'cx-7', taskId: 't1', summary: '改好了' }], 5));`);
  assert.match(textOf(run('feed')), /提交了结果（乙 t1）：改好了/);
  run('feed').querySelector('li').fire('click');
  await settle();
  assert.equal(run('current'), '乙');
  assert.equal(run('MON.panel.id'), 't1');

  // 乙归档了：说一声，留在甲
  run("look('甲'); closeMonPanel(); S.projects.pop();");
  await run("openTaskIn('乙', 't1')");
  assert.deepEqual([run('current'), run('MON.panel')], ['甲', null]);
  assert.match(textOf($('toasts')), /找不到这个项目了/);
});

test('等外派：对话都空闲、派出去的活还没回来时，标题、卡片、页头和右栏都不写「空闲」；开着两个对话时写在派活的那一个上', async () => {
  const { run, $, textOf, pm, say } = awayHarness([awayJob()]);
  const pill = () => textOf($('nowBody').querySelector('[data-block="main"]').querySelector('.who').querySelector('.pill2'));
  // 页头的状态是直接放进去的一段字，不是节点
  const head = () => (run('renderHead()'), $('projState').children.filter((c) => typeof c === 'string').join(''));
  await paintNow(run);
  assert.match(say(), /项目经理在等 1 项外派返回结果/);
  assert.deepEqual([pill(), pm()], ['等外派', '等外派']);
  assert.equal(head(), '等外派');
  assert.doesNotMatch(say(), /空闲/);

  run(`S.projects[0].sessions = [
    { session: 's-1', short: 's-1', title: '派活的', state: 'idle' }, { session: 's-2', short: 's-2', title: '闲着的', state: 'idle' }];`);
  await paintNow(run);
  const rows = () => $('nowBody').querySelectorAll('.sess').map((el) => textOf(el.querySelector('.pill2')));
  assert.match(say(), /「派活的」 等外派 ； 「闲着的」 空闲/);
  assert.deepEqual(rows(), ['等外派', '空闲']);
  assert.deepEqual([pill(), pm()], ['等外派', '1 个对话等外派']);
  // 派活的那个对话已经关了：开着的两个都没在等
  run("S.jobs[0].session = 's-9'");
  await paintNow(run);
  assert.deepEqual([...rows(), pill(), pm()], ['空闲', '空闲', '空闲', '2 个对话空闲']);

  // 只开着一个对话：按这个项目派出去的活算
  run('S.projects[0].sessions = []');
  for (const [extra, text] of [
    [{ status: 'queued', queueReason: 'pause' }, '等外派'],
    [{ project: '甲', fromProject: undefined }, '等外派'],
    [{ status: 'done', ended: minsAgo(1) }, '空闲'],
    [{ project: '甲', fromProject: '乙' }, '空闲'], // 乙的对话派来的，是乙在等
    [{ project: '甲', fromProject: undefined, source: 'task-plan' }, '空闲'], // 你点的「智能加任务」
  ]) {
    run(`S.jobs = ${JSON.stringify([awayJob(extra)])}`);
    assert.equal(pm(), text, JSON.stringify(extra));
  }
  run(`S.jobs = ${JSON.stringify([awayJob()])}; S.projects[0].state = 'working';`);
  assert.equal(pm(), '工作中');
});

test('旧后台没有 fromProject：别的项目的外派照旧不出现在这个项目页；全局页里一张单只列一次', async () => {
  const { run, $, textOf, member, pm, say, records } = awayHarness([awayJob({ fromProject: undefined })]);
  await paintNow(run);
  assert.equal($('nowBody').querySelector('.dispatch-col'), null);
  assert.match(say(), /项目经理现在空闲/);
  assert.equal(member('backend').classList.contains('busy'), false);
  assert.match(records(), /本项目暂无外派记录/);
  assert.equal(run("jobIn({ project: '乙' }, undefined)"), false, '没有当前项目时什么都不算');

  run(`S.jobs = ${JSON.stringify([awayJob()])}; page = 'overview';`);
  assert.match(records(), /后端大师 · 乙 · /);
  assert.equal($('jobList').querySelectorAll('.job-row').length, 1);
  assert.match(textOf(member('backend')), /乙 · 改派活的归属/);
  assert.equal(pm(), '甲 · 等外派');
  assert.equal($('teamNote').textContent, '1 人工作中');
  assert.doesNotMatch(records() + textOf($('team')), /记在/);
});

test('时间轴：记在别的项目的外派也画出来，点了看外派详情；选中甲的 t1 时不混进乙的 t1', async () => {
  const { run, $, textOf } = awayHarness([awayJob()], { files: ['app.js', 'monitor.js', 'member.js', 'now.js', 'flow.js', 'time.js'] });
  run(`globalThis.opened = []; openJob = async (id) => opened.push(id);
    MON.events = [{ t: Date.now(), event: 'return', status: 'done', project: '乙', fromProject: '甲', job: 'cx-7', taskId: 't1', summary: '乙的结果' }];
    MON.sel = 't1'; views.time.show();`);
  await settle();
  const bar = $('timeBody').querySelectorAll('.tl-bar').find((el) => /记在 乙 · t1 写代码/.test(textOf(el)));
  assert.ok(bar);
  assert.equal(bar.classList.contains('hl'), false);
  const detail = textOf($('timeBody').querySelector('.tl-detail'));
  assert.match(detail, /甲的登录页/);
  assert.doesNotMatch(detail, /乙的结果/);
  bar.fire('click');
  assert.equal(run('opened.join()'), 'cx-7');
});

test('一直动的动画走同一个节拍：每格 0.1 秒，两个页面都引入 beat.js', () => {
  const css = fs.readdirSync(PUBLIC).filter((f) => f.endsWith('.css')).map((f) => fs.readFileSync(path.join(PUBLIC, f), 'utf8')).join('\n').replace(/\/\*[\s\S]*?\*\//g, '');
  const stops = new Map(); // 名字 → 关键帧的位置（0 到 100，补上头尾）
  for (const m of css.matchAll(/@keyframes\s+([\w-]+)\s*\{((?:[^{}]*\{[^{}]*\})*)\s*\}/g)) {
    const at = [...m[2].replace(/\{[^{}]*\}/g, ',').matchAll(/from|to|[\d.]+(?=%)/g)].map(([w]) => (w === 'from' ? 0 : w === 'to' ? 100 : Number(w)));
    stops.set(m[1], [...new Set([0, ...at, 100])].sort((a, b) => a - b));
  }
  const off = [];
  let seen = 0;
  for (const m of css.matchAll(/([\w-]+) ([\d.]+)s steps\((\d+)\)[^,;]* infinite/g)) {
    const [, name, sec, n] = m;
    if (name === 'sbNudge') continue; // 5 秒里只跳一下，跳的那一下要顺，格子故意细一点
    seen++;
    const at = stops.get(name);
    for (let i = 1; i < at.length; i++) {
      const ticks = ((at[i] - at[i - 1]) / 100) * sec * 10 / n; // 一格有几个 0.1 秒，要是整数
      if (Math.abs(ticks - Math.round(ticks)) > 0.001 || ticks < 0.999) off.push(`${m[0]}：一格 ${(ticks / 10).toFixed(3)} 秒`);
    }
  }
  const all = costlyLoops([['全部', css]]).seen - 1; // 减去 sbNudge
  assert.equal(seen, all, `一直动的动画有 ${all} 处，这里只认出 ${seen} 处：照「名字 1.2s steps(12) infinite」的顺序写`);
  assert.deepEqual(off, []);
  for (const page of ['index.html', 'sidebar.html']) assert.match(fs.readFileSync(path.join(PUBLIC, page), 'utf8'), /<script src="\/beat\.js"><\/script>/);
});

test('beat.js：一直动的把起点对齐，只放一次的、带延迟的不碰', () => {
  let onStart;
  vm.runInNewContext(fs.readFileSync(path.join(PUBLIC, 'beat.js'), 'utf8'), { document: { addEventListener: (_, f) => { onStart = f; } }, Infinity });
  const anim = (iterations, startTime, delay = 0) => ({ startTime, effect: { getComputedTiming: () => ({ iterations, delay }) } });
  const list = [anim(Infinity, 1234.5), anim(1, 1300), anim(Infinity, 1400, 1000)];
  onStart({ target: { getAnimations: () => list } });
  assert.deepEqual(list.map((a) => a.startTime), [0, 1300, 1400]);
  onStart({ target: {} }); // 老浏览器没有 getAnimations，不报错
});

test('两侧栏不加毛玻璃模糊：背后没有东西，加了会让动画占掉半个核', () => {
  const css = fs.readFileSync(path.join(PUBLIC, 'style.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
  assert.match(css, /:is\(\.side, \.hud\)\.glass \{ backdrop-filter: none; -webkit-backdrop-filter: none; \}/);
  for (const m of css.matchAll(/([^{}]*(?:\.side|\.hud)(?![\w-])[^{}]*)\{([^{}]*)\}/g)) {
    for (const [, v] of m[2].matchAll(/backdrop-filter:\s*([^;]+)/g)) assert.equal(v.trim(), 'none', m[1].trim());
  }
});
