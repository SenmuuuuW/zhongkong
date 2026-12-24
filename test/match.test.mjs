// 比一比（lib/match.mjs、zk match）：两种阵型同一个起点、同一家各做一份，怎么判输赢、裁判、停、断了接着走。
// 页面的接口在 match-page.test.mjs。写的人是假 Codex（每张新用量 70），审的人、画图的、裁判是假 Claude（每张 10）
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { decide, inOrder, matchRecord, readJudge } from '../lib/match.mjs';
import { gitBashPath, insidePath } from '../lib/platform.mjs';
import { until } from './fixture.mjs';
import { HOLD, JUDGE, WRITE, judgeText, setup } from './formation-fixture.mjs';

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
