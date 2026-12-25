// 比一比（lib/match.mjs、zk match）：两种阵型同一个起点、同一家各做一份，怎么判输赢、裁判、停、断了接着走。
// 页面的接口在 match-page.test.mjs。写的人是假 Codex（每张新用量 70），审的人、画图的、裁判是假 Claude（每张 10）
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { decide, inOrder, matchRecord, readJudge } from '../lib/match.mjs';
import { gitBashPath, insidePath } from '../lib/platform.mjs';
import { shieldKind } from '../lib/shield.mjs';
import { NO_SHIELD, until } from './fixture.mjs';
import { DEAD, HOLD, JUDGE, WRITE, judgeText, setup } from './formation-fixture.mjs';

const KEEP = Object.fromEntries(['HOME', 'USERPROFILE', 'CODEX_HOME', 'ZK_SESSION', 'CLAUDE_CODE_SESSION_ID'].map((k) => [k, process.env[k]]));
// 在这个进程里直接开场的，起的命令跟着用这个进程的环境：主目录指到临时目录
function inside(t, f) {
  Object.assign(process.env, { HOME: f.root, USERPROFILE: f.root, CODEX_HOME: path.join(f.root, '.codex') });
  for (const k of ['ZK_SESSION', 'CLAUDE_CODE_SESSION_ID']) delete process.env[k];
  t.after(() => {
    for (const [k, v] of Object.entries(KEEP)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  });
}

const open = (f, a, b, args = []) => f.zk(['match', a, b, f.project, '-', '--task', 't1', ...args], '做个小功能', { ZK_SESSION: 'pm-1' }).match(/^场号：(\S+)/m)[1];
const judge = (f, text) => fs.writeFileSync(path.join(f.home, 'judge.txt'), text);
const jobsOf = (f, id) => {
  const { sides } = f.R.getMatch(id);
  const all = f.C.readJobs();
  return { sides: sides.map((s) => all.filter((j) => j.run === s.runId)), judge: all.filter((j) => j.match === id) };
};

// ---------- 判输赢 ----------
const side = (key, formation, more) => ({ key, formation, ok: true, note: '', checks: { passed: 2, total: 2 }, fresh: 100, unmetered: 0, ...more });
const said = (a, b, more) => ({ mustFix: { a, b }, pick: 'same', why: '', note: '', ...more });

test('判输赢：从上往下看，分出来就停；每一种结果说的话', () => {
  const rows = [
    ['两边都没做成', { ok: false, note: '没有改出任何东西' }, { ok: false, note: '到花费上限' }, null,
      [null, 'none', '两种都没做成', '单挑没做成：没有改出任何东西；写审改没做成：到花费上限。']],
    ['只有一边做成', { ok: false, note: '没有改出任何东西' }, {}, null, ['b', 'only', '只有写审改做成了', '单挑没做成：没有改出任何东西。']],
    ['验收过得多，花得也多', { checks: { passed: 1, total: 2 } }, { fresh: 230 }, null,
      ['b', 'checks', '写审改值这个钱', '花了单挑 2.3 倍的钱，但验收命令它过了 2 条，单挑只过了 1 条。']],
    ['另一边一条都没过', {}, { fresh: 230, checks: { passed: 0, total: 2 } }, null,
      ['a', 'checks', '单挑又好又省', '比写审改省了 57% 的钱，而且验收命令它过了 2 条，写审改一条都没过。']],
    ['会出错的地方少', {}, { fresh: 180 }, said(2, 0),
      ['b', 'mustFix', '写审改值这个钱', '花了单挑 1.8 倍的钱，但单挑漏了 2 处会出错的地方，它没漏。']],
    ['两边都有会出错的地方', {}, { fresh: 180 }, said(2, 1, { pick: 'a' }),
      ['b', 'mustFix', '写审改值这个钱', '花了单挑 1.8 倍的钱，但它比单挑少漏了 1 处会出错的地方。']],
    ['花得差不多', {}, { fresh: 103 }, said(1, 0), ['b', 'mustFix', '写审改做得更好', '花的钱差不多，但单挑漏了 1 处会出错的地方，它没漏。']],
    ['一样多，裁判选了', {}, { fresh: 200 }, said(0, 0, { pick: 'b', why: '空文件也处理了。' }),
      ['b', 'judge', '写审改值这个钱', '花了单挑 2 倍的钱，但裁判看下来它做得更好：空文件也处理了。']],
    ['裁判选了，用量没记全', {}, { unmetered: 1 }, said(0, 0, { pick: 'b' }), ['b', 'judge', '写审改做得更好', '裁判看下来它做得更好。用量没记全，花费没法比。']],
    ['差不多，单挑省', {}, { fresh: 230 }, said(0, 0), ['a', 'cheaper', '这件活，单挑就够了', '两份都做对了，写审改花了 2.3 倍的钱，没多换来什么。']],
    ['差不多，单挑反而贵', { fresh: 200 }, {}, said(1, 1), ['b', 'cheaper', '这件活，写审改更划算', '两份差不多，各有 1 处会出错的地方，写审改省了一半的钱。']],
    ['刚好差两成', {}, { fresh: 120 }, said(0, 0), ['a', 'cheaper', '这件活，单挑就够了', '两份都做对了，写审改花了 1.2 倍的钱，没多换来什么。']],
    ['差不到两成', {}, { fresh: 119 }, said(0, 0), [null, 'even', '这件活，两种都行', '两份都做对了，花的钱也差不多。']],
    ['差不多，用量没记全', {}, { fresh: 900, unmetered: 2 }, said(0, 0), [null, 'even', '这件活，两种都行', '两份都做对了。用量没记全，花费没法比。']],
    ['裁判的话认不出来', {}, {}, said(null, 0), [null, 'unclear', '没分出高下，你来看', '裁判的话认不出来。两份都留着，看过再挑一份收。']],
    ['一样多，没认出选了哪份', {}, {}, said(1, 1, { pick: null, note: '裁判被停掉了' }), [null, 'unclear', '没分出高下，你来看', '裁判被停掉了。两份都留着，看过再挑一份收。']],
  ];
  for (const [name, a, b, judged, want] of rows) {
    assert.deepEqual(Object.values(decide([side('a', '单挑', a), side('b', '写审改', b)], judged)), want, name);
  }
  assert.equal(decide([side('a', '单挑'), side('b', '写审改')]), null, '分不出来的要请裁判');
  // 英文名字和中文之间空一格，标点后面不空
  const pack = [side('a', '单挑', { fresh: 300 }), side('b', 'superpowers')];
  assert.deepEqual(Object.values(decide(pack, said(0, 0))), ['b', 'cheaper', '这件活，superpowers 更划算', '两份都做对了，superpowers 省了 67% 的钱。']);
  assert.deepEqual([inOrder('写审改', '单挑'), inOrder('图纸', '自查')], [['单挑', '写审改'], ['图纸', '自查']]);
});

test('认裁判的话：照格式写的、加粗的都认；少一份、同一份写了两个数、没写结论的不猜', () => {
  const fault = 'b.txt：是空的时候，会直接退出';
  const full = { mustFix: [2, 0], faults: [[fault, fault], []], said: ['功能做到了', '和第 1 份做到的一样'], pick: 2, why: '说不出谁更好' };
  assert.deepEqual(readJudge(judgeText(2, 0, '选第 2 份')), full);
  assert.deepEqual(readJudge(judgeText(2, 0, '选第 2 份').replace(/^(会出错的地方|结论)：(.*)$/gm, '**$1**：**$2**')), full);
  assert.equal(readJudge(judgeText(0, 0)).pick, 0);
  assert.deepEqual(readJudge(judgeText(1, 0).replace('- b.txt：是空的时候', '* 没有处理空文件')).faults, [['没有处理空文件，会直接退出'], []]);
  assert.deepEqual(readJudge(judgeText(1, 0).replace('会出错的地方：0 处', '没看出问题')).mustFix, [1, null]);
  assert.deepEqual(readJudge(judgeText(1, 0).replace('一句话：功能', '会出错的地方：3 处\n一句话：功能')).mustFix, [null, 0]);
  assert.equal(readJudge(judgeText(0, 0, '都可以')).pick, null);
  assert.equal(readJudge(judgeText(0, 0, '选第 3 份')).pick, null);
  assert.deepEqual(readJudge('两份都不错，我选第 1 份'), { mustFix: [null, null], faults: [[], []], said: ['', ''], pick: null, why: '' });
});

test('战绩：同一对归在一起，单挑总是 a；没做成、没认出来的不算，用量没记全的不算倍数', () => {
  let day = 0;
  const played = (a, b, winner, kind, costs = [100, 200], more = {}) => ({ status: 'done', project: '甲', started: `2026-01-${++day + 10}`, verdict: { winner, kind },
    sides: [a, b].map((formation, i) => ({ key: 'ab'[i], formation, fresh: costs[i], unmetered: 0 })), ...more });
  const record = matchRecord([
    played('单挑', '写审改', 'b', 'mustFix'), played('单挑', '写审改', null, 'even', [100, 0]), played('单挑', '写审改', 'a', 'cheaper', [100, 300]),
    played('单挑', '写审改', null, 'none'), played('单挑', '写审改', null, 'unclear'), played('单挑', '写审改', 'a', 'only', [1, 1], { status: 'stopped' }),
    played('自查', '图纸', 'a', 'judge'), played('图纸', '自查', 'a', 'judge', [200, 100]), played('单挑', '写审改', 'a', 'only', [100, 100], { project: '乙' }),
  ]);
  assert.deepEqual(record.map(({ project, a, b, ...row }) => [project, [a, b].includes('单挑') ? a : [a, b].sort().join(), Object.values(row)]), [
    ['乙', '单挑', [1, 1, 0, 0, 1, ['a']]],
    ['甲', ['图纸', '自查'].sort().join(), [2, 1, 1, 0, record[1].costTimes, record[1].last]],
    ['甲', '单挑', [3, 1, 1, 1, 2.5, ['b', 'same', 'a']]],
  ]);
  assert.deepEqual([...record[1].last].sort(), ['a', 'b'], '点的先后反过来，也对得回是哪一种赢的');
});

// ---------- 两边一样 ----------
test('两边写代码的是同一家：阵型里的「最好是哪家」对写的人不算数；有一边只有 Claude Code 写得了，两边都换成它', async (t) => {
  const f = await setup(t);
  const M = await f.mod('match');
  const { getFormation } = await f.mod('formation-file');
  const writer = f.C.findRole('backend');
  const line = (names, engine) => {
    const plans = names.map((name) => (typeof name === 'string' ? getFormation(name) : name));
    const { same, claude, sides } = M.lineUp(plans, { writer, engine });
    const engines = sides.flatMap(({ plan, cast }) => plan.seats.filter((s) => s.does === 'write').map((s) => cast[s.key].now.engine));
    return [same.engine, claude, engines, sides.map((s) => s.blocked)];
  };
  assert.deepEqual(line(['单挑', '赛马']), ['codex', '', ['codex', 'codex', 'codex'], ['', '']]);
  assert.deepEqual(line(['单挑', '写审改'], 'claude'), ['claude', '', ['claude', 'claude'], ['', '']]);
  assert.deepEqual(line(['单挑', '蜂群']), ['claude', '蜂群', ['claude', 'claude'], ['', '']]);
  // 挂着外面 harness 的也一样；没装上的不能开
  const src = path.join(f.root, 'mini');
  fs.mkdirSync(path.join(src, 'skills', '先写测试'), { recursive: true });
  fs.writeFileSync(path.join(src, 'skills', '先写测试', 'SKILL.md'), '---\nname: 先写测试\ndescription: 动手之前先写测试\n---\n先写测试。\n');
  await (await f.mod('packs')).addPack(src);
  assert.deepEqual(line(['单挑', 'mini']), ['claude', 'mini', ['claude', 'claude'], ['', '']]);
  const missing = { ...getFormation('mini'), name: '没装的', seats: getFormation('mini').seats.map((s) => ({ ...s, pack: '没装的' })) };
  assert.match(line(['单挑', missing])[3][1], /要先装上/);
  assert.match(f.fails(['match', '单挑', '单挑', f.project, '-'], '做'), /不能和自己比/);
  assert.match(f.fails(['match', '单挑', '写审改', f.project, '-', '--check', '没有的'], '做'), /没登记：没有的/);
  assert.deepEqual([f.R.readMatches(), f.R.readRuns()], [[], []], '没开成的什么都不留');
});

test('走完一场：起点、写的人两边一样；裁判不知道哪份是谁做的，只请一次；断在请裁判那一步，下次照原来的单号补', async (t) => {
  const f = await setup(t, { look: JUDGE("'## 做成以后\\n点一下就能用'") });
  const { model } = f.C.loadConfig().claude;
  f.C.saveRoles(f.C.loadRoles().map((r) => (r.id === 'ideas' ? { ...r, engine: 'claude', model } : r)));
  judge(f, judgeText(1, 0).replace('功能做到了', '`b.txt` 写好了'));
  const base = f.git(f.project, 'rev-parse', 'HEAD');
  const id = open(f, '图纸', '单挑');
  assert.match(f.zk(['wait', id]), /点一下就能用/, '有一边等着用户点头，先把图纸打印出来');
  // 图纸画着的时候，项目里合进了别的东西
  fs.writeFileSync(path.join(f.project, 'c.txt'), '别人合的');
  f.git(f.project, 'add', '-A');
  f.git(f.project, 'commit', '-qm', '别人合的');
  f.zk(['run', 'ok', f.R.getMatch(id).sides[1].runId]);
  const text = f.zk(['wait', id]);

  const m = f.R.getMatch(id);
  const jobs = jobsOf(f, id);
  const writers = jobs.sides.map((list) => list.find((j) => j.mode === 'write'));
  assert.deepEqual([m.status, m.base, m.sides.map((s) => s.formation), writers.map((j) => j.start)], ['done', base, ['单挑', '图纸'], [base, base]], m.reason);
  assert.deepEqual(writers.map((j) => [j.kind, j.model, j.role.id]), Array(2).fill([m.same.engine, m.same.model, 'backend']));
  // 第 2 份没有会出错的地方：它是哪一边，看这一场随机定的先后
  assert.deepEqual([m.verdict.winner, m.verdict.kind, m.sides.find((s) => s.key === m.order[0]).mustFix], [m.order[1], 'mustFix', 1]);
  assert.deepEqual([...m.order.map((key) => m.sides.find((s) => s.key === key).said), m.judge.state, m.judge.fresh], ['b.txt 写好了', '和另一份做到的一样', 'done', 10]);
  assert.deepEqual(m.order.map((key) => m.sides.find((s) => s.key === key).faults), [['b.txt：是空的时候，会直接退出'], []]);
  assert.match(text, /裁判说：b\.txt 写好了\n   - b\.txt：是空的时候，会直接退出\n/);
  assert.match(text, new RegExp(`结论：${m.verdict.title}[^]*zk adopt ${m.sides.find((s) => s.key === m.verdict.winner).end.jobId} `));
  assert.deepEqual([f.task().status, f.inbox()], ['review', []]);

  assert.equal(jobs.judge.length, 1);
  const [one] = jobs.judge;
  assert.doesNotMatch(one.task, /单挑|图纸|Codex|Claude Code|Antigravity/);
  assert.deepEqual(fs.readdirSync(path.dirname(one.diffFile)).sort(), ['第1份.diff', '第2份.diff']);
  const prompt = f.C.readText(path.join(f.home, 'judge-prompt.txt'));
  for (const secret of [...writers.map((j) => j.id), ...m.sides.map((s) => s.runId)]) assert.equal(prompt.includes(secret), false, '裁判看到了是哪一边做的');

  // 两边和裁判都封住。工作目录是项目目录的（裁判、画图纸的），中控的 state、两边的副本另外拦住；写的人在自己的副本里，不用。
  // 裁判要看的两份不能也在拦住的地方
  assert.deepEqual([...jobs.sides.flat(), one].map((j) => j.sealed), Array(4).fill(true));
  const { buildCommand } = await f.mod('zk');
  const hidden = [f.C.STATE, path.join(f.project, '.zk-worktrees')];
  const stopped = (job) => hidden.map((dir) => buildCommand(job, f.C.loadConfig(), 'darwin').args.includes(`Read(/${gitBashPath(dir)}/**)`));
  const drawer = jobs.sides.flat().find((j) => j.mode === 'plan');
  assert.deepEqual([one, drawer, { ...writers[0], kind: 'claude' }].map(stopped), [[true, true], [true, true], [false, false]]);
  assert.deepEqual(hidden.map((dir) => insidePath(one.diffFile, dir)), [false, false]);

  // 单号记下了、还没派就断了
  const next = f.C.newId('cc');
  f.C.writeJSON(f.R.matchFile(id), { ...m, status: 'judging', settled: undefined, verdict: null, judge: { state: 'running', note: '', role: 'reviewer', jobId: next } });
  judge(f, judgeText(0, 0, '选第 2 份').replace('说不出谁更好', '连 `--force` 也处理了'));
  f.tick();
  f.tick();
  f.zk(['wait', id]);
  const again = f.R.getMatch(id);
  assert.deepEqual([again.verdict.kind, again.settled, jobsOf(f, id).judge.map((j) => j.id).sort()], ['judge', true, [one.id, next].sort()]);
  assert.match(again.verdict.detail, /它做得更好：连 --force 也处理了。/);
});

// ---------- 停、没开成 ----------
test('停一场：两局都停，副本留着；还在比的时候别的局进不来，里面的单也不能单独收', async (t) => {
  const f = await setup(t, { codex: `${HOLD} ${WRITE}` });
  const id = open(f, '单挑', '写审改');
  assert.ok(await until(() => f.calls().length === 2), '两边没都开始写');
  assert.match(f.fails(['run', '单挑', f.project, '-', '--task', 't1'], '再做一遍'), new RegExp(`正在比一场（${id}）`));
  const [[a]] = jobsOf(f, id).sides;
  assert.match(f.fails(['adopt', a.id, '先收了']), /这一场还没比完/);

  f.zk(['match', 'stop', id]);
  assert.match(f.zk(['wait', id]), /停掉了这一场/);
  const m = f.R.getMatch(id);
  const runs = m.sides.map((s) => f.R.getRun(s.runId));
  assert.deepEqual([m.status, m.verdict, m.judge.state, runs.map((r) => r.status), m.sides.map((s) => s.end.state)],
    ['stopped', null, 'skipped', ['stopped', 'stopped'], ['stopped', 'stopped']]);
  assert.deepEqual([f.C.getJob(a.id).worktree, ...runs.map((r) => r.worktree).filter(Boolean)].map((dir) => fs.existsSync(dir)).includes(false), false, '副本要留着');
  assert.deepEqual([f.task().status, jobsOf(f, id).judge, f.inbox()], ['todo', [], []]);
  assert.match(f.zk(['match']), new RegExp(`${id}  单挑 对 写审改  停掉了`));
});

test('第二局没开成：第一局停掉、副本清掉，不留半场，原因说得出来', async (t) => {
  const f = await setup(t, { codex: `${HOLD} ${WRITE}` });
  inside(t, f);
  const M = await f.mod('match');
  const { getFormation } = await f.mod('formation-file');
  const { same, sides } = M.lineUp(['单挑', '写审改'].map(getFormation), { writer: f.C.findRole('backend') });
  sides[1].cast.writer = { ...sides[1].cast.writer, role: { id: '没有的职位' } };
  await assert.rejects(M.openMatch({ sides, same, project: '甲', taskId: 't1', title: '做个小功能', session: null, repo: f.project, dir: f.project,
    task: '做个小功能', files: [], checks: [], maxTokens: 3000000, base: f.git(f.project, 'rev-parse', 'HEAD') }), /没有的职位/);
  const [{ id }] = f.R.readMatches();
  assert.ok(await until(() => f.R.getMatch(id).settled, 30000), '没收尾');
  const m = f.R.getMatch(id);
  assert.deepEqual([m.status, f.R.readRuns().map((r) => r.status), f.task().status], ['blocked', ['stopped'], 'todo']);
  assert.match(m.reason, /没有的职位/);
  assert.equal(f.git(f.project, 'worktree', 'list').split('\n').length, 1, '副本没清掉');
});

// ---------- 先单挑，不放心再补一份 ----------
// 走完一局单挑，返回它的记录；writer 是它最后真正写的那张单
function solo(f, args = []) {
  const id = f.open('单挑', args);
  f.zk(['wait', id]);
  const run = f.R.getRun(id);
  assert.deepEqual([run.status, run.settled], ['done', true], run.reason);
  return run;
}
const writer = (f, run) => f.C.getJob(run.steps[0].last || run.steps[0].jobId);
const more = (f, run, b = '写审改', args = []) => f.zk(['match', '--from', run.id, b, ...args], undefined, { ZK_SESSION: 'pm-1' }).match(/^场号：(\S+)/m)[1];
// 中控目录里有 slow 这个文件时，写的人停在半路
const SLOW = `if (fs.existsSync(require('node:path').join(__dirname, 'slow'))) { ${HOLD} }\n${WRITE}`;
const slow = (f) => fs.writeFileSync(path.join(f.home, 'slow'), '');
const NEEDS_B = "if (!require('fs').existsSync('b.txt')) process.exit(1)";

function ordinary(f) {
  const id = f.zk(['codex', 'write', f.project, '做个小功能', '--task', 't1'], undefined, { ZK_SESSION: 'pm-1' }).match(/工单号：(\S+)/)[1];
  f.zk(['wait', id]);
  const job = f.C.getJob(id);
  assert.equal(job.status, 'done');
  assert.equal(job.run, undefined);
  return job;
}

for (const hinted of [true, false]) test(hinted ? '补一份只给写的人照抄单挑的提醒，后来老账变了也不重算' : '单挑时没提醒过，补一份时有了新记录也不提醒', async (t) => {
  const f = await setup(t, { look: JUDGE() });
  judge(f, judgeText(0, 0));
  const save = (n, extra) => f.C.saveJob({ id: 'cx-history-' + n, project: '甲', repo: f.project, kind: 'codex',
    started: new Date(n * 1000).toISOString(), mode: 'write', status: 'done', changes: [' M lib/a.js'], ...extra });
  const reason = '顶部静态导入会让所有钩子一起报错。';
  for (let n = 1; n <= 4; n++) {
    const first = save(n, { task: '改导入' });
    save(n + 4, { parent: first.id, followRound: 1, task: hinted ? 'lib/a.js ' + reason : '改一下' });
  }
  const runId = f.open('单挑', [], '修改 lib/a.js');
  f.zk(['wait', runId]);
  const run = f.R.getRun(runId);
  const original = writer(f, run);
  assert.equal(original.hints?.[0].why[0].text, hinted ? reason : undefined);
  for (let n = 5; n <= 8; n++) f.C.updateJob('cx-history-' + n, { task: 'lib/a.js 路径包含空格时程序会意外退出。' });
  const id = more(f, run);
  f.zk(['wait', id]);
  const { sides, judge: judges } = jobsOf(f, id);
  assert.equal(f.R.getMatch(id).status, 'done');
  assert.deepEqual(sides[1].find((j) => j.mode === 'write').hints, original.hints);
  assert.ok([...sides[1], ...judges].filter((j) => j.mode !== 'write').every((j) => !('hints' in j)));
});

test('普通单补一份：没派出就撤掉补记，派出以后停掉保留单挑，原副本照旧能收', async (t) => {
  const f = await setup(t, { codex: SLOW });
  const job = ordinary(f);
  const tree = f.C.checkTree(job.worktree);
  inside(t, f);
  const M = await f.mod('match');
  const { getFormation } = await f.mod('formation-file');
  const from = await M.readFrom(job.id);
  const { sides, same, no } = M.lineUpFrom(from, getFormation('写审改'));
  assert.equal(no, '');
  sides[1].cast.writer = { ...sides[1].cast.writer, role: { id: '没有的职位' } };
  const open = () => M.openMatch({ from, sides, same, project: '甲', taskId: 't1', title: job.task, session: null, repo: job.repo,
    dir: job.repo, task: job.task, files: [], checks: [], maxTokens: 3000000, base: job.start });
  await assert.rejects(open(), /没有的职位/);
  assert.deepEqual([f.R.readRuns(), f.R.readMatches(), f.C.readJobs(), f.C.checkTree(job.worktree)], [[], [], [job], tree]);

  // 查完到拿到锁之间有人收下了，不能再补记。
  f.C.updateJob(job.id, { outcome: 'adopted' });
  await assert.rejects(open(), /没有开场。.*已经收下/);
  assert.deepEqual([f.R.readRuns(), f.R.readMatches()], [[], []]);
  // 写了单子还没写局就断了：用原单号还能再开。
  f.C.updateJob(job.id, { outcome: undefined, run: f.C.newId('run'), seat: 'writer', step: 1 });
  slow(f);
  const id = more(f, job);
  assert.ok(await until(() => f.calls().length === 2));
  const [a, b] = f.R.getMatch(id).sides;
  const run = f.R.getRun(a.runId);
  assert.deepEqual(f.C.getJob(job.id), { ...job, run: run.id, seat: 'writer', step: 1 });
  assert.deepEqual([run.formation, run.status, run.settled, run.pid, run.session, run.match, run.steps[0].tree],
    ['单挑', 'done', true, undefined, job.session, id, tree]);
  assert.deepEqual(f.R.rivalRuns(f.C.readJobs().find((j) => j.run === b.runId)), [run.id]);
  for (const args of [['adopt', job.id, '先收'], ['discard', job.id], ['codex', 'resume', job.id, '改一下']]) {
    assert.match(f.fails(args), /这一场还没比完/);
  }
  assert.match(f.fails(['match', '--from', job.id, '写审改']), /这一局正在比/);
  // 补的单已派出，开场进程没来得及清掉 opening。后台按开好了处理，不能撤掉补记。
  f.C.writeJSON(f.R.matchFile(id), { ...f.R.getMatch(id), opening: { pid: DEAD, t: Date.now(), added: true } });
  f.tick();
  assert.equal(f.R.getMatch(id).opening, null);
  f.zk(['match', 'stop', id]);
  f.zk(['wait', id]);
  assert.equal(f.R.getMatch(id).status, 'stopped');
  const { match, ...kept } = run;
  assert.deepEqual(f.R.getRun(run.id), kept);
  assert.equal(f.C.checkTree(job.worktree), tree);
  f.check(job.id, '看过了');
  f.zk(['adopt', job.id, '收单挑']);
  assert.equal(fs.readFileSync(path.join(f.project, 'b.txt'), 'utf8'), '写好了');
});

test('普通单补记完还没开另一局就断了，后台撤掉这次补记，原单还能返工和放弃', async (t) => {
  const f = await setup(t);
  const job = ordinary(f);
  const tree = f.C.checkTree(job.worktree);
  const M = await f.mod('match');
  const id = f.C.newId('match');
  const from = await M.readFrom(job.id);
  const run = f.R.createRun({ ...from, match: id });
  f.C.updateJob(job.id, { run: run.id, seat: 'writer', step: 1 });
  fs.mkdirSync(path.dirname(f.R.matchFile(id)), { recursive: true });
  f.C.writeJSON(f.R.matchFile(id), { id, status: 'running', repo: job.repo, opening: { pid: DEAD, t: Date.now(), added: true },
    sides: [{ key: 'a', reused: true, runId: run.id }, { key: 'b', runId: f.C.newId('run') }] });
  f.tick();
  assert.deepEqual([f.R.readRuns(), f.R.readMatches(), f.C.readJobs(), f.C.checkTree(job.worktree)], [[], [], [job], tree]);
  const next = f.zk(['codex', 'resume', job.id, '再改一下']).match(/工单号：(\S+)/)[1];
  f.zk(['wait', next]);
  assert.equal(f.C.getJob(next).run, undefined);
  assert.equal(f.C.getJob(next).status, 'done');
  f.zk(['discard', job.id]);
  assert.equal(f.C.getJob(next).outcome, 'discarded');
});

test('普通单不能比的原因逐项说清，普通单和真单挑都核对副本的起点', async (t) => {
  const f = await setup(t);
  const job = ordinary(f);
  const no = (id, why) => {
    const said = f.fails(['match', '--from', id, '写审改']);
    assert.match(said, /没有开场。/);
    assert.match(said, why);
  };
  no(f.C.newId('cx'), /没有这张单/);
  for (const [patch, why] of [
    [{ mode: 'read', worktree: undefined }, /不是写代码/], [{ status: 'running' }, /还没做完/], [{ status: 'queued' }, /还在排队/],
    [{ status: 'failed', retrying: true, netRetryAt: Date.now(), pid: process.pid }, /等重试/], [{ status: 'failed' }, /没做成/],
    [{ status: 'lost' }, /中断/], [{ status: 'stopped' }, /停掉/], [{ outcome: 'adopted' }, /已经收下/], [{ outcome: 'discarded' }, /已经不要/],
    [{ worktree: path.join(f.root, '不在了') }, /副本已经不在/], [{ start: undefined }, /没记下/],
    [{ targetProject: '乙' }, /别的项目/], [{ fromProject: '乙' }, /别的项目/],
  ]) {
    f.C.saveJob({ ...job, ...patch });
    no(job.id, why);
  }
  f.C.saveJob(job);
  assert.deepEqual([f.R.readRuns(), f.R.readMatches()], [[], []]);
  const run = solo(f);
  for (const source of [job, run]) {
    f.git(source.worktree, 'commit', '--allow-empty', '-qm', '别的改动');
    no(source.id, /两份的起点对不上/);
  }
  assert.deepEqual([f.R.readRuns(), f.R.readMatches(), f.C.getJob(job.id)], [[run], [], job]);
});

test('先单挑再补一份：单挑那一局直接当一边，不重派；起点、派活单、写的人都照它的，后来改的职位表、合进来的提交不算', async (t) => {
  const f = await setup(t, { look: JUDGE() });
  judge(f, judgeText(0, 0));
  f.allow('测试', NEEDS_B);
  f.auto();
  const run = solo(f, ['--files', 'b.txt', '--check', '测试']);
  assert.match(run.receipt.text, new RegExp(`\n下一步：.*\n不放心，可以补一份.*zk match --from ${run.id} <阵型>`));
  const first = writer(f, run);
  fs.writeFileSync(path.join(f.project, 'c.txt'), '别人合的');
  f.git(f.project, 'add', '-A');
  f.git(f.project, 'commit', '-qm', '别人合的');
  f.C.saveRoles(f.C.loadRoles().map((r) => (r.id === 'backend' ? { ...r, model: 'gpt-6.2-sol' } : r)));
  assert.notEqual(first.model, 'gpt-6.2-sol');

  const id = more(f, run, '写审改', ['--max-tokens', '500000']);
  const text = f.zk(['wait', id]);
  const m = f.R.getMatch(id);
  const [a, b] = jobsOf(f, id).sides;
  assert.deepEqual([m.status, m.project, m.taskId, m.base, m.task, m.files, m.checks, m.maxTokens], ['done', '甲', 't1', run.start, run.task, ['b.txt'], ['测试'], 500000], m.reason);
  assert.deepEqual(m.sides.map((s) => [s.key, s.formation, s.runId === run.id, s.reused]), [['a', '单挑', true, true], ['b', '写审改', false, undefined]]);
  assert.deepEqual([a.map((j) => j.id), f.calls().filter((c) => c === 'write').length], [[first.id], 2], '单挑那边又派了一次');
  assert.deepEqual(f.R.getRun(run.id), { ...run, match: id }, '单挑的记录只多一个场号');
  const wrote = b.find((j) => j.mode === 'write');
  assert.deepEqual([wrote.start, wrote.kind, wrote.model, wrote.role.id, wrote.sealed], [run.start, first.kind, first.model, 'backend', true]);
  assert.deepEqual([f.R.rivalRuns(wrote), f.R.getRun(wrote.run).task], [[run.id], run.task]);

  // 单挑那边的花费、用时是它自己跑的时候的
  assert.deepEqual([m.verdict.kind, m.sides.map((s) => [s.fresh, s.end.checks]), m.sides[0].end.ms],
    ['even', [[70, { passed: 1, total: 1 }], [80, { passed: 1, total: 1 }]], Date.parse(run.ended) - Date.parse(run.started)]);
  assert.match(text, /\n单挑那份是先前走完的那一局，没有重做/);
  assert.equal(f.task().status, 'review');
  assert.match(f.fails(['match', '--from', run.id, '图纸']), /已经比过一场了/);
  // 收一份，另一份还在，由成绩单上的那条命令清
  f.zk(['adopt', first.id, '收单挑那份']);
  assert.deepEqual([run.worktree, wrote.worktree].map((dir) => fs.existsSync(dir)), [false, true]);
  f.zk(['discard', wrote.id]);
  assert.match(f.zk(['match', 'show', id]), /已经收下了单挑的那份/);
});

test('补的那份没开成、中途停掉、开到一半断了：单挑的副本一个字都不动，任务回到待验收，照旧能收下', async (t) => {
  const f = await setup(t, { codex: SLOW });
  f.allow('测试', NEEDS_B);
  f.auto();
  const run = solo(f, ['--files', 'b.txt', '--check', '测试']);
  const job = writer(f, run);
  const tree = f.C.checkTree(run.worktree);
  const intact = (when) => {
    assert.deepEqual(f.R.getRun(run.id), run, when + '：单挑那一局要和原来一样，场号也去掉');
    assert.deepEqual([f.C.checkTree(run.worktree), f.C.getJob(job.id).outcome, f.task().status], [tree, undefined, 'review'], when);
  };

  inside(t, f);
  const M = await f.mod('match');
  const { getFormation } = await f.mod('formation-file');
  const { same, sides, no } = M.lineUpFrom(run, getFormation('写审改'));
  assert.equal(no, '');
  sides[1].cast.writer = { ...sides[1].cast.writer, role: { id: '没有的职位' } };
  await assert.rejects(M.openMatch({ from: run, sides, same, project: '甲', taskId: 't1', title: '做个小功能', session: null, repo: run.repo, dir: run.dir,
    task: run.task, files: run.files, checks: run.checks, maxTokens: 3000000, base: run.start }), /没有的职位/);
  intact('没开成');
  assert.deepEqual([f.R.readMatches(), f.R.readRuns().length], [[], 1], '没开成的当没来过');

  slow(f);
  const id = more(f, run);
  assert.ok(await until(() => f.calls().length === 2), '补的那份没开始写');
  assert.equal(f.task().status, 'doing');
  for (const args of [['adopt', job.id, '先收了'], ['discard', job.id]]) assert.match(f.fails(args), /这一场还没比完/);
  f.zk(['match', 'stop', id]);
  const text = f.zk(['wait', id]);
  const stopped = f.R.getMatch(id);
  const [, other] = jobsOf(f, id).sides;
  assert.deepEqual([stopped.status, stopped.sides.map((s) => s.end.state), other.map((j) => fs.existsSync(j.worktree))], ['stopped', ['done', 'stopped'], [true]]);
  assert.match(text, new RegExp(`单挑那份没动.*zk run show ${run.id}\n补的那份不要就清掉：zk discard ${other[0].id}$`, 'm'));
  intact('停掉');

  // 只停补的那一局，也是不比了
  const alone = more(f, run);
  assert.ok(await until(() => f.calls().length === 3), '补的那份没开始写');
  f.zk(['run', 'stop', f.R.getMatch(alone).sides[1].runId]);
  f.zk(['wait', alone]);
  assert.equal(f.R.getMatch(alone).status, 'stopped');
  intact('停掉补的那一局');

  // 补的那份的记录坏了（写到一半断电）：没叫停的接着等，叫停了就停得下来，单挑还回去
  const torn = more(f, run);
  assert.ok(await until(() => f.calls().length === 4), '补的那份没开始写');
  const { runId } = f.R.getMatch(torn).sides[1];
  const kept = fs.readFileSync(f.R.runFile(runId));
  fs.writeFileSync(f.R.runFile(runId), '');
  f.tick();
  assert.equal(f.R.getMatch(torn).status, 'running');
  f.zk(['match', 'stop', torn]);
  assert.deepEqual([f.R.getMatch(torn).status, f.R.getMatch(torn).settled], ['stopped', true]);
  fs.writeFileSync(f.R.runFile(runId), kept);
  f.zk(['run', 'stop', runId]);
  intact('补的那份记录坏了，停掉');

  // 开场的进程断在半路：补的那份还没建；建出来了，副本要清
  const cut = (patch, b) => {
    const next = f.C.newId('match');
    const { settled, stopRequested, ended, ...rest } = stopped;
    f.C.writeJSON(f.R.matchFile(next), { ...rest, id: next, status: 'running', reason: '', judge: { state: 'todo', note: '' }, ...patch, sides: [stopped.sides[0], b] });
    f.R.updateRun(run.id, { match: next });
    f.tick();
    const m = f.R.getMatch(next);
    assert.deepEqual([m.status, m.reason, m.settled], ['blocked', '开到一半断了', true]);
  };
  cut({ opening: { pid: DEAD, t: Date.now() } }, { key: 'b', formation: '写审改', runId: f.C.newId('run'), external: null });
  intact('还没建就断了');
  cut({ opening: null, broken: '开到一半断了' }, stopped.sides[1]);
  assert.deepEqual([f.C.getJob(other[0].id).outcome, fs.existsSync(other[0].worktree)], ['discarded', false], '补的那份没清掉');
  intact('建出来又断了');

  f.zk(['adopt', job.id, '收下单挑']);
  assert.equal(fs.readFileSync(path.join(f.project, 'b.txt'), 'utf8'), '写好了');
});

test('拿不来比的说清原因：收过的、不要了的、还在跑的、没走完的、不是单挑的、副本没了的、已经在比的，都不留下东西', async (t) => {
  const f = await setup(t, { codex: SLOW });
  const run = solo(f);
  const job = writer(f, run);
  const no = (why, { id = run.id, b = '写审改', args = [] } = {}) => {
    const had = [f.R.readMatches().length, f.R.readRuns().length];
    const said = f.fails(['match', '--from', id, b, ...args]);
    assert.match(said, why);
    assert.deepEqual([f.R.readMatches().length, f.R.readRuns().length], had);
  };
  const during = (file, patch, why) => {
    const before = f.C.readJSON(file);
    f.C.writeJSON(file, { ...before, ...patch });
    no(why);
    f.C.writeJSON(file, before);
  };
  during(f.C.jobFile(job.id), { outcome: 'adopted' }, /已经收下了/);
  during(f.C.jobFile(job.id), { outcome: 'discarded' }, /已经不要了/);
  during(f.R.runFile(run.id), { formation: '写审改' }, /只有走完的「单挑」.*这一局是「写审改」/);
  during(f.R.runFile(run.id), { status: 'stopped' }, /没走完，不能拿来比/);
  during(f.R.runFile(run.id), { settled: undefined }, /还在收尾/);
  during(f.R.runFile(run.id), { worktree: path.join(f.root, '没有的') }, /副本已经不在了/);
  const running = f.planned();
  no(/还没走完，等它走完/, { id: running.id });
  f.R.removeRun(running.id);
  no(/找不到这一局/, { id: 'run-0101-000000-abcd' });
  no(/不能和自己比/, { b: '单挑' });
  no(/--check 写得不对/, { args: ['--check', '测试'] });
  // 单挑那份这会儿读不出改动、什么都没改：开了也收不了它，先拦下
  const inCopy = (name) => path.join(run.worktree, name);
  fs.renameSync(inCopy('b.txt'), path.join(f.root, 'b.txt'));
  no(/单挑那份没有改出任何东西，没法拿来比/);
  fs.renameSync(path.join(f.root, 'b.txt'), inCopy('b.txt'));
  f.initRepo(inCopy('里面的仓库'));
  no(/没有开场。单挑那份.*没法拿来比/);
  fs.rmSync(inCopy('里面的仓库'), { recursive: true, force: true });

  // 同时点两下「开始比」只开得了一场
  slow(f);
  const together = (...list) => Promise.all(list.map((args) => new Promise((resolve) => {
    execFile(process.execPath, [path.join(f.home, 'lib/zk.mjs'), ...args], { cwd: f.project, env: { ...f.env, ZK_SESSION: 'pm-1' }, encoding: 'utf8' },
      (e, out, err) => resolve({ ok: !e, said: out + err }));
  })));
  const from = ['match', '--from', run.id, '写审改'];
  const twice = await together(from, from);
  assert.deepEqual([twice.filter((r) => r.ok).length, f.R.readMatches().length], [1, 1], JSON.stringify(twice));
  assert.match(twice.find((r) => !r.ok).said, /这一局正在比/);
  no(/这一局正在比/);
  const [{ id }] = f.R.readMatches();
  f.zk(['match', 'stop', id]);
  f.zk(['wait', id]);

  // 同时点「收下」和「开始比」，只成一个
  assert.equal(f.zkCheck([job.id, '--seen', '看过改动']).status, 0);
  const both = await together(['adopt', job.id, '收下单挑'], from);
  assert.equal(both.filter((r) => r.ok).length, 1, JSON.stringify(both));
  const now = f.R.readMatches().find(f.R.comparing);
  assert.deepEqual([both[0].ok, f.C.getJob(job.id).outcome, fs.existsSync(run.worktree)], now ? [false, undefined, true] : [true, 'adopted', false]);
  if (now) {
    f.zk(['match', 'stop', now.id]);
    f.zk(['wait', now.id]);
  }
});

test('补的那份能不能自己跑测试：那一局有、现在也还开着才有，后来关掉了就没有', { skip: shieldKind() === 'mac' && NO_SHIELD }, async (t) => {
  const f = await setup(t, { look: JUDGE() });
  judge(f, judgeText(0, 0));
  const self = (on) => assert.equal(f.zkCheck(['--self', on, ...(on === 'on' && shieldKind() === 'none' ? ['--unprotected'] : [])]).status, 0);
  const { buttonFrom } = await f.mod('match');
  f.allow('测试', '0');
  self('on');
  const run = solo(f, ['--check', '测试', '--engine', 'claude']);
  assert.deepEqual([run.button, buttonFrom(run), buttonFrom({ ...run, button: undefined })], [['测试'], ['测试'], []], '那一局没有的，现在开着也不给');
  self('off');
  const id = more(f, run);
  f.zk(['wait', id]);
  const m = f.R.getMatch(id);
  assert.deepEqual([m.status, m.button, f.R.getRun(m.sides[1].runId).button, f.R.getRun(run.id).button], ['done', [], undefined, ['测试']], m.reason);
});

test('写的人和验收命令要对得上：单挑是 Codex 写的补不了蜂群；那一家接不了活、命令没登记了、改过了、自动验收关了都不开', async (t) => {
  const f = await setup(t);
  f.allow('测试', NEEDS_B);
  f.auto();
  const run = solo(f, ['--check', '测试']);
  const no = (why, b = '写审改') => assert.match(f.fails(['match', '--from', run.id, b]), why);
  no(/「蜂群」只有 Claude Code 写得了，单挑那份是 Codex 写的/, '蜂群');
  f.auto('off');
  no(/自动验收现在关着/);
  f.auto();
  f.allow('测试', '0');
  no(/验收命令「测试」在单挑那一局没跑过，或者后来改过/);
  assert.equal(f.zkCheck(['--disallow', '测试']).status, 0);
  no(/验收命令「测试」现在没登记了/);
  f.allow('测试', NEEDS_B);
  (await f.mod('relay')).setCooldown('codex', { until: Date.now() + 3600000, reason: '额度用完' });
  no(/单挑那份是 Codex 写的，另一份也要由它来写，它额度用完/);
  assert.deepEqual([f.R.readMatches(), f.R.getRun(run.id), f.task().status], [[], run, 'review'], '没开成的什么都不留');

  // 那一局没点验收命令：靠命令回头的补不了；赛马自己不多跑，不然一边有、一边没有
  const g = await setup(t, { look: JUDGE("prompt.includes('选第 N 份') ? '选第 1 份\\n都一样' : ''") });
  judge(g, judgeText(0, 0));
  g.allow('测试', NEEDS_B);
  g.auto();
  const plain = solo(g);
  assert.match(g.fails(['match', '--from', plain.id, '循环']), /「循环」靠验收命令判对错，单挑那一局没有点验收命令/);
  const id = more(g, plain, '赛马');
  g.zk(['wait', id]);
  const m = g.R.getMatch(id);
  assert.deepEqual([m.status, m.checks, g.R.getRun(m.sides[1].runId).checks, m.sides.map((s) => [s.end.state, s.end.checks])],
    ['done', [], [], [['done', null], ['done', null]]], m.reason);
});
