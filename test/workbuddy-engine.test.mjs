// WorkBuddy Code CLI 引擎适配的离线测试：只检查参数怎么拼、stream-json 怎么读；不启动 codebuddy、不碰账号。
import test from 'node:test';
import assert from 'node:assert/strict';
import * as W from '../lib/workbuddy-engine.mjs';

const WIN = 'win32';
const LINUX = 'linux';
const flat = (r) => r.args.join('\u0001');
const valueAfter = (r, flag) => r.args[r.args.indexOf(flag) + 1];

test('只读单：限制工具、只走 stream-json、不带 -y 也不带备用模型', () => {
  const job = { mode: 'read', model: 'deepseek-v4.1-flash', cwd: '/work' };
  const r = W.buildWorkbuddyCommand(job, '查一下 X', {}, LINUX, { addDir: '/zk' });
  assert.equal(r.cmd, 'codebuddy');
  assert.equal(r.cwd, '/work');
  assert.equal(r.args[0], '-p');
  assert.equal(r.args[1], '查一下 X');
  assert.equal(r.stdin, null);
  assert.equal(valueAfter(r, '--output-format'), 'stream-json');
  assert.ok(r.args.includes('--verbose'));
  assert.ok(r.args.includes('--strict-mcp-config'));
  assert.deepEqual(JSON.parse(valueAfter(r, '--settings')), { disableAllHooks: true });
  assert.equal(valueAfter(r, '--model'), 'deepseek-v4.1-flash');
  assert.equal(valueAfter(r, '--tools'), 'Read,Glob,Grep,WebSearch,WebFetch');
  assert.equal(valueAfter(r, '--allowedTools'), 'Read,Glob,Grep,WebSearch,WebFetch');
  assert.equal(valueAfter(r, '--disallowedTools'), 'Edit,Write,MultiEdit,NotebookEdit,Bash,PowerShell');
  assert.equal(valueAfter(r, '--add-dir'), '/zk');
  // 本机 ~/.codebuddy/settings.json 可能配了 bypassPermissions；只读单显式压回 default（2026-12-27 真 CLI 实测）
  assert.equal(valueAfter(r, '--permission-mode'), 'default');
  assert.ok(!r.args.includes('--resume'));
  for (const banned of ['-y', '--dangerously-skip-permissions', '--fallback-model']) {
    assert.ok(!flat(r).includes('\u0001' + banned + '\u0001') && r.args[0] !== banned && !r.args.includes(banned), `不该出现 ${banned}`);
  }
});

test('审查、出报表、拆任务不放开网页；出报表和拆任务不加 --add-dir', () => {
  const review = W.buildWorkbuddyCommand({ mode: 'review', cwd: '/w' }, '审', {}, LINUX, { addDir: '/zk' });
  assert.equal(valueAfter(review, '--tools'), 'Read,Glob,Grep');
  assert.equal(valueAfter(review, '--add-dir'), '/zk');
  for (const source of ['finance', 'task-plan']) {
    const r = W.buildWorkbuddyCommand({ mode: 'read', source, cwd: '/w' }, '出', {}, LINUX, { addDir: '/zk' });
    assert.equal(valueAfter(r, '--tools'), 'Read,Glob,Grep');
    assert.ok(!r.args.includes('--add-dir'));
  }
});

test('写代码：acceptEdits，只许在副本里改文件，命令拦下，续接和思考强度照给', () => {
  const job = { mode: 'write', model: 'hy4', effort: 'xhigh', resumeSession: 'sess-123', cwd: '/worktree' };
  const r = W.buildWorkbuddyCommand(job, '写', {}, LINUX, { addDir: '/zk' });
  assert.equal(valueAfter(r, '--permission-mode'), 'acceptEdits');
  assert.equal(valueAfter(r, '--tools'), 'Read,Glob,Grep,Edit,Write,MultiEdit');
  assert.equal(valueAfter(r, '--disallowedTools'), 'Bash,PowerShell,NotebookEdit');
  assert.equal(valueAfter(r, '--effort'), 'xhigh');
  assert.equal(valueAfter(r, '--resume'), 'sess-123');
  assert.ok(!r.args.includes('--add-dir'));
  assert.ok(!r.args.includes('-y'));
});

test('Windows 上任务正文走标准输入；模型缺省取配置；不认识的思考强度不传', () => {
  const cfg = { workbuddy: { command: 'cbc', model: 'deepseek-v4.1-flash', maxTurns: 12 } };
  const r = W.buildWorkbuddyCommand({ mode: 'consult', effort: 'ultra', cwd: 'C:\\w' }, '很长的任务'.repeat(5000), cfg, WIN);
  assert.equal(r.cmd, 'cbc');
  assert.equal(r.args[0], '-p');
  assert.equal(r.stdin, '很长的任务'.repeat(5000));
  assert.equal(valueAfter(r, '--model'), 'deepseek-v4.1-flash');
  assert.equal(valueAfter(r, '--max-turns'), '12');
  assert.ok(!r.args.includes('ultra'));
  assert.ok(!r.args.includes('--effort'));
  assert.ok(r.args.every((a) => a !== r.stdin));
});

test('extraArgs 里的全放行、会话、模型、权限开关被去掉，普通选项保留并报告', () => {
  const { kept, dropped } = W.splitWorkbuddyExtra([
    '-y', '--dangerously-skip-permissions', '--continue', '--resume', 'abc', '--model', 'x',
    '--permission-mode', 'bypassPermissions', '--tools', 'Bash', '--mcp-config', 'a.json', '--settings', '{"x":1}',
    '--max-turns', '3', '--foo=1', '--bar', 'baz',
  ]);
  assert.deepEqual(kept, ['--max-turns', '3', '--foo=1', '--bar', 'baz']);
  assert.ok(dropped.includes('-y'));
  assert.ok(dropped.includes('--dangerously-skip-permissions'));
  assert.ok(dropped.includes('--resume abc'));
  assert.ok(dropped.includes('--model x'));
  assert.ok(dropped.includes('--permission-mode bypassPermissions'));
  assert.ok(dropped.includes('--tools Bash'));
  assert.ok(dropped.includes('--mcp-config a.json'));
  const r = W.buildWorkbuddyCommand({ mode: 'read', cwd: '/w' }, 't', { workbuddy: { extraArgs: ['-y', '--max-turns', '3'] } }, LINUX);
  assert.deepEqual(r.dropped, ['-y']);
  assert.ok(!r.args.includes('-y'));
  assert.equal(valueAfter(r, '--max-turns'), '3');
});

test('读 stream-json：会话号、模型、结果、用量、工具和错误', () => {
  const log = [
    JSON.stringify({ type: 'system', subtype: 'init', session_id: 's-1', model: 'deepseek-v4.1-flash', timestamp: '2026-12-27T06:00:00.000Z' }),
    '不是 JSON 的一行诊断',
    JSON.stringify({ type: 'assistant', timestamp: '2026-12-27T06:00:01.000Z', message: { content: [
      { type: 'text', text: '先看看文件' },
      { type: 'tool_use', id: 'tu-1', name: 'Read', input: { file_path: 'a.md' } },
    ], usage: { input_tokens: 10, cache_read_input_tokens: 5, output_tokens: 3 } } }),
    JSON.stringify({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'tu-1', is_error: true, content: '读不到' }] } }),
    JSON.stringify({ type: 'system', subtype: 'usage_update', usage: { input_tokens: 12, output_tokens: 4 } }),
    JSON.stringify({ type: 'assistant', message: { content: [{ type: 'text', text: '这是一行结果' }] } }),
    JSON.stringify({ type: 'result', subtype: 'success', result: '  最终答复  ', is_error: false, session_id: 's-1',
      usage: { input_tokens: 100, cache_creation_input_tokens: 20, cache_read_input_tokens: 40, output_tokens: 30, output_tokens_details: { thinking_tokens: 7 } } }),
    '',
  ].join('\n');
  const out = W.parseWorkbuddyStream(log);
  assert.equal(out.sessionId, 's-1');
  assert.equal(out.model, 'deepseek-v4.1-flash');
  assert.equal(out.result, '最终答复');
  assert.equal(out.assistant, '这是一行结果');
  assert.equal(out.reply, '最终答复');
  assert.equal(out.isError, false);
  assert.equal(out.toolErrors, 1);
  assert.equal(out.tools.length, 1);
  assert.deepEqual(out.tools[0], { id: 'tu-1', name: 'Read', input: { file_path: 'a.md' } });
  assert.deepEqual(out.usage, { input: 120, cached: 40, output: 30, thinking: 7 });
  assert.equal(out.usageRows.length, 2);
  assert.deepEqual(out.usageRows[0], { t: Date.parse('2026-12-27T06:00:01.000Z'), input: 10, cached: 5, output: 3, thinking: null });
  assert.deepEqual(out.rawLines, ['不是 JSON 的一行诊断']);
  assert.equal(out.errors.length, 1);
});

test('没有 result 行时退回助手正文；is_error 或 error 行算错误；空输入不抛异常', () => {
  const onlyAssistant = W.parseWorkbuddyStream(JSON.stringify({ type: 'assistant', message: { content: [{ type: 'text', text: '只说这一句' }] } }) + '\n');
  assert.equal(onlyAssistant.reply, '只说这一句');
  assert.equal(onlyAssistant.result, '');
  assert.equal(onlyAssistant.isError, false);
  const errored = W.parseWorkbuddyStream([
    JSON.stringify({ type: 'result', subtype: 'error_max_turns', result: '额度用完或超出上限', is_error: true }),
    JSON.stringify({ type: 'error', message: 'rate limited' }),
  ].join('\n'));
  assert.equal(errored.isError, true);
  assert.equal(errored.reply, '额度用完或超出上限');
  assert.ok(errored.errors.some((s) => s.includes('rate limited')));
  const empty = W.parseWorkbuddyStream('');
  assert.equal(empty.reply, '');
  assert.equal(empty.sessionId, null);
  assert.equal(empty.usage, null);
});

// 2026-12-27 真 CLI（codebuddy 2.191.6，已登录官方账号）的 stream-json 字段形态：
// 时间戳叫 __timestamp；usage_update 的用量在 _meta['codebuddy.ai/turnUsage'].delta 里；同一模型调用的 assistant.message.usage 是同一份数字；
// 本单积分在 result._meta['codebuddy.ai/sessionCost'].total.credits。下面数字照真机样本（只删了无关字段）。
test('读真实 CLI 的 stream-json：__timestamp、usage_update 去重、积分 credits', () => {
  const update = (id, kind, extra, ts) => JSON.stringify({ type: 'system', subtype: 'usage_update', uuid: 'u-' + id + kind, session_id: 's-real', _messageId: id,
    _meta: { 'codebuddy.ai/turnUsage': { version: 1, scope: 'turn', kind, ...extra } }, __timestamp: ts });
  const log = [
    JSON.stringify({ type: 'system', subtype: 'init', session_id: 's-real', model: 'deepseek-v4.1-flash', permissionMode: 'default', __timestamp: '2026-12-27T10:28:19.811Z' }),
    update('m-1', 'stage', { delta: { usage: { input_tokens: 13259, output_tokens: 2, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 }, credits: 0.48 },
      total: { usage: { input_tokens: 13259, output_tokens: 2, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 }, credits: 0.48 } }, '2026-12-27T10:28:21.374Z'),
    JSON.stringify({ type: 'assistant', uuid: 'a-1', session_id: 's-real', _messageId: 'm-1', message: { id: 'm-1', role: 'assistant', content: [{ type: 'text', text: 'ok' }],
      usage: { input_tokens: 13259, output_tokens: 2, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 } }, __timestamp: '2026-12-27T10:28:21.500Z' }),
    update(undefined, 'snapshot', { total: { usage: { input_tokens: 13259, output_tokens: 2, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 }, credits: 0.48 },
      stages: [{ id: 'model:m-1', usage: { input_tokens: 13259, output_tokens: 2, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 }, credits: 0.48 }] }, '2026-12-27T10:28:21.671Z'),
    JSON.stringify({ type: 'result', subtype: 'success', is_error: false, result: 'ok', session_id: 's-real', usage: { input_tokens: 13259, output_tokens: 2, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 },
      _meta: { 'codebuddy.ai/sessionCost': { total: { credits: 0.48 } } }, __timestamp: '2026-12-27T10:28:21.671Z' }),
  ].join('\n') + '\n';
  const out = W.parseWorkbuddyStream(log);
  assert.equal(out.sessionId, 's-real');
  assert.equal(out.model, 'deepseek-v4.1-flash');
  assert.equal(out.reply, 'ok');
  assert.equal(out.isError, false);
  assert.deepEqual(out.usage, { input: 13259, cached: 0, output: 2, thinking: null });
  assert.equal(out.credits, 0.48);
  // usage_update(stage) 和 assistant.message.usage 是同一调用，只留一行；snapshot 没有 delta 不重复计
  assert.equal(out.usageRows.length, 1);
  assert.deepEqual(out.usageRows[0], { t: Date.parse('2026-12-27T10:28:21.500Z'), input: 13259, cached: 0, output: 2, thinking: null });
});

test('真实 CLI 出错也退出码 0：错误只在 result.is_error / result.result 里，要算错误并收进 errors', () => {
  const msg = '400 model [not-a-model] service info not found';
  const log = [
    JSON.stringify({ type: 'system', subtype: 'init', session_id: 's-err', model: 'not-a-model', __timestamp: '2026-12-27T10:30:00.000Z' }),
    JSON.stringify({ type: 'assistant', message: { content: [{ type: 'text', text: msg }] }, __timestamp: '2026-12-27T10:30:00.500Z' }),
    JSON.stringify({ type: 'result', subtype: 'error_during_execution', is_error: true, result: msg, session_id: 's-err',
      usage: { input_tokens: 0, output_tokens: 0, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 }, __timestamp: '2026-12-27T10:30:00.600Z' }),
  ].join('\n');
  const out = W.parseWorkbuddyStream(log);
  assert.equal(out.isError, true);
  assert.equal(out.reply, msg);
  assert.ok(out.errors.some((s) => s.includes('service info not found')));
});