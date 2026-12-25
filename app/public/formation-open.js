'use strict';
// 「阵型」页上动手的两块，formations.js 里只留调用：
// 1. 舞台下面那一条：台上没有局时「开打」；在跑的能停；走完了的看改动，收下或者不要；停在半路的看改动、不要；
//    在跑的、处理完的、没留下改动的能「再开一局」。停在哪一步、为什么由舞台写，图纸等点头的那几个按钮也在舞台上（runs.js 的 askEl），这里只写能做什么。
// 2. 「开打」弹窗：挑任务、看谁上、改派活单，开一局；或者只把怎么做记在任务上（和任务面板的「怎么做」是同一个字段、同一个接口）。
//    挑任务、改派活单那一大块（openJob）「比一比」的弹窗也用，见 formation-match.js。「让它自己跑测试」的开关（selfCheck）也在里面，两个弹窗共用。
// 有哪些步、谁上都看后台给的阵型（plan），不认阵型叫什么。后台在 lib/run-page.mjs，它的 message 和报错都是说给用户看的话，原样显示。
// 任务名、派活单、原因都是别处写来的字，一律当纯文字放。

// host 是 formations.js 给的：put 没变就不重画，render 重画这一页，reload 马上重读，pin 把台上定在这一局，show 把某一局放上台；
// versus 拿这个阵型去比一比，compare 拿做完的这一局去比，soloSaid 这个项目以前比出来的一句话，
// sheetOf 这一局在比试里的话、怎么打开它的成绩单（没装上「比一比」就没有这几个）
window.formationOpen = (host) => {
  const { RUN_ST, num, words, markEl, stepsOf, seatOf, doOf, askState, wroteSteps, dropText } = window.runsView;

  // ---------- 舞台下面那一条 ----------
  // 动过手的局各记一份，先信它：正在读的那份可能是动手之前的。
  // busy 正在做哪件（stop、adopt、discard），error 没做成的原因（during 是那时这一局的状态，状态变了就不再提），
  // stopped 停的时候后台说的话，outcome 收下了还是不要了，said 那时后台说的话，look 后台说还要看哪几处
  const did = new Map();
  let at = ''; // 台上是哪一局
  let seen = ''; // 看过它的哪份改动（副本的指纹），没看过是空的。换一局、离开这一页、刷新页面，都要重新看
  let asking = false; // 正在问「确定吗」
  let bar = null;
  const STOPPING = '正在停，收好尾就停下';
  const FINAL = { adopted: '已经收下了，改动在项目里。', discarded: '已经不要了，改动清掉了。' };

  function note(id, more) {
    did.set(id, { ...did.get(id), ...more });
    host.render();
  }
  // 写的人的几张单，最后那张在最后；挑过的只剩挑中的那份。页面手上没有的（太早的），照这一局里写的拼一份
  const wrote = (run) => wroteSteps(run).map((s) => {
    const who = seatOf(run, s.seat);
    return jobById(s.last) || { id: s.last, kind: s.engine, mode: 'write', role: { id: who.r?.id || who.name, name: who.name } };
  });
  // 一点改动都没留下：没派出去过，排着队就被停了，或者写完一看什么都没改。看不准的当有。
  // 循环停下来时副本里换回了最好的那一轮，最后写的那张单说没改动也不算数
  function leftNothing(run, jobs) {
    if (stepsOf(run).some((s) => s.best)) return false;
    const never = (j) => j.status === 'stopped' && !j.pid;
    // 各写一份还没挑的、一件一件做的，每一张单都得是空的才算
    if (wroteSteps(run).filter((s) => doOf(s) === 'race' || num(s.item)).length > 1) {
      return jobs.every((j) => (Array.isArray(j.changes) ? !j.changes.length : never(j)));
    }
    const told = jobs.filter((j) => Array.isArray(j.changes)).at(-1);
    return told ? !told.changes.length : jobs.every(never);
  }

  // 这一条写什么、有哪几个按钮。变没变、怎么画都只看它。beside：话写在按钮旁边；别的先写话，按钮另起一行
  function viewOf({ run, name, wait, enabled, plan }) {
    if (wait) return { beside: true, say: '正在把这一局放上来…', btns: [] };
    const blocked = words(plan?.blocked);
    if (!run) {
      if (!plan) return { say: '', btns: [] }; // 名单里没有它了，舞台上已经说了
      const no = !enabled ? '要先在设置里打开「派一次活，自己走完」，才能开打。' : blocked;
      return {
        name, plan, beside: true, say: no || `挑一件任务，按「${name}」跑，走完你来收。`,
        btns: [
          { key: 'open', text: '开打', cls: 'primary', off: !!no, go: () => openDlg(name, plan) },
          host.versus ? { key: 'versus', text: '拿它比一比', off: !!no, go: () => host.versus(name) } : null,
        ].filter(Boolean),
      };
    }
    const { id } = run;
    // 比试里的一局不单独停、单独收：后台也会拦下，叫他去成绩单上收
    const sheet = host.sheetOf?.(run);
    if (sheet) {
      const say = askState(run) ? '图纸在上面，等你一句话。' : '这一局在比试里，停下、收下都在成绩单上。';
      return { id, beside: true, say, btns: [{ key: 'sheet', text: '看成绩单', go: sheet }] };
    }
    // 在跑的、处理完的，都能再开一局同样的阵型
    const again = enabled && plan && !blocked ? [{ key: 'open', text: '再开一局', go: () => openDlg(name, plan) }] : [];
    const { busy, stopped, said, look: told, outcome = run.outcome, ...last } = did.get(id) || {};
    const error = last.during === run.status ? last.error : '';
    if (outcome) {
      return { id, mark: outcome === 'adopted' ? 'ok' : '', say: said || FINAL[outcome] || '这一局处理过了。', btns: again };
    }
    if (run.status === 'running') {
      // 图纸在等你点头：做、补、不做都在舞台上，这里不再放「停下」
      const ask = askState(run);
      if (ask && !ask.told && !busy && !stopped) return { id, beside: true, error, say: '图纸在上面，等你一句话。', btns: [] };
      // 要停的局，没停稳之前后台就写好了原因（你停的、花到上限的）：别的窗口点的、刷新以后也认得出
      const going = !!(busy || stopped || words(run.reason));
      return {
        id, beside: true, error, say: going ? stopped || STOPPING : '正在跑，走完了在这里收。',
        btns: [
          { key: 'stop', text: going ? '正在停…' : '停下', busy: going, go: () => stop(run) },
          ...again,
        ],
      };
    }
    if (!RUN_ST[run.status]) return { id, say: '', btns: [] };

    const jobs = wrote(run);
    // 各写一份、还没挑就停了的：给他看有改动的那份，别打开一份空的
    const split = wroteSteps(run).some((s) => doOf(s) === 'race');
    const job = (split && jobs.filter((j) => j.changes?.length).at(-1)) || jobs.at(-1);
    const lookBtn = { key: 'look', text: '看改动', off: !!busy || !job, go: () => look(run, job) };
    const dropBtn = {
      key: 'discard', text: busy === 'discard' ? '正在清…' : '不要', cls: 'danger',
      busy: busy === 'discard', off: busy === 'adopt', go: () => discard(run),
    };
    if (run.status === 'done') {
      const list = (told || run.receipt?.look || ['验收单没算出来']).map(words).filter(Boolean);
      const must = list.length > 0 && !seen;
      // 点名的验收命令都过了，先告诉用户。后台说后来又变过的不算：过的是变之前的那份
      const { passed, total } = run.receipt?.checks || {};
      const ask = !told && total > 0 && passed === total ? '自动验收过了。收之前，这几处还要你看一眼：' : '收之前，这几处要你看一眼：';
      const drop = dropText(run);
      // 做好的单挑：不放心就补一份来比，这份不用重做
      const can = enabled && run.canMatch && host.compare;
      const past = window.trackView?.say(job?.odds); // 同样大小的活以前怎么样，有数就先说它
      const doubt = can || past
        ? {
          call: past?.call || '', head: past?.head || '不放心？', say: past?.text || `这份不用重做，再补一份来比。${host.soloSaid(run.project)}`,
          btn: can ? { key: 'compare', text: past?.call === 'take' ? '还是想比比' : '再来一份比比', off: !!busy, go: () => host.compare(run) } : null,
        }
        : null;
      return {
        id, job: job?.id, error, list, mark: must ? 'warn' : 'ok', more: drop && `收下以后，${drop}。`, doubt,
        say: !list.length ? '验收都过了，可以直接收下' : must ? ask : '改动看过了，这几处没问题就收下：',
        btns: [
          { ...lookBtn, cls: must ? 'primary' : '' },
          {
            key: 'adopt', text: busy === 'adopt' ? '正在收…' : '收下', cls: must ? '' : 'primary',
            busy: busy === 'adopt', off: must || busy === 'discard', tip: must ? '先看一眼改动' : '', go: () => adopt(run),
          },
          dropBtn,
        ],
      };
    }
    // 停在半路、被停掉的
    const bare = leftNothing(run, jobs);
    return {
      id, job: job?.id, error, say: bare ? '没走完，也没留下改动。' : '没走完，写好的还留着。',
      more: `想接着做，跟${pmName()}说一声。`, btns: bare ? again : [lookBtn, dropBtn],
    };
  }

  function btnEl(b, beside) {
    const btn = h('button', {
      class: `btn ${b.cls || ''}`.trim(), type: 'button', 'data-fold': `act:${b.key}`,
      disabled: !!b.off, 'aria-disabled': b.busy ? 'true' : null, // 正在做的不用 disabled，键盘焦点才留得住
      'aria-describedby': !b.off ? null : b.tip ? 'fmActTip' : beside ? 'fmActSay' : null,
      text: b.text, onclick: () => !b.off && !b.busy && b.go(),
    });
    return b.tip ? h('span', { class: 'fm-acts-tip' }, btn, h('span', { id: 'fmActTip', text: b.tip })) : btn;
  }
  function paint(v) {
    const say = h('p', { class: 'fm-acts-say', id: 'fmActSay', tabindex: '-1' }, v.mark ? markEl(v.mark) : null, v.beside ? v.say : h('b', { text: v.say }));
    const btns = v.btns.map((b) => btnEl(b, v.beside));
    return [
      v.beside ? h('div', { class: 'fm-acts-row' }, btns, say) : say,
      v.list?.length ? h('ul', { class: 'run-look' }, v.list.map((x) => h('li', { text: x }))) : null,
      !v.beside && btns.length ? h('div', { class: 'fm-acts-row' }, btns) : null,
      v.doubt ? h('div', { class: 'fm-doubt' }, h('p', {}, h('b', { class: v.doubt.call ? `tk-call ${v.doubt.call}` : null, text: v.doubt.head }), v.doubt.say), v.doubt.btn ? btnEl(v.doubt.btn) : null) : null,
      v.more ? h('p', { text: v.more }) : null,
      v.error ? h('p', { class: 'form-error', role: 'alert', text: v.error }) : null,
    ];
  }
  const sayEl = () => bar?.querySelector('.fm-acts-say');
  function draw(el, stage) {
    bar = el;
    const id = stage.run?.id || '';
    if (at !== id) {
      at = id;
      seen = '';
    }
    const v = viewOf(stage);
    el.hidden = !v.say;
    const held = el.contains(document.activeElement);
    host.put(el, v, () => paint(v));
    // 按钮没了、点不了了（开打了、收下了）：键盘焦点落到写结果的那句上，不丢
    if (held && !el.contains(document.activeElement)) sayEl()?.focus({ preventScroll: true });
  }
  // 弹窗开着的时候这一条可能重画过，原来的按钮已经不在了：关掉以后焦点放回新的那个
  function back(key) {
    const on = document.activeElement;
    if (on && on !== document.body && on.isConnected) return;
    const btn = bar?.querySelector(`[data-fold="act:${key}"]`);
    (btn && !btn.disabled ? btn : sayEl())?.focus({ preventScroll: true });
  }

  async function sure(id, key, ...text) {
    if (asking || did.get(id)?.busy) return false;
    asking = true;
    const yes = await confirmDlg(...text);
    asking = false;
    back(key);
    return yes;
  }
  // done：做成了记什么。动手之前先把台上定在这一局，别的局这时开跑也不把它换下去
  async function act(run, kind, body, done) {
    const { id } = run;
    if (did.get(id)?.busy) return;
    host.pin(run);
    note(id, { busy: kind, error: '' });
    let told = '';
    let bad = false;
    try {
      const { message } = await api(`/api/runs/${enc(id)}/${kind}`, { method: 'POST', body });
      told = words(message);
      note(id, { busy: '', ...done(told) });
    } catch (e) {
      const { look: must, outcome } = e.data || {};
      told = e.message;
      bad = !outcome;
      if (must && at === id) seen = ''; // 后台说还要看，就重新看
      note(id, { busy: '', ...(outcome ? { outcome, said: told } : { error: told, during: run.status, ...(must ? { look: must } : {}) }) });
    }
    if (told && (page !== 'formations' || at !== id)) toast(told, bad, 6000); // 已经去看别的了，用提示条说一声
    host.reload();
    refresh();
  }
  // 问的时候写上是哪一局：点下去的时候台上可能刚好换了一局
  const which = (run) => (words(run.taskTitle) ? `任务：${firstLine(run.taskTitle, 40)}` : `项目：${words(run.project)}`);
  async function stop(run) {
    if (!(await sure(run.id, 'stop', '停下这一局？', `${which(run)}\n已经写好的会留着，这一局不会接着走。`, '停下'))) return;
    act(run, 'stop', undefined, (told) => ({ stopped: told || STOPPING }));
  }
  // 看过的带上看的是哪份：后来又变过的，后台会让重新看
  const adopt = (run) => act(run, 'adopt', seen ? { seen } : {}, (told) => ({ outcome: 'adopted', said: told }));
  async function discard(run) {
    if (!(await sure(run.id, 'discard', '不要这一局的改动？', `${which(run)}\n改动会丢掉，找不回来，任务还在。`, '不要了', true))) return;
    act(run, 'discard', undefined, (told) => ({ outcome: 'discarded', said: told }));
  }
  async function look(run, job) {
    host.pin(run);
    const shown = showDiff(job);
    $('diffDlg').addEventListener('close', () => back('look'), { once: true });
    const tree = await shown;
    if (!tree || at !== run.id) return; // 没读到、没等读完就关了，不算看过
    seen = tree;
    note(run.id, { error: '' });
  }

  // ---------- 「让它自己跑测试」的开关 ----------
  // 跟着项目走，开一次以后都这样。打开之前先就地说清它能做什么，再点一次才真的打开；关掉不用再问。
  // canRun 是它能跑哪几条：登记成不加保护的（open）它不跑
  const canRun = ({ names, open }) => (names || []).filter((n) => !(open || []).includes(n));
  const runsSelf = (checks) => !!checks?.self && canRun(checks).length > 0;

  // id 是编号的开头，live 弹窗还开着没有，saved 存好了，把后台回来的 checks 交出去
  function selfCheck({ id, live, saved }) {
    let project = '';
    let checks = null; // 没登记过验收命令、老后台没有这个开关的是空的，整块不出现
    let asking = false; // 说明展开着，等他再点一次
    let unsafe = false; // 后台说了这台电脑没有保护，以它为准
    let busy = ''; // 正在开是 on，正在关是 off
    let error = '';

    const input = h('input', { type: 'checkbox', role: 'switch', 'aria-labelledby': `${id}Self`, 'aria-describedby': `${id}SelfHint`, onchange: flip });
    const hint = h('span', { class: 'st-hint', id: `${id}SelfHint` });
    const row = h(
      'div',
      { class: 'st-row first' },
      h('div', { class: 'st-info' }, h('span', { class: 'st-label', id: `${id}Self`, text: '让它自己跑测试' }), hint),
      h('label', { class: 'st-switch' }, input, h('span', { class: 'st-track', 'aria-hidden': 'true' })),
    );
    const more = h('div');
    const el = h('div', { class: 'fm-self', hidden: true });
    const bare = () => unsafe || checks.shield !== 'mac';

    function askEl() {
      const [title, rest, yes] = bare()
        ? ['这台电脑上没有保护', '可是测试里跑的是 AI 刚写的代码，在这台电脑上没有东西拦着它：它能动你的文件，也能上网。信得过这个项目再打开。', '我知道了，打开']
        : ['', '跑的时候关在它自己那份副本里：改不了别的文件，读不到你的密钥，也上不了网。写完以后我们照样再验一遍。', '打开'];
      return h(
        'div',
        { class: `fm-self-ask${title ? ' warn' : ''}`, role: 'group', tabindex: '-1', 'data-fold': 'self:ask', 'aria-label': title || '让它自己跑测试', 'aria-describedby': `${id}SelfSay` },
        title ? h('b', { text: title }) : null,
        h('p', { id: `${id}SelfSay`, text: `它只能跑你登记过的这几条：${canRun(checks).join('、')}。${rest}${checks.auto ? '' : '自动验收也会一起打开。'}` }),
        h(
          'div',
          { class: 'fm-acts-row' },
          h('button', { class: 'btn small', type: 'button', 'data-fold': 'self:no', disabled: !!busy, text: '先不开', onclick: flip }),
          // 正在存的不用 disabled，键盘焦点才留得住
          h('button', { class: `btn small ${title ? 'danger' : 'primary'}`, type: 'button', 'data-fold': 'self:yes', 'aria-disabled': busy ? 'true' : null, text: busy ? '正在打开…' : yes, onclick: () => save(true) }),
        ),
      );
    }
    // 开关那一行一直是同一个，不重画：键盘焦点还在上面
    function paint() {
      const on = runsSelf(checks);
      input.checked = on;
      input.disabled = !canRun(checks).length;
      hint.textContent = input.disabled ? '登记的测试都是不加保护的，它不能自己跑。'
        : busy === 'off' ? '正在关…'
          : on ? '写的时候就能跑测试，一张单最多 10 次。这个项目以后都这样，随时能关。' : '写的时候就能跑测试，没过接着改。';
      keepFold(more, () => fill(more, asking ? askEl() : null, error ? h('p', { class: 'form-error', role: 'alert', text: error }) : null));
    }
    // 点开关、点「先不开」。存好了开关才动，没存上就还是原来的样子
    function flip() {
      const on = runsSelf(checks);
      input.checked = on;
      if (busy || input.disabled) return;
      if (on) {
        save(false);
        return;
      }
      asking = !asking;
      error = '';
      paint();
      (asking ? more.querySelector('.fm-self-ask') : input).focus();
    }
    async function save(on) {
      if (busy) return;
      const name = project;
      const body = { project: name, on, ...(on && bare() ? { unprotected: true } : {}) };
      busy = on ? 'on' : 'off';
      error = '';
      paint();
      let next = null;
      try {
        next = (await api('/api/projects/self-check', { method: 'POST', body })).checks;
        asking = false;
      } catch (e) {
        if (e.data?.needOk) unsafe = true;
        if (live() && checks && name === project) error = e.message;
        else toast(`「${name}」的开关没存上：${e.message}`, true, 6000); // 已经关了弹窗、换了项目
      }
      busy = '';
      const held = more.contains(document.activeElement);
      if (next) saved(name, next);
      if (!checks) return;
      paint();
      if (held && !more.contains(document.activeElement)) input.focus({ preventScroll: true }); // 说明收起来了，焦点回到开关上
    }

    return {
      el,
      show(name, next) {
        const has = typeof next?.self === 'boolean' && !!next.names?.length;
        if (name !== project || !has || runsSelf(next)) {
          asking = false;
          error = '';
        }
        project = name;
        checks = has ? next : null;
        if (el.hidden === has) {
          el.hidden = !has;
          fill(el, has ? [row, more] : []);
        }
        if (has) paint();
      },
    };
  }

  // ---------- 「开打」弹窗 ----------
  // 能挑的是能选「怎么做」的任务（canPickHow，和任务面板同一个规则），还没开工的排前面
  const ORDER = ['todo', 'blocked', 'doing', 'review'];
  const DOES = { write: '写代码', review: '审查', read: '只看' };
  // 谁上、哪一家，一人一行；没按「最好」来的，底下说一句
  function seatEl(s, i, all) {
    const { name, engine, model, queued } = s.cast || {};
    return h(
      'li',
      {},
      all.length > 1 && words(s.name) ? h('b', { text: words(s.name) }) : null,
      DOES[s.does] ? h('span', { text: `${DOES[s.does]}${s.clones ? '，带分身' : ''}` }) : null,
      h('b', { text: words(name) || '没有人能上' }),
      ENGINE_NAME[engine] ? h('span', { class: 'fm-engine', title: prettyModel(model) || null, style: { '--eng': ENGINE_COLOR[engine] }, text: ENGINE_NAME[engine] }) : null,
      queued ? h('span', { text: '要先排队' }) : null,
      words(s.note) ? h('small', { text: words(s.note) }) : null,
    );
  }
  let now = null; // 开着的是哪一次。关掉再开就不是同一次，晚到的结果不认
  // closed 是关掉以后做什么：键盘焦点放回原来的按钮
  function wire(dlg, closed) {
    // 按 Esc 和点「取消」一样，派活单改过要先问。输入法里按的不算
    dlg.addEventListener('keydown', (e) => {
      if (e.key !== 'Escape' || e.isComposing || e.keyCode === 229) return;
      e.preventDefault();
      now?.leave();
    });
    dlg.addEventListener('cancel', (e) => {
      e.preventDefault();
      now?.leave();
    });
    dlg.addEventListener('close', () => {
      if (dlg.open) return; // 关掉马上又开了，这是上一次的
      if (now?.dlg === dlg) now = null;
      closed();
    });
  }
  wire($('formationDlg'), () => back('open'));

  function openDlg(name, plan) {
    openJob($('formationDlg'), { id: 'fmDlg', title: `按「${name}」开打`, ...jobOf(name, plan) });
  }
  // 开一局要的那几样。「先单挑」（formation-match.js）也用这一份
  function jobOf(name, plan) {
    return {
      none: '还没有项目。先建一个，加上要做的任务，再回来开打。',
      name, go: ['开打', '正在开…'], quit: '先不开了？', told: '开打了。',
      url: (project, task) => `/api/runs/draft?project=${enc(project)}&task=${enc(task.id)}&formation=${enc(name)}`,
      path: '/api/runs', more: () => ({ formation: name }),
      loops: () => (plan.steps.some((s) => s.do === 'check') ? name : ''),
      tip: (task) => (['doing', 'review'].includes(task?.status) ? '这件已经开工了。只记着的话，这次不变，下次再派才照着走。'
        : task?.status === 'blocked' && task.jobs?.length ? `这件之前做到一半停了。只记着的话，要跟${pmName()}说一声，让它重新开。`
          : `「开打」马上开始。「只记着」现在不花额度，以后派这件活就按「${name}」来。`),
      show: (id) => host.show(id, name),
    };
  }

  // 挑项目、挑任务、改派活单、「更多」，再发出去。it 是「开打」和「比一比」各自不一样的：
  // id 标题和原因的编号，title 标题，none 还没有项目时说什么，name 「只记着」记哪个阵型（没有就不放这个按钮），go 按钮平时和正在发时的字，
  // quit 改过又要关时问什么，told 开好了说什么，url 草稿的地址（阵型还没挑齐时是空的，先说 hold 那句），path、more 发到哪、另外带什么，
  // loops 靠验收命令判对错的是哪个阵型，each 「最多花多少」前面加的字，tip 按钮上面那句提示，show 开好的放上台，
  // top、foot 各放一块自己的（有 foot 的，「让它自己跑测试」跟在它下面，没有的放在「更多」里验收命令下面），drawn 有变化时跟着画。
  // set 是任务已经定好了的（拿做好的那一份来比）：回 { project, task }，不挑任务、不改派活单，只问还要再花多少。
  // 回两个：again 换了阵型，再问一次草稿；swap 关掉这个、换开另一个，派活单改过的先问
  function openJob(dlg, it) {
    const me = (now = { dlg, leave });
    const none = !S.projects.length;
    let project = currentProject()?.name || '';
    let tasks = null; // null 是还没读到
    let failed = '';
    let task = null;
    let draft = null; // null 是还没读到
    let stale = false; // 阵型换过，手上的草稿还是照原来那两个算的
    let filled = ''; // 填好的派活单，和框里的不一样就是改过
    let boxes = []; // 验收命令：[名字, 勾选框]
    let drew = ''; // 「更多」里画的是哪一份：没变就不重画，改过的勾和数字还在
    let btns = [];
    let turn = 0; // 换了项目或任务就加一，晚到的结果认得出
    let busy = ''; // 正在开是 open，正在记是 save
    let sent = 0; // busy 的是哪一次（turn）点的：换去看别的任务了，就不是眼前这件
    if (it.set) ({ project, task } = it.set());
    const still = (mine) => now === me && mine === turn;
    const sending = () => !!busy && sent === turn;
    const edited = () => !!draft && !sending() && brief.value !== filled; // 正在发的字已经交上去了，不算

    const empty = (text, ...more) => h('p', { class: 'fm-empty' }, text, ...more);
    const retry = (run) => h('button', { class: 'link', type: 'button', text: '重试', onclick: () => run() });
    const select = h(
      'select',
      { onchange: swap },
      project ? null : h('option', { value: '', text: '先选一个项目' }),
      S.projects.map((p) => h('option', { value: p.name, text: p.name, selected: p.name === project })),
    );
    const list = h('div', { class: 'field' });
    const wait = h('div', { class: 'field' });
    const brief = h('textarea', { rows: '8' });
    const who = h('div', { class: 'field' });
    const most = h('input', { type: 'number', min: '0', step: 'any', inputmode: 'decimal', oninput: () => drawn() });
    const cmds = h('div', { class: 'field' });
    const own = selfCheck({ id: it.id, live: () => now === me, saved: ownSaved });
    const extra = h(
      'div',
      { class: 'fs-body' },
      it.set ? null : cmds,
      it.foot ? null : own.el,
      h('label', { class: 'field' }, h('span', { text: `${it.each || ''}最多花多少（单位是万），到了就停` }), most),
    );
    const more = h(
      'details',
      // 它在弹窗最下面，展开了要滚到看得见
      { class: 'fold-sect fm-more', ontoggle: () => more.open && extra.scrollIntoView?.({ block: 'nearest' }) },
      h('summary', { class: 'fold-h' }, h('span', { text: it.set ? '更多：最多花多少' : '更多：验收命令、最多花多少' }), icon('chev', 'i fold-chev')),
      extra,
    );
    const work = h('div', {}, it.set ? null : [who, h('label', { class: 'field' }, h('span', { text: '派活单（写清要做什么，可以改）' }), brief)], more);
    const why = h('div', { class: 'warn', id: `${it.id}Why` });
    const tip = h('p', { class: 'fm-note' });
    const said = h('p', { role: 'alert' });
    const keep = h('button', { class: 'btn', type: 'button', onclick: save });
    const go = h('button', { class: 'btn primary', type: 'button', 'aria-describedby': `${it.id}Why`, onclick: start });

    function tell(text, bad = true) {
      said.className = bad ? 'form-error' : 'fm-note';
      said.textContent = text;
    }
    // 做完了怎样：弹窗还开着，底下的提示条看不见，就写在弹窗里
    const report = (text, bad, ms) => (now === me ? tell(text, bad) : toast(text, bad, ms));
    // 没做成：已经换去看别的了，说清是哪一件（what）。403 是中控重开过，这一页用不了了，框里的字要先拿出来
    function explain(e, mine, what) {
      const text = !still(mine) ? `${what}：${e.message}`
        : e.status === 403 ? '后台刚重启过。先把派活单复制出来，再刷新这一页。' : e.message;
      report(text, true, 6000);
    }
    function shut() {
      now = null;
      dlg.close();
    }

    // 只换按钮和提示的样子，不重画：列表滚到哪、键盘焦点在哪都不动
    function sync() {
      btns.forEach((b, i) => {
        b.classList.toggle('on', tasks[i] === task);
        b.setAttribute('aria-pressed', String(tasks[i] === task));
      });
      for (const [b, kind, text, doing, ok] of [[go, 'open', ...it.go, !!draft?.ok && !stale], [keep, 'save', '只记着，先不开', '正在记…', !!task]]) {
        const on = busy === kind && sending();
        b.textContent = on ? doing : text;
        b.disabled = busy ? !on : !ok;
        // 正在做的不变灰，键盘焦点才留得住；多点几下也只发一次
        if (on) b.setAttribute('aria-disabled', 'true');
        else b.removeAttribute('aria-disabled');
      }
      brief.readOnly = sending();
      tip.textContent = busy && !sending() ? `刚才那件还在${busy === 'open' ? '开' : '记'}，等它好了再点。` : it.tip(task, stale ? null : draft);
      drawn();
    }
    function drawn() {
      const max = cap();
      it.drawn?.({ project, draft: stale ? null : draft, busy: !!busy, max: max > 0 ? max : draft?.maxTokens, self: runsSelf(draft?.checks) });
    }
    function drawTasks() {
      btns = (tasks || []).map((t) => h(
        'button',
        { type: 'button', onclick: () => pick(t) },
        h('b', { text: t.title }),
        h('span', { text: [TASK_ST[t.status], whoLabel(t.who), t.formation ? `现在是${t.formation}` : ''].filter(Boolean).join(' · ') }),
      ));
      const body = !project ? empty('先在上面选一个项目。')
        : failed ? empty(`没读到任务：${failed} `, retry(read))
          : !tasks ? empty('读取中…')
            : !tasks.length ? empty(`「${project}」里没有能用的任务：要还没做完、负责人是写代码的职位。先在任务图里加一件，或者换个项目。`)
              : h('div', { class: 'how-pick fm-tasks', role: 'group', 'aria-label': '哪件任务' }, btns);
      fill(list, h('span', { text: '哪件任务' }), body);
      sync();
    }
    // 验收命令那几个勾。was 是重画之前勾没勾：取消过的不要又勾回来
    function drawChecks(was) {
      const { auto, names = [] } = draft.checks || {};
      boxes = names.map((n) => {
        const el = h('input', { type: 'checkbox', disabled: !auto });
        el.checked = !!auto && was?.get(n) !== false;
        return [n, el];
      });
      fill(
        cmds,
        h('span', { text: '验收命令（打勾的，走完自动跑）' }),
        names.length
          ? h('div', { class: 'deps', role: 'group', 'aria-label': '验收命令' }, boxes.map(([n, el]) => h('label', {}, el, h('span', { text: n }))))
          : null,
        h('p', { class: 'fm-note', text: !names.length ? '这个项目还没登记验收命令，走完要你自己看。' : auto ? '' : '这个项目没打开自动验收，走完不会自己跑，要你自己看。' }),
      );
    }
    const formOf = () => JSON.stringify([draft?.seats, draft?.checks, draft?.maxTokens]);
    // 派活单、谁上、「更多」。bad 是没读到的原因
    function drawDraft(bad = '') {
      wait.hidden = !task || (!!draft && !bad);
      work.hidden = !draft;
      why.textContent = stale ? '' : words(draft?.why);
      why.hidden = !why.textContent;
      fill(wait, wait.hidden ? null : bad ? empty(`没读到派活单：${bad} `, retry(again)) : empty(!it.url(project, task) ? it.hold : it.set ? '正在算还要再花多少…' : '正在准备派活单…'));
      if (!it.set) own.show(project, draft?.checks); // 这份照做好的那份来，这里开关不了
      const form = formOf();
      if (draft && form !== drew) {
        drew = form;
        const { maxTokens } = draft;
        const seats = (Array.isArray(draft.seats) ? draft.seats : []).filter(Boolean);
        who.hidden = !seats.length;
        fill(who, h('span', { text: '谁上' }), h('ul', { class: 'fm-seats', 'aria-label': '谁上' }, seats.map(seatEl)));
        most.value = Number(maxTokens) > 0 ? String(maxTokens / 10000) : '';
        drawChecks();
      }
      sync();
    }
    // 「让它自己跑测试」存好了：只换验收命令那一块，改过的派活单、取消过的勾、填过的上限都不动
    function ownSaved(name, checks) {
      if (now !== me || name !== project) return;
      if (!draft || stale) {
        again(); // 正在读的那份可能是动开关之前的
        return;
      }
      const was = new Map(draft.checks?.auto ? boxes.map(([n, el]) => [n, el.checked]) : []);
      draft = { ...draft, checks };
      drew = formOf();
      drawChecks(was);
      drawDraft();
      reask();
    }
    // 自动验收跟着打开了，原来开不了的可能就能开了（比如循环）：再问一次能不能开、要提醒什么，别的不动
    async function reask() {
      const mine = turn;
      try {
        const { ok, why: text } = await api(it.url(project, task));
        if (!still(mine)) return;
        draft = { ...draft, ok, why: text };
        drawDraft();
      } catch {} // 没问到就照旧，真开的时候后台还会再看一遍
    }

    async function read() {
      const mine = ++turn;
      tasks = task = draft = null;
      drew = failed = '';
      tell('');
      drawTasks();
      drawDraft();
      if (!project) return;
      try {
        const d = await api(`/api/projects/${enc(project)}/tasks`);
        if (!still(mine)) return;
        tasks = (d.tasks || []).filter((t) => canPickHow(t.who, t.status)).sort((a, b) => ORDER.indexOf(a.status) - ORDER.indexOf(b.status));
      } catch (e) {
        if (!still(mine)) return;
        failed = e.message;
      }
      drawTasks();
    }
    // held：只换了阵型，任务没换。手上这份先留着，改过的字不冲掉
    async function readDraft(held = false) {
      const mine = ++turn;
      if (!held) {
        draft = null;
        drew = '';
      }
      stale = true;
      tell('');
      drawDraft();
      const url = it.url(project, task);
      if (!url) return;
      try {
        const d = await api(url);
        if (!still(mine)) return;
        const typed = held && edited() ? brief.value : null;
        draft = d;
        stale = false;
        brief.value = d.brief ?? '';
        filled = brief.value; // 输入框会把换行统一成一种，要和它比，不然没动过也算改过
        if (typed !== null) brief.value = typed;
      } catch (e) {
        if (still(mine)) drawDraft(e.message);
        return;
      }
      drawDraft();
      if (!held && !it.set) work.scrollIntoView?.({ block: 'nearest' }); // 窗口矮的时候它在列表下面，看不见
    }
    function again() {
      if (now !== me) return;
      if (it.set) ({ project, task } = it.set());
      if (task) readDraft(!!draft);
      else sync();
    }

    // 派活单改过，换掉、关掉之前先问一句
    const lose = (title, ok) => confirmDlg(title, '派活单改过，刚才改的字会丢掉。', ok, true);
    async function pick(t) {
      if (t === task) return;
      if (edited() && !(await lose('换一件任务？', '丢掉，换'))) return;
      if (now !== me) return;
      task = t;
      readDraft();
    }
    async function swap() {
      const next = select.value;
      if (edited() && !(await lose('换一个项目？', '丢掉，换'))) {
        select.value = project;
        return;
      }
      if (now !== me) return;
      project = next;
      read();
    }
    async function leave(next) {
      if (edited() && !(await lose(it.quit, '丢掉，关掉'))) return;
      if (now !== me) return;
      shut();
      next?.();
    }

    // 只记着：把选中的阵型写进这件任务的 formation，不开局
    async function save() {
      if (busy || !task) return;
      if (edited() && !(await lose('只记怎么做？', '丢掉，只记着'))) return;
      if (busy || now !== me) return;
      const mine = turn;
      const { id } = task;
      const title = firstLine(task.title, 24);
      busy = 'save';
      sent = mine;
      tell('');
      sync();
      try {
        await api(`/api/projects/${enc(project)}/tasks/${enc(id)}`, { method: 'POST', body: { formation: it.name } });
        if (still(mine)) shut();
        report(`「${title}」定好了：${it.name}`, false);
        refresh();
      } catch (e) {
        explain(e, mine, `「${title}」没记上`);
      }
      busy = '';
      sync();
    }

    // 最多花多少，按「万」填的。空着就照设置里的，填得不对是 NaN
    function cap() {
      const text = String(most.value).trim();
      if (!text && !most.validity?.badInput) return null;
      return Math.round(Number(text || NaN) * 10000);
    }
    // 别的对话正在做这件：先问，答应了带 take 再发一次
    async function send(body, mine) {
      try {
        return await api(it.path, { method: 'POST', body });
      } catch (e) {
        if (!e.data?.canTake || !still(mine) || !(await confirmDlg('接手来开？', e.message, '接手来开'))) throw e;
        return api(it.path, { method: 'POST', body: { ...body, take: true } });
      }
    }
    async function start() {
      if (busy || stale || !draft?.ok) return;
      const max = cap();
      if (max !== null && !(max > 0)) {
        more.open = true;
        most.focus();
        return tell('最多花多少要填大于 0 的数，单位是万。');
      }
      // 循环靠验收命令判对错，一条都不留就没法走；别的阵型可以不自动验
      const picked = boxes.filter(([, el]) => el.checked).map(([n]) => n);
      const loops = it.loops();
      if (loops && boxes.length && !picked.length) {
        more.open = true;
        boxes[0][1].focus();
        return tell(`「${loops}」靠验收命令判对错，至少留一条。`);
      }
      const mine = turn;
      const title = firstLine(task.title, 24);
      const body = {
        ...(it.set ? it.more() : { project, task: task.id, ...it.more(), brief: brief.value }),
        ...(max ? { maxTokens: max } : {}),
        ...(boxes.length && !it.set ? { checks: picked } : {}),
      };
      busy = 'open';
      sent = mine;
      tell('');
      sync();
      try {
        const { id, notes = [] } = await send(body, mine);
        if (still(mine)) {
          shut();
          it.show(id);
        } else host.reload();
        report([`「${title}」${it.told}`, ...notes].join(''), false, notes.length ? 8000 : 0);
        refresh();
      } catch (e) {
        const { running } = e.data || {};
        if (running && still(mine)) {
          shut();
          it.show(running);
          report(e.message, false, 6000);
        } else explain(e, mine, `「${title}」没开成`);
      }
      busy = '';
      sync();
    }

    fill(dlg, h(
      'div',
      { class: 'dlg' },
      h('h3', { id: `${it.id}Title`, text: it.title }),
      h(
        'div',
        { class: 'fm-dlg-body' },
        none
          ? h('p', { class: 'dlg-text', text: it.none })
          : [it.top, ...(it.set ? [] : [h('label', { class: 'field' }, h('span', { text: '哪个项目' }), select), list]), wait, work],
      ),
      h(
        'div',
        { class: 'fm-dlg-foot' },
        none ? null : [it.foot, it.foot ? own.el : null, why, tip, said],
        h(
          'div',
          { class: 'dlg-actions' },
          h('button', { class: 'btn', type: 'button', text: '取消', onclick: () => leave() }),
          none
            ? h('button', {
              class: 'btn primary', type: 'button', text: '新建项目',
              onclick: () => {
                shut();
                openNewProject();
              },
            })
            : [it.name ? keep : null, go],
        ),
      ),
    ));
    dlg.showModal();
    if (!none) (it.set ? again : read)();
    return { again, swap: leave };
  }

  return {
    draw,
    wire,
    openJob,
    jobOf,
    reset() {
      at = '';
    },
  };
};
