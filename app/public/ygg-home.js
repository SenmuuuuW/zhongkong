'use strict';
// 总览和世界树怎么搭在一起：把真实的派活交给 ygg-scene.js 长成树，再把枝的名字、根上的额度、点开一件活看到的步骤画在上面。
// 换页时镜头跟着走：团队看树冠，阵型看主干，用量报表看根。文字一律用 textContent。
(() => {
  const ENG = { claude: 0, codex: 1, gemini: 2 };
  const LABEL = ['Claude Code', 'Codex', 'Antigravity'];
  const HUE = ['var(--claude)', 'var(--codex)', 'var(--gemini)'];
  const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
  const root = document.documentElement;
  const home = el('div'); home.id = 'yggHome';
  const head = el('header', 'yg-head'), h1 = el('h1'), sub = el('p'); head.append(h1, sub);
  const tags = el('div', 'yg-tags'), wells = el('div', 'yg-wells'), tip = el('div', 'yg-tip'), sheet = el('section', 'yg-sheet');
  const hint = el('p', 'yg-hint'), got = el('button', '', '知道了'); got.type = 'button';
  hint.append(document.createTextNode('每根枝是一个职位，枝头每个亮点是一次派活。点一下，看那件活是怎么走过来的。'), got);
  got.onclick = () => { hint.remove(); try { localStorage.setItem('zk.ygg.hint', '1'); } catch { /* 存不了就下次再提示 */ } };
  try { if (!localStorage.getItem('zk.ygg.hint')) home.append(hint); } catch { home.append(hint); }
  wells.setAttribute('aria-label', '三条根：每一家的额度'); sheet.hidden = true; tip.hidden = true;
  home.prepend(head, tags, wells, tip, sheet); document.querySelector('.app').append(home);
  const swap = el('div', 'yg-swap seg'); swap.setAttribute('role', 'tablist'); swap.setAttribute('aria-label', '右边看什么');
  const swapBtns = [['now', '今天'], ['team', '额度和成员']].map(([k, t]) => { const b = el('button', '', t); b.type = 'button'; b.dataset.k = k; b.setAttribute('role', 'tab'); b.onclick = () => side(k); swap.append(b); return b; });
  document.querySelector('.app').append(swap);
  function side(k) { root.dataset.side = k; swapBtns.forEach((b) => { b.classList.toggle('on', b.dataset.k === k); b.setAttribute('aria-selected', String(b.dataset.k === k)); }); }
  side('now');

  const ok = window.yggScene.start(document.body);
  root.classList.toggle('no-gl', !ok);
  let all = [], limbs = [], sig = '', picked = null, tree = null, hover = null;

  const min = (j) => Math.max(0, Math.round(((Date.parse(j.ended) || Date.now()) - Date.parse(j.started)) / 60000));
  const long = (m) => (m < 1 ? '不到 1 分钟' : m < 60 ? `${m} 分钟` : `${Math.floor(m / 60)} 小时${m % 60 ? ` ${m % 60} 分` : ''}`);
  const hm = (t) => new Date(t).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false });
  const day = (t) => new Date(t).toLocaleDateString('zh-CN', { month: 'long', day: 'numeric' });
  const same = (a, b) => new Date(a).toDateString() === new Date(b).toDateString();

  function build() {
    const raw = (S.jobs || []).filter((j) => j?.id && j.role?.id && j.started && j.kind in ENG);
    const s = raw.map((j) => j.id).join();
    if (!raw.length) { // 一次都没派过：先按职位长一棵素的，派出第一件活枝头就亮
      const rs = (S.roles || []).slice(0, 10), k = `new:${rs.map((q) => q.id).join()}`;
      if (!rs.length || k === sig) return;
      sig = k; all = []; limbs = rs.map((q) => ({ id: q.id, name: q.name, jobs: [], weight: 5 }));
      if (ok) { tree = window.yggScene.plant(limbs, all); nameTags(); }
      return;
    }
    if (s === sig) { // 单子没多没少，只看状态变没变
      const now = new Map(raw.map((j) => [j.id, j])); let moved = false;
      for (const j of all) { const q = now.get(j.id); if (!q) continue; if (j.status !== q.status) moved = true; j.status = q.status; j.fix = q.mustFix; j.min = min(q); j.raw = q; }
      if (moved) choose(picked);
      return;
    }
    sig = s;
    all = raw.map((j) => ({ id: j.id, eng: ENG[j.kind], role: j.role.id, name: j.role.name, task: j.taskId || '', project: j.project || '', t: Date.parse(j.started), min: min(j), status: j.status, fix: j.mustFix, mode: j.mode, raw: j })).sort((a, b) => a.t - b.t);
    const by = new Map();
    for (const j of all) (by.get(j.role) || by.set(j.role, { id: j.role, name: j.name, jobs: [] }).get(j.role)).jobs.push(j);
    for (const L of by.values()) L.name = (S.roles || []).find((r) => r.id === L.id)?.name || L.name;
    const big = [...by.values()].sort((a, b) => b.jobs.length - a.jobs.length).slice(0, 10);
    limbs = []; // 最粗的放中间，两边依次变细
    big.forEach((L, i) => { L.weight = 4 + Math.pow(L.jobs.length, 0.72); if (i % 2) limbs.push(L); else limbs.unshift(L); });
    if (!ok) return;
    tree = window.yggScene.plant(limbs, all);
    nameTags();
    choose(picked);
  }
  function nameTags() {
    tags.replaceChildren(...limbs.map((L) => {
      const b = el('button', 'yg-tag'); b.type = 'button'; b.append(el('b', '', L.name)); if (L.jobs.length) b.append(el('span', '', String(L.jobs.length)));
      b.setAttribute('aria-label', `${L.name}，最近派过 ${L.jobs.length} 次`); b.onclick = () => choose(picked?.role === L.id ? null : { role: L.id }); L.tag = b; return b;
    }));
  }

  function headline() {
    const run = (S.jobs || []).filter((j) => j.status === 'running').length, today = all.filter((j) => same(j.t, Date.now()));
    h1.textContent = run ? `${run} 个 AI 正在干活` : '现在很安静';
    sub.textContent = today.length ? `今天派出去 ${today.length} 次活，${new Set(today.filter((j) => j.task).map((j) => j.project + j.task)).size} 件任务。` : all.length ? '今天还没派过活。' : '派出第一件活，枝头就会亮起来。';
  }
  let wellSig = '';
  function drawWells() {
    const u = S.usage || {}, off = S.enginesOff || {}, s = JSON.stringify([u, Object.keys(off), S.main?.engine]);
    if (s === wellSig) return; wellSig = s;
    wells.replaceChildren(...['claude', 'codex', 'gemini'].map((k, i) => {
      const b = el('button', 'yg-well'); b.type = 'button'; b.style.setProperty('--c', HUE[i]); b.title = `点亮 ${LABEL[i]} 干过的活`; b.onclick = () => choose(picked?.eng === i ? null : { eng: i });
      const t = el('div', 'n'); t.append(el('i'), el('b', '', LABEL[i])); if (S.main?.engine === k) t.append(el('em', '', '项目经理')); b.append(t);
      if (off[k]) { b.classList.add('off'); b.append(el('p', '', off[k].why === 'suspended' ? '账号被停用，活由别家接着做' : '已停用')); return b; }
      for (const [q, name] of [[u[k]?.short, u[k]?.shortLabel], [u[k]?.long, u[k]?.longLabel]]) if (q) {
        const r = el('div', 'q'), v = Math.round(q.used), bar = el('u'); bar.style.setProperty('--v', `${clamp01(v)}%`); if (v >= (S.warnAt || 85)) r.classList.add('hot');
        r.append(el('span', '', name), bar, el('span', '', `${v}%`)); b.append(r);
      }
      return b;
    }));
  }
  const clamp01 = (v) => Math.min(100, Math.max(1, v));

  // ---------- 点开一件活 ----------
  function choose(p) {
    picked = p;
    const list = !p ? [] : all.filter((j) => (p.role ? j.role === p.role : p.eng != null ? j.eng === p.eng : p.task ? j.task === p.task && j.project === p.project : j.id === p.id));
    if (ok) window.yggScene.select(new Set(list.map((j) => j.id)));
    limbs.forEach((L) => L.tag?.classList.toggle('on', p?.role === L.id));
    [...wells.children].forEach((w, i) => { w.classList.toggle('on', p?.eng === i); w.setAttribute('aria-pressed', String(p?.eng === i)); });
    sheet.hidden = !p || !!p.role || p.eng != null;
    if (sheet.hidden) return;
    const title = taskTitle(list[0]), x = el('button', 'yg-x', '收起'); x.type = 'button'; x.onclick = () => choose(null);
    const top = el('header'); top.append(el('h2', '', title), x);
    const ol = el('ol');
    for (const j of list) {
      const li = el('li'); li.style.setProperty('--c', HUE[j.eng]);
      const w = el('button', 'w'); w.type = 'button'; w.title = '看这次派活的记录'; w.append(el('b', '', j.name), document.createTextNode(` ${long(j.min)}`)); w.onclick = () => { side('team'); openJob(j.id); };
      const r = j.status === 'running' ? ['run', '正在做'] : j.status === 'failed' ? ['bad', '没做成'] : j.status === 'stopped' ? ['', '停了'] : j.fix ? ['bad', `打回，${j.fix} 处必须修`] : j.fix === 0 ? ['ok', '通过'] : ['', j.mode === 'write' ? '写好了' : '交了'];
      li.append(el('time', '', hm(j.t)), el('i'), w, el('span', `r ${r[0]}`, r[1])); ol.append(li);
    }
    sheet.replaceChildren(top, el('p', '', `${day(list[0].t)}，${[...new Set(list.map((j) => j.name))].join('、')}，一共 ${long(list.reduce((s, j) => s + j.min, 0))}`), ol);
  }
  const titles = new Map();
  function taskTitle(j) { return (j.task && titles.get(`${j.project}\0${j.task}`)) || String(j.raw.title || j.raw.task || '').split('\n')[0].replace(/^目标[：:]\s*/, '').slice(0, 60); }
  async function loadTitles() { // 任务的名字比派活单的第一句好认
    for (const p of S.projects || []) { try { const r = await api(`/api/projects/${encodeURIComponent(p.name)}/tasks`); for (const t of r.tasks || r || []) titles.set(`${p.name}\0${t.id}`, t.title); } catch { /* 读不到就用派活单第一句 */ } }
  }

  // ---------- 在树上找最近的那一次派活 ----------
  const near = (x, y) => { let b = null, d = 15 * 15; for (const j of all) { if (!j.at) continue; const p = window.yggScene.project(j.at), q = (p[0] - x) ** 2 + (p[1] - y) ** 2; if (q < d) { d = q; b = j; } } return b; };
  const onTree = (e) => page === 'overview' && (e.target === home || e.target === window.yggScene.canvas || e.target === tags || e.target.closest?.('.main') === e.target);
  addEventListener('pointermove', (e) => {
    const j = onTree(e) ? near(e.clientX, e.clientY) : null;
    if (j === hover) return; hover = j; tip.hidden = !j; home.style.cursor = j ? 'pointer' : '';
    if (j) tip.replaceChildren(el('b', '', taskTitle(j)), el('span', '', `${j.name}，${day(j.t)} ${hm(j.t)}，${long(j.min)}`));
  }, { passive: true });
  home.addEventListener('click', (e) => { if (!onTree(e)) return; const j = near(e.clientX, e.clientY); choose(j ? (j.task ? { task: j.task, project: j.project } : { id: j.id }) : null); });

  // ---------- 镜头和玻璃 ----------
  const SPOT = { overview: 'overview', roles: 'roles', formations: 'formations', meeting: 'meeting', report: 'report', history: 'records', decisions: 'records', project: 'project' };
  function aim() {
    root.dataset.page = page;
    if (!ok) return;
    if (page !== 'overview') return window.yggScene.view(SPOT[page] || 'overview');
    const r = home.getBoundingClientRect(), w = innerWidth, hgt = innerHeight, cx = (r.left + r.right) / 2;
    // 树放在左右两块玻璃中间；空的地方窄，就退远一点，枝头别钻到面板底下
    window.yggScene.view('overview', { x: cx / w * 2 - 1, y: 0.055, span: Math.max(1, (hgt / Math.max(320, r.width)) * 1.02) });
  }
  const real = showPage;
  showPage = function (p) { real(p); if (p !== 'overview' && picked) choose(null); aim(); };
  addEventListener('resize', () => requestAnimationFrame(aim));

  const PANES = [['.side', 0.60, 5, 1], ['.main > .card', 0.80, 5, 1], ['#hud', 0.74, 5, 1], ['#meetSide', 0.74, 5, 1], ['.yg-wells', 0.46, 4, 0.7], ['.yg-sheet', 0.62, 5, 1], ['.yg-swap', 0.42, 3, 0.5], ['.yg-hint', 0.62, 4, 0.7]];
  window.yggScene.panels = () => {
    const out = [];
    for (const [q, tint, frost, shade] of PANES) for (const e of document.querySelectorAll(q)) {
      if (e.hidden) continue; const r = e.getBoundingClientRect(); if (r.width < 8 || r.height < 8) continue;
      out.push({ x: r.left, y: r.top, w: r.width, h: r.height, r: parseFloat(getComputedStyle(e).borderTopLeftRadius) || 0, tint, frost, shade });
    }
    return out;
  };
  window.yggScene.onFrame = () => {
    if (page !== 'overview' || !tree) return;
    const box = home.getBoundingClientRect(), put = [], hw = head.offsetWidth + 14, hh = head.offsetHeight + 24;
    for (const L of limbs) {
      const p = window.yggScene.project(L.tip), s = Math.sin(L.ang), w = L.w || (L.w = L.tag.offsetWidth) || 60;
      let x = p[0] - box.left + s * 16, y = p[1] - box.top - Math.max(0, Math.cos(L.ang)) * 16; x += s < -0.25 ? -w : s > 0.25 ? 0 : -w / 2;
      x = Math.min(box.width - w - 4, Math.max(4, x));
      y = Math.max(14, y); if (x < hw && y < hh) y = hh; // 别压着左上角那句话
      put.push({ L, x, y, w });
    }
    put.sort((a, b) => a.y - b.y); // 名字挤在一起时往下让
    for (let i = 0; i < put.length; i += 1) for (let k = 0; k < i; k += 1) { const a = put[k], b = put[i]; if (Math.abs(a.y - b.y) < 24 && a.x < b.x + b.w + 8 && b.x < a.x + a.w + 8) b.y = a.y + 24; }
    for (const q of put) q.L.tag.style.transform = `translate(${q.x.toFixed(1)}px,${(q.y - 11).toFixed(1)}px)`;
    if (hover?.at) { const p = window.yggScene.project(hover.at); tip.style.transform = `translate(${Math.min(box.width - 290, p[0] - box.left + 16)}px,${p[1] - box.top - 22}px)`; }
  };

  let tries = 0;
  (function wait() { build(); headline(); drawWells(); if (!limbs.length && (tries += 1) < 60) return setTimeout(wait, 250); aim(); loadTitles(); setInterval(() => { if (document.hidden) return; build(); headline(); drawWells(); }, 4000); })();
  aim();
  window.yggHome = { choose, side, all: () => all };
})();
