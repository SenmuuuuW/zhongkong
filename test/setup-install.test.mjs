import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { execFileSync, spawn } from 'node:child_process';
import net from 'node:net';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import * as P from '../lib/platform.mjs';
import { api, fixture, until, writeCommand } from './fixture.mjs';

function makeFakeChild() {
  const child = new EventEmitter();
  child.pid = 43210;
  child.exitCode = null;
  child.signalCode = null;
  child.stdout = new EventEmitter();
  child.stdout.setEncoding = () => {};
  child.stderr = new EventEmitter();
  child.stderr.setEncoding = () => {};
  child.unref = () => {};
  return child;
}

async function loadModules(f) {
  const imp = (rel) => import(pathToFileURL(path.join(f.home, rel)));
  const S = await imp('lib/setup.mjs');
  const I = await imp('lib/setup-install.mjs');
  const H = await imp('lib/history.mjs');
  return { S, I, H };
}

test('安装命令全部写死：三家官方地址、Codex 非交互、Git、Mac/Windows 外壳与非法工具拒绝', async (t) => {
  const f = await fixture(t);
  const { I } = await loadModules(f);

  // Mac
  const macClaude = I.installCommandSpec('claude', 'mac', { PATH: '/usr/bin' });
  assert.equal(macClaude.file, '/bin/bash');
  assert.deepEqual(macClaude.args, ['-c', 'set -o pipefail; curl -fsSL https://claude.ai/install.sh | bash']);
  assert.equal(macClaude.timeoutMs, 15 * 60000);
  assert.equal(macClaude.env.CODEX_NON_INTERACTIVE, undefined);

  const macCodex = I.installCommandSpec('codex', 'mac', { PATH: '/usr/bin' });
  assert.equal(macCodex.file, '/bin/bash');
  assert.deepEqual(macCodex.args, ['-c', 'set -o pipefail; curl -fsSL https://chatgpt.com/codex/install.sh | sh']);
  assert.equal(macCodex.env.CODEX_NON_INTERACTIVE, '1');
  assert.equal(macCodex.timeoutMs, 15 * 60000);

  const macGemini = I.installCommandSpec('gemini', 'mac', { PATH: '/usr/bin' });
  assert.equal(macGemini.file, '/bin/bash');
  assert.deepEqual(macGemini.args, ['-c', 'set -o pipefail; curl -fsSL https://antigravity.google/cli/install.sh | bash']);
  assert.equal(macGemini.timeoutMs, 15 * 60000);

  const macGit = I.installCommandSpec('git', 'mac', { PATH: '/usr/bin' });
  assert.equal(macGit.file, '/bin/bash');
  assert.deepEqual(macGit.args, ['-c', 'set -o pipefail; xcode-select --install']);
  assert.equal(macGit.timeoutMs, 30 * 60000);

  // Windows
  const winEnv = { SYSTEMROOT: 'C:\\Windows' };
  const winClaude = I.installCommandSpec('claude', 'win32', winEnv);
  assert.equal(winClaude.file, P.powershellCommand({ env: winEnv }));
  assert.match(winClaude.file, /(^|\\)powershell\.exe$/);
  assert.deepEqual(winClaude.args, ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', "$ErrorActionPreference='Stop'; $ProgressPreference='SilentlyContinue'; irm https://claude.ai/install.ps1 | iex"]);
  assert.equal(winClaude.timeoutMs, 15 * 60000);

  const winCodex = I.installCommandSpec('codex', 'win', winEnv);
  assert.deepEqual(winCodex.args, ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', "$ErrorActionPreference='Stop'; $ProgressPreference='SilentlyContinue'; irm https://chatgpt.com/codex/install.ps1 | iex"]);
  assert.equal(winCodex.env.CODEX_NON_INTERACTIVE, '1');

  const winGemini = I.installCommandSpec('gemini', 'win', winEnv);
  assert.deepEqual(winGemini.args, ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', "$ErrorActionPreference='Stop'; $ProgressPreference='SilentlyContinue'; irm https://antigravity.google/cli/install.ps1 | iex"]);

  const winGit = I.installCommandSpec('git', 'win', winEnv);
  assert.deepEqual(winGit.args, ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', "$ErrorActionPreference='Stop'; $ProgressPreference='SilentlyContinue'; winget install --id Git.Git -e --source winget --accept-source-agreements --accept-package-agreements"]);
  assert.equal(winGit.timeoutMs, 30 * 60000);
  assert.equal(winGit.manual.url, 'https://git-scm.com/download/win');

  // Linux 不支持一键装 Git；非法工具及原型链键名一律返回 null
  // 从 PowerShell 7 里启动时带来的模块路径会让 5.1 找不到 Get-FileHash，不能传下去；Mac 上原样
  const fromPwsh = I.installCommandSpec('claude', 'win', { ...winEnv, PSModulePath: 'C:\\Program Files\\PowerShell\\7\\Modules' });
  assert.ok(!Object.keys(fromPwsh.env).some((k) => /^psmodulepath$/i.test(k)));
  assert.equal(I.installCommandSpec('git', 'linux', {}), null);
  for (const bad of ['', null, undefined, 'bash', 'npm', '__proto__', 'constructor', 'toString', { tool: 'claude' }]) {
    assert.equal(I.installCommandSpec(bad, 'mac', {}), null);
  }
});

test('默认安装目录和 ensureToolPaths：只补存在的目录、不重复、保留 Windows Path 大小写', () => {
  assert.deepEqual(P.toolInstallDirs({ platform: 'mac', home: '/Users/alice', env: {} }), ['/Users/alice/.local/bin']);
  const macEnv = { PATH: '/usr/bin:/bin' };
  const macAdded1 = P.ensureToolPaths({ platform: 'mac', home: '/Users/alice', env: macEnv, exists: (d) => d === '/Users/alice/.local/bin' });
  assert.deepEqual(macAdded1, ['/Users/alice/.local/bin']);
  assert.equal(macEnv.PATH, '/usr/bin:/bin:/Users/alice/.local/bin');
  assert.deepEqual(P.ensureToolPaths({ platform: 'mac', home: '/Users/alice', env: macEnv, exists: () => true }), []);

  const winEnv = {
    Path: 'C:\\Windows\\System32;c:/users/alice/.local/bin/;',
    USERPROFILE: 'C:\\Users\\Alice',
    LOCALAPPDATA: 'C:\\Users\\Alice\\AppData\\Local',
    PROGRAMFILES: 'C:\\Program Files',
  };
  const winDirs = P.toolInstallDirs({ platform: 'win32', home: 'C:\\Users\\Alice', env: winEnv });
  assert.deepEqual(winDirs, [
    'C:\\Users\\Alice\\.local\\bin',
    'C:\\Users\\Alice\\AppData\\Local\\Programs\\OpenAI\\Codex\\bin',
    'C:\\Users\\Alice\\AppData\\Local\\agy\\bin',
    'C:\\Program Files\\Git\\cmd',
    'C:\\Users\\Alice\\AppData\\Local\\Programs\\Git\\cmd',
  ]);
  const existing = new Set([
    'C:\\Users\\Alice\\.local\\bin',
    'C:\\Users\\Alice\\AppData\\Local\\Programs\\OpenAI\\Codex\\bin',
    'C:\\Program Files\\Git\\cmd',
  ]);
  const added = P.ensureToolPaths({ platform: 'win32', home: 'C:\\Users\\Alice', env: winEnv, exists: (d) => existing.has(d) });
  assert.deepEqual(added, [
    'C:\\Users\\Alice\\AppData\\Local\\Programs\\OpenAI\\Codex\\bin',
    'C:\\Program Files\\Git\\cmd',
  ]);
  assert.equal(winEnv.PATH, undefined);
  assert.equal(
    winEnv.Path,
    'C:\\Windows\\System32;c:/users/alice/.local/bin/;C:\\Users\\Alice\\AppData\\Local\\Programs\\OpenAI\\Codex\\bin;C:\\Program Files\\Git\\cmd',
  );
  assert.deepEqual(P.ensureToolPaths({ platform: 'win32', home: 'C:\\Users\\Alice', env: winEnv, exists: (d) => existing.has(d) }), []);
});

test('line 清洗：去颜色控制符、回车覆盖进度条、主目录替换成 ~、不误伤同前缀目录、最多 160 字', async (t) => {
  const f = await fixture(t);
  const { I } = await loadModules(f);

  assert.equal(I.cleanInstallLine('\x1b[32m下载 10%\x1b[0m\r\x1b[2K\x1b[32m下载 95%\x1b[0m\r\n\n   \n', '/Users/alice'), '下载 95%');
  assert.equal(I.cleanInstallLine('进度 10%\r进度 100%\r', '/Users/alice'), '进度 100%');
  assert.equal(I.cleanInstallLine('\x1b]8;;https://example.com\x07安装完成：/Users/alice/.local/bin/claude\x1b]8;;\x07', '/Users/alice'), '安装完成：~/.local/bin/claude');
  assert.equal(I.cleanInstallLine('路径 /Users/alice2/bin 和 /Users/al/bin', '/Users/al'), '路径 /Users/alice2/bin 和 ~/bin');
  assert.equal(I.cleanInstallLine('装在 C:\\Users\\Alice\\.local\\bin 与 c:/users/alice/agy', 'C:\\Users\\Alice'), '装在 ~\\.local\\bin 与 ~/agy');
  assert.equal(I.cleanInstallLine('  \x1b[0m\r\n  ', '/Users/alice'), '');

  const long = '中'.repeat(220);
  const clipped = I.cleanInstallLine(long, '/Users/alice');
  assert.equal([...clipped].length, 160);
  assert.ok(clipped.endsWith('…'));
});

test('各种失败原因说法：curl 网络退出码、断网文案、磁盘满、无权限、缺 winget、超时、兜底退出码', async (t) => {
  const f = await fixture(t);
  const { I } = await loadModules(f);

  for (const code of [6, 7, 28, 35, 56]) {
    const r = I.classifyInstallFailure(code, '', { tool: 'claude', platform: 'mac' });
    assert.match(r.why, /没连上网|连不上/);
    assert.equal(r.missingWinget, false);
  }
  assert.equal(I.classifyInstallFailure(6, '', { tool: 'git', platform: 'mac' }).why, '没装成，退出码 6');
  assert.match(I.classifyInstallFailure(1, 'Unable to connect to the remote server', { tool: 'claude', platform: 'win' }).why, /没连上网|连不上/);
  assert.match(I.classifyInstallFailure(1, 'ENOSPC: no space left on device', { tool: 'codex', platform: 'mac' }).why, /磁盘空间/);
  assert.match(I.classifyInstallFailure(1, 'mkdir: Permission denied', { tool: 'gemini', platform: 'mac' }).why, /没有写入权限/);
  assert.match(I.classifyInstallFailure(1, 'Access is denied.', { tool: 'codex', platform: 'win' }).why, /没有写入权限/);

  const wingetMissing = I.classifyInstallFailure(1, "'winget' is not recognized as an internal or external command", { tool: 'git', platform: 'win' });
  assert.equal(wingetMissing.missingWinget, true);
  assert.match(wingetMissing.why, /winget/);
  assert.deepEqual(I.manualFor('git', 'win', wingetMissing), {
    text: '打开下载页面安装 Git，装完重开 Yggdrasil',
    command: '',
    url: 'https://git-scm.com/download/win',
  });

  assert.equal(I.classifyInstallFailure(42, 'mystery failure', { tool: 'claude', platform: 'mac' }).why, '没装成，退出码 42');
  assert.match(I.classifyInstallFailure(null, '', { tool: 'claude', platform: 'mac', timedOut: true, timeoutMs: 15 * 60000 }).why, /15 分钟/);
  assert.match(I.classifyInstallFailure(null, '', { tool: 'git', platform: 'mac', timedOut: true, timeoutMs: 30 * 60000 }).why, /30 分钟/);
});

test('startInstall：不接 stdin、隐藏窗口、并发 409、成功补 PATH 并重查、只记脱敏事件；装完找不到算失败', async (t) => {
  const f = await fixture(t);
  const { I } = await loadModules(f);
  t.after(() => I.resetSetupInstallState());

  const events = [];
  let spawnCall = null;
  let pathEnsured = 0;
  let freshChecked = 0;
  const child = makeFakeChild();

  const started = I.startInstall('codex', {
    platform: 'win',
    env: { PATH: 'C:\\Windows' },
    home: 'C:\\Users\\Alice',
    spawnFn: (file, args, options) => {
      spawnCall = { file, args, options };
      return child;
    },
    ensurePathsFn: () => { pathEnsured++; return []; },
    checkSetupFn: async ({ fresh } = {}) => {
      if (fresh) freshChecked++;
      return { engines: { codex: { state: 'signed-out', version: '0.180.0' } }, git: { state: 'missing' } };
    },
    appendEventFn: (e) => events.push(e),
  });

  assert.equal(started.install.tool, 'codex');
  assert.equal(started.install.status, 'running');
  assert.equal(started.install.endedAt, null);
  assert.equal(started.install.manual, null);
  assert.deepEqual(spawnCall.options.stdio, ['ignore', 'pipe', 'pipe']);
  assert.equal(spawnCall.options.windowsHide, true);
  assert.equal(spawnCall.options.detached, false);
  assert.equal(spawnCall.options.env.CODEX_NON_INTERACTIVE, '1');

  assert.throws(
    () => I.startInstall('gemini', { platform: 'win', spawnFn: () => assert.fail('不能同时起第二个') }),
    (err) => err.status === 409 && err.message === '正在装 Codex，等它装完',
  );

  child.stdout.emit('data', '\x1b[33mInstalling\x1b[0m\r\n秘密token=XYZ 在 C:\\Users\\Alice\\bin\r\n');
  assert.equal(I.getInstallState().line, '秘密token=XYZ 在 ~\\bin');

  child.emit('close', 0, null);
  assert.ok(await until(() => I.getInstallState()?.status === 'done'));
  const done = I.getInstallState();
  assert.equal(pathEnsured, 1);
  assert.equal(freshChecked, 1);
  assert.equal(done.why, '');
  assert.equal(done.manual, null);
  assert.ok(done.endedAt >= done.startedAt);
  assert.equal(events.length, 1);
  assert.deepEqual(
    { event: events[0].event, tool: events[0].tool, ok: events[0].ok, text: events[0].text },
    { event: 'setup-install', tool: 'codex', ok: true, text: '装好了 Codex' },
  );
  assert.equal(typeof events[0].durationMs, 'number');
  assert.doesNotMatch(JSON.stringify(events[0]), /秘密token|Alice|Installing/);

  // 退出码 0 但检查仍是 missing → 失败
  const missingChild = makeFakeChild();
  I.startInstall('claude', {
    platform: 'mac',
    spawnFn: () => missingChild,
    ensurePathsFn: () => [],
    checkSetupFn: async () => ({ engines: { claude: { state: 'missing', version: '' } } }),
    appendEventFn: (e) => events.push(e),
  });
  missingChild.emit('close', 0, null);
  assert.ok(await until(() => I.getInstallState()?.status === 'failed'));
  const miss = I.getInstallState();
  assert.equal(miss.why, '装完了却找不到 Claude Code，重开 Yggdrasil 再检查一次');
  assert.equal(miss.manual.command, 'curl -fsSL https://claude.ai/install.sh | bash');
  assert.equal(events.at(-1).ok, false);

  // 退出码 0 但 unknown 且没有版本号 → 失败；unknown 但有版本号 → 成功
  const unkEmpty = makeFakeChild();
  I.startInstall('gemini', {
    platform: 'mac',
    spawnFn: () => unkEmpty,
    ensurePathsFn: () => [],
    checkSetupFn: async () => ({ engines: { gemini: { state: 'unknown', version: '' } } }),
    appendEventFn: (e) => events.push(e),
  });
  unkEmpty.emit('close', 0, null);
  assert.ok(await until(() => I.getInstallState()?.status === 'failed'));
  assert.equal(I.getInstallState().why, '装完了却找不到 Antigravity，重开 Yggdrasil 再检查一次');

  const unkWithVer = makeFakeChild();
  I.startInstall('gemini', {
    platform: 'mac',
    spawnFn: () => unkWithVer,
    ensurePathsFn: () => [],
    checkSetupFn: async () => ({ engines: { gemini: { state: 'unknown', version: '1.5.22' } } }),
    appendEventFn: (e) => events.push(e),
  });
  unkWithVer.emit('close', 0, null);
  assert.ok(await until(() => I.getInstallState()?.status === 'done'));
});

test('Windows 没有 winget 时不启动 PowerShell，直接算失败并给下载网址', async (t) => {
  const f = await fixture(t);
  const { I } = await loadModules(f);
  t.after(() => I.resetSetupInstallState());

  const events = [];
  const res = I.startInstall('git', {
    platform: 'win',
    hasCmd: () => false,
    spawnFn: () => assert.fail('没 winget 时不该启动安装进程'),
    appendEventFn: (e) => events.push(e),
  });
  assert.equal(res.install.status, 'failed');
  assert.match(res.install.why, /winget/);
  assert.equal(res.install.manual.url, 'https://git-scm.com/download/win');
  assert.equal(res.install.manual.command, '');
  assert.equal(events.length, 1);
  assert.equal(events[0].ok, false);
});

test('断网时退出码 6 立即报网络问题并给手动办法', async (t) => {
  const f = await fixture(t);
  const { I } = await loadModules(f);
  t.after(() => I.resetSetupInstallState());

  const child = makeFakeChild();
  I.startInstall('claude', {
    platform: 'mac',
    spawnFn: () => child,
    appendEventFn: () => {},
  });
  child.stderr.emit('data', 'curl: (6) Could not resolve host: claude.ai\n');
  child.emit('close', 6, null);
  assert.ok(await until(() => I.getInstallState()?.status === 'failed'));
  const st = I.getInstallState();
  assert.match(st.why, /没连上网|连不上/);
  assert.equal(st.manual.command, 'curl -fsSL https://claude.ai/install.sh | bash');
});

test('停止与超时：模拟 killTree 升级调用，Mac Git 轮询能完成也能停止', async (t) => {
  const f = await fixture(t);
  const { I } = await loadModules(f);
  t.after(() => I.resetSetupInstallState());

  // 模拟进程忽视 SIGTERM，超时后触发 force: true
  const kills = [];
  const hang = makeFakeChild();
  hang.pid = 55555;
  const events = [];
  I.startInstall('claude', {
    platform: 'mac',
    timeoutMs: 60,
    killGraceMs: 40,
    groupPollMs: 15,
    spawnFn: () => hang,
    killFn: (pid, opts) => { kills.push([pid, opts.force]); },
    isGroupAliveFn: () => true,
    appendEventFn: (e) => events.push(e),
  });
  assert.ok(await until(() => I.getInstallState()?.status === 'failed', 4000));
  assert.deepEqual(kills, [[55555, false], [55555, true]]);
  assert.match(I.getInstallState().why, /超过/);
  assert.equal(events.length, 1);
  assert.equal(events[0].ok, false);

  // 停止正在跑的假进程：状态变 stopped 且不记 setup-install 事件
  const stopKills = [];
  const slow = makeFakeChild();
  slow.pid = 66666;
  I.startInstall('codex', {
    platform: 'mac',
    killGraceMs: 40,
    groupPollMs: 15,
    spawnFn: () => slow,
    killFn: (pid, opts) => {
      stopKills.push([pid, opts.force]);
      slow.exitCode = 143;
      setImmediate(() => slow.emit('close', null, 'SIGTERM'));
    },
    isGroupAliveFn: () => slow.exitCode === null,
    appendEventFn: (e) => events.push(e),
  });
  const afterStop = await I.stopInstall();
  assert.equal(afterStop.install.status, 'stopped');
  assert.equal(afterStop.install.manual, null);
  assert.deepEqual(stopKills, [[66666, false]]);
  assert.equal(events.length, 1);

  // 强制结束遇 ESRCH 算整组已经没了；整组始终未退出时不误标成 stopped
  const esrchChild = makeFakeChild();
  esrchChild.pid = 77777;
  const esrchKills = [];
  I.startInstall('claude', {
    platform: 'mac',
    killGraceMs: 30,
    groupPollMs: 15,
    spawnFn: () => esrchChild,
    killFn: (pid, opts) => {
      esrchKills.push([pid, opts.force]);
      if (opts.force) throw Object.assign(new Error('gone'), { code: 'ESRCH' });
    },
    isGroupAliveFn: () => true,
    appendEventFn: (e) => events.push(e),
  });
  const afterEsrch = await I.stopInstall();
  assert.equal(afterEsrch.install.status, 'stopped');
  assert.deepEqual(esrchKills, [[77777, false], [77777, true]]);
  assert.equal(events.length, 1);

  const stuckChild = makeFakeChild();
  stuckChild.pid = 88888;
  const stuckKills = [];
  I.startInstall('claude', {
    platform: 'mac',
    killGraceMs: 30,
    groupPollMs: 15,
    spawnFn: () => stuckChild,
    killFn: (pid, opts) => { stuckKills.push([pid, opts.force]); },
    isGroupAliveFn: () => true,
    appendEventFn: (e) => events.push(e),
  });
  const afterStuck = await I.stopInstall();
  assert.equal(afterStuck.install.status, 'failed');
  assert.match(afterStuck.install.why, /没能完全停掉/);
  assert.deepEqual(stuckKills, [[88888, false], [88888, true]]);
  assert.equal(events.length, 2);
  assert.equal(events.at(-1).ok, false);

  // stopInstallNow：立刻发停止信号、不抛错、不等待、不提前标成 stopped；没在装时什么都不做
  I.stopInstallNow();
  const nowKills = [];
  const nowChild = makeFakeChild();
  nowChild.pid = 99999;
  I.startInstall('claude', {
    platform: 'mac',
    spawnFn: () => nowChild,
    killFn: (pid, opts) => {
      nowKills.push([pid, opts.force]);
      throw new Error('模拟发信号出错');
    },
    isGroupAliveFn: () => true,
    appendEventFn: () => {},
  });
  assert.doesNotThrow(() => I.stopInstallNow());
  assert.deepEqual(nowKills, [[99999, false]]);
  assert.equal(I.getInstallState().status, 'running');
  I.resetSetupInstallState();

  // Mac Git：xcode-select 返回 0 后进入轮询，装好了自动结束并重查
  const xc = makeFakeChild();
  let gitPolls = 0;
  let freshCount = 0;
  I.startInstall('git', {
    platform: 'mac',
    pollIntervalMs: 25,
    spawnFn: () => xc,
    checkGitFn: async () => ({ state: ++gitPolls >= 2 ? 'ready' : 'missing' }),
    ensurePathsFn: () => [],
    checkSetupFn: async ({ fresh } = {}) => { if (fresh) freshCount++; return { git: { state: 'ready' } }; },
    appendEventFn: (e) => events.push(e),
  });
  xc.emit('close', 0, null);
  assert.equal(I.getInstallState().status, 'running');
  assert.equal(I.getInstallState().line, '', '提示由页面写，不重复');
  assert.ok(await until(() => I.getInstallState()?.status === 'done', 4000));
  assert.equal(freshCount, 1);
  assert.equal(events.at(-1).tool, 'git');
  assert.equal(events.at(-1).ok, true);

  // Mac Git 轮询期间点停止：不调 killFn，立刻变 stopped
  const xc2 = makeFakeChild();
  I.startInstall('git', {
    platform: 'mac',
    pollIntervalMs: 200,
    spawnFn: () => xc2,
    killFn: () => assert.fail('轮询阶段子进程已退出，不该再杀 PID'),
    checkGitFn: async () => ({ state: 'missing' }),
    appendEventFn: (e) => events.push(e),
  });
  xc2.emit('close', 0, null);
  const stoppedPoll = await I.stopInstall();
  assert.equal(stoppedPoll.install.status, 'stopped');
});

test('Unix 停止时停掉整棵进程树（包含子进程）', { skip: P.platformName() === 'win' }, async (t) => {
  const f = await fixture(t);
  const { I } = await loadModules(f);
  t.after(() => I.resetSetupInstallState());

  const pidFile = path.join(f.home, 'tree-pids.json');
  const script = [
    `const fs = require('node:fs');`,
    `const { spawn } = require('node:child_process');`,
    `const grand = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' });`,
    // 先写临时文件再改名：测试等到文件出现就读，直接写会偶尔读到空的
    `fs.writeFileSync(${JSON.stringify(pidFile + '.tmp')}, JSON.stringify({ parent: process.pid, grand: grand.pid }));`,
    `fs.renameSync(${JSON.stringify(pidFile + '.tmp')}, ${JSON.stringify(pidFile)});`,
    `setInterval(() => {}, 1000);`,
  ].join('\n');

  I.startInstall('claude', {
    platform: 'mac',
    spawnFn: (_file, _args, options) => spawn(process.execPath, ['-e', script], options),
    appendEventFn: () => {},
  });
  assert.ok(await until(() => fs.existsSync(pidFile), 4000));
  const pids = JSON.parse(fs.readFileSync(pidFile, 'utf8'));
  t.after(() => {
    try { process.kill(pids.grand, 'SIGKILL'); } catch {}
    try { process.kill(-pids.parent, 'SIGKILL'); } catch {}
  });
  assert.ok(f.C.isAlive(pids.parent));
  assert.ok(f.C.isAlive(pids.grand));
  const stopped = await I.stopInstall();
  assert.equal(stopped.install.status, 'stopped');
  assert.ok(await until(() => !f.C.isAlive(pids.parent) && !f.C.isAlive(pids.grand), 4000));
});

test('Unix 最外层先退出、子进程忽略 SIGTERM 时，按进程组强停并确认整组没了才写 stopped', { skip: P.platformName() === 'win' }, async (t) => {
  const f = await fixture(t);
  const { I } = await loadModules(f);
  let pids = null;
  t.after(() => {
    I.resetSetupInstallState();
    try { if (pids?.grand) process.kill(pids.grand, 'SIGKILL'); } catch {}
    try { if (pids?.parent) process.kill(-pids.parent, 'SIGKILL'); } catch {}
  });

  const pidFile = path.join(f.home, 'stubborn-pids.json');
  const readyFile = path.join(f.home, 'stubborn-ready');
  const grandScript = [
    `const fs = require('node:fs');`,
    `process.on('SIGTERM', () => {});`,
    `fs.writeFileSync(${JSON.stringify(readyFile)}, String(process.pid));`,
    `setInterval(() => {}, 1000);`,
  ].join('\n');
  const script = [
    `const fs = require('node:fs');`,
    `const { spawn } = require('node:child_process');`,
    `const grand = spawn(process.execPath, ['-e', ${JSON.stringify(grandScript)}], { stdio: 'ignore' });`,
    // 先写临时文件再改名：测试等到文件出现就读，直接写会偶尔读到空的
    `fs.writeFileSync(${JSON.stringify(pidFile + '.tmp')}, JSON.stringify({ parent: process.pid, grand: grand.pid }));`,
    `fs.renameSync(${JSON.stringify(pidFile + '.tmp')}, ${JSON.stringify(pidFile)});`,
    `process.on('SIGTERM', () => process.exit(0));`,
    `setInterval(() => {}, 1000);`,
  ].join('\n');

  I.startInstall('claude', {
    platform: 'mac',
    killGraceMs: 400,
    groupPollMs: 25,
    spawnFn: (_file, _args, options) => spawn(process.execPath, ['-e', script], options),
    appendEventFn: () => {},
  });
  assert.ok(await until(() => fs.existsSync(pidFile) && fs.existsSync(readyFile), 4000));
  pids = JSON.parse(fs.readFileSync(pidFile, 'utf8'));
  assert.ok(f.C.isAlive(pids.parent));
  assert.ok(f.C.isAlive(pids.grand));

  const stopPromise = I.stopInstall();
  assert.ok(await until(() => !f.C.isAlive(pids.parent), 3000));
  assert.ok(f.C.isAlive(pids.grand));
  assert.notEqual(I.getInstallState().status, 'stopped');

  const stopped = await stopPromise;
  assert.equal(stopped.install.status, 'stopped');
  assert.equal(f.C.isAlive(pids.grand), false);
  assert.equal(f.C.isAlive(pids.parent), false);
});

test('后台收到 SIGTERM 退出时，正在跑的安装进程和子进程一起停掉', { skip: P.platformName() === 'win' }, async (t) => {
  const f = await fixture(t);
  const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  fs.mkdirSync(path.join(f.home, 'app/public'), { recursive: true });
  fs.copyFileSync(path.join(repo, 'app/server.mjs'), path.join(f.home, 'app/server.mjs'));
  fs.writeFileSync(path.join(f.home, 'app/public/index.html'), '__ZK_TOKEN__');

  const port = await new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.once('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      srv.close(() => resolve(addr.port));
    });
  });
  f.config({ port: port === 7788 ? 7789 : 7788 });

  const pidFile = path.join(f.home, 'server-install-pids.json');
  const fakeBin = path.join(f.home, 'fake-curl-bin');
  fs.mkdirSync(fakeBin, { recursive: true });
  const fakeCurlJs = path.join(fakeBin, 'fake-curl.mjs');
  fs.writeFileSync(fakeCurlJs, [
    "import fs from 'node:fs';",
    "import { spawn } from 'node:child_process';",
    "const grand = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' });",
    // 先写临时文件再改名：测试等到文件出现就读，直接写会偶尔读到空的
    `fs.writeFileSync(${JSON.stringify(pidFile + '.tmp')}, JSON.stringify({ parent: process.pid, grand: grand.pid }));`,
    `fs.renameSync(${JSON.stringify(pidFile + '.tmp')}, ${JSON.stringify(pidFile)});`,
    'setInterval(() => {}, 1000);',
  ].join('\n'));
  fs.writeFileSync(path.join(fakeBin, 'curl'), `#!/bin/sh\nexec ${f.C.shQuote(process.execPath)} ${f.C.shQuote(fakeCurlJs)}\n`, { mode: 0o755 });
  fs.writeFileSync(path.join(fakeBin, 'bash'), `#!/bin/sh\nexec ${f.C.shQuote(process.execPath)} -e "process.stdin.resume()"\n`, { mode: 0o755 });

  let serverOut = '';
  const srv = spawn(process.execPath, [path.join(f.home, 'app/server.mjs')], {
    cwd: f.home,
    env: { ...f.env, ZK_PORT: String(port), PATH: fakeBin },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  srv.stdout.setEncoding('utf8');
  srv.stderr.setEncoding('utf8');
  srv.stdout.on('data', (d) => { serverOut += d; });
  srv.stderr.on('data', (d) => { serverOut += d; });
  let pids = null;
  t.after(() => {
    try { if (pids?.grand) process.kill(pids.grand, 'SIGKILL'); } catch {}
    try { if (pids?.parent) process.kill(pids.parent, 'SIGKILL'); } catch {}
    try { if (srv.exitCode === null && srv.signalCode === null) srv.kill('SIGKILL'); } catch {}
  });

  assert.ok(await until(() => serverOut.includes(`http://127.0.0.1:${port}`), 6000), `后台没启动：${serverOut}`);
  const url = `http://127.0.0.1:${port}`;
  const token = await (await fetch(url + '/', { headers: { Connection: 'close' } })).text();
  const resp = await fetch(url + '/api/setup/install', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: url, 'X-ZK-Token': token, Connection: 'close' },
    body: JSON.stringify({ tool: 'claude' }),
  });
  assert.equal(resp.status, 200);
  assert.equal((await resp.json()).install.status, 'running');

  assert.ok(await until(() => fs.existsSync(pidFile), 4000));
  pids = JSON.parse(fs.readFileSync(pidFile, 'utf8'));
  assert.ok(f.C.isAlive(pids.parent));
  assert.ok(f.C.isAlive(pids.grand));

  let exitTimer;
  const exited = new Promise((resolve) => srv.once('exit', (code, signal) => resolve({ code, signal })));
  const timeout = new Promise((_, reject) => {
    exitTimer = setTimeout(() => reject(new Error('后台收到 SIGTERM 没按时退出')), 5000);
    exitTimer.unref?.();
  });
  srv.kill('SIGTERM');
  const exitInfo = await Promise.race([exited, timeout]).finally(() => clearTimeout(exitTimer));
  assert.equal(exitInfo.code, 0);
  assert.ok(await until(() => !f.C.isAlive(pids.parent) && !f.C.isAlive(pids.grand), 4000));
});

test('登录脚本与启动命令：带空格、单引号、中文、$ 路径转义、权限 700、BOM+CRLF、未装回 400', async (t) => {
  const f = await fixture(t);
  const { I } = await loadModules(f);
  t.after(() => I.resetSetupInstallState());

  // Mac 脚本
  const specialDir = path.join(f.home, "我的 '工具' $HOME");
  const macScriptPath = path.join(specialDir, '登录-claude.command');
  const macExe = path.join(specialDir, 'claude');
  const macScript = I.buildMacLoginScript('claude', { file: macExe, args: [] }, macScriptPath, 'mac');
  assert.match(macScript, /^#!\/bin\/bash\n/);
  assert.match(macScript, /^trap 'rm -f -- /m);
  assert.ok(macScript.includes(`${f.C.shQuote(macExe)} 'auth' 'login'`));
  assert.equal(macScript.trim().split('\n').at(-1), "echo '登录好了就可以关掉这个窗口，回到 Yggdrasil'");
  if (process.platform !== 'win32') {
    fs.mkdirSync(specialDir, { recursive: true });
    fs.writeFileSync(macScriptPath, macScript, { mode: 0o700 });
    execFileSync('/bin/bash', ['-n', macScriptPath]);
    assert.equal(fs.statSync(macScriptPath).mode & 0o777, 0o700);
  }
  const macGemini = I.buildMacLoginScript('gemini', { file: '/opt/bin/agy', args: [] }, '/tmp/登录-gemini.command', 'mac');
  assert.ok(macGemini.includes("'/opt/bin/agy'\n"));
  assert.ok(!macGemini.includes("'login'"));

  // Windows 脚本：单 BOM、全 CRLF、单引号翻倍、codex.cmd 解析出的 node + js 完整保留
  const winDir = "C:\\Users\\Alice's 中文\\dir";
  const winScriptPath = `${winDir}\\登录-codex.ps1`;
  const winScript = I.buildWinLoginScript('codex', { file: 'C:\\Program Files\\node.exe', args: [`${winDir}\\codex.js`] }, winScriptPath, 'win');
  assert.ok(winScript.startsWith('\uFEFF'));
  assert.ok(!winScript.slice(1).startsWith('\uFEFF'));
  assert.ok(!winScript.replace(/\r\n/g, '').includes('\n'));
  assert.ok(winScript.includes("& 'C:\\Program Files\\node.exe' 'C:\\Users\\Alice''s 中文\\dir\\codex.js' 'login'"));
  assert.ok(winScript.includes(`Remove-Item -LiteralPath 'C:\\Users\\Alice''s 中文\\dir\\登录-codex.ps1'`));
  assert.ok(winScript.includes('登录好了就可以关掉这个窗口，回到 Yggdrasil'));

  const winGemini = I.buildWinLoginScript('gemini', { file: 'C:\\agy\\agy.exe', args: [] }, 'C:\\tmp\\登录-gemini.ps1', 'win');
  assert.ok(winGemini.includes("& 'C:\\agy\\agy.exe' 'login'"));

  const launch = I.buildWinLoginLaunch('C:\\我的 目录\\登录-claude.ps1', 'powershell.exe');
  assert.deepEqual(launch, {
    file: 'cmd.exe',
    args: ['/d', '/s', '/c', '"start "" powershell.exe -NoExit -NoProfile -ExecutionPolicy Bypass -File "C:\\我的 目录\\登录-claude.ps1""'],
    windowsVerbatimArguments: true,
  });
  for (const bad of ['C:\\%TEMP%\\a.ps1', 'C:\\a"b\\a.ps1', 'C:\\a!b\\a.ps1', 'C:\\a\nb\\a.ps1']) {
    assert.throws(() => I.buildWinLoginLaunch(bad), (e) => e.status === 400);
  }

  // 没装就回 400「先装上再登录」
  await assert.rejects(
    () => I.startLogin('claude', { platform: 'mac', findExecFn: () => null, spawnFn: () => assert.fail('没装不该起终端') }),
    (e) => e.status === 400 && e.message === '先装上再登录',
  );

  // 真实写文件并检查权限 / 启动参数 / 登录后只查那一家 / 成功后清掉并删文件
  const tmpDir = path.join(f.home, 'login-tmp');
  const launched = [];
  const polled = [];
  let checks = 0;
  const res = await I.startLogin('codex', {
    platform: 'mac',
    tmpDir,
    findExecFn: () => ({ file: macExe, args: [] }),
    spawnFn: (file, args) => {
      const c = new EventEmitter();
      c.unref = () => {};
      launched.push({ file, args });
      setImmediate(() => c.emit('exit', 0));
      return c;
    },
    checkOneFn: async (tool) => {
      polled.push(tool);
      return { state: ++checks >= 2 ? 'ready' : 'signed-out' };
    },
    pollIntervalMs: 25,
    timeoutMs: 5000,
  });
  const expectedFile = path.join(tmpDir, '登录-codex.command');
  assert.deepEqual(launched, [{ file: 'open', args: ['-a', 'Terminal', expectedFile] }]);
  assert.equal(res.login.tool, 'codex');
  assert.ok(fs.existsSync(expectedFile));
  if (process.platform !== 'win32') assert.equal(fs.statSync(expectedFile).mode & 0o777, 0o700);
  assert.ok(await until(() => I.getLoginState() === null, 4000));
  assert.ok(polled.length >= 2);
  assert.ok(polled.every((t) => t === 'codex'));
  assert.equal(fs.existsSync(expectedFile), false);

  // 登录超时也清掉 login 并删文件
  await I.startLogin('claude', {
    platform: 'mac',
    tmpDir,
    findExecFn: () => ({ file: macExe, args: [] }),
    spawnFn: () => {
      const c = new EventEmitter();
      c.unref = () => {};
      setImmediate(() => c.emit('exit', 0));
      return c;
    },
    checkOneFn: async () => ({ state: 'signed-out' }),
    pollIntervalMs: 20,
    timeoutMs: 70,
  });
  const claudeFile = path.join(tmpDir, '登录-claude.command');
  assert.ok(fs.existsSync(claudeFile));
  assert.ok(await until(() => I.getLoginState() === null, 4000));
  assert.equal(fs.existsSync(claudeFile), false);
});

test('checkOneEngine 只查那一家并自动恢复职位，不碰另外两家', async (t) => {
  const f = await fixture(t);
  const { C } = f;
  const { S } = await loadModules(f);
  const keys = ['claude', 'codex', 'gemini'];
  const calls = (k) => C.readText(path.join(f.home, `${k}.log`), '').trim().split('\n').filter(Boolean);
  const commands = {};
  for (const key of keys) {
    commands[key] = writeCommand(path.join(f.home, `${key}-only.mjs`), `
      const fs = require('node:fs');
      const key = '${key}';
      const args = process.argv.slice(2);
      const action = args.join(' ');
      const reply = JSON.parse(fs.readFileSync(__dirname + '/one-reply.json'));
      fs.appendFileSync(__dirname + '/' + key + '.log', action + '\\n');
      if (action === '--version') console.log('1.2.3');
      else if (key === 'claude') { console.log(JSON.stringify({ loggedIn: reply[key] === 'ready' })); process.exitCode = reply[key] === 'ready' ? 0 : 1; }
      else if (key === 'codex') { console.error(reply[key] === 'ready' ? 'Logged in using ChatGPT' : 'Not logged in'); process.exitCode = reply[key] === 'ready' ? 0 : 1; }
      else if (reply[key] === 'ready') console.log(JSON.stringify({ groups: [{ name: 'Gemini', buckets: [{ id: 'gemini-5h', remaining_fraction: 1 }] }] }));
      else { console.error('Please sign in first.'); process.exitCode = 1; }
    `);
  }
  C.writeJSON(path.join(f.home, 'one-reply.json'), { claude: 'ready', codex: 'signed-out', gemini: 'signed-out' });
  C.writeJSON(path.join(C.STATE, 'detected.json'), Object.fromEntries(keys.map((k) => [k, { command: commands[k] }])));
  await S.checkSetup();
  assert.ok(C.enginesOff().codex?.auto);
  assert.ok(C.enginesOff().gemini?.auto);
  const beforeClaude = calls('claude').length;
  const beforeCodex = calls('codex').length;
  const beforeGemini = calls('gemini').length;

  C.writeJSON(path.join(f.home, 'one-reply.json'), { claude: 'ready', codex: 'ready', gemini: 'signed-out' });
  const entry = await S.checkOneEngine('codex');
  assert.equal(entry.state, 'ready');
  assert.equal(calls('codex').length, beforeCodex + 2);
  assert.equal(calls('claude').length, beforeClaude);
  assert.equal(calls('gemini').length, beforeGemini);
  assert.equal(C.enginesOff().codex, undefined);
  assert.ok(C.enginesOff().gemini?.auto);
  assert.equal(S.getSetup().engines.codex.state, 'ready');
  assert.equal(S.getSetup().engines.gemini.state, 'signed-out');
});

test('git 检查：Mac 上绝不直接跑 git，结果写进 setup.json，steps 不变，formatSetup 带 Git', async (t) => {
  const f = await fixture(t);
  const { S } = await loadModules(f);

  const mockExec = (log, responder) => (cmd, args, _opts, cb) => {
    log.push([cmd, args]);
    const r = responder(cmd, args);
    setImmediate(() => cb(r.err || null, r.out || '', r.stderr || ''));
  };

  // Mac 没装 Homebrew git 也没装 CLT：只调 xcode-select -p，绝不调 git
  const missLog = [];
  const miss = await S.checkGit({
    platform: 'mac',
    exists: () => false,
    dirExists: () => false,
    exec: mockExec(missLog, () => ({ err: Object.assign(new Error('exit 2'), { code: 2 }) })),
  });
  assert.deepEqual(missLog, [['xcode-select', ['-p']]]);
  assert.equal(miss.state, 'missing');
  assert.equal(miss.fix.command, 'xcode-select --install');

  // Mac 有 Homebrew git：只跑绝对路径
  const brewLog = [];
  const brew = await S.checkGit({
    platform: 'mac',
    exists: (p) => p === '/opt/homebrew/bin/git',
    exec: mockExec(brewLog, () => ({ out: 'git version 2.47.1\n' })),
  });
  assert.deepEqual(brewLog, [['/opt/homebrew/bin/git', ['--version']]]);
  assert.equal(brew.state, 'ready');
  assert.equal(brew.version, '2.47.1');
  assert.equal(brew.fix, null);

  // Mac 有 CLT：先跑 xcode-select -p，再跑 CLT 目录里的绝对路径 git
  const cltLog = [];
  const clt = await S.checkGit({
    platform: 'mac',
    exists: (p) => p === '/Library/Developer/CommandLineTools/usr/bin/git',
    dirExists: (d) => d === '/Library/Developer/CommandLineTools',
    exec: mockExec(cltLog, (cmd) => (cmd === 'xcode-select'
      ? { out: '/Library/Developer/CommandLineTools\n' }
      : { out: 'git version 2.39.5 (Apple Git-154)\n' })),
  });
  assert.deepEqual(cltLog, [
    ['xcode-select', ['-p']],
    ['/Library/Developer/CommandLineTools/usr/bin/git', ['--version']],
  ]);
  assert.equal(clt.state, 'ready');
  assert.equal(clt.version, '2.39.5');

  // Windows 直接跑 git --version
  const winLog = [];
  const winMiss = await S.checkGit({
    platform: 'win',
    exec: mockExec(winLog, () => ({ err: Object.assign(new Error('missing'), { code: 'ENOENT' }) })),
  });
  assert.deepEqual(winLog, [['git', ['--version']]]);
  assert.equal(winMiss.state, 'missing');
  assert.equal(winMiss.fix.url, 'https://git-scm.com/download/win');

  // steps 键名不变；formatSetup 带 Git
  const setup = S.getSetup();
  assert.deepEqual(Object.keys(setup.steps), ['claude', 'project', 'talk']);
  const text = S.formatSetup({ engines: setup.engines, git: winMiss });
  assert.match(text, /还没装 Git/);
  assert.match(text, /https:\/\/git-scm\.com\/download\/win/);
});

test('HTTP 接口：口令校验、ZK_JOB 拦截、拒绝非法工具与多余参数、返回 git/install/login，setup-install 不算未归属事件', async (t) => {
  const f = await fixture(t);
  const { H } = await loadModules(f);
  f.config({
    claude: { command: path.join(f.home, 'no-claude') },
    codex: { command: path.join(f.home, 'no-codex') },
    gemini: { command: path.join(f.home, 'no-gemini') },
  });
  const request = await api(f);

  // 无口令一律 403
  for (const route of ['/api/setup/install', '/api/setup/install/stop', '/api/setup/login']) {
    assert.equal((await request(route, 'POST', { tool: 'claude' }, { withToken: false })).code, 403);
  }

  // 外派任务（ZK_JOB）里不能调
  const prevJob = process.env.ZK_JOB;
  process.env.ZK_JOB = 'cc-test-job';
  t.after(() => {
    if (prevJob === undefined) delete process.env.ZK_JOB;
    else process.env.ZK_JOB = prevJob;
  });
  for (const route of ['/api/setup/install', '/api/setup/install/stop', '/api/setup/login']) {
    assert.equal((await request(route, 'POST', { tool: 'claude' })).code, 403);
  }
  delete process.env.ZK_JOB;

  // 非法工具和多余参数不会执行
  for (const body of [{ tool: 'evil', command: 'echo PWNED' }, { tool: '__proto__' }, { tool: '' }, {}]) {
    assert.equal((await request('/api/setup/install', 'POST', body)).code, 400);
  }
  assert.equal((await request('/api/setup/login', 'POST', { tool: 'git' })).code, 400);
  const notInstalled = await request('/api/setup/login', 'POST', { tool: 'claude', command: 'echo PWNED' });
  assert.equal(notInstalled.code, 400);
  assert.equal(notInstalled.body.error, '先装上再登录');

  // 没在装时点停止回 200
  const stopped = await request('/api/setup/install/stop', 'POST', {});
  assert.equal(stopped.code, 200);
  assert.equal(stopped.body.install, null);
  assert.equal(stopped.body.login, null);
  assert.ok(stopped.body.git && typeof stopped.body.git.state === 'string');

  const state = (await request('/api/state')).body;
  assert.deepEqual(state.setup, stopped.body);

  // setup-install 事件不计入「近 7 天未归属项目的记录」
  f.C.appendEvent({ event: 'setup-install', tool: 'claude', ok: true, durationMs: 1200, text: '装好了 Claude Code' });
  const unassigned = H.healthChecks({}).checks.find((c) => c.key === 'unassigned');
  assert.equal(unassigned.ok, true);
});
