// 蜂群：主将带着自己的分身一起写（lib/formation-run.mjs，参数和开不了的原因在 lib/zk.mjs，分身从 lib/history.mjs 读）。
// 假 Claude 照真日志的样子吐分身的事件，对话记录也照真的样子写进临时用户目录。
// 设置填错在 settings.test.mjs，从页面开打在 run-page.test.mjs，重放在 replay.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { api, lines, until } from './fixture.mjs';
import { HOLD, WRITE, release, setup } from './formation-fixture.mjs';

delete process.env.CLAUDE_CONFIG_DIR; // 设了它，对话记录就不在用户目录里了
const KEEP = Object.fromEntries(['HOME', 'USERPROFILE'].map((k) => [k, process.env[k]]));

// 主将才有的环境变量
const ENV = {
  CLAUDE_CODE_DISABLE_BACKGROUND_TASKS: '1', CLAUDE_CODE_FORK_SUBAGENT: '0',
  CLAUDE_CODE_MAX_SUBAGENT_SPAWN_DEPTH: '1', CLAUDE_CODE_MAX_CONCURRENT_SUBAGENTS: '3',
};
const CLAUDE = ['--engine', 'claude'];

// 页面数据和花费在这个进程里算，对话记录要从临时用户目录读，主目录指过去
async function swarm(t, options) {
  const f = await setup(t, options);
  Object.assign(process.env, { HOME: f.root, USERPROFILE: f.root });
  t.after(() => {
    for (const [k, v] of Object.entries(KEEP)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  });
  const F = await f.mod('formation-run');
  const { runCost } = await f.mod('ledger');
  return { ...f, F, runCost,
    go: (...args) => f.open('蜂群', [...CLAUDE, ...args]),
    // 页面上这一局唯一的那一步
    step: () => F.pageRuns('甲', 't1').runs[0]?.steps[0] ?? {},
    // 假命令每次被叫到时记下的，见 NOTE
    seen: () => f.C.readText(path.join(f.home, 'seen.jsonl')).split('\n').filter(Boolean).map((line) => JSON.parse(line)) };
}

// ---------- 分身的事件，照真日志的样子 ----------
const event = (subtype, id, more) => ({ type: 'system', subtype, task_id: id, tool_use_id: 'toolu_' + id, ...more });
const started = (id, description) => event('task_started', id, { description, subagent_type: 'general-purpose', is_backgrounded: false, spawn_depth: 1, prompt: '…' });
const progress = (id, description) => event('task_progress', id, { description, usage: { total_tokens: 6891, tool_uses: 1, duration_ms: 3038 }, last_tool_name: 'Write' });
const ended = (id, status = 'completed') => [event('task_updated', id, { patch: { status, end_time: 1797936043542 } }), event('task_notification', id, { status, summary: '写好了' })];
const talk = (text, parent) => ({ type: 'assistant', ...(parent ? { parent_tool_use_id: parent } : {}), message: { content: [{ type: 'text', text }] } });
// 结果行里整个会话的累计，主将和分身都在里面
const total = (inputTokens, outputTokens, cacheReadInputTokens) =>
  ({ type: 'result', modelUsage: { opus: { inputTokens, outputTokens, cacheReadInputTokens, cacheCreationInputTokens: 0 } } });

// ---------- 假主将做的事 ----------
const print = (...rows) => rows.flat(Infinity).map((row) => `say(${JSON.stringify(row)});`).join('\n');
// 记下参数里有几处 Agent、带着哪几个管分身的环境变量
const NOTE = `fs.appendFileSync(require('node:path').join(__dirname, 'seen.jsonl'), JSON.stringify({ agent: args.filter((a) => /(^|,)Agent(,|$)/.test(a)).length,
  env: Object.fromEntries(${JSON.stringify(Object.keys(ENV))}.filter((k) => k in process.env).map((k) => [k, process.env[k]])) }) + '\\n');`;
const PLAIN = { agent: 0, env: {} };

// 写对话记录：主将一份，分身一个一份。每条消息写成 [新输入, 输出]，另带 1000 缓存读取。
// 假主将也用它（见 record），是把这段代码抄过去跑的，要用的都得从参数进来
function transcript({ fs, path, home, cwd, t }, main, agents = {}) {
  const dir = path.join(home, '.claude', 'projects', cwd.replace(/[^a-zA-Z0-9]/g, '-'));
  const write = (name, list) => {
    const file = path.join(dir, name);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, list.map(([input_tokens, output_tokens], i) => JSON.stringify({ type: 'assistant', timestamp: t,
      message: { id: name + i, usage: { input_tokens, output_tokens, cache_read_input_tokens: 1000 } } }) + '\n').join(''));
  };
  write('claude-session.jsonl', main);
  for (const [id, list] of Object.entries(agents)) write(`claude-session/subagents/agent-${id}.jsonl`, list);
}
const record = (...data) =>
  `(${transcript})({ fs, path: require('node:path'), home: require('node:os').homedir(), cwd: process.cwd(), t: new Date().toISOString() }, ...${JSON.stringify(data)});`;

test('从头走到尾：跑着时页面看得到每个分身在做什么、用了多少，一局的花费是主将加所有分身，走完还是这个数；自动验收，验收单写明带了几个、各做了什么', async (t) => {
  const f = await swarm(t, { claude: [
    print(started('a1', '写登录页'), started('a2', '写注册页'), progress('a1', 'Writing login.js'), progress('a2', 'Reading a.txt'), progress('a2', 'Writing signup.js'), ended('a1')),
    record([[10, 20]], { a1: [[20, 40]], a2: [[10, 20], [20, 30]] }),
    HOLD,
    print(ended('a2'), total(60, 110, 4000)),
  ].join('\n') });
  f.allow('测试', "if (!require('fs').existsSync('rest.txt')) process.exit(1)");
  f.auto();
  const id = f.go('--check', '测试');
  assert.ok(await until(() => f.step().clones?.[1]?.fresh === 80), '页面上看不到分身：' + JSON.stringify(f.step()));
  const request = await api(f);
  const { body: { runs: [live] } } = await request('/api/runs?project=甲&task=t1');
  assert.deepEqual([live.formation, live.status, live.steps.length], ['蜂群', 'running', 1]);
  assert.deepEqual(live.steps[0].clones, [{ name: '写登录页', state: 'done', fresh: 60 }, { name: '写注册页', state: 'running', doing: 'Writing signup.js', fresh: 80 }]);
  assert.equal('clonesMore' in live.steps[0], false);
  assert.deepEqual([live.cost.fresh, live.cost.cached], [30 + 60 + 80, 4000]);

  release(f);
  const text = f.zk(['wait', id]);
  const [lead, ...others] = f.C.readJobs();
  assert.deepEqual([f.R.getRun(id).status, f.calls(), others, lead.clones, f.task().status], ['done', ['claude-write'], [], 3, 'review']);
  assert.deepEqual(f.step().clones, [{ name: '写登录页', state: 'done', fresh: 60 }, { name: '写注册页', state: 'done', fresh: 80 }]);
  const cost = f.runCost(id);
  assert.deepEqual([cost.fresh, cost.cached, cost.jobs], [170, 4000, 1]);
  assert.match(text, /\n {2}过 {2}测试/);
  assert.match(text, /\n分身：带了 2 个，写登录页、写注册页\n/);
  assert.match(text, /\n花费：新用量 170，缓存 4000，1 张单\n/);
});

test('只有蜂群的主将带 Agent 和那几个环境变量：续接、单挑、写审改、循环、普通外派、接替都不带，外面漏进来的也去掉；派活单里说清怎么拆', async (t) => {
  const leak = Object.fromEntries(Object.keys(ENV).map((k) => [k, '9']));
  const f = await swarm(t, { claude: NOTE, mustFix: 1 });
  f.allow('总能过', '0');
  f.auto();
  const play = (formation) => {
    const id = f.open(formation, CLAUDE, undefined, leak);
    f.zk(['wait', id]);
    const run = f.R.getRun(id);
    assert.equal(run.status, 'done', `${formation}：${run.reason}`);
    return f.C.getJob(run.steps[0].jobId);
  };
  const send = (args, input) => {
    const id = f.zk(args, input, leak).match(/工单号：(\S+)/)[1];
    f.zk(['wait', id]);
    return f.C.getJob(id);
  };
  const lead = play('蜂群');
  assert.deepEqual(f.seen(), [{ agent: 2, env: ENV }], '--tools 和 --allowedTools 各一处');
  const again = send(['claude', 'resume', lead.id, '再改改']);
  for (const formation of ['单挑', '写审改', '循环']) play(formation);
  send(['role', '后端大师', f.project, '-', '--task', 't1', ...CLAUDE], '再做一处');
  assert.deepEqual(f.calls().slice(1), ['claude-write', 'claude-write', 'claude-write', 'review', 'claude-write', 'claude-write', 'claude-write']);
  assert.deepEqual(f.seen().slice(1), Array(7).fill(PLAIN));

  const { buildCommand } = await f.mod('zk');
  const cfg = f.C.loadConfig();
  const args = (job) => buildCommand(job, cfg, 'darwin').args;
  const prompt = args(lead)[1];
  for (const s of ['拆不出两块互不相干的', '只能改哪些文件', '做到什么算完', '两个分身不能改同一个文件', '一次最多 3 个，多的会被直接拒绝，不排队']) assert.ok(prompt.includes(s), `派活单里没有「${s}」`);
  assert.equal(lead.task, '做个小功能', '怎么带分身不写进派活单原文，换人接着做时看不到');
  // 只多一个 Agent，也不许把分身开到别的副本里。能改哪里和普通写代码的单一样，只有自己的副本
  const solo = { ...lead, clones: undefined };
  const list = (job, flag) => {
    const rest = args(job).slice(args(job).indexOf(flag) + 1);
    const end = rest.findIndex((a) => a.startsWith('--'));
    return end < 0 ? rest : rest.slice(0, end);
  };
  assert.deepEqual(list(lead, '--tools'), [`${list(solo, '--tools')[0]},Agent`]);
  assert.deepEqual([list(lead, '--allowedTools'), list(solo, '--allowedTools')], [['Read', 'Glob', 'Grep', 'Agent'], ['Read', 'Glob', 'Grep']]);
  assert.deepEqual(list(lead, '--disallowedTools'), [...list(solo, '--disallowedTools'), 'Agent(isolation:worktree)', 'Agent(isolation:remote)']);
  assert.deepEqual([list(lead, '--setting-sources'), list(solo, '--setting-sources')], [['user,project'], ['user,project']]);
  // 别的参数和派活单，去掉最后那段说明，和不带分身的同一张单一字不差
  const others = (job) => [...args(job).slice(0, args(job).indexOf('--tools')), ...list(job, '--effort')].map((a) => a.replace(/\n\n# 你是主将，[^]*$/, ''));
  assert.deepEqual(others(lead), others(solo));
  assert.match(args(again)[1], /这次开不了分身，没做完的你自己做完。/);
  for (const job of f.C.readJobs().filter((j) => ![lead.id, again.id].includes(j.id))) assert.doesNotMatch(args(job).join('\n'), /分身/, job.id);

  const g = await swarm(t, { claude: NOTE, config: { failover: { enabled: true, writeOrder: ['claude'] } },
    codex: "say({ type: 'error', message: \"You've hit your usage limit. Try again in 2 hours.\" }); process.exitCode = 1;" });
  g.zk(['wait', g.open('单挑', [], undefined, leak)]);
  assert.deepEqual([g.calls(), g.seen()], [['write', 'claude-write'], [PLAIN]]);
});

test('开不了的：写的人不是 Claude Code，它停用、冷却、暂停派活、有人顶班：说清为什么、怎么办，不换别家，不留局、副本和待处理', async (t) => {
  const f = await swarm(t, { config: { failover: { enabled: true } } });
  const relay = await f.mod('relay');
  const { leadBlocked } = await f.mod('zk');
  const WHY = '「蜂群」要由 Claude Code 带分身，';
  const refused = (why, ...args) => {
    assert.equal(f.fails(['run', '蜂群', f.project, '-', '--task', 't1', ...args], '做个小功能').trim(), `没有开局。${WHY}${why}`);
    assert.deepEqual([f.R.readRuns(), f.C.readJobs(), f.calls(), f.inbox(), f.task().status], [[], [], [], [], 'todo'], why);
    assert.equal(fs.existsSync(path.join(f.project, '.zk-worktrees')), false, why);
  };
  refused('后端大师这次用的是 Codex。加上 --engine claude 再开，只换这一局。');
  refused('后端大师这次用的是 Antigravity。加上 --engine claude 再开，只换这一局。', '--engine', 'gemini');

  f.C.writeJSON(f.C.ENGINES_OFF_FILE, { claude: { at: Date.now() } });
  refused('它现在停用着。去「团队」页启用以后再开。', ...CLAUDE);
  fs.rmSync(f.C.ENGINES_OFF_FILE);

  const cool = () => relay.setCooldown('claude', { until: Date.now() + 29.9 * 60000, reason: '额度用完' });
  cool();
  refused('它额度用完，约 30 分钟后恢复。恢复了再开。', ...CLAUDE);
  relay.clearCooldown('claude');

  const back = Date.now() + 3600000;
  const cover = (role, from) => relay.setCover(role, { engine: 'gemini', from, until: back, reason: '它的 5 小时额度已用 90%', by: 'user' });
  cover('frontend', 'claude');
  refused(`前端大师这段时间由小时工（Antigravity）顶班，约 ${relay.clock(back)} 换回来。换回来再开。`, '--who', 'frontend');
  cover('backend', 'codex');
  assert.equal(leadBlocked(f.C.findRole('backend'), 'claude'), '', '职位是别家的，这一局点名换过来，不看它有没有人顶班');

  const resetsAt = Math.floor(back / 1000);
  const usage = (rate_limits) => f.C.writeJSON(path.join(f.C.STATE, 'usage-claude.json'), { updated: Date.now(), rate_limits });
  // 别的设置都留着：万一没拦住，叫到的也是假命令
  f.config({ ...f.C.readJSON(path.join(f.home, 'config.json')), pause: { threshold: 90 } });
  usage({ seven_day: { used_percentage: 95, resets_at: resetsAt } });
  refused('它的 7 天额度已用 95%，暂停派活了。在额度栏点「继续」以后再开。', ...CLAUDE);
  usage({ five_hour: { used_percentage: 91, resets_at: resetsAt } });
  refused(`它的 5 小时额度已用 91%，暂停派活了，约 ${relay.clock(resetsAt * 1000)} 恢复。恢复了再开。`, ...CLAUDE);

  // 开了局、还没派出去，推进器断了：再拉起时它在冷却，也不换别家，刚建的副本收掉
  cool();
  const { id } = f.planned({ formation: '蜂群', seats: { writer: { role: 'backend', engine: 'claude' } }, steps: [{ step: 1, seat: 'writer', jobId: f.C.newId('cc'), state: 'planned' }] });
  f.zk(['_formation', id]);
  const run = f.R.getRun(id);
  assert.deepEqual([run.status, run.reason], ['blocked', `${WHY}它额度用完，约 30 分钟后恢复。恢复了再开。`]);
  assert.deepEqual([f.C.readJobs(), f.calls(), f.inbox()], [[], [], ['run:' + id]]);
  assert.deepEqual([f.git(f.project, 'worktree', 'list').split('\n').length, f.git(f.project, 'branch', '--list', 'zk/*')], [1, '']);
});

test('跑到一半花到上限：分身用的也算，停下来写明停在哪；写好的留着，任务回到待做', async (t) => {
  const f = await swarm(t, { config: { formations: { maxTokens: 50, checkMin: 0.005 } }, claude: [
    "fs.writeFileSync('login.js', '写好了');",
    print(started('a1', '写登录页'), started('a2', '写注册页'), ended('a1'), talk('拆成两块，都派出去了'), talk('注册页写了一半', 'toolu_a2')),
    record([[5, 5]], { a1: [[10, 20]], a2: [[5, 10]] }),
    HOLD,
  ].join('\n') });
  const id = f.go();
  const text = f.zk(['wait', id]);
  const run = f.R.getRun(id);
  const [lead] = f.C.readJobs();
  assert.deepEqual([run.status, run.reason, lead.status, f.task().status, f.inbox()], ['stopped', '到花费上限', 'stopped', 'todo', []]);
  assert.equal(f.runCost(id).fresh, 10 + 30 + 15, '主将自己只用了 10');
  assert.equal(fs.readFileSync(path.join(run.worktree, 'login.js'), 'utf8'), '写好了');
  assert.deepEqual(f.step().clones, [{ name: '写登录页', state: 'done', fresh: 30 }, { name: '写注册页', state: 'failed', fresh: 15 }]);
  assert.match(text, /\n为什么停在这里：到花费上限\n/);
  assert.match(text, /\n分身：带了 2 个，写登录页、写注册页（没做完）\n/);
  assert.equal(f.C.readText(f.C.jobResult(lead.id)).trim(), '拆成两块，都派出去了', '分身说的话不当成主将交回的');
});

test('跑到一半换了人、断网重来：接着写的那张不带分身，验收单写明，页面上还看得到前面带过哪几个', async (t) => {
  // 主将带着两个分身写到一半，做 code 这件事断掉；续接的时候照常写完
  const broken = async (code, config) => {
    const f = await swarm(t, { config, codex: `${NOTE}\n${WRITE}`, claude: `${NOTE}
      if (!args.includes('--resume')) {
        fs.writeFileSync('half.txt', '半成品');
        ${print(started('a1', '写登录页'), ended('a1'), started('a2', '写注册页'), progress('a2', 'Writing signup.js'))}
        ${code}
        process.exit(1);
      }` });
    const id = f.go();
    const text = f.zk(['wait', id]);
    const run = f.R.getRun(id);
    const [lead, next] = [run.steps[0].jobId, run.steps[0].last].map((x) => f.C.getJob(x));
    assert.deepEqual([run.status, lead.clones, 'clones' in next, f.C.readJobs().length], ['done', 3, false, 2], run.reason);
    assert.deepEqual(f.seen(), [{ agent: 2, env: ENV }, PLAIN]);
    assert.deepEqual(f.step().clones, [{ name: '写登录页', state: 'done' }, { name: '写注册页', state: 'failed' }]);
    return { f, text, next };
  };

  const quota = await broken("say({ type: 'result', is_error: true, result: 'Claude AI usage limit reached|' + (Math.floor(Date.now() / 1000) + 3600) });",
    { failover: { enabled: true, writeOrder: ['codex'] } });
  assert.deepEqual([quota.f.calls(), quota.next.kind, quota.next.task], [['claude-write', 'write'], 'codex', '做个小功能']);
  assert.match(quota.next.handoff, /前面可能带着几个分身一起写，有的文件只写了一半[^]*你一个人接着做，不要开分身。/);
  assert.match(quota.text, /\n分身：带了 2 个，写登录页、写注册页（中途停了，接着做的人收的尾，看一眼这块）。中途换了人，后半段没带分身\n/);

  const net = await broken("say({ type: 'result', is_error: true, result: 'API Error: ECONNRESET' });", { netRetry: { max: 3, delaysMin: [0, 0, 0] } });
  assert.deepEqual([net.f.calls(), net.next.kind, net.next.netRetryCount], [['claude-write', 'claude-write'], 'claude', 1]);
  assert.match(net.text, /\n分身：带了 2 个，写登录页、写注册页（中途停了，接着做的人收的尾，看一眼这块）。中途断过，接着写的那段没带分身\n/);
  // 重来的那张自己不带 clones，它再换人时照样提醒：前面有主将带着分身写过
  const { handoffData } = await net.f.mod('relay');
  assert.match(handoffData(net.next, 'codex', '额度用完了').handoff, /前面可能带着几个分身一起写/);
});

test('页面上的分身：在做、做完、没做完分得清，被拒绝没开成的不算，主将停了还在做的算没做完；名字里的路径换掉、太长的截短；最多给 20 个，在做的一定在', async (t) => {
  const f = await swarm(t);
  const id = 'cc-0102-000000-abcd';
  const worktree = path.join(f.project, '.zk-worktrees', id);
  const at = (minute) => `2026-01-02T00:${minute}:00.000Z`;
  const run = f.planned({ formation: '蜂群', started: at('00'), worktree, seats: { writer: { role: 'backend', engine: 'claude' } }, steps: [{ step: 1, seat: 'writer', jobId: id, state: 'running' }] });
  // 换一份主将的运行记录，看页面上这一步变成什么样
  const look = (rows, more) => {
    fs.writeFileSync(f.C.jobLog(id), lines(...rows.flat(Infinity)) + '\n');
    f.C.saveJob({ id, kind: 'claude', mode: 'write', clones: 3, project: '甲', taskId: 't1', role: { id: 'backend', name: '后端大师' }, run: run.id, seat: 'writer', step: 1,
      status: 'running', started: at('00'), cwd: worktree, sessionId: 'claude-session', ...more });
    return f.step();
  };

  const long = '很长的名字'.repeat(10), short = long.slice(0, 39) + '…';
  const inside = (...names) => ['副本', ...names].join(path.sep);
  assert.deepEqual(look([
    started('a1', '写登录页'), event('task_updated', 'a1', { patch: { status: 'running' } }), progress('a1', `Writing ${path.join(worktree, 'src', 'login.js')}`),
    started('a2', '写注册页'), progress('a2', 'Writing signup.js'), ended('a2'),
    started('a3', '写 <b>样式</b>'), ended('a3', 'failed'),
    started('a4', ''), ended('a4', 'killed'),
    started('a5', `改 ${path.join(worktree, 'src', 'a.js')}`),
    started('a6', long), progress('a6', long),
    // 超过同时几个被拒绝的，只有叫它的那一下和报错
    { type: 'assistant', message: { content: [{ type: 'tool_use', id: 'toolu_a7', name: 'Agent', input: { description: '写说明', prompt: '…' } }] } },
    { type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'toolu_a7', is_error: true, content: 'Too many concurrent subagents' }] } },
    progress('a9', '没开过的编号'),
  ]).clones, [
    { name: '写登录页', state: 'running', doing: `Writing ${inside('src', 'login.js')}` },
    { name: '写注册页', state: 'done' },
    { name: '写 <b>样式</b>', state: 'failed' },
    { name: '分身 4', state: 'failed' },
    { name: `改 ${inside('src', 'a.js')}`, state: 'running' },
    { name: short, state: 'running', doing: short },
  ]);

  const two = [started('a1', '写登录页'), progress('a1', 'Writing login.js'), started('a2', '写注册页'), ended('a2')];
  for (const status of ['stopped', 'failed', 'lost']) {
    assert.deepEqual(look(two, { status, ended: at('30') }).clones, [{ name: '写登录页', state: 'failed' }, { name: '写注册页', state: 'done' }], status);
  }

  // 读得到对话记录的才写用量，加上主将自己的就是这一局的花费
  transcript({ fs, path, home: f.root, cwd: worktree, t: at('10') }, [[1, 2]], { a1: [[10, 20]] });
  const live = look(two).clones;
  assert.deepEqual(live, [{ name: '写登录页', state: 'running', doing: 'Writing login.js', fresh: 30 }, { name: '写注册页', state: 'done' }]);
  assert.equal(f.runCost(run.id).fresh, 3 + 30);
  assert.deepEqual(f.F.pageFormations().runs[0].steps[0].clones, live, '「阵型」页拿到的是同一份');

  // 25 个里第 1、13、25 个在做：都要有，剩下的按开的先后给，顺序不变
  const block = (i) => `第 ${i + 1} 块`;
  const many = look(Array.from({ length: 25 }, (_, i) => [started('m' + i, block(i)), [0, 12, 24].includes(i) ? [] : ended('m' + i)]));
  assert.deepEqual([many.clones.map((c) => c.name), many.clonesMore], [[...Array.from({ length: 19 }, (_, i) => block(i)), block(24)], 5]);

  // 一个都没开的、不是主将的，这两项都没有
  for (const step of [look([]), look(two, { clones: undefined })]) assert.deepEqual(['clones' in step, 'clonesMore' in step], [false, false]);

  // 验收单上最多写 8 个的名字，名字再长也只写 20 个字
  const line = (last = id) => f.F.buildReceipt({ ...run, steps: [{ ...run.steps[0], state: 'done', last }] }, { status: 'done', reason: null }).text.match(/\n(分身：.*)\n/)[1];
  look([started('a0', long), ended('a0'), Array.from({ length: 9 }, (_, i) => [started('m' + i, block(i)), ended('m' + i)])], { status: 'done', ended: at('30') });
  assert.equal(line(), `分身：带了 10 个，${[long.slice(0, 19) + '…', ...Array.from({ length: 7 }, (_, i) => block(i))].join('、')} 等 10 个`);
  look([], { status: 'failed', ended: at('30') });
  f.C.saveJob({ id: 'cx-0102-003000-abcd', kind: 'codex', mode: 'write', run: run.id, status: 'done', started: at('30'), ended: at('40') });
  assert.equal(line('cx-0102-003000-abcd'), '分身：一个没带。中途换了人，后半段没带分身');
});

test('有个分身中途停了、主将自己收了尾：这一局照样走完，验收单说清是谁收的尾，不写成没做完', async (t) => {
  const f = await swarm(t, { claude: print(started('a1', '写登录页'), ended('a1'), started('a2', '写注册页'), ended('a2', 'failed')) });
  const text = f.zk(['wait', f.go()]);
  assert.match(text, /\n分身：带了 2 个，写登录页、写注册页（中途停了，主将收的尾，看一眼这块）\n/);
});

test('拆不开、一个分身都没开：照样走完，页面上没有分身，验收单写明是主将自己写的；设置里改成 2 个，主将最多就带 2 个', async (t) => {
  const f = await swarm(t, { claude: NOTE, config: { formations: { clones: 2 } } });
  const id = f.open('蜂群', ['--who', 'frontend']); // 职位本来就是 Claude Code 的，不用点名换
  const text = f.zk(['wait', id]);
  const [lead] = f.C.readJobs();
  assert.deepEqual([f.R.getRun(id).status, lead.kind, lead.clones], ['done', 'claude', 2]);
  assert.deepEqual(['clones' in f.step(), 'clonesMore' in f.step()], [false, false]);
  assert.match(text, /\n分身：一个没带，主将自己写的\n/);
  assert.deepEqual(f.seen(), [{ agent: 2, env: { ...ENV, CLAUDE_CODE_MAX_CONCURRENT_SUBAGENTS: '2' } }]);
  const { buildCommand } = await f.mod('zk');
  assert.match(buildCommand(lead, f.C.loadConfig(), 'darwin').args[1], /一次最多 2 个，多的会被直接拒绝/);
});
