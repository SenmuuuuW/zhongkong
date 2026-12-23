'use strict';
// 「阵型」页：先选怎么打，再看每一步是谁站在那儿、打到哪一步。从上到下：选阵型、舞台、能动手的那一条、最近几局、战绩
// （拿旧活考过的，战绩里先放成绩单，在 formation-record.js）。
// 开打、停下、看改动、收下、不要，还有「开打」弹窗都在 formation-open.js（acts），这里只告诉它台上是哪一局。
// 数据来自后台的 /api/formations。哪些阵型能选以它给的名单为准，INFO 只管每一种怎么说：后台加了新的，这里自动变成能选。
// 一局的状态、记号、花费写法从 runs.js 的 window.runsView 拿，不另写一份。任务名、项目名、原因都是别处写来的字，一律当纯文字放。

(() => {
  const { RUN_ST, STEP_ST, stepState, num, words, headEl, markEl, stepNo, stepsOf, whyEl, noteEls, seatOf } = window.runsView;

  // 名字 → [怎么打, 适合什么活]。没开放的那几种写「还没开放」，不写适合什么活
  const INFO = {
    单挑: ['一个 AI 从头做到尾。', '适合：不难的活，先用它。'],
    写审改: ['一个写，一个审，再改一次。', '适合：错不起的活。'],
    循环: ['做完就查，不行再改。', '适合：能自动判对错的活。'],
    蜂群: ['拆开一起做。', '适合：能拆成几块、互不相干的大活。'],
    赛马: ['几家各做一份，留最好的。'],
    攻防: ['一个写，一个专门挑错。'],
    图纸: ['先画清楚，你点头再动手。'],
  };
  const PART = { ...PART_SHORT, fix: '改', again: '再改', lead: '主将' };
  const SEAT = { write: 'writer', review: 'reviewer', fix: 'writer', again: 'writer', lead: 'writer' };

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

  function load(force = false) {
    // 成绩单自己读自己的：没读到不影响上面几块
    window.formationRecord?.load(changeKey(), force, render);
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
          formations: d.formations.filter((f) => f?.name).map((f) => ({ name: f.name, steps: f.steps || [] })),
          seats: d.seats || {},
          runs: d.runs.filter((r) => r?.id),
          totals: d.totals || {},
        };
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
  function retry() {
    partsFailures.delete(KEY);
    c.error = '';
    load(true);
    render();
  }

  // ---------- 台上放哪一局 ----------
  // chosen 是点过的阵型，picked 是点过的那一局。进这一页时都是空的：有局在跑就直接看到它，不用点。
  // watched 是刚才台上正在跑的那一局：走完了先留在台上，让人看到结果
  // waiting 是刚开好、还没读回来的那一局的编号；guest 是从任务面板带过来看的那一局，太早的不在最近几局里
  let chosen = null;
  let picked = null;
  let watched = null;
  let waiting = null;
  let guest = null;

  function onStage() {
    const { runs, formations } = c.data;
    const mine = (r) => !chosen || r.formation === chosen;
    const own = runs.find((r) => r.id === picked) || (guest?.id === picked ? guest : null);
    const wait = !own && !!waiting && waiting === picked;
    const run = own || (wait ? null
      : runs.find((r) => r.status === 'running' && mine(r))
        || runs.find((r) => r.id === watched && mine(r))
        || null);
    // 刚进这一页、还在重读时，手上的是上次的，不算「刚才正在跑」
    if (run?.status === 'running' && !c.reading) watched = run.id;
    return { run, wait, name: run ? words(run.formation) : chosen || formations[0]?.name || '' };
  }
  function chooseFormation(name) {
    chosen = name;
    picked = watched = null;
    render();
  }
  // 台上定在这一局，别的局开跑也不换
  function pin(r) {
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

  // 每一步站着谁。没有局时就是现在派活会上场的人
  function castOf(name, run) {
    const { formations, seats } = c.data;
    const parts = formations.find((f) => f.name === name)?.steps || [];
    const steps = run ? stepsOf(run) : parts.map((part, i) => ({ step: i + 1, seat: SEAT[part] }));
    const wrote = steps.find((s) => s.seat === 'writer' && s.engine);
    return steps.map((s, i) => {
      const n = stepNo(s, i);
      const part = parts[n - 1] || (s.seat === 'reviewer' ? 'review' : 'write');
      const now = seats[s.seat] || null;
      const who = run ? seatOf(run, s.seat) : { r: now ? roleById(now.role) : null, name: words(now?.name) };
      // 哪一家：派出去过的是实际在做的那一家。还没派的，改的人就是写的那一位；开局时点了用哪家的照点的；剩下的看现在派活会是哪家
      const told = run?.seats?.[s.seat]?.engine;
      let by = { engine: who.r?.engine };
      // 蜂群只有 Claude Code 带得了分身：开局一律点名它，不换别家、不排队，和这个职位平时用哪家没关系
      const lead = !run && part === 'lead';
      if (lead) by = { engine: 'claude' };
      else if (s.engine) by = s;
      else if (['fix', 'again'].includes(part) && wrote) by = wrote;
      else if (told) by = { engine: told };
      else if (now && (!run || now.role === who.r?.id)) by = { engine: now.engine, cover: !!who.r && who.r.engine !== now.engine };
      const r = roleOnEngine(who.r || { id: '' }, by.engine);
      // 派出去了、还在排队的，不说「正在做」
      const job = run ? jobById(s.last || s.jobId) : null;
      const waits = run ? s.state === 'running' && job?.status === 'queued' : !lead && !!now?.queued;
      const st = !run ? null : waits ? { text: queueText(job), mark: 'queued' } : STEP_ST[stepState(run, s)] || null;
      return {
        n, part: PART[part] || '', name: who.name,
        engine: ENGINE_NAME[by.engine] || '', tone: ENGINE_COLOR[by.engine] || '', model: run || lead ? '' : prettyModel(now?.model),
        cover: by.cover ? `${tempName()}接替` : '',
        url: r.avatarUrl, crop: r.crop?.card, color: r.color,
        waits, now: s.state === 'running', state: STEP_ST[s.state] ? stepState(run, s) : '', st,
      };
    });
  }

  // ---------- 画 ----------
  let box = null;
  function mount() {
    if (box) return;
    const sec = (name, ...kids) => h('section', { class: 'fm-sec', 'aria-label': name }, h('h2', { text: name }), ...kids);
    const cards = h('div', { class: 'fm-sec' });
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
      stage: h('section', { class: 'fm-stage', 'aria-label': '舞台' }),
      acts: h('section', { class: 'fm-acts', 'aria-label': '开打和收下' }),
      recent: sec('最近几局', list),
      score: sec('战绩', score),
    };
    fill($('fmBody'), Object.values(box));
    Object.assign(box, { cards, list, scoreList: score });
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
    for (const k of ['pick', 'stage', 'acts', 'recent', 'score']) box[k].hidden = !d;
    box.tip.hidden = !d || d.enabled;
    if (!d) return;
    const { name, run, wait } = onStage();
    drawCards(name);
    drawStage(name, run);
    acts.draw(box.acts, { run, name, wait, enabled: d.enabled, parts: d.formations.find((f) => f.name === name)?.steps || null });
    drawList(run);
    drawScore();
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

  function drawCards(name) {
    const { formations, runs } = c.data;
    const open = formations.map((f) => ({
      name: f.name,
      text: INFO[f.name] || [f.steps.map((p) => PART[p]).filter(Boolean).join('、')],
      live: runs.some((r) => r.status === 'running' && r.formation === f.name),
    }));
    const later = Object.keys(INFO).filter((n) => !open.some((f) => f.name === n));
    put(box.cards, [open, later, name], () => [
      h('div', { class: 'fm-cards', role: 'group', 'aria-label': '能选的阵型' }, open.map((f) => h(
        'button',
        { class: 'fm-card' + (f.name === name ? ' on' : ''), type: 'button', 'aria-pressed': String(f.name === name), 'data-fold': `pick:${f.name}`, onclick: () => chooseFormation(f.name) },
        h('span', { class: 'fm-card-h' }, h('b', { text: f.name }), f.live ? h('span', { class: 'st-chip st-doing', text: RUN_ST.running.text }) : null),
        f.text.map((t) => h('span', { text: t })),
      ))),
      later.length
        ? h('div', { class: 'fm-cards is-later', role: 'group', 'aria-label': '还没开放的阵型' }, later.map((n) => h(
          'button',
          { class: 'fm-card', type: 'button', disabled: true },
          h('span', { class: 'fm-card-h' }, h('b', { text: n }), h('span', { class: 'tag', text: '还没开放' })),
          h('span', { text: INFO[n][0] }),
        )))
        : null,
    ]);
  }

  function drawStage(name, run) {
    const cast = castOf(name, run);
    // 项目归档、移走了就点不过去，只写任务名
    const known = !!run && S.projects.some((p) => p.name === run.project);
    // 循环、蜂群有自己的画法（formation-stage.js），别的一步一个人排成一行
    const scene = () => window.formationStage?.draw(name, run, cast) || lineEl(cast);
    put(box.stage, [name, run, cast, known], () => (run
      ? [headEl(run), whereEl(run, cast, known), whyEl(run), scene(), ...noteEls(run)]
      : [h('div', { class: 'run-head' }, h('b', { class: 'run-name', text: name })), readyEl(cast), scene()]));
  }
  function stepText(run, cast) {
    if (cast.length < 2 || !RUN_ST[run.status]) return ''; // 只有一步的不用数第几步
    if (window.runsView.unitOf(run) === '轮') return window.runsView.roundText(run);
    if (run.status === 'done') return `共 ${cast.length} 步`;
    const at = cast.find((p) => p.state !== 'done' && p.state !== 'skipped');
    if (run.status === 'running') return at ? `第 ${at.n} 步，共 ${cast.length} 步` : '几步都走完了，正在收尾';
    // 停在最后走过的那一步，还没开始的不算
    const last = cast.filter((p) => !['', 'planned', 'skipped'].includes(p.state)).at(-1) || at;
    return at ? `停在第 ${last.n} 步，共 ${cast.length} 步` : '几步都走完了，停在收尾';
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
  function readyEl(cast) {
    const gone = cast.filter((p) => !p.name).map((p) => `「${p.part}」`).join('');
    return h(
      'div',
      { class: 'fm-where' },
      h('b', { text: gone ? `${gone}现在没有人能上场` : cast.some((p) => p.waits) ? '现在派活要先排队，轮到了由他们上场' : '现在派活，会是他们上场' }),
      gone ? h('button', { class: 'link', type: 'button', 'data-fold': 'stage:team', text: '去团队页补上', onclick: () => showPage('roles') }) : null,
    );
  }
  // 一步一个人，之间用箭头连着；放不下时整个人换到下一行。状态都有字，光环、记号只给眼睛看
  function lineEl(cast) {
    return h('ol', { class: 'fm-line', 'aria-label': '每一步谁上场' }, cast.map((p, i) => {
      const fig = h('div', { class: 'fig' });
      setBg(fig, p.url, p.crop);
      return h(
        'li',
        { class: 'fm-step' + (p.state && !p.waits ? ` is-${p.state}` : ''), 'aria-current': p.now ? 'step' : null },
        h(
          'div',
          { class: 'fm-who' },
          h('div', { class: 'portrait fm-fig', 'aria-hidden': 'true', style: { '--tint': p.color || 'var(--ink3)' } }, fig),
          h('b', { class: 'fm-part', text: p.part }),
          h('span', { class: 'fm-name', text: p.name || '没有人' }),
          p.engine ? h('span', { class: 'fm-engine', title: p.model || null, style: { '--eng': p.tone }, text: p.engine }) : null,
          p.cover ? h('span', { class: 'tag cover', text: p.cover }) : null,
          p.st ? h('span', { class: 'fm-st' }, markEl(p.st.mark), h('span', { text: p.st.text })) : null,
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
    const { runs, enabled } = c.data;
    const rows = runs.map((r) => ({
      id: r.id, name: words(r.formation), project: words(r.project), task: taskText(r), st: RUN_ST[r.status] || null, cost: costText(r),
      started: Number.isFinite(Date.parse(r.started ?? '')) ? r.started : null, on: r.id === run?.id,
    }));
    const none = enabled
      ? '还没有开过局。点上面的「开打」挑一件任务，走完你来收。'
      : '还没有开过局。先打开「派一次活，自己走完」，再来开打。';
    put(box.list, [rows, none], () => (rows.length
      ? rows.map((r, i) => h(
        'button',
        { class: 'fm-row' + (r.on ? ' on' : ''), type: 'button', 'aria-pressed': String(r.on), 'data-fold': `run:${r.id}`, onclick: () => chooseRun(runs[i]) },
        h('b', { text: r.name }),
        h('span', { class: 'fm-row-task', text: r.task }),
        h('span', { text: r.project }),
        r.st ? h('span', { class: `st-chip st-${r.st.st}`, text: r.st.text }) : null,
        h('span', { text: r.cost }),
        r.started ? h('span', { class: 'fm-row-when', 'data-ago': r.started, text: ago(r.started) }) : null,
      ))
      : [h('p', { class: 'fm-empty', text: none })]));
  }

  // 只写真实的数，不下结论。拿旧活考过的成绩单在上面，平时走完的局在下面
  function drawScore() {
    const rows = c.data.formations.map((f) => {
      const done = num(c.data.totals[f.name]?.done);
      const avg = num(c.data.totals[f.name]?.avgFresh);
      return [f.name, !done ? '还没走完过' : avg ? `走完 ${done} 局，平均一局用量 ${tokenText(avg)}` : `走完 ${done} 局，用量记录不全，算不出平均`];
    });
    const usual = () => [
      h('ul', { class: 'fm-score' }, rows.map(([name, text]) => h('li', {}, h('b', { text: name }), h('span', { text })))),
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

  const acts = window.formationOpen({ put, render, reload, pin, show });
  $('formationsBtn').addEventListener('click', () => showPage('formations'));
  views.formations = {
    enter() {
      chosen = picked = watched = waiting = guest = null;
      acts.reset();
      partsFailures.delete(KEY);
      load(true);
      render();
    },
    update() {
      if (page !== 'formations') return;
      load();
      render();
    },
    // 从任务面板过来（runs.js 的「去阵型页看」），台上直接是这一局
    show(run) {
      showPage('formations');
      guest = run;
      chooseRun(run);
    },
  };
})();
