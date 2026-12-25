'use strict';
// 「阵型」页的树：选一种阵型，丝就重新编成它的样子（形状在 ygg-shape.js，编的人是 ygg-scene.js 的 knit）。
//   看：从下往上就是先后，谁上场写在那一截丝旁边。根还是那几家 AI，丝从谁家的根长上来，就是谁在做。
//   亮：平时不发光。台上有一局在走，光才从根往上走，走到哪一步就亮到哪；等你点头停在那个口子上，亮金色；没做成的发红。
//   叶子：一片是用它走完的一局。没用过的就没有叶子。单挑那棵长的是你以前派过的每一件活，返工过的是黄叶（数在 track.js）。
//   换：底下一排小图，点哪个长哪个。
// 数据、动手的按钮、弹窗都还是 formations.js 那一份，这里把那几块搬到树的周围；画不出树、窗口太窄，就原样放回去。
(() => {
  const home = window.yggHome, scene = window.yggScene, shape = window.yggShape;
  if (!home?.ok || !shape) return;
  const { el, button, ENGS, rootsN } = home.parts, { num, words, stepsOf, clonesOf } = window.runsView;
  const root = document.documentElement, app = document.querySelector('.app'), roomy = matchMedia('(min-width: 1040px)');
  const layer = el('div'); layer.id = 'yggForm';
  const say = el('h1', 'yg-say'), sub = el('p'), more = el('div', 'yf-more'), own = el('section', 'yf-own'), head = el('header', 'yg-head', say, sub, more), tags = el('div', 'yg-tags'), dock = el('nav', 'yf-dock');
  const panel = el('aside', 'yg-panel yf-panel'); dock.setAttribute('aria-label', '选阵型'); panel.hidden = true;
  const tip = el('div', 'yg-tip'); tip.hidden = true; layer.append(head, tags, dock, tip); app.append(layer, panel);

  const kept = new Map(); // 长过的先留着，来回换不用重算
  let v = null, sh = null, tree = null, key = '', labels = [], over = null, box = null, held = false, roots = [], lit = '';
  const here = () => page === 'formations' && roomy.matches;

  // ---------- 把那几块搬过来，或者放回去 ----------
  function take(b) {
    if (held && box === b) return; box = b; held = true;
    more.append(b.state, b.tip); dock.append(b.pick);
    panel.append(...[b.match, own, b.stage, b.acts, b.info, b.recent, b.score].filter(Boolean));
  }
  function give() { if (!held) return; held = false; $('fmBody').replaceChildren(...Object.values(box).filter((x) => x?.nodeType === 1 && ![box.cards, box.list, box.scoreList].includes(x))); }

  // ---------- 在你这里值不值 ----------
  // 别人的平均值，不等于你这个项目的答案：最上面只说你自己跑出来的。没跑过就写没跑过，不拿别人的数字顶。
  // 几种都有时，信得过的在前：同一件活比出来的、拿旧活考出来的、平时各局的平均
  const lone = (f) => f.steps?.length === 1 && f.steps[0].do === 'write' && !f.seats?.some((s) => s.clones) && !f.external && !words(f.steps[0].say); // 一个 AI 做完就交，就是及格线
  // 平时一个 AI 做完就交的，就是单挑：那棵树说的是整个项目的老账，不只是用阵型开的那几局
  let owned = '', seen = '', whose = '';
  const track = () => { const l = v.tracks || [], f = v.formations?.find((x) => x.name === v.name); return f && lone(f) && window.trackView ? l.find((t) => t.project === whose) || l.find((t) => t.project === currentProject()?.name) || l[0] || null : null; };
  function aimAt(o) { // 指着右边哪一档，树上那一拨叶子亮；指着哪一片，写它是哪件活
    const i = o ? window.trackView.sizes.indexOf(o.size) : -1; if (scene.tree === tree) scene.focus(i < 0 ? null : { kind: 'set', set: i });
    own.querySelector('.tk-leaves i.on')?.classList.remove('on'); if (o?.leaf && o.at) o.at.title = `${window.trackView.brief(o.leaf.title)}\n${window.trackView.note(o.leaf)}`;
  }
  function drawOwn() {
    const { name, run, sheet, totals = {}, formations = [], versus, exam } = v, base = formations.find(lone), t = totals[name] || {}, b = base && base.name !== name ? totals[base.name] || {} : null, times = b && num(t.avgFresh) && num(b.avgFresh) ? t.avgFresh / b.avgFresh : 0;
    const arm = exam?.arms?.find((a) => a.name === name), sat = num(arm?.pass) + num(arm?.fail), ver = exam?.versus?.find((x) => x.name === name); // 拿旧活考过的：算数的有几件
    own.hidden = !!(run || sheet); if (own.hidden) return; const past = track();
    if (past) { const k = JSON.stringify([past.project, past.total, past.redone, past.past[0]?.id, v.tracks.length]); if (k !== owned) { owned = k; keepFold(own, () => own.replaceChildren(...window.trackView.board(past, { tracks: v.tracks, over: aimAt, open: (p) => openJob(p.id), swap: (name) => { whose = name; update(v); } }))); } return; }
    const k = JSON.stringify([name, t, b, versus, exam?.id, arm, ver]); if (k === owned) return; owned = k;
    const bar = (label, n, most, text, hot) => { const i = el('i'), r = el('div', `yf-bar${hot ? ' on' : ''}`, el('span', '', label), i, el('span', 'n', text)); i.style.setProperty('--v', `${Math.max(3, n / most * 100)}%`); return r; };
    const pair = (x, y, tx, ty) => [bar(base.name, x, Math.max(x, y), tx), bar(name, y, Math.max(x, y), ty, true)], big = (text) => el('strong', '', text), p = (text) => el('p', '', text);
    const paid = (n) => (n < 0.95 ? `省 ${Math.round((1 - n) * 100)}%` : n < 1.1 ? '花得差不多' : `花 ${n < 10 ? Math.round(n * 10) / 10 : Math.round(n)} 倍`);
    own.replaceChildren(el('h2', '', '在你这里'), ...(
      versus && b ? [big(versus.better ? `${versus.better} 场做得更好` : '还没赢过'), ...(versus.times ? pair(1, versus.times, '1', `${versus.times} 倍`) : []), p(`同一件活，和${base.name}比过 ${versus.played} 场。条子是花的用量。`)] // 比过的只说比出来的，各跑各的那个平均不掺进来
      : sat ? [big(`做对 ${arm.pass} / ${sat}`), ...(b && num(ver?.costTimes) ? pair(1, ver.costTimes, '1', `${Math.round(ver.costTimes * 10) / 10} 倍`) : []),
        p([`拿你做过的旧活重做一遍，用当年的测试判的${num(arm.voided) ? `，另有 ${arm.voided} 件不算` : ''}。`, b ? words(ver?.verdict) && `${words(ver.verdict)}。` : '这是及格线，别的都跟它比。', b && num(ver?.costTimes) ? '条子是花的用量。' : ''].filter(Boolean).join(''))]
      : !num(t.done) ? [big('还没跑过'), p('别人说好不算数。拿它比一比，才知道在你这里值不值。')]
      : !b ? [big(num(t.avgFresh) ? `一局 ${tokenText(t.avgFresh)}` : `走完 ${t.done} 局`), p('这是及格线。别的阵型花得比它多，就得做得比它好。')]
      : times ? [big(paid(times)), ...pair(b.avgFresh, t.avgFresh, tokenText(b.avgFresh), tokenText(t.avgFresh)), p(`走完 ${t.done} 局的平均用量。做的活不一样，只能看个大概；想知道值不值，拿它比一比。`)]
      : [big(`走完 ${t.done} 局`), p('用量记录不全，算不出花了多少。')]));
  }

  // ---------- 名字 ----------
  const SAY = { lead: ['拆开，一起写', '带着分身，几块同时做'], scout: ['先分头去看', '分身只看不改，带回结论'], check: ['验收', '没过就再来一轮'], each: ['做完一件，再做下一件', ''], ok: ['你点头', '点了头，后面才动手'] };
  const find = (m) => { const l = v.cast.filter((c) => c.do === m.do && (!m.seat || c.seat === m.seat)); return l.find((c) => c.now) || l.filter((c) => c.state && !['planned', 'skipped'].includes(c.state)).at(-1) || l[0] || null; };
  const again = () => v.cast.filter((c) => c.do === 'again');
  function face(c, m) {
    if (m.do === 'ok') return el('i', 'yf-you', '你');
    if (!c || m.self || m.then || ['check', 'each'].includes(m.do)) return null;
    const a = el('i', 'yf-face'); if (c.url) { const f = el('span'); setBg(f, c.url, c.crop); a.append(f); } a.style.setProperty('--tint', c.color || 'var(--ink3)'); return a;
  }
  function textOf(c, m) {
    if (m.self) return ['自己从头查一遍', '有问题就改好再交', ''];
    if (m.then) return ['看清楚了，再动手', '', ''];
    const [title, note] = SAY[m.do] || [c?.part || '', ''];
    if (m.do === 'check') { const l = again(), at = l.findLast((q) => q.state && q.state !== 'planned'); return [title, v.run ? `第 ${1 + l.indexOf(at) + 1} 轮，最多 ${m.count} 轮` : `${note}，最多 ${m.count} 轮`, '']; }
    if (m.do === 'each') { const n = Math.max(0, ...v.cast.map((q) => num(q.item))); return [title, v.run && n ? `共 ${n} 件` : `最多 ${m.count} 件`, '']; }
    if (m.do === 'ok') return [title, c?.st?.text || note, ''];
    return [title, c?.name || '没有人', note];
  }
  function label(m) {
    const c = find(m), [title, who, note] = textOf(c, m), f = face(c, m), b = el('div', 'yf-tag');
    b.append(el('div', 'yf-t', el('b', '', title), who ? el('span', '', who, c?.engine && f && m.do !== 'ok' ? Object.assign(el('em', '', c.engine), { title: c.model || '' }) : null) : null,
      note ? el('small', '', note) : null, c?.cover && f ? el('small', '', c.cover) : null, c?.note && f ? el('small', '', c.note) : null, c?.st && m.do !== 'ok' && f ? el('small', 'st', c.st.text) : null));
    if (f) b.prepend(f); if (c?.tone) b.style.setProperty('--eng', c.tone);
    b.dataset.side = m.side < 0 ? 'l' : 'r'; if (m.do === 'ok') b.dataset.what = 'you'; if (c?.now) b.dataset.now = m.do === 'ok' ? 'wait' : 'run'; if (c?.state === 'failed') b.dataset.now = 'bad';
    b.onpointerenter = () => point(m); b.onpointerleave = () => point(null); b.m = m; return b;
  }
  function point(m) {
    over = m; if (scene.tree !== tree) return; const g = m?.limb ? tree.limbs.findIndex((L) => L.id === m.limb) : -1;
    scene.focus(!m ? null : g >= 0 ? { kind: 'limb', limb: g, eng: tree.limbs[g].eng } : { kind: 'band', a: m.a, b: m.b });
    labels.forEach((b) => b.classList.toggle('on', b.m === m)); layer.classList.toggle('aim', !!m);
  }

  // ---------- 长 ----------
  const engOf = (seat) => { const c = v.cast.find((q) => q.seat === seat && q.eng), e = ENGS.indexOf(c?.eng); return e < 0 ? 0 : e; };
  function plant() {
    const { plan, run, name, cast } = v, of = run?.plan?.length ? { steps: run.plan.filter(Boolean), stops: plan?.stops || {} } : plan;
    if (!of?.steps?.length) return false;
    const items = Math.max(0, ...cast.map((c) => num(c.item))), clones = run ? Math.max(0, ...stepsOf(run).map((s) => clonesOf(s).length)) : 0, lanes = of.steps.find((s) => s.do === 'race')?.seats || [], won = run ? lanes.findIndex((s) => cast.some((c) => c.do === 'race' && c.seat === s && c.picked)) : -1;
    const past = run ? null : track(), leaves = past ? past.past.length : Math.min(120, v.done), k = JSON.stringify([rootsN(), name, run?.id, of, items, clones, won, leaves, past && [past.project, past.redone, past.past[0]?.id], cast.map((c) => [c.seat, c.eng])]);
    if (k !== key) {
      key = k; lit = ''; sh = shape.of(of, { items, clones: Math.max(clones, 3), won: Math.max(0, won) });
      const boss = sh.groups.find((g) => g.main && !g.lost) || sh.groups[0];
      for (const g of sh.groups) { g.eng = engOf(g.seat); g.airy = sh.bands.some((b) => b.kind === 'cage') && g.main ? 0.62 : 0; g.jobs = Array.from({ length: g.main ? 14 : 7 }, (_, i) => ({ id: `lit:${g.id}:${i}`, eng: g.eng, quiet: true })); }
      if (past) boss.jobs.push(...past.past.map((p, i) => ({ id: `past:${p.id}`, eng: boss.eng, leaf: true, dry: !!p.redone, set: window.trackView.sizes.indexOf(p.size), tone: 1 - 0.62 * (i / Math.max(1, leaves)), past: p }))); // 新的亮一点，老的沉下去
      else boss.jobs.push(...Array.from({ length: leaves }, (_, i) => ({ id: `leaf:${i}`, eng: boss.eng, leaf: true, tone: 0.45 + 0.5 * (i / Math.max(1, leaves)) })));
      tree = kept.get(k); if (tree) { sh = tree.sh; for (const s of tree.strands) tree.info[s.i * 4 + 3] = 1.05; } else { tree = scene.knit(sh.groups, { name: `f:${name}`, roots: rootsN(), hold: true }); tree.sh = sh; kept.set(k, tree); if (kept.size > 14) kept.delete(kept.keys().next().value); }
      labels = []; layer.classList.remove('in');
    }
    return true;
  }
  const tagKey = () => JSON.stringify(v.cast.map((c) => [c.name, c.engine, c.part, c.cover, c.note, c.state, c.now, c.st?.text, c.url]));
  let tagged = '';
  function names() {
    const k = key + tagKey(); if (k === tagged) return; tagged = k; over = null;
    labels = sh.marks.map(label); tags.replaceChildren(...roots, ...labels); layer.classList.remove('aim');
  }

  // 光走到哪：正在做的那一步在多高，就亮到多高
  let fresh = false;
  function shine() {
    if (fresh) return;
    const { run, cast } = v, map = new Map(), put = (g, st, cut) => g.jobs.forEach((j) => { if (j.quiet) map.set(j.id, [st, cut]); });
    if (run) {
      const at = (y) => sh.reachAt(y, scene.SEG, scene.ROOT_SEG), full = 1.05, ripe = home.parts.ripe().some((r) => r.id === run.id), gone = ['failed', 'stopped'].includes(run.status);
      const mine = (c) => sh.marks.find((m) => m.do === (c.do === 'again' ? 'check' : c.do) && (c.do === 'again' || !m.seat || m.seat === c.seat));
      const height = (c) => { const m = c && mine(c); if (!m) return 0.5; const n = m.count || sh.marks.find((q) => q.count && q.a === m.a)?.count, q = m.do === 'check' ? again().indexOf(c) + 2 : num(c.item) || 1; return m.loop && n ? m.a + (m.b - m.a) * Math.min(1, (q - 0.4) / n) : (m.a + m.b) / 2; };
      const now = cast.filter((c) => c.now), last = cast.filter((c) => c.state && !['planned', 'skipped'].includes(c.state)).at(-1), cur = now[0] || last;
      for (const g of sh.groups) {
        if (run.status === 'done') { put(g, ripe && g.main && !g.lost ? 3 : 1, full); continue; }
        if (g.main) {
          const own = cast.find((c) => c.do === 'race' && `m:${c.seat}` === g.id); // 几条道各走各的
          if (own && !now.some((c) => c.do !== 'race')) { put(g, own.now ? 2 : own.state === 'failed' ? 4 : 1, at(own.state === 'done' ? sh.marks.find((m) => m.seat === own.seat).b : height(own))); continue; }
          if (!cur) continue; const st = now.length ? (cur.do === 'ok' ? 3 : 2) : gone && last?.state === 'failed' ? 4 : 1;
          const m = mine(cur); put(g, st, at(['review', 'pick'].includes(cur.do) && !m?.loop ? m?.a ?? 0.5 : height(cur)));
        } else {
          const c = cast.filter((q) => ['review', 'pick'].includes(q.do) && `w:${mine(q)?.step}` === g.id && q.state && q.state !== 'planned').at(-1);
          if (!c) continue; const m = mine(c), n = m.loop ? sh.marks.find((q) => q.count && q.a === m.a)?.count : 0, h = n && c.item ? (c.item - (c.now ? 0.35 : 0)) / n : c.now ? 0.92 : 0; // 逐件审的，只亮到这一件
          put(g, c.now ? 2 : c.state === 'failed' ? 4 : 1, h && h < 1 ? (scene.ROOT_SEG + g.at(h)) / (scene.SEG - 1) : full);
        }
      }
    }
    const k = JSON.stringify([...map]); if (k !== lit) { lit = k; scene.light(map, tree); }
  }

  // ---------- 每次有变化 ----------
  function update(next) {
    v = { cast: [], done: 0, ...next }; if (!here()) { give(); return; }
    take(next.box); const sheet = !!v.sheet; panel.classList.toggle('wide', sheet); layer.classList.toggle('sheet', sheet);
    panel.hidden = !v.name; if (!v.name) return; drawOwn();
    const f = v.plan || {}, r = v.run, st = r ? window.runsView.runSt(r) : null;
    say.textContent = sheet ? '' : (r && words(r.taskTitle)) || words(f.hard) || v.name; say.classList.toggle('long', say.textContent.length > 9); sub.textContent = sheet ? '' : r ? [v.name, st?.text].filter(Boolean).join(' · ') : `${v.name}：${words(f.line)}`;
    if (!plant()) { tags.replaceChildren(); aim(); return; }
    if (scene.tree !== tree) { const t = tree; scene.show(t); fresh = true; setTimeout(() => { layer.classList.add('in'); if (tree === t) { fresh = false; shine(); } }, 700); } // 编好了再亮，不然光会画在旧样子上
    names(); shine(); aim(); if (v.name !== seen) { seen = v.name; const on = dock.querySelector('.fm-card.on'); if (on && dock.scrollWidth > dock.clientWidth) { const a = on.getBoundingClientRect(), b = dock.getBoundingClientRect(); if (a.left < b.left + 8 || a.right > b.right - 8) dock.scrollLeft += a.left - b.left - (b.width - a.width) / 2; } }
  }
  function aim() {
    if (!here()) return; const sheet = !!v?.sheet, b = layer.getBoundingClientRect(), side = sheet ? 0 : 356, w = Math.max(320, b.width - side), n = dock.querySelectorAll('.fm-card').length || 1, m = dock.querySelectorAll('.fm-kind').length, bad = dock.querySelector('.fm-broken') ? 180 : 0;
    dock.style.setProperty('--cw', `${Math.max(60, Math.min(84, Math.floor((w - 54 - bad - m * 11) / n)))}px`); // 一张小图多宽：放得下就都摆出来，放不下横着滚
    const cx = b.left + w / 2 + (sheet ? 0 : 26), H = innerHeight, top = 52, low = dock.offsetHeight + 22, tall = Math.max(260, H - top - low), mid = top + tall / 2;
    root.style.setProperty('--dock', `${dock.offsetHeight + 34}px`); if (sheet) return scene.view('sheet', { x: cx / innerWidth * 2 - 1, y: 0 });
    scene.view('form', { x: cx / innerWidth * 2 - 1, y: 1 - 2 * mid / H, span: Math.max(3.02 * H / tall, 1.5 * H / Math.max(200, w - 380)) / 3.9 });
  }
  const size = (t) => { if (!t.w) { t.w = t.offsetWidth; t.h = t.offsetHeight; } return t; }; // 量一次就记着，不用每一帧都让网页重新排版
  scene.onFrame = () => {
    if (!here() || !tree || scene.tree !== tree || v?.sheet) return; const b = layer.getBoundingClientRect(), wide = b.width - 356, hw = head.offsetLeft + head.offsetWidth + 10, hh = head.offsetTop + head.offsetHeight + 14, floor = dock.offsetTop - 8;
    for (const c of ['l', 'r']) {
      const list = labels.filter((t) => t.dataset.side === c).map((t) => { size(t); const p = scene.project(t.m.p); return { t, x: c === 'l' ? p[0] - b.left - t.w - 30 : p[0] - b.left + 30, y: p[1] - b.top - 23, x0: p[0] - b.left }; }).sort((q, r) => r.y - q.y);
      list.forEach((q, i) => { q.y = Math.min(q.y, i ? list[i - 1].y - q.t.h - 10 : floor - q.t.h); });
      for (let i = list.length - 1, roof = 60; i >= 0; i -= 1) { const q = list[i]; q.x = Math.min(wide - q.t.w - 10, Math.max(12, q.x)); if (q.x < hw && q.y < hh) roof = Math.max(roof, hh); q.y = Math.max(q.y, roof); roof = q.y + q.t.h + 8; q.t.style.transform = `translate(${q.x.toFixed(1)}px,${q.y.toFixed(1)}px)`; }
    }
    roots.forEach((t, i) => { t.hidden = !tree.feet[i]; if (t.hidden) return; size(t); const p = scene.project(tree.feet[i]); t.style.transform = `translate(${Math.min(wide - t.w - 8, Math.max(8, p[0] - b.left - t.w / 2)).toFixed(1)}px,${Math.min(floor - t.h, p[1] - b.top + 2).toFixed(1)}px)`; });
  };
  roots = ENGS.map((k) => { const t = el('div', 'yg-tag yg-root', el('b', '', ENGINE_NAME[k])); t.onpointerenter = () => { if (scene.tree === tree) scene.focus({ kind: 'root', eng: ENGS.indexOf(k) }); }; t.onpointerleave = () => point(null); return t; });

  // ---------- 指着树上的叶子 ----------
  let leaf = null;
  function off() { if (!leaf) return; leaf = null; tip.hidden = true; layer.style.cursor = ''; own.querySelector('.tk-leaves i.on')?.classList.remove('on'); }
  layer.addEventListener('pointermove', (e) => {
    const q = (e.target === layer || e.target === tags) && here() && !v?.sheet ? scene.pickLeaf(e.clientX, e.clientY) : null, p = q && tree?.jobs.find((j) => j.id === q.id)?.past; if (!p) return off();
    if (leaf !== p) { off(); leaf = p; tip.replaceChildren(el('b', '', window.trackView.brief(p.title)), el('span', '', window.trackView.note(p))); tip.hidden = false; layer.style.cursor = 'pointer'; own.querySelector(`.tk-leaves i[data-id="${CSS.escape(p.id)}"]`)?.classList.add('on'); }
    const b = layer.getBoundingClientRect(), x = e.clientX - b.left, y = e.clientY - b.top; tip.style.transform = `translate(${Math.min(x + 14, b.width - 356 - tip.offsetWidth)}px,${y > b.height - 90 ? y - tip.offsetHeight - 12 : y + 16}px)`;
  }, { passive: true });
  layer.addEventListener('pointerleave', off);
  layer.addEventListener('click', () => { if (leaf) { const { id } = leaf; off(); openJob(id); } });

  // ---------- 进来、出去 ----------
  let railWas = false;
  function route() {
    const on = here();
    if (on !== root.hasAttribute('data-form')) { // 「成员」那一栏和右边这块同一个位置：进来先收起，走的时候还原
      const open = root.hasAttribute('data-rail'); if (on) railWas = open; root.toggleAttribute('data-rail', !on && (railWas || open)); document.querySelector('.yg-rail')?.setAttribute('aria-pressed', root.hasAttribute('data-rail'));
    }
    root.toggleAttribute('data-form', on); layer.classList.toggle('in', on && scene.tree === tree && !!tree);
    if (!on) { give(); panel.hidden = true; if (page === 'formations') { const t = home.tree(); if (t && scene.tree !== t) scene.show(t); scene.view('formations'); } return; }
    if (v?.box) update(v);
  }
  const page0 = showPage; showPage = function (p) { const r = page0(p); route(); return r; };
  roomy.addEventListener('change', () => { route(); if (page === 'formations') views.formations.update(); });
  addEventListener('resize', () => requestAnimationFrame(aim)); new ResizeObserver(() => aim()).observe(dock);
  dock.addEventListener('wheel', (e) => { if (dock.scrollWidth > dock.clientWidth && Math.abs(e.deltaY) > Math.abs(e.deltaX)) { dock.scrollLeft += e.deltaY; e.preventDefault(); } }, { passive: false });
  dock.addEventListener('keydown', (e) => { // 左右键一路换过去看
    const l = [...dock.querySelectorAll('.fm-card')], i = l.indexOf(document.activeElement), k = { ArrowRight: 1, ArrowLeft: -1 }[e.key]; if (i < 0 || !k) return; e.preventDefault(); const n = l[(i + k + l.length) % l.length], name = n.dataset.fold; n.click(); [...dock.querySelectorAll('.fm-card')].find((q) => q.dataset.fold === name)?.focus();
  });
  window.yggForm = { get on() { return here(); }, update };
  route(); if (here()) views.formations.update();
})();
