import test from 'node:test';
import assert from 'node:assert/strict';
import { oddsOf, trackRecords, warningsFor } from '../lib/track.mjs';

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
  assert.deepEqual(r.spots, [{ file: 'lib/文 件.js', total: 4, redone: 4, why: [] }]);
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

test('有提醒的件数看链首，换人、重派不重复计，头一张没做完也认', () => {
  const hints = [{ file: 'lib/0.js' }];
  const [r] = trackRecords([job(1, { status: 'failed', hints }), job(2, { substituteFor: 'j1' }), follow(3, 2),
    job(4, { hints }), adopted(5, { parent: 'j4', followRound: 0, hints }), adopted(6), follow(7, 6, { hints }),
    adopted(8, { hints: [] }), job(9, { hints })]);
  assert.deepEqual(r.hinted, { total: 2, redone: 1 });
});

test('从同项目的返工要求按行摘原话，位置清单、命令、代码块、标题和太短的正文不要', () => {
  const jobs = history(4, 4, () => [' M lib/meeting.mjs']);
  const text = '旧的对话已经退出，页面还会一直显示正在开会。';
  jobs[1].task = [
    '- lib/meeting.mjs:412、415、911，lib/run-page.mjs:390，lib/core.mjs:2286、2293，lib/global-hooks.mjs:74',
    ...['node', 'npm', 'npx', 'git', 'zk'].map((cmd, i) => i % 2
      ? '- ' + cmd + ' run lib/meeting.mjs 碰过的文件都要一起改'
      : '1. `' + cmd + ' lib/meeting.mjs --check --no-problems`'),
    '  ```js', '1. 【必须修】lib/meeting.mjs:10 代码块里的要求不能当成原因。', '  ```',
    '~~~', '1. lib/meeting.mjs 这里是代码里面的说明文字。', '~~~',
    ...['怎么修', '为什么', '测试'].map((s) => '- **' + s + '**：lib/meeting.mjs 这里有一条很长的解释。'),
    '下面是 lib/meeting.mjs 改动时必须一起改的所有位置：',
    '【必须修】lib/meeting.mjs:22 改下 lib/another-long-file.mjs:23',
  ].join('\r\n');
  jobs.at(-1).task = '1.【查过】**lib/meeting.mjs**:33 ' + text;
  const extra = 'lib/meeting.mjs:32 这句来自其他单子，不应该用在提醒中。';
  jobs.push(follow(10, 2, { followRound: 0, task: extra }), follow(11, 2, { fromProject: '乙', task: extra }),
    follow(12, 2, { mode: 'review', task: extra }), job(13, { repo: '/b' }), follow(14, 13, { repo: '/b', task: extra }));
  const [r] = trackRecords(jobs);
  assert.deepEqual(r.spots[0].why, [{ text, job: 'j7', at: when(7) }]);
});

test('按文件选每张单最重要、最靠前的一句，再按重要性和新旧去重；长句在分号处截断', () => {
  const jobs = history(6, 6, () => [' M lib/zk-check.mjs']);
  const a = '在 PowerShell 里运行时，「--」传不到 Node。';
  const b = '没有按用户给的顺序跑验收命令；';
  const c = '文件名里有空格的时候没有把输出保存好。';
  const line = (s) => 'zk-check.mjs:14 ' + s;
  const tasks = [
    [line(c), 'A1. ' + line(b), '2. **bin/zk-check.ps1、lib/zk-check.mjs:21；其他.yml:180-181** ' + a, '3.【必须修】' + line(c)].join('\n'),
    '1.【必须修】`lib/zk-check.mjs` ' + b + '没跑完'.repeat(40),
    '- ' + line(c) + '\nA1. ' + line(a),
    '- ' + line(a) + '\nA2. 【推测，没实跑】' + line(c),
    'A1. ' + line(c),
    line('绝对路径加引号后文件夹名就对不上了。'),
  ];
  jobs.filter((j) => j.parent).forEach((j, i) => { j.task = tasks[i]; });
  const records = trackRecords(jobs.reverse());
  const why = [{ text: b, job: 'j7', at: when(7) }, { text: a, job: 'j6', at: when(6) },
    { text: c, job: 'j10', at: when(10) }];
  assert.deepEqual(records[0].spots[0].why, why);
  assert.deepEqual(warningsFor('修改 zk-check.mjs', '/a', records),
    [{ file: 'lib/zk-check.mjs', total: 6, redone: 6, why: why.slice(0, 2) }]);
});

test('同名文件只认完整路径，连字符、点号和相邻字母数字不算匹配，Windows 不分大小写和斜杠', () => {
  const jobs = history(4, 3, () => [' M LIB\\Global-Hook.mjs']);
  jobs[1].changes = [' M old/global-hook.MJS'];
  const text = '顶部不能静态导入 ./platform.mjs，否则文件缺失时会报错。';
  jobs[1].task = '【必须修】global-hook.mjs 这里只写了文件名不能算进来。\n- `lib\\global-hook.MJS` ' + text;
  jobs[3].task = 'old/global-hook.mjs 另一个文件的要求不能算进来。';
  const records = trackRecords(jobs.map((j) => ({ ...j, repo: 'C:\\Work\\app' })));
  const repo = 'c:/WORK/App/.zk-worktrees/foo';
  const spot = { file: 'LIB/Global-Hook.mjs', total: 4, redone: 3, why: [{ text, job: 'j4', at: when(4) }] };
  assert.deepEqual(records[0].spots, [spot]);
  for (const p of ['lib/global-hook.mjs', 'C:\\work\\app\\LIB\\GLOBAL-HOOK.MJS', '.\\lib\\Global-hook.mjs']) {
    assert.deepEqual(warningsFor('请改 ' + p, repo, records), [spot], p);
  }
  for (const p of ['global-hook.mjs', 'old/global-hook.mjs', 'lib/global-hooks.mjs', 'mylib/global-hook.mjs']) {
    assert.deepEqual(warningsFor(p, repo, records), [], p);
  }
  const single = trackRecords(jobs.map((j) => ({ ...j, changes: [' M lib/global-hook.mjs'] })));
  for (const p of ['global-hooks.mjs', '.global-hook.mjs', '-global-hook.mjs', '1global-hook.mjs', 'Aglobal-hook.mjs',
    '_global-hook.mjs', 'global-hook.mjs1', 'global-hook.mjs-x', 'global-hook.mjs_', 'global-hook.mjsx']) {
    assert.deepEqual(warningsFor(p, '/a', single), [], p);
  }
  assert.equal(warningsFor('改global-hook.mjs。', '/a', single).length, 1);
  assert.deepEqual(warningsFor('改global-hook.mjs。', '/b', single), []);
});

test('中文文件名里有空格，位置和行号仍不算正文', () => {
  const jobs = history(4, 4, () => [' M "lib/文 件.js"']);
  const text = '这里没有排除掉修改过的测试文件。';
  jobs[1].task = '1. `lib/文 件.js:22`：' + text;
  jobs[3].task = '1. **文 件.js:35** 改一下 lib/文 件.js:13';
  assert.deepEqual(trackRecords(jobs)[0].spots[0].why, [{ text, job: 'j4', at: when(4) }]);
});

test('提醒用完整索引，按返工比例取三个有原因的文件，截断后含省略号不超过 120 个字', () => {
  const jobs = history(6, 5, (i) => [...changes(5), ' M low.js', ...(i < 5 ? [' M z.js'] : []), ...(i < 3 ? [' M few.js'] : [])]);
  jobs[1].task = 'lib/0.js、lib/1.js、lib/2.js、low.js、z.js、few.js：' + '𠮷'.repeat(121);
  const records = trackRecords(jobs);
  assert.ok(!records[0].spots.some((s) => s.file === 'low.js'));
  const warn = (s) => warningsFor(s, '/a', records);
  assert.deepEqual(warn('low.js lib/4.js few.js').map((v) => v.file), ['low.js']);
  assert.deepEqual(warn('low.js lib/2.js lib/1.js lib/0.js z.js').map((v) => v.file), ['z.js', 'lib/0.js', 'lib/1.js']);
  assert.equal(warn('z.js')[0].why[0].text, '𠮷'.repeat(119) + '…');
});

test('文件至少碰过 4 次且返工比例至少七成五，先比比例再比次数', () => {
  const jobs = history(6, 4, (i) => [
    ' M 常改.js', ...(i < 3 ? [' M 太少.js'] : []), ...(i < 4 ? [' M 全部.js'] : []),
    ...(i > 0 ? [' M 六成.js'] : []), ...(i !== 5 ? [' M 八成.js'] : []), ...(i > 1 ? [' M 一半.js'] : []),
  ]);
  const [r] = trackRecords(jobs);
  assert.deepEqual(r.spots, [
    { file: '全部.js', total: 4, redone: 4, why: [] }, { file: '八成.js', total: 5, redone: 4, why: [] },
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
  assert.deepEqual(records[0].spots, [{ file: 'lib/0.js', total: 5, redone: 4, why: [] }]);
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

test('一句话讲的是别的文件、只是提到了它：把那个文件名留着', () => {
  const jobs = history(6, 6, () => [' M lib/hook.mjs', ' M lib/base.mjs']);
  jobs.filter((j) => j.parent).forEach((j) => { j.task = '1.【必须修】`lib/hook.mjs` 顶部不能静态导入 `./base.mjs`，坏了会报错。'; });
  const why = Object.fromEntries(trackRecords(jobs)[0].spots.map((s) => [s.file, s.why.map((w) => w.text)]));
  assert.deepEqual(why['lib/hook.mjs'], ['顶部不能静态导入 ./base.mjs，坏了会报错。']);
  assert.deepEqual(why['lib/base.mjs'], ['lib/hook.mjs：顶部不能静态导入 ./base.mjs，坏了会报错。']);
});
