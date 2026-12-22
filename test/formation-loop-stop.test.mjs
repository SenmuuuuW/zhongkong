// 循环阵型的各种停法：没长进、验收命令不算数、副本换不回去、用户停掉、花到上限。动了原有的测试停下的在 formation-loop-keep-tests.test.mjs。
// 不管为什么停，副本里留的都是最好的那一轮，原因是一句话，写清留的是哪一轮（lib/formation-run.mjs）
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { until } from './fixture.mjs';
import { HOLD, release, save, score, setupLoop } from './formation-fixture.mjs';

const KEPT = '留下的是最好的第 1 轮，过了 2 条里的 1 条';

// 最后一项是最后那张单上记了几条验收：内容早就有过的那一轮不跑，只有换回来以后重跑的两条
for (const [name, codes, why, line, checks] of [
  ['连着 2 轮没更好', [score(4, 2), score(4, 2) + save('b.txt', '多写的'), score(4, 3)], '连着 2 轮没比第 1 轮更好', '第 3 轮：过了 2 条里的 1 条，3 条测试没过', 4],
  ['改得和以前某一轮一样', [score(4, 2), score(4, 3), score(4, 3)], '第 3 轮改完和第 2 轮一模一样', '第 3 轮改完和第 2 轮一模一样', 2],
  ['什么都没改', [score(4, 2), ''], '第 2 轮什么都没改', '第 2 轮什么都没改', 2],
  ['把改动全撤了', [score(4, 2), "fs.rmSync('score.txt');"], '第 2 轮把改动全撤了，和开工前一样', '第 2 轮把改动全撤了，和开工前一样', 2],
]) test(`没长进就停下叫人，留最好的那一轮，最后那张单能直接采纳：${name}`, async (t) => {
  const f = await setupLoop(t);
  const { id, run, text, jobs, files, read } = f.play(codes);
  assert.deepEqual([run.status, run.reason, f.calls().length], ['blocked', `${why}，${KEPT}`, codes.length]);
  assert.deepEqual([files(), read('score.txt')], [['.git', 'a.txt', 'score.txt'], '4 2']);
  assert.ok(text.includes(`\n为什么停在这里：${why}，${KEPT}\n`), text);
  assert.ok(text.includes('\n  第 1 轮：过了 2 条里的 1 条，2 条测试没过，交的是这一轮\n'), text);
  assert.ok(text.includes(`\n  ${line}\n`), text);
  assert.equal(jobs.at(-1).checks.length, checks);
  assert.ok(f.ready(jobs.at(-1)));
  assert.deepEqual([f.inbox(), f.task().status], [['run:' + id], 'blocked']);
});

test('第 1 轮就什么都没改：停下叫人，没有能留的', async (t) => {
  const f = await setupLoop(t);
  const { run, text, jobs } = f.play(['']);
  assert.deepEqual([run.status, run.reason, jobs.length, jobs[0].checks], ['blocked', '第 1 轮什么都没改', 1, []]);
  assert.match(text, /没有改出任何东西[^]*\n {2}第 1 轮什么都没改\n/);
});

test('最好的那一轮一条命令都没过：照样换回来，但不重跑验收，跑了也采纳不了', async (t) => {
  const f = await setupLoop(t);
  const { run, text, jobs, read } = f.play([score(4, 2), score(4, 3), score(4, 4)], ['--check', '测试']);
  assert.deepEqual([run.status, run.reason], ['blocked', '连着 2 轮没比第 1 轮更好，留下的是最好的第 1 轮，过了 1 条里的 0 条']);
  assert.deepEqual([read('score.txt'), jobs.map((j) => j.checks.length)], ['4 2', [1, 1, 1]]);
  assert.doesNotMatch(text, /zk adopt/);
});

test('第 1 轮的验收命令超时、跑不起来、自己改了副本里的文件：不算数，停下叫人，写清是哪条；留第 1 轮的改动，不说它是最好的，命令留下的东西去掉', async (t) => {
  const f = await setupLoop(t);
  f.allow('太慢', 'setInterval(() => {}, 1000)', '--timeout', '0.01');
  assert.equal(f.zkCheck(['--allow', '没有', '--', path.join(f.root, '没有这个程序')]).status, 0);
  f.allow('留产物', "require('fs').writeFileSync('产物.txt', '')");
  for (const [name, why] of [['太慢', '超时'], ['没有', '跑不起来'], ['留产物', '它改了副本里的文件 产物.txt']]) {
    const { run, text, jobs, files } = f.play([score(4, 0)], ['--check', `总能过,${name}`]);
    assert.deepEqual([run.status, run.reason], ['blocked', `第 1 轮的验收命令「${name}」不算数：${why}，副本里留的是第 1 轮的改动`]);
    assert.deepEqual([jobs.length, files(), f.C.checkTree(run.worktree)], [1, ['.git', 'a.txt', 'score.txt'], run.steps[0].tree], name);
    assert.ok(text.includes(`\n  第 1 轮：过了 2 条里的 1 条，「${name}」不算数\n`), text);
    assert.doesNotMatch(text, /交的是这一轮|zk adopt/, name);
  }
});

// 「第三条」在第 1 轮是好好跑完、没过，第 2 轮写到一半时把它换成不算数的样子。passed 是第 2 轮过了几条命令；
// adopt 是采纳用第几张单：自动验收关掉了没法重跑，用第 1 轮自己的
for (const [name, change, broken, why, passed, adopt] of [
  ['超时', (f) => f.allow('第三条', 'setInterval(() => {}, 1000)', '--timeout', '0.01'), '第三条', '超时', 2, 1],
  ['自己改了副本里的文件', (f) => f.allow('第三条', "require('fs').writeFileSync('产物.txt', '')"), '第三条', '它改了副本里的文件 产物.txt', 2, 1],
  ['被取消登记', (f) => assert.equal(f.zkCheck(['--disallow', '第三条']).status, 0), '第三条', '没登记', 2, 1],
  ['自动验收被关掉', (f) => f.auto('off'), '测试', '这个项目没打开自动验收', 0, 0],
]) test(`第 2 轮有命令不算数，过的命令再多也不算最好的：停下叫人，换回第 1 轮：${name}`, async (t) => {
  const f = await setupLoop(t);
  f.allow('第三条', 'process.exitCode = 1');
  f.plan(score(4, 2), `${HOLD} ${score(4, 0)}`);
  const id = f.open('循环');
  assert.ok(await until(() => f.calls().length === 2), '没开始第 2 轮');
  change(f);
  release(f);
  const { run, text, jobs, files, read } = f.finish(id);
  assert.deepEqual([run.status, run.reason], ['blocked', `第 2 轮的验收命令「${broken}」不算数：${why}，留下的是最好的第 1 轮，过了 3 条里的 1 条`]);
  assert.deepEqual([files(), read('score.txt'), f.ready(jobs[adopt])], [['.git', 'a.txt', 'score.txt'], '4 2', true]);
  assert.ok(text.includes(`\n  第 1 轮：过了 3 条里的 1 条，交的是这一轮\n  第 2 轮：过了 3 条里的 ${passed} 条，「${broken}」不算数\n`), text);
  assert.match(text, new RegExp(`zk adopt ${jobs[adopt].id} `));
});

test('副本换不回去：停下叫人，原因一开头就写先别采纳；为什么停、为什么没换成各截短，验收单上都看得到', async (t) => {
  const f = await setupLoop(t);
  const long = `test/${'a'.repeat(60)}.test.mjs`;
  fs.mkdirSync(path.join(f.project, 'test'));
  fs.writeFileSync(path.join(f.project, long), '原来的');
  f.git(f.project, 'add', '-A');
  f.git(f.project, 'commit', '-qm', '有测试');
  // 推进器叫 git 换内容的那一次总是失败，git 说了一大段
  const hook = path.join(f.root, 'stuck.mjs');
  fs.writeFileSync(hook, `
    import cp from 'node:child_process';
    const { spawnSync } = cp;
    if (process.argv[2] === '_formation') cp.spawnSync = (cmd, args, options) => (args?.includes?.('--reset')
      ? { status: 1, stdout: '', stderr: '${'文件被占着'.repeat(40)}' } : spawnSync(cmd, args, options));`);
  f.plan(score(4, 2), score(4, 0) + save(long, '改成这样就过'));
  const { id, run, text } = f.finish(f.open('循环', [], undefined, { NODE_OPTIONS: `--import=${pathToFileURL(hook).href}` }));
  const why = `第 2 轮动了原有的测试：改了 ${long}`;
  assert.deepEqual([run.status, run.reason], ['blocked', `先别采纳：${why.slice(0, 70)}…。副本没能换回第 1 轮的内容（${'文件被占着'.repeat(10)}）`]);
  assert.ok(text.includes(`\n为什么停在这里：${run.reason}\n`), text);
  assert.doesNotMatch(text, /zk adopt/);
  assert.deepEqual(f.inbox(), ['run:' + id]);
});

test('用户停掉：副本换回最好的那一轮，不再跑验收，不进待处理；采纳用那一轮自己的单', async (t) => {
  const f = await setupLoop(t);
  f.plan(score(4, 2), `${save('half.txt', '写到一半')} ${HOLD}`);
  const id = f.open('循环');
  assert.ok(await until(() => fs.existsSync(path.join(f.R.getRun(id)?.worktree || f.root, 'half.txt'))), '没写到一半');
  f.zk(['run', 'stop', id]);
  const { run, text, jobs, files } = f.finish(id);
  assert.deepEqual([run.status, run.reason], ['stopped', `你停掉了这一局，${KEPT}`]);
  assert.deepEqual([files(), jobs.map((j) => [j.status, j.checks.length])], [['.git', 'a.txt', 'score.txt'], [['done', 2], ['stopped', 0]]]);
  assert.deepEqual([f.calls().length, f.inbox(), f.task().status], [2, [], 'todo']);
  assert.match(text, new RegExp(`\n {2}第 2 轮没做成\n[^]*zk adopt ${jobs[0].id} `));
  f.zk(['adopt', jobs[0].id, '先用着']);
  assert.equal(fs.readFileSync(path.join(f.project, 'score.txt'), 'utf8'), '4 2');
});

test('花到上限：不再派下一轮，留最好的那一轮', async (t) => {
  const f = await setupLoop(t);
  const { run, text, jobs } = f.play([score(4, 2)], ['--max-tokens', '50']); // 写一次就是 70
  assert.deepEqual([run.status, run.reason], ['stopped', `到花费上限，${KEPT}`]);
  assert.deepEqual([run.steps.map((s) => s.state), jobs.length, f.calls().length], [['done', 'planned'], 1, 1]);
  assert.match(text, /\n {2}第 2 轮没开始\n/);
  assert.deepEqual([f.inbox(), f.task().status], [[], 'todo']);
});
