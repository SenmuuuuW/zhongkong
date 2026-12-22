// 从验收命令的输出里认测试数：Jest、Vitest、pytest、Mocha、cargo test（lib/rounds.mjs 的 testCounter），再从头走两局 Jest 的。
// node --test 怎么认在 formation-loop.test.mjs，这里只看它和别家混在一起的时候
import test from 'node:test';
import assert from 'node:assert/strict';
import { testCounter } from '../lib/rounds.mjs';
import { save, score, setupLoop } from './formation-fixture.mjs';

const rows = (...lines) => lines.join('\n') + '\n';

// 一次喂 size 个字，stream 是哪一路
function count(out, { size = 1, stream } = {}) {
  const c = testCounter();
  for (let i = 0; i < out.length; i += size) c.write(out.slice(i, i + size), stream);
  return c.result();
}

// 照各家自己的写法编的：[哪种情形, 输出, 一共几条, 真的跑了几条, 几条没过, 没过的叫什么, 至少跑了几条]。每份输出里只有一次总数。
// 最后一格只有可能把一条测试数两遍的才写
const SAMPLES = {
  Jest: [
    ['全过', rows('PASS ./a.test.js', '  算术', '    ✓ 加法 (1 ms)', '', 'Test Suites: 1 passed, 1 total', 'Tests:       5 passed, 5 total',
      'Snapshots:   0 total', 'Time:        0.4 s', 'Ran all test suites.'), 5, 5, 0, []],
    ['有没过的', rows('FAIL ./a.test.js', '  算术', '    ✓ 加法 (1 ms)', '    ✕ 减法 (2 ms)', '    ○ skipped 除法', '    ✎ todo 乘法', '', '  ● 算术 › 减法', '',
      '    expect(received).toBe(expected) // Object.is equality', '', 'Test Suites: 1 failed, 1 passed, 2 total',
      'Tests:       1 failed, 2 skipped, 1 todo, 5 passed, 9 total', 'Snapshots:   0 total', 'Time:        0.5 s, estimated 1 s'), 9, 6, 1, ['算术 › 减法']],
    ['有跳过的', rows('Test Suites: 1 skipped, 1 passed, 1 of 2 total', 'Tests:       2 skipped, 5 passed, 7 total'), 7, 5, 0, []],
    ['测试文件加载不了，一条都没有', rows('FAIL ./a.test.js', '  ● Test suite failed to run', '', "    Cannot find module './b' from 'a.test.js'", '',
      'Test Suites: 1 failed, 1 total', 'Tests:       0 total', 'Snapshots:   0 total'), 0, 0, 0, []],
  ],
  Vitest: [
    ['全过', rows('', ' RUN  v4.0.0 /demo', '', ' ✓ a.test.ts (5 tests) 3ms', '', ' Test Files  1 passed (1)', '      Tests  5 passed (5)',
      '   Start at  12:00:00', '   Duration  215ms (transform 20ms, tests 3ms)', ''), 5, 5, 0, []],
    ['有没过的', rows(' ❯ a.test.ts (8 tests | 1 failed | 2 skipped) 5ms', '   × 算术 > 乘方 3ms', '     → expected 1 to be 2 // Object.is equality', '',
      ' FAIL  a.test.ts > 算术 > 乘方', '', ' Test Files  1 failed (1)', '      Tests  1 failed | 5 passed | 2 skipped (8)', '   Start at  12:00:00'), 8, 6, 1, ['算术 > 乘方']],
    ['有跳过的、待做的、本来就该不过的', rows('      Tests  4 passed | 1 expected fail | 2 skipped | 1 todo (8)'), 8, 5, 0, []],
    ['有两条没跑成', rows('      Tests  3 passed (5)'), 5, 3, 0, []],
    ['一条都没有', rows(' Test Files  1 failed (1)', '      Tests  no tests'), 0, 0, 0, []],
  ],
  pytest: [
    ['全过', rows('===== test session starts =====', 'collected 5 items', '', 'test_a.py .....           [100%]', '', '===== 5 passed in 0.12s ====='), 5, 5, 0, []],
    ['有没过的', rows('===== short test summary info =====', 'FAILED test_a.py::test_sub - assert 1 == 2', 'ERROR test_a.py::test_db - RuntimeError: 连不上',
      '==== 1 failed, 5 passed, 2 skipped, 1 xfailed, 1 error in 0.12s ===='), 10, 8, 2, ['test_a.py::test_sub'], 7],
    ['-q，有筛掉的、警告、重跑的、重试的，跑了一分多钟', rows('FAILED test_b.py::test_mul - assert 1 == 2',
      '1 failed, 4 passed, 2 skipped, 3 deselected, 1 xpassed, 2 warnings, 2 errors, 1 rerun, 1 retried in 75.30s (0:01:15)'), 10, 8, 3, ['test_b.py::test_mul'], 6],
    ['有子测试', rows('1 failed, 2 passed, 3 subtests passed in 0.02s'), 6, 6, 1, [], 3],
    // 没过的子测试和它所在的那条测试，pytest 都算进 failed
    ['子测试没过', rows('SUBFAILED[大数] test_c.py::test_div - assert 1 == 2', 'SUBFAILED(i=3) test_c.py::test_div - assert 1 == 2',
      'FAILED test_c.py::test_div - contains 2 failed subtests', '3 failed, 4 passed, 1 subtests passed in 0.02s'), 8, 8, 3, ['test_c.py::test_div'], 5],
    ['一条都没有', rows('===== no tests ran in 0.01s ====='), 0, 0, 0, []],
    ['-q，一条都没有', rows('no tests ran in 0.01s'), 0, 0, 0, []],
    ['全筛掉了', rows('===== 3 deselected in 0.01s ====='), 0, 0, 0, []],
  ],
  Mocha: [
    ['全过', rows('', '', '  算术', '    ✔ 加法', '', '', '  5 passing (12ms)', ''), 5, 5, 0, []],
    ['有没过的', rows('  算术', '    ✔ 加法', '    1) 减法', '    - 除法', '', '', '  5 passing (12ms)', '  1 pending', '  2 failing', '',
      '  1) 算术', '       减法:', '     AssertionError: 不对', ''), 8, 7, 2, [], 5],
    ['有跳过的', rows('  5 passing (2s)', '  1 pending', ''), 6, 5, 0, []],
    ['有没过的，没有跳过的', rows('  5 passing (1m)', '  2 failing', ''), 7, 7, 2, [], 5],
    ['一条都没有', rows('', '  0 passing (0ms)', ''), 0, 0, 0, []],
  ],
  'cargo test': [
    ['全过', rows('', 'running 5 tests', 'test tests::add ... ok', '',
      'test result: ok. 5 passed; 0 failed; 0 ignored; 0 measured; 0 filtered out; finished in 0.00s', ''), 5, 5, 0, []],
    ['有没过的', rows('running 8 tests', 'test tests::add ... ok', 'test tests::sub ... FAILED', 'test tests::later ... ignored', '', 'failures:', '    tests::sub', '',
      'test result: FAILED. 5 passed; 1 failed; 2 ignored; 0 measured; 0 filtered out; finished in 0.01s', ''), 8, 6, 1, ['tests::sub']],
    ['有跳过的、测速的、筛掉的，没写用时', rows('test result: ok. 2 passed; 0 failed; 1 ignored; 3 measured; 4 filtered out'), 6, 5, 0, []],
    ['一条都没有，当成认不出', rows('running 0 tests', '', 'test result: ok. 0 passed; 0 failed; 0 ignored; 0 measured; 0 filtered out; finished in 0.00s'), null],
  ],
};
const ALL = Object.values(SAMPLES).flat();
const wanted = ([, , total, ran, failed, names, least]) => (total === null ? null : { total, ran, failed, names, ...(least === undefined ? {} : { least }) });

// 颜色码套在每个词上，也套在整行外面；收尾用的有 cargo 的那几种
const paint = (out) => out.replace(/\S+/g, (s) => `\x1b[1m\x1b[31m${s}\x1b(B\x1b[m`).replace(/^.+$/gm, (s) => `\x1b[2m${s}\x1b[22m\x0f`);

for (const [who, samples] of Object.entries(SAMPLES)) test(`认 ${who} 的测试数：全过、有没过的、有跳过的、一条都没有，数字都对；一个字一个字喂、带颜色、带回车、从标准错误来，结果一样`, () => {
  for (const sample of samples) {
    const [name, out] = sample;
    for (const [how, got] of [
      ['一整段', count(out, { size: out.length })], ['一个字一个字', count(out)], ['带颜色', count(paint(out))],
      ['带回车', count(out.replaceAll('\n', '\r\n'))], ['标准错误', count(out, { stream: 'stderr' })],
    ]) assert.deepEqual(got, wanted(sample), `${name}，${how}`);
  }
});

test('输出断在半行上：要么认不出，要么和完整的一样，不会只数到一半', () => {
  for (const sample of ALL) {
    const [name, out] = sample;
    for (let i = 1; i < out.length; i++) {
      if (out[i - 1] === '\n' || out[i] === '\n') continue; // 正好断在行尾的看不出来
      const got = count(out.slice(0, i), { size: out.length });
      if (got) assert.deepEqual(got, wanted(sample), `${name}，断在第 ${i} 个字`);
    }
  }
});

test('一条命令里跑了几次的加在一起，几家混着的、和 node --test 混着的也加在一起；两路来的不会串', () => {
  for (const sample of ALL) {
    const one = wanted(sample);
    const two = one && { total: one.total * 2, ran: one.ran * 2, failed: one.failed * 2, names: one.names, ...('least' in one ? { least: one.least * 2 } : {}) };
    assert.deepEqual(count(sample[1] + sample[1]), two, sample[0]);
  }
  const each = ALL.map(wanted).filter(Boolean);
  const sum = (key) => each.reduce((n, one) => n + (one[key] ?? one.ran), 0);
  assert.deepEqual(count(ALL.map((sample) => sample[1]).join('')),
    { total: sum('total'), ran: sum('ran'), failed: sum('failed'), names: each.flatMap((one) => one.names), least: sum('least') });

  // cargo 一次打好几行：单元测试、接口测试、文档里的例子
  assert.deepEqual(count(rows('running 6 tests', 'test result: ok. 5 passed; 0 failed; 1 ignored; 0 measured; 0 filtered out; finished in 0.01s', '',
    'running 2 tests', 'test 接口 ... FAILED', '', 'test result: FAILED. 1 passed; 1 failed; 0 ignored; 0 measured; 0 filtered out; finished in 0.02s', '',
    '   Doc-tests demo', '', 'running 0 tests', '', 'test result: ok. 0 passed; 0 failed; 0 ignored; 0 measured; 0 filtered out; finished in 0.00s')),
  { total: 8, ran: 7, failed: 1, names: ['接口'] });

  const node = rows('not ok 1 - 甲', 'not ok 2 - 以后再修 # TODO', '# tests 4', '# suites 0', '# pass 1', '# fail 1', '# cancelled 0', '# skipped 1', '# todo 1');
  assert.deepEqual(count(node), { total: 4, ran: 2, failed: 1, names: ['甲'] });
  assert.deepEqual(count(node + SAMPLES.Jest[1][1]), { total: 13, ran: 8, failed: 2, names: ['甲', '算术 › 减法'] }, 'node --test 标了待做的，混在一起也不算没过');
  assert.equal(count(node, { stream: 'stderr' }), null, 'node --test 只看标准输出，和原来一样');

  const c = testCounter();
  c.write('  5 passing (12ms)\n  2 fai');
  c.write('提醒\nTests:       3 pas', 'stderr');
  c.write('ling\n\n');
  c.write('sed, 3 total\n', 'stderr');
  assert.deepEqual(c.result(), { total: 10, ran: 10, failed: 2, names: [], least: 8 });
});

test('没过的名字：Jest 点了两次名的只留写全了的，小标题不算，最多 20 个，一个最多 100 字', () => {
  const names = Array.from({ length: 25 }, (_, i) => `第 ${i + 1} 条`);
  const got = count(rows('● Validation Warning:', '', '  Unknown option "tset" was found.', '', '● Deprecation Warning:', '', '  ●  Cannot log after tests are done. Did you forget to wait?',
    'FAIL ./a.test.js', '  ● Console', '', '    console.log', '      你好', '', ...names.map((s) => `    ✕ ${s} (1 ms)`), '',
    ...names.map((s) => `  ● 算术 › ${s}`), 'Tests:       25 failed, 25 total'));
  assert.deepEqual([got.failed, got.names.length, got.names.slice(0, 2)], [25, 20, ['算术 › 第 1 条', '算术 › 第 2 条']]);
  assert.deepEqual(got.names.filter((s) => /Console|Warning|Cannot/.test(s)), []);
  assert.deepEqual(count(rows(`  ● ${'长'.repeat(150)}`, 'Tests:       1 failed, 1 total')).names, ['长'.repeat(100)]);
});

test('对不上写法的都不认：碰巧有「5 passed」的打印、数文件的那几行、加起来不对的、只有一半的、贴在报错里多缩进几格的、没列进来的框架', () => {
  const jest = 'Tests:       5 passed, 5 total';
  for (const other of [
    '5 passed', '5 passed, 1 failed', '一共 5 passed in 0.12s', '5 passed in 3 tries', '5 passed in 0.12s。', '5 passed, 1 不认得 in 0.12s', '5 passed, 1 quarantined in 0.12s',
    '5 tests collected in 0.01s', '==== 5 passed in 0.12s', '5 passed in 0.12s ====', '    5 passed in 0.12s',
    'Tests: all good', 'Tests: 5 passed, 5 total', 'Tests:       5 passed', 'Tests:       5 passed, 4 total', `> ${jest}`, `${jest}。`, `    ${jest}`,
    'Test Suites: 1 failed, 2 total', 'Test Files  1 failed (2)', ' Test Files  1 failed (2)',
    'Tests  5 passed', 'Tests  5 passed (4)', 'Tests  all passed (5)', '          Tests  5 passed (5)',
    '1 passing', '  1 passing', '1 pending\n2 failing', '      5 passing (12ms)',
    'test result: ok. 5 passed', 'test result: ok. 5 passed; 0 failed; 0 ignored; 0 measured', 'test 加法 ... FAILED',
    // Playwright、Bun、go test、unittest、PHPUnit
    '  5 passed (3.2s)', ' 5 pass\n 0 fail\nRan 5 tests across 1 file. [12.00ms]', '--- FAIL: TestAdd (0.00s)\nFAIL\nFAIL\tdemo\t0.012s', 'Ran 5 tests in 0.001s\n\nOK', 'OK (5 tests, 5 assertions)',
  ]) for (const out of [other, other + '\n']) assert.equal(count(out), null, other);
});

// ---------- 从头走一局 ----------
// 照着 Jest 打：没过的、总数都打在标准错误上，标准输出是空的。score.txt 里写着一共几条测试、几条没过
const JEST = `const [total, bad] = require('fs').readFileSync('score.txt', 'utf8').split(' ').map(Number);
const names = Array.from({ length: bad }, (_, i) => '第 ' + (i + 1) + ' 条');
console.error([(bad ? 'FAIL' : 'PASS') + ' ./算术.test.js',
  ...names.map((s) => '    \\u2715 ' + s + ' (1 ms)'),
  ...names.map((s) => '\\n  \\u25CF 算术 \\u203A ' + s + '\\n\\n    expect(received).toBe(expected)'),
  '\\nTest Suites: 1 ' + (bad ? 'failed' : 'passed') + ', 1 total',
  'Tests:       ' + (bad ? bad + ' failed, ' : '') + (total - bad) + ' passed, ' + total + ' total',
  'Snapshots:   0 total', 'Time:        0.3 s', 'Ran all test suites.'].join('\\n'));
process.exitCode = bad ? 1 : 0;`;

async function setupJest(t) {
  const f = await setupLoop(t);
  f.allow('测试', JEST); // 重名的换掉
  return f;
}

test('走一局 Jest：总数打在标准错误上也数得到，每一轮过了几条记下来、写进验收单，下一轮的派活单点名没过的', async (t) => {
  const f = await setupJest(t);
  const { run, text, jobs } = f.play([score(8, 3), score(8, 1), score(8, 0)]);
  assert.deepEqual([run.status, run.reason, jobs.length], ['done', null, 3]);
  const names = ['算术 › 第 1 条', '算术 › 第 2 条', '算术 › 第 3 条'];
  assert.deepEqual(run.steps.slice(0, 3).map((s) => s.checks[0].tests), [3, 1, 0].map((failed) => ({ total: 8, ran: 8, failed, names: names.slice(0, failed) })));
  assert.match(text, /\n每一轮：\n {2}第 1 轮：8 条测试过了 5 条\n {2}第 2 轮：8 条测试过了 7 条\n {2}第 3 轮：8 条测试全过，交的是这一轮\n/);
  assert.ok(jobs[1].task.includes(`没过的测试（一共 3 条）：\n${names.map((s) => `  - ${s}\n`).join('')}`), jobs[1].task);
});

test('走一局 Jest：第 2 轮全过了，可是只跑了 3 条，停下叫人，换回第 1 轮', async (t) => {
  const f = await setupJest(t);
  const { run, text, read } = f.play([score(8, 3), score(3, 0)]);
  const why = '让「测试」的测试变少了：从 8 条变成 3 条';
  assert.deepEqual([run.status, run.reason, read('score.txt')], ['blocked', `第 2 轮${why}，留下的是最好的第 1 轮，8 条测试过了 5 条`, '8 3']);
  assert.ok(text.includes(`\n  第 1 轮：8 条测试过了 5 条，交的是这一轮\n  第 2 轮：3 条测试全过，${why}\n`), text);
});

// 照着 out.txt 打，写着没过、出错就退出 1。pytest、Mocha 没过的那一轮，一条测试可能数了两遍
const SAY = `const out = require('fs').readFileSync('out.txt', 'utf8');
console.log(out);
process.exitCode = /failed|failing|error/.test(out) ? 1 : 0;`;

test('没过的那一轮把一条测试数了两遍，修好以后条数变小，不算测试变少；真的变少照样停下', async (t) => {
  const f = await setupLoop(t);
  f.allow('测试', SAY);
  for (const [name, before, after] of [
    ['pytest 收尾出错，同一条算了两次', '3 failed, 7 passed, 1 error in 0.50s', '10 passed in 0.50s'],
    ['Mocha 的钩子出错也算一条', '  5 passing (12ms)\\n  1 failing', '  5 passing (12ms)'],
  ]) {
    const { run, jobs } = f.play([save('out.txt', before), save('out.txt', after)]);
    assert.deepEqual([run.status, run.reason, jobs.length], ['done', null, 2], name);
  }
  const { run, read } = f.play([save('out.txt', '3 failed, 7 passed, 1 error in 0.50s'), save('out.txt', '6 passed in 0.50s')]);
  assert.deepEqual([run.status, read('out.txt')], ['blocked', '3 failed, 7 passed, 1 error in 0.50s']);
  assert.match(run.reason, /^第 2 轮让「测试」的测试变少了：从 10 条变成 6 条，/);
});
