// 循环阵型从头走到尾：第 2 轮过了、4 轮都没过、中途换人、开局的要求；认测试数、比好坏、换回某一轮、找派活单（lib/formation-run.mjs、lib/rounds.mjs）。
// 各种停法在 formation-loop-stop.test.mjs，不许动原有测试的在 formation-loop-keep-tests.test.mjs，断了再拉起在 formation-loop-resume.test.mjs，
// 认 Jest、pytest 这些别家的测试数在 test-counter.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { NO_COUNT, save, score, setup, setupLoop } from './formation-fixture.mjs';

test('第 1 轮没过、第 2 轮过了：第 2 张是新对话，派活单写全；后两步跳过，最后那张单能直接采纳', async (t) => {
  const f = await setupLoop(t);
  const { run, text, jobs, id } = f.play([score(3, 2), score(3, 0)]);
  assert.deepEqual([run.status, run.reason, run.checks], ['done', null, ['测试', '总能过']], '没点名就跑登记过的全部');
  assert.deepEqual(f.calls(), ['write', 'write'], '第 2 轮也是新对话，不续接');
  assert.deepEqual(run.steps.map((s) => [s.step, s.seat, s.state, s.from ?? null, s.note ?? null]), [[1, 'writer', 'done', null, null], [2, 'writer', 'done', 1, null],
    [3, 'writer', 'skipped', null, '第 2 轮就过了'], [4, 'writer', 'skipped', null, '第 2 轮就过了']]);
  assert.deepEqual(run.steps[0].checks.map(({ name, state, code, tests }) => ({ name, state, code, tests })), [
    { name: '测试', state: 'failed', code: 1, tests: { total: 3, ran: 3, failed: 2, names: ['第 1 条', '第 2 条'] } },
    { name: '总能过', state: 'passed', code: 0, tests: null },
  ]);
  assert.match(run.steps[0].checks[0].tail, /^not ok 1 - 第 1 条\n[^]*# todo 0$/);

  const [first, second] = jobs;
  assert.equal(f.C.readJobs().length, 2);
  assert.deepEqual([second.parent, second.worktree, second.run, second.step, second.taskId], [first.id, first.worktree, id, 2, 't1']);
  assert.equal(first.task, '做个小功能\n\n不要为了通过去改、去删原有的测试，测试的配置、跑测试的命令也别动。', '第 1 轮就要说');
  assert.equal(f.C.maxFollowRound(second), 0, '几轮都不算返工，走完照常能续接两次');
  for (const s of ['做个小功能\n', '# 这是第 2 轮', '现在是第 1 轮的内容', '- 测试：', '（退出码 1）', '没过的测试（一共 2 条）', '  - 第 2 条', '# fail 2', '第 1 轮试过的：\n- b.txt：写好了', '不要为了通过去改、去删原有的测试']) {
    assert.ok(second.task.includes(s), `派活单里没有「${s}」：\n${second.task}`);
  }
  assert.doesNotMatch(second.task, /总能过|已经撤掉/, '过了的命令不用提');

  assert.match(text, /\n每一轮：\n {2}第 1 轮：3 条测试过了 1 条\n {2}第 2 轮：3 条测试全过，交的是这一轮\n/);
  assert.deepEqual([f.task().status, f.inbox()], ['review', []]);
  f.zk(['adopt', second.id, '写好了']);
  assert.equal(fs.readFileSync(path.join(f.project, 'score.txt'), 'utf8'), '3 0');
});

test('4 轮都没过：交的是最好的第 2 轮，新加的去掉、删掉的回来、忽略的不动，只有一条待处理，最后那张单重跑过、能直接采纳', async (t) => {
  const f = await setupLoop(t);
  const F = await f.mod('formation-run');
  const seen = path.join(f.root, 'seen.json');
  const { id, run, text, jobs, files, read } = f.play([
    score(4, 3),
    // 删一个原来的文件，新加两个，忽略一个文件夹
    `${score(4, 1)} fs.rmSync('a.txt'); ${save('two.txt', '第 2 轮的')} ${save('.gitignore', 'cache/')} fs.mkdirSync('cache'); ${save('cache/x.txt', '下载的')}`,
    // 更差：删掉的写回来、又新加、又改，还不忽略那个文件夹了
    `${score(4, 2)} ${save('a.txt', '又来了')} ${save('two.txt', '改坏了')} ${save('.gitignore', '')} fs.mkdirSync('dir/deep', { recursive: true }); ${save('dir/deep/three.txt', '第 3 轮的')}`,
    `fs.writeFileSync(${JSON.stringify(seen)}, JSON.stringify(fs.readdirSync('.').sort())); ${score(4, 2)} ${save('four.txt', '第 4 轮的')}`,
  ]);
  assert.deepEqual([run.status, run.reason], ['blocked', '做了 4 轮还没过，留下的是最好的第 2 轮，4 条测试过了 3 条']);
  assert.deepEqual([f.calls().length, f.C.readJobs().length], [4, 4]);
  assert.deepEqual(run.steps.map((s) => s.from), [undefined, 1, 2, 2]);

  // 第 4 轮开始之前就换回了第 2 轮，走完又换回一次
  const second = ['.git', '.gitignore', 'cache', 'score.txt', 'two.txt'];
  assert.deepEqual(JSON.parse(fs.readFileSync(seen, 'utf8')), second);
  assert.deepEqual(files(), second);
  assert.deepEqual(['score.txt', 'two.txt', '.gitignore', 'cache/x.txt'].map(read), ['4 1', '第 2 轮的', 'cache/', '下载的']);
  assert.equal(f.C.checkTree(run.worktree), run.steps[1].tree);
  assert.match(jobs[3].task, /现在是第 2 轮的内容（第 3 轮比它差，已经撤掉了）[^]*没过的测试（一共 1 条）[^]*第 3 轮试过的（已经撤掉，不要照着再来一遍）/);
  assert.equal(jobs[3].task.split('做个小功能').length, 2, '派活单不越叠越长');

  // 自己那一轮跑了两条，换回来又重跑两条
  assert.deepEqual(jobs[3].checks.map((c) => c.tree), [3, 3, 1, 1].map((i) => run.steps[i].tree));
  assert.deepEqual([f.inbox(), f.task().status], [['run:' + id], 'blocked']);
  assert.match(text, /\n每一轮：\n {2}第 1 轮：4 条测试过了 1 条\n {2}第 2 轮：4 条测试过了 3 条，交的是这一轮\n {2}第 3 轮：4 条测试过了 2 条\n {2}第 4 轮：4 条测试过了 2 条\n/);
  assert.match(text, new RegExp(`接着做用 codex-worker resume ${jobs[1].id} [^]*zk adopt ${jobs[3].id} `), '接着做找写第 2 轮的，采纳用最后那张');

  // 给页面的数据：过了几条命令、几条测试，哪一轮最好、哪几轮撤掉了，不给输出
  const { steps } = F.pageRuns('甲', 't1').runs[0];
  const checks = { passed: 1, total: 2 };
  assert.deepEqual(steps.map((s) => [s.checks, s.best]), [[checks, undefined], [checks, true], [checks, undefined], [checks, undefined]]);
  assert.deepEqual(steps.map((s) => s.tests), [1, 3, 2, 2].map((passed) => ({ passed, total: 4 })));
  assert.deepEqual(steps.map((s) => [s.undone, s.barred]), [[undefined, undefined], [undefined, undefined], [true, undefined], [true, undefined]]);
  assert.doesNotMatch(JSON.stringify(steps), /not ok|tail/);

  // 什么都多的时候也不超过 40 行，每一轮都还在
  const names = Array.from({ length: 12 }, (_, i) => '命令' + i);
  const big = F.buildReceipt({ ...run, checks: names, task: '做\n## 验收标准\n' + names.map((s) => `- ${s}\n`).join('') }, { status: 'blocked', reason: '原因'.repeat(300) },
    names.map((name) => ({ name, state: 'failed', note: '退出码 1', tail: '一\n二\n三\n四' }))).text;
  assert.ok(big.split('\n').length <= 40, big);
  assert.match(big, /第 1 轮：[^]*第 2 轮：[^]*第 3 轮：[^]*第 4 轮：[^]*花费：[^]*下一步：/);

  f.zk(['adopt', jobs[3].id, '先用着']);
  assert.deepEqual(['a.txt', 'two.txt', 'dir', 'four.txt'].map((s) => fs.existsSync(path.join(f.project, s))), [false, true, false, false]);
});

test('第 1 轮编译都没过、数不出测试：后面几轮过了几条就是更好，不会停早了，也不会换回编译不过的那一版', async (t) => {
  const f = await setupLoop(t);
  const { run, read } = f.play([score(NO_COUNT, 1), score(4, 3), score(4, 1), score(4, 1) + save('b.txt', '又改了')]);
  assert.deepEqual([run.status, run.reason], ['blocked', '做了 4 轮还没过，留下的是最好的第 3 轮，4 条测试过了 3 条']);
  assert.deepEqual([run.steps.map((s) => s.from ?? null), read('score.txt'), read('b.txt')], [[null, 1, 2, 3], '4 1', null]);
});

test('第 2 轮中途额度用完换了人：下一轮挂在接替的那张下面，派活单都只写一遍，不越叠越长', async (t) => {
  const f = await setupLoop(t, { config: { failover: { enabled: true, writeOrder: ['claude'] } } });
  const quota = "say({ type: 'error', message: \"You've hit your usage limit. Try again in 2 hours.\" }); process.exitCode = 1;";
  const { run, jobs } = f.play([score(4, 3), `${save('half.txt', '半成品')} ${quota}`, score(4, 1), score(4, 0)]);
  assert.deepEqual([run.status, f.calls()], ['done', ['write', 'write', 'claude-write', 'claude-write']]);
  const [, sub, third] = jobs;
  const quit = f.C.getJob(run.steps[1].jobId);
  assert.deepEqual([quit.status, quit.substitutedBy, sub.step, sub.task === quit.task], ['failed', sub.id, 2, true]);
  assert.deepEqual([third.parent, third.kind, third.resumeSession, f.C.readJobs().length], [sub.id, 'claude', undefined, 4]);
  for (const job of [sub, third]) {
    for (const s of ['做个小功能', '# 这是第', '不要为了通过去改']) assert.equal(job.task.split(s).length, 2, `「${s}」应当只有一处：\n${job.task}`);
  }
});

test('没登记命令、没打开自动验收、点名的没登记：不开局，不留记录，说清怎么办', async (t) => {
  const f = await setup(t);
  const refused = (...args) => f.fails(['run', '循环', f.project, '-', '--task', 't1', ...args], '做个小功能');
  assert.match(refused(), /没有开局。[^]*登记验收命令：zk-check --allow <名字> -- <命令>[^]*打开自动验收：zk-check --auto on/);
  f.allow('测试', '0');
  assert.match(refused('--check', '乱写'), /还没登记的 乱写：zk-check --allow[^]*打开自动验收：zk-check --auto on/);
  const off = refused();
  assert.match(off, /打开自动验收：zk-check --auto on/);
  assert.doesNotMatch(off, /登记/);
  f.auto();
  assert.match(refused('--check', '测试,乱写'), /还没登记的 乱写：/);
  assert.deepEqual([f.R.readRuns(), f.C.readJobs(), f.calls(), f.task().status], [[], [], [], 'todo']);
  assert.equal(fs.existsSync(path.join(f.project, '.zk-worktrees')), false);
});

test('认测试数：真跑 node --test，tap 和 spec 两种输出都认；跳过和待做的不算跑了；断成几截、几次加起来、带颜色和回车都对，不是测试输出就空着', async (t) => {
  const f = await setup(t);
  const { testCounter } = await f.mod('rounds');
  const count = (text) => {
    const c = testCounter();
    for (let i = 0; i < text.length; i += 7) c.write(text.slice(i, i + 7));
    return c.result();
  };
  fs.writeFileSync(path.join(f.root, 'sample.test.mjs'), `import test from 'node:test';
    test('好的', () => {});
    test('坏的 # 号', () => { throw new Error('不对'); });
    test('以后再修', { todo: true }, () => { throw new Error('还没做'); });
    test('先不跑', { skip: true }, () => { throw new Error('不该跑'); });
    test('外层', async (t) => { await t.test('里面的', () => { throw new Error('里面坏了'); }); });`);
  // 带着 NODE_TEST_CONTEXT，里层的 node --test 一条都不跑；带着 FORCE_COLOR，下面的 said 认不出数字
  const { NODE_TEST_CONTEXT, FORCE_COLOR, ...env } = process.env;
  for (const reporter of ['tap', 'spec']) {
    const { stdout } = spawnSync(process.execPath, ['--test', '--test-reporter=' + reporter, 'sample.test.mjs'], { cwd: f.root, encoding: 'utf8', env });
    const said = (key) => Number(stdout.match(new RegExp(`^\\S+ ${key} (\\d+)\\r?$`, 'm'))?.[1]);
    const seen = count(stdout);
    assert.deepEqual([seen?.total, seen?.ran, seen?.failed], [said('tests'), said('tests') - said('skipped') - said('todo'), said('fail') + said('cancelled')], stdout);
    assert.ok(seen.total >= 5 && seen.total - seen.ran >= 2 && seen.failed >= 2, stdout);
    // 外层那条算不算没过的名字，各版本的 Node 写法不一样
    assert.deepEqual(seen.names.filter((name) => name !== '外层').sort(), ['坏的 # 号', '里面的'].sort(), stdout);
    const twice = count(stdout + stdout);
    assert.deepEqual([twice.total, twice.ran], [seen.total * 2, seen.ran * 2]);
  }

  const summary = (n, mark = '#') => ['tests ' + n, 'suites 0', 'pass 0', 'fail ' + n, 'cancelled 1'].map((s) => `${mark} ${s}`);
  assert.deepEqual(count(summary(2, '\u2139').map((s) => `\x1b[34m${s}\x1b[39m`).join('\r\n')), { total: 2, ran: 2, failed: 3, names: [] });
  // 跳过、待做的那两行，紧跟在后面的才是这一段的
  assert.deepEqual([['# skipped 2', '# todo 1', '# duration_ms 5'], ['别的', '# skipped 2']].map((more) => count([...summary(9), ...more].join('\n')).ran), [6, 9]);
  const many = count([...Array.from({ length: 25 }, (_, i) => `not ok ${i} - 第 ${i} 条`), ...summary(25)].join('\n'));
  assert.deepEqual([many.total, many.names.length], [25, 20], '名字最多留 20 个');
  for (const other of ['', '全部通过\ntests 3\nfail 0\ncancelled 0', summary(2).slice(0, 3).join('\n'), summary(2).join('\n别的\n')]) assert.equal(count(other), null, other);
});

test('比哪一轮好：先比过了几条命令，再比过了几条测试；没过的少、跑的也少不算更好；没过又认不出测试数的算过了 0 条，过了但认不出的不比，一样好的算先做的；动了原有测试的、有命令不算数的不算', async (t) => {
  const { bestRound, compareRounds, nextFrom } = await (await setup(t)).mod('rounds');
  // 每条命令写成：过了是 true，没过写几条测试没过；都是跑了 99 条，不是 99 条的写成 [跑了几条, 几条没过]。没过又认不出测试数是 null
  const tests = (ran, failed) => ({ total: ran, ran, failed, names: [] });
  const check = (c) => (c === true ? { state: 'passed', tests: tests(99, 0) }
    : { state: 'failed', tests: c === null ? null : Array.isArray(c) ? tests(...c) : tests(99, c) });
  const round = (step, ...checks) => ({ step, checks: checks.map(check) });
  for (const [a, b, sign] of [
    [[true, 50], [3, 1], 1], [[true, 2], [true, 5], 1], [[true, 5], [2, true], -1], [[4, 1], [3, 2], 0], [[true, null], [true, 1], -1], [[null, 1], [1, 1], -1], [[null, 1], [null, 1], 0], [[true, true], [true, 0], 1],
    // 写坏了，只跑得起来 1 条、那 1 条没过；修好了，跑 10 条
    [[[10, 3]], [[1, 1]], 1], [[[10, 1]], [[1, 1]], 1], [[[6, 2]], [[7, 3]], 0],
    // 有一条命令（比如 lint）一直没过、又认不出测试数：别的命令照样比
    [[null, 1], [null, 10], 1],
  ]) {
    assert.equal(Math.sign(compareRounds(round(1, ...a), round(2, ...b))), sign, JSON.stringify([a, b]));
    assert.equal(Math.sign(compareRounds(round(2, ...b), round(1, ...a))) + sign, 0, JSON.stringify([b, a]));
  }
  const steps = [round(1, 5), round(2, 3), round(3, 3), round(4, 4)];
  assert.deepEqual([bestRound(steps).step, nextFrom(steps), nextFrom(steps.slice(0, 3))], [2, 2, 3], '差了回到最好的，一样好就接着改');
  assert.equal(bestRound([round(1, 5), { ...round(2, true), barred: '动了原有的测试' }, { step: 3, state: 'done' }]).step, 1);
  assert.equal(bestRound([{ step: 1, state: 'done' }]), null);
  // 过的命令比第 1 轮多，可是另一条不算数
  for (const odd of [{ state: 'none', note: '没登记' }, { code: 124, note: '超时' }, { code: 127, note: '跑不起来' }, { code: 1, note: '退出码 1', changed: ['产物.txt'] }]) {
    const second = round(2, true, null);
    Object.assign(second.checks[1], odd);
    assert.deepEqual([bestRound([round(1, 5, 5), second]).step, bestRound([second])], [1, null], odd.note);
  }
});

test('把副本换回某一轮：新加的去掉、删掉的回来、改过的改回去，那一轮忽略的文件不动，暂存区不动；换行设置不一样也对得上；临时文件夹清不掉不算没换好', async (t) => {
  const f = await setup(t);
  const { putBack } = await f.mod('rounds');
  const dir = f.project;
  const at = (name) => path.join(dir, name);
  const write = (files) => {
    for (const [name, text] of Object.entries(files)) {
      fs.mkdirSync(path.dirname(at(name)), { recursive: true });
      fs.writeFileSync(at(name), text);
    }
  };
  const read = (name) => f.C.readText(at(name), null);
  write({ '回车.txt': '一\r\n二\r\n' });
  f.git(dir, 'add', '-A');
  f.git(dir, 'commit', '-qm', '带回车的');

  write({ '.gitignore': 'node_modules/\n', 'node_modules/pkg.js': '装的', 'sub/.gitignore': '*.log\n', 'sub/x.log': '日志', '改.txt': '一', '回车.txt': '一\n二\n三\n' });
  const one = f.C.checkTree(dir);
  for (const name of ['.gitignore', 'sub/.gitignore', 'a.txt']) fs.rmSync(at(name));
  write({ '改.txt': '二', '新 文件夹/深/中文 空格.txt': '新的', '回车.txt': '一\r\n改了\r\n' });
  const two = f.C.checkTree(dir);

  assert.equal(await putBack(dir, one), two, '返回换之前的指纹');
  assert.equal(f.C.checkTree(dir), one);
  assert.deepEqual(['a.txt', '改.txt', '回车.txt', 'node_modules/pkg.js', 'sub/x.log'].map(read), ['起点', '一', '一\n二\n三\n', '装的', '日志']);
  assert.equal(fs.existsSync(at('新 文件夹')), false);
  assert.equal(await putBack(dir, one), null, '本来就一样的不动');
  assert.equal(f.git(dir, 'diff', '--cached', '--name-only'), '');

  // 往后换也行。git 设成自动换行时（Windows 上默认）照样对得上
  const autocrlf = process.env.GIT_CONFIG_VALUE_0;
  t.after(() => { process.env.GIT_CONFIG_VALUE_0 = autocrlf; });
  process.env.GIT_CONFIG_VALUE_0 = 'true';
  for (const tree of [two, one]) {
    await putBack(dir, tree);
    assert.equal(f.C.checkTree(dir), tree);
  }
  assert.deepEqual([read('node_modules/pkg.js'), read('sub/x.log')], ['装的', '日志']);
  process.env.GIT_CONFIG_VALUE_0 = autocrlf;
  await assert.rejects(putBack(dir, '0'.repeat(40), { platform: 'darwin' }), /\S/, '换不成要报错');

  // Windows 上文件被别的程序占着一会儿：隔一会儿再试。这里用一时不让删的文件夹装成那样
  write({ '占着/新的.txt': '删不掉' });
  fs.chmodSync(at('占着'), 0o555);
  const freed = new Promise((done) => setTimeout(() => {
    if (fs.existsSync(at('占着'))) fs.chmodSync(at('占着'), 0o755);
    done();
  }, 250));
  await putBack(dir, one, { platform: 'win32' });
  await freed;
  assert.deepEqual([f.C.checkTree(dir), fs.existsSync(at('占着/新的.txt'))], [one, false]);

  // 换完清临时文件夹要带重试；一直清不掉，也算换好了
  const { rmSync } = fs;
  let stuck = 0;
  fs.rmSync = (file, options) => {
    if (!options?.maxRetries) return rmSync(file, options);
    stuck++;
    throw new Error('一直占着');
  };
  try {
    await putBack(dir, two);
  } finally {
    fs.rmSync = rmSync;
  }
  assert.deepEqual([stuck, f.C.checkTree(dir)], [3, two], '换之前、换之后各算一次指纹，加上换的那次');
});

test('换人、重来时找派活单：只找到这一轮的头一张，断网重试的、原样重派的不再抄一遍；普通的续接和以前一样', async (t) => {
  const { seatTask } = await (await setup(t)).mod('relay');
  const whole = '原文\n\n# 这是第 2 轮';
  const jobs = {
    first: { task: '原文', step: 1 },
    more: { parent: 'first', task: '接着改', step: 1 },
    second: { parent: 'more', task: whole, step: 2, wholeTask: true, netRetryAt: 1, retriedBy: 'net' },
    net: { parent: 'second', task: '网络断过，接着做', step: 2, wholeTask: true, netRetryCount: 1 },
    stuck: { parent: 'second', task: whole, step: 2, wholeTask: true, autoRetry: true },
    asked: { parent: 'stuck', task: '再补一句', step: 2, wholeTask: true },
    redone: { parent: 'second', task: `${whole}\n\n接着做完`, step: 2, wholeTask: true },
    sub: { substituteFor: 'stuck', task: whole, step: 2, wholeTask: true },
    subStuck: { parent: 'sub', task: whole, step: 2, wholeTask: true },
    third: { parent: 'subStuck', task: '原文\n\n# 这是第 3 轮', step: 3, wholeTask: true },
  };
  for (const [id, job] of Object.entries(jobs)) job.id = id;
  const added = (base, text) => `${base}\n\n后来追加的要求（按先后）：\n1. ${text}`;
  const found = Object.fromEntries(Object.keys(jobs).map((id) => [id, seatTask(jobs[id], (x) => jobs[x])]));
  assert.deepEqual(found, { first: '原文', more: added('原文', '接着改'), second: whole, net: whole, stuck: whole, asked: added(whole, '再补一句'),
    redone: added(whole, '接着做完'), sub: whole, subStuck: whole, third: jobs.third.task });
});
