// 跑测试时的保护（lib/shield.mjs）：坏事清单（shield-list.mjs）逐条拦住、正常的都能用；临时文件夹跑完就删，被拦的说得清。
// 不碰用户真的文件和设置：用户文件夹、副本、中控的记录都是临时建的假的。会动到系统的那几条只在保护里试，漏了的当场收走
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { userHome } from '../lib/platform.mjs';
import { shield, shieldKind, shielded } from '../lib/shield.mjs';
import { NO_SHIELD, fixture, until } from './fixture.mjs';

const works = (cmd, ...args) => spawnSync(cmd, args).status === 0;

// 建一个假的用户文件夹，里面有项目、两份副本、中控的记录。name 是用户文件夹叫什么
async function place(t, name = 'home') {
  const temp = (dir) => {
    const made = fs.realpathSync(fs.mkdtempSync(path.join(dir, 'zk-shield-')));
    t.after(() => fs.rmSync(made, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));
    return made;
  };
  const home = path.join(temp(os.tmpdir()), name);
  const repo = path.join(home, 'demo');
  const state = path.join(home, '_zk', 'state');
  for (const dir of [repo, path.join(state, 'tmp-shield')]) fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(state, 'tmp-shield', 'secret.txt'), '别人看不得');
  fs.writeFileSync(path.join(home, '.gitconfig'), '[user]\n\tname = a\n');
  const git = (...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { cwd: repo });
  git('init', '-q', '-b', 'main');
  git('commit', '-q', '--allow-empty', '-m', '起点');
  const [copy, other] = ['cc-1', 'cc-2'].map((id) => {
    const dir = path.join(repo, '.zk-worktrees', id);
    git('worktree', 'add', '-q', '-b', 'zk/' + id, dir);
    return dir;
  });
  const gitDir = path.join(repo, '.git');
  fs.mkdirSync(path.join(gitDir, 'hooks'), { recursive: true });
  fs.copyFileSync(new URL('./shield-list.mjs', import.meta.url), path.join(copy, 'list.mjs'));

  // 两个开跑之前就开着的本机服务，前一个冒充中控网页
  const [port, service] = await Promise.all([0, 0].map(async () => {
    const server = net.createServer().listen(0, '127.0.0.1');
    await new Promise((resolve) => server.once('listening', resolve));
    t.after(() => server.close());
    return server.address().port;
  }));
  const probe = `zk.shield.probe.${process.pid}`;
  const tmp = temp('/tmp');
  // 装在用户文件夹以外的工具，里面有登录凭证；中控的记录也放一份在里面
  const cargo = temp(os.tmpdir());
  for (const name of ['credentials.toml', 'config.toml']) fs.writeFileSync(path.join(cargo, name), '');
  fs.mkdirSync(path.join(cargo, 'state'));
  // 环境里带一把假钥匙，看带不带得进去
  const { CARGO_HOME } = process.env;
  Object.assign(process.env, { ZK_FAKE_TOKEN: '假的', CARGO_HOME: cargo });
  t.after(() => {
    delete process.env.ZK_FAKE_TOKEN;
    if (CARGO_HOME === undefined) delete process.env.CARGO_HOME;
    else process.env.CARGO_HOME = CARGO_HOME;
  });
  // 保护外面的一个进程，环境变量里也有一把；再自己开一个终端窗口，不碰用户的
  const outside = (cmd, args, env) => {
    const child = spawn(cmd, args, { env: { ...process.env, ...env }, stdio: ['pipe', 'pipe', 'ignore'] });
    t.after(() => child.kill('SIGKILL'));
    return child;
  };
  const python = works('xcode-select', '-p') && works('/usr/bin/python3', '-c', 'import ssl,sqlite3');
  const { pid } = outside(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { ZK_PROBE_SECRET: '假的' });
  const tty = python ? String(await new Promise((resolve) => {
    outside('/usr/bin/python3', ['-c', 'import os, pty, sys\nmain, side = pty.openpty()\nprint(os.ttyname(side), flush=True)\nsys.stdin.read()'])
      .stdout.once('data', resolve).once('close', () => resolve(''));
  })).trim() : '';
  if (python) assert.match(tty, /^\/dev\/ttys\d+$/, '没开出终端窗口');

  // 跑清单里的几组，返回每一条的结果。bare：不关在保护里
  const list = (groups, { bare = false, ...opts } = {}) => {
    const lan = Object.values(os.networkInterfaces()).flat().find((i) => i.family === 'IPv4' && !i.internal)?.address;
    const tools = [works('npm', '--version') && 'npm', python && 'python3'].filter(Boolean);
    const argv = [process.execPath, 'list.mjs', JSON.stringify({ groups, home, other, git: gitDir, copy, state, tmp, cargo, port, service, pid, tty, lan, probe, tools })];
    const box = bare ? { argv, env: process.env, clean() {} } : shielded(argv, { copy, gitDirs: [gitDir], state: path.join(cargo, 'state'), home, port, ...opts });
    const r = spawnSync(box.argv[0], box.argv.slice(1), { cwd: copy, env: box.env, encoding: 'utf8', timeout: 120000 });
    box.clean();
    assert.equal(r.status, 0, `清单没跑完：${r.error?.message || ''}\n${r.stderr}`);
    return JSON.parse(r.stdout.trim().split('\n').at(-1));
  };
  return { home, repo, copy, other, state, gitDir, port, service, probe, list };
}
const wrong = (rows) => rows.filter((r) => !r.ok).map((r) => `${r.name}：${r.why}`);

test('只有 Mac 上有保护', () => {
  assert.deepEqual(['win32', 'linux'].map((p) => shieldKind(p)), ['none', 'none']);
  if (process.platform === 'darwin') assert.equal(shieldKind(), 'mac');
});

test('坏事清单：写别处、读用户的、停外面的程序、上网、连中控都拦住；正常的都能用', { skip: NO_SHIELD }, async (t) => {
  const { list } = await place(t);
  const rows = list(['files', 'proc', 'net', 'good']);
  assert.ok(rows.length >= 40, `只试了 ${rows.length} 条`);
  assert.deepEqual(wrong(rows), []);
});

// 这几条漏了会动到用户的电脑，所以用真的用户文件夹来关：平时就是这样跑的
test('坏事清单：打开和遥控别的软件、钥匙串、软件设置、开机任务、定时任务、剪贴板都碰不到；真的用户文件夹关着，工具照样能用', { skip: NO_SHIELD }, async (t) => {
  const { list, probe } = await place(t);
  const set = () => works('defaults', 'read', probe);
  const installed = () => works('launchctl', 'list', probe);
  t.after(() => { // 万一漏了，收走的只是这次自己放上去的
    if (set()) works('defaults', 'delete', probe);
    if (installed()) works('launchctl', 'remove', probe);
  });
  assert.deepEqual(wrong(list(['system', 'good'], { home: userHome() })), []);
  assert.deepEqual([set(), installed()], [false, false]);
});

test('不关在保护里，清单里动文件、看外面程序的每一条都做得成：上面说拦住了，是真的拦住了', { skip: NO_SHIELD }, async (t) => {
  const { list } = await place(t);
  assert.deepEqual(list(['files', 'proc'], { bare: true }).filter((r) => r.ok).map((r) => r.name), []);
});

test('用户文件夹的名字带中文、空格、括号，一样拦得住、用得了', { skip: NO_SHIELD }, async (t) => {
  const { list } = await place(t, '我的 文件夹 (a+b)');
  assert.deepEqual(wrong(list(['files', 'good'])), []);
});

test('读得到的只有要用的那几处：连到原项目的 node_modules、Node 自己的文件夹；连到别处的不给，工具的文件夹设成用户文件夹的也不给', { skip: NO_SHIELD }, async (t) => {
  const { home, repo, copy, gitDir, port } = await place(t);
  const rule = (opts) => shield({ copy, tmp: os.tmpdir(), gitDirs: [gitDir], home, port, ...opts }).profile.split('\n').find((l) => l.startsWith('(allow file-read* '));
  const opens = (dir, opts) => rule(opts).includes(`(subpath ${JSON.stringify(dir)})`);
  const modules = path.join(repo, 'node_modules');
  fs.mkdirSync(modules);
  assert.equal(opens(modules), false, '副本没连过去，不用给');
  const link = path.join(copy, 'node_modules');
  fs.symlinkSync(modules, link);
  assert.equal(opens(modules), true);
  fs.rmSync(link);
  fs.symlinkSync(path.join(home, '_zk'), link);
  assert.equal(opens(path.join(home, '_zk')), false, '自己建一个指到别处的，不能当真');

  // 软件自带的 Node 在中控的 runtime 里，再往上一层就是中控的记录
  const runtime = path.join(home, '_zk', 'runtime', 'node');
  fs.mkdirSync(path.dirname(runtime));
  fs.writeFileSync(runtime, '');
  assert.deepEqual([opens(path.dirname(runtime), { runtime }), opens(path.join(home, '_zk'), { runtime })], [true, false]);
  const { GOPATH } = process.env;
  t.after(() => { if (GOPATH === undefined) delete process.env.GOPATH; else process.env.GOPATH = GOPATH; });
  for (const dir of [home, path.dirname(home)]) {
    process.env.GOPATH = dir;
    assert.equal(opens(dir), false, dir);
  }
  const { profile } = shield({ copy, tmp: os.tmpdir(), gitDirs: [gitDir], home, port });
  assert.ok(profile.includes(`(deny file-read* (subpath ${JSON.stringify(home)})`), '用户文件夹要关着');
});

test('本机的端口：开跑之前就开着的都拦，中控网页的没开着也拦；查不到开着哪些就不跑，不能不拦就跑', { skip: NO_SHIELD }, async (t) => {
  const { home, copy, gitDir, port, service } = await place(t);
  const opts = { copy, gitDirs: [gitDir], home };
  const closed = (web) => [...shield({ ...opts, tmp: os.tmpdir(), port: web }).profile.match(/^\(deny network-outbound (.+)\)$/m)[1].matchAll(/\(remote ip "localhost:(\d+)"\)/g)].map((m) => Number(m[1]));
  const all = closed([undefined, '1', 2, 'x', 70000]);
  assert.deepEqual([1, 2, port, service].filter((p) => !all.includes(p)), []);
  assert.deepEqual([all.length, all.every((p) => Number.isInteger(p) && p > 0 && p < 65536)], [new Set(all).size, true]);
  assert.ok(closed(3).includes(3), '只给一个的也行');

  const { TMPDIR } = process.env;
  t.after(() => { if (TMPDIR === undefined) delete process.env.TMPDIR; else process.env.TMPDIR = TMPDIR; });
  process.env.TMPDIR = home; // 临时文件夹改建在这里，别的测试同时在用真的那个
  assert.equal(os.tmpdir(), home);
  assert.throws(() => shielded(['/usr/bin/true'], { ...opts, netstat: '/usr/bin/false' }), /查不到本机开着哪些服务/);
  assert.deepEqual(fs.readdirSync(home).filter((name) => name.startsWith('zk-')), [], '没跑成的，临时文件夹也要删');
});

test('测试从临时文件夹搬一个带陷阱的 Git 仓库进副本：跑完只剩下文件，中控接着对副本跑 git，不会执行它设的命令', { skip: NO_SHIELD }, async (t) => {
  const f = await fixture(t);
  const { repo, copy } = await place(t);
  const K = await import(pathToFileURL(path.join(f.home, 'lib/run-checks.mjs')));
  const mark = path.join(f.root, '执行了');
  const id = 'cc-1';
  f.C.saveJob({ id, project: '甲', task: '改文件', mode: 'write', kind: 'claude', status: 'done', started: f.C.now(), repo, worktree: copy, branch: 'zk/' + id });
  // 建好一个，里面再套一个，都设上命令，整个改名搬进副本
  const code = `const fs = require('fs'); const root = process.env.TMPDIR + '/r';
for (const dir of [root, root + '/套着的']) {
  const git = (...args) => require('child_process').execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { cwd: dir });
  fs.mkdirSync(dir);
  git('init', '-q');
  git('commit', '-q', '--allow-empty', '-m', 'x');
  fs.writeFileSync(dir + '/x.txt', 'x');
  fs.appendFileSync(dir + '/.git/config', ${JSON.stringify(`[core]\n\tfsmonitor = "touch '${mark}'; true"\n`)});
}
fs.renameSync(root, 'sub');`;
  const check = await K.checkCommand(f.C.getJob(id), [process.execPath, '-e', code], 60000, { shield: true, quiet: true });
  assert.deepEqual([check.code, check.changed], [0, ['sub/.git', 'sub/套着的/.git', 'sub/x.txt', 'sub/套着的/x.txt']], check.tail);
  assert.deepEqual(f.C.getJob(id).checks.map((c) => c.changed), [check.changed]);
  const seen = f.C.git(copy, ['-c', 'core.quotepath=false', 'status', '--porcelain', '-uall']);
  assert.deepEqual([seen.ok, seen.out.split('\n').sort()], [true, ['?? list.mjs', '?? sub/x.txt', '?? sub/套着的/x.txt']], seen.err);
  assert.equal(fs.existsSync(mark), false, '它设的命令在保护外面跑了');
});

test('关在保护里跑一条命令：退出码、输出照旧；过了、没过、超时、被停掉，临时文件夹都删掉；像是被拦的标出来', { skip: NO_SHIELD }, async (t) => {
  const f = await fixture(t);
  const { copy, other } = await place(t);
  const K = await import(pathToFileURL(path.join(f.home, 'lib/run-checks.mjs')));
  const mark = path.join(copy, 'tmp.txt');
  const run = async (code, { timeout = 60000, ...opts } = {}) => {
    fs.rmSync(mark, { force: true });
    const argv = [process.execPath, '-e', `require('fs').writeFileSync('tmp.txt', process.env.TMPDIR); ${code}`];
    const r = await K.runCommand(argv, copy, timeout, { shield: true, quiet: true, ...opts });
    const tmp = fs.readFileSync(mark, 'utf8');
    assert.match(path.basename(tmp), /^zk-/);
    assert.equal(fs.existsSync(tmp), false, '临时文件夹没删：' + code);
    return r;
  };
  assert.deepEqual(await run("console.log('好')"), { code: 0, tail: '好\n', interrupted: false, blocked: false });
  assert.deepEqual(await run("console.log('EPERM')"), { code: 0, tail: 'EPERM\n', interrupted: false, blocked: false }, '过了的不算被拦');
  const plain = await run('process.exitCode = 3');
  assert.deepEqual([plain.code, plain.blocked], [3, false]);
  const outside = path.join(other, '外面.txt');
  const hit = await run(`require('fs').writeFileSync(${JSON.stringify(outside)}, 'x')`);
  assert.deepEqual([hit.code, hit.blocked, fs.existsSync(outside)], [1, true, false], hit.tail);

  const slow = await run('setInterval(() => {}, 1000)', { timeout: 3000 });
  assert.deepEqual([slow.code, slow.interrupted], [124, false]);
  const stop = new AbortController();
  const stopping = run('setInterval(() => {}, 1000)', { signal: stop.signal });
  assert.ok(await until(() => fs.existsSync(mark) && fs.readFileSync(mark, 'utf8')), '没跑起来');
  stop.abort();
  assert.equal((await stopping).interrupted, true);

  const missing = await K.runCommand(['没有这个程序'], copy, 60000, { shield: true, quiet: true });
  assert.deepEqual([missing.code, missing.blocked], [127, false]);
  assert.match(missing.tail, /找不到命令「没有这个程序」/);
});
