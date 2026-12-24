import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { execFileSync } from 'node:child_process';
import { gitBashPath } from '../lib/platform.mjs';
import { api, fixture, lines, until, writeCommand } from './fixture.mjs';

const sage = { id: 'sage', name: '大贤者', engine: 'claude', mode: 'consult', model: 'claude-fable-5-2', desc: '负责架构方向' };
const init = { type: 'system', subtype: 'init', session_id: 'session-sage', model: 'actual-model' };
const answer = { type: 'result', result: '最终建议', is_error: false, usage: { input_tokens: 20, cache_creation_input_tokens: 7,
  cache_read_input_tokens: 13, output_tokens: 11, output_tokens_details: { thinking_tokens: 3 } } };

async function setup(t, { role, watchdog } = {}) {
  const f = await fixture(t);
  const { C, home, zk, project } = f;
  // 默认职位表里已经有大贤者：换成测试用的这一份
  C.saveRoles([...C.loadRoles().filter((r) => r.id !== sage.id && r.name !== sage.name), { ...sage, ...role }]);
  const fake = path.join(home, 'fake-claude.mjs');
  const capture = path.join(home, 'invocation.json');
  const stream = path.join(home, 'responses.json');
  writeCommand(fake, [
    "const fs = require('node:fs');",
    'const args = process.argv.slice(2);',
    'fs.writeFileSync(' + JSON.stringify(capture) + ', JSON.stringify({ args, cwd: process.cwd(), background: process.env.ZK_BACKGROUND }));',
    'const { rows, pause } = JSON.parse(fs.readFileSync(' + JSON.stringify(stream) + '));',
    "const waiting = pause && !args.includes('--resume');",
    "for (const row of rows) { if (waiting && row.type === 'result') break; console.log(JSON.stringify(row)); }",
    'if (waiting) setTimeout(() => {}, 15000);',
  ].join('\n'), { promptInArgs: true });
  f.config({ claude: { command: fake, model: 'config-model', contextWindow: 1000 }, watchdog });
  const respond = (rows, pause = false) => C.writeJSON(stream, { rows, pause });
  respond([init, answer]);
  const dispatch = (text, ...flags) => zk(['role', sage.name, project, text, ...flags], undefined, { ZK_SESSION: 'main-sage' }).match(/工单号：(cc-[\w-]+)/)[1];
  async function finished(id) {
    assert.ok(await until(() => C.getJob(id)?.status !== 'running'), '未结束：' + id);
    return C.getJob(id);
  }
  return { ...f, dispatch, finished, respond, invocation: () => C.readJSON(capture) };
}

test('Claude Code 顾问用职位模型和只读工具，任务图、结果、事件和历史用量都能对上', async (t) => {
  const f = await setup(t, { role: { effort: 'high' } });
  const { C, H, zk, project, dispatch, finished, respond, invocation } = f;
  respond([init, { type: 'assistant', message: { usage: { input_tokens: 80 }, content: [
    { type: 'tool_use', id: 'r1', name: 'Read', input: { file_path: '架构.md' } },
    { type: 'tool_use', id: 'g1', name: 'Glob', input: { pattern: '*.md' } },
  ] } }, { type: 'user', message: { content: [
    { type: 'tool_result', tool_use_id: 'r1', is_error: true, content: [{ type: 'text', text: '文件不存在' }] },
    { type: 'tool_result', tool_use_id: 'g1', content: '成功输出' },
  ] } }, { type: 'assistant', message: { usage: { input_tokens: 4, cache_creation_input_tokens: 5, cache_read_input_tokens: 6, output_tokens: 30 },
    content: [{ type: 'text', text: '助手草稿' }] } }, answer]);
  C.addTask('甲', { title: '决定架构' });
  const id = dispatch('问题', '--task', 't1');
  const job = await finished(id);
  const { args, cwd, background } = invocation();
  assert.deepEqual([background, cwd, args[0]], ['1', fs.realpathSync.native(project), '-p']);
  // --settings 关掉项目和用户配置里的钩子：JSON 是单独一个参数；顾问能上网查资料
  assert.deepEqual(args.slice(2), ['--output-format', 'stream-json', '--verbose', '--model', sage.model, '--strict-mcp-config',
    '--settings', '{"disableAllHooks":true}', '--add-dir', C.ROOT, '--tools', 'Read,Glob,Grep,WebSearch,WebFetch',
    '--allowedTools', 'Read', 'Glob', 'Grep', 'WebSearch', ...C.loadConfig().research.webFetchDomains.map((domain) => `WebFetch(domain:${domain})`),
    '--disallowedTools', 'Edit', 'Write', 'MultiEdit', 'NotebookEdit', 'Bash', 'PowerShell', '--effort', 'high']);
  assert.ok(args[1].startsWith(C.readText(path.join(C.RULES, 'CLAUDE-BG.md')) + '\n\n---\n# 你在团队里的职位：大贤者'));
  assert.ok(args[1].endsWith('# 本次：顾问（只读）\n当前目录：' + project + '\n\n问题'));
  assert.deepEqual([job.kind, job.mode, job.role.id, job.taskId, job.status, job.sessionId, job.warnings],
    ['claude', 'consult', 'sage', 't1', 'done', init.session_id, []]);
  const task = C.loadTasks('甲').tasks[0];
  assert.deepEqual([task.who, task.status, task.jobs], ['sage', 'review', [id]]);
  const events = H.historyEvents();
  assert.deepEqual(events.filter((e) => e.event === 'task').map((e) => e.status), ['todo', 'doing', 'review']);
  assert.deepEqual(events.filter((e) => e.job === id).map((e) => [e.event, e.kind, e.mode]),
    [['dispatch', 'claude', 'consult'], ['return', 'claude', 'consult']]);
  assert.equal(C.readText(C.jobResult(id)), '最终建议\n');
  const printed = zk(['wait', id]);
  // 回复后面是「接下来」那一行，结果文件里没有它
  assert.ok(printed.includes('追加：zk claude resume ' + id) && printed.includes('----- 回复 -----\n最终建议\n\n接下来：'));
  assert.ok(printed.endsWith('向用户汇报时，说清哪些出自大贤者、哪些你核实过。\n'));
  assert.ok(zk(['status']).includes(id + '  Claude Code 顾问'));
  const request = await api(f);
  assert.equal((await request('/api/jobs/' + id)).body.result, '最终建议\n');
  const call = H.callsPage(new URLSearchParams('engine=claude')).items.find((c) => c.id === id);
  assert.deepEqual([call.engine, call.actualModel, call.toolCount, call.errorCount, call.firstError], ['claude', init.model, 2, 1, '文件不存在']);
  assert.deepEqual(call.usage, { input: 27, cached: 13, output: 11, thinking: 3 });
  assert.deepEqual(call.context, { used: 15, window: 1000 });
  assert.deepEqual(H.historyDetail('job', id).steps.map((s) => [s.tool, s.ok]), [['Read', false], ['Glob', true]]);
  assert.deepEqual(H.callsPage(new URLSearchParams('engine=codex')).items, []);
  const transcript = lines({ type: 'user', timestamp: 1, message: { content: '问顾问' } },
    { type: 'assistant', timestamp: 2, message: { content: [{ type: 'tool_use', id: 'dispatch', name: 'Bash', input: {} }] } },
    { type: 'user', timestamp: 3, message: { content: [{ type: 'tool_result', tool_use_id: 'dispatch', content: '已派出：大贤者\n工单号：' + id }] } });
  assert.deepEqual(H.parseClaude(transcript)[0].dispatched, [id]);
});

test('Claude Code 首单和追加要求都带技能，续接沿用会话号、指回原单，支持模型和思考档位覆盖', async (t) => {
  const f = await setup(t, { role: { skills: ['own'], effort: 'medium' } });
  const { C, zk, dispatch, finished, invocation, respond } = f;
  for (const skill of ['own', 'asked']) {
    fs.mkdirSync(path.join(C.SKILLS, skill), { recursive: true });
    fs.writeFileSync(path.join(C.SKILLS, skill, 'SKILL.md'), '---\nname: ' + skill + '\n---\n');
  }
  respond([{ ...answer, session_id: 'session-result' }]);
  const id = dispatch('原问题', '--model', '指定模型', '--effort', 'high', '--skill', 'asked');
  const original = await finished(id);
  assert.deepEqual([original.model, original.effort, original.sessionId], ['指定模型', 'high', 'session-result']);
  assert.ok(invocation().args[1].includes(path.join(C.SKILLS, 'asked', 'SKILL.md')));
  const child = zk(['claude', 'resume', id, '追加'], undefined, { ZK_SESSION: 'other' }).match(/工单号：(cc-[\w-]+)/)[1];
  assert.notEqual(id, child);
  const job = await finished(child);
  assert.deepEqual([original.session, job.session], ['main-sage', 'main-sage']);
  assert.deepEqual([job.status, job.parent, job.sessionId, job.assignedSkills, job.askedSkills], ['done', id, 'session-result', ['own'], ['asked']]);
  const { args } = invocation();
  assert.equal(args[args.indexOf('--model') + 1], '指定模型');
  assert.deepEqual(args.slice(-4), ['--effort', 'high', '--resume', 'session-result']);
  assert.equal(args[args.indexOf('--settings') + 1], '{"disableAllHooks":true}');
  assert.ok(args[1].startsWith('追加\n\n（规矩同前：只读，不改任何文件；交回格式同前。）\n\n# 技能\n'));
  assert.ok(args[1].includes(path.join(C.SKILLS, 'own', 'SKILL.md')) && args[1].includes(path.join(C.SKILLS, 'asked', 'SKILL.md')));
  const request = await api(f);
  const supplement = await request('/api/jobs/' + child + '/resume', 'POST', { text: '从页面补充' });
  assert.equal(supplement.code, 200);
  const next = await finished(supplement.body.out.match(/工单号：(cc-[\w-]+)/)[1]);
  assert.deepEqual([next.parent, next.resumeSession, next.status, next.followRound], [child, 'session-result', 'done', 2]);
  const url = '/api/jobs/' + next.id + '/resume';
  const refused = await request(url, 'POST', { text: '还要补充' });
  assert.equal(refused.code, 400);
  assert.match(refused.body.error, /返工两轮.*--force/);
  const forced = await request(url, 'POST', { text: '用户决定继续', force: true });
  assert.equal(forced.code, 200);
  const third = await finished(forced.body.out.match(/工单号：(cc-[\w-]+)/)[1]);
  assert.deepEqual([third.followRound, third.forcedRound], [3, true]);
  const brief = zk(['hook', 'start'], '{"session_id":"main"}');
  assert.match(brief, /项目经理/);
  // 技能那一节只列主控兼任的职位；后面的共享上下文会写到大贤者做过的事，那是该有的
  const [skillBrief, shared] = brief.split('（中控记下的团队共享上下文');
  assert.doesNotMatch(skillBrief, /大贤者|own[\\/]SKILL\.md/);
  assert.match(shared, /大贤者（Claude Code）「原问题」完成：最终建议/);
});

test('Claude Code 未填模型时取配置，缺 result 时取最后的助手正文，报错或空回复都记失败', async (t) => {
  const { C, dispatch, finished, invocation, respond } = await setup(t, { role: { model: '' } });
  const assistant = (content) => ({ type: 'assistant', message: { id: 'm1', content, usage: { input_tokens: 5, output_tokens: 3, thinking_tokens: 1 } } });
  respond([init, assistant([{ type: 'text', text: '初稿' }]), assistant([{ type: 'thinking', thinking: '思考' }, { type: 'text', text: '最终正文' }])]);
  const fallback = await finished(dispatch('就用正文'));
  assert.deepEqual([fallback.status, fallback.model, C.readText(C.jobResult(fallback.id))], ['done', 'config-model', '最终正文\n']);
  assert.deepEqual(fallback.usage, { input: 5, cached: null, output: 3, thinking: 1 });
  assert.ok(!invocation().args.includes('--effort'));
  for (const [rows, warning] of [[[init, { ...answer, result: '额度不足', is_error: true }], /额度不足/],
    [[init, assistant([{ type: 'thinking', thinking: '思考' }])], /没有.*回复/]]) {
    respond(rows);
    const job = await finished(dispatch('失败'));
    assert.deepEqual([job.status, job.exitCode], ['failed', 0]);
    assert.match(job.warnings.join('\n'), warning);
  }
});

test('Claude Code 上的职位带 --task：任务标成进行中、记在这个职位名下；冻着的不动', async (t) => {
  const { C, zk, project } = await setup(t);
  // 带 --task：没有外派任务可挂，任务直接标成进行中、记在这个职位名下
  const task = C.addTask('甲', { title: '整理文档' });
  const marked = zk(['role', '小时工', project, '整理文档', '--task', task.id]);
  assert.ok(marked.startsWith(`已把 ${task.id} 标成进行中（小时工）。做完 zk task done ${task.id}`));
  assert.ok(marked.includes('直接以小时工的身份做：'));
  assert.deepEqual([C.loadTasks('甲').tasks[0].status, C.loadTasks('甲').tasks[0].who], ['doing', 'temp']);
  assert.match(zk(['role', '小时工', project, '再做', '--task', 't99']), /^任务 t99：没有任务 t99\n/);
  const later = C.addTask('甲', { title: '冻着的', frozen: true, by: 'user' });
  assert.throws(() => zk(['role', '小时工', project, '做', '--task', later.id]), /冻结/);
  assert.equal(C.loadTasks('甲').tasks.find((x) => x.id === later.id).status, 'todo');
});

test('后台钩子无输出、无事件和对话状态，self 职位只打印提示和它的职责说明', async (t) => {
  const { C, zk, project, home } = await setup(t);
  assert.deepEqual(C.ENGINES.claude.modes, ['self', 'write', 'review', 'read', 'plan', 'copy', 'ask', 'consult']);
  assert.equal(C.MODE_LABEL.consult, '后台顾问（只读）');
  assert.equal(C.roleReadOnly(C.findRole(sage.name)), true);
  const editor = C.findRole('主编');
  assert.equal(C.roleReadOnly(editor), false);
  const editorDoc = C.roleDoc(editor).text;
  assert.match(editorDoc, /^# 主编\n/);
  assert.equal(zk(['role', '主编', project, '看稿']), '「主编」是 Claude Code 上的职位，就是你自己。直接以主编的身份做：' + editor.desc + '\n\n' + editorDoc + '\n');
  assert.deepEqual(C.readJobs(), []);
  const envFile = path.join(home, 'hook-env');
  for (const event of ['start', 'prompt', 'permission', 'stop', 'end']) {
    const out = execFileSync(process.execPath, [path.join(home, 'lib/zk.mjs'), 'hook', event], { cwd: project,
      env: { ZK_BACKGROUND: '1', CLAUDE_ENV_FILE: envFile }, input: '{"session_id":"background"}', encoding: 'utf8' });
    assert.equal(out, '');
  }
  assert.equal(fs.existsSync(C.EVENTS), false);
  assert.equal(C.readSessionStates(), null);
  assert.equal(fs.existsSync(envFile), false);
});

test('Claude Code 外派任务开会暂停、散会原会话恢复，进度监控自动续接也生成 cc 单号', async (t) => {
  // 「没动静」给 6 秒：整套一起跑时假命令几秒才吐第一句，太短会被当成卡住停掉
  const { C, H, home, zk, dispatch, finished, respond } = await setup(t, { watchdog: { jobSilentMin: 0.1 } });
  const { stopJob, resumeMeetingJob } = await import(pathToFileURL(path.join(home, 'lib/zk.mjs')));
  respond([init, { type: 'assistant', message: { usage: { input_tokens: 17 }, content: [] } }], true);
  const id = dispatch('会中暂停');
  assert.ok(await until(() => H.historyContexts().items.some((c) => c.id === id && c.used === 17)));
  assert.equal(stopJob(id, 'mt-test'), true);
  assert.equal((await finished(id)).status, 'stopped');
  respond([init, answer]);
  C.updateJob(id, { followRound: 2 });
  const resumed = await resumeMeetingJob(id, 'mt-test');
  assert.equal(resumed.how, 'resumed');
  const job = await finished(resumed.job.id);
  assert.match(job.id, /^cc-/);
  assert.equal(job.followRound, 2);
  assert.deepEqual([job.parent, job.resumeSession, job.status], [id, init.session_id, 'done']);
  respond([init, answer], true);
  const stopped = dispatch('手动停掉');
  assert.ok(await until(() => C.getJob(stopped).sessionId));
  zk(['stop', stopped]);
  assert.equal((await finished(stopped)).status, 'stopped');
  assert.ok(!C.getJob(stopped).retriedBy);
  const silent = dispatch('等自动重来');
  const out = zk(['wait', silent]);
  const retry = C.getJob(C.getJob(silent).retriedBy);
  assert.deepEqual([job.session, retry.session], ['main-sage', 'main-sage']);
  assert.match(retry.id, /^cc-/);
  assert.equal(retry.followRound, 0);
  assert.deepEqual([retry.parent, retry.autoRetry, retry.resumeSession, retry.status], [silent, true, init.session_id, 'done']);
  assert.ok(out.includes(retry.id) && out.includes('----- 回复 -----\n最终建议\n\n接下来：') && out.endsWith('出自大贤者、哪些你核实过。\n'));
});

// 重放和比试派的单带着 sealed：只打得开工作目录和要审的改动
const SEAL = '\n\n只看你的工作目录和上面交给你的文件，别的文件夹不要翻，翻了这次就作废。';
// 平时的派活单里列着的背景资料，封住的读不到，不列
const backgroundOf = (C) => `# 需要更多背景时可以读（只读，不要改）\n- 团队的总规则：${path.join(C.ROOT, 'CLAUDE.md')}\n\n`;

test('封住的单：读文件的工具不放行，审查的只开放着那份改动的文件夹，三家的派活单都多一句、少一段读不到的背景和技能；没封住的参数和以前一字不差', async (t) => {
  const { C, home, root, project } = await fixture(t);
  const { buildCommand } = await import(pathToFileURL(path.join(home, 'lib/zk.mjs')));
  const cfg = C.loadConfig();
  const id = 'cc-1223-100000-abcd';
  const [open, sealed] = [C.jobDiff(id), C.sealedDiff(id)];
  const only = path.dirname(sealed);
  assert.deepEqual([path.dirname(open), path.dirname(only)], [C.JOBS, C.JOBS]);
  // 参数里除了派活单以外的，和派活单
  const built = (kind, mode, more) => {
    const { args } = buildCommand({ id, kind, mode, repo: project, cwd: project, model: '型号', effort: 'high', task: '看看', warnings: [],
      ...(mode === 'review' ? { base: 'HEAD', note: '看看', diffFile: more?.sealed ? sealed : open } : {}), ...more }, cfg, 'darwin');
    return kind === 'codex' ? { rest: args.slice(0, -1), prompt: args.at(-1) } : { rest: args.slice(2), prompt: args[1] };
  };
  const head = ['--output-format', 'stream-json', '--verbose', '--model', '型号', '--strict-mcp-config', '--settings', '{"disableAllHooks":true}'];
  const readOnly = ['--disallowedTools', 'Edit', 'Write', 'MultiEdit', 'NotebookEdit', 'Bash', 'PowerShell'];
  const write = [...head, '--permission-mode', 'acceptEdits', '--tools', 'Read,Glob,Grep,Edit,Write,MultiEdit'];
  const writeEnd = ['--disallowedTools', 'Bash', 'PowerShell', 'NotebookEdit', 'Edit(~/.claude/projects/**)', '--setting-sources', 'user,project', '--effort', 'high'];
  assert.deepEqual(built('claude', 'review').rest,
    [...head, '--add-dir', C.ROOT, '--tools', 'Read,Glob,Grep', '--allowedTools', 'Read', 'Glob', 'Grep', ...readOnly, '--effort', 'high']);
  assert.deepEqual(built('claude', 'write').rest, [...write, '--allowedTools', 'Read', 'Glob', 'Grep', ...writeEnd]);
  assert.deepEqual(built('claude', 'review', { sealed: true }).rest,
    [...head, '--add-dir', only, '--tools', 'Read,Glob,Grep', ...readOnly, '--setting-sources', 'user,project', '--effort', 'high']);
  assert.deepEqual(built('claude', 'write', { sealed: true }).rest, [...write, ...writeEnd]);
  // 蜂群的主将：放行名单里只剩 Agent
  const lead = built('claude', 'write', { sealed: true, clones: 3 }).rest;
  assert.deepEqual(lead.slice(lead.indexOf('--allowedTools'), lead.indexOf('--disallowedTools')), ['--allowedTools', 'Agent']);
  // 断网重试的单用的是前一张单的那份改动：开的是那一份所在的文件夹
  const before = C.sealedDiff('cc-1223-090000-ffff');
  const retried = built('claude', 'review', { sealed: true, diffFile: before }).rest;
  assert.equal(retried[retried.indexOf('--add-dir') + 1], path.dirname(before));

  // Antigravity 只读的单也只开那个文件夹；Codex 和 Antigravity 写代码的，参数本来就没开别处，不变
  for (const [kind, mode] of [['gemini', 'review'], ['gemini', 'write'], ['codex', 'review'], ['codex', 'write']]) {
    const [plain, shut] = [built(kind, mode).rest, built(kind, mode, { sealed: true }).rest];
    assert.deepEqual(shut, plain.map((a) => (a === C.ROOT ? only : a)), `${kind} ${mode}`);
    assert.equal(plain.includes(C.ROOT), kind === 'gemini' && mode === 'review', `${kind} ${mode}`);
  }
  // 派活单不列读不到的背景资料，最后多那一句；续接的本来就没有背景，只多那一句
  const background = backgroundOf(C);
  for (const kind of ['claude', 'codex', 'gemini']) {
    for (const mode of ['review', 'write']) {
      for (const more of [{}, { resumeSession: '对话-1' }]) {
        const [plain, shut] = [built(kind, mode, more).prompt, built(kind, mode, { ...more, sealed: true }).prompt];
        assert.ok(!plain.includes(SEAL.trim()), `${kind} ${mode}`);
        assert.equal(plain.includes(background), !more.resumeSession, `${kind} ${mode}`);
        assert.equal(shut, plain.replace(background, '').replaceAll(open, () => sealed) + SEAL, `${kind} ${mode}`);
      }
    }
  }

  // 比试的裁判，工作目录是项目目录：中控的 state、两边的副本另外拦住，别的参数和平时封住的一样
  const judge = { sealed: true, diffFile: path.join(root, '比的', '第1份.diff') };
  const [calm, judging] = [built('claude', 'read', judge).rest, built('claude', 'read', { ...judge, match: 'match-1223-100000-abcd' }).rest];
  const end = calm.indexOf('--setting-sources');
  assert.deepEqual(calm.slice(end - readOnly.length, end), readOnly);
  assert.deepEqual(judging, [...calm.slice(0, end), ...[C.STATE, path.join(project, '.zk-worktrees')].map((dir) => `Read(/${gitBashPath(dir)}/**)`), ...calm.slice(end)]);
  assert.equal(judging[judging.indexOf('--add-dir') + 1], path.join(root, '比的'));

  // 分给这个职位的技能在副本外面，也读不到：有没有技能，封住的派活单都一样，续接的也是
  const briefs = () => ['claude', 'codex', 'gemini'].flatMap((kind) => [{}, { resumeSession: '对话-1' }]
    .map((more) => built(kind, 'write', { ...more, sealed: true, assignedSkills: ['own'] }).prompt));
  const without = briefs();
  const skill = path.join(C.SKILLS, 'own', 'SKILL.md');
  fs.mkdirSync(path.dirname(skill), { recursive: true });
  fs.writeFileSync(skill, '---\nname: own\n---\n');
  assert.ok(built('claude', 'write', { assignedSkills: ['own'] }).prompt.includes(skill), '没封住的照旧列着');
  assert.deepEqual(briefs(), without);
});

// 平时写代码的参数在上一条里整份对过，这里只看挂了以后变成什么样
test('挂着外面 harness 的单：只这一次带上它，能用技能和分身，不读用户自己的设置；只读得到自己的副本和它的文件夹，命令、改别处照旧不许', async (t) => {
  const { C, home, project } = await fixture(t);
  const lib = (name) => import(pathToFileURL(path.join(home, 'lib', `${name}.mjs`)));
  const { buildCommand } = await lib('zk');
  const { getPack, packNote } = await lib('packs');
  const dir = path.join(C.STATE, 'packs', 'superpowers');
  fs.mkdirSync(dir, { recursive: true });
  C.writeJSON(path.join(dir, 'pack.json'), { name: 'superpowers', version: '4.1.0', skills: [{ name: 'using-superpowers', description: '先看' }], agents: [] });
  const cfg = C.loadConfig();
  const pack = { name: 'superpowers', version: '4.1.0' };
  const built = (more, kind = 'claude') => {
    const { args } = buildCommand({ id: 'cc-1223-100000-abcd', kind, mode: 'write', repo: project, cwd: project, model: '型号', effort: 'high', task: '看看', warnings: [], ...more }, cfg, 'darwin');
    return { rest: args.slice(2), prompt: args[1], args };
  };
  // 读文件的工具不整个放行，只放行读它自己的文件夹：附带的文件要读得到
  const hung = built({ pack });
  assert.deepEqual(hung.rest, ['--output-format', 'stream-json', '--verbose', '--model', '型号', '--strict-mcp-config',
    '--settings', '{"disableAllHooks":true,"disableSkillShellExecution":true}', '--plugin-dir', dir,
    '--permission-mode', 'acceptEdits', '--tools', 'Read,Glob,Grep,Edit,Write,MultiEdit,Skill,Agent', '--allowedTools', `Read(/${gitBashPath(dir)}/**)`, 'Skill', 'Agent',
    '--disallowedTools', 'Bash', 'PowerShell', 'NotebookEdit', 'Edit(~/.claude/projects/**)', 'Edit(**/.claude/**)', 'Agent(isolation:worktree)', 'Agent(isolation:remote)',
    '--setting-sources', 'project', '--effort', 'high']);
  const seal = SEAL.replace('上面交给你的文件', '$&，还有 superpowers 自己的文件夹');
  assert.equal(hung.prompt, built().prompt.replace(backgroundOf(C), '') + seal + packNote(getPack('superpowers'), 3));
  assert.deepEqual(built({ pack, sealed: true }), hung, '比试里的单上另记着 sealed，也是一样');

  // 接着原来的对话改：照样带着、照样封着，那段说明前面说过了
  const fix = built({ pack, resumeSession: '对话-1' });
  assert.deepEqual(fix.rest, [...hung.rest, '--resume', '对话-1']);
  assert.match(fix.prompt, /挂着的 superpowers 还在，照样用。/);
  assert.ok(fix.prompt.endsWith(seal), fix.prompt);
  assert.doesNotMatch(fix.prompt, /# 这一单挂了/);

  // 别家挂不了，也不用封；文件夹没了就不跑，不能当成没挂照跑
  for (const kind of ['codex', 'gemini']) assert.deepEqual(built({ pack }, kind).args, built({}, kind).args, kind);
  fs.rmSync(dir, { recursive: true });
  assert.throws(() => built({ pack }), /superpowers 已经去掉了/);
});

test('封住的审查单没派出去：单独放改动的文件夹跟着删干净；平时的审查单照旧', async (t) => {
  const { C, home, project, config } = await fixture(t);
  const { dieAsError, reviewJob } = await import(pathToFileURL(path.join(home, 'lib/zk.mjs')));
  const git = (...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { cwd: project });
  git('init', '-q');
  fs.writeFileSync(path.join(project, 'a.txt'), '原来的\n');
  git('add', '-A');
  git('commit', '-qm', '起点');
  fs.writeFileSync(path.join(project, 'a.txt'), '改过的\n');
  // 两家的命令都找不到：改动已经写好，派出之前才发现。写的时候记下写到了哪
  config({ claude: { command: path.join(home, '没有这个命令') }, gemini: { command: path.join(home, '也没有') } });
  const written = t.mock.method(fs, 'writeFileSync');
  const send = (play) => {
    written.mock.resetCalls();
    assert.throws(() => dieAsError(() => reviewJob(project, '看看', {}, C.findRole('reviewer'), ['claude', 'gemini'], play)), /命令找不到或不能执行/);
    return written.mock.calls.map((c) => String(c.arguments[0])).filter((file) => file.endsWith('.diff'));
  };
  const sealed = send({ sealed: true });
  assert.equal(sealed.length, 2);
  for (const file of sealed) assert.equal(path.dirname(path.dirname(file)), C.JOBS, file);
  assert.deepEqual(fs.readdirSync(C.JOBS), []);
  const plain = send(null);
  assert.equal(plain.length, 2);
  for (const file of plain) assert.equal(path.dirname(file), C.JOBS, file);
  assert.deepEqual(fs.readdirSync(C.JOBS), []);
});

test('智能拆解通过主控职位的只读顾问预览，假 Claude Code 回复经校验才可确认', async (t) => {
  const f = await setup(t);
  const { C, project, finished, respond, invocation } = f;
  const main = { ...C.loadRoles().find((r) => r.main), model: 'main-test-model' };
  C.saveRoles(C.loadRoles().map((r) => r.main ? main : r));
  C.addTask('甲', { title: '已有设计', who: 'sage', desc: '原定验收标准' });
  fs.mkdirSync(path.join(f.root, '乙'));
  const request = await api(f);
  const url = '/api/projects/甲/tasks/plan';
  const userText = '把已有设计做出来\n审查后给我验收';
  const one = { key: 'p1', title: '审查', who: 'reviewer', after: ['t1', 'p2'], desc: '用实现结果核对原定标准', why: '需要实现结果' };
  const two = { key: 'p2', title: '实现', who: 'backend', after: ['t1'], desc: '按设计实现并验证', why: '需要已有设计' };
  const reply = (rows) => '```json\n' + JSON.stringify({ proposals: rows }) + '\n```';
  const raw = C.readText(C.tasksFile('甲'));
  respond([{ ...answer, result: reply([one, two]) }]);
  const started = await request(url, 'POST', { text: userText });
  assert.equal(started.code, 200);
  const id = started.body.job;
  assert.match(id, /^cc-/);
  assert.deepEqual((await request(url + '/' + id)).body, { status: 'running', proposals: [], error: null });
  await finished(id);
  const job = C.getJob(id);
  assert.deepEqual([job.project, job.kind, job.mode, job.role.id, job.model], ['甲', 'claude', 'consult', main.id, main.model]);
  // 页面、历史和通知取派活单第一行当任务名，不能是给模型的说明
  assert.equal(job.task.split('\n')[0], '拆任务：把已有设计做出来');
  // 交回的是数据：摘要说拆成了几个，不露出原始数据
  assert.equal(job.summary, '拆成了 2 个任务，等你确认');
  const { args, background, cwd } = invocation();
  assert.equal(cwd, fs.realpathSync.native(project));
  assert.equal(background, '1');
  // 拆任务交回的是数据：只看文件，不上网
  assert.equal(args[args.indexOf('--tools') + 1], 'Read,Glob,Grep');
  assert.ok(!args.slice(2).some((arg) => /WebSearch|WebFetch/.test(arg)));
  assert.ok(args.includes('--strict-mcp-config'));
  for (const s of [userText, '原定验收标准', '"after":[]', '"status":"todo"', '"who":"sage"', '"id":"backend"',
    '"engine":"codex"', path.join(project, 'CLAUDE.md'), '目标、范围、怎样算做完']) assert.ok(args[1].includes(s), s);
  assert.deepEqual((await request(url + '/' + id)).body, { status: 'done', proposals: [one, two], error: null });
  assert.equal((await request(url.replace('甲', '乙') + '/' + id)).code, 404);
  assert.equal(C.readText(C.tasksFile('甲')), raw);

  for (const result of [reply([{ ...two, who: '主编' }]), reply([{ ...two, after: ['t99'] }]),
    reply([one, { ...two, after: ['p1'] }]), reply([{ ...two, desc: '' }]), reply([two, two]),
    '解释\n' + reply([two]), '```json\n{\n```']) {
    respond([{ ...answer, result }]);
    const next = (await request(url, 'POST', { text: userText })).body.job;
    await finished(next);
    const response = (await request(url + '/' + next)).body;
    assert.deepEqual([response.status, response.proposals], ['failed', []]);
    assert.ok(response.error);
    assert.equal(C.readText(C.tasksFile('甲')), raw);
  }
  const input = await request(url, 'POST', { text: ' ' });
  assert.equal(input.code, 400);
  C.removeTask('甲', 't1', 'user');
  assert.match((await request(url + '/' + id)).body.error, /没有任务 t1/);
  assert.equal((await request('/api/projects/甲/tasks/batch', 'POST', { tasks: [one, two], text: userText })).code, 400);
  assert.deepEqual(C.loadTasks('甲').tasks, []);
});
