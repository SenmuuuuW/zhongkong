'use strict';
// 「比一比」：先单挑，做完不放心，再补一份别的阵型来比，出一张成绩单，收下赢的那份。formations.js 里只留调用。
// 1. 成绩单：在比的写两边做到哪了，比完写谁赢了、差在哪；占舞台的位置，看改动、收下、都不要都在上面。
// 2. 开比的弹窗有三种样子（open 挑一种）：手上有做好的单挑，就拿它来比，只补另一份（openFrom）；没有，就先单挑（openFirst）；
//    等不及的，两种一起开（openBoth）。挑任务、改派活单那一大块和「开打」共用（formation-open.js 的 openJob）。
// 3. 存成图片：照成绩单用 canvas 画一张，默认不带任务名和项目名。
// 4. 「最近几局」里同一场的两局合成一行，阵型卡片底下那句战绩。
// 谁赢了、那两句话怎么说，都是后台算好的（/api/matches 的 verdict），这里不自己判。任务名、裁判的话、原因都是别处写来的字，一律当纯文字放。

// host 是 formations.js 给的：put 没变就不重画，render 重画这一页，reload 马上重读，data 阵型页手上的数据，find 在这一页的几块里找一个（有树时它们在右边的面板里），show 把单独一局放上台；
// ready 等这一页的数据读到（从别的页面过来时可能还没读过）；wire、openJob、jobOf 是「开打」弹窗那一套；attach 打开「挂一套外面的」，没有就不放那一片
window.formationMatch = (host) => {
  const { num, words, markEl } = window.runsView;
  const SOLO = '单挑'; // 有它的时候它总在左边（a），别的都跟它比
  // 每一步在干什么。比试里两边写的是同一个人，所以审的那步写「换个人」
  const STEP = {
    write: '写', race: '各写一份', lead: '主将带分身写', scout: '分身先探路', review: '换个人审', fix: '改', again: '再改',
    plan: '出图纸', ok: '你点头', split: '拆单', each: '每件都走一遍', pick: '挑一份', check: '没过再来',
  };
  const plans = () => host.data()?.formations || [];
  const planNamed = (name) => plans().find((f) => f.name === name) || null;
  const once = (n) => Math.round(n * 10) / 10;
  const tail = (name) => name.replace(/(?<=\w)$/, ' '); // 前面是标点的，只在后面留
  const gap = (name) => name.replace(/^(?=\w)|(?<=\w)$/g, ' '); // 英文名字和两边的中文之间留个空
  const alike = (n) => Math.abs(n - 1) <= 0.05; // 几倍四舍五入以后就是 1 倍
  // 两边摆在一起比，十几万的也留一位小数，不然看不出差多少
  const costText = (n) => (n >= 100000 && n < 1000000 ? `${(n / 10000).toFixed(1)} 万` : tokenText(n));

  // ---------- 读数据 ----------
  // 跟着阵型那一页一起读，不另起定时器。有一场在比时隔 5 秒读一次；没有的，那一页有变化才读；没读到的 1 分钟内不再问，留着上次的。
  // 旧后台没有这个接口，就当一场都没比过
  const KEY = 'matches';
  const live = (m) => ['running', 'judging'].includes(m?.status);
  const c = { at: 0, key: null, matches: [], record: [], failed: false, reading: null, again: false };
  const fresh = new Set(); // 这个页面亲眼看着在比、还没看到结果的：比完头一次画，金色展开一下

  function load(key, force) {
    if (force) partsFailures.delete(KEY);
    // 正在读的那份可能是动手之前的，读完再读一次
    if (c.reading) {
      c.again ||= force;
      return;
    }
    if (document.hidden || partsCooling(KEY)) return;
    if (!force && c.at) {
      const age = Date.now() - c.at;
      if (age < PARTS_GAP || (!c.failed && key === c.key && !(c.matches.some(live) && age >= PARTS_LIVE))) return;
    }
    c.at = Date.now();
    c.key = key;
    const due = waiting;
    const list = (x) => (Array.isArray(x) ? x : []).filter(Boolean);
    c.reading = api('/api/matches')
      .then((d) => {
        c.matches = list(d.matches).filter((m) => m.id && list(m.sides).length === 2);
        c.record = list(d.record);
        for (const m of c.matches) if (live(m)) fresh.add(m.id);
        if (waiting === due) waiting = null; // 开好以后才去读的，有没有它都不用再等
        c.failed = false;
      })
      .catch((e) => {
        c.failed = e.status !== 404;
        partsFailed(KEY);
      })
      .then(() => {
        const { again } = c;
        Object.assign(c, { at: Date.now(), reading: null, again: false });
        if (again) load(key, true);
        host.render();
      });
  }

  // ---------- 台上放哪一场 ----------
  let picked = null; // 点过的那一场
  let asked = false; // 这次进来以后点的：别的场在比也不换下它
  let away = false; // 去看单独一局、看阵型了，台上让出来
  let watched = null; // 刚才台上正在比的那一场：比完先留在台上
  let waiting = null; // 刚开好、还没读回来的那一场

  const byId = (id) => c.matches.find((m) => m.id === id) || null;
  // 拿做好的那一份来比（reused），没比成就还给它自己：它照旧单独收，不归那一场管
  const over = (m) => !live(m) && !m.verdict;
  const isBack = (m, s) => m.reused === s.key && over(m);
  const ofRun = (run) => c.matches.find((m) => m.sides.some((s) => s.runId && s.runId === run?.id && !isBack(m, s))) || null;
  function onStage() {
    if (away) return null;
    const mine = byId(picked);
    if (asked && mine) return mine;
    if (asked && waiting && waiting === picked) return { id: waiting, wait: true };
    return c.matches.find(live) || byId(watched) || mine;
  }
  function choose(id) {
    picked = id;
    asked = true;
    away = false;
    watched = null;
    if (!byId(id)) {
      waiting = id;
      host.reload();
    }
    host.render();
    // 点的那一行在下面，台上换了要看得到
    host.find('.vs-say')?.closest('.vs')?.scrollIntoView?.({ block: 'nearest' });
  }
  function leave() {
    away = true;
    picked = watched = waiting = null;
    seen = {};
  }
  function enter() {
    away = asked = false;
    watched = waiting = null;
    seen = {};
    partsFailures.delete(KEY);
  }

  // 弹窗关掉、问完「确定吗」以后，原来的按钮可能重画过：焦点放回新的那个，没有了就放到右上角的「比一比」
  function back(sel) {
    const on = document.activeElement;
    if (on && on !== document.body && on.isConnected) return;
    const el = host.find(sel);
    (el && !el.disabled && !el.closest('[hidden]') ? el : $('fmMatchBtn')).focus({ preventScroll: true });
  }
  const fold = (key) => `[data-fold="${key}"]`;

  // ---------- 动手 ----------
  // 动过手的场各记一份，先信它：正在读的那份可能是动手之前的。
  // busy 正在做哪件，error 没做成的原因（during 是那时这一场的状态，变了就不再提），stopped 停的时候后台说的话，
  // outcome、adopted、said 收了哪份还是都不要、后台说的话，look 后台说还要看哪几处（按边记），near 刚看过哪一边
  const did = new Map();
  let seen = {}; // 看过这一场哪一边的改动（副本的指纹）。换一场、离开这一页、刷新页面，都要重新看
  let asking = false;
  const STOPPING = '正在停，收好尾就停下';

  function note(id, more) {
    did.set(id, { ...did.get(id), ...more });
    host.render();
  }
  async function sure(m, key, ...text) {
    if (asking || did.get(m.id)?.busy) return false;
    asking = true;
    const yes = await confirmDlg(...text);
    asking = false;
    back(fold(key));
    return yes;
  }
  async function act(m, kind, path, body, done) {
    const { id } = m;
    if (did.get(id)?.busy) return;
    picked = id;
    asked = true;
    note(id, { busy: kind, error: '' });
    let told = '';
    let bad = false;
    try {
      const { message } = await api(`/api/matches/${enc(id)}/${path}`, { method: 'POST', body });
      told = words(message);
      note(id, { busy: '', ...done(told) });
    } catch (e) {
      const { look: must, outcome, adopted } = e.data || {};
      told = e.message;
      bad = !outcome;
      if (must && seen.id === id) seen[body.side] = ''; // 后台说还要看，就重新看
      const look = must ? { look: { ...did.get(id).look, [body.side]: must }, near: body.side } : {};
      note(id, { busy: '', ...look, ...(outcome ? { outcome, adopted, said: told } : { error: told, during: m.status }) });
    }
    if (told && (page !== 'formations' || onStage()?.id !== id)) toast(told, bad, 6000); // 已经去看别的了，用提示条说一声
    host.reload();
    refresh();
  }
  const which = (m) => (words(m.taskTitle) ? `任务：${firstLine(m.taskTitle, 40)}` : `项目：${words(m.project)}`);
  async function stop(m) {
    const kept = m.reused ? `「${sideOf(m, m.reused).formation}」那份不动，照样能收。补的这份不会接着做。` : '两边已经写好的会留着，这一场不会接着比。';
    if (!(await sure(m, 'vs:stop', '停下这一场？', `${which(m)}\n${kept}`, '停下'))) return;
    act(m, 'stop', 'stop', undefined, (told) => ({ stopped: told || STOPPING }));
  }
  async function discard(m) {
    const ask = m.sides.some((s) => isBack(m, s))
      ? ['清掉补的那份？', `${which(m)}\n补的改动会丢掉，找不回来。「${sideOf(m, m.reused).formation}」那份不动。`, '清掉']
      : ['两份都不要？', `${which(m)}\n两份改动都会丢掉，找不回来，任务还在。`, '都不要了'];
    if (!(await sure(m, 'vs:discard', ...ask, true))) return;
    act(m, 'discard', 'discard', undefined, (told) => ({ outcome: 'discarded', said: told }));
  }
  // 看过的带上看的是哪份：后来又变过的，后台会让重新看
  const adopt = (m, s) => act(m, `adopt:${s.key}`, 'adopt', { side: s.key, seen: seen[s.key] }, (told) => ({ outcome: 'adopted', adopted: s.key, said: told }));
  async function look(m, s) {
    picked = m.id;
    asked = true;
    const who = words(m.same?.role);
    const shown = showDiff(jobById(s.jobId) || { id: s.jobId, kind: m.same?.engine, mode: 'write', role: { id: who, name: who } });
    $('diffTitle').textContent = `「${s.formation}」这份改动`; // 两边写的是同一个人，写人名分不出是哪份
    $('diffDlg').addEventListener('close', () => back(fold(`vs:side:${s.key}`)), { once: true });
    const tree = await shown;
    if (!tree || seen.id !== m.id) return; // 没读到、没等读完就关了，不算看过
    seen[s.key] = tree;
    note(m.id, { error: '', near: s.key });
  }

  // ---------- 成绩单上写什么 ----------
  // 页面和图片都从这里拿，两边写的一样
  const sideOf = (m, key) => m.sides.find((s) => s.key === key);
  const wonBy = (m) => (m.status === 'done' && m.verdict?.winner) || null;
  const outOf = (m, s) => !live(m) && ['failed', 'stopped'].includes(s.state);
  function headline(m) {
    if (m.status === 'running' && m.reused) return ['正在比', `${tail(sideOf(m, m.reused).formation)}那份是现成的，正在补${gap(m.sides.find((s) => s.key !== m.reused).formation)}这份。`];
    if (m.status === 'running') return ['正在比', '两边各做各的，都做完了在这里看谁赢。'];
    if (m.status === 'judging') return ['两份都写好了', '裁判在看，不告诉他哪份是谁做的。'];
    if (m.verdict) return [words(m.verdict.title) || '比完了', words(m.verdict.detail)];
    return [m.status === 'stopped' ? '这一场停下了' : '这一场没比完', words(m.reason)];
  }
  function sameText(m) {
    const engine = ENGINE_NAME[m.same?.engine];
    return `同一个起点、同一份派活单${engine ? `、都是 ${engine}` : ''}，只有阵型不同`;
  }
  // 名字下面那行小字：这种阵型怎么走。只有一步的写一句话，不然「自查」和「单挑」看着一样
  function wayOf(s) {
    if (s.external) return ['外置 harness', '带着它的一套技能写'];
    const plan = planNamed(s.formation);
    const steps = plan?.steps || [];
    if (steps.length === 1) return [steps[0].do === 'write' && !words(steps[0].say) ? '一个人写' : words(plan.line).replace(/。$/, '')].filter(Boolean);
    return steps.map((x) => STEP[x.do]).filter(Boolean);
  }
  function stateText(m, s) {
    if (s.state === 'waiting') return '图纸等你点头';
    if (s.state === 'running') {
      const say = s.step?.do === 'check' ? '跑验收' : STEP[s.step?.do];
      if (!say) return '正在准备';
      return num(s.step.total) > 1 ? `第 ${s.step.n} 步，共 ${s.step.total} 步：${say}` : say === '写' ? '正在写' : say;
    }
    if (m.reused === s.key) return '先做好的那份';
    if (s.state === 'done') return live(m) ? '做完了' : '';
    return words(s.note) || (s.state === 'stopped' ? '停下了' : '没做成');
  }

  // 一行两格：text 写什么，tone 绿还是红，bar 横杠多长（两边大的那个是 1），small 是小字。两边都没有的，这一行不要
  function rowsOf(m) {
    const { sides } = m;
    const row = (name, has, cell) => (sides.some(has) ? { name, cells: sides.map((s, i) => cell(s, sides[1 - i])) } : null);
    const bar = (s, other, key) => num(s[key]) / Math.max(num(s[key]), num(other[key]));
    const count = (n) => Number.isInteger(n);
    const spent = row('花了多少', (s) => num(s.fresh), (s, o) => (num(s.fresh)
      ? { text: `${costText(s.fresh)}${num(s.unmetered) ? '（没算全）' : ''}`, bar: bar(s, o, 'fresh') }
      : { text: live(m) ? '做完一步再算' : '没有用量记录', small: true }));
    const took = row('用了多久', (s) => num(s.ms) >= 1000, (s, o) => (num(s.ms) >= 1000
      ? { text: dur(new Date(0), new Date(s.ms)), bar: bar(s, o, 'ms') }
      : { text: '没有记录', small: true }));
    if (live(m)) return [spent, took].filter(Boolean);
    return [
      row('验收过了', (s) => num(s.checks?.total), ({ checks: k }) => (num(k?.total)
        ? { text: `${num(k.passed)} / ${k.total}`, tone: num(k.passed) === k.total ? 'ok' : 'bad' }
        : { text: '没跑到', small: true })),
      // 只是个事实，不标颜色、不画条。空的是这一场没有「跑测试」的按钮
      row('自己跑了几次测试', (s) => count(s.tries), ({ tries: n }) => ({ text: !count(n) ? '没有记录' : n ? `${n} 次` : '没跑', small: true })),
      row('会出错的地方', (s) => count(s.mustFix), ({ mustFix: n }, { mustFix: o }) => (count(n)
        ? { text: `${n} 处`, tone: n ? 'bad' : o ? 'ok' : '' }
        : { text: '裁判没看', small: true })),
      spent,
      took,
      row('动了多少', (s) => count(s.files?.count), ({ files: f }) => (
        { text: !count(f?.count) ? '没有记录' : f.count ? `改了 ${f.count} 个文件` : '没改文件', small: true })),
    ].filter(Boolean);
  }

  // 这个项目里这一对比过几场。bits 是一段一段的字：[字, 加不加粗]；图片上不带项目名
  function recordOf(m, project = '') {
    const [a, b] = m.sides.map((s) => s.formation);
    const r = c.record.find((x) => x.project === m.project && x.a === a && x.b === b);
    if (!num(r?.played)) return null;
    const last = (Array.isArray(r.last) ? r.last : []).map((x) => ({ a, b })[x] || '');
    // 没分出高下的不算比过，那唯一的一场不是眼前这场
    if (r.played === 1 && m.status === 'done' && m.verdict && !['none', 'unclear'].includes(m.verdict.kind)) return { last, a, bits: [['第一次比，先当参考。']] };
    const counts = [[r.aBetter, a === SOLO ? `${a}就够` : `${tail(a)}更好`], [r.bBetter, `${tail(b)}更好`], [r.same, '差不多']].filter(([n]) => num(n));
    const cost = !num(r.costTimes) ? [] : alike(r.costTimes) ? [['花的钱差不多。']] : [[`${tail(b)}平均要花 `], [`${once(r.costTimes)} 倍`, true], ['的钱。']];
    return {
      last, a,
      bits: [
        ...(project ? [['在 '], [project, true], [' 里，']] : []), [`${tail(a)}和${gap(b)}比过 `], [String(r.played), true], [' 场'],
        ...(r.played === 1 ? counts.map(([, say]) => [`：${say}`]) : counts.flatMap(([n, say], i) => [[`${i ? '，' : '：'}${say} `], [String(n), true], [' 场']])), ['。'], ...cost,
      ],
    };
  }

  // ---------- 画成绩单 ----------
  const pathEl = (way) => h('span', { class: 'vs-way' }, way.flatMap((x, i) => [i ? h('i', { 'aria-hidden': 'true' }) : null, h('span', { text: x })]));
  function tableEl(m, first) {
    const won = wonBy(m);
    const cls = (s) => `is-${s.key}${won === s.key ? ' is-win' : ''}${outOf(m, s) ? ' is-off' : ''}`;
    // 中间那列是行名。窄的时候两边上下排，行名写到每一格左边（data-name），样子变了读屏还要认得出行和列，所以把身份都写上
    const head = (s) => {
      const say = stateText(m, s);
      return h(
        'div',
        { class: `vs-side ${cls(s)}`, role: 'columnheader' },
        h('div', { class: 'vs-name' }, h('b', { text: s.formation }), won === s.key ? h('span', { class: 'vs-won', text: '赢了' }) : null),
        pathEl(wayOf(s)),
        say ? h('p', { class: `vs-state is-${s.state}` }, live(m) && s.state === 'running' ? markEl('') : null, h('span', { text: say })) : null,
        s.state === 'waiting' && s.runId
          ? h('button', { class: 'btn small', type: 'button', 'data-fold': `vs:ask:${s.key}`, text: '去看图纸', onclick: () => host.show(s.runId, s.formation) })
          : null,
      );
    };
    const cell = (row, i) => {
      const { text, tone, bar, small } = row.cells[i];
      return h(
        'div',
        { class: `vs-cell ${cls(m.sides[i])}`, role: 'cell', 'data-name': row.name },
        h(small ? 'small' : 'b', { class: tone ? `is-${tone}` : '', text }),
        bar ? h('i', { class: 'vs-bar', 'aria-hidden': 'true', style: { '--vs-w': bar.toFixed(3) } }) : null,
      );
    };
    return h(
      'div',
      { class: `vs-table${first ? ' is-new' : ''}`, role: 'table', 'aria-label': `${m.sides[0].formation}对${m.sides[1].formation}` },
      h('div', { class: 'vs-row', role: 'row' }, head(m.sides[0]), h('div', { class: 'vs-mid', role: 'columnheader', 'aria-label': '比什么' }), head(m.sides[1])),
      rowsOf(m).map((row) => h('div', { class: 'vs-row', role: 'row' }, cell(row, 0), h('div', { class: 'vs-mid', role: 'rowheader', text: row.name }), cell(row, 1))),
    );
  }
  function judgeEl(m) {
    const said = live(m) ? [] : m.sides.filter((s) => words(s.said));
    return said.length
      ? h('div', { class: 'vs-judge' }, h('h3', {}, '裁判怎么说', h('small', { text: '裁判不知道哪份是谁做的' })),
        said.flatMap((s) => [
          h('p', {}, h('b', { text: s.formation }), h('span', { text: words(s.said) })),
          // 会出错的是哪几处：收之前看得到，也能照着让人改
          s.faults?.length ? h('ul', { 'aria-label': `${s.formation}会出错的地方` }, s.faults.map((text) => h('li', { text: words(text) }))) : null,
        ]))
      : null;
  }
  function recordEl(m) {
    const r = recordOf(m, words(m.project));
    if (!r) return null;
    const told = r.last.map((name) => (name ? `${tail(name)}更好` : '差不多')).join('、');
    return h(
      'div',
      { class: 'vs-record' },
      r.last.length
        ? h('span', { class: 'vs-dots', role: 'img', 'aria-label': `从旧到新：${told}`, title: told }, r.last.map((name) => h('i', { class: !name ? 'is-same' : name === r.a ? '' : 'is-b' })))
        : null,
      h('p', {}, r.bits.map(([text, strong]) => (strong ? h('b', { text }) : text))),
    );
  }

  // 正在做的那个按钮不用 disabled，键盘焦点才留得住
  const btnEl = (b) => h('button', {
    class: `btn ${b.cls || ''}`.trim(), type: 'button', 'data-fold': b.key, disabled: !!b.off, 'aria-disabled': b.busy ? 'true' : null,
    text: b.text, onclick: () => !b.off && !b.busy && b.go(),
  });
  // 收哪份：先打开看改动，看过了这个按钮才变成「收下」。没有赢家时两个一样重
  function sideBtn(m, s, busy) {
    const won = wonBy(m);
    const best = won === s.key;
    const ok = !!seen[s.key];
    const mine = busy === `adopt:${s.key}`;
    return {
      key: `vs:side:${s.key}`, busy: mine, off: !!busy && !mine, cls: best || (!won && ok) ? 'primary' : '',
      text: mine ? '正在收…' : ok ? `收下${gap(s.formation)}${won && !best ? '那份' : '这份'}` : best ? `看改动，收下${gap(s.formation)}这份` : `看${gap(s.formation)}那份`,
      go: () => (ok ? adopt(m, s) : look(m, s)),
    };
  }
  function actEls(m) {
    const { busy, stopped, said, look: told, near, outcome = m.outcome, adopted = m.adopted, ...last } = did.get(m.id) || {};
    const error = last.during === m.status && last.error ? h('p', { class: 'form-error', role: 'alert', text: last.error }) : null;
    const row = (left, right = []) => h('div', { class: 'vs-acts' }, left, h('span', { class: 'vs-gap' }), right);
    const shotBtn = m.status === 'done' && m.verdict ? btnEl({ key: 'vs:shot', text: '存成图片', go: () => openShot(m) }) : null;
    if (live(m)) {
      // 没停稳之前后台就写好了原因：别的窗口点的、刷新以后也认得出
      const going = !!(busy || stopped || words(m.reason));
      return [row([btnEl({ key: 'vs:stop', text: going ? '正在停…' : '停下', busy: going, go: () => stop(m) }), going ? h('span', { text: stopped || STOPPING }) : null]), error];
    }
    // 没比成：先做好的那份还给它自己了，去它那里收。这里只剩补的那份：做完了的还能收，不然就清掉
    const own = m.sides.find((s) => isBack(m, s) && s.runId);
    if (own) {
      const left = outcome ? [] : m.sides.filter((s) => s !== own && s.jobId && s.files?.count !== 0);
      return [
        row([
          btnEl({ key: 'vs:own', text: `去收${gap(own.formation)}那份`, cls: 'primary', off: !!busy, go: () => host.show(own.runId, own.formation) }),
          ...left.filter((s) => s.state === 'done').map((s) => btnEl({ ...sideBtn(m, s, busy), cls: '' })),
        ], [left.length ? btnEl({ key: 'vs:discard', text: busy === 'discard' ? '正在清…' : '清掉补的那份', cls: 'danger', busy: busy === 'discard', off: !!busy && busy !== 'discard', go: () => discard(m) }) : null]),
        h('p', { class: 'vs-look', text: outcome ? said || `补的那份${outcome === 'adopted' ? '收下' : '清掉'}了。` : `「${own.formation}」那份没动过，照样能收，也能再拿来比。` }),
        error,
      ];
    }
    if (outcome) {
      const name = m.sides.find((s) => s.key === adopted)?.formation;
      const say = said || (outcome === 'adopted' ? `已经收下${name ? `「${name}」这份` : ''}，改动在项目里。` : '两份都不要了，改动清掉了。');
      return [row([h('p', { class: 'vs-done' }, outcome === 'adopted' ? markEl('ok') : null, h('b', { text: say }))], [shotBtn])];
    }
    // 赢的放前面。没派出去过的、一个文件都没改的，没什么可看
    const sides = m.sides.filter((s) => s.jobId && s.files?.count !== 0).sort((x, y) => (y.key === wonBy(m)) - (x.key === wonBy(m)));
    const talk = sides.find((s) => s.key === near) || sides.find((s) => s.key === wonBy(m));
    const list = (talk ? told?.[talk.key] || talk.look || [] : []).map(words).filter(Boolean);
    const ok = !!talk && !!seen[talk.key];
    return [
      row(sides.map((s) => btnEl(sideBtn(m, s, busy))), [
        shotBtn,
        btnEl({ key: 'vs:discard', text: busy === 'discard' ? '正在清…' : '都不要', cls: 'danger', busy: busy === 'discard', off: !!busy && busy !== 'discard', go: () => discard(m) }),
      ]),
      ok || list.length
        ? h('p', { class: 'vs-look' }, ok ? `「${talk.formation}」的改动看过了。${sides.length > 1 ? '收下它，另一份就清掉，找不回来。' : ''}${list.length ? '这几处没问题就收下：' : '没问题就收下。'}` : `收「${talk.formation}」之前，这几处要你看一眼：`,
          ok ? h('button', { class: 'link', type: 'button', 'data-fold': 'vs:again', text: '再看一遍', onclick: () => look(m, talk) }) : null)
        : null,
      list.length ? h('ul', { class: 'run-look' }, list.map((x) => h('li', { text: x }))) : null,
      error,
    ];
  }

  // 台上是不是一场。是的话 formations.js 把舞台收起来
  function draw(el) {
    const d = host.data();
    const btn = $('fmMatchBtn');
    btn.disabled = !d?.enabled;
    btn.title = d && !d.enabled ? '要先在设置里打开「派一次活，自己走完」，才能比。' : '先单挑。做完不放心，再补一份来比，收下好的那份';
    if (dlg.open) paint();
    const m = d ? onStage() : null;
    el.hidden = !m;
    if (!m) return false;
    if (live(m)) watched = m.id;
    if (seen.id !== m.id) seen = { id: m.id };
    const held = el.contains(document.activeElement);
    const say = (text) => h('h2', { class: 'vs-say', tabindex: '-1', text });
    if (m.wait) host.put(el, [m.id], () => [say('正在把这一场放上来…')]);
    else {
      host.put(el, [m, did.get(m.id), !!seen.a, !!seen.b, m.sides.map(wayOf), recordOf(m), c.failed], () => {
        const [title, detail] = headline(m);
        const first = !live(m) && fresh.delete(m.id) && !!wonBy(m);
        return [
          h('div', { class: 'vs-top' },
            h('span', {}, h('b', { text: words(m.taskTitle) || '没挂任务' }), h('span', { text: words(m.project) })),
            h('span', { title: [words(m.same?.role), prettyModel(m.same?.model)].filter(Boolean).join(' · ') || null, text: sameText(m) })),
          c.failed ? h('p', { class: 'fm-note', text: '没读到最新的，下面是上次的。' }) : null,
          say(title),
          detail ? h('p', { class: 'vs-sub' }, m.status === 'judging' ? markEl('') : null, h('span', { text: detail })) : null,
          tableEl(m, first), judgeEl(m), ...actEls(m), recordEl(m),
        ];
      });
    }
    // 按钮没了（收下了、都不要了）：键盘焦点落到大字上，不丢
    if (held && !el.contains(document.activeElement)) el.querySelector('.vs-say')?.focus({ preventScroll: true });
    return true;
  }

  // ---------- 开比的弹窗 ----------
  const dlg = $('formationMatchDlg');
  let pair = ['', '']; // 两张卡上是谁
  let slot = 1; // 选着的是哪张卡，下面点一片就换掉它
  let from = ''; // 从哪个按钮打开的，关掉以后焦点放回去
  let job = null;
  let top = null;
  let foot = null;
  let now = {}; // 弹窗里现在怎样：project 哪个项目、draft 照这两个阵型算的草稿（还没读到是 null）、busy 正在开、max 最多花多少、self 能不能自己跑测试
  let base = null; // 拿哪一局做好的单挑来比。别的样子是 null
  let paint = () => {}; // 开着的是哪种样子，就画哪种
  const wish = new Map(); // 「先单挑」开出来的局 → 当时想拿谁来比，做完了先站上它
  host.wire(dlg, () => back(from));

  const solo = () => (planNamed(SOLO) ? SOLO : plans()[0]?.name || '');
  // 做好了、还没收的，新的在前：走完的单挑，还有平时派的活（后台给单子写了 vs）。已经补记成一局的只算一次
  function ready() {
    const runs = (host.data()?.runs || []).filter((r) => r.canMatch);
    const jobs = (S.jobs || []).filter((j) => j.vs?.from && !runs.some((r) => r.id === j.vs.from));
    const when = (x) => String(x.ended || x.started);
    return [...runs, ...jobs.map((j) => ({ ...workOf({ vs: j.vs, project: j.project, taskId: j.taskId, title: jobTask(j)?.title || j.title }), started: j.started, ended: j.ended }))]
      .sort((a, b) => when(b).localeCompare(when(a)));
  }
  // 单子上知道的，拼成弹窗要的那几样。花了多少等草稿读回来再写
  const workOf = ({ vs, project, taskId, title }) => ({ id: vs.from, formation: SOLO, project, taskId, taskTitle: title });
  // 没说拿谁来比：写审改，没有它、开不了它，就用第一种能开的
  function rival() {
    const can = plans().filter((f) => f.name !== solo() && !words(f.blocked));
    return (can.find((f) => f.name === '写审改') || can[0])?.name || '';
  }

  // name 是想拿谁来比，没点名是空的
  function open(name = '', opener = '#fmMatchBtn') {
    const want = name === solo() ? '' : name;
    // 开着的时候又挂好了一套外面的：换上它，任务和派活单不动
    if (dlg.open && paint === paintPick) {
      pair[1] = want;
      slot = 1;
      paint();
      job.again();
      return;
    }
    from = opener;
    const [run] = ready();
    if (run) openFrom(run, want, true);
    else if (planNamed(SOLO)) openFirst(want);
    else openBoth(want);
  }
  function begin(draw) {
    now = {};
    top = h('div', { class: 'vs-pick' });
    foot = h('div', { class: 'vs-same' });
    paint = draw;
    paint();
    return {
      id: 'vsDlg', top, path: '/api/matches', go: ['开始比', '正在开…'], quit: '先不比了？', told: '比上了。',
      // 这件任务已经在跑：可能是一场，也可能是单独一局
      show(id) {
        if (!/^match-/.test(id)) {
          if (page !== 'formations') showPage('formations');
          return host.show(id);
        }
        from = '.vs-say';
        see(id);
      },
      drawn(x) {
        now = x;
        paint();
      },
    };
  }

  // 先单挑：只花 1 份用量
  function openFirst(name) {
    base = null;
    const draw = () => {
      const say = soloSaid(now.project);
      host.put(top, [name, say, !!now.busy], () => [
        h('p', {}, '先让一个 AI 做一份，只花 1 份用量。做完看着不放心，再', ...(name ? ['拿', h('b', { text: `「${name}」` })] : ['补一份']), '来比，这份直接算一边，不用重做。'),
        say ? h('p', {}, say) : null,
        h('p', {}, h('button', { class: 'link', type: 'button', 'data-fold': 'vs:both', disabled: !!now.busy, text: '等不及，两种一起开', onclick: () => job.swap(() => openBoth(name)) })),
      ]);
    };
    const more = begin(draw);
    top.className = 'vs-first';
    const plan = planNamed(SOLO);
    job = host.openJob(dlg, {
      ...more, ...host.jobOf(SOLO, plan), title: '先单挑一份', name: '', go: ['先单挑', '正在开…'], told: '开打了。做完在这里收，不放心再补一份来比。',
      tip(task, draft) {
        if (!task) return '挑一件正好要做的活。';
        // 两份要同一家写才比得公平：想比的只有 Claude Code 写得了，这次单挑又是别家写，做完就没法拿它来比
        const f = planNamed(name);
        const by = draft?.seats?.[0]?.cast?.engine;
        if (!by || by === 'claude' || !(f?.external || f?.seats.some((x) => x.clones))) return '';
        return `「${name}」只有 Claude Code 写得了，这次单挑会是 ${ENGINE_NAME[by] || '别家'} 写，做完没法拿它来比。想比它，点上面的「两种一起开」，两份都由 Claude Code 写。`;
      },
      show(id) {
        if (name) wish.set(id, name);
        host.show(id, SOLO);
      },
    });
  }
  // 拿做好的那一份来比：任务、派活单、起点、写的人都照它，只补另一份。
  // free 是从「比一比」点进来的，没说是哪件：能换一份，也能不拿它们，先单挑一件别的
  let free = false;
  function openFrom(run, name = '', any = false) {
    base = run;
    free = any;
    const want = name || wish.get(run.id) || '';
    pair = [words(run.formation), want && want !== run.formation ? want : rival()];
    slot = 1;
    const more = begin(paintPick);
    job = host.openJob(dlg, {
      ...more, title: '再来一份比比', foot, each: '这一份',
      set: () => ({ project: words(base.project), task: { id: base.taskId, title: words(base.taskTitle) || '这件活' } }),
      url: () => (pair[1] ? `/api/matches/draft?from=${enc(base.id)}&b=${enc(pair[1])}` : ''),
      hold: '先在上面挑一种打法。',
      more: () => ({ from: base.id, b: pair[1] }),
      loops: () => '', // 验收命令照做好的那份，这里改不了
      tip: () => '',
    });
  }
  // 两种一起开：两份都从头做
  function openBoth(name) {
    base = null;
    pair = [solo(), name];
    slot = 1;
    const more = begin(paintPick);
    job = host.openJob(dlg, {
      ...more, title: '两种一起开', foot, none: '还没有项目。先建一个，加上要做的任务，再回来比。', each: '每一边',
      url: (project, task) => (pair.every(Boolean) ? `/api/matches/draft?project=${enc(project)}&task=${enc(task.id)}&a=${enc(pair[0])}&b=${enc(pair[1])}` : ''),
      hold: '先在上面挑好两种阵型。',
      more: () => ({ a: pair[0], b: pair[1] }),
      loops: () => pair.find((x) => planNamed(x)?.steps.some((s) => s.do === 'check')) || '',
      tip: (task) => (!pair.every(Boolean) ? '再挑一种阵型，就能比了。' : task ? '' : '挑一件正好要做的活，比完收下赢的那份，活也就做完了。'),
    });
  }
  function pick(name) {
    if (now.busy || pair.includes(name)) return;
    pair[slot] = name;
    // 单挑总在左边，成绩单上也是
    if (pair[1] === SOLO) {
      pair.reverse();
      slot = 1 - slot;
    }
    paintPick();
    job.again();
    top.querySelector(fold(`vs:card:${slot}`))?.focus({ preventScroll: true }); // 点的那一片换上去就没了
  }
  // 卡上写：一句话、你这里跑过几局平均花多少。还没挑任务时先用阵型页手上的数
  function cardOf(name) {
    const f = planNamed(name);
    const told = now.draft?.sides?.find((s) => s?.formation === name);
    const { done, avgFresh } = host.data()?.totals?.[name] || {};
    const [runs, avg] = told ? [num(told.runs), num(told.avgFresh)] : [num(done), num(avgFresh)];
    return {
      name, line: words(f?.line), blocked: words(told?.blocked) || words(f?.blocked),
      ran: !runs ? '还没跑过' : `你这里跑过 ${runs} 局，${avg ? `平均 ${costText(avg)}` : '用量记录不全'}`,
    };
  }
  // 做好的那份：是哪件活、花了多少
  function doneCard() {
    const cost = num(now.draft?.sides?.[0]?.fresh) || num(base.cost?.fresh);
    return { name: pair[0], line: words(base.taskTitle) || '没挂任务', ran: `已经做好了${cost ? `，花了 ${costText(cost)}` : ''}`, blocked: '' };
  }
  function paintPick() {
    const cards = [base ? doneCard() : pair[0] ? cardOf(pair[0]) : null, pair[1] ? cardOf(pair[1]) : null];
    const rest = plans().filter((f) => !pair.includes(f.name)).map((f) => ({ name: f.name, line: words(f.line), out: !!f.external, blocked: words(f.blocked) }));
    const busy = !!now.busy;
    const cardEl = (x, i) => h(
      'button',
      {
        class: `vs-card${slot === i ? ' on' : ''}`, type: 'button', 'aria-pressed': String(slot === i), 'data-fold': `vs:card:${i}`, disabled: busy,
        onclick: () => {
          slot = i;
          paintPick();
        },
      },
      x ? [h('b', { text: x.name }), h('span', { text: x.line }), h('small', { text: x.ran }), x.blocked ? h('small', { class: 'fm-blocked', text: x.blocked }) : null]
        : [h('b', { text: '跟谁比？' }), h('span', { text: '点下面的一种，它就站到这边。' })],
    );
    // 手上不止一份做好的：挑哪一份
    const mine = base && free ? ready() : [];
    const nameOf = (r) => `${firstLine(words(r.taskTitle) || '没挂任务', 40)}（${words(r.project)}）`;
    // 同一件活做过两份的，名字一样分不清，带上什么时候做完的
    const doneAt = (r) => new Date(r.ended || r.started).toLocaleString('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' });
    const twin = (r) => mine.filter((x) => nameOf(x) === nameOf(r)).length > 1;
    const others = mine.length > 1 ? mine.map((r) => [r.id, nameOf(r) + (twin(r) ? `，${doneAt(r)} 做完` : '')]) : [];
    const doneEl = (x) => h('div', { class: 'vs-card is-done', role: 'group', 'aria-label': `${x.name}，${x.ran}` },
      h('b', { text: x.name }), h('span', { text: x.line }), h('small', {}, markEl('ok'), h('span', { text: x.ran })));
    host.put(top, [cards, rest, slot, busy, base?.id, others, !!base && free], () => [
      others.length
        ? h('label', { class: 'field' }, h('span', { text: '拿哪一份来比' }), h('select', { 'data-fold': 'vs:base', disabled: busy, onchange: (e) => rebase(e.currentTarget.value) },
          others.map(([id, text]) => h('option', { value: id, text, selected: id === base.id }))))
        : null,
      h('div', { class: 'vs-pair', role: 'group', 'aria-label': base ? '做好的那份，和要补的这份' : '谁和谁比：选一张卡，再点下面的阵型换掉它' },
        base ? doneEl(cards[0]) : cardEl(cards[0], 0), h('i', { 'aria-hidden': 'true', text: '对' }), cardEl(cards[1], 1)),
      h('div', { class: 'vs-chips', role: 'group', 'aria-label': '能换上去的阵型' },
        rest.map((x) => h('button', {
          class: `vs-chip${x.out ? ' is-out' : ''}${x.blocked ? ' is-blocked' : ''}`, type: 'button', 'data-fold': `vs:chip:${x.name}`, disabled: busy,
          title: x.blocked || x.line || null, onclick: () => pick(x.name),
        }, x.name, x.out ? h('small', { text: '外置' }) : null)),
        host.attach ? h('button', { class: 'vs-chip is-add', type: 'button', 'data-fold': 'vs:attach', disabled: busy, text: '＋ 挂一套外面的 harness', onclick: () => host.attach() }) : null),
      base && free ? h('p', { class: 'vs-other' }, h('button', { class: 'link', type: 'button', 'data-fold': 'vs:first', disabled: busy, text: '想做别的活？先单挑一份', onclick: () => job.swap(() => openFirst(pair[1])) })) : null,
    ]);

    const { draft, max, self } = now;
    if (base) return paintCost(draft, max);
    const { role, engine } = draft?.same || {};
    const who = words(role) && ENGINE_NAME[engine] ? `${words(role)}（${ENGINE_NAME[engine]}）` : words(role) || ENGINE_NAME[engine];
    const same = ['起点', '派活单', who, draft?.checks?.auto && draft.checks.names?.length ? '验收命令' : ''].filter(Boolean).join('、') + (self ? '，都能自己跑测试' : '');
    const guess = num(draft?.estimate);
    foot.hidden = !draft;
    host.put(foot, [!!draft, same, guess, max], () => (draft ? [
      h('p', {}, h('b', { text: '两边一样的：' }), `${same}。`, h('b', { text: '只有阵型不同。' })),
      guess ? h('p', {}, '按你以前跑过的算，这一场大约花 ', h('b', { text: tokenText(guess) }), '。比完收下赢的那份，活也就做完了。')
        : h('p', {}, '有一边没跑过，估不出来', num(max) ? ['，每一边最多花 ', h('b', { text: tokenText(max) })] : null, '。'),
    ] : []));
  }

  function rebase(id) {
    const run = ready().find((r) => r.id === id);
    if (!run || now.busy) return;
    base = run;
    paint();
    job.again();
  }
  // 还要再花多少，和这两种以前在这个项目里比出来的结果
  function paintCost(draft, max) {
    const [, b] = pair;
    const guess = num(draft?.estimate);
    const parts = [[b, num(draft?.sides?.[1]?.avgFresh)], ['裁判', num(draft?.judge)]].filter(([, n]) => n);
    const past = recordOf({ project: words(base.project), sides: pair.map((formation) => ({ formation })) });
    foot.hidden = !draft && !past;
    host.put(foot, [pair, guess, parts, max, !!draft, past], () => [
      !draft ? null : guess
        ? h('p', {}, '做好的那份不用重做。再花大约 ', h('b', { text: costText(guess) }), parts.length > 1 ? `：${parts.map(([who, n]) => `${who} ${costText(n)}`).join('，')}。` : '。')
        : h('p', {}, `做好的那份不用重做。${tail(b)}还没跑过，估不出来`, num(max) ? ['，最多花 ', h('b', { text: tokenText(max) }), ' 就停'] : null, '。'),
      past ? h('p', {}, '以前', past.bits.map(([text, strong]) => (strong ? h('b', { text }) : text))) : null,
    ]);
  }

  // ---------- 存成图片 ----------
  // 发出去的图不跟着页面的深浅色变，颜色和字体写死；canvas 里也读不到样式表的变量
  const INK = { ink: '#e9ece6', ink2: '#aab3ae', ink3: '#89938e', gold: '#d9bd74', ok: '#7fb98a', bad: '#e0685c', line: 'rgba(196, 226, 214, 0.13)', tint: 'rgba(217, 189, 116, 0.07)', pill: 'rgba(217, 189, 116, 0.16)' };
  const SANS = '-apple-system, BlinkMacSystemFont, "PingFang SC", "Segoe UI", "Microsoft YaHei UI", "Microsoft YaHei", sans-serif';
  const SERIF = '"Songti SC", "STSong", "Noto Serif CJK SC", "Source Han Serif SC", "SimSun", serif';
  const WIDE = 1200;
  const SHARP = 2;

  // 先把每一笔排好、算出多高，再定画布大小一起画：改画布大小会把画好的清掉
  function paintShot(cv, m, { task, word }) {
    const g = cv.getContext('2d');
    const [PAD, MID, GAP] = [72, 190, 28];
    const SIDE = (WIDE - PAD * 2 - MID) / 2;
    const won = wonBy(m);
    const ops = [];
    let y = PAD;
    const font = (px, weight = 400, family = SANS) => `${weight} ${px}px ${family}`;
    const widthOf = (text, f) => {
      g.font = f;
      return g.measureText(text).width;
    };
    const type = (text, x, at, f, color, align = 'left') => ops.push(() => {
      Object.assign(g, { font: f, fillStyle: color, textAlign: align, textBaseline: 'middle' });
      g.fillText(text, x, at);
    });
    const block = (x, at, w, tall, color, r = 0) => ops.push(() => {
      g.fillStyle = color;
      g.beginPath();
      g.roundRect(x, at, w, tall, r);
      g.fill();
    });
    // 中文哪里都能断，英文和数字不从中间断；标点不放到行首
    function wrap(text, f, max) {
      const lines = [''];
      for (const bit of text.match(/[\w.%-]+|[\s\S]/gu) || []) {
        if (widthOf(lines.at(-1) + bit, f) > max && lines.at(-1) && !/^[，。、：；！？」）]$/.test(bit)) lines.push('');
        lines[lines.length - 1] += bit;
      }
      return lines.map((x) => x.trim()).filter(Boolean);
    }
    function clip(text, f, max) {
      const chars = [...text];
      if (widthOf(text, f) <= max) return text;
      while (chars.length && widthOf(`${chars.join('')}…`, f) > max) chars.pop();
      return `${chars.join('')}…`;
    }
    const centered = (text, f, tall, color) => {
      for (const line of wrap(text, f, WIDE - PAD * 2)) {
        type(line, WIDE / 2, y + tall / 2, f, color, 'center');
        y += tall;
      }
    };

    const [title, detail] = headline(m);
    const same = sameText(m);
    if (task && words(m.taskTitle)) {
      const f = font(20, 600);
      type(clip(firstLine(m.taskTitle, 80), f, WIDE - PAD * 2 - widthOf(same, font(18)) - 40), PAD, y, f, INK.ink);
      type(same, WIDE - PAD, y, font(18), INK.ink3, 'right');
    } else type(same, WIDE / 2, y, font(18), INK.ink3, 'center');
    y += 44;
    centered(title, font(58, 600, SERIF), 78, INK.ink);
    y += 6;
    centered(detail, font(22), 34, INK.ink2);
    y += 40;

    // 左边那列往中间靠，右边那列从中间开始，和页面上一样。edge 是贴着中间的那条边，dir 是离开中间的方向
    const cols = m.sides.map((s, i) => ({ s, x: i ? WIDE - PAD - SIDE : PAD, edge: i ? WIDE - PAD - SIDE + GAP : PAD + SIDE - GAP, dir: i ? 1 : -1, align: i ? 'left' : 'right' }));
    const rows = rowsOf(m);
    const [HEAD, ROW] = [112, 62];
    for (const { s, x, edge, dir, align } of cols) {
      const best = won === s.key;
      const off = outOf(m, s);
      if (best) {
        block(x, y, SIDE, HEAD + ROW * rows.length, INK.tint, [16, 16, 0, 0]);
        block(x + 8, y, SIDE - 16, 3, INK.gold, 2);
      }
      const f = font(34, 600);
      const name = clip(s.formation, f, SIDE - GAP * 2 - (best ? 80 : 0));
      type(name, edge, y + 42, f, off ? INK.ink3 : INK.ink, align);
      if (best) {
        const at = edge + dir * (widthOf(name, f) + 14);
        block(dir > 0 ? at : at - 58, y + 27, 58, 30, INK.pill, 15);
        type('赢了', at + dir * 29, y + 43, font(17, 600), INK.gold, 'center');
      }
      type(clip(off ? stateText(m, s) : wayOf(s).join(' — '), font(18), SIDE - GAP * 2), edge, y + 80, font(18), INK.ink3, align);
    }
    y += HEAD;
    for (const row of rows) {
      block(PAD, y, WIDE - PAD * 2, 1, INK.line);
      type(row.name, WIDE / 2, y + ROW / 2, font(18), INK.ink3, 'center');
      cols.forEach(({ s, edge, dir, align }, i) => {
        const { text, tone, bar, small } = row.cells[i];
        const w = bar ? Math.max(4, bar * 180) : 0;
        if (w) block(dir > 0 ? edge : edge - w, y + ROW / 2 - 4, w, 8, won === s.key ? INK.gold : INK.ink3, 4);
        const color = outOf(m, s) || small ? INK.ink3 : INK[tone] || INK.ink;
        type(text, edge + dir * (w ? w + 14 : 0), y + ROW / 2, small ? font(19) : font(25, 600), color, align);
      });
      y += ROW;
    }

    const r = recordOf(m);
    if (r) {
      y += 34;
      const at = y + 15;
      const x = PAD + (r.last.length ? r.last.length * 20 + 12 : 0);
      r.last.forEach((name, i) => ops.push(() => {
        const hollow = !!name && name !== r.a;
        g.beginPath();
        g.arc(PAD + 7 + i * 20, at, hollow ? 5.5 : 6.5, 0, Math.PI * 2);
        Object.assign(g, { fillStyle: name ? INK.gold : INK.ink3, strokeStyle: INK.gold, lineWidth: 2 });
        if (hollow) g.stroke();
        else g.fill();
      }));
      for (const line of wrap(r.bits.map(([text]) => text).join(''), font(19), WIDE - PAD - x)) {
        type(line, x, y + 15, font(19), INK.ink2);
        y += 30;
      }
    }
    y += 34;
    block(PAD, y, WIDE - PAD * 2, 1, INK.line);
    y += 46;
    // 字标没读到就写字
    const end = y;
    const w = word ? 196 : widthOf('Yggdrasil', font(26, 600, SERIF));
    if (word) ops.push(() => g.drawImage(word, WIDE - PAD - w, end - 11, w, 22));
    else type('Yggdrasil', WIDE - PAD, end, font(26, 600, SERIF), INK.ink, 'right');
    type('同一个 AI，只换阵型', WIDE - PAD - w - 22, end, font(18), INK.ink3, 'right');
    y += 46;

    cv.width = WIDE * SHARP;
    cv.height = Math.round(y) * SHARP;
    g.scale(SHARP, SHARP);
    const sky = g.createRadialGradient(WIDE / 2, -80, 0, WIDE / 2, -80, WIDE);
    sky.addColorStop(0, '#12262a');
    sky.addColorStop(0.6, '#0a1517');
    sky.addColorStop(1, '#071012');
    g.fillStyle = sky;
    g.fillRect(0, 0, WIDE, y);
    for (const go of ops) go();
  }

  let mark = null;
  const wordmark = () => (mark ||= new Promise((ok) => {
    const img = new Image(1213, 136); // 这张图自己没写多大，要给个尺寸
    img.onload = () => ok(img);
    img.onerror = () => {
      mark = null; // 下次打开再试
      ok(null);
    };
    img.src = '/ygg/wordmark.svg';
  }));
  const shotDlg = $('formationShotDlg');
  let made = ''; // 上一张图的地址。马上放掉的话，有的浏览器还没存完就断了，等下次存的时候再放
  shotDlg.addEventListener('close', () => back(fold('vs:shot')));
  // 文件名里不能有的字（Windows 管得多）去掉
  const fileName = (m) => `比一比-${m.sides.map((s) => s.formation.replace(/[\\/:*?"<>|\u0000-\u001f]/g, '')).join('-')}.png`;
  async function openShot(m) {
    let word = null;
    const cv = h('canvas', { class: 'vs-shot', role: 'img', 'aria-label': headline(m).filter(Boolean).join('。') });
    const box = h('input', { type: 'checkbox', onchange: () => paint() });
    const said = h('p', { class: 'form-error', role: 'alert' });
    const paint = () => paintShot(cv, m, { task: box.checked, word });
    const save = () => cv.toBlob((blob) => {
      if (!blob) {
        said.textContent = '没画成，再点一次试试。';
        return;
      }
      if (made) URL.revokeObjectURL(made);
      made = URL.createObjectURL(blob);
      h('a', { href: made, download: fileName(m) }).click();
      shotDlg.close();
    }, 'image/png');
    fill(shotDlg, h(
      'div',
      { class: 'dlg' },
      h('h3', { id: 'vsShotTitle', text: '存成图片' }),
      h('div', { class: 'fm-dlg-body' }, cv),
      h('div', { class: 'fm-dlg-foot' },
        words(m.taskTitle) ? h('label', { class: 'vs-opt' }, box, h('span', { text: '带上任务名' })) : null,
        said,
        h('div', { class: 'dlg-actions' },
          h('button', { class: 'btn', type: 'button', text: '取消', onclick: () => shotDlg.close() }),
          h('button', { class: 'btn primary', type: 'button', text: '存下来', onclick: save }))),
    ));
    paint();
    shotDlg.showModal();
    word = await wordmark();
    if (word) paint();
  }

  // ---------- 最近几局、阵型卡片 ----------
  // 同一场的两局合成一行，放在先看到的那局的位置；手上没有它的局时，按开始的时间插进去
  function mix(runs) {
    const list = [];
    const got = new Set();
    for (const r of runs) {
      const m = ofRun(r);
      if (!m) list.push(r);
      else if (!got.has(m.id)) {
        got.add(m.id);
        list.push(m);
      }
    }
    for (const m of c.matches.filter((x) => !got.has(x.id))) {
      const at = list.findIndex((x) => Date.parse(x.started) < Date.parse(m.started));
      list.splice(at < 0 ? list.length : at, 0, m);
    }
    return list;
  }
  function rowOf(m) {
    const used = m.sides.reduce((sum, s) => sum + num(s.fresh), 0);
    const st = live(m)
      ? m.sides.some((s) => s.state === 'waiting') ? ['review', '等你点头'] : ['doing', m.status === 'judging' ? '裁判在看' : '正在比']
      : m.verdict ? ['done', words(m.verdict.title).replace(/^这件活，/, '') || '比完了']
        : m.status === 'stopped' ? ['todo', '已停止'] : ['blocked', '没比完'];
    return {
      vs: true, id: m.id, name: m.sides.map((s) => s.formation).join(' 对 '), task: words(m.taskTitle) || '没挂任务', project: words(m.project), st,
      cost: used ? `用量 ${tokenText(used)}${m.sides.some((s) => num(s.unmetered)) ? '（没算全）' : ''}` : live(m) ? '做完再算用量' : '没有用量记录',
      started: Number.isFinite(Date.parse(m.started ?? '')) ? m.started : null, on: onStage()?.id === m.id,
    };
  }
  const rowEl = (r) => h(
    'button',
    { class: `fm-row${r.on ? ' on' : ''}`, type: 'button', 'aria-pressed': String(r.on), 'data-fold': `match:${r.id}`, onclick: () => choose(r.id) },
    h('b', { text: r.name }),
    h('span', { class: 'fm-row-task', text: r.task }),
    h('span', { text: r.project }),
    h('span', { class: `st-chip st-${r.st[0]}`, text: r.st[1] }),
    h('span', { text: r.cost }),
    r.started ? h('span', { class: 'fm-row-when', 'data-ago': r.started, text: ago(r.started) }) : null,
  );
  // 所有项目加起来，和单挑比得怎么样。几倍是各项目的平均，按场数摊
  function tally(name) {
    const list = c.record.filter((r) => r.a === SOLO && r.b === name && num(r.played));
    const sum = (of, from = list) => from.reduce((n, r) => n + of(r), 0);
    const played = sum((r) => r.played);
    if (!played) return null;
    const better = sum((r) => num(r.bBetter));
    const paid = list.filter((r) => num(r.costTimes));
    const times = paid.length ? sum((r) => r.costTimes * r.played, paid) / sum((r) => r.played, paid) : 0;
    return { played, better, times: once(times) };
  }
  function against(name) {
    const t = tally(name);
    if (!t) return '';
    const { played, better, times } = t;
    return [
      `和单挑比过 ${played} 场`, better ? `${better} 场更好` : '还没有更好的',
      !times ? '' : alike(times) ? '花的钱差不多' : `平均花 ${times} 倍的钱`,
    ].filter(Boolean).join('，');
  }

  // 这个项目里单挑和别的一共比出来什么样，一句话。没比过是空的
  function soloSaid(project) {
    const list = c.record.filter((r) => r.a === SOLO && r.project === project && num(r.played));
    const [played, enough, better] = ['played', 'aBetter', 'bBetter'].map((key) => list.reduce((n, r) => n + num(r[key]), 0));
    if (!played) return '';
    if (played > 1 && enough === played) return `这个项目比过 ${played} 场，每场都是单挑就够了。`;
    return `这个项目比过 ${played} 场${enough ? `，${enough} 场单挑就够了` : ''}${better ? `，${better} 场别的做得更好` : ''}。`;
  }

  // ---------- 别的页面上的那一句 ----------
  // 到「阵型」页看这一场的成绩单。单子的详情开着会盖住它，先收起来
  function see(id) {
    if (page !== 'formations') {
      closeJob();
      showPage('formations');
    }
    choose(id);
  }
  // 做完的活下面那一句：单子详情、任务面板、树上的卡片共用。能不能比是后台说的：vs 是 { from } 能拿来比，{ match, on } 已经拿去比了
  // odds 是后台翻老账得来的：同样大小的活以前怎么样。有话说就说它，没有才问一句「不放心？」
  function doubt({ vs, odds, ...work }) {
    const told = vs?.match ? null : window.trackView?.say(odds);
    if (!vs && !told) return null;
    const row = (say, text, go, cls = 'btn small') => h('div', { class: 'fm-doubt' }, h('p', {}, say), text ? h('button', { class: cls, type: 'button', 'data-fold': `doubt:${vs.from || vs.match}`, text, onclick: go }) : null);
    const lead = told && [h('b', { class: `tk-call ${told.call}`, text: told.head }), told.text];
    if (!vs) return row(lead);
    if (vs.match) return row(vs.on ? '正在补另一份来比，比完再收。' : '比完了，去成绩单上收赢的那份。', '看成绩单', () => see(vs.match));
    return row(lead || [h('b', { text: '不放心？' }), `这份不用重做，再补一份来比。${soloSaid(work.project)}`], told?.call === 'take' ? '还是想比比' : '再来一份比比', async () => {
      const bad = await host.ready();
      if (bad) return toast(bad, true);
      from = '';
      openFrom(workOf({ vs, ...work }));
    }, told?.call === 'take' ? 'link' : undefined);
  }

  $('fmMatchBtn').addEventListener('click', () => open());
  return {
    load, enter, leave, draw, mix, rowOf, rowEl, against, tally, open, soloSaid, doubt, see,
    compare(run) {
      from = fold('act:compare');
      openFrom(run);
    },
    sheetOf(run) {
      const m = ofRun(run);
      return m && (() => choose(m.id));
    },
  };
};
