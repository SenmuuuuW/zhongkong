// 推进器从头走到尾：单挑和写审改、中途换人和断网、停、花费上限、任务状态和通知（lib/formation-run.mjs）。
// 断了再拉起在 formation-resume.test.mjs，安全、开关、验收单和接口在 formation-rules.test.mjs，循环在 formation-loop*.test.mjs，蜂群在 formation-swarm.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { NO_SHIELD, until } from './fixture.mjs';
import { HOLD, WRITE, release, setup } from './formation-fixture.mjs';

test('单挑：写完自动跑验收，验收单说可以直接采纳，采纳照常能用', async (t) => {
  const f = await setup(t);
  f.allow('测试', "if (!require('fs').existsSync('b.txt')) process.exit(1)");
  f.auto();
  const out = f.zk(['run', '单挑', f.project, '-', '--task', 't1', '--files', 'b.txt', '--check', '测试'], '做个小功能', { ZK_SESSION: 'pm-1' });
  const id = out.match(/局号：(\S+)/)[1];
  assert.match(out, new RegExp(`等结果：zk wait ${id}`));
  assert.doesNotMatch(out, /工单号：/);
  const text = f.zk(['wait', id]);

  const run = f.R.getRun(id);
  assert.deepEqual([run.v, run.kind, run.status, run.reason, run.settled, run.pid], [1, 'real', 'done', null, true, null]);
  assert.equal(fs.existsSync(f.beatFile(id)), false, '走完要把心跳文件收掉');
  assert.deepEqual(run.steps.map((s) => [s.step, s.seat, s.state, s.last === s.jobId]), [[1, 'writer', 'done', true]]);
  assert.equal(run.steps[0].tree, f.C.checkTree(run.worktree));
  const job = f.C.getJob(run.steps[0].jobId);
  assert.deepEqual([job.run, job.seat, job.step, job.session, job.start], [id, 'writer', 1, 'pm-1', run.start]);
  assert.deepEqual(job.checks.map((c) => [c.kind, c.code, c.session]), [['run', 0, 'pm-1']]);
  assert.deepEqual(f.calls(), ['write']);
  assert.equal(f.task().status, 'review');
  assert.deepEqual(run.receipt.look, []);
  assert.match(text, /结论：可以直接采纳/);
  assert.match(text, /  过  测试/);
  assert.match(text, /花费：新用量 70，缓存 40，1 张单/);
  assert.equal(f.zk(['run', 'show', id]).trim(), run.receipt.text);
  assert.match(f.zk(['run']), new RegExp(`${id}  单挑  走完了`));

  f.zk(['adopt', job.id, '加上 b.txt']);
  assert.equal(fs.readFileSync(path.join(f.project, 'b.txt'), 'utf8'), '写好了');
});

test('自动验收关在保护里跑：写到副本外面的不算过，说清可能是被拦的、怎么办；登记成不加保护的、项目经理自己敲的不拦', { skip: NO_SHIELD }, async (t) => {
  const f = await setup(t);
  const [code, there] = [(name) => `require('fs').writeFileSync('../../${name}', '')`, (name) => fs.existsSync(path.join(f.project, name))];
  f.allow('测试', code('外面.txt'));
  f.allow('不加保护的', code('也在外面.txt'), '--unprotected');
  f.auto();
  const text = f.zk(['wait', f.open('单挑', ['--check', '测试,不加保护的'])]);
  const [job] = f.C.readJobs();
  assert.deepEqual(job.checks.map((c) => [c.code, c.blocked]), [[1, true], [0, undefined]], text);
  assert.deepEqual([there('外面.txt'), there('也在外面.txt')], [false, true]);
  assert.match(text, /\n {2}没过 {2}测试（没过，可能是被保护拦的：跑测试时不能上网、不能连本机原来就开着的服务、不能改副本外面的东西）\n/);
  assert.match(text, /\n {2}过 {2}不加保护的（[^]*\n {2}测试确实要上网、要用副本外面的东西（比如本机的数据库），就让项目经理把这条登记成不加保护的\n/);
  assert.doesNotMatch(text, /可以直接采纳/);

  assert.equal(f.zkCheck([job.id, '--', process.execPath, '-e', code('外面.txt')]).status, 0);
  assert.deepEqual([there('外面.txt'), f.C.getJob(job.id).checks.at(-1).blocked], [true, undefined]);
});

test('写审改：有必须修就让原来的人改一次，改记成第 3 步，不复审；没有必须修时跳过第 3 步', async (t) => {
  const f = await setup(t, { mustFix: 2 });
  const id = f.open('写审改');
  const text = f.zk(['wait', id]);
  const run = f.R.getRun(id);
  assert.deepEqual([run.status, f.calls()], ['done', ['write', 'review', 'resume']]);
  assert.deepEqual(run.steps.map((s) => [s.step, s.seat, s.state]), [[1, 'writer', 'done'], [2, 'reviewer', 'done'], [3, 'writer', 'done']]);
  const [first, review, fix] = run.steps.map((s) => f.C.getJob(s.jobId));
  assert.deepEqual([review.mode, review.mustFix, review.base], ['review', 2, run.start]);
  assert.deepEqual([fix.parent, fix.run, fix.seat, fix.step, fix.followRound, fix.worktree], [first.id, id, 'writer', 3, 1, first.worktree]);
  assert.match(fix.task, /问题 1[\s\S]*问题 2/);
  assert.match(text, /审查：提了 2 条必须修.*改过一次，改完没有复审/);
  assert.equal(f.C.readJobs().length, 3);
  assert.deepEqual([f.task().status, f.task().who], ['review', 'backend']);

  const g = await setup(t);
  const id2 = g.open('写审改');
  assert.match(g.zk(['wait', id2]), /审查：没有必须修的/);
  assert.deepEqual(g.calls(), ['write', 'review']);
  assert.deepEqual(g.R.getRun(id2).steps.map((s) => s.state), ['done', 'done', 'skipped']);
  assert.equal(g.C.readJobs().length, 2);
});

test('中途额度用完换人、断网重试：跟着新的那张等，整局照样走完', async (t) => {
  const f = await setup(t, {
    codex: "fs.writeFileSync('half.txt', '半成品'); say({ type: 'error', message: \"You've hit your usage limit. Try again in 2 hours.\" }); process.exitCode = 1;",
    config: { failover: { enabled: true, writeOrder: ['claude'] } },
  });
  const id = f.open('单挑');
  f.zk(['wait', id]);
  const run = f.R.getRun(id);
  const [orig, sub] = [run.steps[0].jobId, run.steps[0].last].map((x) => f.C.getJob(x));
  assert.deepEqual([run.status, orig.status, orig.substitutedBy, sub.kind, sub.run, sub.step], ['done', 'failed', sub.id, 'claude', id, 1]);
  assert.match(run.receipt.text, /half\.txt、rest\.txt/);
  assert.match(run.receipt.text, new RegExp(`zk adopt ${sub.id} `));
  assert.deepEqual([f.task().status, f.inbox()], ['review', []]);

  const g = await setup(t, {
    codex: `if (resume) { ${WRITE} } else { say({ type: 'turn.failed', error: { message: 'stream disconnected before completion' } }); process.exitCode = 1; }`,
    config: { netRetry: { max: 3, delaysMin: [0, 0, 0] } },
  });
  const id2 = g.open('单挑');
  g.zk(['wait', id2]);
  const again = g.R.getRun(id2);
  assert.deepEqual([again.status, g.calls(), g.C.getJob(again.steps[0].last).netRetryCount], ['done', ['write', 'resume'], 1]);
  assert.equal(again.steps.length, 1);
});

test('用户停掉这一局或停掉里面的单：标成停下，任务回到待做，不再往下派', async (t) => {
  const f = await setup(t, { codex: HOLD });
  for (const stop of [(run) => ['run', 'stop', run.id], (run) => ['stop', run.steps[0].jobId]]) {
    const before = f.calls().length;
    const id = f.open('写审改');
    assert.ok(await until(() => f.calls().length === before + 1), '没开始写');
    assert.equal(f.task().status, 'doing');
    f.zk(stop(f.R.getRun(id)));
    const text = f.zk(['wait', id]);
    const run = f.R.getRun(id);
    assert.deepEqual([run.status, run.steps.length, f.C.getJob(run.steps[0].jobId).status], ['stopped', 1, 'stopped']);
    assert.match(text, /必须看改动（这一局没走完/);
    assert.equal(f.task().status, 'todo');
    assert.deepEqual(f.inbox(), []);
  }
});

test('到花费上限：派下一步之前超了就不派，跑着的时候超了就停掉手上那张', async (t) => {
  const f = await setup(t);
  const id = f.open('写审改', ['--max-tokens', '50']); // 写一次就是 70
  f.zk(['wait', id]);
  const run = f.R.getRun(id);
  assert.deepEqual([run.status, run.reason, run.maxTokens, f.calls()], ['stopped', '到花费上限', 50, ['write']]);
  assert.equal(f.C.getJob(run.steps[0].jobId).status, 'done');

  const g = await setup(t, { codex: `usage(); ${HOLD}`, config: { formations: { maxTokens: 50, checkMin: 0.005 } } });
  const id2 = g.open('单挑');
  g.zk(['wait', id2]);
  const over = g.R.getRun(id2);
  assert.deepEqual([over.status, over.reason, g.C.getJob(over.steps[0].jobId).status], ['stopped', '到花费上限', 'stopped']);
  assert.equal(g.task().status, 'todo');
});

test('一局里任务状态只在最后变一次；没走完时采纳、放弃、续接都被拦，走完照常能用', async (t) => {
  const f = await setup(t, { claude: HOLD });
  const id = f.open('写审改');
  assert.ok(await until(() => f.calls().includes('review'), 10000), '没开始审');
  const first = f.R.getRun(id).steps[0].jobId;
  assert.deepEqual([f.C.getJob(first).status, f.task().status], ['done', 'doing']);
  for (const args of [['adopt', first, '合并'], ['discard', first], ['codex', 'resume', first, '再改改']]) {
    assert.match(f.fails(args), new RegExp(`这一局还没走完，先等它结束，或者 zk run stop ${id}`), args[0]);
  }
  assert.match(f.zk(['run', 'show', id]), /还没走完，走完才有验收单/);
  release(f);
  // 局号和单号能混着等，按写的顺序打印
  const text = f.zk(['wait', first, id]);
  assert.ok(text.indexOf(`工单 ${first}`) < text.indexOf('验收单｜写审改'), text);
  assert.doesNotMatch(text, /几份都交回了/);
  const changes = f.C.recentEvents().filter((e) => e.event === 'task' && e.action === 'update' && e.fields.includes('status')).map((e) => e.status);
  assert.deepEqual(changes.sort(), ['doing', 'review']);
  f.zk(['discard', first]);
  assert.equal(f.C.getJob(first).outcome, 'discarded');
});

test('写的人在副本里留下一个 Git 仓库：这一步算没做成，单子和验收单上说清是哪一个，不说没有改动；照样能不要', async (t) => {
  const f = await setup(t, { codex: `require('node:child_process').execFileSync('git', ['init', '-q', '小仓库']); ${WRITE}` });
  const id = f.open('写审改');
  const text = f.zk(['wait', id]);
  const run = f.R.getRun(id);
  const [step] = run.steps;
  const raw = '副本里多了一个 Git 仓库：小仓库。删掉它里面的 .git 再来';
  assert.deepEqual([run.status, run.reason, run.steps.length, step.state, step.note, f.calls()], ['blocked', raw, 1, 'failed', raw, ['write']]);
  assert.ok(f.C.getJob(step.jobId).warnings.includes(raw + '。'));
  assert.ok(text.includes(raw), text);
  assert.doesNotMatch(text, /没有改出任何东西|改了 0 个文件/);
  // 页面上不说 Git
  const { pageRuns } = await f.mod('formation-run');
  const [seen] = pageRuns('甲', 't1').runs;
  assert.deepEqual([seen.reason, seen.steps[0].note], Array(2).fill('副本里的「小仓库」文件夹带着它自己的版本记录，改动读不了'));
  f.zk(['discard', step.jobId]);
  assert.equal(fs.existsSync(run.worktree), false);
});

test('整局只发一条通知，失败时只留一条待处理', {
  skip: ['darwin', 'win32'].includes(process.platform) ? false : '这个系统上中控不发通知',
}, async (t) => {
  for (const [codex, title, status, inbox] of [
    [WRITE, '甲 · 项目经理：一局走完了', 'review', 0],
    ["say({ type: 'turn.failed', error: { message: '程序崩了' } }); process.exitCode = 1;", '甲 · 项目经理：有一局卡在半路', 'blocked', 1],
  ]) {
    const f = await setup(t, { codex, config: { notify: { mac: true, jobs: true } } });
    const log = path.join(f.home, 'notices.log');
    fs.writeFileSync(path.join(f.home, 'lib/notify.mjs'),
      `import fs from 'node:fs';\nfs.appendFileSync(${JSON.stringify(log)}, JSON.stringify(process.argv.slice(2)) + '\\n');\n`);
    const id = f.open('写审改');
    f.zk(['wait', id]);
    assert.ok(await until(() => f.C.readJobs().every((j) => !f.C.isAlive(j.pid))), '还有单没退出');
    // 走同一条路再发一条，它到了，前面该到的也都到了
    f.C.macNotify('最后一条', '');
    const titles = () => f.C.readText(log).split('\n').filter(Boolean).map((l) => JSON.parse(l)[1]);
    assert.ok(await until(() => titles().includes('最后一条') && titles().length >= 2, 8000), titles().join('、'));
    assert.deepEqual(titles().sort(), [title, '最后一条'].sort());
    assert.equal(f.task().status, status);
    assert.deepEqual(f.inbox(), inbox ? ['run:' + id] : []);
  }
});
