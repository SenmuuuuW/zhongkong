'use strict';
// 「阵型」页舞台上的两种画法，画在 formations.js 的舞台里。
// 循环：写的人和「验收」连成一个圈，底下一轮一根柱子，一眼看出一轮比一轮好、现在第几轮、留的是哪一轮。
// 蜂群：主将在上面，分身在下面排开，用细线连着，各写在做什么。
// 单挑、写审改没有专门的画法，draw 返回 null，formations.js 照旧一步一个人排成一行（lineEl）。
// 一轮过了几条、算不算过、带了几个分身，和任务面板用同一份算法（runs.js 的 window.runsView），这里只管画。
// 柱子、圆环、小卡、连线只给眼睛看；每一轮、每个分身另有一句完整的话给读屏（.fs-say）。
// 名字、正在做什么、不算数的原因都是别处写来的字，一律当纯文字放。在 runs.js 之后引入

(() => {
  const { STEP_ST, stepState, num, words, markEl, stepNo, stepsOf, roundAt, roundPassed, roundScore, roundMarks, keptRound, clonesOf, clonesText } = window.runsView;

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
  // 台上的一个人，和排成一行时一个样子；label 是名字上面那一行
  const whoEl = (p, spot, label) => h(
    'div',
    { class: 'fm-who' },
    figEl(spot, p, 'fm-fig'),
    label,
    h('span', { class: 'fm-name', text: p.name || '没有人' }),
    p.engine ? h('span', { class: 'fm-engine', title: p.model || null, style: { '--eng': p.tone }, text: p.engine }) : null,
    p.cover ? h('span', { class: 'tag cover', text: p.cover }) : null,
    stEl(p.st),
  );
  // 在排队的不算正在做，没有光环
  const stateOf = (p) => (p.state && !p.waits ? ` is-${p.state}` : '');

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

  function loopEl(run, cast, old) {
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
          whoEl(p, 'writer', h('b', { class: 'fm-part', text: p.part })),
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

  // ---------- 蜂群 ----------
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

  function swarmEl(run, cast, old) {
    const [p] = cast;
    const s = (run && stepsOf(run)[0]) || {};
    const all = clonesOf(s);
    const clones = all.slice(0, MAX_CLONES).map((c, i) => {
      const name = words(c.name) || `分身 ${i + 1}`;
      shown.names.add(name);
      const state = stepState(run, c);
      const st = STEP_ST[state] || null;
      return { name, doing: doingText(words(c.doing)), st, state: st ? state : '', isNew: !!old && !old.names.has(name) };
    });
    const more = all.length - clones.length + num(s.clonesMore);
    const many = clones.length > ONE_ROW;

    // 一个分身都没有的：可能还没开，可能主将觉得不用拆，也可能中途换了人、断过（接着做的那张单不能开分身）
    const told = clonesText(s);
    const broke = !!s.last && !!s.jobId && s.last !== s.jobId;
    let hub = null;
    if (told) hub = [told];
    else if (p.now && !p.waits && run.status === 'running') hub = broke ? ['中途换了人或断过，后面是一个人接着做'] : [markEl(''), '还没带分身'];
    else if (p.state === 'done') hub = [broke ? '一个分身都没带，中途换了人或断过' : '一个分身都没带，主将自己做完了'];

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
      run ? null : h('p', { class: 'fs-hint', text: '能拆开的活，拆成几块同时做，做完主将检查' }),
    );
    if (n) connect(root, pill || lead, cards, wires);
    return root;
  }

  // ---------- 给 formations.js 用 ----------
  const SCENES = { 循环: loopEl, 蜂群: swarmEl };
  window.formationStage = {
    // name 是阵型名；run 是台上那一局，没有局是 null；cast 是每一步站着谁（formations.js 的 castOf）。没有这个阵型的画法就返回 null
    draw(name, run, cast) {
      watch?.disconnect?.(); // 台上要换了，换成一排人也不用再量
      watch = null;
      if (!cast.length || !Object.hasOwn(SCENES, name)) return null;
      [lastFigs, figs] = [figs, new Map()];
      const old = run && shown?.id === run.id ? shown : null;
      shown = { id: run?.id, parts: new Map(), names: new Set() };
      return SCENES[name](run, cast, old);
    },
  };
})();
