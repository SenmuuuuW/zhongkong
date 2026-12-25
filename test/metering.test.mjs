// 外派用量记全：Claude Code 按会话累计算，没有结果行的从对话记录里数，Antigravity 加上各层分身，旧账分批补；
// 报表、任务图、一局的花费、开会席位都用同一个算法
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { fixture, lines, writeCommand } from './fixture.mjs';

const at = (day, hour = 0, minute = 0) => +new Date(2025, 5, day, hour, minute);
const iso = (ms) => new Date(ms).toISOString();
const load = (f, name) => import(pathToFileURL(path.join(f.home, 'lib', name + '.mjs')));

async function setup(t) {
  const f = await fixture(t);
  // 对话记录、分身和 Codex 的记录在用户目录里，换成临时目录，不读真的
  for (const [key, value] of Object.entries({ HOME: f.root, USERPROFILE: f.root, CLAUDE_CONFIG_DIR: null, CODEX_HOME: path.join(f.root, '.codex') })) {
    const old = process.env[key];
    if (value == null) delete process.env[key]; else process.env[key] = value;
    t.after(() => { if (old == null) delete process.env[key]; else process.env[key] = old; });
  }
  f.C.saveTasks('甲', { project: '甲', next: 2, tasks: [{ id: 't1', title: '记账', who: 'pm', status: 'todo', after: [], note: '', jobs: [] }] }, 'user');
  return { ...f, L: await load(f, 'ledger'), FD: await load(f, 'finance-data'), P: await load(f, 'task-parts') };
}

// 时间写 [开始, 结束]，还在跑的只写开始
function job(f, id, kind, [started, ended], more, ...log) {
  f.C.saveJob({ id, kind, project: '甲', taskId: 't1', mode: 'write', status: ended ? 'done' : 'running',
    started: iso(started), ...(ended ? { ended: iso(ended) } : {}), ...more });
  if (log.length) fs.writeFileSync(f.C.jobLog(id), lines(...log) + '\n');
}
const resume = (parent, session) => ({ parent, sessionId: session, resumeSession: session });
const metering = (f, id) => f.H.jobMetering(f.C.getJob(id), null, f.C.readJobs());
// 一单用了多少：[新输入, 缓存读取, 输出, 其中的思考]
function used(f, id) {
  const u = f.L.normalizeJobUsage(f.C.getJob(id).kind, metering(f, id).rows);
  return [u.in, u.cached, u.out, u.think];
}
const sum = (list) => list.reduce((a, b) => a.map((n, i) => n + b[i]));
// 任务面板上每一单花了多少
const tokens = ({ parts }) => Object.fromEntries(parts.filter((p) => p.jobId).map((p) => [p.jobId, p.tokens]));
// 让一个文件或文件夹读起来像正被占用，restore() 放开
function occupy(t, name, target) {
  const real = fs[name];
  return t.mock.method(fs, name, (file, ...args) => {
    if (file === target) throw Object.assign(new Error('busy'), { code: 'EBUSY' });
    return real(file, ...args);
  }).mock;
}

// ---------- Claude Code 的日志，数字都按 [输入, 写缓存, 读缓存, 输出] 写 ----------

const usage = ([input_tokens, cache_creation_input_tokens, cache_read_input_tokens, output_tokens], thinking_tokens) =>
  ({ input_tokens, cache_creation_input_tokens, cache_read_input_tokens, output_tokens,
    ...(thinking_tokens ? { output_tokens_details: { thinking_tokens } } : {}) });
const say = (timestamp, id, numbers, { parent = null, thinking } = {}) =>
  ({ type: 'assistant', timestamp, message: { id, usage: usage(numbers, thinking) }, parent_tool_use_id: parent });
// usage 只有主将自己、只有这一轮；models 是整个会话到现在的累计，不给就是没有 modelUsage 的旧记录
function result(numbers, thinking, models) {
  const model = ([inputTokens, cacheCreationInputTokens, cacheReadInputTokens, outputTokens]) =>
    ({ inputTokens, outputTokens, cacheReadInputTokens, cacheCreationInputTokens });
  return { type: 'result', result: '好了', usage: usage(numbers, thinking),
    ...(models ? { modelUsage: Object.fromEntries(Object.entries(models).map(([name, n]) => [name, model(n)])) } : {}) };
}

const S = 'claude-session-1';
// 同一个会话接着做三次，累计到 [100, 1000, 50]、[165, 2500, 92]、[219, 4000, 134]。
// 工单里存的是旧算法的数，日志还在就不该看它。给了 stopped，中间那单就是被停的，日志里只有这几条消息
function threeRounds(f, stopped) {
  const old = { usage: { input: 1, cached: 1, output: 1 } };
  job(f, 'cc-a', 'claude', [at(2, 9), at(2, 9, 10)], { sessionId: S, ...old },
    say(at(2, 9, 1), 'a1', [60, 20, 600, 20]), result([60, 20, 600, 30], 5, { opus: [70, 20, 1000, 45], haiku: [10, 0, 0, 5] }));
  job(f, 'cc-b', 'claude', [at(2, 10), at(2, 10, 10)], { ...resume('cc-a', S), ...old, ...(stopped ? { status: 'stopped' } : {}) },
    ...(stopped ?? [say(at(2, 10, 1), 'b1', [30, 10, 900, 12]),
      result([30, 10, 900, 25], 4, { opus: [110, 35, 2500, 82], haiku: [20, 0, 0, 10] })]));
  job(f, 'cc-c', 'claude', [at(2, 11), at(2, 11, 10)], { ...resume('cc-b', S), ...old },
    say(at(2, 11, 1), 'c1', [20, 5, 800, 10]), result([20, 5, 800, 18], 3, { opus: [150, 45, 4000, 120], haiku: [24, 0, 0, 14] }));
}
const rounds = (f) => ['cc-a', 'cc-b', 'cc-c'].map((id) => used(f, id));

test('Claude Code：主将、分身、小模型都算，分身的消息不重复加、按自己的时间记', async (t) => {
  const f = await setup(t);
  const agent = say(at(2, 9, 2), 's1', [20, 0, 50, 6], { parent: 'tool-1', thinking: 30 });
  const models = { opus: [30, 5, 150, 90], haiku: [7, 0, 0, 3] };
  job(f, 'cc-one', 'claude', [at(2, 9), at(2, 9, 10)], { sessionId: S },
    say(at(2, 9, 1), 'm1', [10, 5, 100, 4]), agent, agent, result([10, 5, 100, 40], 8, models));
  assert.deepEqual(used(f, 'cc-one'), [42, 150, 93, 8]);
  assert.deepEqual(metering(f, 'cc-one').rows.filter((r) => r.t === at(2, 9, 2)).map((r) => [r.input, r.cached, r.output]), [[20, 50, 6]]);
  assert.deepEqual(f.H.jobStats(f.C.getJob('cc-one')).usage, { input: 42, cached: 150, output: 93, thinking: 8 }, '存进工单的是同一个数');

  // 有一条消息思考比输出多：拆开加会超过累计，整单记成一条
  job(f, 'cc-think', 'claude', [at(2, 10), at(2, 10, 10)], { sessionId: 'claude-session-2' },
    say(at(2, 10, 1), 't1', [10, 5, 100, 4], { thinking: 6 }), result([10, 5, 100, 40], 8, models));
  assert.deepEqual(used(f, 'cc-think'), [42, 150, 93, 8]);

  // 一份日志里有几条结果行（后台分身做完又接着说了一轮）：累计看最后一条
  job(f, 'cc-twice', 'claude', [at(2, 11), at(2, 11, 10)], { sessionId: 'claude-session-3' },
    say(at(2, 11, 1), 'w1', [10, 5, 100, 4]), result([10, 5, 100, 40], 8, { opus: [20, 5, 120, 50] }),
    say(at(2, 11, 2), 'w2', [3, 0, 30, 2]), result([3, 0, 30, 6], 1, models));
  assert.deepEqual(used(f, 'cc-twice'), [42, 150, 93, 1]);
});

test('Claude Code：同一会话接着做三次，各记各的，加起来等于最后的累计', async (t) => {
  const f = await setup(t);
  threeRounds(f);
  assert.deepEqual(rounds(f), [[100, 1000, 50, 5], [65, 1500, 42, 4], [54, 1500, 42, 3]]);
  assert.deepEqual(sum(rounds(f)).slice(0, 3), [219, 4000, 134]);
});

test('Claude Code：中间那单被停、没有结果行，按它的消息算，下一单照样扣得对', async (t) => {
  const f = await setup(t);
  threeRounds(f, [say(at(2, 10, 1), 'b1', [30, 10, 900, 12]), say(at(2, 10, 2), 'b2', [8, 2, 400, 3])]);
  const expected = [[100, 1000, 50, 5], [50, 1300, 15, 0], [69, 1700, 69, 3]];
  assert.deepEqual(rounds(f), expected);
  assert.deepEqual(sum(expected).slice(0, 3), [219, 4000, 134]);

  // 它的日志也没了：用工单里存的
  fs.rmSync(f.C.jobLog('cc-b'));
  f.C.saveJob({ ...f.C.getJob('cc-b'), usage: { input: 50, cached: 1300, output: 15 } });
  assert.deepEqual(rounds(f), expected);
  // 工单里也没有：不知道它用了多少，下一单没法减，只认自己的 usage，不把前面的算到自己头上
  f.C.saveJob({ ...f.C.getJob('cc-b'), usage: null });
  assert.deepEqual(rounds(f), [expected[0], [0, 0, 0, 0], [25, 800, 18, 3]]);
});

test('Claude Code：中间那单崩了没写结束时间、过后才补上、记录被删：不跳过它去扣更早的，后面那单只认自己的 usage', async (t) => {
  const f = await setup(t);
  threeRounds(f);
  const own = [25, 800, 18, 3], crashed = f.C.getJob('cc-b');
  f.C.saveJob({ ...f.C.getJob('cc-c'), parent: 'cc-a' }); // cc-b 崩了，从 cc-a 接着做
  for (const ended of [undefined, iso(at(2, 11, 5)), iso(at(2, 12))]) {
    f.C.saveJob({ ...crashed, status: ended ? 'lost' : 'running', ended });
    assert.deepEqual(used(f, 'cc-c'), own, `cc-b 的结束时间：${ended}`);
  }
  // cc-b 补上的结束时间比 cc-c 还晚，分不清该扣谁；后面又做完一单，就清楚了
  const next = (id, parent, hour, total) => job(f, id, 'claude', [at(2, hour), at(2, hour, 10)], resume(parent, S), result([10, 0, 100, 5], 1, { opus: total }));
  next('cc-d', 'cc-c', 13, [200, 50, 5000, 150]);
  next('cc-e', 'cc-d', 14, [230, 60, 6000, 180]);
  assert.deepEqual([used(f, 'cc-d'), used(f, 'cc-e')], [[10, 100, 5, 1], [40, 1000, 30, 1]]);
  // 从没跑起来过的不碍事：还在排队的、排着队被取消的、运行器没起来就停了的
  for (const [ended, more] of [[undefined, { status: 'queued', queuedAt: iso(at(2, 13, 30)) }],
    [at(2, 13, 40), { status: 'stopped', queuedAt: iso(at(2, 13, 30)) }], [at(2, 13, 40), { status: 'stopped', stopRequested: true }]]) {
    job(f, 'cc-wait', 'claude', [at(2, 13, 30), ended], { ...resume('cc-d', S), ...more });
    assert.deepEqual(used(f, 'cc-e'), [40, 1000, 30, 1], JSON.stringify(more));
  }

  fs.rmSync(f.C.jobFile('cc-b'));
  assert.deepEqual(used(f, 'cc-c'), [54 + 65, 1500 + 1500, 42 + 42, 3], '从 cc-a 接着做的，扣得到 cc-a');
  f.C.saveJob({ ...f.C.getJob('cc-c'), parent: 'cc-b' });
  assert.deepEqual(used(f, 'cc-c'), own);
});

test('Claude Code：没有 modelUsage 的旧记录照原来的算，日志没了用工单里存的，找不到上一单只认 usage', async (t) => {
  const f = await setup(t);
  job(f, 'cc-old', 'claude', [at(2, 9), at(2, 9, 10)], { sessionId: S }, say(at(2, 9, 1), 'o1', [10, 0, 5, 4], { thinking: 1 }),
    say(at(2, 9, 2), 'o2', [20, 0, 50, 6], { parent: 'tool-1', thinking: 2 }), result([15, 0, 5, 9], 3));
  assert.deepEqual(used(f, 'cc-old'), [15, 5, 9, 3]);
  // 旧记录后面接着做的那单有了累计：两单加起来还是最后的累计 [100, 1000, 50]
  job(f, 'cc-new', 'claude', [at(2, 10), at(2, 10, 10)], resume('cc-old', S), result([40, 0, 500, 20], 2, { opus: [90, 10, 1000, 50] }));
  assert.deepEqual(used(f, 'cc-new'), [85, 995, 41, 2]);

  job(f, 'cc-nolog', 'claude', [at(2, 11), at(2, 11, 10)], { usage: { input: 7, cached: 3, output: 2, thinking: 1 } });
  assert.deepEqual(used(f, 'cc-nolog'), [7, 3, 2, 1]);
  job(f, 'cc-orphan', 'claude', [at(2, 12), at(2, 12, 10)], resume('cc-deleted', 'claude-session-9'),
    result([10, 0, 20, 3], 1, { opus: [1000, 0, 9000, 500] }));
  assert.deepEqual(used(f, 'cc-orphan'), [10, 20, 3, 1]);
});

test('Claude Code：累计减完比 usage 还少就用 usage，不出负数；空的累计不当成 0', async (t) => {
  const f = await setup(t);
  // [这一轮主将自己的, 会话累计, 该记多少]
  const list = [
    [[60, 20, 600, 30], { opus: [80, 20, 1000, 50] }, [100, 1000, 50, 0]],
    [[30, 10, 900, 25], { opus: [110, 10, 1100, 60] }, [40, 900, 25, 0]], // 减出来只有 [20, 100, 10]
    [[20, 5, 180, 9], { opus: [25, 5, 200, 10] }, [25, 180, 9, 0]], // 累计变小了，减出来是负的
    [[35, 5, 400, 20], { opus: [70, 10, 700, 35] }, [50, 500, 25, 0]], // 从变小的那次接着减
    [[10, 0, 100, 5], {}, [10, 100, 5, 0]], // 有 modelUsage，但是空的
    [[5, 5, 50, 3], { opus: [90, 10, 900, 45] }, [10, 100, 5, 0]],
    [[10, 0, 100, 5], { opus: [120, 10, 1000, 0] }, [10, 100, 5, 0]], // 少给了一项，比 usage 还少
    [[5, 5, 50, 3], { opus: [120, 10, 1100, 55] }, [20, 100, 5, 0]], // 不从少给的那次接着减
  ];
  list.forEach(([numbers, models], i) => job(f, 'cc-' + i, 'claude', [at(2, 9 + i), at(2, 9 + i, 10)],
    i ? resume('cc-' + (i - 1), S) : { sessionId: S }, result(numbers, 0, models)));
  assert.deepEqual(list.map((_, i) => used(f, 'cc-' + i)), list.map(([, , expected]) => expected));
});

// ---------- Claude Code 没有结果行的单：日志里每条消息的输出只有开头那一下，全的在对话记录里 ----------

const CWD = '/Users/me/General/甲/.zk-worktrees/cc-a', FOLDER = '-Users-me-General----zk-worktrees-cc-a';
const projects = (f, ...names) => path.join(f.root, '.claude', 'projects', ...names);
// 一个会话的对话记录：主将一份，分身一个一份。时间写成字符串，和真的一样
function transcript(f, session, rows, agents = {}, folder = FOLDER) {
  const write = (list, ...names) => {
    const file = projects(f, folder, ...names);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, lines(...list.map((r) => Number.isFinite(r.timestamp) ? { ...r, timestamp: iso(r.timestamp) } : r)) + '\n');
  };
  write(rows, session + '.jsonl');
  for (const [id, list] of Object.entries(agents)) write(list, session, 'subagents', `agent-${id}.jsonl`);
}
// 记下碰过 projects 里的哪些文件和文件夹
function watchProjects(t, f) {
  const touched = [];
  for (const name of ['existsSync', 'statSync', 'readdirSync', 'readFileSync', 'openSync']) {
    const real = fs[name];
    t.mock.method(fs, name, (file, ...args) => {
      if (String(file).startsWith(projects(f))) touched.push([name, file]);
      return real(file, ...args);
    });
  }
  return touched;
}

test('Claude Code 正在跑：按对话记录算全，和做完以后结果行里的一样；一局的花费跑到一半看到的也是全的', async (t) => {
  const f = await setup(t);
  // 合计照一张真跑过的单，拆成四条消息：[对话记录里的数, 日志里的输出]
  const real = [[[10, 9000, 0, 1200], 5], [[6, 3000, 9000, 2400], 6], [[6, 2520, 12000, 3000], 6], [[6, 1000, 17038, 656], 5]];
  const run = 'run-0602-090000-ab12', more = { sessionId: S, cwd: CWD, run };
  const log = real.map(([[input, write, read], start], i) => say(at(2, 9, i + 1), 'r' + i, [input, write, read, start]));
  job(f, 'cc-live', 'claude', [at(2, 9)], more, ...log);
  assert.deepEqual(used(f, 'cc-live'), [15548, 38038, 22, 0], '对话记录还没写到，先按日志里的');

  transcript(f, S, real.map(([numbers], i) => say(at(2, 9, i + 1), 'r' + i, numbers)));
  const all = [15548, 38038, 7256, 0];
  assert.deepEqual(used(f, 'cc-live'), all);
  const cost = f.L.runCost(run);
  assert.deepEqual([cost.fresh, cost.cached, cost.running], [15548 + 7256, 38038, 1]);

  const total = [28, 15520, 38038, 7256];
  job(f, 'cc-live', 'claude', [at(2, 9), at(2, 9, 10)], more, ...log, result(total, 0, { opus: total }));
  assert.deepEqual(used(f, 'cc-live'), all);
});

test('Claude Code 正在跑：分身的也从对话记录里数，两边都有的消息只算一次，只有一边有的也算', async (t) => {
  const f = await setup(t);
  job(f, 'cc-live', 'claude', [at(2, 9)], { sessionId: S, cwd: CWD }, say(at(2, 9, 1), 'm1', [10, 5, 100, 2]),
    say(at(2, 9, 2), 's1', [20, 0, 50, 1], { parent: 'tool-1' }), say(at(2, 9, 5), 'last', [3, 0, 30, 4]));
  // 一条消息分几行写，最后一行的输出才是全的。last 还没写到这里，s2 只有这里有
  transcript(f, S, [say(at(2, 9, 1), 'm1', [10, 5, 100, 2]), say(at(2, 9, 1), 'm1', [10, 5, 100, 40])],
    { one: [say(at(2, 9, 2), 's1', [20, 0, 50, 60])], two: [say(at(2, 9, 3), 's2', [7, 0, 8, 9])] });
  assert.deepEqual(used(f, 'cc-live'), [45, 188, 113, 0]);
  assert.deepEqual(metering(f, 'cc-live').rows.map((r) => [r.t, r.output]).sort((a, b) => a[0] - b[0]),
    [[at(2, 9, 1), 40], [at(2, 9, 2), 60], [at(2, 9, 3), 9], [at(2, 9, 5), 4]]);
  assert.deepEqual(f.H.jobStats(f.C.getJob('cc-live')).usage, { input: 45, cached: 188, output: 113, thinking: 0 }, '存进工单的是同一个数');
});

test('Claude Code 正在跑：自动压缩对话的那几次调用也算，只算这一单的那段时间；没答上来的、坏的行不算', async (t) => {
  const f = await setup(t);
  // 发出去一行没有用量，收回来一行有；对话记录里没有这几次
  const call = (timestamp, requestId, numbers) => ({ type: 'attachment', timestamp: iso(timestamp), attachment: { type: 'model_call', source: 'compact',
    ...(numbers === undefined ? { sent: { model: 'opus' } } : { came: { requestId, ...(numbers ? { usage: usage(numbers) } : { status: 429 }) } }) } });
  job(f, 'cc-a', 'claude', [at(2, 9), at(2, 9, 10)], { sessionId: S, cwd: CWD, status: 'stopped' }, say(at(2, 9, 1), 'a1', [10, 0, 100, 1]));
  job(f, 'cc-b', 'claude', [at(2, 10)], { ...resume('cc-a', S), cwd: CWD }, say(at(2, 10, 1), 'b1', [20, 0, 200, 1]));
  transcript(f, S, [say(at(2, 9, 1), 'a1', [10, 0, 100, 40]), say(at(2, 10, 1), 'b1', [20, 0, 200, 50])]);
  const file = projects(f, FOLDER, S, 'subagents', 'model-calls', 'calls.jsonl.record');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, lines(call(at(2, 9, 2)), call(at(2, 9, 3), 'req-1', [700, 5, 30000, 900]), call(at(2, 9, 4), 'req-2', null), '不是 JSON',
    call(at(2, 9, 30), 'req-x', [9, 9, 9, 9]), call(at(2, 10, 2), 'req-3', [800, 0, 40000, 1000]), call(at(2, 10, 2), 'req-3', [800, 0, 40000, 1000])) + '\n');
  assert.deepEqual([used(f, 'cc-a'), used(f, 'cc-b')], [[715, 30100, 940, 0], [820, 40200, 1050, 0]]);
  assert.equal(metering(f, 'cc-b').highAt, null, '压缩那次不当成上下文快满了');
  // 做完了：累计里本来就有，减掉前一单的，和跑到一半数出来的一样
  job(f, 'cc-b', 'claude', [at(2, 10), at(2, 10, 10)], { ...resume('cc-a', S), cwd: CWD }, say(at(2, 10, 1), 'b1', [20, 0, 200, 1]),
    result([20, 0, 200, 50], 0, { opus: [1530, 5, 70300, 1990] }));
  assert.deepEqual([used(f, 'cc-a'), used(f, 'cc-b')], [[715, 30100, 940, 0], [820, 40200, 1050, 0]]);
});

// threeRounds 中间那单被停时日志里的消息，和三单共用的那份对话记录
const STOPPED = [say(at(2, 10, 1), 'b1', [30, 10, 900, 2]), say(at(2, 10, 2), 'b2', [8, 2, 400, 1])];
const FULL = [say(at(2, 9, 1), 'a1', [60, 20, 600, 30]), say(at(2, 10, 1), 'b1', [30, 10, 900, 20]),
  say(at(2, 10, 2), 'b2', [8, 2, 400, 15]), say(at(2, 11, 1), 'c1', [20, 5, 800, 18])];

test('Claude Code 被停、断掉的单：按对话记录算全，接着做的下一单扣得对，几单加起来等于最后的累计，各处是同一个数', async (t) => {
  const f = await setup(t);
  threeRounds(f, STOPPED);
  const short = [[100, 1000, 50, 5], [50, 1300, 3, 0], [69, 1700, 81, 3]], full = [[100, 1000, 50, 5], [50, 1300, 35, 0], [69, 1700, 49, 3]];
  assert.deepEqual(rounds(f), short, '没有对话记录，只有日志里的');
  transcript(f, S, FULL);
  for (const status of ['stopped', 'failed', 'lost']) {
    f.C.saveJob({ ...f.C.getJob('cc-b'), status });
    assert.deepEqual(rounds(f), full, status);
  }
  assert.deepEqual(sum(full).slice(0, 3), [219, 4000, 134]);

  const expected = { 'cc-a': 150, 'cc-b': 85, 'cc-c': 118 };
  assert.deepEqual(tokens(f.P.readTaskParts('甲', 't1')), expected, '没入账');
  await f.L.syncLedger({ now: at(3, 8) });
  assert.deepEqual(tokens(f.P.readTaskParts('甲', 't1')), expected, '入了账');
  assert.deepEqual([f.L.readTaskLedger('甲').tasks.t1.total, f.FD.computeReport('daily', at(2)).numbers.total], [353, 353]);

  fs.rmSync(projects(f), { recursive: true });
  assert.deepEqual(rounds(f), short, '对话记录被清掉了，又只有日志里的');
  f.C.saveJob({ ...f.C.getJob('cc-b'), usage: { input: 50, cached: 1300, output: 35 } });
  assert.deepEqual(rounds(f), full, '停下时存进工单的更全，用存的');
});

test('Claude Code 接着做的几单共用一份对话记录：各算各的那段时间，在跑的算到现在，崩了过后才补上结束时间的不多算', async (t) => {
  const f = await setup(t);
  const one = (hour, minute, id, output) => say(at(2, hour, minute), id, [10, 0, 100, output]);
  // x1 在两单之间，哪一单都不算
  transcript(f, S, [one(9, 1, 'a1', 40), one(9, 45, 'x1', 999), one(10, 1, 'b1', 50), one(11, 1, 'c1', 60), one(11, 2, 'c2', 70)],
    { one: [one(9, 2, 'a2', 5), one(11, 3, 'c3', 6)] });
  job(f, 'cc-a', 'claude', [at(2, 9), at(2, 9, 10)], { sessionId: S, cwd: CWD, status: 'stopped' }, one(9, 1, 'a1', 1));
  job(f, 'cc-b', 'claude', [at(2, 10), at(2, 10, 10)], { ...resume('cc-a', S), cwd: CWD, status: 'stopped' }, one(10, 1, 'b1', 1));
  job(f, 'cc-c', 'claude', [at(2, 11)], { ...resume('cc-b', S), cwd: CWD }, one(11, 1, 'c1', 1));
  const expected = [[20, 200, 45, 0], [10, 100, 50, 0], [30, 300, 136, 0]];
  assert.deepEqual(rounds(f), expected);

  const stopped = f.C.getJob('cc-b');
  for (const ended of [undefined, iso(at(2, 12))]) {
    f.C.saveJob({ ...stopped, status: ended ? 'lost' : 'running', ended });
    assert.deepEqual(rounds(f), expected, `cc-b 的结束时间：${ended}`);
  }
  f.C.saveJob(stopped);
  // 最后一单做完：累计里减掉前两单，和跑到一半时数出来的一样
  job(f, 'cc-c', 'claude', [at(2, 11), at(2, 11, 10)], { ...resume('cc-b', S), cwd: CWD }, one(11, 1, 'c1', 1),
    result([20, 0, 200, 130], 0, { opus: [60, 0, 600, 231] }));
  assert.deepEqual(rounds(f), expected);
});

test('Claude Code 的对话记录没有、坏了、只写了半行、位置上是个文件夹、会话号带路径：不报错，读不到的照日志里的算', async (t) => {
  const f = await setup(t);
  const live = (id, sessionId) => {
    job(f, id, 'claude', [at(2, 9)], { sessionId, cwd: CWD }, say(at(2, 9, 1), 'm1', [10, 0, 100, 2]), say(at(2, 9, 2), 'm2', [20, 0, 200, 3]));
    return used(f, id);
  };
  const plain = [30, 300, 5, 0], wrong = say(at(2, 9, 3), 'wrong', [90000, 0, 90000, 90000]);
  assert.deepEqual(live('cc-none', 'claude-none'), plain);
  transcript(f, 'claude-half', ['不是 JSON', { ...wrong, timestamp: '不是时间' }, { ...wrong, timestamp: undefined }, { ...wrong, message: null },
    say(at(2, 9, 1), 'm1', [10, 0, 100, 40]), JSON.stringify(say(at(2, 9, 2), 'm2', [20, 0, 200, 60])).slice(0, -8)]);
  assert.deepEqual(live('cc-half', 'claude-half'), [30, 300, 43, 0]);
  fs.mkdirSync(projects(f, FOLDER, 'claude-folder.jsonl'));
  assert.deepEqual(live('cc-folder', 'claude-folder'), plain);
  // 真有这个文件，也不许拼着路径过去读
  transcript(f, 'outside', [wrong], {}, '.');
  for (const [i, sessionId] of ['../outside', projects(f, 'outside'), '..', ''].entries()) {
    assert.deepEqual(live('cc-odd-' + i, sessionId), plain, sessionId);
  }
});

test('Claude Code 有结果行的：数字和原来一样，不去读对话记录', async (t) => {
  const f = await setup(t);
  threeRounds(f);
  // 没有 modelUsage 的旧记录也是
  job(f, 'cc-old', 'claude', [at(2, 12), at(2, 12, 10)], { sessionId: 'claude-old', cwd: CWD }, say(at(2, 12, 1), 'o1', [10, 0, 5, 4]), result([15, 0, 5, 9], 3));
  const wrong = (hour, id) => say(at(2, hour, 1), id, [90000, 0, 90000, 90000]);
  transcript(f, S, [wrong(9, 'a1'), wrong(10, 'b1'), wrong(11, 'c1')], { one: [wrong(9, 's1'), wrong(11, 's2')] });
  transcript(f, 'claude-old', [wrong(12, 'o1')]);
  const touched = watchProjects(t, f);
  assert.deepEqual([...rounds(f), used(f, 'cc-old')], [[100, 1000, 50, 5], [65, 1500, 42, 4], [54, 1500, 42, 3], [15, 5, 9, 3]]);
  assert.deepEqual(['cc-a', 'cc-b', 'cc-c', 'cc-old'].map((id) => f.H.jobStats(f.C.getJob(id)).usage.output), [50, 42, 42, 9]);
  assert.deepEqual(touched, []);
});

test('Claude Code 的对话记录在哪：按工作目录直接找，对不上才往下翻一层并记住，没找到的一分钟内不再翻；没变的文件不重读', async (t) => {
  const f = await setup(t);
  const message = (output, id = 'm1') => say(at(2, 9, 1), id, [10, 0, 100, output]);
  const live = (id, sessionId, cwd) => job(f, id, 'claude', [at(2, 9)], { sessionId, cwd }, message(2));
  const out = (id) => used(f, id)[2];
  live('cc-mac', 'claude-mac', CWD);
  live('cc-win', 'claude-win', 'C:\\Users\\Alice\\General\\甲');
  live('cc-link', 'claude-link', '/tmp/link');
  live('cc-none', 'claude-none', CWD);
  transcript(f, 'claude-mac', [message(40)]);
  transcript(f, 'claude-win', [message(40)], {}, 'C--Users-Alice-General--');
  transcript(f, 'claude-link', [message(40)], {}, '-private-tmp-real');

  const touched = watchProjects(t, f);
  const times = (name, ...names) => touched.filter(([n, file]) => n === name && file === projects(f, ...names)).length;
  assert.deepEqual([out('cc-mac'), out('cc-win'), out('cc-mac')], [40, 40, 40]);
  assert.deepEqual([times('readdirSync'), times('readFileSync', FOLDER, 'claude-mac.jsonl')], [0, 1]);
  assert.deepEqual([out('cc-link'), out('cc-link'), times('readdirSync')], [40, 40, 1]);
  assert.deepEqual([out('cc-none'), out('cc-none'), times('readdirSync')], [2, 2, 2]);

  fs.appendFileSync(projects(f, FOLDER, 'claude-mac.jsonl'), lines(message(5, 'm2')) + '\n');
  assert.equal(out('cc-mac'), 45, '文件变了就重读');

  transcript(f, 'claude-none', [message(40)], {}, '-somewhere-else');
  assert.equal(out('cc-none'), 2);
  const now = Date.now(), clock = t.mock.method(Date, 'now', () => now + 61000).mock;
  assert.equal(out('cc-none'), 40, '过了一分钟再找');
  clock.restore();

  // 设了 CLAUDE_CONFIG_DIR，Claude Code 就把对话记录放到那里
  process.env.CLAUDE_CONFIG_DIR = path.join(f.root, 'other');
  const dir = path.join(f.root, 'other', 'projects', FOLDER);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'claude-mac.jsonl'), lines(message(70)) + '\n');
  assert.equal(out('cc-mac'), 70);
});

// ---------- Antigravity 的日志和分身的记录，数字都按 [输入, 读缓存, 输出] 写 ----------

const MAIN = 'agy-main-session';
const agyLog = (...steps) => [{ event: 'init', init: { model: 'gemini-4-neon' }, conversation_id: MAIN },
  ...steps.map(([step_index, timestamp, [input_tokens, cache_read_tokens, output_tokens], thinking_tokens = 0]) => ({ step_update: {
    step_index, timestamp, step_type: 'agent_response', state: 'DONE', usage: { input_tokens, cache_read_tokens, output_tokens, thinking_tokens } } }))];
const step = (step_index, t, [input_tokens, cache_read_tokens, output_tokens]) =>
  ({ step_index, created_at: iso(t), model: 'gemini-4-neon', input_tokens, output_tokens, cache_read_tokens });
const brain = (f, session, ...names) => path.join(f.root, '.gemini', 'antigravity-cli', 'brain', session, '.system_generated', ...names);
// 一个会话的记录：开过哪几个分身、每一步用了多少。登记文件里写的路径都指到 agy-elsewhere，不该跟着走
function conversation(f, session, agents, ...steps) {
  if (agents.length) fs.mkdirSync(brain(f, session, 'subagents'), { recursive: true });
  for (const id of agents) {
    fs.writeFileSync(brain(f, session, 'subagents', id + '.json'), JSON.stringify({ path: brain(f, 'agy-elsewhere', 'logs', 'transcript.jsonl') }));
  }
  if (!steps.length) return;
  fs.mkdirSync(brain(f, session, 'logs'), { recursive: true });
  fs.writeFileSync(brain(f, session, 'logs', 'transcript.jsonl'), lines(...steps) + '\n');
}
// 主将 [100, 10, 20] 开了两个分身，其中一个又开了一个，连主将一共 [3607, 713, 121]
function withAgents(f) {
  conversation(f, MAIN, ['agy-agent-a', 'agy-agent-b']);
  conversation(f, 'agy-agent-a', ['agy-agent-c'], step(1, at(2, 13, 5), [1000, 300, 40]),
    { step_index: 2, created_at: iso(at(2, 13, 6)), type: 'TOOL' }, step(3, at(2, 14, 5), [2000, 400, 50]));
  conversation(f, 'agy-agent-b', [], step(1, at(2, 13, 7), [500, 0, 10]));
  // 登记绕了回去也只算一次
  conversation(f, 'agy-agent-c', ['agy-agent-a', MAIN], step(1, at(2, 14, 6), [7, 3, 1]));
  job(f, 'gm-one', 'gemini', [at(2, 13), at(2, 14, 30)], {}, ...agyLog([1, at(2, 13, 1), [100, 10, 20], 5]));
}

test('Antigravity：各层分身都加进来，按自己的时间记；日志没了用工单里存的，不再加一遍', async (t) => {
  const f = await setup(t);
  withAgents(f);
  const all = [3607, 713, 121, 5];
  assert.deepEqual(used(f, 'gm-one'), all);
  assert.deepEqual(metering(f, 'gm-one').rows.map((r) => [r.t, r.input]).sort((a, b) => a[0] - b[0]),
    [[at(2, 13, 1), 100], [at(2, 13, 5), 1000], [at(2, 13, 7), 500], [at(2, 14, 5), 2000], [at(2, 14, 6), 7]]);
  const saved = f.H.jobStats(f.C.getJob('gm-one')).usage;
  assert.deepEqual(saved, { input: 3607, cached: 713, output: 121, thinking: 5 });

  // 主将没有逐步的用量、只有结果行的也加得上，不看工单里存的旧数
  job(f, 'gm-result', 'gemini', [at(2, 13), at(2, 14, 30)], { sessionId: MAIN, usage: { input: 1, cached: 1, output: 1 } }, ...agyLog(),
    { event: 'result', result: { usage: { input_tokens: 100, cache_read_tokens: 10, output_tokens: 20, thinking_tokens: 5 } } });
  assert.deepEqual(used(f, 'gm-result'), all);

  f.C.saveJob({ ...f.C.getJob('gm-one'), sessionId: MAIN, usage: saved });
  assert.deepEqual(used(f, 'gm-one'), all);
  fs.rmSync(f.C.jobLog('gm-one'));
  assert.deepEqual(used(f, 'gm-one'), all);
});

test('Antigravity：接着做的几单共用一个会话，分身只算这一单的那段时间，在跑的算到现在', async (t) => {
  const f = await setup(t);
  conversation(f, MAIN, ['agy-agent-a', 'agy-agent-b']);
  conversation(f, 'agy-agent-a', [], step(1, at(2, 9, 10), [100, 0, 10]), step(2, at(2, 9, 45), [999, 999, 999]),
    step(3, at(2, 10, 10), [200, 0, 20]), step(4, at(2, 11, 10), [1, 0, 1]));
  conversation(f, 'agy-agent-b', [], step(1, at(2, 10, 20), [50, 5, 5]));
  job(f, 'gm-1', 'gemini', [at(2, 9), at(2, 9, 30)], { sessionId: MAIN }, ...agyLog([1, at(2, 9, 1), [10, 1, 2]]));
  job(f, 'gm-2', 'gemini', [at(2, 10), at(2, 10, 30)], resume('gm-1', MAIN), ...agyLog([2, at(2, 10, 1), [20, 2, 3]]));
  job(f, 'gm-3', 'gemini', [at(2, 11)], resume('gm-2', MAIN), ...agyLog([3, at(2, 11, 1), [5, 0, 1]]));
  assert.deepEqual(['gm-1', 'gm-2', 'gm-3'].map((id) => used(f, id)), [[110, 1, 12, 0], [270, 7, 28, 0], [6, 0, 2, 0]]);
});

test('Antigravity：分身的记录缺了、坏了只算读得到的，不像编号的不拿去拼路径', async (t) => {
  const f = await setup(t);
  const t0 = at(2, 9, 5), wrong = step(1, t0, [90000, 90000, 90000]);
  // 依次是：登记了却没有记录、记录坏了一半、记录的位置是个文件夹、编号太短、编号是上一层文件夹
  conversation(f, MAIN, ['agy-agent-none', 'agy-agent-half', 'agy-agent-folder', 'x1', '..']);
  conversation(f, 'agy-agent-half', [], { ...wrong, created_at: '不是时间' }, step(2, t0, [30, 3, 4]),
    JSON.stringify(wrong).slice(0, -8));
  fs.mkdirSync(brain(f, 'agy-agent-folder', 'logs', 'transcript.jsonl'), { recursive: true });
  fs.writeFileSync(brain(f, MAIN, 'subagents', 'agy-agent-note.txt'), '不是登记文件');
  for (const id of ['x1', '..', 'agy-agent-note', 'agy-elsewhere']) conversation(f, id, [], wrong);
  const own = agyLog([1, at(2, 9, 1), [10, 1, 2]]);
  job(f, 'gm-bad', 'gemini', [at(2, 9), at(2, 9, 30)], { sessionId: MAIN }, ...own);
  assert.deepEqual(used(f, 'gm-bad'), [40, 4, 6, 0]);

  // 主会话号带路径的：只算主将自己
  for (const [i, sessionId] of ['../brain/' + MAIN, brain(f, MAIN), '..'].entries()) {
    job(f, 'gm-odd-' + i, 'gemini', [at(2, 9), at(2, 9, 30)], { sessionId }, ...own);
    assert.deepEqual(used(f, 'gm-odd-' + i), [10, 1, 2, 0], sessionId);
  }
});

test('Antigravity：没开分身的和原来一模一样', async (t) => {
  const f = await setup(t);
  job(f, 'gm-plain', 'gemini', [at(2, 9), at(2, 9, 30)], { sessionId: MAIN },
    ...agyLog([1, at(2, 9, 1), [100, 10, 20], 5], [2, at(2, 9, 2), [50, 5, 6], 1]));
  const check = () => {
    assert.deepEqual(metering(f, 'gm-plain'), { highAt: null, rows: [{ t: at(2, 9, 1), input: 100, cached: 10, output: 20, thinking: 5 },
      { t: at(2, 9, 2), input: 50, cached: 5, output: 6, thinking: 1 }] });
    assert.deepEqual(f.H.jobStats(f.C.getJob('gm-plain')).usage, { input: 150, cached: 15, output: 26, thinking: 6 });
  };
  check();
  // 主会话自己的那份记录不算分身
  conversation(f, MAIN, [], step(1, at(2, 9, 1), [100, 10, 20]), step(2, at(2, 9, 2), [50, 5, 6]));
  check();
});

// ---------- 用到的地方 ----------

test('任务图、账本、报表、一局的花费是同一个数，不读日志、快速显示的也一样', async (t) => {
  const f = await setup(t);
  threeRounds(f);
  withAgents(f);
  // 和外派结束时一样，把这一单的用量存进工单
  const run = 'run-0602-090000-ab12';
  for (const { id } of f.C.readJobs()) f.C.saveJob({ ...f.C.getJob(id), run, usage: f.H.jobStats(f.C.getJob(id)).usage });
  const expected = { 'cc-a': 150, 'cc-b': 107, 'cc-c': 96, 'gm-one': 3728 };
  assert.deepEqual(tokens(f.P.readProjectParts('甲').tasks.t1), expected, '没入账，用工单里存的');
  assert.deepEqual(tokens(f.P.readTaskParts('甲', 't1')), expected, '没入账，读日志');

  await f.L.syncLedger({ now: at(3, 8) });
  assert.deepEqual([...f.L.readAllRawEntries().entries.values()].map((e) => e.v), [2, 3, 3, 3]);
  const task = f.P.readTaskParts('甲', 't1');
  assert.deepEqual(tokens(task), expected, '入了账');
  assert.deepEqual([task.cost.total, task.cost.cached, task.cost.engines], [4081, 4713, { claude: 353, codex: 0, gemini: 3728, deepseek: 0 }]);

  const r = f.FD.computeReport('daily', at(2));
  assert.deepEqual([r.numbers.total, r.numbers.cached], [4081, 4713]);
  assert.deepEqual([9, 10, 11, 13, 14].map((h) => [r.series[h].claude, r.series[h].gemini]), [[150, 0], [107, 0], [96, 0], [0, 1670], [0, 2058]]);
  assert.deepEqual(r.byTask.map((x) => [x.task, x.total]), [['t1', 4081]]);

  const cost = f.L.runCost(run);
  assert.deepEqual([cost.fresh, cost.cached, cost.running], [4081, 4713, 0]);
  // 一局跑到一半查花费：在跑的那单，分身已经花掉的也要算
  const { ended, usage: saved, ...live } = f.C.getJob('gm-one');
  f.C.saveJob({ ...live, status: 'running' });
  const half = f.L.runCost(run);
  assert.deepEqual([half.fresh, half.cached, half.running], [4081, 4713, 1]);
});

// 已经按第 v 版算法记过的账，数字写 [输入, 缓存读取, 输出]。当时记的对话号，工单上现在没有
function record(f, v, numbers) {
  fs.mkdirSync(f.L.LEDGER_DIR, { recursive: true });
  fs.writeFileSync(f.L.ledgerMonthFile('2025-06'), lines(...Object.entries(numbers).map(([id, [input, cached, out]]) => {
    const { kind, ended } = f.C.getJob(id);
    return { v, id: 'job:' + id, src: 'job', t: Date.parse(ended), project: '甲', session: 'main-1', turn: null, engine: kind, model: null,
      in: input, cached, out, think: 0, refs: [{ project: '甲', task: 't1' }] };
  })) + '\n');
}
// 账上现在的数：单号 → [版本, 输入, 缓存读取, 输出, 思考]
const recorded = (f) => Object.fromEntries([...f.L.readAllRawEntries().entries].map(([id, e]) => [id.slice(4), [e.v, e.in, e.cached, e.out, e.think]]));

// 六单都按旧算法记过账。cx-old 是 Codex 的；cc-gone 的日志和工单里都没有用量了。
// 从新到旧是 gm-one、cx-old、cc-c、cc-b、cc-a、cc-gone
function oldLedger(f) {
  threeRounds(f);
  withAgents(f);
  job(f, 'cx-old', 'codex', [at(2, 12), at(2, 12, 10)], {},
    { type: 'turn.completed', usage: { input_tokens: 60, cached_input_tokens: 10, output_tokens: 9 } });
  job(f, 'cc-gone', 'claude', [at(2, 8), at(2, 8, 10)], {});
  record(f, 1, { 'gm-one': [100, 10, 20], 'cx-old': [30, 10, 5], 'cc-c': [25, 800, 18], 'cc-b': [40, 900, 25], 'cc-a': [80, 600, 30], 'cc-gone': [9, 8, 7] });
}
const NEW_TOTAL = 4132; // 补完以后 t1 一共多少：3728 + 35 + 96 + 107 + 150 + 16

test('旧账分批补：每次补一点，从新到旧，数字对，补过的不再重算；Codex 的不动', async (t) => {
  const f = await setup(t);
  oldLedger(f);
  const entries = () => recorded(f);
  const sync = async (more) => {
    const { appended, backfillLeft } = await f.L.syncLedger({ now: at(3, 8), ...more });
    return [appended, backfillLeft];
  };
  // 每次只够补一单
  assert.deepEqual(await sync({ backfillBytes: 1 }), [1, 4]);
  const first = entries();
  assert.deepEqual(Object.keys(first).filter((id) => first[id][0] === 2), ['gm-one']);
  assert.deepEqual(first['cc-c'], [1, 25, 800, 18, 0]);
  for (const left of [3, 2, 1, 0]) assert.deepEqual(await sync({ backfillBytes: 1 }), [1, left]);
  const done = {
    'gm-one': [2, 3607, 713, 121, 5], 'cx-old': [1, 30, 10, 5, 0], 'cc-c': [3, 54, 1500, 42, 3],
    'cc-b': [3, 65, 1500, 42, 4], 'cc-a': [3, 100, 1000, 50, 5], 'cc-gone': [3, 9, 8, 7, 0],
  };
  assert.deepEqual(entries(), done);
  const { total, cached, unmetered } = f.L.readTaskLedger('甲').tasks.t1;
  assert.deepEqual([total, cached, unmetered], [NEW_TOTAL, 4731, 0]);

  // 补过的不再读日志：日志再变，账也不动
  assert.deepEqual(await sync(), [0, 0]);
  fs.appendFileSync(f.C.jobLog('cc-a'), lines(result([1, 1, 1, 1], 0, { opus: [900, 0, 9000, 900] })) + '\n');
  assert.deepEqual(await sync(), [0, 0]);
  assert.deepEqual(entries(), done);
});

test('旧账补到一半被关掉：进度没写上、账只写了半行，下次接着补，每单只补一条', async (t) => {
  const f = await setup(t);
  oldLedger(f);
  await f.L.syncLedger({ now: at(3, 8), backfillBytes: 1 });
  const raw = f.L.ledgerMonthFile('2025-06');
  fs.rmSync(f.L.LEDGER_CURSOR);
  fs.rmSync(f.L.LEDGER_TASKS, { recursive: true });
  fs.appendFileSync(raw, '{"v":2,"id":"job:cc-c","src":"jo');

  const r = await f.L.syncLedger({ now: at(3, 8, 5) });
  assert.deepEqual([r.appended, r.backfillLeft, r.errors], [4, 0, []]);
  assert.equal(f.L.readTaskLedger('甲').tasks.t1.total, NEW_TOTAL);
  const rows = fs.readFileSync(raw, 'utf8').trim().split('\n').map((line) => JSON.parse(line));
  assert.deepEqual(rows.filter((row) => row.v > 1).map((row) => row.id).sort(),
    ['cc-a', 'cc-b', 'cc-c', 'cc-gone', 'gm-one'].map((id) => 'job:' + id));
});

test('旧账补到日志正被占用的单（Windows 上会这样）：这次跳过，不把旧数当成补过的，下次再补', async (t) => {
  const f = await setup(t);
  oldLedger(f);
  const { openSync } = fs, busy = f.C.jobLog('cc-c');
  const stub = t.mock.method(fs, 'openSync', (file, ...args) => {
    if (file === busy) throw Object.assign(new Error('busy'), { code: 'EBUSY' });
    return openSync(file, ...args);
  });
  const first = await f.L.syncLedger({ now: at(3, 8) });
  assert.deepEqual([first.appended, first.backfillLeft], [4, 1]);
  assert.equal(f.L.readAllRawEntries().entries.get('job:cc-c').v, 1);
  stub.mock.restore();
  const next = await f.L.syncLedger({ now: at(3, 8, 5) });
  assert.deepEqual([next.appended, next.backfillLeft], [1, 0]);
  assert.equal(f.L.readTaskLedger('甲').tasks.t1.total, NEW_TOTAL);
});

test('旧账补到上一单的日志、分身的记录正被占用的单：算出来不准，这次都不写，下次再补', async (t) => {
  const f = await setup(t);
  oldLedger(f);
  const { readFileSync } = fs, busy = [f.C.jobLog('cc-b'), brain(f, 'agy-agent-b', 'logs', 'transcript.jsonl')];
  const stub = t.mock.method(fs, 'readFileSync', (file, ...args) => {
    if (busy.includes(file)) throw Object.assign(new Error('busy'), { code: 'EBUSY' });
    return readFileSync(file, ...args);
  });
  const versions = () => Object.fromEntries([...f.L.readAllRawEntries().entries].map(([id, e]) => [id.slice(4), e.v]));
  const first = await f.L.syncLedger({ now: at(3, 8) });
  assert.deepEqual([first.appended, first.backfillLeft], [2, 3]);
  assert.deepEqual(versions(), { 'gm-one': 1, 'cx-old': 1, 'cc-c': 1, 'cc-b': 1, 'cc-a': 3, 'cc-gone': 3 });
  stub.mock.restore();
  // 读不到的那次没被记住，马上就能补
  const next = await f.L.syncLedger({ now: at(3, 8, 5) });
  assert.deepEqual([next.appended, next.backfillLeft], [3, 0]);
  assert.equal(f.L.readTaskLedger('甲').tasks.t1.total, NEW_TOTAL);
});

test('上一单的日志、工单文件正被占用：刚做完的这一单也先不记，不拿不准的数盖掉记过的', async (t) => {
  const f = await setup(t);
  threeRounds(f);
  const { readFileSync } = fs, now = at(2, 11, 12), entry = () => f.L.readAllRawEntries().entries.get('job:cc-c');
  const row = (e) => e && [e.in, e.cached, e.out, e.think];
  for (const busy of [f.C.jobLog('cc-b'), f.C.jobFile('cc-b')]) {
    const stub = t.mock.method(fs, 'readFileSync', (file, ...args) => {
      if (file === busy) throw Object.assign(new Error('busy'), { code: 'EBUSY' });
      return readFileSync(file, ...args);
    });
    assert.equal((await f.L.syncLedger({ now })).backfillLeft, 0);
    assert.equal(entry(), undefined, busy);
    stub.mock.restore();
  }
  await f.L.syncLedger({ now });
  assert.deepEqual(row(entry()), [54, 1500, 42, 3]);
});

test('刚停的 Claude Code 单，对话记录正被占用：先不记，读得到了再记全的', async (t) => {
  const f = await setup(t), now = at(2, 9, 12);
  // 依次占用主将的那份、分身的那份、放分身的文件夹；最后一项是这时候读得到多少
  const places = [['readFileSync', (s) => [s + '.jsonl'], [30, 150, 62, 0]], ['readFileSync', (s) => [s, 'subagents', 'agent-one.jsonl'], [10, 100, 40, 0]],
    ['readdirSync', (s) => [s, 'subagents'], [10, 100, 40, 0]]];
  for (const [i, [name, place, partial]] of places.entries()) {
    const id = 'cc-' + i, session = 'claude-busy-' + i;
    transcript(f, session, [say(at(2, 9, 1), 'm' + i, [10, 0, 100, 40])], { one: [say(at(2, 9, 2), 's' + i, [20, 0, 50, 60])] });
    job(f, id, 'claude', [at(2, 9), at(2, 9, 10)], { sessionId: session, cwd: CWD, status: 'stopped' }, say(at(2, 9, 1), 'm' + i, [10, 0, 100, 2]));
    const lock = occupy(t, name, projects(f, FOLDER, ...place(session)));
    assert.deepEqual(used(f, id), partial, place(session).join('/'));
    await f.L.syncLedger({ now });
    assert.equal(recorded(f)[id], undefined, place(session).join('/'));
    lock.restore();
    await f.L.syncLedger({ now });
    assert.deepEqual(recorded(f)[id], [3, 30, 150, 100, 0]);
  }
});

test('按第 2 版记过的旧账再补一次：被停的那单补成全的，接着它做的那单跟着改，日志没了的留旧数；对话记录正被占用就下次再补', async (t) => {
  const f = await setup(t);
  threeRounds(f, STOPPED);
  transcript(f, S, FULL);
  job(f, 'cc-gone', 'claude', [at(2, 8), at(2, 8, 10)], { sessionId: 'claude-session-0' });
  record(f, 2, { 'cc-c': [69, 1700, 81], 'cc-b': [50, 1300, 3], 'cc-a': [100, 1000, 50], 'cc-gone': [9, 8, 7] });
  const sync = async (minute) => {
    const { appended, backfillLeft } = await f.L.syncLedger({ now: at(3, 8, minute) });
    return [appended, backfillLeft];
  };
  const lock = occupy(t, 'readFileSync', projects(f, FOLDER, S + '.jsonl'));
  assert.deepEqual(await sync(0), [2, 2]);
  const done = { 'cc-c': [2, 69, 1700, 81, 0], 'cc-b': [2, 50, 1300, 3, 0], 'cc-a': [3, 100, 1000, 50, 5], 'cc-gone': [3, 9, 8, 7, 0] };
  assert.deepEqual(recorded(f), done);
  lock.restore();
  assert.deepEqual(await sync(5), [2, 0]);
  assert.deepEqual(recorded(f), { ...done, 'cc-c': [3, 69, 1700, 49, 3], 'cc-b': [3, 50, 1300, 35, 0] });
  assert.deepEqual(await sync(10), [0, 0], '补过的不再补');
});

test('旧账补到日志没了、工单里也没存用量的 Antigravity 单：只查得到分身的，留着旧数，不拿它顶掉主将的', async (t) => {
  const f = await setup(t);
  oldLedger(f);
  f.C.saveJob({ ...f.C.getJob('gm-one'), sessionId: MAIN });
  fs.rmSync(f.C.jobLog('gm-one'));
  const { appended, backfillLeft } = await f.L.syncLedger({ now: at(3, 8) });
  const e = f.L.readAllRawEntries().entries.get('job:gm-one');
  assert.deepEqual([appended, backfillLeft, e.v, e.in, e.cached, e.out], [5, 0, 2, 100, 10, 20]);
});

test('报表和上一期比：上一期是旧算法记的就用重算的，新算法记的才用存档，旧报表不改', async (t) => {
  const f = await setup(t);
  job(f, 'cc-before', 'claude', [at(1, 9), at(1, 9, 10)], { sessionId: 'claude-session-0' },
    result([60, 20, 600, 30], 0, { opus: [80, 20, 1000, 50] }));
  threeRounds(f);
  const file = f.FD.reportFile('daily', '2025-06-01');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const compare = (previous) => {
    f.C.writeJSON(file, { kind: 'daily', id: '2025-06-01', numbers: { total: 110 }, ...previous });
    const before = f.C.readText(file);
    const r = f.FD.computeReport('daily', at(2));
    assert.equal(f.C.readText(file), before);
    assert.deepEqual([r.dedup, r.fullUsage, r.numbers.total], [true, true, 353]);
    return r.numbers.prevTotal;
  };
  assert.equal(compare({ dedup: true }), 150);
  assert.equal(compare({ dedup: true, fullUsage: true }), 110);
});

// ---------- 开会 ----------

const PM = 'claude-pm-session';
// 只请项目经理席位说话。speak 说一次，返回这一次记的 [说成了没有, 输入, 缓存读取, 输出]；
// total 是会话累计，不给就是没等到结果行、中途退出
async function meetingRoom(t) {
  const f = await fixture(t);
  const M = await load(f, 'meeting');
  const turn = path.join(f.home, 'turn.json');
  const command = writeCommand(path.join(f.home, 'fake-claude.mjs'), [
    "const { rows, code } = JSON.parse(require('node:fs').readFileSync(" + JSON.stringify(turn) + ", 'utf8'));",
    'for (const row of rows) console.log(JSON.stringify(row));',
    'process.exitCode = code;',
  ].join('\n'), { promptInArgs: true });
  f.config({ claude: { command } });
  const room = M.getMeeting(M.startMeeting({ project: '甲', topic: '议题', brief: '前情', seats: ['content', 'pm'] }).id);
  const seat = room.meta.seats.find((s) => s.seat === 'pm');
  async function speak(numbers, total) {
    const text = '[继续听]';
    f.C.writeJSON(turn, { code: total ? 0 : 3, rows: [
      { type: 'system', subtype: 'init', session_id: PM },
      { type: 'assistant', message: { id: 'p' + seat.calls, content: [{ type: 'text', text }], usage: usage(numbers) } },
      ...(total ? [{ ...result(numbers, 0, { opus: total }), result: text, session_id: PM }] : []),
    ] });
    room.startRound('pm');
    await room.run.done;
    const { ok, input, cached, output } = seat.usageLog.at(-1);
    return [ok, input, cached, output];
  }
  return { ...f, room, seat, speak };
}

test('开会：席位续着说话，每次各记各的，加起来等于会话累计；没等到结果行的那次也扣得对', async (t) => {
  const { C, room, seat, speak } = await meetingRoom(t);
  assert.deepEqual(await speak([60, 20, 600, 30], [90, 10, 1000, 50]), [true, 100, 1000, 50]);
  assert.deepEqual(await speak([30, 10, 900, 25], [150, 15, 2500, 92]), [true, 65, 1500, 42]);
  assert.deepEqual(await speak([30, 20, 900, 10]), [false, 50, 900, 10]);
  assert.deepEqual(await speak([20, 0, 500, 18], [220, 20, 4000, 134]), [true, 25, 600, 32]);
  assert.equal(seat.usageLog.length, 4);
  assert.deepEqual([seat.usage.input, seat.usage.cached, seat.usage.output], [240, 4000, 134]);
  // 存在盘上，中控重启后接着扣
  const saved = C.readJSON(path.join(room.dir, 'meta.json')).seats.find((s) => s.seat === 'pm');
  assert.deepEqual(saved.sessionTotal, { session: PM, input: 240, cached: 4000, output: 134 });
});

test('开会：更新前就开着的会不会突然多出一大笔，那一次只算自己的，下一次起照常扣', async (t) => {
  const { seat, speak } = await meetingRoom(t);
  await speak([60, 20, 600, 30], [90, 10, 1000, 50]);
  seat.sessionTotal = null; // 更新前没存过累计
  assert.deepEqual(await speak([30, 10, 900, 25], [150, 15, 2500, 92]), [true, 40, 900, 25]);
  assert.deepEqual(seat.sessionTotal, { session: PM, input: 165, cached: 2500, output: 92 });
  assert.deepEqual(await speak([20, 5, 800, 18], [200, 19, 4000, 134]), [true, 54, 1500, 42]);
});

// ---------- Codex ----------

test('Codex 的单一个数都不变：按会话记录逐步算、只有累计的扣掉上一单，也不去找分身', async (t) => {
  const f = await setup(t);
  const X = 'codex-session-1', R = 'codex-session-2';
  const turn = (input_tokens, cached_input_tokens, output_tokens, reasoning_output_tokens) =>
    ({ type: 'turn.completed', usage: { input_tokens, cached_input_tokens, output_tokens, reasoning_output_tokens } });
  job(f, 'cx-a', 'codex', [at(2, 9), at(2, 9, 10)], { sessionId: X }, turn(40, 10, 5, 2));
  job(f, 'cx-b', 'codex', [at(2, 10), at(2, 10, 10)], resume('cx-a', X), turn(60, 15, 11, 4));
  job(f, 'cx-c', 'codex', [at(2, 11), at(2, 11, 10)], { ...resume('cx-b', X), usage: { input: 82, cached: 25, output: 16, thinking: 5 } });
  const dir = path.join(f.root, '.codex', 'sessions', '2025', '06', '02');
  fs.mkdirSync(dir, { recursive: true });
  const tokens = (timestamp, total_tokens, input_tokens, cached_input_tokens) => ({ timestamp, payload: { type: 'token_count', info: {
    total_token_usage: { total_tokens }, model_context_window: 100,
    last_token_usage: { input_tokens, cached_input_tokens, output_tokens: 10, reasoning_output_tokens: 3 } } } });
  fs.writeFileSync(path.join(dir, 'rollout-' + R + '.jsonl'), lines(tokens(at(2, 12, 1), 40, 30, 7), tokens(at(2, 12, 2), 132, 82, 40)));
  job(f, 'cx-d', 'codex', [at(2, 12), at(2, 12, 10)], { sessionId: R }, turn(999, 0, 999, 0));
  conversation(f, X, ['agy-agent-a']);
  conversation(f, 'agy-agent-a', [], step(1, at(2, 9, 5), [9000, 9000, 9000]));

  assert.deepEqual(['cx-a', 'cx-b', 'cx-c', 'cx-d'].map((id) => used(f, id)), [[30, 10, 5, 2], [15, 5, 6, 2], [12, 10, 5, 1], [65, 47, 20, 6]]);
  // 存进工单的还是会话累计，用的时候再扣
  assert.deepEqual(f.H.jobStats(f.C.getJob('cx-b')).usage, { input: 60, cached: 15, output: 11, thinking: 4 });
  await f.L.syncLedger({ now: at(3, 8) });
  assert.deepEqual([...f.L.readAllRawEntries().entries.values()].map((e) => e.v), [1, 1, 1, 1]);
  assert.equal(f.L.readTaskLedger('甲').tasks.t1.total, 158);
});
