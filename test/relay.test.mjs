// 接力：有人额度用完、账号被停用了换一家接着做；团队共享上下文
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { platformName } from '../lib/platform.mjs';
import { OPTIONAL_OFF, codexReviewAndResearch, fakeGit, fixture, until, writeCommand } from './fixture.mjs';

// 假的 Codex：写代码时先在副本里留一个半成品，然后报额度用完退出
const FAKE_CODEX = [
  "const fs = require('node:fs');",
  'const args = process.argv.slice(2);',
  "console.log(JSON.stringify({ type: 'thread.started', thread_id: 'codex-session' }));",
  "if (args.some((a) => a.includes('workspace-write'))) fs.writeFileSync('half.txt', 'Codex 写了一半');",
  "console.log(JSON.stringify({ type: 'error', message: \"You've hit your usage limit. Try again in 2 hours.\" }));",
  'process.exit(1);',
].join('\n');

// 假的 Claude：每次调用记下参数；能改文件时在副本里接着写；审查时交回 json 代码块
const fakeClaude = (calls) => [
  "const fs = require('node:fs');",
  'const args = process.argv.slice(2);',
  "const prompt = process.platform === 'win32' ? fs.readFileSync(0, 'utf8') : args[args.indexOf('-p') + 1];",
  `fs.appendFileSync(${JSON.stringify(calls)}, JSON.stringify({ args, prompt, cwd: process.cwd() }) + '\\n');`,
  "if (args.includes('acceptEdits')) fs.writeFileSync('rest.txt', 'Claude Code 接着写完');",
  "const review = '```json\\n' + JSON.stringify({ summary: '看过了', must_fix: [{ file: 'a.txt', line: 1, problem: '有问题', why: '会出错', fix: '改掉' }], suggestions: [] }) + '\\n```';",
  "const text = prompt.includes('只交回一个 json 代码块') ? review : '## 改了什么\\n- rest.txt：写完了\\n## 测试结果\\n没跑，验收时请跑：node --test\\n## 没做完 / 拿不准的地方\\n还差文档';",
  "console.log(JSON.stringify({ type: 'system', subtype: 'init', session_id: 'claude-session' }));",
  "console.log(JSON.stringify({ type: 'result', result: text, is_error: false, usage: { input_tokens: 1, output_tokens: 1 } }));",
].join('\n');

async function setup(t) {
  const f = await fixture(t);
  const { C, home, project } = f;
  const git = (...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { cwd: project, encoding: 'utf8' });
  git('init', '-q');
  fs.writeFileSync(path.join(project, 'a.txt'), '原来的');
  git('add', '-A');
  git('commit', '-qm', '起点');
  const codex = path.join(home, 'fake-codex.mjs');
  const claude = path.join(home, 'fake-claude.mjs');
  const calls = path.join(home, 'claude-calls.jsonl');
  writeCommand(codex, FAKE_CODEX);
  writeCommand(claude, fakeClaude(calls));
  // 写代码的位子默认先找 Gemini：这里的测试测 Claude 接着写，只留 Claude（Gemini 接的在 seats.test.mjs 里测）
  f.config({ failover: { enabled: true, writeOrder: ['claude'] }, codex: { command: codex }, claude: { command: claude, model: 'claude-test' } });
  const R = await import(pathToFileURL(path.join(home, 'lib/relay.mjs')));
  const claudeCalls = () => C.readText(calls).split('\n').filter(Boolean).map((l) => JSON.parse(l));
  const settled = async (id) => {
    assert.ok(await until(() => C.getJob(id) && C.getJob(id).status !== 'running', 8000), '未结束：' + id);
    return C.getJob(id);
  };
  return { ...f, git, R, claudeCalls, settled };
}

test('认出额度用完、挑接替的人、取出还剩什么', async (t) => {
  const { R } = await setup(t);
  const q = (s) => R.detectQuota(s);
  // Codex 写的是钟点：当天的、已经过了算明天、隔天带日期的；冷却跟着它走，最多 10 小时
  const noon = new Date(2026, 11, 21, 15, 2).getTime();
  const codexSays = (at) => R.detectQuota(`You’ve hit your usage limit. Visit https://chatgpt.com/codex/settings/usage or try again at ${at}.`, noon).until;
  assert.equal(codexSays('6:48 PM'), new Date(2026, 11, 21, 18, 48).getTime());
  assert.equal(codexSays('12:05 AM'), new Date(2026, 11, 22, 0, 5).getTime());
  assert.equal(codexSays('Dec 25th, 2026 9:30 AM'), new Date(2026, 11, 25, 9, 30).getTime());
  assert.equal(codexSays('13:99 PM'), null);
  assert.equal(R.cooldownUntil({ until: codexSays('6:48 PM') }, noon), new Date(2026, 11, 21, 18, 48).getTime());
  assert.equal(R.cooldownUntil({ until: codexSays('Dec 25th, 2026 9:30 AM') }, noon), noon + 600 * 60000);
  assert.deepEqual(q("You've hit your usage limit. Try again in 2 hours."), { reason: '套餐额度用完了', minutes: 120, until: null });
  assert.equal(q('Claude AI usage limit reached|1764633600').until, 1764633600000);
  assert.equal(q('{"error":{"code":429,"status":"RESOURCE_EXHAUSTED"}}').reason, '账号额度用完了');
  assert.equal(q('API Error: 402 insufficient balance').reason, '余额不足');
  assert.equal(q('Error: 额度不足，请充值').reason, '额度用完了');
  assert.equal(q('Too Many Requests, retry in 30 minutes').minutes, 30);
  assert.equal(q('TypeError: cannot read properties of undefined'), null);
  // 写代码的位子按 writeOrder 找（三家都能接）；只读的按 order。都要没在冷却、没试过的
  const until = Date.now() + 60000;
  const writeOrder = ['gemini', 'codex', 'claude'];
  assert.equal(R.pickSubstitute({ kind: 'codex', mode: 'write' }, { cool: {}, writeOrder }), 'gemini');
  assert.equal(R.pickSubstitute({ kind: 'codex', mode: 'write' }, { cool: { gemini: { until } }, writeOrder }), 'claude');
  assert.equal(R.pickSubstitute({ kind: 'codex', mode: 'write' }, { cool: { gemini: { until }, claude: { until } }, writeOrder }), null);
  assert.equal(R.pickSubstitute({ kind: 'codex', mode: 'review' }, { cool: {}, order: ['claude', 'codex', 'gemini'] }), 'claude');
  assert.equal(R.pickSubstitute({ kind: 'codex', mode: 'review' }, { cool: { claude: { until } }, order: ['claude', 'codex', 'gemini'] }), 'gemini');
  assert.equal(R.pickSubstitute({ kind: 'claude', mode: 'review', coveringFor: 'codex', failoverTried: ['codex', 'claude'] }, { cool: {}, order: ['claude', 'codex', 'gemini'] }), 'gemini');
  assert.doesNotMatch(R.handoffNote({ kind: 'claude' }, '额度用完了'), /也是替/);
  assert.match(R.handoffNote({ kind: 'gemini', coveringFor: 'claude' }, '额度用完了'), /Antigravity 在做（它也是替 Claude Code 顶上的）/);
  assert.equal(R.openItems('## 改了什么\n- x\n## 没做完 / 拿不准的地方\n无'), '');
  assert.equal(R.openItems('## 没做完 / 拿不准的地方\n还差文档\n和测试'), '还差文档 和测试');
});

test('共享上下文写入时清理 Markdown 和拼接处的标点，保留序号、末句和旧记录', async (t) => {
  const { home } = await fixture(t);
  const R = await import(pathToFileURL(path.join(home, 'lib/relay.mjs')));
  const file = R.contextFile('甲');
  const old = { job: 'cx-old', summary: '原文。', open: '1. **旧记录**' };
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(old) + '\n');
  const job = { id: 'cx-1', project: '甲', kind: 'codex', mode: 'write', task: '# 修复 `relay.mjs`', status: 'done', summary: '## **没跑测试**。  ' };
  R.recordContext(job, '## 没做完 / 拿不准的地方\n1. **测试方式**：跑 `node --test`。； ，  \n## 交接\n**看** `test/`。');
  const [first, entry] = R.readContext('甲');
  assert.deepEqual(first, old);
  assert.deepEqual([entry.task, entry.summary, entry.open, entry.handoff], ['修复 relay.mjs', '没跑测试', '1. 测试方式：跑 node --test', '看 test/。']);
  assert.match(R.contextLine(entry), /完成：没跑测试；还剩：1\. 测试方式：跑 node --test；交接：看 test\/。（cx-1）$/);
  const handoff = R.recordContext({ ...job, id: 'cx-2', summary: '已改，' }, '## 交接\n还差文档。');
  assert.match(R.contextLine(handoff), /完成：已改；交接：还差文档。（cx-2）$/);
  assert.equal(R.recordContext({ ...job, id: 'cx-3' }, '## 没做完\n**无**').summary, '没跑测试。');
  assert.equal(R.recordHandoff('甲', { text: '# 进展\n## 1. **检查** `relay.mjs`' }).handoff, '进展 1. 检查 relay.mjs');
  assert.equal(R.recordDecisionRevert('甲', { id: 'd1' }, '撤回了 **修改** `relay.mjs`').text, '撤回了 修改 relay.mjs');
});

test('写代码的额度用完：Claude Code 在同一个副本里接着写，任务图、共享上下文、zk wait 都接上；冷却期间新派的活直接换人', async (t) => {
  const { C, R, zk, check, project, claudeCalls, settled } = await setup(t);
  C.addTask('甲', { title: '做个功能', who: 'backend' });
  const out = zk(['codex', 'write', project, '做个功能：写两个文件', '--task', 't1'], undefined, { ZK_SESSION: 'main-relay' });
  const id = out.match(/工单号：(\S+)/)[1];
  assert.ok(await until(() => C.getJob(id)?.substitutedBy, 8000), '没换人');
  const orig = C.getJob(id);
  const sub = await settled(orig.substitutedBy);
  assert.deepEqual([orig.status, orig.quota.reason, orig.failingOver], ['failed', '套餐额度用完了', undefined]);
  assert.deepEqual([sub.kind, sub.mode, sub.coveringFor, sub.substituteFor, sub.worktree, sub.role.id, sub.status, sub.model],
    ['claude', 'write', 'codex', id, orig.worktree, 'backend', 'done', 'claude-test']);
  assert.deepEqual([orig.session, sub.session], ['main-relay', 'main-relay']);
  assert.deepEqual(sub.changes.sort(), ['?? half.txt', '?? rest.txt']);
  // 接替的 Claude：只能在副本里改文件、不能跑命令；看得到接替说明、前一位留下的改动和原派活单
  const [call] = claudeCalls();
  assert.equal(fs.realpathSync.native(call.cwd), fs.realpathSync.native(orig.worktree));
  assert.equal(call.args[call.args.indexOf('--permission-mode') + 1], 'acceptEdits');
  assert.equal(call.args[call.args.indexOf('--tools') + 1], 'Read,Glob,Grep,Edit,Write,MultiEdit');
  assert.equal(call.args[call.args.indexOf('--disallowedTools') + 1], 'Bash');
  assert.ok(!call.args.includes('--add-dir'));
  const promptOf = (c) => {
    if (platformName() === 'win') {
      assert.equal(c.args[0], '-p');
      assert.ok(c.args[1].startsWith('--'));
      return c.prompt;
    }
    return c.args[c.args.indexOf('-p') + 1];
  };
  const prompt = promptOf(call);
  for (const s of ['不能跑命令时写代码的规矩', '# 接替说明', '「后端大师」这个位子原来由 Codex 在做', '?? half.txt', '# 本次：写代码（接替）', '做个功能：写两个文件'])
    assert.ok(prompt.includes(s), '提示词里没有：' + s);
  // 任务图：两单都挂在 t1 上，接替的做完就待验收
  const task = C.loadTasks('甲').tasks.find((x) => x.id === 't1');
  assert.deepEqual([task.status, task.who, task.jobs], ['review', 'backend', [id, sub.id]]);
  // Codex 冷却到报错里说的两小时后
  const cool = R.cooldowns().codex;
  assert.equal(cool.reason, '套餐额度用完了');
  assert.ok(Math.abs(cool.until - Date.now() - 2 * 3600000) < 60000);
  const ev = C.recentEvents().find((e) => e.event === 'failover');
  assert.deepEqual([ev.job, ev.from, ev.to, ev.newJob, ev.taskId], [id, 'codex', 'claude', sub.id, 't1']);
  // 共享上下文：两条都记下了，接替那条带着还剩什么
  const ctx = R.readContext('甲');
  assert.deepEqual(ctx.map((e) => [e.job, e.status, e.engine, e.coveringFor, e.summary, e.open, e.changes]), [
    [id, 'failed', 'codex', undefined, 'Codex 套餐额度用完了', undefined, 1],
    [sub.id, 'done', 'claude', 'codex', 'rest.txt：写完了', '还差文档', 2],
  ]);
  // zk wait 原单：跟到接替那一单，说明换过人
  const waited = zk(['wait', id]);
  assert.match(waited, new RegExp(`^注意：${id} 中途换过人（${id} → ${sub.id}）：Codex 套餐额度用完了，换 Claude Code 接着做。`));
  assert.match(waited, /还差文档/);
  assert.match(zk(['result', id]), new RegExp(`Codex 套餐额度用完了，换人接着做了：${sub.id}`));
  assert.match(zk(['result', sub.id]), /接替：Claude Code 替 Codex 坐「后端大师」/);
  // 冷却期间再派写代码：直接换 Claude，并且带上共享上下文
  const second = zk(['codex', 'write', project, '第二件事']);
  assert.match(second, /注意：Codex 套餐额度用完了（约 1\d\d 分钟后恢复），这一单换 Claude Code 接替来做。/);
  assert.match(second, /已派出：后端大师（写代码（小时工接替））/);
  const j2 = await settled(second.match(/工单号：(\S+)/)[1]);
  assert.deepEqual([j2.kind, j2.coveringFor, j2.status], ['claude', 'codex', 'done']);
  const p2 = promptOf(claudeCalls()[1]);
  assert.match(p2, /# 团队共享上下文（这个项目最近 2 件事/);
  assert.match(p2, /小时工接替后端大师「做个功能：写两个文件」完成：rest\.txt：写完了（改了 2 个文件）；还剩：还差文档/);
  // 接替写的也能采纳
  check(sub.id, '接替前后两份文件都在');
  zk(['adopt', sub.id, '接替写完的功能']);
  for (const n of ['half.txt', 'rest.txt']) assert.ok(fs.existsSync(path.join(project, n)), n);
  // 手动解除冷却
  assert.match(zk(['cooldown']), /Codex：套餐额度用完了，约 1\d\d 分钟后恢复/);
  assert.match(zk(['cooldown', 'clear', 'codex']), /已解除 Codex 的冷却/);
  assert.deepEqual(R.cooldowns(), {});
  // 新开的主控对话：开头带上共享上下文
  const start = JSON.parse(zk(['hook', 'start'], '{"session_id":"main"}'));
  assert.match(start.hookSpecificOutput.additionalContext, /团队共享上下文[\s\S]*小时工接替后端大师/);
});

test('任务这期间被对话 B 用 --take 接走：对话 A 派的那一单额度用完，接替单照常挂上任务，任务还是 B 的', async (t) => {
  const { C, home, zk, project, settled, config } = await setup(t);
  const A = 'aaaa1111-relay', B = 'bbbb2222-relay';
  for (const session of [A, B]) C.writeSessionState({ session, project: '甲', event: 'prompt', t: Date.now() });
  // 这个假 Codex 等到 go 文件出现才报额度用完，好让 B 先把任务接走
  const go = path.join(home, 'go');
  const codex = path.join(home, 'fake-codex-wait.mjs');
  writeCommand(codex, FAKE_CODEX.replace("const args = process.argv.slice(2);",
    `const args = process.argv.slice(2);\nconst end = Date.now() + 8000;\nwhile (!fs.existsSync(${JSON.stringify(go)}) && Date.now() < end) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 30);`));
  config({ failover: { enabled: true, writeOrder: ['claude'] }, codex: { command: codex }, claude: C.loadConfig().claude });
  C.addTask('甲', { title: '做个功能', who: 'backend' });
  const id = zk(['codex', 'write', project, '做个功能', '--task', 't1'], undefined, { ZK_SESSION: A }).match(/工单号：(\S+)/)[1];
  assert.equal(C.loadTasks('甲').tasks[0].session, A);
  zk(['task', 'set', 't1', '--status', 'doing', '--take'], undefined, { ZK_SESSION: B });
  assert.equal(C.loadTasks('甲').tasks[0].session, B);
  fs.writeFileSync(go, '');
  assert.ok(await until(() => C.getJob(id)?.substitutedBy, 8000), '没换人');
  const sub = await settled(C.getJob(id).substitutedBy);
  assert.deepEqual([sub.status, sub.session, sub.taskId], ['done', A, 't1']);
  const task = C.loadTasks('甲').tasks[0];
  assert.deepEqual([task.session, task.jobs], [B, [id, sub.id]]);
  assert.ok(!C.listInbox().some((i) => i.key === `failover:${id}`), '接替失败进了待处理');
});

test('写代码的单记下起点版本；接替和手动续接都带着原单的起点、局号、位置、第几步和封住的记号，普通的单没有局号这几项', async (t) => {
  const { C, home, zk, project, git, settled, config, claudeCalls } = await setup(t);
  const go = path.join(home, 'go');
  const codex = path.join(home, 'fake-codex-wait.mjs');
  writeCommand(codex, FAKE_CODEX.replace("const args = process.argv.slice(2);",
    `const args = process.argv.slice(2);\nconst end = Date.now() + 8000;\nwhile (!fs.existsSync(${JSON.stringify(go)}) && Date.now() < end) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 30);`));
  config({ failover: { enabled: true, writeOrder: ['claude'] }, codex: { command: codex }, claude: C.loadConfig().claude });
  const start = git('rev-parse', 'HEAD').trim();
  const id = zk(['codex', 'write', project, '做个功能']).match(/工单号：(\S+)/)[1];
  const plain = C.getJob(id);
  assert.equal(plain.start, start);
  for (const k of ['run', 'seat', 'step', 'sealed']) assert.equal(k in plain, false, k);
  // 主目录后来又有了新提交，起点不跟着变
  git('commit', '--allow-empty', '-qm', '后来的提交');
  assert.notEqual(git('rev-parse', 'HEAD').trim(), start);
  const play = { start, run: 'run-1222-150000-ab12', seat: 'writer', step: 1, sealed: true };
  const { run, seat, step, sealed } = play;
  const hints = [{ file: 'lib/a.js', total: 4, redone: 3, why: [{ text: '路径前面的空格不能随便去掉。', job: 'cx-old', at: C.now() }] }];
  C.updateJob(id, { run, seat, step, sealed, hints });
  fs.writeFileSync(go, '');
  assert.ok(await until(() => C.getJob(id)?.substitutedBy, 8000), '没换人');
  const sub = await settled(C.getJob(id).substitutedBy);
  const manual = await settled(zk(['claude', 'resume', sub.id, '再补一句']).match(/工单号：(\S+)/)[1]);
  assert.deepEqual([sub.substituteFor, manual.parent], [id, sub.id]);
  assert.deepEqual(sub.hints, hints);
  assert.equal(claudeCalls()[0].prompt.split(hints[0].why[0].text).length, 2);
  assert.ok(!('hints' in manual));
  assert.doesNotMatch(claudeCalls()[1].prompt, /以前在这几个文件上被打回过/);
  for (const j of [C.getJob(id), sub, manual]) {
    assert.deepEqual({ start: j.start, run: j.run, seat: j.seat, step: j.step, sealed: j.sealed }, play, j.id);
  }
});

test('起点从副本里取：建副本前主目录刚合进别的提交，记的是副本真正的起点；读不到就不记、提醒一句，照常派出', async (t) => {
  const { C, home, zk, project, git, settled } = await setup(t);
  const head = (dir = project) => git('-C', dir, 'rev-parse', 'HEAD').trim();
  const gitEnv = (name, before) => {
    const bin = path.join(home, name);
    fs.mkdirSync(bin);
    return fakeGit(bin, before);
  };
  const first = head();
  // 派活先读过一次主目录的 HEAD；真正建副本的那一刻，主目录已经多了一个提交
  const late = gitEnv('late-git', [
    "if (command[0] === 'worktree' && command[1] === 'add') {",
    `  process.env.PATH = ${JSON.stringify(process.env.PATH)};`,
    "  require('node:child_process').spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '--allow-empty', '-qm', '刚合进来的'], { stdio: 'ignore', windowsHide: true });",
    '}',
  ].join('\n'));
  const id = zk(['codex', 'write', project, '写点东西'], undefined, late).match(/工单号：(\S+)/)[1];
  const job = C.getJob(id);
  assert.notEqual(head(), first);
  assert.deepEqual([job.start, head(job.worktree)], [head(), head()]);
  assert.ok(await until(() => C.getJob(id)?.substitutedBy, 8000), '没换人');
  await settled(C.getJob(id).substitutedBy);

  const blind = gitEnv('blind-git', `if (command.includes('rev-parse') && command.includes('HEAD') && process.cwd().includes(${JSON.stringify(C.WORKTREE_DIR)})) process.exit(1);`);
  const out = zk(['codex', 'write', project, '再写点'], undefined, blind);
  assert.match(out, /注意：没读到隔离副本的起点版本/);
  const next = await settled(out.match(/工单号：(\S+)/)[1]);
  assert.deepEqual([next.status, 'start' in next], ['done', false]);
});

test('只读的位子：审查由 Claude Code 接着审，结果照常解析；谁都接不了就放进待处理，任务标卡住', async (t) => {
  const { C, R, zk, project, claudeCalls, settled, config } = await setup(t);
  fs.writeFileSync(path.join(project, 'a.txt'), '改过的');
  codexReviewAndResearch(C);
  const id = zk(['codex', 'review', project, '看看这次改动']).match(/工单号：(\S+)/)[1];
  assert.ok(await until(() => C.getJob(id)?.substitutedBy, 8000), '没换人');
  const sub = await settled(C.getJob(id).substitutedBy);
  assert.deepEqual([sub.kind, sub.mode, sub.coveringFor, sub.role.id, sub.status, sub.mustFix, sub.suggestions], ['claude', 'review', 'codex', 'reviewer', 'done', 1, 0]);
  const call = claudeCalls()[0];
  assert.ok(call.args.includes('--add-dir') && !call.args.includes('acceptEdits'));
  assert.equal(call.args[call.args.indexOf('--disallowedTools') + 1], 'Edit');
  assert.match(C.readText(C.jobResult(sub.id)), /有问题/);
  // Claude 也在冷却、只许 Claude 接：没人能接
  R.setCooldown('claude', { until: Date.now() + 3600000, reason: '套餐额度用完了' });
  R.clearCooldown('codex');
  config({ failover: { enabled: true, order: ['claude'] }, codex: { command: C.loadConfig().codex.command }, claude: C.loadConfig().claude });
  C.addTask('甲', { title: '查资料', who: 'research' });
  const lone = zk(['role', 'research', project, '查一下', '--task', 't1']).match(/工单号：(\S+)/)[1];
  const j = await settled(lone);
  assert.ok(await until(() => C.listInbox().some((i) => i.key === `failover:${lone}`), 5000), '没进待处理');
  assert.deepEqual([j.status, j.substitutedBy, C.loadTasks('甲').tasks[0].status], ['failed', undefined, 'blocked']);
  assert.equal(C.listInbox().find((i) => i.key === `failover:${lone}`).title, '调研员套餐额度用完了，没人能接着做');
});

test('跨项目额度接替：原单带 fromProject，接替单和事件都保留 fromProject', async (t) => {
  const { C, root, zk, project, settled } = await setup(t);
  const dirB = path.join(root, '乙');
  fs.mkdirSync(dirB);
  C.writeJSON(path.join(dirB, C.PROJECT_META), { created: C.now() });
  C.writeSessionState({ session: 'sess-b-relay', project: '乙', event: 'prompt', t: Date.now() });
  const out = zk(['codex', 'write', project, '跨项目接替测试', '--project', '甲'], undefined, { ZK_SESSION: 'sess-b-relay' });
  const id = out.match(/工单号：(\S+)/)[1];
  assert.ok(await until(() => C.getJob(id)?.substitutedBy, 8000), '没换人');
  const orig = C.getJob(id);
  const sub = await settled(orig.substitutedBy);
  assert.deepEqual([orig.project, orig.fromProject], ['甲', '乙']);
  assert.deepEqual([sub.project, sub.fromProject, sub.status], ['甲', '乙', 'done']);
  const origEvs = C.recentEvents().filter((e) => e.job === id);
  const subEvs = C.recentEvents().filter((e) => e.job === sub.id);
  const failoverEv = origEvs.find((e) => e.event === 'failover');
  assert.ok(failoverEv, '应有 failover 事件');
  assert.deepEqual([failoverEv.project, failoverEv.fromProject, failoverEv.newJob], ['甲', '乙', sub.id]);
  assert.ok(origEvs.every((e) => e.project === '甲' && e.fromProject === '乙'));
  assert.ok(subEvs.some((e) => e.event === 'dispatch'));
  assert.ok(subEvs.every((e) => e.project === '甲' && e.fromProject === '乙'));
});

// ---------- 账号被停用 ----------
// Antigravity 真碰上的报错（2026 年 12 月 23 日），假命令照着报
const SAID = 'This service has been disabled in this account for violation of Terms of Service.';
const APPEAL = 'https://antigravity.google.com/appeal';
const SUSPENDED_ERROR = [
  `error: ${SAID} Please submit an appeal to continue using this product.`,
  '',
  `Submit Appeal: ${APPEAL}`,
  `AGY_ERROR: ${JSON.stringify({ short_error: `PERMISSION_DENIED (code 403): ${SAID} Please submit an appeal to continue using this product.`, status: 'PERMISSION_DENIED', error_code: 403 })}`,
].join('\n');
const ONE_APPEAL = 'Google 的人说过，每个账号只能申诉一次，恢复后再犯就是永久停用（2026 年 11 月 17 日的说法），想清楚再交。';

// 假的 Antigravity：写代码时先在副本里留一个半成品，等 go 文件出现再报账号被停用，好让几张单一起失败
const fakeSuspendedAgy = (calls, go) => [
  "const fs = require('node:fs');",
  'const args = process.argv.slice(2);',
  `fs.appendFileSync(${JSON.stringify(calls)}, JSON.stringify(args) + '\\n');`,
  "if (args.includes('accept-edits')) fs.writeFileSync('half.txt', 'Antigravity 写了一半');",
  'const end = Date.now() + 20000;',
  `while (!fs.existsSync(${JSON.stringify(go)}) && Date.now() < end) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 30);`,
  `console.error(${JSON.stringify(SUSPENDED_ERROR)});`,
  'process.exitCode = 1;',
].join('\n');

async function suspendedSetup(t) {
  const f = await setup(t);
  const { C, home, config } = f;
  const calls = path.join(home, 'agy-calls.jsonl');
  const go = path.join(home, 'go');
  const agy = writeCommand(path.join(home, 'fake-agy.mjs'), fakeSuspendedAgy(calls, go));
  const { codex, claude } = C.loadConfig();
  config({ failover: { enabled: true, writeOrder: ['claude'] }, codex: { command: codex.command }, claude, gemini: { command: agy } });
  return { ...f, go, agyCalls: () => C.readText(calls).split('\n').filter(Boolean).length, idOf: (out) => out.match(/工单号：(\S+)/)[1] };
}

test('认出账号被停用：三家的原话都认得，申诉网址只认那几个域名；权限不够、正常的话、额度用完都不算', async (t) => {
  const { home } = await fixture(t);
  const { detectSuspended } = await import(pathToFileURL(path.join(home, 'lib/relay.mjs')));
  const reason = '说账号被停用了';
  assert.deepEqual(detectSuspended(SUSPENDED_ERROR), { reason, said: SAID, appeal: APPEAL });
  // 只剩 AGY_ERROR 那一行也认得，原话里不带后面的 JSON
  assert.deepEqual(detectSuspended(SUSPENDED_ERROR.split('\n').at(-1)), { reason, said: SAID, appeal: null });
  assert.deepEqual(detectSuspended("Your account is on hold and can't use Claude Code. View details or appeal: https://claude.ai/restricted"),
    { reason, said: "Your account is on hold and can't use Claude Code.", appeal: 'https://claude.ai/restricted' });
  assert.deepEqual(detectSuspended('API Error: 403 This organization has been disabled.'), { reason, said: 'This organization has been disabled.', appeal: null });
  // Codex 的没见过真报错，照服务器多半会返回的样子写
  assert.equal(detectSuspended('{"error":{"message":"Your OpenAI account has been deactivated, please check your email.","code":"account_deactivated"}}').said,
    'Your OpenAI account has been deactivated, please check your email.');
  assert.deepEqual(detectSuspended('unexpected status 401: account_deactivated'), { reason, said: 'account_deactivated', appeal: null });
  // 原话太长只留 200 字
  assert.equal(detectSuspended(`This organization has been disabled ${'for some reason '.repeat(30)}`).said.length, 200);

  const appeal = (text) => detectSuspended(`This organization has been disabled. Appeal: ${text}`).appeal;
  for (const url of ['https://antigravity.google/appeal', 'https://claude.ai/restricted?from=cli', 'https://help.openai.com/en/articles/1']) assert.equal(appeal(url), url);
  assert.equal(appeal('https://claude.ai/restricted.'), 'https://claude.ai/restricted', '句末的标点不算');
  assert.equal(appeal('https://example.com/a or https://claude.ai/restricted'), 'https://claude.ai/restricted');
  for (const url of ['http://claude.ai/restricted', 'https://example.com/appeal', 'https://google.com/appeal', 'https://claude.ai.example.com/x',
    'https://notclaude.ai/x', 'https://claude.ai@example.com/x', 'https://user:pw@claude.ai/x']) assert.equal(appeal(url), null, url);
  assert.equal(detectSuspended('See https://claude.ai/docs\nThis organization has been disabled.').appeal, null, '那句话前面的网址不相干');

  for (const text of [
    '', undefined, '403 Forbidden', 'EACCES: permission denied, open notes.txt',
    'AGY_ERROR: {"short_error":"PERMISSION_DENIED (code 403): The caller does not have permission","status":"PERMISSION_DENIED","error_code":403}',
    '## 改了什么\n- login.js：account disabled 时显示「账号已停用」，this service is disabled 也一样\n- the user has been deactivated by an admin',
    "You've hit your usage limit. Try again in 2 hours.", 'Claude AI usage limit reached|1764633600', '{"error":{"code":429,"status":"RESOURCE_EXHAUSTED"}}',
    'API Error: 402 insufficient balance', 'Error: 额度不足，请充值',
  ]) assert.equal(detectSuspended(text), null, text);
});

// Codex 会把被拒的命令原样打进标准错误：它改中控自己时，命令里就可能写着那几句原话
const REJECTED = `ERROR codex_core::exec: exec rejected: rg "${SAID}|account_deactivated" test`;

test('认账号被停用只看最后让它失败的那条：前面被拒的命令里写着那句话不算；真碰上的报错照样认得出，申诉网址从整份报错里找', async (t) => {
  const { home } = await fixture(t);
  const lib = (name) => import(pathToFileURL(path.join(home, `lib/${name}.mjs`)));
  const { detectSuspended } = await lib('relay');
  const { FATAL_PREFIX, finalErrorText, isNetworkError } = await lib('net-retry');
  const seen = (engine, log) => detectSuspended(finalErrorText(engine, log), log);
  // 任务运行时攒下的诊断：标准错误原样，出错的 JSON 前面带 FATAL_PREFIX
  const codex = (message) => `${REJECTED}\nerror: ${message}\n${FATAL_PREFIX}${JSON.stringify({ message })}`;
  assert.ok(detectSuspended(codex('')), '看整份就会认错');
  for (const message of ["You've hit your usage limit. Try again in 2 hours.", 'stream disconnected before completion', 'invalid model']) {
    assert.equal(seen('codex', codex(message)), null, message);
  }
  assert.equal(isNetworkError('codex', codex('stream disconnected before completion'), 1), true, '断网照样重试');
  assert.equal(seen('codex', codex('Your OpenAI account has been deactivated.')).said, 'Your OpenAI account has been deactivated.');

  assert.equal(finalErrorText('gemini', SUSPENDED_ERROR), SUSPENDED_ERROR.split('\n').at(-1), '网址不在最后那条里');
  assert.deepEqual(seen('gemini', SUSPENDED_ERROR), { reason: '说账号被停用了', said: SAID, appeal: APPEAL });
});

test('Codex 的标准错误里有那句话、最后是额度用完：照额度用完换人接着做，不停用它', async (t) => {
  const { C, R, zk, home, project, settled } = await setup(t);
  writeCommand(path.join(home, 'fake-codex.mjs'), [
    `console.error(${JSON.stringify(REJECTED)});`,
    // 隔一会儿再失败：标准错误和标准输出是两条管道，挨着写不保证先后
    'setTimeout(() => {',
    "  const message = \"You've hit your usage limit. Try again in 2 hours.\";",
    "  console.log(JSON.stringify({ type: 'error', message }));",
    "  console.log(JSON.stringify({ type: 'turn.failed', error: { message } }));",
    '  process.exitCode = 1;',
    '}, 300);',
  ].join('\n'));
  const id = zk(['codex', 'write', project, '做个功能']).match(/工单号：(\S+)/)[1];
  assert.ok(await until(() => C.getJob(id)?.substitutedBy), '没换人');
  const orig = C.getJob(id);
  assert.equal((await settled(orig.substitutedBy)).kind, 'claude');
  assert.ok(C.readText(C.jobLog(id)).includes(REJECTED));
  assert.deepEqual([orig.quota.reason, orig.quota.suspended, R.cooldowns().codex.reason], ['套餐额度用完了', undefined, '套餐额度用完了']);
  assert.deepEqual([C.enginesOff(), C.listInbox(true)], [OPTIONAL_OFF, []]);
});

test('写代码的单报账号被停用：停用这一家、换掉它的职位、放一条待处理，在同一个副本里换人接着做；第二张一起失败也照常换人，不报错、不重试', async (t) => {
  const { C, R, zk, project, settled, go, agyCalls, idOf } = await suspendedSetup(t);
  C.addTask('甲', { title: '做个功能', who: 'partner' });
  const ids = [idOf(zk(['gemini', 'write', project, '做个功能', '--task', 't1'])), idOf(zk(['gemini', 'write', project, '另一件']))];
  fs.writeFileSync(go, '');
  const subs = [];
  for (const id of ids) {
    assert.ok(await until(() => C.getJob(id)?.substitutedBy, 8000), '没换人：' + id);
    const orig = C.getJob(id);
    const sub = await settled(orig.substitutedBy);
    subs.push(sub.id);
    assert.deepEqual([orig.status, orig.quota], ['failed', { reason: '说账号被停用了', until: null, suspended: true }]);
    for (const k of ['failingOver', 'networkError', 'netRetryAt', 'retrying', 'retriedBy']) assert.equal(orig[k], undefined, k);
    assert.deepEqual([sub.kind, sub.mode, sub.coveringFor, sub.substituteFor, sub.worktree, sub.role.id, sub.status],
      ['claude', 'write', 'gemini', id, orig.worktree, 'partner', 'done']);
    assert.deepEqual(sub.changes.sort(), ['?? half.txt', '?? rest.txt'], '接着前一位留下的改');
    assert.match(sub.handoff, /「后端搭档」这个位子原来由 Antigravity 在做，它说账号被停用了，中途停了，现在换你接着做。/);
    const log = C.readText(C.jobLog(id));
    assert.match(log, new RegExp(`# Antigravity 说账号被停用了，换 Claude Code 接着做：${sub.id}`));
    assert.doesNotMatch(log, /没能停用它/);
  }
  assert.equal(C.readJobs().length, 4, '一张单只多出接替的那一张');
  assert.equal(agyCalls(), 2, '停用以后没再叫过它');

  const off = C.enginesOff().gemini;
  assert.deepEqual([off.why, off.appeal, 'auto' in off, off.changed.map((c) => c.id)], ['suspended', APPEAL, false, ['partner', 'ideas', 'copywriter']]);
  assert.deepEqual(off.changed.map((c) => C.findRole(c.id).engine), ['claude', 'claude', 'claude']);
  assert.deepEqual(R.cooldowns(), {}, '停用了就不另外冷却');
  const inbox = C.listInbox(true);
  assert.deepEqual(inbox.map((i) => [i.key, i.status, i.title]), [['suspended:gemini', 'open', 'Antigravity 说你的账号被停用了']]);
  assert.deepEqual(inbox[0].detail.split('\n'), [
    `它的原话：${SAID}`,
    'Yggdrasil 已经不再叫它干活，后端搭档、点子王、文案高手换成了 Claude Code，别的照常。',
    `要恢复得你自己去申诉：${APPEAL}`,
    ONE_APPEAL,
    '申诉通过以后，在「团队」页点「启用」，换掉的职位会自动换回来。',
  ]);

  const [task] = C.loadTasks('甲').tasks;
  assert.deepEqual([task.status, task.jobs], ['review', [ids[0], subs[0]]]);
  assert.match(zk(['wait', ids[0]]), new RegExp(`^注意：${ids[0]} 中途换过人（${ids[0]} → ${subs[0]}）：Antigravity 说账号被停用了，换 Claude Code 接着做。`));
  assert.match(zk(['result', ids[0]]), new RegExp(`Antigravity 说账号被停用了，换人接着做了：${subs[0]}`));
  // 新开的对话：写明是它说账号被停用、要用户自己申诉，不写成用户停用的
  const brief = JSON.parse(zk(['hook', 'start'], '{"session_id":"main"}')).hookSpecificOutput.additionalContext;
  const line = brief.split('\n').find((l) => l.startsWith('Antigravity 说用户的账号被停用了'));
  assert.ok(line?.includes(APPEAL) && line.includes('不要替用户启用'), brief);
  assert.doesNotMatch(brief, /用户停用了/);
});

test('出报表的单报账号被停用：这一家照样停用、职位换走，不换人接；普通的「外派失败」留着，照它重新写一次就能写成', async (t) => {
  const { C, zk, settled, go } = await suspendedSetup(t);
  fs.writeFileSync(go, '');
  const fin = path.join(C.STATE, 'finance');
  fs.mkdirSync(path.join(fin, 'daily'), { recursive: true });
  const id = 'gm-1223-080001-ab12';
  C.writeJSON(path.join(fin, 'daily', '2026-12-22.json'), { kind: 'daily', id: '2026-12-22', status: 'copy', jobs: { cfo: 'cx-1223-080000-ab12', copy: id } });
  const write = (jobId) => zk(['role', '文案高手', fin, '写日报（2026-12-22）的文字'], undefined, { ZK_FINANCE_JOB: jobId });
  write(id);
  const job = await settled(id);
  assert.deepEqual([job.status, job.source, job.quota, job.failingOver, job.substitutedBy], ['failed', 'finance', undefined, undefined, undefined]);
  assert.deepEqual([C.enginesOff().gemini?.why, C.findRole('copywriter').engine], ['suspended', 'claude']);
  const inbox = C.listInbox();
  assert.deepEqual(inbox.map((i) => i.key).sort(), [`health:job:${id}`, 'suspended:gemini']);
  assert.match(inbox.find((i) => i.key.startsWith('health:')).detail, /重新写一次/);
  // 文案高手已经换了一家，再派一次就写得成
  write('cc-1223-080200-ab12');
  const again = await settled('cc-1223-080200-ab12');
  assert.deepEqual([again.kind, again.status], ['claude', 'done']);
  assert.equal(C.readJobs().length, 2);
});

test('账号被停用的是项目经理在用的工具：停用不了，先冷却 10 小时，活照样换人接；解除冷却，或者冷却到点以后又做成了一张，那条待处理都收掉', async (t) => {
  const { C, R, zk, home, project, settled, go, agyCalls, idOf } = await suspendedSetup(t);
  C.saveRoles(C.loadRoles().map((r) => (r.mode === 'self' ? { ...r, engine: 'gemini', model: 'gemini-4-neon-high' } : r)));
  assert.equal(C.mainEngine(), 'gemini');
  fs.writeFileSync(go, '');
  const id = idOf(zk(['gemini', 'write', project, '做个功能']));
  assert.ok(await until(() => C.getJob(id)?.substitutedBy, 8000), '没换人');
  const sub = await settled(C.getJob(id).substitutedBy);
  assert.deepEqual([sub.kind, sub.coveringFor, sub.status], ['claude', 'gemini', 'done']);
  assert.deepEqual([C.enginesOff(), C.findRole('partner').engine], [OPTIONAL_OFF, 'gemini'], '没停用，职位也没换');
  const cool = R.cooldowns().gemini;
  assert.deepEqual([cool.reason, cool.suspended, cool.job], ['说账号被停用了', true, id]);
  assert.ok(Math.abs(cool.until - Date.now() - 10 * 3600000) < 60000);
  const inbox = C.listInbox();
  assert.deepEqual(inbox.map((i) => [i.key, i.title]), [['suspended:gemini', 'Antigravity 说你的账号被停用了']]);
  assert.deepEqual(inbox[0].detail.split('\n'), [
    `它的原话：${SAID}`,
    '它是项目经理在用的工具，Yggdrasil 没法停用它，先 10 小时不派活给它，派给它的活换别家做。',
    `要恢复得你自己去申诉：${APPEAL}`,
    ONE_APPEAL,
    '申诉通过以后，过了这 10 小时会自己再派给它；想马上用，让项目经理运行 zk cooldown clear gemini。',
  ]);
  // 冷却期间派给它的活换别家做；到点只是再试一次，不说成恢复
  const second = zk(['gemini', 'write', project, '第二件事']);
  assert.match(second, /注意：Antigravity 说账号被停用了（约 \d+ 分钟后再试），这一单换 Claude Code 接替来做。/);
  assert.equal((await settled(idOf(second))).kind, 'claude');
  assert.equal(agyCalls(), 1);
  assert.match(zk(['cooldown']), /Antigravity：说账号被停用了，约 \d+ 分钟后再试/);
  assert.match(zk(['cooldown', 'clear', 'gemini']), /已解除 Antigravity 的冷却/);
  assert.deepEqual([R.cooldowns(), C.listInbox()], [{}, []]);

  // 又说一次账号被停用；冷却到点以后再派给它，这回做成了
  const third = idOf(zk(['gemini', 'write', project, '第三件事']));
  assert.ok(await until(() => C.getJob(third)?.substitutedBy), '没换人');
  await settled(C.getJob(third).substitutedBy);
  assert.deepEqual(C.listInbox().map((i) => i.key), ['suspended:gemini'], '接替的那张做成了不算，不是它做的');
  C.writeJSON(path.join(C.STATE, 'cooldown.json'), { gemini: { ...R.cooldowns().gemini, until: Date.now() - 1 } });
  writeCommand(path.join(home, 'fake-agy.mjs'), "console.log(JSON.stringify({ event: 'result', result: { status: 'SUCCESS', response: '做好了' } }));");
  const last = await settled(idOf(zk(['gemini', 'write', project, '第四件事'])));
  assert.deepEqual([last.kind, last.status, C.listInbox(), C.enginesOff()], ['gemini', 'done', [], OPTIONAL_OFF]);
});
