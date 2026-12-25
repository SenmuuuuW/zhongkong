import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { api, fixture, OPTIONAL_OFF, until, writeCommand } from './fixture.mjs';

const secret = 'fake-dsh-key-A1B2C3-never-log';
const usage = { input: 80, cached: 52, output: 8, thinking: null };
const model = 'deepseek-v4-pro';
const arg = (args, flag) => args[args.indexOf(flag) + 1];

function fakeDsh() {
  const fs = require('node:fs');
  const args = process.argv.slice(2);
  if (args[0] === '--version') return console.log('0.3.0-rc.5');
  const prompt = fs.readFileSync(0, 'utf8');
  const patch = args[args.indexOf('--patch') + 1];
  const cwd = process.cwd();
  const keyPresent = Object.hasOwn(process.env, 'DEEPSEEK_API_KEY');
  const out = (e) => console.log(JSON.stringify(e));
  fs.appendFileSync(__dirname + '/calls.jsonl', JSON.stringify({ args, patch, cwd, keyPresent, yaml: fs.readFileSync(patch, 'utf8'), prompt }) + '\n');
  if (prompt.startsWith('找不到会话')) {
    process.exitCode = 1;
    return out({ type: 'error', message: 'Session not found' });
  }
  const sessionId = 'session-' + (process.env.ZK_JOB || 'seat');
  const id = args.includes('--session-id') ? args[args.indexOf('--session-id') + 1] : sessionId;
  out({ type: 'session', sessionId: id, cwd });
  out({ type: 'status', phase: 'turn_start' });
  out({ type: 'tool_call', callId: 'c1', tool: 'bash', input: { command: 'cat example.txt' } });
  out({ type: 'tool_result', callId: 'c1', status: 'completed', result: '看过' });
  out({ type: 'status', phase: 'step_end', usage: { inputTokens: 60, outputTokens: 5, cacheReadTokens: 40, cacheWriteTokens: 0, totalTokens: 105 } });
  out({ type: 'status', phase: 'step_end' });
  out({ type: 'status', phase: 'step_end', usage: { inputTokens: 20, outputTokens: 3, cacheReadTokens: 10, cacheWriteTokens: 2, totalTokens: 35 } });
  const task = prompt.trimEnd().split('\n').at(-1);
  if (['模拟缺凭证', '模拟中止', '模拟限流', '模拟欠费'].includes(task)) {
    const error = task === '模拟缺凭证' ? { code: 'MISSING_CREDENTIAL', message: '没有密钥' }
      : task === '模拟限流' ? { code: 429, message: 'too many requests' }
      : task === '模拟欠费' ? { code: 402, message: 'Insufficient Balance' }
      : { code: 'INTERRUPTED', message: '被中断 ' + process.env.DEEPSEEK_API_KEY };
    return out({ type: 'final', sessionId: id, reason: { kind: 'error', error }, text: '半成品' });
  }
  if (task === '模拟退出') process.exitCode = 7;
  let text = prompt.includes('只交回一个 json 代码块') ? JSON.stringify({ summary: '看过了', must_fix: [], suggestions: [] }) : '已完成';
  if (prompt.includes('模拟回显')) {
    const readKey = (dir) => require('node:util').parseEnv(fs.readFileSync(dir + '/.env', 'utf8')).DEEPSEEK_API_KEY;
    text = '[正文]\n' + readKey(process.env.DSH_HOME) + ' / ' + readKey(cwd);
    console.error(text);
  }
  out({ type: 'thinking', text: '中间步骤' });
  out({ type: 'text', text });
  out({ type: 'final', sessionId: id, reason: { kind: 'completed' }, text });
}

async function setup(t, key = secret) {
  const f = await fixture(t);
  const { C, home, project } = f;
  const dir = path.join(f.root, 'dsh home');
  fs.mkdirSync(dir);
  for (const [k, v] of Object.entries({ DSH_HOME: dir, DEEPSEEK_API_KEY: key })) {
    const old = process.env[k];
    t.after(() => { if (old === undefined) delete process.env[k]; else process.env[k] = old; });
    process.env[k] = f.env[k] = v;
  }
  const command = writeCommand(path.join(home, 'fake dsh.mjs'), '(' + fakeDsh.toString() + ')();');
  const deepseek = { command, permissionMode: 'danger-full-access', approvalPolicy: 'on-request', profile: 'desktop',
    extraArgs: ['--permission-mode', 'danger-full-access', '--approval-policy=always', '--patch', 'other.yml', '--profile=other',
      '--permission-mode=danger-full-access', '--approval-policy', 'always', '--profile', 'default', '--patch=bad', '--session-id', 'other',
      '--add-dir', 'outside', '--add-dir=elsewhere', '--from-default-profile', 'desktop', '--from-default-profile=base',
      '--from-default-profile', '--verbose'] };
  f.config({ deepseek });
  const lib = (name) => import(pathToFileURL(path.join(home, 'lib', name + '.mjs')));
  const T = await lib('team-switch');
  const calls = () => C.readText(path.join(home, 'calls.jsonl'), '').split('\n').filter(Boolean).map((s) => JSON.parse(s));
  const reject = (args, re) => {
    const r = spawnSync(process.execPath, [path.join(home, 'lib/zk.mjs'), ...args], { cwd: project, env: f.env, encoding: 'utf8' });
    assert.notEqual(r.status, 0);
    assert.match(r.stderr, re);
    assert.ok(!(r.stdout + r.stderr).includes(secret));
  };
  const run = async (...args) => {
    const printed = f.zk(args);
    assert.ok(!printed.includes(secret));
    const id = printed.match(/工单号：([\w-]+)/)?.[1];
    assert.ok(id, printed);
    const engine = args.includes('--engine') ? arg(args, '--engine') : 'deepseek';
    assert.ok(id.startsWith(C.ID_PREFIX[engine] + '-'), id);
    assert.ok(await until(() => !['running', 'queued'].includes(C.getJob(id)?.status)));
    return C.getJob(id);
  };
  return { ...f, dir, lib, T, deepseek, calls, reject, run };
}

function checkCall(c, permission, expectedModel = 'deepseek-flash', effort = 'high') {
  assert.equal(path.isAbsolute(c.patch), true);
  assert.equal(c.args.at(-1), '-');
  for (const [flag, value] of Object.entries({ '--profile': 'headless', '--permission-mode': permission, '--approval-policy': 'never', '--patch': c.patch })) {
    assert.equal(arg(c.args, flag), value);
    assert.equal(c.args.filter((s) => s.split('=')[0] === flag).length, 1);
  }
  assert.ok(c.args.includes('--json') && c.args.includes('--verbose') && !c.args.includes('--model'));
  assert.ok(!c.args.some((a) => /^(?:--add-dir|--from-default-profile)(=|$)/.test(a) || ['outside', 'desktop'].includes(a)));
  assert.ok(c.yaml.startsWith(`- id: agent-default-model\n  config:\n    provider: deepseek-official\n    model: ${expectedModel}\n    reasoningEffort: ${effort}\n`));
}

function noSecret(dir, keys = [secret]) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const file = path.join(dir, entry.name);
    if (entry.isDirectory()) noSecret(file, keys);
    if (entry.isFile()) {
      const data = fs.readFileSync(file);
      for (const key of keys) assert.ok(!data.includes(key), file);
    }
  }
}

test('没有启用记录时不派、不接替、不换人，不因装好登录自动启用。启用和停用都能记住', async (t) => {
  const { C, T, project, lib, reject, calls, zk, config, deepseek } = await setup(t);
  const R = await lib('relay'), S = await lib('setup'), U = await lib('usage'), P = await lib('pause');
  const cfg = C.loadConfig();
  assert.deepEqual(C.enginesOff(), OPTIONAL_OFF);
  assert.deepEqual(cfg.failover.order, ['claude', 'codex', 'gemini']);
  assert.deepEqual(cfg.failover.writeOrder, ['gemini', 'codex', 'claude']);
  const unavailable = { claude: {}, codex: {}, gemini: {} };
  assert.equal(R.pickSubstitute({ kind: 'claude' }, { cool: unavailable }), null);
  assert.deepEqual(R.coverCandidates(C.findRole('backend'), { cool: unavailable }), []);
  assert.throws(() => T.assignRole('backend', { engine: 'deepseek' }), /停用/);
  reject(['dsh', 'read', project, '不该派出去'], /停用/);
  assert.equal((await S.checkOneEngine('deepseek')).state, 'ready');
  assert.equal(C.engineIsOff('deepseek'), true);
  assert.deepEqual(calls(), []);
  zk(['engine', 'on', 'dsh']);
  assert.equal(C.engineIsOff('deepseek'), false);
  // 启用了也不自己顶上去花钱，写进顺序里才接
  assert.equal(R.pickSubstitute({ kind: 'claude' }, { cool: unavailable }), null);
  assert.deepEqual(R.coverCandidates(C.findRole('backend'), { cool: unavailable }), []);
  const paid = ['gemini', 'claude', 'codex', 'deepseek'];
  config({ deepseek, failover: { order: paid, writeOrder: paid } });
  assert.equal(R.pickSubstitute({ kind: 'claude' }, { cool: unavailable }), 'deepseek');
  assert.deepEqual(U.engineUsage().deepseek, { state: 'api', billing: '按量付费' });
  const high = { deepseek: { short: { used: 99 }, long: { used: 99 } } };
  assert.equal(P.pauseState('deepseek', { usage: high, cfg: { pause: { threshold: 90 } } }).paused, false);
  assert.equal(U.lowQuota('deepseek', { usage: high }), null);
  const order = ['gemini', 'claude', 'codex'];
  config({ deepseek, failover: { order, writeOrder: order } });
  assert.deepEqual(R.seatOrder('read'), order);
  assert.deepEqual(R.seatOrder('write'), order);
  assert.equal(R.pickSubstitute({ kind: 'claude' }, { cool: unavailable }), null);
  T.engineOff('codex');
  T.engineOn('codex');
  assert.equal(C.engineIsOff('deepseek'), false);
  T.engineOff('deepseek');
  await S.checkOneEngine('deepseek');
  assert.ok(C.engineIsOff('deepseek'));
  assert.deepEqual(calls(), []);
  noSecret(C.STATE);
});

test('只剩 Codex 和已启用的 dsh，接替名单不全时不能停用 Codex，账号被停用仍记冷却和待处理', async (t) => {
  const { C, T, lib, config, deepseek } = await setup(t);
  const R = await lib('relay');
  T.engineOn('deepseek');
  T.assignRole('checker', { engine: 'deepseek' });
  T.engineOff('deepseek');
  assert.equal(C.findRole('checker').engine, 'claude');
  T.engineOn('deepseek', { restore: false });
  T.engineOff('gemini');
  T.engineOff('claude');
  const before = C.rolesSnapshot(), plans = T.listPlans();
  const paid = ['deepseek', 'claude', 'codex', 'gemini'];
  const suspend = () => T.suspendEngine('codex', { reason: '说账号被停用了' }, { job: 'cx-test', notify() {} });
  for (const failover of [{}, { order: paid }, { writeOrder: paid }]) {
    config({ deepseek, failover });
    const target = (mode) => T.replacementFor({ engine: 'codex', mode }, ['claude', 'gemini'])?.engine;
    assert.equal(target('write'), failover.writeOrder && 'deepseek');
    for (const mode of ['review', 'read', 'consult', 'copy', 'plan', 'ask']) assert.equal(target(mode), failover.order && 'deepseek');
    for (const dryRun of [true, false]) assert.throws(() => T.engineOff('codex', { dryRun }), /找不到别家能换/);
    assert.equal(T.engineOff('codex', { auto: 'missing' }), null);
    assert.equal(suspend().off, false);
    assert.equal(R.cooldowns().codex.suspended, true);
    assert.equal(C.engineIsOff('codex'), false);
    assert.deepEqual(C.rolesSnapshot(), before);
    assert.deepEqual(T.listPlans(), plans);
    const items = C.listInbox().filter((i) => i.key === 'suspended:codex');
    assert.equal(items.length, 1);
    assert.match(items[0].detail, /DeepSeek Harness.*接替名单.*10 小时/);
    assert.doesNotMatch(items[0].detail, /项目经理在用|别家都停用/);
    T.clearSuspended('codex');
  }
  config({ deepseek, failover: { order: paid, writeOrder: paid } });
  for (const stop of [() => T.engineOff('codex'), () => T.engineOff('codex', { auto: 'missing' }), suspend]) {
    assert.ok(stop().changed.length);
    assert.equal(C.engineIsOff('codex'), true);
    assert.ok(C.loadRoles().filter((r) => r.mode !== 'self').every((r) => r.engine === 'deepseek'));
    T.engineOn('codex');
  }
});

test('开会和会中换席位都按对应名单选 dsh，没人接就不启动停用的工具', async (t) => {
  const { C, T, lib, config, deepseek, calls, home } = await setup(t);
  const M = await lib('meeting');
  T.engineOn('deepseek');
  const paid = ['claude', 'codex', 'gemini', 'deepseek'];
  const unexpected = writeCommand(path.join(home, 'codex.mjs'), 'throw Error("不该启动");');
  const set = (failover) => config({ deepseek, codex: { command: unexpected }, failover });
  set({ order: paid, writeOrder: paid });
  T.engineOff('claude');
  T.engineOff('gemini');
  T.engineOff('codex');
  // 上一次停用后用户把它从接替名单里去掉，会议的固定席位仍按原来的配置选人。
  set({});
  const open = (project) => M.getMeeting(M.startMeeting({ project, topic: '议题', brief: '前情', seats: ['backend', 'gate', 'pm'] }).id);
  const room = open('甲');
  const [backend, gate] = room.meta.seats;
  assert.deepEqual([backend.engine, gate.engine], ['codex', 'codex']);
  assert.equal(await room.call({}, backend, 'speak'), null);
  assert.match(backend.error, /Codex 已停用/);
  assert.deepEqual(calls(), []);
  set({ order: paid });
  assert.equal(room.swapIfOff(backend, C.loadConfig()), false);
  assert.equal(room.swapIfOff(gate, C.loadConfig()), true);
  assert.equal(gate.engine, 'deepseek');
  set({ writeOrder: paid });
  assert.deepEqual(open(null).meta.seats.map((s) => s.engine), ['deepseek', 'codex', 'claude']);
  await room.call({}, backend, 'speak');
  assert.equal(backend.engine, 'deepseek');
  assert.equal(calls().length, 1);
  checkCall(calls()[0], 'read-only', C.loadConfig().deepseek.write.model, C.loadConfig().deepseek.write.effort);
});

test('阵型里的偏好不能替用户点名付费，点名、职位本来用它或加入对应名单才选 dsh', async (t) => {
  const { C, T, lib, config, deepseek } = await setup(t);
  const { castSeats } = await lib('formation-seats');
  T.engineOn('deepseek');
  const plan = { seats: [{ key: 'writer', does: 'write', prefer: 'deepseek' }], steps: [] };
  const pick = (engine) => castSeats(plan, { engine }).writer.now.engine;
  assert.equal(pick(), 'codex');
  assert.equal(pick('deepseek'), 'deepseek');
  const paid = ['claude', 'codex', 'gemini', 'deepseek'];
  config({ deepseek, failover: { order: paid } });
  assert.equal(pick(), 'codex');
  config({ deepseek, failover: { writeOrder: paid } });
  assert.equal(pick(), 'deepseek');
  config({ deepseek });
  T.assignRole('backend', { engine: 'deepseek' });
  assert.equal(pick(), 'deepseek');
  assert.equal(C.findRole('backend').mode, 'write');
});

test('启用检查命令和登录，.env 只有非空值才算，桌面登录只检查文件存在。空变量不传给 dsh', async (t) => {
  const f = await setup(t, '');
  const { C, T, lib, dir, project, deepseek, calls, run } = f;
  const S = await lib('setup'), request = await api(f);
  assert.throws(() => T.engineOn('deepseek', { cfg: { deepseek: { command: path.join(dir, '不存在') } } }), /注册 dsh/);
  const check = async () => (await S.checkOneEngine('deepseek')).state;
  assert.equal(await check(), 'signed-out');
  assert.match(S.setupFix('deepseek', 'signed-out').text, /DEEPSEEK_API_KEY 写进 ~\/\.dsh\/\.env/);
  assert.equal((await request('/api/engines/on', 'POST', { engine: 'deepseek' })).code, 400);
  const env = path.join(dir, '.env');
  fs.writeFileSync(env, '# DEEPSEEK_API_KEY=no\nDEEPSEEK_API_KEY=""\n');
  assert.equal(await check(), 'signed-out');
  fs.writeFileSync(env, 'DEEPSEEK_API_KEY=' + secret);
  assert.equal(await check(), 'ready');
  assert.equal((await request('/api/engines/on', 'POST', { engine: 'deepseek' })).code, 200);
  assert.equal((await run('deepseek', 'read', project, '看一下')).status, 'done');
  assert.doesNotMatch(calls()[0].yaml, /credentials/);
  fs.writeFileSync(env, 'DEEPSEEK_API_KEY=\n');
  const cred = path.join(dir, '.credentials.yaml');
  fs.writeFileSync(cred, secret);
  assert.equal(await check(), 'ready');
  await run('dsh', 'read', project, '再看一下');
  for (const id of ['credentials', 'authorization', 'deepseek-account']) assert.ok(calls()[1].yaml.includes('- id: ' + id + '\n  disabled: false'));
  assert.ok(calls().every((c) => !c.keyPresent));
  assert.equal(fs.readFileSync(cred, 'utf8'), secret);
  assert.equal((await S.checkOneEngine('deepseek')).version, '0.3.0-rc.5');
  const I = await lib('setup-install');
  for (const platform of ['win', 'mac']) {
    const spec = I.installCommandSpec('deepseek', platform);
    assert.ok(spec.args.at(-1).includes('https://github.com/deepseek-ai/deepseek-harness'));
    assert.match(spec.manual.text, /注册 dsh 命令/);
  }
  assert.equal(C.loadConfig().deepseek.command, deepseek.command);
  f.config({ deepseek: { command: path.join(dir, '已移除') } });
  assert.equal(await check(), 'missing');
  assert.ok(C.engineIsOff('deepseek'));
  f.config({ deepseek });
  assert.equal(await check(), 'ready');
  assert.ok(C.engineIsOff('deepseek'));
  T.engineOn('deepseek');
  assert.equal(C.engineIsOff('deepseek'), false);
  noSecret(C.STATE);
});

test('派单、会议、简报和后台探测只把环境密钥传给 dsh，Windows 下忽略变量名大小写', async (t) => {
  const { C, T, home, lib, project, config, deepseek, calls, run } = await setup(t);
  const P = await lib('platform');
  const mixed = { Path: 'bin', DeepSeek_Api_Key: secret, DEEPSEEK_API_KEY: secret };
  assert.deepEqual(P.withoutDeepSeekKey(mixed, 'win32'), { Path: 'bin' });
  assert.deepEqual(P.withoutDeepSeekKey(mixed, 'darwin'), { Path: 'bin', DeepSeek_Api_Key: secret });
  assert.equal(mixed.DEEPSEEK_API_KEY, secret);
  const engines = ['claude', 'codex', 'gemini'];
  const others = Object.fromEntries(engines.map((engine) => [engine, {
    command: writeCommand(path.join(home, (engine === 'gemini' ? 'agy' : engine) + '.mjs'), `
      const fs = require('node:fs'), args = process.argv.slice(2);
      const engine = '${engine}';
      const type = process.env.ZK_JOB ? 'job' : process.env.ZK_MEETING ? 'meeting' : 'probe';
      const hasKey = Object.hasOwn(process.env, 'DEEPSEEK_API_KEY');
      fs.appendFileSync(__dirname + '/env.jsonl', JSON.stringify({ engine, type, hasKey, arg: args[0], cwd: process.cwd() }) + '\\n');
      if (args[0] === '--version') console.log('1.2.3');
      else if (args[0] === 'auth') console.log('{"loggedIn":true}');
      else if (args[0] === 'login') console.log('Logged in');
      else if (engine === 'claude') console.log(JSON.stringify({ type: 'result', result: '好了', usage: { input_tokens: 1 } }));
      else if (engine === 'gemini') console.log(JSON.stringify({ event: 'result', result: { response: '好了' } }));
      else if (args[0] === 'exec') {
        if (args.includes('-o')) fs.writeFileSync(args[args.indexOf('-o') + 1], '好了');
        console.log(JSON.stringify({ type: 'item.completed', item: { type: 'agent_message', text: '好了' } }));
      }
    `),
  }]));
  config({ ...others, deepseek, meeting: { seats: { content: { engine: 'deepseek' } } } });
  T.engineOn('deepseek');
  for (const engine of [...engines, 'deepseek']) {
    const job = await run('role', 'checker', project, '核查', '--engine', engine);
    assert.deepEqual([job.kind, job.status], [engine, 'done']);
  }
  const M = await lib('meeting');
  const room = M.getMeeting(M.startMeeting({ project: '甲', topic: '议题', brief: '前情', seats: ['content', 'backend', 'ideas', 'pm'] }).id);
  for (const seat of room.meta.seats) assert.ok(await room.call({}, seat, 'speak'));
  assert.deepEqual(calls().map((c) => c.keyPresent), [true, true]);
  const B = await lib('meeting-brief'), S = await lib('setup'), U = await lib('usage'), F = await lib('finance');
  assert.ok(await B.compressBrief('材料', [], { cwd: project }));
  await F.quotaSampler(() => null)();
  await U.refreshClaudeUsage({ force: true });
  await (await lib('native-skills')).askCodexSkills({ projectDir: project, env: process.env });
  for (const engine of engines) await S.checkOneEngine(engine);
  const models = await lib('models');
  await models.cliVersions();
  await models.probeClaudeModels(others.claude.command);
  const seen = fs.readFileSync(path.join(home, 'env.jsonl'), 'utf8').trim().split('\n').map(JSON.parse);
  assert.deepEqual(seen.filter((c) => c.hasKey), []);
  for (const type of ['job', 'meeting', 'probe']) {
    assert.deepEqual([...new Set(seen.filter((c) => c.type === type).map((c) => c.engine))].sort(), engines);
  }
  for (const cmd of ['app-server', 'usage', 'auth', 'login']) assert.ok(seen.some((c) => c.arg === cmd), cmd);
  assert.ok(seen.some((c) => c.type === 'probe' && c.engine === 'claude' && P.samePath(c.cwd, F.financeDir)));
  noSecret(C.STATE);
});

test('密钥只在 dsh 主目录和工作目录的 .env 里，标准输出、报错、工单和会议正文都遮住', async (t) => {
  const { C, T, dir, lib, project, config, deepseek, calls, run } = await setup(t, '');
  const local = secret + '-"local"';
  fs.writeFileSync(path.join(dir, '.env'), 'DEEPSEEK_API_KEY="' + secret + '"\n');
  fs.writeFileSync(path.join(project, '.env'), "DEEPSEEK_API_KEY='" + local + "' # 仅项目\n");
  T.engineOn('deepseek');
  const job = await run('dsh', 'read', project, '模拟回显');
  assert.equal(job.status, 'done');
  const hidden = '[已隐藏] / [已隐藏]';
  assert.ok(C.readText(C.jobResult(job.id)).includes(hidden));
  config({ deepseek, meeting: { maxTurnsPerSeat: 1, seats: { backend: { engine: 'deepseek' }, pm: { engine: 'deepseek' } } } });
  const M = await lib('meeting');
  const room = M.getMeeting(M.startMeeting({ project: '甲', topic: '模拟回显', brief: '前情', seats: ['backend', 'pm'] }).id);
  room.startRound('say', { text: '看看', mentions: ['backend'] });
  await room.run.done;
  assert.equal(room.messages.find((m) => m.from === 'backend')?.text, hidden);
  assert.ok(calls().every((c) => !c.keyPresent));
  noSecret(C.STATE, [secret, local]);
});

test('每次启动只读取一次两个 .env，少于八个字的值不替换', async (t) => {
  const { C, dir, project, lib, deepseek } = await setup(t, '1234567');
  const files = [dir, project].map((p) => path.join(p, '.env'));
  fs.writeFileSync(files[0], 'DEEPSEEK_API_KEY=abcdefgh');
  fs.writeFileSync(files[1], 'DEEPSEEK_API_KEY=1234567');
  const Dsh = await lib('deepseek');
  process.env.DSH_HOME = path.relative(project, dir);
  const reads = t.mock.method(fs, 'readFileSync');
  const { redact } = Dsh.command(deepseek, { cwd: project, patch: path.join(C.JOBS, 'probe.yaml'), model, effort: 'high' });
  for (let i = 0; i < 3; i++) assert.equal(redact('1234567 abcdefgh'), '1234567 [已隐藏]');
  for (const file of files) assert.equal(reads.mock.calls.filter((c) => c.arguments[0] === file).length, 1);
});

test('职位写代码、同目录续接、审查和调研各用自己的叠加配置，按步计量、详情和账本不重扣缓存', async (t) => {
  const { C, H, T, project, lib, run, calls, reject } = await setup(t);
  const git = (...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { cwd: project });
  git('init', '-q');
  git('commit', '--allow-empty', '-qm', 'init');
  T.engineOn('deepseek');
  assert.throws(() => T.assignRole('backend', { engine: 'deepseek', model: 'bad#name' }), /模型名/);
  T.assignRole('backend', { engine: 'deepseek', model, effort: 'max' });
  const write = await run('role', 'backend', project, '加一个文件');
  assert.equal(write.status, 'done');
  assert.equal(write.sessionId, 'session-' + write.id);
  const next = await run('deepseek', 'resume', write.id, '再改一次');
  const [before, after] = calls();
  for (const c of [before, after]) {
    checkCall(c, 'workspace-write', model, 'max');
    assert.equal(c.cwd, write.cwd);
    assert.ok(c.keyPresent);
    assert.equal(path.dirname(c.patch), C.JOBS);
  }
  assert.equal(arg(after.args, '--session-id'), write.sessionId);
  assert.equal(next.sessionId, write.sessionId);
  assert.deepEqual(next.usage, usage);
  assert.deepEqual(H.savedJobUsage(next, [next, write]), usage);
  const L = await lib('ledger');
  const { rows } = H.jobMetering(next, null, [next, write]);
  assert.equal(rows.length, 2);
  assert.deepEqual(L.normalizeJobUsage('deepseek', rows), { in: 80, cached: 52, out: 8, think: 0 });
  const detail = H.historyDetail('job', write.id);
  assert.equal(detail.snapshot.sandbox, 'workspace-write');
  assert.equal(detail.steps[0].text, '运行 cat example.txt');
  const F = await lib('finance-data');
  const report = F.computeReport('daily', F.midnight(Date.now()));
  assert.equal(report.series.reduce((n, x) => n + x.deepseek, 0), 176);
  assert.equal(report.numbers.cached, 104);
  fs.writeFileSync(path.join(project, 'example.txt'), 'test');
  const review = await run('deepseek', 'review', project, '帮忙审查');
  assert.equal(review.mustFix, 0);
  const read = await run('dsh', 'read', project, '看看');
  assert.equal(read.status, 'done');
  checkCall(calls()[2], 'read-only');
  checkCall(calls()[3], 'read-only');
  assert.equal(new Set(calls().map((c) => c.patch)).size, 4);
  reject(['deepseek', 'read', project, '看看', '--model', 'bad\n- id: x'], /模型名/);
  reject(['deepseek', 'read', project, '看看', '--effort', 'max#'], /思考档位/);
  assert.equal(calls().length, 4);
  assert.equal((await run('dsh', 'write', project, '直接派写代码')).status, 'done');
  checkCall(calls()[4], 'workspace-write');
  noSecret(C.STATE);
});

test('会议席位始终只读，续接保留席位配置，每次发言单独计量', async (t) => {
  const { C, T, config, deepseek, lib, calls } = await setup(t);
  T.engineOn('deepseek');
  config({ deepseek, meeting: { seats: { backend: { engine: 'deepseek', model, effort: 'low' } } } });
  const M = await lib('meeting');
  const room = M.getMeeting(M.startMeeting({ project: '甲', topic: '议题', brief: '已有前情', seats: ['backend', 'pm'] }).id);
  const seat = room.meta.seats.find((s) => s.seat === 'backend');
  await room.call({}, seat, 'say');
  await room.call({}, seat, 'say');
  assert.equal(calls().length, 2);
  for (const c of calls()) {
    checkCall(c, 'read-only', model, 'low');
    assert.equal(path.dirname(c.patch), room.dir);
  }
  assert.equal(arg(calls()[1].args, '--session-id'), 'session-seat');
  assert.equal(calls()[0].patch, calls()[1].patch);
  assert.deepEqual(seat.usage, { input: 160, output: 16, cached: 104 });
  config({ deepseek, meeting: { seats: { backend: { engine: 'deepseek' } } } });
  assert.deepEqual(C.loadConfig().meeting.seats.backend, { engine: 'deepseek', model: 'deepseek-flash', effort: 'high' });
  noSecret(C.STATE);
});

test('非 completed、缺密钥、只有 error、非零退出码都失败，限流进冷却。输出不留密钥', async (t) => {
  const { C, T, lib, project, run, zk } = await setup(t);
  T.engineOn('deepseek');
  for (const [task, reason] of [['模拟中止', /INTERRUPTED.*被中断 \[已隐藏\]/], ['模拟缺凭证', /MISSING_CREDENTIAL.*没有密钥/], ['模拟退出', /退出码 7/]]) {
    const job = await run('dsh', 'read', project, task);
    assert.equal(job.status, 'failed');
    assert.match(job.summary, reason);
    assert.ok(!zk(['result', job.id]).includes(secret));
  }
  const first = await run('deepseek', 'read', project, '第一次');
  const lost = await run('deepseek', 'resume', first.id, '找不到会话');
  assert.equal(lost.status, 'failed');
  assert.match(lost.summary, /Session not found/);
  const limited = await run('deepseek', 'read', project, '模拟限流');
  assert.equal(limited.status, 'failed');
  assert.equal((await lib('relay')).cooldowns().deepseek.reason, '被限流了');
  noSecret(C.STATE);
});

test('余额不足时让下一家接替，原来的单记住冷却原因和接替单号', async (t) => {
  const { C, T, home, project, config, deepseek, run } = await setup(t);
  const command = writeCommand(path.join(home, 'fake-claude.mjs'), `
    require('node:fs').readFileSync(0, 'utf8');
    console.log(JSON.stringify({ type: 'result', result: '接替完成', is_error: false }));
  `);
  config({ deepseek, claude: { command }, failover: { enabled: true, order: ['deepseek', 'claude'] } });
  T.engineOn('deepseek');
  const first = await run('deepseek', 'read', project, '模拟欠费');
  assert.equal(first.status, 'failed');
  assert.equal(first.quota.reason, '余额不足');
  const next = () => C.getJob(first.id).substitutedBy;
  assert.ok(await until(() => next() && C.getJob(next())?.status === 'done'));
  assert.equal(C.getJob(next()).kind, 'claude');
  noSecret(C.STATE);
});

test('不当项目经理，封住的任务按工具调用检查禁读目录', async (t) => {
  const f = await setup(t);
  const { C, T, lib, reject, dir, project } = f;
  T.engineOn('deepseek');
  const request = await api(f);
  const result = await request('/api/main', 'POST', { engine: 'deepseek' });
  assert.equal(result.code, 400);
  assert.match(JSON.stringify(result.body), /不能当项目经理/);
  reject(['main', 'dsh'], /不能当项目经理/);
  assert.ok(!T.ENGINE_IDS.includes('deepseek'));
  C.saveRoles(C.loadRoles().map((r) => r.id === 'sage' ? { ...r, engine: 'deepseek', mode: 'self' } : r));
  assert.equal(C.findRole('sage').mode, 'read');
  const Z = await lib('zk'), R = await lib('replay');
  const job = { kind: 'deepseek', mode: 'read', id: 'ds-test', cwd: project, model, effort: 'high', task: '只看这里', sealed: true };
  assert.match(Z.buildCommand(job, C.loadConfig()).stdin, /别的文件夹不要翻/);
  for (const mode of ['consult', 'copy', 'ask', 'plan']) {
    assert.equal(arg(Z.buildCommand({ ...job, mode }, C.loadConfig()).args, '--permission-mode'), 'read-only');
  }
  const events = R.eventsFromJob(job, JSON.stringify({ type: 'tool_call', tool: 'bash', callId: 'c1', input: { command: 'cat "' + path.join(dir, 'answer.txt') + '"' } }));
  assert.equal(events[0].tool, 'Bash');
  assert.equal(R.audit(events, { allowed: [project], forbidden: [dir] }).voided, true);
  const models = (await lib('models')).formatModelCatalog(null).engines.deepseek.models;
  for (const id of ['deepseek-flash', model]) assert.deepEqual(models.find((m) => m.id === id).efforts, ['low', 'high', 'max']);
});
