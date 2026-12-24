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

// 写的人是假 Codex（新用量每次 70），审的人是假 Claude。每次被叫到都在 calls 里记一笔。thread 是假 Codex 的对话号。
// look：只看不改的假 Claude 照派活单（prompt）说什么，一段函数体，返回要说的话；没返回的照样交审查意见。
// 等单、等局的间隔调小，免得时间都花在等下一次查看上
export async function setup(t, { codex = WRITE, claude = '', look = '', mustFix = 0, thread = "'writer-session'", config: { formations, ...config } = {} } = {}) {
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
    `say({ type: 'thread.started', thread_id: ${thread} });`,
    "const usage = () => say({ type: 'turn.completed', usage: { input_tokens: 100, cached_input_tokens: 40, output_tokens: 10 } });",
    `const done = (text = ${JSON.stringify(REPLY)}) => { usage(); fs.writeFileSync(args[args.indexOf('-o') + 1], text); };`,
    codex,
  ].join('\n'));
  const claudeCmd = writeCommand(path.join(home, 'fake-claude.mjs'), [
    ...head("(args.includes('acceptEdits') ? 'claude-write' : 'review')"),
    "say({ type: 'system', subtype: 'init', session_id: 'claude-session' });",
    claude,
    "if (args.includes('acceptEdits')) fs.writeFileSync('rest.txt', '接着写完');",
    `const look = (prompt) => { ${look} };`,
    `const result = args.includes('acceptEdits') ? ${JSON.stringify(REPLY)} : look(args.join('\\n')) || ${JSON.stringify(review)};`,
    "say({ type: 'result', result, is_error: false, usage: { input_tokens: 5, output_tokens: 5 } });",
  ].join('\n'), { promptInArgs: !!look });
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
  const open = (formation, args = [], task = '做个小功能', more = {}) =>
    f.zk(['run', formation, project, '-', '--task', 't1', ...args], task, { ZK_SESSION: 'pm-1', ...more }).match(/局号：(\S+)/)[1];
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

// ---------- 比一比 ----------
// 裁判照要的格式说的话：两份各有几处会出错的地方，结论是哪一份
export const judgeText = (one, two, end = '差不多') => [
  `## 第 1 份\n会出错的地方：${one} 处`, ...Array(one).fill('- b.txt：是空的时候，会直接退出'), '一句话：功能做到了',
  `\n## 第 2 份\n会出错的地方：${two} 处`, ...Array(two).fill('- b.txt：是空的时候，会直接退出'), '一句话：和第 1 份做到的一样',
  `\n结论：${end}\n为什么：说不出谁更好`,
].join('\n');
// 给 setup 的 look：假 Claude 当裁判时照念 judge.txt，把拿到的话存进 judge-prompt.txt；做别的时交 other，不写就是审查意见
export const JUDGE = (other = "''") => `const at = (name) => require('node:path').join(__dirname, name);
if (!prompt.includes('哪一份更好')) return ${other};
fs.writeFileSync(at('judge-prompt.txt'), prompt);
return fs.readFileSync(at('judge.txt'), 'utf8');`;

// ---------- 循环 ----------
// 假命令每次被叫到，做 plan.json 里的下一件事
const PLAN = [
  "const planFile = require('node:path').join(__dirname, 'plan.json');",
  "const [code, ...later] = JSON.parse(fs.readFileSync(planFile, 'utf8'));",
  'fs.writeFileSync(planFile, JSON.stringify(later));',
  'eval(code);',
].join('\n');
// 副本里的 score.txt 写着一共几条测试、几条没过、跳过几条，验收命令「测试」照着打出 node --test 的样子。
// 一共几条写成 NO_COUNT，打出来的就认不出测试数
const TESTS = `const [total, bad, skipped = 0] = require('fs').readFileSync('score.txt', 'utf8').split(' ').map(Number);
for (let i = 1; i <= bad; i++) console.log('not ok ' + i + ' - 第 ' + i + ' 条');
console.log(['tests ' + total, 'suites 0', 'pass ' + (total - bad - skipped), 'fail ' + bad, 'cancelled 0', 'skipped ' + skipped, 'todo 0'].map((s) => '# ' + s).join('\\n'));
process.exitCode = bad ? 1 : 0;`;
export const NO_COUNT = '数不出';
// 假命令做的事：写一个文件；写这一轮的成绩
export const save = (name, text) => `fs.writeFileSync('${name}', '${text}');`;
export const score = (total, bad, skipped) => save('score.txt', `${total} ${bad}${skipped ? ` ${skipped}` : ''}`);

// 登记了两条验收命令：「测试」看 score.txt，「总能过」一直过。假 Codex 每次都是新的对话号，和真的一样
export async function setupLoop(t, options = {}) {
  const f = await setup(t, { codex: `${PLAN}\nif (!process.exitCode) done();`, claude: PLAN, thread: "'writer-' + process.pid", ...options });
  f.allow('测试', TESTS);
  f.allow('总能过', '0');
  f.auto();
  const plan = (...codes) => fs.writeFileSync(path.join(f.home, 'plan.json'), JSON.stringify(codes));
  // 等一局走完。jobs 是每一轮最后那张单，files、read 看副本里现在有什么
  const finish = (id) => {
    const text = f.zk(['wait', id]);
    const run = f.R.getRun(id);
    return { id, text, run, jobs: run.steps.map((s) => s.jobId && f.C.getJob(s.last || s.jobId)).filter(Boolean),
      files: () => fs.readdirSync(run.worktree).sort(), read: (name) => f.C.readText(path.join(run.worktree, name), null) };
  };
  return { ...f, plan, finish,
    // 走完一局，codes 是每一轮做什么
    play(codes, args) {
      plan(...codes);
      return finish(f.open('循环', args));
    },
    // 最后这张单能不能直接采纳：副本里现在的内容，在它上面有没有过了的验收记录
    ready: (job) => f.H.checked(job.checks, f.C.checkTree(job.worktree)) };
}
