import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { api, fakeGit, fixture, until, writeCommand } from './fixture.mjs';

async function setup(t) {
  const f = await fixture(t);
  const { C, project, home, env } = f;
  const git = (cwd, ...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { cwd, encoding: 'utf8' }).trim();
  git(project, 'init', '-q', '-b', 'main');
  fs.writeFileSync(path.join(project, 'a.txt'), '起点');
  git(project, 'add', '-A');
  git(project, 'commit', '-qm', '起点');
  const id = 'cx-test';
  const worktree = path.join(project, '.zk-worktrees', id);
  const branch = 'zk/' + id;
  git(project, 'worktree', 'add', '-q', '-b', branch, worktree);
  C.saveJob({ id, project: '甲', task: '改文件', mode: 'write', kind: 'codex', status: 'done', started: C.now(), repo: project, worktree, branch });
  const run = (entry, args, extraEnv) => spawnSync(process.execPath, [path.join(home, 'lib', entry + '.mjs'), ...args],
    { cwd: project, env: { ...env, ZK_SESSION: 'pm-1', ...extraEnv }, encoding: 'utf8' });
  const check = (...args) => run('zk-check', [id, ...args]);
  const adopt = (...args) => run('zk', ['adopt', id, '改文件', ...args]);
  const write = (name, text) => fs.writeFileSync(path.join(worktree, name), text);
  return { ...f, git, id, worktree, run, check, adopt, write, job: () => C.getJob(id) };
}

test('没验过、验过又改动时不采纳，人工核对或命令只对当时的内容有效，真正的暂存区不动', async (t) => {
  const { check, adopt, write, git, worktree, project, job, id } = await setup(t);
  write('a.txt', '暂存的内容');
  git(worktree, 'add', 'a.txt');
  write('a.txt', '后改的内容');
  const before = git(worktree, 'rev-parse', 'HEAD');
  const denied = adopt();
  assert.equal(denied.status, 1);
  assert.ok(denied.stderr.includes('zk-check ' + id + ' -- '));
  assert.match(denied.stderr, /还没验过/);
  assert.equal(git(worktree, 'rev-parse', 'HEAD'), before);
  assert.equal(check('--seen', '  ').status, 1);
  assert.equal(check('--seen', '看过文件，正确').status, 0);
  assert.deepEqual(job().checks.map((c) => [c.kind, c.note, c.code, c.session]), [['seen', '看过文件，正确', 0, 'pm-1']]);
  assert.equal(git(worktree, 'show', ':a.txt'), '暂存的内容');
  write('新 文件.txt', '新增');
  const afterEdit = adopt();
  assert.equal(afterEdit.status, 1);
  assert.match(afterEdit.stderr, /验过后.*变了/);
  assert.equal(git(worktree, 'status', '--porcelain').split('\n').length, 2);
  const dirtyCheck = check('--', 'node', '-e', "require('fs').writeFileSync('a.txt','改写')");
  assert.equal(dirtyCheck.status, 3);
  assert.ok(dirtyCheck.stderr.includes('a.txt'));
  assert.ok(dirtyCheck.stderr.includes('这次检查改动了副本，不算数：把产物删掉或加进 .gitignore，再验一次'));
  assert.equal(job().checks.at(-1).code, 0);
  assert.deepEqual(job().checks.at(-1).changed, ['a.txt']);
  const afterDirty = adopt();
  assert.equal(afterDirty.status, 1);
  assert.match(afterDirty.stderr, /验过后.*变了/);
  assert.equal(check('--', 'node', '-e', "if(require('fs').readFileSync('a.txt','utf8')!=='改写') process.exit(5)").status, 0);
  const accepted = adopt();
  assert.equal(accepted.status, 0, accepted.stderr);
  assert.equal(fs.readFileSync(path.join(project, '新 文件.txt'), 'utf8'), '新增');
});

test('相同内容同一条命令后来失败，旧的通过失效；保留真实输出、退出码，列表去掉末尾输出', async (t) => {
  const f = await setup(t);
  const { id, write, run, job, adopt } = f;
  write('a.txt', '改动');
  const cmd = [id, '--', 'node', '-e', 'console.log("输出".repeat(2500)); console.error("错误输出"); process.exitCode = Number(process.env.TEST_RESULT)'];
  const ok = run('zk-check', cmd, { TEST_RESULT: '0' });
  assert.equal(ok.status, 0, ok.stderr);
  assert.equal(ok.stdout, '输出'.repeat(2500) + '\n');
  assert.equal(ok.stderr, '错误输出\n');
  const bad = run('zk-check', cmd, { TEST_RESULT: '17' });
  assert.equal(bad.status, 17);
  const [a, b] = job().checks;
  assert.deepEqual([a.kind, a.code, b.code, a.tree, a.cmd], ['run', 0, 17, b.tree, b.cmd]);
  assert.ok(a.ms >= 0 && Date.parse(a.at) && a.tree);
  assert.notEqual(a.tree, f.git(f.worktree, 'rev-parse', 'HEAD^{tree}'), '刚检出后等长改写也要识别');
  assert.equal(b.tail.length, 4000);
  const failedAdopt = adopt();
  assert.equal(failedAdopt.status, 1);
  assert.match(failedAdopt.stderr, /最后一次.*没过/);
  const request = await api(f);
  const list = (await request('/api/state')).body.jobs.find((j) => j.id === id);
  assert.equal(list.checks.length, 2);
  assert.ok(list.checks.every((c) => !('tail' in c)));
  assert.deepEqual((await request('/api/jobs/' + id)).body.job.checks, [a, b]);
  assert.equal(run('zk-check', cmd, { TEST_RESULT: '0' }).status, 0);
  const accepted = adopt();
  assert.equal(accepted.status, 0, accepted.stderr);
});

test('跳过验收要有原因，采纳成功后外派任务和合并决定都能追溯', async (t) => {
  const f = await setup(t);
  const { C, adopt, write, job, id } = f;
  write('b.txt', '改动');
  for (const args of [['--unchecked'], ['--unchecked', '  '], ['--unchecked=']]) {
    const r = adopt(...args);
    assert.equal(r.status, 1);
    assert.match(r.stderr, /--unchecked.*原因/);
    assert.equal(job().unchecked, undefined);
  }
  assert.equal(adopt('--unchecked', '现场设备暂时不可用').status, 0);
  assert.equal(job().unchecked, '现场设备暂时不可用');
  const d = JSON.parse(C.readText(path.join(C.STATE, 'decisions.jsonl')));
  assert.equal(d.job, id);
  assert.match(d.why, /现场设备暂时不可用/);
  const request = await api(f);
  assert.equal((await request('/api/state')).body.jobs[0].unchecked, job().unchecked);
});

test('没改动直接清理，已提交但尚未合并的改动仍须验收；设置关闭后可以采纳', async (t) => {
  const first = await setup(t);
  assert.equal(first.adopt().status, 0);
  assert.equal(fs.existsSync(first.worktree), false);
  const f = await setup(t);
  f.write('a.txt', '已提交');
  f.git(f.worktree, 'commit', '-qam', '副本提交');
  assert.equal(f.adopt().status, 1);
  const request = await api(f);
  const { defaults } = (await request('/api/config')).body;
  assert.deepEqual([defaults.adopt.requireCheck, defaults.guard.enabled], [true, true]);
  assert.equal((await request('/api/config', 'POST', { 'adopt.requireCheck': 'false' })).code, 400);
  assert.equal((await request('/api/config', 'POST', { 'adopt.requireCheck': false, guard: { enabled: false } })).code, 200);
  assert.equal(f.adopt().status, 0);
});

test('验收、收下时对着副本跑的 git，每一条都关掉了钩子和 fsmonitor', async (t) => {
  const { root, write, run, id } = await setup(t);
  const [bin, log] = ['fake-bin', 'git.log'].map((name) => path.join(root, name));
  fs.mkdirSync(bin);
  const env = fakeGit(bin, `if (process.cwd().includes('.zk-worktrees')) fs.appendFileSync(${JSON.stringify(log)}, args.join(' ') + '\\n');`);
  write('a.txt', '改了');
  for (const [entry, args] of [['zk-check', [id, '--', 'node', '-e', '0']], ['zk', ['adopt', id, '改文件']]]) {
    const r = run(entry, args, env);
    assert.equal(r.status, 0, r.stderr);
  }
  const calls = fs.readFileSync(log, 'utf8').trim().split('\n');
  for (const what of ['read-tree HEAD', 'add -A', 'status --porcelain', 'commit -m 改文件']) assert.ok(calls.some((c) => c.includes(what)), `没记到 ${what}，这条查得不对`);
  assert.deepEqual(calls.filter((c) => !c.includes('core.fsmonitor=false') || !c.includes('core.hooksPath=')), []);
});

test('收下时用户自己装的钩子照跑；钩子文件夹在副本里的，写代码的改得到，不跑', async (t) => {
  for (const [where, runs] of [['仓库里的', true], ['外面的', true], ['副本里的', false]]) {
    const { project, worktree, root, git, check, adopt } = await setup(t);
    const mark = path.join(root, '跑过了');
    const dir = { 仓库里的: path.join(project, '.git', 'hooks'), 外面的: path.join(root, '钩子'), 副本里的: path.join(worktree, '.husky') }[where];
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'pre-commit'), `#!/bin/sh\necho 1 > '${mark.replaceAll('\\', '/')}'\n`, { mode: 0o755 });
    if (where !== '仓库里的') git(project, 'config', 'core.hooksPath', where === '外面的' ? dir : '.husky');
    fs.writeFileSync(path.join(worktree, 'a.txt'), '改了');
    assert.equal(check('--seen', '看过').status, 0);
    const r = adopt();
    assert.deepEqual([r.status, fs.existsSync(mark)], [0, runs], where + r.stderr);
  }
});

test('zk check 只能提示，外派不能验收；超时、启动失败、最多留 20 条', async (t) => {
  const { C, home, env, project, run, check, job, write, id, adopt } = await setup(t);
  write('a.txt', '改动');
  const args = [id, '--', 'node', '-e', 'console.log(42)'];
  assert.match(run('zk', ['check', ...args]).stderr, /zk-check/);
  assert.equal(run('zk-check', args, { ZK_JOB: id }).status, 1);
  assert.equal(job().checks, undefined);
  for (const platform of ['win', 'mac']) {
    const allow = C.buildProjectSettings({}, { platform }).permissions.allow;
    assert.ok(!allow.some((rule) => rule.includes('zk-check')));
  }
  if (process.platform !== 'win32') {
    const r = spawnSync(path.join(home, 'bin/zk-check'), args, { cwd: project, env, encoding: 'utf8' });
    assert.equal(r.stdout, '42\n');
  }
  C.updateJob(id, { checks: Array.from({ length: 20 }, (_, i) => ({ kind: 'seen', note: String(i), tree: 'old' })) });
  assert.equal(check('--timeout', '0', '--', 'node').status, 1);
  assert.equal(check('--timeout=0', '--', 'node').status, 1);
  assert.equal(check('--timeout', '0.01', '--', 'node', '-e', 'setTimeout(()=>{},30000)').status, 124);
  assert.equal(check('--', 'no-such-zk-command').status, 127);
  const checks = job().checks;
  assert.equal(checks.length, 20);
  assert.equal(checks[0].note, '2');
  assert.deepEqual(checks.slice(-2).map((c) => c.code), [124, 127]);
  assert.equal(adopt().status, 1);
  assert.equal(check('--seen=人工确认无误').status, 0);
  assert.equal(job().checks.at(-1).note, '人工确认无误');
});

test('新派出的写代码单带空 checks 数组，旧任务不含 checks 字段', async (t) => {
  const f = await setup(t);
  const { C, home, project, id } = f;
  const fakeCodex = writeCommand(path.join(home, 'fake-codex.mjs'), [
    "const fs = require('node:fs');",
    "fs.writeFileSync('b.txt', 'hello');",
    "console.log(JSON.stringify({ type: 'thread.started', thread_id: 't1' }));",
  ].join('\n'));
  f.config({ codex: { command: fakeCodex } });
  const newId = f.zk(['codex', 'write', project, '新建 b.txt']).match(/工单号：(\S+)/)[1];
  assert.equal(await until(() => C.getJob(newId)?.status !== 'running' && C.getJob(newId)?.status, 8000), 'done');
  assert.deepEqual(C.getJob(newId).checks, []);
  const request = await api(f);
  const { jobs } = (await request('/api/state')).body;
  const oldItem = jobs.find((j) => j.id === id);
  const newItem = jobs.find((j) => j.id === newId);
  assert.equal(Object.hasOwn(oldItem, 'checks'), false);
  assert.deepEqual(newItem.checks, []);
});

test('zk-check 可省略 --，未知选项与空 --seen 仍报用法', async (t) => {
  const { check, write, adopt, job } = await setup(t);
  write('a.txt', '改动');
  const r1 = check('node', '-e', 'console.log(101)');
  assert.equal(r1.status, 0, r1.stderr);
  assert.equal(r1.stdout, '101\n');
  const r2 = check('--timeout', '5', 'node', '-e', 'console.log(102)');
  assert.equal(r2.status, 0, r2.stderr);
  assert.equal(r2.stdout, '102\n');
  const r3 = check('--timeout=5', 'node', '-e', 'console.log(103)');
  assert.equal(r3.status, 0, r3.stderr);
  assert.equal(r3.stdout, '103\n');
  assert.equal(job().checks.length, 3);
  assert.equal(check('--unknown', 'node', '-e', '1').status, 1);
  assert.equal(check('--seen').status, 1);
  assert.equal(check('--seen=').status, 1);
  assert.equal(check('--').status, 1);
  assert.equal(adopt().status, 0);
});

test('检查改动副本时记录 changed（最多 20 个、中文不转义）且 /api/state 带该字段；命令本身失败时保留原退出码；新建项目 .gitignore 含常见产物', async (t) => {
  const f = await setup(t);
  const { C, check, write, job, id, adopt } = f;
  write('a.txt', '改动');

  // 生成 25 个文件（含中文名），命令退出 0 -> zk-check 退出 3、changed 截断到 20 个且中文原样记录
  const gen = "const fs=require('node:fs'); fs.writeFileSync('00_产物.tmp','x'); for(let i=1;i<=24;i++) fs.writeFileSync('out_'+String(i).padStart(2,'0')+'.tmp','x');";
  const r0 = check('--', 'node', '-e', gen);
  assert.equal(r0.status, 3);
  assert.ok(r0.stderr.includes('这次检查改动了副本，不算数：把产物删掉或加进 .gitignore，再验一次'));
  const c0 = job().checks.at(-1);
  assert.equal(c0.code, 0);
  assert.equal(c0.changed.length, 20);
  assert.equal(c0.changed[0], '00_产物.tmp');
  assert.ok(c0.changed.every((name) => !/\\[0-7]{3}/.test(name)), '中文文件名不应八进制转义');

  // /api/state 带 changed 字段
  const request = await api(f);
  const stateJob = (await request('/api/state')).body.jobs.find((j) => j.id === id);
  assert.deepEqual(stateJob.checks.at(-1).changed, c0.changed);

  // 命令本身退出非 0 且改动了文件：保留原退出码 7，仍记 changed
  const rFail = check('--', 'node', '-e', "require('fs').writeFileSync('中文产物.log','bad'); process.exit(7);");
  assert.equal(rFail.status, 7);
  const cFail = job().checks.at(-1);
  assert.equal(cFail.code, 7);
  assert.deepEqual(cFail.changed, ['中文产物.log']);
  assert.equal(adopt().status, 1);

  // 新建项目的 .gitignore 包含 __pycache__/、*.pyc、coverage/、.pytest_cache/
  const created = C.createProject('新建测试项目', 'code', '测试 gitignore');
  const ignoreText = fs.readFileSync(path.join(created.dir, '.gitignore'), 'utf8');
  for (const line of ['__pycache__/', '*.pyc', 'coverage/', '.pytest_cache/']) {
    assert.ok(ignoreText.split(/\r?\n/).includes(line), `.gitignore 应包含 ${line}`);
  }
});

test('zk-check 收到 SIGINT 后停掉子进程树并退出，不记成通过', {
  skip: process.platform === 'win32' ? 'Windows 不支持跨进程发 SIGINT' : false,
}, async (t) => {
  const { home, env, project, write, id, job } = await setup(t);
  write('a.txt', '改动');
  const pidFile = path.join(project, 'child-pids.json');
  const script = [
    "const fs = require('node:fs');",
    "const { spawn } = require('node:child_process');",
    "const grand = spawn(process.execPath, ['-e', 'setInterval(() => {}, 10000)'], { stdio: 'ignore' });",
    `fs.writeFileSync(${JSON.stringify(pidFile)}, JSON.stringify({ child: process.pid, grand: grand.pid }));`,
    'setInterval(() => {}, 10000);',
  ].join(' ');
  const proc = spawn(process.execPath, [path.join(home, 'lib', 'zk-check.mjs'), id, '--', process.execPath, '-e', script], {
    cwd: project,
    env: { ...env, ZK_SESSION: 'pm-1' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const alive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };
  t.after(() => {
    try { proc.kill('SIGKILL'); } catch {}
    try {
      const p = JSON.parse(fs.readFileSync(pidFile, 'utf8'));
      for (const pid of [p.grand, p.child]) { try { process.kill(pid, 'SIGKILL'); } catch {} }
    } catch {}
  });
  const pids = await until(() => {
    try { return JSON.parse(fs.readFileSync(pidFile, 'utf8')); } catch { return null; }
  }, 5000);
  assert.ok(pids?.child > 0 && pids?.grand > 0, '子进程与孙进程应在 5 秒内启动');
  assert.equal(alive(pids.child), true);
  assert.equal(alive(pids.grand), true);
  proc.kill('SIGINT');
  const [code] = await once(proc, 'close');
  assert.notEqual(code, 0);
  assert.equal(await until(() => !alive(pids.child) && !alive(pids.grand), 3000), true, '子进程和孙进程都应已停止');
  assert.equal(job().checks, undefined, '被中断的验收不能记成通过');
});

test('zk-check 命令退出 0 但留下占着输出的后台进程时，1 秒内收尾返回 0 并停掉残留进程', async (t) => {
  const { home, env, project, write, id, job, adopt } = await setup(t);
  write('a.txt', '改动');
  const pidFile = path.join(project, 'stray-pid.txt');
  const script = [
    "const fs = require('node:fs');",
    "const { spawn } = require('node:child_process');",
    "const stray = spawn(process.execPath, ['-e', 'setInterval(() => {}, 10000)'], { stdio: ['ignore', 'inherit', 'inherit'] });",
    `fs.writeFileSync(${JSON.stringify(pidFile)}, String(stray.pid));`,
    "fs.writeSync(1, 'main-done\\n');",
    'process.exit(0);',
  ].join(' ');
  const t0 = Date.now();
  const proc = spawn(process.execPath, [path.join(home, 'lib', 'zk-check.mjs'), id, '--', process.execPath, '-e', script], {
    cwd: project,
    env: { ...env, ZK_SESSION: 'pm-1' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let stdout = '';
  proc.stdout.setEncoding('utf8').on('data', (s) => { stdout += s; });
  t.after(() => {
    try { proc.kill('SIGKILL'); } catch {}
    try {
      const pid = Number(fs.readFileSync(pidFile, 'utf8').trim());
      if (pid > 0) process.kill(pid, 'SIGKILL');
    } catch {}
  });
  const [code] = await once(proc, 'close');
  const elapsed = Date.now() - t0;
  assert.equal(code, 0);
  assert.ok(stdout.includes('main-done'));
  assert.ok(elapsed < 6000, `应在收尾上限后很快返回，实际耗时 ${elapsed}ms`);
  assert.equal(job().checks.at(-1).code, 0);
  if (process.platform !== 'win32') {
    const strayPid = Number(fs.readFileSync(pidFile, 'utf8').trim());
    const alive = () => { try { process.kill(strayPid, 0); return true; } catch { return false; } };
    assert.equal(await until(() => !alive(), 3000), true, '残留后台进程应被 killTree 停掉');
  }
  assert.equal(adopt().status, 0);
});

test('.gitattributes 声明 text 而历史提交里存的是 CRLF 时，验收后仍能正常采纳', async (t) => {
  const f = await fixture(t);
  const { C, project, home, env } = f;
  const git = (cwd, ...args) => execFileSync('git', ['-c', 'core.autocrlf=false', '-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { cwd, encoding: 'utf8' });
  git(project, 'init', '-q', '-b', 'main');
  fs.writeFileSync(path.join(project, 'crlf.txt'), 'first\r\nsecond\r\n');
  git(project, 'add', 'crlf.txt');
  git(project, 'commit', '-qm', '提交 CRLF 文件');
  fs.writeFileSync(path.join(project, '.gitattributes'), '*.txt text\n');
  git(project, 'add', '.gitattributes');
  git(project, 'commit', '-qm', '加上 text 属性但不重写历史 CRLF');
  assert.ok(git(project, 'show', 'HEAD:crlf.txt').includes('\r\n'), '历史提交里应仍存着 CRLF');

  const id = 'cx-crlf';
  const worktree = path.join(project, '.zk-worktrees', id);
  const branch = 'zk/' + id;
  git(project, 'worktree', 'add', '-q', '-b', branch, worktree);
  // 让副本索引时间戳晚于 crlf.txt，避开 racy-git，确保真提交跳过 crlf.txt、分支树与 checkTree 不同
  const indexFile = path.resolve(worktree, git(worktree, 'rev-parse', '--git-path', 'index').trim());
  const future = new Date(Date.now() + 5000);
  fs.utimesSync(indexFile, future, future);
  assert.notEqual(C.checkTree(worktree), git(worktree, 'rev-parse', 'HEAD^{tree}').trim(), '临时索引应与历史 CRLF 树不同');

  fs.writeFileSync(path.join(worktree, 'b.txt'), '新改动\n');
  C.saveJob({ id, project: '甲', task: 'CRLF 仓库改动', mode: 'write', kind: 'codex', status: 'done', started: C.now(), repo: project, worktree, branch, checks: [] });
  const run = (entry, args) => spawnSync(process.execPath, [path.join(home, 'lib', entry + '.mjs'), ...args],
    { cwd: project, env: { ...env, ZK_SESSION: 'pm-1' }, encoding: 'utf8' });

  const checked = run('zk-check', [id, '--', process.execPath, '-e', 'process.exit(0)']);
  assert.equal(checked.status, 0, checked.stderr);
  assert.equal(C.getJob(id).checks.at(-1).changed, undefined);

  const accepted = run('zk', ['adopt', id, 'CRLF 仓库改动']);
  assert.equal(accepted.status, 0, accepted.stderr);
  assert.equal(fs.readFileSync(path.join(project, 'b.txt'), 'utf8').replace(/\r\n/g, '\n'), '新改动\n');
});
