import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { pathToFileURL } from 'node:url';
import { platformName } from '../lib/platform.mjs';
import { api, fixture, lines, until, writeCommand } from './fixture.mjs';

const at = (day, hour = 0, minute = 0) => +new Date(2025, 5, day, hour, minute);
const iso = (ms) => new Date(ms).toISOString();
const pad2 = (n) => String(n).padStart(2, '0');
const WEEKDAYS = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];
const fmtDT = (t) => {
  const d = new Date(t);
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
};
const fmtHM = (t) => {
  const d = new Date(t);
  return `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
};
const fmtDay = (t) => {
  const d = new Date(t);
  return `${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${WEEKDAYS[d.getDay()]}`;
};
const user = (timestamp, content) => ({ type: 'user', timestamp, message: { content } });
const assistant = (timestamp, id, input_tokens, output_tokens, cache_read_input_tokens = 0, cache_creation_input_tokens = 0, thinking_tokens = 0) =>
  ({ type: 'assistant', timestamp, message: { id, usage: { input_tokens, output_tokens, cache_read_input_tokens, cache_creation_input_tokens,
    output_tokens_details: { thinking_tokens } } } });
const cfo = { mood: '平稳', mood_reason: '总用量为 10。', highlights: { overall: '用量为 10。', by_time: '早上有用量。', by_role: '项目经理完成。',
  by_project: '来自甲。', quota: null }, tips: [], joke_angle: { data_point: '项目经理用量为 10。', direction: '财务官早收工。' } };
const copy = { mood: '平稳', headline: '项目经理用得很稳', joke: '财务官可以收起算盘了。', captions: { by_time: '早上开工。', by_role: '项目经理完成。',
  by_project: '来自甲。', quota: null }, tips: [] };

async function setup(t) {
  const f = await fixture(t);
  const module = (name) => import(pathToFileURL(path.join(f.home, 'lib', name + '.mjs')));
  return { ...f, ...await module('finance'), ...await module('finance-data'), ...await module('finance-text') };
}
function transcript(f, session, project, ...rows) {
  const file = path.join(f.root, session + '.jsonl');
  fs.writeFileSync(file, lines(...rows));
  f.C.appendEvent({ event: 'start', session, project, transcript: file, t: rows[0].timestamp });
  return file;
}
function job(f, id, kind, project, role, started, ended, more, ...log) {
  f.C.saveJob({ id, kind, task: id, project, role: { id: role, name: role }, started: iso(started), ended: iso(ended), status: 'done', ...more });
  if (log.length) fs.writeFileSync(f.C.jobLog(id), lines(...log));
}

test('对话没文字时，报表用项目经理的现名标记用量', async (t) => {
  const f = await setup(t);
  transcript(f, 'eeeeeeee-1111', '甲', user(at(2), [{ type: 'image' }]), assistant(at(2, 1), 'a1', 10, 4));
  const label = () => f.computeReport('daily', at(2)).top[0].label;
  assert.equal(label(), '项目经理对话');
  f.C.saveRoles(f.C.loadRoles().map((r) => r.main ? { ...r, name: '小林' } : r));
  assert.equal(label(), '小林对话');
});

test('四种来源跨小时和跨期对账，历史编号、白花、两家额度和周报七桶', async (t) => {
  const f = await setup(t);
  f.config({ claude: { contextWindow: 100 } });
  const sid = 'aaaaaaaa-1111', sid2 = 'bbbbbbbb-2222';
  const msg = assistant(at(2, 1), 'a2', 5, 5, 75);
  const file = transcript(f, sid, '甲', user(at(1, 23), '问甲'), assistant(at(1, 23, 59), 'prev', 7, 2),
    assistant(at(2), 'a1', 10, 4, 3, 2, 1), msg, msg, { type: 'system', subtype: 'compact_boundary', timestamp: at(2, 1, 1) },
    { ...assistant(at(2, 1), 'side', 200, 300), isSidechain: true });
  transcript(f, sid2, '乙', user(at(2), '问乙'), assistant(at(2, 0, 4), 'b1', 4, 6), assistant(at(2, 2), 'b2', 20, 7),
    assistant(at(3), 'next', 47, 3));
  const subdir = path.join(file.slice(0, -6), 'subagents');
  fs.mkdirSync(subdir, { recursive: true });
  const side = { ...assistant(at(2, 1), 's1', 3, 6, 2, 1), isSidechain: true };
  fs.writeFileSync(path.join(subdir, 'agent-1.jsonl'), lines(side, side));
  const cx = (timestamp, input_tokens, cached_input_tokens, output_tokens, reasoning_output_tokens) =>
    ({ type: 'turn.completed', timestamp, usage: { input_tokens, cached_input_tokens, output_tokens, reasoning_output_tokens } });
  job(f, 'cx-fail', 'codex', '甲', '后端', at(1, 23), at(2, 3), { status: 'failed', context: { used: 80, window: 100 } },
    cx(at(2, 1), 60, 40, 14, 4), cx(at(2, 3), 8, 2, 4, 1));
  const gm = (step_index, timestamp, input_tokens, cache_read_tokens, output_tokens) => ({ step_update: {
    step_index, timestamp, step_type: 'agent_response', state: 'DONE', usage: { input_tokens, cache_read_tokens, output_tokens, thinking_tokens: 2 } } });
  const gm2 = gm(2, at(2, 2), 8, 20, 7); // Antigravity 读缓存可以多于本步的新输入
  job(f, 'gm-retry', 'gemini', null, '文案', at(2, 1), at(2, 3), { status: 'stopped', retriedBy: 'gm-new' },
    gm(1, undefined, 16, 6, 5), gm2, gm2, { event: 'result', result: { usage: { input_tokens: 90000 } } });
  job(f, 'cc-advisor', 'claude', '乙', '顾问', at(2, 3), at(2, 5), {},
    assistant(at(2, 4), 'cc1', 8, 6, 5, 2), assistant(at(2, 5), 'cc2', 6, 2, 3),
    { type: 'result', usage: { input_tokens: 20, cache_creation_input_tokens: 2, cache_read_input_tokens: 8, output_tokens: 8 } });
  job(f, 'cx-lost', 'codex', null, '审查', at(2, 7), at(2, 7), { status: 'lost', usage: { input: 9, cached: 1, output: 1 } });
  const meeting = path.join(f.C.STATE, 'meetings', 'mt-0602-060000-aabb');
  fs.mkdirSync(meeting, { recursive: true });
  f.C.writeJSON(path.join(meeting, 'meta.json'), { started: iso(at(2, 6)), ended: iso(at(3)), project: '乙', seats: [
    { engine: 'codex', calls: 2, usage: { input: 28, cached: 8, output: 8 } },
    { engine: 'gemini', calls: 1, usage: { input: 10, cached: 7, output: 3, thinking: 1 } }] });
  fs.mkdirSync(f.financeDir);
  const labels = { shortLabel: '5 小时', longLabel: '7 天' };
  const snapshot = { at: at(2, 0, 30), short: 25, long: 49, shortResetsAt: at(2, 5), longResetsAt: at(9), ...labels };
  fs.writeFileSync(f.quotaFile, lines({ t: at(2), claude: { five: 65, seven: 15 }, codex: { short: 99, long: 99, ...labels } }, // 旧采样没有数据时间：不画
    { t: at(2, 1), claude: null, codex: { ...snapshot, at: at(1, 23, 50), short: 10 } }, // 数据时间在前一天
    { t: at(2, 2), claude: null, codex: snapshot }, { t: at(2, 3), claude: null, codex: snapshot }, // 同一份快照只画一次
    { t: at(2, 5), claude: { five: 23, seven: 19 }, codex: null },
    { t: at(2, 6), claude: null, codex: { ...snapshot, at: at(2, 5, 30), short: 90, long: 60, longLabel: '每周' } }, // 5 小时窗口已过重置时间
    { t: at(3), claude: { five: 100, seven: 100 } }));

  const r = f.computeReport('daily', at(2));
  assert.deepEqual(r.numbers, { total: 233, cached: 172, cacheRate: 172 / 327, prevTotal: 9, ctxHigh: 2, compacted: 1,
    waste: 89, wasteCount: 3, calls: 15, financeTotal: 0 });
  const hours = [[26, 0, 0], [20, 34, 21], [27, 0, 15], [6, 10, 0], [16, 0, 0], [8, 0, 0], [0, 28, 13], [0, 9, 0]];
  assert.deepEqual(r.series, Array.from({ length: 24 }, (_, h) => {
    const [claude, codex, gemini] = hours[h] || [0, 0, 0];
    return { t: at(2, h), claude, codex, gemini, deepseek: 0 };
  }));
  const roles = [['pm', '项目经理', 'claude', 63], ['后端', '后端', 'codex', 44], ['meeting', '紧急会议', null, 41],
    ['文案', '文案', 'gemini', 36], ['顾问', '顾问', 'claude', 30], ['subtask', '子任务', 'claude', 10], ['审查', '审查', 'codex', 9]];
  assert.deepEqual(r.byRole, roles.map(([id, name, engine, total]) => ({ id, name, engine, total })));
  assert.deepEqual(r.byProject, [{ name: '乙', total: 108 }, { name: '甲', total: 80 }, { name: null, total: 45 }]);
  const topJob = (ref, total, engine, role) => ({ ref, kind: 'job', label: ref, total, engine, role });
  const turn = (session, label, total) => ({ ref: 'cl-' + session.slice(0, 8) + '-1', kind: 'turn', session, turn: 1, label, total, engine: 'claude', role: 'pm' });
  assert.deepEqual(r.top, [topJob('cx-fail', 44, 'codex', '后端'), turn(sid2, '问乙', 37), topJob('gm-retry', 36, 'gemini', '文案'),
    topJob('cc-advisor', 30, 'claude', '顾问'), turn(sid, '问甲', 26)]);
  assert.deepEqual(r.wasteItems, [['cx-fail', 44, 'failed'], ['gm-retry', 36, 'retried'], ['cx-lost', 9, 'lost']]
    .map(([ref, total, reason]) => ({ ref, kind: 'job', label: ref, total, reason })));
  assert.deepEqual(r.quota, {
    claude: { samples: [{ t: at(2), five: 65, seven: 15 }, { t: at(2, 5), five: 23, seven: 19 }],
      peakFive: 65, peakSeven: 19, fiveResets: [], sevenResets: [] },
    codex: { samples: [{ t: at(2, 0, 30), short: 25, long: 49 }, { t: at(2, 5, 30), short: null, long: 60 }],
      peakShort: 25, peakLong: 60, shortLabel: '5 小时', longLabel: '每周', shortResets: [at(2, 5)], longResets: [] },
    gemini: { total: 49 },
  });
  const week = f.computeReport('weekly', at(2));
  assert.deepEqual(week.series.map(({ t, claude, codex, gemini }) => [t, claude + codex + gemini]),
    [233, 50, 0, 0, 0, 0, 0].map((v, i) => [at(2 + i), v]));
  assert.equal(week.numbers.prevTotal, 9);
  assert.equal(week.numbers.total, 283);
});

test('08:00 出报，经真实职位入口派两次（模型拿不到原话、提醒照样按编号跳转），重启接续、通知和事件去重，两个接口读同一档案', async (t) => {
  const f = await setup(t);
  const { C } = f;
  const request = await api(f);
  const server = await import(pathToFileURL(path.join(f.home, 'app/server.mjs')));
  C.writeJSON(path.join(f.project, C.PROJECT_META), { code: f.home });
  assert.equal(C.projectOf(f.financeDir), '甲', '代码目录本来会被归到项目，报表派活要显式留空');
  // 提醒指向一项失败的外派任务：模型只拿到它的编号，页面按编号在本地报表里找回原文跳到历史
  const cfoTip = { ...cfo, tips: [{ fact: '一项外派任务失败。', action: '先看失败原因。', ref_id: 'cx-secret' }] };
  const copyTip = { ...copy, tips: [{ text: '有一项失败了，先看原因。', ref_id: 'cx-secret' }] };
  // 让日报的财务官任务跨过第二次 08:00 检查，确认重启前后两期都按顺序写。
  const releaseCfo = path.join(f.home, 'release-cfo');
  fs.writeFileSync(releaseCfo, '');
  const codex = writeCommand(path.join(f.home, 'fake-codex.mjs'), `const fs = require('node:fs'), args = process.argv.slice(2);
const prompt = args.at(-1) === '-' ? fs.readFileSync(0, 'utf8') : args.at(-1);
const kind = JSON.parse(prompt.split('\\n本期数据\\n')[1]).kind;
fs.writeFileSync('cfo-args-' + kind + '.json', JSON.stringify(args));
fs.writeFileSync('cfo-prompt-' + kind + '.txt', prompt);
fs.writeFileSync(args[args.indexOf('-o')+1], ${JSON.stringify(JSON.stringify(cfoTip))});
console.log(JSON.stringify({type:'turn.completed',usage:{input_tokens:4}}));
const release = ${JSON.stringify(releaseCfo)};
const watcher = fs.watch(release, () => watcher.close());
if (fs.readFileSync(release, 'utf8') === 'go') watcher.close();`);
  const gemini = writeCommand(path.join(f.home, 'fake-gemini.mjs'), `const fs = require('node:fs'), args = process.argv.slice(2);
const prompt = args.includes('--input-format') ? JSON.parse(fs.readFileSync(0, 'utf8').trim()).message.content : args[args.indexOf('-p') + 1];
const kind = JSON.parse(prompt.split('\\n本期数据\\n')[1]).kind;
fs.writeFileSync('copy-args-' + kind + '.json', JSON.stringify(args));
fs.writeFileSync('copy-prompt-' + kind + '.txt', prompt);
console.log(JSON.stringify({event:'result',result:{response:${JSON.stringify(JSON.stringify(copyTip))}}}));`);
  f.config({ codex: { command: codex }, gemini: { command: gemini } });
  transcript(f, 'ssssssss', '甲', user(at(2, 9), '机密原话：甲方报价'), assistant(at(2, 9), 'a', 6, 4));
  job(f, 'cx-secret', 'codex', '甲', '后端', at(2, 10), at(2, 11), { task: '机密任务：改合同', status: 'failed', usage: { input: 5, output: 1 } });
  const notices = [], stages = [];
  const dispatch = (role, id, prompt) => {
    const { kind, id: period } = JSON.parse(prompt.split('\n本期数据\n')[1]);
    const stage = f.getReport(kind, period);
    stages.push([kind, stage.status, stage.jobs[stage.status]]);
    assert.equal(stage.jobs[stage.status], id, '派出之前编号已在磁盘');
    return server.dispatchReport(role, id, prompt);
  };
  const scheduler = () => f.reportScheduler(dispatch, (...msg) => notices.push(msg));
  let tick = scheduler();
  tick(at(3, 7, 59));
  assert.deepEqual(f.listReports('daily'), []);
  assert.deepEqual(f.listReports('7d'), []);
  tick(at(3, 8));
  const read = () => f.getReport('daily', '2025-06-02');
  const read7d = () => f.getReport('7d', '2025-05-27');
  const daily = read();
  assert.equal(daily.status, 'cfo');
  assert.equal(daily.numbers.prevTotal, 0, '前一天先补出了休市的报表');
  assert.equal(read7d().status, 'cfo', '每天同时算出最近 7 天报告的数字');
  assert.deepEqual(f.listReports('weekly'), [], '不再生成周报');
  tick(at(3, 8));
  assert.deepEqual([read().status, read7d().status], ['cfo', 'cfo'], '财务官仍在运行，重复检查应停在原阶段');
  assert.equal(read7d().jobs.cfo, null);
  fs.writeFileSync(releaseCfo, 'go');
  assert.ok(await until(() => C.getJob(daily.jobs.cfo)?.status === 'done'));
  tick = scheduler();
  tick(at(3, 8, 1));
  const text = read();
  assert.equal(text.status, 'copy');
  assert.deepEqual(text.cfo, cfoTip);
  assert.equal(read7d().jobs.cfo, null);
  assert.ok(await until(() => C.getJob(text.jobs.copy)?.status === 'done'));
  tick = scheduler();
  tick(at(3, 8, 2));
  const recent = read7d();
  assert.equal(read().status, 'done');
  assert.ok(await until(() => C.getJob(recent.jobs.cfo)?.status === 'done'));
  tick(at(3, 8, 3));
  const recentText = read7d();
  assert.equal(recentText.status, 'copy');
  assert.deepEqual(recentText.cfo, cfoTip);
  assert.ok(await until(() => C.getJob(recentText.jobs.copy)?.status === 'done'));
  scheduler()(at(3, 8, 4));
  scheduler()(at(3, 8, 5));
  assert.deepEqual(stages, [
    ['daily', 'cfo', daily.jobs.cfo], ['daily', 'copy', text.jobs.copy],
    ['7d', 'cfo', recent.jobs.cfo], ['7d', 'copy', recentText.jobs.copy],
  ]);
  assert.equal(C.readJobs().length, 5);
  for (const [key, id] of Object.entries(text.jobs)) {
    const j = C.getJob(id);
    assert.equal(j.source, 'finance');
    // 页面、历史和通知取派活单第一行当任务名，不能是给模型的说明
    assert.match(j.task.split('\n')[0], /^写日报（.+）的(要点|文字)$/);
    assert.match(j.summary, /^写好了日报（.+）的(要点|文字)$/);
    assert.equal(j.project, null);
    assert.equal(j.cwd, f.financeDir);
    assert.equal(j.role.id, key === 'cfo' ? 'cfo' : 'copywriter');
  }
  for (const [key, id] of Object.entries(recentText.jobs)) {
    const j = C.getJob(id);
    assert.equal(j.source, 'finance');
    assert.match(j.task.split('\n')[0], /^写最近 7 天报告（.+）的(要点|文字)$/);
    assert.match(j.summary, /^写好了最近 7 天报告（.+）的(要点|文字)$/);
    assert.equal(j.project, null);
    assert.equal(j.cwd, f.financeDir);
    assert.equal(j.role.id, key === 'cfo' ? 'cfo' : 'copywriter');
  }
  const args = C.readJSON(path.join(f.financeDir, 'cfo-args-daily.json'));
  assert.equal(args[args.indexOf('-m') + 1], 'gpt-6.2-sol');
  assert.equal(args[args.indexOf('--sandbox') + 1], 'read-only');
  assert.deepEqual(C.readJSON(args[args.indexOf('--output-schema') + 1]), f.cfoSchema);
  const payload = (s) => JSON.parse(s.split('\n本期数据\n')[1]);
  const copyArgs = C.readJSON(path.join(f.financeDir, 'copy-args-daily.json'));
  const cfoPrompt = fs.readFileSync(path.join(f.financeDir, 'cfo-prompt-daily.txt'), 'utf8');
  const copyPrompt = fs.readFileSync(path.join(f.financeDir, 'copy-prompt-daily.txt'), 'utf8');
  if (platformName() === 'win') {
    assert.equal(args.at(-1), '-');
    assert.ok(args.includes('windows.sandbox="unelevated"'));
    assert.deepEqual(copyArgs.slice(0, 2), ['--input-format', 'stream-json']);
    assert.ok(!copyArgs.includes('-p'));
  } else {
    assert.equal(args.at(-1), cfoPrompt);
    assert.equal(copyArgs[1], copyPrompt);
  }
  assert.equal(cfoPrompt, C.getJob(daily.jobs.cfo).task);
  assert.equal(copyPrompt, C.getJob(text.jobs.copy).task);
  // 出报表的 Gemini 单也是真只读：plan 模式；工作区不放开到 General
  assert.equal(copyArgs[copyArgs.indexOf('--mode') + 1], 'plan');
  assert.ok(!copyArgs.includes('--add-dir'));
  // 两个派单入口：提示词里都没有提问原话和外派任务原文，只有编号
  for (const prompt of [cfoPrompt, copyPrompt]) assert.doesNotMatch(prompt, /机密/);
  assert.deepEqual(payload(cfoPrompt), f.modelInput(daily));
  assert.deepEqual(payload(cfoPrompt).top.map((x) => Object.keys(x).sort()), daily.top.map(() => ['engine', 'kind', 'ref', 'role', 'total']));
  assert.deepEqual(payload(cfoPrompt).wasteItems, [{ ref: 'cx-secret', kind: 'job', total: 6, reason: 'failed' }]);
  assert.deepEqual(payload(copyPrompt), { kind: daily.kind, id: daily.id, from: fmtDT(daily.from), to: fmtDT(daily.to), cfo: cfoTip });
  // 原文只留在本地报表里，提醒的编号能在里面找到它
  const saved = read();
  assert.deepEqual(saved.copy.tips.map((x) => x.ref_id), ['cx-secret']);
  assert.equal(saved.wasteItems.find((x) => x.ref === 'cx-secret').label, '机密任务：改合同');
  assert.deepEqual(saved.top.find((x) => x.kind === 'turn'), { ref: 'cl-ssssssss-1', kind: 'turn', session: 'ssssssss', turn: 1,
    label: '机密原话：甲方报价', total: 10, engine: 'claude', role: C.loadRoles().find((r) => r.main).id });
  assert.deepEqual(notices, [
    ['Yggdrasil · 财务官：日报已出', copy.headline, { sender: 'cfo', subtitle: '6月2日', link: 'report=daily%2F2025-06-02&flash=1' }],
    ['Yggdrasil · 财务官：最近 7 天报告已出', copy.headline, { sender: 'cfo', subtitle: '最近 7 天', link: 'report=7d%2F2025-05-27&flash=1' }],
  ]);
  const events = f.H.historyEvents().filter((e) => e.event === 'report');
  assert.deepEqual(events.map((e) => [e.kind, e.status]), [['daily', 'done'], ['7d', 'done']]);
  assert.deepEqual(events[0], { t: events[0].t, event: 'report', kind: 'daily', id: daily.id, status: 'done', headline: copy.headline,
    role: { id: 'cfo', name: '财务官' }, project: null });
  const result = await request('/api/reports/daily/' + daily.id);
  assert.deepEqual(result, { code: 200, body: { ...read(), status: 'done', copy: copyTip, waitingForQuota: false } });
  const recentResult = await request('/api/reports/7d/' + recent.id);
  assert.deepEqual(recentResult, { code: 200, body: { ...read7d(), status: 'done', copy: copyTip, waitingForQuota: false } });
  const items = (await request('/api/reports?kind=daily')).body.items;
  assert.deepEqual(items[0], { id: daily.id, kind: 'daily', from: at(2), to: at(3), status: 'done', mood: '平稳', headline: copy.headline, waitingForQuota: false });
  assert.deepEqual(items.slice(1).map((i) => [i.id, i.status, i.headline]),
    ['06-01', '05-31', '05-30', '05-29', '05-28', '05-27'].map((d) => ['2025-' + d, 'closed', null]), '停机期间缺的六天只补数字');
  const recentItems = (await request('/api/reports?kind=7d')).body.items;
  assert.deepEqual(recentItems[0], { id: recent.id, kind: '7d', from: f.midnight(at(3), -7), to: at(3), status: 'done', mood: '平稳', headline: copy.headline, waitingForQuota: false });
  assert.deepEqual(recentItems.slice(1).map((i) => [i.id, i.status, i.headline]),
    ['05-26', '05-25', '05-24', '05-23', '05-22', '05-21'].map((d) => ['2025-' + d, 'closed', null]));
  assert.deepEqual(await request('/api/reports/weekly/2025-05-05'), { code: 404, body: { error: '这一期没有报表' } });
  assert.equal((await request('/api/reports/%2e%2e%2fjobs/2025-06-02')).code, 404);
  assert.equal((await request('/api/reports?kind=other')).code, 400);
  assert.deepEqual((await request('/api/reports?kind=weekly')).body.items, []);
  const call = f.H.callsPage(new URLSearchParams('role=cfo&project=__none__')).items[0];
  assert.deepEqual([call.source, call.project, call.usage.input, call.problems.includes('no-project')], ['finance', null, 4, false]);
  const health = () => f.H.healthChecks({}).checks.find((c) => c.key === 'unassigned');
  assert.equal(health().detail, '0 条事件，0 项外派任务');
  C.saveJob({ id: 'ordinary', kind: 'codex', status: 'done', started: C.now(), project: null });
  C.appendEvent({ event: 'dispatch', job: 'ordinary' });
  assert.equal(health().detail, '1 条事件，1 项外派任务');
  assert.equal(f.H.eventPage(new URLSearchParams('role=cfo&type=report')).events.length, 2);
});

test('重启推进旧 computing，坏 JSON 保留图表，休市与失败均只记一次事件', async (t) => {
  const f = await setup(t);
  transcript(f, 'old', '甲', assistant(at(2), 'no-user', 8, 2));
  const r = f.computeReport('daily', at(2));
  const dir = path.dirname(f.reportFile(r.kind, r.id));
  fs.mkdirSync(dir, { recursive: true });
  f.C.writeJSON(f.reportFile(r.kind, r.id), r);
  const dispatches = [], notices = [];
  const scheduler = () => f.reportScheduler((role, id) => {
    dispatches.push([role, id]);
    f.C.saveJob({ id, kind: 'codex', role: { id: 'cfo' }, status: 'done', started: iso(at(12)), ended: iso(at(12)), source: 'finance' });
    fs.writeFileSync(f.C.jobResult(id), '不是 JSON');
    return { ok: true };
  }, (...msg) => notices.push(msg));
  const tick = scheduler();
  tick(at(12, 7));
  assert.equal(f.getReport(r.kind, r.id).status, 'cfo');
  scheduler()(at(12, 7));
  const failed = f.getReport(r.kind, r.id);
  assert.equal(failed.status, 'text-failed');
  assert.equal(failed.jobs.copy, null);
  assert.equal(failed.cfo, null);
  assert.match(failed.error, /JSON/);
  assert.deepEqual(failed.series, r.series);
  assert.deepEqual(failed.numbers, r.numbers);
  // 6 月 2 日有用量，把时间拨到 6 月 18 日（超出最近 7 天范围）再开。
  tick(at(18, 8));
  scheduler()(at(18, 8, 1));
  assert.equal(dispatches.length, 1);
  assert.deepEqual(notices, []);
  const events = f.H.historyEvents().filter((e) => e.event === 'report');
  assert.deepEqual(events.map((e) => [e.kind, e.id, e.status]), [
    ['daily', '2025-06-02', 'text-failed'], ['daily', '2025-06-17', 'closed'], ['7d', '2025-06-11', 'closed']]);
  assert.deepEqual(f.listReports('daily').map((i) => [i.id, i.status]), [['2025-06-17', 'closed'],
    ...[16, 15, 14, 13, 12, 11].map((d) => ['2025-06-' + d, 'closed']), ['2025-06-02', 'text-failed']]);
  assert.equal(f.getReport('7d', '2025-06-11').status, 'closed');
  assert.deepEqual(f.listReports('weekly'), []);
  assert.equal(f.getReport('daily', '2025-06-17').numbers.cacheRate, null);
  const next = f.computeReport('daily', at(18));
  assert.equal(next.numbers.prevTotal, 0, '上一期休市和没有档案可区分');
});

test('两份交稿的字段、字数、心情、引用、建议顺序及图下说明逐项校验', async (t) => {
  const f = await setup(t);
  const tip = { fact: '上下文偏高。', action: '分开处理。', ref_id: 'cx-ref' };
  const data = { ...cfo, tips: [tip, { ...tip, ref_id: null }] };
  const r = { cfo: data, top: [{ ref: 'cx-ref' }], wasteItems: [], quota: { codex: null, claude: null } };
  const read = (stage, obj) => f.readReportText(r, stage, JSON.stringify(obj));
  assert.deepEqual(read('cfo', data), data);
  for (const bad of [{ ...data, mood: '休市' }, { ...data, mood_reason: '很好' }, { ...data, tips: [{ ...tip, ref_id: '别的号' }] },
    { ...data, tips: Array(4).fill(tip) }, { ...data, tip }, { ...data, highlights: { ...data.highlights, overall: '字'.repeat(41) } }]) {
    assert.equal(read('cfo', bad), null);
  }
  const valid = { ...copy, tips: [{ text: '分开处理。', ref_id: 'cx-ref' }, { text: '分开处理。', ref_id: null }] };
  assert.deepEqual(read('copy', valid), valid);
  for (const bad of [{ ...valid, tips: [] }, { ...valid, tips: [...valid.tips].reverse() }, { ...valid, mood: '忙碌' },
    { ...valid, headline: '字'.repeat(25) }, { ...valid, captions: { ...valid.captions, quota: '没有额度' } }, { ...valid, joke: null }, { ...valid, headline: '工单已完成' }]) {
    assert.equal(read('copy', bad), null);
  }
});

test('额度每小时认领一次：只在 Claude Code 真有用量时探测，探针关掉钩子、到期杀掉、挂住和重启不重起；Codex 按数据时间只记一次', async (t) => {
  const f = await setup(t);
  const file = path.join(f.C.STATE, 'usage-claude.json');
  const before = { model: '本机配置', contexts: { 甲: { session: 's', size: 500 } }, updated: 1, rate_limits: {} };
  f.C.writeJSON(file, before);
  const limits = { type: 'rate_limit_event', rate_limit_info: { unifiedWindows: {
    five_hour: { utilization: 0.65, resetsAt: 1796170800 }, seven_day: { utilization: 0.15, resetsAt: 1796709600 } } } };
  const log = path.join(f.financeDir, 'probe.jsonl');
  // 目录里有 hang 文件时，假命令给出额度后一直不退出
  const fake = writeCommand(path.join(f.home, 'fake-haiku.mjs'), `const fs = require('node:fs');
const stdin = process.platform === 'win32' ? fs.readFileSync(0, 'utf8') : null;
fs.appendFileSync('probe.jsonl',JSON.stringify({args:process.argv.slice(2),stdin,cwd:process.cwd(),background:process.env.ZK_BACKGROUND,pid:process.pid})+'\\n');
console.log(JSON.stringify({type:'system'})); console.log(${JSON.stringify(JSON.stringify(limits))});
if (fs.existsSync('hang')) setInterval(() => {}, 1000);`);
  f.config({ claude: { command: fake } });
  const labels = { shortLabel: '5 小时', longLabel: '7 天' };
  const source = () => ({ updated: at(2, 7, 50), short: { used: 42, resetsAt: at(2, 12) }, long: { used: 30, resetsAt: at(9) }, ...labels });
  const probes = () => (fs.existsSync(log) ? fs.readFileSync(log, 'utf8').trim().split('\n').map((l) => JSON.parse(l)) : []);
  const sample = f.quotaSampler(source);

  // 只有打开、空闲、关闭这类钩子事件，对话里的回复计量在一小时以前；进行中但没有进程号的后台 Claude：都不探测
  const chat = path.join(f.root, 's.jsonl');
  fs.writeFileSync(chat, lines(user(at(2, 5, 50), '早上'), assistant(at(2, 6), 'old', 6, 4)) + '\n');
  for (const [event, minute] of [['start', 10], ['idle', 20], ['end', 50]]) {
    f.C.appendEvent({ t: at(2, 8, minute), session: 's', project: '甲', transcript: chat, event });
  }
  f.C.saveJob({ id: 'cc-nopid', kind: 'claude', status: 'running', started: iso(at(2, 8, 30)) });
  // 活着、但还没有任何计量的后台 Claude 也不算用过
  f.C.saveJob({ id: 'cc-quiet', kind: 'claude', status: 'running', pid: process.pid, started: iso(at(2, 8, 40)) });
  await sample(at(2, 8));
  await sample(at(2, 9));
  await f.quotaSampler(source)(at(2, 9, 30)); // 重启后同一小时不再采
  assert.deepEqual(probes(), []);
  assert.deepEqual(f.C.readJSON(file), before);
  assert.deepEqual(f.quotaSamples(), [
    { t: at(2, 8), claude: null, codex: { at: at(2, 7, 50), short: 42, long: 30, shortResetsAt: at(2, 12), longResetsAt: at(9), ...labels } },
    { t: at(2, 9), claude: null, codex: null }], '同一份 Codex 快照只记一次');

  // 主控对话在这一小时里真有回复计量：探测一次，带上关掉钩子的设置
  f.C.appendEvent({ t: at(2, 9, 35), session: 's', project: '甲', transcript: chat, event: 'prompt' });
  fs.appendFileSync(chat, lines(user(at(2, 9, 35), '再问'), assistant(at(2, 9, 40), 'new', 6, 4)) + '\n');
  await Promise.all([sample(at(2, 10)), sample(at(2, 10, 5))]);
  assert.deepEqual(probes().map(({ pid, ...rest }) => rest), [{ cwd: fs.realpathSync.native(f.financeDir), background: '1',
    stdin: platformName() === 'win' ? '只回答：好' : null,
    args: platformName() === 'win'
      ? ['-p', '--model', 'haiku', '--tools', '', '--strict-mcp-config', '--settings', '{"disableAllHooks":true}',
          '--output-format', 'stream-json', '--verbose']
      : ['-p', '只回答：好', '--model', 'haiku', '--tools', '', '--strict-mcp-config', '--settings', '{"disableAllHooks":true}',
          '--output-format', 'stream-json', '--verbose'] }]);
  assert.deepEqual(f.quotaSamples().at(-1), { t: at(2, 10), codex: null,
    claude: { five: 65, seven: 15, fiveResetsAt: 1796170800, sevenResetsAt: 1796709600 } });
  assert.deepEqual(f.C.readJSON(file), { ...before, updated: at(2, 10), rate_limits: {
    five_hour: { used_percentage: 65, resets_at: 1796170800 }, seven_day: { used_percentage: 15, resets_at: 1796709600 } } });

  // 已结束的后台 Claude 在这一小时有计量、活着的后台 Claude：都探测
  job(f, 'cc-done', 'claude', '甲', '顾问', at(2, 10, 20), at(2, 10, 40), {}, assistant(at(2, 10, 30), 'cc1', 8, 6));
  await sample(at(2, 11));
  fs.writeFileSync(f.C.jobLog('cc-alive'), lines(assistant(at(2, 11, 45), 'cc2', 5, 3), assistant(at(2, 12, 30), 'cc3', 4, 2)));
  f.C.saveJob({ id: 'cc-alive', kind: 'claude', status: 'running', pid: process.pid, started: iso(at(2, 11, 30)) });
  await sample(at(2, 12));
  assert.equal(probes().length, 3);

  // 探针挂住：到期杀掉，退出前给出的额度照样记下；挂着的时候重启也不会在同一小时再起一份
  fs.writeFileSync(path.join(f.financeDir, 'hang'), '');
  const started = Date.now();
  const hung = f.quotaSampler(source, 300)(at(2, 13));
  await until(() => probes().length === 4);
  await f.quotaSampler(source, 300)(at(2, 13, 1));
  await hung;
  assert.ok(Date.now() - started < 5000);
  assert.equal(probes().length, 4);
  assert.equal(f.C.isAlive(probes().at(-1).pid), false, '到期后探针进程已被杀掉');
  // 紧急会议里的 Claude 代表在这一小时有发言计量也算；只有 Codex 代表发言的不算
  fs.rmSync(path.join(f.financeDir, 'hang'));
  f.C.saveJob({ ...f.C.getJob('cc-alive'), status: 'done', ended: iso(at(2, 12, 10)) });
  const room = path.join(f.C.STATE, 'meetings', 'mt-0602-133000-cccc');
  fs.mkdirSync(room, { recursive: true });
  const seat = (engine, t) => ({ engine, usage: { input: 3, output: 1 }, usageLog: [{ t, ok: true, input: 3, output: 1 }] });
  f.C.writeJSON(path.join(room, 'meta.json'), { started: iso(at(2, 13, 30)), project: null, seats: [seat('codex', at(2, 14, 40)), seat('claude', at(2, 13, 40))] });
  await sample(at(2, 14));
  await sample(at(2, 15));
  assert.equal(probes().length, 5);
  assert.deepEqual(f.quotaSamples().map((s) => [s.t, !!s.claude]), [[at(2, 8), false], [at(2, 9), false], [at(2, 10), true],
    [at(2, 11), true], [at(2, 12), true], [at(2, 13), true], [at(2, 14), true], [at(2, 15), false]]);
  // 探针自己不留外派任务和事件
  assert.deepEqual(f.C.readJobs().map((j) => j.id).sort(), ['cc-alive', 'cc-done', 'cc-nopid', 'cc-quiet']);
  assert.deepEqual(f.H.historyEvents().map((e) => e.event), ['start', 'idle', 'end', 'prompt']);
});

test('Codex 从会话分步计量，跨日续接与重复 token_count 互不串账', async (t) => {
  const f = await setup(t);
  for (const key of ['HOME', 'USERPROFILE']) {
    const old = process.env[key];
    process.env[key] = f.root;
    t.after(() => { if (old == null) delete process.env[key]; else process.env[key] = old; });
  }
  const dir = path.join(f.root, '.codex/sessions/2025/06/01');
  fs.mkdirSync(dir, { recursive: true });
  const id = 'test-codex-session';
  const row = (timestamp, total_tokens, input_tokens, cached_input_tokens) => ({ timestamp, payload: { type: 'token_count', info: {
    total_token_usage: { total_tokens }, model_context_window: 100,
    last_token_usage: { input_tokens, cached_input_tokens, output_tokens: 10, reasoning_output_tokens: 3 } } } });
  const second = row(at(2), 170, 82, 40);
  fs.writeFileSync(path.join(dir, 'rollout-' + id + '.jsonl'), lines(row(at(1, 20), 40, 30, 7), row(at(1, 23), 78, 28, 20),
    second, { ...second, timestamp: at(2, 0, 5) }, row(at(2, 2), 190, 10, 3)));
  const summary = { type: 'turn.completed', timestamp: at(2, 1), usage: { input_tokens: 140, cached_input_tokens: 67, output_tokens: 30, reasoning_output_tokens: 9 } };
  job(f, 'cx-split', 'codex', '甲', '后端', at(1, 22), at(2, 1), { sessionId: id, resumeSession: id, status: 'failed' }, summary);
  const r = f.computeReport('daily', at(2));
  assert.deepEqual([r.numbers.prevTotal, r.numbers.total, r.numbers.cached, r.numbers.ctxHigh, r.numbers.calls, r.numbers.waste], [18, 52, 40, 1, 1, 52]);
  assert.equal(r.series[0].codex, 52);
  assert.equal(r.top[0].total, 52);
});

test('春秋换时仍有 24 个本地小时栏，重复小时合并、跳过小时为零', async (t) => {
  const f = await setup(t);
  const oldTZ = process.env.TZ;
  process.env.TZ = 'America/New_York';
  t.after(() => { if (oldTZ === undefined) delete process.env.TZ; else process.env.TZ = oldTZ; });
  const fall = +new Date('2025-11-02T00:00:00-04:00');
  const spring = +new Date('2025-03-09T00:00:00-05:00');
  const emit = (date, n) => assistant(+new Date(date), date, n, 0);
  transcript(f, 'clock', '甲', emit('2025-03-09T01:30:00-05:00', 1), emit('2025-03-09T03:30:00-04:00', 2),
    emit('2025-11-02T01:30:00-04:00', 4), emit('2025-11-02T01:30:00-05:00', 8));
  const a = f.computeReport('daily', spring), b = f.computeReport('daily', fall);
  assert.deepEqual([a.to - a.from, b.to - b.from], [23 * 3600000, 25 * 3600000]);
  assert.deepEqual([a.series.length, b.series.length], [24, 24]);
  assert.deepEqual(a.series.slice(1, 4).map((r) => r.claude), [1, 0, 2]);
  assert.equal(b.series[1].claude, 12);
});

test('每天发布最近 7 天报告（不再出周报），认领编号后退出的过一会儿用原编号补派，已记事件的终态不重复通知', async (t) => {
  const f = await setup(t);
  transcript(f, 'week', '甲', user(at(2), '早上'), assistant(at(2), 'a', 6, 4));
  const dispatches = [], notices = [];
  const scheduler = () => f.reportScheduler((role, id) => {
    dispatches.push([role, id]);
    f.C.saveJob({ id, kind: role === 'cfo' ? 'codex' : 'gemini', source: 'finance', status: 'done', started: iso(at(9, 8)), ended: iso(at(9, 8)) });
    fs.writeFileSync(f.C.jobResult(id), JSON.stringify(role === 'cfo' ? cfo : copy));
    return { ok: true };
  }, (...msg) => notices.push(msg));
  const now = at(9, 8);
  scheduler()(now - 1);
  assert.deepEqual(f.listReports('7d'), []);
  assert.deepEqual(f.listReports('weekly'), []);
  const r = f.computeReport('7d', at(2), now);
  const file = f.reportFile('7d', r.id);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  r.status = 'cfo';
  r.jobs.cfo = f.C.newId('cx');
  f.C.writeJSON(file, r); // 模拟认领了编号、尚未启动命令时退出
  fs.writeFileSync(file.replace(/\.json$/, '.cfo.claim'), JSON.stringify({ job: r.jobs.cfo, at: now }));
  scheduler()(now);
  assert.equal(dispatches.length, 0, '刚认领的可能还在派出途中，先等');
  for (let i = 2; i < 5; i++) scheduler()(now + i * 60000);
  assert.equal(dispatches.length, 2);
  assert.deepEqual(dispatches[0], ['cfo', r.jobs.cfo]);
  assert.deepEqual(notices, [['Yggdrasil · 财务官：最近 7 天报告已出', copy.headline, { sender: 'cfo', subtitle: '最近 7 天', link: 'report=7d%2F' + r.id + '&flash=1' }]]);
  assert.deepEqual(f.listReports('weekly'), [], '周一也不再生成周报');
  assert.deepEqual(f.listReports('7d').map((i) => [i.id, i.status]), [
    ['2025-06-02', 'done'],
    ...['06-01', '05-31', '05-30', '05-29', '05-28', '05-27'].map((d) => ['2025-' + d, 'numbers-only']),
  ]);
  assert.deepEqual([r.from, r.to], [at(2), at(9)]);
  const done = f.C.readJSON(file);
  f.C.writeJSON(file, { ...done, status: 'copy' }); // 模拟已记事件，终态尚未写回
  scheduler()(now + 300000);
  assert.equal(f.C.readJSON(file).status, 'done');
  assert.equal(f.H.historyEvents().filter((e) => e.event === 'report' && e.kind === '7d').length, 1);
  assert.equal(notices.length, 1);
});

test('仅剩累计快照的续接任务扣去原会话，普通停止不算白花', async (t) => {
  const f = await setup(t);
  const cx = (n) => ({ type: 'turn.completed', usage: { input_tokens: n, output_tokens: 5, cached_input_tokens: 4 } });
  const gm = (n) => ({ event: 'result', result: { usage: { input_tokens: n, output_tokens: 8, thinking_tokens: 3, cache_read_tokens: 20 } } });
  for (const key of ['HOME', 'USERPROFILE']) {
    const old = process.env[key];
    process.env[key] = f.root;
    t.after(() => { if (old == null) delete process.env[key]; else process.env[key] = old; });
  }
  for (const [kind, usage] of [['codex', cx], ['gemini', gm]]) {
    const sessionId = 'session-' + kind, parent = 'old-' + kind;
    job(f, parent, kind, null, kind, at(1, 12), at(1, 13), { sessionId }, usage(30));
    job(f, 'new-' + kind, kind, null, kind, at(2, 8), at(2, 9), { parent, sessionId, resumeSession: sessionId, status: 'stopped' }, usage(40));
  }
  const r = f.computeReport('daily', at(2));
  assert.deepEqual(r.series[8], { t: at(2, 8), claude: 0, codex: 10, gemini: 10, deepseek: 0 });
  assert.deepEqual([r.numbers.total, r.numbers.calls, r.numbers.cached, r.numbers.wasteCount, r.numbers.prevTotal], [20, 2, 0, 0, 69]);
});

// 假的文字解读：派出就算提交了合格的 JSON。clock() 给出派出的时间，usage 是这项外派任务自己的用量
function instantText(f, dispatches, clock, usage) {
  return (role, id, prompt) => {
    const { kind, id: period } = JSON.parse(prompt.split('\n本期数据\n')[1]);
    dispatches.push([role, kind, period]);
    job(f, id, role === 'cfo' ? 'codex' : 'gemini', null, role, clock(), clock(),
      { source: 'finance', role: { id: role, name: role === 'cfo' ? '财务官' : '文案高手' }, ...(usage ? { usage } : {}) });
    fs.writeFileSync(f.C.jobResult(id), JSON.stringify(role === 'cfo' ? cfo : copy));
    return { ok: true };
  };
}

test('出报自己的花销照样进账，但只有它的那一天休市，不再派下一期', async (t) => {
  const f = await setup(t);
  transcript(f, 'biz', '甲', user(at(3, 10), '干活'), assistant(at(3, 10), 'a', 6, 4));
  const dispatches = [];
  let now;
  const tick = f.reportScheduler(instantText(f, dispatches, () => now, { input: 20, output: 5 }), () => {});
  for (const day of [4, 5, 6, 11]) for (const minute of [0, 1, 2, 3, 4]) tick(now = at(day, 8, minute));
  assert.deepEqual(dispatches.filter(([, kind]) => kind === 'daily'), [['cfo', 'daily', '2025-06-03'], ['copywriter', 'daily', '2025-06-03']]);
  assert.deepEqual(dispatches.filter(([, kind]) => kind === '7d'), [
    ['cfo', '7d', '2025-05-28'], ['copywriter', '7d', '2025-05-28'],
    ['cfo', '7d', '2025-05-29'], ['copywriter', '7d', '2025-05-29'],
    ['cfo', '7d', '2025-05-30'], ['copywriter', '7d', '2025-05-30'],
  ]);
  assert.equal(f.getReport('daily', '2025-06-03').status, 'done');
  const own = f.getReport('daily', '2025-06-04');
  assert.equal(own.status, 'closed', '只有出报自己的用量：休市');
  assert.deepEqual([own.numbers.total, own.numbers.financeTotal], [100, 100]);
  assert.deepEqual(own.byRole.map((r) => [r.id, r.total]).sort(), [['cfo', 50], ['copywriter', 50]], '出报的花销照样按职位进账');
  assert.equal(f.getReport('daily', '2025-06-05').status, 'closed');
  const own7d = f.getReport('7d', '2025-06-04');
  assert.equal(own7d.status, 'closed', '最近 7 天窗口里只剩出报自己的用量时同样休市，不无限自触发');
  assert.deepEqual([own7d.numbers.total, own7d.numbers.financeTotal], [200, 200]);
  assert.deepEqual(f.H.historyEvents().filter((e) => e.event === 'report').map((e) => [e.kind, e.id, e.status]), [
    ['daily', '2025-06-03', 'done'], ['7d', '2025-05-28', 'done'],
    ['daily', '2025-06-04', 'closed'], ['7d', '2025-05-29', 'done'],
    ['daily', '2025-06-05', 'closed'], ['7d', '2025-05-30', 'done'],
    ['daily', '2025-06-10', 'closed'], ['7d', '2025-06-04', 'closed'],
  ]);
});

test('两个后台同时推进同一期：同一阶段只派一次、后到的用同一个单号，发布只记一次', async (t) => {
  const f = await setup(t);
  transcript(f, 'race', '甲', user(at(2, 10), '干活'), assistant(at(2, 10), 'a', 6, 4));
  const sent = [], notices = [];
  const finish = instantText(f, [], () => at(3, 8));
  let b;
  // A 派出途中（这项外派任务还没建出来），B 也推进同一期
  const a = f.reportScheduler((role, id, prompt) => { sent.push(['A', role, id]); b(at(3, 8)); return finish(role, id, prompt); },
    (...msg) => notices.push(['A', ...msg]));
  b = f.reportScheduler((role, id, prompt) => { sent.push(['B', role, id]); return finish(role, id, prompt); },
    (...msg) => notices.push(['B', ...msg]));
  a(at(3, 8));
  for (const minute of [1, 2, 3]) { b(at(3, 8, minute)); a(at(3, 8, minute)); }
  const r = f.getReport('daily', '2025-06-02'), r7 = f.getReport('7d', '2025-05-27');
  assert.equal(r.status, 'done');
  assert.equal(r7.status, 'done');
  assert.deepEqual(sent, [
    ['A', 'cfo', r.jobs.cfo], ['B', 'copywriter', r.jobs.copy],
    ['A', 'cfo', r7.jobs.cfo], ['B', 'copywriter', r7.jobs.copy],
  ]);
  assert.equal(f.C.readJobs().length, 4);
  assert.deepEqual(f.H.historyEvents().filter((e) => e.event === 'report').map((e) => [e.kind, e.status]), [['daily', 'done'], ['7d', 'done']]);
  assert.equal(notices.length, 2);

  // 两个真正同时启动的后台进程：只有一方派出日报，最近 7 天还没轮到
  const g = await setup(t);
  transcript(g, 'race', '甲', user(at(2, 10), '干活'), assistant(at(2, 10), 'a', 6, 4));
  const log = path.join(g.root, 'dispatch.jsonl'), script = path.join(g.root, 'race.mjs');
  fs.writeFileSync(script, `import fs from 'node:fs';
const [finance, core, log, startAt, now] = process.argv.slice(2);
const F = await import(finance), C = await import(core);
const tick = F.reportScheduler((role, id) => {
  fs.appendFileSync(log, JSON.stringify({ pid: process.pid, role, id }) + '\\n');
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 300); // 派出要一会儿
  C.saveJob({ id, kind: 'codex', status: 'running', source: 'finance', started: new Date(Number(now)).toISOString() });
  return { ok: true };
}, () => {});
while (Date.now() < Number(startAt)) {}
tick(Number(now));`);
  const url = (name) => pathToFileURL(path.join(g.home, 'lib', name + '.mjs')).href;
  const startAt = Date.now() + 1500;
  await Promise.all([0, 1].map(() => promisify(execFile)(process.execPath,
    [script, url('finance'), url('core'), log, String(startAt), String(at(3, 8))])));
  const calls = fs.readFileSync(log, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  assert.deepEqual(calls.map((c) => c.id), [g.getReport('daily', '2025-06-02').jobs.cfo]);
  assert.equal(g.getReport('7d', '2025-05-27').jobs.cfo, null);
});

test('中控停了两天、跨过周一后恢复：缺的旧期次只补数字和图，当天两份报告依次派模型、发通知、记事件', async (t) => {
  const f = await setup(t);
  // 6 月 5 日（周四）到 9 日（周一）每天上午有用量，第 d 天用 d
  transcript(f, 'days', '甲', ...[5, 6, 7, 8, 9].flatMap((d) => [user(at(d, 10), '第' + d + '天'), assistant(at(d, 10), 'm' + d, d, 0)]));
  const dispatches = [], notices = [];
  let now;
  const run = () => f.reportScheduler(instantText(f, dispatches, () => now), (...msg) => notices.push(msg));
  let tick = run();
  for (const minute of [0, 1, 2, 3, 4]) tick(now = at(7, 8, minute)); // 周六早上开着
  tick = run(); // 停到下周二才开
  for (const minute of [0, 1, 2, 3, 4]) tick(now = at(10, 9, minute));
  assert.deepEqual(dispatches, [
    ['cfo', 'daily', '2025-06-06'], ['copywriter', 'daily', '2025-06-06'],
    ['cfo', '7d', '2025-05-31'], ['copywriter', '7d', '2025-05-31'],
    ['cfo', 'daily', '2025-06-09'], ['copywriter', 'daily', '2025-06-09'],
    ['cfo', '7d', '2025-06-03'], ['copywriter', '7d', '2025-06-03'],
  ]);
  const daily = (d) => f.getReport('daily', '2025-06-0' + d);
  assert.deepEqual([5, 6, 7, 8, 9].map((d) => [d, daily(d).status, daily(d).numbers.total, daily(d).numbers.prevTotal]),
    [[5, 'numbers-only', 5, 0], [6, 'done', 6, 5], [7, 'numbers-only', 7, 6], [8, 'numbers-only', 8, 7], [9, 'done', 9, 8]]);
  for (const d of [7, 8]) {
    assert.deepEqual([daily(d).cfo, daily(d).copy, daily(d).jobs], [null, null, { cfo: null, copy: null }]);
    assert.equal(daily(d).series[10].claude, d);
  }
  assert.deepEqual([3, 4].map((d) => daily(d).status), ['closed', 'closed']);
  assert.deepEqual(f.listReports('weekly'), [], '跨过周一也不再生成周报');
  const r7 = f.getReport('7d', '2025-06-03');
  assert.deepEqual([r7.status, r7.numbers.total, r7.numbers.prevTotal], ['done', 35, 0]);
  assert.deepEqual([f.getReport('7d', '2025-06-01').status, f.getReport('7d', '2025-06-02').status], ['numbers-only', 'numbers-only']);
  assert.deepEqual(notices.map((n) => [n[0], n[2].subtitle]), [
    ['Yggdrasil · 财务官：日报已出', '6月6日'], ['Yggdrasil · 财务官：最近 7 天报告已出', '最近 7 天'],
    ['Yggdrasil · 财务官：日报已出', '6月9日'], ['Yggdrasil · 财务官：最近 7 天报告已出', '最近 7 天'],
  ]);
  assert.deepEqual(f.H.historyEvents().filter((e) => e.event === 'report').map((e) => [e.kind, e.id, e.status]), [
    ['daily', '2025-06-06', 'done'], ['7d', '2025-05-31', 'done'],
    ['daily', '2025-06-09', 'done'], ['7d', '2025-06-03', 'done'],
  ]);
});

test('紧急会议按每次发言结束的时间归到各自那天，跨午夜分开记、失败但有计量的也算；旧会议仍记在开会时刻', async (t) => {
  const f = await setup(t);
  const meeting = (id, meta) => {
    const dir = path.join(f.C.STATE, 'meetings', id);
    fs.mkdirSync(dir, { recursive: true });
    f.C.writeJSON(path.join(dir, 'meta.json'), meta);
  };
  meeting('mt-0601-233000-aaaa', { started: iso(at(1, 23, 30)), ended: iso(at(2, 0, 40)), project: '甲', seats: [
    { engine: 'codex', calls: 3, usage: { input: 40, cached: 10, output: 9 }, usageLog: [
      { t: at(1, 23, 45), ok: true, input: 20, cached: 5, output: 4 },
      { t: at(2, 0, 15), ok: true, input: 12, cached: 5, output: 3 },
      { t: at(2, 0, 30), ok: false, input: 8, output: 2 }] },
    { engine: 'claude', calls: 1, usage: { input: 6, cached: 30, output: 5 }, usageLog: [{ t: at(2, 0, 20), ok: true, input: 6, cached: 30, output: 5 }] },
    { engine: 'gemini', calls: 0, usage: {}, usageLog: [] }] });
  meeting('mt-0602-090000-bbbb', { started: iso(at(2, 9)), ended: iso(at(2, 10)), project: null, seats: [
    { engine: 'gemini', calls: 2, usage: { input: 10, cached: 3, output: 4 } }] }); // 旧会议只有席位累计
  const first = f.computeReport('daily', at(1)), second = f.computeReport('daily', at(2));
  assert.deepEqual([first.numbers.total, first.numbers.calls, first.series[23]], [19, 1, { t: at(1, 23), claude: 0, codex: 19, gemini: 0, deepseek: 0 }]);
  assert.deepEqual(first.byRole, [{ id: 'meeting', name: '紧急会议', engine: 'codex', total: 19 }]);
  const n = second.numbers;
  assert.deepEqual([n.total, n.calls, n.cached, n.prevTotal], [45, 5, 38, 19]);
  assert.deepEqual([second.series[0], second.series[9]], [{ t: at(2), claude: 11, codex: 20, gemini: 0, deepseek: 0 }, { t: at(2, 9), claude: 0, codex: 0, gemini: 14, deepseek: 0 }]);
  assert.deepEqual(second.byRole, [{ id: 'meeting', name: '紧急会议', engine: null, total: 45 }]);
  assert.deepEqual(second.byProject, [{ name: '甲', total: 31 }, { name: null, total: 14 }]);
});

test('不再生成 weekly，每天生成最近 7 天报告（非周一起始七桶顺序正确），已生成的旧 weekly 仍可读且链接正确', async (t) => {
  const f = await setup(t);
  const request = await api(f);
  transcript(f, 'rolling', '甲',
    user(at(4, 10), '周三'), assistant(at(4, 10), 'm1', 10, 0),
    assistant(at(6, 10), 'm2', 20, 0),
    assistant(at(10, 10), 'm3', 30, 0));

  // 非周一起始（6 月 4 日是周三）：7 桶严格按日期顺序落到第 0、2、6 桶
  const midweek = f.computeReport('7d', at(4));
  assert.equal(midweek.id, '2025-06-04');
  assert.deepEqual([midweek.from, midweek.to, midweek.numbers.total], [at(4), at(11), 60]);
  assert.deepEqual(midweek.series.map(({ t, claude }) => [t, claude]),
    [10, 0, 20, 0, 0, 0, 30].map((v, i) => [at(4 + i), v]));

  // 预先放一份已经生成的旧周报：调度不再生成新的 weekly，但这份旧周报仍可读
  const legacy = { ...f.computeReport('weekly', f.midnight(at(2), -7), at(2, 8)), status: 'done', copy };
  const legacyFile = f.reportFile('weekly', legacy.id);
  fs.mkdirSync(path.dirname(legacyFile), { recursive: true });
  f.C.writeJSON(legacyFile, legacy);

  const dispatches = [], notices = [];
  let now;
  const tick = f.reportScheduler(instantText(f, dispatches, () => now), (...msg) => notices.push(msg));
  // 6 月 9 日是周一：不再生成 weekly，只生成 daily 和 7d
  for (const minute of [0, 1, 2]) tick(now = at(9, 8, minute));
  assert.deepEqual(f.listReports('weekly').map((i) => i.id), ['2025-05-26'], '周一也不再生成新周报，保留已有旧周报');
  const recent = f.getReport('7d', '2025-06-02');
  assert.equal(recent.status, 'done');
  assert.equal(recent.numbers.total, 30);
  assert.deepEqual(notices, [[
    'Yggdrasil · 财务官：最近 7 天报告已出',
    copy.headline,
    { sender: 'cfo', subtitle: '最近 7 天', link: f.C.pageLink({ report: '7d/2025-06-02' }) },
  ]]);
  assert.equal(f.C.pageLink({ report: '7d/2025-06-02' }), 'report=7d%2F2025-06-02&flash=1');
  assert.equal(f.C.pageLink({ report: 'weekly/2025-05-26' }), 'report=weekly%2F2025-05-26&flash=1');

  // 旧周报和新的最近 7 天报告通过函数和 HTTP 接口都可读
  assert.equal(f.getReport('weekly', '2025-05-26')?.status, 'done');
  assert.deepEqual((await request('/api/reports?kind=weekly')).body.items.map((i) => i.id), ['2025-05-26']);
  assert.equal((await request('/api/reports/weekly/2025-05-26')).code, 200);
  assert.equal((await request('/api/reports/7d/2025-06-02')).code, 200);
});

test('额度重置时间统一换算毫秒、按 5 分钟去重并筛到本期范围（供 5 小时/7 天两张图画竖虚线）', async (t) => {
  const f = await setup(t);
  fs.mkdirSync(f.financeDir, { recursive: true });
  const labels = { shortLabel: '5 小时', longLabel: '7 天' };
  fs.writeFileSync(f.quotaFile, lines(
    { t: at(2, 1), claude: { five: 30, seven: 10, fiveResetsAt: Math.floor(at(2, 6) / 1000), sevenResetsAt: Math.floor(at(5, 12) / 1000) },
      codex: { at: at(2, 1), short: 20, long: 40, shortResetsAt: at(2, 5), longResetsAt: at(6, 8), ...labels } },
    { t: at(2, 2), claude: { five: 50, seven: 15, fiveResetsAt: Math.floor(at(2, 6) / 1000) + 3, sevenResetsAt: Math.floor(at(5, 12) / 1000) + 2 },
      codex: null },
  ));
  const daily = f.computeReport('daily', at(2));
  assert.deepEqual(daily.quota.claude.fiveResets, [at(2, 6)]);
  assert.deepEqual(daily.quota.claude.sevenResets, []);
  assert.deepEqual(daily.quota.codex.shortResets, [at(2, 5)]);
  assert.deepEqual(daily.quota.codex.longResets, []);

  const r7 = f.computeReport('7d', at(2));
  assert.deepEqual(r7.quota.claude.fiveResets, [at(2, 6)]);
  assert.deepEqual(r7.quota.claude.sevenResets, [at(5, 12)]);
  assert.deepEqual(r7.quota.codex.shortResets, [at(2, 5)]);
  assert.deepEqual(r7.quota.codex.longResets, [at(6, 8)]);
});

test('顶班与原单合计到同一职位，各家用量和总数仍按实际调用对账', async (t) => {
  const f = await setup(t);
  const rows = [['codex', 6], ['gemini', 4], ['claude', 3], ['deepseek', 2]];
  for (const [engine, input] of rows) {
    job(f, 'job-' + engine, engine, '甲', 'backend', at(2, 1), at(2, 2),
      { mode: 'write', usage: { input, output: 1 }, ...(engine === 'codex' ? {} : { coveringFor: 'codex' }) });
  }
  const r = f.computeReport('daily', at(2));
  assert.deepEqual(r.byRole, [{ id: 'backend', name: 'backend', engine: null, total: 19 }]);
  assert.equal(r.numbers.total, 19);
  // 只有整单用量、没有逐步日志时，计入开始所在的小时。
  assert.deepEqual(r.series[1], { t: at(2, 1), codex: 7, gemini: 5, claude: 4, deepseek: 3 });
});

test('日报和最近 7 天补写：旧调度器只重派失败阶段，重复请求、两个后台不会重复派或发布', async (t) => {
  const f = await setup(t);
  const request = await api(f);
  const { server } = await import(pathToFileURL(path.join(f.home, 'app/server.mjs')));
  const now = at(20, 7);
  transcript(f, 'retry', '甲', user(at(2, 10), '干活'), assistant(at(2, 10), 'a', 6, 4));
  const daily = f.computeReport('daily', at(2)), recent = f.computeReport('7d', at(2));
  const read = (r) => f.getReport(r.kind, r.id);
  const claim = (r, stage) => f.reportFile(r.kind, r.id).replace(/\.json$/, '.' + stage + '.claim');
  const url = (r) => '/api/reports/' + r.kind + '/' + r.id + '/retry';
  for (const r of [daily, recent]) {
    const file = f.reportFile(r.kind, r.id);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    f.C.writeJSON(file, r);
  }
  const sent = [], notices = [];
  const finish = instantText(f, sent, () => now);
  let fail = true;
  const dispatch = (role, id, prompt) => {
    const { kind } = JSON.parse(prompt.split('\n本期数据\n')[1]);
    if (fail && (role === 'copywriter' || kind === 'daily')) return { ok: false, out: '派出失败' };
    return finish(role, id, prompt);
  };
  const a = f.reportScheduler(dispatch, (...msg) => notices.push(msg));
  const b = f.reportScheduler(dispatch, (...msg) => notices.push(msg));
  a(now);
  b(now);
  a(now);
  const failed = read(daily), copyFailed = read(recent);
  assert.deepEqual([failed.status, copyFailed.status], ['text-failed', 'text-failed']);
  assert.deepEqual(copyFailed.cfo, cfo);
  const published = [daily, recent].map((r) => f.C.readJSON(claim(r, 'publish')));
  assert.ok(published.every((marker) => marker.status === 'text-failed'));
  const events = () => f.H.historyEvents().filter((e) => e.event === 'report');
  assert.equal(events().length, 2);
  const firstClaim = f.C.readJSON(claim(recent, 'cfo'));
  let code;
  server.emit('request', { method: 'POST', url: url(daily), headers: { host: '127.0.0.1:' + (process.env.ZK_PORT || f.C.loadConfig().port) } },
    { writeHead: (n) => { code = n; }, end() {} });
  assert.equal(code, 403, '缺通行码不能补写');
  assert.deepEqual(read(daily), failed);
  const res = await request(url(daily), 'POST');
  assert.deepEqual(res, { code: 200, body: { ...read(daily), waitingForQuota: false } });
  assert.deepEqual([res.body.status, res.body.error, res.body.jobs.cfo], ['cfo', null, null]);
  assert.equal(fs.existsSync(claim(daily, 'cfo')), false);
  const conflict = await request(url(daily), 'POST');
  assert.equal(conflict.code, 409);
  assert.match(conflict.body.error, /只有文字解读生成失败/);
  a(now); // 补写又失败，允许再次请求
  assert.equal(read(daily).status, 'text-failed');
  assert.notEqual(read(daily).jobs.cfo, failed.jobs.cfo);
  fail = false;
  f.retryReportText('daily', daily.id);
  const second = await request(url(recent), 'POST');
  assert.equal(second.code, 200);
  assert.deepEqual(read(recent), { ...copyFailed, status: 'copy', error: null, jobs: { cfo: copyFailed.jobs.cfo, copy: null },
    textRetryAt: second.body.textRetryAt, updated: iso(second.body.textRetryAt) });
  assert.deepEqual(f.C.readJSON(claim(recent, 'cfo')), firstClaim);
  assert.equal(fs.existsSync(claim(recent, 'copy')), false);
  // 后来多出来的用量不能进旧报表
  transcript(f, 'late', '甲', user(at(2, 11), '后来'), assistant(at(2, 11), 'b', 200, 100));
  b(now);
  assert.equal((await request(url(recent), 'POST')).code, 409);
  for (const tick of [a, b, a, b]) tick(now);
  assert.deepEqual(sent, [['cfo', '7d', recent.id], ['cfo', 'daily', daily.id],
    ['copywriter', 'daily', daily.id], ['copywriter', '7d', recent.id]]);
  for (const r of [daily, recent]) {
    const done = read(r);
    assert.deepEqual(done, { ...r, jobs: done.jobs, updated: iso(now), status: 'done', cfo, copy });
    assert.equal((await request(url(r), 'POST')).code, 409);
  }
  assert.notEqual(read(recent).jobs.copy, copyFailed.jobs.copy);
  assert.deepEqual([daily, recent].map((r) => f.C.readJSON(claim(r, 'publish'))), published);
  assert.equal(events().length, 2);
  assert.deepEqual(notices, []);
});

test('补写只接受有效期次的日报和最近 7 天报告，旧周报只读，非失败状态回 409', async (t) => {
  const f = await setup(t);
  const request = await api(f);
  const retry = (suffix) => request('/api/reports/' + suffix + '/retry', 'POST');
  const weekly = { ...f.computeReport('weekly', at(2)), status: 'text-failed' };
  const file = f.reportFile('weekly', weekly.id);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  f.C.writeJSON(file, weekly);
  for (const suffix of ['weekly/' + weekly.id, 'other/' + weekly.id, 'daily/%2e%2e%2fjobs', '7d/2026-1-1', 'daily/2026-02-30']) {
    const res = await retry(suffix);
    assert.equal(res.code, 400);
    assert.match(res.body.error, /日报/);
  }
  assert.deepEqual(f.getReport('weekly', weekly.id), weekly);
  assert.equal((await retry('daily/2025-06-01')).code, 404);
  const r = f.computeReport('daily', at(2));
  const dailyFile = f.reportFile('daily', r.id);
  fs.mkdirSync(path.dirname(dailyFile), { recursive: true });
  for (const status of ['computing', 'cfo', 'copy', 'closed', 'done', 'numbers-only']) {
    f.C.writeJSON(dailyFile, { ...r, status });
    assert.equal((await retry('daily/' + r.id)).code, 409, status);
    assert.deepEqual(f.getReport('daily', r.id), { ...r, status });
  }
});

test('两个进程共用 state，同时点补写只有一份请求成功、同一阶段只派一单', async (t) => {
  const f = await setup(t);
  transcript(f, 'race-retry', '甲', user(at(2, 10), '干活'), assistant(at(2, 10), 'a', 6, 4));
  const r = f.computeReport('daily', at(2));
  const file = f.reportFile(r.kind, r.id);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  f.C.writeJSON(file, { ...r, status: 'text-failed', jobs: { cfo: 'cx-old', copy: null }, error: '断网' });
  f.C.writeJSON(file.replace(/\.json$/, '.cfo.claim'), { job: 'cx-old', at: at(3) });
  const log = path.join(f.root, 'sent');
  const script = path.join(f.root, 'retry.mjs');
  fs.writeFileSync(script, `import fs from 'node:fs';
import { retryReportText, reportScheduler } from './_zk/lib/finance.mjs';
const [id, log, now] = process.argv.slice(2);
const tick = reportScheduler((role, job) => {
  fs.appendFileSync(log, job + '\\n');
  return { ok: true };
}, () => {});
tick(Number(now));
try { retryReportText('daily', id); console.log(200); }
catch (e) { console.log(e.status); }
tick(Number(now));`);
  const results = await Promise.all([0, 1].map(() => promisify(execFile)(process.execPath, [script, r.id, log, String(at(20, 7))])));
  assert.deepEqual(results.map((v) => Number(v.stdout)).sort(), [200, 409]);
  const current = f.getReport(r.kind, r.id);
  assert.notEqual(current.jobs.cfo, 'cx-old');
  assert.deepEqual(fs.readFileSync(log, 'utf8').trim().split('\n'), [current.jobs.cfo]);
});

test('分叉对话去重：第二个是第一个的完整复制再加一轮新的，总数等于第一个加新的一轮', async (t) => {
  const f = await setup(t);
  f.config({ claude: { contextWindow: 100 } });
  const writeSession = (session, project, hookTime, rows, stopTime) => {
    const file = path.join(f.root, session + '.jsonl');
    fs.writeFileSync(file, lines(...rows));
    f.C.appendEvent({ event: 'start', session, project, transcript: file, t: hookTime });
    if (stopTime != null) f.C.appendEvent({ event: 'stop', session, project, transcript: file, t: stopTime });
    return file;
  };
  const shared = [
    assistant(at(2, 0), 'u0', 5, 1), // ungrouped
    user(at(2, 1), '第一轮'),
    assistant(at(2, 1), 'm1', 10, 4, 80), // ctxHigh (used=90 >= 80)
    { type: 'system', subtype: 'compact_boundary', timestamp: at(2, 1, 1) },
    { type: 'assistant', uuid: 'uuid-m2', timestamp: at(2, 1, 2), message: { usage: { input_tokens: 6, output_tokens: 2 } } }, // 没 message.id，用 uuid
  ];
  const extra = [
    user(at(2, 3), '新的一轮'),
    assistant(at(2, 3), 'm3', 20, 5),
  ];
  // 原对话结束更晚，但首个钩子事件更早，重复消息应归原对话
  writeSession('orig-1111', '甲', at(2, 0), shared, at(2, 5));
  writeSession('fork-2222', '乙', at(2, 2), [...shared, ...extra], at(2, 4));

  const r = f.computeReport('daily', at(2));
  assert.equal(r.dedup, true);
  assert.deepEqual([r.numbers.total, r.numbers.cached, r.numbers.calls, r.numbers.ctxHigh, r.numbers.compacted], [53, 80, 4, 1, 1]);
  assert.deepEqual(r.byProject, [{ name: '甲', total: 28 }, { name: '乙', total: 25 }]);
  assert.deepEqual(r.top.map(({ session, turn, total }) => [session, turn, total]), [
    ['fork-2222', 2, 25],
    ['orig-1111', 1, 22],
  ]);
});

test('分叉对话去重：三个文件互相重复，中间一个只有前半段', async (t) => {
  const f = await setup(t);
  f.config({ claude: { contextWindow: 100 } });
  const writeSession = (session, project, hookTime, rows, stopTime) => {
    const file = path.join(f.root, session + '.jsonl');
    fs.writeFileSync(file, lines(...rows));
    f.C.appendEvent({ event: 'start', session, project, transcript: file, t: hookTime });
    if (stopTime != null) f.C.appendEvent({ event: 'stop', session, project, transcript: file, t: stopTime });
  };
  const firstHalf = [
    user(at(2, 1), '前半段'),
    assistant(at(2, 1), 'm1', 10, 2, 80), // used=90 >= 80
    { type: 'system', subtype: 'compact_boundary', timestamp: at(2, 1, 1) },
  ];
  const turn2Base = [
    user(at(2, 3), '后半段'),
    assistant(at(2, 3), 'm2', 20, 5),
  ];
  const turn2More = [
    assistant(at(2, 3, 1), 'm3', 8, 2),
    { type: 'system', subtype: 'compact_boundary', timestamp: at(2, 3, 2) },
  ];
  writeSession('s1-earliest', '甲', at(2, 1), [...firstHalf, ...turn2Base], at(2, 6));
  writeSession('s2-middle', '乙', at(2, 2), firstHalf, at(2, 2, 30)); // 只有前半段，全部重复
  writeSession('s3-latest', '丙', at(2, 3), [...firstHalf, ...turn2Base, ...turn2More], at(2, 4)); // 第 2 轮只有一部分重复

  const r = f.computeReport('daily', at(2));
  assert.deepEqual([r.numbers.total, r.numbers.cached, r.numbers.calls, r.numbers.ctxHigh, r.numbers.compacted], [47, 80, 3, 1, 2]);
  assert.deepEqual(r.byProject, [{ name: '甲', total: 37 }, { name: '丙', total: 10 }]);
  assert.deepEqual(r.top.map(({ session, turn, total }) => [session, turn, total]), [
    ['s1-earliest', 2, 25],
    ['s1-earliest', 1, 12],
    ['s3-latest', 2, 10],
  ]);
});

test('分叉对话去重：子任务文件被复制到两个对话的 subagents 下，只算一次', async (t) => {
  const f = await setup(t);
  const f1 = transcript(f, 'sub-orig-1', '甲', user(at(2, 1), '甲'), assistant(at(2, 1), 'a1', 10, 0));
  const f2 = path.join(f.root, 'sub-fork-2.jsonl');
  fs.writeFileSync(f2, lines(user(at(2, 1), '甲'), assistant(at(2, 1), 'a1', 10, 0), user(at(2, 2), '乙'), assistant(at(2, 2), 'b1', 5, 0)));
  f.C.appendEvent({ event: 'start', session: 'sub-fork-2', project: '乙', transcript: f2, t: at(2, 2) });

  const subRow = { ...assistant(at(2, 1, 5), 'sub-m1', 7, 3, 4), isSidechain: true };
  for (const [file, name] of [[f1, 'agent-1.jsonl'], [f2, 'agent-copy.jsonl']]) {
    const dir = path.join(file.slice(0, -6), 'subagents');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, name), lines(subRow));
  }

  const r = f.computeReport('daily', at(2));
  assert.deepEqual([r.numbers.total, r.numbers.cached, r.numbers.calls], [25, 4, 3]);
  assert.deepEqual(r.byRole, [{ id: 'pm', name: '项目经理', engine: 'claude', total: 15 }, { id: 'subtask', name: '子任务', engine: 'claude', total: 10 }]);
  assert.deepEqual(r.byProject, [{ name: '甲', total: 20 }, { name: '乙', total: 5 }]);
});

test('上一期旧报表没有 dedup 或 fullUsage 时 prevTotal 用重算的数，两个都有才沿用存档', async (t) => {
  const f = await setup(t);
  transcript(f, 'prev-orig', '甲', user(at(1, 10), '昨天'), assistant(at(1, 10), 'p1', 10, 0), user(at(2, 10), '今天'), assistant(at(2, 10), 't1', 20, 0));
  const f2 = path.join(f.root, 'prev-fork.jsonl');
  fs.writeFileSync(f2, lines(user(at(1, 10), '昨天'), assistant(at(1, 10), 'p1', 10, 0), user(at(2, 11), '新'), assistant(at(2, 11), 't2', 5, 0)));
  f.C.appendEvent({ event: 'start', session: 'prev-fork', project: '甲', transcript: f2, t: at(2, 11) });

  const prevFile = f.reportFile('daily', '2025-06-01');
  fs.mkdirSync(path.dirname(prevFile), { recursive: true });
  f.C.writeJSON(prevFile, { kind: 'daily', id: '2025-06-01', numbers: { total: 99 } });

  const r1 = f.computeReport('daily', at(2));
  assert.deepEqual([r1.dedup, r1.fullUsage], [true, true]);
  assert.deepEqual([r1.numbers.prevTotal, r1.numbers.total], [10, 25]);

  // 去过重、但外派用量还按旧算法记的，也不能直接拿来比
  f.C.writeJSON(prevFile, { kind: 'daily', id: '2025-06-01', dedup: true, numbers: { total: 99 } });
  assert.equal(f.computeReport('daily', at(2)).numbers.prevTotal, 10);

  f.C.writeJSON(prevFile, { kind: 'daily', id: '2025-06-01', dedup: true, fullUsage: true, numbers: { total: 99 } });
  assert.equal(f.computeReport('daily', at(2)).numbers.prevTotal, 99);
});

test('没有消息编号的旧记录照常算', async (t) => {
  const f = await setup(t);
  const noId = (timestamp, input_tokens, output_tokens) =>
    ({ type: 'assistant', timestamp, message: { usage: { input_tokens, output_tokens } } });
  transcript(f, 'noid-1', '甲', noId(at(2, 0), 3, 1), user(at(2, 1), '一'), noId(at(2, 1), 10, 2));
  const f2 = path.join(f.root, 'noid-2.jsonl');
  fs.writeFileSync(f2, lines(noId(at(2, 0), 3, 1), user(at(2, 1), '一'), noId(at(2, 1), 10, 2)));
  f.C.appendEvent({ event: 'start', session: 'noid-2', project: '甲', transcript: f2, t: at(2, 2) });

  const rows = f.H.claudeTranscript(f2);
  assert.equal('id' in rows.ungrouped[0], false);
  assert.equal('id' in rows.turns[0].usageRows[0], false);

  const r = f.computeReport('daily', at(2));
  assert.deepEqual([r.numbers.total, r.numbers.calls], [32, 4]);
});

test('分叉后马上手动压缩：标记落在复制来的上一轮里，仍算一次，复制来的旧压缩不重复算', async (t) => {
  const f = await setup(t);
  const shared = [
    user(at(2, 1), '旧的一轮'),
    assistant(at(2, 1), 'm1', 10, 2),
    { type: 'system', subtype: 'compact_boundary', timestamp: at(2, 1, 1) },
  ];
  transcript(f, 'compact-orig', '甲', ...shared);
  const fork = path.join(f.root, 'compact-fork.jsonl');
  fs.writeFileSync(fork, lines(...shared, { type: 'system', subtype: 'compact_boundary', timestamp: at(2, 2) }));
  f.C.appendEvent({ event: 'start', session: 'compact-fork', project: '甲', transcript: fork, t: at(2, 2) });

  const r = f.computeReport('daily', at(2));
  assert.deepEqual([r.numbers.total, r.numbers.compacted], [12, 2]);
});

test('上一期是没有 dedup 的旧休市报表：prevTotal 仍是 0，不变成没有数据', async (t) => {
  const f = await setup(t);
  transcript(f, 'after-rest', '甲', user(at(2, 1), '今天'), assistant(at(2, 1), 'm1', 10, 0));
  assert.equal(f.computeReport('daily', at(2)).numbers.prevTotal, null, '没有上一期报表');

  const prevFile = f.reportFile('daily', '2025-06-01');
  fs.mkdirSync(path.dirname(prevFile), { recursive: true });
  f.C.writeJSON(prevFile, { kind: 'daily', id: '2025-06-01', status: 'closed', numbers: { total: 0 } });
  assert.equal(f.computeReport('daily', at(2)).numbers.prevTotal, 0);
});

test('给模型的输入用本机可读时间并附全期合计，提示词提醒写清时段和优先比全期，不改原报表数据', async (t) => {
  const f = await setup(t);
  fs.mkdirSync(f.financeDir, { recursive: true });
  const claudeReset = at(2, 6, 30);
  const claudeSevenReset = at(5, 12, 15);
  const codexReset = at(2, 5, 45);
  const codexLongReset = at(6, 8, 20);
  fs.writeFileSync(f.quotaFile, lines(
    {
      t: at(2, 1, 10),
      claude: { five: 30, seven: 10, fiveResetsAt: Math.floor(claudeReset / 1000), sevenResetsAt: Math.floor(claudeSevenReset / 1000) },
      codex: { at: at(2, 1, 5), short: 20, long: 40, shortResetsAt: codexReset, longResetsAt: codexLongReset, shortLabel: '5 小时', longLabel: '7 天' },
    },
  ));
  transcript(f, 'fmt-cl', '甲', user(at(2, 10), '干活'), assistant(at(2, 10), 'c1', 10, 5));
  job(f, 'fmt-cx', 'codex', '甲', 'backend', at(2, 23), at(2, 23, 5), { mode: 'write', usage: { input: 30, output: 10 } });
  job(f, 'fmt-gm', 'gemini', '甲', 'ideas', at(3, 14), at(3, 14, 5), { mode: 'plan', usage: { input: 20, output: 5 } });

  const daily = f.computeReport('daily', at(2));
  const recent = f.computeReport('7d', at(2));
  const weekly = f.computeReport('weekly', at(2));
  const dailyBefore = JSON.stringify(daily);
  const recentBefore = JSON.stringify(recent);

  const dIn = f.modelInput(daily);
  assert.equal(dIn.from, fmtDT(daily.from));
  assert.equal(dIn.to, fmtDT(daily.to));
  assert.deepEqual(dIn.series.total, { claude: 15, codex: 40, gemini: 0, deepseek: 0 });
  assert.equal(dIn.series.rows.length, 24);
  assert.deepEqual(Object.keys(dIn.series.rows[23]).sort(), ['claude', 'codex', 'deepseek', 'gemini', 'time']);
  assert.equal(dIn.series.rows[23].time, '23:00');
  assert.equal(dIn.series.rows[23].codex, 40);
  assert.equal(dIn.quota.claude.samples[0].time, fmtHM(at(2, 1, 10)));
  assert.equal('t' in dIn.quota.claude.samples[0], false);
  assert.deepEqual(dIn.quota.claude.fiveResets, [fmtHM(claudeReset)]);
  assert.equal(dIn.quota.codex.samples[0].time, fmtHM(at(2, 1, 5)));
  assert.equal('t' in dIn.quota.codex.samples[0], false);
  assert.deepEqual(dIn.quota.codex.shortResets, [fmtHM(codexReset)]);
  assert.deepEqual(dIn.quota.gemini, { total: 0 });

  const cfoPrompt = f.reportPrompt(daily, 'cfo');
  const copyPrompt = f.reportPrompt({ ...daily, cfo }, 'copy');
  assert.match(cfoPrompt, /必须写出是几点/);
  assert.match(cfoPrompt, /series\.total.*全期合计/);
  assert.match(copyPrompt, /带上几点/);
  assert.match(copyPrompt, /全期合计/);
  for (const ms of [daily.from, daily.to, daily.series[0].t, daily.series[23].t, claudeReset, codexReset]) {
    assert.ok(!cfoPrompt.includes(String(ms)), `财务官提示词不应含毫秒时间戳 ${ms}`);
    assert.ok(!copyPrompt.includes(String(ms)), `文案高手提示词不应含毫秒时间戳 ${ms}`);
  }
  const copyPayload = JSON.parse(copyPrompt.split('\n本期数据\n')[1]);
  assert.deepEqual([copyPayload.from, copyPayload.to], [fmtDT(daily.from), fmtDT(daily.to)]);

  for (const r of [recent, weekly]) {
    const mIn = f.modelInput(r);
    assert.deepEqual(mIn.series.total, { claude: 15, codex: 40, gemini: 25, deepseek: 0 });
    assert.equal(mIn.series.rows.length, 7);
    assert.equal(mIn.series.rows[0].time, fmtDay(at(2)));
    assert.equal(mIn.series.rows[1].time, fmtDay(at(3)));
    assert.equal(mIn.quota.claude.samples[0].time, `${fmtDay(at(2, 1, 10))} ${fmtHM(at(2, 1, 10))}`);
    assert.deepEqual(mIn.quota.claude.sevenResets, [`${fmtDay(claudeSevenReset)} ${fmtHM(claudeSevenReset)}`]);
    assert.deepEqual(mIn.quota.codex.longResets, [`${fmtDay(codexLongReset)} ${fmtHM(codexLongReset)}`]);
  }

  assert.equal(JSON.stringify(daily), dailyBefore);
  assert.equal(JSON.stringify(recent), recentBefore);
});

// 额度暂停的几条：打开暂停和接力，经真实的派单入口派给三家的假命令。
// usage() 写各家 5 小时额度用了百分之几，没写的算 10；calls() 是三家各收到了什么
async function quotaSetup(t) {
  const f = await setup(t);
  const { C } = f;
  // 这台机器上真实的 Codex 会话记录不能影响测试
  const codexHome = process.env.CODEX_HOME;
  process.env.CODEX_HOME = path.join(f.root, 'no-codex');
  t.after(() => { if (codexHome == null) delete process.env.CODEX_HOME; else process.env.CODEX_HOME = codexHome; });
  const log = path.join(f.root, 'calls.jsonl');
  const reply = {
    claude: "console.log(JSON.stringify({ type: 'result', result: fenced, is_error: false }));",
    codex: "fs.writeFileSync(args[args.indexOf('-o') + 1], text); console.log(JSON.stringify({ type: 'turn.completed', usage: { input_tokens: 4 } }));",
    gemini: "console.log(JSON.stringify({ event: 'result', result: { status: 'SUCCESS', response: fenced } }));",
  };
  const commands = Object.fromEntries(Object.entries(reply).map(([engine, say]) => [engine, { command: writeCommand(path.join(f.home, `fake-${engine}.mjs`), [
    "const fs = require('node:fs'), args = process.argv.slice(2);",
    "const prompt = args.includes('-p') ? args[args.indexOf('-p') + 1] : args.at(-1);",
    `fs.appendFileSync(${JSON.stringify(log)}, JSON.stringify({ engine: '${engine}', prompt, schema: args.includes('--output-schema') }) + '\\n');`,
    `const text = /的要点$/.test(prompt.split('\\n')[0]) ? ${JSON.stringify(JSON.stringify(cfo))} : ${JSON.stringify(JSON.stringify(copy))};`,
    "const fenced = '写好了：\\n```json\\n' + text + '\\n```';",
    say,
  ].join('\n'), { promptInArgs: true }) }]));
  const relay = (enabled) => f.config({ pause: { threshold: 90 }, failover: { enabled, order: ['claude', 'codex', 'gemini'] }, ...commands });
  relay(true);
  const usage = (used = {}) => {
    const updated = Date.now(), resetsAt = updated + 3600000;
    C.writeJSON(path.join(C.STATE, 'usage-claude.json'), { updated, rate_limits: { five_hour: { used_percentage: used.claude ?? 10, resets_at: Math.floor(resetsAt / 1000) } } });
    for (const e of ['codex', 'gemini']) C.writeJSON(path.join(C.STATE, `usage-${e}.json`), { updated, short: { used: used[e] ?? 10, resetsAt }, long: null });
  };
  const request = await api(f);
  const { dispatchReport } = await import(pathToFileURL(path.join(f.home, 'app/server.mjs')));
  transcript(f, 'quota', '甲', user(at(2, 10), '干活'), assistant(at(2, 10), 'a', 6, 4));
  const notices = [];
  const reports = () => [f.getReport('daily', '2025-06-02'), f.getReport('7d', '2025-05-27')];
  const written = async (index, stage) => {
    const id = reports()[index].jobs[stage];
    assert.ok(id, `第 ${index + 1} 期的 ${stage} 还没派出`);
    assert.ok(await until(() => C.getJob(id)?.status === 'done'), JSON.stringify(C.getJob(id)));
    return C.getJob(id);
  };
  return { ...f, request, relay, usage, dispatchReport, notices, reports, written, tick: f.reportScheduler(dispatchReport, (...msg) => notices.push(msg)),
    calls: () => C.readText(log).split('\n').filter(Boolean).map((l) => JSON.parse(l)) };
}

test('财务官、文案高手用的那家额度暂停：报表换一家写，派活单一字不差，照样出完；只换这一单，不改职位、不算顶班', async (t) => {
  const f = await quotaSetup(t);
  const { C, tick, usage, reports, written, calls } = f;
  const first = [], second = [];
  for (const index of [0, 1]) {
    usage({ codex: 91 });
    tick(at(3, 8, index * 2));
    first.push(await written(index, 'cfo'));
    // 文案那一步：Antigravity 暂停，排在最前面的 Claude Code 也暂停，轮到 Codex
    usage({ gemini: 95, claude: 92 });
    tick(at(3, 8, index * 2 + 1));
    second.push(await written(index, 'copy'));
  }
  tick(at(3, 8, 4));
  const done = reports();
  assert.deepEqual(done.map((r) => [r.status, r.error, r.cfo, r.copy]), [['done', null, cfo, copy], ['done', null, cfo, copy]]);
  assert.equal(f.notices.length, 2);

  const cfg = C.loadConfig();
  for (const [stage, jobs, from, to, model, note] of [
    ['cfo', first, 'codex', 'claude', cfg.claude.model, /^Codex 的 5 小时额度已用 91%（约 \d\d:\d\d 恢复），已暂停派活，这一单换小时工来写。$/],
    ['copy', second, 'gemini', 'codex', cfg.codex.review.model, /^Antigravity 的 5 小时额度已用 95%（约 \d\d:\d\d 恢复），已暂停派活，这一单换小时工（Codex）来写。$/],
  ]) {
    jobs.forEach((job, i) => {
      assert.deepEqual([job.kind, job.model, job.failoverTried, job.warnings.length], [to, model, [from, to], 1]);
      assert.match(job.warnings[0], note);
      for (const key of ['coveringFor', 'handoff', 'handoffCard', 'lowQuota']) assert.equal(job[key], undefined, key);
      assert.equal(job.task, f.reportPrompt(done[i], stage));
    });
  }
  // 真正交给模型的也是派活单原文，前后什么都没加；文案高手的单在 Codex 上不带财务官的格式文件
  assert.deepEqual(calls().map((c) => [c.engine, c.schema]), [['claude', false], ['codex', false], ['claude', false], ['codex', false]]);
  assert.deepEqual(calls().map((c) => c.prompt).sort(), done.flatMap((r) => ['cfo', 'copy'].map((stage) => f.reportPrompt(r, stage))).sort());
  assert.deepEqual(['cfo', 'copywriter'].map((id) => C.findRole(id).engine), ['codex', 'gemini']);
  assert.equal(fs.existsSync(path.join(C.STATE, 'cover.json')), false);
  // 外派记录里看得出换过人
  const rows = f.H.callsPage(new URLSearchParams('role=cfo&project=__none__')).items;
  assert.deepEqual(rows.map((c) => [c.engine, /已暂停派活/.test(c.warnings[0])]), [['claude', true], ['claude', true]]);
});

test('三家都暂停：报表停在那一步等着，不派单、不标失败、不重复记事；有一家恢复了，下一次检查就接着写完', async (t) => {
  const f = await quotaSetup(t);
  const { C, tick, usage, reports, written, calls } = f;
  const all = { claude: 95, codex: 95, gemini: 95 };
  const claimed = () => ['daily', '7d'].flatMap((kind) => fs.readdirSync(path.join(f.financeDir, kind))).filter((name) => name.endsWith('.claim'));
  // 日报刚认领单号、还没派出去，三家就都暂停了：派单命令自己拦下，单号放掉。最近 7 天的认领之前就看得到，不认领
  usage();
  f.reportScheduler((...args) => { usage(all); return f.dispatchReport(...args); }, () => {})(at(3, 8));
  const held = reports();
  assert.deepEqual(held.map((r) => [r.status, r.jobs, r.error, r.numbers.total]),
    [['cfo', { cfo: null, copy: null }, null, 10], ['cfo', { cfo: null, copy: null }, null, 10]], '数字照常在，停在写要点这一步');
  assert.deepEqual([claimed(), C.readJobs(), calls()], [[], [], []]);
  const events = f.H.historyEvents().length;
  for (const minute of [1, 2, 3]) tick(at(3, 8, minute));
  assert.deepEqual(reports(), held, '等着的时候不再写报表文件');
  assert.deepEqual([claimed(), C.readJobs(), f.H.historyEvents().length, f.notices, C.listInbox()], [[], [], events, [], []]);

  for (const index of [0, 1]) {
    const minute = 4 + index * 4;
    usage({ claude: 95, codex: 95 });
    tick(at(3, 8, minute));
    assert.equal((await written(index, 'cfo')).kind, 'gemini');
    // 要点写好了又都暂停：要点先存下，停在写文字这一步
    usage(all);
    tick(at(3, 8, minute + 1));
    const half = reports(), r = half[index];
    assert.deepEqual([r.status, r.cfo, r.jobs.copy, r.error], ['copy', cfo, null, null]);
    if (index === 0) assert.deepEqual(half[1], held[1], '前一期还没写完，后一期继续等');
    tick(at(3, 8, minute + 2));
    assert.deepEqual([reports(), C.readJobs().length], [half, 2 * index + 1]);

    usage({ claude: 95, gemini: 95 });
    tick(at(3, 8, minute + 3));
    assert.equal((await written(index, 'copy')).kind, 'codex');
  }
  tick(at(3, 8, 12));
  assert.deepEqual(reports().map((r) => [r.status, r.copy]), [['done', copy], ['done', copy]]);
  assert.deepEqual([C.readJobs().length, f.notices.length], [4, 2]);
  assert.deepEqual(f.H.historyEvents().filter((e) => e.event === 'report').map((e) => [e.kind, e.status]), [['daily', 'done'], ['7d', 'done']]);
});

test('列表、单期和补写接口按当前额度标明等待，不把标记存进报表', async (t) => {
  const f = await quotaSetup(t);
  const { request, usage, reports, C } = f;
  usage({ claude: 95, codex: 95, gemini: 95 });
  f.tick(at(3, 8));
  const [daily, recent] = reports();
  const file = f.reportFile(recent.kind, recent.id);
  C.writeJSON(file, { ...recent, status: 'text-failed', cfo, jobs: { cfo: 'cx-done', copy: 'gm-failed' } });
  const check = async (r, expected) => {
    const list = (await request('/api/reports?kind=' + r.kind)).body.items;
    const single = (await request('/api/reports/' + r.kind + '/' + r.id)).body;
    assert.equal(list.find((i) => i.id === r.id).waitingForQuota, expected);
    assert.equal(single.waitingForQuota, expected);
    assert.equal('waitingForQuota' in C.readJSON(f.reportFile(r.kind, r.id)), false);
  };
  await check(daily, true);
  await check(recent, false);
  const retry = await request('/api/reports/7d/' + recent.id + '/retry', 'POST');
  assert.deepEqual([retry.code, retry.body.status, retry.body.waitingForQuota], [200, 'copy', true]);
  await check(recent, true);
  const before = reports();
  usage({ claude: 95, gemini: 95 });
  await check(daily, false);
  await check(recent, false);
  assert.deepEqual(reports(), before, '不用等后台再跑一轮，接口就能看到恢复');
});

for (const fail of [false, true]) test('三家暂停 3 天后两种报表逐期写完要点和文字，' + (fail ? '中间失败不挡后面' : '六期都写完'), async (t) => {
  const f = await quotaSetup(t);
  const { C } = f;
  transcript(f, 'more', '甲', ...[3, 4].flatMap((d) => [user(at(d, 10), '干活'), assistant(at(d, 10), 'm' + d, 6, 4)]));
  const sent = [];
  const dispatch = (role, id, prompt) => {
    const { kind, id: period } = JSON.parse(prompt.split('\n本期数据\n')[1]);
    assert.equal(C.readJobs().some((j) => j.status === 'running'), false, '上一张还在跑');
    sent.push([kind, period, role]);
    C.saveJob({ id, source: 'finance', status: 'running', pid: process.pid, started: C.now() });
    return { ok: true };
  };
  const tick = f.reportScheduler(dispatch, () => {});
  const periods = [3, 4, 5].flatMap((d) => [['daily', f.dateId(at(d - 1))], ['7d', f.dateId(at(d - 7))]]);
  const read = () => periods.map(([kind, id]) => f.getReport(kind, id));
  f.usage({ claude: 95, codex: 95, gemini: 95 });
  for (const day of [3, 4, 5]) tick(at(day, 8));
  assert.deepEqual(sent, []);
  assert.ok(read().every((r) => r.status === 'cfo' && !r.jobs.cfo));
  f.usage({ claude: 95, codex: 95 });
  const expected = periods.flatMap(([kind, id]) => [[kind, id, 'cfo'], [kind, id, 'copywriter']]);
  for (const [i, step] of expected.entries()) {
    tick(at(5, 9, i));
    f.reportScheduler(dispatch, () => {})(at(5, 9, i)); // 重启也得等这张做完
    assert.equal(sent.length, i + 1);
    assert.deepEqual(sent[i], step);
    const running = C.readJobs().filter((j) => j.status === 'running');
    assert.equal(running.length, 1);
    const id = running[0].id;
    fs.writeFileSync(C.jobResult(id), JSON.stringify(step[2] === 'cfo' ? cfo : copy));
    C.updateJob(id, { status: fail && i === 5 ? 'failed' : 'done', ended: C.now() });
  }
  tick(at(5, 9, 12));
  assert.deepEqual(sent, expected);
  assert.deepEqual(read().map((r) => r.status), periods.map((_, i) => fail && i === 2 ? 'text-failed' : 'done'));
});

test('报表里只剩单号，工单和认领文件都找不到时沿用原单号补派，后一期照常写', async (t) => {
  const f = await setup(t);
  transcript(f, 'missing', '甲', user(at(2), '干活'), assistant(at(2), 'a', 6, 4));
  const r = f.computeReport('daily', at(2));
  r.status = 'cfo';
  r.jobs.cfo = f.C.newId('cx');
  const file = f.reportFile(r.kind, r.id);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  f.C.writeJSON(file, r);
  const sent = [];
  const tick = f.reportScheduler(instantText(f, sent, () => at(3, 8)), () => {});
  tick(at(3, 8));
  assert.equal(f.C.getJob(r.jobs.cfo).status, 'done');
  assert.deepEqual(sent, [['cfo', 'daily', r.id]]);
  for (let i = 1; i <= 4; i++) tick(at(3, 8, i));
  assert.deepEqual([f.getReport(r.kind, r.id).status, f.getReport('7d', '2025-05-27').status], ['done', 'done']);
  assert.equal(sent.length, 4);
});

test('报表单迟迟没有进程号，满两分钟放掉旧单，换单号写完后继续下一期', async (t) => {
  const f = await setup(t);
  const { C } = f;
  transcript(f, 'lost', '甲', user(at(2), '干活'), assistant(at(2), 'a', 6, 4));
  const sent = [];
  const finish = instantText(f, sent, () => at(3, 8));
  let lost;
  const tick = f.reportScheduler((role, id, prompt) => {
    if (lost) return finish(role, id, prompt);
    lost = id;
    C.saveJob({ id, source: 'finance', status: 'running', started: iso(at(3, 8)) });
    return { ok: true };
  }, () => {});
  const daily = () => f.getReport('daily', '2025-06-02');
  tick(at(3, 8));
  tick(at(3, 8, 1));
  assert.equal(daily().jobs.cfo, lost);
  tick(at(3, 8, 2));
  assert.equal(C.getJob(lost).status, 'lost');
  assert.equal(daily().jobs.cfo, null);
  assert.deepEqual(sent, []);
  for (let i = 3; i <= 7; i++) tick(at(3, 8, i));
  assert.notEqual(daily().jobs.cfo, lost);
  assert.deepEqual(sent.map(([role, kind]) => [role, kind]), [
    ['cfo', 'daily'], ['copywriter', 'daily'], ['cfo', '7d'], ['copywriter', '7d'],
  ]);
  assert.deepEqual([daily().status, f.getReport('7d', '2025-05-27').status], ['done', 'done']);
});

test('更早的日报点了补写，等正在排队、断网重试的最近 7 天写完再派，不漏掉补写', async (t) => {
  const f = await setup(t);
  const { C } = f;
  transcript(f, 'wait', '甲', user(at(2), '干活'), assistant(at(2), 'a', 6, 4));
  const now = at(12, 7);
  const daily = { ...f.computeReport('daily', at(2)), status: 'text-failed' };
  const recent = { ...f.computeReport('7d', at(2)), status: 'cfo', jobs: { cfo: 'cx-first', copy: null } };
  for (const r of [daily, recent]) {
    const file = f.reportFile(r.kind, r.id);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    C.writeJSON(file, r);
  }
  const sent = [];
  const tick = f.reportScheduler(instantText(f, sent, () => now), () => {});
  C.saveJob({ id: 'cx-first', source: 'finance', status: 'queued' });
  tick(now);
  f.retryReportText('daily', daily.id);
  tick(now);
  assert.deepEqual(sent, []);
  C.updateJob('cx-first', { status: 'failed', retrying: true, netRetryAt: now + 60000, pid: process.pid });
  tick(now);
  assert.deepEqual(sent, []);
  C.updateJob('cx-first', { retrying: false, retriedBy: 'cx-next' });
  C.saveJob({ id: 'cx-next', source: 'finance', status: 'running', pid: process.pid });
  tick(now);
  assert.deepEqual(sent, []);
  fs.writeFileSync(C.jobResult('cx-next'), JSON.stringify(cfo));
  C.updateJob('cx-next', { status: 'done' });
  for (let i = 0; i < 4; i++) tick(now);
  assert.deepEqual(sent, [['copywriter', '7d', recent.id], ['cfo', 'daily', daily.id], ['copywriter', 'daily', daily.id]]);
  for (const r of [daily, recent]) assert.equal(f.getReport(r.kind, r.id).status, 'done');
});

test('出报表的单：没暂停的由职位自己写；在冷却、停用的也换一家；断网重来的接着用原来那家；关掉接力的等它恢复，停用的照样换', async (t) => {
  const f = await quotaSetup(t);
  const { C, usage, dispatchReport, calls } = f;
  const [R, Z] = await Promise.all(['relay', 'zk'].map((name) => import(pathToFileURL(path.join(f.home, 'lib', name + '.mjs')))));
  fs.mkdirSync(f.financeDir, { recursive: true });
  const prompt = f.reportPrompt(f.computeReport('daily', at(2)), 'cfo');
  const settled = async (id) => {
    assert.ok(await until(() => C.getJob(id)?.status === 'done'), JSON.stringify(C.getJob(id)));
    return C.getJob(id);
  };
  const write = async (id) => {
    const sent = dispatchReport('cfo', id, prompt);
    assert.ok(sent.ok, sent.out);
    return settled(id);
  };
  const off = (engine) => C.writeJSON(C.ENGINES_OFF_FILE, engine ? { [engine]: { at: Date.now(), changed: [] } } : {});

  // 快满了但还没到暂停线：和以前一样，Codex 照旧带格式文件
  usage({ codex: 89 });
  const role = C.findRole('cfo');
  const own = await write('cx-0603-080000-ab01');
  assert.deepEqual([own.kind, own.model, own.effort, own.failoverTried, own.warnings], ['codex', role.model, role.effort, undefined, []]);
  assert.deepEqual(calls(), [{ engine: 'codex', prompt, schema: true }]);

  // Codex 在冷却，排在前面的 Claude Code 停用着：轮到 Antigravity
  usage();
  R.setCooldown('codex', { until: Date.now() + 3600000, reason: '额度用完了' });
  off('claude');
  const cooled = await write('cx-0603-080000-ab02');
  assert.deepEqual([cooled.kind, cooled.failoverTried], ['gemini', ['codex', 'gemini']]);
  assert.match(cooled.warnings[0], /^Codex 额度用完了（约 \d+ 分钟后恢复），这一单换小时工（Antigravity）来写。$/);

  // 职位用的那家停用着
  R.clearCooldown('codex');
  off('codex');
  const swapped = await write('cx-0603-080000-ab03');
  assert.deepEqual([swapped.kind, swapped.warnings], ['claude', ['Codex 已停用，这一单换小时工来写。']]);

  // 已经派出去、断网重来的：三家都暂停也接着用原来那家，不会被拦下
  usage({ claude: 95, codex: 95, gemini: 95 });
  const retry = await settled(Z.followJob(swapped, swapped.task, {}, { netRetryCount: 1, fresh: true }).id);
  assert.deepEqual([retry.kind, retry.source, retry.task, retry.warnings], ['claude', 'finance', prompt, []]);

  // 关掉接力：暂停的等它自己恢复，停用的照样换
  f.relay(false);
  off(null);
  usage({ codex: 95 });
  assert.equal(R.reportSeat('codex').engine, null);
  const refused = dispatchReport('cfo', 'cx-0603-080000-ab04', prompt);
  assert.equal(refused.ok, false);
  assert.match(refused.out, /^Codex 的 5 小时额度已用 95%.+现在换不了别家，这份报表先不派。$/m);
  assert.equal(C.getJob('cx-0603-080000-ab04'), null);
  off('codex');
  assert.equal(R.reportSeat('codex').engine, 'claude');
});
