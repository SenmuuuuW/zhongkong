import test from 'node:test';
import assert from 'node:assert/strict';
import { oddsOf, trackRecords } from '../lib/track.mjs';

const changes = (n) => Array.from({ length: n }, (_, i) => ' M lib/' + i + '.js');
const when = (n) => new Date(Date.UTC(2026, 11, 1) + 60000 * n).toISOString();
const job = (n, more = {}) => ({
  id: 'j' + n, mode: 'write', project: '甲', repo: '/a', task: '改一下', status: 'done',
  started: when(n), ended: when(n + 0.5), changes: changes(1), ...more,
});
const adopted = (n, more) => job(n, { outcome: 'adopted', ...more });
const follow = (n, parent, more) => job(n, { parent: 'j' + parent, followRound: 1, ...more });
const odds = (current, jobs, options) => oddsOf(current, trackRecords(jobs, options), jobs);

test('只算有仓库的本项目写代码任务', () => {
  const excluded = [{ mode: 'read' }, { mode: 'review' }, { repo: null }, { fromProject: '乙' }, { targetProject: '乙' }, { match: 'm' }];
  const jobs = excluded.map((fields, i) => adopted(i, fields));
  const records = trackRecords(jobs);
  assert.deepEqual(records, []);
  for (const j of jobs) assert.equal(oddsOf(j, records, jobs), null);
});

test('只认查得到的单挑，保留拿去比的原件，排除场里新开的副本', () => {
  const runs = {
    solo: { formation: '单挑' }, reused: { formation: '单挑', match: 'm' },
    extra: { formation: '写审改', match: 'm' }, fresh: { formation: '单挑', match: 'n', sealed: true },
    other: { formation: '自查' },
  };
  const jobs = [...Object.keys(runs), 'missing'].map((run, i) => adopted(i, { run }));
  const records = trackRecords(jobs, { runOf: (id) => runs[id] });
  assert.deepEqual(records[0].past.map((p) => p.id), ['j1', 'j0']);
  assert.equal(oddsOf(jobs[0], records, jobs).total, 1);
  for (const j of jobs.slice(2)) assert.equal(oddsOf(j, records, jobs), null);
});

test('接替、续接串成一件，第一次做完以前的续接不算返工', () => {
  const first = follow(3, 2, { changes: changes(3), task: '# 目标\n修复导入', taskId: 't' });
  const jobs = [adopted(4, { substituteFor: first.id }), first, job(1, { status: 'failed' }),
    job(2, { substituteFor: 'j1', status: 'stopped' })];
  const [r] = trackRecords(jobs);
  assert.deepEqual([r.total, r.redone], [1, 0]);
  assert.deepEqual(r.past, [{ id: 'j3', title: '修复导入', taskId: 't', size: 'mid', files: 3, redone: 0, at: first.ended }]);
});

test('前一张没了，各从还能找到的最早一张开始', () => {
  const [r] = trackRecords([follow(3, 1), follow(1, 0), adopted(2, { parent: 'j0' })]);
  assert.deepEqual(r.past.map((p) => [p.id, p.redone]), [['j2', 0], ['j1', 1]]);
});

test('前后指回彼此也只算一次', () => {
  const [r] = trackRecords([follow(2, 1), adopted(1, { substituteFor: 'j2' })]);
  assert.deepEqual([r.total, r.past[0].id, r.redone], [1, 'j1', 1]);
});

test('整串没有一次做完，即使有续接和采纳也不算', () => {
  const jobs = [adopted(1, { status: 'failed' }), follow(2, 1, { status: 'running' })];
  assert.deepEqual(trackRecords(jobs), []);
  assert.equal(odds(jobs[1], jobs), null);
});

test('没收或直接丢掉都不算，返工后丢掉、还在做的都算', () => {
  const jobs = [job(1), job(2, { outcome: 'discarded' }), job(3), follow(4, 3, { outcome: 'discarded' }),
    job(5), follow(6, 5, { status: 'running', ended: undefined })];
  const [r] = trackRecords(jobs);
  assert.deepEqual([r.total, r.redone, r.past.map((p) => p.id)], [2, 2, ['j5', 'j3']]);
});

test('followRound 为 0 不算返工，换人也不算，老单没写轮数的续接算', () => {
  const [r] = trackRecords([adopted(1), follow(2, 1, { followRound: 0 }), job(3, { substituteFor: 'j2' }),
    job(4), job(5, { parent: 'j4' })]);
  assert.deepEqual(r.past.map((p) => p.redone), [1, 0]);
});

test('返工过再解冲突沿用非零轮号，只算一轮，老单没记轮号时每次续接都算', () => {
  const [r] = trackRecords([job(1), follow(2, 1), follow(3, 2), job(4), job(5, { parent: 'j4' }), job(6, { parent: 'j5' })]);
  assert.deepEqual(r.past.map((p) => [p.id, p.redone]), [['j4', 2], ['j1', 1]]);
});

test('从旧单再续接，多轮返工在明细算轮数，在总数和分档只算一件', () => {
  const [r] = trackRecords([follow(3, 1, { followRound: 2 }), follow(2, 1), job(1)]);
  assert.deepEqual([r.total, r.redone, r.past[0].redone], [1, 1, 2]);
  assert.deepEqual(r.sizes, [{ id: 'small', total: 1, redone: 1 }, { id: 'mid', total: 0, redone: 0 }, { id: 'big', total: 0, redone: 0 }]);
});

test('代码文件按第一次交回定档，0、2、3、5、6 都落在指定的档', () => {
  const jobs = [0, 2, 3, 5, 6].map((n) => adopted(n, { changes: changes(n) }));
  const [r] = trackRecords([...jobs, follow(7, 0, { changes: changes(8) })]);
  assert.deepEqual(r.past.map((p) => [p.files, p.size]), [[6, 'big'], [5, 'mid'], [3, 'mid'], [2, 'small'], [0, 'small']]);
  assert.deepEqual(r.sizes.map((s) => [s.total, s.redone]), [[2, 1], [2, 0], [1, 0]]);
});

test('第一次没读到改动就不分档、不给提醒，读到空列表才算 0 个', () => {
  const missing = adopted(10, { changes: undefined });
  const empty = job(11, { changes: [] });
  const jobs = [...history(5, 0), missing, empty];
  assert.equal(odds(missing, jobs), null);
  assert.deepEqual(odds(empty, jobs), { files: 0, size: 'small', total: 5, redone: 0, call: 'take', spot: null });
});

test('测试、说明、图片、字体和锁文件不算，源文件和配置照算', () => {
  const paths = ['test/a.js', 'lib/a.spec.ts', 'x/test_run.py', 'a.MD', 'a.txt', 'a.rst', 'a.png', 'a.svg', 'a.webp',
    'a.JPG', 'a.ttf', 'a.woff2', 'a.otf', 'web/package-lock.json', 'pnpm-lock.yaml', 'yarn.lock', 'Cargo.lock', 'lib/a.js', 'package.json'];
  const [r] = trackRecords([adopted(1, { changes: paths.map((p) => '?? ' + p) })]);
  assert.equal(r.past[0].files, 2);
});

test('改名取新路径，去引号，老单的八进制中文和同名文件合到一起', () => {
  const paths = ['R  "a -> b.md" -> "lib/文 件.js"', ' M "lib/\\346\\226\\207 件.js"', '?? "lib/文 件.js"', 'D  "lib/文 件.js"'];
  const jobs = paths.flatMap((c, i) => [job(i, { changes: [c, c, 'R  a.js -> "旧说明.md"'] }), follow(i + 4, i)]);
  const [r] = trackRecords(jobs);
  assert.deepEqual(r.spots, [{ file: 'lib/文 件.js', total: 4, redone: 4 }]);
  assert.ok(r.past.every((p) => p.files === 1));
});

test('副本归主仓库，同名不同仓库分开，项目名取最新一张，按总件数排序', () => {
  const jobs = [adopted(2, { repo: '/b' }), adopted(3, { repo: '/a/.zk-worktrees/临时/子目录' }),
    job(4, { project: '新名字' }), adopted(1)];
  const records = trackRecords(jobs);
  assert.deepEqual(records.map((r) => [r.repo, r.project, r.total]), [['/a', '新名字', 2], ['/b', '甲', 1]]);
  assert.equal(oddsOf(jobs[2], records, jobs).total, 2);
});

test('Windows 的盘符、大小写、斜杠和副本路径都能对上，测试目录也认反斜杠', () => {
  const current = job(4, { repo: 'c:/WORK/app/.zk-worktrees/temp', changes: [' M src/a.js'] });
  const jobs = [current];
  for (let i = 0; i < 4; i++) {
    const repo = i % 2 ? 'C:\\Work\\APP' : 'c:/work/App/';
    jobs.push(job(i, { repo, changes: [' M SRC\\A.js', ' M tests\\a.js'] }), follow(10 + i, i, { repo }));
  }
  const records = trackRecords(jobs);
  assert.equal(records.length, 1);
  assert.equal(records[0].past[0].files, 1);
  assert.deepEqual(oddsOf(current, records, jobs).spot, { file: 'SRC/A.js', total: 4, redone: 4 });
});

test('明细按第一次结束时间倒排，只展示最近 160 件，扣自己时仍认得更早的', () => {
  const jobs = Array.from({ length: 161 }, (_, i) => adopted(i));
  const last = follow(180, 0, { changes: changes(7) });
  jobs.push(last);
  const records = trackRecords(jobs);
  const [r] = records;
  assert.deepEqual([r.total, r.past.length, r.past[0].id, r.past.at(-1).id], [161, 160, 'j160', 'j1']);
  assert.deepEqual(oddsOf(last, records, jobs), { files: 1, size: 'small', total: 160, redone: 0, call: 'take', spot: null });
});

function history(total, redone, paths = () => changes(1)) {
  const jobs = [];
  for (let i = 0; i < total; i++) {
    jobs.push(adopted(i, { changes: paths(i) }));
    if (i < redone) jobs.push(follow(i + total, i));
  }
  return jobs;
}

test('文件至少碰过 4 次且返工比例至少七成五，先比比例再比次数', () => {
  const jobs = history(6, 4, (i) => [
    ' M 常改.js', ...(i < 3 ? [' M 太少.js'] : []), ...(i < 4 ? [' M 全部.js'] : []),
    ...(i > 0 ? [' M 六成.js'] : []), ...(i !== 5 ? [' M 八成.js'] : []), ...(i > 1 ? [' M 一半.js'] : []),
  ]);
  const [r] = trackRecords(jobs);
  assert.deepEqual(r.spots, [
    { file: '全部.js', total: 4, redone: 4 }, { file: '八成.js', total: 5, redone: 4 },
  ]);
});

test('文件最多展示 5 个，提醒仍能选中第 6 个，同样高的取次数多的', () => {
  const jobs = history(6, 6, (i) => [...changes(5), ...(i < 5 ? [' M b.js'] : []), ...(i < 4 ? [' M c.js'] : [])]);
  const current = job(15, { changes: [' M c.js', ' M b.js'] });
  jobs.push(current);
  const records = trackRecords(jobs);
  assert.equal(records[0].spots.length, 5);
  assert.ok(records[0].spots.every((s) => s.file.startsWith('lib/')));
  assert.deepEqual(oddsOf(current, records, jobs).spot, { file: 'b.js', total: 5, redone: 5 });
});

test('返工比例和次数都相同时，按文件路径定前五和提醒，不受读入顺序影响', () => {
  const jobs = history(4, 4, () => changes(6).reverse());
  const current = job(10, { changes: changes(6).reverse() });
  jobs.push(current);
  const records = trackRecords(jobs);
  assert.deepEqual(records[0].spots.map((s) => s.file), changes(5).map((c) => c.slice(3)));
  assert.equal(oddsOf(current, records, jobs).spot.file, 'lib/0.js');
});

test('同档扣掉当前这一件，返工前后用第一次的文件，次数不足的文件退出提醒', () => {
  const first = job(20);
  const last = follow(21, 20, { changes: changes(7) });
  const jobs = [...history(3, 3), adopted(15, { changes: changes(7) }), first, last];
  const records = trackRecords(jobs);
  assert.deepEqual(records[0].spots, [{ file: 'lib/0.js', total: 5, redone: 4 }]);
  const expected = { files: 1, size: 'small', total: 3, redone: 3, call: null, spot: { file: 'lib/0.js', total: 4, redone: 3 } };
  assert.deepEqual(oddsOf(first, records, jobs), expected);
  assert.deepEqual(oddsOf(last, records, jobs), expected);
  assert.equal(odds(last, jobs.filter((j) => j.id !== 'j15')).spot, null);
});

test('扣掉自己后再查七成五门槛，收下的一次成功也要扣掉', () => {
  const first = job(20);
  const last = follow(21, 20);
  const jobs = [...history(7, 5), first, last];
  const records = trackRecords(jobs);
  assert.equal(records[0].spots[0].redone, 6);
  assert.equal(oddsOf(last, records, jobs).spot, null);
  assert.deepEqual(oddsOf(jobs.find((j) => j.id === 'j6'), records, jobs).spot, { file: 'lib/0.js', total: 7, redone: 6 });
});

for (const [n, redone, call] of [[4, 0, null], [4, 4, null], [8, 2, 'take'], [5, 2, 'look'], [6, 2, null]]) {
  test('同档以前 ' + n + ' 件返工 ' + redone + ' 件，' + (call || '只给数字'), () => {
    const current = job(30);
    const jobs = [...history(n, redone), current, adopted(25, { repo: '/b' }), adopted(26, { changes: changes(3) })];
    const result = odds(current, jobs);
    assert.deepEqual([result.total, result.redone, result.call], [n, redone, call]);
  });
}
