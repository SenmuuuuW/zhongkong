// 「看改动」窗口里的内容（app/public/diff-view.js）：最上面一句话、一个文件一行、点开看内容、哪里没放全；没有 files 的照原文显示。
// 页面用假测试台（test/page-harness.mjs），数据照 GET /api/jobs/<号>/diff 的格式编；接口自己在 test/copy-diff.test.mjs 里测。
import test from 'node:test';
import assert from 'node:assert/strict';
import { badJson, createHarness, okJson, read, settle } from './page-harness.mjs';

const TREE = '4b825dc642cb6eb9a060e54bf8d69288fbee4904'; // 看到的是哪份改动

// 一个文件：file 是 files 里的那一条，part 是 diff 里的那一段。more 改 file 里的几项，lines 是第一行下面的
const partOf = (state, path, more, ...lines) => ({
  part: [`diff --git a/${more.was || path} b/${path}`, ...lines].join('\n'),
  file: { path, state, add: 0, del: 0, test: false, cut: 0, ...more }, // 旧数据的样子，没有 long
});
// 平常的文件，内容前面那几行照 git 的原样补上。body 从 @@ 那行写起
function fileOf(state, path, more = {}, ...body) {
  const from = more.was || path;
  return partOf(state, path, more,
    ...({ added: ['new file mode 100644'], deleted: ['deleted file mode 100644'], renamed: ['similarity index 88%', `rename from ${from}`, `rename to ${path}`] }[state] || []),
    'index 1111111..2222222 100644',
    ...(body.some((line) => line.startsWith('@@')) ? [`--- ${state === 'added' ? '/dev/null' : `a/${from}`}`, `+++ ${state === 'deleted' ? '/dev/null' : `b/${path}`}`] : []),
    ...body);
}
const added = (path, add, more, ...body) => fileOf('added', path, { add, ...more }, ...body);
const changed = (path, add, del, more, ...body) => fileOf('changed', path, { add, del, ...more }, ...body);
const replyOf = (...list) => ({ diff: list.map((x) => x.part).join('\n'), tree: TREE, files: list.map((x) => x.file) });
const IMAGE = { add: null, del: null };
const TEST = { test: true };
const LONG = { cut: 3006 }; // 太长，有 3006 行没放进来

// replies 是每一单回什么。hold 压住某一单，release 才放它回来
function pageHarness(replies) {
  const gates = new Map();
  const h = createHarness({
    files: ['app.js', 'monitor.js', 'diff-view.js'],
    fetchImpl: async (url) => {
      const id = /^\/api\/jobs\/([^/]+)\/diff$/.exec(url)?.[1];
      if (gates.has(id)) await new Promise((go) => gates.get(id).push(go));
      return replies[id] || badJson(404, '没有这个接口');
    },
  });
  const box = h.$('diffBody');
  const text = (el) => h.textOf(el).replaceAll('/ ', '/'); // 文件夹和文件名是分开的两截，拼回去
  const all = (sel, root = box) => root.querySelectorAll(sel);
  const pairs = (list) => list.map((el) => [el.className, el.textContent]);
  return Object.assign(h, {
    box, all,
    show: (id = 'cx-1') => h.run(`showDiff({ id: '${id}', kind: 'codex', mode: 'write', role: { id: 'backend', name: '后端大师' } })`),
    // 测试台里写 textContent 不清掉里面的东西，画出来的只看 children
    drawn: () => box.children.map(text),
    sum: () => text(box.querySelector('.df-sum')),
    heads: () => all('.fold-h').map(text),
    opened: () => all('.fold-h').map((b) => b.getAttribute('aria-expanded') === 'true'),
    tap: (n) => all('.fold-h')[n].fire('click'),
    // 第 n 个文件点开以后从上到下是哪几块：别的写原话，代码只写「代码」
    body: (n) => all('.fold-body')[n].children.map((el) => (el.tagName === 'PRE' ? '代码' : el.textContent)),
    // 代码一行一个 [类名, 文字]；代码外面的话也这样列
    lines: (n) => pairs(all('.df-code div', all('.df-file')[n])),
    says: (n) => pairs(all('.df-say, .warn', all('.df-file')[n])),
    raw: () => pairs(all('pre div')),
    hold: (id) => gates.set(id, []),
    release: async (id) => {
      const list = gates.get(id);
      gates.delete(id);
      for (const go of list) go();
      await settle();
    },
  });
}

// 每一条是 [最上面那句话, ...动了的文件]
async function checkSums(cases) {
  for (const [said, ...list] of cases) {
    const h = pageHarness({ 'cx-1': okJson(replyOf(...list)) });
    await h.show();
    assert.equal(h.sum(), said);
  }
}

test('最上面一句话：动了几个文件、加了删了几行、有几个是测试文件；全是新加的、全是删掉的直接说', async () => {
  const deleted = (path, del) => fileOf('deleted', path, { del });
  await checkSums([
    ['改了 4 个文件，加了 182 行、删了 3 行，其中 1 个是测试文件', added('pages/login.html', 55), added('pages/login.css', 60), added('test/login.test.mjs', 60, TEST), changed('app.js', 7, 3)],
    ['新加了 3 个文件，共 160 行', added('a.html', 100), added('b.css', 40), added('c.js', 20)],
    ['新加了 2 个文件，共 30 行，其中 1 个是测试文件', added('a.js', 10), added('test/a.test.mjs', 20, TEST)],
    ['改了 2 个文件，加了 7 行', changed('a.js', 5, 0), added('b.js', 2)],
    ['改了 1 个文件，删了 4 行', changed('a.js', 0, 4)],
    ['删了 2 个文件，共 40 行', deleted('old.js', 30), deleted('old.css', 10)],
    ['改了 2 个文件，加了 10 行、删了 1 行，都是测试文件', added('test/a.test.mjs', 9, TEST), changed('test/b.test.mjs', 1, 1, TEST)],
    ['改了 1 个文件，加了 3 行，是测试文件', changed('test/a.test.mjs', 3, 0, TEST)],
    ['新加了 1 个文件', fileOf('added', 'logo.png', IMAGE)],
    ['改了 2 个文件，加了 2 行、删了 1 行', fileOf('changed', 'logo.png', IMAGE), changed('a.js', 2, 1)],
  ]);
});

test('最上面一句话：有没放全的写上几个；和测试文件一起说、每个都没放全、只有一个文件，话都说得通', async () => {
  const both = { ...TEST, ...LONG };
  await checkSums([
    ['改了 4 个文件，加了 9010 行，其中 1 个是测试文件，2 个太长、没放全', changed('a.js', 4000, 0, LONG), changed('b.min.js', 5000, 0, { long: 1 }), changed('c.js', 5, 0), changed('test/d.test.mjs', 5, 0, TEST)],
    ['改了 3 个文件，加了 9001 行，其中 2 个太长、没放全', changed('a.js', 4000, 0, LONG), changed('b.js', 5000, 0, LONG), changed('c.js', 1, 0)],
    ['改了 1 个文件，加了 5000 行，太长、没放全', changed('a.js', 5000, 0, LONG)],
    ['改了 1 个文件，加了 5000 行，是测试文件，太长、没放全', changed('test/a.test.mjs', 5000, 0, both)],
    ['新加了 2 个文件，共 9000 行，都太长、没放全', added('a.js', 4000, LONG), added('b.js', 5000, LONG)],
    ['新加了 2 个文件，共 9000 行，都太长、没放全，其中 1 个是测试文件', added('a.js', 4000, LONG), added('test/a.test.mjs', 5000, both)],
    ['新加了 2 个文件，共 5001 行，都是测试文件，其中 1 个太长、没放全', added('test/a.test.mjs', 5000, both), added('test/b.test.mjs', 1, TEST)],
    ['新加了 2 个文件，共 9000 行，都是测试文件，都太长、没放全', added('test/a.test.mjs', 4000, both), added('test/b.test.mjs', 5000, both)],
  ]);
});

test('一个文件一行：状态、文件名、是不是测试、加减几行；放上去看全路径，读屏念一整句，是按钮，键盘按得到', async () => {
  const h = pageHarness({
    'cx-1': okJson(replyOf(
      fileOf('added', 'pages/login.html', { add: 55 }),
      fileOf('changed', 'app/public/css/style.css', { add: 55, del: 3 }),
      fileOf('deleted', 'old.js', { del: 12 }),
      fileOf('renamed', 'pages/sign-in.html', { was: 'pages/enter.html', add: 1, del: 1 }),
      fileOf('added', 'test/login.test.mjs', { add: 20, test: true }),
      fileOf('changed', 'logo.png', IMAGE),
    )),
  });
  assert.equal(await h.show(), TREE);
  assert.equal(h.$('diffTitle').textContent, '后端大师的改动');
  assert.deepEqual(h.heads(), [
    '新加 pages/login.html +55',
    '改了 app/public/css/style.css +55 −3',
    '删了 old.js −12',
    '改名 pages/enter.html → pages/sign-in.html +1 −1',
    '新加 test/login.test.mjs 测试 +20',
    '改了 logo.png',
  ]);
  assert.deepEqual(h.all('.fold-h').map((b) => [b.tagName, b.getAttribute('aria-label')]), [
    ['BUTTON', '新加，pages/login.html，加了 55 行'],
    ['BUTTON', '改了，app/public/css/style.css，加了 55 行、删了 3 行'],
    ['BUTTON', '删了，old.js，删了 12 行'],
    ['BUTTON', '改名，pages/enter.html 改成 pages/sign-in.html，加了 1 行、删了 1 行'],
    ['BUTTON', '新加，test/login.test.mjs，测试文件，加了 20 行'],
    ['BUTTON', '改了，logo.png'],
  ]);
  assert.deepEqual(h.all('.df-name').map((el) => el.getAttribute('title')), [
    'pages/login.html', 'app/public/css/style.css', 'old.js', 'pages/enter.html → pages/sign-in.html', 'test/login.test.mjs', 'logo.png',
  ]);
  assert.deepEqual(h.all('.st-chip').map((el) => el.className), ['st-chip st-done', 'st-chip st-doing', 'st-chip st-blocked', 'st-chip st-todo', 'st-chip st-done', 'st-chip st-doing']);
  const [, css, old] = h.all('.df-name');
  assert.deepEqual(['.pu-dir', '.pu-base'].map((sel) => h.textOf(css.querySelector(sel))), ['app/public/css/', 'style.css'], '文件夹单独一截，写淡一点');
  assert.equal(old.querySelector('.pu-dir'), null, '不在文件夹里的只有文件名');
});

test('点开看内容：给程序看的说明都去掉，位置写成「第几行起」，加的、删的照旧有底色，行首的 + - 留着', async () => {
  const h = pageHarness({
    'cx-1': okJson(replyOf(
      fileOf('changed', 'src/app.js', { add: 3, del: 3 },
        '@@ -10,5 +12,7 @@ function login() {', ' const a = 1;', '-const b = 2;', '+const b = 3;', '', ' （这行是代码）', '--- 旧的说明', '+++数',
        '@@ -40 +44 @@', '-结尾', '\\ No newline at end of file', '+结尾'),
      fileOf('deleted', 'old.js', { del: 2 }, '@@ -1,2 +0,0 @@', '-一', '-二'),
      fileOf('added', 'logo.png', IMAGE, 'Binary files /dev/null and b/logo.png differ'),
    )),
  });
  await h.show();
  assert.deepEqual(h.lines(0), [
    ['df-at', '第 12 行起'], ['', ' const a = 1;'], ['del', '-const b = 2;'], ['add', '+const b = 3;'], ['', ' '], ['', ' （这行是代码）'],
    ['del', '--- 旧的说明'], ['add', '+++数'], // 内容自己就是 -- 和 ++ 开头的，别当成说明
    ['df-at', '第 44 行起'], ['del', '-结尾'], ['df-at', '（文件结尾没有换行）'], ['add', '+结尾'],
  ]);
  assert.deepEqual(h.lines(1), [['df-at', '第 1 行起'], ['del', '-一'], ['del', '-二']], '整个删掉的，写原来的第几行');
  assert.deepEqual([h.lines(2), h.says(2)], [[], [['df-say', '图片或别的文件，这里看不了内容']]]);
  assert.doesNotMatch(h.drawn().join(' '), /diff|git|index|hunk|@@|mode|similarity|rename|\/dev\/null|Binary|newline/i);
});

test('没有内容可看的说清为什么；没放全的，后台写在末尾的那几句挪到代码前面，不用滚到底才看见', async () => {
  const h = pageHarness({
    'cx-1': okJson(replyOf(fileOf('renamed', 'b.js', { was: 'a.js' }), fileOf('added', 'empty.txt'), fileOf('changed', 'run.sh'))),
    'cx-2': okJson(replyOf(
      added('long.js', 900, { cut: 898, long: 1 }, '@@ -0,0 +1,900 @@', '+一', '+二…', '（这个文件太长，还有 898 行没放进来）', '（有 1 行太长，只放了开头）'),
      partOf('added', 'more.js', { add: 700, cut: 705, long: 0 }, '（改动太多，这个文件没放进来）'),
    )),
  });
  await h.show('cx-1');
  assert.deepEqual([h.says(0), h.says(1), h.says(2)], [[['df-say', '只改了名字，内容没变']], [['df-say', '空文件']], [['df-say', '内容没变，只改了文件属性']]]);

  await h.show('cx-2');
  h.tap(0);
  h.tap(1);
  assert.deepEqual(h.body(0), ['（这个文件太长，还有 898 行没放进来）', '（有 1 行太长，只放了开头）', '代码']);
  assert.deepEqual(h.says(0).map(([cls]) => cls), ['warn', 'warn'], '用提醒的样子，看得见');
  assert.deepEqual(h.lines(0), [['df-at', '第 1 行起'], ['add', '+一'], ['add', '+二…']]);
  assert.deepEqual([h.body(1), h.says(1)], [['（改动太多，这个文件没放进来）'], [['warn', '（改动太多，这个文件没放进来）']]]);
});

test('没放全的不点开也看得出来：那一行标着「没放全」，读屏也念；旧数据没有 long，照常显示', async () => {
  const h = pageHarness({
    'cx-1': okJson(replyOf(
      added('a.js', 5000, { cut: 3006, long: 0 }),
      added('b.min.js', 2, { long: 1 }),
      added('test/c.test.mjs', 5000, { ...TEST, ...LONG }),
      added('d.js', 1, { long: 0 }),
      added('e.js', 1),
    )),
    'cx-2': okJson(replyOf(added('e.js', 1, {}, '@@ -0,0 +1 @@', '+一'), changed('test/f.test.mjs', 1, 1, TEST, '@@ -1 +1 @@', '-旧的', '+新的'))),
  });
  await h.show('cx-1');
  assert.deepEqual(h.heads(), ['新加 a.js 没放全 +5000', '新加 b.min.js 没放全 +2', '新加 test/c.test.mjs 测试 没放全 +5000', '新加 d.js +1', '新加 e.js +1']);
  assert.deepEqual(h.all('.fold-h').map((b) => b.getAttribute('aria-label')), [
    '新加，a.js，加了 5000 行，没放全',
    '新加，b.min.js，加了 2 行，没放全',
    '新加，test/c.test.mjs，测试文件，加了 5000 行，没放全',
    '新加，d.js，加了 1 行',
    '新加，e.js，加了 1 行',
  ]);
  assert.deepEqual(h.all('.tag').map((el) => [el.className, el.textContent]), [['tag cover', '没放全'], ['tag cover', '没放全'], ['tag', '测试'], ['tag cover', '没放全']]);

  await h.show('cx-2');
  assert.deepEqual(h.drawn(), ['改了 2 个文件，加了 2 行、删了 1 行，其中 1 个是测试文件', '新加 e.js +1 第 1 行起 +一', '改了 test/f.test.mjs 测试 +1 −1 第 1 行起 -旧的 +新的']);
});

test('文件属性变了、新加的是快捷方式，在代码前面说一声；图片只改了名字、只改了属性，不说成看不了内容', async () => {
  const mode = ['old mode 100644', 'new mode 100755'];
  const code = ['@@ -1 +1 @@', '-旧的', '+新的'];
  // 每一条是 [文件, 点开以后从上到下是哪几块]
  const cases = [
    [partOf('changed', 'run.sh', { add: 1, del: 1 }, ...mode, 'index 1111111..2222222', '--- a/run.sh', '+++ b/run.sh', ...code), ['文件属性也改了', '代码']],
    [partOf('renamed', 'go.sh', { was: 'go', add: 1, del: 1 }, ...mode, 'similarity index 88%', 'rename from go', 'rename to go.sh', 'index 1111111..2222222', '--- a/go', '+++ b/go.sh', ...code), ['文件属性也改了', '代码']],
    [partOf('renamed', 'do.sh', { was: 'do' }, ...mode, 'similarity index 100%', 'rename from do', 'rename to do.sh'), ['只改了名字和文件属性，内容没变']],
    [partOf('changed', 'logo.png', IMAGE, ...mode, 'index 1111111..2222222', 'Binary files a/logo.png and b/logo.png differ'), ['图片或别的文件，这里看不了内容', '文件属性也改了']],
    [partOf('changed', 'icon.png', IMAGE, ...mode), ['内容没变，只改了文件属性']],
    [partOf('renamed', 'new.png', { was: 'old.png', ...IMAGE }, 'similarity index 100%', 'rename from old.png', 'rename to new.png'), ['只改了名字，内容没变']],
    [partOf('added', 'latest', { add: 1 }, 'new file mode 120000', 'index 0000000..2222222', '--- /dev/null', '+++ b/latest', '@@ -0,0 +1 @@', '+releases/v2', '\\ No newline at end of file'), ['这是个快捷方式，指向下面这个位置', '代码']],
    // 平常的新文件，内容里刚好写着这几个字：不算
    [added('note.txt', 2, {}, '@@ -0,0 +1,2 @@', '+old mode 100644', '+new file mode 120000'), ['代码']],
  ];
  const h = pageHarness({ 'cx-1': okJson(replyOf(...cases.map(([file]) => file))) });
  await h.show();
  for (const [n, [{ file }, body]] of cases.entries()) {
    h.tap(n);
    assert.deepEqual(h.body(n), body, file.path);
  }
  assert.deepEqual(h.lines(6)[1], ['add', '+releases/v2']);
});

test('文件特别多：只列前 300 个，后面写还有几个；最上面那句话按全部文件算', async () => {
  const many = (n) => okJson(replyOf(...Array.from({ length: n }, (_, i) => added(`f${i + 1}.js`, 1, i === 301 ? LONG : {}))));
  const h = pageHarness({ 'cx-1': many(300), 'cx-2': many(302) });
  await h.show('cx-1');
  assert.deepEqual([h.heads().length, h.drawn().at(-1)], [300, '新加 f300.js +1']);
  await h.show('cx-2');
  assert.deepEqual([h.heads().length, h.heads().at(-1), h.drawn().at(-1)], [300, '新加 f300.js +1', '还有 2 个文件没列出来']);
  assert.equal(h.sum(), '新加了 302 个文件，共 302 行，其中 1 个太长、没放全');
});

test('一开始：不超过 3 个文件、加起来不超过 200 行的全打开，再多就全收着；点一下开合，下次打开还照这个来', async () => {
  const sized = (...sizes) => okJson(replyOf(...sizes.map(([add, del], i) => fileOf('changed', `f${i}.js`, { add, del }, '@@ -1 +1 @@', '+一'))));
  const h = pageHarness({
    'cx-1': sized([150, 0], [0, 49], [1, 0]),
    'cx-2': sized([150, 0], [0, 50], [1, 0]),
    'cx-3': sized([1, 0], [1, 0], [1, 0], [1, 0]),
  });
  await h.show('cx-1');
  assert.deepEqual(h.opened(), [true, true, true]);
  h.tap(1);
  assert.deepEqual([h.opened(), h.lines(1)], [[true, false, true], []]);

  await h.show('cx-2');
  assert.deepEqual(h.opened(), [false, false, false], '一共 201 行');
  assert.deepEqual([h.lines(0), h.heads()[0]], [[], '改了 f0.js +150'], '收着时照样看得到清单');
  h.tap(0);
  assert.deepEqual([h.opened(), h.lines(0)], [[true, false, false], [['df-at', '第 1 行起'], ['add', '+一']]]);

  await h.show('cx-3');
  assert.deepEqual(h.opened(), [false, false, false, false], '4 个文件');
  await h.show('cx-1');
  assert.deepEqual(h.opened(), [true, true, true]);
});

test('没有改动写「没有改动」，照样算看过；读不到的写后台给的那句，不算看过', async () => {
  const h = pageHarness({ 'cx-1': okJson({ diff: '（没有改动）', tree: TREE, files: [] }) });
  assert.deepEqual([await h.show(), h.drawn()], [TREE, ['没有改动']]);

  const said = '没读到改动。过一会儿再试，还是不行就跟项目经理说一声。';
  const bad = pageHarness({ 'cx-1': badJson(500, said) });
  assert.deepEqual([await bad.show(), bad.box.textContent, bad.drawn()], ['', said, []]);
});

test('没有 files 的（旧后台、审查单、已经收下的）、和内容对不上的，照原文显示，不报错', async () => {
  const { diff, files } = replyOf(
    fileOf('changed', 'a.js', { add: 1, del: 1 }, '@@ -1 +1 @@', '-旧的', '+新的'),
    fileOf('added', 'b.js', { add: 1 }, '@@ -0,0 +1 @@', '+b'),
  );
  const raw = [
    ['', 'diff --git a/a.js b/a.js'], ['', 'index 1111111..2222222 100644'], ['', '--- a/a.js'], ['', '+++ b/a.js'], ['hunk', '@@ -1 +1 @@'], ['del', '-旧的'], ['add', '+新的'],
    ['', 'diff --git a/b.js b/b.js'], ['', 'new file mode 100644'], ['', 'index 1111111..2222222 100644'], ['', '--- /dev/null'], ['', '+++ b/b.js'], ['hunk', '@@ -0,0 +1 @@'], ['add', '+b'],
  ];
  for (const some of [undefined, null, [], files.slice(1), [...files, files[0]]]) {
    const h = pageHarness({ 'cx-1': okJson({ diff, tree: TREE, files: some }) });
    assert.deepEqual([await h.show(), h.raw(), h.heads()], [TREE, raw, []]);
  }
  const done = '（该改动已采纳并合并，可在项目版本记录中查看）';
  const h = pageHarness({ 'cx-1': okJson({ diff: done }) });
  assert.deepEqual([await h.show(), h.drawn()], ['', [done]]);
});

test('文件名、代码里有尖括号，原样当文字放，不会变成标签', async () => {
  const [was, path] = ['pages/<b>旧</b>.html', 'pages/<img src=x onerror=alert(1)>.html'];
  const code = '+<script>alert(2)</script>';
  const list = [fileOf('renamed', path, { was, add: 1 }, '@@ -1 +1,2 @@', code)];
  const h = pageHarness({ 'cx-1': okJson(replyOf(...list)), 'cx-2': okJson({ diff: list[0].part }) });
  await h.show('cx-1');
  assert.deepEqual([h.heads(), h.lines(0)[1]], [[`改名 ${was} → ${path} +1`], ['add', code]]);
  assert.equal(h.box.querySelector('.df-name').getAttribute('title'), `${was} → ${path}`);
  const tags = () => h.box.all().filter((el) => ['B', 'IMG', 'SCRIPT'].includes(el.tagName));
  assert.deepEqual(tags(), []);
  await h.show('cx-2');
  assert.deepEqual([h.raw().at(-1), tags()], [['add', code], []]);
  assert.doesNotMatch(read('diff-view.js'), /innerHTML|outerHTML|insertAdjacentHTML/);
});

test('去看别的单了、窗口关了，晚到的结果不画，也不算看过', async () => {
  const one = (path) => okJson(replyOf(fileOf('added', path, { add: 1 }, '@@ -0,0 +1 @@', '+一')));
  const h = pageHarness({ 'cx-1': one('a.js'), 'cx-2': one('b.js') });
  h.hold('cx-1');
  const first = h.show('cx-1');
  assert.equal(h.box.textContent, '读取中…');
  assert.equal(await h.show('cx-2'), TREE);
  await h.release('cx-1');
  assert.deepEqual([await first, h.heads()], ['', ['新加 b.js +1']]);

  const shut = pageHarness({ 'cx-1': one('a.js') });
  shut.hold('cx-1');
  const late = shut.show('cx-1');
  shut.$('diffDlg').close();
  await shut.release('cx-1');
  assert.deepEqual([await late, shut.drawn()], ['', []]);
});

test('样式和引入：只用现有的颜色变量；长的行折下来，不横着滚整个窗口；两个文件都挂上了，排在 monitor.js 后面', () => {
  const css = read('diff-view.css').replace(/\/\*[\s\S]*?\*\//g, '');
  const style = read('style.css');
  assert.doesNotMatch(css, /#[0-9a-f]{3,8}\b|\b(?:rgb|hsl)a?\(/i);
  const known = new Set([...style.matchAll(/(--[\w-]+)\s*:/g)].map((m) => m[1]));
  assert.deepEqual([...css.matchAll(/var\((--[\w-]+)/g)].map((m) => m[1]).filter((name) => !known.has(name)), []);
  assert.match(css, /\.df-code > div \{[^}]*white-space: pre-wrap; overflow-wrap: anywhere;/);
  assert.match(css, /\.df-name \{[^}]*min-width: 0;/, '文件名长了自己省略，不把窗口撑宽');
  assert.match(style, /^\.tag\.cover \{[^}]*color: var\(--st-review\);/m, '「没放全」借的是这个提醒色的标签');
  assert.doesNotMatch(style, /^\.diff\b/m, '搬到 diff-view.css 了，只留一份');
  assert.match(read('win.css'), /html\[data-platform="win"\] \.diff \{ margin-right: calc\(0px - var\(--bar\)\); \}/, '滚动条放在窗口的留白里，点开收起时内容不左右跳');

  const html = read('index.html');
  assert.match(html, /<link rel="stylesheet" href="\/diff-view\.css"/);
  assert.match(html, /<div id="diffBody" class="diff"><\/div>/);
  const order = ['app', 'monitor', 'diff-view'].map((f) => html.indexOf(`<script src="/${f}.js">`));
  assert.ok(order.every((at, i) => at > (order[i - 1] ?? 0)), '要排在它用到的几个脚本后面');
});
