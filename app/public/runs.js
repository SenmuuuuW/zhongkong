'use strict';
// 看一局怎么跑：一件任务是用阵型跑的（单挑、写审改、循环），点开任务就在面板最上面看到走到第几步、哪个职位在做、花了多少，
// 走完了看验收单。这里只看；开打、停下、收下、不要在「阵型」页，点最下面的「去阵型页看」过去。
// 数据来自后台的 /api/runs；没有这个接口、这件任务没有局时，这一块藏着、不占地方。
// 和「分工」同一套做法（monitor.js 的 partsBox）：自己读、自己刷新，只重画自己这一块，面板别处正在改的字不动；
// 展开着的全文和键盘焦点由 keepFold 放回去。flow.js 用 window.runsView 的 box（放进面板）和 refresh（页面每次刷新时调）。
// formation、reason、note、text 这些都是别处写来的字，一律当纯文字放。
// 状态的说法、记号、花费写法「阵型」页（formations.js、formation-open.js）也用，从 window.runsView 拿，不另写一份

(() => {
  // 认不出的状态不写字，免得把英文露出来
  const RUN_ST = {
    running: { text: '正在跑', st: 'doing' },
    done: { text: '走完了', st: 'done' },
    blocked: { text: '停在半路', st: 'blocked' },
    stopped: { text: '已停止', st: 'todo' },
  };
  // mark 是 style.css 的 .pl-mk 那几种记号，形状各不一样；正在做的用转圈
  const STEP_ST = {
    planned: { text: '还没开始', mark: 'queued' },
    running: { text: '正在做', mark: '' },
    done: { text: '做完了', mark: 'ok' },
    skipped: { text: '跳过', mark: 'skip' },
    failed: { text: '没做成', mark: 'bad' },
  };
  const num = (n) => (Number(n) > 0 ? Number(n) : 0);
  const words = (s) => String(s ?? '').trim();

  // ---------- 读数据 ----------
  // 每件任务的局：键 → { at, key, runs, failed, reading }。跟着页面现有的刷新走，不另起定时器：
  // 有局在跑时隔 5 秒读一次；没有在跑的，任务图或外派有变化才读；没读到（包括旧后台没有这个接口）1 分钟内不再问，留着上次的。
  // 间隔、「有没有变」「刚失败过」都用 monitor.js 给「分工」定的那一套
  const KEEP = 30;
  const cache = new Map();
  const picked = new Map(); // 键 → 用户切过去看的那一局的编号；没切过的一直看最近一局
  const keyOf = (project, id) => `runs\n${project}\n${id}`;

  function load(project, id, force) {
    const k = keyOf(project, id);
    const c = cache.get(k) || { at: 0, key: null, runs: [], failed: false, reading: null };
    // Map 末尾是最近用过的
    cache.delete(k);
    cache.set(k, c);
    if (cache.size > KEEP) cache.delete(cache.keys().next().value);
    if (c.reading || document.hidden || partsCooling(k)) return c;
    const change = partsChangeKey(project);
    if (!force && c.at && !c.failed) {
      const age = Date.now() - c.at;
      const live = c.runs.some((r) => r.status === 'running');
      if (age < PARTS_GAP || (change === c.key && !(live && age >= PARTS_LIVE))) return c;
    }
    c.at = Date.now();
    c.key = change;
    c.reading = api(`/api/runs?project=${enc(project)}&task=${enc(id)}`)
      .then((d) => {
        c.runs = Array.isArray(d?.runs) ? d.runs.filter((r) => r?.id) : [];
        c.failed = false;
        partsFailures.delete(k);
      })
      .catch(() => {
        c.failed = true;
        partsFailed(k);
      })
      .then(() => {
        c.at = Date.now();
        c.reading = null;
      });
    return c;
  }

  // ---------- 画 ----------
  // 开始多久了：在跑的一秒一跳，走完的写用时，停在半路又没记结束时间的写什么时候开始的
  function whenEl(run) {
    if (!Number.isFinite(Date.parse(run.started ?? ''))) return null;
    if (Number.isFinite(Date.parse(run.ended ?? ''))) return h('span', { class: 'run-when', text: `用时 ${dur(run.started, run.ended)}` });
    if (run.status === 'running') return h('span', { class: 'run-when', 'data-since': run.started, text: `已耗时 ${dur(run.started)}` });
    return h('span', { class: 'run-when' }, h('span', { 'data-ago': run.started, text: ago(run.started) }), '开始');
  }
  // 花了多少（新用量，重复读取的不算）占上限多少；还没有数的只写上限
  function costText(run) {
    const used = num(run.cost?.fresh);
    const max = num(run.maxTokens);
    if (!used) return max ? `上限 ${tokenText(max)}` : '';
    if (!max) return `用量 ${tokenText(used)}`;
    const pct = (used / max) * 100;
    return `用量 ${tokenText(used)}，占上限 ${tokenText(max)}${max >= 10000 ? '' : ' '}的${pct < 1 ? '不到 1' : ` ${Math.round(pct)}`}%`;
  }
  function headEl(run) {
    const st = RUN_ST[run.status];
    const cost = costText(run);
    const cached = num(run.cost?.cached);
    return h(
      'div',
      { class: 'run-head' },
      h('b', { class: 'run-name', text: words(run.formation) || '这一局' }),
      st ? h('span', { class: `st-chip st-${st.st}`, text: st.text }) : null,
      whenEl(run),
      cost ? h('span', { class: 'run-cost', text: cost, title: cached ? `另有重复读取 ${tokenText(cached)}` : null }) : null,
    );
  }

  // 状态旁边都有字，记号只给眼睛看
  const markEl = (mark) => (mark ? h('i', { class: `pl-mk is-${mark}`, 'aria-hidden': 'true' }) : h('span', { class: 'spin', 'aria-hidden': 'true' }));
  const stepNo = (s, i) => s.step ?? i + 1;
  const stepsOf = (run) => (Array.isArray(run.steps) ? run.steps : []).filter(Boolean);
  // 停在半路、被停掉的写原因
  const whyText = (run) => (run.status === 'blocked' || run.status === 'stopped' ? words(run.reason) : '');
  function whyEl(run) {
    const why = whyText(run);
    return why ? h('div', { class: 'warn run-why' }, h('b', { text: '原因：' }), why) : null;
  }
  // 格子下面的几行小字：跳过、没做成的原因（格子窄，写在里面会挤成一条），哪些用量还没算进来。
  // 和上面写的「原因」一模一样的不再写一遍
  function noteEls(run) {
    const going = num(run.cost?.running);
    const bare = num(run.cost?.unmetered);
    return [
      ...stepsOf(run).map((s, i) => (words(s.note) && words(s.note) !== whyText(run)
        ? h('div', { class: 'run-note', text: `第 ${stepNo(s, i)} 步${s.state === 'skipped' || s.state === 'failed' ? STEP_ST[s.state].text : ''}：${words(s.note)}` })
        : null)),
      going ? h('div', { class: 'cost-note', text: `还有 ${going} 项在跑，做完再算用量` }) : null,
      bare ? h('div', { class: 'cost-note', text: `有 ${bare} 项外派没有用量记录，没算进来` }) : null,
    ];
  }
  // 这一步是哪个职位：后台给的是职位名（给编号也认）；职位表里还有的带上头像
  function seatOf(run, seat) {
    const role = words(run.seats?.[seat]?.role);
    const r = role ? S.roles.find((x) => x.id === role || x.name === role) || null : null;
    return { r, name: r?.name || role };
  }
  function stepCost(run, n) {
    const by = Array.isArray(run.cost?.byStep) ? run.cost.byStep : [];
    return by.filter((x) => x && String(x.step) === String(n)).reduce((sum, x) => sum + num(x.fresh), 0);
  }
  // 一步一格。派出去过的是按钮，点了看那项外派任务（中途换人、接着做过的看最后那一项）；还没派的只是一格字
  function stepEl(run, s, i, fold) {
    const n = stepNo(s, i);
    const st = STEP_ST[s.state];
    const who = seatOf(run, s.seat);
    const cost = stepCost(run, n);
    const job = s.last || s.jobId;
    const attrs = { class: 'run-step' + (st ? ` is-${s.state}` : ''), 'aria-current': s.state === 'running' ? 'step' : null };
    const kids = [
      h('span', { class: 'run-n' }, who.r ? avatar(who.r) : null, `第 ${n} 步`),
      who.name ? h('b', { class: 'run-who', text: who.name }) : null,
      st ? h('span', { class: 'run-st' }, markEl(st.mark), h('span', { text: st.text })) : null,
      cost ? h('span', { class: 'run-used', text: `用量 ${tokenText(cost)}` }) : null,
    ];
    return h('li', {}, job
      ? h('button', { ...attrs, type: 'button', 'data-fold': `${fold}:step:${n}`, title: `看这项外派任务的详情（编号：${job}）`, onclick: () => openJob(job) }, kids)
      : h('div', attrs, kids));
  }

  // 走完了的验收单：结论单独一行，要看改动的逐条列原因，全文收着。没有 look 时不替后台下结论
  function receiptEl(run, fold) {
    const r = run.status === 'done' ? run.receipt : null;
    if (!r) return null;
    const look = Array.isArray(r.look) ? r.look : null;
    const text = String(r.text ?? '');
    if (!look && !text.trim()) return null;
    const must = !!look?.length;
    const why = (look || []).map(words).filter(Boolean);
    const key = `${fold}:text`;
    return h(
      'div',
      { class: 'run-receipt' },
      h('div', { class: 'block-title', text: '验收单' }),
      look ? h('div', { class: 'run-verdict' }, markEl(must ? 'warn' : 'ok'), h('b', { text: must ? '必须看改动' : '可以直接采纳' })) : null,
      why.length ? h('ul', { class: 'run-look' }, why.map((x) => h('li', { text: x }))) : null,
      text.trim()
        ? foldRow(key, 'run-text', [h('span', { text: '看全文' })], () => [h('pre', { class: 'ck-out', 'data-fold-out': key, tabindex: '0', 'aria-label': '验收单全文', text })])
        : null,
    );
  }

  // 好几局：新的在左，点了切过去。切回最近一局就继续跟着最新的走
  function pickEl(box, key, runs, at) {
    if (runs.length < 2) return null;
    return h('div', { class: 'seg tiny run-pick', role: 'group', 'aria-label': '看哪一局' }, runs.map((r, i) =>
      h('button', {
        class: i === at ? 'on' : '', type: 'button', 'aria-pressed': String(i === at), 'data-fold': `${key}:pick:${r.id}`,
        text: `第 ${runs.length - i} 局`, title: [words(r.formation), RUN_ST[r.status]?.text].filter(Boolean).join(' · ') || null,
        onclick: () => {
          if (i) picked.set(key, r.id);
          else picked.delete(key);
          sync(box);
        },
      })));
  }

  // 到「阵型」页看这一局。那一页画舞台还要项目、任务名和每一步实际是哪一家，这里的数据里没有，补上
  function toStage(box, run) {
    const steps = stepsOf(run).map((s) => {
      const job = jobById(s.last || s.jobId);
      return { ...s, engine: job?.kind ?? null, cover: isCover(job) };
    });
    views.formations.show({ ...run, steps, project: box.dataset.project, taskTitle: box.dataset.title || null });
  }

  function paint(box, key, runs, at) {
    box.hidden = !runs.length;
    if (!runs.length) return fill(box);
    const run = runs[at];
    const fold = `${key}:${run.id}`;
    const steps = stepsOf(run);
    fill(
      box,
      pickEl(box, key, runs, at),
      headEl(run),
      whyEl(run),
      steps.length ? h('ol', { class: 'run-steps', 'aria-label': '每一步' }, steps.map((s, i) => stepEl(run, s, i, fold))) : null,
      noteEls(run),
      receiptEl(run, fold),
      h('button', { class: 'link run-go', type: 'button', 'data-fold': `${fold}:stage`, text: '去阵型页看', onclick: () => toStage(box, run) }),
    );
  }

  // 手上有数据就马上画好，正在读的读回来再看一眼；内容没变就不重画（用时自己走字，不用重画）
  function sync(box, force = false) {
    const id = box.dataset.runs;
    const project = box.dataset.project;
    if (!project || !partsActive(project, id)) return;
    const c = load(project, id, force);
    if (c.reading && box.zkWait !== c.reading) {
      box.zkWait = c.reading;
      c.reading.then(() => {
        if (box.isConnected) sync(box);
      });
    }
    const key = keyOf(project, id);
    const at = Math.max(0, c.runs.findIndex((r) => r.id === picked.get(key)));
    const sig = JSON.stringify([c.runs, at, S.roles.map((r) => [r.id, r.name, r.faceUrl, r.crop?.face, r.color])]);
    if (box.zkSig === sig) return;
    box.zkSig = sig;
    keepFold(box, () => paint(box, key, c.runs, at));
  }

  window.runsView = {
    box(t, project = T.project) {
      const box = h('section', { class: 'run', hidden: true, 'data-runs': t.id, 'data-project': project || '', 'data-title': t.title || null, 'aria-label': '这一局怎么跑' });
      sync(box);
      return box;
    },
    refresh(root, force = false) {
      if (root.hidden) return;
      for (const box of root.querySelectorAll('[data-runs]')) sync(box, force);
    },
    RUN_ST, STEP_ST, num, words, headEl, costText, markEl, stepNo, stepsOf, whyEl, noteEls, seatOf,
  };
})();
