'use strict';
// 总览就是这棵树，树就是操作台：
//   根 = 三家 AI（粗细看有多少职位靠它，干不干看额度还剩多少），主干 = 项目经理，枝 = 能派活的职位。
//   看：平时不发光。正在做的，一道光从根走到枝头；等你的，枝头亮一盏金色的灯；没做成的发红。
//   交：最底下一行，写一句就开工，新的一根丝当场从根长到枝头。
//   收：做完的在枝头等着，点开看改动，收下或者不要。
//   换：把一根枝的名字拖到另一条根上，就换那家来做。
// 动手的规矩都在后台和原来的弹窗里，这里只管接到树上。别处写来的字一律当纯文字放。
(() => {
  const ENGS = ['claude', 'codex', 'gemini', 'deepseek'];
  // 平时三条根；打开了 DeepSeek Harness、或者用它做过活，才长出第四条
  const rootsN = () => ((neverOn('deepseek') || S.enginesOff?.deepseek) && !(S.roles || []).some((r) => r.engine === 'deepseek') && !(S.jobs || []).some((j) => j.kind === 'deepseek') ? 3 : 4);
  const el = (tag, cls, ...kids) => { const e = document.createElement(tag); if (cls) e.className = cls; e.append(...kids.flat().filter((k) => k != null && k !== false && k !== '')); return e; };
  const button = (cls, text, go) => { const b = el('button', cls, text); b.type = 'button'; if (go) b.onclick = go; return b; };
  const root = document.documentElement, app = document.querySelector('.app'), scene = window.yggScene;
  const home = el('div'); home.id = 'yggHome';
  const h1 = button('yg-say', ''), sub = el('p'), head = el('header', 'yg-head', h1, sub), tags = el('div', 'yg-tags');
  const ask = el('form', 'yg-ask'), panel = el('aside', 'yg-panel'); panel.hidden = true; panel.setAttribute('aria-live', 'polite');
  const swap = el('div', 'yg-swap'); swap.setAttribute('role', 'group'); swap.setAttribute('aria-label', '右边看什么');
  const swapBtns = [['now', '今天'], ['team', '成员']].map(([k, t]) => { const b = button('', t, () => side(root.dataset.side === k ? '' : k)); b.dataset.k = k; swap.append(b); return b; });
  // 其他页：额度和成员那一栏平时收着，要看时点右上角
  const rail = button('yg-rail', '成员', () => { const on = !root.hasAttribute('data-rail'); root.toggleAttribute('data-rail', on); rail.setAttribute('aria-pressed', on); try { localStorage.setItem('zk.ygg.rail', on ? '1' : ''); } catch { /* 存不了就算了 */ } }); rail.title = '看三家的额度、每个人在做什么';
  // 顶上的提示条（没登录、快没额度）出来时，浮在上面的字往下让这么多
  const bars = [...document.querySelectorAll('.ob-global-banner')], barH = () => bars.reduce((h, b) => h + (b.offsetHeight ? b.offsetHeight + (parseFloat(getComputedStyle(b).marginBottom) || 0) : 0), 0);
  const eye = new ResizeObserver(() => root.style.setProperty('--bar', `${barH()}px`)); bars.forEach((b) => eye.observe(b));
  try { root.toggleAttribute('data-rail', localStorage.getItem('zk.ygg.rail') === '1'); } catch { /* 读不到就当收着 */ } rail.setAttribute('aria-pressed', root.hasAttribute('data-rail'));
  // 外派记录那张单子开着时，Esc 先关它
  addEventListener('keydown', (e) => { if (e.key === 'Escape' && !$('jobDetail').hidden && !document.querySelector('dialog[open]') && !e.isComposing) { e.stopImmediatePropagation(); closeJob(); } }, true);
  home.append(el('div', 'yg-grip'), head, tags, ask); app.append(home, panel, swap, rail);

  const ok = scene.start(document.body); root.classList.toggle('no-gl', !ok);
  let all = [], limbs = [], shape = '', picked = null, over = null, runs = [], tree = null;
  const byId = new Map();

  // ---------- 哪些职位长成枝 ----------
  // 项目经理自己兼任的（主编、小时工这些）不单独长枝，他们就在主干里。从左到右：先想，再做，后查
  const ORDER = { research: 0, ideas: 1, sage: 2, partner: 3, backend: 4, frontend: 5, reviewer: 6, checker: 7, copywriter: 8, cfo: 9 };
  const MODE = { read: 0.5, plan: 1, consult: 2, write: 4.5, review: 6.5, copy: 8 };
  const rank = (r) => ORDER[r.id] ?? MODE[r.mode] ?? 9;
  const onLimb = (r) => !r.main && r.mode !== 'self' && ENGS.includes(r.engine);
  const count = new Map(); // 每根枝多粗在打开页面时定下来：派一件活就全树重长，看着会晕
  function build() {
    const raw = (S.jobs || []).filter((j) => j?.id && j.started && ENGS.includes(j.kind));
    const n = new Map(); for (const j of raw) { const id = roleForJob(j)?.id; n.set(id, (n.get(id) || 0) + 1); }
    let rs = (S.roles || []).filter(onLimb);
    if (rs.length > 12) rs = rs.sort((a, b) => (n.get(b.id) || 0) - (n.get(a.id) || 0)).slice(0, 12); // 再多就看不清了，其余的在「团队」页
    rs.sort((a, b) => rank(a) - rank(b));
    if (!rs.length) return;
    const now = `${rootsN()}|${rs.map((r) => `${r.id}:${r.engine}`).join()}`;
    const add = (j, L) => { const o = { id: j.id, eng: ENGS.indexOf(j.kind), role: L.id, t: Date.parse(j.started), raw: j }; byId.set(j.id, o); all.push(o); return o; };
    if (now !== shape) {
      shape = now; all = []; byId.clear();
      const old = new Map(limbs.map((L) => [L.id, L]));
      limbs = rs.map((r) => { if (!count.has(r.id)) count.set(r.id, n.get(r.id) || 0); return { id: r.id, name: r.name, eng: ENGS.indexOf(r.engine), weight: 7 + Math.pow(count.get(r.id), 0.62), jobs: [], tag: old.get(r.id)?.tag }; });
      const by = new Map(limbs.map((L) => [L.id, L]));
      for (const j of raw.sort((a, b) => Date.parse(a.started) - Date.parse(b.started))) { const L = by.get(roleForJob(j)?.id); if (L) L.jobs.push(add(j, L)); }
      if (ok) tree = scene.plant(limbs, all, { roots: rootsN(), hold: !!window.yggProject?.here() }); // 正在看项目里的树：先长好放着，回来再换上
      nameTags(); const moved = limbs.findIndex((L) => old.has(L.id) && old.get(L.id).eng !== L.eng); if (moved >= 0 && page === 'overview') choose('limb', moved); // 换了工具：把它和新的根一起点亮
      return;
    }
    const by = new Map(limbs.map((L, i) => [L.id, [L, i]]));
    for (const j of raw) { // 刚派出去的：在它那根枝上长一根新的
      const o = byId.get(j.id); if (o) { o.raw = j; continue; }
      const hit = by.get(roleForJob(j)?.id); if (!hit) continue;
      const fresh = add(j, hit[0]); hit[0].jobs.push(fresh); if (ok) scene.sprout(fresh, hit[1], tree);
    }
    limbs.forEach((L) => { const r = roleById(L.id); if (r && r.name !== L.name) { L.name = r.name; L.tag.firstChild.textContent = r.name; } });
  }

  // ---------- 现在有什么事 ----------
  const live = (j) => j.status === 'running' || j.status === 'queued';
  const titleOf = (j, n = 40) => firstLine(String(titles.get(`${j.project}\0${j.taskId}`) || j.title || j.task || '').replace(/^目标[：:]\s*/, '').replace(/(?:\/[^\s\/，。；、]+){2,}\/([^\s\/，。；、]+)/g, '$1'), n) || '一件活';
  const titles = new Map(); let titled = 0, named = 0;
  async function loadTitles() { // 任务的名字比派活单的第一句好认
    titled = Date.now();
    for (const p of S.projects || []) { try { const r = await api(`/api/projects/${enc(p.name)}/tasks`); for (const t of r.tasks || []) titles.set(`${p.name}\0${t.id}`, t.title); } catch { /* 读不到就用派活单第一句 */ } }
    named += 1;
  }
  let ranAt = 0;
  async function loadRuns() { // 走完了等你收的。没打开「自己走完」的不问
    if (!S.formations?.length) { runs = []; return; }
    ranAt = Date.now();
    try { const d = await api('/api/formations'); runs = (d.runs || []).filter((r) => r?.id); keepHard(d.formations); } catch { /* 下次再读 */ }
  }
  const { isWaiting, askState, keptJob: lastJob, dropText, keepHard } = window.runsView;
  const nods = () => runs.filter((r) => isWaiting(r) && !askState(r).told); // 图纸画好了，停着等你点头的
  const sheet = (r) => { const vs = jobById(lastJob(r))?.vs; return vs?.match ? vs : null; }; // 拿去比的那一场
  function ripe() { // 还在比的先不收；比完了，两份只算一件，去成绩单上收
    const seen = new Set();
    return runs.filter((r) => r.status === 'done' && !r.outcome && lastJob(r) && Date.now() - Date.parse(r.ended || r.started) < 14 * 864e5).filter((r) => { const m = sheet(r); if (!m) return true; if (m.on || seen.has(m.match)) return false; return seen.add(m.match); });
  }
  // 等用户的事，每件落在树上一个地方：走完的落在那根枝，点名某家工具的落在那条根，别的都落在主干
  function waits() {
    const drawn = (r) => (r.steps || []).filter((s) => s?.last).at(-1)?.last || null, nod = nods(); // 等点头的，落在画图纸的那根枝
    const out = nod.map((r) => ({ key: `ask:${r.id}`, nod: r, job: drawn(r), title: firstLine(r.taskTitle || titleOf(jobById(drawn(r)) || {}), 40) }));
    out.push(...ripe().map((r) => ({ key: `run:${r.id}`, run: r, job: lastJob(r), title: `${firstLine(r.taskTitle || titleOf(jobById(lastJob(r)) || {}), 40)}`, kind: 'ripe' })));
    for (const it of openInbox()) { if (nod.some((r) => String(it.key || '').includes(r.id))) continue; // 同一局等点头，不数两遍
      const e = ENGS.findIndex((k) => String(it.key || '').startsWith(`suspended:${k}`)); out.push({ key: `in:${it.id}`, it, job: it.jobId || null, eng: e, title: it.title || '待处理事项', kind: 'ask' }); }
    for (const w of out) { const L = w.job && limbs.findIndex((q) => q.id === (byId.get(w.job)?.role || roleForJob(jobById(w.job) || {})?.id)); w.limb = w.job ? L : -1; w.place = w.limb >= 0 ? `limb:${w.limb}` : w.eng >= 0 ? `root:${w.eng}` : 'trunk:0'; }
    return out;
  }
  const inPlace = (kind, i) => waits().filter((w) => w.place === `${kind}:${i}`);

  // ---------- 名字：枝头、根尖、主干各一个 ----------
  const rootTags = ENGS.map((k, i) => { const t = tag('root', i, ENGINE_NAME[k]); t.classList.add('yg-root'); return t; }), trunkTag = tag('trunk', 0, '项目经理');
  function tag(kind, i, name) {
    const b = button('yg-tag', '', () => { if (!b.dragged) choose(kind, i); b.dragged = false; }); b.append(el('b', '', name), el('span')); b.dataset.kind = kind;
    b.onpointerenter = () => point({ kind, i }); b.onpointerleave = () => point(null); b.onfocus = () => { if (b.matches(':focus-visible')) point({ kind, i }); }; b.onblur = () => point(null);
    return b;
  }
  function nameTags() {
    limbs.forEach((L, i) => { if (!L.tag) { L.tag = tag('limb', i, L.name); graft(L.tag, L); } L.tag.firstChild.textContent = L.name; L.w = 0; });
    tags.replaceChildren(...limbs.map((L) => L.tag), ...rootTags, trunkTag);
  }
  const say = (t, st, text) => { const s = t.lastChild; if (t.dataset.st !== st) t.dataset.st = st; if (s.textContent !== text) { s.textContent = text; t.w = 0; } };
  function used(k) { const u = S.usage?.[k]; const w = [[u?.short, u?.shortLabel], [u?.long, u?.longLabel]].filter(([q]) => q?.used != null && !(q.resetsAt && q.resetsAt <= Date.now())); return w.sort((a, b) => b[0].used - a[0].used)[0] || null; }
  function rootState(k) {
    const off = S.enginesOff?.[k], lack = window.onboarding?.engineStatus?.(k);
    if (off) return ['off', off.why === 'suspended' ? '账号被停用' : off.why === 'optional' ? '没打开' : '已停用'];
    if (lack) return ['off', lack.label || '没接上'];
    const w = used(k); if (S.pauses?.[k]?.paused) return ['low', '额度快满，先不派活'];
    return w ? [w[0].used >= (S.warnAt || 85) ? 'low' : '', `${w[1]}已用 ${Math.round(w[0].used)}%`] : ['', S.usage?.[k]?.billing || ''];
  }

  let sig = '';
  function paint() {
    const W = waits(), lit = new Map(), run = (S.jobs || []).filter((j) => j.status === 'running');
    limbs.forEach((L, i) => {
      const r = roleById(L.id), w = W.filter((q) => q.place === `limb:${i}`), go = L.jobs.filter((j) => live(j.raw)), bad = r && memberTrouble(r, null, true);
      for (const j of go) if (j.raw.status === 'running') lit.set(j.id, 2);
      if (bad && !w.length) lit.set(bad.id, 4);
      for (const q of w) if (q.job) lit.set(q.job, 3);
      if (w.length) say(L.tag, 'wait', w[0].nod ? '等你点头' : w[0].kind === 'ripe' ? '做完了，等你收' : '等你');
      else if (go.length) say(L.tag, 'run', go.length > 1 ? `在做 ${go.length} 件` : `${titleOf(go[0].raw, 14)} · ${dur(go[0].raw.started)}`);
      else if (bad) say(L.tag, 'bad', '有一件没做成'); else say(L.tag, '', '');
    });
    ENGS.forEach((k, i) => { const w = W.some((q) => q.place === `root:${i}`), [st, text] = rootState(k); say(rootTags[i], w ? 'wait' : st, text); });
    const pm = mainRole(), top = W.filter((q) => q.place === 'trunk:0'), busy = (S.projects || []).some((p) => p.state === 'working');
    if (pm) trunkTag.firstChild.textContent = pm.name; say(trunkTag, top.length ? 'wait' : busy ? 'run' : '', top.length ? `${top.length} 件事等你` : busy ? '工作中' : '');
    if (hold && byId.has(hold)) lit.set(hold, lit.get(hold) || 1);
    if (ok) { scene.light(lit, tree); scene.vital(ENGS.map((k) => { const [st] = rootState(k), w = used(k); return st === 'off' ? 0.12 : w ? 0.25 + 0.75 * Math.sqrt(Math.max(0, 1 - w[0].used / 100)) : 1; })); }
    const today = all.filter((j) => new Date(j.t).toDateString() === new Date().toDateString()).length;
    h1.textContent = W.length ? `${W.length} 件事等你` : run.length ? `${run.length} 个 AI 在干活` : runs.some((r) => r.status === 'running') ? '快好了，正在收尾' : '现在很安静'; h1.disabled = !W.length;
    sub.textContent = W.length ? (W.length > 1 ? `先看：${W[0].title}` : W[0].title) : today ? `今天派出去 ${today} 次活。` : all.length ? '今天还没派过活。' : '在下面写一句，派出第一件活。';
    fit(who); fit(where); const n = $('inboxCount'); if (n) { n.hidden = !W.length; n.textContent = W.length; }
    const s = JSON.stringify([picked, W.map((q) => [q.key, q.title, q.it?.detail]), run.map((j) => j.id), S.roles?.map((r) => [r.id, r.name, r.engine, r.model]), S.usage, S.enginesOff, S.jobs?.slice(0, 60).map((j) => [j.id, j.status, j.outcome, j.vs]), did, named]);
    if (s !== sig && !(panel.contains(document.activeElement) && document.activeElement.matches('input, textarea, select')) && !replyComposing(panel)) { sig = s; draw(W); }
  }

  // ---------- 右边那一块：点了哪里，就只说哪里 ----------
  let did = {}, hold = null; // did：正在收、看过的是哪份；hold：在单子上指着的那一件，树上亮起来
  function choose(kind, i) {
    const same = picked && kind && picked.kind === kind && picked.i === i; picked = kind && !same ? { kind, i } : null; hold = null;
    if (picked) { root.dataset.side = ''; localStorage.setItem('zk.ygg.side', ''); syncSwap(); if (kind === 'limb') setWho(limbs[i].id); }
    panel.hidden = !picked; sig = ''; paint(); aim(); point(null);
  }
  function side(k) { root.dataset.side = k; try { localStorage.setItem('zk.ygg.side', k); } catch { /* 存不了就算了 */ } if (k && picked) { picked = null; panel.hidden = true; } syncSwap(); aim(); point(null); }
  const syncSwap = () => swapBtns.forEach((b) => { const on = b.dataset.k === root.dataset.side; b.classList.toggle('on', on); b.setAttribute('aria-pressed', String(on)); });
  const row = (...k) => el('div', 'yg-row', ...k), part = (t, ...k) => el('section', '', el('h3', '', t), ...k);
  const top = (name, note, face) => el('header', '', face, el('div', '', el('h2', '', name), note ? el('p', '', note) : null), button('yg-x', '收起', () => choose(null)));

  function waitCard(w) {
    if (w.it) {
      const acts = [...inboxChoiceButtons(w.it), inboxLinkButton(w.it), inboxResolveButton(w.it)].filter(Boolean);
      return el('article', 'yg-wait', el('b', '', w.title), inboxDetail(w.it, 'yg-detail'), w.it.canReply ? inboxReplyBox(w.it, 'yg') : null, acts.length ? el('div', 'yg-acts', ...acts) : null);
    }
    if (w.nod) return el('article', 'yg-wait', el('b', '', w.title), el('p', 'yg-detail', '图纸画好了。你点了头，才接着往下做。'), el('div', 'yg-acts', button('btn small primary', '去看图纸', () => views.formations.show(w.nod))));
    if (sheet(w.run)) return el('article', 'yg-wait', el('b', '', w.title), el('p', 'yg-detail', '两份比完了。成绩单上写着哪份更好，收下赢的那份就行。'), el('div', 'yg-acts', button('btn small primary', '看成绩单', () => views.formations.see(sheet(w.run).match))));
    const { run } = w, left = dropText(run), d = did[run.id] || {}, look = d.look || run.receipt?.look || ['验收单没算出来'], job = jobById(w.job) || { id: w.job, kind: 'claude', role: {} }, must = look.length > 0 && !d.seen;
    const see = button(`btn small ${must ? 'primary' : ''}`, '看改动', async () => { const t = await showDiff(job); if (t) { did[run.id] = { ...did[run.id], seen: t, err: '' }; paint(); window.yggProject?.sync(true); } });
    const take = button(`btn small ${must ? '' : 'primary'}`, d.busy === 'adopt' ? '正在收…' : '收下', () => reap(run, 'adopt')); take.disabled = must || !!d.busy; if (must) take.title = '先看一眼改动';
    const drop = button('btn small', d.busy === 'discard' ? '正在清…' : '不要', async () => { if (await confirmDlg('不要这一局的改动？', `${w.title}\n改动会丢掉，找不回来，任务还在。`, '不要了', true)) reap(run, 'discard'); }); drop.disabled = !!d.busy;
    return el('article', 'yg-wait', el('b', '', w.title), el('p', 'yg-detail', must ? '做完了。先看一眼改动，再决定收不收。' : '改动看过了，没问题就收下，合进项目里。', left ? `收下以后，${left}。` : null), d.err ? el('p', 'form-error', d.err) : null, el('div', 'yg-acts', see, take, drop), run.canMatch || job.odds ? views.formations.doubt({ vs: run.canMatch ? { from: run.id } : null, odds: job.odds, project: run.project, taskId: run.taskId, title: w.title }) : null);
  }
  async function reap(run, kind) {
    if (did[run.id]?.busy) return; const seen = did[run.id]?.seen; did[run.id] = { seen, busy: kind }; paint(); window.yggProject?.sync(true);
    try { const r = await api(`/api/runs/${enc(run.id)}/${kind}`, { method: 'POST', body: kind === 'adopt' && seen ? { seen } : {} }); delete did[run.id]; toast(r.message || (kind === 'adopt' ? '收下了' : '清掉了'), false, 5000); run.outcome = kind === 'adopt' ? 'adopted' : 'discarded'; } catch (e) { did[run.id] = { ...(e.data?.look ? { look: e.data.look } : { seen }), err: e.message }; }
    await loadRuns(); refresh(); paint(); window.yggProject?.sync(true);
  }
  function jobLine(o) {
    const j = o.raw, st = jobStatus(j), when = live(j) ? dur(j.started) : ago(j.ended || j.started);
    const b = button('yg-job', '', () => openJob(j.id)); b.append(el('span', 't', titleOf(j)), el('span', `s is-${st.cls}`, j.mustFix ? `打回，${j.mustFix} 处要改` : st.text), el('time', '', when));
    b.onpointerenter = () => { hold = o.id; paint(); }; b.onpointerleave = () => { hold = null; paint(); }; return b;
  }
  function limbPanel(i) {
    const L = limbs[i], r = roleById(L.id); if (!r) return [];
    const go = L.jobs.filter((j) => live(j.raw)), past = L.jobs.filter((j) => !live(j.raw)).slice(-6).reverse(), W = inPlace('limb', i);
    const change = button('btn small', '换一家', (e) => window.teamSwitch.openRolePop(r, e.currentTarget)); change.dataset.tsRole = r.id;
    return [top(r.name, r.desc, avatar(r)), row(el('span', '', '用的是 ', el('b', '', ENGINE_NAME[r.engine]), r.model ? `，${prettyModel(r.model)}` : ''), change),
      W.length ? part('等你', W.map(waitCard)) : null,
      go.length ? part('正在做', go.map((o) => el('div', 'yg-now', jobLine(o), stopBtn(o.raw)))) : null,
      past.length ? part('最近做的', past.map(jobLine)) : go.length ? null : el('p', 'yg-none', '还没派过活。在下面写一句，就交给它了。')];
  }
  const stopBtn = (j) => button('btn small', '停下', async (e) => { const b = e.currentTarget; if (!(await confirmDlg('停下这件活？', `${titleOf(j)}\n已经写好的会留着。`, '停下'))) return; b.disabled = true; try { const own = runs.find((r) => r.status === 'running' && (r.steps || []).some((s) => s?.last === j.id || s?.jobId === j.id)); await api(own ? `/api/runs/${enc(own.id)}/stop` : `/api/jobs/${enc(j.id)}/stop`, { method: 'POST' }); toast('已经让它停下'); refresh(); } catch (x) { b.disabled = false; toast(x.message, true); } });
  function quotaBars(i) {
    const u = S.usage?.[ENGS[i]];
    const bar = ([q, name]) => { if (q?.used == null) return null; const b = el('u'); b.style.setProperty('--v', `${Math.min(100, Math.max(1, q.used))}%`); const at = q.resetsAt && new Date(q.resetsAt); return el('div', `yg-bar${q.used >= (S.warnAt || 85) ? ' hot' : ''}`, el('span', '', name), b, el('b', '', `已用 ${Math.round(q.used)}%`), at ? el('time', '', at - Date.now() < 864e5 ? `约 ${at.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false })} 恢复` : `${at.getMonth() + 1} 月 ${at.getDate()} 日恢复`) : null); };
    const box = el('div', `yg-bars c${i}`, bar([u?.short, u?.shortLabel]), bar([u?.long, u?.longLabel])); return box.childNodes.length ? box : u?.billing ? el('p', 'yg-none', `${u.billing}，花的是你自己的 DeepSeek 额度，这里不设上限。`) : null;
  }
  function rootPanel(i) {
    const k = ENGS[i], [st, text] = rootState(k), mine = limbs.filter((L) => roleById(L.id)?.engine === k), W = inPlace('root', i), off = !!S.enginesOff?.[k], act = window.mainSwitch?.engineAction?.(k);
    const flip = button('btn small', off ? '启用' : '停用', (e) => window.teamSwitch[off ? 'openEnablePop' : 'openDisablePop'](k, e.currentTarget));
    flip.dataset.tsAct = `${off ? 'on' : 'off'}:${k}`;
    const lead = act?.kind === 'switch' ? button('btn small', '让它当项目经理', () => window.mainSwitch.open(k)) : null;
    return [top(ENGINE_NAME[k], act?.kind === 'current' ? '项目经理用的就是它' : st === 'off' ? text : ''), st !== 'off' ? quotaBars(i) : null,
      W.length ? part('等你', W.map(waitCard)) : null,
      mine.length ? part(`${mine.length} 个职位靠它`, el('div', 'yg-chips', mine.map((L) => { const b = button('', L.name, () => choose('limb', limbs.indexOf(L))); b.onpointerenter = () => point({ kind: 'limb', i: limbs.indexOf(L) }); b.onpointerleave = () => point(null); return b; }))) : el('p', 'yg-none', off ? '停用着，活由别家接着做。' : '现在没有职位用它。把一根枝的名字拖过来，就换它做。'),
      el('div', 'yg-acts', flip, lead)];
  }
  function trunkPanel() {
    const pm = mainRole(), W = inPlace('trunk', 0), self = (S.roles || []).filter((r) => !r.main && r.mode === 'self');
    const ps = (S.projects || []).map((p) => { const b = button('yg-job', '', () => selectProject(p.name)); const st = p.approvals?.length ? '等你批准' : p.state === 'working' ? '工作中' : p.state === 'off' ? '没开' : '空闲'; b.append(el('span', 't', p.name), el('span', `s is-${p.state === 'working' ? 'running' : ''}`, st)); return b; });
    return [top(pm?.name || '项目经理', `你只跟它说话，它来分活、验收。用的是 ${ENGINE_NAME[mainEngine()]}。`, pm ? avatar(pm) : null), W.length ? part('等你', W.map(waitCard)) : null, ps.length ? part('在管的项目', ps) : null, self.length ? el('p', 'yg-none', `这些活它自己兼着：${self.map((r) => r.name).join('、')}。`) : null];
  }
  function draw() {
    if (!picked) return; const keep = panel.scrollTop, { kind, i } = picked;
    keepReplyFocus(() => panel.replaceChildren(...(kind === 'limb' ? limbPanel(i) : kind === 'root' ? rootPanel(i) : trunkPanel()).filter(Boolean))); panel.scrollTop = keep;
  }

  // ---------- 指着哪里：枝和它靠的那条根一起亮 ----------
  function point(t) {
    over = t; const f = t || (dragging ? null : picked) || (asking ? { kind: 'limb', i: limbs.findIndex((L) => L.id === who.value) } : null);
    const L = f?.kind === 'limb' ? limbs[f.i] : null;
    if (ok && scene.tree === tree) scene.focus(!f || f.kind === 'trunk' || (f.kind === 'limb' && !L) ? null : { kind: f.kind, limb: f.i, eng: L ? L.eng : f.i });
    limbs.forEach((q, i) => q.tag?.classList.toggle('on', !!f && (f.kind === 'limb' ? f.i === i : f.kind === 'root' && q.eng === f.i)));
    rootTags.forEach((q, i) => q.classList.toggle('on', !!f && (f.kind === 'root' ? f.i === i : L?.eng === i))); trunkTag.classList.toggle('on', f?.kind === 'trunk');
    home.classList.toggle('aim', !!f && f.kind !== 'trunk');
  }
  const bare = (e) => e.target === home || e.target === tags;
  home.addEventListener('pointermove', (e) => { if (dragging) return; const t = bare(e) && ok ? scene.pick(e.clientX, e.clientY) : null; if (!bare(e)) return; home.style.cursor = t ? 'pointer' : ''; if (t?.kind !== over?.kind || t?.i !== over?.i) point(t); }, { passive: true });
  home.addEventListener('pointerleave', () => point(null));
  home.addEventListener('click', (e) => { if (!bare(e)) return; const t = ok ? scene.pick(e.clientX, e.clientY) : null; choose(t?.kind || null, t?.i); });
  h1.onclick = () => { const w = waits()[0]; if (w) { picked = null; const [k, i] = w.place.split(':'); choose(k, Number(i)); } };
  addEventListener('keydown', (e) => { if (e.key === 'Escape' && page === 'overview' && !document.querySelector('dialog[open]') && !e.isComposing) { if (picked) choose(null); else if (root.dataset.side) side(''); } });

  // ---------- 拖到另一条根上：换那家来做 ----------
  let dragging = null;
  function graft(t, L) {
    let from = null;
    t.addEventListener('pointerdown', (e) => { if (e.button) return; from = [e.clientX, e.clientY]; t.dragged = false; t.setPointerCapture(e.pointerId); });
    t.addEventListener('pointermove', (e) => {
      if (!from) return; if (!dragging && Math.hypot(e.clientX - from[0], e.clientY - from[1]) < 7) return;
      if (!dragging) { dragging = { L, ghost: el('div', 'yg-ghost', L.name) }; home.append(dragging.ghost); home.classList.add('graft'); }
      const b = home.getBoundingClientRect(); dragging.ghost.style.transform = `translate(${e.clientX - b.left + 12}px,${e.clientY - b.top + 10}px)`;
      const hit = nearRoot(e.clientX, e.clientY); if (hit !== dragging.to) { dragging.to = hit; rootTags.forEach((q, i) => q.classList.toggle('drop', i === hit)); point(hit == null ? { kind: 'limb', i: limbs.indexOf(L) } : { kind: 'root', i: hit }); }
    });
    const end = (e) => {
      if (!from) return; from = null; if (!dragging) return; const { to, ghost } = dragging; dragging = null; ghost.remove(); home.classList.remove('graft'); rootTags.forEach((q) => q.classList.remove('drop')); point(null); t.dragged = true; setTimeout(() => { t.dragged = false; }, 0);
      if (e.type !== 'pointerup' || to == null) return; const r = roleById(L.id), k = ENGS[to]; if (!r || r.engine === k) return;
      if (S.enginesOff?.[k]) return toast(`${ENGINE_NAME[k]} 停用着，先启用再换`, true); setTimeout(() => window.teamSwitch.openRolePop(r, rootTags[to], { engine: k }), 0); // 等松手带出来的那一下点击过去，不然会被它关掉
    };
    t.addEventListener('pointerup', end); t.addEventListener('pointercancel', end);
  }
  function nearRoot(x, y) { let b = null, d = 130; rootTags.forEach((t, i) => { if (t.hidden) return; const r = t.getBoundingClientRect(), q = Math.hypot(r.left + r.width / 2 - x, r.top + r.height / 2 - y); if (q < d) { d = q; b = i; } }); if (b == null && ok) { const p = scene.pick(x, y); if (p?.kind === 'root') b = p.i; } return b; }

  // ---------- 最底下一行：写一句就开工 ----------
  const who = el('select'), what = el('input'), where = el('select'), send = button('btn primary', '交给它'); send.type = 'submit';
  what.type = 'text'; what.placeholder = '写一句要做什么'; what.maxLength = 4000; what.setAttribute('aria-label', '要做什么'); who.setAttribute('aria-label', '交给谁'); where.setAttribute('aria-label', '哪个项目');
  const note = el('p', 'yg-ask-note'); note.hidden = true; note.setAttribute('role', 'status');
  ask.append(who, what, where, send, note); ask.lastNote = note;
  let asking = false, sending = false, ways = '';
  const writer = () => roleById(who.value)?.mode === 'write';
  function setWho(id) { if ([...who.options].some((o) => o.value === id)) { who.value = id; syncAsk(); } }
  function syncAsk() { send.textContent = sending ? '正在交…' : writer() ? '开工' : '记下'; send.disabled = sending || !what.value.trim() || !where.value; fit(who); fit(where); }
  const ruler = el('span', 'yg-ruler'); ask.append(ruler);
  function fit(s) { ruler.textContent = s.selectedOptions[0]?.textContent || ''; if (!ruler.offsetWidth) return; const w = `${ruler.offsetWidth + 28}px`; if (s.style.width !== w) s.style.width = w; } // 选单只占它那几个字的宽
  function fillAsk() {
    const rs = (S.roles || []).filter(onLimb).sort((a, b) => rank(a) - rank(b)), ps = S.projects || [], k = JSON.stringify([rs.map((r) => [r.id, r.name]), ps.map((p) => p.name)]);
    if (k === ways) return; ways = k; const w = who.value || 'backend', p = where.value || localStorage.getItem('zk.ygg.where') || (S.jobs || []).find((j) => j.mode === 'write' && ps.some((q) => q.name === j.project))?.project || ps.find((q) => q.state === 'working')?.name || currentProject()?.name;
    who.replaceChildren(...rs.map((r) => new Option(r.name, r.id))); where.replaceChildren(...ps.map((q) => new Option(q.name, q.name)));
    who.value = rs.some((r) => r.id === w) ? w : (rs.find((r) => r.mode === 'write') || rs[0])?.id; if (ps.some((q) => q.name === p)) where.value = p; ask.hidden = !ps.length || !rs.length; syncAsk();
  }
  who.onchange = () => { syncAsk(); tell(''); point(null); }; where.onchange = () => { try { localStorage.setItem('zk.ygg.where', where.value); } catch { /* 存不了就算了 */ } syncAsk(); }; what.oninput = () => { syncAsk(); if (!sending) tell(''); };
  ask.addEventListener('focusin', () => { asking = true; if (!picked) point(null); }); ask.addEventListener('focusout', (e) => { if (!ask.contains(e.relatedTarget)) { asking = false; point(null); } });
  function tell(text, bad, act) { note.replaceChildren(text || '', ...(act ? [' ', act] : [])); note.hidden = !text; note.classList.toggle('bad', !!bad); }
  ask.addEventListener('submit', (e) => { e.preventDefault(); if (!send.disabled) hand(); });
  async function hand() {
    const text = what.value.trim(), role = roleById(who.value), project = where.value; if (!text || !role || !project || sending) return;
    if (writer() && !S.formations?.length) return tell('从这里直接开工，要先打开「派一次活，自己走完」。', false, button('link', '打开，接着交', async () => { try { await api('/api/config', { method: 'POST', body: { 'formations.enabled': true } }); await refresh(); hand(); } catch (x) { tell(x.message, true); } }));
    sending = true; syncAsk(); tell(''); let task = null;
    try {
      const title = firstLine(text, 40);
      task = await api(`/api/projects/${enc(project)}/tasks`, { method: 'POST', body: { title, who: role.id, ...(text !== title ? { desc: text } : {}) } }); titles.set(`${project}\0${task.id}`, title);
      if (writer()) {
        const r = await api('/api/runs', { method: 'POST', body: { project, task: task.id, formation: '单挑', brief: text } });
        what.value = ''; what.blur(); tell(r.notes?.length ? r.notes.join('') : ''); await refresh(); await loadRuns();
      } else { what.value = ''; tell(`记在「${project}」的任务图上了。跟${pmName()}说一声，它就派给${role.name}。`); refresh(); }
    } catch (x) { tell(task ? `任务记下了，但没开成：${x.message}` : x.message, true); }
    sending = false; syncAsk(); sync();
  }

  // ---------- 镜头、玻璃、每一帧把名字摆到位 ----------
  const SPOT = { roles: 'roles', formations: 'formations', meeting: 'meeting', report: 'report', history: 'records', decisions: 'records', project: 'project' };
  function aim() {
    root.dataset.page = page; root.toggleAttribute('data-open', !!(picked || root.dataset.side)); if (!ok) return; if (page !== 'overview') return scene.view(SPOT[page] || 'roles');
    const b = home.getBoundingClientRect(), right = picked || root.dataset.side ? 356 : 0, w = Math.max(320, b.width - right), cx = b.left + w / 2, tall = innerHeight - 40;
    scene.view('overview', { x: cx / innerWidth * 2 - 1, y: 0.035, span: Math.max(1, tall / w * 1.12) });
  }
  const real = showPage; const hint = () => { for (const t of document.querySelectorAll('.card-head .head-title')) { const h = t.querySelector('h1'), q = t.querySelector('.sub'); if (h && q) h.title = q.textContent; } }; // 说明不占地方，停在标题上看
  showPage = function (p) { real(p); hint(); if (p !== 'overview' && picked) { picked = null; panel.hidden = true; } aim(); point(null); };
  addEventListener('resize', () => requestAnimationFrame(aim));
  const PANES = [['.side', 0.66, 5, 1], ['.main > .card', 0.86, 5, 1], ['#hud', 0.84, 5, 1], ['#meetSide', 0.84, 5, 1], ['.yg-panel', 0.80, 5, 1], ['.yg-ask', 0.58, 4, 0.8], ['.yf-dock', 0.62, 4, 0.8]];
  scene.panels = () => { const out = []; for (const [q, tint, frost, shade] of PANES) for (const e of document.querySelectorAll(q)) { if (e.hidden || (e.id === 'projectView' && root.hasAttribute('data-tree')) || (e.id === 'formationsView' && root.hasAttribute('data-form'))) continue; const c = getComputedStyle(e); if (c.visibility === 'hidden') continue; const r = e.getBoundingClientRect(); if (r.width < 8 || r.height < 8) continue; out.push({ x: r.left, y: r.top, w: r.width, h: r.height, r: parseFloat(c.borderTopLeftRadius) || 0, tint, frost, shade }); } return out; };
  const put = (t, x, y) => { t.style.transform = `translate(${x.toFixed(1)}px,${y.toFixed(1)}px)`; };
  // 一层名字摆到位：枝头、根尖、主干。两棵树（总览、项目）共用
  function lay({ layer, head, limbs, tree, roots, trunk, ask, right, roof = 12 }) {
    const b = layer.getBoundingClientRect(), wide = b.width - right, out = [], size = (t) => { if (!t.w) { t.w = t.offsetWidth || 60; t.h = t.offsetHeight || 22; } return t; };
    limbs.forEach((L) => { if (!L.tag) return; const p = scene.project(L.tip), s = Math.sin(L.ang), t = size(L.tag), off = L.kind === 'day' ? 30 : 14; let x = p[0] - b.left + s * off, y = p[1] - b.top - Math.max(0, Math.cos(L.ang)) * off; x += s < -0.3 ? -t.w : s > 0.3 ? 0 : -t.w / 2; out.push({ t, x: Math.min(wide - t.w - 8, Math.max(8, x)), y: Math.max(roof, y) }); });
    const hw = head.offsetLeft + head.offsetWidth + 14, hh = head.offsetTop + head.offsetHeight + 18; for (const q of out) if (q.x < hw && q.y < hh) q.y = hh;
    const apart = (list, gap) => { list.sort((a, c) => a.y - c.y); for (let i = 0; i < list.length; i += 1) for (let k = 0; k < i; k += 1) { const a = list[k], c = list[i]; if (c.y - a.y < a.t.h + 3 && a.x < c.x + c.t.w + gap && c.x < a.x + a.t.w + gap) c.y = a.y + a.t.h + 3; } }; // 挤在一起的，靠下的那个再往下让一行
    apart(out, 10);
    for (const q of out) put(q.t, q.x, q.y - 11);
    const floor = ask.hidden ? b.height - 20 : ask.offsetTop - 16 - (ask.lastNote?.hidden === false ? ask.lastNote.offsetHeight + 4 : 0);
    const low = []; roots.forEach((t, i) => { if (t.hidden !== !tree.feet[i]) { t.hidden = !tree.feet[i]; t.w = 0; } if (t.hidden) return; size(t); const p = scene.project(tree.feet[i]); low.push({ t, x: Math.min(wide - t.w - 8, Math.max(8, p[0] - b.left - t.w / 2)), y: Math.min(floor - t.h, p[1] - b.top + 4) }); });
    apart(low, -4); for (const q of low) put(q.t, q.x, Math.min(floor - q.t.h, q.y));
    size(trunk); const c = scene.project([0.30, 0.34, 0]); put(trunk, c[0] - b.left, c[1] - b.top - 10);
  }
  scene.onFrame = () => { if (page === 'overview' && tree && scene.tree === tree) lay({ layer: home, head, limbs, tree, roots: rootTags, trunk: trunkTag, ask, right: picked || root.dataset.side ? 356 : 0 }); };

  function sync() { if (!S.roles) return; build(); fillAsk(); if (Date.now() - titled > 60000) loadTitles().then(paint); const hot = runs.some((r) => r.status === 'running'); if (Date.now() - ranAt > (hot ? 3000 : 15000)) loadRuns().then(paint); paint(); }
  const again = refresh; refresh = async function () { const r = await again(); sync(); return r; };
  try { root.dataset.side = localStorage.getItem('zk.ygg.side') || ''; } catch { root.dataset.side = ''; }
  syncSwap(); aim(); sync(); setInterval(() => { if (document.hidden) return; paint(); if (Date.now() - ranAt > 1500 && runs.some((r) => r.status === 'running')) loadRuns().then(paint); }, 1000); // 有局在走就勤着问，一做完灯马上亮
  window.yggHome = { choose, side, sync, all: () => all, limbs: () => limbs, tree: () => tree, ok, parts: { rootsN, el, button, part, top: (name, note, face, close) => el('header', '', face, el('div', '', el('h2', '', name), note ? el('p', '', note) : null), button('yg-x', '收起', close)), waitCard, barH, stopBtn, quotaBars, rootState, titleOf, ripe, nods, runs: () => runs, lay, ask, tell, where, setWho, fillAsk, ENGS, home } };
})();
