'use strict';
// 「阵型」页：先看「难在哪」选怎么打，再看每一步是谁站在那儿、打到哪一步。从上到下：选阵型、说明、舞台、能动手的那一条、最近几局、战绩
// （拿旧活考过的，战绩里先放成绩单，在 formation-record.js）。
// 开打、停下、看改动、收下、不要，还有「开打」弹窗都在 formation-open.js（acts），这里只告诉它台上是哪一局；
// 「加一个阵型」和看原文的弹窗在 formation-add.js；赛马、逐件、循环、带分身的画法在 formation-stage.js。
// 「比一比」在 formation-match.js（match）：台上放的是一场时，舞台和下面那一条让位给它的成绩单。
// 画得出树、窗口够宽时，这些块由 ygg-form.js 摆到树的周围：阵型长在树上，谁上场标在丝旁边，舞台里只留文字（grown）。
// 有哪些阵型、怎么说、谁上场，全看后台的 /api/formations，这里一个名字都不写死：别人写的加进来，一样能选、能画。
// 一局的状态、记号、花费写法从 runs.js 的 window.runsView 拿，不另写一份。阵型里的话、任务名、项目名、原因都是别处写来的字，一律当纯文字放。

(() => {
  const {
    RUN_ST, STEP_ST, runSt, stepSt, stepState, stepEl, clonesOf, num, words, headEl, markEl, stepNo, stepsOf, whyEl, noteEls, seatOf,
    DO, doOf, planOf, isWaiting, askState, askEl, isPicked, unitOf, roundText, keepHard,
  } = window.runsView;

  // ---------- 读数据 ----------
  // 节奏和任务面板里看一局一样（runs.js 的 load）：跟着页面的刷新走，不另起定时器。有局在跑时隔 5 秒读一次；
  // 没有在跑的，开关、职位、外派有变化才读；没读到的 1 分钟内不再问，留着上次的
  const KEY = 'formations';
  const c = { at: 0, key: null, data: null, error: '', reading: null };
  const changeKey = () => JSON.stringify([
    S.formations,
    S.rolesVersion,
    S.enginesOff,
    Object.keys(S.cooldowns || {}),
    Object.entries(S.covers || {}).map(([id, x]) => [id, x?.engine]),
    Object.entries(S.pauses || {}).map(([e, x]) => [e, x?.window, !!x?.paused]),
    (S.jobs || []).map((j) => [j.id, j.status, j.outcome]),
  ]);

  // 一个阵型补齐成一个样子，后面只认这一种。老后台的步骤只是一串动作（write、again……），也换成一步一条
  function shapeOf(f) {
    let steps = (Array.isArray(f.steps) ? f.steps : []).filter(Boolean);
    let stops = f.stops || {};
    if (steps.some((s) => typeof s === 'string')) {
      const again = steps.filter((s) => s === 'again').length;
      steps = steps.filter((s) => s !== 'again').map((s, i) => ({ n: i + 1, do: s, seats: [s === 'review' ? 'reviewer' : 'writer'] }));
      if (again) steps.push({ n: steps.length + 1, do: 'check', seats: [], to: 1 });
      stops = { rounds: again + 1 };
    }
    return { ...f, steps, stops, seats: (Array.isArray(f.seats) ? f.seats : []).filter(Boolean) };
  }

  function load(force = false) {
    // 成绩单自己读自己的：没读到不影响上面几块
    window.formationRecord?.load(changeKey(), force, render);
    match?.load(changeKey(), force);
    if (c.reading || document.hidden || partsCooling(KEY)) return;
    const key = changeKey();
    if (!force && c.at && !c.error) {
      const age = Date.now() - c.at;
      const live = c.data?.runs.some((r) => r.status === 'running');
      if (age < PARTS_GAP || (key === c.key && !(live && age >= PARTS_LIVE))) return;
    }
    c.at = Date.now();
    c.key = key;
    const due = waiting;
    c.reading = api('/api/formations')
      .then((d) => {
        c.data = {
          enabled: d.enabled === true,
          formations: d.formations.filter((f) => f?.name).map(shapeOf),
          broken: (Array.isArray(d.broken) ? d.broken : []).filter(Boolean),
          seats: d.seats || {},
          runs: d.runs.filter((r) => r?.id),
          totals: d.totals || {},
          tracks: (Array.isArray(d.tracks) ? d.tracks : []).filter((t) => t?.project && t.total > 0 && Array.isArray(t.sizes) && Array.isArray(t.past)),
        };
        keepHard(d.formations);
        if (waiting === due) waiting = null; // 开好以后才去读的，有没有它都不用再等
        c.error = '';
        partsFailures.delete(KEY);
      })
      .catch((e) => {
        // 页面更新了、后台还没重开过，就还没有这个接口
        c.error = e.status === 404 ? 'Yggdrasil 更新过了，重新打开就能看到' : e.message || SERVER_ERROR_TEXT;
        partsFailed(KEY);
      })
      .then(() => {
        c.at = Date.now();
        c.reading = null;
        if (!c.key) reload();
        render();
      });
  }
  // 刚动过手（开了、停了、收下了），马上再读一次。正在读的那份可能是动手之前的：把 key 清掉，读完接着再读
  function reload() {
    partsFailures.delete(KEY);
    c.key = null;
    load(true);
  }
  // 从别的页面开弹窗：还没读过这一页的数据，先读一次。返回没读到的原因，读到了是空的
  async function ready() {
    if (!c.data) {
      partsFailures.delete(KEY);
      load(true);
      await c.reading;
    }
    return c.data ? '' : c.error || SERVER_ERROR_TEXT;
  }
  function retry() {
    partsFailures.delete(KEY);
    c.error = '';
    load(true);
    render();
  }

  // ---------- 台上放哪一局 ----------
  // chosen 是点过的阵型，picked 是点过的那一局。进这一页时都是空的：有局在等你点头、在跑，就直接看到它，不用点。
  // watched 是刚才台上正在跑的那一局：走完了先留在台上，让人看到结果
  // waiting 是刚开好、还没读回来的那一局的编号；guest 是从任务面板带过来看的那一局，太早的不在最近几局里
  let chosen = null;
  let picked = null;
  let watched = null;
  let waiting = null;
  let guest = null;

  const planNamed = (name) => c.data.formations.find((f) => f.name === name) || null;
  function onStage() {
    const { runs, formations } = c.data;
    const mine = (r) => !chosen || r.formation === chosen;
    const own = runs.find((r) => r.id === picked) || (guest?.id === picked ? guest : null);
    const wait = !own && !!waiting && waiting === picked;
    const run = own || (wait ? null
      : runs.find((r) => isWaiting(r) && mine(r))
        || runs.find((r) => r.status === 'running' && mine(r))
        || runs.find((r) => r.id === watched && mine(r))
        || null);
    // 刚进这一页、还在重读时，手上的是上次的，不算「刚才正在跑」
    if (run?.status === 'running' && !c.reading) watched = run.id;
    const name = run ? words(run.formation) : chosen || formations[0]?.name || '';
    return { run, wait, name, plan: planNamed(name) };
  }
  function chooseFormation(name) {
    chosen = name;
    picked = watched = null;
    match?.leave();
    render();
  }
  // 台上定在这一局，别的局开跑也不换
  function pin(r) {
    match?.leave();
    chosen = r.formation;
    picked = r.id;
    watched = null;
  }
  // 把刚开好的、本来就在跑的那一局放上台：手上还没有它，就先等着读回来
  function show(id, formation) {
    const run = c.data?.runs.find((r) => r.id === id);
    if (!run) waiting = id;
    reload();
    chooseRun(run || { id, formation });
  }
  function chooseRun(r) {
    pin(r);
    render();
    // 点的那一行在舞台下面，台上换了人要看得到
    box.stage.scrollIntoView?.({ block: 'nearest' });
  }

  // ---------- 每一步站着谁 ----------
  // 没有局时，照阵型排出要上台的人：各写一份的一人一格，验收没过再来的把后面几轮也排出来
  const ROUNDS = 4; // 没写最多几轮时的默认
  function walkOf(plan) {
    return plan.steps.flatMap((p) => {
      if (p.do === 'check') {
        const seat = plan.steps.find((q) => q.n === p.to)?.seats?.[0] || 'writer';
        return Array.from({ length: Math.max(0, (num(plan.stops.rounds) || ROUNDS) - 1) }, () => ({ do: 'again', seat }));
      }
      if (p.do === 'each') return [];
      if (p.do === 'ok') return [{ do: 'ok' }];
      return (p.seats || []).map((seat) => ({ do: p.do, seat }));
    }).map((s, i) => ({ step: i + 1, ...s }));
  }
  // 一局走过的步骤。「你点头」不派活，后台没把它单列成一步的，补在图纸后面
  function walkedOf(run, plan) {
    const steps = stepsOf(run);
    const has = (list) => list.some((s) => s.do === 'ok');
    const at = steps.findIndex((s) => s.do === 'plan');
    if (at < 0 || has(steps) || !has(planOf(run).length ? planOf(run) : plan?.steps || [])) return steps;
    const on = steps.slice(at + 1).some((s) => s.state && !['planned', 'skipped'].includes(s.state));
    const state = run.status === 'done' || on ? 'done' : run.status === 'running' || steps[at].state !== 'done' ? 'planned' : 'stopped';
    return [...steps.slice(0, at + 1), { do: 'ok', state }, ...steps.slice(at + 1)];
  }

  // 没有局时就是现在开打会上场的人
  function castOf(plan, run) {
    const steps = run ? walkedOf(run, plan) : plan ? walkOf(plan) : [];
    const noted = new Set(); // 同一个人站好几步的，「没按最好来」只说一次
    return steps.map((s, i) => {
      const act = doOf(s);
      const base = {
        n: stepNo(s, i), do: act, part: DO[act] || '', seat: s.seat || '', item: num(s.item), copy: s.copy || null,
        now: s.state === 'running', state: run && stepSt(run, s) ? stepState(run, s) : '', st: run ? stepSt(run, s) : null,
      };
      if (act === 'ok') return { ...base, now: isWaiting(run), name: '你' };

      const seat = plan?.seats.find((x) => x.key === s.seat);
      const now = (seat ? seat.cast : c.data.seats[s.seat]) || null;
      const who = run ? seatOf(run, s.seat) : { r: now ? roleById(now.role) : null, name: words(now?.name) };
      // 哪一家：派出去过的是实际在做的那一家。还没派的，跟着这个人前面做过的那一步；开局时点了用哪家的照点的；剩下的看现在派活会是哪家
      const before = steps.slice(0, i).filter((x) => x.seat === s.seat && x.engine).at(-1);
      const told = run?.seats?.[s.seat]?.engine;
      let by = { engine: who.r?.engine };
      if (s.engine) by = s;
      else if (before) by = before;
      else if (told) by = { engine: told };
      else if (now && (!run || now.role === who.r?.id)) {
        // 阵型点名要哪一家、要和谁不同家的，换了家是特意的，不算接替
        const meant = !!(seat?.prefer || seat?.differs || seat?.clones);
        by = { engine: now.engine, cover: !meant && !!who.r && who.r.engine !== now.engine };
      }
      const r = roleOnEngine(who.r || { id: '' }, by.engine);
      // 派出去了、还在排队的，不说「正在做」
      const job = run ? jobById(s.last || s.jobId) : null;
      const waits = run ? s.state === 'running' && job?.status === 'queued' : !!now?.queued;
      const note = !run && !noted.has(s.seat) ? words(seat?.note) : '';
      noted.add(s.seat);
      return {
        ...base, nick: words(run?.seatNames?.[s.seat]) || words(seat?.name), name: who.name, note, picked: !!run && isPicked(run, s),
        eng: by.engine || '', engine: ENGINE_NAME[by.engine] || '', tone: ENGINE_COLOR[by.engine] || '', model: run ? '' : prettyModel(now?.model),
        cover: by.cover ? `${tempName()}接替` : '',
        url: r.avatarUrl, crop: r.crop?.card, color: r.color,
        waits, st: run && waits ? { text: queueText(job), mark: 'queued' } : base.st,
      };
    });
  }

  // ---------- 画 ----------
  let box = null;
  function mount() {
    if (box) return;
    const sec = (name, ...kids) => h('section', { class: 'fm-sec', 'aria-label': name }, h('h2', { text: name }), ...kids);
    const cards = h('div', { class: 'fm-sec fm-kinds' });
    // 列表自己能滚：这一层不重画，滚到哪了才留得住
    const list = h('div', { class: 'fm-list', role: 'group', 'aria-label': '看哪一局' });
    const score = h('div', { class: 'fm-sec' });
    box = {
      state: h('div', { class: 'fm-state', role: 'status' }),
      tip: h('div', { class: 'warn fm-tip' },
        h('b', { text: '自动走完还没打开' }),
        h('span', { text: '阵型可以先看，打开以后才能开打。' }),
        h('button', { class: 'btn small', type: 'button', text: '去设置打开', onclick: goSettings })),
      pick: sec('选阵型', cards),
      info: h('section', { class: 'fm-info', 'aria-label': '这个阵型怎么用' }),
      ...(match ? { match: h('section', { class: 'vs', 'aria-label': '比一比的成绩单' }) } : {}),
      stage: h('section', { class: 'fm-stage', 'aria-label': '舞台' }),
      acts: h('section', { class: 'fm-acts', 'aria-label': '开打和收下' }),
      recent: sec('最近几局', list),
      score: sec('战绩', score),
    };
    fill($('fmBody'), Object.values(box));
    Object.assign(box, { cards, list, scoreList: score });
  }

  const grown = () => !!window.yggForm?.on; // 阵型正长在树上：人和先后都在那边，舞台里不再排一遍
  // 小图只给眼睛看，画不出来就不画
  function glyphEl(f) {
    try { return window.yggShape?.glyph(f) || null; } catch { return null; }
  }

  // 和上次画的一样就不动；要重画时，键盘焦点留在原来的按钮上
  function put(el, view, draw) {
    const sig = JSON.stringify(view);
    if (el.zkSig === sig) return;
    el.zkSig = sig;
    keepFold(el, () => fill(el, ...draw()));
  }

  function render() {
    if (page !== 'formations') return;
    mount();
    const d = c.data;
    drawState();
    for (const k of ['pick', 'info', 'stage', 'acts', 'recent', 'score']) box[k].hidden = !d;
    box.tip.hidden = !d || d.enabled;
    const sheet = match?.draw(box.match);
    if (!d) return window.yggForm?.update({ box });
    const { name, run, wait, plan } = onStage();
    drawCards(sheet ? '' : name);
    // 自己走上台的局不带说明，点过阵型卡的才带：图纸在等你点头时，别让说明把它挤下去
    drawInfo(!sheet && (!run || (chosen && !picked)) ? plan : null);
    if (sheet) {
      box.stage.hidden = box.acts.hidden = true;
      acts.reset();
    } else {
      drawStage(name, plan, run);
      acts.draw(box.acts, { run, name, wait, enabled: d.enabled, plan });
    }
    drawList(sheet ? null : run);
    drawScore();
    window.yggForm?.update({ box, name, plan, run, sheet, cast: sheet ? [] : castOf(plan, run), done: num(d.totals[name]?.done), formations: d.formations, totals: d.totals, tracks: d.tracks, versus: match?.tally?.(name) || null, exam: window.formationRecord?.view()?.batch || null });
  }

  // 还没读到、没读到
  function drawState() {
    box.state.hidden = !!c.data && !c.error;
    const text = !c.error ? '读取中…' : c.data ? '没读到最新的，下面是上次的。' : `没读到阵型：${c.error}`;
    put(box.state, [text], () => [
      h('span', { text }),
      c.error ? h('button', { class: 'btn small', type: 'button', 'data-fold': 'retry', text: '重试', onclick: retry }) : null,
    ]);
  }

  // 一类一行小标题，下面是这一类的卡。用户是按「难在哪」来挑的，那几个字最大，名字是上面的小标签
  function drawCards(name) {
    const { formations, runs, broken } = c.data;
    const cards = formations.map((f) => {
      const live = runs.filter((r) => r.status === 'running' && r.formation === f.name);
      return {
        name: f.name, kind: words(f.kind), hard: words(f.hard), plan: { steps: f.steps, stops: f.stops },
        line: words(f.line) || f.steps.map((s) => DO[s.do]).filter(Boolean).join('、'),
        mine: !!f.mine, blocked: words(f.blocked), versus: match?.against(f.name) || '', live: live.length ? runSt(live.find(isWaiting) || live[0]) : null,
      };
    });
    const cardEl = (f) => h(
      'button',
      {
        class: 'fm-card' + (f.name === name ? ' on' : '') + (f.blocked ? ' is-blocked' : ''), type: 'button', 'aria-pressed': String(f.name === name),
        'data-fold': `pick:${f.name}`, onclick: () => chooseFormation(f.name),
      },
      glyphEl(f.plan),
      h('span', { class: 'fm-card-h' },
        h('b', { text: f.name }),
        f.mine ? h('span', { class: 'tag', text: '自己加的' }) : null,
        f.live ? h('span', { class: `st-chip st-${f.live.st}`, text: f.live.text }) : null),
      f.hard ? h('strong', { class: 'fm-hard', text: f.hard }) : null,
      h('span', { class: 'fm-card-line', text: f.line }),
      f.blocked ? h('span', { class: 'fm-blocked', text: f.blocked }) : null,
      f.versus ? h('span', { class: 'vs-tally', text: f.versus }) : null,
    );
    const kinds = [...new Set(cards.map((f) => f.kind))];
    const bad = broken.map((b) => ({
      file: words(b.file),
      errors: (Array.isArray(b.errors) ? b.errors : []).filter(Boolean).map((e) => `${num(e.line) ? `第 ${e.line} 行：` : ''}${words(e.text)}`),
    }));
    put(box.cards, [cards, bad, name], () => [
      ...kinds.map((kind) => h(
        'div',
        { class: 'fm-kind' },
        kind ? h('h3', { text: kind }) : null,
        h('div', { class: 'fm-cards', role: 'group', 'aria-label': kind || '能选的阵型' }, cards.filter((f) => f.kind === kind).map(cardEl)),
      )),
      bad.length
        ? h('ul', { class: 'fm-broken', 'aria-label': '没读懂的阵型文件' }, bad.map((b) => h('li', {}, h('b', { text: b.file }), h('span', { text: `没读懂，先不列。${b.errors.join('；')}` }))))
        : null,
    ]);
  }

  // 选中的这个阵型：什么活用它、什么活别用、比一个 AI 干好在哪。没比过就写没比过，不藏
  const linkEl = (link, text, cls = 'link') => (/^https:\/\//.test(link?.url || '')
    ? h('a', { class: cls, href: link.url, target: '_blank', rel: 'noopener noreferrer', text })
    : null);
  function fromEl(label, link, more) {
    const text = words(link?.text);
    if (!text && !link?.url) return null;
    // 依据是一句话加出处；来自本身就是个名字，直接点它
    return h('span', {}, `${label}：`, more ? text : linkEl(link, text || '看出处') || text, more ? linkEl(link, more, 'link fm-src') : null);
  }
  let dropping = '';
  function drawInfo(plan) {
    const rows = plan ? [['用在', words(plan.use)], ['别用', words(plan.avoid)], ['好在哪', words(plan.gain)]].filter(([, text]) => text) : [];
    box.info.hidden = !rows.length;
    if (!rows.length) return put(box.info, [], () => []);
    const { name, mine, proof, from } = plan;
    const pack = plan.external || null; // 挂着的外面那一套：写版本、带了什么
    const held = pack && [words(pack.version) && `版本 ${words(pack.version)}`, num(pack.skills) && `${pack.skills} 个技能`, num(pack.agents) && `${pack.agents} 个分身`].filter(Boolean).join('，');
    const source = pack ? { text: words(pack.from).replace(/^https:\/\//, ''), url: words(pack.from) } : from;
    put(box.info, [name, rows, proof, source, held, mine, dropping === name], () => [
      h('dl', { class: 'fm-why' }, rows.map(([label, text]) => h('div', {}, h('dt', { text: label }), h('dd', { text })))),
      h('p', { class: 'fm-from' },
        held ? h('span', { text: held }) : null,
        fromEl('依据', proof, '看出处'),
        fromEl('来自', source),
        mine && adder ? h('button', { class: 'link', type: 'button', 'data-fold': 'info:read', text: '看原文', onclick: () => adder.view(name) }) : null,
        mine || pack ? h('button', { class: 'link', type: 'button', 'data-fold': 'info:drop', 'aria-disabled': dropping === name ? 'true' : null, text: dropping === name ? '正在去掉…' : '去掉', onclick: () => drop(name, pack) }) : null),
    ]);
  }
  async function drop(name, pack) {
    if (dropping) return;
    // 自己写的阵型也能挂着外面的一套：点的就是那一套自带的同名阵型，才把整套一起去掉
    const whole = !!pack && words(pack.name).toLowerCase() === name.toLowerCase();
    if (!(await confirmDlg(`去掉「${name}」？`, whole ? '整套技能一起去掉，挂着它的阵型也会开不了，想用得重新装。跑过的局都还在。' : '以后选不了它，想用得重新加。跑过的局都还在。', '去掉', true))) return;
    dropping = name;
    render();
    try {
      if (whole) await api(`/api/packs/${enc(pack.name)}/remove`, { method: 'POST' });
      else await api('/api/formations/remove', { method: 'POST', body: { name } });
      if (chosen === name) chosen = null;
      c.data.formations = c.data.formations.filter((f) => f.name !== name);
      toast(`「${name}」去掉了`);
    } catch (e) {
      toast(e.message, true, 6000);
    }
    dropping = '';
    reload();
    render();
  }

  function drawStage(name, plan, run) {
    const cast = castOf(plan, run);
    // 项目归档、移走了就点不过去，只写任务名
    const known = !!run && S.projects.some((p) => p.name === run.project);
    // 有局的照开打时那份走，没留下的照现在的阵型
    const walk = { steps: run && planOf(run).length ? planOf(run) : plan?.steps || (run ? cast.map((p) => ({ n: p.n, do: p.do, seats: [p.seat] })) : []), stops: plan?.stops || {} };
    // 赛马、逐件、循环、带分身的有自己的画法（formation-stage.js），别的一步一个人排成一行
    const tree = grown();
    const scene = () => (tree ? run && walkEl(run) : window.formationStage?.draw(walk, run, cast, lineEl) || lineEl(cast));
    const ask = run ? askState(run) : null;
    const idle = !run && !plan ? (c.reading ? '读取中…' : '这个阵型找不到了，选一个别的。') : '';
    const ready = !run && !idle ? readyEl(cast, plan) : null;
    box.stage.hidden = tree && !run && !idle && !ready.dataset.stuck; // 人都齐了，树上已经写着谁上场
    put(box.stage, [name, run, cast, known, walk, ask, idle, words(plan?.blocked), tree], () => (run
      ? [
        headEl(run), whereEl(run, cast, known), whyEl(run),
        askEl(run, { root: box.stage, redraw: render, reload, title: run.taskTitle }),
        scene(), ...noteEls(run),
      ]
      : [h('div', { class: 'run-head' }, h('b', { class: 'run-name', text: name })), idle ? h('div', { class: 'fm-where' }, idle) : ready, scene()]));
  }
  // 阵型长在树上时，舞台里一步一行，和任务面板同一份（runs.js）：树上看走到哪，这里看过了几条、花了多少，点一行看那张单。
  // 逐件的，每件前面写它是哪一件；带分身的，下面列每个分身在看什么、写什么
  function walkEl(run) {
    const titles = Array.isArray(run.items) ? run.items : [];
    let item = 0;
    return h('ol', { class: 'run-steps yf-steps', 'aria-label': '每一步走得怎么样' }, stepsOf(run).flatMap((s, i) => {
      const fresh = num(s.item) && num(s.item) !== item;
      item = num(s.item) || item;
      const clones = clonesOf(s);
      return [
        fresh ? h('li', { class: 'yf-item', text: `第 ${item} 件${words(titles[item - 1]) ? `：${words(titles[item - 1])}` : ''}` }) : null,
        stepEl(run, s, i, 'stage'),
        clones.length ? h('li', {}, h('ul', { class: 'yf-clones', 'aria-label': '分身' }, clones.map((k) => h('li', { title: words(k.doing) || null }, STEP_ST[k.state] ? markEl(STEP_ST[k.state].mark) : null, h('span', { text: words(k.name) || '分身' }))))) : null,
      ];
    }).filter(Boolean));
  }
  function stepText(run, cast) {
    if (cast.length < 2 || !RUN_ST[run.status]) return ''; // 只有一步的不用数第几步
    if (unitOf(run) === '轮') return roundText(run);
    const done = run.status === 'done';
    const going = run.status === 'running';
    const at = cast.find((p) => p.state !== 'done' && p.state !== 'skipped');
    // 停在最后走过的那一步，还没开始的不算
    const last = cast.filter((p) => !['', 'planned', 'skipped'].includes(p.state)).at(-1) || at;
    const here = going ? at : last;

    const items = Math.max(Array.isArray(run.items) ? run.items.length : 0, ...cast.map((p) => p.item));
    if (items) {
      if (done) return `共 ${items} 件`;
      if (!at) return going ? '每一件都做完了，正在收尾' : '每一件都做完了，停在收尾';
      return `${going ? '' : '停在'}第 ${here.item || 1} 件，共 ${items} 件`;
    }
    const copies = cast.filter((p) => p.do === 'race').length;
    if (copies && done) return `${copies} 份里挑了一份`;
    if (copies && at && ['race', 'pick'].includes(here.do)) {
      if (here.do === 'race') return going ? `${copies} 份同时在写` : '停在写的时候';
      return going ? '正在挑' : '停在挑的时候';
    }
    const no = (p) => cast.indexOf(p) + 1;
    if (done) return `共 ${cast.length} 步`;
    if (!at) return `几步都走完了，${going ? '正在收尾' : '停在收尾'}`;
    return `${going ? '' : '停在'}第 ${no(here)} 步，共 ${cast.length} 步`;
  }
  function whereEl(run, cast, known) {
    const title = words(run.taskTitle);
    const step = stepText(run, cast);
    return h(
      'div',
      { class: 'fm-where' },
      step ? h('b', { text: step }) : null,
      h('span', { text: `项目：${words(run.project)}` }),
      title
        ? h('span', {}, '任务：', known
          ? h('button', { class: 'link', type: 'button', 'data-fold': 'stage:task', title: '打开任务图看这件任务', text: title, onclick: () => goTo({ project: run.project, view: 'flow', task: run.taskId }) })
          : title)
        : h('span', { text: taskText(run) }),
    );
  }
  const taskText = (r) => words(r.taskTitle) || (r.taskId ? '任务找不到了' : '没挂任务');
  // 没有在跑的：现在派活会是谁。位置上没有人的（职位删掉了、改了干活方式）开不了局，先去补上
  function readyEl(cast, plan) {
    const empty = cast.filter((p, i) => !p.name && cast.findIndex((q) => q.seat === p.seat) === i);
    const gone = empty.map((p) => `「${p.do === 'race' && p.nick ? p.nick : p.part}」`).join('');
    const text = gone ? `${gone}现在没有人能上场`
      : words(plan?.blocked) ? '现在还开不了'
        : cast.some((p) => p.waits) ? '现在派活要先排队，轮到了由他们上场' : '现在派活，会是他们上场';
    return h(
      'div',
      { class: 'fm-where', 'data-stuck': gone || words(plan?.blocked) ? '1' : null },
      h('b', { text }),
      gone ? h('button', { class: 'link', type: 'button', 'data-fold': 'stage:team', text: '去团队页补上', onclick: () => showPage('roles') }) : null,
    );
  }
  // 一步一个人，之间用箭头连着；放不下时整个人换到下一行。状态都有字，光环、记号只给眼睛看。formation-stage.js 也用它排前面几步
  function lineEl(cast) {
    const stEl = (p) => (p.st ? h('span', { class: 'fm-st' }, markEl(p.st.mark), h('span', { text: p.st.text })) : null);
    // 中间那道「你」：图纸看过了、点了头，后面的人才动手
    const youEl = (p) => h(
      'div',
      { class: 'fm-who' },
      h('div', { class: 'portrait fm-fig fm-gate', 'aria-hidden': 'true' }, h('b', { text: '你' })),
      h('b', { class: 'fm-part', text: p.part }),
      stEl(p),
    );
    return h('ol', { class: 'fm-line', 'aria-label': '每一步谁上场' }, cast.map((p, i) => {
      const fig = h('div', { class: 'fig' });
      if (p.do !== 'ok') setBg(fig, p.url, p.crop);
      return h(
        'li',
        { class: 'fm-step' + (p.do === 'ok' ? ' fm-you' : '') + (p.state && !p.waits ? ` is-${p.state}` : ''), 'aria-current': p.now ? 'step' : null },
        p.do === 'ok' ? youEl(p) : h(
          'div',
          { class: 'fm-who' },
          h('div', { class: 'portrait fm-fig', 'aria-hidden': 'true', style: { '--tint': p.color || 'var(--ink3)' } }, fig),
          h('b', { class: 'fm-part', text: p.part }),
          h('span', { class: 'fm-name', text: p.name || '没有人' }),
          p.engine ? h('span', { class: 'fm-engine', title: p.model || null, style: { '--eng': p.tone }, text: p.engine }) : null,
          p.cover ? h('span', { class: 'tag cover', text: p.cover }) : null,
          stEl(p),
          p.note ? h('span', { class: 'fm-seat-note', text: p.note }) : null,
        ),
        i < cast.length - 1 ? h('i', { class: 'fm-arrow', 'aria-hidden': 'true' }) : null,
      );
    }));
  }

  function costText(r) {
    const used = num(r.cost?.fresh);
    if (used) return `用量 ${tokenText(used)}${num(r.cost?.unmetered) ? '（没算全）' : ''}`;
    return r.status === 'running' ? '做完再算用量' : '没有用量记录';
  }
  function drawList(run) {
    const { enabled } = c.data;
    const runs = match?.mix(c.data.runs) || c.data.runs; // 比试里的两局合成一场
    const rows = runs.map((r) => (r.sides ? match.rowOf(r) : {
      id: r.id, name: words(r.formation), project: words(r.project), task: taskText(r), st: runSt(r), cost: costText(r),
      started: Number.isFinite(Date.parse(r.started ?? '')) ? r.started : null, on: r.id === run?.id,
    }));
    const none = enabled
      ? '还没有开过局。点上面的「开打」挑一件任务，走完你来收。'
      : '还没有开过局。先打开「派一次活，自己走完」，再来开打。';
    put(box.list, [rows, none], () => (rows.length
      ? rows.map((r, i) => (r.vs ? match.rowEl(r) : h(
        'button',
        { class: 'fm-row' + (r.on ? ' on' : ''), type: 'button', 'aria-pressed': String(r.on), 'data-fold': `run:${r.id}`, onclick: () => chooseRun(runs[i]) },
        h('b', { text: r.name }),
        h('span', { class: 'fm-row-task', text: r.task }),
        h('span', { text: r.project }),
        r.st ? h('span', { class: `st-chip st-${r.st.st}`, text: r.st.text }) : null,
        h('span', { text: r.cost }),
        r.started ? h('span', { class: 'fm-row-when', 'data-ago': r.started, text: ago(r.started) }) : null,
      )))
      : [h('p', { class: 'fm-empty', text: none })]));
  }

  // 只写真实的数，不下结论。拿旧活考过的成绩单在上面，平时走完的局在下面；一局都没走完的并成一条
  function drawScore() {
    const { formations, totals } = c.data;
    const doneOf = (f) => num(totals[f.name]?.done);
    const most = Math.max(1, ...formations.map((f) => (doneOf(f) ? num(totals[f.name]?.avgFresh) : 0))); // 平均一局花得最多的那种，条子画满
    const rows = formations.filter(doneOf).map((f) => {
      const avg = num(totals[f.name]?.avgFresh);
      return [f.name, avg ? `走完 ${doneOf(f)} 局，平均一局用量 ${tokenText(avg)}` : `走完 ${doneOf(f)} 局，用量记录不全，算不出平均`, avg ? Math.max(4, Math.round((avg / most) * 100)) : 0];
    });
    const rest = formations.filter((f) => !doneOf(f)).map((f) => f.name);
    if (rest.length) rows.push([rest.join('、'), '还没走完过']);
    const usual = () => [
      h('ul', { class: 'fm-score' }, rows.map(([name, text, part]) => h('li', part ? { style: { '--v': `${part}%` } } : {}, h('b', { text: name }), h('span', { text }), part ? h('i', { class: 'fm-bar', 'aria-hidden': 'true' }) : null))),
      h('p', { class: 'fm-note' }, h('b', { text: '还没攒够，现在看不出哪种更好' }), h('span', { text: '只数走完的局；平均只算用量记录齐全的。' })),
    ];
    const record = window.formationRecord;
    put(box.scoreList, [rows, record?.view()], () => (record ? record.draw(usual()) : usual()));
  }

  // ---------- 去设置打开 ----------
  async function goSettings() {
    await window.openSettings?.();
    const sw = $('settingsDlg').querySelector('[data-field="formations.enabled"]');
    sw?.closest('[data-row]')?.scrollIntoView?.({ block: 'center' });
    sw?.focus();
  }

  const acts = window.formationOpen({
    put, render, reload, pin, show,
    ...(window.formationMatch ? {
      versus: (name) => match.open(name, '[data-fold="act:versus"]'), sheetOf: (run) => match.sheetOf(run),
      compare: (run) => match.compare(run), soloSaid: (project) => match.soloSaid(project),
    } : {}),
  });
  const match = window.formationMatch?.({
    put, render, reload, show, ready, data: () => c.data,
    find: (sel) => Object.values(box || {}).map((el) => el?.querySelector?.(sel)).find(Boolean) || null,
    wire: acts.wire, openJob: acts.openJob, jobOf: acts.jobOf, attach: window.formationAdd ? () => adder.open(true) : null,
  });
  // 加好了：重新读，台上直接是它
  const adder = window.formationAdd?.({
    added(name) {
      reload();
      chooseFormation(name);
      box.info.scrollIntoView?.({ block: 'nearest' });
    },
    reload,
    match: match && ((name) => match.open(name)),
  });
  $('fmMatchBtn').hidden = !match;
  $('fmAddBtn').hidden = !adder;
  $('fmAddBtn').addEventListener('click', () => adder?.open());
  $('formationsBtn').addEventListener('click', () => showPage('formations'));
  views.formations = {
    enter() {
      chosen = picked = watched = waiting = guest = null;
      acts.reset();
      match?.enter();
      partsFailures.delete(KEY);
      load(true);
      render();
    },
    update() {
      if (page !== 'formations') return;
      load();
      render();
    },
    // 从待处理过来，只知道是哪一局：没读到就等它读回来
    seek(id) {
      showPage('formations');
      show(id);
    },
    // 做完的活下面那一句「不放心？」，别的页面拿去放；没装上「比一比」、不能比的是 null
    doubt: (work) => match?.doubt(work) ?? null,
    see: (id) => match?.see(id),
    // 从任务面板、项目页的树过来，台上直接是这一局
    show(run) {
      showPage('formations');
      guest = run;
      chooseRun(run);
    },
  };
})();
