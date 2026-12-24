// 网页上比一场（lib/match-page.mjs，接口在 /api/matches 下面）：真后台、真的 zk 命令，干活的是假 Codex 和假 Claude。
// 怎么判输赢、停、断了接着走在 match.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { shieldKind } from '../lib/shield.mjs';
import { api, until } from './fixture.mjs';
import { JUDGE, judgeText, setup } from './formation-fixture.mjs';

const ENV = Object.fromEntries(['HOME', 'USERPROFILE', 'CODEX_HOME', 'ZK_SESSION', 'CLAUDE_CODE_SESSION_ID'].map((k) => [k, process.env[k]]));

async function page(t) {
  // 每次写的都不一样：收下一场以后再比一场，照样改得出东西
  const f = await setup(t, { look: JUDGE(), codex: "fs.writeFileSync('b.txt', '写好了' + process.pid); done();" });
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
  return { ...f, post, matches: () => get(''),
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
