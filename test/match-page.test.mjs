// 网页上比一场（lib/match-page.mjs，接口在 /api/matches 下面）：真后台、真的 zk 命令，干活的是假 Codex 和假 Claude。
// 怎么判输赢、停、断了接着走在 match.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { shieldKind } from '../lib/shield.mjs';
import { api, until } from './fixture.mjs';
import { HOLD, JUDGE, judgeText, release, setup } from './formation-fixture.mjs';

const ENV = Object.fromEntries(['HOME', 'USERPROFILE', 'CODEX_HOME', 'ZK_SESSION', 'CLAUDE_CODE_SESSION_ID'].map((k) => [k, process.env[k]]));

async function page(t, before = '') {
  // 每次写的都不一样：收下一场以后再比一场，照样改得出东西
  const f = await setup(t, { look: JUDGE(), codex: `${before}\nfs.writeFileSync('b.txt', '写好了' + process.pid); done();` });
  fs.writeFileSync(path.join(f.home, 'judge.txt'), judgeText(0, 0));
  // 后台就在这个进程里，它起的命令跟着用这个进程的环境：主目录指到临时目录
  Object.assign(process.env, { HOME: f.root, USERPROFILE: f.root, CODEX_HOME: path.join(f.root, '.codex') });
  t.after(() => {
    for (const [k, v] of Object.entries(ENV)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  });
  const request = await api(f);
  const noPath = (body) => assert.equal(JSON.stringify(body).includes(path.basename(f.root)), false, '露出了本机路径：' + JSON.stringify(body));
  const clean = (text) => {
    assert.match(text, /\p{Script=Han}/u);
    assert.doesNotMatch(text, /\bzk\b|\bgit\b|--[a-z]|undefined|null|工单|工作树|主目录|主控/i);
  };
  const get = async (url) => {
    const { code, body } = await request('/api/matches' + url);
    assert.equal(code, 200, body.error);
    noPath(body);
    return body;
  };
  const post = async (url, data) => {
    const { code, body } = await request(url, 'POST', data);
    noPath(body);
    for (const text of [body.error, body.message, ...(body.notes || [])]) if (text !== undefined) clean(text);
    return { code, ...body };
  };
  const { treeOf } = await f.mod('copy-diff');
  return { ...f, request, noPath, clean, post, matches: () => get(''),
    draft: (a, b, task = 't1') => get(`/draft?${new URLSearchParams({ project: '甲', task, a, b })}`),
    start: (more) => post('/api/matches', { project: '甲', task: 't1', a: '写审改', b: '单挑', brief: '做个小功能', ...more }),
    act: (id, action, body) => post(`/api/matches/${id}/${action}`, body),
    copies: (id) => f.R.getMatch(id).sides.map((s) => fs.existsSync(f.R.getRun(s.runId).worktree)),
    seen: (id, key) => treeOf(f.R.getRun(f.R.getMatch(id).sides.find((s) => s.key === key).runId).worktree),
    async finished(id) {
      assert.ok(await until(() => f.R.getMatch(id)?.settled, 60000), '这一场没比完');
      return (await get('')).matches.find((m) => m.id === id);
    } };
}

test('比一场：开打前说清楚，走完有成绩单；没收成两边都不动，收下一份另一份才清掉；不要就都清掉', async (t) => {
  const f = await page(t);
  f.allow('测试', '0');
  f.auto();
  f.C.addTask('甲', { title: '另一件', who: 'backend' });

  const first = await f.draft('写审改', '单挑');
  assert.deepEqual([first.ok, first.brief, first.checks, first.same.role, first.same.engine, first.estimate],
    [true, '做个小功能', { auto: true, names: ['测试'], self: false, shield: shieldKind(), open: [] }, '后端大师', 'codex', null], first.why);
  assert.deepEqual(first.sides.map((s) => [s.key, s.formation, s.seats.map((x) => x.cast.engine), s.runs, s.avgFresh, s.blocked]),
    [['a', '单挑', ['codex'], 0, null, ''], ['b', '写审改', ['codex', 'claude'], 0, null, '']]);
  const same = await f.draft('单挑', '单挑');
  assert.deepEqual([same.ok, same.sides.length], [false, 2]);
  assert.match(same.why, /不能和自己比/);
  assert.match((await f.draft('单挑', '蜂群')).why, /「蜂群」只有 Claude Code 写得了，两边都由它来写/);
  for (const [more, code, why] of [[{ b: '写审改' }, 400, /不能和自己比/], [{ b: '没有的' }, 400, /怎么做只能选/], [{ brief: ' ' }, 400, /派活单是空的/],
    [{ checks: [] }, 400, /至少选一条/], [{ task: 't9' }, 400, /没有这件任务/]]) {
    const r = await f.start(more);
    assert.equal(r.code, code, r.error);
    assert.match(r.error, why);
  }
  assert.deepEqual(await f.matches(), { enabled: true, matches: [], record: [] });

  const { id, code, error, notes } = await f.start();
  assert.deepEqual([code, notes], [200, []], error);
  const m = await f.finished(id);
  assert.deepEqual([m.status, m.taskId, m.taskTitle, m.same.checks, m.verdict.kind, m.verdict.title, m.judge.state, m.outcome],
    ['done', 't1', '做个小功能', ['测试'], 'even', '这件活，两种都行', 'done', null], m.reason);
  assert.deepEqual(m.sides.map((s) => [s.key, s.formation, s.state, s.checks, s.mustFix, s.fresh, s.files, s.external, s.tries]),
    [['a', '单挑', 'done', { passed: 1, total: 1 }, 0, 70, { count: 1, add: 1, del: 0 }, null, null], ['b', '写审改', 'done', { passed: 1, total: 1 }, 0, 80, { count: 1, add: 1, del: 0 }, null, null]]);

  // 收：不能绕过成绩单；没看过的先看；项目里有没提交的同一个文件时合不进去，两边都不动
  const { runId } = m.sides[1];
  for (const action of ['adopt', 'discard']) {
    const r = await f.post(`/api/runs/${runId}/${action}`, {});
    assert.deepEqual([r.code, r.error], [409, '这一局在比试里，去成绩单上收。']);
  }
  assert.equal((await f.act(id, 'adopt', {})).code, 400);
  const unseen = await f.act(id, 'adopt', { side: 'b' });
  assert.deepEqual([unseen.code, unseen.look], [409, m.sides[1].look]);
  const mine = path.join(f.project, 'b.txt');
  fs.writeFileSync(mine, '用户自己的');
  const seen = await f.seen(id, 'b');
  const clash = await f.act(id, 'adopt', { side: 'b', seen });
  assert.equal(clash.code, 409);
  assert.match(clash.error, /^先没合：/);
  assert.deepEqual([f.copies(id), f.task().status], [[true, true], 'review']);
  fs.rmSync(mine);

  const done = await f.act(id, 'adopt', { side: 'b', seen });
  assert.equal(done.code, 200, done.error);
  assert.match(done.message, /合进项目.*另一份清掉了/);
  assert.deepEqual([f.copies(id), fs.readFileSync(mine, 'utf8').startsWith('写好了'), f.task().status], [[false, false], true, 'done']);
  const after = await f.matches();
  assert.deepEqual(after.matches.map((x) => [x.outcome, x.adopted]), [['adopted', 'b']]);
  assert.deepEqual(after.record, [{ project: '甲', a: '单挑', b: '写审改', played: 1, aBetter: 0, bBetter: 0, same: 1, costTimes: 1.1, last: ['same'] }]);
  const twice = await f.act(id, 'adopt', { side: 'a' });
  assert.deepEqual([twice.code, twice.outcome], [409, 'adopted']);

  // 以前跑过了，估得出要花多少：两边的平均加上裁判的
  const next = await f.draft('单挑', '写审改', 't2');
  assert.deepEqual([next.ok, next.sides.map((s) => [s.runs, s.avgFresh]), next.estimate], [true, [[1, 70], [1, 80]], 160], next.why);

  fs.writeFileSync(path.join(f.home, 'judge.txt'), '两份都挺好');
  const second = await f.start({ task: 't2' });
  assert.equal(second.code, 200, second.error);
  const busy = await f.start({ task: 't2' });
  assert.equal(busy.code, 409);
  const lost = await f.finished(second.id);
  assert.deepEqual([lost.verdict.kind, lost.verdict.winner], ['unclear', null]);
  const gone = await f.act(second.id, 'discard');
  assert.equal(gone.code, 200, gone.error);
  assert.deepEqual([f.copies(second.id), (await f.matches()).matches[0].outcome], [[false, false], 'discarded']);
  assert.equal((await f.act('match-0101-000000-abcd', 'stop')).code, 404);
});

for (const side of ['a', 'b']) test(`普通单返工后从旧单号补一份，草稿和列表只读，收下 ${side} 边`, async (t) => {
  const f = await page(t, `if (fs.existsSync(require('node:path').join(__dirname, 'slow'))) { ${HOLD} }`);
  const write = (args) => {
    const id = f.zk(['codex', ...args]).match(/工单号：(\S+)/)[1];
    f.zk(['wait', id]);
    assert.equal(f.C.getJob(id).status, 'done');
    return id;
  };
  const first = write(['write', f.project, '做个小功能', '--task', 't1']);
  const last = write(['resume', first, '还要能导出表格']);
  // 两张单各做了 1 秒、2 秒，隔了一天。Codex 续接报整个会话的累计用量。
  const start = f.C.updateJob(first, { started: '2026-01-01T10:00:00Z', ended: '2026-01-01T10:00:01Z' });
  const end = f.C.updateJob(last, { started: '2026-01-02T10:00:00Z', ended: '2026-01-02T10:00:02Z', usage: { input: 200, cached: 80, output: 20 } });
  const draft = async () => (await f.request(encodeURI(`/api/matches/draft?from=${first}&b=写审改`))).body;
  const vs = async () => (await f.request('/api/state')).body.jobs.filter((j) => [first, last].includes(j.id) && 'vs' in j).map((j) => [j.id, j.vs]);
  const snapshot = () => [fs.readdirSync(f.C.STATE, { recursive: true }).sort(), ...[first, last].map((id) => fs.readFileSync(f.C.jobFile(id), 'utf8'))];
  const before = snapshot();
  const d = await draft();
  assert.deepEqual([d.ok, d.from, d.sides[0].fresh, d.checks.names], [true, first, 140, []], d.why);
  assert.match(d.brief, /做个小功能[\s\S]*后来追加的要求[\s\S]*还要能导出表格/);
  assert.deepEqual(await vs(), [[last, { from: last }]]);
  assert.deepEqual(snapshot(), before);

  const tree = f.C.checkTree(end.worktree);
  fs.writeFileSync(path.join(f.home, 'slow'), '');
  const { code, id, error } = await f.post('/api/matches', { from: first, b: '写审改' });
  assert.equal(code, 200, error);
  try { assert.deepEqual(await vs(), [[last, { match: id, on: true }]]); } finally { release(f); }
  const m = await f.finished(id);
  assert.deepEqual([m.status, m.reused, m.sides[0].ms, m.sides[0].fresh, m.sides[0].jobId], ['done', 'a', 3000, 140, last], m.reason);
  const [a, b] = m.sides.map((s) => f.R.getRun(s.runId));
  assert.deepEqual([a.started, a.ended, a.task, b.task, b.start, a.files, a.checks], [start.started, end.ended, d.brief, d.brief, start.start, [], []]);
  assert.deepEqual(a.steps, [{ step: 1, seat: 'writer', state: 'done', jobId: first, last, tree }]);
  assert.match(a.receipt.text, /2 张单/);
  for (const j of [start, end]) assert.deepEqual(f.C.getJob(j.id), { ...j, run: a.id, seat: 'writer', step: 1 });
  assert.deepEqual(await vs(), [[last, { match: id, on: false }]]);
  const again = await draft();
  assert.deepEqual([again.ok, again.from], [false, first]);
  assert.match(again.why, /已经比过/);
  const content = (dir) => fs.readFileSync(path.join(dir, 'b.txt'), 'utf8');
  assert.notEqual(content(a.worktree), content(b.worktree));
  const chosen = content(side === 'a' ? a.worktree : b.worktree);
  const adopted = await f.act(id, 'adopt', { side, seen: await f.seen(id, side) });
  assert.equal(adopted.code, 200, adopted.error);
  assert.deepEqual([content(f.project), f.copies(id), await vs()], [chosen, [false, false], []]);
});

test('单挑走完再返工，草稿、补的那份和裁判都看到追加的要求，只给原局记场号', async (t) => {
  const f = await page(t);
  const runId = f.open('单挑', ['--files', 'b.txt']);
  f.zk(['wait', runId]);
  const run = f.R.getRun(runId);
  const first = run.steps[0].last;
  const extra = '还要能导出表格';
  const last = f.zk(['codex', 'resume', first, extra]).match(/工单号：(\S+)/)[1];
  f.zk(['wait', last]);
  assert.deepEqual([f.C.getJob(last).status, f.C.getJob(last).run], ['done', runId]);
  f.C.updateJob(first, { started: '2026-01-01T10:00:00Z', ended: '2026-01-01T10:00:01Z' });
  f.C.updateJob(last, { started: '2026-01-02T10:00:00Z', ended: '2026-01-02T10:00:02Z' });
  const task = `${run.task}\n\n后来追加的要求（按先后）：\n1. ${extra}`;
  const draft = (await f.request(encodeURI(`/api/matches/draft?from=${first}&b=写审改`))).body;
  assert.deepEqual([draft.ok, draft.brief], [true, task], draft.why);
  assert.deepEqual(f.R.getRun(runId), run);

  const id = f.zk(['match', '--from', runId, '写审改'], undefined, { ZK_SESSION: 'pm-1' }).match(/^场号：(\S+)/m)[1];
  const result = await f.finished(id);
  const m = f.R.getMatch(id);
  assert.deepEqual([m.status, m.task, result.sides[0].ms, result.sides[0].jobId], ['done', task, 3000, last], m.reason);
  const b = f.R.getRun(m.sides[1].runId);
  const { writeTask } = await f.mod('formation-run');
  assert.equal(b.task, task);
  assert.equal(f.C.getJob(b.steps[0].jobId).task, writeTask(m));
  assert.ok(f.C.getJob(m.judge.jobId).task.endsWith(writeTask(m)));
  assert.deepEqual(f.R.getRun(runId), { ...run, match: id });
});

test('单挑走完后返工没做成，三个列表、草稿、命令和占住副本时都不让比', async (t) => {
  const f = await page(t);
  const runId = f.open('单挑');
  f.zk(['wait', runId]);
  const run = f.R.getRun(runId);
  const first = run.steps[0].last;
  const last = f.zk(['codex', 'resume', first, '还要能导出']).match(/工单号：(\S+)/)[1];
  f.zk(['wait', last]);
  const job = f.C.getJob(last);
  const lists = async () => {
    const state = (await f.request('/api/state')).body;
    const can = async (url) => (await f.request(encodeURI(url))).body.runs.find((r) => r.id === runId).canMatch;
    return [state.jobs.filter((j) => j.vs).map((j) => [j.id, j.vs]), await can('/api/runs?project=甲&task=t1'), await can('/api/formations')];
  };
  assert.deepEqual(await lists(), [[[last, { from: runId }]], true, true]);
  const M = await f.mod('match');
  const { getFormation } = await f.mod('formation-file');
  const from = await M.readFrom(runId);
  const { sides, same, no } = M.lineUpFrom(from, getFormation('写审改'));
  assert.equal(no, '');
  for (const [patch, why] of [
    [{ status: 'failed' }, /没做成/],
    [{ status: 'stopped', pausedByMeeting: 'mt-1' }, /停掉/],
    [{ status: 'failed', failingOver: true }, /还没做完/],
    [{ status: 'queued' }, /还在排队/],
  ]) {
    // 已经排好两边才变了状态，锁里仍要按最新的单子拒绝。
    f.C.saveJob({ ...job, ...patch });
    assert.deepEqual(await lists(), [[], false, false]);
    const d = (await f.request(encodeURI(`/api/matches/draft?from=${first}&b=写审改`))).body;
    assert.equal(d.ok, false);
    assert.match(d.why, why);
    assert.match(f.fails(['match', '--from', runId, '写审改']), why);
    await assert.rejects(M.openMatch({ from, sides, same, repo: run.repo, task: from.task, checks: [] }), why);
  }
  assert.deepEqual([f.R.getRun(runId), f.R.readMatches()], [run, []]);
});

test('命令行先收 b 边，剩下的 a 边能单独收或不要，成绩单仍认先收的 b 边', async (t) => {
  const f = await page(t);
  f.C.addTask('甲', { title: '另一件', who: 'backend' });
  for (const [task, action] of [['t1', 'adopt'], ['t2', 'discard']]) {
    const { id, code, error } = await f.start({ task });
    assert.equal(code, 200, error);
    const [a, b] = (await f.finished(id)).sides;
    const url = `/api/runs/${a.runId}/${action}`;
    const denied = await f.post(url, {});
    assert.deepEqual([denied.code, denied.error], [409, '这一局在比试里，去成绩单上收。']);
    f.check(b.jobId, '看过了');
    f.zk(['adopt', b.jobId, '先收 b 边']);
    const result = async () => (await f.matches()).matches.find((m) => m.id === id).adopted;
    assert.equal(await result(), 'b');
    assert.deepEqual(f.copies(id), [true, false]);
    if (action === 'adopt') {
      // 两边本来都写 b.txt，留下那一份改个文件名，让两份能一起合进项目。
      const dir = f.C.getJob(a.jobId).worktree;
      fs.renameSync(path.join(dir, 'b.txt'), path.join(dir, 'extra.txt'));
    }
    const done = await f.post(url, action === 'adopt' ? { seen: await f.seen(id, 'a') } : {});
    assert.equal(done.code, 200, done.error);
    assert.deepEqual([f.copies(id), f.C.getJob(a.jobId).outcome, await result()], [[false, false], action === 'adopt' ? 'adopted' : 'discarded', 'b']);
  }
});

test('普通单列表跟着总开关走，副本的起点只在看草稿和开场时查', async (t) => {
  const f = await page(t);
  const id = f.zk(['codex', 'write', f.project, '做个小功能']).match(/工单号：(\S+)/)[1];
  f.zk(['wait', id]);
  const job = f.C.getJob(id);
  f.git(job.worktree, 'commit', '--allow-empty', '-qm', '别的改动');
  const list = async () => (await f.request('/api/state')).body.jobs[0];
  assert.deepEqual((await list()).vs, { from: id });
  const draft = async (from) => f.request(encodeURI(`/api/matches/draft?from=${from}&b=写审改`));
  const { body } = await draft(id);
  assert.deepEqual([body.ok, body.from], [false, id]);
  assert.match(body.why, /起点对不上/);
  assert.equal((await draft(f.C.newId('cx'))).code, 404);
  const refused = await f.post('/api/matches', { from: id, b: '写审改' });
  assert.deepEqual([refused.code, refused.error], [409, body.why]);
  f.zk(['run', 'off']);
  assert.equal('vs' in await list(), false);
  assert.deepEqual([f.R.readMatches(), f.R.readRuns(), f.C.getJob(id)], [[], [], job]);
});

test('先单挑再补一份：哪一局能比、草稿、开场、收下都从页面走；连点两下只开一场；停掉以后单挑那份回到它自己那一局去收', async (t) => {
  const f = await page(t, `if (fs.existsSync(require('node:path').join(__dirname, 'slow'))) { ${HOLD} }`);
  f.allow('测试', '0');
  f.auto();
  const at = path.join(f.project, 'src', 'a.txt');
  const solo = async (task) => {
    const r = await f.post('/api/runs', { project: '甲', task, formation: '单挑', brief: `改 ${at}，做个小功能`, checks: ['测试'] });
    assert.equal(r.code, 200, r.error);
    assert.ok(await until(() => f.R.getRun(r.id)?.settled, 30000), '单挑没走完');
    return f.R.getRun(r.id);
  };
  const draft = async (from, b) => {
    const { code, body } = await f.request(`/api/matches/draft?${new URLSearchParams({ from, b })}`);
    f.noPath(body);
    for (const text of [body.why, body.error]) if (text) f.clean(text);
    return { code, ...body };
  };
  // 两个列表上，每一局能不能比：[/api/runs 说的, /api/formations 说的]
  const canMatch = async (id) => Promise.all(['/api/runs?project=甲&task=t1', '/api/formations']
    .map(async (url) => (await f.request(encodeURI(url))).body.runs.find((r) => r.id === id).canMatch));
  const start = (from, more) => f.post('/api/matches', { from, b: '写审改', ...more });

  const run = await solo('t1');
  assert.deepEqual([run.status, await canMatch(run.id)], ['done', [true, true]]);
  const jobVs = async (r) => (await f.request('/api/state')).body.jobs.find((j) => j.id === r.steps[0].jobId).vs;
  assert.deepEqual(await jobVs(run), { from: run.id });
  const d = await draft(run.id, '写审改');
  assert.deepEqual([d.ok, d.why, d.from, d.brief, d.checks, d.same], [true, '', run.id, `改 ${path.join('src', 'a.txt')}，做个小功能`,
    { auto: true, names: ['测试'], self: false, shield: shieldKind(), open: [] }, { role: '后端大师', engine: 'codex', model: f.C.getJob(run.steps[0].jobId).model }]);
  assert.deepEqual(d.sides.map((s) => [s.key, s.formation, s.seats.map((x) => x.cast.engine), s.runs, s.avgFresh, s.blocked, s.done, s.fresh]),
    [['a', '单挑', ['codex'], 1, 70, '', true, 70], ['b', '写审改', ['codex', 'claude'], 0, null, '', undefined, undefined]]);
  assert.deepEqual([d.estimate, d.judge, d.maxTokens], [null, null, 3000000], '没跑过的估不出来，单挑花过的不算在内');
  const swarm = await draft(run.id, '蜂群');
  assert.deepEqual([swarm.ok, swarm.sides[1].blocked === swarm.why], [false, true]);
  assert.match(swarm.why, /只有 Claude Code 写得了/);
  assert.equal((await draft('run-0101-000000-abcd', '写审改')).code, 404);
  for (const [more, code, why] of [[{ b: '单挑' }, 400, /不能和自己比/], [{ b: '没有的' }, 400, /怎么做只能选/], [{ maxTokens: -1 }, 400, /正整数/], [{ b: '蜂群' }, 409, /只有 Claude Code 写得了/]]) {
    const r = await start(run.id, more);
    assert.equal(r.code, code, r.error);
    assert.match(r.error, why);
  }

  const [opened, refused] = (await Promise.all([start(run.id, { maxTokens: 500000 }), start(run.id)])).sort((a, b) => a.code - b.code);
  assert.deepEqual([opened.code, opened.notes, refused.code, f.R.readMatches().length], [200, [], 409, 1], opened.error);
  assert.deepEqual(await canMatch(run.id), [false, false]);
  const m = await f.finished(opened.id);
  assert.deepEqual([m.status, m.reused, m.sides.map((s) => [s.formation, s.runId === run.id, s.state, s.fresh, s.checks]), m.sides[0].ms],
    ['done', 'a', [['单挑', true, 'done', 70, { passed: 1, total: 1 }], ['写审改', false, 'done', 80, { passed: 1, total: 1 }]], Date.parse(run.ended) - Date.parse(run.started)], m.reason);
  const again = await start(run.id);
  assert.deepEqual([again.code, again.error], [409, '这一局已经比过一场了，去成绩单上收。']);
  const done = await f.act(opened.id, 'adopt', { side: 'b', seen: await f.seen(opened.id, 'b') });
  assert.equal(done.code, 200, done.error);
  assert.match(done.message, /另一份清掉了/);
  assert.deepEqual([f.copies(opened.id), f.task().status, await canMatch(run.id)], [[false, false], 'done', [false, false]]);
  assert.match((await draft(run.id, '写审改')).why, /已经不要了/);

  // 都跑过了：只算还要再花的，就是补的那份加裁判
  f.C.addTask('甲', { title: '另一件', who: 'backend' });
  const second = await solo('t2');
  const next = await draft(second.id, '写审改');
  assert.deepEqual([next.ok, next.estimate, next.judge], [true, 90, 10], next.why);

  // 停掉：成绩单上不再管单挑那份，它自己那一局照旧能收
  fs.writeFileSync(path.join(f.home, 'slow'), '');
  const wrote = f.calls().length;
  const { id, error } = await start(second.id);
  assert.ok(await until(() => f.calls().length > wrote), '补的那份没开始写：' + error);
  const busy = await f.post(`/api/runs/${second.id}/adopt`, { seen: 'x' });
  assert.deepEqual([busy.code, busy.error], [409, '这一局在比试里，去成绩单上收。']);
  assert.equal((await f.act(id, 'stop')).code, 200);
  const stopped = await f.finished(id);
  assert.deepEqual([stopped.status, stopped.reused, stopped.outcome, f.C.loadTasks('甲').tasks.find((x) => x.id === 't2').status], ['stopped', 'a', null, 'review']);
  assert.deepEqual(await jobVs(second), { from: second.id });
  const wrong = await f.act(id, 'adopt', { side: 'a' });
  assert.deepEqual([wrong.code, wrong.error], [409, '这一场没比成。单挑那份没动，去它自己那一局收下或者不要。']);
  const cleared = await f.act(id, 'discard');
  assert.equal(cleared.code, 200, cleared.error);
  assert.match(cleared.message, /^补的那份清掉了.*单挑那份没动/);
  assert.deepEqual([f.copies(id), (await f.matches()).matches[0].outcome], [[true, false], 'discarded']);
  release(f);
  const kept = await f.post(`/api/runs/${second.id}/adopt`, { seen: await f.seen(id, 'a') });
  assert.equal(kept.code, 200, kept.error);
  assert.equal(f.copies(id)[0], false);
});
