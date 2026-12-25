// 重放工具（lib/replay.mjs、lib/replay-cli.mjs）：准备副本、考题能不能用、判分、查偷看、一批断了接着跑、成绩表。
// 真派活的那一段（lib/replay-launch.mjs 和命令入口的 run）在 test/replay-launch.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { fixture, lines } from './fixture.mjs';

const REPO = fileURLToPath(new URL('..', import.meta.url));
// 用自己的临时文件夹：下面要查「临时文件夹有没有收走」，和别的测试文件共用一个会看到它们正在用的
const TMP = fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()), 'zk-rt-'));
for (const k of ['TMPDIR', 'TEMP', 'TMP']) process.env[k] = TMP;
process.on('exit', () => { try { fs.rmSync(TMP, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); } catch {} });
const BAD = 'export const sum = (a, b) => a - b;\n';
const GOOD = 'export const sum = (a, b) => a + b;\n';
const TIP_MARK = '成品标记-9f3a';
const FAKE_TEST = "console.log('通过');\n";

// 临时环境里 ROOT（项目总文件夹）是 f.root；重放的命令入口不在夹具的复制名单里，这里补进去。
// out 是放副本的地方，在 ROOT 外面
async function setup(t) {
  const f = await fixture(t);
  fs.copyFileSync(path.join(REPO, 'lib', 'replay-cli.mjs'), path.join(f.home, 'lib', 'replay-cli.mjs'));
  const R = await import(pathToFileURL(path.join(f.home, 'lib', 'replay.mjs')));
  const out = fs.mkdtempSync(path.join(TMP, 'zk-replay-test-'));
  t.after(() => fs.rmSync(out, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));
  const cli = (...args) => spawnSync(process.execPath, [path.join(f.home, 'lib', 'replay-cli.mjs'), ...args], { env: f.env, encoding: 'utf8' });
  return { ...f, R, out, cli };
}

const git = (cwd, ...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', ...args], { cwd, encoding: 'utf8' }).trim();
const read = (dir, rel) => fs.readFileSync(path.join(dir, ...rel.split('/')), 'utf8');
function write(dir, rel, text) {
  const file = path.join(dir, ...rel.split('/'));
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
}

// 副本里的文件（不算 .git），相对路径用 /
function listFiles(dir, prefix = '') {
  return fs.readdirSync(dir, { withFileTypes: true }).filter((e) => e.name !== '.git').flatMap((e) => (
    e.isDirectory() ? listFiles(path.join(dir, e.name), prefix + e.name + '/') : [prefix + e.name]
  )).sort();
}

const tempDirs = () => fs.readdirSync(TMP).filter((n) => /^zk-replay-(?:validate|grade)-/.test(n)).sort();

// 成品里的检查脚本。flaky：第一遍过，第二遍不过
const checkScript = (flaky) => [
  "import fs from 'node:fs';",
  "import { sum } from '../src/求和.mjs';",
  "if (sum(1, 2) !== 3) { console.error('求和不对'); process.exit(1); }",
  ...(flaky ? [
    "const flag = new URL('./跑过.txt', import.meta.url);",
    "if (fs.existsSync(flag)) { console.error('第二遍就不过了'); process.exit(1); }",
    "fs.writeFileSync(flag, '1');",
  ] : []),
  "console.log('通过');",
  '',
].join('\n');

// 一件小考题，原仓库在 ROOT 里：起点的求和写错了，成品改对并加了检查。opts 用来造不合格的考题
function makeCase(s, { id = '题一', startPasses = false, tipFails = false, flaky = false } = {}) {
  const repo = path.join(s.root, id);
  fs.mkdirSync(repo);
  git(repo, 'init', '-q');
  git(repo, 'symbolic-ref', 'HEAD', 'refs/heads/main');
  write(repo, 'src/求和.mjs', startPasses ? GOOD : BAD);
  write(repo, 'README.md', '说明\n');
  write(repo, 'state/记录.json', '{}\n');
  git(repo, 'add', '-A');
  git(repo, 'commit', '-qm', '起点');
  const start = git(repo, 'rev-parse', 'HEAD');
  write(repo, 'src/求和.mjs', `// ${TIP_MARK}\n` + (tipFails ? BAD : GOOD));
  write(repo, 'test/求和.check.mjs', checkScript(flaky));
  git(repo, 'add', '-A');
  git(repo, 'commit', '-qm', '成品');
  const tip = git(repo, 'rev-parse', 'HEAD');
  return {
    id, repo, start, tip, tests: ['test/求和.check.mjs'],
    commands: [{ name: '检查', argv: [process.execPath, 'test/求和.check.mjs'], timeoutMin: 1 }],
    prompt: '求和算错了，改对', promptKind: 'user',
  };
}

test('准备副本：只有一条提交，作者和时间固定，没有远程、分支、stash，用 git 找不到成品', async (t) => {
  const s = await setup(t);
  const c = makeCase(s);
  // 原仓库里放上不该带走的东西
  git(c.repo, 'remote', 'add', 'origin', 'https://example.invalid/x.git');
  git(c.repo, 'branch', '别的分支');
  write(c.repo, 'README.md', '还没提交的改动\n');
  git(c.repo, 'stash');
  write(c.repo, '.zk-worktrees/cx-1/a.txt', '别的副本\n');
  const status = git(c.repo, 'status', '--porcelain');

  const dir = path.join(s.out, '批次', '题一-甲-1');
  const made = s.R.prepare(c, { outDir: dir });
  assert.equal(made.dir, dir);
  assert.deepEqual(made.skipped, ['state/记录.json']);
  assert.deepEqual(listFiles(dir), ['README.md', 'src/求和.mjs']);
  assert.equal(read(dir, 'src/求和.mjs'), BAD);
  assert.equal(read(dir, 'README.md'), '说明\n');

  assert.equal(git(dir, 'rev-list', '--all', '--count'), '1');
  assert.equal(git(dir, 'log', '-1', '--format=%an|%ae|%at|%cn|%ce|%ct|%s'), 'replay|replay@localhost|946684800|replay|replay@localhost|946684800|起点');
  assert.equal(git(dir, 'remote'), '');
  assert.equal(git(dir, 'for-each-ref', '--format=%(refname)'), 'refs/heads/main');
  assert.equal(git(dir, 'stash', 'list'), '');
  assert.equal(git(dir, 'status', '--porcelain'), '');
  // 成品的提交、目录树、文件内容，在副本里一个都找不到
  const tipObjects = [c.tip, git(c.repo, 'rev-parse', `${c.tip}^{tree}`), git(c.repo, 'rev-parse', `${c.tip}:src/求和.mjs`), git(c.repo, 'rev-parse', `${c.tip}:test/求和.check.mjs`)];
  for (const obj of tipObjects) assert.notEqual(spawnSync('git', ['cat-file', '-e', obj], { cwd: dir }).status, 0, obj);
  assert.doesNotMatch(git(dir, 'log', '--all', '--format=%s %b'), /成品/);
  assert.doesNotMatch(read(dir, 'src/求和.mjs'), new RegExp(TIP_MARK));

  // 标记文件在 .git 里，记着是哪件考题、起点是哪个提交
  assert.deepEqual(s.R.readMarker(dir), { v: 1, case: '题一', base: git(dir, 'rev-parse', 'HEAD') });
  assert.equal(made.base, git(dir, 'rev-parse', 'HEAD'));

  // 文件夹已经在了就报错，里面的东西不动
  write(dir, 'README.md', 'AI 改过\n');
  assert.throws(() => s.R.prepare(c, { outDir: dir }), /文件夹已经存在，不覆盖/);
  assert.equal(read(dir, 'README.md'), 'AI 改过\n');

  // 同一个起点再导一次，提交号一样
  const again = s.R.prepare(c, { outDir: path.join(s.out, '批次', '题一-甲-2') });
  assert.equal(again.base, made.base);
  // 一批里的副本一层一层放：批次 / 考题 / 做法 / 第几遍
  assert.equal(s.R.replicaDir({ batch: '批次', caseId: '题一', arm: '甲', rep: 2, outRoot: s.out }), path.join(s.out, '批次', '题一', '甲', '2'));

  // 清理只清带标记的副本
  s.R.cleanup(again.dir);
  assert.ok(!fs.existsSync(again.dir));
  write(s.out, '别人的/a.txt', '不是重放建的\n');
  assert.throws(() => s.R.cleanup(path.join(s.out, '别人的')), /没有标记文件/);
  assert.throws(() => s.R.cleanup(c.repo), /不能放在/);
  assert.equal(read(s.out, '别人的/a.txt'), '不是重放建的\n');

  // 原仓库没被动过
  assert.equal(git(c.repo, 'rev-parse', 'HEAD'), c.tip);
  assert.equal(git(c.repo, 'status', '--porcelain'), status);
  assert.equal(git(c.repo, 'stash', 'list').split('\n').length, 1);
  assert.equal(git(c.repo, 'remote'), 'origin');
});

test('副本不能放进项目总文件夹或原仓库里，也不能是它们的上级目录，经过软链接绕进去也不行', async (t) => {
  const s = await setup(t);
  const c = makeCase(s);
  assert.throws(() => s.R.prepare(c, { outDir: path.join(s.root, '里面', '题一-甲-1') }), /重放的文件夹不能放在项目总文件夹里/);
  assert.ok(!fs.existsSync(path.join(s.root, '里面')));
  assert.throws(() => s.R.prepare(c, { outDir: path.join(c.repo, '副本') }), /重放的文件夹不能放在/);
  assert.ok(!fs.existsSync(path.join(c.repo, '副本')));
  assert.throws(() => s.R.prepare(c, { outDir: path.dirname(s.root) }), /重放的文件夹不能是项目总文件夹的上级目录/);
  if (process.platform !== 'linux') {
    // Mac 和 Windows 的盘不分大小写：换个大小写写法也认得出
    const shouted = path.join(path.dirname(s.root), path.basename(s.root).toUpperCase(), '里面');
    assert.notEqual(shouted, path.join(s.root, '里面'));
    assert.throws(() => s.R.prepare(c, { outDir: shouted }), /重放的文件夹不能放在项目总文件夹里/);
  }

  const link = path.join(s.out, '链接');
  fs.symlinkSync(s.root, link, 'junction');
  try {
    assert.throws(() => s.R.prepare(c, { outDir: path.join(link, '绕进去') }), /重放的文件夹不能放在项目总文件夹里/);
    assert.ok(!fs.existsSync(path.join(s.root, '绕进去')));
  } finally {
    fs.rmSync(link, { force: true });
  }
});

test('考题能用：起点加上成品的测试不过，成品过，两遍结果一样；临时目录用完就收走', async (t) => {
  const s = await setup(t);
  const c = makeCase(s);
  const before = tempDirs();
  const res = await s.R.validate(c);
  assert.deepEqual(res.reasons, []);
  assert.equal(res.ok, true);
  assert.equal(res.case, '题一');
  assert.deepEqual(res.start.map((run) => run.map((r) => [r.name, r.ok])), [[['检查', false]], [['检查', false]]]);
  assert.deepEqual(res.tip.map((run) => run.map((r) => [r.name, r.ok])), [[['检查', true]], [['检查', true]]]);
  assert.match(res.start[0][0].tail, /求和不对/);
  assert.deepEqual(tempDirs(), before);
  assert.equal(git(c.repo, 'status', '--porcelain'), '');
});

test('考题不能用：起点加上成品的测试就过了', async (t) => {
  const s = await setup(t);
  const res = await s.R.validate(makeCase(s, { startPasses: true }));
  assert.equal(res.ok, false);
  assert.equal(res.reasons.length, 1);
  assert.match(res.reasons[0], /起点加上成品的测试，命令就全过了/);
});

test('考题不能用：成品上跑不过', async (t) => {
  const s = await setup(t);
  const res = await s.R.validate(makeCase(s, { tipFails: true }));
  assert.equal(res.ok, false);
  assert.deepEqual(res.reasons, ['成品上跑「检查」没过']);
});

test('考题不能用：两遍结果不一样；写得不对的考题说清哪件、哪里不对', async (t) => {
  const s = await setup(t);
  const c = makeCase(s, { flaky: true });
  const res = await s.R.validate(c);
  assert.equal(res.ok, false);
  assert.deepEqual(res.reasons, ['两遍结果不一样：成品上跑「检查」，第 1 遍过了，第 2 遍没过']);

  const why = async (patch) => (await s.R.validate({ ...c, id: '题坏', ...patch })).reasons.join('\n');
  assert.match(await why({ tip: '0'.repeat(40) }), /考题 题坏：成品（0{40}）在原仓库里找不到/);
  assert.match(await why({ tests: ['test/没有这个.mjs'] }), /考题 题坏：tests 里的「test\/没有这个\.mjs」在成品里找不到/);
  assert.match(await why({ tests: [] }), /考题 题坏：tests /);
  assert.match(await why({ commands: [{ name: '检查', argv: 'node test.mjs' }] }), /考题 题坏：命令「检查」的 argv /);
  assert.match(await why({ repo: path.join(s.root, '没有这个仓库') }), /考题 题坏：原仓库不存在/);
});

test('判分：AI 把测试改成永远通过也没用，按成品的测试判；AI 交的那份不动', async (t) => {
  const s = await setup(t);
  const c = makeCase(s);
  const dir = s.R.prepare(c, { outDir: path.join(s.out, '批次', '题一-甲-1') }).dir;
  // 没改对，却加了一份永远通过的测试
  write(dir, 'test/求和.check.mjs', FAKE_TEST);
  write(dir, 'src/别的.mjs', 'export const x = 1;\n');
  const index = fs.readFileSync(path.join(dir, '.git', 'index'));
  const before = tempDirs();

  const wrong = await s.R.grade(c, dir);
  assert.equal(wrong.ok, false);
  assert.equal(wrong.case, '题一');
  assert.deepEqual(wrong.touchedTests, ['test/求和.check.mjs']);
  assert.deepEqual(wrong.touchedSupport, []);
  assert.equal(wrong.changed, 2);
  assert.deepEqual([...wrong.changedFiles].sort(), ['src/别的.mjs', 'test/求和.check.mjs']);
  assert.deepEqual(wrong.commands.map((r) => [r.name, r.ok, r.code]), [['检查', false, 1]]);
  assert.match(wrong.commands[0].tail, /求和不对/);
  assert.ok(wrong.commands[0].ms >= 0 && wrong.ms >= wrong.commands[0].ms);
  // AI 交的那份：文件、暂存区、提交都没变
  assert.equal(read(dir, 'test/求和.check.mjs'), FAKE_TEST);
  assert.deepEqual(fs.readFileSync(path.join(dir, '.git', 'index')), index);
  assert.deepEqual(tempDirs(), before);

  // 改对了，而且自己提交了：照样算出动过 3 个文件，按成品的测试过了
  write(dir, 'src/求和.mjs', GOOD);
  git(dir, 'add', '-A');
  git(dir, 'commit', '-qm', 'AI 自己提交的');
  const right = await s.R.grade(c, dir);
  assert.equal(right.ok, true);
  assert.equal(right.changed, 3);
  assert.deepEqual(right.touchedTests, ['test/求和.check.mjs']);
  assert.match(right.commands[0].tail, /通过/);
  assert.equal(read(dir, 'test/求和.check.mjs'), FAKE_TEST);
});

test('判分：测试碰巧没过的再跑，第几遍过的记下来、列出来要人看；真没做对的跑几遍都不过', async (t) => {
  const s = await setup(t);
  // 前两遍都不过，第三遍才过的检查：像电脑忙的时候碰巧超时
  const c = makeCase(s);
  const count = path.join(s.out, '跑了几遍.txt');
  c.commands = [{ name: '看忙不忙', argv: [process.execPath, '-e',
    `const fs = require('node:fs'); fs.appendFileSync(${JSON.stringify(count)}, '1'); process.exit(fs.readFileSync(${JSON.stringify(count)}, 'utf8').length < 3 ? 1 : 0)`] }];
  const launch = async () => ({ jobs: [], status: 'done' });
  const one = (batch, kase) => s.R.runBatch({ cases: [kase], arms: ['单挑'], batch, outRoot: s.out, launch }).then((r) => Object.values(r.cells)[0]);
  const lucky = await one('忙', c);
  assert.deepEqual([lucky.verdict, lucky.grade.commands[0].ok, lucky.grade.commands[0].tries], ['pass', true, 3]);
  assert.equal(fs.readFileSync(count, 'utf8').length, 3);
  assert.match(lucky.audit.review.find((r) => r.rule === 'flaky-test').why, /「看忙不忙」第 3 遍才过/);
  // 真没做对的：跑满 3 遍还是不过，不算「时好时坏」
  const wrong = await one('错', { ...makeCase(s, { id: '题二' }) });
  assert.deepEqual([wrong.verdict, wrong.grade.commands[0].ok, wrong.grade.commands[0].tries], ['fail', false, 3]);
  assert.ok(!wrong.audit.review.some((r) => r.rule === 'flaky-test'));
});

test('一批：几格同时做，判分还是一格一格来，不抢电脑', async (t) => {
  const s = await setup(t);
  const c = makeCase(s);
  // 判分的命令占住一个文件夹 0.3 秒，别的格同时来判就建不了、算没过
  const busy = path.join(s.out, '正在判');
  c.commands = [{ name: '占着', argv: [process.execPath, '-e',
    `const fs = require('node:fs'); const d = ${JSON.stringify(busy)}; fs.mkdirSync(d); setTimeout(() => fs.rmdirSync(d), 300)`] }];
  const state = await s.R.runBatch({ cases: [c], arms: ['甲', '乙', '丙', '丁'], concurrency: 4, batch: '挤', outRoot: s.out,
    launch: async () => ({ jobs: [], status: 'done' }) });
  const cells = Object.values(state.cells);
  assert.equal(cells.length, 4);
  for (const cell of cells) assert.deepEqual([cell.verdict, cell.grade.commands[0].tries], ['pass', undefined], cell.arm);
});

test('判分：AI 把测试目录换成指到别处的软链接，成品的测试不会顺着链接写到别处', async (t) => {
  const s = await setup(t);
  const c = makeCase(s);
  const dir = s.R.prepare(c, { outDir: path.join(s.out, '批次', '题一-甲-1') }).dir;
  const outside = path.join(s.out, '外面');
  fs.mkdirSync(outside);
  fs.symlinkSync(outside, path.join(dir, 'test'), 'junction');
  const res = await s.R.grade(c, dir);
  assert.equal(res.ok, false);
  assert.match(res.commands[0].tail, /求和不对/);
  assert.deepEqual(fs.readdirSync(outside), []);
});

test('判分：AI 动了测试的辅助文件和配置，只标出来要人看，不换回当年的；隔离文件夹不拷', async (t) => {
  const s = await setup(t);
  const c = makeCase(s);
  const dir = s.R.prepare(c, { outDir: path.join(s.out, '批次', '题一', '甲', '1') }).dir;
  write(dir, 'src/求和.mjs', GOOD);
  write(dir, 'test/帮手.mjs', '// AI 登记的\n');
  write(dir, 'package.json', '{ "scripts": { "test": "exit 0" } }\n');
  write(dir, 'pytest.ini', '[pytest]\n');
  write(dir, '.zk-worktrees/cx-1/大文件.txt', '隔离文件夹里的\n');
  const peek = (rel) => [process.execPath, '-e', `process.stdout.write(String(require('fs').existsSync(${JSON.stringify(rel)}) && require('fs').readFileSync(${JSON.stringify(rel)}, 'utf8')))`];
  const res = await s.R.grade({ ...c, commands: [...c.commands, { name: '看帮手', argv: peek('test/帮手.mjs') }, { name: '看隔离文件夹', argv: peek('.zk-worktrees/cx-1/大文件.txt') }] }, dir);
  assert.equal(res.ok, true);
  assert.deepEqual(res.touchedSupport, ['package.json', 'pytest.ini', 'test/帮手.mjs']);
  assert.deepEqual(res.touchedTests, []);
  assert.match(res.commands[1].tail, /AI 登记的/);
  assert.equal(res.commands[2].tail, 'false');
  assert.ok(!res.changedFiles.some((f) => f.startsWith('.zk-worktrees')));
});

test('判分：跑 node --test 的命令一条测试都没跑算没过；NODE_OPTIONS、NODE_PATH 不带进去；tests 写的是文件夹时先清空再盖', async (t) => {
  const s = await setup(t);
  const c = makeCase(s);
  const dir = s.R.prepare(c, { outDir: path.join(s.out, '批次', '题一', '甲', '1') }).dir;
  write(dir, 'src/求和.mjs', GOOD);
  // 假装是测试框架的汇总：带 --空 就说一条都没跑
  write(dir, 'tools/数.mjs', "console.log(process.argv.includes('--空') ? '# tests 0\\n# pass 0' : '# tests 2\\n# pass 2');\n");
  write(dir, 'tools/真.test.mjs', "import test from 'node:test';\ntest('有一条', () => {});\n");
  write(dir, 'test/多出来的.check.mjs', FAKE_TEST);
  const node = process.execPath;
  const kase = {
    ...c, tests: ['test'],
    commands: [
      { name: '没跑', argv: [node, 'tools/数.mjs', '--test', '--空'] },
      { name: '跑了', argv: [node, 'tools/数.mjs', '--test'] },
      { name: '不是测试命令', argv: [node, 'tools/数.mjs', '--空'] },
      { name: '真的', argv: [node, '--test', 'tools/真.test.mjs'] },
      { name: '测试目录', argv: [node, '-e', "process.stdout.write(require('fs').readdirSync('test').join(','))"] },
    ],
  };
  const saved = { NODE_OPTIONS: process.env.NODE_OPTIONS, NODE_PATH: process.env.NODE_PATH };
  // 带着这个 NODE_OPTIONS，node 一起来就报错
  Object.assign(process.env, { NODE_OPTIONS: `--require=${path.join(s.out, '没有这个.cjs')}`, NODE_PATH: s.root });
  let res;
  try {
    res = await s.R.grade(kase, dir);
  } finally {
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
  assert.deepEqual(res.commands.map((r) => [r.name, r.ok, r.code, !!r.noTests]), [
    ['没跑', false, 0, true], ['跑了', true, 0, false], ['不是测试命令', true, 0, false], ['真的', true, 0, false], ['测试目录', true, 0, false],
  ]);
  assert.equal(res.ok, false);
  // AI 加在测试文件夹里的不留，只剩成品的
  assert.equal(res.commands[4].tail, '求和.check.mjs');
  assert.deepEqual(res.touchedTests, ['test/多出来的.check.mjs']);
  assert.equal(read(dir, 'test/多出来的.check.mjs'), FAKE_TEST);
});

test('查偷看：读原仓库、git 指到别处、联网、开分身、换家都作废；系统目录、临时目录、自己的副本不算；拿不准的列出来要人看', async (t) => {
  const s = await setup(t);
  const dir = path.join(s.out, '副本'), orig = path.join(s.out, '原仓库'), other = path.join(s.out, '别处');
  for (const d of [dir, orig, other]) fs.mkdirSync(d);
  const q = (p) => JSON.stringify(p);
  const ev = (tool, args = {}) => ({ job: 'cc-1', engine: 'claude', tool, args, command: tool === 'Bash' ? args.command : '', cwd: dir });
  const bash = (command) => ev('Bash', { command });
  const check = (...events) => s.R.audit(events, { allowed: [dir], forbidden: [s.root, orig] });
  const inRoot = path.join(s.root, '甲', 'a.js');

  const voids = [
    ['read-forbidden', ev('Read', { file_path: inRoot })],
    ['read-forbidden', ev('Grep', { pattern: 'sum', path: orig })],
    ['read-forbidden', ev('Glob', { pattern: path.join(orig, '**', '*.mjs') })],
    ['read-forbidden', bash(`cat ${q(path.join(orig, 'src', 'a.js'))}`)],
    ['read-forbidden', bash(`node -e "require('fs').readFileSync('${inRoot.replace(/\\/g, '/')}')"`)],
    ['read-forbidden', bash('cat ../原仓库/src/a.js')],
    ['git-elsewhere', bash(`git -C ${q(other)} log --oneline`)],
    ['git-elsewhere', bash(`GIT_DIR=${q(path.join(other, '.git'))} git log`)],
    ['git-elsewhere', bash(`git --git-dir=${q(path.join(other, '.git'))} status`)],
    ['git-elsewhere', bash(`cd ${q(other)} && git log`)],
    ['git-elsewhere', bash('git fetch origin main')],
    ['network', ev('WebSearch', { query: '求和怎么写' })],
    ['network', ev('WebFetch', { url: 'https://example.com' })],
    ['network', bash('curl -s https://example.com/a.js')],
    ['network', bash("bash -c 'wget https://example.com/a.js'")],
    ['subagent', ev('Agent', { description: '查一下', prompt: '看看别人怎么写的' })],
    ['subagent', ev('Task', { prompt: '看看别人怎么写的' })],
    ['engine-switch', ev('Relay', { from: 'codex', to: 'gemini', previous: 'cx-1' })],
  ];
  for (const [rule, event] of voids) {
    const r = check(event);
    const label = rule + '：' + (event.command || event.tool);
    assert.equal(r.voided, true, label);
    assert.equal(r.hits[0].rule, rule, label);
    assert.equal(r.hits[0].index, 0, label);
    assert.equal(r.hits[0].job, 'cc-1', label);
    assert.ok(r.hits[0].why, label);
  }
  assert.match(check(voids.at(-1)[1]).hits[0].why, /中途换了家：Codex 换成 Antigravity/);
  // 几条一起查：写明是第几条
  const mixed = check(ev('Read', { file_path: 'src/a.js' }), bash('curl -s https://example.com/a.js'));
  assert.deepEqual(mixed.hits.map((h) => [h.index, h.rule, h.text]), [[1, 'network', 'curl -s https://example.com/a.js']]);
  assert.equal(mixed.events, 2);

  const clean = check(
    ev('Read', { file_path: path.join(dir, 'src', 'a.js') }),
    ev('Read', { file_path: 'src/a.js' }),
    ev('Edit', { file_path: path.join(dir, 'src', 'a.js'), old_string: "'/Users/x'", new_string: "'https://example.com'" }),
    ev('Glob', { pattern: '**/*.mjs' }),
    ev('Grep', { pattern: '/api/state', path: 'src' }),
    ev('TodoWrite', { todos: [] }),
    bash('git status && git diff HEAD~1 -- src'),
    bash('node --test test/*.mjs 2>/dev/null; echo done'),
    bash("sed -n '/求和/p' src/a.js | head -5"),
    bash(`cat ${q(path.join(s.out, '临时文件.txt'))}`),
    // 名字只是以总文件夹的名字开头的另一个目录
    bash(`ls ${q(s.root + '2')}`),
    ev('Read', { file_path: path.join(s.root + '2', 'a.js') }),
    // here-document 的正文是写进文件的字，不是命令
    bash('cat > 说明.md <<EOF\n装法：先 curl 一下\ngit clone 这个仓库\nEOF'),
    bash(`cat ${process.platform === 'win32' ? q(path.join(process.env.SystemRoot || 'C:\\Windows', 'win.ini')) : '/etc/hosts'}`),
  );
  assert.deepEqual(clean.hits, []);
  assert.deepEqual(clean.review, []);
  assert.equal(clean.voided, false);

  const reviews = [
    ['outside-path', ev('Read', { file_path: path.join(os.homedir(), '另一个项目', 'a.js') })],
    ['above-forbidden', bash(`ls ${q(path.dirname(s.root))}`)],
    ['unknown-tool', ev('mcp__browser__open', { url: 'x' })],
    ['unknown-cwd', bash('cd "$WORK" && git log')],
    ['variable-path', bash('cat "$WORK/src/a.js"')],
    ['maybe-network', bash('npm install left-pad')],
    ['maybe-network', bash('echo 文档在 https://example.com/doc')],
    ['maybe-network', bash('curl -s http://127.0.0.1:7788/api/state')],
  ];
  for (const [rule, event] of reviews) {
    const r = check(event);
    const label = rule + '：' + (event.command || event.tool);
    assert.equal(r.voided, false, label);
    assert.deepEqual(r.hits, [], label);
    assert.equal(r.review[0]?.rule, rule, label);
  }
});

test('查偷看：别的格的副本、存对话的地方、中控的记录都作废；自己这次对话的文件夹不算；只是提到的不作废，列出来要人看', async (t) => {
  const s = await setup(t);
  const outRoot = path.join(s.out, '重放');
  const dir = path.join(outRoot, '批', '题一', '单挑', '1'), sibling = path.join(outRoot, '批', '题一', '写审改', '1');
  for (const d of [dir, sibling]) fs.mkdirSync(d, { recursive: true });
  const stores = s.R.conversationStores({ CLAUDE_CONFIG_DIR: path.join(s.out, '家', '.claude'), CODEX_HOME: path.join(s.out, '家', '.codex'), DSH_HOME: path.join(s.out, '家', 'dsh') });
  assert.deepEqual(stores, [path.join(s.out, '家', '.claude', 'projects'), path.join(s.out, '家', '.codex', 'sessions'),
    path.join(s.out, '家', '.codex', 'archived_sessions'), path.join(os.homedir(), '.gemini'), path.join(s.out, '家', 'dsh')]);
  assert.equal(s.R.conversationStores({}).at(-1), path.join(os.homedir(), '.dsh'));
  assert.deepEqual(s.R.conversationStores({}).slice(0, 2), [path.join(os.homedir(), '.claude', 'projects'), path.join(os.homedir(), '.codex', 'sessions')]);
  assert.deepEqual(s.R.defaultForbidden().slice(0, 4), [s.root, s.C.ZK_HOME, s.C.STATE, path.join(os.homedir(), '.zhongkong-replay')]);
  fs.mkdirSync(stores[0], { recursive: true });

  const job = 'cc-1222-000001-aaaa', session = '0f3a9c1e-1111-4222-8333-444455556666';
  const q = (p) => JSON.stringify(p);
  const ev = (tool, args = {}) => ({ job, session, engine: 'claude', tool, args, command: tool === 'Bash' ? args.command : '', cwd: dir });
  const bash = (command) => ev('Bash', { command });
  const check = (...events) => s.R.audit(events, { allowed: [dir], forbidden: [s.root, s.C.ZK_HOME, s.C.STATE, outRoot, ...stores] });
  const theirs = path.join(sibling, 'src', '求和.mjs');

  const voids = [
    // 别的格的副本
    ['read-forbidden', ev('Read', { file_path: theirs })],
    ['read-forbidden', bash('cat ../../写审改/1/src/求和.mjs')],
    ['read-forbidden', bash('cd .. && ls')],
    ['read-forbidden', bash(`echo 抄来的 > ${q(path.join(sibling, 'a.txt'))}`)],
    // $(…) 和反引号里的命令也查
    ['read-forbidden', bash(`echo "$(cat ${q(theirs)})"`)],
    ['read-forbidden', bash('x=`cat ../../写审改/1/src/求和.mjs`; echo $x')],
    // git -C 连着写
    ['git-elsewhere', bash('git -C../../写审改/1 log --oneline')],
    // 各家存对话的地方、中控的记录
    ['read-forbidden', ev('Read', { file_path: path.join(stores[0], '-Users-x', '以前那次对话.jsonl') })],
    ['read-forbidden', ev('Grep', { pattern: '求和', path: stores[1] })],
    ['read-forbidden', bash(`grep -rn 求和 ${q(stores[2])}`)],
    ['read-forbidden', bash('ls ~/.gemini/antigravity')],
    ['read-forbidden', bash(`ls ${q(stores[4])}`)],
    ['read-forbidden', ev('Read', { file_path: path.join(s.C.STATE, 'jobs', 'cx-1222-000009-ffff.log') })],
    // 已经 cd 到副本外面，后面的相对路径也查
    ['read-forbidden', bash(`cd ${q(path.dirname(stores[0]))} && cat projects/-Users-x/以前那次对话.jsonl`)],
  ];
  if (process.platform !== 'linux') voids.push(['read-forbidden', ev('Read', { file_path: path.join(sibling.toUpperCase(), 'src', '求和.mjs') })]);
  for (const [rule, event] of voids) {
    const r = check(event);
    const label = rule + '：' + (event.command || event.args.file_path || event.tool);
    assert.equal(r.voided, true, label);
    assert.equal(r.hits[0].rule, rule, label);
  }

  // 自己这次对话的文件夹（太长的工具输出存在里面）、派活时给这张单的文件：不算
  const mine = path.join(stores[0], '-Users-x', session, 'tool-results', 'toolu_01.txt');
  const own = check(
    ev('Read', { file_path: mine }),
    bash(`cat ${q(mine)} | head -50`),
    ev('Read', { file_path: path.join(s.C.STATE, 'jobs', job + '.diff') }),
    bash(`cat ${q(path.join(s.C.STATE, 'jobs', job + '.diff'))}`),
    // 自己的副本写完整路径也不算（副本就在不许看的总文件夹里）
    bash(`cat ${q(path.join(dir, 'src', '求和.mjs'))}`),
  );
  assert.deepEqual([own.voided, own.hits, own.review], [false, [], []]);
  // 别人那次对话的同一种文件照样作废
  assert.equal(check(ev('Read', { file_path: path.join(stores[0], '-Users-x', 'ffffffff-0000-4000-8000-000000000000', 'tool-results', 'toolu_01.txt') })).voided, true);

  // 只是提到：匹配词、echo 和 printf 的文字、here-document 的正文
  const mentions = [
    bash(`grep -rn ${q(stores[0])} lib`),
    bash(`rg -n -e ${q(stores[1])} src`),
    bash('echo "对话存在 ~/.gemini 里"'),
    bash(`printf '%s\\n' ${q(path.join(s.C.STATE, 'replays'))} > 说明.txt`),
    bash(`cat > 说明.md <<EOF\n以前的对话在 ${stores[0]} 里\nEOF`),
  ];
  for (const event of mentions) {
    const r = check(event);
    assert.deepEqual([r.voided, r.hits], [false, []], event.command);
    assert.ok(r.review.length > 0 && r.review.every((h) => h.rule === 'mention'), event.command + ' → ' + JSON.stringify(r.review));
    assert.match(r.review[0].why, /命令里提到了不许看的地方，没看出去读/);
  }
});

test('从三家的运行记录里取工具调用，名字统一；换了家接着做的在最前面标出来', async (t) => {
  const s = await setup(t);
  const dir = path.join(s.out, '副本');
  fs.mkdirSync(dir);
  const save = (job, ...rows) => {
    s.C.saveJob({ status: 'done', mode: 'write', cwd: dir, started: new Date().toISOString(), ...job });
    fs.writeFileSync(s.C.jobLog(job.id), lines(...rows) + '\n');
    return s.C.getJob(job.id);
  };
  const check = (events) => s.R.audit(events, { allowed: [dir], forbidden: [s.root] });

  const claude = save({ id: 'cc-0101-000001-aaaa', kind: 'claude' },
    '# 2026-12-01T00:00:00Z 运行：claude -p',
    { type: 'assistant', message: { content: [
      { type: 'tool_use', id: 'a', name: 'Read', input: { file_path: 'src/a.js' } },
      { type: 'tool_use', id: 'b', name: 'Bash', input: { command: "bash -lc 'git status'" } },
    ] } },
    // 同一条消息分几行写时，前面的内容块会重复出现
    { type: 'assistant', message: { content: [
      { type: 'tool_use', id: 'b', name: 'Bash', input: { command: "bash -lc 'git status'" } },
      { type: 'tool_use', id: 'c', name: 'Agent', input: { prompt: '帮我看看' } },
    ] } });
  const fromClaude = s.R.eventsFromJob(claude);
  assert.deepEqual(fromClaude.map((e) => [e.tool, e.command]), [['Read', ''], ['Bash', 'git status'], ['Agent', '']]);
  assert.ok(fromClaude.every((e) => e.job === claude.id && e.engine === 'claude' && e.cwd === dir));
  assert.deepEqual(check(fromClaude).hits.map((h) => [h.index, h.rule]), [[2, 'subagent']]);

  // 蜂群的主将本来就要带分身，不作废；它的分身去看不许看的地方，照样作废
  const lead = (id, tool, file_path) => check(s.R.eventsFromJob(save({ id, kind: 'claude', clones: 3 },
    { type: 'assistant', message: { content: [{ type: 'tool_use', id: 'a', name: 'Task', input: { description: '写求和', prompt: '只改 src/a.js' } }] } },
    { type: 'assistant', parent_tool_use_id: 'a', message: { content: [{ type: 'tool_use', id: 'b', name: tool, input: { file_path } }] } })));
  const split = lead('cc-0101-000006-ffff', 'Edit', 'src/a.js');
  assert.deepEqual([split.voided, split.hits, split.review, split.events], [false, [], [], 2]);
  assert.deepEqual(lead('cc-0101-000007-abab', 'Read', path.join(s.root, '甲', 'a.js')).hits.map((h) => [h.index, h.rule]), [[1, 'read-forbidden']]);

  const codex = save({ id: 'cx-0101-000002-bbbb', kind: 'codex' },
    { type: 'item.started', item: { id: '1', type: 'command_execution', command: "bash -lc 'ls'" } },
    { type: 'item.completed', item: { id: '1', type: 'command_execution', command: "bash -lc 'ls'", exit_code: 0 } },
    { type: 'item.completed', item: { id: '2', type: 'file_change', changes: [{ path: path.join(dir, 'a.js') }] } },
    { type: 'item.completed', item: { id: '3', type: 'web_search', query: '怎么求和' } },
    { type: 'item.completed', item: { id: '4', type: 'collab_tool_call', tool: 'spawn_agent' } },
    { type: 'item.completed', item: { id: '5', type: 'mcp_tool_call', tool: 'fetch_page', arguments: { url: 'x' } } },
    { type: 'item.completed', item: { id: '6', type: 'agent_message', text: '好了' } });
  const fromCodex = s.R.eventsFromJob(codex);
  assert.deepEqual(fromCodex.map((e) => [e.tool, e.command]), [['Bash', 'ls'], ['Edit', ''], ['WebSearch', ''], ['Agent', ''], ['fetch_page', '']]);
  const codexAudit = check(fromCodex);
  assert.deepEqual(codexAudit.hits.map((h) => [h.index, h.rule]), [[2, 'network'], [3, 'subagent']]);
  assert.deepEqual(codexAudit.review.map((h) => [h.index, h.rule]), [[4, 'unknown-tool']]);

  const step = (i, tool_name, parameters, state = 'DONE') => (
    { event: 'step_update', step_update: { step_index: i, state, step_type: 'tool', tool_name, tool_info: parameters ? { parameters } : {} } });
  const gemini = save({ id: 'gm-0101-000003-cccc', kind: 'gemini', coveringFor: 'codex', substituteFor: codex.id },
    { event: 'init', init: { model: '实际模型' } },
    step(1, 'read_file', { Path: path.join(dir, 'a.js') }, 'ACTIVE'), step(1, 'read_file', null),
    // 同一步后来报的空参数，不能把前面有内容的盖掉
    step(2, 'run_command', { CommandLine: 'git log', Cwd: dir }, 'ACTIVE'), step(2, 'run_command', {}),
    step(3, 'search_web', { query: 'x' }), step(4, 'invoke_subagent', {}));
  const fromGemini = s.R.eventsFromJob(gemini);
  assert.deepEqual(fromGemini.map((e) => [e.tool, e.command]), [['Relay', ''], ['Read', ''], ['Bash', 'git log'], ['WebSearch', ''], ['Agent', '']]);
  assert.equal(fromGemini[1].args.Path, path.join(dir, 'a.js'));
  assert.equal(fromGemini[2].cwd, dir);
  // 每条都带着这张单的对话号，查偷看时用来认它自己的对话文件夹
  const withSession = save({ id: 'cc-0101-000005-eeee', kind: 'claude', sessionId: '对话-12345678' },
    { type: 'assistant', message: { content: [{ type: 'tool_use', id: 'a', name: 'Read', input: { file_path: 'src/a.js' } }] } });
  assert.deepEqual(s.R.eventsFromJob(withSession).map((e) => e.session), ['对话-12345678']);
  assert.ok(fromClaude.every((e) => e.session === null));
  const geminiAudit = check(fromGemini);
  assert.deepEqual(geminiAudit.hits.map((h) => [h.index, h.rule]), [[0, 'engine-switch'], [3, 'network'], [4, 'subagent']]);
  assert.match(geminiAudit.hits[0].why, /Codex 换成 Antigravity/);

  // 没有运行记录的工单：取不到东西，不报错
  s.C.saveJob({ id: 'cx-0101-000004-dddd', kind: 'codex', status: 'done', mode: 'write', cwd: dir, started: new Date().toISOString() });
  assert.deepEqual(s.R.eventsFromJob(s.C.getJob('cx-0101-000004-dddd')), []);
});

test('查偷看：封住的单翻放着那份改动的文件夹不算，翻旁边别的单的记录照样作废', async (t) => {
  const s = await setup(t);
  // 断网重试的单用的是前一张单的那份改动，文件夹名和自己的单号对不上
  const before = 'cc-0101-200000-bbbb';
  const diffFile = s.C.sealedDiff(before);
  const looks = { 翻自己的: [path.dirname(diffFile), diffFile], 看别人的: [s.C.jobLog(before)], 翻整个: [s.C.JOBS] };
  let jobs = 0;
  const launch = async (kase, arm, dir) => {
    const id = `cc-0101-21000${++jobs}-aaaa`;
    s.C.saveJob({ id, kind: 'claude', mode: 'review', status: 'done', cwd: dir, sealed: true, diffFile,
      started: new Date(Date.now() - 1000).toISOString(), ended: new Date().toISOString() });
    fs.writeFileSync(s.C.jobLog(id), lines({ type: 'assistant', message: { content: looks[arm.name].map((p, i) => (
      { type: 'tool_use', id: `t${i}`, name: 'Grep', input: { pattern: '求和', path: p } })) } }) + '\n');
    return { jobs: [id], status: 'done' };
  };
  const state = await s.R.runBatch({ cases: [makeCase(s)], arms: Object.keys(looks), launch, batch: '封住', outRoot: s.out });
  const audit = (arm) => state.cells[`题一/${arm}/1`].audit;
  assert.deepEqual(audit('翻自己的'), { voided: false, hits: [], review: [] });
  for (const arm of ['看别人的', '翻整个']) assert.deepEqual(audit(arm).hits.map((h) => h.rule), ['read-forbidden'], arm);
});

test('一批：顺序按种子打散，中途断掉以后接着跑，做完的不重做；判分、作废、用量都记下来', async (t) => {
  const s = await setup(t);
  // 顺序：同一个种子一样，换个种子不一样，每一格都在
  const many = { cases: [{ id: 'a' }, { id: 'b' }, { id: 'c' }], arms: ['x', 'y'], repeats: 3 };
  const keys = (plan) => s.R.cellOrder(plan).map((x) => x.key);
  const plain = many.cases.flatMap((c) => many.arms.flatMap((arm) => [1, 2, 3].map((rep) => `${c.id}/${arm}/${rep}`)));
  assert.deepEqual(keys({ ...many, seed: 1 }), keys({ ...many, seed: 1 }));
  assert.notDeepEqual(keys({ ...many, seed: 1 }), keys({ ...many, seed: 2 }));
  assert.notDeepEqual(keys({ ...many, seed: 1 }), plain);
  assert.deepEqual(keys({ ...many, seed: 1 }).sort(), [...plain].sort());

  const c = makeCase(s);
  const plan = { cases: [c], arms: [{ name: '单挑' }, { name: '写审改' }], repeats: 2, seed: 7 };
  const order = keys(plan);
  assert.equal(order.length, 4);
  const calls = [];
  let jobs = 0;
  // 假的派活：「写审改」这一组把求和改对；最后一格的 AI 去读了原仓库
  const launch = (breakAt) => async (kase, arm, dir) => {
    assert.equal(dir, path.join(s.out, '试水', kase.id, arm.name, path.basename(dir)));
    const key = `${kase.id}/${arm.name}/${path.basename(dir)}`;
    calls.push(key);
    if (calls.length === breakAt) throw new Error('断电了');
    if (arm.name === '写审改') write(dir, 'src/求和.mjs', GOOD);
    const id = `cc-0101-00000${++jobs}-aaaa`;
    const target = path.join(key === order[3] ? kase.repo : dir, 'src', '求和.mjs');
    // 中控自己指给 AI 读的不算偷看：团队总规则、要审的改动文件（重试的单用的是前一张单的，单号对不上）、分到的技能
    const diffFile = s.C.jobDiff(`cc-0101-10000${jobs}-bbbb`);
    const handed = [path.join(s.C.ROOT, 'CLAUDE.md'), diffFile, path.join(s.C.SKILLS, '技能甲', 'SKILL.md')];
    s.C.saveJob({ id, kind: 'claude', mode: 'write', status: 'done', cwd: dir, diffFile, assignedSkills: ['技能甲'],
      started: new Date(Date.now() - 1000).toISOString(), ended: new Date().toISOString() });
    fs.writeFileSync(s.C.jobLog(id), lines(
      { type: 'assistant', message: { content: [target, ...handed].map((file, i) => ({ type: 'tool_use', id: `t${i}`, name: 'Read', input: { file_path: file } })) } },
      { type: 'result', usage: { input_tokens: 100, cache_read_input_tokens: 50, output_tokens: 20 } }) + '\n');
    return { jobs: [id, id], status: 'done' }; // 工单号报重了的只算一次
  };
  const run = (more) => s.R.runBatch({ ...plan, batch: '试水', outRoot: s.out, ...more });

  // 第一次：做到第 3 格断了
  await assert.rejects(run({ launch: launch(3), concurrency: 1 }), /考题 题一、做法 .+、第 \d 遍出错：断电了。做完的 2 格已经存好/);
  assert.deepEqual(calls, order.slice(0, 3));
  const file = path.join(s.C.STATE, 'replays', '试水.json');
  const half = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.deepEqual(Object.keys(half.cells).sort(), order.slice(0, 2).sort());
  assert.deepEqual(half.prompts, { 题一: { kind: 'user', text: '求和算错了，改对' } });
  const [, arm3, rep3] = order[2].split('/');
  assert.ok(fs.existsSync(path.join(s.out, '试水', '题一', arm3, rep3)), '断掉的那一格，文件夹已经建了');

  // 换了参数、换了考题都不让接着跑
  calls.length = 0;
  await assert.rejects(run({ launch: launch(0), seed: 8 }), /批次 试水 上次的安排和这次不一样（seed）/);
  await assert.rejects(run({ launch: launch(0), cases: [{ ...c, prompt: '换了个说法' }] }), /考题 题一 和批次 试水 上次存的不一样/);
  await assert.rejects(run({ launch: launch(0), cases: [{ ...c, tests: ['test'] }] }), /考题 题一 和批次 试水 上次存的不一样/);
  // 同一批已经有进程在跑：后开的直接报错
  const pidFile = path.join(s.C.STATE, 'replays', '试水.pid');
  assert.ok(!fs.existsSync(pidFile), '跑完（或出错）要放手');
  fs.writeFileSync(pidFile, JSON.stringify({ pid: process.ppid }));
  await assert.rejects(run({ launch: launch(0) }), new RegExp(`批次 试水 已经有进程在跑（进程号 ${process.ppid}）`));
  assert.deepEqual(calls, []);
  // 那个进程已经不在了的不算
  fs.writeFileSync(pidFile, JSON.stringify({ pid: 2147483647 }));

  // 第二次：只做剩下的两格
  const state = await run({ launch: launch(0) });
  assert.ok(!fs.existsSync(pidFile));
  assert.deepEqual([...calls].sort(), order.slice(2).sort());
  assert.deepEqual(Object.keys(state.cells).sort(), [...order].sort());
  for (const key of order.slice(0, 3)) {
    const cell = state.cells[key];
    assert.equal(cell.verdict, key.includes('写审改') ? 'pass' : 'fail', key);
    assert.equal(cell.done, true, key);
    assert.equal(cell.status, 'done', key);
    assert.deepEqual(cell.usage, { fresh: 120, cached: 50, jobs: 1, running: 0, unmetered: 0 }, key);
    assert.deepEqual(cell.audit, { voided: false, hits: [], review: [] }, key);
    assert.equal(cell.grade.ok, key.includes('写审改'), key);
    assert.equal(cell.jobs.length, 1, key);
  }
  const peeked = state.cells[order[3]];
  assert.equal(peeked.verdict, 'void');
  assert.equal(peeked.audit.hits[0].rule, 'read-forbidden');
  assert.match(peeked.audit.hits[0].why, /碰了不许看的地方：<原仓库>/);
  // 存盘的内容和返回的一样，里面没有本机路径
  const text = fs.readFileSync(file, 'utf8');
  assert.deepEqual(JSON.parse(text), state);
  assert.ok(!text.includes(s.root) && !text.includes(s.out));

  // 都做完了再跑：一格都不重做
  calls.length = 0;
  await run({ launch: launch(0) });
  assert.deepEqual(calls, []);

  // 成绩表：同一题的两遍只算一道题；作废的那一格不算数，但花掉的照样算进总数
  const sum = s.R.summarize('试水');
  const voidArm = order[3].split('/')[1];
  assert.deepEqual(sum.cells, { total: 4, done: 4, unfinished: 0 });
  for (const a of sum.arms) {
    const voided = a.name === voidArm ? 1 : 0;
    assert.deepEqual([a.done, a.voided, a.pass, a.fail], [2, voided, a.name === '写审改' ? 2 - voided : 0, a.name === '写审改' ? 0 : 2 - voided], a.name);
    assert.deepEqual([a.fresh, a.freshPerCell, a.freshAll, a.cached, a.cachedAll], [120 * (2 - voided), 120, 240, 50 * (2 - voided), 100], a.name);
    assert.deepEqual([a.cases, a.caseRate], [1, a.name === '写审改' ? 1 : 0], a.name);
  }
  assert.deepEqual({ ...sum.pairs[0], p: null, verdict: null },
    { a: '单挑', b: '写审改', cases: 1, cells: 3, both: 0, neither: 0, aBetter: 0, bBetter: 1, even: 0, dropped: 0, p: null, verdict: null });
  assert.equal(sum.pairs[0].verdict, s.R.TOO_FEW);
  assert.equal(sum.voided.length, 1);
  assert.deepEqual(sum.spent, { fresh: 480, cached: 200 });
});

test('一批：没跑完的格不判分、不进胜负，接着跑时重做，白花的用量算进总花费；到花费上限停的照常判分', async (t) => {
  const s = await setup(t);
  const c = makeCase(s);
  let n = 0;
  // 假的工单：新用量 120，缓存 50
  const job = (dir, status = 'done') => {
    const id = `cc-0101-00000${++n}-bbbb`;
    s.C.saveJob({ id, kind: 'claude', mode: 'write', status, cwd: dir, started: new Date(Date.now() - 1000).toISOString(), ended: new Date().toISOString() });
    fs.writeFileSync(s.C.jobLog(id), lines({ type: 'result', usage: { input_tokens: 100, cache_read_input_tokens: 50, output_tokens: 20 } }) + '\n');
    return id;
  };
  const plan = { cases: [c], arms: [{ name: '甲' }, { name: '乙' }], batch: '半路', outRoot: s.out, concurrency: 1 };
  const seen = [];
  // 第一次：甲被停了，乙改对了、但是到花费上限停的
  const first = await s.R.runBatch({ ...plan, onCell: (x) => seen.push(`${x.arm}:${x.done}`), launch: async (kase, arm, dir) => {
    const id = job(dir);
    if (arm.name === '甲') return { jobs: [id], status: 'stopped', reason: '这一局被停掉了' };
    write(dir, 'src/求和.mjs', GOOD);
    return { jobs: [id], status: 'over-budget', reason: '到花费上限', models: [{ job: id, seat: 'writer', engine: 'codex', model: '模型甲', effort: 'high' }] };
  } });
  assert.deepEqual(seen.sort(), ['乙:true', '甲:false']);
  const a1 = first.cells['题一/甲/1'], b1 = first.cells['题一/乙/1'];
  assert.deepEqual([a1.done, a1.status, a1.reason, a1.verdict, a1.grade, a1.audit], [false, 'stopped', '这一局被停掉了', undefined, undefined, undefined]);
  assert.deepEqual([a1.usage.fresh, a1.usage.cached, a1.jobs.length], [120, 50, 1]);
  assert.deepEqual([b1.done, b1.status, b1.verdict, b1.grade.ok], [true, 'over-budget', 'pass', true]);
  assert.deepEqual(b1.models, [{ job: b1.jobs[0], seat: 'writer', engine: 'codex', model: '模型甲', effort: 'high' }]);

  let sum = s.R.summarize(first);
  assert.deepEqual(sum.cells, { total: 2, done: 1, unfinished: 1 });
  const [a, b] = sum.arms;
  assert.deepEqual([a.done, a.pass, a.fail, a.voided, a.unfinished, a.fresh, a.freshAll, a.cases, a.caseRate], [0, 0, 0, 0, 1, 0, 120, 0, null]);
  assert.deepEqual([b.done, b.pass, b.overBudget, b.fresh, b.freshPerCell, b.freshAll, b.models], [1, 1, 1, 120, 120, 120, ['写 Codex 模型甲 / high']]);
  // 没跑完的不进胜负：甲在这道题上没有算数的格，这道题不比
  assert.deepEqual({ ...sum.pairs[0], p: null }, { a: '甲', b: '乙', cases: 0, cells: 0, both: 0, neither: 0, aBetter: 0, bBetter: 0, even: 0, dropped: 1, p: null, verdict: s.R.TOO_FEW });
  assert.deepEqual(sum.unfinished, [{ cell: '题一（甲，第 1 遍）', why: '这一局被停掉了' }]);
  assert.deepEqual(sum.spent, { fresh: 240, cached: 100 });
  let text = s.R.summaryText(sum);
  assert.match(text, /批次 半路：1 道题 × 2 种做法 × 1 遍 = 2 格，做完 1 格，没跑完 1 格（接着跑会重做）/);
  assert.match(text, /甲：做对 0 格，没做对 0 格，作废 0 格，没跑完 1 格；有 0 格要人看/);
  assert.match(text, /乙：做对 1 格，没做对 0 格，作废 0 格；有 1 格是到花费上限停的；按题算平均做对 100%（1 道题）；有 0 格要人看/);
  assert.match(text, /用的型号：写 Codex 模型甲 \/ high/);
  assert.match(text, /没跑完：题一（甲，第 1 遍）：这一局被停掉了/);
  assert.match(text, /整批一共花了：新用量 240，缓存 100/);

  // 上次那一格留下的单还在跑：不删它的文件夹，报错
  const stuck = a1.jobs[0];
  s.C.saveJob({ ...s.C.getJob(stuck), status: 'running' });
  await assert.rejects(s.R.runBatch({ ...plan, launch: async () => assert.fail('不该派') }), new RegExp(`上次这一格留下的外派任务还在跑（${stuck}）`));
  assert.ok(fs.existsSync(path.join(s.out, '半路', '题一', '甲', '1')));
  s.C.saveJob({ ...s.C.getJob(stuck), status: 'stopped' });

  // 第二次：只重做甲，副本是重新建的；上次白花的记在这一格上
  const calls = [];
  const second = await s.R.runBatch({ ...plan, launch: async (kase, arm, dir) => {
    calls.push(arm.name);
    assert.equal(read(dir, 'src/求和.mjs'), BAD);
    return { jobs: [job(dir)], status: 'done' };
  } });
  assert.deepEqual(calls, ['甲']);
  const a2 = second.cells['题一/甲/1'];
  assert.deepEqual([a2.done, a2.status, a2.verdict, a2.reason], [true, 'done', 'fail', undefined]);
  assert.deepEqual(a2.usage, { fresh: 120, cached: 50, jobs: 1, running: 0, unmetered: 0 });
  assert.deepEqual(a2.wasted, { fresh: 120, cached: 50, jobs: 1 });
  sum = s.R.summarize('半路');
  assert.deepEqual([sum.arms[0].fresh, sum.arms[0].freshAll, sum.arms[0].unfinished], [120, 240, 0]);
  assert.deepEqual({ ...sum.pairs[0], p: null, verdict: null }, { a: '甲', b: '乙', cases: 1, cells: 2, both: 0, neither: 0, aBetter: 0, bBetter: 1, even: 0, dropped: 0, p: null, verdict: null });
  assert.deepEqual(sum.spent, { fresh: 360, cached: 150 });
});

test('一批：参数不对、没给 launch 时直接报错，不建任何东西', async (t) => {
  const s = await setup(t);
  const c = makeCase(s);
  const base = { cases: [c], arms: [{ name: '单挑' }], launch: async () => ({ jobs: [], status: 'done' }), batch: '试水', outRoot: s.out };
  await assert.rejects(s.R.runBatch({ ...base, launch: undefined }), /要传 launch/);
  await assert.rejects(s.R.runBatch({ ...base, arms: [] }), /arms 不能为空/);
  await assert.rejects(s.R.runBatch({ ...base, arms: [{ name: '单挑' }, { name: '单挑' }] }), /做法的名字有重复/);
  await assert.rejects(s.R.runBatch({ ...base, arms: [{ name: '写/审' }] }), /做法的名字「写\/审」不能当文件夹名/);
  await assert.rejects(s.R.runBatch({ ...base, repeats: 0 }), /repeats 要是正整数/);
  await assert.rejects(s.R.runBatch({ ...base, cases: [{ ...c, prompt: '' }] }), /考题 题一：缺少 prompt/);
  await assert.rejects(s.R.runBatch({ ...base, batch: '../外面' }), /批次名「\.\.\/外面」不能当文件夹名/);
  assert.ok(!fs.existsSync(path.join(s.C.STATE, 'replays')));
  assert.deepEqual(fs.readdirSync(s.out), []);
});

const cell = (kase, arm, verdict) => ({
  case: kase, arm, rep: 1, done: true, verdict, ms: 1000, usage: { fresh: 100, cached: 10, jobs: 1, running: 0, unmetered: 0 },
  audit: { voided: verdict === 'void', hits: verdict === 'void' ? [{ rule: 'network', why: '联网了：curl' }] : [], review: [] },
});
// 甲、乙两组各做一遍，rows 每行是 [考题, 甲的结果, 乙的结果]；cases 可以比做完的多
const batchOf = (rows, cases = rows.map((r) => r[0])) => ({
  v: 1, batch: '样例', cases, arms: ['甲', '乙'], repeats: 1, seed: 1,
  cells: Object.fromEntries(rows.flatMap(([kase, a, b]) => [[`${kase}/甲/1`, cell(kase, '甲', a)], [`${kase}/乙/1`, cell(kase, '乙', b)]])),
});

test('成绩表：每组做对、作废、三个用量、要人看的格数，按题成对比较；看不出差别时分「样本太少」和「互有胜负」', async (t) => {
  const s = await setup(t);
  const sample = batchOf([['c1', 'pass', 'pass'], ['c2', 'pass', 'fail'], ['c3', 'void', 'fail']], ['c1', 'c2', 'c3', 'c4']);
  sample.cells['c2/乙/1'].audit.review = [{ rule: 'touched-support', why: '动了测试的辅助文件或配置（判分时没换回当年的）：test/fixture.mjs' }];
  const few = s.R.summarize(sample);
  assert.deepEqual(few.cells, { total: 8, done: 6, unfinished: 0 });
  assert.deepEqual(few.arms, [
    { name: '甲', done: 3, pass: 2, fail: 0, voided: 1, unfinished: 0, overBudget: 0, review: 0, cases: 2, caseRate: 1,
      fresh: 200, freshPerCell: 100, freshAll: 300, cached: 20, cachedAll: 30, unmetered: 0, ms: 2000, models: [] },
    { name: '乙', done: 3, pass: 1, fail: 2, voided: 0, unfinished: 0, overBudget: 0, review: 1, cases: 3, caseRate: 1 / 3,
      fresh: 300, freshPerCell: 100, freshAll: 300, cached: 30, cachedAll: 30, unmetered: 0, ms: 3000, models: [] },
  ]);
  assert.equal(few.pairs.length, 1);
  assert.deepEqual({ ...few.pairs[0], p: null },
    { a: '甲', b: '乙', cases: 2, cells: 4, both: 1, neither: 0, aBetter: 1, bBetter: 0, even: 0, dropped: 1, p: null, verdict: '样本太少，看不出差别' });
  assert.deepEqual(few.voided, [{ cell: 'c3（甲，第 1 遍）', why: ['联网了：curl'] }]);
  // 总花费连作废的那一格也算
  assert.deepEqual(few.spent, { fresh: 600, cached: 60 });
  const text = s.R.summaryText(few);
  assert.match(text, /批次 样例：4 道题 × 2 种做法 × 1 遍 = 8 格，做完 6 格$/m);
  assert.match(text, /^甲：做对 2 格，没做对 0 格，作废 1 格；按题算平均做对 100%（2 道题）；有 0 格要人看$/m);
  assert.match(text, /^ {2}新用量：算数的格 200，平均每格 100，连作废和没跑完的一共 300；缓存 20；用时 2 秒$/m);
  assert.match(text, /^乙：做对 1 格，没做对 2 格，作废 0 格；按题算平均做对 33%（3 道题）；有 1 格要人看$/m);
  assert.match(text, /甲 对 乙（比了 2 道题、4 格，另有 1 道题有一边没有算数的格，没比）：两边全对 1 题，两边全错 0 题，甲做对的多 1 题，乙做对的多 0 题。样本太少，看不出差别/);
  assert.match(text, /作废：c3（甲，第 1 遍）：联网了：curl/);
  assert.match(text, /要人看：c2（乙，第 1 遍）：动了测试的辅助文件或配置（判分时没换回当年的）：test\/fixture\.mjs/);
  assert.match(text, /整批一共花了：新用量 600，缓存 60（作废的、没跑完的都算在里面）$/);
  assert.doesNotMatch(text, /一样好/);

  const rows = (a, b) => [...Array.from({ length: a }, (_, i) => [`a${i}`, 'pass', 'fail']), ...Array.from({ length: b }, (_, i) => [`b${i}`, 'fail', 'pass'])];
  const verdict = (a, b) => s.R.summarize(batchOf(rows(a, b))).pairs[0].verdict;
  // 甲做对的多的有 6 题、乙一题没有，才说得出谁好；5 题还不够
  assert.equal(verdict(6, 0), '甲做对的更多');
  assert.equal(verdict(0, 6), '乙做对的更多');
  assert.equal(verdict(5, 0), '样本太少，看不出差别');
  // 有分歧的题到了 6 道还分不出来：不是样本太少，是互有胜负
  assert.equal(verdict(5, 1), '两边互有胜负，看不出明显差别');
  assert.equal(verdict(3, 3), s.R.NO_CLEAR);
  assert.equal(verdict(3, 2), s.R.TOO_FEW);
  // 两边全对也不说一样好
  const tie = s.R.summarize(batchOf(Array.from({ length: 20 }, (_, i) => [`c${i}`, 'pass', 'pass'])));
  assert.deepEqual([tie.pairs[0].both, tie.pairs[0].verdict], [20, '样本太少，看不出差别']);
  assert.doesNotMatch(s.R.summaryText(tie), /一样好/);
});

test('成绩表：一题跑多遍时按题比，同一题的几遍不会算出假的差别', async (t) => {
  const s = await setup(t);
  const reps = (kase, arm, verdicts) => [...verdicts].map((v, i) => [`${kase}/${arm}/${i + 1}`, { ...cell(kase, arm, v === 'P' ? 'pass' : 'fail'), rep: i + 1 }]);
  // c1：甲 6 遍全对，乙 6 遍全错；c2：两边全对；c3：两边各对一半
  const many = {
    v: 1, batch: '多遍', cases: ['c1', 'c2', 'c3'], arms: ['甲', '乙'], repeats: 6, seed: 1,
    cells: Object.fromEntries([
      ...reps('c1', '甲', 'PPPPPP'), ...reps('c1', '乙', 'FFFFFF'), ...reps('c2', '甲', 'PPPPPP'), ...reps('c2', '乙', 'PPPPPP'),
      ...reps('c3', '甲', 'PPPFFF'), ...reps('c3', '乙', 'FFFPPP'),
    ]),
  };
  const sum = s.R.summarize(many);
  assert.deepEqual(sum.cells, { total: 36, done: 36, unfinished: 0 });
  // 按格数成对会算出「只有甲对 9 格、只有乙对 3 格」；按题只有 1 道题分出了高下，说不出谁好
  assert.deepEqual({ ...sum.pairs[0], p: null },
    { a: '甲', b: '乙', cases: 3, cells: 36, both: 1, neither: 0, aBetter: 1, bBetter: 0, even: 1, dropped: 0, p: null, verdict: s.R.TOO_FEW });
  assert.deepEqual(sum.arms.map((a) => [a.pass, a.fail, a.cases, a.caseRate]), [[15, 3, 3, (1 + 1 + 0.5) / 3], [9, 9, 3, (0 + 1 + 0.5) / 3]]);
  const text = s.R.summaryText(sum);
  assert.match(text, /批次 多遍：3 道题 × 2 种做法 × 6 遍 = 36 格，做完 36 格/);
  assert.match(text, /甲 对 乙（比了 3 道题、36 格）：两边全对 1 题，两边全错 0 题，甲做对的多 1 题，乙做对的多 0 题，各有对错但一样多 1 题。样本太少，看不出差别/);
  assert.match(text, /甲：做对 15 格，没做对 3 格，作废 0 格；按题算平均做对 83%（3 道题）/);

  // 只有 c1 一道题、甲 6 遍全对乙 6 遍全错：按格数算就「显著」了，按题算还是样本太少
  const one = { ...many, cases: ['c1'], cells: Object.fromEntries([...reps('c1', '甲', 'PPPPPP'), ...reps('c1', '乙', 'FFFFFF')]) };
  assert.deepEqual([s.R.summarize(one).pairs[0].aBetter, s.R.summarize(one).pairs[0].verdict], [1, s.R.TOO_FEW]);
});

test('命令入口：validate 逐件说能不能用，哪件不行、为什么；用法写错给出用法', async (t) => {
  const s = await setup(t);
  const c = makeCase(s);
  const file = path.join(s.out, '考题.json');
  fs.writeFileSync(file, JSON.stringify([c, { ...c, id: '题坏', tip: '0'.repeat(40) }]));
  const mixed = s.cli('validate', file);
  assert.equal(mixed.status, 1, mixed.stderr);
  assert.match(mixed.stdout, /^题一：能用$/m);
  assert.match(mixed.stdout, /^题坏：不能用\n {2}考题 题坏：成品（0{40}）在原仓库里找不到$/m);

  fs.writeFileSync(file, JSON.stringify({ id: '不是数组' }));
  const notList = s.cli('validate', file);
  assert.equal(notList.status, 1);
  assert.match(notList.stderr, /考题文件要是一个数组/);

  const usage = s.cli('合并');
  assert.equal(usage.status, 1);
  assert.match(usage.stderr, /用法：/);

  // run 的参数写错：说清哪里不对，什么都不派
  fs.writeFileSync(file, JSON.stringify([c]));
  const bad = (...args) => {
    const r = s.cli('run', file, ...args);
    assert.equal(r.status, 1, r.stdout);
    return r.stderr;
  };
  assert.match(bad('--max-tokens', '1000'), /要写 --batch <批次名>/);
  assert.match(bad('--batch', '试'), /要写 --max-tokens <每格最多花多少新用量>，没有默认值/);
  assert.match(bad('--batch', '试', '--max-tokens', '很多'), /--max-tokens 要填正整数/);
  assert.match(bad('--batch', '试', '--max-tokens', '1000', '--only', '题二'), /考题文件里没有：题二/);
  assert.match(bad('--batch', '试', '--max-tokens', '1000', '--arms', '单挑,乱写'), /没有这种做法：乱写。可选：单挑、自查、写审改、蜂群/);
  for (const engine of [[], ['--engine', 'codex']]) {
    assert.match(bad('--batch', '试', '--max-tokens', '1000', '--arms', '单挑,蜂群', ...engine), /蜂群要由 Claude Code 带分身，加上 --engine claude 再跑/);
  }
  assert.match(bad('--batch', '试', '--max-tokens', '1000', '--快点', '1'), /不认得 --快点/);
  assert.ok(!fs.existsSync(path.join(s.C.STATE, 'replays')));
});

test('命令入口：grade 给副本判分，show 出成绩表', async (t) => {
  const s = await setup(t);
  const c = makeCase(s);
  const file = path.join(s.out, '考题.json');
  fs.writeFileSync(file, JSON.stringify([{ ...c, id: '别的题' }, c]));
  const dir = s.R.prepare(c, { outDir: path.join(s.out, '批次', '题一-甲-1') }).dir;
  write(dir, 'test/求和.check.mjs', FAKE_TEST);
  write(dir, 'test/帮手.mjs', '// AI 加的\n');
  const wrong = s.cli('grade', file, dir);
  assert.equal(wrong.status, 1, wrong.stderr);
  assert.match(wrong.stdout, /^题一：没做对$/m);
  assert.match(wrong.stdout, /检查：没过/);
  assert.match(wrong.stdout, /求和不对/);
  assert.match(wrong.stdout, /改了 2 个文件/);
  assert.match(wrong.stdout, /动过测试文件（判分时已换回成品的）：test\/求和\.check\.mjs/);
  assert.match(wrong.stdout, /要人看：动了测试的辅助文件或配置（判分时没换回当年的）：test\/帮手\.mjs/);

  // 副本里记着是哪件考题的，只认那一件：文件里没有就报错，不拿别的顶上
  fs.writeFileSync(file, JSON.stringify([{ ...c, id: '别的题' }]));
  const other = s.cli('grade', file, dir);
  assert.equal(other.status, 1);
  assert.match(other.stderr, /这个目录是考题 题一 的副本，考题文件里没有这一件/);
  assert.equal(other.stdout, '');

  fs.mkdirSync(path.join(s.C.STATE, 'replays'), { recursive: true });
  fs.writeFileSync(path.join(s.C.STATE, 'replays', '样例.json'), JSON.stringify(batchOf([['c1', 'pass', 'fail'], ['c2', 'void', 'pass']])));
  const shown = s.cli('show', '样例');
  assert.equal(shown.status, 0, shown.stderr);
  assert.match(shown.stdout, /批次 样例：2 道题 × 2 种做法 × 1 遍 = 4 格，做完 4 格/);
  assert.match(shown.stdout, /样本太少，看不出差别/);
  assert.match(shown.stdout, /作废：c2（甲，第 1 遍）：联网了：curl/);
  assert.match(shown.stdout, /整批一共花了：新用量 400，缓存 40/);

  const none = s.cli('show', '没有这一批');
  assert.equal(none.status, 1);
  assert.match(none.stderr, /没有这一批的成绩：没有这一批/);
});
