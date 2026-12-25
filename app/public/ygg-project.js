'use strict';
// 项目页的「当前进展」就是这个项目自己的树：
//   从左到右是时间：左边按天做完的，中间正在做，右边接下来。一根枝是一件活，一片叶子是一件做完的。
//   看：平时不发光。哪家在做，光就从哪条根走到枝头；等你的亮金色；没做成的发红。两家一起做，两条根的光拧在同一根枝上。
//   动：点枝头看经过、看改动、收下、停下；没开始的在枝头选怎么打、直接开工；底下写一句，长出一根新枝。
// 数据还是任务图那一份（T.tasks），动手也走原来的接口。画不出树的机器照旧看 now.js 的卡片。
(() => {
  const home = window.yggHome, scene = window.yggScene;
  if (!home?.ok) return;
  const { el, button, part, top, waitCard, stopBtn, quotaBars, rootState, ripe, nods, runs, lay, ask, tell, where, setWho, ENGS, rootsN } = home.parts;
  const root = document.documentElement, app = document.querySelector('.app');
  const layer = el('div'); layer.id = 'yggProj';
  const say = button('yg-say', ''), sub = el('p'), head = el('header', 'yg-head', say, sub), talk = el('div', 'yg-talk'), tags = el('div', 'yg-tags');
  const panel = el('aside', 'yg-panel yg-ppanel'), tip = el('div', 'yg-tip'); panel.hidden = true; panel.setAttribute('aria-live', 'polite'); tip.hidden = true;
  layer.append(head, tags, tip); app.append(layer, panel);

  let limbs = [], tree = null, shape = '', shown = '', picked = null, over = null, from = null, sig = '', formation = '', busy = '', err = '';
  const byJob = new Map(); // 树上每根丝记着的编号（派活编号、任务号）→ 那根丝
  const here = () => page === 'project' && view === 'now' && !!currentProject();
  const time = (t) => Date.parse(t.statusSince || t.updated || t.created) || 0;
  const live = (j) => j.status === 'running' || j.status === 'queued';
  const task = (id) => T.tasks.find((t) => t.id === id);
  const engOf = (t) => { const j = taskJobs(t).at(-1); const e = ENGS.indexOf(j?.kind || roleForWho(t.who)?.engine || S.main?.engine); return e < 0 ? 0 : e; };
  const short = (s, n) => firstLine(String(s || '').replace(/^目标[：:]\s*/, ''), n);

  // ---------- 哪些活长成枝 ----------
  const DAY = 864e5, day0 = (t) => { const d = new Date(t); d.setHours(0, 0, 0, 0); return +d; };
  function days(done) { // 做完的按天收成几根大枝：挨着的、件数少的先并，今天单独一根
    const g = []; for (const t of done.sort((a, b) => time(a) - time(b))) { const d = day0(time(t)); if (g.at(-1)?.to === d) g.at(-1).ts.push(t); else g.push({ at: d, to: d, ts: [t] }); }
    const today = day0(Date.now());
    while (g.length > 6) { let b = 0, n = 1e9; for (let i = 0; i < g.length - 1; i += 1) if (g[i + 1].to !== today) { const q = g[i].ts.length + g[i + 1].ts.length; if (q < n) { n = q; b = i; } } g[b].ts.push(...g[b + 1].ts); g[b].to = g[b + 1].to; g.splice(b + 1, 1); }
    return g;
  }
  function dayName(a, b) {
    const today = day0(Date.now()), f = (x) => `${new Date(x).getMonth() + 1} 月 ${new Date(x).getDate()} 日`;
    if (a === b) return a === today ? '今天' : a === day0(today - DAY / 2) ? '昨天' : f(a);
    return new Date(a).getMonth() === new Date(b).getMonth() ? `${new Date(a).getMonth() + 1} 月 ${new Date(a).getDate()}–${new Date(b).getDate()} 日` : `${f(a)}到${f(b)}`;
  }
  const RANK = { blocked: 1, doing: 0, review: 0, todo: 3 };
  const rank = (t) => (t.status === 'todo' ? (t.frozen ? 6 : isReady(t) ? 3 : 4) : RANK[t.status] ?? 3);
  function plan() {
    const ts = T.tasks, done = ts.filter((t) => t.status === 'done'), open = taskOrder(ts.filter((t) => t.status !== 'done')).sort((a, b) => rank(a) - rank(b));
    const newest = Math.max(...done.map(time), 0), oldest = Math.min(...done.map(time), newest);
    const old = days(done).map((g) => ({ id: `d${g.at}`, kind: 'day', name: dayName(g.at, g.to), ts: g.ts, weight: 8 + 1.9 * g.ts.length ** 0.62, mix: g.ts.map(engOf), eng: 0,
      jobs: g.ts.map((t) => ({ id: t.id, eng: engOf(t), leaf: true, tone: newest > oldest ? Math.max(0.28, 1 - (newest - time(t)) / Math.max(DAY * 5, (newest - oldest) * 0.9)) : 1 })) }));
    const most = 9, now = open.slice(0, open.length > most ? most - 1 : most), rest = open.slice(now.length);
    const cur = now.map((t) => { const js = taskJobs(t).filter((j) => ENGS.includes(j.kind)).slice(-6); return { id: t.id, kind: 'task', name: short(t.title, 40), t, eng: engOf(t), mix: js.length ? js.map((j) => ENGS.indexOf(j.kind)) : null, weight: t.status === 'todo' ? 7 : 13, jobs: js.length ? js.map((j) => ({ id: j.id, eng: ENGS.indexOf(j.kind) })) : [{ id: t.id, eng: engOf(t) }] }; });
    if (rest.length) cur.push({ id: '~rest', kind: 'rest', name: `还有 ${rest.length} 件`, ts: rest, eng: 0, weight: 9, jobs: [] });
    const all = [...old, ...cur], twig = (i) => ({ id: `~${i}`, kind: 'bare', bare: true, name: '', eng: i, weight: 7, jobs: [] });
    if (all.length < 3) all.unshift(twig(0)); if (all.length < 3) all.push(twig(2)); if (all.length < 3) all.splice(1, 0, twig(1)); // 刚建的项目是一棵小苗，凑够三根枝才立得住；凑数的枝上什么都不写
    return all;
  }
  function build(p) {
    const next = plan(), k = `${rootsN()}|${p.name}|${next.map((L) => `${L.id}:${Math.round(L.weight)}:${L.jobs.map((j) => j.id)}`).join('|')}`;
    if (k !== shape) {
      shape = k; const n = T.tasks.length, grew = 1 - Math.exp(-n / 45), old = new Map(shown === p.name ? limbs.map((L) => [L.id, L]) : []);
      limbs = next; byJob.clear(); for (const L of limbs) { for (const j of L.jobs) byJob.set(j.id, L); L.tag = L.bare ? null : tag('limb', L); if (old.get(L.id)?.tag) L.tag.classList.add('was'); }
      const first = shown !== p.name; tree = scene.plant(limbs, limbs.flatMap((L) => L.jobs), { name: `p:${p.name}`, full: 0.34 + 0.66 * grew, size: 0.66 + 0.34 * grew, roots: rootsN(), hold: first });
      tags.replaceChildren(...limbs.map((L) => L.tag).filter(Boolean), ...roots, trunk); return first;
    }
    next.forEach((L, i) => { const q = limbs[i]; q.t = L.t; q.ts = L.ts; q.name = L.name; if (q.tag && q.tag.firstChild.textContent !== label(q)) { q.tag.firstChild.textContent = label(q); q.tag.w = 0; } });
    return shown !== p.name;
  }

  // ---------- 名字 ----------
  const label = (L) => (L.kind === 'task' ? short(L.name, 13) : L.name);
  const nodOf = (id) => nods().find((r) => r.project === T.project && r.taskId === id); // 这件活的图纸在等你点头
  function goLimb(L) { const r = L.kind === 'task' && nodOf(L.id); if (r) return views.formations.show(r); choose({ kind: L.kind, id: L.id }); } // 等点头的直接去「阵型」页那一局
  function tag(kind, L, i) {
    const b = button('yg-tag', '', () => (kind === 'limb' ? goLimb(L) : choose({ kind, i }))); b.append(el('b', '', kind === 'limb' ? label(L) : kind === 'root' ? ENGINE_NAME[ENGS[i]] : pmName()), el('span'));
    b.dataset.kind = kind; if (kind === 'root') b.classList.add('yg-root'); if (L) b.dataset.what = L.kind; if (L?.kind === 'task') b.title = L.name;
    const at = () => (kind === 'limb' ? { kind, i: limbs.indexOf(L) } : { kind, i: i ?? 0 });
    b.onpointerenter = () => point(at()); b.onpointerleave = () => point(null); b.onfocus = () => { if (b.matches(':focus-visible')) point(at()); }; b.onblur = () => point(null); return b;
  }
  const roots = ENGS.map((k, i) => tag('root', null, i)), trunk = tag('trunk');
  const put = (t, st, text) => { const s = t.lastChild; if (t.dataset.st !== st) t.dataset.st = st; if (s.textContent !== text) { s.textContent = text; t.w = 0; } };

  // ---------- 现在有什么事 ----------
  function waits(p) {
    const mine = (r) => r.project === p.name, name = (r) => short(r.taskTitle || task(r.taskId)?.title, 40), nod = nods().filter(mine);
    const out = nod.map((r) => ({ key: `ask:${r.id}`, nod: r, title: name(r), task: r.taskId }));
    out.push(...ripe().filter(mine).map((r) => ({ key: `run:${r.id}`, run: r, job: window.runsView.keptJob(r), title: name(r), task: r.taskId })));
    for (const it of openInbox()) if (it.project === p.name && !String(it.key || '').startsWith('claude-wait:') && !nod.some((r) => String(it.key || '').includes(r.id))) out.push({ key: `in:${it.id}`, it, title: it.title || '待处理事项', task: jobById(it.jobId)?.taskId || it.taskId || null });
    for (const a of p.approvals || []) out.push({ key: `ap:${a.session || ''}`, ap: a, title: `${pmName()}${inMainApp('里')}等你批准`, task: null });
    for (const t of T.tasks) if (t.who === 'user' && (t.status === 'doing' || isReady(t))) out.push({ key: `u:${t.id}`, own: t, title: t.title, task: t.id });
    for (const w of out) if (!limbs.some((L) => L.id === w.task)) w.task = limbs.find((L) => L.ts?.some((t) => t.id === w.task))?.id || null;
    return out;
  }
  const thrown = (t) => t.status === 'review' && taskJobs(t).filter((j) => j.mode === 'write').at(-1)?.outcome === 'discarded'; // 写完了，你说不要
  function state(t) { // 枝头那一行小字
    const js = taskJobs(t), run = js.filter((j) => j.status === 'running'), wait = js.find((j) => j.status === 'queued'), lastJob = js.at(-1), who = whoLabel(t.who), r = runs().find((q) => q.project === T.project && q.taskId === t.id && q.status === 'running');
    if (run.length) return ['run', `${[...new Set(run.map(jobWorkerName))].join('、')} · ${dur(run[0].started)}`];
    if (r) return nods().includes(r) ? ['wait', '等你点头'] : ['run', '正在验'];
    if (wait) return ['', queueText(wait)];
    if (t.status === 'blocked') return ['bad', '已卡住'];
    if (lastJob && !lastJob.outcome && !lastJob.retriedBy && !lastJob.substitutedBy && (lastJob.needsHuman || lastJob.status === 'failed' || lastJob.status === 'lost') && t.status !== 'todo') return ['bad', '没做成'];
    if (thrown(t)) return ['', '改动没要，可以重开'];
    if (t.status === 'review') return ['', `做完了，等${pmName()}验收`];
    if (t.status === 'doing') { const s = taskSession(t), on = currentProject()?.state === 'working'; return [on ? 'run' : '', isMainHat(t.who) && s ? `「${sessionLabel(s, 8)}」在做` : on ? `${who}在做` : `${who} · 停在这`]; }
    if (isFrozen(t)) return ['off', '冻结着'];
    const w = (thawWait(t) || t.after || []).map(task).filter((q) => q && q.status !== 'done');
    return w.length ? ['off', w.length > 1 ? `等前面 ${w.length} 件` : `等「${short(w[0].title, 8)}」`] : ['', `${who} · 可以开始`];
  }

  // ---------- 每次有变化 ----------
  function sync(force) {
    if (!here()) return; const p = currentProject(); if (!p || T.project !== p.name) return; // 刚点进来，任务还没读到
    const first = build(p); if (first) arrive(p);
    const W = waits(p), lit = new Map(), js = S.jobs.filter((j) => jobIn(j, p.name)), run = js.filter((j) => j.status === 'running');
    for (const L of limbs) {
      if (!L.tag) continue; const w = W.filter((q) => q.task === L.id);
      if (L.kind === 'day') { put(L.tag, w.length ? 'wait' : '', w.length ? '有一件等你' : `做完 ${L.ts.length} 件`); continue; }
      if (L.kind === 'rest') { put(L.tag, w.length ? 'wait' : 'off', w.length ? `${w.length} 件等你` : '排在后面'); continue; }
      const [st, text] = state(L.t), last = L.jobs.at(-1);
      for (const j of L.jobs) if (jobById(j.id)?.status === 'running') lit.set(j.id, 2);
      if (w.length) { lit.set(last.id, 3); put(L.tag, 'wait', w[0].nod ? '等你点头' : w[0].run ? '做完了，等你收' : w[0].own ? '要你来做' : '等你'); } else { put(L.tag, st, text); if (st === 'run' && !L.jobs.some((j) => lit.has(j.id))) lit.set(last.id, 2); if (st === 'bad') lit.set(last.id, 4); }
    }
    ENGS.forEach((k, i) => { const [st, text] = rootState(k); put(roots[i], st, text); });
    const free = W.filter((w) => !w.task), act = mainAction(p); trunk.firstChild.textContent = pmName();
    put(trunk, free.length ? 'wait' : p.state === 'working' ? 'run' : '', free.length ? `${free.length} 件事等你` : p.state === 'working' ? (act ? short(act, 16) : '工作中') : pmWaiting(p) ? '在等外派' : '');
    const mark = picked?.kind === 'task' ? picked.id : picked?.hold || over?.leaf; if (mark && byJob.has(mark) && byJob.get(mark).kind === 'day') lit.set(mark, 1);
    scene.light(lit, tree);
    const doing = T.tasks.filter((t) => t.status === 'doing' || taskJobs(t).some(live)).length, done = T.tasks.filter((t) => t.status === 'done').length, left = T.tasks.length - done, fresh = !T.tasks.length, own = W.filter((w) => w.own).length, ask1 = W.length - own; // 要你亲手做的单说，不混进「等你」里
    say.textContent = ask1 ? `${ask1} 件事等你` : own ? `${own} 件事要你来做` : doing ? `${doing} 件活在做` : run.length ? `${run.length} 个 AI 在干活` : fresh ? '还没长出枝条' : p.state === 'working' ? `${pmName()}在忙` : left ? '现在很安静' : '都做完了'; say.disabled = !W.length;
    sub.textContent = W.length ? (W.length > 1 ? `先看：${W[0].title}` : W[0].title) : fresh ? '跟项目经理说第一句，或者在下面写一句。' : left ? `做完 ${done} 件，还有 ${left} 件。` : `一共 ${done} 件。`;
    const chat = views.now.bits.neverStarted(p) ? window.onboarding?.renderTalkBlock?.(p, { where: 'now' }) : null; if (chat ? talk.dataset.p !== p.name : talk.parentNode) { talk.dataset.p = chat ? p.name : ''; talk.replaceChildren(...(chat ? [chat] : [])); if (chat) head.append(talk); else talk.remove(); }
    const s = JSON.stringify([picked, formation, busy, err, W.map((q) => [q.key, q.title, q.it?.detail]), T.tasks, js.slice(0, 80).map((j) => [j.id, j.status, j.outcome, j.vs, j.checks?.length]), S.usage, S.enginesOff, S.formations, MON.events.length, projectSessions(p).map((x) => [x.state, x.action?.text]), p.state]);
    if ((force || s !== sig) && !(panel.contains(document.activeElement) && document.activeElement.matches('input, textarea, select')) && !replyComposing(panel)) { sig = s; draw(p, W); } else refreshTails(panel);
  }

  // ---------- 右边那一块 ----------
  function choose(next) {
    const same = picked && next && picked.kind === next.kind && picked.id === next.id && picked.i === next.i; picked = same ? null : next; if (picked) root.setAttribute('data-picked', ''); else root.removeAttribute('data-picked');
    if (picked?.kind === 'task') { MON.sel = picked.id; const r = roleForWho(task(picked.id)?.who); if (r && task(picked.id)?.status !== 'done') setWho(r.id); } err = ''; busy = '';
    panel.hidden = !picked; panel.scrollTop = 0; sync(true); aim(); point(null);
  }
  const close = () => choose(null);
  const line = (text, st, cls, when, go, id) => { const b = button('yg-job', '', go); b.append(el('span', 't', text), el('span', `s ${cls || ''}`, st), el('time', '', when || '')); if (id) { b.onpointerenter = () => { picked.hold = id; relight(); }; b.onpointerleave = () => { if (picked) picked.hold = null; relight(); }; } return b; };
  function relight() { sync(); }
  const when = (t) => (Date.now() - t < DAY ? ago(new Date(t).toISOString()) : `${new Date(t).getMonth() + 1} 月 ${new Date(t).getDate()} 日`);
  function card(w, p) {
    if (w.it || w.run || w.nod) return waitCard({ ...w, job: w.job });
    if (w.ap) return el('article', 'yg-wait', el('b', '', w.title), el('p', 'yg-detail', `${w.ap.message ? `${firstLine(w.ap.message, 120)}。` : ''}${inMainApp('里')}点批准，它就接着做。`));
    return el('article', 'yg-wait', el('b', '', '这件要你来做'), w.own.desc ? el('p', 'yg-detail', w.own.desc) : null, el('div', 'yg-acts', userDoneBtn(p.name, w.own)));
  }
  // 还没开始的、卡住了没人在做的：在枝头选怎么打，直接开工
  function start(t, p) {
    const r = roleForWho(t.who); const redo = t.status === 'blocked' || thrown(t);
    if (!(redo ? !taskJobs(t).some(live) && !runs().some((q) => q.project === p.name && q.taskId === t.id && q.status === 'running') : t.status === 'todo' && isReady(t)) || r?.mode !== 'write') return null;
    const list = S.formations?.length ? S.formations : ['单挑'], pick = list.includes(formation) ? formation : list.includes(t.formation) ? t.formation : list[0];
    const ways = el('div', 'yg-ways', list.map((f) => { const b = button(f === pick ? 'on' : '', f, () => { formation = f; sync(true); }); b.setAttribute('aria-pressed', String(f === pick)); b.title = window.runsView.hardOf(f); return b; })); ways.setAttribute('role', 'group'); ways.setAttribute('aria-label', '怎么打');
    const go = button('btn primary', busy === t.id ? '正在开…' : redo ? '重新开工' : '开工', () => begin(t, p, pick)); go.disabled = busy === t.id;
    return part('怎么打', ways, el('div', 'yg-acts', go), err ? el('p', 'form-error', err) : null);
  }
  async function begin(t, p, f) {
    busy = t.id; err = ''; sync(true);
    try {
      if (!S.formations?.length) { if (!(await confirmDlg('打开「派一次活，自己走完」？', '派出去以后它自己写、自己验，做完来叫你收。以后在「设置 → 额度」里能关。', '打开，开工'))) { busy = ''; return sync(true); } await api('/api/config', { method: 'POST', body: { 'formations.enabled': true } }); }
      const r = await api('/api/runs', { method: 'POST', body: { project: p.name, task: t.id, formation: f, brief: [t.title, t.desc].filter(Boolean).join('\n') } }); toast(r.notes?.length ? r.notes.join('') : '开工了', false, 4000);
      for (const it of openInbox()) if (String(it.key || '').startsWith('run:') && it.project === p.name && jobById(it.jobId)?.taskId === t.id) await api(`/api/inbox/${encodeURIComponent(it.id)}/resolve`, { method: 'POST' }).catch(() => {}); // 重新开了，上一局「没走完」那条就不用再等你
    } catch (x) { err = x.message; }
    busy = ''; await refresh(); sync(true);
  }
  function taskPanel(t, p, W) {
    const [st, text] = t.status === 'done' ? ['', `做完了，${when(time(t))}`] : state(t), js = taskJobs(t), go = js.filter(live), mine = W.filter((w) => w.task === t.id || w.own?.id === t.id), r = roleForWho(t.who), steps = js.length || MON.events.some((e) => e.event === 'task' && e.taskId === t.id && e.action !== 'add');
    const back = from && button('yg-back', `‹ ${from.name}`, () => { const f = from; from = null; choose({ kind: f.kind, id: f.id }); });
    return [back, top(t.title, `${t.who === 'user' ? '你' : r?.name || whoLabel(t.who)} · ${st === 'run' ? '正在做' : mine.some((w) => w.run) ? '做完了，等你收' : text.replace(/^[^·]*· /, '')}`, r ? avatar(r) : null, close),
      mine.length ? part('等你', mine.map((w) => card(w, p))) : null,
      go.length ? part('正在做', go.map((j) => el('div', 'yg-now', line(jobWorkerName(j), j.status === 'queued' ? queueText(j) : jobKindBase(j), 'is-running', dur(j.started), () => openJob(j.id)), stopBtn(j)))) : null,
      t.desc && t.desc !== t.title ? el('p', 'yg-detail yg-desc', t.desc) : null, t.note ? el('p', 'yg-detail', t.note) : null,
      mine.some((w) => w.run) ? null : views.formations.doubt(taskDoubt(t) || {}),
      start(t, p), steps ? part('经过', processView(t)) : null,
      el('div', 'yg-acts', button('link', '在任务图里改', () => { choose(null); showView('flow'); views.flow?.focus?.(t.id); }))];
  }
  function listPanel(L, W) {
    const ts = L.kind === 'day' ? L.ts.slice().sort((a, b) => time(b) - time(a)) : L.ts;
    return [top(L.name, L.kind === 'day' ? `做完 ${ts.length} 件` : '前面的做完就轮到它们', null, close), W.filter((w) => w.task === L.id).length ? part('等你', W.filter((w) => w.task === L.id).map((w) => card(w, currentProject()))) : null,
      el('div', 'yg-list', ts.map((t) => line(t.title, whoLabel(t.who), '', L.kind === 'day' ? when(time(t)) : state(t)[1], () => { from = L; picked = null; choose({ kind: 'task', id: t.id }); }, t.id)))];
  }
  function rootPanel(i, p) {
    const k = ENGS[i], [st, text] = rootState(k), js = S.jobs.filter((j) => jobIn(j, p.name) && j.kind === k), go = js.filter(live);
    const row = (j) => line(short(jobTask(j)?.title || j.title || j.task, 40), live(j) ? '进行中' : jobStatus(j).text, live(j) ? 'is-running' : `is-${jobStatus(j).cls}`, live(j) ? dur(j.started) : ago(j.ended || j.started), () => { const t = jobTask(j); if (t) { from = null; choose({ kind: 'task', id: t.id }); } else openJob(j.id); }, byJob.has(j.taskId) ? j.taskId : j.id);
    return [top(ENGINE_NAME[k], st === 'off' ? text : js.length ? `最近给这个项目干了 ${js.length} 次活` : '还没给这个项目干过活', null, close), st !== 'off' ? quotaBars(i) : null, go.length ? part('正在做', go.map(row)) : null, js.length > go.length ? part('最近做的', js.filter((j) => !live(j)).slice(0, 6).map(row)) : null];
  }
  function trunkPanel(p, W) {
    const { mainBox, sharedContext } = views.now.bits, own = W.filter((w) => !w.task), hand = sharedContext();
    return [own.length ? part('等你', own.map((w) => card(w, p))) : null, el('div', 'yg-pm', mainBox(p)), hand ? part('交接记录', hand) : null, el('div', 'yg-acts', button('link', '全部动态', openFeedPanel))].filter(Boolean);
  }
  function draw(p, W) {
    if (!picked) return; const keep = panel.scrollTop, k = picked.kind; let out = [];
    if (k === 'task') { const t = task(picked.id); if (!t) return close(); out = taskPanel(t, p, W); } else if (k === 'root') out = rootPanel(picked.i, p); else if (k === 'trunk') out = [top(pmName(), '你只跟它说话，它来分活、验收。', avatar(mainRole()), close), ...trunkPanel(p, W)];
    else { const L = limbs.find((q) => q.id === picked.id); if (!L) return close(); out = listPanel(L, W); }
    keepReplyFocus(() => keepFold(panel, () => panel.replaceChildren(...out.flat().filter(Boolean)))); panel.scrollTop = keep;
  }

  // ---------- 指着哪里 ----------
  function point(t) {
    over = t; const at = t || (picked && (picked.kind === 'root' ? { kind: 'root', i: picked.i } : picked.kind === 'trunk' ? { kind: 'trunk' } : { kind: 'limb', i: limbs.findIndex((L) => L.id === picked.id || L.ts?.some((q) => q.id === picked.id)) }));
    const f = at?.kind === 'limb' && at.i < 0 ? null : at, L = f?.kind === 'limb' ? limbs[f.i] : null;
    if (scene.tree === tree) scene.focus(!f || f.kind === 'trunk' ? null : { kind: f.kind, limb: f.i, eng: L ? -1 : f.i });
    limbs.forEach((q, i) => q.tag?.classList.toggle('on', f?.kind === 'limb' && f.i === i)); roots.forEach((q, i) => q.classList.toggle('on', f?.kind === 'root' && f.i === i)); trunk.classList.toggle('on', f?.kind === 'trunk');
    layer.classList.toggle('aim', !!f && f.kind !== 'trunk');
  }
  const bare = (e) => e.target === layer || e.target === tags;
  let leaf = null;
  function hover(e) {
    if (!bare(e)) { if (leaf) { leaf = null; tip.hidden = true; over = null; sync(); } return; }
    const q = scene.pickLeaf(e.clientX, e.clientY), t = q && task(q.id);
    if ((q?.id || null) !== leaf) { leaf = q?.id || null; over = leaf ? { leaf } : null; tip.hidden = !t; if (t) tip.replaceChildren(el('b', '', short(t.title, 34)), el('span', '', `${whoLabel(t.who)} · ${when(time(t))}`)); sync(); }
    if (t) { const b = layer.getBoundingClientRect(), x = e.clientX - b.left, y = e.clientY - b.top; tip.style.transform = `translate(${Math.min(x + 14, b.width - tip.offsetWidth - 12)}px,${y > b.height - 90 ? y - tip.offsetHeight - 12 : y + 16}px)`; layer.style.cursor = 'pointer'; return; }
    const at = scene.pick(e.clientX, e.clientY); layer.style.cursor = at ? 'pointer' : ''; if (at?.kind !== over?.kind || at?.i !== over?.i) point(at);
  }
  layer.addEventListener('pointermove', hover, { passive: true });
  layer.addEventListener('pointerleave', () => { leaf = null; tip.hidden = true; over = null; point(null); sync(); });
  layer.addEventListener('click', (e) => {
    if (!bare(e)) return; const q = scene.pickLeaf(e.clientX, e.clientY); from = null; if (q && task(q.id)) { tip.hidden = true; return choose({ kind: 'task', id: q.id }); }
    const at = scene.pick(e.clientX, e.clientY), L = at?.kind === 'limb' ? limbs[at.i] : null; if (L) goLimb(L); else choose(at ? { kind: at.kind, i: at.i } : null);
  });
  say.onclick = () => { const w = waits(currentProject())[0]; if (!w) return; if (w.nod) return views.formations.show(w.nod); picked = null; const L = limbs.find((q) => q.id === w.task); choose(L ? { kind: L.kind, id: L.id } : { kind: 'trunk', i: 0 }); };
  const sheet = document.getElementById('jobDetail'); // 外派记录那张单子，开着时盖住右边
  addEventListener('keydown', (e) => { if (e.key === 'Escape' && here() && sheet.hidden && picked && !document.querySelector('dialog[open]') && !e.isComposing) close(); });

  // ---------- 进来、出去 ----------
  let diving = 0;
  function aim() {
    if (!here()) return; const side = !!picked || !sheet.hidden || root.hasAttribute('data-rail'); root.toggleAttribute('data-open', side); if (Date.now() < diving || scene.tree !== tree) return;
    const b = layer.getBoundingClientRect(), w = Math.max(320, b.width - (side ? 356 : 0)), cx = b.left + w / 2, tall = innerHeight - 40, small = 0.70 + 0.30 * (1 - Math.exp(-T.tasks.length / 45));
    layer.classList.toggle('tight', !!side && w < 680);
    scene.view('tree', { x: cx / innerWidth * 2 - 1, y: -0.075, span: Math.max(1, tall / w * 1.12) * small * 1.13 });
  }
  const still = matchMedia('(prefers-reduced-motion: reduce)');
  function arrive(p) { // 任务读到了：丝从刚才那棵树编成这一棵，镜头退出来
    shown = p.name; const wait = Math.max(0, diving - Date.now()); diving = 0;
    setTimeout(() => { if (!here() || shown !== p.name) return; scene.show(tree); aim(); point(null); sync(true); layer.classList.add('in'); }, wait);
  }
  function enter() {
    root.toggleAttribute('data-tree', true); if (ask.parentNode !== layer) layer.append(ask); where.value = currentProject().name; tell('');
    if (T.project === currentProject().name && shown === T.project && tree) { scene.show(tree); layer.classList.add('in'); aim(); } else { layer.classList.remove('in'); if (!still.matches) { diving = Date.now() + 420; scene.view('dive'); } }
    closeMonPanel(); sync(true); aim(); point(null);
  }
  function leave() {
    if (!root.hasAttribute('data-tree')) return; root.removeAttribute('data-tree'); root.removeAttribute('data-picked'); picked = null; panel.hidden = true; tip.hidden = true;
    home.parts.home.append(ask); try { where.value = localStorage.getItem('zk.ygg.where') || where.value; } catch { /* 读不到就留着现在的 */ }
  }
  function route() { if (here()) enter(); else { leave(); if (page !== 'project' && !window.yggForm?.on) { const t = home.tree(); if (t && scene.tree !== t) scene.show(t); } } }
  const page0 = showPage; showPage = function (p) { const r = page0(p); route(); return r; };
  const view0 = showView; showView = function (v) { const r = view0(v); if (page === 'project') { route(); if (!here() && tree) scene.view('project'); } return r; };
  const open0 = openProcess; openProcess = function (id) { if (!here()) return open0(id); if (task(id)) { from = null; if (!(picked?.kind === 'task' && picked.id === id)) choose({ kind: 'task', id }); } };
  const pick0 = selectProject; selectProject = function (name) { if (name !== current) { shape = ''; shown = ''; picked = null; panel.hidden = true; root.removeAttribute('data-picked'); } return pick0(name); };
  addEventListener('resize', () => requestAnimationFrame(aim));
  const eyes = new MutationObserver(aim); eyes.observe(root, { attributes: true, attributeFilter: ['data-rail'] }); eyes.observe(sheet, { attributes: true, attributeFilter: ['hidden'] });
  let bar = 0; new ResizeObserver(() => { bar = home.parts.barH(); }).observe(document.querySelector('.main'));
  scene.onFrame = () => { if (here() && tree && scene.tree === tree) lay({ layer, head, limbs, tree, roots, trunk, ask, right: picked || !sheet.hidden || root.hasAttribute('data-rail') ? 356 : 0, roof: 84 + bar }); };
  setInterval(() => { if (!document.hidden) sync(); }, 1000);

  window.yggProject = { here, sync, choose, limbs: () => limbs };
  route();
})();
