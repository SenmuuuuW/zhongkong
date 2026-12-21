import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fixture, until, writeCommand } from './fixture.mjs';

// 起一条真的命令，标准输入由测试控制；feed 拿到 stdin，自己决定什么时候写、关不关
function run(f, args, feed, extraEnv = {}) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [path.join(f.home, 'lib/zk.mjs'), ...args], {
      cwd: f.project, env: { ...f.env, ...extraEnv }, stdio: ['pipe', 'pipe', 'pipe'],
    });
    let out = '';
    child.stdout.on('data', (d) => (out += d));
    child.stderr.on('data', (d) => (out += d));
    child.stdin.on('error', () => {});
    child.on('close', (code) => resolve({ code, out }));
    feed(child.stdin);
  });
}

test('任务写成 "-" 却一直没有内容：到点说清楚并退出，不派活', async (t) => {
  const f = await fixture(t);
  const r = await run(f, ['role', '调研员', f.project, '-'], () => {}, { ZK_STDIN_WAIT_MS: '400' });
  assert.equal(r.code, 1);
  assert.match(r.out, /没等到派活单，这次没派/);
  assert.equal(f.C.listJobs().length, 0);
});

test('内容断断续续地来：只要还在来就接着等，一字不差收全', async (t) => {
  const f = await fixture(t);
  // 总共约 900 毫秒，比单次等待的 500 毫秒长
  f.config({ gemini: { command: writeCommand(path.join(f.home, 'say-ok.mjs'), "console.log('ok');") } });
  const r = await run(f, ['gemini', 'ask', f.project, '-'], (stdin) => {
    let n = 0;
    const timer = setInterval(() => {
      stdin.write(`第${++n}段`);
      if (n === 6) {
        clearInterval(timer);
        stdin.end();
      }
    }, 150);
  }, { ZK_STDIN_WAIT_MS: '500' });
  assert.equal(r.code, 0, r.out);
  const id = r.out.match(/工单号：(\S+)/)[1];
  assert.match(f.C.getJob(id).task, /第1段第2段第3段第4段第5段第6段/);
  await until(() => f.C.getJob(id).status !== 'running', 15000);
});

test('外派任务里跑带 "-" 的派活命令：立刻拦下，不等输入', async (t) => {
  const f = await fixture(t);
  const began = Date.now();
  const r = await run(f, ['codex', 'write', f.project, '-'], () => {}, { ZK_JOB: 'cx-1221-000000-aaaa', ZK_STDIN_WAIT_MS: '30000' });
  assert.notEqual(r.code, 0);
  assert.ok(Date.now() - began < 15000);
});
