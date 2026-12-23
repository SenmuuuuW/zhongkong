// Gemini 的额度：后台跑 agy usage --json 写 state/usage-gemini.json，平时只读这个文件；读失败写明原因、不盖掉旧数
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { platformName } from '../lib/platform.mjs';
import { api, fixture, until, writeCommand } from './fixture.mjs';

// 这台机器上真实的 Codex 会话记录不能影响测试
process.env.CODEX_HOME = path.join(os.tmpdir(), `zk-test-no-codex-${process.pid}`);

// agy 1.5.22 真实输出的样子：Gemini 一组，另有 agy 自己的第三方模型一组（要忽略）
const agyOutput = ({ short = 0.7882, long = 0.7966, shortReset = '2026-12-02T18:25:00Z', longReset = '2026-12-08T06:12:13Z' } = {}) => ({
  status: 'SUCCESS',
  command: {
    name: 'usage',
    data: {
      groups: [
        { name: 'Gemini Models', buckets: [
          { id: 'gemini-weekly', window: 'weekly', remaining_fraction: long, reset_time: longReset },
          { id: 'gemini-5h', window: '5h', remaining_fraction: short, reset_time: shortReset },
        ] },
        { name: 'Claude and GPT models', buckets: [
          { id: '3p-weekly', window: 'weekly', remaining_fraction: 0.074, reset_time: '1970-01-01T00:00:00Z' },
          { id: '3p-5h', window: '5h', remaining_fraction: 1, reset_time: '1970-01-01T00:00:00Z' },
        ] },
      ],
    },
  },
});

// 假的 agy：body 是 node 代码；只认 usage --json 这两个参数
function fakeAgy(f, name, body) {
  const file = path.join(f.home, `fake-agy-${name}.mjs`);
  writeCommand(file, [
    "if (process.argv[2] !== 'usage' || process.argv[3] !== '--json') { console.error('wrong args: ' + process.argv.slice(2).join(' ')); process.exit(2); }",
    body,
  ].join('\n'));
  f.config({ gemini: { command: file } });
  return file;
}
const printJSON = (o) => `process.stdout.write(${JSON.stringify(JSON.stringify(o))});`;

async function load(f) {
  return import(pathToFileURL(path.join(f.home, 'lib/usage.mjs')));
}

test('读到 Antigravity 的额度：只认 Gemini 那一组，用量 = 1 - 剩余，engineUsage 和 /api/state 都有', async (t) => {
  const f = await fixture(t);
  const U = await load(f);
  assert.equal(U.geminiUsage(), null, '还没读过时是 null');
  fakeAgy(f, 'ok', printJSON(agyOutput()));
  const before = Date.now();
  await U.refreshGeminiUsage();
  const g = U.geminiUsage();
  assert.ok(g.updated >= before);
  assert.ok(Math.abs(g.short.used - 21.18) < 0.01, `5 小时用量 ${g.short.used}`);
  assert.ok(Math.abs(g.long.used - 20.34) < 0.01, `7 天用量 ${g.long.used}`);
  assert.equal(g.short.resetsAt, Date.parse('2026-12-02T18:25:00Z'));
  assert.equal(g.long.resetsAt, Date.parse('2026-12-08T06:12:13Z'));
  assert.equal(g.shortLabel, '5 小时');
  assert.equal(g.longLabel, '7 天');
  assert.equal(g.error, undefined);
  assert.ok(fs.existsSync(path.join(f.home, 'state/usage-gemini.json')));
  assert.deepEqual(U.engineUsage().gemini, g);

  const request = await api(f);
  const state = await request('/api/state');
  assert.equal(state.code, 200);
  assert.ok(Math.abs(state.body.usage.gemini.short.used - 21.18) < 0.01);
});

test('Antigravity 用到 90%：lowQuota 认得出来', async (t) => {
  const f = await fixture(t);
  const U = await load(f);
  fakeAgy(f, 'low', printJSON(agyOutput({ short: 0.1, shortReset: '2099-01-01T00:00:00Z' })));
  await U.refreshGeminiUsage();
  const low = U.lowQuota('gemini');
  assert.equal(low?.engine, 'gemini');
  assert.equal(low.used, 90);
  assert.equal(low.label, '5 小时');
  assert.equal(low.resetsAt, Date.parse('2099-01-01T00:00:00Z'));
});

test('恢复时间是 1970 年或读不出来时当没有', async (t) => {
  const f = await fixture(t);
  const U = await load(f);
  fakeAgy(f, 'epoch', printJSON(agyOutput({ shortReset: '1970-01-01T00:00:00Z', longReset: 'not a time' })));
  await U.refreshGeminiUsage();
  const g = U.geminiUsage();
  assert.equal(g.short.resetsAt, null);
  assert.equal(g.long.resetsAt, null);
  assert.ok(g.short.used > 21);
});

test('读失败写明原因，之前读到的数不被盖掉；再读成功就清掉原因', async (t) => {
  const f = await fixture(t);
  const U = await load(f);

  // 一次也没读到过：只有原因
  f.config({ gemini: { command: path.join(f.home, 'no-such-agy') } });
  await U.refreshGeminiUsage();
  let g = U.geminiUsage();
  assert.equal(g.error, '没装 Antigravity 命令行（agy）');
  assert.equal(g.short, null);
  assert.equal(g.updated, null);
  assert.ok(g.errorAt > 0);
  assert.equal(g.fails, 1);
  assert.equal(U.lowQuota('gemini'), null);

  fakeAgy(f, 'ok', printJSON(agyOutput()));
  await U.refreshGeminiUsage();
  const good = U.geminiUsage();
  assert.deepEqual([good.error, good.fails], [undefined, undefined]);

  const isWin = platformName() === 'win';
  const loginErr = isWin ? 'Antigravity 命令行没登录：在终端运行一次 agy login 登录' : 'Antigravity 命令行没登录：在终端运行一次 agy 登录';
  const parseErr = isWin
    ? '读不懂 agy usage 的输出，可能要升级 Antigravity 命令行'
    : '读不懂 agy usage 的输出，可能要升级命令行（agy update）';
  const cases = [
    ['missing', null, '没装 Antigravity 命令行（agy）'],
    ['login', "console.error('Error: you are not logged in. Please sign in first.'); process.exit(1);", loginErr],
    ['garbage', "console.log('hello, this is not json');", parseErr],
    ['nogroup', printJSON({ status: 'SUCCESS', command: { data: { groups: [{ name: 'Claude and GPT models', buckets: [] }] } } }), parseErr],
    ['boom', "console.error('boom: something broke'); process.exit(3);", '读额度失败：boom: something broke'],
  ];
  for (const [name, body, error] of cases) {
    if (body == null) f.config({ gemini: { command: path.join(f.home, 'no-such-agy') } });
    else fakeAgy(f, name, body);
    await U.refreshGeminiUsage();
    g = U.geminiUsage();
    assert.equal(g.error, error, name);
    assert.deepEqual(g.short, good.short, `${name}：旧数还在`);
    assert.deepEqual(g.long, good.long, `${name}：旧数还在`);
    assert.equal(g.updated, good.updated, `${name}：数据时间还是上次成功的`);
  }
  assert.equal(g.fails, cases.length, '读成功以后从头数，连着失败了几次');

  // 超时：假脚本一直不退出，用短超时测
  fakeAgy(f, 'slow', 'setTimeout(() => {}, 60000);');
  const t0 = Date.now();
  await U.refreshGeminiUsage({ timeout: 300 });
  assert.ok(Date.now() - t0 < 10000);
  g = U.geminiUsage();
  assert.equal(g.error, '读额度超时，下次用过 Antigravity 再读');
  assert.deepEqual(g.short, good.short);

  fakeAgy(f, 'ok2', printJSON(agyOutput({ short: 0.5 })));
  await U.refreshGeminiUsage();
  g = U.geminiUsage();
  assert.equal(g.error, undefined);
  assert.equal(g.errorAt, undefined);
  assert.equal(g.fails, undefined);
  assert.equal(g.short.used, 50);
});

test('同一时间只跑一个刷新', async (t) => {
  const f = await fixture(t);
  const U = await load(f);
  const count = path.join(f.home, 'runs.txt');
  fakeAgy(f, 'count', `require('node:fs').appendFileSync(${JSON.stringify(count)}, 'x'); setTimeout(() => { ${printJSON(agyOutput())} }, 200);`);
  const a = U.refreshGeminiUsage();
  const b = U.refreshGeminiUsage();
  assert.equal(a, b);
  await Promise.all([a, b]);
  assert.equal(fs.readFileSync(count, 'utf8'), 'x');
});

test('命令拉起的子进程一直占着输出管道：照样按时收尾报超时，之后还能再读', async (t) => {
  const f = await fixture(t);
  const U = await load(f);
  // 拉起一个继承输出管道的后台子进程，自己也不退出（超时后杀掉它；管道由 execFile 关掉，另有 timeout + 5 秒的兜底定时器）
  fakeAgy(f, 'stuck', [
    "const { spawn } = require('node:child_process');",
    "const kid = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 60000)'], { stdio: ['ignore', 'inherit', 'inherit'], detached: true });",
    "require('node:fs').writeFileSync(process.argv[1] + '.pid', String(kid.pid));",
    'kid.unref();',
    'setInterval(() => {}, 1000);',
  ].join('\n'));
  t.after(() => {
    try {
      process.kill(Number(fs.readFileSync(path.join(f.home, 'fake-agy-stuck.mjs.pid'), 'utf8')), 'SIGKILL');
    } catch {}
  });
  const started = Date.now();
  const g = await U.refreshGeminiUsage({ timeout: 200 });
  assert.equal(g.error, '读额度超时，下次用过 Antigravity 再读');
  assert.ok(Date.now() - started < 8000, `用了 ${Date.now() - started} 毫秒`);
  // 收尾以后能再跑下一次
  fakeAgy(f, 'ok', printJSON(agyOutput()));
  assert.equal((await U.refreshGeminiUsage()).error, undefined);
});

// 后台每分钟问一次「现在该不该读」：app/server.mjs 的 geminiTick、claudeTick 只在这两个函数说要读时才起进程
test('Antigravity 的额度用一次读一次：启动时、它的外派任务结束后才读，放多久都不自己读；没读成也不重试；停用了不读', async (t) => {
  const f = await fixture(t);
  const { C } = f;
  const U = await load(f);
  const now = Date.now();
  const iso = (ms) => new Date(ms).toISOString();
  const job = (id, patch) => C.saveJob({ id, kind: 'gemini', mode: 'write', project: '甲', task: '活', started: iso(now - 3 * 3600000), pid: process.pid, ...patch });
  const read = (patch) => C.writeJSON(path.join(C.STATE, 'usage-gemini.json'), patch);

  assert.equal(U.geminiReadDue({ startup: true }), true);
  assert.equal(U.geminiReadDue(), false, '一次也没读过，没有外派任务也不读');
  read({ updated: now - 24 * 3600000, short: { used: 10, resetsAt: null }, long: null });
  assert.equal(U.geminiReadDue(), false, '上次读是一天前，没用过就不读');

  // 正在跑、排队的，别家的，还没跑起来就取消的（没有进程号），都不算用过一次
  job('gm-run', { status: 'running' });
  job('gm-wait', { status: 'queued', pid: undefined });
  job('gm-cancel', { status: 'stopped', pid: undefined, ended: iso(now) });
  job('cx-done', { kind: 'codex', status: 'done', ended: iso(now) });
  assert.equal(U.geminiReadDue(), false);

  // 有一张结束了：读一次，读完就不再读
  job('gm-run', { status: 'done', ended: iso(now - 60000) });
  assert.equal(U.geminiEndedAt(C.listJobs()), now - 60000);
  assert.equal(U.geminiReadDue(), true);
  const count = path.join(f.home, 'reads.txt');
  fakeAgy(f, 'once', `require('node:fs').appendFileSync(${JSON.stringify(count)}, 'x'); ${printJSON(agyOutput())}`);
  await U.refreshGeminiUsage();
  assert.equal(fs.readFileSync(count, 'utf8'), 'x');
  assert.equal(U.geminiReadDue(), false);

  // 又做完一张，这次没读成：不重试，等下一张
  job('gm-next', { status: 'failed', ended: iso(Date.now() + 1000) });
  assert.equal(U.geminiReadDue(), true);
  read({ updated: now - 24 * 3600000, short: { used: 10, resetsAt: null }, long: null, error: '读额度失败', errorAt: Date.now() + 2000 });
  assert.equal(U.geminiReadDue(), false);

  // 停用了：启动时也不读
  job('gm-last', { status: 'done', ended: iso(Date.now() + 3000) });
  assert.equal(U.geminiReadDue(), true);
  C.writeJSON(C.ENGINES_OFF_FILE, { gemini: { at: now, why: 'suspended', plan: null, changed: [] } });
  assert.deepEqual([U.geminiReadDue(), U.geminiReadDue({ startup: true })], [false, false]);
});

// 会议里的发言在 meeting.test.mjs 里测
test('项目经理用 Antigravity 聊天没有外派任务：聊过、离上次读满 10 分钟读一次；没满的、没聊过的、只打开没说话的、别家的都不读', async (t) => {
  const f = await fixture(t);
  const { C } = f;
  const U = await load(f);
  const MIN = 60000;
  const now = Date.now();
  const read = (at) => C.writeJSON(path.join(C.STATE, 'usage-gemini.json'), { updated: at, short: { used: 10, resetsAt: null }, long: null });
  const chat = (event, t, engine = 'gemini') => C.writeSessionState({ session: 'main', engine, project: '甲', event, t });

  read(now - 11 * MIN);
  assert.equal(U.geminiReadDue({ now }), false, '没聊过');
  for (const [event, t, engine] of [['start', now], ['end', now], ['prompt', now, 'codex'], ['stop', now - 12 * MIN]]) {
    chat(event, t, engine);
    assert.equal(U.geminiReadDue({ now }), false, `${event} ${engine || ''}`);
  }
  for (const event of ['prompt', 'stop']) {
    chat(event, now - MIN);
    assert.equal(U.geminiReadDue({ now }), true, event);
  }
  read(now - 9 * MIN);
  assert.equal(U.geminiReadDue({ now }), false, '离上次读还没满 10 分钟');
  assert.equal(U.geminiReadDue({ now: now + MIN }), true);

  // 读完没再聊就不再读；停用了不读
  fakeAgy(f, 'chat', printJSON(agyOutput()));
  await U.refreshGeminiUsage();
  const later = Date.now() + 60 * MIN;
  assert.equal(U.geminiReadDue({ now: later }), false);
  // 文件的修改时间可能比 Date.now() 早几毫秒，隔一会儿再聊，免得看着像读之前聊的
  await new Promise((r) => setTimeout(r, 50));
  chat('stop', Date.now() + MIN);
  assert.equal(U.geminiReadDue({ now: later }), true);
  C.writeJSON(C.ENGINES_OFF_FILE, { gemini: { at: now, plan: null, changed: [] } });
  assert.equal(U.geminiReadDue({ now: later }), false);
});

test('Claude Code 的额度读一次要发一句话：有人在用、暂停着才读；停用了不读，停用算暂停也不读', async (t) => {
  const f = await fixture(t);
  const { C, home } = f;
  const U = await load(f);
  const P = await import(pathToFileURL(path.join(home, 'lib/pause.mjs')));
  const now = Date.now();
  const MIN = 60000;
  const job = (patch) => C.saveJob({ id: 'cc-1', kind: 'claude', mode: 'write', project: '甲', task: '活', started: new Date(now - 3600000).toISOString(), pid: process.pid, ...patch });
  const ended = (ago) => ({ status: 'done', ended: new Date(now - ago).toISOString() });

  assert.equal(U.claudeReadDue({ startup: true, now }), true);
  assert.equal(U.claudeReadDue({ now }), false);
  assert.equal(U.claudeReadDue({ paused: true, now }), true);
  job({ status: 'running' });
  assert.equal(U.claudeReadDue({ now }), true);
  job(ended(5 * MIN));
  assert.equal(U.claudeReadDue({ now }), true);
  job(ended(11 * MIN));
  assert.equal(U.claudeReadDue({ now }), false);
  C.writeSessionState({ session: 'codex-chat', engine: 'codex', project: '甲', event: 'prompt', t: now });
  assert.equal(U.claudeReadDue({ now }), false, '别家的对话不算');
  C.writeSessionState({ session: 'claude-chat', project: '甲', event: 'prompt', t: now });
  assert.equal(U.claudeReadDue({ now }), true);

  C.writeJSON(C.ENGINES_OFF_FILE, { claude: { at: now, plan: null, changed: [] } });
  const { paused } = P.allPauseStates({ usage: U.engineUsage(), cfg: C.loadConfig(), now }).claude;
  assert.equal(paused, true, '停用的在暂停状态里也算暂停');
  assert.deepEqual([U.claudeReadDue({ now }), U.claudeReadDue({ paused, now }), U.claudeReadDue({ startup: true, paused, now })], [false, false, false]);
});

const codexRateLimits = ({
  primary = { usedPercent: 42, windowDurationMins: 300, resetsAt: 1797850133 },
  secondary = { usedPercent: 73, windowDurationMins: 10080, resetsAt: 1798334936 },
  byLimitId = true,
  fallback = null,
  accountId = 'acct-secret-123',
} = {}) => {
  const rl = { limitId: 'codex', primary, secondary };
  return {
    rateLimits: fallback || rl,
    ...(byLimitId ? { rateLimitsByLimitId: { codex: rl } } : {}),
    accountId,
  };
};

// 假的 codex：只认 app-server；按顺序等到 initialize -> initialized -> account/rateLimits/read 才回答，
// 中间夹一行非 JSON 和一条无 id 通知，若标准输入提前关闭则不回答
function rpcCodexBody(replyExpr, { hang = false, delay = 30, countFile = null, pidFile = null } = {}) {
  return [
    pidFile ? `require('node:fs').writeFileSync(${JSON.stringify(pidFile)}, String(process.pid));` : '',
    countFile ? `require('node:fs').appendFileSync(${JSON.stringify(countFile)}, 'x');` : '',
    'let stdinClosed = false;',
    'let inited = false;',
    'let readReq = null;',
    'let orderOk = true;',
    'let sent = false;',
    'const send = (o) => process.stdout.write(JSON.stringify(o) + "\\n");',
    'const maybeReply = () => {',
    '  if (sent || !orderOk || stdinClosed || !inited || !readReq) return;',
    '  sent = true;',
    '  process.stdout.write("not json noise\\n");',
    '  send({ method: "remoteControl/status/changed", params: { status: "connected" } });',
    `  const reply = ${replyExpr};`,
    hang
      ? '  setInterval(() => {}, 1000);'
      : `  setTimeout(() => { if (!stdinClosed) send({ id: readReq.id, ...reply }); }, ${delay});`,
    '};',
    "process.stdin.on('end', () => { stdinClosed = true; });",
    'const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });',
    "rl.on('line', (line) => {",
    '  let msg; try { msg = JSON.parse(line); } catch { return; }',
    "  if (msg.method === 'initialize' && msg.id === 1 && msg.params?.clientInfo?.name === 'zhongkong') {",
    '    send({ id: 1, result: { userAgent: "fake" } });',
    "  } else if (msg.method === 'initialized') {",
    '    if (readReq) orderOk = false;',
    '    inited = true;',
    '    maybeReply();',
    "  } else if (msg.method === 'account/rateLimits/read' && msg.id === 2 && msg.params === undefined) {",
    '    if (!inited) orderOk = false;',
    '    readReq = msg;',
    '    maybeReply();',
    '  }',
    '});',
  ].filter(Boolean).join('\n');
}

function fakeCodex(f, name, handlerLines) {
  const file = path.join(f.home, `fake-codex-${name}.mjs`);
  writeCommand(file, [
    "const readline = require('node:readline');",
    "if (process.argv[2] !== 'app-server') { console.error('wrong args: ' + process.argv.slice(2).join(' ')); process.exit(2); }",
    handlerLines,
  ].join('\n'));
  f.config({ codex: { command: file } });
  return file;
}

function writeCodexRollout(codexHome, { timestamp, primary = null, secondary = null }) {
  const dir = path.join(codexHome, 'sessions/2026/12/21');
  fs.mkdirSync(dir, { recursive: true });
  const rate_limits = {};
  if (primary) rate_limits.primary = primary;
  if (secondary) rate_limits.secondary = secondary;
  fs.writeFileSync(path.join(dir, 'rollout-test.jsonl'), JSON.stringify({ timestamp: new Date(timestamp).toISOString(), payload: { rate_limits } }) + '\n');
}

test('Codex 主动查询正常返回：跳过通知和非 JSON 行、不存 accountId、auto 为 true、超 100% 不截断', async (t) => {
  const f = await fixture(t);
  const U = await load(f);
  assert.equal(U.codexUsage(), null, '没查过也没有会话记录时是 null');
  const fallback = {
    limitId: 'other',
    primary: { usedPercent: 1, windowDurationMins: 300, resetsAt: 1700000000 },
    secondary: { usedPercent: 2, windowDurationMins: 10080, resetsAt: 1700000000 },
  };
  fakeCodex(f, 'ok', rpcCodexBody(JSON.stringify({
    result: codexRateLimits({
      primary: { usedPercent: 105, windowDurationMins: 300, resetsAt: 1797850133 },
      secondary: { usedPercent: 73, windowDurationMins: 10080, resetsAt: 1798334936 },
      fallback,
    }),
  })));
  const before = Date.now();
  const res = await U.refreshCodexUsage();
  const c = U.codexUsage();
  assert.equal(res.state, 'ready');
  assert.ok(c.updated >= before);
  assert.deepEqual(c.short, { used: 105, resetsAt: 1797850133 * 1000, minutes: 300 });
  assert.deepEqual(c.long, { used: 73, resetsAt: 1798334936 * 1000, minutes: 10080 });
  assert.equal(c.shortLabel, '5 小时');
  assert.equal(c.longLabel, '7 天');
  assert.equal(c.auto, true);
  assert.equal(c.error, undefined);
  assert.equal(c.errorAt, undefined);
  const raw = fs.readFileSync(path.join(f.home, 'state/usage-codex.json'), 'utf8');
  assert.doesNotMatch(raw, /accountId|acct-secret-123/);
  assert.deepEqual(U.engineUsage().codex, c);

  const request = await api(f);
  const state = await request('/api/state');
  assert.equal(state.code, 200);
  assert.equal(state.body.usage.codex.short.used, 105);
  assert.equal(state.body.usage.codex.auto, true);
});

test('Codex 窗口顺序与单窗口：primary 是 7 天、secondary 是 5 小时不弄反；只有 7 天窗口时 short 是 null', async (t) => {
  const f = await fixture(t);
  const U = await load(f);
  const prevCodexHome = process.env.CODEX_HOME;
  t.after(() => { process.env.CODEX_HOME = prevCodexHome; });

  // 主动查询：primary=7天、secondary=5小时
  fakeCodex(f, 'swapped', rpcCodexBody(JSON.stringify({
    result: codexRateLimits({
      primary: { usedPercent: 73, windowDurationMins: 10080, resetsAt: 1798334936 },
      secondary: { usedPercent: 25, windowDurationMins: 300, resetsAt: 1797850133 },
      byLimitId: false,
    }),
  })));
  await U.refreshCodexUsage();
  let c = U.codexUsage();
  assert.deepEqual(c.short, { used: 25, resetsAt: 1797850133 * 1000, minutes: 300 });
  assert.deepEqual(c.long, { used: 73, resetsAt: 1798334936 * 1000, minutes: 10080 });
  assert.equal(c.shortLabel, '5 小时');
  assert.equal(c.longLabel, '7 天');

  // 主动查询：只有 7 天窗口，resetsAt 为 null
  fakeCodex(f, 'long-only', rpcCodexBody(JSON.stringify({
    result: codexRateLimits({
      primary: null,
      secondary: { usedPercent: 60, windowDurationMins: 10080, resetsAt: null },
    }),
  })));
  await U.refreshCodexUsage();
  c = U.codexUsage();
  assert.equal(c.short, null);
  assert.deepEqual(c.long, { used: 60, resetsAt: null, minutes: 10080 });
  assert.equal(c.longLabel, '7 天');

  // 会话记录共用同一套分窗逻辑
  fs.rmSync(path.join(f.home, 'state/usage-codex.json'), { force: true });
  const codexHome = path.join(f.root, '.codex-swapped-rollout');
  process.env.CODEX_HOME = codexHome;
  writeCodexRollout(codexHome, {
    timestamp: Date.now(),
    primary: { used_percent: 64, window_minutes: 10080, resets_at: 1798334936 },
    secondary: { used_percent: 19, window_minutes: 300, resets_at: 1797850133 },
  });
  c = U.codexUsage();
  assert.deepEqual(c.short, { used: 19, resetsAt: 1797850133 * 1000, minutes: 300 });
  assert.deepEqual(c.long, { used: 64, resetsAt: 1798334936 * 1000, minutes: 10080 });
  assert.equal(c.auto, false);
});

test('Codex 会话记录与主动查询谁新用谁；失败后有更新的会话记录时不带 error', async (t) => {
  const f = await fixture(t);
  const U = await load(f);
  const prevCodexHome = process.env.CODEX_HOME;
  t.after(() => { process.env.CODEX_HOME = prevCodexHome; });

  const oldHome = path.join(f.root, '.codex-old');
  const newHome = path.join(f.root, '.codex-new');
  writeCodexRollout(oldHome, {
    timestamp: Date.now() - 60000,
    primary: { used_percent: 55, window_minutes: 300, resets_at: 1797850133 },
    secondary: { used_percent: 11, window_minutes: 10080, resets_at: 1798334936 },
  });
  const tNewer = Date.now() + 60000;
  writeCodexRollout(newHome, {
    timestamp: tNewer,
    primary: { used_percent: 88, window_minutes: 300, resets_at: 1797850133 },
    secondary: { used_percent: 44, window_minutes: 10080, resets_at: 1798334936 },
  });

  // 会话记录比查询旧：用查询的
  process.env.CODEX_HOME = oldHome;
  fakeCodex(f, 'fresh', rpcCodexBody(JSON.stringify({
    result: codexRateLimits({
      primary: { usedPercent: 20, windowDurationMins: 300, resetsAt: 1797850133 },
      secondary: { usedPercent: 30, windowDurationMins: 10080, resetsAt: 1798334936 },
    }),
  })));
  await U.refreshCodexUsage();
  let c = U.codexUsage();
  assert.equal(c.short.used, 20);
  assert.equal(c.long.used, 30);
  assert.equal(c.auto, true);

  // 会话记录比查询新：用会话记录的
  process.env.CODEX_HOME = newHome;
  c = U.codexUsage();
  assert.equal(c.updated, tNewer);
  assert.equal(c.short.used, 88);
  assert.equal(c.long.used, 44);
  assert.equal(c.auto, true);

  // 失败后仍有更新的会话记录：不带 error / errorAt，auto 仍是 true
  fakeCodex(f, 'signed-out', rpcCodexBody(JSON.stringify({
    error: { code: -32600, message: 'codex account authentication required to read rate limits' },
  })));
  await U.refreshCodexUsage();
  c = U.codexUsage();
  assert.equal(c.short.used, 88);
  assert.equal(c.auto, true, '偶尔失败一次，过会儿还会自动再查');
  assert.equal(c.error, undefined);
  assert.equal(c.errorAt, undefined);

  // 没有更新的会话记录（只有比查询更早的）：带上 error / errorAt
  process.env.CODEX_HOME = oldHome;
  c = U.codexUsage();
  assert.equal(c.short.used, 20);
  assert.equal(c.auto, true, '偶尔失败一次，过会儿还会自动再查');
  assert.equal(c.error, 'Codex 命令行没登录：在终端运行一次 codex login 登录');
  assert.ok(c.errorAt > 0);

  // 只有错误没有数：也返回对象
  fs.rmSync(path.join(f.home, 'state/usage-codex.json'), { force: true });
  process.env.CODEX_HOME = path.join(f.root, '.codex-empty');
  f.config({ codex: { command: path.join(f.home, 'no-such-codex') } });
  await U.refreshCodexUsage();
  c = U.codexUsage();
  assert.equal(c.error, '没装 Codex 命令行（codex）');
  assert.equal(c.updated, null);
  assert.equal(c.short, null);
  assert.equal(c.long, null);
  assert.equal(c.auto, true, '偶尔失败一次，过会儿还会自动再查');
  assert.ok(c.errorAt > 0);
});

test('Codex 查不了（方法不存在、usageUnavailable、参数不认、API key 无套餐额度）：记 unsupported，无 error，会话记录照常显示，auto 为 false', async (t) => {
  const f = await fixture(t);
  const U = await load(f);
  const prevCodexHome = process.env.CODEX_HOME;
  t.after(() => { process.env.CODEX_HOME = prevCodexHome; });

  const codexHome = path.join(f.root, '.codex-unsup');
  const errors = [
    ['nomethod', { code: -32601, message: 'Method not found' }],
    ['unavailable', { code: -32600, message: 'Usage unavailable', data: { reason: 'usageUnavailable' } }],
    ['badparams', { code: -32602, message: 'unknown field foo' }],
    ['oldparams', { code: -32600, message: 'Invalid request: invalid type: map, expected unit' }],
    ['oldmethod', { code: -32600, message: 'Invalid request: unknown variant `account/rateLimits/read`, expected one of `initialize`' }],
    ['apikey', { code: -32600, message: 'chatgpt authentication required to read rate limits' }],
    ['apikey2', { code: -32600, message: 'API key accounts do not have rate limits' }],
  ];
  for (const [name, error] of errors) {
    process.env.CODEX_HOME = path.join(f.root, '.codex-empty');
    fakeCodex(f, name, rpcCodexBody(JSON.stringify({ error })));
    const res = await U.refreshCodexUsage();
    assert.equal(res.unsupported, true, name);
    assert.equal(res.error, undefined, name);
    assert.equal(U.codexUsage(), null, `${name} 没有会话记录时仍为 null`);
    const raw = JSON.parse(fs.readFileSync(path.join(f.home, 'state/usage-codex.json'), 'utf8'));
    assert.equal(raw.unsupported, true, name);
    assert.equal(raw.error, undefined, name);

    process.env.CODEX_HOME = codexHome;
    writeCodexRollout(codexHome, {
      timestamp: Date.now() - 10000,
      primary: { used_percent: 33, window_minutes: 300, resets_at: 1797850133 },
      secondary: { used_percent: 77, window_minutes: 10080, resets_at: 1798334936 },
    });
    const c = U.codexUsage();
    assert.equal(c.short.used, 33, name);
    assert.equal(c.long.used, 77, name);
    assert.equal(c.error, undefined, name);
    assert.equal(c.errorAt, undefined, name);
    assert.equal(c.auto, false, name);
  }

  // 服务端返回读不懂是读取失败，不是这个版本查不了：照样 10 分钟后再查
  fakeCodex(f, 'decode', rpcCodexBody(JSON.stringify({
    error: { code: -32603, message: 'failed to fetch codex rate limits: Decode error: invalid type: null, expected a string' },
  })));
  const res = await U.refreshCodexUsage();
  assert.equal(res.unsupported, undefined);
  assert.match(JSON.parse(fs.readFileSync(path.join(f.home, 'state/usage-codex.json'), 'utf8')).error, /^读 Codex 额度失败/);
});

test('Codex 主动查询超时：到点收尾，保留旧数并带 error，假 codex 不残留', async (t) => {
  const f = await fixture(t);
  const U = await load(f);
  fakeCodex(f, 'good', rpcCodexBody(JSON.stringify({ result: codexRateLimits() })));
  await U.refreshCodexUsage();
  const good = U.codexUsage();
  assert.equal(good.short.used, 42);
  assert.equal(good.auto, true);

  const pidFile = path.join(f.home, 'fake-codex-slow.pid');
  const isAlive = (pid) => {
    if (!Number.isSafeInteger(pid) || pid <= 0) return false;
    try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; }
  };
  t.after(() => {
    try { process.kill(Number(fs.readFileSync(pidFile, 'utf8')), 'SIGKILL'); } catch {}
  });
  fakeCodex(f, 'slow', rpcCodexBody('{ result: null }', { hang: true, pidFile }));
  const started = Date.now();
  // 给足启动时间：全套测试一起跑、或 Windows 检查机上，假 codex 要一两秒才起得来
  await U.refreshCodexUsage({ timeout: 3000 });
  assert.ok(Date.now() - started < 8000, `超时用了 ${Date.now() - started} 毫秒`);
  assert.ok(fs.existsSync(pidFile), '假 codex 应已启动');
  const pid = Number(fs.readFileSync(pidFile, 'utf8'));
  assert.equal(await until(() => !isAlive(pid), 2000), true, '超时后假 codex 不应残留');

  const c = U.codexUsage();
  assert.equal(c.error, '读额度超时，稍后自动重试');
  assert.ok(c.errorAt > 0);
  assert.equal(c.auto, true, '偶尔失败一次，过会儿还会自动再查');
  assert.deepEqual(c.short, good.short);
  assert.deepEqual(c.long, good.long);
  assert.equal(c.updated, good.updated);

  fakeCodex(f, 'recover', rpcCodexBody(JSON.stringify({
    result: codexRateLimits({ primary: { usedPercent: 50, windowDurationMins: 300, resetsAt: 1797850133 } }),
  })));
  await U.refreshCodexUsage();
  const back = U.codexUsage();
  assert.equal(back.error, undefined);
  assert.equal(back.errorAt, undefined);
  assert.equal(back.auto, true);
  assert.equal(back.short.used, 50);
});

test('Codex 同时叫两次只起一个进程', async (t) => {
  const f = await fixture(t);
  const U = await load(f);
  const count = path.join(f.home, 'codex-runs.txt');
  fakeCodex(f, 'count', rpcCodexBody(JSON.stringify({ result: codexRateLimits() }), { delay: 200, countFile: count }));
  const a = U.refreshCodexUsage();
  const b = U.refreshCodexUsage();
  assert.equal(a, b);
  await Promise.all([a, b]);
  assert.equal(fs.readFileSync(count, 'utf8'), 'x');
});
