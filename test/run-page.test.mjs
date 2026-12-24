// 网页上开一局、停一局、收下、不要（lib/run-page.mjs，接口在 /api/runs 下面）：真后台、真的 zk 命令，干活的是假 Codex 和假 Claude
import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { execFile, pathKey, realPath, writeChildStdin } from '../lib/platform.mjs';
import { shieldKind } from '../lib/shield.mjs';
import { api, until } from './fixture.mjs';
import { HOLD, WRITE, release, setup } from './formation-fixture.mjs';

const ENV = Object.fromEntries(['HOME', 'USERPROFILE', 'CODEX_HOME', 'ZK_SESSION', 'CLAUDE_CODE_SESSION_ID'].map((k) => [k, process.env[k]]));

// 后台就在这个进程里，它起的命令跟着用这个进程的环境：主目录指到临时目录，不碰用户真的设置
async function page(t, opts) {
  const f = await setup(t, opts);
  Object.assign(process.env, { HOME: f.root, USERPROFILE: f.root, CODEX_HOME: path.join(f.root, '.codex') });
  t.after(() => {
    for (const [k, v] of Object.entries(ENV)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  });
  const request = await api(f);
  const noPath = (text) => assert.equal(text.includes(path.basename(f.root)), false, '露出了本机路径：' + text);
  // 给用户看的每一句：是中文，不带命令、本机路径、英文状态名和内部叫法
  const clean = (text) => {
    noPath(text);
    assert.match(text, /\p{Script=Han}/u);
    assert.doesNotMatch(text, /\bzk\b|codex-worker|agy-ask|\bgit\b|--[a-z]|undefined|null|工单|工作树|主目录|主控/i);
    assert.doesNotMatch(text, /\b(?:running|done|blocked|stopped|failed|todo|doing|review|adopted|discarded)\b/);
  };
  const post = async (url, data) => {
    const { code, body } = await request('/api/runs' + url, 'POST', data);
    for (const text of [body.error, body.message, ...(body.notes || [])]) if (text !== undefined) clean(text);
    return { code, ...body };
  };
  // 「看改动」：写的人最后那张单改了什么，tree 是看到的是哪份
  const look = async (id) => {
    const step = f.R.getRun(id).steps.filter((s) => s.seat === 'writer' && s.jobId).at(-1);
    const { code, body } = await request(`/api/jobs/${step.last || step.jobId}/diff`);
    if (body.error) clean(body.error);
    return { code, ...body };
  };
  return { ...f, request, post, look,
    start: (more) => post('', { project: '甲', task: 't1', formation: '单挑', brief: '做个小功能', ...more }),
    // 和在页面上点一样：看过改动，再收下看到的那份
    adopt: async (id) => post(`/${id}/adopt`, { seen: (await look(id)).tree }),
    async draft(project = '甲', task = 't1', formation = '单挑') {
      const { code, body } = await request(`/api/runs/draft?project=${encodeURIComponent(project)}&task=${task}&formation=${encodeURIComponent(formation)}`);
      assert.equal(code, 200);
      noPath(JSON.stringify(body));
      if (body.why) clean(body.why);
      return body;
    },
    async settled(id) {
      assert.ok(await until(() => f.R.getRun(id)?.settled, 30000), '这一局没走完');
      return f.R.getRun(id);
    },
    outcomes: async () => (await request('/api/runs?project=甲&task=t1')).body.runs.map((r) => r.outcome),
    text: (name) => fs.readFileSync(path.join(f.project, name), 'utf8'),
  };
}

// 占住往这个项目合改动的锁，返回放开它的函数
function holdRepo(f) {
  const key = crypto.createHash('sha1').update(pathKey(realPath(f.project))).digest('hex').slice(0, 12);
  const lock = path.join(f.C.STATE, 'locks', key + '.lock');
  fs.mkdirSync(lock, { recursive: true });
  fs.writeFileSync(path.join(lock, 'owner-test'), JSON.stringify({ pid: process.pid, t: Date.now() }));
  return () => fs.rmSync(lock, { recursive: true });
}

// 在命令行里打一条 zk，不等它走完：said() 是到现在为止说的话，done 是退出码
function typing(f, args, input = '') {
  let said = '';
  let child;
  const done = new Promise((resolve) => {
    child = execFile(process.execPath, [path.join(f.home, 'lib/zk.mjs'), ...args], { cwd: f.project, env: f.env, encoding: 'utf8' }, (e) => resolve(e ? e.code : 0));
  });
  for (const out of [child.stdout, child.stderr]) out.on('data', (d) => { said += d; });
  writeChildStdin(child, input);
  return { said: () => said, done };
}

test('草稿：做法、派活单、谁来写、验收命令都配好，不露本机路径；不能开的说清为什么、怎么办', async (t) => {
  const f = await page(t);
  const { C, R, draft } = f;
  const at = (...names) => path.join(f.root, ...names);
  const set = (patch) => C.updateTask('甲', 't1', patch, 'user');
  const { seats, ...first } = await draft();
  assert.deepEqual(seats.map((s) => [s.key, s.does, s.cast.role, s.cast.name, s.cast.engine, s.cast.queued, s.note]), [['writer', 'write', 'backend', '后端大师', 'codex', false, '']]);
  assert.deepEqual(first, {
    ok: true, why: '没写清要做成什么，写两句再开更稳。', formation: '单挑', brief: '做个小功能',
    writer: { id: 'backend', name: '后端大师', engine: 'codex' }, reviewer: { id: 'reviewer', name: '审查官', engine: 'claude' },
    checks: { auto: false, names: [], self: false, shield: shieldKind(), open: [] }, maxTokens: 3000000, running: null,
  });

  f.allow('测试', '0');
  f.auto();
  set({ who: 'partner', formation: '写审改', note: '先别动首页',
    desc: `改 ${at('甲', 'src', 'a.txt')}，\n在 ${at('甲')} 里跑，参考 ${at('甲乙', 'x.txt')} 和 ${at('_zk', 'lib')}` });
  const full = await draft();
  assert.deepEqual([full.ok, full.why, full.formation, full.writer, full.checks],
    [true, '', '写审改', { id: 'partner', name: '后端搭档', engine: 'gemini' }, { auto: true, names: ['测试'], self: false, shield: shieldKind(), open: [] }]);
  assert.equal(full.brief,
    `做个小功能\n\n改 ${path.join('src', 'a.txt')}，\n在 项目目录 里跑，参考 ~/${path.join('甲乙', 'x.txt')} 和 ~/${path.join('_zk', 'lib')}\n\n备注：先别动首页`);

  // 负责人不写代码的也能开，换成后端大师；老任务上写的是工具名的，算它的职位
  for (const [who, why] of [['editor', '主编不写代码，这一局由后端大师来写。'], ['user', '这件任务分给了你自己，这一局由后端大师来写。'], ['codex', '']]) {
    set({ who });
    const d = await draft();
    assert.deepEqual([d.ok, d.why, d.writer.id], [true, why, 'backend'], who);
  }

  const no = async (why, { project, task, running = null } = {}) => {
    const d = await draft(project, task);
    assert.deepEqual([d.ok, d.running], [false, running]);
    assert.match(d.why, why);
  };
  await no(/没有这个项目/, { project: '没有的' });
  await no(/没有这件任务/, { task: 't9' });
  fs.mkdirSync(at('乙'));
  C.addTask('乙', { title: '别的事', who: 'backend' });
  await no(/还没有版本记录.*跟项目经理说一声/, { project: '乙' });
  f.git(at('乙'), 'init', '-q'); // 建了仓库、一次都没提交过，也开不了
  await no(/还没有版本记录/, { project: '乙' });
  const run = f.planned();
  await no(/正在跑一局.*先停掉/, { running: run.id });
  R.removeRun(run.id);
  C.addTask('甲', { title: '前一件', who: 'backend' });
  set({ after: ['t2'] });
  C.setTasksFrozen('甲', ['t2'], true);
  await no(/要等 t2 解冻/);
  C.setTasksFrozen('甲', ['t2'], false);
  C.setTasksFrozen('甲', ['t1'], true);
  await no(/被你冻结了，先解冻/);
  C.setTasksFrozen('甲', ['t1'], false);
  set({ status: 'done' });
  await no(/已经完成了.*待开始/);
  f.config({ formations: { enabled: false } });
  await no(/还没打开.*设置/);
  const off = await f.start();
  assert.equal(off.code, 409);
  assert.match(off.error, /还没打开/);
});

test('开局：真的走完，不算在哪个对话名下；连点两下只开一局；等开局的时候后台照常回别的请求', async (t) => {
  const f = await page(t, { codex: `${HOLD} ${WRITE}` });
  const { C, R } = f;
  // 后台自己要是带着对话号，也不能算到那个对话名下
  Object.assign(process.env, { ZK_SESSION: 'pm-9', CLAUDE_CODE_SESSION_ID: 'pm-9' });
  const free = holdRepo(f); // 开局要等这把锁，停在半路
  let back = 0;
  const clicks = [1, 2].map(() => f.start({ formation: '写审改' }).finally(() => { back++; }));
  assert.ok(await until(() => R.readRuns().length), '没去开局');
  const state = await f.request('/api/state');
  assert.deepEqual([state.code, back], [200, 0], '开局还没回来，别的请求要能马上回');
  free();
  const [opened, refused] = (await Promise.all(clicks)).sort((a, b) => a.code - b.code);
  assert.equal(opened.code, 200, opened.error);
  assert.deepEqual([opened.notes, refused.code, refused.running, R.readRuns().length], [[], 409, opened.id, 1]);

  const run = R.getRun(opened.id);
  assert.deepEqual([run.formation, run.project, run.taskId, run.task, run.session, run.seats.writer.role], ['写审改', '甲', 't1', '做个小功能', null, 'backend']);
  assert.equal(C.getJob(opened.job).run, opened.id);
  const again = await f.start();
  assert.deepEqual([again.code, again.running], [409, opened.id], '在跑的时候再点');
  release(f);
  assert.equal((await f.settled(opened.id)).status, 'done');
  assert.deepEqual([f.calls(), f.task().status, f.task().session, R.readRuns().length], [['write', 'review'], 'review', undefined, 1]);
  assert.deepEqual(C.readJobs().map((j) => 'session' in j), [false, false]);
});

test('一件任务一次只跑一局：页面上开了，命令行再开、再派人写都拦下，什么都不留；只读的照常派', async (t) => {
  const f = await page(t, { codex: `${HOLD} ${WRITE}` });
  const { R, C } = f;
  const now = () => [R.readRuns().length, C.readJobs().length, f.git(f.project, 'worktree', 'list').split('\n').length, f.task().jobs];

  // 两边同时开：不管谁先到，只留下一局，另一边说得出是哪一局在跑
  const cli = typing(f, ['run', '单挑', f.project, '-', '--task', 't1'], '做个小功能');
  const web = await f.start();
  const code = await cli.done;
  assert.deepEqual([web.code === 200, code === 0].filter(Boolean).length, 1, `${web.error}\n${cli.said()}`);
  const [run, ...more] = R.readRuns();
  assert.deepEqual([more, run.status], [[], 'running']);
  if (web.code === 200) assert.match(cli.said(), new RegExp(`t1 正在跑一局（${run.id}）`));
  else assert.deepEqual([web.code, web.running, web.canTake], [409, run.id, undefined]);

  const had = now();
  for (const args of [['run', '单挑', f.project, '-', '--task', 't1'], ['run', '单挑', f.project, '-', '--task', 't1', '--take'], ['role', '后端大师', f.project, '-', '--task', 't1']]) {
    assert.match(f.fails(args, '再做一遍'), new RegExp(`^t1 正在跑一局（${run.id}）。等它走完，或者先停掉`), args.join(' '));
    assert.deepEqual(now(), had, args.join(' '));
  }
  f.zk(['role', '调研员', f.project, '-', '--task', 't1'], '看看现在的代码');
  assert.equal(C.readJobs().length, had[1] + 1);
  release(f);
  assert.equal((await f.settled(run.id)).status, 'done');
  // 走完了就不拦了
  f.zk(['role', '后端大师', f.project, '-', '--task', 't1'], '再改一处');
  assert.ok(await until(() => C.readJobs().every((j) => j.status !== 'running')), '外派任务没走完');
});

test('有人正在写的任务不再开局：页面先说清楚，命令行也拦下，什么都不留；停掉就能开，走到一半的局不受影响', async (t) => {
  const f = await page(t, { codex: `${HOLD} ${WRITE}` });
  const { R, C } = f;
  f.zk(['role', '后端大师', f.project, '-', '--task', 't1'], '先做着');
  const [job] = C.readJobs();
  const now = () => [R.readRuns().length, C.readJobs().length, f.git(f.project, 'worktree', 'list').split('\n').length, f.task().jobs];
  const had = now();

  const why = '已经有人在写这件任务了。等它写完，或者在外派记录里先停掉，再来开局。';
  const d = await f.draft();
  assert.deepEqual([d.ok, d.why, d.running], [false, why, null]);
  for (const more of [{}, { take: true }]) {
    const r = await f.start(more);
    assert.deepEqual([r.code, r.error, r.running, r.canTake], [409, why, undefined, undefined]);
  }
  for (const more of [[], ['--take']]) {
    assert.match(f.fails(['run', '单挑', f.project, '-', '--task', 't1', ...more], '再做一遍'),
      new RegExp(`^t1 已经有人在写（${job.id}）。等它写完，或者先停掉：zk stop ${job.id}`));
  }
  assert.deepEqual(now(), had);

  f.zk(['stop', job.id]);
  assert.ok(await until(() => C.getJob(job.id).status === 'stopped' && !C.writingJob(f.task())), '没停下来');
  const { code, id, error } = await f.start({ formation: '写审改' });
  assert.equal(code, 200, error);
  // 走到一半时任务上多出一张在写的单，后面的审查照派
  const extra = 'cx-1222-000000-0000';
  C.saveJob({ id: extra, kind: 'codex', mode: 'write', status: 'running', pid: process.pid, project: '甲', taskId: 't1' });
  C.updateTask('甲', 't1', { job: extra });
  release(f);
  const reviewed = () => {
    const step = R.getRun(id).steps[1];
    return step?.jobId && C.getJob(step.jobId)?.status === 'done';
  };
  assert.ok(await until(reviewed, 30000), '审查没派出去：' + R.getRun(id).why);
  C.saveJob({ ...C.getJob(extra), status: 'done' });
  assert.equal((await f.settled(id)).status, 'done');
});

test('开局：别的对话正在做的先问一声，带上 take 才接手；花费上限、验收命令照样带过去，该注意的都说出来', async (t) => {
  const f = await page(t);
  const { C, R } = f;
  f.allow('测试', '0');
  C.updateTask('甲', 't1', { who: 'editor', formation: '写审改' }, 'user');
  C.writeSessionState({ session: 'pm-other', project: '甲', event: 'prompt', t: Date.now() });
  C.updateTask('甲', 't1', { status: 'doing' }, 'claude', { session: 'pm-other' });
  const busy = await f.start();
  assert.deepEqual([busy.code, busy.canTake], [409, true]);
  assert.match(busy.error, /^t1 正在由另一个项目经理对话做（对话 pm-other，最近动静 \d\d:\d\d）。/);
  assert.deepEqual([R.readRuns(), C.readJobs()], [[], []]);

  fs.writeFileSync(path.join(f.project, 'a.txt'), '还没提交');
  const taken = await f.start({ take: true, checks: ['测试'], maxTokens: 500000 });
  assert.equal(taken.code, 200, taken.error);
  assert.deepEqual(taken.notes, [
    '主编不写代码，这一局由后端大师来写。',
    '任务上选的是「写审改」，这次用的是「单挑」。',
    '项目里有改了还没提交的东西，这一局看不到它们。',
    '这个项目没打开自动验收，走完不会自己跑命令。',
  ]);
  const run = await f.settled(taken.id);
  assert.deepEqual([run.status, run.checks, run.maxTokens, C.getJob(taken.job).role.id], ['done', ['测试'], 500000, 'backend']);
});

test('开不成时把命令的原话换成一句能看懂的，认不出来的给一句兜底', async (t) => {
  const f = await page(t);
  for (const [said, want] of [
    ['「写审改」要有审查的职位。先用 zk role list 看有哪些，再带上 --reviewer <职位>。\n用法：\n  zk run <单挑|写审改>', '「写审改」要有审查的职位。'],
    ['另一个对话正在往这个目录合并，等了 30 秒还没完，稍后再派。', '有别的对话正在往这个项目里合改动，等了一会儿还没轮到，过一会儿再试。'],
    [`建工作树失败：fatal: '${f.project}' is locked`, '没能给这一局建好副本，没有开局。过一会儿再试，还是不行就跟项目经理说一声。'],
    [`Error: 目录不存在：${f.project}\n    at run (file://${f.home}/lib/zk.mjs:1:2)`, '目录不存在。'],
    ['任务图正忙，稍后再试', '任务图正忙，稍后再试。'],
    ['t1 已经有人在写（cx-1222-000000-0000）。等它写完，或者先停掉：zk stop cx-1222-000000-0000', '已经有人在写这件任务了。等它写完，或者在外派记录里先停掉，再来开局。'],
    [`TypeError: x is not a function\n    at run (file://${f.home}/lib/zk.mjs:1:2)`, '没能开局。过一会儿再试，还是不行就跟项目经理说一声。'],
  ]) {
    fs.writeFileSync(path.join(f.home, 'lib/zk.mjs'), `console.error(${JSON.stringify(said)});\nprocess.exitCode = 1;\n`);
    const r = await f.start();
    assert.deepEqual([r.code, r.error, r.canTake], [409, want, undefined]);
  }
});

test('循环：没登记验收命令、没打开自动验收就开不了，草稿里先说清该怎么办，别的阵型照样能开；弄好了走得完', async (t) => {
  const f = await page(t);
  const want = '「循环」每一轮写完都要自动跑验收命令，这个项目还没弄好。跟项目经理说一声「给这个项目登记验收命令，打开自动验收」，弄好再来。';
  const loop = () => f.draft('甲', 't1', '循环');
  const refused = async () => {
    const [d, solo] = [await loop(), await f.draft()];
    assert.deepEqual([d.ok, d.why, solo.ok], [false, want, true]);
    const r = await f.start({ formation: '循环' });
    assert.deepEqual([r.code, r.error, f.R.readRuns()], [409, want, []]);
  };
  await refused();
  f.allow('测试', '0');
  await refused();
  f.auto('on');
  assert.equal((await loop()).ok, true);
  const { id, error } = await f.start({ formation: '循环' });
  assert.ok(id, error);
  const run = await f.settled(id);
  assert.deepEqual([run.status, run.checks, run.steps.map((s) => s.state)], ['done', ['测试'], ['done', 'skipped', 'skipped', 'skipped']]);
});

test('蜂群：草稿和开局都由 Claude Code 来写，说一声；它额度用完、停用着就开不了，说清怎么办，不换别家', async (t) => {
  const f = await page(t);
  const { C, R } = f;
  const relay = await f.mod('relay');
  const say = '蜂群现在由 Claude Code 带分身。';
  const draft = (formation) => f.draft('甲', 't1', formation);
  const seen = async (formation) => {
    const d = await draft(formation);
    return [d.ok, d.why, d.formation, d.writer.id, d.writer.engine];
  };
  C.updateTask('甲', 't1', { desc: '登录页和注册页' }, 'user');
  assert.deepEqual(await seen('蜂群'), [true, say, '单挑', 'backend', 'claude'], '任务上没选，在页面上换成蜂群');
  C.updateTask('甲', 't1', { formation: '蜂群' }, 'user');
  assert.deepEqual(await seen('蜂群'), [true, say, '蜂群', 'backend', 'claude']);
  assert.deepEqual(await seen('单挑'), [true, '', '蜂群', 'backend', 'codex'], '换成别的做法，还是原来那家');
  assert.deepEqual(await seen('乱来'), [true, '', '蜂群', 'backend', 'codex'], '认不出的不看这一条');

  const refused = async (why) => {
    const d = await draft('蜂群');
    assert.deepEqual([d.ok, d.running], [false, null]);
    assert.match(d.why, why);
    const r = await f.start({ formation: '蜂群' });
    assert.equal(r.code, 409);
    assert.match(r.error, why);
    assert.equal((await draft('单挑')).ok, true, '别的做法照常能开');
  };
  relay.setCooldown('claude', { until: Date.now() + 3600000, reason: '额度用完' });
  await refused(/^「蜂群」要由 Claude Code 带分身，它额度用完，约 \d+ 分钟后恢复。恢复了再开。$/);
  relay.clearCooldown('claude');
  C.writeJSON(C.ENGINES_OFF_FILE, { claude: { at: Date.now() } });
  await refused(/^「蜂群」要由 Claude Code 带分身，它现在停用着。去「团队」页启用以后再开。$/);
  fs.rmSync(C.ENGINES_OFF_FILE);
  assert.deepEqual([R.readRuns(), C.readJobs(), f.calls()], [[], [], []]);

  const { id, job, notes, error } = await f.start({ formation: '蜂群' });
  assert.ok(id, error);
  assert.deepEqual(notes, [say]);
  const run = await f.settled(id);
  assert.deepEqual([run.status, run.seats.writer, C.getJob(job).kind, f.calls()], ['done', { role: 'backend', engine: 'claude' }, 'claude', ['claude-write']]);
});

test('审查的职位换过了照样用得上；一个都没有时，只有要审的开不了', async (t) => {
  const f = await page(t);
  const { C } = f;
  C.updateRoles((roles) => roles.map((r) => (r.id === 'reviewer' ? { ...r, id: 'picky', name: '挑错的' } : r)));
  assert.deepEqual((await f.draft()).reviewer, { id: 'picky', name: '挑错的', engine: 'claude' });
  const { id } = await f.start({ formation: '写审改' });
  await f.settled(id);
  assert.deepEqual([f.R.getRun(id).seats.reviewer.role, f.calls()], ['picky', ['write', 'review']]);

  C.addTask('甲', { title: '第二件', who: 'backend' });
  C.updateRoles((roles) => roles.filter((r) => r.mode !== 'review'));
  const want = '职位表里没有审查的职位，去「团队」页加一个再来。';
  const [d, single] = [await f.draft('甲', 't2', '写审改'), await f.draft('甲', 't2')];
  assert.deepEqual([d.ok, d.why, d.reviewer, single.ok], [false, want, null, true]);
  const none = await f.start({ task: 't2', formation: '写审改' });
  assert.deepEqual([none.code, none.error], [409, want]);
  const solo = await f.start({ task: 't2' });
  assert.equal(solo.code, 200, solo.error);
  await f.settled(solo.id);
});

test('参数不对都回 400、说清哪里不对，不留局和外派任务；没有的局号回 404', async (t) => {
  const f = await page(t);
  f.allow('测试', '0');
  for (const [more, want] of [
    [{ project: '没有的' }, /没有这个项目/], [{ project: '../甲' }, /没有这个项目/], [{ project: ['甲'] }, /没有这个项目/],
    [{ task: 't9' }, /没有这件任务/], [{ task: '--take' }, /没有这件任务/], [{ task: undefined }, /没有这件任务/],
    [{ formation: undefined }, /怎么做只能选「单挑」/], [{ formation: '乱来' }, /怎么做/], [{ formation: 'constructor' }, /怎么做/], [{ formation: ['单挑'] }, /怎么做/],
    [{ brief: undefined }, /派活单是空的/], [{ brief: ' \n\0 ' }, /派活单是空的/], [{ brief: { a: 1 } }, /派活单是空的/], [{ brief: '长'.repeat(20001) }, /派活单太长/],
    ...[0, -5, 1.5, '100', 1e21, true].map((maxTokens) => [{ maxTokens }, /正整数/]),
    ...['测试', ['没登记'], ['测试', '--take'], [['测试']], [`${process.execPath} -e 0`]].map((checks) => [{ checks }, /登记过/]),
    [{ formation: '循环', checks: [] }, /「循环」靠验收命令判对错，至少选一条/],
  ]) {
    const r = await f.start(more);
    assert.equal(r.code, 400, JSON.stringify(more).slice(0, 80));
    assert.match(r.error, want);
  }
  assert.equal((await f.post('')).code, 400);
  for (const id of ['run-0101-000000-0000', 't1', '%2e%2e%2fjobs']) {
    for (const action of ['stop', 'adopt', 'discard']) assert.equal((await f.post(`/${id}/${action}`, { seen: true })).code, 404, `${id} ${action}`);
  }
  assert.deepEqual([f.R.readRuns(), f.C.readJobs(), f.calls()], [[], [], []]);
});

test('停：在跑的停掉，任务回到待开始；走完的、停下的再停不算错。没走完的不能收', async (t) => {
  const f = await page(t, { codex: `${HOLD} ${WRITE}` });
  const first = await f.start();
  assert.equal(first.code, 200, first.error);
  assert.ok(await until(() => f.calls().length === 1), '没开始写');
  for (const action of ['adopt', 'discard']) {
    const r = await f.post(`/${first.id}/${action}`, { seen: true });
    assert.equal(r.code, 409, action);
    assert.match(r.error, /还在跑/);
  }
  const stopping = await f.post(`/${first.id}/stop`);
  assert.deepEqual([stopping.code, stopping.ok], [200, true]);
  assert.equal((await f.settled(first.id)).status, 'stopped');
  assert.equal(f.task().status, 'todo');
  assert.deepEqual(await f.post(`/${first.id}/stop`), { code: 200, ok: true, message: '已经停下了' });
  const half = await f.post(`/${first.id}/adopt`, { seen: true });
  assert.equal(half.code, 409);
  assert.match(half.error, /没走完（你停掉了这一局），不能收/);
  assert.equal((await f.post(`/${first.id}/discard`)).code, 200, '停下以后能不要');

  release(f);
  const next = await f.start();
  assert.equal(next.code, 200, next.error);
  await f.settled(next.id);
  assert.deepEqual(await f.post(`/${next.id}/stop`), { code: 200, ok: true, message: '已经走完了' });
  // 在命令行里处理的，页面上也看得出来。新的在前
  f.zk(['discard', next.job]);
  assert.deepEqual(await f.outcomes(), ['discarded', 'discarded']);

  // 卡在半路、一张单都没派出去的：原因里的路径不给看
  const stuck = f.planned({ status: 'blocked', settled: true, reason: `上次建到一半的副本里有东西，没有动它，请看一下再决定要不要删：${f.project}` });
  assert.match((await f.post(`/${stuck.id}/adopt`, { seen: true })).error, /没走完（上次建到一半的副本里有东西，没有动它，请看一下再决定要不要删），不能收/);
  const none = await f.post(`/${stuck.id}/discard`);
  assert.equal(none.code, 409);
  assert.match(none.error, /没有留下改动/);
});

test('一局的记录正在被写、一时读不出来：页面上停、命令行等结果和看验收单都等一下再读，不说没有这一局；真坏了不会一直等', async (t) => {
  const f = await page(t);
  const run = f.planned({ status: 'done', settled: true, receipt: { look: [], text: '验收单全文' } });
  const file = f.R.runFile(run.id);
  // 前两次读都被占着，和 Windows 上撞见别的进程正在改名覆盖一样
  const busy = path.join(f.root, 'busy.mjs');
  fs.writeFileSync(busy, `import fs from 'node:fs';
const read = fs.readFileSync;
let left = 2;
fs.readFileSync = (file, ...rest) => {
  if (left && String(file) === ${JSON.stringify(file)}) { left--; throw Object.assign(new Error('EBUSY'), { code: 'EBUSY' }); }
  return read(file, ...rest);
};
process.on('exit', () => { if (left) process.exitCode = 9; });
`);
  const env = { NODE_OPTIONS: '--import=' + pathToFileURL(busy) };
  assert.match(f.zk(['wait', run.id], '', env), /验收单全文/);
  assert.match(f.zk(['run', 'show', run.id], '', env), /验收单全文/);

  const whole = fs.readFileSync(file, 'utf8');
  fs.writeFileSync(file, whole.slice(0, 20)); // 只写了一半
  const stopping = f.post(`/${run.id}/stop`);
  await new Promise((resolve) => setTimeout(resolve, 150));
  fs.writeFileSync(file, whole);
  assert.deepEqual(await stopping, { code: 200, ok: true, message: '已经走完了' });
  fs.writeFileSync(file, '坏了');
  assert.equal((await f.post(`/${run.id}/stop`)).code, 404);
});

test('收下：没看过的先让看；看过的合进项目、记一笔人工核对、任务标成完成；再点说已经收下了', async (t) => {
  const f = await page(t);
  const { C, R } = f;
  const { id, job } = await f.start();
  const { worktree, receipt } = await f.settled(id);
  // 只说看过、不说看的是哪份，不算看过
  const before = await f.post(`/${id}/adopt`, { seen: true, message: '加上 b.txt' });
  assert.deepEqual([before.code, before.look], [409, receipt.look]);
  assert.ok(before.look.includes('没有自动验收'), before.look.join('、'));
  assert.equal((await f.post(`/${id}/adopt`, { seen: true, message: ['改'] })).code, 400);
  assert.deepEqual([C.getJob(job).checks, fs.existsSync(path.join(f.project, 'b.txt')), await f.outcomes()], [[], false, [null]]);

  // 说明里夹着参数、换行、本机路径：不能绕过验收，也不进提交说明。连点两下只收一次
  const say = { seen: (await f.look(id)).tree, message: `--unchecked=随便\n改 ${path.join(f.project, 'b.txt')}` };
  const both = await Promise.all([1, 2].map(() => f.post(`/${id}/adopt`, say)));
  assert.deepEqual(both.map((r) => r.code).sort(), [200, 409], both.map((r) => r.error || r.message).join('\n'));
  assert.deepEqual([f.text('b.txt'), f.task().status, fs.existsSync(worktree), await f.outcomes()], ['写好了', 'done', false, ['adopted']]);
  assert.equal(f.git(f.project, 'log', '-1', '--format=%s'), '合并 unchecked=随便 改 b.txt');
  assert.deepEqual(await f.look(id), { code: 200, diff: '（该改动已采纳并合并，可在项目版本记录中查看）' }, '处理过的不再读副本，也不给指纹');
  const { checks, unchecked } = C.getJob(job);
  assert.deepEqual([checks.map((c) => [c.kind, c.note]), unchecked], [[['seen', '用户在页面上看过改动后收下']], undefined]);
  for (const action of ['adopt', 'discard']) {
    const again = await f.post(`/${id}/${action}`, { seen: true });
    assert.deepEqual([again.code, again.outcome], [409, 'adopted'], action);
    assert.match(again.error, /已经收下了/);
  }

  // 做完的任务不能再开；换一件，写出来和项目里一样，就是没有改动：收下只标任务
  assert.equal((await f.start()).code, 409);
  C.addTask('甲', { title: '再来一遍', who: 'backend' });
  const same = await f.start({ task: 't2' });
  assert.equal(same.code, 200, same.error);
  await f.settled(same.id);
  const kept = await f.adopt(same.id);
  assert.equal(kept.code, 200, kept.error);
  assert.match(kept.message, /没有改动.*标成了完成/);
  assert.deepEqual([C.loadTasks('甲').tasks.find((x) => x.id === 't2').status, R.readRuns().length], ['done', 2]);
});

test('收下：写审改认改过以后的那张，说明不写就用任务标题；验收都过、没什么要看的直接收，收之前又变过的要再看一眼', async (t) => {
  const f = await page(t, { mustFix: 1 });
  const { id } = await f.start({ formation: '写审改' });
  await f.settled(id);
  const done = await f.adopt(id);
  assert.equal(done.code, 200, done.error);
  assert.deepEqual([f.text('b.txt'), f.text('fixed.txt'), f.git(f.project, 'log', '-1', '--format=%s')], ['写好了', '写好了', '合并 做个小功能']);

  const g = await page(t);
  const broken = path.join(g.root, '坏了');
  const code = `const fs = require('fs'); if (!fs.existsSync('b.txt') || fs.existsSync(${JSON.stringify(broken)})) process.exit(1)`;
  g.allow('测试', code);
  g.auto();
  g.C.addTask('甲', { title: '第二件', who: 'backend' });
  // 命令行里开的局，在页面上一样能收。写明了能改哪些文件、验收也过了，就没什么要看的
  const open = async (task) => {
    const run = await g.settled(g.open('单挑', ['--task', task, '--files', 'b.txt', '--check', '测试']));
    assert.deepEqual([run.status, run.receipt.look], ['done', []]);
    return run;
  };
  const changed = await open('t1');
  fs.writeFileSync(path.join(changed.worktree, 'b.txt'), '后来改的');
  const look = await g.post(`/${changed.id}/adopt`);
  assert.deepEqual([look.code, look.look], [409, ['改动后来又变过']]);
  const seen = await g.adopt(changed.id);
  assert.equal(seen.code, 200, seen.error);
  assert.equal(g.text('b.txt'), '后来改的');

  const passed = await open('t2');
  // 收之前在命令行里又验了一次，没过：说的是没过，不是改动又变过
  const { jobId } = passed.steps[0];
  const recheck = () => g.zkCheck([jobId, '--', process.execPath, '-e', code]).status;
  fs.writeFileSync(broken, '');
  assert.equal(recheck(), 1);
  const worse = await g.post(`/${passed.id}/adopt`);
  assert.deepEqual([worse.code, worse.look, worse.error], [409, ['最后一次验收没过'], '最后一次验收没过，先看一眼改动再收。']);
  fs.rmSync(broken);
  assert.equal(recheck(), 0);
  const direct = await g.post(`/${passed.id}/adopt`);
  assert.equal(direct.code, 200, direct.error);
  assert.equal(g.text('b.txt'), '写好了');
  assert.deepEqual(g.C.getJob(jobId).checks.map((c) => c.kind), ['run', 'run', 'run'], '自动验收过了就不用再记人工核对');
});

test('收下和不要抢着来：后轮到的看见已经处理过就停手，不会把收下的记成不要', async (t) => {
  const f = await page(t);
  const { C } = f;
  const { id, job } = await f.start();
  const { worktree } = await f.settled(id);
  const free = holdRepo(f);
  const discard = typing(f, ['discard', job]);
  assert.ok(await until(() => discard.said().includes('排队等它')), discard.said());
  C.updateJob(job, { outcome: 'adopted' }); // 它排队的时候，别处已经收下了
  free();
  assert.equal(await discard.done, 1);
  assert.match(discard.said(), /这个工单已采纳了/);
  assert.deepEqual([C.getJob(job).outcome, fs.existsSync(worktree)], ['adopted', true]);

  // 真的同时来：只有一边成，记下来的和项目里的对得上
  C.updateJob(job, { outcome: undefined });
  const { tree } = await f.look(id);
  const cli = typing(f, ['discard', job]);
  const web = await f.post(`/${id}/adopt`, { seen: tree });
  assert.deepEqual([web.code === 200, await cli.done === 0].filter(Boolean).length, 1, `${web.error}\n${cli.said()}`);
  assert.deepEqual([C.getJob(job).outcome, fs.existsSync(path.join(f.project, 'b.txt')), fs.existsSync(worktree)],
    web.code === 200 ? ['adopted', true, false] : ['discarded', false, false]);
});

test('收下上一局时新的一局还在跑：改动照合，任务先不标完成；任务删掉重建过的不动它', async (t) => {
  const f = await page(t, { codex: `${HOLD} ${WRITE}` });
  const { C } = f;
  release(f);
  const old = await f.start();
  await f.settled(old.id);
  fs.rmSync(path.join(f.home, 'go'));
  const next = await f.start();
  assert.equal(next.code, 200, next.error);
  const kept = await f.adopt(old.id);
  assert.deepEqual([kept.code, kept.message, f.task().status, f.text('b.txt')], [200, '改动已经合进项目。这件任务还有新的一局在跑，先不标完成。', 'doing', '写好了']);
  release(f);
  await f.settled(next.id);

  C.updateTask('甲', 't1', { title: '号一样的另一件' }, 'user');
  const data = C.loadTasks('甲');
  Object.assign(data.tasks.find((x) => x.id === 't1'), { jobs: [], status: 'todo' });
  C.writeJSON(C.tasksFile('甲'), data);
  const other = await f.adopt(next.id);
  assert.deepEqual([other.code, f.task().status], [200, 'todo'], other.error);
  assert.equal(other.message.includes('任务'), false);
});

test('收下时撞上别的改动：说清是哪个文件、怎么办，项目不动；改动照样看得到，这一局还能再收或者不要', async (t) => {
  const f = await page(t);
  const { id } = await f.start();
  const { worktree } = await f.settled(id);
  const first = await f.look(id);
  assert.match(first.diff, /^\+写好了$/m);
  const adopt = async (want) => {
    const r = await f.adopt(id);
    assert.equal(r.code, 409);
    assert.match(r.error, want);
    assert.deepEqual([f.text('b.txt'), f.task().status, fs.existsSync(worktree), await f.outcomes()], ['别人写的', 'review', true, [null]]);
    // 没收成的那次已经把改动提交在副本的分支上了：再看还是那些，别人后来写的不算进来
    assert.deepEqual(await f.look(id), first);
  };
  fs.writeFileSync(path.join(f.project, 'b.txt'), '别人写的');
  await adopt(/项目里 b\.txt 有还没提交的改动/);
  f.git(f.project, 'add', 'b.txt');
  f.git(f.project, 'commit', '-qm', '别人也加了 b.txt');
  await adopt(/^b\.txt 和项目里后来的改动撞上了.*项目没动.*跟项目经理说一声/);
  assert.equal(f.git(f.project, 'status', '--porcelain'), '', '合到一半的要退干净');
  assert.equal((await f.post(`/${id}/discard`)).code, 200);
});

test('看过以后副本里又变了：不让收，不记人工核对，项目不动；重新看过就能收', async (t) => {
  const f = await page(t);
  const { id, job } = await f.start();
  const { worktree } = await f.settled(id);
  const { tree } = await f.look(id);
  fs.writeFileSync(path.join(worktree, 'c.txt'), '看过以后加的');
  const late = await f.post(`/${id}/adopt`, { seen: tree });
  assert.deepEqual([late.code, late.look, late.error], [409, ['改动后来又变过'], '改动后来又变过，先看一眼改动再收。']);
  assert.deepEqual([f.C.getJob(job).checks, fs.existsSync(path.join(f.project, 'b.txt')), f.task().status], [[], false, 'review']);

  assert.match((await f.look(id)).diff, /^\+看过以后加的$/m);
  const done = await f.adopt(id);
  assert.equal(done.code, 200, done.error);
  assert.deepEqual([f.text('b.txt'), f.text('c.txt')], ['写好了', '看过以后加的']);
});

test('「没验过不许合并」关着也一样：点了收下、还在排队时副本又变了，合进去的只能是看过的那份', async (t) => {
  const f = await page(t);
  const { id, job } = await f.start();
  const { worktree } = await f.settled(id);
  f.C.writeJSON(f.C.SETTINGS_FILE, { ...f.C.readJSON(f.C.SETTINGS_FILE, {}), adopt: { requireCheck: false } });
  const { tree } = await f.look(id);
  fs.writeFileSync(path.join(worktree, 'c.txt'), '看过以后加的');
  assert.match(f.fails(['adopt', job, '做个小功能', '--seen-tree', tree]), /^看过以后副本内容又变了/m);
  assert.deepEqual([fs.existsSync(path.join(f.project, 'b.txt')), !!f.C.getJob(job).outcome], [false, false]);
  fs.rmSync(path.join(worktree, 'c.txt'));
  f.zk(['adopt', job, '做个小功能', '--seen-tree', tree]);
  assert.deepEqual([f.text('b.txt'), f.C.getJob(job).outcome], ['写好了', 'adopted']);
});

test('撞上的改动在副本里解决了：看到的只有这一局自己的，别人合进项目的不算；收下的就是看到的', async (t) => {
  const f = await page(t);
  const { id } = await f.start();
  const { worktree } = await f.settled(id);
  for (const name of ['b.txt', 'c.txt']) fs.writeFileSync(path.join(f.project, name), '别人写的');
  f.git(f.project, 'add', '-A');
  f.git(f.project, 'commit', '-qm', '别人加了两个文件');
  const { tree } = await f.look(id);
  assert.equal((await f.post(`/${id}/adopt`, { seen: tree })).code, 409);

  // 项目经理在副本里合进项目的新版本，停在冲突上，改好了还没提交
  assert.throws(() => f.git(worktree, 'merge', 'main'));
  fs.writeFileSync(path.join(worktree, 'b.txt'), '两边都要');
  assert.deepEqual((await f.post(`/${id}/adopt`, { seen: tree })).look, ['改动后来又变过']);
  const { diff } = await f.look(id);
  assert.match(diff, /^-别人写的$[^]*^\+两边都要$/m);
  assert.equal(diff.includes('c.txt'), false, diff);
  const done = await f.adopt(id);
  assert.equal(done.code, 200, done.error);
  assert.deepEqual([f.text('b.txt'), f.text('c.txt')], ['两边都要', '别人写的']);
});

test('改动没读出来：当错误说，不能说成没有改动', async (t) => {
  const f = await page(t);
  const { id } = await f.start();
  const { worktree } = await f.settled(id);
  const link = path.join(worktree, '.git'); // Windows 上它是隐藏的，只能打开现成的来改，不能重新建
  const good = fs.readFileSync(link, 'utf8');
  fs.truncateSync(link);
  assert.deepEqual(await f.look(id), { code: 500, error: '没读到改动。过一会儿再试，还是不行就跟项目经理说一声。' });
  fs.writeFileSync(link, good, { flag: 'r+' });
  assert.match((await f.look(id)).diff, /^\+写好了$/m);
});

test('不要：副本清掉，项目和任务状态都不动；再点说已经不要了', async (t) => {
  const f = await page(t);
  const { id, job } = await f.start();
  const { worktree } = await f.settled(id);
  assert.ok(fs.existsSync(worktree));
  const left = /上一局的改动还没收下/;
  assert.match((await f.draft()).why, left, '上一局没处理就再开，要说一声');
  const r = await f.post(`/${id}/discard`);
  assert.equal(r.code, 200, r.error);
  assert.deepEqual([fs.existsSync(worktree), fs.existsSync(path.join(f.project, 'b.txt')), f.C.getJob(job).outcome, f.task().status, await f.outcomes()],
    [false, false, 'discarded', 'review', ['discarded']]);
  assert.doesNotMatch((await f.draft()).why, left);
  for (const action of ['adopt', 'discard']) {
    const again = await f.post(`/${id}/${action}`, { seen: true });
    assert.deepEqual([again.code, again.outcome], [409, 'discarded'], action);
    assert.match(again.error, /已经不要了/);
  }

});

test('不要：停在半路的那一局留在待处理里的提醒，跟着关掉', async (t) => {
  const f = await page(t, { codex: "fs.writeFileSync('b.txt', '写了一半'); say({ type: 'turn.failed', error: { message: '程序崩了' } }); process.exitCode = 1;" });
  const { id } = await f.start();
  assert.equal((await f.settled(id)).status, 'blocked');
  assert.deepEqual(f.inbox(), ['run:' + id]);
  const r = await f.post(`/${id}/discard`);
  assert.equal(r.code, 200, r.error);
  assert.deepEqual(f.inbox(), []);
});

test('没有口令、来源不对的一律 403；外派任务里也不给办', async (t) => {
  const f = await page(t);
  const run = f.planned();
  const posts = ['', ...['stop', 'answer', 'adopt', 'discard'].map((action) => `/${run.id}/${action}`)];
  const data = { project: '甲', task: 't1', formation: '单挑', brief: '做个小功能', seen: true };
  for (const opts of [{ withToken: false }, { origin: 'http://evil.example' }]) {
    assert.equal((await f.request('/api/runs/draft?project=甲&task=t1', 'GET', null, opts)).code, 403);
    for (const url of posts) assert.equal((await f.request('/api/runs' + url, 'POST', data, opts)).code, 403, url);
  }
  process.env.ZK_JOB = 'cx-1';
  try {
    for (const url of posts) assert.equal((await f.post(url, data)).code, 403, url);
  } finally {
    delete process.env.ZK_JOB;
  }
  assert.deepEqual([f.R.getRun(run.id).stopRequested, f.R.readRuns().length, f.C.readJobs()], [undefined, 1, []]);
});
