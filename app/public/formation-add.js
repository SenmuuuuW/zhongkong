'use strict';
// 「加一个阵型」弹窗：拖进或选一个 .md 文件，也能把字贴进来 → 先查一遍 → 写错的行标出来，就地改了再查 → 看懂了，把整份原文看一遍 → 加进来。
// 自己加的那几个，「看原文」也用这个弹窗。查和加都在后台（/api/formations/check、add），哪一行不对、该怎么写都是它说的。
// 另一页是「挂一套外面的」：粘一个 GitHub 地址，后台（/api/packs）只拿它的技能和分身，装好自动多一个阵型，能马上和单挑比一场。
// 文件里的字是别人写的，一律当纯文字放，不能当网页代码。写到一半关掉，再打开字还在。

// host 是 formations.js 给的：added(name) 加好了，选中它；reload 重新读；match(name) 拿它和单挑比一场，没有就不放「挂一套外面的」那一页
window.formationAdd = (host) => {
  const { num, words } = window.runsView;
  const GUIDE = `https://github.com/SenmuuuuW/zhongkong/blob/main/${encodeURIComponent('投稿阵型.md')}`;
  const MAX = 200 * 1024; // 一份阵型就几十行字，比这个大的多半选错了文件
  const dlg = $('formationAddDlg');

  let step = 'put'; // put 放文件、贴字；fix 改错的行；ok 看懂了，看一遍原文；view 只看原文；pack 粘外面那套的地址；packed 装好了
  let text = ''; // 现在这份
  let typed = false; // 有没有自己敲过字：换成别的文件之前要先问
  let fix = null; // 改错：lines 查的那份一行一行的字，edits 改过的行，errors 哪几行不对
  let shown = null; // 只看原文：{ name, text }，text 是 null 就是还没读到
  let from = ''; // 外面那套的地址
  let same = false; // 装过同名的：再点一次才换成新的
  let got = null; // 装好了什么
  let busy = ''; // 正在查是 check，正在加是 add，正在装是 pack
  let said = ''; // 没做成的原因
  let turn = 0; // 又查了一次、关掉了就加一，晚到的结果认得出

  // Windows 上存的文件换行不一样，开头还可能多一个看不见的记号
  const tidy = (s) => String(s ?? '').replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
  const fixed = () => fix.lines.map((line, i) => fix.edits.get(i) ?? line).join('\n');
  const why = (e) => (e.status === 403 ? '后台刚重启过。先把字复制出来，再刷新这一页。' : e.message);
  function tell(t, focus) {
    said = t;
    draw(focus);
  }

  // ---------- 查、加 ----------
  // 看懂了去看原文，没看懂去改。加的时候也会没看懂（比如刚好重名了），一样回来改
  function judge(d) {
    if (d?.ok) {
      step = 'ok';
      return '.fa-lines';
    }
    const errors = (Array.isArray(d?.errors) ? d.errors : []).filter((e) => words(e?.text));
    if (!errors.length) said = '没看懂这份阵型。对照「怎么写」再看看。';
    fix = { lines: text.split('\n'), edits: new Map(), errors };
    step = 'fix';
    return '.fa-fix';
  }
  async function check() {
    if (busy) return;
    if (step === 'fix') text = fixed();
    if (!text.trim()) return tell('先放一个文件，或者把字贴进来。', '.fa-text');
    const mine = ++turn;
    busy = 'check';
    said = '';
    draw();
    let focus = '';
    try {
      const d = await api('/api/formations/check', { method: 'POST', body: { text } });
      if (mine !== turn) return;
      focus = judge(d);
    } catch (e) {
      if (mine !== turn) return;
      said = why(e);
    }
    busy = '';
    draw(focus);
  }
  async function add() {
    if (busy) return;
    busy = 'add';
    said = '';
    draw();
    try {
      const d = await api('/api/formations/add', { method: 'POST', body: { text } });
      busy = '';
      if (d?.ok) {
        const name = words(d.formation?.name);
        text = '';
        typed = false;
        step = 'put';
        if (dlg.open) dlg.close();
        toast(`「${name}」加进来了，挑件任务试试`);
        return host.added(name);
      }
      const focus = judge(d);
      if (dlg.open) return draw(focus);
      text = fixed();
      step = 'put';
      toast('阵型没加进来，有几行要改。打开「加一个阵型」再查一次。', true, 6000);
    } catch (e) {
      busy = '';
      if (dlg.open) tell(why(e));
      else toast(`阵型没加进来：${why(e)}`, true, 6000);
    }
  }

  // ---------- 挂一套外面的 ----------
  // 要先下载，可能等上一两分钟：关掉弹窗也照装，装好了用提示条说一声
  async function attach() {
    if (busy) return;
    if (!from.trim()) return tell('先把 GitHub 地址粘进来。', '.fa-from');
    busy = 'pack';
    said = '';
    draw();
    let focus = '';
    try {
      const d = await api('/api/packs', { method: 'POST', body: { from: from.trim(), ...(same ? { replace: true } : {}) } });
      const name = words(d.formation) || words(d.name);
      from = '';
      same = false;
      host.reload();
      if (dlg.open && step === 'pack') {
        got = { ...d, name };
        step = 'packed';
        focus = '.fa-got';
      } else toast(`「${name}」装好了，在阵型里能选到`);
    } catch (e) {
      same = e.data?.canReplace === true; // 网络不通、地址不对也是 409，只有真的装过同名的才能问要不要换
      if (dlg.open && step === 'pack') said = e.message;
      else toast(`没装上：${e.message}`, true, 6000);
    }
    busy = '';
    if (dlg.open) draw(focus);
  }
  function packEls() {
    const box = h('input', {
      class: 'fa-from', type: 'text', inputmode: 'url', autocomplete: 'off', spellcheck: 'false', placeholder: 'https://github.com/…', 'data-fold': 'fa:from',
      oninput: () => {
        from = box.value;
        if (!same) return;
        same = false; // 换了个地址，就不是刚才那套了
        tell('');
      },
      onkeydown: (e) => {
        if (e.key !== 'Enter' || e.isComposing || e.keyCode === 229) return;
        e.preventDefault();
        attach();
      },
    });
    box.value = from;
    box.readOnly = !!busy;
    return [
      h('label', { class: 'field' }, h('span', { text: 'GitHub 地址' }), box),
      h('p', { class: 'fm-note', text: '只拿它的技能和分身，钩子和脚本不带，不会动你电脑上的 Claude Code。' }),
    ];
  }
  function gotEls() {
    const dropped = (Array.isArray(got.dropped) ? got.dropped : []).map(words).filter(Boolean).join('、');
    const rows = [
      ['技能', num(got.skills) ? `${got.skills} 个` : '没有'], ['分身', num(got.agents) ? `${got.agents} 个` : '没有'],
      ['没带的', dropped], ['许可', words(got.license) || '它没写'],
    ].filter(([, t]) => t);
    return [
      h('p', { class: 'dlg-text fa-got', tabindex: '-1' }, h('b', { text: `「${got.name}」装好了` }), words(got.version) ? `，版本 ${words(got.version)}。` : '。', '现在它也是一种阵型。'),
      h('dl', { class: 'fm-why fa-facts' }, rows.map(([label, t]) => h('div', {}, h('dt', { text: label }), h('dd', { text: t })))),
      words(got.note) ? h('p', { class: 'dlg-text', text: words(got.note) }) : null, // 比如用户改过的同名阵型留着没动
    ];
  }

  // ---------- 放文件 ----------
  async function take(file) {
    if (!file || busy || step === 'view') return;
    if (!/\.(md|markdown|txt)$/i.test(file.name || '')) return tell('要 .md 文件。阵型就是一份清单，存成 .md 再放进来。');
    if (file.size > MAX) return tell('这个文件太大了，不像是阵型。看看是不是选错了。');
    const mine = ++turn;
    let got;
    try {
      got = tidy(await file.text());
    } catch {
      return mine === turn ? tell('没读到这个文件，再放一次试试。') : undefined;
    }
    if (mine !== turn) return;
    if (got.includes('\uFFFD')) return tell('这个文件里有认不出的字。用记事本打开它，点「另存为」，编码选 UTF-8，再放进来。');
    if (!got.trim()) return tell('这个文件是空的。');
    if (typed && !(await confirmDlg('换成这个文件？', '刚才在这里写的字会丢掉。', '换成它', true))) return;
    if (mine !== turn) return;
    text = got;
    typed = false;
    step = 'put';
    check();
  }
  // 整个弹窗都接：没对准那个框就松手，浏览器会把整页换成那个文件
  const hasFile = (e) => [...(e.dataTransfer?.types || [])].includes('Files');
  const over = (on) => dlg.querySelector('.drop-zone')?.classList.toggle('over', on);
  dlg.addEventListener('dragover', (e) => {
    if (!hasFile(e)) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = step === 'view' ? 'none' : 'copy';
    over(true);
  });
  dlg.addEventListener('dragleave', (e) => {
    if (!dlg.contains(e.relatedTarget)) over(false);
  });
  dlg.addEventListener('drop', (e) => {
    if (!hasFile(e)) return;
    e.preventDefault();
    over(false);
    take(e.dataTransfer.files?.[0]);
  });

  // ---------- 画 ----------
  // 原文一行一行放，左边是行号。bad 是第几行 → 怎么改：这一行换成能改的框，敲回车能加行
  const rowsOf = (v) => v.split('\n').reduce((n, line) => n + Math.max(1, Math.ceil(line.length / 40)), 0);
  function lineEl(line, i, bad) {
    const tips = bad.get(i + 1);
    if (!tips) return h('li', { class: 'fa-line' }, h('i', { text: i + 1 }), h('span', { text: line }));
    const box = h('textarea', {
      class: 'fa-fix', spellcheck: 'false', 'aria-label': `第 ${i + 1} 行`, 'aria-describedby': `faTip${i + 1}`, 'data-fold': `fa:line:${i}`,
      oninput: () => {
        typed = true;
        fix.edits.set(i, box.value);
        box.rows = rowsOf(box.value);
      },
    });
    box.value = fix.edits.get(i) ?? line;
    box.rows = rowsOf(box.value);
    box.readOnly = !!busy;
    return h('li', { class: 'fa-line is-bad' }, h('i', { text: i + 1 }), box, h('p', { id: `faTip${i + 1}`, text: tips.join('；') }));
  }
  const linesEl = (lines, bad = new Map()) =>
    h('ol', { class: 'fa-lines', tabindex: '0', 'data-fold': 'fa:lines', 'aria-label': '原文' }, lines.map((line, i) => lineEl(line, i, bad)));

  function putEls() {
    const pick = h('input', {
      type: 'file', accept: '.md,.markdown,.txt', hidden: true,
      onchange: () => {
        take(pick.files?.[0]);
        pick.value = ''; // 改完再选同一个文件也认
      },
    });
    const box = h('textarea', {
      class: 'fa-text', rows: '12', spellcheck: 'false', placeholder: '也可以把写好的字贴在这里', 'aria-label': '阵型的原文', 'data-fold': 'fa:text',
      oninput: () => {
        typed = true;
        text = box.value;
      },
    });
    box.value = text;
    box.readOnly = !!busy;
    return [
      h('div', { class: 'drop-zone fa-drop' }, '把 .md 文件拖到这里，或者', h('button', { class: 'btn small', type: 'button', 'data-fold': 'fa:pick', text: '选一个文件', onclick: () => pick.click() }), pick),
      box,
    ];
  }
  function fixEls() {
    const { lines, errors } = fix;
    const bad = new Map();
    const loose = []; // 说不上是哪一行的，比如少写了一段
    for (const e of errors) {
      const n = num(e.line);
      if (n > lines.length || !n) loose.push(words(e.text));
      else bad.set(n, [...(bad.get(n) || []), words(e.text)]);
    }
    return [
      errors.length ? h('p', { class: 'dlg-text', text: bad.size ? `有 ${errors.length} 处要改。标出来的行，直接在这里改。` : `有 ${errors.length} 处要改。` }) : null,
      loose.length ? h('ul', { class: 'fa-loose' }, loose.map((t) => h('li', { text: t }))) : null,
      linesEl(lines, bad),
    ];
  }
  function tabs() {
    if (!host.match) return null;
    return h('div', { class: 'seg fa-tabs', role: 'group', 'aria-label': '怎么加' }, [['put', '自己写一个'], ['pack', '挂一套外面的']].map(([key, text]) => h('button', {
      class: step === key ? 'on' : '', type: 'button', 'aria-pressed': String(step === key), 'data-fold': `fa:tab:${key}`, disabled: !!busy, text,
      onclick: () => {
        if (busy || step === key) return;
        step = key;
        tell('');
      },
    })));
  }
  function parts() {
    const btn = (key, label, go, cls = '', doing = '') => {
      const on = busy === key;
      return h('button', {
        class: `btn ${cls}`.trim(), type: 'button', 'data-fold': `fa:${key}`, text: on ? doing : label,
        disabled: !!busy && !on && key !== 'shut', 'aria-disabled': on ? 'true' : null, onclick: () => (key === 'shut' || !busy) && go(),
      });
    };
    const guide = h('a', { class: 'link', href: GUIDE, target: '_blank', rel: 'noopener noreferrer', text: '怎么写' });
    const shut = (label) => btn('shut', label, () => dlg.close());
    // 回到一整份的框里改
    const whole = (label) => btn('whole', label, () => {
      if (step === 'fix') text = fixed();
      step = 'put';
      tell('', '.fa-text');
    });
    if (step === 'view') {
      return { title: `「${shown.name}」的原文`, body: shown.text == null ? [said ? null : h('p', { class: 'fm-empty', text: '读取中…' })] : [linesEl(shown.text.split('\n'))], btns: [shut('关闭')] };
    }
    if (step === 'packed') {
      const go = () => {
        const { name } = got;
        dlg.close();
        host.match(name);
      };
      return { title: '挂一套外面的', body: gotEls(), btns: [shut('先不比'), btn('match', '拿它和单挑比一场', go, 'primary')] };
    }
    if (step === 'pack') return { title: '加一个阵型', body: [tabs(), packEls()], btns: [shut('取消'), btn('pack', same ? '换成新的' : '装上', attach, 'primary', '正在装…')] };
    if (step === 'fix') return { title: '加一个阵型', body: fixEls(), btns: [guide, whole('整份一起改'), shut('取消'), btn('check', '改好了，再查一次', check, 'primary', '正在查…')] };
    if (step === 'ok') {
      return {
        title: '加一个阵型',
        body: [h('p', { class: 'dlg-text' }, '看懂了。加之前把原文看一遍，', h('b', { text: '这些话会原样交给 AI' }), '。'), linesEl(text.split('\n'))],
        btns: [guide, whole('回去改'), shut('取消'), btn('add', '加进来', add, 'primary', '正在加…')],
      };
    }
    return { title: '加一个阵型', body: [tabs(), putEls()], btns: [guide, shut('取消'), btn('check', '查一遍', check, 'primary', '正在查…')] };
  }
  // 重画时键盘焦点留在原来的按钮上，原文滚到哪了也留着；focus 是这一步该先看的那一块
  function draw(focus = '') {
    const { title, body, btns } = parts();
    const top = focus ? 0 : dlg.querySelector('.fa-lines')?.scrollTop || 0;
    keepFold(dlg, () => fill(dlg, h(
      'div',
      { class: 'dlg' },
      h('h3', { id: 'fmAddTitle', text: title }),
      h('div', { class: 'fm-dlg-body' }, body.flat()),
      h('div', { class: 'fm-dlg-foot' },
        h('p', { class: 'form-error', role: 'alert', text: said }),
        h('div', { class: 'dlg-actions' }, btns)),
    )));
    if (top) dlg.querySelector('.fa-lines').scrollTop = top;
    if (focus) dlg.querySelector(focus)?.focus();
  }

  dlg.addEventListener('close', () => {
    if (dlg.open) return; // 关掉马上又开了，这是上一次的
    turn++;
    if (busy === 'check') busy = '';
    if (step === 'fix') text = fixed();
    step = 'put';
    said = '';
  });

  return {
    // pack：直接到「挂一套外面的」那一页
    open(pack = false) {
      if (dlg.open) return;
      step = pack ? 'pack' : 'put';
      said = '';
      draw();
      dlg.showModal();
      if (pack) dlg.querySelector('.fa-from').focus();
    },
    async view(name) {
      if (dlg.open) return;
      const mine = ++turn;
      step = 'view';
      said = '';
      shown = { name, text: null };
      draw();
      dlg.showModal();
      try {
        const d = await api(`/api/formations/text?name=${enc(name)}`);
        if (mine !== turn) return;
        shown.text = tidy(d.text);
        draw();
      } catch (e) {
        if (mine === turn) tell(`没读到原文：${e.message}`);
      }
    },
  };
};
