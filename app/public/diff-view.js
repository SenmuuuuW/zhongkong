'use strict';
// 「看改动」窗口里的内容，写给不懂技术的人看：动了几个文件，每个是新加、改了、删了还是改名，里面改了什么，哪里没放全。
// app.js 的 showDiff 读 GET /api/jobs/<号>/diff，把 diff 和 files 交给 window.diffView，拿回要放进窗口的几块。
// files 一个文件一条，diff 一个文件一段，要一条对一段；没有 files 的（旧后台、审查单、已经收下的）、对不上的，照原文显示。
// 文件名、代码都是别处来的字，一律当纯文字放。展开收起用 monitor.js 的 foldRow，在它之后引入

(() => {
  // 文件不超过 3 个、加起来不超过 200 行的，一开始就全打开；再多就先收着，只看清单
  const FEW_FILES = 3;
  const FEW_LINES = 200;
  const MOST_FILES = 300; // 最多列几个文件，再多页面会卡
  // 状态怎么说、用哪种颜色的标签
  const STATE = { added: ['新加', 'done'], changed: ['改了', 'doing'], deleted: ['删了', 'blocked'], renamed: ['改名', 'todo'] };
  // 点开以后一行代码都没有的，说清为什么。moded 是文件属性变了
  const bareText = (state, moded) => ({
    added: '空文件', deleted: '空文件', renamed: `只改了名字${moded ? '和文件属性' : ''}，内容没变`,
  })[state] || '内容没变，只改了文件属性';
  // 没放全的：有几行没放进来（cut），或者有几行太长、截短了（long，旧数据里没有）
  const notAll = (f) => f.cut > 0 || f.long > 0;

  const total = (files, key) => files.reduce((n, f) => n + (f[key] || 0), 0);
  const countText = (add, del) => [add ? `加了 ${add} 行` : '', del ? `删了 ${del} 行` : ''].filter(Boolean).join('、');
  const sayEl = (text) => h('p', { class: 'df-say', text });

  // 最上面一句话。全是新加的、全是删掉的，直接说新加了、删了几个
  function sumText(files) {
    const n = files.length;
    const add = total(files, 'add');
    const del = total(files, 'del');
    const only = (state) => files.every((f) => f.state === state);
    const all = only('added') ? '新加了' : only('deleted') ? '删了' : '';
    // 有几个是测试文件、有几个没放全。每个都是的先说，其余的写「其中几个」
    const marks = [[files.filter((f) => f.test).length, '是测试文件'], [files.filter(notAll).length, '太长、没放全']];
    return [
      `${all || '改了'} ${n} 个文件`,
      !all ? countText(add, del) : add + del ? `共 ${add + del} 行` : '',
      ...marks.filter(([k]) => k === n).map(([, say]) => (n > 1 ? `都${say}` : say)),
      ...marks.filter(([k]) => k && k < n).map(([k, say], i) => `${i ? '' : '其中 '}${k} 个${say}`),
    ].filter(Boolean).join('，');
  }

  // 一个文件一段。代码行开头一定是 + - 或空格，不会和段头认混
  function partsOf(diff) {
    const parts = [];
    for (const line of diff.replace(/\n+$/, '').split('\n')) {
      if (line.startsWith('diff --git ')) parts.push([]);
      else parts.at(-1)?.push(line);
    }
    return parts;
  }

  // 文件夹淡一点，文件名正常；长了从文件夹那一段省略（style.css 的 .pu-file）。改名的，新名字前面带箭头
  function pathEl(path, arrow) {
    const cut = path.lastIndexOf('/') + 1;
    return h('span', { class: 'pu-file' },
      arrow ? h('span', { class: 'df-to', text: '→' }) : null,
      cut ? h('span', { class: 'pu-dir', text: path.slice(0, cut) }) : null,
      h('span', { class: 'pu-base', text: path.slice(cut) }));
  }

  function lineEl(line) {
    const at = /^@@ -(\d+)\S* \+(\d+)/.exec(line);
    // 整个删掉的文件，改完是第 0 行，写原来的第几行
    if (at) return h('div', { class: 'df-at', text: `第 ${Number(at[2]) || at[1]} 行起` });
    if (line.startsWith('\\')) return h('div', { class: 'df-at', text: '（文件结尾没有换行）' });
    return h('div', { class: line.startsWith('+') ? 'add' : line.startsWith('-') ? 'del' : '', text: line || ' ' });
  }
  // 第一个 @@ 前面是给 git 看的说明，不要；只有两样是真改动，写成一句话：文件属性变了、新加的是软链接。
  // 全角括号开头的是后台说哪里没放全的，放在代码前面，不用滚到底才看见
  function bodyOf(f, part) {
    const isNote = (line) => line.startsWith('（');
    const from = part.findIndex((line) => line.startsWith('@@'));
    const head = from < 0 ? part : part.slice(0, from);
    const code = from < 0 ? [] : part.slice(from).filter((line) => !isNote(line));
    const notes = part.filter(isNote);
    const moded = head.some((line) => line.startsWith('old mode '));
    const image = head.some((line) => line.startsWith('Binary files ')); // 图片这类内容真变了才有这一行，只改名、只改属性的没有
    const says = [];
    if (!code.length && !notes.length) says.push(image ? '图片或别的文件，这里看不了内容' : bareText(f.state, moded));
    if (moded && (code.length || image)) says.push('文件属性也改了');
    if (head.includes('new file mode 120000')) says.push('这是个快捷方式，指向下面这个位置');
    return [
      ...notes.map((text) => h('div', { class: 'warn', text })),
      ...says.map(sayEl),
      code.length ? h('pre', { class: 'df-code' }, code.map(lineEl)) : null,
    ];
  }

  function fileEl(f, part, key) {
    const [what, st] = STATE[f.state] || STATE.changed;
    const row = foldRow(key, 'df-file', [
      h('span', { class: `st-chip st-${st}`, text: what }),
      h('span', { class: 'df-name', title: f.was ? `${f.was} → ${f.path}` : f.path }, f.was ? pathEl(f.was) : null, pathEl(f.path, f.was)),
      f.test ? h('span', { class: 'tag', text: '测试' }) : null,
      notAll(f) ? h('span', { class: 'tag cover', text: '没放全' }) : null, // .tag.cover 是现成的提醒色标签
      // 没有行数的也留着这一格，箭头才都靠最右边
      h('span', { class: 'df-num' }, f.add ? h('span', { class: 'df-plus', text: `+${f.add}` }) : null, f.del ? h('span', { class: 'df-minus', text: `−${f.del}` }) : null),
    ], () => bodyOf(f, part));
    // 读屏念一整句
    const said = [what, f.was ? `${f.was} 改成 ${f.path}` : f.path, f.test ? '测试文件' : '', countText(f.add, f.del), notAll(f) ? '没放全' : ''];
    row.querySelector('.fold-h').setAttribute('aria-label', said.filter(Boolean).join('，'));
    return row;
  }

  // 分不出哪一段是哪个文件的，照原文一行一行放
  function rawEl(diff) {
    return h('pre', {}, diff.split('\n').map((l) => {
      let cls = '';
      if (l.startsWith('+') && !l.startsWith('+++')) cls = 'add';
      else if (l.startsWith('-') && !l.startsWith('---')) cls = 'del';
      else if (l.startsWith('@@')) cls = 'hunk';
      return h('div', { class: cls, text: l || ' ' });
    }));
  }

  window.diffView = (diff, files) => {
    const parts = partsOf(diff);
    if (files?.length !== parts.length) return [rawEl(diff)];
    if (!files.length) return [sayEl('没有改动')];
    const few = files.length <= FEW_FILES && total(files, 'add') + total(files, 'del') <= FEW_LINES;
    const rest = files.length - MOST_FILES;
    return [
      h('p', { class: 'df-sum', text: sumText(files) }),
      ...files.slice(0, MOST_FILES).map((f, i) => {
        const key = `diff:${i}`;
        // 展开着哪几块是整页共用的一份，上次看别的时候点过的不算
        if (few) foldOpen.add(key);
        else foldOpen.delete(key);
        return fileEl(f, parts[i], key);
      }),
      rest > 0 ? h('div', { class: 'warn', text: `还有 ${rest} 个文件没列出来` }) : null,
    ];
  };
})();
