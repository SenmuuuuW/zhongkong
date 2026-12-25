// 推进器断了再拉起：不多派、不漏派，进程号被别的程序占用也能接着走，会议暂停的单散会后怎么等（lib/runs.mjs、lib/formation-run.mjs）
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { until } from './fixture.mjs';
import { DEAD, HOLD, WRITE, release, setup } from './formation-fixture.mjs';

const HOUR = 3600000;
const FOREVER = 'setInterval(() => {}, 1000)';
// 建好了副本、还没挂单
function leave(f, run) {
  const jobId = run.steps[0].jobId;
  const dir = path.join(f.project, '.zk-worktrees', jobId);
  f.git(f.project, 'worktree', 'add', '-q', '-b', 'zk/' + jobId, dir);
  return dir;
}

test('推进器在写了预定单号、还没派时没了：再拉起只派这一张；建到一半的副本干净才清掉重建，有改动就停下不删', async (t) => {
  const f = await setup(t);
  const bare = f.planned();
  f.zk(['wait', bare.id]);
  const clean = f.planned();
  leave(f, clean);
  f.zk(['wait', clean.id]);
  for (const run of [bare, clean]) {
    assert.equal(f.R.getRun(run.id).status, 'done');
    assert.deepEqual(f.C.readJobs().filter((j) => j.run === run.id).map((j) => [j.id, j.status]), [[run.steps[0].jobId, 'done']]);
  }
  assert.deepEqual(f.calls(), ['write', 'write']);

  const dirty = f.planned();
  const dir = leave(f, dirty);
  fs.writeFileSync(path.join(dir, '别人写的.txt'), '不能删');
  const text = f.zk(['wait', dirty.id]);
  assert.deepEqual([f.R.getRun(dirty.id).status, f.calls().length], ['blocked', 2]);
  assert.match(text, /建到一半的副本里有东西，没有动它/);
  assert.equal(fs.readFileSync(path.join(dir, '别人写的.txt'), 'utf8'), '不能删');
  assert.deepEqual(f.inbox(), ['run:' + dirty.id]);
});

test('清建到一半的副本要拿仓库锁：锁正忙就先退出，这局还是在走，下次拉起再清', async (t) => {
  const f = await setup(t);
  const { withRepoLock } = await f.mod('zk');
  const run = f.planned();
  const dir = leave(f, run);
  const out = withRepoLock(f.project, () => f.zk(['_formation', run.id]));
  assert.match(out, /先退出：另一个对话正在往这个目录合并/);
  assert.deepEqual([f.R.getRun(run.id).status, f.C.readJobs().length, f.inbox(), fs.existsSync(dir)], ['running', 0, [], true]);
  f.zk(['wait', run.id]);
  assert.deepEqual([f.R.getRun(run.id).status, f.calls()], ['done', ['write']]);
});

test('推进器在单子正在跑、单子做完还没派下一步时没了：后台检查和 zk wait 都能拉起，不多派不漏派', async (t) => {
  const f = await setup(t, { codex: `${HOLD} ${WRITE}` });
  const id = f.open('写审改');
  const first = f.R.getRun(id).steps[0].jobId;
  assert.ok(await until(() => f.calls().length === 1), '没开始写');
  // 正在跑：杀掉，后台检查拉起来，还是等原来那张
  await f.killRunner(id);
  f.tick();
  assert.ok(f.C.isAlive(f.R.getRun(id).pid), '后台检查没拉起来');
  assert.equal(f.C.readJobs().length, 1);
  // 再杀一次，让单子在没人看着时做完
  await f.killRunner(id);
  release(f);
  assert.ok(await until(() => f.C.getJob(first).status === 'done', 8000), '没写完');
  assert.equal(f.task().status, 'doing');
  assert.equal(f.C.readJobs().length, 1);
  f.zk(['wait', id]);
  const run = f.R.getRun(id);
  assert.deepEqual([run.status, f.calls()], ['done', ['write', 'review']]);
  assert.deepEqual(f.C.readJobs().map((j) => j.step).sort(), [1, 2]);
  assert.equal(f.task().status, 'review');
  f.tick();
  assert.equal(f.R.getRun(id).pid, null, '走完的不再拉起');
});

test('同时拉起两个推进器，只有一个在走', async (t) => {
  const f = await setup(t);
  const run = f.planned();
  const start = () => new Promise((resolve) => {
    const child = spawn(process.execPath, [path.join(f.home, 'lib/zk.mjs'), '_formation', run.id], { cwd: f.project, env: f.env, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    child.stdout.on('data', (s) => { out += s; });
    child.once('close', () => resolve(out));
  });
  const outs = await Promise.all([start(), start()]);
  assert.equal(outs.filter((s) => s.includes('有别的进程在走')).length, 1, outs.join('\n'));
  assert.deepEqual([f.R.getRun(run.id).status, f.calls(), f.C.readJobs().length], ['done', ['write'], 1]);
});

test('进程号被别的程序占用：后台检查和 zk wait 都能接着走完，zk run stop 能停掉，不碰那个程序', async (t) => {
  const f = await setup(t);
  const other = f.idle('-e', FOREVER);
  const viaTick = f.planned({ pid: other.pid });
  f.tick();
  assert.ok(await until(() => f.R.getRun(viaTick.id).settled, 10000), '后台检查没接着走完');
  const viaWait = f.planned({ pid: other.pid });
  f.zk(['wait', viaWait.id]);
  for (const run of [viaTick, viaWait]) {
    assert.equal(f.R.getRun(run.id).status, 'done');
    assert.deepEqual(f.C.readJobs().filter((j) => j.run === run.id).map((j) => j.id), [run.steps[0].jobId]);
  }
  const stopped = f.planned({ pid: other.pid });
  f.zk(['run', 'stop', stopped.id]);
  f.zk(['wait', stopped.id]);
  assert.deepEqual([f.R.getRun(stopped.id).status, f.R.getRun(stopped.id).reason], ['stopped', '你停掉了这一局']);
  assert.deepEqual(f.calls(), ['write', 'write']);
  assert.ok(f.C.isAlive(other.pid), '不能停掉别的程序');
});

test('心跳旧了但命令行对得上（电脑睡过）：不会冒出第二个推进器，那个进程真没了才接手', async (t) => {
  const f = await setup(t);
  // 替身：命令行和真的一样，路径里带空格，什么都不干
  const stand = path.join(f.root, '有 空格', 'zk.mjs');
  fs.mkdirSync(path.dirname(stand));
  fs.writeFileSync(stand, FOREVER);
  for (const args of [(id) => ['_formation', id], () => ['run', '单挑', '.', '做个小功能']]) {
    const run = f.planned();
    const walker = f.idle(stand, ...args(run.id));
    f.R.updateRun(run.id, { pid: walker.pid });
    fs.writeFileSync(f.beatFile(run.id), JSON.stringify({ pid: walker.pid, t: Date.now() - 2 * HOUR }));
    const before = f.C.readJobs().length;
    f.tick();
    assert.match(f.zk(['_formation', run.id]), /有别的进程在走/);
    const now = f.R.getRun(run.id);
    assert.deepEqual([now.pid, now.launches, now.status, f.C.readJobs().length], [walker.pid, undefined, 'running', before]);
    await walker.stop();
    f.zk(['wait', run.id]);
    assert.equal(f.R.getRun(run.id).status, 'done');
    assert.equal(f.C.readJobs().length, before + 1);
  }
});

test('有没有人在走：心跳新就不查命令行，旧了查一次、一分钟内不重查；读不出来按有人算并记进日志', async (t) => {
  const f = await setup(t);
  const other = f.idle('-e', FOREVER);
  let asked = 0;
  const ask = (run, line) => f.R.attended(run, { commandLine: async () => { asked++; if (line instanceof Error) throw line; return line; } });
  const old = (run, age = 2 * HOUR, pid = run.pid) => fs.writeFileSync(f.beatFile(run.id), JSON.stringify({ pid, t: Date.now() - age }));

  assert.equal(await ask(f.planned(), '没人问'), false, '进程不在就是没人');
  const fresh = f.planned({ pid: other.pid });
  old(fresh, 30000);
  assert.equal(await ask(fresh, 'other'), true);
  assert.equal(await ask({ ...f.planned({ pid: other.pid }), launchedAt: Date.now() }, 'other'), true, '刚拉起的还没来得及记心跳');
  assert.equal(asked, 0);

  // 别的进程记的心跳不算；对不上的一分钟内也不重查
  const gone = f.planned({ pid: other.pid });
  old(gone, 0, DEAD);
  assert.deepEqual([await ask(gone, 'node other.js'), await ask(gone, 'node other.js'), asked], [false, false, 1]);

  const log = (run) => f.C.readText(f.R.runLog(run.id)).split('\n').filter((l) => l.includes('读不出进程 ' + other.pid)).length;
  for (const line of [null, '', new Error('超时'), 'node.exe']) {
    asked = 0;
    const run = f.planned({ pid: other.pid });
    old(run);
    assert.deepEqual([await ask(run, line), await ask(run, line), asked, log(run)], [true, true, 1, 1], String(line));
  }
});

test('认推进器的命令行：Mac 没引号、Windows 有引号都认，别的局、别的命令不认', async (t) => {
  const { R } = await setup(t);
  const id = 'run-0101-000000-abcd';
  for (const line of [
    `/opt/homebrew/bin/node /Users/我 的/_zhongkong/lib/zk.mjs _formation ${id}`,
    `"C:\\Program Files\\nodejs\\node.exe" "C:\\我的 目录\\lib\\zk.mjs" _formation ${id}`,
    `C:\\zk\\runtime\\node.exe C:\\zk\\lib\\zk.mjs _formation ${id}`,
    'node /a/bin/../lib/zk.mjs run 单挑 . 做个\n小功能',
    'node  "C:\\zk\\bin\\..\\lib\\zk.mjs" run 写审改 . -',
    'node /a/lib/zk.mjs match 单挑 写审改 . -',
    'node /a/lib/zk.mjs match --from run-0101-000000-ffff 写审改',
    'node /a/lib/zk.mjs match --from cx-0101-000000-ffff 写审改',
  ]) assert.equal(R.walksRun(line, id), true, line);
  for (const line of [
    `node /a/lib/zk.mjs _formation ${id}0`, 'node /a/lib/zk.mjs _formation run-0101-000000-abce', `node /a/lib/zk.mjs run show ${id}`, `node /a/lib/zk.mjs run  stop ${id}`, 'node /a/lib/zk.mjs run on', 'node /a/lib/zk.mjs match stop match-0101-000000-abcd',
    'node /a/lib/zk.mjs _run cx-1', `node /a/lib/not-zk.mjs _formation ${id}`, `vim /a/lib/zk.mjs _formation ${id}`, 'node /a/app/server.mjs', 'svchost.exe',
  ]) assert.equal(R.walksRun(line, id), false, line);
});

test('等单和跑验收命令的时候心跳一直在记', async (t) => {
  const wait = HOLD.replaceAll("'go'", "'go-write'");
  const f = await setup(t, { codex: `${wait} ${WRITE}`, config: { formations: { beatMs: 50 } } });
  const go = path.join(f.home, 'go');
  const started = path.join(f.root, 'checking');
  f.allow('慢的', `const fs = require('fs'); fs.writeFileSync(${JSON.stringify(started)}, ''); const t = setInterval(() => { if (fs.existsSync(${JSON.stringify(go)})) clearInterval(t); }, 20);`, '--unprotected'); // 两个标记文件都在副本外面
  f.auto();
  const id = f.open('单挑', ['--check', '慢的']);
  const beats = async (when) => {
    const since = Date.now();
    const again = () => {
      const last = f.C.readJSON(f.beatFile(id));
      return last?.t > since && last.pid === f.R.getRun(id)?.pid;
    };
    assert.ok(await until(again), when + '没记心跳');
  };
  assert.ok(await until(() => f.calls().length === 1), '没开始写');
  await beats('等单的时候');
  fs.writeFileSync(go + '-write', '');
  assert.ok(await until(() => fs.existsSync(started), 10000), '没开始跑验收');
  await beats('跑验收命令的时候');
  release(f);
  f.zk(['wait', id]);
  assert.deepEqual([f.R.getRun(id).status, fs.existsSync(f.beatFile(id))], ['done', false]);
});

test('外派任务里 zk wait 局号只等，不拉起推进器', async (t) => {
  const f = await setup(t);
  const run = f.planned();
  assert.throws(() => f.zk(['wait', run.id, '--timeout', '0.01'], undefined, { ZK_JOB: 'cx-1' }), (e) => e.status === 2 && /还在走/.test(e.stdout));
  const { pid, launches } = f.R.getRun(run.id);
  assert.deepEqual([pid, launches, f.C.readJobs().length], [DEAD, undefined, 0]);
  f.zk(['wait', run.id]);
  assert.equal(f.R.getRun(run.id).status, 'done');
});

test('会议暂停的单：要停的局散会后不接着做；会议记录没了、散了会却没有恢复记录都说明原因，散会没走完就接着等', async (t) => {
  const f = await setup(t);
  const { followChain, resumeMeetingJob } = await f.mod('zk');
  const paused = (run, meeting) => f.C.saveJob({ id: f.C.newId('cx'), kind: 'codex', mode: 'write', project: '甲', role: { id: 'backend', name: '后端大师' },
    status: 'stopped', stopRequested: true, pausedByMeeting: meeting, run: run.id, step: 1, seat: 'writer', cwd: f.project, task: '做', started: f.C.now(), ended: f.C.now() });

  for (const change of [{ stopRequested: true }, { status: 'stopped' }]) {
    const job = paused(f.planned(change), 'mt-stop');
    const before = f.C.readJobs().length;
    await assert.rejects(resumeMeetingJob(job.id, 'mt-stop'), /它所在的那一局已经停了/);
    assert.equal(f.C.readJobs().length, before);
  }

  const run = f.planned();
  let n = 0;
  const follow = async (meta) => {
    const meeting = 'mt-' + ++n;
    const job = paused(run, meeting);
    if (meta) {
      const file = path.join(f.C.STATE, 'meetings', meeting, 'meta.json');
      fs.mkdirSync(path.dirname(file), { recursive: true });
      f.C.writeJSON(file, meta(job));
    }
    const { meetingError, gaveUp } = await followChain(job.id, { afterMeeting: true, interval: 10, tick: (_, waiting) => waiting === 'meeting' });
    return gaveUp ? '接着等' : meetingError;
  };
  const failed = (job) => [{ job: job.id, ok: false, reason: '副本不在了' }];
  assert.match(await follow(null), /会议的记录找不到了/);
  assert.equal(await follow(() => ({ status: 'open' })), '接着等');
  assert.equal(await follow(() => ({ status: 'open', ending: true })), '接着等');
  assert.equal(await follow((job) => ({ status: 'open', ending: true, resumeResults: failed(job) })), '接着等');
  assert.match(await follow(() => ({ status: 'ended', resumeResults: [] })), /没有这张单的恢复记录/);
  assert.equal(await follow((job) => ({ status: 'ended', resumeResults: failed(job) })), '副本不在了');

  // 整局：会议记录没了就标成受阻，不会一直等
  const lost = f.planned({ taskId: null });
  const job = paused(lost, 'mt-gone');
  f.R.updateRun(lost.id, { steps: [{ step: 1, seat: 'writer', jobId: job.id, state: 'running' }] });
  f.zk(['wait', lost.id]);
  assert.equal(f.R.getRun(lost.id).status, 'blocked');
  assert.match(f.R.getRun(lost.id).reason, /散会以后后端大师没能接着做：那场会议的记录找不到了/);
  assert.deepEqual(f.calls(), []);
});
