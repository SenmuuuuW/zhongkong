// 写代码的 Claude Code 自己跑测试的按钮（lib/check-button.mjs）：只跑登记过的那几条，每按一次都重新查，最多 10 次，不算我们的验收；
// 怎么接到派出去的命令上（lib/zk.mjs 的 seatCommand），一局、一场里怎么记。保护本身在 shield.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import { spawn } from 'node:child_process';
import { shieldKind } from '../lib/shield.mjs';
import { NO_SHIELD, until } from './fixture.mjs';
import { JUDGE, judgeText, setup } from './formation-fixture.mjs';

// Mac 上按钮一定关在保护里跑，套不了第二层的地方就跑不了；别的系统照跑
const skip = shieldKind() === 'mac' && NO_SHIELD;
const JOB = 'cc-1224-100000-abcd';
const NEEDS_B = "if (!require('fs').existsSync('b.txt')) { console.log('b.txt 还没写'); process.exit(1); } console.log('都对');";
const LEAVES = "require('fs').writeFileSync('产物.txt', '');";

const self = (f, on = 'on') => {
  const r = f.zkCheck(['--self', on, ...(on === 'on' && shieldKind() === 'none' ? ['--unprotected'] : [])]);
  assert.equal(r.status, 0, r.stderr);
};

// 一局正在写的单，按钮能跑「测试」。code 是这条命令做什么
async function writing(t, code = NEEDS_B, ...opts) {
  const f = await setup(t);
  f.allow('测试', code, ...opts);
  self(f);
  const worktree = path.join(f.project, '.zk-worktrees', JOB);
  f.git(f.project, 'worktree', 'add', '-q', '-b', 'zk/' + JOB, worktree);
  const run = f.planned({ checks: ['测试'], button: ['测试'], worktree, steps: [{ step: 1, seat: 'writer', jobId: JOB, state: 'running' }] });
  f.C.saveJob({ id: JOB, kind: 'claude', mode: 'write', status: 'running', started: f.C.now(), model: '型号', task: '做个小功能', warnings: [],
    repo: f.project, cwd: f.project, worktree, run: run.id, step: 1, seat: 'writer' });
  return { ...f, run, worktree, job: () => f.C.getJob(JOB), button: () => connect(t, f) };
}

// 和 Claude Code 一样把它拉起来说话。call 返回 { text, error }
function connect(t, f) {
  const child = spawn(process.execPath, [path.join(f.home, 'lib/check-button.mjs'), JOB], { env: { ...f.env, ZK_JOB: JOB }, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
  t.after(() => child.kill('SIGKILL'));
  const said = [];
  const waiting = new Map();
  let errors = '';
  let n = 0;
  child.stderr.on('data', (d) => { errors += d; });
  child.stdin.on('error', () => {});
  readline.createInterface({ input: child.stdout }).on('line', (line) => {
    const message = JSON.parse(line); // 标准输出上只能有协议的消息，别的打出来这里就会报错
    said.push(message);
    waiting.get(message.id)?.(message);
  });
  const closed = new Promise((resolve) => child.once('close', resolve));
  closed.then(() => { for (const answer of waiting.values()) answer({ gone: errors || '退出了' }); });
  const write = (line) => child.stdin.write(line + '\n');
  const ask = (method, params) => new Promise((resolve) => {
    const id = ++n;
    waiting.set(id, resolve);
    write(JSON.stringify({ jsonrpc: '2.0', id, method, params }));
  });
  return { child, closed, said, write, ask,
    async call(input, name = 'run_check') {
      const { result, gone } = await ask('tools/call', { name, arguments: input });
      assert.ok(result, gone);
      return { text: result.content[0].text, error: result.isError === true };
    } };
}

test('按 MCP 说话：报到、列工具，只有 run_check 一个，只收登记过的名字；通知和看不懂的不回', { skip }, async (t) => {
  const f = await writing(t);
  const b = f.button();
  const hello = await b.ask('initialize', { protocolVersion: '2025-06-18', capabilities: {} });
  assert.deepEqual([hello.jsonrpc, hello.result.protocolVersion, hello.result.capabilities], ['2.0', '2025-06-18', { tools: {} }]);
  b.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }));
  b.write('不是 JSON');
  const { result: { tools } } = await b.ask('tools/list');
  assert.deepEqual(tools.map((x) => x.name), ['run_check']);
  assert.match(tools[0].description, /只有这几条：测试。一张单最多跑 10 次/);
  const { type, properties, required, additionalProperties } = tools[0].inputSchema;
  assert.deepEqual([type, Object.keys(properties), properties.name.enum, required, additionalProperties], ['object', ['name'], ['测试'], ['name'], false]);
  assert.equal((await b.ask('resources/list')).error.code, -32601);
  assert.equal(b.said.length, 3);
});

test('没过、改到过：在副本里跑，说清退出码、还能跑几次、输出；次数记在 tries，验收记录里什么都没多', { skip }, async (t) => {
  const f = await writing(t);
  const b = f.button();
  const first = await b.call({ name: '测试' });
  assert.equal(first.error, false, first.text);
  assert.match(first.text, /^「测试」没过（退出码 1）。还能跑 9 次。\n输出的最后一段：\nb\.txt 还没写$/);
  fs.writeFileSync(path.join(f.worktree, 'b.txt'), '写好了');
  assert.match((await b.call({ name: '测试' })).text, /^「测试」过了。还能跑 8 次。\n输出的最后一段：\n都对$/);
  const { tries, checks } = f.job();
  assert.deepEqual([tries.map((r) => Object.keys(r).sort()), tries.map((r) => [r.name, r.code]), checks],
    [Array(2).fill(['at', 'code', 'ms', 'name']), [['测试', 1], ['测试', 0]], undefined]);
  assert.ok(tries.every((r) => Number.isInteger(r.ms)));
  assert.equal(f.R.selfTries(f.run), 2);
});

test('不该跑的都不跑、不算次数：没登记的名字、多传参数、用户关掉了、单子停了、不是写代码的；登记成不加保护的 Mac 上也不跑', { skip }, async (t) => {
  const f = await writing(t, LEAVES);
  f.allow('别的', LEAVES); // 登记过，可是这一局没点它
  const b = f.button();
  const { C, R } = f;
  const table = path.join(C.STATE, 'run-checks.json');
  const no = async (why, input = { name: '测试' }, tool) => {
    const r = await b.call(input, tool);
    assert.equal(r.error, true, r.text);
    assert.match(r.text, /^跑不了：/);
    assert.match(r.text, why);
    assert.deepEqual([fs.existsSync(path.join(f.worktree, '产物.txt')), f.job().tries, f.job().checks], [false, undefined, undefined], r.text);
  };
  // 改一下，试完改回去
  const during = async (file, change, why) => {
    const before = fs.readFileSync(file, 'utf8');
    change();
    await no(why);
    fs.writeFileSync(file, before);
  };
  for (const name of ['别的', '没有的', '', '__proto__', 'constructor', ['测试'], { name: '测试' }, undefined, `${process.execPath} -e 0`]) await no(/没有登记过这一条，能跑的只有：测试/, { name });
  for (const more of [{ argv: [process.execPath, '-e', LEAVES] }, { command: 'node' }, { timeoutMin: 60 }]) await no(/只收 name 这一个参数/, { name: '测试', ...more });
  await no(/只有 run_check 这一个工具/, { name: '测试' }, 'Bash');

  await during(table, () => self(f, 'off'), /用户关掉了「写代码的自己跑测试」/);
  await during(table, () => f.auto('off'), /自动验收关掉了/);
  await during(table, () => f.zkCheck(['--disallow', '测试']), /登记表里已经没有这一条了/);
  if (shieldKind() === 'mac') await during(table, () => f.allow('测试', LEAVES, '--unprotected'), /登记成不加保护的/);
  // 没有保护的电脑上，表里没记着用户明说过愿意，就当没打开
  else await during(table, () => C.writeJSON(table, { v: 1, projects: C.readJSON(table).projects.map(({ bare, ...row }) => row) }), /用户关掉了「写代码的自己跑测试」/);
  const file = C.jobFile(JOB);
  for (const patch of [{ status: 'done' }, { status: 'stopped' }, { stopRequested: true }, { outcome: 'adopted' }]) await during(file, () => C.updateJob(JOB, patch), /已经不在跑了/);
  for (const patch of [{ kind: 'codex' }, { mode: 'review' }, { run: null }]) await during(file, () => C.updateJob(JOB, patch), /不能自己跑测试/);
  await during(R.runFile(f.run.id), () => R.updateRun(f.run.id, { button: undefined }), /不能自己跑测试/);

  // 都改回去以后照样能按：前面不是因为别的原因没跑
  assert.equal((await b.call({ name: '测试' })).error, false);
});

test('第 11 次不跑，重新拉起来也不从头算', { skip }, async (t) => {
  const f = await writing(t, "require('fs').appendFileSync('次数.txt', 'x')");
  f.C.updateJob(JOB, { tries: Array.from({ length: 9 }, () => ({ name: '测试', code: 1, ms: 1, at: f.C.now() })) });
  assert.match((await f.button().call({ name: '测试' })).text, /还能跑 0 次/);
  for (const b of [f.button(), f.button()]) {
    const r = await b.call({ name: '测试' });
    assert.deepEqual([r.error, r.text], [true, '跑不了：这一单的 10 次用完了']);
  }
  assert.deepEqual([fs.readFileSync(path.join(f.worktree, '次数.txt'), 'utf8'), f.job().tries.length], ['x', 10]);
});

test('同时按几下就排队，一次只跑一个；测试改了副本里的文件列出来；超时按登记的算', { skip }, async (t) => {
  const f = await writing(t, `const fs = require('fs');
if (fs.existsSync('在跑')) { console.log('撞上了'); process.exit(1); }
fs.writeFileSync('在跑', ''); setTimeout(() => fs.rmSync('在跑'), 300);`);
  const b = f.button();
  const both = await Promise.all([1, 2].map(() => b.call({ name: '测试' })));
  assert.deepEqual(both.map((r) => r.text.split('\n')[0]), ['「测试」过了。还能跑 9 次。', '「测试」过了。还能跑 8 次。']);

  f.allow('测试', LEAVES);
  assert.match((await b.call({ name: '测试' })).text, /副本里这些文件被测试改了：产物\.txt。/);
  f.allow('测试', 'setInterval(() => {}, 1000)', '--timeout', '0.02');
  assert.match((await b.call({ name: '测试' })).text, /^「测试」没过（超时，最多跑 0\.02 分钟）。还能跑 6 次。/);
  assert.equal(f.job().tries.at(-1).code, 124);
});

test('像是被保护拦的，跟它说一声，别以为是代码错了', { skip: NO_SHIELD }, async (t) => {
  const f = await writing(t, "require('fs').writeFileSync('../../外面.txt', 'x')");
  const { text } = await f.button().call({ name: '测试' });
  assert.match(text, /^「测试」没过（退出码 1）。还能跑 9 次。\n没过，可能是被保护拦的：跑测试时不能上网、不能连本机原来就开着的服务、不能改副本外面的东西。真是这样就不是你的代码错了/);
  assert.equal(fs.existsSync(path.join(f.project, '外面.txt')), false);
});

test('测试在副本里留下一个 Git 仓库：把它的 .git 清掉、跟它说一声，后面照样能按', { skip: NO_SHIELD }, async (t) => {
  // 副本里不许写 .git，所以是在临时文件夹里建好再搬进来的
  const f = await writing(t, `const fs = require('fs'); const from = process.env.TMPDIR + '/r';
require('child_process').execFileSync('git', ['init', '-q', from]); fs.writeFileSync(from + '/x.txt', 'x');
fs.rmSync('小仓库', { recursive: true, force: true }); fs.renameSync(from, '小仓库');`);
  const b = f.button();
  assert.match((await b.call({ name: '测试' })).text, /^「测试」过了。还能跑 9 次。\n跑的时候，副本里这些文件被测试改了：小仓库\/\.git、小仓库\/x\.txt。/);
  assert.deepEqual(fs.readdirSync(path.join(f.worktree, '小仓库')), ['x.txt']);
  assert.match((await b.call({ name: '测试' })).text, /^「测试」过了。还能跑 8 次。\n跑的时候，副本里这些文件被测试改了：小仓库\/\.git。/);
});

test('那头断开、叫停：正在跑的测试连同它起的进程都停掉，临时文件夹删掉，自己退出', { skip }, async (t) => {
  // 起一个自己的子进程，两个进程号都写下来
  const f = await writing(t, `const fs = require('fs');
const child = require('child_process').spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' });
fs.writeFileSync('进程.json', JSON.stringify({ pids: [process.pid, child.pid], tmp: process.env.TMPDIR }));
setInterval(() => {}, 1000);`);
  const stops = [(b) => b.child.stdin.end(), ...(process.platform === 'win32' ? [] : [(b) => b.child.kill('SIGTERM')])];
  for (const stop of stops) {
    const file = path.join(f.worktree, '进程.json');
    fs.rmSync(file, { force: true });
    const b = f.button();
    b.ask('tools/call', { name: 'run_check', arguments: { name: '测试' } });
    assert.ok(await until(() => f.C.readJSON(file)), '没跑起来');
    const { pids, tmp } = f.C.readJSON(file);
    stop(b);
    await b.closed;
    assert.ok(await until(() => pids.every((pid) => !f.C.isAlive(pid))), '还有进程在跑');
    if (shieldKind() === 'mac') assert.equal(fs.existsSync(tmp), false, '临时文件夹没删');
    assert.equal('pid' in f.job().tries.at(-1), false);
  }
});

// ---------- 接到派出去的命令上 ----------
const NO_COMMANDS = /不能跑命令|没法跑命令|跑不了命令|不跑命令/;

test('派出去的命令：有按钮的多带一个只有它的 MCP 设置、放行一个工具、改口；命令行照样拦着。没有按钮的一个字都不变', async (t) => {
  const f = await writing(t);
  const { C } = f;
  const { buildCommand } = await f.mod('zk');
  const { getPack, packNote } = await f.mod('packs');
  const cfg = C.loadConfig();
  const built = (more) => {
    const { args } = buildCommand({ ...f.job(), effort: 'high', ...more }, cfg, 'darwin');
    return { rest: args.slice(2), prompt: args[1] };
  };
  // 没打开的：这一局里没有按钮，和没有局、平时用 zk role 派的一样
  const plain = f.planned({ checks: ['测试'] });
  const dir = path.join(C.STATE, 'packs', 'superpowers');
  fs.mkdirSync(dir, { recursive: true });
  C.writeJSON(path.join(dir, 'pack.json'), { name: 'superpowers', version: '4.1.0', skills: [{ name: 'using-superpowers', description: '先看' }], agents: [] });
  const pack = { pack: { name: 'superpowers', version: '4.1.0' } };
  const rules = fs.readFileSync(path.join(C.RULES, 'CLAUDE-WRITE.md'), 'utf8');
  const roles = path.join(C.RULES, 'roles');
  const roleDoc = new Set(fs.readdirSync(roles).flatMap((name) => fs.readFileSync(path.join(roles, name), 'utf8').split(/\r?\n/)));
  const file = path.join(C.JOBS, JOB + '.button', 'mcp.json');

  for (const more of [{}, { sealed: true }, { clones: 3 }, { clones: 3, scout: true }, pack, { resumeSession: '对话-1' }, { ...pack, resumeSession: '对话-1' }]) {
    const name = JSON.stringify(more);
    const off = built({ ...more, run: plain.id });
    assert.deepEqual(off, built({ ...more, run: undefined }), name);
    assert.doesNotMatch(off.rest.join(' ') + off.prompt, /mcp__|--mcp-config|run_check/, name);
    if (!more.resumeSession) assert.ok(off.prompt.startsWith(rules), name);
    assert.equal(fs.existsSync(file), false, name);

    const on = built(more);
    // 职位说明是几家共用的，「能跑命令的……不能跑命令的……」两种都写着，不算在里面；别的地方都不能再说跑不了
    assert.doesNotMatch(on.prompt.split(/\r?\n/).filter((line) => !roleDoc.has(line)).join('\n'), NO_COMMANDS, name);
    assert.match(on.prompt, /没有命令行，只能用 run_check 跑登记过的这几条：测试，(?:这次)?最多 10 次/, name);
    // 除了多出来的两处，参数一个不差、先后不变
    const at = on.rest.indexOf('--mcp-config');
    assert.deepEqual([on.rest[at - 1], on.rest[at + 1], on.rest[at + 2].startsWith('--')], ['--strict-mcp-config', file, true], name);
    const tool = on.rest.indexOf('mcp__zk__run_check');
    assert.ok(tool > on.rest.indexOf('--allowedTools') && tool < on.rest.indexOf('--disallowedTools'), name);
    const less = on.rest.filter((a, i) => ![at, at + 1, tool].includes(i));
    // 封住的单原来没有放行名单，多了一个工具才有
    if (!off.rest.includes('--allowedTools')) less.splice(less.indexOf('--allowedTools'), 1);
    assert.deepEqual(less, off.rest, name);
    for (const banned of ['Bash', 'PowerShell']) assert.ok(on.rest.indexOf(banned) > on.rest.indexOf('--disallowedTools'), name);
    fs.rmSync(path.dirname(file), { recursive: true });
  }

  // 设置放在单独的文件夹里，不会被当成一张单
  built({});
  const { mcpServers } = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.deepEqual([Object.keys(mcpServers), mcpServers.zk.command, mcpServers.zk.args], [['zk'], process.execPath, [path.join(C.ZK_HOME, 'lib', 'check-button.mjs'), JOB]]);
  assert.deepEqual(C.readJobs().map((j) => j.id), [JOB]);

  // 换成别家写的、只读的，都没有
  for (const more of [{ kind: 'codex' }, { kind: 'gemini' }, { mode: 'read' }]) {
    const { args } = buildCommand({ ...f.job(), effort: 'high', ...more }, cfg, 'darwin');
    assert.doesNotMatch(args.join(' '), /run_check|--mcp-config/, JSON.stringify(more));
  }
  // 挂着外面 harness 的：叫它先写测试、跑测试的，不再说跳过
  assert.match(packNote(getPack('superpowers'), 3), /它叫你跑命令、开新副本/);
  assert.match(built(pack).prompt, /它叫你先写测试、跑测试的，照着做。[^]*它叫你跑别的命令、开新副本/);
});

// ---------- 一局、一场 ----------
// 假 Claude 写之前自己按一下：照拿到的 --mcp-config 把服务拉起来
const PRESS = `const at = args.indexOf('--mcp-config');
if (at > 0) {
  const { command, args: rest } = JSON.parse(fs.readFileSync(args[at + 1], 'utf8')).mcpServers.zk;
  const button = require('node:child_process').spawn(command, rest, { stdio: ['pipe', 'pipe', 'inherit'], windowsHide: true });
  button.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'run_check', arguments: { name: '测试' } } }) + '\\n');
  await new Promise((resolve) => button.stdout.once('data', resolve));
  button.stdin.end();
}`;
const NEEDS_REST = "if (!require('fs').existsSync('rest.txt')) process.exit(1)";

test('走一局：打开了才有按钮，开局时定下来；自己跑的写进验收单，不算验收；Codex 写的没有', { skip }, async (t) => {
  const f = await setup(t, { claude: PRESS });
  f.allow('测试', NEEDS_REST);
  f.allow('没点的', '0');
  f.auto();
  const play = (...args) => {
    const id = f.open('单挑', ['--check', '测试', ...args]);
    const text = f.zk(['wait', id]);
    const run = f.R.getRun(id);
    return { text, button: run.button, job: f.C.getJob(run.steps[0].jobId), status: run.status };
  };
  const off = play('--engine', 'claude');
  assert.deepEqual([off.status, off.button, off.job.tries], ['done', undefined, undefined]);
  assert.doesNotMatch(off.text, /自己跑了/);

  self(f);
  const on = play('--engine', 'claude');
  assert.deepEqual([on.status, on.button, on.job.tries?.map((r) => r.code), on.job.checks.map((c) => c.code)], ['done', ['测试'], [1], [0]]);
  assert.match(on.text, /\n {2}过 {2}测试（\d+ 秒）\n写的时候自己跑了 1 次测试\n/);

  const codex = play();
  assert.deepEqual([codex.button, codex.job.kind, codex.job.tries], [['测试'], 'codex', undefined]);
  assert.doesNotMatch(codex.text, /自己跑了/);
});

test('比一场：两边的按钮一样，各自跑了几次写在成绩单上', { skip }, async (t) => {
  const f = await setup(t, { claude: PRESS, look: JUDGE() });
  fs.writeFileSync(path.join(f.home, 'judge.txt'), judgeText(0, 0));
  f.allow('测试', NEEDS_REST);
  self(f);
  const id = f.zk(['match', '单挑', '写审改', f.project, '-', '--task', 't1', '--engine', 'claude'], '做个小功能', { ZK_SESSION: 'pm-1' }).match(/^场号：(\S+)/m)[1];
  const text = f.zk(['wait', id]);
  const match = f.R.getMatch(id);
  assert.deepEqual([match.button, match.sides.map((s) => f.R.getRun(s.runId).button)], [['测试'], [['测试'], ['测试']]], match.reason);
  const { viewMatch } = await f.mod('match');
  assert.deepEqual(viewMatch(match).sides.map((s) => s.tries), [1, 1]);
  assert.equal(text.match(/写的时候自己跑了 1 次测试/g)?.length, 2, text);
});

test('单子收尾时补着停：只停那一次起来的进程，进程号早就换成了别的程序的不碰', { skip: process.platform === 'win32' && 'Windows 上停的是整棵进程树，不走这里' }, async (t) => {
  // 按钮那边来不及收尾就被强停的样子：单子上还留着进程号
  const f = await setup(t, { claude: `const { updateJob } = await import(require('node:url').pathToFileURL(__dirname + '/lib/core.mjs').href);
updateJob(process.env.ZK_JOB, { tries: [JSON.parse(fs.readFileSync(__dirname + '/try.json', 'utf8'))] });` });
  const idle = f.idle('-e', 'setInterval(() => {}, 1000)');
  const play = (at) => {
    f.C.writeJSON(path.join(f.home, 'try.json'), { name: '测试', code: null, ms: null, at: new Date(at).toISOString(), pid: idle.pid });
    const id = f.open('单挑', ['--engine', 'claude']);
    f.zk(['wait', id]);
    const run = f.R.getRun(id);
    assert.deepEqual([run.status, f.C.getJob(run.steps[0].jobId).tries?.[0].pid], ['done', idle.pid]);
  };
  const began = Date.now();
  for (const at of [began - 3600000, began + 3600000]) {
    play(at);
    assert.equal(f.C.isAlive(idle.pid), true, '停错了程序');
  }
  play(began);
  assert.ok(await until(() => !f.C.isAlive(idle.pid)), '该停的没停');
});

test('写着写着被停掉：它自己跑起来的测试不留下', { skip }, async (t) => {
  const f = await setup(t, { claude: PRESS });
  f.allow('测试', "require('fs').writeFileSync('进程号.txt', String(process.pid)); setInterval(() => {}, 1000)");
  self(f);
  const id = f.open('单挑', ['--engine', 'claude', '--check', '测试']);
  const { worktree } = f.C.getJob(f.R.getRun(id).steps[0].jobId);
  const pid = () => Number(f.C.readText(path.join(worktree, '进程号.txt')));
  assert.ok(await until(pid), '没跑起来');
  const running = pid();
  f.zk(['run', 'stop', id]);
  f.zk(['wait', id]);
  assert.equal(f.R.getRun(id).status, 'stopped');
  assert.ok(await until(() => !f.C.isAlive(running)), '测试还在跑');
});
