// 验收命令表：只有 zk-check 能登记、删除、开关（lib/zk-check.mjs、lib/run-checks.mjs）
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { fixture } from './fixture.mjs';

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
  assert.deepEqual(K.projectChecks('甲'), { auto: false, commands: [] });
  bad(['--allow', '测试', '--', 'node'], /验收命令表读不懂，没有改动/);
  assert.equal(fs.readFileSync(K.checksFile(), 'utf8'), '{ 坏的');
});

test('读表时只认格式对的：开关不是 true 不算打开，名字、命令、超时不对的不算登记', async (t) => {
  const { C, K } = await setup(t);
  const good = { name: '好的', argv: ['node'], timeoutMin: 1 };
  C.ensureDirs();
  C.writeJSON(K.checksFile(), { v: 1, projects: [{ project: '甲', auto: 'on', commands: [good, null, { ...good, name: '__proto__' },
    { ...good, argv: 'node -v' }, { ...good, argv: [] }, { ...good, argv: ['node', 1] }, { ...good, timeoutMin: 0 }] }] });
  assert.deepEqual(K.projectChecks('甲'), { auto: false, commands: [good] });
  for (const project of ['乙', '', null, undefined, '__proto__', 'constructor']) assert.deepEqual(K.projectChecks(project), { auto: false, commands: [] });
});

test('外派任务里登记、删除、开关、查看都被拒绝；zk 开头的命令碰不到这张表', async (t) => {
  const { bad, K, home, zk } = await setup(t);
  for (const args of [['--allow', '测试', '--', 'node'], ['--project', '甲', '--allow', '测试', 'node'], ['--disallow', '测试'], ['--auto', 'on'], ['--auto=on'], ['--list']]) {
    bad(args, /外派任务里不能登记验收命令，也不能开关自动验收/, { env: { ZK_JOB: 'cx-1' } });
  }
  for (const args of [['check', '--auto', 'on'], ['--allow', '测试', '--', 'node'], ['zk-check', '--auto', 'on']]) assert.throws(() => zk(args));
  assert.equal(fs.existsSync(K.checksFile()), false);
  // 写表的代码只在 zk-check.mjs 里：别的文件引用它，或者自己写这张表，都算破了这条
  for (const name of fs.readdirSync(path.join(home, 'lib')).filter((n) => n.endsWith('.mjs') && n !== 'zk-check.mjs')) {
    const text = fs.readFileSync(path.join(home, 'lib', name), 'utf8');
    assert.doesNotMatch(text, /(?:import|from)\s*\(?\s*['"][^'"]*zk-check\.mjs/, name);
    if (name !== 'run-checks.mjs') assert.doesNotMatch(text, /checksFile|run-checks\.json/, name);
    else assert.doesNotMatch(text, /(?:writeJSON|writeFileSync|writeTextAtomic|appendFileSync)\(/, name);
  }
});
