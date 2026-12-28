// WorkBuddy 接入 zk 派活管线：zk wb read / ask / write / resume 的离线端到端测试。
// 用假的 codebuddy 命令（输出和官方无头模式 stream-json 同形的几行），不启动真 CLI、不登录、不联网。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fixture, until, writeCommand } from './fixture.mjs';

const init = { type: 'system', subtype: 'init', session_id: 'wb-session-1', model: 'deepseek-v4.1-flash' };
const answer = { type: 'result', subtype: 'success', result: '最终答复', is_error: false, usage: { input_tokens: 20, cache_creation_input_tokens: 7,
  cache_read_input_tokens: 13, output_tokens: 11, output_tokens_details: { thinking_tokens: 3 } } };

const FAKE = (capture, stream) => [
  "const fs = require('node:fs');",
  'const args = process.argv.slice(2);',
  'fs.writeFileSync(' + JSON.stringify(capture) + ', JSON.stringify({ args, cwd: process.cwd(), background: process.env.ZK_BACKGROUND || null }));',
  // 写代码的单：只许在隔离副本里改文件。假 CLI 往当前目录写一个文件，模拟 acceptEdits 下的改动
  "if (args.includes('acceptEdits')) fs.writeFileSync('wb-note.txt', 'workbuddy 写的\\n');",
  'const rows = fs.readFileSync(' + JSON.stringify(stream) + ', "utf8");',
  'for (const row of JSON.parse(rows)) console.log(JSON.stringify(row));',
].join('\n');

async function setup(t) {
  const f = await fixture(t);
  const { C, home, project } = f;
  const capture = path.join(home, 'wb-call.json');
  const stream = path.join(home, 'wb-stream.json');
  const fake = path.join(home, 'fake-codebuddy.mjs');
  writeCommand(fake, FAKE(capture, stream), { promptInArgs: true });
  const config = (more = {}) => f.config({ workbuddy: { command: fake, model: 'config-wb-model', ...more } });
  config();
  const respond = (rows) => fs.writeFileSync(stream, JSON.stringify(rows));
  respond([init, answer]);
  const dispatch = (args) => {
    const out = f.zk(args, undefined, { ZK_SESSION: 'main-wb' });
    const id = out.match(/工单号：(wb-[\w-]+)/)?.[1];
    assert.ok(id, '没拿到工单号：\n' + out);
    return id;
  };
  async function finished(id) {
    assert.ok(await until(() => C.getJob(id)?.status !== 'running', 10000), '未结束：' + id);
    return C.getJob(id);
  }
  const git = (cwd, ...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { cwd, encoding: 'utf8' });
  return { ...f, capture, respond, config, dispatch, finished, git, invocation: () => C.readJSON(capture) };
}

test('zk wb read：只读调研走官方无头参数、不开全放行，结果 / 用量 / 历史都能对上', async (t) => {
  const f = await setup(t);
  const { C, H, zk, project, respond, dispatch, finished, invocation } = f;
  respond([init,
    { type: 'assistant', message: { usage: { input_tokens: 80 }, content: [
      { type: 'tool_use', id: 'r1', name: 'Read', input: { file_path: '架构.md' } },
      { type: 'tool_use', id: 'g1', name: 'Glob', input: { pattern: '*.md' } },
    ] } },
    { type: 'user', message: { content: [
      { type: 'tool_result', tool_use_id: 'r1', is_error: true, content: [{ type: 'text', text: '文件不存在' }] },
      { type: 'tool_result', tool_use_id: 'g1', content: '成功输出' },
    ] } },
    { type: 'assistant', message: { usage: { input_tokens: 4, cache_creation_input_tokens: 5, cache_read_input_tokens: 6, output_tokens: 30 },
      content: [{ type: 'text', text: '助手草稿' }] } },
    answer]);
  const id = dispatch(['wb', 'read', project, '看看架构', '--effort', 'high']);
  const job = await finished(id);
  const { args, cwd } = invocation();
  assert.equal(fs.realpathSync.native(cwd), fs.realpathSync.native(project));
  assert.deepEqual(args.slice(0, 2), ['-p', args[1]]);
  assert.deepEqual(args.slice(2), ['--output-format', 'stream-json', '--verbose', '--strict-mcp-config',
    '--settings', '{"disableAllHooks":true}', '--model', 'config-wb-model', '--effort', 'high',
    '--tools', 'Read,Glob,Grep,WebSearch,WebFetch', '--allowedTools', 'Read,Glob,Grep,WebSearch,WebFetch',
    '--disallowedTools', 'Edit,Write,MultiEdit,NotebookEdit,Bash,PowerShell', '--permission-mode', 'default', '--add-dir', C.ROOT]);
  assert.ok(!args.includes('-y') && !args.includes('--dangerously-skip-permissions') && !args.includes('bypassPermissions'));
  // 只读单显式压回 default，免得本机 settings.json 的 bypassPermissions 兜底放行
  assert.equal(args[args.indexOf('--permission-mode') + 1], 'default');
  assert.ok(args[1].includes('看看架构'));
  assert.deepEqual([job.kind, job.mode, job.status, job.sessionId, job.warnings], ['workbuddy', 'read', 'done', init.session_id, []]);
  assert.equal(C.readText(C.jobResult(id)), '最终答复\n');
  const printed = zk(['wait', id]);
  assert.ok(printed.includes('追加：zk wb resume ' + id));
  assert.match(zk(['status']), new RegExp(id + '\\s+WorkBuddy'));
  // 运行记录里的会话号、模型、用量、工具步骤都要能读出来
  const call = H.callsPage(new URLSearchParams('engine=workbuddy')).items.find((c) => c.id === id);
  assert.ok(call, '用量/历史页里找不到这张单');
  assert.deepEqual([call.actualModel, call.toolCount, call.errorCount, call.firstError], [init.model, 2, 1, '文件不存在']);
  assert.deepEqual(call.usage, { input: 27, cached: 13, output: 11, thinking: 3 });
  assert.deepEqual(H.historyDetail('job', id).steps.map((s) => [s.tool, s.ok]), [['Read', false], ['Glob', true]]);
  assert.deepEqual(H.callsPage(new URLSearchParams('engine=claude')).items, []);
});

test('zk wb ask 能用网页工具；续接带 --resume 和同一个会话号', async (t) => {
  const f = await setup(t);
  const { C, zk, project, dispatch, finished, invocation } = f;
  const first = dispatch(['wb', 'ask', project, '第二个意见']);
  await finished(first);
  const call = invocation();
  assert.ok(call.args.includes('WebSearch') || call.args.join(' ').includes('WebSearch,WebFetch'));
  assert.ok(!call.args.includes('--resume'));
  // 续接：沿用会话号，指回原单
  const child = dispatch(['wb', 'resume', first, '再补一点']);
  const job = await finished(child);
  assert.deepEqual([job.kind, job.status, job.parent, job.sessionId], ['workbuddy', 'done', first, init.session_id]);
  const resumed = invocation();
  assert.deepEqual(resumed.args.slice(-2), ['--resume', init.session_id]);
  assert.ok(resumed.args[1].startsWith('再补一点'));
  assert.equal(C.readText(C.jobResult(child)), '最终答复\n');
});

test('zk wb write：在独立工作树里改文件，只给 acceptEdits，不给命令权限、不放开仓库外目录', async (t) => {
  const f = await setup(t);
  const { C, project, dispatch, finished, invocation, git } = f;
  git(project, 'init', '-q');
  git(project, 'symbolic-ref', 'HEAD', 'refs/heads/main');
  fs.writeFileSync(path.join(project, 'a.txt'), 'a\n');
  git(project, 'add', '-A');
  git(project, 'commit', '-qm', '起点');
  const id = dispatch(['wb', 'write', project, '写个新文件']);
  const job = await finished(id);
  const { args, cwd } = invocation();
  assert.notEqual(fs.realpathSync.native(cwd), fs.realpathSync.native(project), '写代码的单必须在隔离副本里改');
  assert.deepEqual(args.slice(2), ['--output-format', 'stream-json', '--verbose', '--strict-mcp-config',
    '--settings', '{"disableAllHooks":true}', '--model', 'config-wb-model',
    '--tools', 'Read,Glob,Grep,Edit,Write,MultiEdit', '--allowedTools', 'Read,Glob,Grep,Edit,Write,MultiEdit',
    '--disallowedTools', 'Bash,PowerShell,NotebookEdit', '--permission-mode', 'acceptEdits']);
  assert.ok(!args.includes('--add-dir'), '写代码不该拿到仓库外的目录');
  assert.deepEqual([job.kind, job.mode, job.status], ['workbuddy', 'write', 'done']);
  assert.equal(fs.readFileSync(path.join(job.worktree, 'wb-note.txt'), 'utf8'), 'workbuddy 写的\n');
  assert.ok(!fs.existsSync(path.join(project, 'wb-note.txt')), '主目录不能被直接改');
  assert.ok((job.changes || []).some((l) => l.includes('wb-note.txt')), '改动清单应列出新文件：' + JSON.stringify(job.changes));
});

test('职位引擎：把「大贤者」换到 WorkBuddy 后，zk role 派的单也走 WorkBuddy 并自动读回结果和用量', async (t) => {
  const f = await setup(t);
  const { C, zk, project, finished, invocation } = f;
  C.updateRoles((list) => list.map((r) => (r.id === 'sage' ? { ...r, engine: 'workbuddy', mode: 'consult', model: 'deepseek-v4.1-flash' } : r)));
  const out = zk(['role', '大贤者', project, '看看架构'], undefined, { ZK_SESSION: 'main-wb' });
  const id = out.match(/工单号：(wb-[\w-]+)/)?.[1];
  assert.ok(id, '职位派活没拿到 wb 工单号：\n' + out);
  const job = await finished(id);
  assert.deepEqual([job.kind, job.role?.id, job.mode, job.status], ['workbuddy', 'sage', 'consult', 'done']);
  const { args, cwd } = invocation();
  assert.ok(args.slice(2).includes('--add-dir'), '顾问是只读单，要带中控仓库根');
  assert.ok(args[1].includes('看看架构'));
  assert.equal(fs.realpathSync.native(cwd), fs.realpathSync.native(project));
});

test('workbuddy.extraArgs 里会改权限/会话的参数被拦下并记提醒，普通参数照常带上', async (t) => {
  const f = await setup(t);
  const { project, config, dispatch, finished, invocation } = f;
  config({ extraArgs: ['-y', '--continue', '--max-turns', '3'] });
  const id = dispatch(['wb', 'read', project, '查一下']);
  const job = await finished(id);
  const { args } = invocation();
  for (const bad of ['-y', '--dangerously-skip-permissions', '--continue', '-c']) assert.ok(!args.includes(bad), bad + ' 不该被带上');
  assert.deepEqual(args.slice(args.indexOf('--max-turns')), ['--max-turns', '3']);
  assert.ok((job.warnings || []).some((w) => w.includes('extraArgs') && w.includes('-y') && w.includes('--continue')), JSON.stringify(job.warnings));
});