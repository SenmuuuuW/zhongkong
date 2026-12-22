'use strict';
// 「阵型」页：先选怎么打，再看每一步是谁站在那儿、打到哪一步。从上到下：选阵型、舞台、最近几局、用在任务上、战绩
// （拿旧活考过的，战绩里先放成绩单，在 formation-record.js）。
// 这里只看，不开局；唯一会存的是「用在任务上」：把选中的阵型写进任务的 formation，和任务面板里的「怎么做」是同一个字段、同一个接口。
// 数据来自后台的 /api/formations。哪些阵型能选以它给的名单为准，INFO 只管每一种怎么说：后台加了新的，这里自动变成能选。
// 一局的状态、记号、花费写法从 runs.js 的 window.runsView 拿，不另写一份。任务名、项目名、原因都是别处写来的字，一律当纯文字放。

(() => {
  const { RUN_ST, STEP_ST, num, words, headEl, markEl, stepNo, stepsOf, whyEl, noteEls, seatOf } = window.runsView;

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
    (S.jobs || []).map((j) => [j.id, j.status]),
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
    c.reading = api('/api/formations')
      .then((d) => {
        c.data = {
          enabled: d.enabled === true,
          formations: d.formations.filter((f) => f?.name).map((f) => ({ name: f.name, steps: f.steps || [] })),
          seats: d.seats || {},
          runs: d.runs.filter((r) => r?.id),
          totals: d.totals || {},
        };
        c.error = '';
        partsFailures.delete(KEY);
      })
      .catch((e) => {
        // 页面更新了、后台还没重开过，就还没有这个接口
        c.error = e.status === 404 ? '中控更新过了，重新打开中控就能看到' : e.message || SERVER_ERROR_TEXT;
        partsFailed(KEY);
      })
      .then(() => {
        c.at = Date.now();
        c.reading = null;
        render();
      });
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
  let chosen = null;
  let picked = null;
  let watched = null;

  function onStage() {
    const { runs, formations } = c.data;
    const mine = (r) => !chosen || r.formation === chosen;
    const run = runs.find((r) => r.id === picked)
      || runs.find((r) => r.status === 'running' && mine(r))
      || runs.find((r) => r.id === watched && mine(r))
      || null;
    // 刚进这一页、还在重读时，手上的是上次的，不算「刚才正在跑」
    if (run?.status === 'running' && !c.reading) watched = run.id;
    return { run, name: run ? words(run.formation) : chosen || formations[0]?.name || '' };
  }
  function chooseFormation(name) {
    chosen = name;
    picked = watched = null;
    render();
  }
  function chooseRun(r) {
    chosen = r.formation;
    picked = r.id;
    watched = null;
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
      if (s.engine) by = s;
      else if (['fix', 'again'].includes(part) && wrote) by = wrote;
      else if (told) by = { engine: told };
      else if (now && (!run || now.role === who.r?.id)) by = { engine: now.engine, cover: !!who.r && who.r.engine !== now.engine };
      const r = roleOnEngine(who.r || { id: '' }, by.engine);
      // 派出去了、还在排队的，不说「正在做」
      const job = run ? jobById(s.last || s.jobId) : null;
      const waits = run ? s.state === 'running' && job?.status === 'queued' : !!now?.queued;
      const st = !run ? null : waits ? { text: queueText(job), mark: 'queued' } : STEP_ST[s.state] || null;
      return {
        n, part: PART[part] || '', name: who.name,
        engine: ENGINE_NAME[by.engine] || '', tone: ENGINE_COLOR[by.engine] || '', model: run ? '' : prettyModel(now?.model),
        cover: by.cover ? `${tempName()}接替` : '',
        url: r.avatarUrl, crop: r.crop?.card, color: r.color,
        waits, now: s.state === 'running', state: STEP_ST[s.state] ? s.state : '', st,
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
        h('span', { text: '阵型可以先看，打开以后才能用在任务上。' }),
        h('button', { class: 'btn small', type: 'button', text: '去设置打开', onclick: goSettings })),
      pick: sec('选阵型', cards),
      stage: h('section', { class: 'fm-stage', 'aria-label': '舞台' }),
      recent: sec('最近几局', list),
      use: h('section', { class: 'fm-use', 'aria-label': '用在任务上' }),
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
    for (const k of ['pick', 'stage', 'recent', 'use', 'score']) box[k].hidden = !d;
    box.tip.hidden = !d || d.enabled;
    if (!d) return;
    const { name, run } = onStage();
    drawCards(name);
    drawStage(name, run);
    drawList(run);
    drawUse(name);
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
    if (!cast.length || !RUN_ST[run.status]) return '';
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
    return h(
      'div',
      { class: 'fm-where' },
      h('b', { text: stepText(run, cast) }),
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
      ? `还没有开过局。点下面的「用在任务上」挑一件活，再跟${pmName()}说开工，就会照着走。`
      : '还没有开过局。先打开「派一次活，自己走完」，再把阵型用在任务上。';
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

  function drawUse(name) {
    const { enabled, formations } = c.data;
    const open = formations.some((f) => f.name === name);
    const why = !enabled
      ? '要先在设置里打开「派一次活，自己走完」，才能用在任务上。'
      : open
        ? `挑一件任务，以后派这件活就按「${name}」来。这里不开局，不花额度。`
        : `「${name}」还没开放，不能用在任务上。`;
    put(box.use, [name, enabled && open, why], () => [
      h('button', { class: 'btn primary', type: 'button', 'data-fold': 'use', 'aria-describedby': 'fmUseWhy', disabled: !(enabled && open), text: '用在任务上', onclick: () => openUse(name) }),
      h('span', { id: 'fmUseWhy', text: why }),
    ]);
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

  // ---------- 用在任务上 ----------
  // 能挑的是能选「怎么做」的任务（canPickHow，和任务面板同一个规则），还没开工的排前面
  const ORDER = ['todo', 'blocked', 'doing', 'review'];
  function openUse(name) {
    const dlg = $('formationDlg');
    const none = !S.projects.length;
    let project = currentProject()?.name || '';
    let tasks = null; // null 是还没读到
    let failed = '';
    let task = null;
    let saving = false;
    let turn = 0; // 换了项目、关了弹窗，晚到的结果就不要了
    let btns = [];

    const empty = (text, ...more) => h('p', { class: 'fm-empty' }, text, ...more);
    const list = h('div', { class: 'field' });
    const hint = h('p', { class: 'fm-note' });
    const error = h('p', { class: 'form-error', role: 'alert' });
    const save = h('button', { class: 'btn primary', type: 'button', text: '保存', onclick: submit });
    const select = h(
      'select',
      {
        onchange: (e) => {
          project = e.target.value;
          read();
        },
      },
      project ? null : h('option', { value: '', text: '先选一个项目' }),
      S.projects.map((p) => h('option', { value: p.name, text: p.name, selected: p.name === project })),
    );

    // 点选只换按下的样子，不重画：列表滚到哪、键盘焦点在哪都不动
    function sync() {
      btns.forEach((b, i) => {
        b.classList.toggle('on', tasks[i] === task);
        b.setAttribute('aria-pressed', String(tasks[i] === task));
      });
      // 保存时不变灰，键盘焦点才留得住；多点几下也只存一次
      save.disabled = !task;
      save.textContent = saving ? '保存中…' : '保存';
      hint.textContent = ['doing', 'review'].includes(task?.status) ? '这件已经开工了，这次不变，下次再派才照着走。'
        : task?.status === 'blocked' && task.jobs?.length ? `这件之前做到一半停了。定好以后跟${pmName()}说一声，让它重新开。` : '';
    }
    function draw() {
      btns = (tasks || []).map((t) => h(
        'button',
        {
          type: 'button',
          onclick: () => {
            task = t;
            error.textContent = '';
            sync();
          },
        },
        h('b', { text: t.title }),
        h('span', { text: [TASK_ST[t.status], whoLabel(t.who), t.formation ? `现在是${t.formation}` : ''].filter(Boolean).join(' · ') }),
      ));
      const body = !project ? empty('先在上面选一个项目。')
        : failed ? empty(`没读到任务：${failed} `, h('button', { class: 'link', type: 'button', text: '重试', onclick: read }))
        : !tasks ? empty('读取中…')
        : !tasks.length ? empty(`「${project}」里没有能用的任务：要还没做完、负责人是写代码的职位。先在任务图里加一件，或者换个项目。`)
        : h('div', { class: 'how-pick fm-tasks', role: 'group', 'aria-label': '哪件任务' }, btns);
      fill(list, h('span', { text: '哪件任务' }), body);
      sync();
    }
    async function read() {
      const mine = ++turn;
      tasks = task = null;
      failed = error.textContent = '';
      draw();
      if (!project) return;
      try {
        const d = await api(`/api/projects/${enc(project)}/tasks`);
        if (mine !== turn) return;
        tasks = (d.tasks || []).filter((t) => canPickHow(t.who, t.status)).sort((a, b) => ORDER.indexOf(a.status) - ORDER.indexOf(b.status));
      } catch (e) {
        if (mine !== turn) return;
        failed = e.message;
      }
      draw();
    }
    async function submit() {
      if (!task || saving) return;
      const mine = turn;
      const { id, title } = task;
      saving = true;
      error.textContent = '';
      sync();
      try {
        await api(`/api/projects/${enc(project)}/tasks/${enc(id)}`, { method: 'POST', body: { formation: name } });
        toast(`「${firstLine(title, 24)}」定好了：${name}`);
        if (mine === turn) dlg.close();
        refresh();
      } catch (e) {
        if (mine === turn) error.textContent = e.message;
      }
      saving = false;
      sync();
    }

    fill(dlg, h(
      'div',
      { class: 'dlg' },
      h('h3', { id: 'fmDlgTitle', text: `把「${name}」用在哪件任务上` }),
      none
        ? [h('p', { class: 'dlg-text', text: '还没有项目。先建一个，加上要做的任务，再回来选怎么打。' })]
        : [h('label', { class: 'field' }, h('span', { text: '哪个项目' }), select), list, hint, error],
      h(
        'div',
        { class: 'dlg-actions' },
        h('button', { class: 'btn', type: 'button', 'data-close': true, text: '取消' }),
        none
          ? h('button', {
            class: 'btn primary', type: 'button', text: '新建项目',
            onclick: () => {
              dlg.close();
              openNewProject();
            },
          })
          : save,
      ),
    ));
    dlg.addEventListener('close', () => turn++, { once: true });
    dlg.showModal();
    if (!none) read();
  }

  $('formationsBtn').addEventListener('click', () => showPage('formations'));
  views.formations = {
    enter() {
      chosen = picked = watched = null;
      partsFailures.delete(KEY);
      load(true);
      render();
    },
    update() {
      if (page !== 'formations') return;
      load();
      render();
    },
  };
})();
