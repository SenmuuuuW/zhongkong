// 循环阵型断了再拉起：每个空档都真杀一次推进器，接得上，不多派、不漏派、不把同一轮算两次（lib/formation-run.mjs）
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { until } from './fixture.mjs';
import { HOLD, release, save, score, setupLoop } from './formation-fixture.mjs';

// 开一局，推进器走到 when 说的那一处就死掉，返回局号。看的是它要叫 git 的那一刻，死之前先做 mess。
// when、mess 里能用 run、step（最后一步）、job（这一步的单子）、args（git 的参数）、dir（在哪个文件夹里叫的）
async function dieAt(f, when, mess = '') {
  const hook = path.join(f.root, 'die.mjs');
  fs.writeFileSync(hook, `
    import cp from 'node:child_process';
    import fs from 'node:fs';
    import path from 'node:path';
    const read = (file) => { try { return JSON.parse(fs.readFileSync(path.join(${JSON.stringify(f.C.STATE)}, file + '.json'), 'utf8')); } catch { return null; } };
    if (process.argv[2] === '_formation') {
      delete process.env.NODE_OPTIONS; // 它派出去的单、跑的验收命令不带这一段
      const { spawnSync } = cp;
      cp.spawnSync = (cmd, args, options) => {
        const run = read('runs/' + process.argv[3]);
        const step = run?.steps.at(-1);
        const job = read('jobs/' + step?.jobId);
        const dir = options?.cwd;
        if (run && (${when})) {
          ${mess}
          process.kill(process.pid, 'SIGKILL');
        }
        return spawnSync(cmd, args, options);
      };
    }`);
  const id = f.open('循环', [], undefined, { NODE_OPTIONS: `--import=${pathToFileURL(hook).href}` });
  const gone = () => {
    const run = f.R.getRun(id);
    return run && !f.C.isAlive(run.pid);
  };
  assert.ok(await until(gone, 60000), '推进器没停下'); // 有的要先走完三轮才到那一处，慢的 Windows 上 15 秒不够
  assert.equal(f.R.getRun(id).status, 'running', '没走到那一处，整局就走完了');
  f.R.updateRun(id, { launchedAt: 0 }); // 刚拉起过的要隔一秒才再拉，测试不等
  return id;
}

// at 是杀掉那一刻第 2 步记到哪了：状态、这一步有没有验收结果、单子上记了几条验收（还没派就是 null）
for (const [name, when, at] of [
  ['这一轮做完了，还没跑验收', "step.step === 2 && step.state === 'done'", ['done', false, 0]],
  ['跑完验收，还没记', "step.step === 2 && step.state === 'done' && job.checks.length === 2", ['done', false, 2]],
  ['下一轮的单号写了，还没派', "step.step === 2 && step.state === 'planned'", ['planned', false, null]],
]) test(`推进器没了再拉起，还是两张单、两轮：${name}`, async (t) => {
  const f = await setupLoop(t);
  f.plan(score(4, 2), score(4, 0));
  const id = await dieAt(f, when);
  const { steps } = f.R.getRun(id);
  assert.deepEqual([steps.length, steps[1].state, 'checks' in steps[1], f.C.getJob(steps[1].jobId)?.checks.length ?? null], [2, ...at], '杀的不是那一处');
  const { run, jobs } = f.finish(id);
  assert.deepEqual([run.status, run.steps.map((s) => s.state)], ['done', ['done', 'done', 'skipped', 'skipped']]);
  assert.deepEqual(run.steps.slice(0, 2).map((s) => s.jobId), steps.map((s) => s.jobId));
  assert.deepEqual([f.calls().length, f.C.readJobs().length], [2, 2]);
  assert.deepEqual([run.steps[1].checks.map((c) => c.state), f.ready(jobs[1])], [['passed', 'passed'], true]);
});

test('推进器没了再拉起：正在换回最好的那一轮，换到一半；接着换完再派，下一轮看到的是换好的', async (t) => {
  const f = await setupLoop(t);
  const seen = path.join(f.root, 'seen.json');
  f.plan(score(4, 2), score(4, 3) + save('b.txt', '') + save('c.txt', ''),
    `fs.writeFileSync(${JSON.stringify(seen)}, JSON.stringify([fs.readdirSync('.').sort(), fs.readFileSync('score.txt', 'utf8')])); ${score(4, 0)}`);
  const id = await dieAt(f, "args.includes('--reset')", "fs.rmSync(path.join(dir, 'b.txt'));");
  const { steps, worktree } = f.R.getRun(id);
  assert.deepEqual([steps.length, steps[2].state, fs.readdirSync(worktree).sort()], [3, 'planned', ['.git', 'a.txt', 'c.txt', 'score.txt']], '杀的不是那一处');
  const { run } = f.finish(id);
  assert.deepEqual(JSON.parse(fs.readFileSync(seen, 'utf8')), [['.git', 'a.txt', 'score.txt'], '4 2']);
  assert.deepEqual([run.status, run.steps[2].jobId, f.calls().length, f.C.readJobs().length], ['done', steps[2].jobId, 3, 3]);
});

test('推进器没了再拉起：收尾时正在换回最好的那一轮；只有一条待处理，最后那张单照样能采纳', async (t) => {
  const f = await setupLoop(t);
  f.plan(score(4, 2), score(4, 3), score(4, 4));
  const id = await dieAt(f, "args.includes('--reset') && step.checks");
  assert.deepEqual([f.R.getRun(id).steps.length, f.inbox()], [3, []], '杀的不是那一处');
  const { run, jobs, read } = f.finish(id);
  assert.deepEqual([run.status, run.reason], ['blocked', '连着 2 轮没比第 1 轮更好，留下的是最好的第 1 轮，4 条测试过了 2 条']);
  assert.deepEqual([f.calls().length, f.C.readJobs().length, f.inbox()], [3, 3, ['run:' + id]]);
  assert.deepEqual([read('score.txt'), f.ready(jobs[2])], ['4 2', true]);
});

test('推进器没了再拉起：第 2 轮正写到一半；接着等原来那张，不再换副本、不再派', async (t) => {
  const f = await setupLoop(t);
  f.plan(score(4, 2), `${save('half.txt', '写到一半')} ${HOLD} ${score(4, 0)}`);
  const id = f.open('循环');
  assert.ok(await until(() => fs.existsSync(path.join(f.R.getRun(id)?.worktree || f.root, 'half.txt'))), '没写到一半');
  await f.killRunner(id);
  f.tick();
  assert.ok(f.C.isAlive(f.R.getRun(id).pid), '后台检查没拉起来');
  release(f);
  const { run, read } = f.finish(id);
  assert.deepEqual([run.status, read('half.txt'), f.calls().length, f.C.readJobs().length], ['done', '写到一半', 2, 2]);
});
