'use strict';
// 看一局怎么跑：一件任务是用阵型跑的，点开任务就在面板最上面看到走到第几步、哪个职位在做、花了多少，走完了看验收单。
// 开打、停下、收下、不要在「阵型」页，点最下面的「去阵型页看」过去；只有「图纸画好了，等你点头」在这里也能回话（askEl，两边用同一份）。
// 一步在做什么只认后台给的 do（write、review、race……），不认阵型叫什么：别人写的阵型也一样画。
// 数据来自后台的 /api/runs；没有这个接口、这件任务没有局时，这一块藏着、不占地方。
// 和「分工」同一套做法（monitor.js 的 partsBox）：自己读、自己刷新，只重画自己这一块，面板别处正在改的字不动；
// 展开着的全文和键盘焦点由 keepFold 放回去。flow.js 用 window.runsView 的 box（放进面板）和 refresh（页面每次刷新时调）。
// formation、reason、note、text 这些都是别处写来的字，一律当纯文字放。
// 状态的说法、记号、花费写法，循环一轮过了几条、蜂群带了几个分身，「阵型」页（formations.js、formation-stage.js、formation-open.js）也用，
// 从 window.runsView 拿，不另写一份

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
    stopped: { text: '停下了', mark: 'skip' },
  };
  // 「你点头」这一步不是在做，是在等
  const OK_ST = {
    planned: { text: '还没到你', mark: 'queued' },
    running: { text: '等你点头', mark: 'warn' },
    done: { text: '点过头了', mark: 'ok' },
    skipped: STEP_ST.skipped,
    failed: { text: '没往下走', mark: 'skip' },
    stopped: { text: '没往下走', mark: 'skip' },
  };
  const num = (n) => (Number(n) > 0 ? Number(n) : 0);
  const words = (s) => String(s ?? '').trim();

  // 一步在做什么 → 一个短词。没写 do 的（很老的局）按谁在做来认
  const DO = {
    write: '写', race: '写', lead: '主将', scout: '主将', review: '审', fix: '改', again: '再改',
    plan: '图纸', ok: '你点头', split: '拆单', pick: '挑', check: '验收',
  };
  const doOf = (s) => words(s?.do) || (s?.seat === 'reviewer' ? 'review' : 'write');
  // 开打时那份阵型的步骤；老的局没有
  const planOf = (run) => (Array.isArray(run?.plan) ? run.plan : []).filter(Boolean);

  // 图纸画好了，停下来等用户点头。状态还是 running，页面上要说清是在等他
  const isWaiting = (run) => run?.status === 'running' && !!run.waiting;
  // 整局被停掉（你停的、到了花费上限）时，后台把正在做的那一步、那几个分身也记成 failed：那是停下了，不是没做成
  const stepState = (run, s) => (run?.status === 'stopped' && s.state === 'failed' ? 'stopped' : s.do === 'ok' && isWaiting(run) ? 'running' : s.state);
  const stepSt = (run, s) => (doOf(s) === 'ok' ? OK_ST : STEP_ST)[stepState(run, s)] || null;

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

  // ---------- 每种阵型难在哪 ----------
  // 状态接口里只有名字，难处从 /api/formations 拿。读一次存着用，名单变了、有没见过的才再读；读不到就只显示名字
  const hards = new Map();
  let hardRead = null; // { key, done }
  const hardOf = (name) => hards.get(name) || '';
  function keepHard(list) {
    for (const f of Array.isArray(list) ? list : []) if (f?.name) hards.set(f.name, words(f.hard));
  }
  // 手上不全就去读，读完叫 then 把字补上
  function needHard(then) {
    const names = S.formations || [];
    if (names.every((n) => hards.has(n))) return;
    const key = names.join('\n');
    if (hardRead?.key !== key) hardRead = { key, done: api('/api/formations').then((d) => keepHard(d?.formations), () => {}) };
    hardRead.done.then(then);
  }

  // ---------- 等你点头 ----------
  // 每一局记一份，任务面板和「阵型」页共用：open 补一句的框开着没有，note 写了什么，busy 正在发哪个，error 没发成的原因，
  // told 后台回的话（at 是什么时候回的），top 图纸滚到哪了。写到一半页面重画，字还在
  const asks = new Map();
  const askKey = (run) => `${run.id}:${run.waiting?.step ?? ''}`;
  // 回过话以后，读回来的可能还是之前那份：这么久以内不再问一遍，过了还在等就让他重新点
  const TOLD_MS = 15000;
  function askState(run) {
    if (!isWaiting(run)) return null;
    const { open = false, busy = '', error = '', told = '', at = 0 } = asks.get(askKey(run)) || {};
    return { open, busy, error, told: Date.now() - at < TOLD_MS ? told : '' };
  }
  // 这一局现在怎么样：等点头的不写「正在跑」
  function runSt(run) {
    const ask = askState(run);
    return ask && !ask.told ? { text: '等你点头', st: 'review' } : RUN_ST[run.status] || null;
  }

  // 图纸全文摊开，下面三个动作。host 是放它的那一块：root 是哪个元素，redraw 重画，reload 马上重读，title 是哪件任务
  function askEl(run, host) {
    const st = askState(run);
    if (!st) return null;
    const key = askKey(run);
    const fold = `ask:${run.id}`;
    const keep = (more) => asks.set(key, { ...asks.get(key), ...more });
    const spot = (name) => host.root.querySelector(`[data-fold="${fold}:${name}"]`)?.focus({ preventScroll: true });
    function set(more, focus) {
      keep(more);
      host.redraw();
      if (focus) spot(focus);
    }
    async function send(kind, body) {
      if (askState(run)?.busy) return; // 连点只发一次
      set({ busy: kind, error: '' });
      try {
        const { message } = await api(`/api/runs/${enc(run.id)}/answer`, { method: 'POST', body: { ...body, step: run.waiting.step } }); // 带上是第几步的图纸，后台对得上才算数
        set({ busy: '', open: false, note: '', told: words(message) || (body.go ? '好，接着往下做。' : '好，停在这里。'), at: Date.now() });
      } catch (e) {
        set({ busy: '', error: e.message });
        // 已经不在等了（别的窗口点过）：这一块马上就没了，用提示条说
        if (e.status === 409) toast(e.message, true, 6000);
      }
      host.reload();
    }
    function sendNote() {
      const note = words(asks.get(key)?.note);
      if (note) send('note', { go: true, note });
      else set({ error: '先写一句。不用补的话，点「不补了」。' }, 'text');
    }
    async function quit() {
      const what = words(host.title) ? `任务：${firstLine(host.title, 40)}\n` : '';
      if (await confirmDlg('这一局不做了？', `${what}停在图纸这里，项目不会动。任务还在，随时能再开。`, '不做了', true)) send('no', { go: false });
    }
    const btn = (name, text, go, { cls = '', kind = '', doing = '' } = {}) => {
      const on = !!kind && st.busy === kind;
      return h('button', {
        class: `btn ${cls}`.trim(), type: 'button', 'data-fold': `${fold}:${name}`, text: on ? doing : text,
        disabled: !!st.busy && !on, 'aria-disabled': on ? 'true' : null, // 正在发的不变灰，键盘焦点才留得住
        onclick: () => !st.busy && go(),
      });
    };
    const quitBtn = btn('no', '不做了', quit, { cls: 'danger', kind: 'no', doing: '正在停…' });
    const { note = '', top = 0 } = asks.get(key) || {};
    // 排成标题、清单给人看；没有排版函数时照原样放，换行留着
    const full = String(run.waiting.text ?? '');
    const laid = typeof mdView === 'function';
    const paper = h(laid ? 'div' : 'pre', { class: 'run-ask-text' + (laid ? '' : ' is-plain'), 'data-fold': `${fold}:paper`, tabindex: '0', role: 'document', 'aria-label': '图纸全文', ...(laid ? {} : { text: full }), onscroll: () => keep({ top: paper.scrollTop }) }, laid ? mdView(full) : null);
    if (top) requestAnimationFrame(() => (paper.scrollTop = top));
    const line = () => {
      const el = h('input', {
        type: 'text', maxlength: '2000', placeholder: '比如：按钮放左上角，别的照图纸', 'aria-label': '补一句', 'data-fold': `${fold}:text`,
        oninput: () => keep({ note: el.value }),
        onkeydown: (e) => {
          if (e.key !== 'Enter' || e.isComposing || e.keyCode === 229) return; // 输入法里按的回车是选字
          e.preventDefault();
          sendNote();
        },
      });
      el.value = note;
      el.readOnly = !!st.busy;
      return el;
    };
    let acts;
    if (st.told) acts = [h('p', { class: 'run-ask-told', role: 'status' }, markEl(''), h('span', { text: st.told }))];
    else if (st.open) {
      acts = [
        h('div', { class: 'run-ask-acts' }, line(), btn('go', '就这么做', sendNote, { cls: 'primary', kind: 'note', doing: '正在交…' })),
        h('div', { class: 'run-ask-acts' }, btn('shut', '不补了', () => set({ open: false, error: '' }, 'more')), quitBtn),
      ];
    } else {
      acts = [h('div', { class: 'run-ask-acts' },
        btn('go', '照这个做', () => send('go', { go: true, note: '' }), { cls: 'primary', kind: 'go', doing: '正在交…' }),
        btn('more', '补一句再做', () => set({ open: true, error: '' }, 'text')),
        quitBtn)];
    }
    return h(
      'section',
      { class: 'run-ask', 'aria-label': '等你点头' },
      h('b', { text: st.told ? '图纸' : '图纸画好了，等你点头' }),
      paper,
      acts,
      st.error ? h('p', { class: 'form-error', role: 'alert', text: st.error }) : null,
    );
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
    const st = runSt(run);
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
  // 「验收回头」「每一件都走」是规矩，不是谁做的一步，不列
  const stepsOf = (run) => (Array.isArray(run.steps) ? run.steps : []).filter((s) => s && !['check', 'each'].includes(s.do));

  // ---------- 各写一份、逐件 ----------
  const copyText = (s) => (num(s.copy?.total) ? `验收过了 ${num(s.copy.passed)} / ${num(s.copy.total)}` : '');
  // 挑中的是不是这一份。后台记在那一步上；没记的，看这一局说挑中的是第几步
  const isPicked = (run, s) => doOf(s) === 'race' &&
    (stepsOf(run).some((x) => x.copy?.picked) ? !!s.copy?.picked : !!run.picked && run.picked.step === s.step);
  // 最后留下的是哪张单写的：看改动看它。挑过的是挑中的那份，没挑过的是最后写的那张
  function wroteSteps(run) {
    const all = stepsOf(run).filter((s) => /^writer/.test(s.seat || '') && s.last);
    const won = all.filter((s) => isPicked(run, s));
    return won.length ? won : all;
  }
  const keptJob = (run) => wroteSteps(run).at(-1)?.last || null;
  // 收下挑中的那份时说一声
  function dropText(run) {
    const n = stepsOf(run).filter((s) => doOf(s) === 'race').length;
    return run.picked && n > 1 ? `没选中的那${n > 2 ? `${n - 1} ` : ''}份会一起清掉` : '';
  }
  // 这一步怎么叫：循环叫第几轮，逐件的说是第几件，各写一份的说是谁那份
  function stepName(run, s, i) {
    const nick = words(run.seatNames?.[s.seat]);
    if (num(s.item)) return `第 ${s.item} 件${DO[doOf(s)] ? `「${DO[doOf(s)]}」` : ''}`;
    if (doOf(s) === 'race' && nick) return `${nick}那份`;
    return `第 ${stepNo(s, i)} ${unitOf(run)}`;
  }

  // ---------- 循环的一轮、蜂群的分身 ----------
  // 验收没过再来一遍的，一步就是一轮
  const unitOf = (run) => ([...planOf(run), ...stepsOf(run)].some((s) => ['check', 'again'].includes(s.do)) ? '轮' : '步');
  // 走到哪一轮：正在做、正在验收的那一轮；停下了、走完了就是最后走过的那一轮。一轮都还没走就是第 1 轮
  const roundAt = (run) => stepsOf(run).filter((s) => ['running', 'done', 'failed'].includes(s.state)).at(-1) || stepsOf(run)[0] || null;
  // 过了就停，不一定走满，所以没走完时写「最多 4 轮」
  function roundText(run) {
    const steps = stepsOf(run);
    const at = roundAt(run);
    const n = at ? stepNo(at, steps.indexOf(at)) : 1;
    if (run.status === 'done') return `共 ${n} 轮`;
    return `${run.status === 'running' ? '' : '停在'}第 ${n} 轮，最多 ${steps.length} 轮`;
  }
  // 过没过只认验收命令全过、而且这一轮算数；测试全过、别的命令没过的不算
  const roundPassed = (s) => num(s.checks?.total) > 0 && s.checks.passed === s.checks.total && !s.barred;
  // 这一轮过了多少，没验过是 null。text 给人看；part 是占满格的多少（0 到 1）；of 是数的什么，passed、total 数不出来时是 null。
  // 过了的那一轮一律是满格。没过的看测试，满格是各轮里跑得最多的那一轮：代码写坏、只跑起来 1 条的那轮不会显得很高。
  // 整局都数不出测试的，看过了几条验收命令；命令只有一条、或者只有这一轮数不出来的，就只说过没过
  function roundScore(run, s) {
    const cmds = num(s.checks?.total);
    if (!cmds) return null;
    const ok = num(s.checks.passed);
    const most = Math.max(...stepsOf(run).map((x) => num(x.tests?.total)));
    const total = num(s.tests?.total);
    if (total) {
      const passed = num(s.tests.passed);
      return { of: '测试', passed, total, part: roundPassed(s) ? 1 : passed / most, text: `${passed} / ${total}` };
    }
    if (!most && cmds > 1) return { of: '命令', passed: ok, total: cmds, part: ok / cmds, text: `命令 ${ok} / ${cmds}` };
    return { of: '', passed: null, total: null, part: ok === cmds ? 1 : 0, text: ok === cmds ? '过了' : '没过' };
  }
  // 这一轮的记号。不算数的原因鼠标放上去看
  const roundMarks = (s) => [
    s.best ? ['最好', roundPassed(s) ? 'done' : 'doing'] : null,
    s.barred ? ['不算数', 'blocked', words(s.barred)] : null,
    s.undone ? ['撤掉了', 'todo'] : null,
  ].filter(Boolean).map(([text, st, why]) => h('span', { class: `st-chip st-${st}`, title: why || null, text }));
  const clonesOf = (s) => (Array.isArray(s.clones) ? s.clones : []).filter(Boolean);
  // 主将带了几个分身。没列全的（clonesMore）不知道一共做完几个，就只写带了几个。探路的分身只看不动手，字不一样
  function clonesText(s) {
    const list = clonesOf(s);
    const more = num(s.clonesMore);
    if (!list.length && !more) return '';
    const look = doOf(s) === 'scout';
    return `${look ? '派了' : '带了'} ${list.length + more} 个分身${look ? '去看' : ''}${more ? '' : `，${look ? '看' : '做'}完 ${list.filter((c) => c.state === 'done').length} 个`}`;
  }

  // 副本里留的是哪一轮：就是最好的那一轮。后台没能换回去的（原因一开头写着「先别采纳」）不知道留的是什么，是 null
  const keptRound = (run) => (/^先别采纳/.test(words(run.reason)) ? null : stepsOf(run).find((s) => s.best) || null);

  // 停在半路、被停掉的写原因
  const whyText = (run) => (run.status === 'blocked' || run.status === 'stopped' ? words(run.reason) : '');
  function whyEl(run) {
    const why = whyText(run);
    return why ? h('div', { class: 'warn run-why' }, h('b', { text: '原因：' }), why) : null;
  }
  // 格子下面的几行小字：跳过、没做成、不算数的原因（格子窄，写在里面会挤成一条），哪些用量还没算进来。
  // 和上面写的「原因」一模一样的不再写一遍；循环过了以后后面几轮、逐件里没有要修的那几步，为什么不用做看得出来，也不写
  function noteEls(run) {
    const going = num(run.cost?.running);
    const bare = num(run.cost?.unmetered);
    const plain = (s) => s.state === 'skipped' && (unitOf(run) === '轮' || num(s.item) > 0);
    return [
      ...stepsOf(run).map((s, i) => (words(s.note) && words(s.note) !== whyText(run) && !plain(s)
        ? h('div', { class: 'run-note', text: `${stepName(run, s, i)}${s.state === 'skipped' || s.state === 'failed' ? stepSt(run, s).text : ''}：${words(s.note)}` })
        : null)),
      ...stepsOf(run).map((s, i) => (words(s.barred) && !whyText(run).includes(words(s.barred))
        ? h('div', { class: 'run-note', text: `第 ${stepNo(s, i)} 轮不算数：${words(s.barred)}` })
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
  // 一步一格，循环是一轮一格，多写这一轮过了几条、是不是最好的；蜂群多写带了几个分身。
  // 派出去过的是按钮，点了看那项外派任务（中途换人、接着做过的看最后那一项）；还没派的只是一格字
  function stepEl(run, s, i, fold) {
    const n = stepNo(s, i);
    const unit = unitOf(run);
    const state = stepState(run, s);
    const st = stepSt(run, s);
    const who = doOf(s) === 'ok' ? { r: null, name: '你' } : seatOf(run, s.seat);
    const copy = copyText(s);
    const score = unit === '轮' ? roundScore(run, s) : copy ? { text: copy } : null;
    const marks = unit === '轮' ? roundMarks(s) : isPicked(run, s) ? [h('span', { class: 'st-chip st-done', text: '选中了' })] : [];
    const clones = clonesText(s);
    const cost = stepCost(run, n);
    const job = s.last || s.jobId;
    const attrs = { class: 'run-step' + (st ? ` is-${state}` : ''), 'aria-current': state === 'running' ? 'step' : null };
    const kids = [
      h('span', { class: 'run-n' }, who.r ? avatar(who.r) : null, stepName(run, s, i)),
      who.name ? h('b', { class: 'run-who', text: who.name }) : null,
      st ? h('span', { class: 'run-st' }, markEl(st.mark), h('span', { text: st.text })) : null,
      score || marks.length ? h('span', { class: 'run-score' }, score ? h('b', { text: score.text }) : null, marks) : null,
      clones ? h('span', { class: 'run-clones', text: clones }) : null,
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
        text: `第 ${runs.length - i} 局`, title: [words(r.formation), runSt(r)?.text].filter(Boolean).join(' · ') || null,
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
      askEl(run, { root: box, redraw: () => sync(box), reload: () => sync(box, true), title: box.dataset.title }),
      steps.length ? h('ol', { class: 'run-steps', 'aria-label': `每一${unitOf(run)}` }, steps.map((s, i) => stepEl(run, s, i, fold))) : null,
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
    const sig = JSON.stringify([c.runs, at, c.runs[at] ? askState(c.runs[at]) : null, S.roles.map((r) => [r.id, r.name, r.faceUrl, r.crop?.face, r.color])]);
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
    RUN_ST, STEP_ST, runSt, stepState, stepSt, num, words, headEl, costText, markEl, stepNo, stepsOf, whyEl, noteEls, seatOf,
    DO, doOf, planOf, isWaiting, askState, askEl, copyText, isPicked, wroteSteps, keptJob, dropText, hardOf, keepHard, needHard,
    unitOf, roundAt, roundText, roundPassed, roundScore, roundMarks, keptRound, clonesOf, clonesText, stepEl,
  };
})();
