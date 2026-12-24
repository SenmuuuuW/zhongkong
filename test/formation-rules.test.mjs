// zk run 的规矩：没登记的命令跑不了、总开关、参数、验收单，以及页面用的 /api/runs
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { api, until } from './fixture.mjs';
import { REPLY, setup } from './formation-fixture.mjs';

test('安全：没登记的命令、别的项目登记的、没打开自动验收的，zk run 和 zk _formation 都跑不了，改局文件也没用', async (t) => {
  const f = await setup(t);
  const mark = path.join(f.root, 'mark');
  const code = `require('fs').writeFileSync(${JSON.stringify(mark)}, 'x')`;
  const table = path.join(f.C.STATE, 'run-checks.json');
  const none = (id, ...why) => {
    const { status, receipt } = f.R.getRun(id);
    assert.equal(status, 'done');
    assert.equal(fs.existsSync(mark), false, '不该跑的命令跑了');
    for (const s of ['有验收命令没过或没跑', ...why]) assert.ok(receipt.text.includes(s), `验收单里没有「${s}」：\n${receipt.text}`);
    assert.doesNotMatch(receipt.text, /  过  /);
  };

  // 整条命令当名字传
  const whole = f.open('单挑', ['--check', `"${process.execPath}" -e ${code}`]);
  f.zk(['wait', whole]);
  none(whole, '没登记');
  // zk 开头的命令写不了那张表
  f.fails(['check', '--allow', '测试', '--', process.execPath, '-e', code]);
  f.fails(['run', '--allow', '测试', '--', process.execPath, '-e', code]);
  f.fails(['run', '单挑', f.project, '-', '--auto', 'on'], '做个小功能');
  assert.equal(fs.existsSync(table), false);

  // 登记了、没打开自动验收
  f.allow('测试', code);
  const off = f.open('单挑', ['--check', '测试']);
  f.zk(['wait', off]);
  none(off, '这个项目没打开自动验收');

  // 直接改局文件里的 checks，再直接拉推进器
  f.auto();
  f.zkCheck(['--disallow', '测试']);
  const edited = f.planned({ checks: ['测试', '__proto__', 'constructor', [process.execPath, '-e', code], { name: '测试', argv: [process.execPath, '-e', code] }] });
  f.zk(['_formation', edited.id]);
  none(edited.id, '没登记');

  // 借别的项目登记的命令：仓库在甲，记账记到乙
  f.initRepo(path.join(f.root, '乙'));
  assert.equal(f.zkCheck(['--allow', '测试', '--project', '乙', '--', process.execPath, '-e', code]).status, 0);
  assert.equal(f.zkCheck(['--auto', 'on', '--project', '乙']).status, 0);
  const borrowed = f.zk(['run', '单挑', f.project, '-', '--project', '乙', '--check', '测试'], '做个小功能').match(/局号：(\S+)/)[1];
  f.zk(['wait', borrowed]);
  assert.equal(f.R.getRun(borrowed).project, '乙');
  none(borrowed, '没登记');

  // 外派任务里不能开局、不能推进、不能开关
  for (const args of [['run', '单挑', f.project, '-'], ['_formation', edited.id], ['run', 'stop', edited.id], ['run', 'on']]) {
    assert.match(f.fails(args, '做个小功能', { ZK_JOB: 'cx-1' }), /这是外派任务里面/, args.join(' '));
  }
});

test('验收单里写清是哪几条测试没过，最多写三条；认不出名字的才贴输出的最后几行', async (t) => {
  const f = await setup(t);
  const print = (...lines) => `console.log(${JSON.stringify(lines.join('\n'))}); process.exitCode = 1`;
  f.allow('自带的', print(...['甲', '乙', '丙', '丁'].map((name, i) => `not ok ${i + 1} - ${name}`), '# tests 9', '# fail 5', '# cancelled 0', "      operator: 'strictEqual'", '  }'));
  f.allow('jest', print('  ✕ 能删 (12 ms)', 'Tests: 1 failed'));
  f.auto();
  const id = f.open('单挑', ['--check', '自带的,jest']);
  const text = f.zk(['wait', id]);
  assert.match(text, /没过  自带的（退出码 1）\n {6}没过：甲\n {6}没过：乙\n {6}没过：丙，另外还有 2 条\n {2}没过  jest（退出码 1）\n {6}没过：能删\n/);
});

test('验收命令没过、超时、改了文件都算没过，不重试，验收单附最后几行', async (t) => {
  const f = await setup(t);
  f.allow('会挂', "require('fs').appendFileSync('../../挂.log', 'x'); for (let i = 1; i <= 9; i++) console.log('第 ' + i + ' 行'); process.exitCode = 3", '--unprotected'); // 记次数的文件在副本外面
  f.allow('太慢', 'setTimeout(() => {}, 30000)', '--timeout', '0.01');
  f.allow('改文件', "require('fs').writeFileSync('产物.txt', 'x')");
  f.auto();
  const id = f.open('单挑', ['--check', '会挂,太慢,改文件']);
  const text = f.zk(['wait', id]);
  assert.match(text, /没过  会挂（退出码 3）\n {6}第 7 行\n {6}第 8 行\n {6}第 9 行/);
  assert.match(text, /没过  太慢（超时）/);
  assert.match(text, /没过  改文件（命令改了副本里的文件：产物\.txt）/);
  assert.equal(fs.readFileSync(path.join(f.project, '挂.log'), 'utf8'), 'x', '没过的不重试');
  assert.equal(f.R.getRun(id).status, 'done');
});

test('总开关关着：开局报错并说明怎么打开，zk role、zk wait、zk adopt 和现在一样，不留局的记录', async (t) => {
  const f = await setup(t, { config: { formations: { enabled: false } } });
  assert.match(f.fails(['run', '单挑', f.project, '-'], '做个小功能'), /还没打开。运行 zk run on/);
  assert.match(f.zk(['run']), /还没有开过局/);
  const out = f.zk(['role', '后端大师', f.project, '-', '--task', 't1'], '做个小功能');
  assert.match(out, /^已派出：[^\n]*后端大师[^\n]*\n工单号：\S+\n工作树：[^\n]+\n等结果：zk wait \S+\n$/);
  const id = out.match(/工单号：(\S+)/)[1];
  assert.ok(await until(() => f.C.getJob(id).status === 'done', 10000), '没写完');
  const waited = f.zk(['wait', id]);
  assert.match(waited, new RegExp(`^工单 ${id}｜`));
  assert.match(waited, /----- 回复 -----\n## 改了什么/);
  const job = f.C.getJob(id);
  for (const k of ['run', 'seat', 'step']) assert.equal(k in job, false, k);
  assert.equal(f.task().status, 'review');
  f.check(id, '看过了');
  f.zk(['adopt', id, '加上 b.txt']);
  assert.ok(fs.existsSync(path.join(f.project, 'b.txt')));
  assert.equal(fs.existsSync(path.join(f.C.STATE, 'runs')), false);

  // 打开、关掉只动这一个开关
  const settings = path.join(f.C.STATE, 'settings.json');
  f.zk(['run', 'on']);
  assert.deepEqual(JSON.parse(fs.readFileSync(settings, 'utf8')), { formations: { enabled: true } });
  const run = f.open('单挑');
  f.zk(['run', 'off']);
  f.zk(['wait', run]);
  assert.equal(f.R.getRun(run).status, 'done', '关掉以后在走的照样走完');
  assert.match(f.fails(['run', '单挑', f.project, '-'], '做个小功能'), /还没打开/);
});

test('任务上选了怎么做：命令写的不一样时照命令走、提醒一句；没选或者一样就不提醒', async (t) => {
  const f = await setup(t);
  const run = (formation) => {
    const out = f.zk(['run', formation, f.project, '-', '--task', 't1'], '做个小功能', { ZK_SESSION: 'pm-1' });
    const id = out.match(/局号：(\S+)/)[1];
    f.zk(['wait', id]);
    assert.equal(f.R.getRun(id).formation, formation);
    return out;
  };
  assert.doesNotMatch(run('单挑'), /任务图上选的是/);
  f.C.updateTask('甲', 't1', { formation: '写审改' }, 'user');
  assert.match(run('单挑'), /\n注意：t1 在任务图上选的是「写审改」，这次照命令用「单挑」。\n/);
  assert.equal(f.task().formation, '写审改', '任务上选的不跟着改');
  assert.doesNotMatch(run('写审改'), /任务图上选的是/);
});

test('没点名谁来写：任务的负责人写代码就派给负责人，不写代码才用后端大师；点了名的照点的', async (t) => {
  const f = await setup(t);
  // 返回这一局谁来写、走完以后任务的负责人是谁
  const play = (who, ...args) => {
    f.C.updateTask('甲', 't1', { who }, 'user');
    const id = f.open('单挑', args);
    f.zk(['wait', id]);
    const { status, seats } = f.R.getRun(id);
    assert.equal(status, 'done');
    return [seats.writer.role, f.task().who];
  };
  assert.deepEqual(play('frontend'), ['frontend', 'frontend']);
  assert.deepEqual(play('editor'), ['backend', 'backend']);
  assert.deepEqual(play('frontend', '--who', 'backend'), ['backend', 'backend']);
});

test('开局的参数写错都说清楚，不留局和副本', async (t) => {
  const f = await setup(t);
  for (const [args, message] of [
    [['run', '轮流', f.project, '-'], /没有「轮流」这个阵型/],
    [['run', '单挑', f.project], /用法/],
    [['run', '单挑', f.project, '-', '--who', '没有的人'], /没有「没有的人」这个职位/],
    [['run', '单挑', f.project, '-', '--who', 'reviewer'], /不是写代码的职位/],
    [['run', '写审改', f.project, '-', '--reviewer', 'backend'], /不是审查的职位/],
    [['run', '单挑', f.project, '-', '--reviewer', 'reviewer'], /没有审查这一步/],
    [['run', '单挑', f.project, '-', '--engines', 'claude,codex'], /--engines 写得不对/],
    [['run', '单挑', f.project, '-', '--files', '../外面.txt'], /不在这个仓库里/],
    [['run', '单挑', f.project, '-', '--max-tokens', '很多'], /正整数/],
    [['run', 'show', 'run-0101-000000-0000'], /找不到这一局/],
    [['wait', 'run-0101-000000-0000'], /找不到这一局/],
  ]) assert.match(f.fails(args, '做个小功能'), message, args.join(' '));
  assert.match(f.fails(['run', '单挑', f.project, '-'], '  \n'), /派活单是空的/);
  const graph = f.C.loadTasks('甲');
  graph.tasks[0].frozenAt = Date.now();
  f.C.saveTasks('甲', graph, 'user');
  assert.match(f.fails(['run', '单挑', f.project, '-', '--task', 't1'], '做个小功能'), /被你冻结了/);
  assert.deepEqual([f.R.readRuns(), f.C.readJobs(), f.calls()], [[], [], []]);
  assert.equal(fs.existsSync(path.join(f.project, '.zk-worktrees')), false);
});

test('验收单：每种「必须看改动」都写明是哪条，内容再多也不超过 40 行', async (t) => {
  const f = await setup(t);
  const F = await f.mod('formation-run');
  let n = 0;
  // files：副本里写哪些文件；其余是这一局的记录和验收结果
  const receipt = ({ files = { 'src/a.txt': '改' }, task = '做个小功能', scope = ['src/'], checks = ['测试'], state = 'passed', end = { status: 'done', reason: null }, reply = REPLY } = {}) => {
    const id = `cc-0101-000000-${String(++n).padStart(4, '0')}`;
    const worktree = path.join(f.project, '.zk-worktrees', id);
    f.git(f.project, 'worktree', 'add', '-q', '-b', 'zk/' + id, worktree);
    for (const [name, text] of Object.entries(files)) {
      const file = path.join(worktree, name);
      if (text === null) fs.rmSync(file);
      else {
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.writeFileSync(file, text);
      }
    }
    const run = { id: 'run-0101-000000-' + String(n).padStart(4, '0'), formation: '单挑', task, files: scope, checks, worktree, start: f.git(f.project, 'rev-parse', 'HEAD'),
      steps: [{ step: 1, seat: 'writer', jobId: id, last: id, state: 'done' }] };
    f.C.saveJob({ id, kind: 'claude', mode: 'write', status: 'done', started: f.C.now(), repo: f.project, worktree, run: run.id, step: 1, seat: 'writer', usage: { input: 1, output: 1 } });
    fs.writeFileSync(f.C.jobResult(id), reply);
    const r = F.buildReceipt(run, end, checks.map((name) => ({ name, state, note: '说明', tail: '一\n二\n三\n四' })));
    assert.ok(r.text.split('\n').length <= 40, r.text);
    return r;
  };

  assert.deepEqual(receipt().look, []);
  assert.match(receipt().text, /结论：可以直接采纳[\s\S]*派活单没写验收标准/);
  for (const [more, why] of [
    [{ files: { 'src/a.txt': '改', 'src/a.test.mjs': '新' } }, '动了测试文件'],
    [{ files: { 'src/a.txt': '改', 'b.txt': '外' } }, '改了范围以外的文件'],
    [{ scope: [] }, '没限定能改哪些文件，看看有没有改多了'],
    [{ task: '做个小功能\n\n# 验收标准\n- 页面上看得到' }, '有标准没法用命令验'],
    [{ state: 'failed' }, '有验收命令没过或没跑'],
    [{ state: 'none' }, '有验收命令没过或没跑'],
    [{ checks: [] }, '没有自动验收'],
    [{ end: { status: 'blocked', reason: '额度用完了' } }, '这一局没走完'],
    [{ files: {} }, '没有改出任何东西'],
  ]) {
    const r = receipt(more);
    assert.deepEqual(r.look, [why]);
    assert.doesNotMatch(why, /--|[a-z]/i, '原因给用户看，写大白话，不写命令行参数');
    assert.ok(r.text.includes(`结论：必须看改动（${why}）`), r.text);
  }

  // 点名的验收命令过了几条，页面靠它先告诉用户验没验过
  for (const [more, checks] of [[{}, { passed: 1, total: 1 }], [{ state: 'failed' }, { passed: 0, total: 1 }], [{ checks: [] }, { passed: 0, total: 0 }]]) {
    assert.deepEqual(receipt(more).checks, checks);
  }

  // 测试文件分新加、改、删；范围外的列出来
  fs.mkdirSync(path.join(f.project, 'test'));
  for (const name of ['old', 'gone']) fs.writeFileSync(path.join(f.project, 'test', name + '.mjs'), '原来的');
  f.git(f.project, 'add', 'test');
  f.git(f.project, 'commit', '-qm', '加测试');
  assert.match(receipt({ files: { 'test/new.mjs': '新', 'test/old.mjs': '改', 'test/gone.mjs': null } }).text,
    /范围以外：test\/gone\.mjs、test\/new\.mjs、test\/old\.mjs\n {2}测试文件：新加 test\/new\.mjs；改了 test\/old\.mjs；删了 test\/gone\.mjs/);

  // 什么都多的一局
  const many = Object.fromEntries(Array.from({ length: 60 }, (_, i) => [`f${String(i).padStart(2, '0')}.txt`, '新']));
  const big = receipt({ files: many, checks: Array.from({ length: 12 }, (_, i) => '命令' + i), state: 'failed', end: { status: 'blocked', reason: '原因'.repeat(300) },
    task: '做个小功能\n## 验收标准\n' + Array.from({ length: 30 }, (_, i) => `${i + 1}. 第 ${i + 1} 条`).join('\n'),
    reply: '## 没做完 / 拿不准的地方\n' + Array.from({ length: 12 }, (_, i) => `- 剩下 ${i + 1}`).join('\n') }).text;
  assert.match(big, /改了 60 个文件：f00\.txt[^\n]*f19\.txt……/);
  assert.doesNotMatch(big, /f00\.txt[^\n]*f20\.txt……/);
  assert.match(big, /还有 22 条，看派活单/);
  assert.match(big, /剩下 5(?!\d)/);
  assert.doesNotMatch(big, /剩下 6/);
  assert.match(big, /花费：[\s\S]*下一步：/);
});

test('从派活单里取验收标准：认标题和「验收标准：」，小标题下面的也算，代码块和别的节不算', async (t) => {
  const f = await setup(t);
  const { acceptance } = await f.mod('formation-run');
  assert.deepEqual(acceptance('# 目标\n- 不算\n## 3. 验收标准\n- 能跑通\n  续行\n### 页面\n1. 看得到\n- [ ] 打勾\n```\n- 代码不算\n```\n## 不做\n- 不算'), ['能跑通 续行', '看得到', '打勾']);
  assert.deepEqual(acceptance('目标：做\n**验收标准：**\n- 一\n- 二\n测试命令：\n- 不算'), ['一', '二']);
  assert.deepEqual(acceptance('验收标准：能打开页面\n'), ['能打开页面']);
  assert.deepEqual(acceptance('随便写写'), []);
});

test('GET /api/runs：没走到的步也列出来，在跑的那步带现在这张单，职位名跟着改，不露派活单、对话号、进程号和本机路径', async (t) => {
  const f = await setup(t);
  const { C, R } = f;
  const { runCost } = await f.mod('ledger');
  const request = await api(f);
  const get = async (query) => {
    const { code, body } = await request('/api/runs' + query);
    assert.equal(code, 200);
    return body;
  };
  assert.deepEqual(await get('?project=甲&task=t1'), { enabled: true, runs: [] });

  C.saveRoles(C.loadRoles().map((r) => (r.id === 'backend' ? { ...r, name: '写手' } : r)));
  const worktree = path.join(f.project, '.zk-worktrees', 'cc-old');
  const run = f.planned({ formation: '写审改', task: '派活单全文别露出来', session: 'secret-session', pid: 987654321, worktree, checks: ['测试'],
    started: '2026-01-02T00:00:00.000Z', seats: { writer: { role: 'backend', engine: 'claude' }, reviewer: { role: 'gone' } },
    steps: [{ step: 1, seat: 'writer', jobId: 'cc-old', state: 'running' }] });
  const job = (id, more) => C.saveJob({ id, kind: 'claude', mode: 'write', project: '甲', taskId: 't1', role: { id: 'backend', name: '后端大师' }, run: run.id, seat: 'writer', step: 1,
    status: 'running', started: '2026-01-02T00:00:01.000Z', usage: { input: 3, output: 4 }, ...more });
  job('cc-old', { status: 'failed', retriedBy: 'cc-mid' });
  job('cc-mid', { status: 'failed', substitutedBy: 'cc-new', parent: 'cc-old' });
  job('cc-new', { substituteFor: 'cc-mid' });

  const { runs: [seen] } = await get('?project=甲&task=t1');
  assert.deepEqual(Object.keys(seen).sort(), ['id', 'formation', 'status', 'reason', 'taskId', 'started', 'ended', 'maxTokens', 'checks', 'seats', 'seatNames', 'plan', 'steps', 'cost', 'receipt', 'outcome', 'canMatch'].sort());
  assert.equal(seen.canMatch, false, '还没走完的、不是单挑的，不能拿来比');
  assert.deepEqual([seen.id, seen.formation, seen.status, seen.reason, seen.taskId, seen.ended, seen.maxTokens, seen.checks, seen.receipt],
    [run.id, '写审改', 'running', null, 't1', null, 3000000, ['测试'], null]);
  assert.deepEqual(seen.seats, { writer: { role: '写手', engine: 'claude' }, reviewer: { role: '已删掉的职位' } });
  assert.deepEqual(seen.steps.map((s) => [s.step, s.seat, s.state, s.jobId, s.last]),
    [[1, 'writer', 'running', 'cc-old', 'cc-new'], [2, 'reviewer', 'planned', null, null], [3, 'writer', 'planned', null, null]]);
  // 这一局没存阵型（以前开的），按名字补
  assert.deepEqual([seen.steps.map((s) => s.do), seen.plan.map((s) => s.do), Object.keys(seen.seatNames)], [['write', 'review', 'fix'], ['write', 'review', 'fix'], ['writer', 'reviewer']]);
  assert.deepEqual(seen.cost, JSON.parse(JSON.stringify(runCost(run.id))));
  assert.equal(seen.cost.jobs, 3);

  // 走完的：验收单和原因里的本机路径换成叫法
  R.updateRun(run.id, { status: 'blocked', ended: '2026-01-02T01:00:00.000Z', reason: `副本里有东西：${worktree}`,
    receipt: { look: ['这一局没走完'], text: `看改动：git -C '${worktree}' diff\n  Error: ${path.join(f.project, 'a.txt')}\n  at file:///Users/somebody/x.mjs 和 /home/som…` } });
  const body = await get('?project=甲&task=t1');
  assert.deepEqual([body.runs[0].reason, body.runs[0].receipt], ['副本里有东西：副本', { look: ['这一局没走完'],
    text: `看改动：git -C '副本' diff\n  Error: 项目目录${path.sep}a.txt\n  at file:~/x.mjs 和 ~…` }]);
  const text = JSON.stringify(body);
  for (const secret of ['派活单全文', 'secret-session', '987654321', JSON.stringify(f.root).slice(1, -1), 'somebody']) assert.equal(text.includes(secret), false, secret);

  // 新的在前，最多 10 局；对不上的是空的
  const more = Array.from({ length: 11 }, (_, i) => f.planned({ started: `2026-02-${String(i + 1).padStart(2, '0')}T00:00:00.000Z` }).id);
  f.planned({ taskId: 't2' });
  assert.deepEqual((await get('?project=甲&task=t1')).runs.map((r) => r.id), more.reverse().slice(0, 10));
  f.config({ formations: { enabled: false } });
  for (const query of ['', '?project=甲', '?task=t1', '?project=乙&task=t1', '?project=甲&task=t9']) assert.deepEqual(await get(query), { enabled: false, runs: [] }, query);
  assert.equal((await request('/api/runs?project=甲&task=t1', 'GET', null, { withToken: false })).code, 403);
});
