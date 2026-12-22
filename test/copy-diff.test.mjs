// 「看改动」的后台部分（lib/copy-diff.mjs，接口是 GET /api/jobs/<号>/diff）：真后台、真 git，副本直接建好，不派活。
// 从哪个版本算起、合到一半时怎么算、看过以后又变了不让收，在 run-page.test.mjs 里测
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { platformName } from '../lib/platform.mjs';
import { api, fakeGit, until } from './fixture.mjs';
import { setup } from './formation-fixture.mjs';

const ID = 'cx-1222-000000-0001';
const ENV = ['HOME', 'USERPROFILE', 'CODEX_HOME', 'PATH', 'PATHEXT'];

// 按名字写一批文件，null 是删掉
function write(dir, files) {
  for (const [name, data] of Object.entries(files)) {
    const file = path.join(dir, name);
    fs.rmSync(file, { force: true });
    if (data === null) continue;
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, data);
  }
}

// 一张写完了、还没处理的单，had 是开工前项目里就有的文件。
// 后台就在这个进程里，它起的 git 跟着用这个进程的环境：主目录指到临时目录，不受用户自己的 git 设置影响
async function copy(t, had = {}) {
  const f = await setup(t);
  const { C, git, project, root } = f;
  const old = ENV.map((k) => [k, process.env[k]]);
  t.after(() => {
    for (const [k, v] of old) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  });
  Object.assign(process.env, { HOME: root, USERPROFILE: root, CODEX_HOME: path.join(root, '.codex') });

  write(project, had);
  git(project, 'add', '-A');
  git(project, 'commit', '-q', '--allow-empty', '-m', '原来就有的');
  const start = git(project, 'rev-parse', 'HEAD');
  const worktree = path.join(project, C.WORKTREE_DIR, ID);
  git(project, 'worktree', 'add', '-q', '-b', 'zk/' + ID, worktree);
  C.saveJob({ id: ID, project: '甲', task: '改文件', mode: 'write', kind: 'codex', status: 'done', started: C.now(),
    repo: project, worktree, branch: 'zk/' + ID, start });
  const request = await api(f);
  return { ...f, request, worktree,
    put: (files) => write(worktree, files),
    async look(id = ID) {
      const { code, body } = await request(`/api/jobs/${id}/diff`);
      return { code, ...body };
    },
    // 直接跑一条 git diff，和这次改之前的看法一样
    raw: (tree) => C.git(worktree, ['-c', 'core.quotepath=false', 'diff', start, tree]).out,
  };
}

// 会停住的 git：走到 which 那条命令就停下，等 go() 放行。每次叫 git 都记一笔
function slowGit(f, which) {
  const at = path.join(f.root, 'slow-git-');
  fs.mkdirSync(at + 'bin');
  Object.assign(process.env, fakeGit(at + 'bin', [
    `const at = ${JSON.stringify(at)};`,
    "fs.appendFileSync(at + 'calls', command.join(' ') + '\\n');",
    `if (command.includes(${JSON.stringify(which)})) {`,
    "  fs.writeFileSync(at + 'pid', String(process.pid));",
    // 最多停 30 秒：后台要是同步等它，这个进程整个动不了，没人来放行
    "  for (let i = 0; i < 1500 && !fs.existsSync(at + 'go'); i++) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20);",
    '}',
  ].join('\n')));
  return {
    calls: (word) => f.C.readText(at + 'calls').split('\n').filter((line) => line.split(' ').includes(word)).length,
    pid: () => Number(f.C.readText(at + 'pid')),
    go: () => fs.writeFileSync(at + 'go', ''),
  };
}

const rows = (n, text = '') => Array.from({ length: n }, (_, i) => `第 ${i + 1} 行${text}\n`).join('');
const png = (n) => Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, n]);
const item = (name, state, add, del, more) => ({ path: name, state, add, del, test: false, cut: 0, ...more });
// 一个文件一段，每段是一行行的
const sections = (diff) => diff.split(/^(?=diff --git )/m).map((part) => part.replace(/\n$/, '').split('\n'));

test('没超长的，diff 和直接跑 git diff 一字不差；每个文件一项：新加、改了、删了、改名，图片没有行数，测试文件标出来', async (t) => {
  const f = await copy(t, {
    '3 改了.txt': rows(900, '改之前'.repeat(8)), '4 删了.txt': '要删的\n也要删\n', '5 图.png': png(1),
    '旧名字.txt': rows(10), '旧图名.png': png(4), 'test/搬走的.mjs': 'export default 1;\n', 'test/a.mjs': '1;\n',
  });
  f.put({
    '1 新 加/中文 b/中文.txt': '新的一行\n又一行\n', '2 空的.txt': '', '2 老编码.txt': Buffer.from([0xc4, 0xe3, 0xba, 0xc3, 0x0a]),
    '3 改了.txt': rows(900, '改以后'.repeat(8)), '4 删了.txt': null, '5 图.png': png(2), '6 新图.png': png(3),
    '旧名字.txt': null, '7 新名字.txt': rows(10).replace('第 5 行', '改过的一行'), '旧图名.png': null, '8 新图名.png': png(4),
    'test/搬走的.mjs': null, '9 搬走的.mjs': 'export default 1;\n', 'src/a.spec.ts': 'test();\n', 'test/a.mjs': '2;\n',
  });
  const { code, diff, tree, files } = await f.look();
  assert.equal(code, 200);
  assert.ok(diff === f.raw(tree), '和直接跑 git diff 不一样：\n' + diff.slice(0, 3000));
  assert.deepEqual(files, [
    item('1 新 加/中文 b/中文.txt', 'added', 2, 0),
    item('2 空的.txt', 'added', 0, 0),
    item('2 老编码.txt', 'added', 1, 0),
    item('3 改了.txt', 'changed', 900, 900),
    item('4 删了.txt', 'deleted', 0, 2),
    item('5 图.png', 'changed', null, null),
    item('6 新图.png', 'added', null, null),
    item('7 新名字.txt', 'renamed', 1, 1, { was: '旧名字.txt' }),
    item('8 新图名.png', 'renamed', null, null, { was: '旧图名.png' }),
    item('9 搬走的.mjs', 'renamed', 0, 0, { was: 'test/搬走的.mjs', test: true }),
    item('src/a.spec.ts', 'added', 1, 0, { test: true }),
    item('test/a.mjs', 'changed', 1, 1, { test: true }),
  ]);
});

test('文件名里有引号、换行也认得准；普通文件换成软链接，算删了一个、新加一个', {
  skip: platformName() === 'win' && 'Windows 的文件名不能有这些字符',
}, async (t) => {
  const [odd, was, now] = ['1 "引号"\t制表\n换行\\反斜杠\x01.txt', '旧 "名字".txt', '2 新 "名字".txt'];
  const f = await copy(t, { [was]: rows(10), '3 换掉.txt': '普通文件\n' });
  f.put({ [odd]: '新的\n', [was]: null, [now]: rows(10), '3 换掉.txt': null });
  fs.symlinkSync('a.txt', path.join(f.worktree, '3 换掉.txt'));
  const { diff, tree, files } = await f.look();
  assert.equal(diff, f.raw(tree));
  assert.deepEqual(files, [
    item(odd, 'added', 1, 0),
    item(now, 'renamed', 0, 0, { was }),
    item('3 换掉.txt', 'deleted', 0, 1),
    item('3 换掉.txt', 'added', 1, 0),
  ]);
});

test('太长的文件只放前面一段，写清还有几行没放进来；别的文件完整', async (t) => {
  const f = await copy(t, { '2 小的.txt': '一\n' });
  // 新加的文件，内容前面有 6 行：diff --git、new file mode、index、---、+++、@@
  f.put({ '1 行多.txt': rows(5000), '2 小的.txt': '二\n', '3 字多.txt': rows(1000, '长'.repeat(200)), '4 刚好.txt': rows(1994) });
  const { code, diff, tree, files } = await f.look();
  assert.equal(code, 200);
  const [all, got] = [f.raw(tree), diff].map(sections);
  const note = (n) => `（这个文件太长，还有 ${n} 行没放进来）`;
  assert.deepEqual(got[0], [...all[0].slice(0, 2000), note(3006)]);
  // 这个是先到 200 KB 的：再放一行就超了
  const kept = got[2].length - 1;
  const size = (n) => Buffer.byteLength(all[2].slice(0, n).join('\n') + '\n');
  assert.ok(size(kept) <= 200 * 1024 && size(kept + 1) > 200 * 1024, `放了 ${kept} 行，${size(kept)} 字节`);
  assert.deepEqual(got[2], [...all[2].slice(0, kept), note(1006 - kept)]);
  assert.deepEqual([got.length, got[1], got[3]], [4, all[1], all[3]]);
  assert.deepEqual(files.map((x) => [x.path, x.add, x.del, x.cut]),
    [['1 行多.txt', 5000, 0, 3006], ['2 小的.txt', 1, 1, 0], ['3 字多.txt', 1000, 0, 1006 - kept], ['4 刚好.txt', 1994, 0, 0]]);
});

test('一行特别长的截到 2000 个字，后面的行照样在；改动文字超过 64 MB 也看得了', async (t) => {
  const f = await copy(t);
  f.put({
    '1 压缩过.js': Buffer.concat([Buffer.alloc(65 * 1024 * 1024, 'x'), Buffer.from('\n短的\n')]),
    '2 中文.txt': '字'.repeat(100000), '3 表情.txt': '😀'.repeat(2100), '4 刚好.txt': 'y'.repeat(1999) + '\n',
  });
  const { code, diff, files } = await f.look();
  assert.equal(code, 200);
  const long = (char) => '+' + char.repeat(1999) + '…'; // 前面的加号也算一个字
  const noEnd = '\\ No newline at end of file';
  assert.deepEqual(sections(diff).map((part) => part.slice(6)),
    [[long('x'), '+短的'], [long('字'), noEnd], [long('😀'), noEnd], ['+' + 'y'.repeat(1999)]]);
  assert.deepEqual(files.map((x) => [x.add, x.cut]), [[2, 0], [1, 0], [1, 0], [1, 0]]);
});

test('加起来太多：放不下的文件只留一行，排在它后面的再小也一样', async (t) => {
  const f = await copy(t);
  const names = Array.from({ length: 12 }, (_, i) => `大 ${String(i + 1).padStart(2, '0')}.txt`);
  const big = ('x'.repeat(500) + '\n').repeat(400); // 一个约 196 KB，10 个放得下，11 个就过 2 MB 了
  f.put(Object.fromEntries([...names.map((name) => [name, big]), ['小的.txt', '一行\n']]));
  const { code, diff, tree, files } = await f.look();
  assert.equal(code, 200);
  const [all, got] = [f.raw(tree), diff].map(sections);
  assert.deepEqual(got.slice(0, 10), all.slice(0, 10));
  assert.deepEqual(got.slice(10), all.slice(10).map(([head]) => [head, '（改动太多，这个文件没放进来）']));
  assert.deepEqual(files.map((x) => [x.path, x.add, x.cut]), [...names.map((name, i) => [name, 400, i < 10 ? 0 : 405]), ['小的.txt', 1, 6]]);
});

test('看改动、收下要算很久的时候，别的请求照常马上返回', async (t) => {
  const f = await copy(t);
  f.put({ 'a.txt': '改了' });
  const run = f.planned({ status: 'done', settled: true, steps: [{ step: 1, seat: 'writer', jobId: ID, state: 'done' }], receipt: { look: ['没有自动验收'], text: '' } });
  const git = slowGit(f, 'add');
  let done = 0;
  const both = [f.look(), f.request(`/api/runs/${run.id}/adopt`, 'POST', { seen: '看过的是别的' })].map(async (r) => {
    const back = await r;
    done += 1;
    return back;
  });
  assert.ok(await until(() => git.calls('add') === 2, 30000), '没走到算指纹那一步');
  const state = await f.request('/api/state');
  assert.deepEqual([state.code, done], [200, 0]);
  git.go();
  const [look, adopt] = await Promise.all(both);
  assert.deepEqual([look.code, look.files.length, adopt.code, adopt.body.look], [200, 1, 409, ['改动后来又变过']]);
});

test('同一张单同时点两次，只算一次；算完再点，重新算', async (t) => {
  const f = await copy(t);
  f.put({ 'a.txt': '改了' });
  const git = slowGit(f, 'add');
  const twice = [f.look(), f.look()];
  assert.ok(await until(() => git.calls('add'), 30000), '没走到算指纹那一步');
  git.go();
  const [one, two] = await Promise.all(twice);
  assert.deepEqual(one, two);
  assert.deepEqual([one.code, git.calls('add')], [200, 1]);
  f.put({ 'a.txt': '又改了' });
  assert.match((await f.look()).diff, /^\+又改了$/m);
  assert.equal(git.calls('add'), 2);
});

test('git 出错、没装 git：回 500 和那句话，原因写进日志', async (t) => {
  const f = await copy(t);
  f.put({ 'a.txt': '改了' });
  const log = t.mock.method(console, 'error', () => {});
  const fails = async (why) => {
    assert.deepEqual(await f.look(), { code: 500, error: '没读到改动。过一会儿再试，还是不行就跟项目经理说一声。' });
    assert.match(log.mock.calls.at(-1).arguments.join(' '), why);
  };
  const bin = path.join(f.root, 'bad-git');
  fs.mkdirSync(bin);
  Object.assign(process.env, fakeGit(bin, "if (command.includes('diff')) { console.error('fatal: 假装坏了'); process.exit(128); }"));
  await fails(/假装坏了/);
  process.env.PATH = path.join(f.root, 'no-git');
  await fails(/ENOENT|找不到命令/);
});

test('git 一直不返回：到时候停掉、报错，临时文件清干净；之后照样能看', async (t) => {
  const f = await copy(t);
  f.put({ 'a.txt': '改了' });
  const git = slowGit(f, 'read-tree');
  const { copyDiff } = await f.mod('copy-diff');
  const left = () => fs.readdirSync(f.C.STATE).filter((name) => name.startsWith('check-'));
  await assert.rejects(copyDiff(f.C.getJob(ID), { wait: 1500 }), /git read-tree HEAD 等了 1\.5 秒还没做完，停掉了/);
  assert.deepEqual(left(), []);
  const pid = git.pid(); // 电脑太忙时，它可能还没走到记进程号那一步就被停掉了
  assert.ok(!pid || await until(() => !f.C.isAlive(pid)), 'git 没停掉');
  git.go();
  assert.equal((await f.look()).code, 200);
  assert.deepEqual(left(), []);
});

test('用户自己的 git 设了带颜色、换别的工具来比、不认改名、不写 a/ b/：看到的还是平常的样子', async (t) => {
  const f = await copy(t, { '旧名字.txt': rows(10) });
  f.put({ 'a.txt': '改了\n', '旧名字.txt': null, '新名字.txt': rows(10) });
  const before = await f.look();
  assert.deepEqual(before.files.map((x) => [x.path, x.state]), [['a.txt', 'changed'], ['新名字.txt', 'renamed']]);
  fs.writeFileSync(path.join(f.root, '.gitconfig'), '[color]\n\tui = always\n[diff]\n\texternal = zk-no-such-tool\n\trenames = false\n\tnoprefix = true\n');
  assert.notEqual(f.raw(before.tree), before.diff, '这份设置没起作用，测不出什么');
  assert.deepEqual(await f.look(), before);
});

test('没有改动时 files 是空的；审查单、处理过的、副本不在了的只有 diff', async (t) => {
  const f = await copy(t);
  const { C } = f;
  assert.deepEqual(await f.look(), { code: 200, diff: '（没有改动）', tree: f.git(f.worktree, 'rev-parse', 'HEAD^{tree}'), files: [] });
  const review = 'cc-1222-000000-0002';
  const diffFile = C.jobDiff(review);
  fs.writeFileSync(diffFile, 'diff --git a/x b/x\n');
  C.saveJob({ ...C.getJob(ID), id: review, kind: 'claude', mode: 'review', diffFile });
  assert.deepEqual(await f.look(review), { code: 200, diff: 'diff --git a/x b/x\n' });
  C.updateJob(ID, { outcome: 'adopted' });
  assert.deepEqual(await f.look(), { code: 200, diff: '（该改动已采纳并合并，可在项目版本记录中查看）' });
  C.updateJob(ID, { outcome: undefined, worktree: path.join(f.root, '没有的') });
  assert.deepEqual(await f.look(), { code: 200, diff: '（没有可看的改动）' });
});
