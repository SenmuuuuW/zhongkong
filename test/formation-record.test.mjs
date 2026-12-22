// 「阵型」页的成绩单（app/public/formation-record.js）和它的只读接口 GET /api/formations/record（lib/formation-record.mjs）。
// 假批次在 test/record-fixture.mjs，格式和 runBatch 存的一样。页面用的数据由后台那份代码整理出来，两边对不上就会不过；
// 页面用假测试台，照 test/formations-page.test.mjs 的 createHarness 搭。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { api, fixture } from './fixture.mjs';
import { batchOf, demo } from './record-fixture.mjs';

// 这台机器上真实的 Codex 会话记录不能影响测试
process.env.CODEX_HOME = path.join(os.tmpdir(), `zk-test-no-codex-${process.pid}`);

const REPO = fileURLToPath(new URL('..', import.meta.url));
const read = (name) => fs.readFileSync(path.join(REPO, 'app/public', name), 'utf8');
const DEAD = 2147483647; // 肯定不在的进程号

const CREATED = '2026-12-20T03:00:00.000Z';
const ROWS = [
  ['c1', '断网自动重试', { 单挑: ['F', 200000], 自查: ['P', 230000], 写审改: ['P', 580000] }],
  ['c2', '日报里的数字对不上', { 单挑: ['P', 220000], 自查: ['P', 210000], 写审改: ['P', 620000] }],
];
const TWO = { arms: ['单挑', '写审改'] };
// 有一格是到花费上限被停的
const CAPPED = [
  ['c1', '断网自动重试', { 单挑: ['P', 200000], 写审改: ['O', 900000] }],
  ['c2', '日报里的数字对不上', { 单挑: ['P', 220000], 写审改: ['P', 620000] }],
];
// 接口给的一遍：没到上限、用量记全了、没有要说的
const CLEAN = { rep: 1, overBudget: false, unmetered: 0, note: '' };

// 临时中控。put 放一批进去，pid 是正在跑它的进程
async function setup(t) {
  const f = await fixture(t);
  const dir = path.join(f.C.STATE, 'replays');
  const lib = (name) => import(pathToFileURL(path.join(f.home, 'lib', name)));
  let at = Date.parse(CREATED) / 1000;
  return {
    ...f, dir, R: await lib('replay.mjs'), pageRecord: (await lib('formation-record.mjs')).pageRecord,
    put(data, pid) {
      fs.mkdirSync(dir, { recursive: true });
      const file = path.join(dir, data.batch + '.json');
      fs.writeFileSync(file, JSON.stringify(data));
      // 两次写得太近，有的系统上记的修改时间一样：每次错开一秒
      at += 1;
      fs.utimesSync(file, at, at);
      if (pid) fs.writeFileSync(path.join(dir, data.batch + '.pid'), JSON.stringify({ pid }));
      return file;
    },
  };
}

// ---------- 接口 ----------
test('接口：还没拿旧活考过就是空的，只看不写；没带通行码不给', async (t) => {
  const f = await setup(t);
  const request = await api(f);
  assert.deepEqual(await request('/api/formations/record'), { code: 200, body: { batches: [] } });
  assert.equal(fs.existsSync(f.dir), false);
  assert.equal((await request('/api/formations/record', 'GET', null, { withToken: false })).code, 403);
  f.put(batchOf('考过的', ROWS));
  const { body } = await request('/api/formations/record');
  assert.deepEqual([body.batches.length, body], [1, f.pageRecord()]);
});

test('接口：跑完的一批，数字和 summarize() 给的一样；跟单挑比谁多谁少，单挑写在后面也不会弄反', async (t) => {
  const f = await setup(t);
  const data = batchOf('考过的', ROWS);
  f.put(data);
  const { batches: [b] } = f.pageRecord();
  const { arms, cases, versus, ...rest } = b;
  assert.deepEqual(rest, { id: '考过的', project: '中控', created: CREATED, repeats: 1, state: 'done', cells: { total: 6, done: 6 }, spent: { fresh: 2060000 } });
  assert.deepEqual(arms.map((a) => [a.name, a.label]), [['单挑', '单挑'], ['自查', '单挑，交前自查'], ['写审改', '写、审、改']]);
  const sum = f.R.summarize(data);
  arms.forEach((a, i) => {
    const s = sum.arms[i];
    assert.deepEqual([a.name, a.pass, a.fail, a.voided, a.unfinished, a.overBudget, a.freshPerCell, a.unmetered, a.msPerCell],
      [s.name, s.pass, s.fail, s.voided, s.unfinished, s.overBudget, s.freshPerCell, s.unmetered, s.ms / (s.pass + s.fail)]);
  });
  assert.deepEqual(cases.map((k) => [k.id, k.title]), [['c1', '断网自动重试'], ['c2', '日报里的数字对不上']]);
  assert.deepEqual(cases[0].cells, {
    单挑: [{ ...CLEAN, state: 'fail', fresh: 200000, ms: 480000 }],
    自查: [{ ...CLEAN, state: 'pass', fresh: 230000, ms: 552000 }],
    写审改: [{ ...CLEAN, state: 'pass', fresh: 580000, ms: 1392000 }],
  });
  const verdict = f.R.TOO_FEW;
  const trio = { name: '写审改', better: 1, worse: 0, same: 1, skipped: 0, costTimes: 2.86, verdict };
  assert.deepEqual(versus, [{ name: '自查', better: 1, worse: 0, same: 1, skipped: 0, costTimes: 1.05, verdict }, trio]);

  const last = (made) => (f.put(made), f.pageRecord().batches[0]);
  assert.deepEqual(last(batchOf('反着写的', ROWS, { arms: ['写审改', '单挑'], created: '2026-12-21T03:00:00.000Z' })).versus, [trio]);
  // 分得出高下时，结论也照 summarize 的原话
  const six = Array.from({ length: 6 }, (_, i) => [`d${i}`, `第 ${i} 件`, { 单挑: ['F', 1000], 写审改: ['P', 3000] }]);
  assert.deepEqual(last(batchOf('分得出的', six, { ...TWO, created: '2026-12-22T03:00:00.000Z' })).versus,
    [{ name: '写审改', better: 6, worse: 0, same: 0, skipped: 0, costTimes: 3, verdict: '写审改做对的更多' }]);
});

test('接口：正在跑还是停在半路，看那个进程还在不在；没跑到的格也列出来，没跑完的写原因', async (t) => {
  const f = await setup(t);
  f.put(batchOf('半路', [
    ['c1', '断网自动重试', { 单挑: ['F', 200000], 写审改: ['U', 90000] }],
    ['c2', '日报里的数字对不上', { 写审改: ['P', 620000] }],
  ], TWO), process.pid);
  const { batches: [b] } = f.pageRecord();
  assert.deepEqual([b.state, b.cells, b.arms.map((a) => a.unfinished)], ['running', { total: 4, done: 2 }, [0, 1]]);
  assert.deepEqual(b.cases.map((k) => k.cells), [
    { 单挑: [{ ...CLEAN, state: 'fail', fresh: 200000, ms: 480000 }],
      写审改: [{ ...CLEAN, state: 'unfinished', fresh: 90000, ms: 216000, note: '网络断了，自动重试也没连上' }] },
    { 单挑: [{ ...CLEAN, state: 'todo', fresh: 0, ms: 0 }],
      写审改: [{ ...CLEAN, state: 'pass', fresh: 620000, ms: 1488000 }] },
  ]);
  // 两边各做成一件，不是同一件：花费没得比，不能拿不同的活相除
  assert.deepEqual(b.versus.map((v) => [v.better, v.worse, v.same, v.skipped, v.costTimes]), [[0, 0, 0, 2, null]]);

  // 进程没了：批次文件没动过，状态照样跟着变
  const state = () => f.pageRecord().batches[0].state;
  const pid = path.join(f.dir, '半路.pid');
  fs.writeFileSync(pid, JSON.stringify({ pid: DEAD }));
  assert.equal(state(), 'partial');
  fs.rmSync(pid);
  assert.equal(state(), 'partial');
  // 都跑完了就是跑完了，收尾那一下进程还在也一样
  f.put(batchOf('半路', ROWS), process.pid);
  assert.equal(state(), 'done');
});

test('接口：作废的写原因、不算数，那一件没法和单挑比；要人看的也写一句；花费是几倍只拿能比的活算，里面有一格算不准就不给', async (t) => {
  const f = await setup(t);
  const data = batchOf('有作废的', [
    ['c1', '断网自动重试', { 单挑: ['P', 200000], 写审改: ['V', 580000] }],
    ['c2', '日报里的数字对不上', { 单挑: ['P', 220000], 写审改: ['P', 620000] }],
  ], TWO);
  data.cells['c2/写审改/1'].audit.review = [
    { rule: 'touched-support', why: '动了测试的辅助文件或配置（判分时没换回当年的）：test/fixture.mjs' }, { rule: 'no-log', why: '第二条' },
  ];
  f.put(data);
  const { batches: [b] } = f.pageRecord();
  const cells = b.cases.map((k) => k.cells.写审改[0]);
  assert.deepEqual(cells.map((x) => [x.state, x.note]), [['void', '联网了'], ['pass', '动了测试的辅助文件或配置（判分时没换回当年的）']]);
  assert.deepEqual([b.arms[1].pass, b.arms[1].fail, b.arms[1].voided, b.arms[1].freshPerCell], [1, 0, 1, 620000]);
  assert.deepEqual(b.versus, [{ name: '写审改', better: 0, worse: 0, same: 1, skipped: 1, costTimes: 2.82, verdict: f.R.TOO_FEW }]);

  const now = () => (f.put(data), f.pageRecord().batches[0]);
  data.cells['c1/单挑/1'].usage.unmetered = 1;
  const { arms, cases, versus } = now();
  assert.deepEqual([arms.map((a) => a.unmetered), cases[0].cells.单挑[0].unmetered], [[1, 0], 1]);
  assert.equal(versus[0].costTimes, 2.82, '没法比的那一件没记全，不碍事');
  const solo = data.cells['c2/单挑/1'];
  const kept = { ...solo };
  for (const wrong of [{ usage: { ...solo.usage, unmetered: 1 } }, { usage: { ...solo.usage, fresh: 0 } }, { status: 'over-budget' }]) {
    Object.assign(solo, wrong);
    assert.equal(now().versus[0].costTimes, null, JSON.stringify(wrong));
    Object.assign(solo, kept);
  }
  assert.equal(now().versus[0].costTimes, 2.82);
});

test('接口：到花费上限被停的照常判对错，每格、每种做法都标出来；花费被截断了，不给是几倍', async (t) => {
  const f = await setup(t);
  f.put(batchOf('到上限的', CAPPED, TWO));
  const { batches: [b] } = f.pageRecord();
  assert.deepEqual(b.arms.map((a) => [a.pass, a.fail, a.unfinished, a.overBudget]), [[2, 0, 0, 0], [1, 1, 0, 1]]);
  assert.deepEqual(b.cases.map((k) => k.cells.写审改[0]), [
    { ...CLEAN, state: 'fail', overBudget: true, fresh: 900000, ms: 2160000 }, { ...CLEAN, state: 'pass', fresh: 620000, ms: 1488000 },
  ]);
  assert.deepEqual(b.versus, [{ name: '写审改', better: 0, worse: 1, same: 1, skipped: 0, costTimes: null, verdict: f.R.TOO_FEW }]);
});

test('接口：跑了 3 遍的逐遍给；没有单挑的不比；老批次没有名字就用编号；不是同一个项目的不写项目', async (t) => {
  const f = await setup(t);
  let n = 0;
  const last = (data) => (f.put({ ...data, created: `2026-12-20T03:00:0${n++}.000Z` }), f.pageRecord().batches[0]);
  const thrice = last(batchOf('三遍', [['c1', '断网自动重试', { 单挑: ['PFF', 200000], 写审改: ['PPV', 600000] }]], { ...TWO, repeats: 3 }));
  assert.deepEqual([thrice.repeats, thrice.cells, thrice.arms.map((a) => [a.pass, a.fail, a.voided])], [3, { total: 6, done: 6 }, [[1, 2, 0], [2, 0, 1]]]);
  assert.deepEqual(thrice.cases[0].cells.写审改.map((r) => [r.rep, r.state, r.note]), [[1, 'pass', ''], [2, 'pass', ''], [3, 'void', '联网了']]);
  assert.deepEqual([thrice.versus[0].better, thrice.versus[0].worse, thrice.versus[0].costTimes], [1, 0, 3]);
  // 两边算数的遍数不一样：每件活先各算各的平均，再加起来比，不是所有遍数混在一起算
  const uneven = last(batchOf('遍数不一样', [
    ['c1', '断网自动重试', { 单挑: ['PFF', 100000], 写审改: ['PVV', 500000] }], ['c2', '日报里的数字对不上', { 单挑: ['PPP', 300000], 写审改: ['PPP', 300000] }],
  ], { ...TWO, repeats: 3 }));
  assert.equal(uneven.versus[0].costTimes, 2);

  const noSolo = last(batchOf('没有单挑', ROWS, { arms: ['自查', '写审改'] }));
  assert.deepEqual([noSolo.id, noSolo.versus], ['没有单挑', []]);

  const { titles, projects, ...old } = batchOf('老的', ROWS);
  assert.deepEqual([last(old).cases.map((k) => k.title), last(old).project], [['c1', 'c2'], null]);

  const mixed = batchOf('两个项目', ROWS);
  mixed.projects.c2 = '别的项目';
  assert.equal(last(mixed).project, null);
  delete mixed.projects.c2;
  assert.equal(last(mixed).project, null, '有一件没写，也说不准是哪个项目');
});

test('接口：读不懂的文件跳过，不影响别的；新的在前，最多 10 批', async (t) => {
  const f = await setup(t);
  for (let i = 1; i <= 12; i++) f.put(batchOf(`第${i}批`, ROWS, { created: `2026-12-${String(i).padStart(2, '0')}T03:00:00.000Z` }));
  for (const [name, text] of Object.entries({
    坏的: '{"cells":', 空的: '', 清单: '[]', 什么都没有: 'null', 没有考题: '{"cells":{},"cases":[],"arms":["单挑"],"repeats":1}', 别的东西: '{"a":1}',
  })) fs.writeFileSync(path.join(f.dir, name + '.json'), text);
  fs.mkdirSync(path.join(f.dir, '文件夹.json'));
  assert.deepEqual(f.pageRecord().batches.map((b) => b.id), Array.from({ length: 10 }, (_, i) => `第${12 - i}批`));
});

test('接口：文件没变就不重新解析；这会儿读不到的先用上次的，下次再读；删掉了就不再列', async (t) => {
  const f = await setup(t);
  const a = f.put(batchOf('甲批', ROWS));
  const b = f.put(batchOf('乙批', ROWS, { created: '2026-12-19T03:00:00.000Z' }));
  const bad = path.join(f.dir, '坏的.json');
  fs.writeFileSync(bad, '{');
  let busy = b; // Windows 上别的进程正在写的文件，会一时读不到
  const real = fs.readFileSync;
  const reads = t.mock.method(fs, 'readFileSync', (file, ...rest) => {
    if (file === busy) throw Object.assign(new Error('正被占用'), { code: 'EBUSY' });
    return real(file, ...rest);
  });
  const times = () => [a, b, bad].map((file) => reads.mock.calls.filter((c) => c.arguments[0] === file).length);
  const names = () => f.pageRecord().batches.map((x) => `${x.id}：${x.cases[0].title}`);

  assert.deepEqual(names(), ['甲批：断网自动重试']);
  busy = null;
  assert.deepEqual(names(), ['甲批：断网自动重试', '乙批：断网自动重试']);
  names();
  assert.deepEqual(times(), [1, 2, 1]);

  busy = a;
  f.put(batchOf('甲批', [['c1', '断网自动重试（改过名字）', ROWS[0][2]]]));
  assert.equal(names()[0], '甲批：断网自动重试');
  busy = null;
  assert.equal(names()[0], '甲批：断网自动重试（改过名字）');
  assert.deepEqual(times(), [3, 2, 1], '只重读变了的那一份');
  fs.rmSync(a);
  assert.deepEqual(names(), ['乙批：断网自动重试']);
});

test('接口：考题原文、命令输出、查到偷看的原话、本机路径都不给；原因只留前半句，最多 80 个字', async (t) => {
  const f = await setup(t);
  const other = path.join(f.root, '别的项目', '报价单.md');
  const data = batchOf('有秘密的', [
    ['c1', `修好 ${path.join(f.root, '甲', 'a.txt')}`, { 单挑: ['V', 200000], 写审改: ['U', 90000] }],
    ['c2', '第二件', { 单挑: ['P', 200000], 写审改: ['U', 90000] }],
  ], { ...TWO, project: path.join(f.home, '项目') });
  data.cells['c1/单挑/1'].audit.hits = [{ rule: 'read-forbidden', why: `碰了不许看的地方：${other}`, text: `cat ${other}` }];
  data.cells['c1/写审改/1'].reason = `上次建到一半的副本里有东西，没有动它，请看一下再决定要不要删：${other}`;
  data.cells['c2/单挑/1'].audit.review = [{ rule: 'above-forbidden', why: `${f.root} 是不许看的地方的上级目录，往下递归读会读到`, text: 'ls 原话' }];
  data.cells['c2/单挑/1'].grade.commands[0].tail = '命令输出别露出来';
  data.cells['c2/写审改/1'].reason = '长'.repeat(200);
  f.put(data);
  const { batches: [b] } = f.pageRecord();
  assert.deepEqual(b.cases.flatMap((k) => Object.values(k.cells).map(([r]) => r.note)), [
    '碰了不许看的地方', '上次建到一半的副本里有东西，没有动它，请看一下再决定要不要删',
    '读了不许看的地方的上级目录', '长'.repeat(79) + '…',
  ]);
  assert.deepEqual([b.cases[0].title, b.project], [`修好 ${['项目目录', '甲', 'a.txt'].join(path.sep)}`, `中控目录${path.sep}项目`]);
  const text = JSON.stringify(b);
  const inJson = (s) => JSON.stringify(s).slice(1, -1);
  for (const secret of ['考题原文', '命令输出', '原话', '报价单', '别的项目', f.root, os.homedir()]) assert.equal(text.includes(inJson(secret)), false, secret);
});

test('接口：原因里不漏路径和英文报错：中文、英文冒号后面的都不要；留下的还带着路径、整句是英文的，写「看运行记录找原因」', async (t) => {
  const f = await setup(t);
  const said = [
    ['后端大师这一步没做成：Error: boom', '后端大师这一步没做成'],
    ['后端大师这一步没做成: Error: boom', '后端大师这一步没做成'],
    ['副本没能换回第 2 轮的内容（fatal: bad object HEAD）', '副本没能换回第 2 轮的内容'],
    ['读不了 /Volumes/别的盘/报价单.md，先停下', '看运行记录找原因'],
    ['打不开 D:\\别的盘\\报价单.md', '看运行记录找原因'],
    ['ENOENT: no such file or directory', '看运行记录找原因'],
    ['spawn git ENOENT', '看运行记录找原因'],
    ['', '没说原因'],
  ];
  const data = batchOf('没跑完的', said.map((_, i) => [`c${i}`, `第 ${i} 件`, { 单挑: ['U', 90000] }]), { arms: ['单挑'] });
  said.forEach(([why], i) => {
    data.cells[`c${i}/单挑/1`].reason = why;
  });
  f.put(data);
  assert.deepEqual(f.pageRecord().batches[0].cases.map((k) => k.cells.单挑[0].note), said.map(([, note]) => note));
});

test('演示的假批次都读得懂，里面有到花费上限被停的', async (t) => {
  const list = await recordOf(t, ...demo());
  assert.deepEqual(list.map((b) => [b.repeats, b.arms.map((a) => a.overBudget)]), [[1, [0, 0, 0]], [1, [0, 0, 0]], [1, [0, 0, 1]], [3, [0, 1, 0]], [1, [0, 0, 0]]]);
});

// ---------- 考题的 title、project ----------
test('考题：title、project 可以不写，写了就要是不空的字符串；改了名字接着跑，不当成换了考题，做完的不重做', async (t) => {
  const f = await setup(t);
  const { R } = f;
  const out = fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()), 'zk-record-test-')); // 副本要放在项目总文件夹外面
  t.after(() => fs.rmSync(out, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));
  const repo = path.join(f.root, '题一');
  const git = (...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', ...args], { cwd: repo, encoding: 'utf8' }).trim();
  const commit = (ok) => {
    fs.writeFileSync(path.join(repo, 'a.mjs'), `export const ok = ${ok};\n`);
    git('add', '-A');
    git('commit', '-qm', String(ok));
    return git('rev-parse', 'HEAD');
  };
  fs.mkdirSync(path.join(repo, 'test'), { recursive: true });
  git('init', '-q');
  const start = commit(false);
  fs.writeFileSync(path.join(repo, 'test', 'a.check.mjs'), "import { ok } from '../a.mjs';\nif (!ok) process.exit(1);\n");
  const c = {
    id: '题一', repo, start, tip: commit(true), tests: ['test/a.check.mjs'],
    commands: [{ name: '检查', argv: [process.execPath, 'test/a.check.mjs'], timeoutMin: 1 }], prompt: '改对', promptKind: 'user',
  };

  assert.equal(R.checkCase(c), c);
  assert.doesNotThrow(() => R.checkCase({ ...c, title: '断网自动重试', project: '中控' }));
  for (const k of ['title', 'project']) {
    for (const wrong of ['', '  ', 3, null, ['中控']]) assert.throws(() => R.checkCase({ ...c, [k]: wrong }), { message: `考题 题一：${k} 可以不写，写了就要是不空的字符串` });
  }

  let ran = 0;
  const run = (more) => R.runBatch({
    cases: [{ ...c, ...more }], arms: ['单挑'], batch: '改名', outRoot: out,
    launch: async (kase, arm, dir) => {
      ran++;
      fs.writeFileSync(path.join(dir, 'a.mjs'), 'export const ok = true;\n');
      return { jobs: [], status: 'done' };
    },
  });
  const file = path.join(f.dir, '改名.json');
  const saved = () => JSON.parse(fs.readFileSync(file, 'utf8'));
  const seen = () => f.pageRecord().batches.map((b) => [b.project, b.cases[0].title, b.cases[0].cells.单挑[0].state]);
  await run({ title: '旧名字', project: '甲' });
  assert.deepEqual([ran, saved().titles, saved().projects, seen()], [1, { 题一: '旧名字' }, { 题一: '甲' }, [['甲', '旧名字', 'pass']]]);
  await run({ title: '改过的名字', project: '甲' });
  assert.deepEqual([ran, saved().titles, seen()], [1, { 题一: '改过的名字' }, [['甲', '改过的名字', 'pass']]]);
  await assert.rejects(run({ title: '改过的名字', prompt: '换了说法' }), /考题 题一 和批次 改名 上次存的不一样/);

  // 老的批次文件没有这两样：补上名字接着跑也行；不写了就回到编号
  const { titles, projects, ...old } = saved();
  fs.writeFileSync(file, JSON.stringify(old));
  await run({ title: '后来补的' });
  assert.deepEqual([ran, saved().titles, saved().projects, seen()], [1, { 题一: '后来补的' }, {}, [[null, '后来补的', 'pass']]]);
  await run({});
  assert.deepEqual([ran, saved().titles, seen()], [1, {}, [[null, '题一', 'pass']]]);
});

test('重放工具的用法里写了 title、project', async (t) => {
  const f = await fixture(t);
  const cli = path.join(f.home, 'lib', 'replay-cli.mjs');
  fs.copyFileSync(path.join(REPO, 'lib', 'replay-cli.mjs'), cli);
  const { stderr } = spawnSync(process.execPath, [cli], { env: f.env, encoding: 'utf8' });
  assert.match(stderr, /\{ id, title, project, repo, start,/);
  assert.match(stderr, /title（这件活叫什么）、project（中控里的项目名）/);
});

// ---------- 页面 ----------
function memoryStorage(init = {}) {
  const m = new Map(Object.entries(init));
  return {
    getItem: (k) => (m.has(k) ? m.get(k) : null),
    setItem: (k, v) => m.set(k, String(v)),
    removeItem: (k) => m.delete(k),
  };
}

function createHarness({ files, fetchImpl }) {
  const camel = (s) => s.replace(/-([a-z])/g, (_, c) => c.toUpperCase());
  const ids = new Map();

  function matchPart(el, part) {
    const tagM = /^[a-z][a-z0-9]*/i.exec(part);
    if (tagM && el.tagName !== tagM[0].toUpperCase()) return false;
    const bare = part.replace(/\[[^\]]*\]/g, ''); // 属性值里的点和井号不是类名、编号
    for (const [, id] of bare.matchAll(/#([\w-]+)/g)) if (el.id !== id) return false;
    for (const [, cls] of bare.matchAll(/\.([\w-]+)/g)) if (!el.classList.contains(cls)) return false;
    for (const [, attr, val] of part.matchAll(/\[([\w-]+)(?:="([^"]*)")?\]/g)) {
      if (val !== undefined) {
        if (el.getAttribute(attr) !== val) return false;
      } else if (!el.hasAttr(attr)) return false;
    }
    return true;
  }

  function queryAll(roots, sel) {
    const out = [];
    const seen = new Set();
    const push = (el) => {
      if (!seen.has(el)) {
        seen.add(el);
        out.push(el);
      }
    };
    for (const group of String(sel || '').split(',').map((s) => s.trim()).filter(Boolean)) {
      const parts = group.split(/\s+/);
      let cur = roots;
      for (let i = 0; i < parts.length; i++) {
        const hit = cur.filter((el) => matchPart(el, parts[i]));
        if (i === parts.length - 1) hit.forEach(push);
        else cur = hit.flatMap((el) => el.all());
      }
    }
    return out;
  }

  class El {
    constructor(tag = 'div') {
      this.tagName = String(tag).toUpperCase();
      this.id = '';
      this.children = [];
      this.parentNode = null;
      this._root = false;
      this.attrs = {};
      this.dataset = {};
      this.listeners = {};
      this.style = {
        setProperty(k, v) {
          this[k] = String(v);
        },
      };
      this.className = '';
      this.textContent = '';
      this.hidden = false;
      this.disabled = false;
      this.open = false;
      this.value = '';
      this.checked = false;
      this.offsetTop = 0;
      this.offsetWidth = 300;
      this.offsetHeight = 80;
      this.scrollTop = 0;
      this.scrollLeft = 0;
      this.scrollHeight = 0;
    }
    get isConnected() {
      return !!this._root || !!this.parentNode?.isConnected;
    }
    get classList() {
      const names = () => this.className.split(/\s+/).filter(Boolean);
      const put = (list) => {
        this.className = [...new Set(list)].join(' ');
      };
      return {
        add: (...c) => put([...names(), ...c]),
        remove: (...c) => put(names().filter((x) => !c.includes(x))),
        toggle: (c, force) => {
          const on = force === undefined ? !names().includes(c) : !!force;
          put(on ? [...names(), c] : names().filter((x) => x !== c));
          return on;
        },
        contains: (c) => names().includes(c),
      };
    }
    setAttribute(k, v) {
      this.attrs[k] = String(v);
      if (k === 'class') this.className = String(v);
      if (k === 'id') {
        this.id = String(v);
        ids.set(this.id, this);
      }
      if (k.startsWith('data-')) this.dataset[camel(k.slice(5))] = String(v);
      if (k === 'hidden' || k === 'disabled') this[k] = true;
    }
    getAttribute(k) {
      if (k in this.attrs) return this.attrs[k];
      if (k === 'id' && this.id) return this.id;
      return null;
    }
    removeAttribute(k) {
      delete this.attrs[k];
      if (k.startsWith('data-')) delete this.dataset[camel(k.slice(5))];
      if (k === 'hidden' || k === 'disabled') this[k] = false;
    }
    hasAttr(k) {
      if (k === 'open') return 'open' in this.attrs || !!this.open;
      return k.startsWith('data-') ? camel(k.slice(5)) in this.dataset : k in this.attrs;
    }
    addEventListener(type, fn) {
      (this.listeners[type] ||= []).push(fn);
    }
    fire(type, ev = {}) {
      let stopped = false;
      const event = {
        target: this,
        currentTarget: this,
        defaultPrevented: false,
        preventDefault() {
          this.defaultPrevented = true;
        },
        stopPropagation() {
          stopped = true;
        },
        ...ev,
      };
      let cur = this;
      while (cur) {
        event.currentTarget = cur;
        for (const fn of cur.listeners[type] || []) fn(event);
        if (stopped || ['close', 'cancel', 'focus', 'blur', 'scroll', 'pointerenter', 'pointerleave'].includes(type)) break;
        cur = cur.parentNode;
      }
      return event;
    }
    append(...kids) {
      for (const k of kids) {
        if (k instanceof El) {
          k.remove();
          k.parentNode = this;
        }
        this.children.push(k);
      }
    }
    prepend(...kids) {
      for (const k of [...kids].reverse()) {
        if (k instanceof El) {
          k.remove();
          k.parentNode = this;
        }
        this.children.unshift(k);
      }
    }
    replaceChildren(...kids) {
      for (const k of this.children) if (k instanceof El) k.parentNode = null;
      this.children = [];
      this.append(...kids);
    }
    remove() {
      if (this.parentNode) this.parentNode.children = this.parentNode.children.filter((c) => c !== this);
      this.parentNode = null;
    }
    all() {
      return this.children.flatMap((c) => (c instanceof El ? [c, ...c.all()] : []));
    }
    contains(node) {
      return node === this || this.all().includes(node);
    }
    closest(sel) {
      const parts = String(sel || '').split(',').map((s) => s.trim()).filter(Boolean);
      let cur = this;
      while (cur) {
        if (parts.some((p) => matchPart(cur, p))) return cur;
        cur = cur.parentNode;
      }
      return null;
    }
    querySelectorAll(sel) {
      return queryAll(this.all(), sel);
    }
    querySelector(sel) {
      return this.querySelectorAll(sel)[0] || null;
    }
    showModal() {
      this.open = true;
    }
    close() {
      this.open = false;
      this.fire('close');
    }
    scrollIntoView() {}
    focus() {
      if (doc.activeElement === this) return;
      const prev = doc.activeElement;
      doc.activeElement = this;
      if (prev) prev.fire('blur');
      this.fire('focus');
    }
    blur() {
      if (doc.activeElement !== this) return;
      doc.activeElement = null;
      this.fire('blur');
    }
    select() {}
    getBoundingClientRect() {
      return { width: 100, height: 50, left: 1200, top: 700, right: 1300, bottom: 750 };
    }
  }

  const DIALOG_IDS = new Set(['newProjectDlg', 'meetDlg', 'planDlg', 'confirmDlg', 'roleDlg', 'settingsDlg', 'diffDlg', 'formationDlg']);
  const ensureId = (id) => {
    if (!ids.has(id)) {
      const el = new El(DIALOG_IDS.has(id) ? 'dialog' : 'div');
      el.id = id;
      el.attrs.id = id;
      el._root = true;
      if (id === 'newProjectForm') {
        el.elements = { folder: new El('input'), name: new El('input'), idea: new El('textarea') };
        el.reset = () => {};
      }
      ids.set(id, el);
    }
    return ids.get(id);
  };
  // 页面骨架里本来就有的弹窗：app.js 载入时给它们接上「取消」
  for (const id of DIALOG_IDS) ensureId(id);

  const body = new El('body');
  body._root = true;
  const allDocNodes = () => {
    const seen = new Set();
    const out = [];
    const walk = (el) => {
      if (!el || seen.has(el)) return;
      seen.add(el);
      out.push(el);
      for (const c of el.children) if (c instanceof El) walk(c);
    };
    walk(body);
    for (const el of ids.values()) walk(el);
    return out;
  };

  const doc = {
    body,
    documentElement: new El('html'),
    activeElement: null,
    hidden: false,
    getElementById: (id) => ensureId(id),
    createElement: (tag) => new El(tag),
    createElementNS: (_ns, tag) => new El(tag),
    createTextNode: (text) => ({ nodeType: 3, textContent: String(text) }),
    querySelector: (sel) => (sel.includes('zk-token') ? { content: 'tok' } : queryAll(allDocNodes(), sel)[0] || null),
    querySelectorAll: (sel) => queryAll(allDocNodes(), sel),
    addEventListener() {},
  };

  const ctx = vm.createContext({
    document: doc,
    Node: El,
    CSS: { escape: (x) => String(x) },
    navigator: { userAgent: '' },
    localStorage: memoryStorage(),
    sessionStorage: memoryStorage(),
    location: { hash: '', pathname: '/', search: '' },
    innerWidth: 1280,
    innerHeight: 800,
    fetch: fetchImpl,
    URLSearchParams,
    ResizeObserver: class ResizeObserver { observe() {} },
    MutationObserver: class MutationObserver { observe() {} },
    setTimeout: () => 0,
    clearTimeout() {},
    setInterval: () => 0,
    clearInterval() {},
    requestAnimationFrame: (fn) => (fn(), 0),
    cancelAnimationFrame() {},
    matchMedia: () => ({ matches: true }),
    console,
  });
  vm.runInContext('globalThis.window = globalThis; window.addEventListener = () => {}; window.history = { replaceState() {} };', ctx);
  for (const file of files) vm.runInContext(read(file), ctx, { filename: file });

  const textOf = (el) => {
    if (!el) return '';
    if (el.nodeType === 3) return el.textContent;
    return [el.textContent, ...(el.children || []).map(textOf)].filter(Boolean).join(' ');
  };
  return { doc, $: ensureId, textOf, run: (code) => vm.runInContext(code, ctx) };
}

const FILES = ['app.js', 'monitor.js', 'diff-view.js', 'runs.js', 'formation-record.js', 'formation-open.js', 'formations.js'];
const ROLES = [
  { id: 'pm', name: '项目经理', engine: 'claude', mode: 'self', main: true },
  { id: 'backend', name: '后端大师', engine: 'codex', mode: 'write' },
  { id: 'reviewer', name: '审查官', engine: 'claude', mode: 'review' },
  { id: 'temp', name: '小时工', engine: 'claude', mode: 'self' },
];
const DATA = {
  enabled: true,
  formations: [{ name: '单挑', steps: ['write'] }, { name: '写审改', steps: ['write', 'review', 'fix'] }],
  seats: { writer: { role: 'backend', name: '后端大师', engine: 'codex', model: null }, reviewer: { role: 'reviewer', name: '审查官', engine: 'claude', model: null } },
  runs: [],
  totals: { 单挑: { done: 3, avgFresh: 820000 }, 写审改: { done: 0, avgFresh: null } },
};
const WAIT = Symbol('还没回');

const okJson = (body) => ({ ok: true, status: 200, json: async () => body });
const badJson = (status, error) => ({ ok: false, status, json: async () => ({ error }) });
const settle = async () => {
  for (let i = 0; i < 6; i++) await new Promise((r) => setImmediate(r));
};

// batches：成绩单的接口这次回什么，null 是出错，WAIT 是一直没回；中途改 state.batches 就换。tip() 是悬停小卡上的字，没显示是空的
function pageHarness({ batches = [], files = FILES } = {}) {
  const asked = [];
  const state = { batches };
  const h = createHarness({
    files,
    fetchImpl: async (url) => {
      asked.push(String(url));
      if (url === '/api/formations') return okJson(structuredClone(DATA));
      if (state.batches === WAIT) return new Promise(() => {});
      return state.batches ? okJson({ batches: structuredClone(state.batches) }) : badJson(500, '坏了');
    },
  });
  h.run(`
    globalThis.clock = ${Date.parse('2026-12-22T08:20:00.000Z')};
    Date.now = () => clock;
    S.roles = ${JSON.stringify(ROLES)};
    S.projects = [{ name: '中控', state: 'idle', dir: '/tmp/a' }];
  `);
  const page = h.$('fmBody');
  const all = (sel, root = page) => root.querySelectorAll(sel);
  const flat = (el) => h.textOf(el).replace(/\s+/g, ' ').trim();
  return Object.assign(h, {
    state, page, all, flat,
    text: (sel) => flat(page.querySelector(sel)),
    texts: (sel) => all(sel).map(flat),
    score: () => page.children.at(-1),
    cells: () => all('.fr-cell').map((el) => el.className.replace('fr-cell ', '')),
    labels: () => all('.fr-cell').map((el) => el.getAttribute('aria-label')),
    tip: () => {
      const el = h.doc.querySelector('.tl-tip');
      return el && !el.hidden ? flat(el) : '';
    },
    reads: () => asked.filter((u) => u === '/api/formations/record').length,
    open: async () => {
      h.$('formationsBtn').fire('click');
      await settle();
    },
    // 页面过了 ms 毫秒又刷新一次
    tick: async (ms) => {
      h.run(`clock += ${ms}; views.formations.update()`);
      await settle();
    },
  });
}

// 一段话连起来的样子，和浏览器里读到的一样
const plain = (el) => (el.nodeType === 3 ? el.textContent : el.textContent + el.children.map(plain).join(''));
const dayOf = (iso) => `${new Date(iso).getMonth() + 1} 月 ${new Date(iso).getDate()} 日`;

// 页面要的数据：假批次放进临时中控，由后台那份代码整理
async function recordOf(t, ...list) {
  const f = await setup(t);
  for (const data of list) f.put(data);
  return f.pageRecord().batches;
}

test('页面：还没拿旧活考过时和原来一样，只多一句；成绩还没回来时，一个字都不多', async () => {
  const old = pageHarness({ files: FILES.filter((name) => name !== 'formation-record.js') });
  await old.open();
  const before = old.flat(old.score());
  assert.match(before, /^战绩 单挑 走完 3 局，平均一局用量 82 万 写审改 还没走完过 还没攒够，现在看不出哪种更好 /);

  const h = pageHarness();
  await h.open();
  assert.equal(h.flat(h.score()), `${before} 还没拿旧活考过。`);
  assert.deepEqual([h.all('.fr').length, h.all('button', h.score()).length], [0, 0], '不画假数字，不放点了没用的按钮');

  const wait = pageHarness({ batches: WAIT });
  await wait.open();
  assert.equal(wait.flat(wait.score()), before);
});

test('页面：跑完的一批，从上到下是一句话、每种做法一张卡、一行一件活的表、一句结论，下面留着平时走完的局', async (t) => {
  const h = pageHarness({ batches: await recordOf(t, batchOf('考过的', ROWS)) });
  await h.open();
  assert.deepEqual(h.score().children[1].children.map((el) => el.className), ['fr', 'fr-usual', 'fm-score', 'fm-note']);
  assert.equal(h.text('.fr-usual'), '平时走完的局');
  assert.equal(h.text('.fr-lead'), '拿你做过的活，让几种做法各重做一遍，用当年的测试判对错。');
  assert.equal(h.text('.fr-meta'), `中控 ${dayOf(CREATED)}`);
  assert.equal(h.all('.fr-bar').length, 0, '跑完了、只有一批：不写进度，也不用切换');

  assert.deepEqual(h.texts('.fr-arm'), [
    '单挑 做对 1 / 2 平均一件用量 21 万 别的都跟它比',
    '单挑，交前自查 做对 2 / 2 平均一件用量 22 万 花费和单挑差不多',
    '写、审、改 做对 2 / 2 平均一件用量 60 万 花费是单挑的 2.9 倍',
  ]);
  assert.deepEqual(h.texts('.fr-table th'), ['做过的活', '单挑', '单挑，交前自查', '写、审、改', '断网自动重试', '日报里的数字对不上']);
  assert.deepEqual(h.cells(), ['is-fail', 'is-pass', 'is-pass', 'is-pass', 'is-pass', 'is-pass']);
  assert.deepEqual(h.labels().slice(0, 3), [
    '断网自动重试，单挑：没做对，花了 20 万，用了 8 分 0 秒',
    '断网自动重试，单挑，交前自查：做对，花了 23 万，用了 9 分 12 秒',
    '断网自动重试，写、审、改：做对，花了 58 万，用了 23 分 12 秒',
  ]);
  // 横杠：每一行里最贵的那格是满的
  assert.deepEqual(h.all('.fr-cost').map((el) => el.children[0].style['--fr-w']), ['34%', '40%', '100%', '35%', '34%', '100%']);
  assert.equal(h.text('.fr-legend'), '同一行里，横杠越长花得越多');
  assert.deepEqual(h.all('.fr-say p').map(plain), [
    '跟单挑比，单挑，交前自查多做对 1 件、少做对 0 件，花费差不多。样本太少，看不出差别。',
    '跟单挑比，写、审、改多做对 1 件、少做对 0 件，花费是 2.9 倍。样本太少，看不出差别。',
  ]);
  assert.doesNotMatch(h.text('.fr'), /最好|更好|推荐/);

  // 真的表格，窄的时候样子变了，读屏也认得出行和列；每一格键盘都走得到
  assert.equal(h.page.querySelector('.fr-table').tagName, 'TABLE');
  const count = (role) => h.all(`.fr-table [role="${role}"]`).length;
  assert.deepEqual(['rowgroup', 'row', 'columnheader', 'rowheader', 'cell', 'img'].map(count), [2, 3, 4, 2, 6, 6]);
  assert.ok(h.all('.fr-cell').every((el) => el.getAttribute('tabindex') === '0' && el.getAttribute('data-arm')));
});

test('页面：单挑总在第一张、第一列；分得出高下时照后台的结论写，做法名和卡片上一个叫法；没有单挑的不比', async (t) => {
  const h = pageHarness({ batches: await recordOf(t, batchOf('反着写的', ROWS, { arms: ['写审改', '自查', '单挑'] })) });
  await h.open();
  assert.deepEqual(h.texts('.fr-name'), ['单挑', '写、审、改', '单挑，交前自查']);
  assert.deepEqual(h.texts('.fr-table th').slice(1, 4), ['单挑', '写、审、改', '单挑，交前自查']);
  assert.deepEqual(h.cells().slice(0, 3), ['is-fail', 'is-pass', 'is-pass']);

  const six = Array.from({ length: 6 }, (_, i) => [`d${i}`, `第 ${i} 件`, { 单挑: ['F', 100000], 写审改: ['P', 300000] }]);
  const clear = pageHarness({ batches: await recordOf(t, batchOf('分得出的', six, TWO)) });
  await clear.open();
  assert.deepEqual(clear.all('.fr-say p').map(plain), ['跟单挑比，写、审、改多做对 6 件、少做对 0 件，花费是 3 倍。写、审、改做对的更多。']);

  const none = pageHarness({ batches: await recordOf(t, batchOf('没有单挑', ROWS, { arms: ['自查', '写审改'] })) });
  await none.open();
  assert.deepEqual(none.texts('.fr-arm'), ['单挑，交前自查 做对 2 / 2 平均一件用量 22 万', '写、审、改 做对 2 / 2 平均一件用量 60 万']);
  assert.equal(none.all('.fr-say').length, 0);
});

test('页面：老批次没有名字，活写编号，右边只写日期', async (t) => {
  const { titles, projects, ...old } = batchOf('老的', ROWS);
  const h = pageHarness({ batches: await recordOf(t, old) });
  await h.open();
  assert.deepEqual([h.texts('.fr-case'), h.text('.fr-meta')], [['c1', 'c2'], dayOf(CREATED)]);
  assert.match(h.labels()[0], /^c1，单挑：没做对，/);
});

test('页面：正在跑的写考到第几格，没跑到的留虚线；隔 5 秒读一次，又跑完一格只有那一格亮一下', async (t) => {
  const f = await setup(t);
  const now = (hows) => {
    f.put(batchOf('在跑', [
      ['c1', '断网自动重试', { 单挑: [hows[0], 200000], 写审改: [hows[1], 580000] }],
      ['c2', '日报里的数字对不上', { 单挑: [hows[2], 220000], 写审改: [hows[3], 620000] }],
    ], TWO), process.pid);
    return f.pageRecord().batches;
  };
  const h = pageHarness({ batches: now('P..F') });
  await h.open();
  assert.equal(h.text('.fr-bar'), '考到 2 / 4');
  assert.equal(h.all('.fr-bar .spin').length, 1);
  assert.deepEqual(h.cells(), ['is-pass', 'is-todo', 'is-todo', 'is-fail'], '刚进来不亮');
  assert.equal(h.labels()[1], '断网自动重试，写、审、改：还没跑到');
  assert.equal(h.text('.fr-legend'), '同一行里，横杠越长花得越多 虚线圈是还没跑到的');
  // 两边各做成一件，不是同一件：不写是几倍，也不写没法比
  assert.deepEqual(h.texts('.fr-arm'), ['单挑 做对 1 / 1 平均一件用量 20 万 别的都跟它比', '写、审、改 做对 0 / 1 平均一件用量 62 万']);
  assert.deepEqual(h.all('.fr-say p').map(plain), ['跟单挑比，写、审、改还没有能比的活。样本太少，看不出差别。']);

  h.state.batches = now('PP.F');
  await h.tick(2100);
  assert.equal(h.reads(), 1);
  await h.tick(6000);
  assert.deepEqual([h.reads(), h.text('.fr-bar'), h.cells()], [2, '考到 3 / 4', ['is-pass', 'is-pass is-new', 'is-todo', 'is-fail']]);
  h.state.batches = now('PPPF');
  await h.tick(6000);
  assert.deepEqual([h.all('.fr-bar').length, h.cells()], [0, ['is-pass', 'is-pass', 'is-pass is-new', 'is-fail']]);
  await h.tick(60000);
  assert.equal(h.reads(), 3, '跑完了、外派也没变化，就不再读');
});

test('页面：停在半路的写接着跑就行，没跑完的说原因；还没考到的卡上不写花费；有几批时这个标签在日期后面', async (t) => {
  const stopped = batchOf('停了', [
    ['c1', '断网自动重试', { 单挑: ['F', 200000], 写审改: ['U', 90000] }], ['c2', '日报里的数字对不上', { 单挑: ['P', 220000] }],
  ]);
  const h = pageHarness({ batches: await recordOf(t, stopped) });
  await h.open();
  assert.equal(h.text('.fr-bar'), '停在 2 / 6，接着跑就行');
  assert.deepEqual(h.cells(), ['is-fail', 'is-todo', 'is-unfinished', 'is-pass', 'is-todo', 'is-todo']);
  assert.deepEqual([h.flat(h.all('.fr-cell')[2]), h.labels()[2]],
    ['没跑完', '断网自动重试，写、审、改：没跑完，花了 9.0 万，用了 3 分 36 秒，原因：网络断了，自动重试也没连上']);
  assert.deepEqual(h.texts('.fr-arm'), ['单挑 做对 1 / 2 平均一件用量 21 万 别的都跟它比', '单挑，交前自查 还没考到', '写、审、改 没跑完']);

  // 换到跑完的那一批，标签没了，日期不能跟着挪位置
  const two = pageHarness({ batches: await recordOf(t, stopped, batchOf('考过的', ROWS, { created: '2026-12-18T03:00:00.000Z' })) });
  await two.open();
  const bar = () => two.page.querySelector('.fr-bar').children.map((el) => el.className);
  assert.deepEqual(bar(), ['seg tiny fr-tabs', 'st-chip st-todo']);
  two.all('.fr-tabs button')[1].fire('click');
  assert.deepEqual(bar(), ['seg tiny fr-tabs']);
});

test('页面：作废的写「不算」，说得清为什么、哪几件没法比、几倍是怎么比的；要人看的也说', async (t) => {
  const data = batchOf('有作废的', [
    ['c1', '断网自动重试', { 单挑: ['P', 200000], 写审改: ['V', 580000] }],
    ['c2', '日报里的数字对不上', { 单挑: ['P', 220000], 写审改: ['P', 620000] }],
  ], TWO);
  data.cells['c2/写审改/1'].audit.review = [{ rule: 'maybe-network', why: '可能联网了（装依赖或查包）：npm install' }];
  const h = pageHarness({ batches: await recordOf(t, data) });
  await h.open();
  assert.deepEqual([h.cells()[1], h.flat(h.all('.fr-cell')[1])], ['is-void', '不算']);
  assert.deepEqual([h.labels()[1], h.labels()[3]], [
    '断网自动重试，写、审、改：不算，花了 58 万，用了 23 分 12 秒，原因：联网了',
    '日报里的数字对不上，写、审、改：做对，花了 62 万，用了 24 分 48 秒，要人看：可能联网了（装依赖或查包）',
  ]);
  // 花费只比两边都做出成绩的 c2：62 万比 22 万。拿两张卡上的平均数一除对不上，图例要说清
  assert.deepEqual(h.texts('.fr-arm'), ['单挑 做对 2 / 2 平均一件用量 21 万 别的都跟它比', '写、审、改 做对 1 / 1 1 件不算 平均一件用量 62 万 花费是单挑的 2.8 倍']);
  assert.equal(h.text('.fr-legend'), '同一行里，横杠越长花得越多 「不算」是作废的，不计对错 几倍只拿两边都做出成绩的活比');
  assert.equal(plain(h.page.querySelector('.fr-say p')), '跟单挑比，写、审、改多做对 0 件、少做对 0 件，有 1 件没法比，花费是 2.8 倍。样本太少，看不出差别。');

  data.cells['c2/写审改/1'].verdict = 'void';
  const none = pageHarness({ batches: await recordOf(t, data) });
  await none.open();
  assert.equal(none.texts('.fr-arm')[1], '写、审、改 都不算');
});

test('页面：到花费上限被停的，格子和卡片都写明；花费被截断了，不写是几倍', async (t) => {
  const h = pageHarness({ batches: await recordOf(t, batchOf('到上限的', CAPPED, TWO)) });
  await h.open();
  assert.deepEqual(h.cells(), ['is-pass', 'is-fail', 'is-pass', 'is-pass']);
  assert.equal(h.labels()[1], '断网自动重试，写、审、改：没做对，到花费上限停的，花了 90 万，用了 36 分 0 秒');
  h.all('.fr-cell')[1].fire('pointerenter');
  assert.equal(h.tip(), '断网自动重试 · 写、审、改 没做对，到花费上限停的，花了 90 万，用了 36 分 0 秒');
  assert.deepEqual(h.texts('.fr-arm'), ['单挑 做对 2 / 2 平均一件用量 21 万 别的都跟它比', '写、审、改 做对 1 / 2 平均一件用量 76 万 花费没法比 1 件到花费上限停的']);
  assert.equal(plain(h.page.querySelector('.fr-say p')), '跟单挑比，写、审、改多做对 0 件、少做对 1 件，花费没法比。样本太少，看不出差别。');

  // 每件跑几遍的，数的是遍数
  const thrice = pageHarness({ batches: await recordOf(t, batchOf('三遍', [['c1', '断网自动重试', { 单挑: ['PFF', 200000], 写审改: ['OPO', 600000] }]], { ...TWO, repeats: 3 })) });
  await thrice.open();
  assert.equal(thrice.texts('.fr-arm')[1], '写、审、改 做对 1 / 3 遍 平均一遍用量 60 万 花费没法比 2 遍到花费上限停的');
  assert.equal(thrice.text('.fr-lead'), '拿你做过的活，让几种做法各重做 3 遍，用当年的测试判对错。');
});

test('页面：用量没记全的，格子里写没算全，卡片上不写平均；一点都没记的，不写成花了 0', async (t) => {
  const data = batchOf('没记全的', ROWS, TWO);
  data.cells['c1/写审改/1'].usage.unmetered = 1;
  const show = async (batch) => {
    const h = pageHarness({ batches: await recordOf(t, batch) });
    await h.open();
    return h;
  };
  const h = await show(data);
  assert.equal(h.labels()[1], '断网自动重试，写、审、改：做对，花了 58 万（没算全），用了 23 分 12 秒');
  assert.deepEqual(h.texts('.fr-arm'), ['单挑 做对 1 / 2 平均一件用量 21 万 别的都跟它比', '写、审、改 做对 2 / 2 用量记录不全，算不出平均 花费没法比']);
  assert.equal(plain(h.page.querySelector('.fr-say p')), '跟单挑比，写、审、改多做对 1 件、少做对 0 件，花费没法比。样本太少，看不出差别。');

  const thrice = batchOf('三遍', [['c1', '断网自动重试', { 单挑: ['PFF', 200000], 写审改: ['PPP', 600000] }]], { ...TWO, repeats: 3 });
  thrice.cells['c1/单挑/2'].usage.unmetered = 1;
  assert.match((await show(thrice)).labels()[0], /：3 遍里做对 1 遍，平均花了 20 万（没算全）。第 1 遍：做对，花了 20 万，.+；第 2 遍：没做对，花了 20 万（没算全），/);

  for (const [unmetered, said] of [[1, '用量记录不全，算不出平均'], [0, '没有用量记录']]) {
    for (const cell of Object.values(data.cells)) cell.usage = { fresh: 0, cached: 0, jobs: unmetered, running: 0, unmetered };
    const bare = await show(data);
    assert.equal(bare.texts('.fr-arm')[0], `单挑 做对 1 / 2 ${said} 别的都跟它比`);
    assert.equal(bare.labels()[0], '断网自动重试，单挑：没做对，没有用量记录，用了 8 分 0 秒');
    assert.equal(bare.all('.fr-cost').length, 0);
  }
});

test('页面：一件活跑 3 遍的写「1 / 3」，作废的那遍不算在里面，每一遍都说得清；卡片数的是遍数，结论比的是做对的比例', async (t) => {
  const h = pageHarness({ batches: await recordOf(t, batchOf('三遍', [
    ['c1', '断网自动重试', { 单挑: ['PFF', 200000], 写审改: ['PPV', 600000] }],
    ['c2', '日报里的数字对不上', { 单挑: ['FFF', 220000], 写审改: ['...', 0] }],
  ], { ...TWO, repeats: 3 })) });
  await h.open();
  assert.deepEqual(h.cells(), ['is-some', 'is-pass', 'is-fail', 'is-todo']);
  assert.deepEqual(h.all('.fr-cell').map(h.flat), ['1 / 3', '2 / 2', '0 / 3', '']);
  assert.equal(h.labels()[1], '断网自动重试，写、审、改：2 遍里做对 2 遍，平均花了 60 万。第 1 遍：做对，花了 60 万，用了 24 分 0 秒；'
    + '第 2 遍：做对，花了 60 万，用了 24 分 0 秒；第 3 遍：不算，花了 60 万，用了 24 分 0 秒，原因：联网了');
  assert.deepEqual(h.texts('.fr-arm'), ['单挑 做对 1 / 6 遍 平均一遍用量 21 万 别的都跟它比', '写、审、改 做对 2 / 2 遍 1 遍不算 平均一遍用量 60 万 花费是单挑的 3 倍']);
  // 单挑也做对过一遍，不能说成写、审、改「多做对 1 件」
  assert.deepEqual(h.all('.fr-say p').map(plain), ['跟单挑比，写、审、改有 1 件做对的比例更高、0 件更低，有 1 件没法比，花费是 3 倍。样本太少，看不出差别。']);
  h.all('.fr-cell')[1].fire('pointerenter');
  assert.equal(h.tip(), '断网自动重试 · 写、审、改 第 1 遍：做对，花了 60 万，用了 24 分 0 秒 第 2 遍：做对，花了 60 万，用了 24 分 0 秒 第 3 遍：不算，花了 60 万，用了 24 分 0 秒 原因：联网了');
});

test('页面：几批时能切换，最多 5 个，同一天的带上几点；点过的那批不会跳走，点回最新的就跟着最新的走', async (t) => {
  // 头两批只差 10 分钟：在哪个时区都是同一天
  const times = ['2026-12-20T09:20:00.000Z', '2026-12-20T09:10:00.000Z', '2026-12-18T09:00:00.000Z', '2026-12-17T09:00:00.000Z', '2025-11-02T09:00:00.000Z', '2025-11-01T09:00:00.000Z'];
  const list = await recordOf(t, ...times.map((created, i) => batchOf(`第${i}批`, ROWS, { created, project: `项目${i}` })));
  const h = pageHarness({ batches: list });
  await h.open();
  const tabs = () => h.all('.fr-tabs button');
  const pressed = () => tabs().findIndex((b) => b.getAttribute('aria-pressed') === 'true');
  const clock = (iso) => new Date(iso).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false });
  assert.deepEqual(tabs().map(h.flat), [`${dayOf(times[0])} ${clock(times[0])}`, `${dayOf(times[1])} ${clock(times[1])}`, dayOf(times[2]), dayOf(times[3]), `2025 年 ${dayOf(times[4])}`]);
  assert.deepEqual([pressed(), h.text('.fr-meta')], [0, `项目0 ${dayOf(times[0])}`]);

  tabs()[2].focus();
  tabs()[2].fire('click');
  assert.deepEqual([pressed(), h.text('.fr-meta')], [2, `项目2 ${dayOf(times[2])}`]);
  assert.equal(h.doc.activeElement, tabs()[2], '键盘焦点还在那个按钮上');
  assert.equal(h.all('.is-new').length, 0, '换一批看，不算新跑完的');

  // 又多了一批新的
  const later = (id, day) => ({ ...list[0], id, project: id, created: `2026-12-${day}T09:00:00.000Z` });
  h.state.batches = [later('新一批', 21), ...list];
  await h.open();
  assert.deepEqual([pressed(), h.text('.fr-meta')], [3, `项目2 ${dayOf(times[2])}`]);
  tabs()[0].fire('click');
  h.state.batches = [later('更新的', 22), ...h.state.batches];
  await h.open();
  assert.deepEqual([pressed(), h.text('.fr-meta').startsWith('更新的 ')], [0, true]);

  // 正看着的那批被新的挤出前 5 个：占最后一个位子，还是只有 5 个；点了别的，位子还回去
  tabs()[4].fire('click');
  h.state.batches = [later('最新的', 23), ...h.state.batches];
  await h.open();
  assert.deepEqual([tabs().length, pressed(), h.text('.fr-meta')], [5, 4, `项目2 ${dayOf(times[2])}`]);
  tabs()[3].fire('click');
  assert.deepEqual([tabs().length, pressed(), h.text('.fr-meta')], [5, 3, `项目0 ${dayOf(times[0])}`]);
  assert.equal(h.flat(tabs()[4]), `${dayOf(times[1])} ${clock(times[1])}`);
});

test('页面：鼠标放上去、键盘走到，小卡写花了多少、用了多久、原因；离开、按 Esc 就收起来，重画也不会自己又弹出来', async (t) => {
  const f = await setup(t);
  const data = batchOf('考过的', [['c1', '断网自动重试', { 单挑: ['V', 200000], 写审改: ['P', 580000] }]], TWO);
  f.put(data);
  const h = pageHarness({ batches: f.pageRecord().batches });
  await h.open();
  const [solo, trio] = h.all('.fr-cell');
  assert.equal(h.tip(), '');
  solo.fire('pointerenter');
  assert.equal(h.tip(), '断网自动重试 · 单挑 不算，花了 20 万，用了 8 分 0 秒 原因：联网了');
  const { left, top } = h.doc.querySelector('.tl-tip').style;
  assert.deepEqual([left, top], ['970px', '614px'], '右边、下面放不下就往里收、放到上面');
  solo.fire('pointerleave');
  assert.equal(h.tip(), '');

  trio.focus();
  assert.equal(h.tip(), '断网自动重试 · 写、审、改 做对，花了 58 万，用了 23 分 12 秒');
  trio.fire('keydown', { key: 'Escape' });
  assert.equal(h.tip(), '');
  solo.focus();
  assert.match(h.tip(), /单挑/);
  solo.blur();
  assert.equal(h.tip(), '');

  const redraw = async (title) => {
    data.titles.c1 = title;
    f.put(data);
    h.state.batches = f.pageRecord().batches;
    await h.open();
    assert.equal(h.text('.fr-case'), title);
  };
  solo.fire('pointerenter');
  await redraw('改过的名字');
  assert.equal(h.tip(), '');

  // 重画完，键盘焦点会放回原来那一格：小卡开着的换成新内容，按 Esc 收起来的还收着
  const first = () => h.all('.fr-cell')[0];
  first().focus();
  await redraw('又改了一次');
  assert.deepEqual([h.doc.activeElement === first(), h.tip()], [true, '又改了一次 · 单挑 不算，花了 20 万，用了 8 分 0 秒 原因：联网了']);
  first().fire('keydown', { key: 'Escape' });
  await redraw('第三个名字');
  assert.deepEqual([h.doc.activeElement === first(), h.tip()], [true, '']);
  h.all('.fr-cell')[1].focus();
  assert.match(h.tip(), /^第三个名字 · 写、审、改/);
  first().focus();
  assert.match(h.tip(), /^第三个名字 · 单挑/, '走开再走回来，照常弹');
  assert.equal(h.doc.body.querySelectorAll('.tl-tip').length, 1, '小卡只有一张');
});

test('页面：数据没变不重画；没有在跑的，外派有变化才再读', async (t) => {
  const h = pageHarness({ batches: await recordOf(t, batchOf('考过的', ROWS)) });
  await h.open();
  const drawn = h.page.querySelector('.fr');
  await h.tick(6000);
  assert.deepEqual([h.reads(), h.page.querySelector('.fr') === drawn], [1, true]);
  h.run("S.jobs = [{ id: 'cx-1', status: 'running' }]");
  await h.tick(6000);
  assert.deepEqual([h.reads(), h.page.querySelector('.fr') === drawn], [2, true]);
  // 在别的页面时不读
  h.run("showPage('overview'); S.jobs = []");
  await h.tick(6000);
  assert.equal(h.reads(), 2);
});

test('页面：成绩没读到时只在这一块写一句，上面几块照常；下次刷新再读，读到过的先留着', async (t) => {
  const h = pageHarness({ batches: null });
  await h.open();
  assert.match(h.flat(h.score()), /^战绩 单挑 走完 3 局.+ 成绩没读到。$/);
  assert.deepEqual([h.all('.fm-card').length > 0, h.all('.fm-step').length, h.page.querySelector('.fm-state').hidden], [true, 1, true]);
  await h.tick(1000);
  assert.equal(h.reads(), 1);
  h.state.batches = await recordOf(t, batchOf('考过的', ROWS));
  await h.tick(1100);
  assert.deepEqual([h.reads(), h.all('.fr').length], [2, 1]);
  assert.doesNotMatch(h.flat(h.score()), /没读到/);

  h.state.batches = null;
  await h.open();
  assert.match(h.flat(h.score()), /^战绩 成绩没读到，下面是上次的。 拿你做过的活，/);
  assert.equal(h.all('.fr-cell').length, 6);
});

test('页面：别处写来的字里有尖括号，原样当文字放；太长的能放上去看全', async (t) => {
  const bad = '<img src=x onerror=alert(1)><script>alert(2)</script>';
  const why = '断网了<img src=x onerror=alert(3)>'; // 原因里带斜杠的会换成「看运行记录找原因」，这里不带
  const data = batchOf('有尖括号', [['c1', bad, { 单挑: ['P', 200000], [bad]: ['U', 90000] }]], { arms: ['单挑', bad], project: bad });
  data.cells[`c1/${bad}/1`].reason = why;
  const h = pageHarness({ batches: await recordOf(t, data) });
  await h.open();
  for (const sel of ['.fr-meta', '.fr-case', '.fr-say']) assert.ok(h.text(sel).includes(bad), sel);
  assert.equal(h.texts('.fr-name')[1], bad);
  assert.equal(h.labels()[1], `${bad}，${bad}：没跑完，花了 9.0 万，用了 3 分 36 秒，原因：${why}`);
  h.all('.fr-cell')[1].fire('pointerenter');
  assert.ok(h.tip().endsWith(`原因：${why}`));
  const drawn = [...h.score().all(), ...h.doc.querySelector('.tl-tip').all()];
  assert.deepEqual(drawn.filter((el) => ['SCRIPT', 'IMG'].includes(el.tagName)), []);
  assert.deepEqual(['.fr-meta b', '.fr-case'].map((sel) => h.page.querySelector(sel).getAttribute('title')), [bad, bad]);
  assert.deepEqual([h.all('.fr-name')[1], h.all('.fr-table th')[2]].map((el) => el.getAttribute('title')), [bad, bad]);

  const js = read('formation-record.js').replace(/^\s*\/\/.*$/gm, '');
  assert.doesNotMatch(js, /innerHTML|outerHTML|insertAdjacentHTML/);
  assert.doesNotMatch(js, /setInterval|setTimeout/, '跟着页面的刷新走，不另起定时器');
});

test('样式：只用现有的颜色变量和动效，减少动态效果时不动；两个文件都挂上了，排在 formations.js 前面', () => {
  const css = read('formation-record.css').replace(/\/\*[\s\S]*?\*\//g, '');
  const style = read('style.css');
  assert.doesNotMatch(css, /#[0-9a-f]{3,8}\b|\b(?:rgb|hsl)a?\(/i);
  // --fr-w 是横杠多长，formation-record.js 填
  const known = new Set(['--fr-w', ...[...style.matchAll(/(--[\w-]+)\s*:/g)].map((m) => m[1])]);
  assert.deepEqual([...css.matchAll(/var\((--[\w-]+)/g)].map((m) => m[1]).filter((name) => !known.has(name)), []);
  const still = css.replace(/@media \(prefers-reduced-motion: no-preference\) \{[\s\S]*?\n\}/, '');
  assert.doesNotMatch(still, /animation|transition|backdrop-filter/);
  assert.deepEqual([...css.matchAll(/animation: ([^;]+);/g)].map((m) => m[1]), ['member-in 180ms ease-out']);
  assert.match(style, /@keyframes member-in/);

  const html = read('index.html');
  assert.match(html, /<link rel="stylesheet" href="\/formation-record\.css"/);
  const order = ['app', 'monitor', 'runs', 'formation-record', 'formations'].map((f) => html.indexOf(`<script src="/${f}.js">`));
  assert.ok(order.every((at, i) => at > (order[i - 1] ?? 0)), '要排在它用到的几个脚本后面');
});
