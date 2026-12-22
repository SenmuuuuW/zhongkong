// 时间轴（app/public/time.js）：纯函数（窗口与翻页、任务全程窗口、空档折缝换算、并发分小道 packLanes、
// 消息点合并、分工文字与宽度拟合、右端记号、项目经理动作文案）及假 DOM 页面集成测试。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const REPO = fileURLToPath(new URL('..', import.meta.url));
const PUBLIC = path.join(REPO, 'app/public');
const read = (file) => fs.readFileSync(path.join(PUBLIC, file), 'utf8');

function memoryStorage(init = {}) {
  const m = new Map(Object.entries(init));
  return {
    getItem: (k) => (m.has(k) ? m.get(k) : null),
    setItem: (k, v) => m.set(k, String(v)),
    removeItem: (k) => m.delete(k),
    has: (k) => m.has(k),
  };
}

// 假 DOM 测试台：结构与 test/nav-layout.test.mjs 的 createHarness 保持一致，只载入时间轴所需脚本
function createTimeHarness({ partsData = null, taskDetail = null, local = {}, width = 960, padX = 0, projWidth = width } = {}) {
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
      this.clientWidth = width;
      this.offsetWidth = width;
      this.offsetHeight = 100;
      this.scrollLeft = 0;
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
      if (doc.activeElement === this) return;
      const prev = doc.activeElement;
      doc.activeElement = this;
      if (prev && prev !== this) prev.fire('blur');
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
      return { width: this.offsetWidth || width, height: 26, left: 200, top: 200, right: 320, bottom: 226 };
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
      if (id === 'projectView') el.clientWidth = projWidth;
      ids.set(id, el);
    }
    return ids.get(id);
  };

  const recTabs = ensureId('recTabs');
  for (const [rv, label] of [['decisions', '决定记录'], ['calls', '执行记录'], ['events', '事件日志'], ['skills', '技能记录']]) {
    const b = new El('button');
    b.setAttribute('data-rv', rv);
    b.textContent = label;
    recTabs.append(b);
  }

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

  const asked = [];
  const fetchImpl = async (url) => {
    const u = decodeURIComponent(String(url));
    asked.push(u);
    const one = /\/parts\/([^/]+)$/.exec(u);
    if (one) {
      const bodyData = typeof taskDetail === 'function' ? taskDetail(one[1]) : taskDetail;
      return bodyData ? { ok: true, status: 200, json: async () => bodyData } : { ok: false, status: 404, json: async () => ({}) };
    }
    if (u.endsWith('/parts')) {
      const bodyData = typeof partsData === 'function' ? partsData() : partsData;
      return bodyData ? { ok: true, status: 200, json: async () => bodyData } : { ok: false, status: 404, json: async () => ({}) };
    }
    return { ok: true, status: 200, json: async () => ({ events: [], context: [], tasks: [], items: [] }) };
  };

  const localStore = memoryStorage(local);
  const ctx = vm.createContext({
    document: doc,
    Node: El,
    CSS: { escape: (x) => String(x) },
    navigator: { userAgent: '' },
    localStorage: localStore,
    sessionStorage: memoryStorage(),
    location: { hash: '', pathname: '/', search: '' },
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
    getComputedStyle: (el) =>
      el === ensureId('timeBody') && padX > 0
        ? { paddingLeft: `${padX / 2}px`, paddingRight: `${padX / 2}px` }
        : { paddingLeft: '0px', paddingRight: '0px' },
    innerWidth: 1280,
    innerHeight: 800,
    console,
  });
  vm.runInContext('globalThis.window = globalThis; window.addEventListener = () => {}; window.history = { replaceState() {} };', ctx);
  for (const file of ['app.js', 'monitor.js', 'time.js']) {
    vm.runInContext(read(file), ctx, { filename: file });
  }

  vm.runInContext(
    `
    S.engines = { claude: { label: 'Claude Code' }, codex: { label: 'Codex' }, gemini: { label: 'Antigravity' } };
    S.roles = [
      { id: 'pm', name: '项目经理', engine: 'claude', mode: 'self', main: true },
      { id: 'backend', name: '后端大师', engine: 'codex', mode: 'write', model: 'gpt-6.3-astra' },
      { id: 'frontend', name: '前端大师', engine: 'claude', mode: 'write', model: 'claude-opus-5-5' },
      { id: 'reviewer', name: '审查官', engine: 'claude', mode: 'review', model: 'claude-opus-5-5' },
      { id: 'temp', name: '小时工', engine: 'claude', mode: 'self' },
    ];
    S.projects = [{ name: '甲', state: 'working', dir: '/tmp/a' }];
    current = '甲';
    page = 'project';
    MON.project = '甲';
    MON.fetched = Date.now();
    MON.events = [];
    T = { project: '甲', type: 'code', tasks: [] };
  `,
    ctx,
  );

  const textOf = (el) => {
    if (!el) return '';
    if (el.nodeType === 3) return el.textContent;
    return [el.textContent, ...(el.children || []).map(textOf)].filter(Boolean).join(' ');
  };

  const run = (code) => vm.runInContext(code, ctx);
  const json = (code) => JSON.parse(run(`JSON.stringify(${code})`));

  return {
    ctx,
    doc,
    localStore,
    asked,
    $: ensureId,
    textOf,
    run,
    json,
  };
}

const settle = () => new Promise((r) => setTimeout(r, 10));

// ---------- 纯函数测试 ----------

test('时间轴纯函数：窗口三档（1 小时 / 3 小时 / 今天）、前后翻屏与日期时段文案', () => {
  const { run, json } = createTimeHarness();
  const at = (d, h, m = 0) => new Date(2026, 11, d, h, m, 0, 0).getTime();
  const now = at(21, 16, 0);

  const [h0a, h0b] = json(`tlWindow('hour', 0, ${now})`);
  assert.deepEqual([h0a, h0b], [now - 3600e3, now + 5 * 60e3]);
  const [t3a, t3b] = json(`tlWindow('3h', 0, ${now})`);
  assert.deepEqual([t3a, t3b], [now - 3 * 3600e3, now + 5 * 60e3]);
  const [d0a, d0b] = json(`tlWindow('today', 0, ${now})`);
  assert.deepEqual([d0a, d0b], [at(21, 0, 0), now + 5 * 60e3]);
  const midnight = at(21, 0, 10);
  const [m0a] = json(`tlWindow('today', 0, ${midnight})`);
  assert.equal(m0a, midnight - 3600e3);

  const [d1a, d1b] = json(`tlWindow('today', -1, ${now})`);
  assert.deepEqual([d1a, d1b], [at(20, 0, 0), at(21, 0, 0)]);
  const [d2a, d2b] = json(`tlWindow('today', -2, ${now})`);
  assert.deepEqual([d2a, d2b], [at(19, 0, 0), at(20, 0, 0)]);
  const [p3a, p3b] = json(`tlWindow('3h', -1, ${now})`);
  assert.deepEqual([p3a, p3b], [at(21, 10, 0), at(21, 13, 0)]);
  assert.deepEqual(json(`tlWindow('hour', 3, ${now})`), [h0a, h0b]);

  assert.equal(run(`tlWindowLabel('today', 0, ${d0a}, ${d0b}, ${now}, false)`), '');
  assert.equal(run(`tlWindowLabel('today', -1, ${d1a}, ${d1b}, ${now}, false)`), '昨天');
  assert.equal(run(`tlWindowLabel('today', -2, ${d2a}, ${d2b}, ${now}, false)`), '12 月 19 日');
  assert.equal(run(`tlWindowLabel('3h', -1, ${at(20, 14, 0)}, ${at(20, 17, 0)}, ${now}, false)`), '昨天 14:00–17:00');
  assert.equal(run(`tlWindowLabel('3h', -1, ${at(19, 22, 0)}, ${at(20, 1, 0)}, ${now}, false)`), '12 月 19 日 22:00 – 昨天 01:00');
  assert.equal(run(`tlWindowLabel('today', 0, ${at(19, 10, 0)}, ${at(21, 15, 30)}, ${now}, true)`), '12 月 19 日 10:00 – 今天 15:30');
});

test('时间轴纯函数：「看这件任务全程」的窗口（跨天、短段留空、无记录）', () => {
  const { run, json } = createTimeHarness();
  const at = (d, h, m = 0) => new Date(2026, 11, d, h, m, 0, 0).getTime();
  const now = at(21, 16, 0);

  assert.equal(run(`tlTaskWindow([], ${now})`), null);
  const [a, b] = json(`tlTaskWindow([{ from: ${at(19, 18, 0)}, to: ${at(19, 19, 0)} }, { from: ${at(20, 9, 0)}, to: ${at(20, 10, 0)} }], ${now})`);
  assert.equal(a, at(19, 18, 0) - 30 * 60e3);
  assert.equal(b, at(20, 10, 0) + 30 * 60e3);

  const [sa, sb] = json(`tlTaskWindow([{ from: ${at(21, 14, 0)}, to: ${at(21, 14, 3)} }], ${now})`);
  assert.equal(sa, at(21, 13, 50));
  assert.equal(sb, at(21, 14, 13));

  const [la, lb] = json(`tlTaskWindow([{ from: ${at(21, 15, 0)}, to: null }], ${now})`);
  assert.ok(la < at(21, 15, 0) && lb > now);
});

test('时间轴纯函数：时间 ↔ 横坐标换算（无折缝与有折缝），刻度在折缝处断开并避让钳位后的现在标签', () => {
  const { run, json } = createTimeHarness();
  const at = (h, m = 0) => new Date(2026, 11, 21, h, m, 0, 0).getTime();

  const plain = json(`(() => {
    const s = tlScale(${at(15, 0)}, ${at(16, 0)}, [{ from: ${at(15, 10)}, to: ${at(15, 40)} }], { availW: 600, hourPx: 0, collapse: false });
    return {
      totalW: s.totalW, gaps: s.gaps.length,
      x0: s.toX(${at(15, 0)}), xm: s.toX(${at(15, 30)}), x1: s.toX(${at(16, 0)}),
      rt: Math.round(s.toTime(300)),
      w: Math.round(s.widthOf(${at(15, 10)}, ${at(15, 40)})),
    };
  })()`);
  assert.deepEqual(plain, { totalW: 600, gaps: 0, x0: 0, xm: 300, x1: 600, rt: at(15, 30), w: 300 });

  const folded = json(`(() => {
    const s = tlScale(${at(0, 0)}, ${at(16, 5)}, [
      { from: ${at(9, 0)}, to: ${at(11, 0)} },
      { from: ${at(14, 0)}, to: ${at(15, 30)} },
    ], { availW: 600, hourPx: 120, collapse: true, now: ${at(16, 0)} });
    const ticks = tlTicks(s, ${at(16, 0)});
    const nowTagX = tlNowTagX(s.toX(${at(16, 0)}), s.totalW);
    const inGap = ticks.filter((tk) => s.gaps.some((g) => tk.t > g.from && tk.t < g.to));
    const nearNowShown = ticks.filter((tk) => tk.showLabel && Math.abs(tk.x - nowTagX) < 58);
    const probes = [${at(9, 30)}, ${at(10, 45)}, ${at(14, 20)}, ${at(15, 15)}];
    const maxErr = Math.max(...probes.map((t) => Math.abs(s.toTime(s.toX(t)) - t)));
    return {
      gaps: s.gaps.map((g) => ({ label: g.label, short: g.short, display: g.display, w: Math.round(g.w) })),
      mono: s.toX(${at(9, 0)}) < s.toX(${at(11, 0)}) && s.toX(${at(11, 0)}) < s.toX(${at(14, 0)}) && s.toX(${at(14, 0)}) < s.toX(${at(16, 0)}),
      inGap: inGap.length,
      nearNowShown: nearNowShown.length,
      maxErr,
      totalW: s.totalW,
    };
  })()`);
  assert.equal(folded.gaps.length, 2);
  assert.equal(folded.gaps[0].label, '9 小时没有动静');
  assert.equal(folded.gaps[0].display, '9 小时', '96px 窄折缝显示短文案，完整文案留给 title');
  assert.equal(folded.gaps[1].label, '3 小时没有动静');
  assert.equal(folded.gaps[1].display, '3 小时');
  assert.equal(folded.gaps[0].w, 96);
  assert.equal(run("tlFitGapLabel('2 小时没有动静', '2 小时', 96)"), '2 小时', '窄折缝只写短的，不出现半截字');
  assert.equal(run("tlFitGapLabel('2 小时没有动静', '2 小时', 120)"), '2 小时没有动静', '足够宽时照旧写整句');
  assert.equal(folded.mono, true);
  assert.equal(folded.inGap, 0);
  assert.equal(folded.nearNowShown, 0, '靠近钳位后「现在」胶囊的刻度文字全部隐藏，不叠字');
  assert.ok(folded.maxErr < 1);
  assert.ok(folded.totalW >= 600);

  // 全天连续活动（120px/h）：15:30 刻度在 totalW - 70，与钳位到 totalW - 46 的现在胶囊相距 24 < 58 必须隐藏，15:00（相距 84）正常显示
  const clampedOverlap = json(`(() => {
    const s = tlScale(${at(8, 0)}, ${at(16, 5)}, [{ from: ${at(8, 0)}, to: ${at(16, 0)} }], { availW: 800, hourPx: 120, collapse: false });
    const ticks = tlTicks(s, ${at(16, 0)});
    const t1530 = ticks.find((tk) => tk.label === '15:30');
    const t1500 = ticks.find((tk) => tk.label === '15:00');
    return { has1530: !!t1530, show1530: t1530?.showLabel, show1500: t1500?.showLabel };
  })()`);
  assert.deepEqual(clampedOverlap, { has1530: true, show1530: false, show1500: true }, '15:30 靠近钳位后的「现在」标签隐藏，15:00 照常显示');

  const busyW = run(`tlScale(${at(8, 0)}, ${at(22, 0)}, [{ from: ${at(8, 0)}, to: ${at(22, 0)} }], { availW: 800, hourPx: TL_HOUR_PX, collapse: true }).totalW`);
  assert.equal(busyW, 14 * 120);
});

test('时间轴纯函数：packLanes 并发分小道（不重叠 1 道、两件重叠 2 道、首尾相接算不重叠、超过 3 条并成还有 N 段）', () => {
  const { json } = createTimeHarness();
  const pack = (bars) =>
    json(`(() => {
      const r = packLanes(${JSON.stringify(bars)});
      return {
        lanes: r.lanes,
        placed: r.placed.map((x) => [x.bar.id, x.lane]),
        overflow: r.overflow.map((o) => ({ count: o.count, ids: o.bars.map((b) => b.id), from: o.from, to: o.to })),
      };
    })()`);

  assert.deepEqual(pack([{ id: 'a', from: 10, to: 20 }, { id: 'b', from: 30, to: 40 }]), {
    lanes: 1,
    placed: [['a', 0], ['b', 0]],
    overflow: [],
  });
  assert.deepEqual(pack([{ id: 'a', from: 10, to: 20 }, { id: 'b', from: 20, to: 30 }]), {
    lanes: 1,
    placed: [['a', 0], ['b', 0]],
    overflow: [],
  });
  assert.deepEqual(pack([{ id: 'a', from: 10, to: 30 }, { id: 'b', from: 20, to: 40 }]), {
    lanes: 2,
    placed: [['a', 0], ['b', 1]],
    overflow: [],
  });
  const over = pack([
    { id: 'a', from: 10, to: 50 },
    { id: 'b', from: 12, to: 48 },
    { id: 'c', from: 15, to: 45 },
    { id: 'd', from: 18, to: 40 },
    { id: 'e', from: 22, to: 42 },
  ]);
  assert.equal(over.lanes, 3);
  assert.deepEqual(over.placed, [['a', 0], ['b', 1], ['c', 2]]);
  assert.deepEqual(over.overflow, [{ count: 2, ids: ['d', 'e'], from: 18, to: 42 }]);
});

test('时间轴纯函数：消息点合并（相距 < 8px 合成带数字的点、>= 8px 保持分开）', () => {
  const { json } = createTimeHarness();
  const at = (h, m) => new Date(2026, 11, 21, h, m, 0, 0).getTime();
  const groups = json(`tlGroupMarks([
    { at: ${at(10, 2)} }, { at: ${at(10, 3)} }, { at: ${at(10, 5)} }, { at: ${at(10, 7)} }, { at: ${at(10, 9)} },
    { at: ${at(10, 30)} },
  ], (t) => (t - ${at(10, 0)}) / 60e3 * 2, 8)`);
  assert.equal(groups.length, 2);
  assert.equal(groups[0].count, 5);
  assert.equal(groups[0].title, '5 条消息，10:02–10:09');
  assert.equal(groups[1].count, 1);
  assert.equal(groups[1].title, '10:30 你发了消息');
});

test('时间轴纯函数：条上的字、悬停小卡去重接替、宽度拟合（不出半截字）、右端记号、项目经理动作文案', () => {
  const { run, json } = createTimeHarness();
  const lbl = (arg) => json(`tlBarLabel(${JSON.stringify(arg)})`);

  assert.deepEqual(lbl({ taskId: 't154', part: { part: 'rework', mode: 'write', round: 1 } }), { full: 't154 返工 1', short: 't154' });
  assert.deepEqual(lbl({ taskId: 't154', part: { part: 'rework', mode: 'write', round: 2 } }), { full: 't154 返工 2', short: 't154' });
  assert.deepEqual(lbl({ taskId: 't154', part: { part: 'review', mode: 'review', round: 2 } }), { full: 't154 审查 第 2 轮', short: 't154' });
  assert.deepEqual(lbl({ taskId: 't154', part: { part: 'review', mode: 'review', round: 1 } }), { full: 't154 审查', short: 't154' });
  assert.deepEqual(lbl({ taskId: 't141', part: { part: 'cover', mode: 'write', coveringName: '后端大师' } }), { full: 't141 小时工接替后端大师', short: 't141' });
  assert.deepEqual(lbl({ taskId: 't87', part: { part: 'resume', mode: 'write' } }), { full: 't87 接着做', short: 't87' });
  assert.deepEqual(lbl({ taskId: 't9', job: { kind: 'codex', mode: 'write' } }), { full: 't9 写代码', short: 't9' });
  assert.deepEqual(lbl({ taskId: 't9', job: { kind: 'claude', mode: 'write', coveringFor: 'codex' } }), { full: 't9 小时工顶班 · 写代码', short: 't9' });

  // 悬停小卡里的「哪一部分」：接替时不再重复「小时工接替后端大师」，只写干的是什么
  assert.equal(run("tlTipPart({ part: 'cover', mode: 'write', coveringName: '后端大师' })"), '写代码');
  assert.equal(run("tlTipPart({ part: 'rework', mode: 'write', round: 1 })"), '返工 1');
  assert.equal(run("tlTipPart({ part: 'review', mode: 'review', round: 2 })"), '审查 第 2 轮');
  assert.equal(run("tlSegNote({ shared: ['t155'], inferred: true })"), '和 t155 一起 · 派活时没挂任务号，按账本归到这件任务');

  assert.equal(run("tlFitLabel('t154 返工 1', 't154', 110, 14)"), 't154 返工 1');
  assert.equal(run("tlFitLabel('t154 返工 1', 't154', 50, 0)"), 't154');
  assert.equal(run("tlFitLabel('t154 返工 1', 't154', 24, 0)"), '');

  assert.equal(run("tlBarBadge({ outcome: 'adopted' }).kind"), 'ok');
  assert.equal(run("tlBarBadge({ outcome: 'discarded' }).kind"), 'bad');
  assert.deepEqual(json("tlBarBadge({ mustFix: 3 })"), { kind: 'warn', text: '3', w: 16, label: '3 项必改' });
  assert.equal(run("tlBarBadge({})"), null);

  const at1636 = new Date(2026, 11, 21, 16, 36, 0, 0).getTime();
  assert.equal(run(`tlActionText('t141', { part: 'check', status: 'done', runs: 3, started: ${at1636}, ended: ${at1636} })`), '16:36 验收 t141：跑了 3 次，最后通过');
  assert.equal(run(`tlActionText('t141', { part: 'check', status: 'failed', runs: 2, started: ${at1636}, ended: ${at1636} })`), '16:36 验收 t141：跑了 2 次，最后没过');
  assert.equal(run(`tlActionText('t141', { part: 'merge', status: 'done', started: ${at1636}, ended: ${at1636} })`), '16:36 合并 t141');
  assert.equal(run(`tlActionText('t141', { part: 'merge', status: 'done', unchecked: true, started: ${at1636}, ended: ${at1636} })`), '16:36 合并 t141：没验就合了');
  assert.equal(run(`tlActionText('t141', { part: 'discard', status: 'done', started: ${at1636}, ended: ${at1636} })`), '16:36 放弃改动 t141');
});

// ---------- 页面集成测试 ----------

test('时间轴页面：分小道与连线、分工文案与右端记号、项目经理动作与自己动手、消息点合并、悬停小卡与刷新焦点/悬停清理、roving tabindex', async () => {
  const now = new Date(2026, 11, 21, 16, 0, 0, 0).getTime();
  const at = (h, m) => new Date(2026, 11, 21, h, m, 0, 0).getTime();
  const iso = (h, m) => new Date(at(h, m)).toISOString();

  const partsData = {
    updated: now,
    tasks: {
      t154: {
        parts: [
          {
            key: 'j1', who: 'backend', name: '后端大师', engine: 'codex', part: 'rework', mode: 'write', round: 1,
            jobId: 'j1', status: 'done', started: at(14, 0), ended: at(15, 0), ms: 3600e3,
            changes: 4, outcome: 'adopted', tokens: 24000, toolCount: 15, errorCount: 1, shared: ['t155'], inferred: true,
          },
          {
            key: 'j2', who: 'reviewer', name: '审查官', engine: 'claude', part: 'review', mode: 'review', round: 2,
            jobId: 'j2', status: 'done', started: at(15, 5), ended: at(15, 50), ms: 2700e3,
            mustFix: 2, suggestions: 1, tokens: 0, toolCount: 0,
          },
          {
            key: 'main:check:j1', who: 'main', name: '项目经理', engine: 'claude', part: 'check',
            jobId: 'j1', status: 'done', started: at(15, 0), ended: at(15, 3), ms: 180e3, runs: 3, failed: 1,
          },
          {
            key: 'main:merge:j1', who: 'main', name: '项目经理', engine: 'claude', part: 'merge',
            jobId: 'j1', status: 'done', started: at(15, 4), ended: at(15, 4), ms: 0, outcome: 'adopted',
          },
        ],
        people: [
          { who: 'main', name: '项目经理', engine: 'claude', parts: ['check', 'merge'], ms: 180e3, approxMs: 0, tokens: 8000, jobs: 0 },
          { who: 'backend', name: '后端大师', engine: 'codex', parts: ['rework'], ms: 3600e3, approxMs: 0, tokens: 24000, jobs: 1 },
          { who: 'reviewer', name: '审查官', engine: 'claude', parts: ['review'], ms: 2700e3, approxMs: 0, tokens: null, jobs: 1 },
        ],
      },
      t155: {
        parts: [
          {
            key: 'main:check:j1', who: 'main', name: '项目经理', engine: 'claude', part: 'check',
            jobId: 'j1', status: 'done', started: at(15, 0), ended: at(15, 3), ms: 180e3, runs: 3, failed: 1, shared: ['t154'],
          },
        ],
        people: [],
      },
      t141: {
        parts: [
          {
            key: 'j3', who: 'temp', name: '小时工', engine: 'claude', part: 'cover', mode: 'write',
            coveringFor: 'backend', coveringName: '后端大师', jobId: 'j3', status: 'done',
            started: at(14, 15), ended: at(15, 30), ms: 4500e3, outcome: 'discarded',
          },
          {
            key: 'main:direct:1', who: 'main', name: '项目经理', engine: 'claude', part: 'direct',
            jobId: null, status: 'done', started: at(14, 10), ended: at(14, 40), ms: 1800e3, approx: true, as: 'pm', asName: '项目经理',
          },
        ],
        people: [{ who: 'temp', name: '小时工', engine: 'claude', parts: ['cover'], ms: 4500e3, approxMs: 0, tokens: null, jobs: 1 }],
      },
    },
  };

  const h = createTimeHarness({ partsData, local: { 'zk.timeRange': 'today' }, width: 900 });
  const { run, $, doc, textOf } = h;
  run(`
    Date.now = () => ${now};
    MON.fetched = ${now};
    T.tasks = [
      { id: 't154', title: '分工后台', who: 'backend', status: 'done', updated: '${iso(15, 55)}' },
      { id: 't155', title: '任务图展开', who: 'frontend', status: 'done', updated: '${iso(15, 55)}' },
      { id: 't141', title: '权限保护', who: 'backend', status: 'doing', updated: '${iso(15, 30)}' },
    ];
    S.jobs = [
      { id: 'j1', project: '甲', role: { id: 'backend' }, kind: 'codex', mode: 'write', status: 'done', taskId: 't154', title: '分工后台', started: '${iso(14, 0)}', ended: '${iso(15, 0)}', outcome: 'adopted', changes: ['a.js', 'b.js', 'c.js', 'd.js'] },
      { id: 'j2', project: '甲', role: { id: 'reviewer' }, kind: 'claude', mode: 'review', round: 2, status: 'done', taskId: 't154', title: '分工后台', started: '${iso(15, 5)}', ended: '${iso(15, 50)}', mustFix: 2, suggestions: 1 },
      { id: 'j3', project: '甲', role: { id: 'backend' }, kind: 'claude', coveringFor: 'codex', mode: 'write', status: 'done', taskId: 't141', title: '权限保护', started: '${iso(14, 15)}', ended: '${iso(15, 30)}', outcome: 'discarded' },
      { id: 'j4', project: '甲', role: { id: 'backend' }, kind: 'codex', mode: 'write', status: 'done', taskId: 't141', title: '并发3', started: '${iso(14, 20)}', ended: '${iso(15, 10)}' },
      { id: 'j5', project: '甲', role: { id: 'backend' }, kind: 'codex', mode: 'write', status: 'done', taskId: 't141', title: '并发4', started: '${iso(14, 25)}', ended: '${iso(15, 5)}' },
    ];
    MON.events = [
      { t: ${at(14, 0)}, event: 'prompt', session: 's1' },
      { t: ${at(14, 1)}, event: 'prompt', session: 's1' },
      { t: ${at(14, 2)}, event: 'prompt', session: 's1' },
      { t: ${at(15, 55)}, event: 'stop', session: 's1' },
    ];
    views.time.show();
  `);
  await settle();

  const root = $('timeBody');
  const rangeBtns = root.querySelectorAll('.tl-bar-top .seg button');
  assert.deepEqual(rangeBtns.map((b) => textOf(b)), ['1 小时', '3 小时', '今天']);
  assert.equal(rangeBtns[2].classList.contains('on'), true);

  const gapHead = root.querySelector('.tl-gap-head');
  assert.ok(gapHead);
  assert.equal(textOf(gapHead), '14 小时', '96px 窄折缝里只写短的，不截成半截字');
  assert.equal(gapHead.getAttribute('title'), '14 小时没有动静', '折缝完整文案放在悬停提示里');

  const j1El = root.querySelector('[data-key="job:j1"]');
  const j2El = root.querySelector('[data-key="job:j2"]');
  const j3El = root.querySelector('[data-key="job:j3"]');
  assert.ok(j1El && j2El && j3El);
  assert.notEqual(j1El.style.top, j3El.style.top, '并发两件事应上下分开');
  assert.match(textOf(j1El), /t154 返工 1/);
  assert.ok(j1El.querySelector('.pl-mk.is-ok'));
  assert.match(textOf(j2El), /t154 审查 第 2 轮/);
  assert.equal(textOf(j2El.querySelector('.tl-badge-num')), '2');
  assert.match(textOf(j3El), /t141 小时工接替后端大师/);
  assert.ok(j3El.querySelector('.pl-mk.is-bad'));
  const moreBtn = root.querySelector('.tl-more');
  assert.ok(moreBtn && textOf(moreBtn) === '还有 1 段');

  const t154Links = root.querySelectorAll('.tl-link[data-task="t154"]');
  const t141Links = root.querySelectorAll('.tl-link[data-task="t141"]');
  assert.ok(t154Links.length >= 2 && t141Links.length >= 2);
  assert.notEqual(t154Links[0].style.height, t141Links[0].style.height, '不同小道的连线接到各自小道');

  // roving tabindex：每行只保留 1 个 tabindex="0"，左右方向键行内移动，上下方向键换行；不可点条 role="note"，消息点 role="img"
  const rows = root.querySelectorAll('.tl-row');
  for (const r of rows) {
    const stops = r.querySelectorAll('[tabindex="0"]');
    assert.equal(stops.length, 1, '有内容的每一行只设 1 个 Tab 停靠点');
  }
  assert.equal(root.querySelector('.tl-bar.static').getAttribute('role'), 'note');
  assert.equal(root.querySelector('.tl-mark.multi').getAttribute('role'), 'img');
  // 后端大师一行内用 ArrowRight 从 j1 移到 j3，触发方向键自动滚入视野时不误关小卡；用户主动滚轮滚动才收起小卡
  const track = root.querySelector('.tl-track');
  j1El.focus();
  assert.equal(doc.activeElement, j1El);
  assert.equal(j1El.getAttribute('tabindex'), '0');
  j1El.fire('keydown', { key: 'ArrowRight' });
  assert.equal(doc.activeElement, j3El, '行内按右方向键应移到按时间排的下一项');
  assert.equal(j1El.getAttribute('tabindex'), '-1');
  assert.equal(j3El.getAttribute('tabindex'), '0');
  const tip = doc.body.querySelector('.tl-tip');
  assert.equal(tip.hidden, false);
  track.fire('scroll');
  assert.equal(tip.hidden, false, '方向键触发的自动滚动应重定位小卡而不是关掉');
  assert.match(textOf(tip), /小时工接替后端大师 · 写代码/);
  assert.doesNotMatch(textOf(tip), /小时工接替后端大师 · 小时工接替后端大师/);
  track.fire('wheel');
  track.fire('scroll');
  assert.equal(tip.hidden, true, '用户主动滚轮滚动时收起小卡');
  // 按左方向键回到 j1，检查 inferred 与 shared 说明
  j3El.fire('keydown', { key: 'ArrowLeft' });
  assert.equal(doc.activeElement, j1El);
  const j1Tip = textOf(tip);
  assert.match(j1Tip, /t154 分工后台/);
  assert.match(j1Tip, /后端大师 · 返工 1/);
  assert.match(j1Tip, /改了 4 个文件/);
  assert.match(j1Tip, /用量 2\.4 万/);
  assert.match(j1Tip, /工具 15 次（1 次出错）/);
  assert.match(j1Tip, /和 t155 一起 · 派活时没挂任务号，按账本归到这件任务/);
  // 悬停到 j2（tokens=0, toolCount=0）：不写 0
  j1El.blur();
  j2El.fire('mouseenter');
  assert.doesNotMatch(textOf(tip), /用量|工具/);

  // 必须修：自动刷新复用同一个 .tl-track 节点（不打断滚动条拖拽、不弹回横向滚动位置），同时清理未触发 mouseleave 的旧悬停小卡
  track.scrollLeft = 88;
  track.fire('wheel');
  track.fire('scroll');
  j2El.fire('mouseenter');
  assert.equal(tip.hidden, false);
  assert.equal(j3El.classList.contains('dim'), true);
  run(`MON.events.push({ t: ${at(15, 58)}, event: 'stop', session: 's1' });`);
  await run('views.time.update()');
  assert.strictEqual(root.querySelector('.tl-track'), track, '自动刷新复用同一个 .tl-track 节点，不打断滚动条拖拽');
  assert.equal(track.scrollLeft, 88, '自动刷新不把横向滚动弹回去');
  assert.equal(tip.hidden, true, '自动刷新重画后不再残留悬停小卡');
  assert.equal(root.querySelector('[data-key="job:j3"]').classList.contains('dim'), false, '自动刷新后悬停变暗态清除不卡死');

  // 聚焦到新画出的 j1 后按 Esc 收起小卡，再触发自动刷新：焦点放回新 j1，且小卡保持收起不重弹；回车选中 t154 后小卡也不重弹
  const j1Fresh = root.querySelector('[data-key="job:j1"]');
  j1Fresh.focus();
  assert.equal(tip.hidden, false);
  j1Fresh.fire('keydown', { key: 'Escape' });
  assert.equal(tip.hidden, true);
  run(`MON.events.push({ t: ${at(15, 59)}, event: 'stop', session: 's1' });`);
  await run('views.time.update()');
  const j1After = root.querySelector('[data-key="job:j1"]');
  assert.notStrictEqual(j1After, j1Fresh);
  assert.strictEqual(doc.activeElement, j1After, '自动刷新后键盘焦点放回同一条');
  assert.equal(tip.hidden, true, '按 Esc 关过小卡后，自动刷新放回焦点不再重弹小卡');

  j1After.fire('keydown', { key: 'Enter' });
  assert.equal(tip.hidden, true, '回车选中任务后小卡保持关闭不重弹');
  const detail = root.querySelector('.tl-detail');
  assert.equal(run('views.flow'), undefined, '测试台未加载 flow.js，分工显示走 views.time.active');
  const partsBoxEl = detail.querySelector('details[data-parts]');
  assert.ok(partsBoxEl);
  assert.equal(partsBoxEl.hidden, false, '时间轴选中任务后 details[data-parts] 应显示而非隐藏');
  assert.deepEqual(partsBoxEl.querySelectorAll('.pp-id b').map(textOf), ['项目经理', '后端大师', '审查官']);
  assert.equal(run("views.time.active('甲', 't154')"), true);
  assert.equal(run("views.time.active('乙', 't154')"), false, '项目不对时 views.time.active 为假');
  assert.equal(run("views.time.active('甲', 't141')"), false, '没选中这件任务时 views.time.active 为假');
  assert.equal(detail.querySelector('.split'), null);
  assert.equal(detail.querySelector('.legend2'), null);
  assert.match(textOf(detail), /后端大师/);
  assert.match(textOf(detail), /进程/);

  // 共用外派 j1（t154 + shared t155）及其项目经理验收动作按 seg.key 去重：选中 t155 时条和动作点都点亮且不重复画
  await run("monSelect('t155'); views.time.update();");
  assert.equal(root.querySelector('[data-key="job:j1"]').classList.contains('hl'), true, '共用外派在选中关联任务 t155 时照样点亮');
  assert.equal(root.querySelector('[data-key="job:j1"]').classList.contains('dim'), false);
  assert.equal(root.querySelectorAll('[data-key="act:main:check:j1"]').length, 1, '共用外派的项目经理验收标记按 seg.key 去重只画一个');
  assert.equal(root.querySelector('[data-key="act:main:check:j1"]').classList.contains('hl'), true, '合并后的项目经理验收标记在选中关联任务 t155 时照样点亮');

  // 项目经理行动作标记、自己动手估算条与「你」一行合并消息点
  const acts = root.querySelectorAll('.tl-act');
  assert.equal(acts.length, 2);
  assert.equal(acts[0].getAttribute('title'), '15:03 验收 t154：跑了 3 次，最后通过');
  assert.equal(acts[1].getAttribute('title'), '15:04 合并 t154');
  const directEl = root.querySelector('[data-key="direct:main:direct:1"]');
  assert.ok(directEl);
  assert.match(directEl.getAttribute('title'), /约 /);
  const mark = root.querySelector('.tl-mark.multi');
  assert.ok(mark && textOf(mark) === '3');
  assert.equal(mark.getAttribute('title'), '3 条消息，14:00–14:02');

  // 往前翻一屏到昨天（且已选中 t155）：窗口外的新动态不触发整块重画；聚焦「回到现在」点击后按钮消失，焦点回退到「◀」
  root.querySelector('[data-key="ctl:prev"]').fire('click');
  assert.equal(textOf(root.querySelector('.tl-period')), '昨天');
  const prevTopBar = root.querySelector('.tl-bar-top');
  run(`MON.events.push({ t: ${at(15, 59)} + 5000, event: 'stop', session: 's1' });`);
  await run('views.time.update()');
  assert.strictEqual(root.querySelector('.tl-bar-top'), prevTopBar, '看昨天历史窗口时，今天无关新动态不触发整块重画');
  const nowBtn = root.querySelector('[data-key="ctl:now"]');
  nowBtn.focus();
  nowBtn.fire('click');
  assert.equal(root.querySelector('.tl-period'), null);
  assert.strictEqual(doc.activeElement, root.querySelector('[data-key="ctl:prev"]'), '回到现在按钮消失后焦点回退到往前翻按钮，不掉回 body');
});

test('时间轴页面：「看这件任务全程」用分工补齐老任务并按 jobId 去重；切离项目页后停轮询并收小卡；3 小时空态文案准确；同步刷新 MON.panel', async () => {
  const now = new Date(2026, 11, 21, 16, 0, 0, 0).getTime();
  const oldStart = new Date(2026, 11, 18, 10, 0, 0, 0).getTime();
  const oldEnd = new Date(2026, 11, 18, 11, 0, 0, 0).getTime();
  const dupStart = new Date(2026, 11, 19, 14, 0, 0, 0).getTime();
  const dupEnd = new Date(2026, 11, 19, 15, 0, 0, 0).getTime();

  const partsData = {
    updated: now,
    tasks: {
      t10: {
        parts: [
          { key: 'old-1', who: 'backend', name: '后端大师', engine: 'codex', part: 'write', mode: 'write', jobId: 'old-1', status: 'done', started: oldStart, ended: oldEnd, ms: 3600e3 },
          { key: 'dup-1', who: 'reviewer', name: '审查官', engine: 'claude', part: 'review', mode: 'review', round: 2, jobId: 'dup-1', status: 'done', started: dupStart, ended: dupEnd, ms: 3600e3 },
        ],
        people: [
          { who: 'backend', name: '后端大师', engine: 'codex', parts: ['write'], ms: 3600e3, approxMs: 0, tokens: null, jobs: 1 },
          { who: 'reviewer', name: '审查官', engine: 'claude', parts: ['review'], ms: 3600e3, approxMs: 0, tokens: null, jobs: 1 },
        ],
      },
    },
  };

  const h = createTimeHarness({ partsData, taskDetail: partsData.tasks.t10, width: 960 });
  const { run, $, doc, asked, textOf } = h;
  run(`
    Date.now = () => ${now};
    MON.fetched = ${now};
    T.tasks = [{ id: 't10', title: '跨天老任务', who: 'backend', status: 'done', updated: '${new Date(dupEnd).toISOString()}' }];
    S.jobs = [
      { id: 'dup-1', project: '甲', role: { id: 'reviewer' }, kind: 'claude', mode: 'review', round: 2, status: 'done', taskId: 't10', title: '跨天老任务', started: '${new Date(dupStart).toISOString()}', ended: '${new Date(dupEnd).toISOString()}' },
    ];
    MON.sel = 't10';
    views.time.show();
  `);
  await settle();

  const root = $('timeBody');
  // 未加载 flow.js 时，选中任务并读回分工后 details[data-parts] 显示且包含人名块
  assert.equal(run('views.flow'), undefined);
  const partsEl = root.querySelector('.tl-detail details[data-parts]');
  assert.ok(partsEl);
  assert.equal(partsEl.hidden, false, '选中任务且分工读回来后 details[data-parts] 不应隐藏');
  assert.deepEqual(partsEl.querySelectorAll('.pp-id b').map(textOf), ['后端大师', '审查官']);
  // 切到「3 小时」且最近 3 小时没有动态：空态应写「最近 3 小时暂无动态」，不误写「今天暂无动态」
  root.querySelector('[data-key="ctl:range:3h"]').fire('click');
  assert.match(textOf(root.querySelector('.tl-empty')), /最近 3 小时暂无动态，可切换到 「今天」 查看。/);

  // 点「看这件任务全程」：老任务从分工补齐，两边都有的 dup-1 只画一次
  const fullBtn = root.querySelector('[data-key="ctl:task"]');
  assert.ok(fullBtn && !fullBtn.disabled);
  fullBtn.fire('click');
  assert.match(textOf(root.querySelector('.tl-period')), /12 月 18 日 .* – 12 月 19 日 /);
  const bars = root.querySelectorAll('.tl-bar');
  assert.equal(bars.length, 2);
  assert.ok(root.querySelector('[data-key="part:old-1"]'));
  assert.ok(root.querySelector('[data-key="job:dup-1"]'));

  // 建议 7：打开「全部动态」面板后，时间轴刷新会同步更新 MON.panel
  run(`openFeedPanel(); MON.events.push({ t: ${now}, event: 'stop' });`);
  await run('views.time.update()');
  assert.match(textOf($('monPanel')), /已完成本轮处理/);
  run('closeMonPanel()');

  // 必须修 3：切离项目页（page = 'overview'，未调 hide）→ 立刻收掉小卡、不再发 /feed 或 /parts 请求；切回项目页后恢复刷新
  root.querySelector('[data-key="part:old-1"]').fire('mouseenter');
  const tip = doc.body.querySelector('.tl-tip');
  assert.equal(tip.hidden, false);
  const reqCount = asked.length;
  run(`page = 'overview'; MON.fetched = 0;`);
  await run('views.time.update()');
  assert.equal(tip.hidden, true, '切离项目页后残留的悬停小卡应立即收起');
  assert.equal(asked.length, reqCount, '切离项目页后不再发 /feed 或 /parts 请求');

  run(`page = 'project'; MON.fetched = 0;`);
  await run('views.time.update()');
  assert.ok(asked.length > reqCount, '切回项目页后恢复拉取与刷新');

  // views.time.active 与 refreshParts 门禁：项目不对、没选中这件、隐藏后均为假；hide() 或取消选中后再 refreshParts 不发 /parts/<id> 请求
  const detailReqs = () => asked.filter((u) => u.includes('/parts/')).length;
  assert.equal(run("views.time.active('甲', 't10')"), true);
  assert.equal(run("views.time.active('乙', 't10')"), false, '项目不对时 active 为假');
  assert.equal(run("views.time.active('甲', 't99')"), false, '没选中这件任务时 active 为假');

  run('partsDetail.clear(); views.time.hide();');
  assert.equal(run("views.time.active('甲', 't10')"), false, '时间轴隐藏后 active 为假');
  const afterHide = detailReqs();
  run("refreshParts($('timeBody'), true)");
  await settle();
  assert.equal(detailReqs(), afterHide, 'views.time.hide() 之后再 refreshParts 不发 /parts/<id> 请求');

  run('views.time.show()');
  await settle();
  const afterShow = detailReqs();
  assert.ok(afterShow > afterHide, '重新显示时间轴后会补读 /parts/<id>');

  run('partsDetail.clear(); views.time.selected(null);');
  assert.equal(run("views.time.active('甲', 't10')"), false, '取消选中后对原任务 active 为假');
  run("refreshParts($('timeBody'), true)");
  await settle();
  assert.equal(detailReqs(), afterShow, '取消选中后再 refreshParts 不发 /parts/<id> 请求');

  run("monSelect('t10'); views.time.update();");
  await settle();
  const cancelBtn = root.querySelector('.tl-detail .mp-head button');
  assert.equal(textOf(cancelBtn), '取消选中');
  cancelBtn.fire('click');
  assert.equal(run("views.time.active('甲', 't10')"), false);
  const afterCancel = detailReqs();
  run("partsDetail.clear(); refreshParts($('timeBody'), true);");
  await settle();
  assert.equal(detailReqs(), afterCancel, '点「取消选中」后再 refreshParts 不发 /parts/<id> 请求');
});

test('时间轴页面：扣除 #timeBody 左右 padding 不出多余横向滚动条、程序化滚动不误关小卡、方向键跨空行与边界、原焦点条滑出窗口回退', async () => {
  const now = new Date(2026, 11, 21, 16, 0, 0, 0).getTime();
  const at = (h, m) => new Date(2026, 11, 21, h, m, 0, 0).getTime();
  const iso = (h, m) => new Date(at(h, m)).toISOString();

  // 1) 1280px 三栏布局下 #timeBody 宽 712、Mac 左右 padding 共 36px：默认「1 小时」总宽应正好等于 712 - 36 - 2 = 674，不出横向滚动条
  const h = createTimeHarness({ width: 712, padX: 36, projWidth: 712 });
  const { run, $, doc } = h;
  run(`
    Date.now = () => ${now};
    MON.fetched = ${now};
    T.tasks = [
      { id: 't1', title: '早段任务', who: 'backend', status: 'done', updated: '${iso(15, 10)}' },
      { id: 't2', title: '晚段任务', who: 'backend', status: 'doing', updated: '${iso(15, 50)}' },
    ];
    S.jobs = [
      { id: 'b0', project: '甲', role: { id: 'backend' }, kind: 'codex', mode: 'write', status: 'done', taskId: 't1', title: '上午铺满', started: '${iso(8, 0)}', ended: '${iso(14, 50)}' },
      { id: 'b1', project: '甲', role: { id: 'backend' }, kind: 'codex', mode: 'write', status: 'done', taskId: 't1', title: '早段任务', started: '${iso(15, 2)}', ended: '${iso(15, 10)}' },
      { id: 'b2', project: '甲', role: { id: 'backend' }, kind: 'codex', mode: 'write', status: 'done', taskId: 't2', title: '晚段任务', started: '${iso(15, 30)}', ended: '${iso(15, 50)}' },
    ];
    // 「你」一行有 1 条待处理，「项目经理」一行 0 项（空行），「后端大师」一行 2 项
    MON.events = [
      { t: ${at(15, 25)}, event: 'ask', inbox: 'in1', title: '确认方案' },
      { t: ${at(15, 30)}, event: 'answered', inbox: 'in1' },
    ];
    views.time.show();
  `);
  await settle();

  const root = $('timeBody');
  const wrap = root.querySelector('.tl');
  assert.equal(parseFloat(wrap.style['--tl-label-raw']) + parseFloat(wrap.style['--tl-w']), 712 - 36 - 2, '1 小时档总宽扣除 #timeBody 左右 padding 与边框，不出横向滚动条');

  // 2) roving tabindex：首尾边界不越界，ArrowUp/ArrowDown 跨过 0 项空行（项目经理行）
  const mainRow = root.querySelector('.tl-row[data-row-key="main"]');
  assert.equal(mainRow.querySelectorAll('[tabindex="0"]').length, 0, '无内容的空行没有 Tab 停靠点');
  const askEl = root.querySelector('[data-key="ask:' + at(15, 25) + ':确认方案"]');
  const b1El = root.querySelector('[data-key="job:b1"]');
  const b2El = root.querySelector('[data-key="job:b2"]');
  assert.ok(askEl && b1El && b2El);
  askEl.focus();
  askEl.fire('keydown', { key: 'ArrowLeft' });
  assert.strictEqual(doc.activeElement, askEl, '行首按 ArrowLeft 不越界');
  askEl.fire('keydown', { key: 'ArrowRight' });
  assert.strictEqual(doc.activeElement, askEl, '行尾按 ArrowRight 不越界');
  askEl.fire('keydown', { key: 'ArrowUp' });
  assert.strictEqual(doc.activeElement, askEl, '首行按 ArrowUp 不越界');
  askEl.fire('keydown', { key: 'ArrowDown' });
  assert.strictEqual(doc.activeElement, b1El, 'ArrowDown 应跳过 0 项空行落到下一有内容行');
  b1El.fire('keydown', { key: 'ArrowLeft' });
  assert.strictEqual(doc.activeElement, b1El);
  b1El.fire('keydown', { key: 'ArrowRight' });
  assert.strictEqual(doc.activeElement, b2El);
  b2El.fire('keydown', { key: 'ArrowRight' });
  assert.strictEqual(doc.activeElement, b2El, '行尾继续按 ArrowRight 不越界');
  b2El.fire('keydown', { key: 'ArrowUp' });
  assert.strictEqual(doc.activeElement, askEl, 'ArrowUp 应跳过 0 项空行回到上一有内容行');

  // 3) 原焦点条随时间滑出「1 小时」窗口：焦点静默回退到同行剩余项 b2，不掉回 body 也不误弹小卡
  const tip = doc.body.querySelector('.tl-tip');
  b1El.focus();
  assert.equal(tip.hidden, false);
  const later = at(16, 15);
  run(`Date.now = () => ${later}; MON.fetched = ${later};`);
  await run('views.time.update()');
  assert.equal(root.querySelector('[data-key="job:b1"]'), null);
  assert.strictEqual(doc.activeElement, root.querySelector('[data-key="job:b2"]'), '原焦点条滑出窗口后，焦点回退到同行停靠点');
  assert.equal(tip.hidden, true, '回退到别的条时不自动弹出意外小卡');

  // 4) 切到「今天」触发程序化滚到最右：紧随其后的异步 scroll 事件不误关已打开的小卡
  const track = root.querySelector('.tl-track');
  const todayBtn = root.querySelector('[data-key="ctl:range:today"]');
  todayBtn.focus();
  todayBtn.fire('click');
  assert.ok(track.scrollLeft > 0, '今天档内容超宽时程序化滚到「现在」可见');
  root.querySelector('[data-key="job:b2"]').focus();
  assert.equal(tip.hidden, false);
  track.fire('scroll');
  assert.equal(tip.hidden, false, '程序化滚动触发的异步 scroll 事件不误关小卡');
  track.fire('wheel');
  track.fire('scroll');
  assert.equal(tip.hidden, true, '用户主动滚动时收起小卡');

  // 5) <= 600px 窄窗 + Windows 28px padding：名字列按 112px 扣减，与 @container proj (max-width: 600px) 一致
  const narrow = createTimeHarness({ width: 560, padX: 28, projWidth: 560 });
  narrow.run(`
    Date.now = () => ${now};
    MON.fetched = ${now};
    S.jobs = [
      { id: 'n1', project: '甲', role: { id: 'backend' }, kind: 'codex', mode: 'write', status: 'done', taskId: 't1', title: '窄窗1', started: '${iso(15, 10)}', ended: '${iso(15, 25)}' },
      { id: 'n2', project: '甲', role: { id: 'backend' }, kind: 'claude', mode: 'write', status: 'done', taskId: 't2', title: '窄窗2', started: '${iso(15, 30)}', ended: '${iso(15, 45)}' },
    ];
    views.time.show();
  `);
  await settle();
  const nWrap = narrow.$('timeBody').querySelector('.tl');
  assert.equal(parseFloat(nWrap.style['--tl-label-raw']), 196);
  assert.equal(parseFloat(nWrap.style['--tl-w']), 560 - 28 - 2 - 112, '窄窗 <= 600px 时按钳位后的 112px 名字列与 Windows 28px padding 算 availW');
});

test('时间轴样式：flex: none 防塌高、左列 z-index、删干净旧用时条样式、不引入新的一直动动画、700/600 窄窗与 Windows 横向滚动条', () => {
  const css = read('monitor.css');
  const start = css.indexOf('/* ---------- 时间轴 ---------- */');
  const end = css.indexOf('@media (max-width: 1100px)');
  const block = css.slice(start, end);
  assert.ok(start >= 0 && end > start);
  const infs = [...block.matchAll(/\binfinite\b/g)];
  assert.equal(infs.length, 1);
  assert.match(block, /zk-stripes 0\.8s steps\(8\) infinite/);
  const hexes = [...block.matchAll(/#[0-9a-f]{3,8}\b/gi)].map((m) => m[0].toLowerCase()).filter((c) => c !== '#fff');
  assert.deepEqual(hexes, []);
  assert.doesNotMatch(block, /rgba?\(/i);
  assert.match(block, /#timeBody \{ overflow-x: hidden; \}/);
  assert.match(block, /\.tl-slot \{ flex: none; min-width: 0; \}/);
  assert.match(block, /\.tl-track \{ flex: none;/);
  assert.match(block, /\.tl-lab \{[^}]*position: sticky; left: 0; z-index: 7;/);
  assert.match(block, /\.tl-axis-row \{[^}]*position: sticky; top: 0; z-index: 8;/);
  assert.doesNotMatch(block, /\.split\b|\.legend2\b/);
  assert.match(block, /@container proj \(max-width: 700px\)/);
  assert.match(block, /@container proj \(max-width: 600px\)/);
  const winCss = read('win.css');
  assert.match(winCss, /html\[data-platform="win"\] ::-webkit-scrollbar-thumb:horizontal \{ min-width: 28px; \}/);
  const baseThumb = winCss.match(/html\[data-platform="win"\] ::-webkit-scrollbar-thumb \{([^}]*)\}/)?.[1] || '';
  assert.doesNotMatch(baseThumb, /min-width:/);
});
