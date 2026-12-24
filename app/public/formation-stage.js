'use strict';
// 「阵型」页舞台上的几种画法，画在 formations.js 的舞台里。没有局时画会怎么走，有局时画走到哪了，是同一套。
// 赛马：几条并排的道，终点是裁判；挑中的亮起来、写为什么，别的压暗。
// 逐件：一条竖着的清单，一件一行；现在这件展开，做完的打勾收起。
// 循环：写的人和「验收」连成一个圈，底下一轮一根柱子，一眼看出一轮比一轮好、现在第几轮、留的是哪一轮。
// 带分身：主将在上面，分身在下面排开，用细线连着，各写在做什么。分身是一起写（蜂群）还是分头去看（探路），字不一样。
// 用哪一种只看每一步在做什么（do），不看阵型叫什么；套不上的 draw 返回 null，formations.js 就一步一个人排成一行（lineEl，图纸和「你点头」也在那里）。
// 一轮过了几条、挑中的是哪份、带了几个分身，和任务面板用同一份算法（runs.js 的 window.runsView），这里只管画。
// 道、柱子、圆环、小卡、连线只给眼睛看；每一条道、每一件、每一轮、每个分身另有一句完整的话给读屏（.fs-say）。
// 名字、正在做什么、不算数的原因都是别处写来的字，一律当纯文字放。在 runs.js 之后引入

(() => {
  const {
    STEP_ST, DO, stepState, num, words, markEl, stepNo, stepsOf, copyText,
    roundAt, roundPassed, roundScore, roundMarks, keptRound, clonesOf, clonesText,
  } = window.runsView;

  // ---------- 共用 ----------
  const SVG = 'http://www.w3.org/2000/svg';
  function svgEl(tag, attrs, ...kids) {
    const el = document.createElementNS(SVG, tag);
    for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
    el.append(...kids);
    return el;
  }
  const sayEl = (...parts) => h('span', { class: 'fs-say', text: parts.filter(Boolean).join('，') });

  // 上次台上画的是哪一局、柱子和圆环各画到多满、有哪些分身。
  // 还是这一局、数又变了，才从旧的样子动到新的；第一次画、换了一局都不动
  let shown = null;
  // 从多满动过来，不用动是 null
  function since(old, key, part) {
    const from = old?.parts.get(key) ?? 0;
    shown.parts.set(key, part);
    return old && from !== part ? from : null;
  }

  // 重画时人像搬过来接着用：重新建一张，图要再解码一次，每刷新一次就闪一下。只留上次画的那几张
  let figs = new Map();
  let lastFigs = new Map();
  function figEl(spot, p, cls) {
    const key = JSON.stringify([spot, p.url, p.crop, p.color]);
    let el = lastFigs.get(key);
    if (!el) {
      const fig = h('div', { class: 'fig' });
      setBg(fig, p.url, p.crop);
      el = h('div', { class: `portrait ${cls}`, 'aria-hidden': 'true', style: { '--tint': p.color || 'var(--ink3)' } }, fig);
    }
    figs.set(key, el);
    return el;
  }

  const stEl = (st) => (st ? h('span', { class: 'fm-st' }, markEl(st.mark), h('span', { text: st.text })) : null);
  // 谁、哪一家、是不是接替的
  const nameEls = (p) => [
    h('span', { class: 'fm-name', text: p.name || '没有人' }),
    p.engine ? h('span', { class: 'fm-engine', title: p.model || null, style: { '--eng': p.tone }, text: p.engine }) : null,
    p.cover ? h('span', { class: 'tag cover', text: p.cover }) : null,
  ];
  const noteEl = (p) => (p.note ? h('span', { class: 'fm-seat-note', text: p.note }) : null);
  // 台上的一个人，和排成一行时一个样子；label 是名字上面那一行
  const whoEl = (p, spot, label) => h('div', { class: 'fm-who' }, figEl(spot, p, 'fm-fig'), label, nameEls(p), stEl(p.st), noteEl(p));
  // 在排队的不算正在做，没有光环
  const stateOf = (p) => (p.state && !p.waits ? ` is-${p.state}` : '');
  const partEl = (text) => h('b', { class: 'fm-part', text });

  // ---------- 赛马 ----------
  // 一条道：谁、哪一家、在写还是写完，写完了验收过几条。挑过以后，挑中的写「选中了」和为什么
  const LANE = { running: '正在写', done: '写完了' };
  function laneEl(p, i, over, why) {
    const out = over && !p.picked;
    const st = p.st && !p.waits && LANE[p.state] ? { ...p.st, text: LANE[p.state] } : p.st;
    const score = copyText(p);
    const end = p.picked ? '选中了' : out ? '没选中' : '';
    return h(
      'li',
      { class: `fs-lane${stateOf(p)}${p.picked ? ' is-picked' : out ? ' is-out' : ''}`, 'aria-current': p.now && !p.waits ? 'step' : null },
      sayEl([p.nick, p.name || '没有人', p.engine, p.cover].filter(Boolean).join(' '), st?.text, score, end),
      h(
        'div',
        { class: 'fs-lane-in', 'aria-hidden': 'true' },
        figEl(`lane ${i}`, p, 'fs-mini'),
        h('div', { class: 'fs-runner' }, p.nick ? h('b', { text: p.nick }) : null, nameEls(p)),
        h('i', { class: 'fs-dash' }),
        h('div', { class: 'fs-lane-end' },
          end ? h('span', { class: 'st-chip' + (p.picked ? ' st-done' : ' st-todo'), text: end }) : stEl(st),
          score ? h('b', { class: 'fs-lane-score', text: score }) : null),
      ),
      noteEl(p),
      p.picked && why ? h('p', { class: 'fs-why', text: `选它：${why}` }) : null,
    );
  }
  function raceEl({ run, cast, line }) {
    const lanes = cast.filter((p) => p.do === 'race');
    const judge = cast.find((p) => p.do === 'pick');
    if (!lanes.length) return line(cast);
    const pre = cast.slice(0, cast.indexOf(lanes[0])); // 开跑之前还有几步的，照样排在前面
    const over = lanes.some((p) => p.picked);
    const who = judge?.nick || '裁判';
    return h(
      'div',
      { class: 'fs-race' },
      pre.length ? line(pre) : null,
      h(
        'div',
        { class: 'fs-track' },
        h('ol', { class: 'fs-lanes', 'aria-label': '各写各的' }, lanes.map((p, i) => laneEl(p, i, over, words(run?.picked?.why)))),
        judge ? h('div', { class: `fm-step fs-judge${stateOf(judge)}` }, whoEl(judge, 'judge', partEl(who))) : null,
      ),
      run ? null : h('p', { class: 'fs-hint', text: `各写各的，互相看不见。验收过得多的赢；一样多，由${who}来比` }),
    );
  }

  // ---------- 逐件 ----------
  // 一件里的一步：小像、写还是审、谁、哪一家、怎么样了。没有要修的，「改」就不用做
  const partSt = (p) => (p.do === 'fix' && p.state === 'skipped' ? { text: '不用改', mark: 'skip' } : p.st);
  const partOf = (p) => h(
    'div',
    { class: `fs-part${stateOf(p)}` },
    figEl(`part ${p.do}`, p, 'fs-mini'),
    h('b', { text: p.part }),
    nameEls(p),
    stEl(partSt(p)),
    noteEl(p),
  );
  // 一件一行：没轮到的写「写、审、改」三个空记号；现在这件展开；做完的只剩一个勾
  function itemEl({ i, title, steps, done, bad, open, ghost, live }) {
    const mark = done ? markEl('ok') : bad ? markEl('bad') : h('i', { class: 'fs-item-n', text: i + 1 });
    const state = done ? '做完了' : bad ? '没做成' : live ? '正在做' : open && !ghost ? '停在这件' : '';
    const cls = [done && 'is-done', bad && 'is-failed', open && 'is-open', live && 'is-live', ghost && 'is-ghost'].filter(Boolean).map((x) => ` ${x}`).join('');
    const each = open && steps.map((p) => [p.part, p.name || '没有人', p.engine, partSt(p)?.text, p.note].filter(Boolean).join(' ')).join('、');
    return h(
      'li',
      { class: `fs-item${cls}`, 'aria-current': live ? 'step' : null },
      sayEl(title === `第 ${i + 1} 件` ? title : `第 ${i + 1} 件：${title}`, state || (ghost ? '' : '还没轮到'), each),
      h(
        'div',
        { class: 'fs-item-h', 'aria-hidden': 'true' },
        mark,
        h('b', { title, text: title }),
        open || done ? h('span', { class: 'fs-item-st', text: state }) : h('span', { class: 'fs-item-todo' }, steps.map((p) => h('span', { text: p.part }))),
      ),
      open ? h('div', { class: 'fs-parts', 'aria-hidden': 'true' }, steps.map(partOf)) : null,
    );
  }
  const OVER = ['done', 'skipped'];
  const begun = (p) => !!p.state && !['planned', 'skipped'].includes(p.state);
  function itemsEl({ plan, run, cast, line }) {
    const cut = cast.findIndex((p) => p.do === 'split') + 1;
    const pre = cast.slice(0, cut);
    const rest = cast.slice(cut);
    const titles = Array.isArray(run?.items) ? run.items : [];
    const n = Math.max(titles.length, ...rest.map((p) => p.item));
    // 没拆成几件、接着就往下做了的：一步一个人排成一行
    if (!n && rest.some(begun)) return line(cast);

    // 每一件要走哪几步。还没派出去的那几步，也先站上人
    const each = plan.steps.find((s) => s.do === 'each');
    const parts = plan.steps.filter((s) => s.seats?.length && (each ? s.n >= each.from && s.n <= each.to : ['write', 'review', 'fix'].includes(s.do)));
    const seatOfPart = (s) => rest.find((p) => p.seat === s.seats[0] && p.do === s.do) || rest.find((p) => p.seat === s.seats[0]) || { name: '' };
    const blank = (s, i) => {
      const p = seatOfPart(s);
      return { ...p, do: s.do, part: DO[s.do] || '', state: run ? 'planned' : '', now: false, waits: false, st: run ? STEP_ST.planned : null, note: i ? '' : p.note };
    };
    const rows = Array.from({ length: n || 3 }, (_, i) => {
      const mine = rest.filter((p) => p.item === i + 1);
      const steps = parts.map((s) => mine.filter((p) => p.do === s.do).at(-1) || blank(s, i));
      return { i, title: words(titles[i]) || `第 ${i + 1} 件`, steps, ghost: !n, begun: steps.some(begun), bad: steps.some((p) => p.state === 'failed'), done: !!n && steps.every((p) => OVER.includes(p.state)) };
    });
    // 后面那件都开工了，前面那件就是做完了；整局走完了，每一件都做完了
    const last = Math.max(-1, ...rows.filter((r) => r.begun).map((r) => r.i));
    for (const r of rows) if (n && !r.bad && (r.i < last || run.status === 'done')) r.done = true;
    const at = rows.find((r) => !r.done);
    if (at) {
      at.open = true;
      at.live = !!n && run.status === 'running';
    }

    const list = h('ol', { class: 'fs-items', 'aria-label': '一件一件来' }, rows.map(itemEl));
    const boss = pre.length === 1 ? pre[0] : null;
    const most = num(plan.stops?.items);
    const review = parts.some((s) => s.do === 'review');
    return h(
      'div',
      { class: 'fs-job' + (boss ? ' has-boss' : '') },
      boss ? h('div', { class: `fm-step fs-boss${stateOf(boss)}` }, whoEl(boss, 'boss', partEl(boss.part))) : pre.length ? line(pre) : null,
      list,
      !n && (!run || run.status === 'running') ? h('p', { class: 'fs-hint', text: `拆成几件，一件一件来${most ? `，最多 ${most} 件` : ''}。${review ? '审过了再做下一件' : '做完一件再做下一件'}` }) : null,
    );
  }

  // ---------- 循环 ----------
  // 验收这一关：圈里的字（big 是数，word 是话）、圆环满了多少、底下一行字（分成几段，只在两段之间换行）、什么颜色
  function gateOf(run, at, checking, closing) {
    if (!run) return { word: '过了就停', tone: 'is-idle' };
    const steps = stepsOf(run);
    const no = (s) => `第 ${stepNo(s, steps.indexOf(s))} 轮`;
    if (checking) return { word: no(at), busy: true, line: ['正在验收'], st: 'doing' };
    const going = run.status === 'running';
    const over = run.status === 'blocked' || run.status === 'stopped';
    const kept = keptRound(run);
    // 停下叫人时，写清停在第几轮、留的是第几轮
    const stop = over ? { line: [`停在${no(at)}`, kept && `留的是${no(kept)}`], st: 'review' } : {};
    const s = steps.filter((x) => roundScore(run, x)).at(-1); // 最近验完的那一轮
    if (!s) return { word: going ? '还没验' : '没验', tone: over ? 'is-stop' : '', line: going ? ['写完自动验收'] : [], ...stop };
    const score = roundScore(run, s);
    const face = { ...(score.total ? { big: `${score.passed} / ${score.total}` } : { word: score.text }), part: score.part };
    if (closing) return { ...face, line: [`${steps.length} 轮都没过`, '正在收尾'], st: 'doing' };
    if (roundPassed(s)) return { ...face, tone: 'is-ok', line: [`${no(s)}全过了`], st: 'done', ...stop };
    if (s.barred) return { ...face, tone: 'is-bad', line: [`${no(s)}不算数`], st: 'blocked', why: words(s.barred), ...stop };
    const left = score.total - score.passed;
    const line = !score.total ? ['验收命令没过']
      : left ? [`过了 ${score.passed} 条${score.of === '命令' ? '命令' : ''}`, `还差 ${left} 条`]
      : cmdsLeft(s, score);
    return { ...face, tone: over ? 'is-stop' : '', line, ...stop };
  }
  // 跑起来的测试都过了，验收命令却没全过。跑的比别的轮少，多半是代码写坏了、别的测试没跑起来，不能说「全过」
  const cmdsLeft = (s, score) => [
    score.part < 1 ? `只跑起来 ${score.total} 条` : `${score.total} 条测试全过`,
    `还有 ${num(s.checks.total) - num(s.checks.passed)} 条命令没过`,
  ];

  // 一圈进度，从正上方开始顺时针。正在验收时只画一段，转着走
  function ringEl({ busy, part = 0 }, from) {
    const circle = (cls, more) => svgEl('circle', { class: cls, cx: 50, cy: 50, r: 43, ...more });
    const ring = svgEl('svg', { class: 'fs-dial' + (busy ? ' is-busy' : ''), viewBox: '0 0 100 100', 'aria-hidden': 'true' }, circle('fs-rail'));
    const full = busy ? 0.25 : part;
    if (!full) return ring; // 一条都没过就不画：线是圆头的，长度是 0 也会留个点
    const arc = circle('fs-arc' + (from == null ? '' : ' is-new'), { pathLength: 100, transform: 'rotate(-90 50 50)' });
    arc.style.setProperty('--arc', full * 100);
    if (from != null) arc.style.setProperty('--from', from * 100);
    ring.append(arc);
    return ring;
  }

  function gateEl(gate, from) {
    const text = gate.big || gate.word;
    const line = (gate.line || []).filter(Boolean);
    return h(
      'div',
      { class: 'fm-who' },
      h(
        'div',
        { class: `portrait fm-fig fs-gate ${gate.tone || ''}`.trim(), title: gate.why || null },
        ringEl(gate, from),
        // 过了几条，底下那一轮的话里会说，读屏不用念两次
        h('b', { class: 'fs-num' + (gate.big ? '' : ' is-word'), 'aria-hidden': gate.big ? 'true' : null, style: { '--len': text.length }, text }),
      ),
      h('b', { class: 'fm-part', text: '验收' }),
      line.length
        ? h('span', { class: 'fs-line' + (gate.st ? ` st-${gate.st}` : ''), title: gate.why || null }, line.map((t, i) => nowrap(i < line.length - 1 ? `${t}，` : t)))
        : null,
    );
  }

  // 没有数可写时，柱子下面写这一轮怎么了。没走到的不写，虚线空柱已经看得出
  const ROUND_WORD = { running: '正在做', done: '没验', failed: '没做成', stopped: '停下了', skipped: '不用了' };
  // 过了多少，说成一句话
  function scoreSay(s, score) {
    if (!score.total) return score.text;
    const unit = score.of === '命令' ? '条命令' : '条';
    if (score.passed < score.total) return `过了 ${score.total} ${unit}里的 ${score.passed} 条`;
    return s.checks.passed === s.checks.total ? `${score.total} ${unit}全过了` : cmdsLeft(s, score).join('，');
  }
  // 一轮一根柱子：高低是过了多少，底下写第几轮、过了几条
  function roundEl(run, p, s, checking, old) {
    const score = roundScore(run, s);
    const from = score ? since(old, p.n, score.part) : null;
    const queued = s.state === 'running' && p.waits;
    const live = checking || (s.state === 'running' && !queued);
    const word = checking ? '正在验收' : queued ? '排队中' : ROUND_WORD[stepState(run, s)] || '';
    const text = score?.text || word;
    const why = words(s.barred);
    // 哪一轮最好，先看过了几条验收命令，再看测试：登记了好几条的，柱子矮的那轮也可能最好
    const cmds = num(s.checks?.total);
    const ran = cmds > 1 && score?.of === '测试' && score.passed < score.total ? `验收命令过了 ${num(s.checks.passed)} / ${cmds}` : '';
    const cls = [
      'fs-round',
      live && 'is-live',
      (!s.state || s.state === 'planned' || s.state === 'skipped') && 'is-empty',
      s.state === 'skipped' && 'is-skipped',
      stepState(run, s) === 'failed' && 'is-failed',
      s.best && 'is-best',
      score && roundPassed(s) && 'is-ok',
      s.undone && 'is-undone',
      why && 'is-barred',
    ];
    return h(
      'li',
      { class: cls.filter(Boolean).join(' '), 'aria-current': live ? 'step' : null },
      sayEl(
        `第 ${p.n} 轮`,
        score ? scoreSay(s, score) : (!queued && word) || p.st?.text,
        ran,
        s.best && (run.status === 'running' ? '现在最好' : keptRound(run) ? '最好，留的是这一轮' : '最好'),
        s.undone && '撤掉了',
        why && `不算数：${why}`,
      ),
      h(
        'div',
        { class: 'fs-col', 'aria-hidden': 'true', title: [why, ran].filter(Boolean).join('；') || null },
        h('div', { class: 'fs-marks' }, roundMarks(s)),
        h(
          'div',
          { class: 'fs-bar' },
          score ? h('i', { class: 'fs-fill' + (from == null ? '' : ' is-new'), style: { '--part': score.part, ...(from == null ? {} : { '--from': from }) } }) : null,
          live ? markEl('') : null,
        ),
        h('span', { class: 'fs-n', text: `第 ${p.n} 轮` }),
        h('b', { class: 'fs-score' + (score ? '' : ' is-word'), style: { '--len': text.length || 1 }, text }),
      ),
    );
  }

  function loopEl({ run, cast, old }) {
    const steps = run ? stepsOf(run) : [];
    const at = run ? roundAt(run) : null;
    const p = cast[Math.max(0, steps.indexOf(at))]; // 台上站的是这一轮的人
    const going = run?.status === 'running';
    const checking = going && at.state === 'done' && !at.checks;
    // 最后一轮也没过，后台还在收尾（换回最好的那一轮，再验一遍）：不会再来一轮了
    const closing = going && !!at.checks && !roundPassed(at) && steps.indexOf(at) === steps.length - 1;
    const gate = gateOf(run, at, checking, closing);
    // 哪条线亮着：正在验收是去的那条；验过、没过、又在改是回来的那条；全过了去的那条变绿
    const way = checking ? ' is-go' : gate.tone === 'is-ok' ? ' is-ok' : going && !closing && steps.some((s) => s.checks) ? ' is-back' : '';
    return h(
      'div',
      { class: 'fs-loop' },
      h(
        'div',
        { class: `fs-road${way}` },
        h(
          'div',
          { class: `fm-step fs-side${stateOf(p)}` },
          whoEl(p, 'writer', partEl(p.part)),
          h('i', { class: 'fs-drop is-in', 'aria-hidden': 'true' }),
        ),
        h('div', { class: 'fs-go', 'aria-hidden': 'true' }, h('span', { text: '交卷' }), h('i', { class: 'fm-arrow' })),
        h(
          'div',
          { class: 'fm-step fs-side' + (checking ? ' is-running' : '') },
          gateEl(gate, since(old, 'ring', gate.busy ? 0 : gate.part || 0)),
          h('i', { class: 'fs-drop', 'aria-hidden': 'true' }),
        ),
        h('div', { class: 'fs-back', 'aria-hidden': 'true' }, h('span', { text: '没过，再改' })),
      ),
      h('ol', { class: 'fs-rounds', 'aria-label': '每一轮', style: { '--n': cast.length } }, cast.map((q, i) => {
        const s = steps[i] || {};
        return roundEl(run, q, s, checking && s === at, old);
      })),
      run ? null : h('p', { class: 'fs-hint', text: `没过就换一个新对话接着改，最多 ${cast.length} 轮，留最好的那一轮` }),
    );
  }

  // ---------- 带分身：蜂群、探路 ----------
  // 蜂群的分身一起写；探路的分身只看不动手，看清了主将自己写
  const WRITE_SAY = {
    st: {}, none: '还没带分身', moved: '中途换了人或断过，后面是一个人接着做', alone: '一个分身都没带，主将自己做完了', broke: '一个分身都没带，中途换了人或断过',
    hint: '能拆开的活，拆成几块同时做，做完主将检查',
  };
  const LOOK_SAY = {
    st: { running: '正在看', done: '看完了' }, none: '还没派分身去看', moved: '中途换了人或断过，后面是一个人接着做', alone: '一个分身都没派，主将自己看、自己写', broke: '一个分身都没派，中途换了人或断过',
    hint: '先派分身分头去看，只看不动手。看清了，主将自己来写',
  };
  const MAX_CLONES = 20; // 最多画几个，再多写「还有几个」
  const ONE_ROW = 6; // 到这么多个还能排成一排，一人一张竖的小卡；再多换成矮一点的横卡，排几行
  // 一行最多放 max 个时排几列：几行尽量一样多，7 个排成 4 + 3，不排成 6 + 1
  const cols = (n, max) => Math.ceil(n / Math.ceil(n / max));

  // 分身在做什么是 Claude Code 自己报的英文（Reading a.js），换成中文；认不出的照原样写
  const DOING = { reading: '在看', writing: '在写', editing: '在改', searching: '在搜', 'searching for': '在搜', finding: '在找', running: '在跑' };
  function doingText(text) {
    const [, verb, what = ''] = /^(reading|writing|editing|searching for|searching|finding|running)(?: (.+))?$/i.exec(text) || [];
    if (!verb) return text;
    return DOING[verb.toLowerCase()] + (/^(?:a )?(?:files?|command)$/i.test(what) ? (/command/i.test(what) ? '命令' : '文件') : what && ` ${what}`);
  }

  function cloneEl(p, c, i, many) {
    const doing = (text) => (text ? h('span', { class: 'fs-doing', title: c.doing || null, text }) : null);
    return h(
      'li',
      { class: 'fs-clone' + (c.state ? ` is-${c.state}` : '') + (c.isNew ? ' is-new' : '') },
      sayEl(c.name, [c.st?.text, c.doing].filter(Boolean).join('：')),
      h(
        'div',
        { class: 'fs-card', 'aria-hidden': 'true' },
        figEl(`clone ${i}`, p, 'fs-mini'),
        h('b', { title: c.name, text: c.name }),
        many ? [c.st ? markEl(c.st.mark) : null, doing(c.doing || c.st?.text)] : [doing(c.doing), stEl(c.st)],
      ),
    );
  }

  // 线跟着小卡的实际位置走：画好以后量一次，舞台变宽变窄再量。只盯着现在台上这一张
  let watch = null;
  function connect(root, from, cards, wires) {
    const foot = (el) => (el.offsetTop || 0) + (el.offsetHeight || 0);
    const middle = (el) => (el.offsetLeft || 0) + (el.offsetWidth || 0) / 2;
    watch = new ResizeObserver(() => cards.forEach((el, i) => {
      const [x0, y0, x, y] = [middle(from), foot(from), middle(el), el.offsetTop || 0];
      // 第一行从主将脚下直接弯过去；后面几行先顺着正中往下走，过了上一行再弯，不从别的小卡中间斜穿
      const turn = Math.max(y0, ...cards.filter((other) => (other.offsetTop || 0) < y).map(foot));
      const half = (turn + y) / 2;
      wires[i].setAttribute('d', `M${x0} ${y0}V${turn}C${x0} ${half} ${x} ${half} ${x} ${y}`);
    }));
    watch.observe(root);
  }

  function swarmEl({ run, cast, old }) {
    const [p] = cast;
    const text = p.do === 'scout' ? LOOK_SAY : WRITE_SAY;
    const s = (run && stepsOf(run)[0]) || {};
    const all = clonesOf(s);
    const clones = all.slice(0, MAX_CLONES).map((c, i) => {
      const name = words(c.name) || `分身 ${i + 1}`;
      shown.names.add(name);
      const state = stepState(run, c);
      const st = STEP_ST[state] ? { ...STEP_ST[state], ...(text.st[state] ? { text: text.st[state] } : {}) } : null;
      return { name, doing: doingText(words(c.doing)), st, state: st ? state : '', isNew: !!old && !old.names.has(name) };
    });
    const more = all.length - clones.length + num(s.clonesMore);
    const many = clones.length > ONE_ROW;

    // 一个分身都没有的：可能还没开，可能主将觉得不用拆，也可能中途换了人、断过（接着做的那张单不能开分身）
    const told = clonesText(s);
    const broke = !!s.last && !!s.jobId && s.last !== s.jobId;
    let hub = null;
    if (told) hub = [told];
    else if (p.now && !p.waits && run.status === 'running') hub = broke ? [text.moved] : [markEl(''), text.none];
    else if (p.state === 'done') hub = [broke ? text.broke : text.alone];

    // 没有局时放三张虚线小卡占着位置，只给眼睛看，底下那句话说得清
    const ghosts = run ? [] : [0, 1, 2].map((i) => h('li', { class: 'fs-clone is-ghost' }, h('div', { class: 'fs-card' }, figEl(`clone ${i}`, p, 'fs-mini'))));
    const cards = run ? clones.map((c, i) => cloneEl(p, c, i, many)) : ghosts;
    const wires = cards.map((_, i) => svgEl('path', { class: `fs-wire is-${run ? clones[i].state : 'ghost'}` }));
    const lit = wires.filter((_, i) => clones[i]?.state === 'running'); // 正在做的压在别的线上面

    const lead = h('div', { class: `fm-step fs-lead${stateOf(p)}` }, whoEl(p, 'lead', h('span', { class: 'tag main', text: p.part })));
    const pill = hub ? h('div', { class: 'fs-hub' }, hub) : null;
    const n = cards.length;
    const root = h(
      'div',
      { class: 'fs-swarm' },
      n ? svgEl('svg', { class: 'fs-wires', 'aria-hidden': 'true' }, ...wires.filter((w) => !lit.includes(w)), ...lit) : null,
      lead,
      pill,
      n
        ? h(
          'ul',
          { class: 'fs-clones' + (many ? ' is-many' : ''), 'aria-label': '分身', 'aria-hidden': run ? null : 'true', style: { '--wide': cols(n, many ? 4 : 6), '--mid': cols(n, 3), '--slim': run ? cols(n, 2) : n } },
          cards,
          more ? h('li', { class: 'fs-more', text: `还有 ${more} 个` }) : null,
        )
        : null,
      run ? null : h('p', { class: 'fs-hint', text: text.hint }),
    );
    if (n) connect(root, pill || lead, cards, wires);
    return root;
  }

  // ---------- 给 formations.js 用 ----------
  function sceneOf(steps) {
    const dos = steps.map((s) => s.do);
    if (dos.includes('race')) return raceEl;
    if (dos.includes('split')) return itemsEl;
    // 圈里只站得下一个写的人，还有别人的就排成一行
    if (dos.some((d) => ['check', 'again'].includes(d)) && dos.every((d) => ['write', 'check', 'again'].includes(d))) return loopEl;
    if (dos.length === 1 && ['lead', 'scout'].includes(dos[0])) return swarmEl;
    return null;
  }
  window.formationStage = {
    // plan 是走的那份阵型：{ steps, stops }；run 是台上那一局，没有局是 null；cast 是每一步站着谁（formations.js 的 castOf）；
    // line 把几步排成一行（formations.js 的 lineEl）。没有合适的画法就返回 null
    draw(plan, run, cast, line) {
      watch?.disconnect?.(); // 台上要换了，换成一排人也不用再量
      watch = null;
      const scene = cast.length ? sceneOf(plan.steps) : null;
      if (!scene) return null;
      [lastFigs, figs] = [figs, new Map()];
      const old = run && shown?.id === run.id ? shown : null;
      shown = { id: run?.id, parts: new Map(), names: new Set() };
      return scene({ plan, run, cast, old, line });
    },
  };
})();
