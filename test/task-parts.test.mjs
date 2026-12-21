import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { samePath } from '../lib/platform.mjs';
import { api, fixture, lines } from './fixture.mjs';

const url = '/api/projects/甲/parts';
const iso = (t) => new Date(t).toISOString();
const role = { id: 'backend', name: '后端大师' };
const tool = (id, name, input = {}) => ({ type: 'tool_use', id, name, input });
const assistant = (timestamp, id, content, input_tokens = 5) => ({
  timestamp, type: 'assistant', message: { id, model: 'model-a', content, usage: { input_tokens } },
});

function tasks(C, n, project = '甲') {
  C.saveTasks(project, { next: n + 1, tasks: Array.from({ length: n }, (_, i) => ({
    id: 't' + (i + 1), title: '工作' + (i + 1), who: 'pm', status: 'todo', after: [], jobs: [],
  })) }, 'user');
}

function save(C, id, start, extra = {}, log = []) {
  const job = { id, kind: 'codex', project: '甲', taskId: 't1', role, mode: 'write', status: 'done',
    started: iso(start), ended: iso(start + 1000), model: 'model-b', ...extra };
  C.saveJob(job);
  if (log.length) fs.writeFileSync(C.jobLog(id), lines(...log) + '\n');
  return job;
}

async function setup(t, n = 1) {
  const f = await fixture(t);
  tasks(f.C, n);
  const L = await import(pathToFileURL(path.join(f.home, 'lib/ledger.mjs')));
  return { ...f, L, request: await api(f) };
}

test('后端搭档写、审查官审、项目经理验收和采纳各一段，详情与任务图一致', async (t) => {
  const { C, L, request } = await setup(t, 2);
  const checks = [
    { kind: 'run', cmd: 'node --test', code: 1, ms: 100, at: iso(4000), tail: '错误详情' },
    { kind: 'run', cmd: 'node --test', code: 0, ms: 200, at: iso(5000) },
  ];
  C.saveRoles(C.loadRoles().map((r) => r.main ? { ...r, name: '统筹' } : r));
  save(C, 'gm-write', 500, { kind: 'gemini', role: { id: 'partner', name: '后端搭档' }, actualModel: 'actual',
    checks, changes: [' M lib/a.mjs', '?? lib/b.mjs'], outcome: 'adopted', summary: '第一行\n第二行', usage: { input: 40, output: 3 } });
  save(C, 'cc-review', 1800, { mode: 'review', kind: 'claude', role: { id: 'reviewer', name: '审查官' }, round: 2,
    mustFix: 0, suggestions: 3, summary: '测'.repeat(101), usage: { input: 8, cached: 10, output: 2 } });
  C.appendEvent({ t: 6000, event: 'adopt', project: '甲', job: 'gm-write' });
  await L.syncLedger();
  const { body, code } = await request(url + '/t1');
  assert.equal(code, 200);
  assert.equal(body.taskId, 't1');
  const { parts, people, cost, detail } = body;
  assert.deepEqual(parts.map((p) => [p.part, p.key]), [
    ['write', 'gm-write'], ['review', 'cc-review'], ['check', 'main:check:gm-write'], ['merge', 'main:merge:gm-write'],
  ]);
  assert.deepEqual(parts.map((p) => p.mode), ['write', 'review', null, null]);
  assert.ok(parts.every((p) => p.coveringName === null));
  assert.equal(parts[3].unchecked, undefined);
  assert.equal(parts[0].model, 'actual');
  assert.equal(parts[0].summary, '第一行');
  assert.equal(parts[0].changes, 2);
  assert.equal(parts[1].summary.length, 90);
  assert.equal(parts[1].round, 2);
  assert.equal(parts[1].suggestions, 3);
  assert.deepEqual([parts[2].started, parts[2].ended, parts[2].ms], [3900, 5000, 300]);
  assert.equal(parts[2].status, 'done');
  assert.deepEqual([parts[2].runs, parts[2].failed], [2, 1]);
  assert.deepEqual(people, [
    { who: 'main', name: '统筹', engine: 'claude', parts: ['check', 'merge'], ms: 300, approxMs: 0, tokens: null, jobs: 0 },
    { who: 'partner', name: '后端搭档', engine: 'gemini', parts: ['write'], ms: 1000, approxMs: 0, tokens: 43, jobs: 1 },
    { who: 'reviewer', name: '审查官', engine: 'claude', parts: ['review'], ms: 1000, approxMs: 0, tokens: 10, jobs: 1 },
  ]);
  assert.deepEqual(cost, L.readTaskLedger('甲').tasks.t1);
  assert.equal(people.reduce((n, p) => n + p.tokens, 0), cost.total);
  assert.deepEqual(detail[parts[2].key].checks, detail['gm-write'].checks);
  assert.deepEqual(detail['gm-write'].checks.map((c) => c.ok), [false, true]);
  assert.doesNotMatch(JSON.stringify(body), /错误详情|第二行/);
  const graph = (await request(url)).body;
  assert.ok(Number.isFinite(graph.updated));
  assert.deepEqual(graph.tasks, { t1: { parts, people } });
  assert.deepEqual((await request(url + '/t2')).body.parts, []);
  assert.equal((await request(url + '/t2')).body.cost, null);
  assert.equal((await request(url + '/t3')).code, 404);
});

test('同任务续接、累计用量、重试和接替，失败的原单保留，异项目同号不混入', async (t) => {
  const { C, request, root } = await setup(t, 3);
  fs.mkdirSync(path.join(root, '乙'));
  tasks(C, 1, '乙');
  save(C, 'cx-first', 1000, { sessionId: 's', fromProject: '乙', usage: { input: 30, cached: 10, output: 1 } });
  save(C, 'cx-next', 3000, { parent: 'cx-first', followRound: 1, sessionId: 's', resumeSession: 's', targetProject: '乙',
    usage: { input: 52, cached: 20, output: 6 }, status: 'lost', retriedBy: 'cx-again' });
  save(C, 'cx-again', 5000, { parent: 'cx-next', autoRetry: true, status: 'failed', retriedBy: 'cx-net' });
  save(C, 'cx-net', 7000, { parent: 'cx-again', netRetryCount: 1, status: 'failed', substitutedBy: 'gm-sub' });
  save(C, 'gm-sub', 9000, { kind: 'gemini', substituteFor: 'cx-net', coveringFor: 'codex', netRetryCount: 1,
    usage: { input: 7, cached: 3, output: 2 }, outcome: 'discarded' });
  C.appendEvent({ t: 12000, event: 'discard', project: '甲', job: 'gm-sub' });
  save(C, 'cx-away', 0, { project: '乙', fromProject: '甲', targetProject: '甲' });
  C.appendEvent({ event: 'adopt', t: 13000, project: '乙', fromProject: '甲', job: 'cx-away' });
  save(C, 'cx-other', 13000, { taskId: 't2', parent: 'cx-first', followRound: 2 });
  save(C, 'cx-old', 14000, { taskId: 't9' });
  save(C, 'cx-unlinked', 15000, { taskId: null });
  save(C, 'cx-plan', 16000, { source: 'task-plan' });
  const { tasks: graph } = (await request(url)).body;
  assert.deepEqual(Object.keys(graph), ['t1', 't2']);
  const { parts, people } = graph.t1;
  assert.deepEqual(parts.map((p) => [p.part, p.status]), [
    ['write', 'done'], ['rework', 'lost'], ['retry', 'failed'], ['retry', 'failed'], ['cover', 'done'], ['discard', 'done'],
  ]);
  assert.equal(parts[1].round, 1);
  assert.equal(parts[1].tokens, 17);
  assert.equal(parts[4].parent, 'cx-net');
  assert.equal(parts[4].coveringFor, 'backend');
  assert.equal(parts[4].coveringName, '后端大师');
  assert.deepEqual(parts.map((p) => p.mode), ['write', 'write', 'write', 'write', 'write', null]);
  assert.deepEqual(people[1], { who: 'backend', name: '后端大师', engine: 'codex', parts: ['write', 'rework', 'retry'],
    ms: 4000, approxMs: 0, jobs: 4, tokens: 38 });
  assert.deepEqual(people[2], { who: 'temp', name: '小时工', engine: 'gemini', parts: ['cover'],
    ms: 1000, approxMs: 0, jobs: 1, tokens: 9 });
  assert.equal(graph.t2.parts[0].part, 'write');
  const other = (await request('/api/projects/乙/parts/t1')).body;
  assert.deepEqual(other.parts.map((p) => p.key), ['cx-away', 'main:merge:cx-away']);
  tasks(C, 1);
  assert.deepEqual(Object.keys((await request(url)).body.tasks), ['t1']);
});

test('合审三件任务的未挂单按账本分摊用量，整单计时，直接挂单不重复', async (t) => {
  const { C, L, request, root, zk } = await setup(t, 3);
  const transcript = path.join(root, 'dialog.jsonl');
  fs.writeFileSync(transcript, lines(
    { type: 'user', timestamp: 100, message: { content: '合审' } },
    assistant(200, 'group', [tool('cmd', 'Bash', { command: 'zk task done t1 && zk task done t2 && zk task done t3' })], 9),
  ) + '\n');
  C.appendEvent({ event: 'start', session: 's1', project: '甲', transcript, t: 100 });
  save(C, 'cx-direct', 100, { usage: { input: 4 } });
  save(C, 'cx-shared', 300, { session: 's1', taskId: null, role: { id: 'reviewer', name: '审查官' },
    mode: 'review', round: 1, usage: { input: 35, cached: 3 } });
  assert.deepEqual(Object.keys((await request(url)).body.tasks), ['t1']);
  await L.syncLedger();
  const graph = (await request(url)).body.tasks;
  const ids = ['t1', 't2', 't3'];
  for (const id of ids) {
    const { parts, people, cost, detail } = (await request(url + '/' + id)).body;
    assert.deepEqual(graph[id], { parts, people });
    const tokens = id === 't1' ? 12 : 10;
    assert.equal(cost.parts.review, tokens);
    const shared = parts.find((p) => p.key === 'cx-shared');
    assert.deepEqual([shared.part, shared.inferred, shared.shared, shared.tokens, shared.ms],
      ['review', true, ids.filter((other) => other !== id), tokens, 1000]);
    assert.equal(detail[shared.key].tools, null);
    const reviewer = people.find((p) => p.who === 'reviewer');
    assert.deepEqual([reviewer.jobs, reviewer.ms, reviewer.tokens], [1, 1000, tokens]);
  }
  assert.deepEqual(graph.t1.parts.map((p) => p.key), ['cx-direct', 'cx-shared']);
  assert.equal(graph.t1.parts[0].inferred, undefined);
  assert.equal(graph.t1.parts[0].shared, undefined);
  assert.match(zk(['parts', 't1']), /第 1 轮审查（和 t2、t3 一起） · 1 秒 · 12/);
  fs.appendFileSync(transcript, lines(assistant(500, 'single', [tool('next', 'Bash', { command: 'zk task done t2' })])) + '\n');
  save(C, 'cx-single', 600, { taskId: null, session: 's1', usage: { input: 7 } });
  await L.syncLedger();
  const single = (await request(url)).body.tasks.t2.parts.at(-1);
  assert.deepEqual([single.key, single.inferred, single.shared, single.tokens], ['cx-single', true, undefined, 7]);
});

test('保留轮数、紧急会议后接着做不计返工，自动重试和没记轮数的旧单沿用原分类', async (t) => {
  const { C, request, zk } = await setup(t);
  save(C, 'cx-first', 1000, { followRound: 0, networkError: true });
  save(C, 'cx-keep', 3000, { parent: 'cx-first', followRound: 0 });
  save(C, 'cx-fix', 5000, { parent: 'cx-keep', followRound: 1, retriedBy: 'cx-auto' });
  save(C, 'cx-auto', 7000, { parent: 'cx-fix', followRound: 1, autoRetry: true });
  save(C, 'cx-keep2', 9000, { parent: 'cx-auto', followRound: 1 });
  save(C, 'cx-old', 11000, { parent: 'cx-keep2' });
  save(C, 'cx-old2', 13000, { parent: 'cx-old', followRound: 0 });
  save(C, 'cx-review', 15000, { mode: 'review', round: 2 });
  save(C, 'cx-meeting', 17000, { parent: 'cx-review', mode: 'review', round: 2, resumedFromMeeting: 'm1', netRetryCount: 1 });
  const { parts } = (await request(url)).body.tasks.t1;
  assert.deepEqual(parts.map((p) => [p.part, p.round]), [
    ['write', null], ['resume', null], ['rework', 1], ['retry', null], ['resume', null],
    ['rework', null], ['rework', null], ['review', 2], ['resume', null],
  ]);
  assert.equal(parts.at(-1).mode, 'review');
  assert.match(zk(['parts', 't1']), /写代码、接着做、第 1 次返工、重试/);
});

test('改过名的小时工接替、返工、重试归同一人，保留工单上的原职位名和工作方式', async (t) => {
  const { C, request, zk } = await setup(t);
  C.saveRoles(C.loadRoles().map((r) => r.id === 'temp' ? { ...r, name: '临时搭档' } : r));
  const cover = { kind: 'claude', coveringFor: 'codex', role: { id: 'backend', name: '原后端' } };
  save(C, 'cc-cover', 1000, cover);
  save(C, 'cc-fix', 3000, { ...cover, parent: 'cc-cover', followRound: 1 });
  save(C, 'cc-retry', 5000, { ...cover, parent: 'cc-fix', autoRetry: true });
  const review = { mode: 'review', role: { id: 'reviewer', name: '原审查' }, round: 2 };
  save(C, 'cx-review', 7000, { ...review, status: 'failed', substitutedBy: 'gm-review' });
  save(C, 'gm-review', 9000, { ...review, kind: 'gemini', substituteFor: 'cx-review' });
  const { parts, people } = (await request(url + '/t1')).body;
  assert.deepEqual(parts.map((p) => [p.who, p.part, p.mode, p.coveringFor, p.coveringName]), [
    ['temp', 'cover', 'write', 'backend', '原后端'],
    ['temp', 'rework', 'write', 'backend', '原后端'],
    ['temp', 'retry', 'write', 'backend', '原后端'],
    ['reviewer', 'review', 'review', null, null],
    ['temp', 'cover', 'review', 'reviewer', '原审查'],
  ]);
  assert.equal(parts[4].round, 2);
  assert.ok(parts.filter((p) => p.who === 'temp').every((p) => p.name === '临时搭档'));
  assert.deepEqual(people[0], { who: 'temp', name: '临时搭档', engine: 'gemini', parts: ['cover', 'rework', 'retry'],
    ms: 4000, approxMs: 0, jobs: 4, tokens: null });
  assert.match(zk(['parts', 't1']), /临时搭档接替原后端、第 1 次返工、重试、临时搭档接替原审查/);
});

test('兼任职位按进行中的时间分段，用户只记改状态，轮换过的事件仍在，缓存随追加更新', async (t) => {
  const { C, request, zk } = await setup(t);
  const event = (t, who, status, by, more = {}) => C.appendEvent({ event: 'task', t, project: '甲', taskId: 't1', who, status, by, ...more });
  event(500, 'editor', 'todo', 'user', { action: 'add' });
  event(1000, 'editor', 'doing', 'claude');
  event(2000, 'editor', 'doing', 'user', { fields: ['title'] });
  fs.renameSync(C.EVENTS, path.join(C.STATE, 'events-202501010000.jsonl'));
  event(3000, 'temp', 'doing', 'claude');
  event(5000, 'reviewer', 'doing', 'zk');
  event(6000, 'reviewer', 'done', 'user', { fields: ['status'] });
  event(7000, 'reviewer', 'done', 'user', { action: 'freeze' });
  event(8000, 'claude', 'doing', 'claude');
  const first = (await request(url)).body.tasks.t1;
  assert.deepEqual(first.parts.map((p) => [p.part, p.started, p.ended]), [
    ['direct', 1000, 3000], ['direct', 3000, 5000], ['accept', 6000, 6000], ['direct', 8000, null],
  ]);
  assert.equal(first.parts.at(-1).status, 'running');
  assert.ok(first.parts.at(-1).ms > 0);
  assert.deepEqual(first.parts.filter((p) => p.part === 'direct').map((p) => [p.who, p.approx, p.as, p.asName]), [
    ['main', true, 'editor', '主编'], ['main', true, 'temp', '小时工'], ['main', true, 'claude', '项目经理'],
  ]);
  assert.ok(first.parts.every((p) => p.mode === null));
  assert.equal(first.people[0].ms, 0);
  assert.equal(first.people[0].approxMs, first.parts.at(-1).ms + 4000);
  assert.equal(first.people[1].who, 'user');
  assert.equal(first.people[1].approxMs, 0);
  event(9000, 'claude', 'done', 'claude');
  const next = (await request(url)).body.tasks.t1;
  assert.equal(next.people[0].ms, 0);
  assert.equal(next.people[0].approxMs, 5000);
  assert.match(zk(['parts', 't1']), /标为进行中约 5 秒/);
  save(C, 'cx-check', 10000, { checks: [{ kind: 'run', cmd: 'node --test', code: 0, ms: 850, at: iso(14000) }] });
  const pm = (await request(url + '/t1')).body.people[0];
  assert.deepEqual([pm.ms, pm.approxMs], [850, 5000]);
  assert.deepEqual(next.parts.map((p) => p.key), first.parts.map((p) => p.key));
});

test('项目经理切换工具后，过去和现在兼任职位的分段都用当前工具', async (t) => {
  const { C, request } = await setup(t);
  const event = (t, status) => C.appendEvent({ event: 'task', t, project: '甲', taskId: 't1', who: 'editor', status });
  event(1000, 'doing');
  event(2000, 'done');
  for (const engine of ['codex', 'gemini']) {
    C.saveRoles(C.loadRoles().map((r) => r.mode === 'self' ? { ...r, engine } : r));
    if (engine === 'codex') event(3000, 'doing');
    const { parts, people } = (await request(url)).body.tasks.t1;
    assert.deepEqual(parts.map((p) => [p.part, p.as, p.engine, p.status]), [
      ['direct', 'editor', engine, 'done'], ['direct', 'editor', engine, 'running'],
    ]);
    assert.equal(people[0].engine, engine);
  }
});

test('三家工具统一计数，区分错误步骤和失败调用，运行中追加、记录移走、技能证据、文件及验收命令', async (t) => {
  const { C, H, request, project, root } = await setup(t);
  const skill = path.join(C.SKILLS, 'sample', 'SKILL.md');
  fs.mkdirSync(path.dirname(skill), { recursive: true });
  fs.writeFileSync(skill, '---\nname: 示例技能\n---\n');
  const checks = [
    { kind: 'run', cmd: `cd "${project}" && "${path.join(root, 'bin dir', 'node')}" --test ${path.join(project, 'a.mjs')}`, code: 0, at: iso(20) },
    { kind: 'run', cmd: String.raw`"D:\sample dir\node.exe" --test D:\demo\b.mjs`, code: 0, changed: ['a'], at: iso(30) },
    { kind: 'seen', note: '人工检查'.repeat(80), code: 0, at: iso(40) },
  ];
  const item = (id, type, more) => ({ type: 'item.completed', item: { id, type, ...more } });
  const run = item('one', 'command_execution', { command: 'node --test', exit_code: 1 });
  const cx = save(C, 'cx-log', 100, { cwd: project, checks, changes: [' M src/a.js', 'R  b -> c', '?? d'] }, [
    { ...run, type: 'item.started' }, run, item('two', 'command_execution', { command: 'echo ok', exit_code: 0 }),
    item('three', 'file_change', { changes: [{ path: path.join(project, 'src/a.js') }, { path: path.join(root, 'outside') }] }),
    item('four', 'mcp_tool_call', { tool: 'mcp__sample__read' }), { type: 'turn.failed', error: '内部错误' },
  ]);
  const cc = save(C, 'cc-log', 1300, { kind: 'claude', cwd: project, assignedSkills: ['sample'] }, [
    assistant(1300, 'a', [tool('a1', 'Read', { file_path: skill }), tool('a2', 'PowerShell', { command: 'echo ok' }),
      tool('a3', 'Skill', { skill: 'simple' }), tool('a4', 'Write', { file_path: path.join(project, 'b.mjs') })]),
    { type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'a2', is_error: true, content: '内部错误' }] } },
  ]);
  C.saveJob({ ...cc, ...H.jobStats(cc) });
  const step = (step_index, tool_name, state = 'DONE') => ({ event: 'step_update', step_update: { step_index, tool_name, state, step_type: 'tool' } });
  const gm = save(C, 'gm-live', 2600, { kind: 'gemini', cwd: project, status: 'running', ended: null }, [
    step(1, 'view_file', 'ACTIVE'), step(1, 'view_file'), step(2, 'search_web'), step(3, 'read_url_content', 'ERROR'),
    step(4, 'grep_search'), step(5, 'find_by_name'), step(6, 'write_to_file'),
    { step_update: { step_index: 7, step_type: 'agent_response', state: 'ERROR' } },
  ]);
  save(C, 'cx-missing', 3900, { toolCount: 19, changes: Array.from({ length: 55 }, (_, i) => '?? dir/' + i) });
  const read = t.mock.method(fs, 'readFileSync');
  const graph = (await request(url)).body.tasks.t1;
  assert.ok(read.mock.calls.every(({ arguments: [file] }) => !String(file).endsWith('.log')));
  read.mock.restore();
  assert.equal(graph.parts.find((p) => p.key === gm.id).toolCount, null);
  const { parts, detail } = (await request(url + '/t1')).body;
  for (const job of [cx, cc, gm]) {
    const data = detail[job.id], count = data.tools.reduce((sum, x) => sum + x.n, 0);
    assert.equal(count, H.jobStats(job).toolCount);
    assert.equal(count, parts.find((p) => p.key === job.id).toolCount);
  }
  assert.equal(detail[cx.id].steps, 5);
  assert.deepEqual(detail[cx.id].tools, [
    { tool: 'Bash', n: 2, errors: 1 }, { tool: 'Edit', n: 1, errors: 0 }, { tool: 'mcp__sample__read', n: 1, errors: 0 },
  ]);
  assert.deepEqual(detail[cx.id].files, [path.join('src', 'a.js'), 'c', 'd']);
  assert.deepEqual(detail[cx.id].checks, [
    { kind: 'run', cmd: 'node --test a.mjs', ok: true, t: 20 },
    { kind: 'run', cmd: 'node.exe --test b.mjs', ok: false, t: 30 },
    { kind: 'seen', cmd: '人工检查'.repeat(30), ok: true, t: 40 },
  ]);
  assert.deepEqual(detail[cc.id].files, ['b.mjs']);
  assert.match(detail[cc.id].skills[0].evidence, /SKILL.md/);
  assert.deepEqual(parts.find((p) => p.key === cc.id).skills[0], { id: 'sample', name: '示例技能', source: 'library', status: 'used-assigned' });
  assert.deepEqual(detail[cc.id].tools.map((x) => x.tool), ['Read', 'Bash', 'Skill', 'Write']);
  assert.equal(detail[cc.id].tools[1].errors, 1);
  assert.deepEqual(detail[gm.id].tools.map((x) => x.tool), ['Read', 'WebSearch', 'WebFetch', 'Grep', 'Glob', 'Write']);
  assert.equal(detail[gm.id].tools[2].errors, 1);
  assert.equal(detail['cx-missing'].tools, null);
  assert.equal(detail['cx-missing'].files.length, 50);
  fs.appendFileSync(C.jobLog(gm.id), lines(step(8, 'run_command')) + '\n');
  fs.renameSync(C.jobLog(cc.id), C.jobLog(cc.id) + '.old');
  const next = (await request(url + '/t1')).body;
  assert.equal(next.detail[gm.id].tools.at(-1).tool, 'Bash');
  assert.equal(next.detail[cc.id].tools, null);
  assert.deepEqual(next.detail[cc.id].skills, detail[cc.id].skills);
  assert.equal(C.getJob(gm.id).status, 'running');
});

test('Antigravity 合并相同工具，用 Path 识别改动文件，失败步骤不列文件', async (t) => {
  const { C, request, project } = await setup(t);
  const step = (step_index, tool_name, file, state = 'DONE') => ({
    event: 'step_update', step_update: { step_index, tool_name, state, step_type: 'tool',
      tool_info: { parameters: file ? { Path: path.join(project, file) } : {} } },
  });
  save(C, 'gm-files', 1000, { kind: 'gemini', cwd: project }, [
    step(1, 'edit_file', 'old.js', 'ACTIVE'), step(1, 'edit_file', 'old.js'),
    step(2, 'write_file', 'new.js'), step(3, 'edit_file', 'failed.js', 'ERROR'),
    step(4, 'update_steps'), step(5, 'list_dir'), step(6, 'find_by_name'),
    step(7, 'invoke_subagent'), step(8, 'manage_subagents'),
  ]);
  const { parts, detail } = (await request(url + '/t1')).body;
  const { files, tools } = detail['gm-files'];
  assert.deepEqual(files, ['old.js', 'new.js']);
  assert.deepEqual(tools.map(({ tool, n, errors }) => [tool, n, errors]), [
    ['Edit', 2, 1], ['Glob', 2, 0], ['Write', 1, 0], ['TodoWrite', 1, 0], ['Agent', 1, 0], ['manage_subagents', 1, 0],
  ]);
  assert.equal(parts[0].toolCount, 8);
});

test('验收按最后一份副本和每条命令的最新结果判断，人工核对可通过，跳过验收仅在采纳时标记', async (t) => {
  const { C, request } = await setup(t);
  const run = (cmd, code, tree = 'current') => ({ kind: 'run', cmd, code, tree });
  const cases = [
    [[run('a', 0, 'old'), run('b', 1)], 'failed', 1],
    [[run('a', 0), run('a', 1)], 'failed', 1],
    [[run('a', 1), run('b', 0), run('a', 1)], 'done', 2],
    [[run('a', 1), { ...run('b', 0), changed: ['x'] }], 'failed', 2],
    [[{ kind: 'seen', note: '已核对', tree: 'current', code: 0 }, run('a', 1)], 'done', 1],
  ];
  for (const [i, [checks]] of cases.entries()) {
    save(C, 'cx-' + i, i * 3000, { checks: checks.map((c, j) => ({ ...c, at: iso(i * 3000 + 1500 + j) })) });
  }
  save(C, 'cx-skip', 18000, { unchecked: '人工判断可以合并', outcome: 'adopted' });
  C.appendEvent({ t: 20000, event: 'adopt', project: '甲', job: 'cx-skip' });
  const { parts } = (await request(url)).body.tasks.t1;
  assert.deepEqual(parts.filter((p) => p.part === 'check').map((p) => [p.status, p.runs, p.failed]),
    cases.map(([checks, status, failed]) => [status, checks.length, failed]));
  assert.deepEqual(parts.filter((p) => p.unchecked).map((p) => [p.key, p.unchecked]), [['main:merge:cx-skip', true]]);
  assert.doesNotMatch(JSON.stringify(parts), /人工判断可以合并/);
});

test('更换验收命令后通过，仍保留失败次数，账本同步后移走运行记录仍可查用量', async (t) => {
  const { C, L, request } = await setup(t);
  const checks = [
    { kind: 'run', cmd: 'node --test', code: 1, at: iso(3000) },
    { kind: 'run', cmd: 'node --check a.js', code: 0, at: iso(4000) },
  ];
  save(C, 'cx-log', 1000, { checks }, [{ type: 'turn.completed', usage: { input_tokens: 18, cached_input_tokens: 9, output_tokens: 4 } }]);
  const before = (await request(url + '/t1')).body;
  assert.deepEqual([before.parts[1].status, before.parts[1].runs, before.parts[1].failed], ['done', 2, 1]);
  assert.equal(before.parts[0].tokens, 13);
  await L.syncLedger();
  fs.renameSync(C.jobLog('cx-log'), C.jobLog('cx-log') + '.old');
  const after = (await request(url + '/t1')).body;
  assert.equal(after.detail['cx-log'].tools, null);
  assert.equal(after.cost.total, 13);
  assert.equal(after.parts[0].tokens, after.cost.total);
});

test('账本逐消息去重，技能、工具和用量沿用同轮归属，不记录提示、命令、技能文件路径', async (t) => {
  const { C, L, request, root } = await setup(t, 3);
  const transcript = path.join(root, 'dialog.jsonl');
  const skill = path.join(C.SKILLS, 'one', 'SKILL.md');
  fs.mkdirSync(path.dirname(skill), { recursive: true });
  fs.writeFileSync(skill, '---\nname: 技能甲\n---\n内容保密');
  const user = (timestamp) => ({ type: 'user', timestamp, message: { content: '提问保密' } });
  const bash = (id, command) => tool(id, 'Bash', { command });
  const read = tool('r', 'Read', { file_path: skill });
  fs.writeFileSync(transcript, lines(
    user(100), assistant(200, 'a', [read, tool('use', 'Skill', { skill: 'helper' })], 4),
    assistant(210, 'a', [read, tool('edit', 'Edit', { file_path: skill, new_string: '内容保密' })], 6),
    assistant(300, 'b', [bash('b1', 'zk task done t1'), bash('b2', 'echo 命令保密')], 10),
    assistant(400, 'c', [tool('m', 'mcp__demo__get')], 2),
    assistant(500, 'd', [tool('d1', 'PowerShell', { command: 'zk task done t2' })], 7),
    assistant(600, 'e', [bash('e1', `cat "${skill}"`)], 3),
    user(700), assistant(800, 'f', [bash('f1', 'zk parts t1'), tool('f2', 'WebSearch')], 99),
  ) + '\n');
  C.appendEvent({ event: 'start', session: 's1', project: '甲', transcript, t: 100 });
  C.appendEvent({ event: 'task', project: '甲', taskId: 't1', who: 'pm', status: 'doing', t: 150 });
  C.appendEvent({ event: 'task', project: '甲', taskId: 't1', who: 'pm', status: 'done', t: 300 });
  const first = await L.syncLedger();
  assert.equal(first.appended, 6);
  const { entries } = L.readAllRawEntries();
  assert.deepEqual(entries.get('a').tools, [{ tool: 'Read', n: 1 }, { tool: 'Skill', n: 1 }, { tool: 'Edit', n: 1 }]);
  assert.deepEqual(entries.get('b').tools, [{ tool: 'Bash', n: 2 }]);
  const one = (await request(url + '/t1')).body, two = (await request(url + '/t2')).body;
  assert.deepEqual(one.main, {
    tokens: 18, inferred: 8, turns: 1, toolsSince: 210,
    tools: [{ tool: 'Bash', n: 2 }, { tool: 'Read', n: 1 }, { tool: 'Skill', n: 1 }, { tool: 'Edit', n: 1 }, { tool: 'mcp__demo__get', n: 1 }],
    skills: [{ name: '技能甲', source: 'library' }, { name: 'helper', source: 'builtin' }],
  });
  assert.deepEqual(two.main, { tokens: 10, inferred: 3, turns: 1, toolsSince: 500,
    tools: [{ tool: 'Bash', n: 2 }], skills: [{ name: '技能甲', source: 'library' }] });
  assert.equal(one.main.tokens, one.cost.parts.main);
  assert.equal(one.people[0].tokens, one.main.tokens);
  assert.equal((await request(url)).body.tasks.t1.people[0].tokens, one.main.tokens);
  assert.equal(two.main.inferred, two.cost.inferred);
  assert.equal((await L.syncLedger()).appended, 0);
  for (const file of [L.ledgerMonthFile(L.monthKey(100)), L.taskLedgerFile('甲')]) {
    const raw = fs.readFileSync(file, 'utf8');
    assert.doesNotMatch(raw, /保密|SKILL\.md|zk task|zk parts|dialog\.jsonl/);
    assert.ok(!raw.includes(root));
  }
  // 增量重读最后一个消息的首行，同 id 新增工具要覆盖，不能重复累计。
  fs.appendFileSync(transcript, lines(assistant(800, 'f', [bash('f3', 'zk task done t3')], 99)) + '\n');
  await L.syncLedger();
  assert.deepEqual((await request(url + '/t3')).body.main.tools, [{ tool: 'Bash', n: 2 }, { tool: 'WebSearch', n: 1 }]);
  fs.appendFileSync(transcript, lines(assistant(800, 'f', [tool('f4', 'Grep')], 99)) + '\n');
  assert.equal((await L.syncLedger()).appended, 1);
  assert.equal((await request(url + '/t3')).body.main.tools.at(-1).tool, 'Grep');
});

test('工具参数误填为数组或数字时，账本照常同步，保留调用次数并继续推进游标', async (t) => {
  const { C, H, L, root } = await setup(t, 2);
  const transcript = path.join(root, 'dialog.jsonl');
  fs.writeFileSync(transcript, lines(
    { type: 'user', timestamp: 100, message: { content: '开始' } },
    assistant(200, 'bad', [
      tool('r1', 'Read', { file_path: ['SKILL.md'] }), tool('r2', 'Read', { file_path: 42 }),
      tool('s', 'Skill', { skill: ['wrong'] }), tool('b', 'Bash', { command: ['zk task done t2'] }),
    ]),
    assistant(300, 'good', [tool('ok', 'Bash', { command: 'zk task done t1' })]),
  ) + '\n');
  C.appendEvent({ event: 'start', session: 's1', project: '甲', transcript, t: 100 });
  const sync = await L.syncLedger();
  assert.deepEqual(sync.errors, []);
  assert.equal(sync.appended, 2);
  const bad = L.readAllRawEntries().entries.get('bad');
  assert.deepEqual(bad.tools, [{ tool: 'Read', n: 2 }, { tool: 'Skill', n: 1 }, { tool: 'Bash', n: 1 }]);
  assert.deepEqual(bad.skills, []);
  const { tasks } = L.readTaskLedger('甲');
  assert.equal(tasks.t1.parts.main, 10);
  assert.equal(tasks.t2, undefined);
  assert.equal((await L.syncLedger()).appended, 0);
  assert.equal(H.toolStep('Grep', { pattern: ['abc'] }).text, H.toolStep('Grep', {}).text);
  assert.deepEqual(H.toolStep('Edit', { file_path: 42 }).changed, []);
});

test('旧账用量和轮次保留，缺工具字段给 null，新增有记录的空数组与旧账区分', async (t) => {
  const { L, request } = await setup(t, 2);
  const old = { v: 1, id: 'old', src: 'main', t: 100, project: '甲', session: 'old', turn: 1, engine: 'claude', in: 15,
    refs: [{ project: '甲', task: 't1' }, { project: '甲', task: 't2' }] };
  fs.mkdirSync(L.LEDGER_DIR, { recursive: true });
  const raw = L.ledgerMonthFile(L.monthKey(100));
  fs.writeFileSync(raw, lines(old) + '\n');
  await L.syncLedger();
  assert.deepEqual((await request(url + '/t1')).body.main, {
    tokens: 8, inferred: 0, turns: 1, tools: null, skills: null, toolsSince: null,
  });
  fs.appendFileSync(raw, lines({ ...old, id: 'new', turn: 2, in: 10, t: 300, tools: [], skills: [], refs: [old.refs[0]] }) + '\n');
  await L.syncLedger();
  assert.deepEqual((await request(url + '/t1')).body.main, {
    tokens: 18, inferred: 0, turns: 2, tools: [], skills: [], toolsSince: 300,
  });
  assert.equal((await request(url + '/t2')).body.main.tools, null);
});

test('zk parts 和帮助，读操作允许外派查看，改过名的项目经理、接替职位和三家工具按页面写', async (t) => {
  const { C, zk } = await setup(t);
  C.saveRoles(C.loadRoles().map((r) => r.main ? { ...r, name: '协调员' } : r));
  save(C, 'cx-job', 1000, { status: 'failed', substitutedBy: 'gm-job', usage: { input: 45, cached: 5 } });
  save(C, 'gm-job', 3000, { kind: 'gemini', substituteFor: 'cx-job', coveringFor: 'codex', outcome: 'adopted',
    checks: [{ kind: 'seen', at: iso(5000), ms: 0, code: 0, note: '我看过了' }] });
  C.appendEvent({ event: 'adopt', project: '甲', t: 5100, job: 'gm-job' });
  const out = zk(['parts', 't1', '--project', '甲'], undefined, { ZK_JOB: 'cx-test' });
  assert.equal(out.trim().split(/\r?\n/).length, 3);
  assert.match(out, /协调员（Claude Code） · 验收、采纳 · 0 秒 · 没有用量记录 · 已采纳/);
  assert.match(out, /后端大师（Codex） · 写代码 · 1 秒 · 40 · 失败/);
  assert.match(out, /小时工（Antigravity） · 小时工接替后端大师 · 1 秒 · 没有用量记录 · 已采纳/);
  assert.equal(zk(['parts', 't1']), out);
  assert.match(zk([]), /zk parts/);
  for (const help of ['--help', '-h', 'help']) assert.match(zk(['parts', help, '--project', '不存在']), /zk parts <任务号>.*分工/);
});

test('同名项目重建时，分工剔除任务创建前的工单、账本关联和事件，账本原样保留', async (t) => {
  const { C, L, request } = await setup(t, 2);
  const data = C.loadTasks('甲');
  for (const task of data.tasks) task.created = iso(3000);
  C.saveTasks('甲', data, 'user');
  save(C, 'cx-old', 1000, { usage: { input: 10 } });
  save(C, 'cx-inferred', 2001, { taskId: null });
  save(C, 'cx-new', 3000, { usage: { input: 11 } });
  fs.mkdirSync(L.LEDGER_TASKS, { recursive: true });
  const cost = { parts: { main: 0 }, total: 27 };
  C.writeJSON(L.taskLedgerFile('甲'), { tasks: { t1: cost }, activity: {
    t1: { jobs: { 'cx-old': 10, 'cx-inferred': 6, 'cx-new': 11 } },
    t2: { jobs: { 'cx-inferred': 6 } },
  } });
  const event = (t, taskId, status) => C.appendEvent({ t, event: 'task', taskId, who: 'editor', status, project: '甲', by: 'user' });
  event(500, 't1', 'doing');
  event(1000, 't2', 'done');
  C.appendEvent({ t: 2500, event: 'adopt', project: '甲', job: 'cx-old' });
  event(3000, 't1', 'done');
  C.appendEvent({ t: 4500, event: 'adopt', project: '甲', job: 'cx-new' });
  const graph = (await request(url)).body.tasks;
  const one = (await request(url + '/t1')).body;
  assert.deepEqual(one.parts.map((p) => p.key), ['cx-new', 'user:accept:3000', 'main:merge:cx-new']);
  assert.deepEqual(graph, { t1: { parts: one.parts, people: one.people } });
  assert.deepEqual(one.cost, cost);
  assert.deepEqual((await request(url + '/t2')).body.parts, []);
});

test('文件被占用时跳过这次读取，下一次不改文件也能读到，坏 JSON 不影响其他工单', async (t) => {
  const { C, H, request } = await setup(t);
  save(C, 'cx-busy', 1000);
  fs.writeFileSync(C.jobFile('cx-broken'), '{');
  let reads = 0;
  const original = fs.readFileSync;
  t.mock.method(fs, 'readFileSync', (file, ...args) => {
    if (typeof file === 'string' && samePath(file, C.jobFile('cx-busy')) && ++reads === 1) {
      throw Object.assign(new Error('busy'), { code: 'EBUSY' });
    }
    return original(file, ...args);
  });
  assert.deepEqual((await request(url)).body.tasks, {});
  assert.deepEqual((await request(url)).body.tasks.t1.parts.map((p) => p.key), ['cx-busy']);
  assert.equal((await request(url + '/t1')).body.parts[0].key, 'cx-busy');
  assert.deepEqual(H.eventsWithWorkers([{ job: 'cx-busy' }])[0].role, role);
  assert.equal(reads, 2);
});

test('任务图 150 件、350 单，含 HTTP 序列化和缓存命中，改单后重读', async (t) => {
  const { C, L, request } = await setup(t, 150);
  for (let i = 0; i < 350; i++) {
    const taskId = 't' + (i % 150 + 1);
    save(C, 'cx-' + i, i * 2000, { taskId, task: '工作'.repeat(1000), usage: { input: 12, cached: 3 } });
    C.appendEvent({ t: i * 2000, event: 'task', project: '甲', taskId, status: 'doing', who: 'backend', by: 'zk' });
  }
  const measure = async () => {
    const start = performance.now();
    const { body } = await request(url);
    const ms = performance.now() - start;
    assert.equal(Object.keys(body.tasks).length, 150);
    assert.equal(Object.values(body.tasks).reduce((n, x) => n + x.parts.length, 0), 350);
    return ms;
  };
  fs.mkdirSync(L.LEDGER_TASKS, { recursive: true });
  const ledger = L.taskLedgerFile('甲');
  C.writeJSON(ledger, { tasks: {}, activity: {} });
  const cold = await measure();
  const read = t.mock.method(fs, 'readFileSync');
  const warm = await measure();
  const reads = read.mock.calls.filter(({ arguments: [file] }) => typeof file === 'string' &&
    (samePath(file, ledger) || (file.endsWith('.json') && samePath(path.dirname(file), C.JOBS))));
  read.mock.restore();
  t.diagnostic(`150 件、350 单，首次 ${cold.toFixed(2)} ms，缓存命中 ${warm.toFixed(2)} ms`);
  assert.ok(cold < 1000, `首次 ${cold} ms`);
  assert.equal(reads.length, 0);
  C.updateJob('cx-0', { summary: '缓存失效后可见' });
  assert.equal((await request(url)).body.tasks.t1.parts[0].summary, '缓存失效后可见');
});
