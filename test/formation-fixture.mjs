// zk run 的测试共用：建好项目、假 Codex 和假 Claude，拆成几个测试文件是为了能同时跑
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { runnerOptions } from '../lib/platform.mjs';
import { fixture, until, writeCommand } from './fixture.mjs';

export const REPLY = '## 改了什么\n- b.txt：写好了\n## 测试结果\n没跑\n## 没做完 / 拿不准的地方\n无';
export const WRITE = "fs.writeFileSync(resume ? 'fixed.txt' : 'b.txt', '写好了'); done();";
export const DEAD = 2147483647;
// 假命令停在这里，等 release() 放行才往下走
export const HOLD = "while (!fs.existsSync(require('node:path').join(__dirname, 'go'))) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20);";
export const release = (f) => fs.writeFileSync(path.join(f.home, 'go'), '');

// 写的人是假 Codex（新用量每次 70），审的人是假 Claude。每次被叫到都在 calls 里记一笔。
// 等单、等局的间隔调小，免得时间都花在等下一次查看上
export async function setup(t, { codex = WRITE, claude = '', mustFix = 0, config: { formations, ...config } = {} } = {}) {
  const f = await fixture(t);
  const { C, home, root, project, env } = f;
  const git = (cwd, ...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { cwd, encoding: 'utf8' }).trim();
  const initRepo = (dir) => {
    fs.mkdirSync(dir, { recursive: true });
    git(dir, 'init', '-q', '-b', 'main');
    fs.writeFileSync(path.join(dir, 'a.txt'), '起点');
    git(dir, 'add', '-A');
    git(dir, 'commit', '-qm', '起点');
  };
  initRepo(project);
  const log = path.join(root, 'calls.log');
  const head = (who) => [
    "const fs = require('node:fs');",
    'const args = process.argv.slice(2);',
    'const say = (row) => console.log(JSON.stringify(row));',
    "const resume = args.includes('resume');",
    `fs.appendFileSync(${JSON.stringify(log)}, ${who} + '\\n');`,
  ];
  const findings = Array.from({ length: mustFix }, (_, i) => ({ file: 'b.txt', line: 1, problem: `问题 ${i + 1}`, why: '会出错', fix: '改掉' }));
  const review = '```json\n' + JSON.stringify({ summary: '看过了', must_fix: findings, suggestions: [] }) + '\n```';
  const codexCmd = writeCommand(path.join(home, 'fake-codex.mjs'), [
    ...head("(resume ? 'resume' : 'write')"),
    "say({ type: 'thread.started', thread_id: 'writer-session' });",
    "const usage = () => say({ type: 'turn.completed', usage: { input_tokens: 100, cached_input_tokens: 40, output_tokens: 10 } });",
    `const done = (text = ${JSON.stringify(REPLY)}) => { usage(); fs.writeFileSync(args[args.indexOf('-o') + 1], text); };`,
    codex,
  ].join('\n'));
  const claudeCmd = writeCommand(path.join(home, 'fake-claude.mjs'), [
    ...head("(args.includes('acceptEdits') ? 'claude-write' : 'review')"),
    "say({ type: 'system', subtype: 'init', session_id: 'claude-session' });",
    claude,
    "if (args.includes('acceptEdits')) fs.writeFileSync('rest.txt', '接着写完');",
    `const result = args.includes('acceptEdits') ? ${JSON.stringify(REPLY)} : ${JSON.stringify(review)};`,
    "say({ type: 'result', result, is_error: false, usage: { input_tokens: 5, output_tokens: 5 } });",
  ].join('\n'));
  f.config({ formations: { enabled: true, pollMs: 50, ...formations }, codex: { command: codexCmd }, claude: { command: claudeCmd }, ...config });
  C.addTask('甲', { title: '做个小功能', who: 'backend' });

  const mod = (name) => import(pathToFileURL(path.join(home, 'lib', name + '.mjs')));
  const R = await mod('runs');
  const zkCheck = (args, more = {}) => spawnSync(process.execPath, [path.join(home, 'lib/zk-check.mjs'), ...args],
    { cwd: project, encoding: 'utf8', ...more, env: { ...env, ...more.env } });
  const allow = (name, code, ...opts) => {
    const r = zkCheck(['--allow', name, ...opts, '--', process.execPath, '-e', code]);
    assert.equal(r.status, 0, r.stderr);
  };
  const auto = (on = 'on') => assert.equal(zkCheck(['--auto', on]).status, 0);
  const open = (formation, args = [], task = '做个小功能') =>
    f.zk(['run', formation, project, '-', '--task', 't1', ...args], task, { ZK_SESSION: 'pm-1' }).match(/局号：(\S+)/)[1];
  const fails = (args, input, extraEnv) => {
    try {
      f.zk(args, input, extraEnv);
    } catch (e) {
      return e.stderr;
    }
    return assert.fail('应当报错：' + args.join(' '));
  };
  // 直接写一份「预定了单号、还没派」的局，推进器已经不在了
  const planned = (more = {}) => R.createRun({ formation: '单挑', project: '甲', taskId: 't1', session: 'pm-1', repo: project, dir: project,
    task: '做个小功能', seats: { writer: { role: 'backend' }, reviewer: { role: 'reviewer' } }, files: [], checks: [], maxTokens: 3000000,
    pid: DEAD, steps: [{ step: 1, seat: 'writer', jobId: C.newId('cx'), state: 'planned' }], ...more });
  return { ...f, git, initRepo, mod, R, zkCheck, allow, auto, open, fails, planned,
    calls: () => C.readText(log).split('\n').filter(Boolean),
    task: () => C.loadTasks('甲').tasks.find((x) => x.id === 't1'),
    inbox: () => C.listInbox().map((i) => i.key),
    beatFile: (id) => path.join(C.STATE, 'runs', id + '.beat'),
    // 后台每分钟那次检查。单独起一个进程，环境变量用测试的
    tick() {
      const file = path.join(home, 'tick.mjs');
      fs.writeFileSync(file, "import { resumeRuns } from './lib/formation-run.mjs';\nawait resumeRuns();\n");
      execFileSync(process.execPath, [file], { cwd: project, env });
    },
    async killRunner(id) {
      const { pid } = R.getRun(id);
      assert.ok(pid && C.isAlive(pid), '推进器应当还在走');
      process.kill(pid, 'SIGKILL');
      assert.ok(await until(() => !C.isAlive(pid)), '推进器没停掉');
      R.updateRun(id, { launchedAt: 0 }); // 刚拉起过的要隔一秒才再拉，测试不等
    },
    // 一个一直开着、什么都不干的 node 进程，stop() 停掉并等它退出
    idle(...args) {
      const child = spawn(process.execPath, args, runnerOptions({ stdio: 'ignore' }));
      const stop = async () => {
        child.kill('SIGKILL');
        assert.ok(await until(() => child.exitCode !== null || child.signalCode !== null), '进程没停掉');
      };
      t.after(stop);
      return { pid: child.pid, stop };
    } };
}
