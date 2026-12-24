// 验收命令表：只有 zk-check 能登记、删除（lib/zk-check.mjs、lib/check-switch.mjs），「写代码的自己跑测试」页面上也能开关；
// zk 开头的命令只能读（lib/run-checks.mjs）
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { shieldKind } from '../lib/shield.mjs';
import { api, fixture, trapRepo } from './fixture.mjs';

async function setup(t) {
  const f = await fixture(t);
  fs.mkdirSync(path.join(f.root, '乙'));
  const zkCheck = (args, { cwd = f.project, env } = {}) =>
    spawnSync(process.execPath, [path.join(f.home, 'lib/zk-check.mjs'), ...args], { cwd, env: { ...f.env, ...env }, encoding: 'utf8' });
  const ok = (...args) => {
    const r = zkCheck(args);
    assert.equal(r.status, 0, args.join(' ') + '\n' + r.stderr);
    return r.stdout;
  };
  const bad = (args, message, opts) => {
    const r = zkCheck(args, opts);
    assert.equal(r.status, 1, args.join(' ') + '\n' + r.stdout);
    assert.match(r.stderr, message, args.join(' '));
  };
  const K = await import(pathToFileURL(path.join(f.home, 'lib/run-checks.mjs')));
  return { ...f, zkCheck, ok, bad, K, table: () => JSON.parse(fs.readFileSync(K.checksFile(), 'utf8')) };
}

test('登记、重名换掉、删除、开关：按项目分开记，命令存成数组，默认不自动跑', async (t) => {
  const { ok, K, table } = await setup(t);
  const out = ok('--allow', '测试', '--timeout', '20', '--', 'node', '--test', '带 空格.mjs');
  assert.match(out, /已登记到「甲」：测试 = node --test '带 空格\.mjs'（最多跑 20 分钟）/);
  assert.match(out, /自动验收：关着/);
  const [row] = table().projects;
  assert.deepEqual([table().v, row.project, row.auto, row.commands.map(({ at, ...c }) => c)],
    [1, '甲', false, [{ name: '测试', argv: ['node', '--test', '带 空格.mjs'], timeoutMin: 20 }]]);
  assert.equal(K.projectChecks('甲').auto, false);

  // 重名换掉，说明换掉了什么。选项先后不限，值可以用等号，「--」可以省
  const again = ok('--timeout=5', '--allow=测试', 'npm', 'test', '--', '--watch');
  assert.match(again, /测试 = npm test -- --watch（最多跑 5 分钟）\n换掉了原来的「测试」：node --test '带 空格\.mjs'/);
  assert.deepEqual(K.projectChecks('甲').commands.map((c) => [c.name, c.argv, c.timeoutMin]), [['测试', ['npm', 'test', '--', '--watch'], 5]]);
  ok('--allow', '检查', 'node', '-v');
  assert.equal(K.projectChecks('甲').commands.at(-1).timeoutMin, 15);

  // 别的项目看不到，开关也各管各的
  ok('--allow', '测试', '--project', '乙', '--', 'node', 'b.mjs');
  assert.match(ok('--auto', 'on', '--project', '乙'), /「乙」的自动验收：开着/);
  assert.deepEqual([K.projectChecks('甲').auto, K.projectChecks('乙').auto], [false, true]);
  assert.deepEqual(K.projectChecks('乙').commands.map((c) => c.argv), [['node', 'b.mjs']]);
  assert.match(ok('--list'), /「甲」登记的验收命令：\n {2}测试 = npm test -- --watch（最多跑 5 分钟）\n {2}检查 = node -v/);

  ok('--auto', 'on');
  assert.match(ok('--disallow', '测试'), /已从「甲」删掉「测试」/);
  assert.deepEqual([K.projectChecks('甲').auto, K.projectChecks('甲').commands.map((c) => c.name)], [true, ['检查']]);
  ok('--auto', 'off');
  assert.equal(K.projectChecks('甲').auto, false);
});

test('登记成不加保护的：打印里说清，--list 看得到；重名换掉时照这次写的来，不沿用以前的', async (t) => {
  const { ok, bad, K, table } = await setup(t);
  const command = () => table().projects[0].commands[0];
  assert.match(ok('--allow', '测试', '--unprotected', '--', 'node', 'a.mjs'), /测试 = node a\.mjs（最多跑 15 分钟，不加保护）\n这一条/);
  assert.deepEqual([command().open, command().argv], [true, ['node', 'a.mjs']], '「--」不能当成 --unprotected 的值');
  assert.match(ok('--list'), /测试 = node a\.mjs（最多跑 15 分钟，不加保护）/);
  const again = ok('--allow', '测试', '--', 'node', 'a.mjs');
  assert.match(again, /（最多跑 15 分钟）\n换掉了原来的「测试」：node a\.mjs（不加保护）/);
  assert.equal('open' in command(), false);
  ok('--unprotected', '--allow', '测试', 'node', 'b.mjs');
  assert.deepEqual([command().open, command().argv], [true, ['node', 'b.mjs']], '写在前面、省掉「--」也一样');

  for (const args of [['--allow', '测试', '--unprotected=off', '--', 'node'], ['--auto', 'on', '--unprotected'], ['--list', '--unprotected'], ['--disallow', '测试', '--unprotected']]) {
    bad(args, /zk-check --allow <名字>/);
  }
  assert.equal(K.projectChecks('甲').auto, false);
});

test('写代码的自己跑测试：默认关着，打开时自动验收也一起打开；自动验收关了就不算数；没有保护的电脑上要多说一句才打得开', async (t) => {
  const { ok, bad, K, table } = await setup(t);
  const flags = () => { const { auto, self } = K.projectChecks('甲'); return [auto, self]; };
  const names = (kind) => K.selfChecks('甲', kind).map((c) => c.name);
  ok('--allow', '测试', '--', 'node');
  ok('--allow', '要上网', '--unprotected', '--', 'node');
  ok('--auto', 'on');
  assert.deepEqual([flags(), names('mac'), names('none')], [[true, false], [], []], '已经打开自动验收的，不会自己带上');
  assert.match(ok('--list'), /写代码的自己跑测试：关着/);
  ok('--auto', 'off');

  if (shieldKind() === 'none') {
    bad(['--self', 'on'], /这台电脑上没有保护：AI 刚写的代码会直接在你电脑上跑，能动你的文件、能上网。[^]*--unprotected/);
    assert.deepEqual(flags(), [false, false]);
  }
  const none = shieldKind() === 'none';
  assert.match(ok('--self', 'on', ...(none ? ['--unprotected'] : [])), /「甲」的写代码的自己跑测试：开着[^]*自动验收也一起打开了/);
  assert.deepEqual([flags(), names('mac'), names('none')], [[true, true], ['测试'], none ? ['测试', '要上网'] : []],
    '有保护的电脑上，不加保护的那条不给它跑；没有保护的，没明说过愿意就不算打开');
  assert.match(ok('--list'), /写代码的自己跑测试：开着[^]*保护：/);

  ok('--auto', 'off');
  assert.deepEqual([flags(), names('mac')], [[false, false], []]);
  ok('--auto', 'on');
  assert.match(ok('--self', 'off'), /写代码的自己跑测试：关着/);
  assert.deepEqual([flags(), 'self' in table().projects[0]], [[true, false], false], '关掉它，自动验收不跟着关');
  bad(['--self', '开'], /写 on 或 off/);
  bad(['--self', 'on', '--timeout', '5'], /zk-check --allow <名字>/);
});

test('没有保护的电脑上，用户明说过愿意才另记一笔 bare；关掉、换到有保护的电脑上重新打开，都一起清掉', async (t) => {
  const { home, ok, K, table } = await setup(t);
  const { NoShieldError, switchSelf } = await import(pathToFileURL(path.join(home, 'lib/check-switch.mjs')));
  ok('--allow', '测试', '--', 'node');
  // 表里那一行记了什么；没有保护的、有保护的电脑上各算不算打开
  const now = () => {
    const { auto, self, bare } = table().projects[0];
    return [[auto, self, bare], ['none', 'mac'].map((kind) => K.projectChecks('甲', kind).self), ['none', 'mac'].map((kind) => K.selfChecks('甲', kind).length)];
  };
  assert.throws(() => switchSelf('甲', true, { kind: 'none' }), NoShieldError);
  assert.deepEqual(now(), [[false, undefined, undefined], [false, false], [0, 0]]);
  switchSelf('甲', true, { kind: 'none', unprotected: true });
  assert.deepEqual(now(), [[true, true, true], [true, true], [1, 1]]);
  switchSelf('甲', true, { kind: 'mac', unprotected: true });
  assert.deepEqual(now(), [[true, true, undefined], [false, true], [0, 1]], '在有保护的电脑上说的不算');
  switchSelf('甲', true, { kind: 'none', unprotected: true });
  switchSelf('甲', false, { kind: 'none' });
  assert.deepEqual(now(), [[true, undefined, undefined], [false, false], [0, 0]]);
});

test('页面上的开关：只能开和关，登记不了命令；没登记过命令的打不开；没有保护的先问一声', async (t) => {
  const f = await setup(t);
  const request = await api(f);
  const send = (body, opts) => request('/api/projects/self-check', 'POST', body, opts);
  const shield = shieldKind();
  const more = shield === 'none' ? { unprotected: true } : {};
  const file = f.K.checksFile();

  assert.equal((await send({ project: '甲', on: true, ...more }, { withToken: false })).code, 403);
  for (const project of ['没有的', '', undefined, ['甲']]) assert.equal((await send({ project, on: true, ...more })).code, 404);
  const none = await send({ project: '甲', on: true, ...more });
  assert.equal(none.code, 409);
  assert.match(none.body.error, /还没登记过验收命令/);
  assert.equal(none.body.needOk, undefined);
  assert.equal(fs.existsSync(file), false);

  f.ok('--allow', '测试', '--', 'node');
  f.ok('--allow', '要上网', '--unprotected', '--', 'node');
  const before = f.table().projects[0].commands;
  for (const on of ['on', 1, undefined]) assert.equal((await send({ project: '甲', on, ...more })).code, 400);
  if (shield === 'none') {
    for (const unprotected of [undefined, 'true', 1]) {
      const asked = await send({ project: '甲', on: true, unprotected });
      assert.deepEqual([asked.code, asked.body.needOk], [409, true]);
      assert.match(asked.body.error, /没有保护/);
    }
  }
  const seen = { auto: true, names: ['测试', '要上网'], shield, open: ['要上网'] };
  const opened = await send({ project: '甲', on: true, ...more, commands: [{ name: '坏的', argv: ['node'], timeoutMin: 1 }], allow: '坏的' });
  assert.deepEqual([opened.code, opened.body], [200, { ok: true, checks: { ...seen, self: true } }]);
  assert.deepEqual(f.table().projects.map((p) => [p.project, p.commands]), [['甲', before]], '夹带的命令不收');
  const closed = await send({ project: '甲', on: false });
  assert.deepEqual([closed.code, closed.body], [200, { ok: true, checks: { ...seen, self: false } }]);

  process.env.ZK_JOB = 'cx-1';
  t.after(() => { delete process.env.ZK_JOB; });
  assert.equal((await send({ project: '甲', on: true, ...more })).code, 403);
  assert.equal(f.K.projectChecks('甲').self, false);
});

test('写错的都报错、不改表：名字、超时、动作不止一个、认不出项目、没有命令', async (t) => {
  const { root, ok, bad, K } = await setup(t);
  for (const name of ['', '-x', '有 空格', 'a/b', '../a', '__proto__', '长'.repeat(41)]) bad(['--allow=' + name, '--', 'node'], /名字用字母、数字或中文开头/);
  for (const min of ['0', '-1', '很久']) bad(['--allow', '测试', '--timeout', min, '--', 'node'], /--timeout 要填有效的正数/);
  for (const args of [['--allow', '测试'], ['--allow', '测试', '--'], ['--allow', '测试', '--disallow', '测试', '--', 'node'], ['--auto', 'on', 'node'],
    ['--list', '--timeout', '5'], ['--timeout', '5', 'node'], ['--allow', '测试', '--allow', '别的', 'node'], ['--allow', '测试', '--force', 'node']]) {
    bad(args, /zk-check --allow <名字>/);
  }
  bad(['--auto', '开'], /写 on 或 off/);
  bad(['--allow', '测试', '--project', '没有这个', '--', 'node'], /认不出项目「没有这个」/);
  bad(['--list'], /不在已接上的项目里/, { cwd: root });
  bad(['--disallow', '测试'], /没登记过「测试」/);
  assert.equal(fs.existsSync(K.checksFile()), false);

  // 表读不懂：当成没登记、不自动跑，也不去覆盖它
  ok('--allow', '测试', '--', 'node');
  ok('--auto', 'on');
  fs.writeFileSync(K.checksFile(), '{ 坏的');
  assert.deepEqual(K.projectChecks('甲'), { auto: false, self: false, commands: [] });
  bad(['--allow', '测试', '--', 'node'], /验收命令表读不懂，没有改动/);
  assert.equal(fs.readFileSync(K.checksFile(), 'utf8'), '{ 坏的');
});

test('读表时只认格式对的：开关不是 true 不算打开，名字、命令、超时不对的不算登记', async (t) => {
  const { C, K } = await setup(t);
  const good = { name: '好的', argv: ['node'], timeoutMin: 1 };
  C.ensureDirs();
  C.writeJSON(K.checksFile(), { v: 1, projects: [{ project: '甲', auto: 'on', commands: [good, null, { ...good, name: '__proto__' },
    { ...good, argv: 'node -v' }, { ...good, argv: [] }, { ...good, argv: ['node', 1] }, { ...good, timeoutMin: 0 }] }] });
  assert.deepEqual(K.projectChecks('甲'), { auto: false, self: false, commands: [good] });
  for (const project of ['乙', '', null, undefined, '__proto__', 'constructor']) assert.deepEqual(K.projectChecks(project), { auto: false, self: false, commands: [] });
  // self 只认明明白白的 true，自动验收没开着也不算；不加保护也只认 true
  for (const [auto, self, want] of [[true, true, true], [true, 'on', false], [true, 1, false], [true, undefined, false], ['on', true, false], [undefined, true, false]]) {
    C.writeJSON(K.checksFile(), { v: 1, projects: [{ project: '甲', auto, self, commands: [{ ...good, open: 'yes' }] }] });
    assert.deepEqual([K.projectChecks('甲', 'mac').self, K.selfChecks('甲', 'mac').length], [want, want ? 1 : 0], `${auto} ${self}`);
  }
  // 没有保护的电脑上另要一个 bare，也只认 true
  for (const [bare, want] of [[true, true], ['on', false], [1, false], [undefined, false]]) {
    C.writeJSON(K.checksFile(), { v: 1, projects: [{ project: '甲', auto: true, self: true, bare, commands: [good] }] });
    assert.deepEqual([K.projectChecks('甲', 'none').self, K.selfChecks('甲', 'none').length], [want, want ? 1 : 0], String(bare));
  }
});

test('跑完清掉新冒出来的 Git 仓库：只删里面的 .git，套着的也清；跑之前就有的、不顺着快捷方式去删外面的', async (t) => {
  const { root, project, C, K } = await setup(t);
  const git = (cwd, ...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { cwd, encoding: 'utf8' });
  const worktree = path.join(project, C.WORKTREE_DIR, 'cx-1');
  git(project, 'init', '-q');
  fs.writeFileSync(path.join(project, '.gitignore'), '盖住的/\n');
  git(project, 'add', '-A');
  git(project, 'commit', '-qm', '起点');
  git(project, 'worktree', 'add', '-q', '-b', 'zk/cx-1', worktree);
  const at = (...names) => path.join(worktree, ...names);
  const trap = (dir) => trapRepo(dir, path.join(root, '执行了'));
  const has = (...dirs) => dirs.map((dir) => fs.existsSync(path.join(dir, '.git')));

  assert.deepEqual(K.sweeper(worktree)(), []);
  trap(at('原来的'));
  trap(at('盖住的', '也是原来的'));
  const sweep = K.sweeper(worktree);
  trap(at('新的 仓库'));
  trap(at('新的 仓库', '套着的'));
  trap(path.join(root, '外面的'));
  if (process.platform !== 'win32') fs.symlinkSync(path.join(root, '外面的'), at('快捷方式'));
  fs.writeFileSync(at('.gitignore'), ''); // 原来盖住的露出来了，也不算新的
  assert.deepEqual(sweep().sort(), ['新的 仓库/.git', '新的 仓库/套着的/.git']);
  assert.deepEqual(has(at('新的 仓库'), at('新的 仓库', '套着的'), at('原来的'), at('盖住的', '也是原来的'), path.join(root, '外面的')), [false, false, true, true, true]);
  assert.equal(fs.existsSync(at('新的 仓库', '套着的', 'x.txt')), true, '别的文件要留着');

  // 跑之前就有的还在，照旧不跑 git
  assert.throws(() => C.checkTree(worktree), C.NESTED_RE);
  for (const dir of [at('原来的'), at('盖住的', '也是原来的')]) fs.rmSync(path.join(dir, '.git'), { recursive: true, force: true, maxRetries: 5 });
  assert.ok(C.checkTree(worktree));
  assert.equal(fs.existsSync(path.join(root, '执行了')), false);
});

test('外派任务里登记、删除、开关、查看都被拒绝；zk 开头的命令碰不到这张表', async (t) => {
  const { bad, K, zk } = await setup(t);
  for (const args of [['--allow', '测试', '--', 'node'], ['--project', '甲', '--allow', '测试', 'node'], ['--disallow', '测试'], ['--auto', 'on'], ['--auto=on'], ['--list'],
    ['--self', 'on'], ['--self=on', '--unprotected'], ['--unprotected', '--self', 'on'], ['--unprotected', '--allow', '测试', 'node']]) {
    bad(args, /外派任务里不能登记验收命令，也不能开关自动验收/, { env: { ZK_JOB: 'cx-1' } });
  }
  for (const args of [['check', '--auto', 'on'], ['--allow', '测试', '--', 'node'], ['zk-check', '--auto', 'on']]) assert.throws(() => zk(args));
  assert.equal(fs.existsSync(K.checksFile()), false);
  // 写表的代码只在 check-switch.mjs 里，只许 zk-check.mjs（和 app/server.mjs）引用：别的文件引用它们，或者自己写这张表，都算破了这条
  // 看的是仓库里的全部文件，临时环境里只复制了一部分
  const lib = fileURLToPath(new URL('../lib', import.meta.url));
  const read = (name) => fs.readFileSync(path.join(lib, name), 'utf8');
  for (const name of fs.readdirSync(lib).filter((n) => n.endsWith('.mjs') && n !== 'zk-check.mjs')) {
    const text = read(name);
    assert.doesNotMatch(text, /(?:import|from)\s*\(?\s*['"][^'"]*(?:zk-check|check-switch)\.mjs/, name);
    if (!['run-checks.mjs', 'check-switch.mjs'].includes(name)) assert.doesNotMatch(text, /checksFile|run-checks\.json/, name);
    if (name === 'run-checks.mjs') assert.doesNotMatch(text, /(?:writeJSON|writeFileSync|writeTextAtomic|appendFileSync)\(/, name);
  }
  // 换个写法引用也算：从 zk.mjs 顺着 import（静态的、动态的）走，走得到的文件里不能有它
  const seen = new Set();
  const walk = (name) => {
    if (seen.has(name)) return;
    seen.add(name);
    for (const [, file] of read(name).matchAll(/\b(?:from|import)\s*\(?\s*['"`]\.\/([\w-]+\.mjs)['"`]/g)) walk(file);
  };
  walk('zk.mjs');
  for (const name of ['formation-run.mjs', 'match.mjs', 'run-checks.mjs', 'shield.mjs']) assert.ok(seen.has(name), `没走到 ${name}，这条查得不对`);
  for (const name of ['check-switch.mjs', 'zk-check.mjs']) assert.equal(seen.has(name), false, name);
});
