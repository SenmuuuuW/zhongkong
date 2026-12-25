// 账本（lib/ledger.mjs）、报表 byTask/taskOther、系统检查、CLI 和接口测试
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { api, fixture, lines } from './fixture.mjs';

const at = (day, hour = 0, minute = 0, second = 0) => +new Date(2025, 5, day, hour, minute, second);
const iso = (ms) => new Date(ms).toISOString();
const user = (timestamp, content, more = {}) => ({ type: 'user', timestamp, message: { content }, ...more });
const toolBash = (id, command) => ({ type: 'tool_use', id, name: 'Bash', input: { command } });
const assistant = (timestamp, id, content, usage, more = {}) => ({
  type: 'assistant',
  timestamp,
  message: { id, model: 'claude-opus-5-5', content, ...(usage !== undefined ? { usage } : {}) },
  ...more,
});

async function setup(t) {
  const f = await fixture(t);
  const mod = (name) => import(pathToFileURL(path.join(f.home, 'lib', name + '.mjs')));
  return {
    ...f,
    L: await mod('ledger'),
    FD: await mod('finance-data'),
    F: await mod('finance'),
    Health: await mod('health'),
  };
}

function writeTranscript(f, session, project, rows, { hookTime = rows[0]?.timestamp, fileName = session + '.jsonl', emitHook = true } = {}) {
  const file = path.join(f.root, fileName);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, lines(...rows) + '\n');
  if (emitHook) f.C.appendEvent({ event: 'start', session, project, transcript: file, t: hookTime });
  return file;
}

function saveTasks(f, project, list, next) {
  const tasks = list.map((t) => ({ who: 'pm', status: 'todo', after: [], note: '', jobs: [], ...t }));
  const maxNum = tasks.reduce((m, t) => Math.max(m, Number(t.id.slice(1)) || 0), 0);
  f.C.saveTasks(project, { project, next: next ?? maxNum + 1, tasks }, 'user');
}

function saveJob(f, job, ...logRows) {
  f.C.saveJob({ status: 'done', mode: 'write', ...job });
  if (logRows.length) fs.writeFileSync(f.C.jobLog(job.id), lines(...logRows) + '\n');
}

function collectFiles(dir) {
  const out = [];
  if (!fs.existsSync(dir)) return out;
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...collectFiles(full));
    else out.push(full);
  }
  return out;
}

test('归属三档、点名平分余数给第一件、整轮无任务记 none、heredoc 剥离、子任务与无任务号外派推算', async (t) => {
  const f = await setup(t);
  saveTasks(f, '甲', [
    { id: 't1', title: '任务一' },
    { id: 't2', title: '任务二' },
    { id: 't3', title: '任务三' },
  ]);

  // 纯函数验证 heredoc 各种写法和 here-string
  const stripped = f.L.stripHeredocs([
    "zk role 后端大师 . - --task t1 <<'EOF'",
    '参考 t2 和 t3，单号 cx-0101-010101-abcd',
    'EOF',
    'zk role 后端大师 . - --task t2 <<EOF',
    '这里提到的 t3 不算',
    'EOF',
    'cat <<-END',
    '\t缩进正文里的 t3 不算',
    '\tEND',
    "cat <<<'t3' && zk task done t3",
  ].join('\n'));
  assert.match(stripped, /--task t1/);
  assert.match(stripped, /--task t2/);
  assert.match(stripped, /zk task done t3/);
  assert.doesNotMatch(stripped, /参考 t2|这里提到|缩进正文|cx-0101-010101-abcd/);

  const substStripped = f.L.stripHeredocs([
    'zk role 后端大师 . - "$(cat <<\'EOF\'',
    '正文里提到 t2 和 cx-0101-010101-abcd',
    'EOF',
    ')" --task t1',
  ].join('\n'));
  assert.deepEqual(
    f.L.extractCommandRefs(substStripped, { sessionProject: '甲', hasTask: (p, id) => p === '甲' && /^t[123]$/.test(id) }),
    [{ project: '甲', task: 't1' }],
  );

  const sid = 'sess-attr-01';
  const file = writeTranscript(f, sid, '甲', [
    user(at(2, 1), '第一轮开始'),
    assistant(at(2, 1, 1), 'm1', [], { input_tokens: 10, output_tokens: 0 }),
    assistant(at(2, 1, 2), 'm2', [toolBash('tu1', "zk role 后端大师 . - --task t1 <<'EOF'\n参考 t2 和 t3，单号 cx-0101-010101-abcd\nEOF")], { input_tokens: 20, output_tokens: 0 }),
    assistant(at(2, 1, 3), 'm3', [], { input_tokens: 30, output_tokens: 0 }),
    assistant(at(2, 1, 4), 'm4', [toolBash('tu2', 'zk task done t2 && zk task set t3 --status doing')], { input_tokens: 10, output_tokens: 0 }),
    assistant(at(2, 1, 5), 'm5', [toolBash('tu3', 'zk task list')], { input_tokens: 7, output_tokens: 0 }),
    user(at(2, 2), '第二轮问进度'),
    assistant(at(2, 2, 1), 'm6', [toolBash('tu4', 'zk status')], { input_tokens: 100, output_tokens: 0 }),
  ]);
  const subDir = path.join(file.slice(0, -6), 'subagents');
  fs.mkdirSync(subDir, { recursive: true });
  fs.writeFileSync(
    path.join(subDir, 'agent-1.jsonl'),
    lines(assistant(at(2, 1, 6), 'sub1', [], { input_tokens: 5, output_tokens: 0 }, { isSidechain: true })) + '\n',
  );
  // 无任务号外派：started 在 m3 后、m4 前，继承 m3 的归属（t1），Codex input 扣掉 cached
  saveJob(f, {
    id: 'cx-unlinked',
    kind: 'codex',
    project: '甲',
    session: sid,
    taskId: null,
    started: iso(at(2, 1, 3, 30)),
    ended: iso(at(2, 1, 4)),
    usage: { input: 20, cached: 5, output: 10 },
  });

  const res = await f.L.syncLedger({ now: at(3, 8) });
  assert.equal(res.skipped, false);
  assert.deepEqual(res.errors, []);

  const ledger = f.L.readTaskLedger('甲');
  assert.deepEqual(ledger.tasks.t1, {
    total: 85, cached: 5,
    parts: { main: 60, first: 25, review: 0, redo: 0, failed: 0 },
    engines: { claude: 60, codex: 25, gemini: 0, deepseek: 0 },
    inferred: 40, jobs: 1, unmetered: 0, running: 0,
  });
  assert.deepEqual(ledger.tasks.t2, {
    total: 12, cached: 0,
    parts: { main: 12, first: 0, review: 0, redo: 0, failed: 0 },
    engines: { claude: 12, codex: 0, gemini: 0, deepseek: 0 },
    inferred: 7, jobs: 0, unmetered: 0, running: 0,
  });
  assert.deepEqual(ledger.tasks.t3, {
    total: 10, cached: 0,
    parts: { main: 10, first: 0, review: 0, redo: 0, failed: 0 },
    engines: { claude: 10, codex: 0, gemini: 0, deepseek: 0 },
    inferred: 5, jobs: 0, unmetered: 0, running: 0,
  });

  const idx = f.L.loadReportIndex();
  assert.equal(idx.byId.get('m1').tier, 'inferred');
  assert.equal(idx.byId.get('m2').tier, 'direct');
  assert.equal(idx.byId.get('m3').tier, 'inferred');
  assert.equal(idx.byId.get('m4').tier, 'direct');
  assert.equal(idx.byId.get('m5').tier, 'inferred');
  assert.equal(idx.byId.get('sub1').tier, 'inferred');
  assert.equal(idx.byId.get('m6').tier, 'none');
  assert.equal(idx.jobAttrs.get('cx-unlinked').tier, 'inferred');
});

test('任务号认项目三级：--project、对话所在项目、cwd（含 link）；两项目都有 t1 不认错', async (t) => {
  const f = await setup(t);
  const proj2Dir = path.join(f.root, 'zhongkong2.0');
  const linkedCodeDir = path.join(f.root, '_zhongkong');
  const proj1Home = path.join(f.root, 'linked-proj');
  for (const d of [proj2Dir, linkedCodeDir, proj1Home]) fs.mkdirSync(d, { recursive: true });
  f.C.writeJSON(path.join(proj1Home, f.C.PROJECT_META), { link: linkedCodeDir });

  saveTasks(f, 'zhongkong2.0', [{ id: 't1', title: '二点零 t1' }]);
  saveTasks(f, 'linked-proj', [{ id: 't1', title: '一一一 t1' }, { id: 't146', title: '一一一 t146' }]);

  assert.equal(f.C.projectOf(linkedCodeDir), 'linked-proj');

  writeTranscript(f, 'sess-3tier', 'zhongkong2.0', [
    user(at(2, 1), '轮一'),
    assistant(at(2, 1, 1), 'r1', [toolBash('a1', 'zk task done t146')], { input_tokens: 10, output_tokens: 0 }, { cwd: linkedCodeDir }),
    user(at(2, 2), '轮二'),
    assistant(at(2, 2, 1), 'r2', [toolBash('a2', 'zk task done t1')], { input_tokens: 20, output_tokens: 0 }, { cwd: linkedCodeDir }),
    user(at(2, 3), '轮三'),
    assistant(at(2, 3, 1), 'r3', [toolBash('a3', 'zk task done t1 --project linked-proj')], { input_tokens: 30, output_tokens: 0 }, { cwd: linkedCodeDir }),
    user(at(2, 4), '轮四'),
    assistant(at(2, 4, 1), 'r4', [toolBash('a4', 'zk task done t999')], { input_tokens: 40, output_tokens: 0 }, { cwd: linkedCodeDir }),
    user(at(2, 5), '轮五'),
    assistant(at(2, 5, 1), 'r5', [toolBash('a5', 'zk task done t146 --project zhongkong2.0')], { input_tokens: 50, output_tokens: 0 }, { cwd: linkedCodeDir }),
    user(at(2, 6), '轮六：对话停在自己的目录，命令里先 cd 过去'),
    assistant(at(2, 6, 1), 'r6', [toolBash('a6', `cd ${linkedCodeDir} && git status && zk task done t146`)], { input_tokens: 3, output_tokens: 0 }, { cwd: proj2Dir }),
  ]);

  await f.L.syncLedger({ now: at(3, 8) });
  const l2 = f.L.readTaskLedger('zhongkong2.0');
  const l1 = f.L.readTaskLedger('linked-proj');
  assert.deepEqual(Object.keys(l2.tasks), ['t1']);
  assert.equal(l2.tasks.t1.total, 20);
  assert.deepEqual(Object.keys(l1.tasks).sort(), ['t1', 't146']);
  assert.equal(l1.tasks.t1.total, 30);
  assert.equal(l1.tasks.t146.total, 13);
});

test('分两次 sync 与一次 sync 结果完全一致（含中文按字节定位、跨次同一消息合并、轮次续算）', async (t) => {
  const two = await setup(t);
  const one = await setup(t);
  const tasks = [{ id: 't1', title: '任务一' }, { id: 't2', title: '任务二' }];
  saveTasks(two, '甲', tasks);
  saveTasks(one, '甲', tasks);

  const stage1 = [
    user(at(2, 1), '你好世界，这是一段包含中文的第一轮提问。'),
    assistant(at(2, 1, 1), 'm1', [toolBash('tu1', 'zk task done t1')], { input_tokens: 10, output_tokens: 1 }),
  ];
  const stage2 = [
    assistant(at(2, 1, 2), 'm1', [toolBash('tu2', 'zk task done t2')], { input_tokens: 10, output_tokens: 9 }),
    assistant(at(2, 1, 3), 'm2', [], { input_tokens: 5, output_tokens: 0 }),
    user(at(2, 2), '第二轮中文提问继续干活'),
    assistant(at(2, 2, 1), 'm3', [toolBash('tu3', 'zk task done t1')], { input_tokens: 8, output_tokens: 0 }),
  ];

  const fTwo = writeTranscript(two, 'sess-inc', '甲', stage1);
  await two.L.syncLedger({ now: at(2, 1, 5) });
  fs.appendFileSync(fTwo, lines(...stage2) + '\n');
  await two.L.syncLedger({ now: at(3, 8) });

  const fOne = writeTranscript(one, 'sess-inc', '甲', [...stage1, ...stage2]);
  await one.L.syncLedger({ now: at(3, 8) });

  assert.equal(two.H.claudeTranscript(fTwo).turns.length, 2);
  assert.deepEqual(two.L.readTaskLedger('甲').tasks, one.L.readTaskLedger('甲').tasks);
  assert.deepEqual(two.L.readTaskLedger('甲').tasks.t1, {
    total: 21, cached: 0,
    parts: { main: 21, first: 0, review: 0, redo: 0, failed: 0 },
    engines: { claude: 21, codex: 0, gemini: 0, deepseek: 0 },
    inferred: 3, jobs: 0, unmetered: 0, running: 0,
  });
  assert.deepEqual(two.L.readTaskLedger('甲').tasks.t2, {
    total: 11, cached: 0,
    parts: { main: 11, first: 0, review: 0, redo: 0, failed: 0 },
    engines: { claude: 11, codex: 0, gemini: 0, deepseek: 0 },
    inferred: 2, jobs: 0, unmetered: 0, running: 0,
  });

  // 额外验证停在「第二轮刚发 user、还没有 assistant」之后再增量读，不会串回第一轮
  const fTurnBreak = writeTranscript(two, 'sess-turn-break', '甲', [
    user(at(2, 3), '中文轮一'),
    assistant(at(2, 3, 1), 'tb1', [toolBash('tbt1', 'zk task done t1')], { input_tokens: 4, output_tokens: 0 }),
    user(at(2, 4), '中文轮二刚发出'),
  ]);
  await two.L.syncLedger({ now: at(2, 4, 1) });
  fs.appendFileSync(fTurnBreak, lines(assistant(at(2, 4, 2), 'tb2', [], { input_tokens: 9, output_tokens: 0 })) + '\n');
  await two.L.syncLedger({ now: at(3, 8) });
  const raw = two.L.readAllRawEntries().entries;
  assert.equal(raw.get('tb1').turn, 1);
  assert.equal(raw.get('tb2').turn, 2);
  assert.equal(two.L.loadReportIndex().byId.get('tb2').tier, 'none');
});

test('分叉对话不多算、重跑两遍不变、写到一半的行下次补上、文件变短重读不多算', async (t) => {
  const f = await setup(t);
  saveTasks(f, '甲', [{ id: 't1', title: '分叉测试' }]);

  const shared = [
    user(at(2, 1), '共同第一轮'),
    assistant(at(2, 1, 1), 'orig-m1', [toolBash('u1', 'zk task done t1')], { input_tokens: 10, output_tokens: 0 }),
    assistant(at(2, 1, 2), 'orig-m2', [], { input_tokens: 20, output_tokens: 0 }),
  ];
  const forkExtra = [
    assistant(at(2, 2, 1), 'fork-m3', [toolBash('u3', 'zk task done t1')], { input_tokens: 5, output_tokens: 0 }),
  ];
  // 故意先写分叉对话的钩子事件，再写原对话的，验证按最早钩子时间排序
  const forkFile = writeTranscript(f, 'sess-fork', '甲', [...shared, ...forkExtra], { hookTime: at(2, 2) });
  const origFile = writeTranscript(f, 'sess-orig', '甲', shared, { hookTime: at(2, 1) });
  for (const [base, name] of [[origFile, 'agent-orig.jsonl'], [forkFile, 'agent-copy.jsonl']]) {
    const dir = path.join(base.slice(0, -6), 'subagents');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, name), lines(assistant(at(2, 1, 3), 'sub-shared', [], { input_tokens: 6, output_tokens: 0 }, { isSidechain: true })) + '\n');
  }

  const r1 = await f.L.syncLedger({ now: at(3, 8) });
  assert.deepEqual(r1.errors, []);
  // 10 + 20 + 6 (orig) + 5 (fork) = 41
  assert.equal(f.L.readTaskLedger('甲').tasks.t1.total, 41);

  // 跑两遍数字不变、不重复追加
  const r2 = await f.L.syncLedger({ now: at(3, 8, 1) });
  assert.equal(r2.appended, 0);
  assert.equal(f.L.readTaskLedger('甲').tasks.t1.total, 41);

  // 写到一半的行：本次不报错、不写入；补全后下次记上
  const halfA = '{"type":"assistant","timestamp":' + at(2, 3) + ',"message":{"id":"fork-m4","model":"claude-opus-5-5","usage":{"input_tokens":15,"output_tok';
  const halfB = 'ens":5},"content":[{"type":"tool_use","id":"u4","name":"Bash","input":{"command":"zk task done t1"}}]}}';
  fs.appendFileSync(forkFile, halfA);
  const rHalf = await f.L.syncLedger({ now: at(3, 8, 2) });
  assert.deepEqual(rHalf.errors, []);
  assert.equal(f.L.readTaskLedger('甲').tasks.t1.total, 41);

  fs.appendFileSync(forkFile, halfB + '\n');
  await f.L.syncLedger({ now: at(3, 8, 3) });
  assert.equal(f.L.readTaskLedger('甲').tasks.t1.total, 61);

  // 文件变短（截断重写）：从头重读，靠去重保证不多算
  fs.appendFileSync(forkFile, lines(assistant(at(2, 3, 1), 'fork-m5', [toolBash('u5', 'zk task done t1')], { input_tokens: 10, output_tokens: 0 })) + '\n');
  await f.L.syncLedger({ now: at(3, 8, 4) });
  assert.equal(f.L.readTaskLedger('甲').tasks.t1.total, 71);

  fs.writeFileSync(forkFile, lines(shared[0], ...forkExtra) + '\n');
  const rShort = await f.L.syncLedger({ now: at(3, 8, 5) });
  assert.equal(rShort.appended, 0);
  assert.equal(f.L.readTaskLedger('甲').tasks.t1.total, 71);
});

test('五段判断、jobMetering 续接去重、Codex 扣缓存、无计量与运行中统计', async (t) => {
  const f = await setup(t);
  saveTasks(f, '甲', [{ id: 't1', title: '五段综合' }]);

  saveJob(f, { id: 'cx-review', kind: 'codex', mode: 'review', status: 'failed', project: '甲', taskId: 't1', started: iso(at(2, 1)), ended: iso(at(2, 1, 1)), usage: { input: 50, cached: 20, output: 10, thinking: 3 } });
  saveJob(f, { id: 'gm-fail', kind: 'gemini', mode: 'write', status: 'failed', parent: 'cx-first', project: '甲', taskId: 't1', started: iso(at(2, 2)), ended: iso(at(2, 2, 1)), usage: { input: 15, cached: 30, output: 5, thinking: 2 } });
  saveJob(f, { id: 'cx-lost', kind: 'codex', mode: 'write', status: 'lost', project: '甲', taskId: 't1', started: iso(at(2, 3)), ended: iso(at(2, 3, 1)), usage: { input: 10, cached: 0, output: 2 } });
  saveJob(f, { id: 'cc-redo', kind: 'claude', mode: 'write', status: 'done', substituteFor: 'cx-first', project: '甲', taskId: 't1', started: iso(at(2, 4)), ended: iso(at(2, 4, 1)), usage: { input: 8, cached: 4, output: 4 } });
  // Codex 续接累计值：依赖 H.jobMetering 扣掉上一单
  saveJob(
    f,
    { id: 'cx-first', kind: 'codex', mode: 'write', status: 'done', sessionId: 'sess-cx-1', project: '甲', taskId: 't1', started: iso(at(2, 5)), ended: iso(at(2, 5, 10)) },
    { type: 'turn.completed', timestamp: at(2, 5, 10), usage: { input_tokens: 40, cached_input_tokens: 10, output_tokens: 5 } },
  );
  saveJob(
    f,
    { id: 'cx-resumed', kind: 'codex', mode: 'write', status: 'done', parent: 'cx-first', sessionId: 'sess-cx-1', resumeSession: 'sess-cx-1', project: '甲', taskId: 't1', started: iso(at(2, 6)), ended: iso(at(2, 6, 10)) },
    { type: 'turn.completed', timestamp: at(2, 6, 10), usage: { input_tokens: 60, cached_input_tokens: 15, output_tokens: 10 } },
  );
  saveJob(f, { id: 'gm-unmetered', kind: 'gemini', mode: 'copy', status: 'done', project: '甲', taskId: 't1', started: iso(at(2, 7)), ended: iso(at(2, 7, 1)) });
  saveJob(f, { id: 'cx-running', kind: 'codex', mode: 'write', status: 'running', project: '甲', taskId: 't1', started: iso(at(2, 8)) });

  await f.L.syncLedger({ now: at(3, 8) });
  const c = f.L.readTaskLedger('甲').tasks.t1;
  assert.deepEqual(c, {
    total: 139,
    cached: 69,
    parts: { main: 0, first: 35, review: 40, redo: 32, failed: 32 },
    engines: { claude: 12, codex: 107, gemini: 20, deepseek: 0 },
    inferred: 0,
    jobs: 7,
    unmetered: 1,
    running: 1,
  });
  const sum = (o) => Object.values(o).reduce((a, b) => a + b, 0);
  assert.equal(c.total, sum(c.parts));
  assert.equal(c.total, sum(c.engines));
});

test('报表 byTask / taskOther 对账与缺失或过期账本不加字段', async (t) => {
  const f = await setup(t);
  saveTasks(f, '甲', Array.from({ length: 10 }, (_, i) => ({ id: 't' + (i + 1), title: '第' + (i + 1) + '件' })));
  for (let i = 1; i <= 10; i++) {
    saveJob(f, {
      id: 'cc-t' + i,
      kind: 'claude',
      project: '甲',
      taskId: 't' + i,
      started: iso(at(2, 1)),
      ended: iso(at(2, 1, 5)),
      usage: { input: i * 10, output: 0 },
    });
  }
  const mt = path.join(f.C.STATE, 'meetings', 'mt-0602-020000-1111');
  fs.mkdirSync(mt, { recursive: true });
  f.C.writeJSON(path.join(mt, 'meta.json'), {
    started: iso(at(2, 2)),
    ended: iso(at(2, 2, 10)),
    project: '甲',
    seats: [{ engine: 'codex', calls: 1, usage: { input: 25, cached: 5, output: 0 } }],
  });
  saveJob(f, {
    id: 'cx-fin',
    kind: 'codex',
    source: 'finance',
    project: null,
    started: iso(at(2, 3)),
    ended: iso(at(2, 3, 5)),
    usage: { input: 15, cached: 0, output: 0 },
  });
  writeTranscript(f, 'sess-none', '甲', [
    user(at(2, 4), '随便聊聊'),
    assistant(at(2, 4, 1), 'n1', [], { input_tokens: 12, output_tokens: 3 }),
  ]);

  // 账本还没建好：不加 byTask 和 taskOther
  const rMissing = f.FD.computeReport('daily', at(2));
  assert.equal('byTask' in rMissing, false);
  assert.equal('taskOther' in rMissing, false);

  // 最近一次 sync 早于这一期结束时间（at(3, 0)）：不加 byTask 和 taskOther
  await f.L.syncLedger({ now: at(2, 12) });
  const rOld = f.FD.computeReport('daily', at(2));
  assert.equal('byTask' in rOld, false);
  assert.equal('taskOther' in rOld, false);

  // 账本覆盖到结束时间之后：精确对账
  await f.L.syncLedger({ now: at(3, 8) });
  const r = f.FD.computeReport('daily', at(2));
  assert.equal(r.numbers.total, 600);
  assert.equal(r.byTask.length, 8);
  assert.deepEqual(r.byTask.map((x) => [x.task, x.title, x.total]), [
    ['t10', '第10件', 100], ['t9', '第9件', 90], ['t8', '第8件', 80], ['t7', '第7件', 70],
    ['t6', '第6件', 60], ['t5', '第5件', 50], ['t4', '第4件', 40], ['t3', '第3件', 30],
  ]);
  assert.deepEqual(r.taskOther, { rest: 30, none: 50 });
  const byTaskSum = r.byTask.reduce((s, x) => s + x.total, 0);
  assert.equal(byTaskSum + r.taskOther.rest + r.taskOther.none, r.numbers.total);
});

test('账本文件里搜不到用户原话、命令原文和文件路径', async (t) => {
  const f = await setup(t);
  saveTasks(f, '甲', [{ id: 't1', title: '隐私测试', note: 'SECRET_TASK_NOTE' }]);
  const cwd = path.join(f.root, '甲', 'secret-cwd-folder');
  fs.mkdirSync(cwd, { recursive: true });
  writeTranscript(
    f,
    'sess-priv',
    '甲',
    [
      user(at(2, 1), 'SECRET_USER_PROMPT_绝密用户原话'),
      assistant(
        at(2, 1, 1),
        'p1',
        [toolBash('tu1', "zk role 后端大师 . - --task t1 <<'EOF'\nSECRET_HEREDOC_COMMAND_正文\nEOF")],
        { input_tokens: 10, output_tokens: 5 },
        { cwd },
      ),
    ],
    { fileName: 'secret-transcript-name.jsonl' },
  );

  await f.L.syncLedger({ now: at(3, 8) });
  const files = collectFiles(f.L.LEDGER_DIR);
  assert.ok(files.length >= 3);
  for (const file of files) {
    const content = fs.readFileSync(file, 'utf8');
    assert.doesNotMatch(content, /SECRET_USER_PROMPT_绝密用户原话|SECRET_HEREDOC_COMMAND_正文|SECRET_TASK_NOTE|secret-transcript-name|secret-cwd-folder/, file);
  }
});

test('接口、CLI（外派不能 sync 但能看）与系统检查（过期 / 格式不对）', async (t) => {
  const f = await setup(t);
  saveTasks(f, '甲', [{ id: 't1', title: '接口任务' }]);
  const request = await api(f);

  // 未算过、项目不存在
  assert.deepEqual(await request('/api/projects/甲/ledger'), { code: 200, body: { updated: null, tasks: {} } });
  assert.equal((await request('/api/projects/不存在/ledger')).code, 404);

  // 未建账本时系统检查不报
  const baseHealth = (now) => f.Health.runHealthCheck({
    now, roles: [], jobs: [], usage: {}, inbox: [], cachedModels: null, getReport: () => ({ status: 'done' }),
  });
  assert.deepEqual(baseHealth(at(3, 8)), []);

  // zk 用法包含 zk ledger
  assert.match(f.zk([]), /zk ledger/);

  writeTranscript(f, 'sess-api', '甲', [
    user(at(2, 1), '开工'),
    assistant(at(2, 1, 1), 'a1', [toolBash('u1', 'zk task done t1')], { input_tokens: 12, output_tokens: 3 }),
  ]);

  // 外派进程（ZK_JOB）不能 sync
  assert.throws(
    () => f.zk(['ledger', 'sync'], undefined, { ZK_JOB: 'cx-test' }),
    (err) => err.status === 1 && /主控/.test(err.stderr || err.message),
  );

  f.zk(['ledger', 'sync']);
  const apiRes = await request('/api/projects/甲/ledger');
  assert.equal(apiRes.code, 200);
  assert.ok(Number.isFinite(apiRes.body.updated));
  assert.equal(apiRes.body.tasks.t1.total, 15);

  // 外派进程（ZK_JOB）能看账本
  const viewOut = f.zk(['ledger', 't1', '--project', '甲'], undefined, { ZK_JOB: 'cx-test' });
  assert.match(viewOut, /合计 15/);

  // 超过 1 天没更新 -> ledger:stale
  const staleNow = apiRes.body.updated + f.L.LEDGER_STALE_MS + 60000;
  const staleProblems = baseHealth(staleNow);
  assert.deepEqual(staleProblems.map((p) => [p.id, p.level, p.cmd]), [['ledger:stale', 'warn', 'zk ledger sync']]);

  // 读到不认识的格式 -> 停在原处、报 ledger:format
  const badFile = writeTranscript(f, 'sess-bad', '甲', [
    user(at(2, 2), '正常'),
    assistant(at(2, 2, 1), 'bad-u', [], { prompt_tokens: 10 }),
  ]);
  const badRes = await f.L.syncLedger({ now: at(3, 9) });
  assert.equal(badRes.errors.length, 1);
  assert.equal(f.L.readAllRawEntries().entries.has('bad-u'), false);
  const fmtProblems = baseHealth(at(3, 9, 1));
  assert.equal(fmtProblems.length, 1);
  assert.equal(fmtProblems[0].id, 'ledger:format');
  assert.equal(fmtProblems[0].level, 'bad');
  assert.equal(fmtProblems[0].cmd, undefined);
  assert.match(fmtProblems[0].title, /有 1 个对话停在读不懂的地方，后面的没记上/);
  assert.match(fmtProblems[0].detail, /sess-bad/);
  assert.ok(fs.existsSync(badFile));
});

test('reportGate：睡过一夜 9 点先同步、同步后出、没到 8 点不拦、满 10 分钟照旧出、无该出报表不拦、未建账本', async (t) => {
  const f = await setup(t);
  const { reportGate, LEDGER_WAIT_MS } = f.L;
  assert.equal(reportGate({ now: at(3, 9), updated: at(2, 23, 30), due: true, waitingSince: null }), 'wait');
  assert.equal(reportGate({ now: at(3, 9, 10), updated: at(3, 9, 5), due: true, waitingSince: at(3, 9) }), 'go');
  assert.equal(reportGate({ now: at(3, 9), updated: at(3, 0), due: true, waitingSince: null }), 'go');
  assert.equal(reportGate({ now: at(3, 7, 59, 59), updated: at(2, 20), due: true, waitingSince: null }), 'go');
  assert.equal(reportGate({ now: at(3, 9) + LEDGER_WAIT_MS - 1, updated: at(2, 23), due: true, waitingSince: at(3, 9) }), 'wait');
  assert.equal(reportGate({ now: at(3, 9) + LEDGER_WAIT_MS, updated: at(2, 23), due: true, waitingSince: at(3, 9) }), 'timeout');
  assert.equal(reportGate({ now: at(3, 9), updated: at(2, 20), due: false, waitingSince: null }), 'go');
  assert.equal(reportGate({ now: at(3, 9), updated: null, due: true, waitingSince: null }), 'wait');
  assert.equal(reportGate({ now: at(3, 9) + LEDGER_WAIT_MS, updated: null, due: true, waitingSince: at(3, 9) }), 'timeout');
});

test('睡过一夜 9 点唤醒：先同步期间不新算报表但已有报表继续推进，同步后出报带 byTask', async (t) => {
  const f = await setup(t);
  saveTasks(f, '甲', [{ id: 't1', title: '日报任务' }]);
  saveJob(f, {
    id: 'cc-old',
    kind: 'claude',
    project: '甲',
    taskId: 't1',
    started: iso(at(1, 10)),
    ended: iso(at(1, 10, 5)),
    usage: { input: 50, output: 0 },
  });
  saveJob(f, {
    id: 'cc-yesterday',
    kind: 'claude',
    project: '甲',
    taskId: 't1',
    started: iso(at(2, 10)),
    ended: iso(at(2, 10, 5)),
    usage: { input: 80, output: 0 },
  });
  // 账本停在昨晚
  await f.L.syncLedger({ now: at(2, 20) });

  // 预先放一份还没推进完的旧日报（2025-06-01），验证等待期间仍会推进
  const oldReport = f.FD.computeReport('daily', at(1), at(3, 9));
  oldReport.status = 'computing';
  oldReport.jobs = oldReport.jobs || { cfo: null, copy: null };
  fs.mkdirSync(path.join(f.F.financeDir, 'daily'), { recursive: true });
  f.C.writeJSON(f.FD.reportFile('daily', '2025-06-01'), oldReport);

  const dispatched = [];
  const runReports = f.F.reportScheduler((role, id) => {
    dispatched.push([role, id]);
    return { ok: true };
  }, () => {});

  assert.equal(f.F.hasDueReports(at(3, 7, 59)), false);
  assert.equal(f.F.hasDueReports(at(3, 9)), true);
  assert.equal(
    f.L.reportGate({ now: at(3, 9), updated: f.L.ledgerUpdated(), due: f.F.hasDueReports(at(3, 9)), waitingSince: null }),
    'wait',
  );
  // 等待期间：不新算 2025-06-02，但已有 2025-06-01 继续推进
  runReports(at(3, 9), { computeNew: false });
  assert.equal(f.F.getReport('daily', '2025-06-02'), null);
  assert.equal(f.F.getReport('daily', '2025-06-01').status, 'cfo');
  assert.equal(dispatched.length, 1);
  assert.equal(dispatched[0][0], 'cfo');

  // 同步完再判断 → go，新出的日报带 byTask
  await f.L.syncLedger({ now: at(3, 9, 5) });
  assert.equal(
    f.L.reportGate({ now: at(3, 9, 10), updated: f.L.ledgerUpdated(), due: f.F.hasDueReports(at(3, 9, 10)), waitingSince: at(3, 9) }),
    'go',
  );
  runReports(at(3, 9, 10), { computeNew: true });
  const r = f.F.getReport('daily', '2025-06-02');
  assert.ok(r);
  assert.equal(r.numbers.total, 80);
  assert.deepEqual(r.byTask.map((x) => [x.task, x.title, x.total]), [['t1', '日报任务', 80]]);
  assert.deepEqual(r.taskOther, { rest: 0, none: 0 });
  assert.equal(f.F.hasDueReports(at(3, 9, 10)), false);
});

test('同一条消息的两行之间夹 tool_result 的 user 记录，正好在中间切开做两次同步，结果与一次一致', async (t) => {
  const two = await setup(t);
  const one = await setup(t);
  const tasks = [{ id: 't1', title: '任务一' }, { id: 't2', title: '任务二' }];
  saveTasks(two, '甲', tasks);
  saveTasks(one, '甲', tasks);

  const stage1 = [
    user(at(2, 1), '第一轮开始，含中文'),
    assistant(at(2, 1, 1), 'split-m1', [toolBash('tu1', 'zk task done t1')], { input_tokens: 10, output_tokens: 2 }),
    user(at(2, 1, 2), [{ type: 'tool_result', tool_use_id: 'tu1', content: '已完成 t1' }]),
  ];
  const stage2 = [
    assistant(at(2, 1, 3), 'split-m1', [toolBash('tu2', 'zk task done t2')], { input_tokens: 10, output_tokens: 8 }),
    assistant(at(2, 1, 4), 'split-m2', [], { input_tokens: 4, output_tokens: 0 }),
    user(at(2, 2), '第二轮继续'),
    assistant(at(2, 2, 1), 'split-m3', [toolBash('tu3', 'zk task done t1')], { input_tokens: 6, output_tokens: 0 }),
  ];

  const fTwo = writeTranscript(two, 'sess-split-tr', '甲', stage1);
  await two.L.syncLedger({ now: at(2, 1, 2, 500) });
  fs.appendFileSync(fTwo, lines(...stage2) + '\n');
  await two.L.syncLedger({ now: at(3, 8) });

  writeTranscript(one, 'sess-split-tr', '甲', [...stage1, ...stage2]);
  await one.L.syncLedger({ now: at(3, 8) });

  const rawTwo = two.L.readAllRawEntries().entries;
  const rawOne = one.L.readAllRawEntries().entries;
  assert.equal(rawTwo.get('split-m1').turn, 1);
  assert.equal(rawTwo.get('split-m2').turn, 1);
  assert.equal(rawTwo.get('split-m3').turn, 2);
  assert.deepEqual(rawTwo.get('split-m1').refs, [{ project: '甲', task: 't1' }, { project: '甲', task: 't2' }]);
  assert.equal(rawTwo.get('split-m1').turn, rawOne.get('split-m1').turn);
  assert.deepEqual(rawTwo.get('split-m1').refs, rawOne.get('split-m1').refs);
  assert.deepEqual(two.L.readTaskLedger('甲').tasks, one.L.readTaskLedger('甲').tasks);
  assert.deepEqual(two.L.readTaskLedger('甲').tasks.t1, {
    total: 17, cached: 0,
    parts: { main: 17, first: 0, review: 0, redo: 0, failed: 0 },
    engines: { claude: 17, codex: 0, gemini: 0, deepseek: 0 },
    inferred: 2, jobs: 0, unmetered: 0, running: 0,
  });
  assert.deepEqual(two.L.readTaskLedger('甲').tasks.t2, {
    total: 11, cached: 0,
    parts: { main: 11, first: 0, review: 0, redo: 0, failed: 0 },
    engines: { claude: 11, codex: 0, gemini: 0, deepseek: 0 },
    inferred: 2, jobs: 0, unmetered: 0, running: 0,
  });
});

test('停在坏行的文件：把坏行换成同字节长度、修改时间不变的好行后再同步，能重试并补上后续记录、消掉提示', async (t) => {
  const f = await setup(t);
  saveTasks(f, '甲', [{ id: 't1', title: '坏行重试' }]);
  const badRow = lines(assistant(at(2, 2, 1), 'bad-m1', [toolBash('u1', 'zk task done t1')], { prompt_tokens: 10 }));
  const rawGood = lines(assistant(at(2, 2, 1), 'bad-m1', [toolBash('u1', 'zk task done t1')], { input_tokens: 10 }));
  const pad = Buffer.byteLength(badRow) - Buffer.byteLength(rawGood);
  assert.ok(pad >= 0);
  const goodRow = rawGood.slice(0, -1) + ' '.repeat(pad) + '}';
  assert.equal(Buffer.byteLength(goodRow), Buffer.byteLength(badRow));

  const file = writeTranscript(f, 'sess-retry', '甲', [
    user(at(2, 2), '开工'),
    badRow,
    assistant(at(2, 2, 2), 'after-bad', [toolBash('u2', 'zk task done t1')], { input_tokens: 7, output_tokens: 0 }),
  ]);
  const fixed = new Date(Math.floor(at(2, 2, 5) / 1000) * 1000);
  fs.utimesSync(file, fixed, fixed);
  const beforeStat = fs.statSync(file);

  const r1 = await f.L.syncLedger({ now: at(3, 8) });
  assert.equal(r1.errors.length, 1);
  assert.equal(r1.errors[0].session, 'sess-ret');
  assert.equal(f.L.readAllRawEntries().entries.has('bad-m1'), false);
  assert.equal(f.L.readAllRawEntries().entries.has('after-bad'), false);

  const replaced = fs.readFileSync(file, 'utf8').replace(badRow, goodRow);
  fs.writeFileSync(file, replaced);
  fs.utimesSync(file, fixed, fixed);
  const afterStat = fs.statSync(file);
  assert.equal(afterStat.size, beforeStat.size);
  assert.equal(afterStat.mtimeMs, beforeStat.mtimeMs);

  const r2 = await f.L.syncLedger({ now: at(3, 8, 10) });
  assert.deepEqual(r2.errors, []);
  assert.equal(f.L.readTaskLedger('甲').tasks.t1.total, 17);
  const problems = f.Health.runHealthCheck({
    now: at(3, 8, 11), roles: [], jobs: [], usage: {}, inbox: [], cachedModels: null, getReport: () => ({ status: 'done' }),
  });
  assert.deepEqual(problems, []);
});

test('原始账文件末尾是半行时，下次补记先补换行，新条目不粘坏、不丢', async (t) => {
  const f = await setup(t);
  saveTasks(f, '甲', [{ id: 't1', title: '半行测试' }]);
  const file = writeTranscript(f, 'sess-half-ledger', '甲', [
    user(at(2, 1), '开工'),
    assistant(at(2, 1, 1), 'hl-m1', [toolBash('u1', 'zk task done t1')], { input_tokens: 10, output_tokens: 0 }),
  ]);
  await f.L.syncLedger({ now: at(2, 1, 5) });
  const rawFile = f.L.ledgerMonthFile('2025-06');
  fs.appendFileSync(rawFile, '{"v":1,"id":"half-written');

  fs.appendFileSync(file, lines(assistant(at(2, 1, 2), 'hl-m2', [toolBash('u2', 'zk task done t1')], { input_tokens: 20, output_tokens: 0 })) + '\n');
  const r2 = await f.L.syncLedger({ now: at(3, 8) });
  assert.equal(r2.skipped, false);
  const rawEntries = f.L.readAllRawEntries().entries;
  assert.equal(rawEntries.has('hl-m1'), true);
  assert.equal(rawEntries.has('hl-m2'), true);
  assert.equal(f.L.readTaskLedger('甲').tasks.t1.total, 30);
  // 半行没有留成永久的坏行：再同步一次不报格式错误
  assert.deepEqual((await f.L.syncLedger({ now: at(3, 8, 5) })).errors, []);
  assert.doesNotMatch(fs.readFileSync(rawFile, 'utf8'), /half-written/);

  // 末尾是完整的一条、只差换行：留着，不截掉
  fs.writeFileSync(rawFile, fs.readFileSync(rawFile, 'utf8').trimEnd());
  fs.appendFileSync(file, lines(assistant(at(2, 1, 3), 'hl-m3', [toolBash('u3', 'zk task done t1')], { input_tokens: 5, output_tokens: 0 })) + '\n');
  await f.L.syncLedger({ now: at(3, 8, 10) });
  assert.deepEqual((await f.L.syncLedger({ now: at(3, 8, 15) })).errors, []);
  assert.equal(f.L.readTaskLedger('甲').tasks.t1.total, 35);
});

test('命令里认局号：zk run --task 归到任务，局号换成那一局所在的任务，引号和路径里的也认，对不上的和 run-tests 不算', async (t) => {
  const f = await setup(t);
  const run = 'run-0602-090000-ab12';
  saveTasks(f, '甲', [{ id: 't3', title: '摆一局' }]);
  saveJob(f, { id: 'cx-run-1', kind: 'codex', project: '甲', taskId: 't3', run, seat: 'writer', step: 1,
    started: iso(at(2, 1)), ended: iso(at(2, 1, 5)), usage: { input: 20, cached: 5, output: 10 } });
  // 没挂任务的单说不出这一局在哪个任务；后来的单挂到了别的任务，以最早那单为准
  saveJob(f, { id: 'cx-run-0', kind: 'codex', project: '甲', run, started: iso(at(2, 0)), ended: iso(at(2, 0, 5)) });
  saveJob(f, { id: 'cx-run-2', kind: 'codex', project: '甲', taskId: 't9', run, started: iso(at(2, 2)), ended: iso(at(2, 2, 5)) });
  const target = { project: '甲', task: 't3' };
  const knownRuns = f.L.runTargets(f.C.readJobs());
  assert.deepEqual([...knownRuns], [[run, target]]);
  // 工单倒着传进来也一样：自己比开始时间，不靠顺序
  assert.deepEqual([...f.L.runTargets(f.C.readJobs().reverse())], [[run, target]]);

  const ctx = { sessionProject: '甲', hasTask: (p, id) => p === '甲' && id === 't3', knownRuns };
  assert.deepEqual(f.L.extractCommandRefs('zk match --from cx-0602-090000-ab12 写审改', ctx), [{ job: 'cx-0602-090000-ab12' }]);
  for (const command of [
    'zk run 单挑 . - --task t3',
    'zk run 单挑 . - --task=t3',
    `zk run wait ${run}`,
    `zk run wait "${run}"`,
    `zk run wait '${run}'`,
    `zk run wait --id=${run}`,
    `cat state/runs/${run}.json`,
    `cat "state/runs/${run}/log"`,
    `Get-Content state\\runs\\${run}.json`,
    `zk wait ${run}`,
    `zk run show ${run}`,
    // 停一局只认局号，后面误写的 --task 不算
    `zk run stop ${run} --task t9`,
    // 补一份来比的不写 --task，算到单挑那一局的任务
    `zk match --from ${run} 写审改 --max-tokens 100000`,
    // 分号后面的另一段命令也要认
    `echo 好; zk wait ${run}`,
    `cd /tmp;zk run show ${run}`,
  ]) assert.deepEqual(f.L.extractCommandRefs(command, ctx), [target], command);
  for (const command of [
    'zk run wait run-0602-090000-ffff',
    'npm run run-tests',
    'node run-tests.mjs',
    `cat ${run}9`,
    `cat ${run}-old`,
    `cat pre${run}`,
    `echo ${run}`,
    `zk status ${run}`,
    'zk run',
    'zk run on --task t3',
    'zk run show run-0602-090000-ffff --task t3',
    // heredoc 正文里提到的局号不算
    `zk task add "看看" --desc - <<'EOF'\n上一局是 ${run}\nEOF`,
  ]) assert.deepEqual(f.L.extractCommandRefs(command, ctx), [], command);
  assert.deepEqual(f.L.extractCommandRefs(`zk run wait ${run}`, { sessionProject: '甲' }), []);

  // 走一遍同步：账本里存的还是原来的格式（项目加任务），花费归到这一局的任务
  writeTranscript(f, 'sess-run', '甲', [
    user(at(2, 3), '看看这一局'),
    assistant(at(2, 3, 1), 'run-m1', [toolBash('u1', `zk run wait ${run}`)], { input_tokens: 10, output_tokens: 2 }),
  ]);
  assert.deepEqual((await f.L.syncLedger({ now: at(3, 8) })).errors, []);
  assert.deepEqual(f.L.readAllRawEntries().entries.get('run-m1').refs, [target]);
  assert.equal(f.L.readTaskLedger('甲').tasks.t3.parts.main, 12);
});

test('runCost 按局现算：失败、被停、续接、接替、没计量和在跑的都算，Codex 同会话累计不重复，和账本对得上', async (t) => {
  const f = await setup(t);
  saveTasks(f, '甲', [{ id: 't1', title: '摆一局' }]);
  const run = 'run-0602-090000-ab12';
  const writer = { mode: 'write', project: '甲', taskId: 't1', run, seat: 'writer', step: 1, start: 'a'.repeat(40) };
  const reviewer = { mode: 'review', project: '甲', taskId: 't1', run, seat: 'reviewer', step: 2 };
  const S = { kind: 'codex', sessionId: 'sess-run-1' };
  const when = (hour) => ({ started: iso(at(2, hour)), ended: iso(at(2, hour, 10)) });
  // Codex 每次报的都是整个会话的累计值
  const total = (hour, input, cached, output) => ({ type: 'turn.completed', timestamp: at(2, hour, 10),
    usage: { input_tokens: input, cached_input_tokens: cached, output_tokens: output } });

  // 局外的单：同一个会话的前一段，和同一件任务里不属于这一局的
  saveJob(f, { id: 'cx-w0', ...S, project: '甲', ...when(1) }, total(1, 50, 10, 5));
  saveJob(f, { id: 'cc-other', kind: 'claude', project: '甲', run: 'run-0602-090000-ffff', ...when(1), usage: { input: 999, cached: 999, output: 999 } });
  // 第 1 步：接着局外那个会话做，续接失败，再续接被停，最后换人做完
  saveJob(f, { id: 'cx-w1', ...S, ...writer, parent: 'cx-w0', resumeSession: S.sessionId, ...when(2) }, total(2, 150, 50, 15));
  saveJob(f, { id: 'cx-w2', ...S, ...writer, parent: 'cx-w1', resumeSession: S.sessionId, status: 'failed', ...when(3) }, total(3, 210, 70, 30));
  saveJob(f, { id: 'cx-w3', ...S, ...writer, parent: 'cx-w2', resumeSession: S.sessionId, status: 'stopped', ...when(4) }, total(4, 250, 90, 35));
  saveJob(f, { id: 'cc-w4', kind: 'claude', ...writer, substituteFor: 'cx-w3', ...when(5), usage: { input: 8, cached: 4, output: 4 } });
  // 第 2 步：一张没有计量，一张还在跑、日志里已经有一条用量
  saveJob(f, { id: 'gm-r1', kind: 'gemini', ...reviewer, ...when(6) });
  saveJob(f, { id: 'cc-r2', kind: 'claude', ...reviewer, status: 'running', started: iso(at(2, 7)) },
    assistant(at(2, 7, 1), 'r2-m1', [], { input_tokens: 5, cache_read_input_tokens: 7, output_tokens: 3 }));
  // 第 3 步：还在排队
  saveJob(f, { id: 'cx-q', kind: 'codex', ...writer, step: 3, status: 'queued', started: iso(at(2, 8)) });

  const jobs = f.C.readJobs();
  const cost = f.L.runCost(run, jobs);
  assert.deepEqual(cost, {
    fresh: 170, // 70 + 55 + 25 + 12，加在跑的 8
    cached: 91, // 40 + 20 + 20 + 4，加在跑的 7
    jobs: 7, running: 2, unmetered: 1,
    byStep: [
      { step: 1, seat: 'writer', fresh: 162, cached: 84, jobs: 4 },
      { step: 2, seat: 'reviewer', fresh: 8, cached: 7, jobs: 2 },
      { step: 3, seat: 'writer', fresh: 0, cached: 0, jobs: 1 },
    ],
  });
  // 工单换个顺序传进来、不传（自己读）都一样
  assert.deepEqual(f.L.runCost(run, [...jobs].reverse()), cost);
  assert.deepEqual(f.L.runCost(run), cost);
  const none = { fresh: 0, cached: 0, jobs: 0, running: 0, unmetered: 0, byStep: [] };
  assert.deepEqual(f.L.runCost('run-0602-090000-0000', jobs), none);
  assert.deepEqual(f.L.runCost(undefined, jobs), none);

  // 已经结束的那几单，和账本里这件任务的数字一致
  await f.L.syncLedger({ now: at(3, 8) });
  const task = f.L.readTaskLedger('甲').tasks.t1;
  assert.deepEqual([task.total, task.cached, task.jobs, task.running, task.unmetered], [162, 84, 5, 2, 1]);
  // 去掉新字段（等于旧工单），按任务算出来的花费不变
  const { entries } = f.L.readAllRawEntries();
  const old = jobs.map(({ start, run, seat, step, ...job }) => job);
  const byTask = f.L.aggregateTasks(entries, jobs);
  assert.equal(byTask.get('甲').t1.total, 162);
  assert.deepEqual(f.L.aggregateTasks(entries, old), byTask);
});

test('runCost 分步：第 0 步算数，空字符串当成没有，没有第几步、没有位置的固定排最后；中断的单也算', async (t) => {
  const f = await setup(t);
  const run = 'run-0602-090000-ab12';
  const add = (id, more) => saveJob(f, { id, kind: 'claude', project: '甲', run, started: iso(at(2, 1)), ended: iso(at(2, 1, 5)), usage: { input: 1, cached: 0, output: 0 }, ...more });
  add('cc-both-empty', {});
  add('cc-step-blank', { step: '' });
  add('cc-seat-only', { seat: 'writer' });
  add('cc-step-only', { step: 1 });
  add('cc-one', { step: 1, seat: 'writer' });
  add('cc-zero', { step: 0, seat: 'writer' });
  add('cc-lost', { step: 2, seat: 'reviewer', status: 'lost', usage: { input: 5, cached: 2, output: 1 } });
  const cost = f.L.runCost(run);
  assert.deepEqual(cost.byStep, [
    { step: 0, seat: 'writer', fresh: 1, cached: 0, jobs: 1 },
    { step: 1, seat: 'writer', fresh: 1, cached: 0, jobs: 1 },
    { step: 1, seat: null, fresh: 1, cached: 0, jobs: 1 },
    { step: 2, seat: 'reviewer', fresh: 6, cached: 2, jobs: 1 },
    { step: null, seat: 'writer', fresh: 1, cached: 0, jobs: 1 },
    { step: null, seat: null, fresh: 2, cached: 0, jobs: 2 },
  ]);
  assert.deepEqual([cost.fresh, cost.cached, cost.jobs, cost.running, cost.unmetered], [12, 2, 7, 0, 0]);
  assert.deepEqual(f.L.runCost(run, f.C.readJobs().reverse()), cost);
});

test('zk ledger --help / -h / help 在项目外也能打印帮助并以 0 退出', async (t) => {
  const f = await setup(t);
  const cli = path.join(f.home, 'lib', 'zk.mjs');
  for (const args of [['ledger', '--help'], ['ledger', '-h'], ['ledger', 'help'], ['ledger', 't1', '-h'], ['ledger', '--project', '不存在', '--help']]) {
    const out = execFileSync(process.execPath, [cli, ...args], { cwd: f.root, env: f.env, encoding: 'utf8' });
    assert.match(out, /zk ledger \[--project 项目名或目录\]/);
    assert.match(out, /zk ledger sync/);
  }
});
