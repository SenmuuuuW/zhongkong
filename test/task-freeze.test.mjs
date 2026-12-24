import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { spawnSync } from 'node:child_process';
import { fixture, api } from './fixture.mjs';
import { platformName } from '../lib/platform.mjs';

const url = '/api/projects/甲/tasks';
const row = (key, after = []) => ({ key, title: '任务 ' + key, who: 'pm', after, desc: '验收 ' + key });

test('只冻结待做任务，依赖穿过已完成的中间节点，直接冻结优先且仅用户可开始', async (t) => {
  const f = await fixture(t);
  const { C } = f;
  const request = await api(f);
  const post = (suffix, body) => request(url + suffix, 'POST', body);
  const add = (title, status = 'todo', after = []) => C.addTask('甲', { title, status, after });
  add('原料');
  add('中间', 'done', ['t1']);
  add('另一个原料');
  add('装配', 'todo', ['t2', 't3']);
  for (const status of ['doing', 'review', 'blocked']) add(status, status);
  const ids = C.loadTasks('甲').tasks.map((v) => v.id);
  const result = await post('/freeze', { ids: ids.filter((id) => id !== 't4'), frozen: true, by: 'claude' });
  assert.deepEqual(result, { code: 200, body: { ids: ['t1', 't3'] } });
  assert.deepEqual((await post('/freeze', { ids: ['t1'], frozen: true })).body.ids, []);
  const graph = C.loadTasks('甲');
  const state = C.freezeState(graph.tasks);
  assert.deepEqual([...state.frozen], ['t1', 't3']);
  assert.deepEqual(state.waiting.get('t4'), ['t1', 't3']);
  assert.ok(graph.freezeTouchedAt >= graph.tasks[0].frozenAt);
  assert.ok(graph.tasks.every((item) => !('waitFor' in item) && !('frozen' in item)));
  const tasks = (await request(url)).body.tasks;
  assert.equal(tasks[0].frozen, true);
  assert.deepEqual(tasks[1].waitFor, ['t1']);
  assert.deepEqual(tasks[3].waitFor, ['t1', 't3']);
  assert.throws(() => C.updateTask('甲', 't1', { status: 'doing' }), /t1 被你冻结了，解冻前不能开始/);
  assert.throws(() => C.updateTask('甲', 't4', { status: 'doing' }, 'zk'), /t4 要等 t1、t3 解冻/);
  assert.throws(() => C.updateTask('甲', 't4', { after: [], status: 'doing' }), /等 t1/);
  const editing = await post('/t4', { status: 'doing', desc: '验收要点', note: '有疑问', by: 'zk' });
  assert.equal(editing.body.status, 'doing');
  assert.equal(editing.body.updatedBy, 'user');
  assert.equal((await post('/t4', { note: '临时缺资料' })).body.desc, '验收要点');
  assert.match((await post('/t1', { after: ['t4'] })).body.error, /会连成环/);
  assert.match((await post('/t4', { after: ['t4'] })).body.error, /会连成环/);
  await post('/t1', { status: 'done' });
  assert.deepEqual((await request(url)).body.tasks[3].waitFor, ['t3']);
  assert.deepEqual((await post('/freeze', { ids: ['t1', 't3'], frozen: false })).body.ids, ['t1', 't3']);
  assert.ok(!('freezeTouchedAt' in C.loadTasks('甲')));
  assert.ok(!('waitFor' in (await request(url)).body.tasks[3]));
  assert.deepEqual(C.recentEvents().filter((e) => e.action === 'freeze').map((e) => [e.taskId, e.by]), [['t1', 'user'], ['t3', 'user']]);
});

test('中控新增默认跟着冻结，显式 false 和主控新增可独立开始，CLI 提示并拒绝改冻结时间', async (t) => {
  const f = await fixture(t);
  const { C, zk, project, home } = f;
  const request = await api(f);
  const add = async (body) => (await request(url, 'POST', body)).body;
  await add({ title: '先放着', frozen: true });
  const manual = await add({ title: '手动加', desc: '单独保存' });
  assert.ok(manual.frozenAt);
  assert.equal(manual.desc, '单独保存');
  assert.equal((await add({ title: '单独加', frozen: false })).frozenAt, undefined);
  const before = C.loadTasks('甲').freezeTouchedAt;
  zk(['task', 'add', '主控加', '--after', 't1', '--desc', '分步验证']);
  assert.equal(C.loadTasks('甲').tasks[3].frozenAt, undefined);
  assert.equal(C.loadTasks('甲').freezeTouchedAt, before);
  const list = zk(['task', 'list']);
  for (const s of ['有 2 个任务被你冻结了：只有你能在中控里解冻', '先放着 [已冻结]', '主控加 [等 t1 解冻]', '分步验证']) assert.ok(list.includes(s));
  const bad = spawnSync(process.execPath, [path.join(home, 'lib/zk.mjs'), 'task', 'set', 't1', '--frozenAt', '0'], { cwd: project, encoding: 'utf8' });
  assert.notEqual(bad.status, 0);
  assert.match(bad.stderr, /只有用户/);
  await request(url + '/t1', 'POST', { frozenAt: null });
  assert.ok(C.loadTasks('甲').tasks[0].frozenAt);
});

test('冻结或等待的任务在所有派活入口报同样的错，不建工作树、不写 diff、记录或 git 排除规则', async (t) => {
  const { C, project, home } = await fixture(t);
  C.addTask('甲', { title: '冻结', frozen: true, by: 'user' });
  C.addTask('甲', { title: '等原料', after: ['t1'] });
  assert.ok(C.git(project, ['init', '-q']).ok);
  const exclude = path.join(project, '.git/info/exclude');
  const before = C.readText(exclude);
  const events = C.recentEvents();
  const prior = { id: 'cc-original', project: '甲', status: 'done', sessionId: 'existing', taskId: 't1' };
  C.saveJob(prior);
  for (const [cmd, mode] of [['codex', 'write'], ['codex', 'review'], ['role', 'research'], ['gemini', 'ask'],
    ['role', 'sage'], ['role', 'backend'], ['role', 'reviewer'], ['role', 'ideas'], ['role', 'pm']]) {
    for (const [id, message] of [['t1', 't1 被你冻结了，解冻前不能开始'], ['t2', 't2 要等 t1 解冻']]) {
      const result = spawnSync(process.execPath, [path.join(home, 'lib/zk.mjs'), cmd, mode, project, '检查内容', '--task', id],
        { cwd: project, encoding: 'utf8' });
      assert.equal(result.status, 1, cmd + ' ' + mode);
      assert.equal(result.stderr.trim(), message);
    }
  }
  const resume = spawnSync(process.execPath, [path.join(home, 'lib/zk.mjs'), 'claude', 'resume', prior.id, '接着做'], { cwd: project, encoding: 'utf8' });
  assert.equal(resume.stderr.trim(), 't1 被你冻结了，解冻前不能开始');
  assert.deepEqual(fs.readdirSync(C.JOBS), ['cc-original.json']);
  assert.deepEqual(C.recentEvents(), events);
  assert.equal(C.readText(exclude), before);
  assert.ok(!fs.existsSync(path.join(project, C.WORKTREE_DIR)));
});

test('批量加入解析前向引用，只写一次任务图，失败时不占号、不写事件', async (t) => {
  const f = await fixture(t);
  const { C } = f;
  C.addTask('甲', { title: '已有', frozen: true, by: 'user' });
  const request = await api(f);
  const batch = (body) => request(url + '/batch', 'POST', body);
  const initial = C.readText(C.tasksFile('甲')), events = C.recentEvents();
  for (const rows of [[row('p1', ['p2']), row('p2', ['p1'])], [row('p1', ['t2'])],
    [row('t1')], [row('p1'), row('p1')], [{ ...row('p'), who: '未知职位' }]]) {
    assert.equal((await batch({ tasks: rows })).code, 400);
    assert.equal(C.readText(C.tasksFile('甲')), initial);
    assert.deepEqual(C.recentEvents(), events);
  }
  const writes = t.mock.method(fs, 'renameSync');
  const added = await batch({ tasks: [row('p1', ['t1', 'p2']), row('p2')], text: '原话第一行\n第二行' });
  assert.equal(writes.mock.calls.filter((c) => c.arguments[1] === C.tasksFile('甲')).length, 1);
  assert.deepEqual(added, { code: 200, body: { ids: { p1: 't2', p2: 't3' } } });
  const [, first, second] = C.loadTasks('甲').tasks;
  assert.deepEqual(first.after, ['t1', 't3']);
  assert.equal(first.desc, '验收 p1');
  assert.ok(first.frozenAt && second.frozenAt);
  assert.deepEqual(C.recentEvents().filter((e) => e.action === 'add').map((e) => e.taskId), ['t1', 't2', 't3']);
  const event = C.recentEvents().at(-1);
  assert.deepEqual([event.action, event.by, event.ids, event.text], ['plan-added', 'user', added.body.ids, '原话第一行']);
  await batch({ tasks: [row('p')], frozen: false });
  assert.equal(C.loadTasks('甲').tasks.at(-1).frozenAt, undefined);
});

test('主控的下一次 UserPromptSubmit 按项目各带一次冻结、解冻、智能确认，保留当时的标题和原话', async (t) => {
  const { C, zk } = await fixture(t);
  const context = (event, session) => {
    const out = zk(['hook', event], JSON.stringify({ session_id: session }));
    return out ? JSON.parse(out).hookSpecificOutput.additionalContext : '';
  };
  // 对话先开着（start 时还没有留言），之后用户在中控里操作
  // Windows 的开场总会带上两种 shell 的命令写法，别的什么都不带
  const opening = context('start', 's');
  if (platformName() === 'win') assert.match(opening, /^在这个对话里直接用 zk、codex-worker、agy-ask、zk-check 就行[^]* task list$/);
  else assert.equal(opening, '');
  C.addTask('甲', { title: '先准备' });
  C.addTask('乙', { title: '别的项目', by: 'user', frozen: true });
  C.setTasksFrozen('甲', ['t1'], true);
  C.setTasksFrozen('甲', ['t1'], false);
  C.addTaskBatch('甲', { text: '用户第一行\n第二行', tasks: [row('p1')] });
  C.updateTask('甲', 't2', { title: '改了名字' }, 'user');
  const out = JSON.parse(zk(['hook', 'prompt'], '{"session_id":"s"}')).hookSpecificOutput;
  assert.equal(out.hookEventName, 'UserPromptSubmit');
  assert.match(out.additionalContext, /冻结了 t1「先准备」\n用户在中控里解冻了 t1「先准备」/);
  assert.match(out.additionalContext, /智能加任务确认加入了 t2「任务 p1」\n用户原话：用户第一行/);
  assert.doesNotMatch(out.additionalContext, /第二行|别的项目|改了名字/);
  // 同一个对话只带一次；没有 start 记录的另一个对话（升级前就开着的）也各带一次
  assert.doesNotMatch(context('prompt', 's'), /用户在中控里|智能加任务/);
  assert.match(context('prompt', 'other'), /冻结了 t1「先准备」/);
  assert.doesNotMatch(context('prompt', 'other'), /用户在中控里|智能加任务/);
  // 没有对话号：给最近的，不记进度
  assert.equal(C.taskContext('乙').length, 1);
  assert.equal(C.taskContext('乙').length, 1);
});

test('任务上选「怎么做」：新加、批量加、修改都认，空的是清掉，认不出的报错且不动任务图；网页接口和 zk task 都能改', async (t) => {
  const f = await fixture(t);
  const { C, zk, project, home } = f;
  const request = await api(f);
  const post = (suffix, body) => request(url + suffix, 'POST', body);
  const task = (id) => C.loadTasks('甲').tasks.find((x) => x.id === id);

  C.addTask('甲', { title: '没选的' });
  assert.equal('formation' in task('t1'), false);
  C.addTask('甲', { title: '选了的', formation: '单挑' });
  assert.equal(task('t2').formation, '单挑');
  for (const empty of ['', null]) {
    C.updateTask('甲', 't1', { formation: '写审改' });
    assert.equal(task('t1').formation, '写审改');
    C.updateTask('甲', 't1', { formation: empty });
    assert.equal('formation' in task('t1'), false);
  }
  assert.deepEqual(C.recentEvents().at(-1).fields, ['formation']);
  // 改别的不影响已经选的
  C.updateTask('甲', 't2', { note: '补一句' });
  assert.equal(task('t2').formation, '单挑');

  // 网页接口：能存、能清、拿得到
  assert.equal((await post('/t1', { formation: '写审改' })).body.formation, '写审改');
  assert.equal((await request(url)).body.tasks[0].formation, '写审改');
  assert.equal('formation' in (await post('/t1', { formation: '' })).body, false);
  assert.equal((await post('', { title: '页面加的', formation: '写审改' })).body.formation, '写审改');
  const { ids } = (await post('/batch', { tasks: [{ ...row('p1'), formation: '单挑' }, row('p2')] })).body;
  assert.equal(task(ids.p1).formation, '单挑');
  assert.equal('formation' in task(ids.p2), false);

  const before = C.readText(C.tasksFile('甲'));
  const only = /只能选 单挑、\S*蜂群、\S*循环、\S*写审改、\S*，不选就是/; // 有哪些照 formations/ 里的文件列
  for (const bad of ['轮流', 'constructor', '__proto__', 1, true, ['单挑'], {}]) {
    assert.throws(() => C.addTask('甲', { title: '不该加上', formation: bad }), only, String(bad));
    assert.throws(() => C.updateTask('甲', 't1', { formation: bad }), only, String(bad));
    const r = await post('/t1', { formation: bad });
    assert.equal(r.code, 400);
    assert.match(r.body.error, only);
    assert.equal((await post('/batch', { tasks: [{ ...row('p'), formation: bad }] })).code, 400);
  }
  assert.equal(C.readText(C.tasksFile('甲')), before);

  // 命令行
  assert.match(zk(['task', 'help']), /--formation[^]*做法写 单挑 或 [^\n]*写审改/);
  zk(['task', 'add', '命令加的', '--formation', '写审改']);
  const id = C.loadTasks('甲').tasks.at(-1).id;
  assert.equal(task(id).formation, '写审改');
  const line = () => zk(['task', 'list']).split('\n').find((l) => l.includes('命令加的'));
  assert.doesNotMatch(line(), /怎么做/, '总开关关着不提');
  f.config({ formations: { enabled: true } });
  assert.match(line(), /怎么做：写审改/);
  zk(['task', 'set', id, '--formation', '单挑']);
  assert.match(line(), /怎么做：单挑/);
  zk(['task', 'set', id, '--formation', '无']);
  assert.equal('formation' in task(id), false);
  assert.doesNotMatch(line(), /怎么做/);
  const wrong = spawnSync(process.execPath, [path.join(home, 'lib/zk.mjs'), 'task', 'set', id, '--formation', '轮流'], { cwd: project, env: f.env, encoding: 'utf8' });
  assert.notEqual(wrong.status, 0);
  assert.match(wrong.stderr, /没有「轮流」这种做法，只能选 单挑、/);
});

test('用户选了「怎么做」：项目经理的上下文里带上该用哪条命令，每个对话说一次、改了再说；总开关关着不提', async (t) => {
  const f = await fixture(t);
  const { C, zk } = f;
  const say = (session, event) => C.taskContext('甲', session, event).join('\n');
  C.addTask('甲', { title: '登录页', who: 'backend', formation: '写审改' });
  C.addTask('甲', { title: '没选的', who: 'backend' });
  C.addTask('甲', { title: '不是写代码的', who: 'reviewer', formation: '单挑' });
  C.addTask('甲', { title: '别人写', who: 'frontend', formation: '单挑' });
  C.addTask('甲', { title: '已经在做', who: 'backend', formation: '单挑', status: 'doing' });
  C.addTask('甲', { title: '做完了', who: 'backend', formation: '单挑', status: 'done' });
  assert.deepEqual([C.taskContext('甲'), C.taskContext('甲', 's', 'start'), C.taskContext('甲', 's')], [[], [], []], '总开关关着');

  f.config({ formations: { enabled: true } });
  const all = [
    '用户在任务图上选了「怎么做」，开工时照着用。走完要自动跑验收命令，就加上 --check <名字>（登记过哪些看 zk-check --list）；循环、赛马不加也会跑登记过的全部：',
    '- t1「登录页」用户选了写审改：用 zk run 写审改 <项目目录> - --task t1 开局',
    '- t4「别人写」用户选了单挑：用 zk run 单挑 <项目目录> - --task t4 --who frontend 开局',
  ].join('\n');
  assert.equal(say('s'), all, '对话开着时才打开开关的，下一句话带上');
  assert.equal(say('s'), '', '说过的不重复');
  assert.equal(say('s', 'start'), all, '恢复、压缩后再说一遍');
  assert.equal(say('new', 'start'), all);
  assert.equal(say('new'), '');
  assert.equal(say(), all, '没有对话号：每次都给');

  // 标题有好几行的只取第一行，不把清单折断
  C.addTask('甲', { title: '第一行\n第二行', who: 'backend', formation: '单挑' });
  assert.equal(say('s'), all.split('\n')[0] + '\n- t7「第一行」用户选了单挑：用 zk run 单挑 <项目目录> - --task t7 开局');
  C.updateTask('甲', 't7', { status: 'done' });
  say('s');

  // 只说变了的
  C.updateTask('甲', 't2', { formation: '单挑' }, 'user');
  C.updateTask('甲', 't4', { formation: '' }, 'user');
  assert.equal(say('s'), all.split('\n')[0] + '\n- t2「没选的」用户选了单挑：用 zk run 单挑 <项目目录> - --task t2 开局\n- t4「别人写」用户改回由你定');
  assert.equal(say('s'), '');
  // 开工了、冻结了的不提，解冻后再说
  C.updateTask('甲', 't1', { status: 'doing' });
  assert.equal(say('s'), '');
  C.setTasksFrozen('甲', ['t2'], true);
  assert.doesNotMatch(say('s'), /zk run/);
  C.setTasksFrozen('甲', ['t2'], false);
  assert.match(say('s'), /t2「没选的」用户选了单挑：用 zk run 单挑/);

  // 钩子真的带得出来；总开关关掉又不提了
  const hook = () => {
    const out = zk(['hook', 'prompt'], JSON.stringify({ session_id: 'h' }));
    return out ? JSON.parse(out).hookSpecificOutput.additionalContext : '';
  };
  assert.match(hook(), /t2「没选的」用户选了单挑：用 zk run 单挑 <项目目录> - --task t2 开局/);
  C.updateTask('甲', 't2', { formation: '写审改' }, 'user');
  f.config({});
  assert.doesNotMatch(hook(), /zk run/);
});

test('用户选了蜂群：写的人用的不是 Claude Code，给项目经理的命令里带上换它；本来就是的不带', async (t) => {
  const f = await fixture(t);
  const { C } = f;
  f.config({ formations: { enabled: true } });
  for (const who of ['backend', 'frontend', 'partner']) C.addTask('甲', { title: '几块活', who, formation: '蜂群' });
  assert.deepEqual(C.taskContext('甲').join('\n').split('\n').slice(1), [
    '- t1「几块活」用户选了蜂群：用 zk run 蜂群 <项目目录> - --task t1 --engine claude 开局',
    '- t2「几块活」用户选了蜂群：用 zk run 蜂群 <项目目录> - --task t2 --who frontend 开局',
    '- t3「几块活」用户选了蜂群：用 zk run 蜂群 <项目目录> - --task t3 --who partner --engine claude 开局',
  ]);
});

async function reminderFixture(t) {
  const f = await fixture(t);
  const { C, home } = f;
  const { runFreezeReminders } = await import(pathToFileURL(path.join(home, 'lib/freeze.mjs')));
  let wall = Date.now(), monotonic = 0;
  t.mock.method(Date, 'now', () => wall);
  const quiet = C.quietTracker(() => monotonic, () => wall);
  const notices = [];
  const tick = () => runFreezeReminders(quiet, wall, (...msg) => notices.push(msg));
  const advance = (awake, asleep = 0) => { wall += (awake + asleep) * 60000; monotonic += awake * 60000; tick(); };
  C.addTask('甲', { title: '等验收', frozen: true, by: 'user' });
  return { ...f, tick, advance, notices, last: () => C.loadTasks('甲').freezeReminded };
}

test('冻结提醒按醒着的时间在 10、30 分钟触发，之后每 2 小时一次；全部解冻立即关闭待处理', async (t) => {
  const { C, tick, advance, last, notices } = await reminderFixture(t);
  tick();
  advance(9, 300);
  assert.equal(last(), undefined);
  advance(1);
  assert.equal(last().kind, 'idle');
  const item = C.listInbox()[0];
  assert.deepEqual([item.key, item.source, item.project], ['freeze:甲', 'zk', '甲']);
  assert.match(item.title, /甲.*手头的活已经做完了，后面的任务在等你解冻.*t1「等验收」/);
  advance(19, 240);
  assert.equal(notices.length, 1);
  advance(1);
  assert.equal(last().kind, 'quiet');
  assert.match(C.listInbox()[0].title, /冻结后 30 分钟没动过任务图/);
  advance(119, 600);
  assert.equal(notices.length, 2);
  advance(1);
  assert.equal(last().kind, 'repeat');
  tick();
  advance(120);
  assert.equal(notices.length, 4);
  assert.equal(C.listInbox().length, 1);
  assert.equal(C.listInbox()[0].id, item.id);
  const events = C.recentEvents().filter((e) => e.kind === 'freeze');
  assert.equal(events.length, 4);
  assert.ok(events.every((e) => e.event === 'watchdog' && e.action === 'remind' && e.project === '甲' && e.reason));
  C.setTasksFrozen('甲', ['t1'], false);
  assert.deepEqual(C.listInbox(), []);
  assert.equal(last(), undefined);
  advance(600);
  assert.equal(notices.length, 4);
});

test('有进行中的任务或外派时不报空闲，用户改图后重新计 30 分钟，旧图按最早冻结时间算', async (t) => {
  const { C, advance, last, tick, notices } = await reminderFixture(t);
  C.addTask('甲', { title: '正做', status: 'doing' });
  C.saveJob({ id: 'cx-run', project: '甲', status: 'running' });
  const data = C.loadTasks('甲');
  delete data.freezeTouchedAt;
  C.writeJSON(C.tasksFile('甲'), data);
  tick();
  advance(15);
  C.updateTask('甲', 't1', { desc: '新描述' }, 'user');
  tick();
  advance(29);
  assert.equal(last(), undefined);
  advance(1);
  assert.equal(last().kind, 'quiet');
  C.updateTask('甲', 't2', { status: 'done' });
  advance(15);
  assert.equal(notices.length, 1);
  C.updateJob('cx-run', { status: 'done', ended: new Date(Date.now()).toISOString() });
  tick();
  advance(9);
  assert.equal(notices.length, 1);
  advance(1);
  assert.equal(last().kind, 'idle');
  C.removeTask('甲', 't1', 'user');
  assert.equal(C.listInbox().length, 0);

  C.addTask('甲', { title: '仍有工作', status: 'doing' });
  const legacy = C.loadTasks('甲');
  legacy.tasks[0].frozenAt = Date.now() - 35 * 60000;
  C.writeJSON(C.tasksFile('甲'), legacy);
  const { runFreezeReminders } = await import(pathToFileURL(path.join(C.ZK_HOME, 'lib/freeze.mjs')));
  runFreezeReminders(C.quietTracker(() => 0, Date.now), Date.now(), () => {});
  assert.equal(last().kind, 'quiet');
});

test('用户冻结后首轮检查前合盖也不累计睡眠；待验收改完成不重新计算空闲', async (t) => {
  let wall = Date.now(), awake = 0;
  t.mock.method(Date, 'now', () => wall);
  t.mock.method(performance, 'now', () => awake);
  const { C, home } = await fixture(t);
  const { runFreezeReminders } = await import(pathToFileURL(path.join(home, 'lib/freeze.mjs')));
  const advance = (minutes, sleep = 0) => { wall += (minutes + sleep) * 60000; awake += minutes * 60000; };
  C.addTask('甲', { title: '稍后再做', by: 'user', frozen: true });
  C.addTask('甲', { title: '已有成果', status: 'review' });
  advance(1, 480);
  runFreezeReminders();
  assert.equal(C.loadTasks('甲').freezeReminded, undefined);
  advance(8);
  C.updateTask('甲', 't2', { status: 'done' }, 'user');
  runFreezeReminders();
  assert.equal(C.loadTasks('甲').freezeReminded, undefined);
  advance(1);
  runFreezeReminders();
  assert.equal(C.loadTasks('甲').freezeReminded.kind, 'idle');
});
