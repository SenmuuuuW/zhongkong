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
    // 和浏览器一样：焦点真的换了地方才触发 focus、blur 监听
    focus() {
      if (doc.activeElement === this) return;
      doc.activeElement = this;
      this.fire('focus');
    }
    blur() {
      if (doc.activeElement !== this) return;
      doc.activeElement = null;
      this.fire('blur');
    }
    // 测试台里的焦点默认当成键盘给的（:focus-visible 成立）；要当成鼠标点的，把 doc.focusVisible 设成 false。
    // 别的伪类（:hover 这些）一律不成立，和以前没有 matches 时一样；要用的测试自己给那个元素换一个 matches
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

  // 预建「记录」页四个分页按钮，方便测试 syncRecTabs
  const recTabs = ensureId('recTabs');
  for (const [rv, label] of [['decisions', '决定记录'], ['calls', '执行记录'], ['events', '事件日志'], ['skills', '技能记录']]) {
    const b = new El('button');
    b.setAttribute('data-rv', rv);
    b.textContent = label;
    recTabs.append(b);
  }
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
  // 顶部 5 项：总览（带件数）、团队、阵型、会议室、用量报表
  const topBlock = html.match(/<div class="side-actions">([\s\S]*?)<\/div>/)?.[1] || '';
  assert.deepEqual([...topBlock.matchAll(/<button [^>]*id="(\w+)"/g)].map((m) => m[1]), ['overviewBtn', 'rolesBtn', 'formationsBtn', 'meetingBtn', 'reportBtn']);
  assert.match(topBlock, /id="overviewBtn"[\s\S]*总览[\s\S]*id="inboxCount"/);
  assert.match(topBlock, /id="rolesBtn"[\s\S]*团队/);
  // 窄窗只剩图标时，「阵型」还有名字
  assert.match(topBlock, /id="formationsBtn"[^>]*aria-label="阵型"[\s\S]*<span>阵型<\/span>/);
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
  const h = createHarness({ files: ['app.js', 'monitor.js', 'member.js', 'now.js', 'parts-table.js', 'flow.js'], ...options });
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
      showView('flow'); views.flow.update()`);
    assert.equal($('flowNodes').children.length, 6);
    assert.equal($('flowLanes').children.length, 0);
    assert.equal($('flowEdges').querySelectorAll('.hit').length, 4);
    const world = $('flowWorld');
    assert.deepEqual(world.querySelectorAll('.cn').map(textOf), ['正在做', '可以开始', '接着做', '再往后']);
    assert.deepEqual(world.querySelectorAll('.col-count').map(textOf), ['1', '1', '2', '1', '1']);
    assert.deepEqual(world.querySelectorAll('.done-preview').map((b) => b.tagName), ['BUTTON', 'BUTTON', 'BUTTON'], '最近做完的 3 行各是一个按钮');
    assert.match(textOf(world.querySelector('.done-heading')), /已完成 119/);
    // 窄卡上两个入口，都是按钮，都标着开没开
    const acts = world.querySelectorAll('.flow-done .done-act');
    assert.deepEqual(acts.map((b) => [b.tagName, textOf(b), b.getAttribute('aria-expanded')]), [['BUTTON', '展开到图上', 'false'], ['BUTTON', '清单', 'false']]);
    assert.deepEqual(acts.map((b) => b.getAttribute('aria-label')), ['已完成 119 件，展开到图上', '已完成 119 件，清单']);
    assert.equal($('flowCanvas').querySelector('.flow-donebar').hidden, true, '没展开时左下角没有小横条');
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
    showView('flow'); views.flow.update()`;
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
    showView('flow'); views.flow.update()`);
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
    showView('flow'); views.flow.update()`);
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
    showView('flow'); views.flow.update()`);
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
  // 「清单」按钮每次重画都是新的，用的时候再找
  const list = () => history.querySelector('.done-listbtn');
  list().fire('click');
  assert.equal(list().getAttribute('aria-expanded'), 'true');
  const panel = $('flowPanel');
  assert.equal(panel.hidden, false);
  assert.equal(panel.querySelectorAll('.done-row').length, 21);
  assert.equal(panel.querySelectorAll('h4').length, 2);
  assert.match(textOf(panel.querySelector('.done-row')), /任务21.*后端大师/);
  panel.scrollTop = 120;
  await run("MON.events.push({ t: Date.now(), event: 'stop' }); views.flow.update()");
  assert.equal(panel.scrollTop, 120);
  assert.equal(list().getAttribute('aria-expanded'), 'true', '重画后「清单」还标着开着');
  list().fire('click');
  assert.equal(panel.hidden, true);
  assert.equal(list().getAttribute('aria-expanded'), 'false');
  list().fire('click');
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
  await run('T.tasks = fixtureTasks; showView("flow"); views.flow.update()');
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

// ---------- 已完成的展开到图上 ----------
test('已完成的怎么排到图上：默认铺开最近做完的 12 张（按张算），一天一块、每小列最多 6 张，这一天更早的收成摞卡；点开整天、收回；按人每行最多 3 张高', () => {
  const { run } = flowHarness();
  // 都在页面那边算，拼成一句话拿回来比。时间用电脑本地的年月日时分来造，哪个时区跑都一样
  run(`
    const local = (d, h = 12, m = 0) => new Date(2026, 11, d, h, m).toISOString();
    const fin = (n, at, who = 'backend') => ({ id: 't' + n, status: 'done', who, statusSince: at });
    const many = (from, count, day, who) => Array.from({ length: count }, (_, i) => fin(from + i, local(day, 9 + Math.floor(i / 60), i % 60), who));
    // 每一天写成「日期 一共几件：摞 摞卡里几件 + 各小列几张」，用户点开的后面标「点开的」
    const cols = (tasks, opts) => doneColumns(tasks, opts).map((d) => (d.key.slice(5) || '没有日期') + ' ' + d.tasks.length + '：'
      + [d.piled.length ? '摞 ' + d.piled.length : '', d.cols.map((c) => c.length).join('|')].filter(Boolean).join(' + ') + (d.opened ? ' 点开的' : '')).join('；');
    const ids = (day) => day.cols.map((c) => c.map((t) => t.id).join(',')).join(' | ');
    const four = [...many(1, 4, 10), ...many(5, 5, 17), ...many(10, 7, 18), ...many(17, 6, 19)];
    const today = '2026-12-19';
  `);
  assert.equal(run('[DONE_RECENT, DONE_PER, DONE_PER_LANE].join()'), '12,6,3');
  // 正好 12 张：全铺开，两小列各 6 张；前一天的整天收成一张摞卡
  assert.equal(run('cols(many(1, 12, 19))'), '12-19 12：6|6');
  assert.equal(run('cols([...many(1, 3, 18), ...many(4, 12, 19)])'), '12-18 3：摞 3；12-19 12：6|6');
  // 一天超过 12 张：只铺开最近 12 张，这一天更早的收成摞卡（「今天更早的 33 件」）
  assert.equal(run('cols(many(1, 45, 19))'), '12-19 45：摞 33 + 6|6');
  assert.equal(run('doneColumns(many(1, 45, 19))[0].piled.map((t) => t.id).join()'), Array.from({ length: 33 }, (_, i) => 't' + (i + 1)).join(), '摞卡里是这一天最早的那些');
  // 跨天凑满 12 张：最近一天 6 张不够，再往前一天取最近的 6 张，剩下 1 张进摞卡；更早的整天都是摞卡
  assert.equal(run('cols(four)'), '12-10 4：摞 4；12-17 5：摞 5；12-18 7：摞 1 + 6；12-19 6：6');
  assert.equal(run('doneColumns(four).map((d) => d.recent).join()'), '0,0,6,6');
  assert.equal(run('cols([...many(1, 10, 17), ...many(11, 4, 18), ...many(15, 5, 19)])'), '12-17 10：摞 7 + 3；12-18 4：4；12-19 5：5', '跨三天');
  assert.equal(run('cols([...many(1, 2, 18), ...many(3, 3, 19)])'), '12-18 2：2；12-19 3：3', '一共不到 12 张，全铺开');
  assert.equal(run('cols([])'), '');
  // 点开整天：这一天全部铺开（45 件就是 8 小列），别的天还按上面的规矩
  assert.equal(run('cols(many(1, 45, 19), { open: new Set([today]) })'), '12-19 45：3|6|6|6|6|6|6|6 点开的');
  assert.equal(run("cols(four, { open: new Set(['2026-12-10', '2026-12-18']) })"), '12-10 4：4 点开的；12-17 5：摞 5；12-18 7：1|6 点开的；12-19 6：6');
  // 收回（从点开的里面去掉）就回到默认的样子；本来就全在那 12 张里的一天，点不点开都一样，不算点开的
  assert.equal(run('cols(four, { open: new Set() })'), run('cols(four)'));
  assert.equal(run('cols(four, { open: new Set([today]) })'), run('cols(four)'));
  // 每小列 6 张的分法：从早到晚先从上到下、再从左到右，零头在最左一小列，最右一小列是最新的 6 张
  assert.equal(run('ids(doneColumns(many(1, 15, 19), { open: new Set([today]) })[0])'), 't1,t2,t3 | t4,t5,t6,t7,t8,t9 | t10,t11,t12,t13,t14,t15');
  assert.equal(run('ids(doneColumns(many(1, 15, 19))[0])'), 't4,t5,t6,t7,t8,t9 | t10,t11,t12,t13,t14,t15', '整天铺开前后，右边这两小列是同样的卡');
  assert.equal(run('ids(doneColumns(many(1, 7, 19))[0])'), 't1 | t2,t3,t4,t5,t6,t7');
  assert.equal(run('cols(many(1, 6, 19), { per: 4 })'), '12-19 6：2|4', '每小列几张可以改');
  // 按人看：每一行自己排，一行里同一天最多 3 张高，多了往右排；各行都往右靠齐（卡少的也挨着「正在做」）。
  // 后端大师 7 张、前端大师 2 张、项目经理 1 张 → 三小列，每一小列里写「后端/前端/项目经理」各几张
  run("const mixed = [...many(1, 7, 19, 'backend'), ...many(8, 2, 19, 'frontend'), ...many(10, 1, 19, 'pm')];");
  assert.equal(run("doneColumns(mixed, { per: DONE_PER_LANE, lane: (t) => t.who })[0].cols.map((c) => ['backend', 'frontend', 'pm'].map((w) => c.filter((t) => t.who === w).length).join('/')).join(' | ')"),
    '1/0/0 | 3/0/0 | 3/2/1');
  assert.equal(run("doneColumns(mixed, { per: DONE_PER_LANE, lane: (t) => t.who })[0].cols.map((c) => c.filter((t) => t.who === 'backend').map((t) => t.id).join(',')).join(' | ')"),
    't1 | t2,t3,t4 | t5,t6,t7');
  assert.equal(run('cols(mixed)'), '12-19 10：4|6', '按进度看同样这 10 张是两小列');
  // 跨午夜：23:59 和 00:01 只差两分钟，也是两天
  assert.equal(run('doneDayKey(local(20, 23, 59))'), '2026-12-20');
  assert.equal(run('cols([fin(1, local(20, 23, 59)), fin(2, local(21, 0, 1))])'), '12-20 1：1；12-21 1：1');
  // 没有完成时间的归到最早的一块；没记 statusSince 的退到 updated、created
  assert.equal(run("cols([{ id: 't99', status: 'done' }, ...many(1, 12, 19)])"), '没有日期 1：摞 1；12-19 12：6|6');
  assert.equal(run("cols([{ id: 't1', status: 'done', updated: local(18) }, { id: 't2', status: 'done', created: local(17) }])"), '12-17 1：1；12-18 1：1');
  assert.equal(run("doneDayKey(undefined) + '|' + doneDayKey('乱写的')"), '|');
  // 一天里从早到晚，同一刻的按任务号
  assert.equal(run("doneColumns([fin(3, local(19, 15)), fin(2, local(19, 9)), fin(1, local(19, 9))])[0].tasks.map((t) => t.id).join()"), 't1,t2,t3');
  // 列头和摞卡上的日期：按本地日期算今天、昨天，不按 24 小时
  run('const at = (y, m, d, h = 9, min = 0) => new Date(y, m - 1, d, h, min).getTime();');
  assert.equal(run("['2026-12-21', '2026-12-20', '2026-12-19', ''].map((k) => doneDayLabel(k, at(2026, 12, 21, 0, 5))).join()"), '今天,昨天,12 月 19 日,时间未知');
  assert.equal(run("doneDayAge('2026-12-20', at(2026, 12, 21, 0, 5))"), 1, '6 分钟前做完的，过了半夜也算昨天');
  assert.equal(run("doneDayLabel('2026-12-30', at(2027, 1, 5))"), '12 月 30 日', '刚跨年的不带年份');
  assert.equal(run("doneDayLabel('2026-12-19', at(2027, 12, 21))"), '2026 年 12 月 19 日', '隔了一年的带上年份');
});

// 甲：12-10 做完 3 件（t1 到 t3），12-18 做完 8 件（t4 到 t11，t4 等 t1），12-19 做完 5 件（t12 到 t16，t12 等 t4）；
// t17 正在做（等 t12），t18 等 t17。默认铺开最近做完的 12 张：12-19 的 5 张（一小列）和 12-18 最近的 7 张（t5 到 t11，两小列：t5 一张、t6 到 t11 六张）；
// 12-18 最早的 t4 收成这一块最左边的摞卡（「更早的 1 件」），12-10 整天是一张摞卡
const DONE_FIXTURE = `
  const fin = (n, day, after = [], who = 'backend') => ({ ...task(n, 'done', after, who), statusSince: new Date(2026, 11, day, 12, n).toISOString() });
  T.tasks = [
    ...[1, 2, 3].map((n) => fin(n, 10)),
    ...[4, 5, 6, 7, 8, 9, 10, 11].map((n) => fin(n, 18, n === 4 ? [1] : [])),
    ...[12, 13, 14, 15, 16].map((n) => fin(n, 19, n === 12 ? [4] : [])),
    task(17, 'doing', [12], 'pm'), task(18, 'todo', [17]),
  ];
  showView('flow'); views.flow.update()`;
// 画布上的横坐标落在屏幕上的哪里
const screenX = (world, el) => {
  const [, tx, k] = world.style.transform.match(/translate\((-?[\d.]+)px, -?[\d.]+px\) scale\((.+)\)/);
  return Number(tx) + parseFloat(el.style.left) * Number(k);
};

test('已完成的展开到图上：一天一块排在正在做左边，最近做完的 12 张铺开、挨着正在做，更早的收成摞卡，线连得上，停在卡上整条链点亮，展开状态记得住', async () => {
  const { run, $, doc, textOf, localStore } = flowHarness();
  await run(DONE_FIXTURE);
  const world = $('flowWorld');
  const nodes = $('flowNodes');
  const edges = $('flowEdges');
  const node = (n) => nodes.querySelector(`[data-id="t${n}"]`);
  const left = (el) => parseFloat(el.style.left);
  const top = (el) => parseFloat(el.style.top);
  // 收起时和以前一样：只画没完成的
  assert.equal(nodes.children.length, 2);
  const card = world.querySelector('.flow-done');
  const bar = $('flowCanvas').querySelector('.flow-donebar');
  card.querySelector('.done-open').fire('click');
  assert.equal(localStore.getItem('zk.flowDone'), 'open');
  assert.deepEqual([card.hidden, bar.hidden], [true, false], '窄卡换成左下角的小横条');
  assert.equal(textOf(bar), '已完成 16 收起 清单');
  assert.deepEqual(bar.querySelectorAll('button').map((b) => [b.getAttribute('aria-expanded'), b.getAttribute('aria-label')]),
    [['true', '已完成 16 件，收起'], ['false', '已完成 16 件，清单']]);
  assert.equal(doc.activeElement, bar.querySelector('.done-open'), '键盘焦点跟到「收起」上');
  // 页面里的先后（键盘走的先后）：更早那天的摞卡 → 12-18 这一块（先是「更早的」摞卡，再是铺开的 7 张）→ 12-19 的 5 张 → 没完成的
  assert.deepEqual(nodes.children.map((n) => n.dataset.id),
    ['day:2026-12-10', 'day:2026-12-18', 't5', 't6', 't7', 't8', 't9', 't10', 't11', 't12', 't13', 't14', 't15', 't16', 't17', 't18']);
  assert.equal(nodes.querySelectorAll('.past').length, 12, '默认铺开最近做完的 12 张');
  const [old, earlier] = nodes.querySelectorAll('.done-stack');
  assert.deepEqual([old.tagName, old.getAttribute('aria-expanded')], ['BUTTON', 'false']);
  assert.match(old.getAttribute('aria-label'), / 3 件，铺开这一天$/);
  assert.doesNotMatch(old.getAttribute('aria-label'), /更早的/);
  assert.match(textOf(old), /3 件$/);
  assert.equal(old.querySelectorAll('.av').length, 1, '摞卡上是做这几件的负责人，一个人只画一个头像');
  // 12-18 一共 8 件，只有最近 7 张在那 12 张里：最早的 1 件收成这一块最左边的摞卡，写「更早的 1 件」
  assert.deepEqual([earlier.tagName, earlier.getAttribute('aria-expanded'), earlier.dataset.keep], ['BUTTON', 'false', 'stack:2026-12-18']);
  assert.match(earlier.getAttribute('aria-label'), /更早的 1 件，铺开这一天$/);
  assert.match(textOf(earlier), /更早的 1 件$/);
  // 块头：铺开的两天各一个，写这一天一共几件（铺开的加摞卡里的）；不是用户点开的，没有「收回」；后面是原来的列头
  const heads = world.querySelectorAll('.col-head');
  assert.deepEqual(heads.map((el) => textOf(el.querySelector('.col-count'))), ['8', '5', '1', '1']);
  assert.deepEqual(heads.slice(0, 2).map((el) => [el.tagName, el.querySelector('.col-fold'), el.getAttribute('aria-expanded')]), [['DIV', null, null], ['DIV', null, null]]);
  assert.deepEqual(heads.slice(0, 2).map((el) => el.classList.contains('span')), [true, false], '不止一列宽的那一块，块头下面的线画到这一块的右边');
  assert.deepEqual(world.querySelectorAll('.cn').slice(2).map(textOf), ['正在做', '接着做']);
  // 从左到右：更早那天的摞卡 → 12-18 这一块（「更早的」摞卡、两小列）→ 12-19 → 正在做 → 后面的
  const xs = [old, earlier, node(5), node(6), node(12), node(17), node(18)].map(left);
  assert.deepEqual(xs, [...new Set(xs)].sort((a, b) => a - b));
  // 零头在最左一小列，最右一小列是这一天最新的 6 张；一小列里从早到晚、自上而下
  assert.deepEqual([6, 7, 8, 9, 10, 11].map((n) => left(node(n))), Array(6).fill(left(node(6))));
  assert.ok(top(node(6)) < top(node(7)) && top(node(7)) < top(node(11)));
  assert.deepEqual([top(earlier), top(node(5)), top(node(12))], Array(3).fill(top(node(6))), '摞卡和每小列的第一张齐头');
  // 块头在这一块的最左边；同一天的两小列挨得近，块和块之间、和「正在做」之间留得宽
  assert.deepEqual([left(heads[0]), left(heads[1])], [left(earlier), left(node(12))]);
  const nodeW = parseFloat($('flowCanvas').style['--node-w']);
  const within = left(node(6)) - left(node(5)) - nodeW;
  const between = left(node(12)) - left(node(6)) - nodeW;
  assert.ok(within > 0 && within < between, '小列之间的空比块之间的窄');
  assert.equal(left(node(17)) - left(node(12)) - nodeW, between);
  // 已完成的卡安静：标题、负责人、小勾和完成时间；没有转圈、「等谁」、状态字样、任务号，也没有拉线的小圆点
  const past = node(12);
  assert.deepEqual([past.getAttribute('role'), past.getAttribute('tabindex')], ['button', '0']);
  assert.match(textOf(past), /^任务12 后端大师 /);
  assert.ok(past.querySelector('.done-at').querySelector('time'));
  for (const sel of ['.port', '.spin', '.wait', '.st-chip', '.id']) assert.equal(past.querySelector(sel), null, sel);
  // 线：摞卡→摞卡（t1→t4）、摞卡→t12（t4→t12）、t12→t17 淡一些、只能看；t17→t18 和以前一样点得中
  assert.equal(edges.querySelectorAll('.wire').length, 4);
  assert.equal(edges.querySelectorAll('.past').length, 3);
  assert.deepEqual(edges.querySelectorAll('.hit').map((p) => p.dataset.from + '>' + p.dataset.to), ['t17>t18']);
  // 停在做完的卡上：往前亮到两张摞卡，往后亮到没完成的
  past.fire('pointerenter');
  assert.equal(edges.querySelectorAll('.hot').length, 4);
  assert.ok(old.classList.contains('related') && earlier.classList.contains('related') && node(18).classList.contains('related'));
  assert.ok(node(5).classList.contains('dim'));
  past.fire('pointerleave');
  assert.equal(edges.querySelectorAll('.hot').length, 0);
  assert.ok(!old.classList.contains('related') && !old.classList.contains('dim'));
  // 停在没完成的卡上，一样往回亮到做完的
  node(18).fire('pointerenter');
  assert.equal(edges.querySelectorAll('.hot').length, 4);
  node(18).fire('pointerleave');
  // 点「展开」的那一下：「正在做」和它左边最近的两小列都在窗口里（窗口宽 800），再早的往左拖着看
  for (const el of [node(11), node(12), heads[2]]) assert.ok(screenX(world, el) >= 0 && screenX(world, el) + nodeW <= 800, el.dataset.id || textOf(el));
  assert.ok(screenX(world, node(5)) < 0);
  const opened = world.style.transform;
  // 做完的卡上写几点做完的（哪一天块头上写着），不是今天的也一样，同一天里看得出先后
  assert.deepEqual([5, 11, 12].map((n) => textOf(node(n).querySelector('time'))), ['12:05', '12:11', '12:12']);
  // 回车打开右边的面板
  node(13).fire('keydown', { key: 'Enter' });
  assert.deepEqual([$('flowPanel').hidden, $('flowPanel').dataset.id], [false, 't13']);
  assert.ok(node(13).classList.contains('sel'));

  // 下次打开还是展开的，停的地方和刚点完「展开到图上」一样：不用自己往左拖，最近做完的就在「正在做」左边
  const again = flowHarness({ local: { 'zk.flowDone': localStore.getItem('zk.flowDone') } });
  await again.run(DONE_FIXTURE);
  const world2 = again.$('flowWorld');
  assert.equal(again.$('flowNodes').querySelectorAll('.past').length, 12);
  assert.equal(world2.style.transform, opened);
  assert.match(textOf(again.$('flowNodes').querySelector('[data-id="t17"]')), /任务17 项目经理/);

  // 收起：回到窄卡，和以前一样只画没完成的
  bar.querySelector('.done-open').fire('click');
  assert.equal(localStore.getItem('zk.flowDone'), 'closed');
  assert.deepEqual([card.hidden, bar.hidden], [false, true]);
  assert.equal(nodes.children.length, 2);
  assert.equal(world.querySelectorAll('.col-head').length, 2);
  assert.equal(edges.querySelectorAll('.wire').length, 1);
  assert.equal(doc.activeElement, card.querySelector('.done-open'));
  assert.match(world.style.transform, /^translate\(12px, /, '窄卡回到窗口最左边');
});

test('点摞卡整天铺开、点块头收回到默认的样子；自动刷新不冲掉铺开了哪几天、视图位置和键盘焦点', async () => {
  const { run, $, doc, textOf } = flowHarness({ local: { 'zk.flowDone': 'open' } });
  await run(DONE_FIXTURE);
  const world = $('flowWorld');
  const nodes = $('flowNodes');
  const node = (n) => nodes.querySelector(`[data-id="t${n}"]`);
  const left = (el) => parseFloat(el.style.left);
  const top = (el) => parseFloat(el.style.top);
  const stack = (day) => nodes.querySelectorAll('.done-stack').find((el) => el.dataset.keep === `stack:2026-12-${day}`);
  // 用户点开的那一天，块头才是按钮（带着 data-keep）
  const head = (day) => world.querySelectorAll('.col-head').find((el) => el.dataset.keep === `day:2026-12-${day}`);
  const refresh = (n) => run(`T.tasks.find((t) => t.id === 't18').title = '改了 ${n}'; views.flow.update()`);
  assert.ok(stack(10) && stack(18) && !head(18) && !head(19), '默认没有哪一天是点开的');
  // 往左拖一点，12-18「更早的」那张摞卡进到窗口里。点它：这一天 8 件整天铺开（零头 2 张在最左一小列，后面一小列 6 张），这一块留在原地，焦点落到块头上
  $('flowCanvas').fire('wheel', { deltaX: -400, deltaY: 0 });
  const stackAt = screenX(world, stack(18));
  assert.ok(stackAt >= 12 && stackAt < 600);
  stack(18).fire('click');
  assert.ok(!stack(18) && stack(10), '别的天不受影响');
  assert.equal(nodes.querySelectorAll('.past').length, 13);
  assert.deepEqual([head(18).tagName, head(18).getAttribute('aria-expanded'), textOf(head(18).querySelector('.col-fold'))], ['BUTTON', 'true', '收回']);
  assert.match(head(18).getAttribute('aria-label'), / 8 件，收回这一天$/);
  assert.equal(screenX(world, head(18)), stackAt);
  assert.equal(doc.activeElement, head(18));
  assert.deepEqual([left(node(4)), left(node(5))], [left(head(18)), left(head(18))]);
  assert.ok(top(node(4)) < top(node(5)), '更早的在上面');
  assert.deepEqual([6, 7, 8, 9, 10, 11].map((n) => left(node(n))), Array(6).fill(left(node(11))));
  assert.ok(left(node(5)) < left(node(6)) && left(node(11)) < left(node(12)));
  // 自动刷新（任务有变化就整张重画）。键盘焦点还在块头上，人已经拖到别处去看了（块头出了窗口）：焦点放回块头，视图不许被拉回去
  $('flowCanvas').fire('wheel', { deltaX: -200, deltaY: 40 });
  const moved = world.style.transform;
  const oldHead = head(18);
  await refresh(1);
  assert.match(textOf(node(18)), /改了 1/);
  assert.equal(nodes.querySelectorAll('.past').length, 13, '点开的那一天还铺着');
  assert.equal(world.style.transform, moved, '视图没动');
  assert.ok(head(18) !== oldHead && doc.activeElement === head(18), '块头是重画出来的新按钮，焦点还在它上面');
  // 点块头：收回到默认的样子（最近那 7 张留着，最早的 1 件回到摞卡），这一块还在原地，焦点落到摞卡上；连着 t4 的线改连到摞卡上
  const headAt = screenX(world, head(18));
  head(18).fire('click');
  assert.ok(!head(18));
  assert.match(stack(18).getAttribute('aria-label'), /更早的 1 件，铺开这一天$/);
  assert.equal(screenX(world, stack(18)), headAt);
  assert.equal(nodes.querySelectorAll('.past').length, 12);
  assert.ok(!node(4) && left(node(5)) < left(node(6)));
  assert.equal(doc.activeElement, stack(18));
  assert.equal($('flowEdges').querySelectorAll('.past').length, 3, '摞卡→摞卡、摞卡→t12、t12→t17');
  // 焦点在摞卡上、人拖到几屏以下去看了：自动刷新一样不把视图拉回摞卡
  $('flowCanvas').fire('wheel', { deltaX: 0, deltaY: 500 });
  const below = world.style.transform;
  await refresh(2);
  assert.ok(!head(18) && stack(18), '收回以后也记着');
  assert.equal(doc.activeElement, stack(18));
  assert.equal(world.style.transform, below);
  $('flowCanvas').fire('wheel', { deltaX: 0, deltaY: -500 });
  // 点更早那天的摞卡：整天不在最近 12 张里的一天也能铺开，点块头整天收回成摞卡
  stack(10).fire('click');
  assert.ok(!stack(10) && node(1) && node(3));
  assert.equal(nodes.querySelectorAll('.past').length, 15);
  assert.match(head(10).getAttribute('aria-label'), / 3 件，收回这一天$/);
  assert.ok(left(head(10)) < left(stack(18)), '铺开在它自己的日期上，比它新的在右边');
  assert.equal($('flowEdges').querySelectorAll('.past').length, 3, 't1→摞卡、摞卡→t12、t12→t17');
  await refresh(3);
  assert.ok(head(10) && node(1), '点开的那一天还铺着');
  // 焦点停在一张做完的卡上，重画后还在它上面
  node(6).focus();
  await refresh(4);
  assert.equal(doc.activeElement, node(6));
  // 「正在做」在窗口里的时候又做完一件（12-20）：最近 12 张往后挪一张，12-18 只剩 6 张铺着、「更早的」变成 2 件；
  // 没完成的各列在屏幕上不动，用户点开的那一天照旧
  $('flowCanvas').fire('wheel', { deltaX: 600, deltaY: 0 });
  assert.ok(screenX(world, node(17)) > 0 && screenX(world, node(17)) < 800);
  const at18 = screenX(world, node(18));
  await run("T.tasks.push({ ...task(30, 'done'), statusSince: new Date(2026, 11, 20, 12).toISOString() }); views.flow.update()");
  assert.ok(left(node(16)) < left(node(30)) && left(node(30)) < left(node(17)), '新的一天成了挨着正在做的一块');
  assert.equal(screenX(world, node(18)), at18);
  assert.match(stack(18).getAttribute('aria-label'), /更早的 2 件，铺开这一天$/);
  assert.ok(!node(5) && node(6));
  assert.ok(head(10) && node(1));
  // 正在左边看更早几天（「正在做」那一列在窗口右边外面）时又做完一件（12-21，多出一块）：视图不动，眼前的卡留在原地，不横着滑走
  $('flowCanvas').fire('wheel', { deltaX: -700, deltaY: 0 });
  assert.ok(screenX(world, node(17)) >= 800);
  const looking = world.style.transform;
  const at1 = screenX(world, node(1));
  const x17 = left(node(17));
  await run("T.tasks.push({ ...task(31, 'done'), statusSince: new Date(2026, 11, 21, 12).toISOString() }); views.flow.update()");
  assert.ok(left(node(17)) > x17, '没完成的各列在画布上往右让了一块');
  assert.equal(world.style.transform, looking);
  assert.equal(screenX(world, node(1)), at1);
  assert.match(stack(18).getAttribute('aria-label'), /更早的 3 件，铺开这一天$/);
  // 反过来，正拖到后面几列在看（「正在做」在窗口左边外面）时又做完一件（12-22）：没完成的各列照旧在屏幕上不动
  $('flowCanvas').fire('wheel', { deltaX: 1700, deltaY: 0 });
  assert.ok(screenX(world, node(17)) + 208 < 0);
  const at18b = screenX(world, node(18));
  await run("T.tasks.push({ ...task(32, 'done'), statusSince: new Date(2026, 11, 22, 12).toISOString() }); views.flow.update()");
  assert.equal(screenX(world, node(18)), at18b);
  head(10).fire('click');
  assert.ok(stack(10) && !head(10) && !node(1));
  assert.doesNotMatch(stack(10).getAttribute('aria-label'), /更早的/);
  stack(10).fire('click');
  // 换一个项目再回来：点开的那几天不带过去，回到默认
  assert.ok(head(10));
  await run("S.projects.push({ name: '乙', state: 'idle' }); current = '乙'; T = { project: '乙', type: 'code', tasks: T.tasks }; views.flow.update()");
  assert.ok(!head(10) && stack(10) && stack(18));
});

test('没展开时窄卡上最近做完的 3 行各是一个按钮：点了直接看那件任务；键盘走到窄卡上窄卡回到窗口里，自动刷新重画后焦点还在、视野不被拉回去', async () => {
  const { run, $, doc } = flowHarness();
  await run(DONE_FIXTURE);
  const world = $('flowWorld');
  const canvas = $('flowCanvas');
  const card = world.querySelector('.flow-done');
  const rows = () => card.querySelectorAll('.done-preview');
  let times = 0;
  const refresh = () => run(`T.tasks.find((t) => t.id === 't18').title = '改了 ${++times}'; views.flow.update()`);
  // 最近做完的三件（t16、t15、t14）各是一个按钮，读屏念得出是哪件、谁做的
  assert.deepEqual(rows().map((b) => [b.tagName, b.getAttribute('aria-label'), b.dataset.keep]),
    [['BUTTON', '任务16，后端大师，看详情', 'row:t16'], ['BUTTON', '任务15，后端大师，看详情', 'row:t15'], ['BUTTON', '任务14，后端大师，看详情', 'row:t14']]);
  // 键盘走到窄卡上的按钮：窄卡不在窗口里就带回来
  const home = world.style.transform;
  canvas.fire('wheel', { deltaX: 400, deltaY: 300 });
  assert.notEqual(world.style.transform, home);
  rows()[0].focus();
  assert.equal(world.style.transform, home);
  // 焦点留在按钮上，人拖到别处去看了；任务有变化、窄卡重画了一遍：焦点放回新画的那个按钮，视野不许被拉回窄卡。
  // 最近做完的那一行、「展开到图上」、「清单」都一样
  for (const pick of [() => rows()[0], () => card.querySelector('.done-open'), () => card.querySelector('.done-listbtn')]) {
    pick().focus();
    canvas.fire('wheel', { deltaX: 400, deltaY: 300 });
    const moved = world.style.transform;
    const old = pick();
    await refresh();
    assert.ok(pick() !== old && doc.activeElement === pick(), '重画出来的是新按钮，焦点在它上面');
    assert.equal(world.style.transform, moved);
  }
  // 点一行：直接打开那件任务；面板开着再点另一行，换成那一件，面板不关
  rows()[1].fire('click');
  assert.deepEqual([$('flowPanel').hidden, $('flowPanel').dataset.id], [false, 't15']);
  rows()[2].fire('click');
  assert.deepEqual([$('flowPanel').hidden, $('flowPanel').dataset.id], [false, 't14']);
});

test('已完成的卡只读：拖不动（按住拖的是画布）、没有拉线的小圆点、线连不上去、不进冻结；点一下照样看详情', async () => {
  const posts = [];
  const { run, $, doc, ctx, textOf } = flowHarness({ local: { 'zk.flowGroup': 'person', 'zk.flowDone': 'open' } });
  const flush = () => new Promise((r) => setImmediate(r));
  const canvas = $('flowCanvas');
  canvas.setPointerCapture = () => {};
  ctx.requestAnimationFrame = () => 1;
  ctx.fetch = async (url, { body } = {}) => {
    if (body) posts.push([url.split('/').at(-1), JSON.parse(body)]);
    return { ok: true, json: async () => ({ events: [], context: [] }) };
  };
  await run(`T.tasks = [{ ...task(1, 'done', [], 'backend'), statusSince: new Date(2026, 11, 19, 12).toISOString() },
    task(2, 'doing', [1], 'pm'), task(3, 'todo', [], 'frontend'), task(4, 'todo', [3], 'frontend')];
    showView('flow'); views.flow.update()`);
  const world = $('flowWorld');
  const node = (id) => $('flowNodes').querySelector(`[data-id="${id}"]`);
  // 按人：已完成的卡落在负责人那一行；手上有活的人排上面，只有做完的活的人排下面
  const lanes = $('flowLanes').children;
  assert.deepEqual(lanes.map((l) => l.dataset.lane), ['pm', 'frontend', 'backend']);
  const top = parseFloat(node('t1').style.top);
  assert.ok(top > parseFloat(lanes[2].style.top) && top < parseFloat(lanes[2].style.top) + parseFloat(lanes[2].style.height));
  // 拖到别人那一行：不出现落点，不改派，动的是画布
  const pointer = { clientX: 200, clientY: 90, button: 0, pointerId: 1 };
  const drop = { ...pointer, clientY: 12 + parseFloat(lanes[0].style.top) + 30 };
  const before = world.style.transform;
  const [, tx0, ty0, k0] = before.match(/translate\((-?[\d.]+)px, (-?[\d.]+)px\) scale\((.+)\)/);
  node('t1').fire('pointerdown', pointer);
  // 鼠标按下的同时，浏览器把焦点给了这张卡：不许为了让它露全去挪视图（它在下面那一行，露不全），不然和拖动打架
  node('t1').focus();
  assert.equal(doc.activeElement, node('t1'));
  assert.equal(world.style.transform, before, '按下那一下视图不动');
  assert.ok(node('t3').classList.contains('dim'), '按着的时候它那条链亮着');
  canvas.fire('pointermove', drop);
  assert.equal(lanes.filter((l) => l.classList.contains('drop')).length, 0);
  assert.ok(!node('t1').classList.contains('dragging') && !node('t1').style.transform);
  assert.equal(world.style.transform, `translate(${Number(tx0)}px, ${Number(ty0) + drop.clientY - pointer.clientY}px) scale(${k0})`, '视图只跟着鼠标走');
  canvas.fire('pointerup', drop);
  // 松手：焦点从这张卡上拿掉，整张图不再一直是淡的
  assert.equal(doc.activeElement, null);
  assert.equal($('flowNodes').querySelectorAll('.dim').length, 0);
  assert.equal($('flowNodes').querySelectorAll('.related').length, 0);
  await flush();
  assert.equal(posts.length, 0);
  assert.equal($('flowPanel').hidden, true, '拖过就不算点开');
  // 没有拉线的小圆点；从别的卡拉线过来也连不上
  assert.equal(node('t1').querySelector('.port'), null);
  assert.equal(node('t2').querySelectorAll('.port').length, 2);
  doc.elementFromPoint = () => node('t1');
  node('t3').querySelector('.port.out').fire('pointerdown', pointer);
  assert.equal(canvas.querySelector('.link-tip').textContent, '已经做完了');
  assert.ok(node('t1').classList.contains('nolink'));
  canvas.fire('pointerup', pointer);
  await flush();
  assert.equal(posts.length, 0);
  // 连着已完成的线点不中、断不开
  assert.deepEqual($('flowEdges').querySelectorAll('.hit').map((p) => p.dataset.from + '>' + p.dataset.to), ['t3>t4']);
  // 已完成那一块的块头只写日期和件数，没有冻结菜单；不是用户点开的，也没有「收回」
  const dayHead = world.querySelectorAll('.col-head')[0];
  assert.deepEqual([dayHead.tagName, dayHead.classList.contains('past'), textOf(dayHead.querySelector('.col-count'))], ['DIV', true, '1']);
  assert.equal(dayHead.querySelector('.col-more'), null);
  assert.equal(dayHead.querySelector('.col-fold'), null);
  // 按住没拖动就是点开
  node('t1').fire('pointerdown', pointer);
  canvas.fire('pointerup', pointer);
  assert.deepEqual([$('flowPanel').hidden, $('flowPanel').dataset.id], [false, 't1']);
  assert.equal(posts.length, 0);
});

test('按人看已完成的：一行里同一天的卡最多摞 3 张高，多了往右排、都往右靠齐；摞卡单独占最上面一条，行高不被撑高', async () => {
  const { run, $, textOf } = flowHarness({ local: { 'zk.flowGroup': 'person', 'zk.flowDone': 'open' } });
  // 12-18 后端大师做完 4 件（t1 到 t4）；12-19 后端大师做完 7 件（t5 到 t11）、前端大师做完 2 件（t12、t13）；项目经理的 t20 正在做，前端大师的 t21 待开始。
  // 一共 13 件，最近 12 张铺开，12-18 最早的 t1 收成「更早的 1 件」
  await run(`const fin = (n, day, who) => ({ ...task(n, 'done', [], who), statusSince: new Date(2026, 11, day, 12, n).toISOString() });
    T.tasks = [...[1, 2, 3, 4].map((n) => fin(n, 18, 'backend')), ...[5, 6, 7, 8, 9, 10, 11].map((n) => fin(n, 19, 'backend')), ...[12, 13].map((n) => fin(n, 19, 'frontend')),
      task(20, 'doing', [], 'pm'), task(21, 'todo', [], 'frontend')];
    showView('flow'); views.flow.update()`);
  const world = $('flowWorld');
  const nodes = $('flowNodes');
  const node = (n) => nodes.querySelector(`[data-id="t${n}"]`);
  const left = (el) => parseFloat(el.style.left);
  const top = (el) => parseFloat(el.style.top);
  const lanes = () => $('flowLanes').children;
  const lane = (key) => lanes().find((l) => l.dataset.lane === key);
  const inLane = (el, key) => top(el) > top(lane(key)) && top(el) < top(lane(key)) + parseFloat(lane(key).style.height);
  // 手上有活的人排上面，只有做完的活的人排下面
  assert.deepEqual(lanes().map((l) => l.dataset.lane), ['pm', 'frontend', 'backend']);
  assert.equal(nodes.querySelectorAll('.past').length, 12);
  // 后端大师那一行：12-19 的 7 张分成三小列（1、3、3），一小列最多摞 3 张高，从早到晚先从上到下、再从左到右
  assert.ok(left(node(5)) < left(node(6)) && left(node(6)) < left(node(9)));
  assert.deepEqual([6, 7, 8].map((n) => left(node(n))), Array(3).fill(left(node(6))));
  assert.deepEqual([9, 10, 11].map((n) => left(node(n))), Array(3).fill(left(node(9))));
  assert.ok(top(node(9)) < top(node(10)) && top(node(10)) < top(node(11)));
  assert.equal(top(node(5)), top(node(6)), '每小列都从这一行的顶上排起');
  for (const n of [2, 3, 4, 5, 6, 7, 8, 9, 10, 11]) assert.ok(inLane(node(n), 'backend'), 't' + n);
  // 前端大师只有 2 张，也挨着最右一小列（离「正在做」最近），落在自己那一行，和这一行没完成的卡齐头
  assert.deepEqual([left(node(12)), left(node(13))], [left(node(9)), left(node(9))]);
  assert.ok(inLane(node(12), 'frontend') && inLane(node(13), 'frontend') && top(node(12)) < top(node(13)));
  assert.equal(top(node(12)), top(node(21)));
  // 行高只有 3 张卡那么高（测试台里每张卡高 600）
  const tall = parseFloat(lane('backend').style.height);
  assert.ok(tall >= 3 * 600 && tall < 4 * 600, String(tall));
  // 同一天的几小列挨得近，块和块之间留得宽
  const nodeW = parseFloat($('flowCanvas').style['--node-w']);
  const within = left(node(6)) - left(node(5)) - nodeW;
  assert.ok(within > 0 && within < left(node(5)) - left(node(2)) - nodeW);
  // 「更早的」那张摞卡在这一块的最左边，单独占泳道上方一条，不挤进各人的行里
  const pile = nodes.querySelector('.done-stack');
  assert.match(pile.getAttribute('aria-label'), /更早的 1 件，铺开这一天$/);
  assert.ok(left(pile) < left(node(2)));
  const firstTop = top(lanes()[0]);
  assert.ok(top(pile) + pile.offsetHeight <= firstTop, '摞卡在第一行上面');
  const heads = world.querySelectorAll('.col-head');
  assert.deepEqual(heads.slice(0, 2).map((el) => textOf(el.querySelector('.col-count'))), ['4', '9']);
  assert.equal(left(heads[0]), left(pile));
  // 打开时窗口放不下 12-19 这一块的三小列，头两小列滑到了职位名片底下：块头跟着视野走，贴在名片的右边
  assert.ok(screenX(world, heads[1]) < 0);
  assert.equal(screenX(world, heads[1]) + parseFloat(heads[1].style['--day-dx']), parseFloat($('flowCanvas').style['--label-w']));
  // 点摞卡：12-18 整天铺开，后端大师那一行 4 张分成两小列（1、3）；没有摞卡了，泳道上方那一条让出来
  pile.fire('click');
  assert.equal(nodes.querySelector('.done-stack'), null);
  assert.ok(left(node(1)) < left(node(2)) && inLane(node(1), 'backend'));
  assert.deepEqual([2, 3, 4].map((n) => left(node(n))), Array(3).fill(left(node(2))));
  assert.ok(top(lanes()[0]) < firstTop);
  // 点块头收回：回到默认的样子
  world.querySelectorAll('.col-head').find((el) => el.dataset.keep === 'day:2026-12-18').fire('click');
  assert.ok(nodes.querySelector('.done-stack') && !node(1));
  assert.equal(top(lanes()[0]), firstTop);
  assert.deepEqual(lanes().map((l) => l.dataset.lane), ['pm', 'frontend', 'backend']);
});

test('都做完了也能展开：做完的铺在图上，原来正在做的位置留着「智能加任务」，照样能拖着看', async () => {
  const { run, $, textOf } = flowHarness();
  await run(`T.tasks = Array.from({ length: 5 }, (_, i) => ({ ...task(i + 1, 'done', i ? [i] : []), statusSince: new Date(2026, 11, 19, 12, i).toISOString() }));
    showView('flow'); views.flow.update()`);
  const world = $('flowWorld');
  assert.match(textOf($('flowEmpty')), /都做完了 智能加任务/);
  world.querySelector('.done-open').fire('click');
  assert.equal($('flowEmpty').hidden, true, '中间那张大卡让开');
  assert.equal($('flowNodes').querySelectorAll('.past').length, 5);
  assert.equal($('flowEdges').querySelectorAll('.past').length, 4, '同一天里前后连着的也画线');
  const tail = world.querySelector('.flow-allset');
  assert.equal(textOf(tail), '都做完了 智能加任务');
  assert.ok(parseFloat(tail.style.left) > parseFloat($('flowNodes').children[0].style.left));
  tail.querySelector('button').fire('click');
  assert.ok($('planDlg').open);
  const before = world.style.transform;
  $('flowCanvas').fire('wheel', { deltaX: 30, deltaY: 0 });
  assert.notEqual(world.style.transform, before);
  await run("MON.events.push({ t: Date.now(), event: 'stop' }); views.flow.update()");
  assert.notEqual(world.style.transform, before, '自动刷新不把视图拉回去');
  $('flowCanvas').querySelector('.flow-donebar .done-open').fire('click');
  assert.equal($('flowEmpty').hidden, false);
  assert.equal($('flowNodes').children.length, 0);
  assert.equal(world.querySelector('.flow-allset'), null);
});

// 12-19 一天做完 45 件（t1 到 t45），t46 正在做、t47 等它。默认：「更早的 33 件」那张摞卡、两小列各 6 张（t34 到 t39、t40 到 t45）
const BUSY_DAY = `T.tasks = Array.from({ length: 45 }, (_, i) => ({ ...task(i + 1, 'done'), statusSince: new Date(2026, 11, 19, 8 + Math.floor(i / 60), i % 60).toISOString() }));
  T.tasks.push(task(46, 'doing', [45], 'pm'), task(47, 'todo', [46]));
  showView('flow'); views.flow.update()`;
// 开一个窗口宽 width 的任务图，带几样看视野用的小工具。卡片横着占 [screenX, screenX + 卡宽 × 缩放]，摞卡比任务卡窄
async function flowView(data, { width = 800, local = { 'zk.flowDone': 'open' } } = {}) {
  const h = flowHarness({ local });
  const canvas = h.$('flowCanvas');
  canvas.getBoundingClientRect = () => ({ width, height: 600, left: 0, top: 0, right: width, bottom: 600 });
  await h.run(data);
  const world = h.$('flowWorld');
  const scale = () => Number(world.style.transform.match(/scale\((.+)\)/)[1]);
  const wide = (el) => parseFloat(canvas.style[el.classList.contains('done-stack') ? '--stack-w' : '--node-w']) * scale();
  return {
    ...h, world, canvas, scale,
    node: (n) => h.$('flowNodes').querySelector(`[data-id="t${n}"]`),
    stacks: () => h.$('flowNodes').querySelectorAll('.done-stack'),
    seen: (el) => screenX(world, el) >= 0 && screenX(world, el) + wide(el) <= width,
    off: (el) => screenX(world, el) < 0,
    fitAll: () => canvas.querySelector('.flow-zoom').querySelectorAll('button').find((b) => b.textContent === '看全部').fire('click'),
  };
}

test('「看全部」不缩到看不清：已完成的铺开得多、装不下时停在 45%，没完成的各列和它左边最近的那几小列留在窗口里', async () => {
  const a = await flowView(BUSY_DAY);
  const pile = a.stacks()[0];
  assert.match(pile.getAttribute('aria-label'), /更早的 33 件，铺开这一天$/);
  // 测试台里每张卡高 600，一小列 6 张就比窗口高得多：照旧的算法会缩到 13% 左右
  a.fitAll();
  assert.equal(a.scale(), 0.45);
  for (const el of [pile, a.node(34), a.node(45), a.node(46), a.node(47)]) assert.ok(a.seen(el), el.dataset.id);
  // 整天铺开（45 件是 8 小列）：横着也装不下了。没完成的两列都留着，再往左能带几小列带几小列，最早的那几小列拖着看
  pile.fire('click');
  assert.equal(new Set(a.$('flowNodes').querySelectorAll('.past').map((n) => n.style.left)).size, 8);
  a.fitAll();
  assert.equal(a.scale(), 0.45);
  for (const n of [45, 46, 47]) assert.ok(a.seen(a.node(n)), 't' + n);
  assert.ok(a.off(a.node(1)) && a.off(a.node(4)), '最早的两小列在窗口左边外面');

  // 装得下的时候照旧：铺开的已完成和没完成的一起放进窗口，不硬停在 45%
  const b = await flowView(`T.tasks = [{ ...task(1, 'done'), statusSince: new Date(2026, 11, 18, 12).toISOString() }, { ...task(2, 'done'), statusSince: new Date(2026, 11, 19, 12).toISOString() }, task(3, 'doing', [2], 'pm')];
    showView('flow'); views.flow.update()`);
  b.canvas.fire('wheel', { deltaX: 300, deltaY: 0 });
  assert.ok(b.off(b.node(1)));
  b.fitAll();
  assert.ok(b.scale() > 0.45 && b.scale() <= 1, String(b.scale()));
  for (const n of [1, 2, 3]) assert.ok(b.seen(b.node(n)), 't' + n);
});

test('「看全部」把更早几天的摞卡也放进来：放得下（不低于 45%）就算上，放不下照旧从最早铺开的那一块算起', async () => {
  // 12 月 1 日到 17 日每天做完一件（t1 到 t17），t18 正在做。最近 12 天各是一块（一张卡），最早 5 天各是一张摞卡
  const days = `T.tasks = Array.from({ length: 17 }, (_, i) => ({ ...task(i + 1, 'done'), statusSince: new Date(2026, 11, i + 1, 12).toISOString() }));
    T.tasks.push(task(18, 'doing', [], 'pm'));
    showView('flow'); views.flow.update()`;
  // 窗口够宽：5 张摞卡一起放进来，比 45% 大
  const wide = await flowView(days, { width: 2600 });
  assert.equal(wide.stacks().length, 5);
  wide.fitAll();
  assert.ok(wide.scale() > 0.45 && wide.scale() < 1, String(wide.scale()));
  for (const el of [...wide.stacks(), wide.node(6), wide.node(17), wide.node(18)]) assert.ok(wide.seen(el), el.dataset.id);
  // 窄一些：带上摞卡就要缩到 45% 以下，那就不带，从最早铺开的那一块（12 月 6 日）算起
  const mid = await flowView(days, { width: 1700 });
  mid.fitAll();
  assert.ok(mid.scale() > 0.45 && mid.scale() < 1, String(mid.scale()));
  for (const el of mid.stacks()) assert.ok(mid.off(el), el.dataset.id);
  for (const n of [6, 17, 18]) assert.ok(mid.seen(mid.node(n)), 't' + n);
  // 再窄：停在 45%，「正在做」留着，往左能带几块带几块
  const narrow = await flowView(days, { width: 1200 });
  narrow.fitAll();
  assert.equal(narrow.scale(), 0.45);
  assert.ok(narrow.seen(narrow.node(18)) && narrow.seen(narrow.node(17)) && narrow.off(narrow.node(6)));
  // 卡摞得高、已经停在 45% 的时候（测试台里每张卡高 600），横着放得下的摞卡也带上：最早那天的摞卡在窗口里
  const tall = await flowView(DONE_FIXTURE);
  tall.fitAll();
  assert.equal(tall.scale(), 0.45);
  assert.match(tall.stacks()[0].getAttribute('aria-label'), / 3 件，铺开这一天$/);
  for (const el of [...tall.stacks(), tall.node(5), tall.node(18)]) assert.ok(tall.seen(el), el.dataset.id);
});

test('展开以后的视野：最近这一块整块在窗口里，「更早的」摞卡和块头不被切掉；打开任务图时已经展开着也停在这；窗口窄放不下就少带，块头贴着窗口左边', async () => {
  const blockHead = (v) => v.world.querySelectorAll('.col-head').find((el) => el.classList.contains('past'));
  // 窗口宽 1000：今天这一块（摞卡加两小列）和「正在做」都放得下
  const open = await flowView(BUSY_DAY, { width: 1000 });
  for (const el of [open.stacks()[0], open.node(34), open.node(45), open.node(46)]) assert.ok(open.seen(el), el.dataset.id);
  assert.ok(screenX(open.world, blockHead(open)) >= 12, '块头在窗口里');
  assert.ok(!parseFloat(blockHead(open).style['--day-dx'] || 0), '块头在这一块的最左边，没有挪');
  // 没展开着打开、再点「展开到图上」：停在同一个地方
  const click = await flowView(BUSY_DAY, { width: 1000, local: {} });
  click.world.querySelector('.flow-done .done-open').fire('click');
  assert.equal(click.world.style.transform, open.world.style.transform);
  // 窗口宽 800：整块放不下，「正在做」和最近两小列留着，摞卡让到窗口左边外面一截；块头跟着视野走，贴在窗口左边（离左边 12）
  const tight = await flowView(BUSY_DAY);
  for (const el of [tight.node(34), tight.node(45), tight.node(46)]) assert.ok(tight.seen(el), el.dataset.id);
  assert.ok(tight.off(tight.stacks()[0]));
  assert.equal(screenX(tight.world, blockHead(tight)) + parseFloat(blockHead(tight).style['--day-dx']) * tight.scale(), 12);
});

test('一天整天铺开很宽时，块头跟着视野走：拖到右边几小列也看得到日期和「收回」，最远到最后一小列上面；这时点「收回」，这一块的最左边回到刚才块头在的地方', async () => {
  const v = await flowView(BUSY_DAY);
  const left = (el) => parseFloat(el.style.left);
  const head = () => v.world.querySelectorAll('.col-head').find((el) => el.dataset.keep === 'day:2026-12-19');
  // 块头现在在屏幕上的横坐标（跟着走过的算上）
  const headAt = () => screenX(v.world, head()) + parseFloat(head().style['--day-dx'] || 0) * v.scale();
  // 往左拖一点让摞卡进到窗口里，点它：45 件整天铺开成 8 小列，块头是带「收回」的按钮，还在这一块的最左边
  v.canvas.fire('wheel', { deltaX: -200, deltaY: 0 });
  v.stacks()[0].fire('click');
  assert.equal(new Set(v.$('flowNodes').querySelectorAll('.past').map((n) => n.style.left)).size, 8);
  assert.equal(head().tagName, 'BUTTON');
  assert.equal(headAt(), screenX(v.world, v.node(1)));
  // 往右拖过这一块的开头：块头贴在窗口左边（离左边 12）
  v.canvas.fire('wheel', { deltaX: 1000, deltaY: 0 });
  assert.ok(v.off(v.node(1)));
  assert.equal(headAt(), 12);
  // 拖过了这一块的结尾：块头停在最后一小列上面，不跟出这一块
  v.canvas.fire('wheel', { deltaX: 1000, deltaY: 0 });
  assert.equal(left(head()) + parseFloat(head().style['--day-dx']), left(v.node(45)));
  // 拖回来，块头又贴着窗口左边。点它收回：这一块窄回默认的样子，最左边的摞卡就在刚才块头在的地方，不用再往回找
  v.canvas.fire('wheel', { deltaX: -1000, deltaY: 0 });
  assert.equal(headAt(), 12);
  head().fire('click');
  assert.equal(v.$('flowNodes').querySelectorAll('.past').length, 12);
  assert.match(v.stacks()[0].getAttribute('aria-label'), /更早的 33 件，铺开这一天$/);
  assert.equal(screenX(v.world, v.stacks()[0]), 12);
  // 这一块没被拖出窗口左边时照旧：点摞卡、点块头，这一块都留在原地
  const at = screenX(v.world, v.stacks()[0]);
  v.canvas.fire('wheel', { deltaX: -100, deltaY: 0 });
  v.stacks()[0].fire('click');
  assert.equal(screenX(v.world, head()), at + 100);
  head().fire('click');
  assert.equal(screenX(v.world, v.stacks()[0]), at + 100);
});

test('收起、铺开、收回以后不会对着一块空白：视野里一张卡都没有，就回到「正在做」那一列', async () => {
  const { run, $, doc } = flowHarness({ local: { 'zk.flowDone': 'open' } });
  // 这里都是用鼠标点的：焦点落到的按钮不会自己把视图带过去（键盘按的会），要靠这条兜底
  doc.focusVisible = false;
  await run(DONE_FIXTURE);
  const world = $('flowWorld');
  const canvas = $('flowCanvas');
  const nodes = $('flowNodes');
  const dayHead = (day) => world.querySelectorAll('.col-head').find((el) => el.dataset.keep === `day:2026-12-${day}`);
  const stack = (day) => nodes.querySelectorAll('.done-stack').find((el) => el.dataset.keep === `stack:2026-12-${day}`);
  // 打开时停的地方：「正在做」那一列整列在窗口里（窗口宽 800），竖着在最上面
  const atDoing = () => {
    const doing = world.querySelectorAll('.col-head').find((el) => el.classList.contains('current'));
    return screenX(world, doing) >= 0 && screenX(world, doing) + parseFloat(canvas.style['--node-w']) <= 800 && /, 12px\) scale/.test(world.style.transform);
  };
  assert.ok(atDoing());
  // 把视图带到几屏以下（点开一张靠下的卡就会这样），再点「收起」：回到窄卡和「正在做」都看得到的地方
  canvas.fire('wheel', { deltaX: 0, deltaY: 9000 });
  assert.match(world.style.transform, /, -8988px\) scale/);
  canvas.querySelector('.flow-donebar .done-open').fire('click');
  assert.equal(nodes.children.length, 2);
  assert.match(world.style.transform, /^translate\(12px, 12px\) scale/);
  // 再带到几屏以下，点「展开到图上」
  canvas.fire('wheel', { deltaX: 0, deltaY: 9000 });
  world.querySelector('.flow-done .done-open').fire('click');
  assert.equal(nodes.querySelectorAll('.past').length, 12);
  assert.ok(atDoing());
  // 铺开一天
  canvas.fire('wheel', { deltaX: 0, deltaY: 9000 });
  stack(18).fire('click');
  assert.equal(nodes.querySelectorAll('.past').length, 13);
  assert.ok(atDoing());
  // 收回一天
  canvas.fire('wheel', { deltaX: 0, deltaY: 9000 });
  dayHead(18).fire('click');
  assert.equal(nodes.querySelectorAll('.past').length, 12);
  assert.ok(atDoing());
  // 视野里有卡的时候不动：点摞卡，这一块留在原地，视图不跳
  const before = world.style.transform;
  stack(10).fire('click');
  assert.equal(nodes.querySelectorAll('.past').length, 15);
  assert.equal(world.style.transform, before);
  // 横着拖到了这一块右边很远、没有卡的地方再收回：这一块的最左边回到窗口里（离左边 12），也不是空白
  canvas.fire('wheel', { deltaX: 9000, deltaY: 0 });
  dayHead(10).fire('click');
  assert.equal(nodes.querySelectorAll('.past').length, 12);
  assert.equal(screenX(world, stack(10)), 12);
  assert.match(world.style.transform, /, 12px\) scale/);
});

test('整天铺开 150 张已完成的卡：每小列 6 张、一共 25 小列，拖动和缩放只挪画布，不重画、不重排卡片', async () => {
  const { run, $ } = flowHarness({ local: { 'zk.flowDone': 'open' } });
  await run(`T.tasks = Array.from({ length: 150 }, (_, i) => ({ ...task(i + 1, 'done', i ? [i] : []), statusSince: new Date(2026, 11, 19, 8 + Math.floor(i / 60), i % 60).toISOString() }));
    T.tasks.push(task(151, 'doing', [150], 'pm'));
    showView('flow'); views.flow.update()`);
  const nodes = $('flowNodes');
  const world = $('flowWorld');
  const canvas = $('flowCanvas');
  canvas.setPointerCapture = () => {};
  // 同一天做完 150 件：默认只铺开最近 12 张，其余 138 件在「更早的」摞卡里；点摞卡整天铺开
  assert.equal(nodes.querySelectorAll('.past').length, 12);
  const pile = nodes.querySelector('.done-stack');
  assert.match(pile.getAttribute('aria-label'), /更早的 138 件，铺开这一天$/);
  pile.fire('click');
  assert.equal(nodes.querySelectorAll('.past').length, 150);
  const perCol = new Map();
  for (const n of nodes.querySelectorAll('.past')) perCol.set(n.style.left, (perCol.get(n.style.left) || 0) + 1);
  assert.deepEqual([perCol.size, Math.max(...perCol.values()), Math.min(...perCol.values())], [25, 6, 6]);
  const cards = [...nodes.children];
  const places = cards.map((n) => n.style.left + ',' + n.style.top);
  const lines = [...$('flowEdges').children];
  const start = world.style.transform;
  canvas.fire('wheel', { deltaX: 300, deltaY: 120 });
  canvas.fire('wheel', { ctrlKey: true, deltaY: 24, clientX: 200, clientY: 180 });
  canvas.fire('pointerdown', { button: 0, clientX: 300, clientY: 300, pointerId: 1 });
  canvas.fire('pointermove', { clientX: 120, clientY: 260 });
  canvas.fire('pointerup', { clientX: 120, clientY: 260 });
  assert.notEqual(world.style.transform, start);
  assert.deepEqual([...nodes.children], cards);
  assert.deepEqual(cards.map((n) => n.style.left + ',' + n.style.top), places);
  assert.deepEqual([...$('flowEdges').children], lines);
});

test('已完成展开到图上的样式：只用现有的颜色变量，不加一直动的动画和毛玻璃；画布的说明和 index.html 对得上', () => {
  const css = fs.readFileSync(path.join(PUBLIC, 'flow.css'), 'utf8');
  const block = css.slice(css.indexOf('/* 已完成展开到图上 */'), css.indexOf('\n.flow-panel {'));
  for (const rule of ['.node.past {', '.done-stack {', '.done-at {']) assert.ok(block.includes(rule), rule);
  assert.doesNotMatch(block, /#[0-9a-f]{3,8}\b|rgba?\(/i);
  assert.doesNotMatch(block, /animation|backdrop-filter|transition/);
  assert.match(css, /\.flow-edges \.wire\.past \{ opacity: 0\.\d+; \}\n\.flow-edges \.wire\.hot/, '淡的线写在点亮的前面，点亮时照样亮');
  // 块头跟着视野走了多少写在 --day-dx 里：块头平移这么多，下面那条线从块头起、还是画到这一块的右边；摞卡上日期和「更早的」各是一段、整段换行
  assert.match(css, /\.col-head\.past \{[^}]*transform: translateX\(var\(--day-dx, 0px\)\)/);
  assert.match(css, /\.col-head\.past\.span::after \{[^}]*width: calc\(var\(--day-w\) - 3px - var\(--day-dx, 0px\)\)[^}]*border-top: 1px solid var\(--line\)/);
  assert.match(block, /\.ds-day \{[^}]*flex-wrap: wrap/);
  // 窄卡上最近做完的那几行是按钮：去掉按钮自带的边框和底色，只留行与行之间那条线
  assert.match(css, /\.done-preview \{[^}]*border: 0; border-top: 1px solid var\(--line\); background: none/);
  const html = fs.readFileSync(path.join(PUBLIC, 'index.html'), 'utf8');
  const label = html.match(/id="flowCanvas"[^>]*aria-label="([^"]+)"/)[1];
  assert.equal(createHarness().$('flowCanvas').getAttribute('aria-label'), label, '测试台里的说明要和页面上的一样');
  // flow.js 会把 Command 换成 Ctrl、按进度看时补一句「切到按人后」，这两处原话要在
  assert.match(label, /按住 Command 滚动缩放，把任务拖到另一行就换人。已完成的可以展开到图上/);
  assert.match(label, /一天一块排在正在做的左边，最近做完的挨着正在做/);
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
  await run("T.tasks = [task(1, 'doing'),task(2),task(3,'todo',[2])]; showView('flow'); views.flow.update()");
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
  run('showView("flow")');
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
    run('showView("flow")');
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
    run(`S.jobs = [${JSON.stringify(doneJob({ checks }))}]; showView('flow');`);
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
  assert.deepEqual([run('L.who.name'), run('L.text'), run('L.cls')], ['Yggdrasil', '装好了 Claude Code', 'good']);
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
        h.run('showView("flow")');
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
  assert.equal($('flowPanel').children.indexOf($('flowPanel').querySelector('details.parts')), 1, '标题后面先是「分工」（这件任务还没人动过，不占地方）');
  assert.equal($('flowPanel').children.indexOf(box), 2, '「花了多少」在「分工」下面、进程前面');
  assert.ok($('flowPanel').children.indexOf($('flowPanel').querySelector('.proc-wrap')) > 2, '排在进程上面');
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
  assert.equal($('flowPanel').children.indexOf(f1), 2, '任务图面板里排在「分工」下面、进程上面');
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

// ---------- 分工：任务卡上的清单、已完成卡上的一排头像、面板里一人一块（数据来自 /parts） ----------
const PT0 = Date.UTC(2026, 11, 21, 2, 0, 0);
const PART_WHO = { main: '项目经理', backend: '后端大师', frontend: '前端大师', reviewer: '审查官', temp: '小时工', user: '你' };
// 一段：默认是一项做完的外派（key 就是外派的编号）；项目经理和用户的动作段自己传 jobId 这些
const partSeg = (key, who, part, extra = {}) => ({
  key, who, name: PART_WHO[who] || who, engine: who === 'main' || who === 'temp' ? 'claude' : 'codex', model: who === 'main' ? null : 'gpt-6.3-astra',
  part, mode: who === 'main' ? null : part === 'review' ? 'review' : 'write', round: 1, jobId: key, coveringFor: null, coveringName: null,
  status: 'done', started: PT0, ended: PT0 + 60000, ms: 60000, changes: 0, mustFix: null, suggestions: 0, outcome: null, needsHuman: false,
  summary: '', tokens: null, toolCount: 0, errorCount: 0, skills: [], ...extra,
});
// 派活单上的例子：后端大师写完，审查官审了两轮（第一轮 2 项必改，第二轮没有必改、3 条建议），后端大师返工一次，第二次返工正在做（3 分多钟了）
const exampleParts = () => [
  partSeg('w1', 'backend', 'write', { changes: 5, toolCount: 20, errorCount: 1, tokens: 21000, summary: '改好了' }),
  partSeg('r1', 'reviewer', 'review', { started: PT0 + 100000, mustFix: 2 }),
  partSeg('w2', 'backend', 'rework', { started: PT0 + 200000, changes: 2 }),
  partSeg('r2', 'reviewer', 'review', { started: PT0 + 300000, round: 2, mustFix: 0, suggestions: 3 }),
  partSeg('w3', 'backend', 'rework', { started: Date.now() - 185000, round: 2, status: 'running', ended: null, ms: 185000 }),
];
const examplePeople = [
  { who: 'backend', name: '后端大师', engine: 'codex', parts: ['write', 'rework'], ms: 305000, approxMs: 0, tokens: 21000, jobs: 3 },
  { who: 'reviewer', name: '审查官', engine: 'codex', parts: ['review'], ms: 120000, approxMs: 0, tokens: null, jobs: 2 },
];
// 一件做完的：后端大师写、审查官审、项目经理验收（跑了两次）和合并、用户标成已完成
const doneParts = () => [
  partSeg('d1', 'backend', 'write', { changes: 5, outcome: 'adopted', toolCount: 3, tokens: 21000, summary: '改好了\n第二行' }),
  partSeg('d2', 'reviewer', 'review', { started: PT0 + 100000, mustFix: 0, suggestions: 1 }),
  partSeg('main:check:d1', 'main', 'check', { jobId: 'd1', started: PT0 + 200000, ended: PT0 + 230000, ms: 30000, runs: 2, failed: 1 }),
  partSeg('main:merge:d1', 'main', 'merge', { jobId: 'd1', started: PT0 + 300000, ended: PT0 + 300000, ms: 0, outcome: 'adopted' }),
  partSeg(`user:accept:${PT0 + 400000}`, 'user', 'accept', { jobId: null, engine: null, model: null, mode: null, started: PT0 + 400000, ended: PT0 + 400000, ms: 0, summary: '已完成' }),
];
const donePeople = [
  { who: 'main', name: '项目经理', engine: 'claude', parts: ['check', 'merge'], ms: 0, approxMs: 0, tokens: 12000, jobs: 0 },
  { who: 'backend', name: '后端大师', engine: 'codex', parts: ['write'], ms: 60000, approxMs: 0, tokens: 21000, jobs: 1 },
  { who: 'reviewer', name: '审查官', engine: 'codex', parts: ['review'], ms: 60000, approxMs: 0, tokens: null, jobs: 1 },
  { who: 'user', name: '你', engine: null, parts: ['accept'], ms: 0, approxMs: 0, tokens: null, jobs: 0 },
];
// list()：/parts 这次回什么；detail(任务号)：/parts/<任务号> 回什么（没有就回 404）。asked 记下问过的地址，clock 是页面上的钟
function partsHarness({ list, detail = () => null, options = {} }) {
  const asked = [];
  const h = flowHarness({
    ...options,
    fetchImpl: async (url) => {
      const u = decodeURIComponent(String(url));
      const one = /\/parts\/([^/]+)$/.exec(u);
      if (!one && !u.endsWith('/parts')) return okJson({ items: [], events: [], context: [], tasks: [] });
      asked.push(u);
      const body = await (one ? detail(one[1]) : list());
      return body ? okJson(body) : { ok: false, status: 404, json: async () => ({ error: '没有这个接口' }) };
    },
  });
  h.$('flowCanvas').setPointerCapture = () => {};
  h.run('globalThis.clock = Date.now(); Date.now = () => clock;');
  const panel = h.$('flowPanel');
  const node = (id) => h.$('flowNodes').querySelector(`[data-id="${id}"]`);
  return Object.assign(h, {
    asked,
    panel,
    node,
    // 面板里某个人的那一块；used(谁)：他那块里的「用了什么」
    block: (who) => panel.querySelector(`.pp[data-pp="${who}"]`),
    used: (who) => panel.querySelector(`.pp[data-pp="${who}"]`).querySelector('.pp-used'),
    // 在卡片上按一下没拖动（target：按在卡片里的哪个东西上）
    press: (id, target) => {
      const pointer = { clientX: 200, clientY: 90, button: 0, pointerId: 1 };
      node(id).fire('pointerdown', target ? { ...pointer, target } : pointer);
      h.$('flowCanvas').fire('pointerup', pointer);
    },
  });
}

test('分工：一段是哪种活换成字，同一个人的几段并成一句', () => {
  const { run } = flowHarness();
  const text = (p) => run(`partText(${JSON.stringify(p)})`);
  const many = (...list) => run(`partsText(${JSON.stringify(list)})`);
  assert.deepEqual(JSON.parse(run('JSON.stringify(Object.keys(PART_TEXT))')),
    ['write', 'rework', 'resume', 'cover', 'retry', 'review', 'read', 'plan', 'copy', 'consult', 'ask', 'check', 'merge', 'discard', 'direct', 'accept'], '后台会给的每一种都有字');
  assert.equal(run('Object.values(PART_TEXT).every((s) => s && /^[^a-z]+$/.test(s))'), true);
  assert.deepEqual(['write', 'review', 'read', 'plan', 'copy', 'consult', 'ask', 'check', 'merge', 'discard', 'direct'].map((part) => text({ part, mode: part })),
    ['写代码', '审查', '调研', '出方案', '看文案', '出建议', '咨询', '验收', '合并', '放弃改动', '自己动手']);
  // 返工、审查带第几次；第一次不写
  assert.deepEqual([1, 2, 3].map((round) => text({ part: 'review', mode: 'review', round })), ['审查', '第 2 轮审查', '第 3 轮审查']);
  assert.deepEqual([1, 2].map((round) => text({ part: 'rework', mode: 'write', round })), ['返工', '第 2 次返工']);
  // 接替、重来、接着做：写接过来干的是什么
  assert.deepEqual([text({ part: 'cover', mode: 'write' }), text({ part: 'cover', mode: 'review' }), text({ part: 'cover' })], ['写代码', '审查', '接替']);
  assert.deepEqual([text({ part: 'retry', mode: 'review' }), text({ part: 'retry' })], ['审查重来', '重来']);
  assert.deepEqual([text({ part: 'resume', mode: 'write' }), text({ part: 'resume', mode: 'read' }), text({ part: 'resume' })], ['接着写', '接着调研', '接着做']);
  assert.deepEqual([text({ part: 'accept', summary: '已完成' }), text({ part: 'accept' })], ['改为「已完成」', '改了状态']);
  // 几段并成一句：同一种只写一次、带次数；只有一段时照单段的写法
  const [w, k1, k2] = [{ part: 'write', mode: 'write' }, { part: 'rework', mode: 'write', round: 1 }, { part: 'rework', mode: 'write', round: 2 }];
  assert.equal(many(w, k1), '写代码、返工');
  assert.equal(many(w, k1, k2), '写代码、返工 2 次');
  assert.equal(many({ part: 'review', round: 1 }, { part: 'review', round: 2 }), '审查 2 轮');
  assert.equal(many({ part: 'review', round: 2 }), '第 2 轮审查');
  assert.equal(many({ part: 'check' }, { part: 'merge' }), '验收、合并');
  assert.equal(many({ part: 'check' }, { part: 'check' }, { part: 'discard' }), '验收 2 次、放弃改动');
});

test('分工清单怎么排：一人一行、正在做的单独一行；超过 4 行每人只留一行，还放不下收成「还有 N 人」', () => {
  const { run, textOf } = flowHarness();
  const rows = (parts, max = 4) => JSON.parse(run(`(() => {
    const r = partRows(${JSON.stringify(parts)}, ${max});
    return JSON.stringify({ rows: r.rows.map((x) => [x.who, x.parts.map((p) => p.key).join('+'), x.live ? x.live.key : '']), more: r.more, rest: r.rest.map((x) => x.who) });
  })()`));
  const example = exampleParts();
  // 同一个人做完的几段并成一行，正在做的那一段单独一行，按出场先后
  assert.deepEqual(rows(example), { rows: [['backend', 'w1+w2', ''], ['reviewer', 'r1+r2', ''], ['backend', 'w3', 'w3']], more: 0, rest: [] });
  // 正好 4 行：照样分开
  const check = partSeg('main:check:w2', 'main', 'check', { jobId: 'w2', started: PT0 + 250000 });
  const four = [...example.slice(0, 3), check, ...example.slice(3)];
  assert.deepEqual(rows(four).rows, [['backend', 'w1+w2', ''], ['reviewer', 'r1+r2', ''], ['main', 'main:check:w2', ''], ['backend', 'w3', 'w3']]);
  // 5 行放不下：正在做的并回那个人的那一行，这一行照样算正在做
  const five = [...four.slice(0, 4), partSeg('f1', 'frontend', 'write', { started: PT0 + 260000 }), ...four.slice(4)];
  assert.deepEqual(rows(five), { rows: [['backend', 'w1+w2+w3', 'w3'], ['reviewer', 'r1+r2', ''], ['main', 'main:check:w2', ''], ['frontend', 'f1', '']], more: 0, rest: [] });
  assert.deepEqual(rows(example, 2).rows, [['backend', 'w1+w2+w3', 'w3'], ['reviewer', 'r1+r2', '']]);
  // 6 个人：留 3 行（手上有活的先留，其余按出场先后），剩下 3 个人收成一行
  const crowd = [1, 2, 3, 4, 5, 6].map((n) => partSeg('c' + n, 'p' + n, 'write', n === 5 ? { status: 'running', ended: null } : {}));
  assert.deepEqual(rows(crowd), { rows: [['p1', 'c1', ''], ['p2', 'c2', ''], ['p5', 'c5', 'c5']], more: 3, rest: ['p3', 'p4', 'p6'] });
  assert.deepEqual(rows([]), { rows: [], more: 0, rest: [] });

  // 画出来：没有分工不画；多的那一行写「还有 N 人」，停上去看是谁
  assert.equal(run('partsList([])'), null);
  const list = run(`partsList(${JSON.stringify(crowd)})`);
  assert.equal(list.querySelectorAll('.pl-row').length, 3);
  assert.equal(textOf(list.querySelector('.pl-more')), '还有 3 人');
  assert.equal(list.querySelector('.pl-more').getAttribute('title'), 'p3：写代码\np4：写代码\np6：写代码');
  assert.equal(list.querySelectorAll('button').length, 0, '行不是按钮（任务卡本身是一个按钮）');
});

test('分工清单一行的状态：做完打勾（可以带一句结果）、在做带用时、排队、没做成写原因的头几个字', () => {
  const { run } = flowHarness();
  const state = (...parts) => JSON.parse(run(`JSON.stringify(partRowState(partRows(${JSON.stringify(parts)}).rows[0]))`));
  assert.deepEqual(state(partSeg('a', 'backend', 'write')), { cls: 'ok', text: '' });
  assert.deepEqual(state(partSeg('a', 'reviewer', 'review', { mustFix: 0, suggestions: 3 })), { cls: 'ok', text: '3 条建议' });
  assert.deepEqual(state(partSeg('a', 'reviewer', 'review', { mustFix: 2, suggestions: 1 })), { cls: 'warn', text: '2 项必改' });
  // 审了两轮：看第二轮的结论
  assert.deepEqual(state(partSeg('a', 'reviewer', 'review', { mustFix: 2 }), partSeg('b', 'reviewer', 'review', { round: 2, mustFix: 0 })), { cls: 'ok', text: '' });
  assert.deepEqual(state(partSeg('main:merge:a', 'main', 'merge', { jobId: 'a', unchecked: true })), { cls: 'warn', text: '没验就合了' });
  assert.deepEqual(state(partSeg('a', 'backend', 'write', { status: 'running', started: PT0, ended: null })), { cls: 'live', clock: PT0, approx: false });
  assert.deepEqual(state(partSeg('a', 'backend', 'write', { status: 'queued', started: null, ended: null })), { cls: 'queued', text: '排队中' });
  assert.deepEqual(state(partSeg('a', 'backend', 'write', { status: 'failed', summary: '额度用完了，换人接着做' })), { cls: 'bad', text: '额度用完了，换人…' });
  assert.deepEqual(state(partSeg('a', 'backend', 'write', { status: 'lost' })), { cls: 'bad', text: '已中断' });
  assert.deepEqual(state(partSeg('a', 'backend', 'write', { status: 'failed', needsHuman: true, summary: '要你来定' })), { cls: 'bad', text: '需要人工干预' });
  assert.deepEqual(state(partSeg('main:check:a', 'main', 'check', { jobId: 'a', status: 'failed', runs: 2 })), { cls: 'bad', text: '没过' });
});

test('已完成的卡上那一排：参与的人按出场先后最多 4 个头像，多了写 +N；一句最短的话；停上去看每个人干了什么', () => {
  const { run, textOf } = flowHarness();
  const faces = (parts, max = 4) => JSON.parse(run(`(() => {
    const f = partFaces(${JSON.stringify(parts)}, ${max});
    return JSON.stringify({ who: f.faces.map((x) => x.who), more: f.more, text: f.text, tip: f.tip });
  })()`));
  assert.deepEqual(faces(doneParts()), { who: ['backend', 'reviewer', 'main', 'user'], more: 0, text: '4 人 · 写、审', tip: '后端大师：写代码\n审查官：审查\n项目经理：验收、合并\n你：改为「已完成」' });
  assert.deepEqual(faces(exampleParts()), { who: ['backend', 'reviewer'], more: 0, text: '2 人 · 写、审、返工 2 次', tip: '后端大师：写代码、返工 2 次\n审查官：审查 2 轮' });
  const crowd = [1, 2, 3, 4, 5, 6].map((n) => partSeg('c' + n, 'p' + n, 'write'));
  assert.deepEqual([faces(crowd).who, faces(crowd).more, faces(crowd).text], [['p1', 'p2', 'p3', 'p4'], 2, '6 人 · 写']);
  // 只有项目经理的动作、接替、自己动手
  assert.equal(faces([partSeg('main:check:a', 'main', 'check', { jobId: 'a' }), partSeg('main:merge:a', 'main', 'merge', { jobId: 'a' })]).text, '1 人 · 验收、合并');
  const cover = faces([partSeg('c1', 'temp', 'cover', { coveringFor: 'backend', coveringName: '后端大师' })]);
  assert.deepEqual([cover.text, cover.tip], ['1 人 · 写', '小时工 接替后端大师：写代码'], '接替的统称小时工，写明接替谁');
  assert.equal(faces([partSeg('main:direct:1', 'main', 'direct', { jobId: null, approx: true })]).text, '1 人 · 自己做');
  assert.deepEqual(faces([]), { who: [], more: 0, text: '', tip: '' });

  assert.equal(run('partFacesEl([])'), null);
  const el = run(`partFacesEl(${JSON.stringify(crowd)})`);
  assert.equal(el.querySelectorAll('.av').length, 4);
  assert.equal(textOf(el), '+2 6 人 · 写');
  assert.equal(el.querySelector('.spin'), null);
});

test('用了什么怎么算：工具按次数排、同一个来源的并成一行；没有运行记录是 null（页面上写「没有记录」），不是空的；合计里没有的不写', () => {
  const { run } = flowHarness();
  const j = (code) => JSON.parse(run(`JSON.stringify(${code})`));
  const tools = [{ tool: 'Bash', n: 5, errors: 1 }, { tool: 'mcp__demo__get', n: 2 }, { tool: 'mcp__demo__put', n: 4 }, { tool: 'mcp__solo__run', n: 1 }, { tool: 'Read', n: 9 }];
  assert.deepEqual(j(`toolRows(${JSON.stringify(tools)})`), [
    { name: 'Read', source: '', n: 9, errors: 0 },
    { name: '', source: 'demo', n: 6, errors: 0, items: [{ name: 'put', source: 'demo', n: 4, errors: 0 }, { name: 'get', source: 'demo', n: 2, errors: 0 }] },
    { name: 'Bash', source: '', n: 5, errors: 1 },
    { name: 'run', source: 'solo', n: 1, errors: 0 },
  ]);
  assert.deepEqual(j('toolRows(null)'), []);

  const check = { kind: 'run', cmd: 'node --test', ok: true, t: PT0 };
  const skill = { id: 's1', name: '技能甲', source: 'library', status: 'used-assigned' };
  const detail = {
    w1: { tools: [{ tool: 'Bash', n: 2, errors: 1 }, { tool: 'Read', n: 3, errors: 0 }], steps: 5, files: ['a.js', 'b.js'], checks: [check], skills: [skill] },
    w2: { tools: [{ tool: 'Bash', n: 1, errors: 0 }], steps: 1, files: ['b.js', 'c.js'], checks: [], skills: [] },
    old: { tools: null, steps: 0, files: [], checks: [], skills: [] },
    'main:check:w1': { tools: null, steps: 0, files: [], checks: [check], skills: [] },
  };
  const used = (segs, main) => j(`partUsed(${JSON.stringify(segs)}, ${JSON.stringify(detail)}${main ? `, ${JSON.stringify(main)}` : ''})`);
  // 写代码的人：两段的工具加起来、文件不重复；跑的检查算在验收的那一段上，不在他这里再列一遍
  assert.deepEqual(used([partSeg('w1', 'backend', 'write'), partSeg('w2', 'backend', 'rework')]),
    { tools: [{ tool: 'Bash', n: 3, errors: 1 }, { tool: 'Read', n: 3, errors: 0 }], bare: 0, recorded: true, skills: [skill], files: ['a.js', 'b.js', 'c.js'], checks: [], since: null });
  // 老的外派没有运行记录
  assert.deepEqual(used([partSeg('old', 'backend', 'write')]), { tools: null, bare: 1, recorded: false, skills: [], files: [], checks: [], since: null });
  assert.deepEqual(used([partSeg('w1', 'backend', 'write'), partSeg('old', 'backend', 'rework')]).bare, 1, '有记录的照列，另外说明有 1 项没有');
  // 项目经理：工具和技能是他自己的那一份，检查取他验收的那一项
  const mainSeg = partSeg('main:check:w1', 'main', 'check', { jobId: 'w1' });
  assert.deepEqual(used([mainSeg], { tools: [{ tool: 'Bash', n: 2 }, { tool: 'mcp__demo__get', n: 1 }], skills: [{ name: '技能甲', source: 'library' }], toolsSince: 123 }), {
    tools: [{ tool: 'Bash', n: 2, errors: 0 }, { tool: 'mcp__demo__get', n: 1, errors: 0 }], bare: 0, recorded: true,
    skills: [{ name: '技能甲', source: 'library' }], files: [], checks: [check], since: 123,
  });
  assert.deepEqual(used([mainSeg], { tools: null, skills: null, toolsSince: null }), { tools: null, bare: 0, recorded: false, skills: [], files: [], checks: [check], since: null });

  // 一句话合计：没有的不写，不写 0；只有估的时间写「约」
  assert.equal(j(`partsTotal(${JSON.stringify({ people: examplePeople })})`), '2 人 · 5 项外派 · 共 7 分 5 秒 · 用量 2.1 万');
  assert.equal(j(`partsTotal(${JSON.stringify({ people: [donePeople[3]] })})`), '1 人');
  assert.equal(j(`partsTotal(${JSON.stringify({ people: [{ ...donePeople[0], tokens: null, approxMs: 600000 }] })})`), '1 人 · 约 10 分 0 秒');
  assert.equal(j('partsTotal({ people: [{ ms: 60000 }, { approxMs: 120000 }] })'), '2 人 · 共 1 分 0 秒 · 约 2 分 0 秒');
  // 收着时的一行：谁在做什么
  const queued = partSeg('c1', 'temp', 'cover', { status: 'queued', started: null, ended: null, coveringFor: 'backend', coveringName: '后端大师' });
  assert.equal(j(`partsNow(${JSON.stringify([...exampleParts(), queued])})`), '后端大师在第 2 次返工，小时工 接替后端大师排队中');
  assert.equal(j(`partsNow(${JSON.stringify(doneParts())})`), '');
});

test('技能按人合并：写代码、返工的先后不影响使用状态和证据，项目经理也一样', () => {
  const { run } = flowHarness();
  const skill = (status) => ({ id: 's', name: '技能甲', source: 'library', status, evidence: '证据 ' + status });
  for (const [strong, weak] of [['used-assigned', 'asked-unused'], ['used-asked', 'read-failed'], ['unauthorized', 'asked-unused'],
    ['builtin', 'read-failed'], ['old-record', 'asked-unused'], ['read-failed', 'asked-unused']]) {
    for (const pair of [[strong, weak], [weak, strong]]) {
      const skills = pair.map(skill);
      const detail = { a: { skills: [skills[0]] }, b: { skills: [skills[1]] } };
      const jobs = run(`partUsed([{key:"a"}, {key:"b"}], ${JSON.stringify(detail)}).skills`);
      const main = run(`partUsed([], {}, { skills: ${JSON.stringify(skills)} }).skills`);
      for (const result of [jobs, main]) assert.deepEqual(JSON.parse(JSON.stringify(result)), [skill(strong)]);
    }
  }
});

test('分工只有项目经理的明细时照样有用量和「用了什么」，没有虚构的分段，已完成的只读一次', async () => {
  const main = { tools: [{ tool: 'Read', n: 2 }], skills: [{ source: 'library', name: '技能甲' }], tokens: 12000 };
  const { run, asked, panel, node, doc, block, used, textOf, press } = partsHarness({
    options: { local: { 'zk.flowDone': 'open' } },
    list: () => ({ tasks: {} }),
    detail: (id) => ({ taskId: id, parts: [], people: [], detail: {}, main: id === 't1' ? main : { tokens: 800 } }),
  });
  await run("S.projects[0].state = 'working'; T.tasks = [task(1,'done'), task(2,'doing')]; showView('flow'); views.flow.update()");
  node('t1').focus();
  node('t1').fire('keydown', { key: 'Enter' });
  assert.equal(textOf(panel.querySelector('details.parts')), '');
  await settle();
  assert.equal(textOf(panel.querySelector('.parts-sum')), '1 人 · 用量 1.2 万');
  assert.equal(block('main').querySelector('.pp-segs'), null);
  assert.equal(textOf(block('main')), '项目经理 用量 1.2 万 用了什么 工具 2 次 · 技能 1 个');
  assert.equal(doc.activeElement, block('main'));
  used('main').querySelector('button').fire('click');
  assert.deepEqual(used('main').querySelectorAll('.pu').map(textOf), ['工具 Read 2', '技能 技能甲 技能库']);
  await run('clock += 65000; views.flow.update()');
  await settle();
  press('t1');
  assert.equal(asked.filter((url) => url.endsWith('/parts/t1')).length, 1);
  press('t2');
  await settle();
  assert.equal(textOf(block('main').querySelector('.pp-sum')), '用量 800');
  assert.equal(panel.querySelector('details.parts').open, false, '鼠标普通点开未完成的任务，仍然收着');
});

test('等项目经理的明细时卡片重画，仍能聚焦分工，已经移到输入框时不抢焦点', async () => {
  for (const edit of [false, true]) {
    const late = Promise.withResolvers();
    const { run, doc, panel, node, block, used, textOf } = partsHarness({ list: () => ({ tasks: {} }), detail: () => late.promise });
    await run("T.tasks = [task(1,'doing')]; showView('flow'); views.flow.update()");
    const card = node('t1');
    card.focus();
    card.fire('keydown', { key: ' ' });
    const input = panel.querySelector('textarea');
    if (edit) input.focus();
    await run("T.tasks[0].title = '更新'; views.flow.update()");
    assert.notEqual(node('t1'), card);
    assert.ok(doc.activeElement === (edit ? input : node('t1')));
    late.resolve({ parts: [], people: [], detail: {}, main: { skills: [{ name: '技能甲', source: 'library' }] } });
    await settle();
    assert.equal(textOf(used('main')), '用了什么 技能 1 个');
    assert.equal(panel.querySelector('.parts').open, !edit);
    assert.ok(doc.activeElement === (edit ? input : block('main')));
  }
});

test('清单只有外派，明细补项目经理并排第一，保留外派本人的记录和使用证据', async () => {
  const entry = { parts: exampleParts(), people: examplePeople };
  const usedSkill = { id: 'sk', name: '技能甲', source: 'library', status: 'used-assigned', evidence: '读取 SKILL.md' };
  const unused = { ...usedSkill, status: 'asked-unused', evidence: '指定未用' };
  const { run, panel, node, block, used, press, textOf, doc } = partsHarness({
    list: () => ({ tasks: { t1: entry } }),
    detail: () => ({ ...entry, main: { tools: [{ tool: 'Bash', n: 3 }] }, detail: { w1: { skills: [usedSkill] }, w2: { skills: [unused] } } }),
  });
  await run("T.tasks = [task(1,'doing')]; showView('flow'); views.flow.update()");
  press('t1', node('t1').querySelector('.pl-row'));
  await settle();
  assert.deepEqual(panel.querySelectorAll('.pp').map((el) => el.dataset.pp), ['main', 'backend', 'reviewer']);
  assert.equal(textOf(panel.querySelector('.parts-total')), '3 人 · 5 项外派 · 共 7 分 5 秒 · 用量 2.1 万');
  assert.equal(block('main').querySelector('.pp-seg'), null);
  assert.equal(textOf(used('main')), '用了什么 工具 3 次');
  assert.equal(doc.activeElement, block('backend'));
  used('backend').querySelector('button').fire('click');
  assert.deepEqual(used('backend').querySelectorAll('.pu-skill').map((el) => [textOf(el), el.getAttribute('title')]),
    [['技能甲 技能库 · 已使用（已分配）', '读取 SKILL.md']]);
});

test('分工的键盘顺序：回车、空格都先到第一人，Tab 依次经过每个人，局部和整块重画都留在同一个人', async () => {
  const entry = { parts: exampleParts(), people: examplePeople };
  const late = Promise.withResolvers();
  const { run, doc, panel, node, block, press } = partsHarness({
    list: () => ({ tasks: { t1: entry } }),
    detail: (id) => id === 't1' ? late.promise : { parts: [], people: [] },
  });
  await run("T.tasks = [task(1,'doing'), task(2)]; showView('flow'); views.flow.update()");
  const card = node('t1');
  assert.equal(card.querySelectorAll('[tabindex], button').length, 0);
  for (const key of ['Enter', ' ']) {
    card.focus();
    card.fire('keydown', { key });
    const box = panel.querySelector('details.parts');
    assert.equal(box.open, true);
    assert.equal(doc.activeElement, block('backend'));
    assert.ok(block('backend').matches(':focus-visible'));
    assert.deepEqual(box.querySelectorAll('.pp').map((el) => [el.getAttribute('role'), el.getAttribute('tabindex'), el.getAttribute('aria-label')]),
      [['group', '0', '后端大师的分工'], ['group', '0', '审查官的分工']]);
    // 假页面没有浏览器的默认 Tab 行为，按 DOM 顺序走过可聚焦元素，块里的按钮也要能到。
    const stops = box.all().filter((el) => {
      for (let p = el; p; p = p.parentNode) if (p.hidden || (p.tagName === 'DETAILS' && !p.open)) return false;
      return !el.disabled && (el.tagName === 'BUTTON' || el.getAttribute('tabindex') === '0');
    });
    const seen = [];
    for (const el of stops) {
      el.focus();
      if (doc.activeElement.dataset.pp) seen.push(doc.activeElement.dataset.pp);
      if (el === block('reviewer')) break;
    }
    assert.deepEqual(seen, ['backend', 'reviewer']);
    assert.ok(stops.some((el) => el.tagName === 'BUTTON' && block('backend').contains(el)));
    if (key === 'Enter') box.querySelector('summary').fire('click');
  }
  const before = block('reviewer');
  late.resolve({ ...entry, detail: {} });
  await settle();
  assert.notEqual(block('reviewer'), before);
  assert.equal(doc.activeElement, block('reviewer'));
  const heading = panel.querySelector('h3');
  await run("T.tasks[0].title = '改了'; views.flow.update()");
  assert.notEqual(panel.querySelector('h3'), heading);
  assert.equal(doc.activeElement, block('reviewer'));
  press('t1', node('t1').querySelector('[data-pl-who="reviewer"]'));
  assert.equal(doc.activeElement, block('reviewer'));
  node('t2').focus();
  node('t2').fire('keydown', { key: 'Enter' });
  await settle();
  assert.equal(doc.activeElement, node('t2'), '没有分工时仍然留在卡上');
});

test('任务面板按 Esc 或点关闭：焦点回到原卡、窄卡对应行（画布不动）或画布；输入法组字和输入框里按 Esc 不关；接替的人念出接替谁', async () => {
  const entry = { parts: exampleParts(), people: examplePeople };
  const h = partsHarness({ list: () => ({ tasks: { t1: entry } }) });
  const { run, $, doc, panel, node, block, press, textOf } = h;
  await run("T.tasks = [task(1,'doing')]; showView('flow'); views.flow.update()");
  const closeBtn = () => panel.querySelector('button');

  // 键盘打开有分工的任务 → 焦点在第一个人 → Esc 关面板并回到那张卡
  node('t1').focus();
  node('t1').fire('keydown', { key: 'Enter' });
  assert.equal(panel.hidden, false);
  assert.equal(doc.activeElement, block('backend'));
  // 输入法组字中（isComposing / keyCode 229）和标题输入框里按 Esc 不关
  panel.fire('keydown', { key: 'Escape', isComposing: true, target: block('backend') });
  assert.deepEqual([panel.hidden, doc.activeElement], [false, block('backend')]);
  panel.fire('keydown', { key: 'Escape', keyCode: 229, target: block('backend') });
  assert.deepEqual([panel.hidden, doc.activeElement], [false, block('backend')]);
  const titleInput = panel.querySelector('input');
  titleInput.focus();
  panel.fire('keydown', { key: 'Escape', target: titleInput });
  assert.deepEqual([panel.hidden, doc.activeElement], [false, titleInput]);
  block('backend').focus();
  panel.fire('keydown', { key: 'Escape', target: block('backend') });
  assert.deepEqual([panel.hidden, doc.activeElement], [true, node('t1')]);

  // 点清单一行打开 → Esc 关面板并回到那张卡；点「关闭」按钮同样把焦点放回去
  press('t1', node('t1').querySelector('[data-pl-who="reviewer"]'));
  assert.equal(doc.activeElement, block('reviewer'));
  panel.fire('keydown', { key: 'Escape', target: block('reviewer') });
  assert.deepEqual([panel.hidden, doc.activeElement], [true, node('t1')]);
  press('t1', node('t1').querySelector('[data-pl-who="reviewer"]'));
  assert.equal(textOf(closeBtn()), '关闭');
  closeBtn().focus();
  closeBtn().fire('click');
  assert.deepEqual([panel.hidden, doc.activeElement], [true, node('t1')]);

  // 从左边窄卡那一行打开 → 移走画布 → Esc / 关闭后焦点回到那一行且画布不动；历史「清单」面板按 Esc 回到「清单」按钮
  const cover = [partSeg('c1', 'temp', 'cover', { coveringFor: 'backend', coveringName: '后端大师' })];
  const narrow = partsHarness({ list: () => ({ tasks: { t1: { parts: cover, people: [{ who: 'temp', name: '小时工', engine: 'claude', parts: ['cover'], ms: 60000, jobs: 1 }] } } }) });
  await narrow.run("T.tasks = [{ ...task(1, 'done'), statusSince: new Date(2026, 11, 19, 12, 1).toISOString() }, task(2, 'doing')]; showView('flow'); views.flow.update()");
  const row = narrow.$('flowWorld').querySelector('.flow-done .done-preview');
  const world = narrow.$('flowWorld');
  const canvas = narrow.$('flowCanvas');
  const home = world.style.transform;
  row.focus();
  row.fire('click', { detail: 0 });
  assert.equal(narrow.panel.hidden, false);
  assert.equal(narrow.doc.activeElement, narrow.block('temp'));
  assert.equal(narrow.block('temp').getAttribute('aria-label'), '小时工 接替后端大师的分工', '读屏念得出接替谁');
  canvas.fire('wheel', { deltaX: 400, deltaY: 300 });
  const moved = world.style.transform;
  assert.notEqual(moved, home);
  narrow.panel.fire('keydown', { key: 'Escape', target: narrow.block('temp') });
  assert.deepEqual([narrow.panel.hidden, narrow.doc.activeElement, world.style.transform], [true, row, moved]);
  row.fire('click', { detail: 0 });
  narrow.panel.querySelector('button').focus();
  narrow.panel.querySelector('button').fire('click');
  assert.deepEqual([narrow.panel.hidden, narrow.doc.activeElement, world.style.transform], [true, row, moved]);
  const listBtn = narrow.$('flowWorld').querySelector('.done-listbtn');
  listBtn.focus();
  listBtn.fire('click');
  assert.equal(narrow.panel.hidden, false);
  narrow.panel.fire('keydown', { key: 'Escape', target: narrow.panel.querySelector('button') });
  assert.deepEqual([narrow.panel.hidden, narrow.doc.activeElement], [true, listBtn]);

  // 卡片不在图上了（收在摞卡里）→ 焦点在面板里按 Esc → 焦点放回画布本身
  const piled = partsHarness({
    options: { local: { 'zk.flowDone': 'open' } },
    list: () => ({ tasks: { t1: { parts: doneParts(), people: donePeople } } }),
  });
  await piled.run(`const fin = (n) => ({ ...task(n, 'done'), statusSince: new Date(2026, 11, 19, 12, n).toISOString() });
    T.tasks = Array.from({ length: 13 }, (_, i) => fin(i + 1)); showView('flow'); views.flow.update()`);
  assert.equal(piled.$('flowNodes').querySelector('.node[data-id="t1"]'), null);
  piled.run("views.flow.focus('t1')");
  assert.equal(piled.panel.hidden, false);
  piled.block('backend').focus();
  piled.panel.fire('keydown', { key: 'Escape', target: piled.block('backend') });
  assert.deepEqual([piled.panel.hidden, piled.doc.activeElement], [true, piled.$('flowCanvas')]);
});

test('任务卡上的分工清单：一人一行写谁干了哪一部分，正在做的单独一行、带转圈和用时；还没人动过的只有负责人；人多了收成「还有 N 人」', async () => {
  const parts = exampleParts();
  const crowd = ['backend', 'reviewer', 'frontend', 'p4', 'p5', 'p6'].map((who, i) => partSeg('c' + i, who, 'write', { started: PT0 + i * 1000 }));
  const { run, textOf, node, asked } = partsHarness({ list: () => ({ updated: '2026-12-21T09:00:00Z', tasks: { t1: { parts, people: examplePeople }, t3: { parts: crowd, people: [] } } }) });
  await run("T.tasks = [task(1, 'doing'), task(2, 'todo', [1]), task(3, 'review')]; showView('flow'); views.flow.update()");
  const rows = node('t1').querySelectorAll('.pl-row');
  assert.deepEqual(rows.map((el) => [el.className, el.dataset.plWho]), [['pl-row is-ok', 'backend'], ['pl-row is-ok', 'reviewer'], ['pl-row is-live', 'backend']], '头一回画就有（等分工读回来再画，卡片不会先矮后高）');
  assert.deepEqual(rows.slice(0, 2).map((el) => textOf(el)), ['后端大师 写代码、返工', '审查官 审查 2 轮 3 条建议']);
  assert.match(textOf(rows[2]), /^后端大师 第 2 次返工 3 分 \d+ 秒$/);
  assert.ok(rows[2].querySelector('.spin') && rows[2].querySelector('[data-clock]'), '正在做的那一行自己带转圈和用时');
  assert.equal(node('t1').querySelector('.nm').querySelector('.spin'), null, '名字旁边不再转一个');
  assert.match(rows[1].getAttribute('title'), /^审查官 · 审查 2 轮\n审查：.*2 项必改 · 编号：r1\n第 2 轮审查：.*没有必改项 · 3 条建议 · 编号：r2$/s, '停上去看每一段：什么时候、多久、结果、是哪项外派');
  assert.equal(node('t1').querySelectorAll('button').length, 0, '卡片本身是按钮，里面的行不是按钮');
  assert.equal(node('t1').querySelector('svg'), null, '记号用样式画，不放图标（正在做的卡里的图标会跟着转）');
  // 还没人动过：不画清单，只有负责人
  assert.equal(node('t2').querySelector('.pl'), null);
  assert.equal(textOf(node('t2').querySelector('.owner')), '后端大师');
  // 6 个人：留 3 行，剩下的收成一行
  assert.equal(node('t3').querySelectorAll('.pl-row').length, 3);
  assert.equal(textOf(node('t3').querySelector('.pl-more')), '还有 3 人');
  assert.deepEqual(asked, ['/api/projects/甲/parts'], '整个项目的清单一次读回来，不是一张卡问一次');
});

test('点清单里某个人的那一行：面板打开、「分工」展开并标出那个人，点开看用了什么；正在改字时面板不重画，分工自己刷新', async () => {
  let parts = exampleParts();
  let people = examplePeople;
  const none = { tools: null, steps: 0, files: [], checks: [], skills: [] };
  const files = Array.from({ length: 10 }, (_, i) => `app/public/some/long/dir/file${i}.js`);
  const detail = () => ({
    taskId: 't1', parts, people, cost: null, main: { tokens: 0, inferred: 0, turns: 0, tools: null, skills: null, toolsSince: null },
    detail: {
      w1: {
        tools: [{ tool: 'Bash', n: 5, errors: 1 }, { tool: 'Read', n: 9, errors: 0 }, { tool: 'mcp__demo__get', n: 2, errors: 0 }, { tool: 'mcp__demo__put', n: 4, errors: 0 }], steps: 20, files,
        checks: [{ kind: 'run', cmd: 'node --test', ok: true, t: PT0 }], skills: [{ id: 'sk1', name: '技能甲', source: 'library', status: 'used-assigned', evidence: '读了 SKILL.md' }],
      },
      w2: { tools: [{ tool: 'Bash', n: 1, errors: 0 }], steps: 1, files: [files[0]], checks: [], skills: [] },
      w3: { tools: [], steps: 0, files: [], checks: [], skills: [] },
      r1: none,
      r2: none,
    },
  });
  const { run, doc, textOf, node, panel, block, used, press, asked } = partsHarness({ list: () => ({ updated: '2026-12-21T09:00:00Z', tasks: { t1: { parts, people } } }), detail });
  await run("T.tasks = [task(1, 'doing')]; showView('flow'); views.flow.update()");
  press('t1', node('t1').querySelectorAll('.pl-row')[1]);
  assert.deepEqual([panel.hidden, panel.dataset.id], [false, 't1']);
  const box = panel.querySelector('details.parts');
  assert.deepEqual([panel.children.indexOf(box), box.hidden, box.open], [1, false, true], '从清单点过来：「分工」在最上面，展开着');
  assert.deepEqual(panel.querySelectorAll('.pp').map((el) => [el.dataset.pp, el.className]), [['backend', 'pp'], ['reviewer', 'pp on']], '点的是审查官那一行，标出他那一块');
  assert.equal(textOf(box.querySelector('summary')), '分工 后端大师在第 2 次返工');
  assert.equal(textOf(box.querySelector('.parts-total')), '2 人 · 5 项外派 · 共 7 分 5 秒 · 用量 2.1 万');
  // 一人一块：名字、哪家哪个模型、他的合计；每一段干了什么、结果，能点开那一项外派
  assert.equal(textOf(block('backend').querySelector('.pp-h')), '后端大师 Codex · GPT-6.3 Astra 5 分 5 秒 · 用量 2.1 万');
  assert.deepEqual(block('backend').querySelectorAll('.pp-seg').map((el) => [el.className, textOf(el.querySelector('.pp-what'))]),
    [['pp-seg is-ok', '写代码'], ['pp-seg is-ok', '返工'], ['pp-seg is-live', '第 2 次返工']]);
  assert.equal(textOf(block('backend').querySelector('.pp-res')), '改了 5 个文件 · 用量 2.1 万');
  assert.equal(textOf(block('backend').querySelector('.pp-said')), '改好了');
  assert.deepEqual(block('backend').querySelectorAll('button.link').map((b) => [textOf(b), b.getAttribute('title')]),
    [['看改动和结果', '编号：w1'], ['看改动和结果', '编号：w2'], ['看实时记录', '编号：w3']], '原来小标签上能点开的那项外派，这里照样点得开');
  assert.deepEqual(block('reviewer').querySelectorAll('.pp-seg').map((el) => [el.className, textOf(el.querySelector('.pp-res'))]),
    [['pp-seg is-warn', '2 项必改'], ['pp-seg is-ok', '没有必改项 · 3 条建议']]);
  // 面板里能点的都带 data-fold：焦点停在上面不挡自动刷新
  assert.ok(box.querySelectorAll('button, summary').every((el) => el.dataset.fold));

  // 用了什么：明细还没读回来先写「读取中」，读回来就地补上
  assert.equal(textOf(used('backend').querySelector('.fold-h')), '用了什么 工具 20 次 · 1 次出错');
  used('backend').querySelector('.fold-h').fire('click');
  assert.equal(textOf(used('backend').querySelector('.fold-body')), '读取中…');
  await settle();
  assert.equal(panel.querySelector('details.parts'), box);
  const rows = used('backend').querySelectorAll('.pu');
  assert.deepEqual(rows.map((el) => textOf(el.querySelector('.pu-k'))), ['工具', '技能', '改的文件'], '跑的检查列在验收的人那里');
  assert.deepEqual(rows[0].querySelectorAll('.tool-chip').map((el) => [el.className, textOf(el)]), [['tool-chip', 'Read 9'], ['tool-chip is-bad', 'Bash 6 1 次出错']], '按次数从多到少，出过错的标次数');
  const src = rows[0].querySelector('.tool-src');
  assert.equal(textOf(src.querySelector('.fold-h')), 'demo 的工具 6 次', '同一个来源的并成一行');
  src.querySelector('.fold-h').fire('click');
  assert.deepEqual(rows[0].querySelector('.tool-src').querySelectorAll('.tool-chip').map((el) => textOf(el)), ['put 4', 'get 2']);
  assert.deepEqual(rows[1].querySelectorAll('.pu-skill').map((el) => [el.className, textOf(el), el.getAttribute('title')]), [['pu-skill is-ok', '技能甲 技能库 · 已使用（已分配）', '读了 SKILL.md']]);
  assert.equal(rows[2].querySelectorAll('.pu-file').length, 8, '文件先列 8 个');
  assert.deepEqual([textOf(rows[2].querySelector('.pu-file')), rows[2].querySelector('.pu-file').getAttribute('title')], ['app/public/some/long/dir/ file0.js', files[0]], '路径长了省略目录那一段，完整的停上去看');
  assert.equal(textOf(rows[2].querySelector('.pu-rest').querySelector('.fold-h')), '还有 2 个');
  rows[2].querySelector('.pu-rest').querySelector('.fold-h').fire('click');
  assert.equal(rows[2].querySelectorAll('.pu-file').length, 10);
  // 审查官那两项没有运行记录
  used('reviewer').querySelector('.fold-h').fire('click');
  assert.deepEqual(used('reviewer').querySelectorAll('.pu').map((el) => textOf(el)), ['工具 没有记录', '技能 没有记录']);

  // 正在改任务描述：面板别处不重画。后端大师这时做完了，分工自己换成新的，点开的照样开着；卡片上的清单也跟着变
  const desc = panel.querySelector('textarea');
  const head = panel.querySelector('h3');
  desc.value = '改到一半';
  desc.focus();
  parts = [...parts.slice(0, 4), { ...parts[4], status: 'done', ended: parts[4].started + 200000, ms: 200000, changes: 1 }];
  people = [{ ...examplePeople[0], ms: 320000 }, examplePeople[1]];
  run("S.projects[0].state = 'working'; clock += 6000");
  await run('views.flow.update()');
  await settle();
  assert.deepEqual([panel.querySelector('h3') === head, panel.querySelector('textarea') === desc, desc.value, doc.activeElement === desc], [true, true, '改到一半', true], '面板没有整块重画，字和光标都在');
  assert.equal(panel.querySelector('details.parts'), box);
  assert.deepEqual(block('backend').querySelectorAll('.pp-seg').map((el) => el.className), ['pp-seg is-ok', 'pp-seg is-ok', 'pp-seg is-ok']);
  assert.equal(textOf(box.querySelector('summary')), '分工 2 人 · 5 项外派 · 共 7 分 20 秒 · 用量 2.1 万', '没有人在做了：收着时那一行写合计');
  assert.equal(box.open, true);
  assert.ok(used('backend').classList.contains('open') && used('backend').querySelectorAll('.pu').length === 3, '点开的「用了什么」还开着');
  assert.equal(panel.querySelector('.pp.on').dataset.pp, 'reviewer');
  assert.deepEqual(node('t1').querySelectorAll('.pl-row').map((el) => textOf(el)), ['后端大师 写代码、返工 2 次', '审查官 审查 2 轮 3 条建议']);
  assert.deepEqual(asked.map((u) => u.split('/').at(-1)), ['parts', 't1', 'parts', 't1'], '清单和这件任务的明细各读了两次');
});

test('做完的任务点开：最上面是分工、默认展开，项目经理排第一；进程和编辑任务收成一行；老任务写「没有记录」；没完成的照旧', async () => {
  const parts = doneParts();
  const none = { tools: null, steps: 0, files: [], checks: [], skills: [] };
  const longCmd = 'node --test test/*.test.mjs --test-name-pattern 名字很长很长很长很长很长很长很长的一条命令';
  const detail = (id) => (id !== 't2' ? { taskId: id, parts: [], people: [], detail: {}, main: null } : {
    taskId: 't2', parts, people: donePeople, cost: null,
    main: { tokens: 12000, inferred: 0, turns: 3, tools: [{ tool: 'Bash', n: 4 }, { tool: 'Read', n: 2 }], skills: [{ name: '技能甲', source: 'library' }, { name: 'helper', source: 'builtin' }], toolsSince: PT0 + 150000 },
    detail: {
      d1: { tools: [{ tool: 'Edit', n: 3, errors: 0 }], steps: 3, files: ['app/public/flow.js'], checks: [], skills: [] },
      d2: none,
      'main:check:d1': { ...none, checks: [{ kind: 'run', cmd: longCmd, ok: false, t: PT0 }, { kind: 'run', cmd: 'node --test test/*.test.mjs', ok: true, t: PT0 + 1 }] },
      'main:merge:d1': none,
    },
  });
  const { run, textOf, node, panel, block, used, press, doc } = partsHarness({
    options: { local: { 'zk.flowDone': 'open' } },
    list: () => ({ updated: '2026-12-21T09:00:00Z', tasks: { t2: { parts, people: donePeople } } }),
    detail,
  });
  await run(`const fin = (n) => ({ ...task(n, 'done'), statusSince: new Date(2026, 11, 19, 12, n).toISOString() });
    T.tasks = [task(1, 'doing', [2]), fin(2), fin(3)]; showView('flow'); views.flow.update()`);
  // 已完成的卡：不画清单，一排参与的人的小头像加一句话；停上去看每个人干了什么
  const faces = node('t2').querySelector('.pl-faces');
  assert.equal(textOf(faces.querySelector('.pl-say')), '4 人 · 写、审');
  assert.deepEqual(faces.querySelectorAll('.av').map((el) => el.dataset.plWho), ['backend', 'reviewer', 'main', 'user']);
  assert.equal(faces.getAttribute('title'), '后端大师：写代码\n审查官：审查\n项目经理：验收、合并\n你：改为「已完成」');
  assert.equal(node('t2').querySelector('.pl'), null);
  assert.match(textOf(node('t2')), /^任务2 后端大师 /);
  for (const sel of ['.port', '.spin', '.st-chip', '.id', 'button']) assert.equal(node('t2').querySelector(sel), null, sel);
  assert.equal(node('t3').querySelector('.pl-faces'), null, '没有分工记录的老任务：卡上只有负责人');

  // 回车点开：最上面是分工，默认展开；花了多少、进程、编辑任务照旧在，收着
  node('t2').fire('keydown', { key: 'Enter' });
  assert.deepEqual([panel.hidden, panel.dataset.id], [false, 't2']);
  assert.deepEqual(panel.children.map((el) => el.className), ['', 'parts', 'cost', 'fold-sect proc-fold', 'fold-sect edit-box']);
  const box = panel.querySelector('details.parts');
  assert.deepEqual([box.hidden, box.open], [false, true]);
  assert.equal(textOf(box.querySelector('summary')), '分工 4 人 · 2 项外派 · 共 2 分 0 秒 · 用量 3.3 万');
  assert.deepEqual(panel.querySelectorAll('.pp').map((el) => el.dataset.pp), ['main', 'backend', 'reviewer', 'user'], '项目经理排第一，其余按出场先后');
  assert.equal(panel.querySelector('.pp.on'), null, '不是从某个人点过来的，不标');
  const [procFold, editFold] = panel.querySelectorAll('details.fold-sect');
  assert.deepEqual([textOf(procFold.querySelector('summary')), procFold.open, !!procFold.querySelector('.proc-wrap')], ['进程', false, true]);
  assert.deepEqual([textOf(editFold.querySelector('summary')), editFold.open], ['编辑任务', false]);
  assert.ok(editFold.querySelector('input') && editFold.querySelector('textarea') && editFold.querySelector('.panel-acts .primary'), '编辑的那几栏都还在，只是收着');
  procFold.querySelector('summary').fire('click');
  assert.equal(procFold.open, true);

  // 每个人负责了什么
  assert.equal(textOf(block('main').querySelector('.pp-h')), '项目经理 Claude Code 用量 1.2 万');
  assert.deepEqual(block('main').querySelectorAll('.pp-what').map((el) => textOf(el)), ['验收', '合并']);
  assert.equal(textOf(block('main').querySelector('.pp-res')), '跑了 2 次，最后通过');
  assert.equal(block('main').querySelector('button.link'), null, '验收、合并不是外派，没有可点开的');
  assert.equal(textOf(block('backend').querySelector('.pp-res')), '改了 5 个文件 · 已采纳 · 用量 2.1 万');
  assert.equal(textOf(block('backend').querySelector('.pp-said')), '改好了', '结果只写第一句');
  assert.equal(textOf(block('reviewer').querySelector('.pp-res')), '没有必改项 · 1 条建议');
  assert.equal(textOf(block('user').querySelector('.pp-what')), '改为「已完成」');
  assert.equal(block('user').querySelector('.pp-used'), null, '用户那一块没有「用了什么」');

  // 项目经理用了什么：他自己的工具和技能、他验收时跑的检查；这件任务开工比开始记的时候早，写一句
  await settle();
  assert.equal(textOf(used('main').querySelector('.fold-h')), '用了什么 工具 6 次 · 技能 2 个');
  used('main').querySelector('.fold-h').fire('click');
  const rows = used('main').querySelectorAll('.pu');
  assert.deepEqual(rows.map((el) => textOf(el.querySelector('.pu-k'))), ['工具', '技能', '跑的检查']);
  assert.deepEqual(rows[0].querySelectorAll('.tool-chip').map((el) => textOf(el)), ['Bash 4', 'Read 2']);
  assert.deepEqual(rows[1].querySelectorAll('.pu-skill').map((el) => textOf(el)), ['技能甲 技能库', 'helper 工具自带']);
  assert.deepEqual(rows[2].querySelectorAll('.pu-check').map((el) => [el.querySelector('.pl-mk').className, textOf(el), el.getAttribute('title')]),
    [['pl-mk is-bad', `${longCmd} 没过`, longCmd], ['pl-mk is-ok', 'node --test test/*.test.mjs 通过', 'node --test test/*.test.mjs']], '命令长了省略，完整的停上去看');
  assert.equal(textOf(used('main').querySelector('.parts-note')), '更早的没有记录');
  used('backend').querySelector('.fold-h').fire('click');
  assert.deepEqual(used('backend').querySelectorAll('.pu').map((el) => textOf(el)), ['工具 Edit 3', '技能 没有用到', '改的文件 app/public/ flow.js']);

  // 点已完成卡上某个人的头像：标出他那一块
  press('t2', faces.querySelectorAll('.av')[1]);
  assert.equal(panel.querySelector('.pp.on').dataset.pp, 'reviewer');
  assert.equal(doc.activeElement, block('reviewer'));
  // 自己把分工合上：面板重画后还合着
  const opened = panel.querySelector('details.parts');
  opened.querySelector('summary').fire('click');
  assert.equal(opened.open, false);
  run("T.tasks[0].note = '有变化'");
  await run('views.flow.update()');
  assert.notEqual(panel.querySelector('details.parts'), opened, '面板整块重画了');
  assert.equal(panel.querySelector('details.parts').open, false);

  // 老任务（做完了、没有分工记录）：写「没有记录」，点了不展开
  node('t3').fire('keydown', { key: 'Enter' });
  const old = panel.querySelector('details.parts');
  assert.equal(old.hidden, true, '明细还没读到，不能断定没有记录');
  await settle();
  assert.deepEqual([old.hidden, old.open, textOf(old)], [false, false, '分工 没有记录']);
  old.querySelector('summary').fire('click');
  assert.equal(old.open, false);
  // 没完成、还没人动过的：和以前一样的顺序，「分工」不占地方
  node('t1').fire('keydown', { key: 'Enter' });
  assert.deepEqual(panel.children.slice(0, 6).map((el) => el.className), ['', 'parts', 'cost', 'doubt', 'proc-wrap', 'edit-fold']);
  assert.deepEqual([panel.querySelector('details.parts').hidden, textOf(panel.querySelector('details.parts'))], [true, '']);
});

test('并行外派等网络重试：每行只带自己的提示，收进「还有 N 人」也保留名字，底下一行能看全', async () => {
  const ids = ['backend', 'reviewer', 'p3', 'p4', 'temp'];
  const parts = ids.map((who, i) => partSeg('j' + i, who, who === 'temp' ? 'cover' : 'write', {
    status: i === 0 || i === 4 ? 'failed' : 'done', coveringName: who === 'temp' ? '前端大师' : null,
  }));
  const jobs = parts.map((p, i) => doneJob({ id: p.key, role: { id: p.who }, status: p.status, started: minsAgo(30 - i),
    ...(p.status === 'failed' ? { networkError: true, retrying: true, netRetryAt: PT0, statusNote: `网络断了，第 ${i + 1} 次自动重试` } : {}),
  }));
  const { run, node, textOf } = partsHarness({ list: () => ({ tasks: { t1: { parts, people: [] } } }) });
  await run(`T.tasks = [task(1, 'doing')]; S.jobs = ${JSON.stringify(jobs)}; showView('flow'); views.flow.update()`);
  const rows = node('t1').querySelectorAll('.pl-row');
  assert.match(rows[0].getAttribute('title'), /网络断了，第 1 次自动重试/);
  assert.doesNotMatch(rows[0].getAttribute('title'), /第 5 次/);
  assert.doesNotMatch(rows[1].getAttribute('title'), /网络断了/);
  assert.match(node('t1').querySelector('.pl-more').getAttribute('title'), /小时工.*接替前端大师.*网络断了，第 5 次自动重试/);
  const note = () => node('t1').querySelector('.pl-note');
  assert.equal(textOf(note()), '2 项在等网络重试');
  assert.equal(note().getAttribute('title'), '后端大师 网络断了，第 1 次自动重试\n小时工 接替前端大师 网络断了，第 5 次自动重试');
  await run("S.jobs[4].retrying = false; views.flow.update()");
  assert.equal(textOf(note()), '后端大师 网络断了，第 1 次自动重试', '不再等重试的那项不算在项数里');
  await run("S.jobs[4].retriedBy = 'new'; views.flow.update()");
  assert.equal(textOf(note()), '后端大师 网络断了，第 1 次自动重试');
  assert.doesNotMatch(node('t1').querySelector('.pl-more').getAttribute('title'), /第 5 次/);
});

test('分工缓存按最近使用淘汰，保留当前项目和打开的任务，连同折叠状态一起清理', async () => {
  const { run, press, panel } = partsHarness({
    list: () => ({ tasks: {} }),
    detail: () => ({ parts: [], people: [], main: { tokens: 800 } }),
  });
  await run("T.tasks = [task(1,'doing'), task(2)]; showView('flow'); views.flow.update()");
  press('t1');
  await settle();
  const box = panel.querySelector('.parts');
  box.querySelector('summary').fire('click');
  box.querySelector('.pp-used button').fire('click');
  await run(`(async () => {
    for (let n = 2; n <= 30; n++) await loadTaskParts('甲', 't' + n).reading;
    foldShut.add('parts:甲:t3');
    foldOpen.add('parts:甲:t3:used:backend:src:demo');
    loadTaskParts('甲', 't2');
    await loadTaskParts('甲', 't31').reading;
  })()`);
  assert.equal(run('partsDetail.size'), 30);
  assert.equal(run("partsDetail.has('甲\\nt1') && partsDetail.has('甲\\nt2') && !partsDetail.has('甲\\nt3')"), true);
  assert.equal(run("foldOpen.has('parts:甲:t1') && foldOpen.has('parts:甲:t1:used:main')"), true);
  assert.equal(run("foldShut.has('parts:甲:t3') || foldOpen.has('parts:甲:t3:used:backend:src:demo')"), false);
  await run(`(async () => {
    await loadParts('乙').reading;
    await loadParts('丙').reading;
    await loadTaskParts('丙', 't1').reading;
    foldShut.add('parts:丙:t1');
    loadParts('乙');
    await loadParts('丁').reading;
  })()`);
  assert.equal(run("[...partsOf.keys()].join()"), '甲,乙,丁');
  assert.equal(run("partsDetail.has('丙\\nt1') || foldShut.has('parts:丙:t1')"), false);
  assert.equal(run("partsDetail.has('甲\\nt1') && foldOpen.has('parts:甲:t1:used:main')"), true);
});

test('分工读失败后即使切走、缓存淘汰再切回来，一分钟内也不重读', async () => {
  const { run, asked } = partsHarness({ list: () => null });
  await run(`(async () => {
    for (const project of ['甲', '乙', '丙', '丁']) {
      current = project;
      await loadParts(project).reading;
    }
  })()`);
  assert.equal(run("partsOf.has('甲')"), false);
  await run("current = '甲'; clock += 59000; loadParts('甲', true).reading");
  assert.equal(asked.length, 4);
  await run("clock += 1000; loadParts('甲').reading");
  assert.equal(asked.length, 5);
});

test('已完成的明细读失败不报成没有记录，也不轮询，再点开时仍遵守一分钟间隔', async () => {
  let ok = false;
  const { run, press, panel, asked, block, textOf } = partsHarness({
    options: { local: { 'zk.flowDone': 'open' } }, list: () => ({ tasks: {} }),
    detail: () => ok ? { parts: [], people: [], main: { tokens: 600 } } : null,
  });
  await run("T.tasks = [task(1, 'done')]; showView('flow'); views.flow.update()");
  press('t1');
  await settle();
  assert.equal(textOf(panel.querySelector('.parts')), '');
  await run('clock += 61000; views.flow.update()');
  assert.equal(asked.length, 2, '做完的任务没有轮询明细');
  press('t1');
  await settle();
  assert.equal(asked.length, 3);
  ok = true;
  run('clock += 59000');
  press('t1');
  assert.equal(asked.length, 3);
  run('clock += 1000');
  press('t1');
  await settle();
  assert.equal(asked.length, 4);
  assert.equal(textOf(block('main').querySelector('.pp-sum')), '用量 600');
});

test('分工：离开项目页后定时刷新不再读清单和明细，回到任务图立即补读', async () => {
  const entry = { parts: exampleParts(), people: examplePeople };
  const { run, ctx, asked, press } = partsHarness({
    options: { files: ['quota-age.js', 'app.js', 'monitor.js', 'member.js', 'now.js', 'parts-table.js', 'flow.js'] },
    list: () => ({ tasks: { t1: entry } }), detail: () => entry,
  });
  const fetch = ctx.fetch;
  ctx.fetch = async (url) => url === '/api/state' ? okJson(run('S')) : url.endsWith('/tasks') ? okJson(run('T')) : fetch(url);
  await run("S.projects[0].state = 'working'; T.tasks = [task(1, 'doing')]; showView('flow'); views.flow.update()");
  press('t1');
  await settle();
  const paths = () => asked.map((u) => u.split('/').at(-1));
  assert.deepEqual(paths(), ['parts', 't1']);
  run("showPage('overview')");
  for (let i = 0; i < 3; i++) await run('clock += 6000; refresh()');
  await settle();
  assert.deepEqual(paths(), ['parts', 't1']);
  run("showPage('project')");
  await settle();
  assert.deepEqual(paths(), ['parts', 't1', 'parts', 't1']);
  run("showView('now'); clock += 12000");
  await run('views.flow.update()');
  assert.equal(asked.length, 4);
  run("showView('flow')");
  await settle();
  assert.deepEqual(paths(), ['parts', 't1', 'parts', 't1', 'parts', 't1']);
  run("showPage('overview'); showPage('project')");
  await settle();
  assert.equal(asked.length, 8, '即使离开不到 5 秒也补读一次');
});

test('分工：切页、切视图、换项目或关闭面板后，在途的明细不再改旧面板或追读', async () => {
  for (const leave of ["showPage('overview')", "showView('now')", "current = '乙'", "$('flowPanel').querySelector('button').fire('click')"]) {
    const late = Promise.withResolvers();
    const entry = { parts: exampleParts(), people: examplePeople };
    const { run, press, block, asked } = partsHarness({ list: () => ({ tasks: { t1: entry } }), detail: () => late.promise });
    await run("S.projects[0].state = 'working'; T.tasks = [task(1,'doing')]; showView('flow'); views.flow.update()");
    press('t1');
    const old = block('backend');
    assert.ok(old);
    run(leave + '; clock += 15000');
    late.resolve({ ...entry, main: { tokens: 400 } });
    await settle();
    assert.equal(block('backend'), old, leave);
    assert.equal(block('main'), null, leave);
    assert.equal(asked.length, 2, leave);
  }
});

// 只在慢响应测试里接管网页的 setTimeout，推进页面的钟，等本轮 Promise 回调处理完
async function slowParts() {
  const late = Promise.withResolvers();
  const h = partsHarness({ list: () => late.promise });
  const timers = [];
  h.ctx.setTimeout = (fn, ms) => timers.push({ fn, at: h.ctx.clock + ms });
  const flush = () => new Promise((resolve) => setImmediate(resolve));
  const tick = async (ms) => {
    h.ctx.clock += ms;
    for (const timer of timers.splice(0)) {
      if (timer.at <= h.ctx.clock) timer.fn();
      else timers.push(timer);
    }
    await flush();
  };
  let paints = 0;
  const nodes = h.$('flowNodes');
  const replace = nodes.replaceChildren.bind(nodes);
  nodes.replaceChildren = (...args) => { paints++; replace(...args); };
  h.run("T.tasks = [task(1,'doing'), task(2)]; showView('flow')");
  await flush();
  const answer = async () => {
    late.resolve({ tasks: { t1: { parts: exampleParts(), people: examplePeople } } });
    await flush();
  };
  return { ...h, tick, answer, paints: () => paints };
}

test('头一回读分工等 600 毫秒，先画卡再补画一次，焦点还在原任务', async () => {
  const { tick, node, doc, answer, paints, asked, run } = await slowParts();
  await tick(599);
  assert.equal(paints(), 0);
  await tick(1);
  assert.equal(paints(), 1);
  assert.equal(node('t1').querySelector('.pl'), null);
  const card = node('t2');
  card.focus();
  await answer();
  assert.equal(node('t1').querySelectorAll('.pl-row').length, 3);
  assert.notEqual(node('t2'), card);
  assert.equal(doc.activeElement, node('t2'));
  await run('views.flow.update()');
  assert.equal(paints(), 2);
  assert.equal(asked.length, 1);
});

test('分工清单晚到时拖卡、连线、拖画布都不补画，松手后再补', async () => {
  for (const mode of ['拖卡', '连线', '拖画布']) {
    const { tick, node, doc, ctx, $, answer, paints, run } = await slowParts();
    await tick(600);
    const canvas = $('flowCanvas');
    const card = node('t1');
    const start = mode === '拖卡' ? card : mode === '连线' ? card.querySelector('.port.out') : canvas;
    const pointer = { clientX: 200, clientY: 90, button: 0, pointerId: 1 };
    doc.elementFromPoint = () => null;
    ctx.requestAnimationFrame = () => 1;
    start.fire('pointerdown', pointer);
    canvas.fire('pointermove', { ...pointer, clientX: 270 });
    await answer();
    assert.equal(paints(), 1, mode);
    assert.equal(node('t1'), card, mode);
    assert.equal(card.querySelector('.pl'), null);
    canvas.fire('pointercancel', { ...pointer, type: 'pointercancel' });
    // 取消连线时会立即重画以还原卡片，另外两种等下一轮刷新
    if (mode !== '连线') await run('views.flow.update()');
    assert.equal(paints(), 2, mode);
    assert.ok(node('t1').querySelector('.pl'));
  }
});

test('清单晚到前离开项目页，既不补画卡片和面板也不追读明细', async () => {
  const { tick, press, panel, run, asked, answer, paints } = await slowParts();
  await tick(600);
  press('t1');
  const box = panel.querySelector('details.parts');
  assert.ok(box.hidden);
  run("showPage('overview')");
  await answer();
  assert.equal(paints(), 1);
  assert.equal(panel.querySelector('details.parts'), box);
  assert.ok(box.hidden);
  assert.deepEqual(asked, ['/api/projects/甲/parts']);
});

test('分工：旧后台没有接口、读失败时卡片和面板都和没有分工一样，不报错，1 分钟内不再问', async () => {
  const { run, $, textOf, node, panel, asked } = partsHarness({ list: () => null });
  await run("T.tasks = [task(1, 'doing')]; showView('flow'); views.flow.update()");
  assert.equal(node('t1').querySelector('.pl'), null);
  assert.ok(node('t1').querySelector('.nm').querySelector('.spin'), '没有清单时名字旁边照旧转圈');
  node('t1').fire('keydown', { key: 'Enter' });
  assert.deepEqual([panel.querySelector('details.parts').hidden, textOf(panel.querySelector('details.parts'))], [true, '']);
  run('clock += 30000');
  await run('views.flow.update()');
  assert.equal(asked.length, 1);
  run('clock += 31000');
  await run('views.flow.update()');
  await settle();
  assert.equal(asked.length, 2, '过了 1 分钟再问一次');
  assert.equal(textOf($('toasts')), '');
});

test('分工的样式：共用的在 style.css，只用现有的颜色变量、不加动效；外派小标签的样式和画法删干净', () => {
  const read = (file) => fs.readFileSync(path.join(PUBLIC, file), 'utf8');
  const css = read('style.css');
  const block = css.slice(css.indexOf('/* 一件任务的分工'));
  assert.match(block, /^\/\* 一件任务的分工/);
  assert.doesNotMatch(block, /#[0-9a-f]{3,8}\b|rgba?\(|animation|transition|backdrop-filter/);
  assert.match(block, /\.pl-row \{[^}]*height: 20px/, '清单一行固定高，卡片多高只看有几行');
  assert.match(block, /\.pl-faces \{[^}]*height: 18px/, '已完成卡上那一排固定一行高');
  assert.match(block, /\.pp:focus-visible \{[^}]*outline: 2px solid var\(--accent\)/);
  for (const file of ['style.css', 'flow.css', 'monitor.css', 'pause.css']) {
    const clean = read(file).replace(/\/\*[\s\S]*?\*\//g, '');
    assert.doesNotMatch(clean, /\.pp(?:\.[\w-]+|\[[^\]]*\])*:focus(?![\w-])/, `${file} 里 .pp 不能有单独的 :focus 规则`);
  }
  assert.match(block, /\.pl-row\.is-live::before \{[^}]*var\(--accent-soft\)/, '正在做的那一行有底色');
  assert.match(block, /\.pl-who \{[^}]*text-overflow: ellipsis/);
  assert.match(block, /\.pu-cmd, \.pu-seen \{[^}]*text-overflow: ellipsis/);
  assert.match(block, /@container proj \(max-width: 600px\) \{\s*\.pp \{/);
  for (const file of ['style.css', 'flow.css', 'monitor.css', 'pause.css']) assert.doesNotMatch(read(file), /jobchip|\.node \.jobs\b/, file);
  assert.doesNotMatch(read('flow.js'), /jobChip|jobchip|NO_LIVE|class: 'jobs'/);
  assert.match(read('flow.css'), /\.node\.past \.pl-faces \{/);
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
  const { run, $, textOf } = awayHarness([awayJob()], { files: ['app.js', 'monitor.js', 'member.js', 'now.js', 'parts-table.js', 'flow.js', 'time.js'] });
  run(`globalThis.opened = []; openJob = async (id) => opened.push(id);
    MON.events = [{ t: Date.now(), event: 'return', status: 'done', project: '乙', fromProject: '甲', job: 'cx-7', taskId: 't1', summary: '乙的结果' }];
    MON.sel = 't1'; views.time.show();`);
  await settle();
  const bar = $('timeBody').querySelectorAll('.tl-bar').find((el) => /记在 乙 · t1 写代码/.test(el.getAttribute('aria-label') || ''));
  assert.ok(bar);
  assert.doesNotMatch(textOf(bar), /…/, '窄条不出现半截字');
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
