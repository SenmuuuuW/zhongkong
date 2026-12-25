// 点一下就装、打开终端登录的后台。安装命令和登录命令全部写死在代码里，不接受请求里的任何别的参数。
// 安装和登录的进行状态只放内存；原始输出只用来提取最后一行和判断失败原因，不存盘、不进动态。
import cp from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import * as C from './core.mjs';
import {
  commandAvailable,
  ensureToolPaths,
  killTree,
  platformName,
  platformWording,
  powershellCommand,
  resolveCommand,
  spawnOptions,
  toolInstallDirs,
  userHome,
  withoutDeepSeekKey,
} from './platform.mjs';
import { INSTALL_HINT, INSTALL_URL } from './deepseek.mjs';
import { checkGit, checkOneEngine, checkSetup, getSetup, gitFix, registerSetupRuntime, setupFix } from './setup.mjs';

export const INSTALL_TOOLS = ['claude', 'codex', 'deepseek', 'gemini', 'git'];
export const LOGIN_TOOLS = ['claude', 'codex', 'gemini'];
export const TOOL_NAME = {
  claude: C.ENGINE_NAME.claude,
  codex: C.ENGINE_NAME.codex,
  deepseek: C.ENGINE_NAME.deepseek,
  gemini: C.ENGINE_NAME.gemini,
  git: 'Git',
};

const WIN_GIT_URL = 'https://git-scm.com/download/win';
const WIN_GIT_CMD = 'winget install --id Git.Git -e --source winget --accept-source-agreements --accept-package-agreements';
const DEFAULT_INSTALL_TIMEOUT_MS = 15 * 60000;
const GIT_INSTALL_TIMEOUT_MS = 30 * 60000;
const DEFAULT_POLL_MS = 5000;
const DEFAULT_LOGIN_TIMEOUT_MS = 10 * 60000;
const DEFAULT_KILL_GRACE_MS = 1500;
const DEFAULT_GROUP_POLL_MS = 50;
const MAX_LINE_CHARS = 160;
const LAST_LINE_BUF_MAX = 8192;
const DIAG_HEAD_MAX = 4096;
const DIAG_TAIL_MAX = 12288;
const CURL_NET_CODES = new Set([6, 7, 28, 35, 56]);
const LOGIN_DONE_HINT = '登录好了就可以关掉这个窗口，回到 Yggdrasil';

// 只写死各家官方安装地址和系统 Git 安装方式；不要把请求里的任何内容拼进命令。
const INSTALL_SCRIPTS = {
  claude: {
    mac: 'curl -fsSL https://claude.ai/install.sh | bash',
    win: 'irm https://claude.ai/install.ps1 | iex',
  },
  codex: {
    mac: 'curl -fsSL https://chatgpt.com/codex/install.sh | sh',
    win: 'irm https://chatgpt.com/codex/install.ps1 | iex',
    env: { CODEX_NON_INTERACTIVE: '1' },
  },
  deepseek: {
    mac: `open ${INSTALL_URL}`,
    win: `Start-Process '${INSTALL_URL}'`,
  },
  gemini: {
    mac: 'curl -fsSL https://antigravity.google/cli/install.sh | bash',
    win: 'irm https://antigravity.google/cli/install.ps1 | iex',
  },
  git: {
    mac: 'xcode-select --install',
    win: WIN_GIT_CMD,
  },
};

const LOGIN_FALLBACK_CMD = {
  claude: 'claude',
  codex: 'codex',
  gemini: 'agy',
};

const ANSI_OSC_RE = /\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g;
const ANSI_CSI_RE = /\x1b\[[0-9;?]*[ -/]*[@-~]/g;
const ANSI_ESC_RE = /\x1b[@-Z\\-_]/g;
const CTRL_RE = /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g;

const MISSING_WINGET_RE = /\bwinget\b.*(?:not recognized|CommandNotFoundException|无法将.*识别|找不到)|无法将['"‘“]?winget/i;
const DISK_FULL_RE = /no space left on device|disk (?:is )?full|not enough space|insufficient disk|there is not enough space on the disk|ENOSPC|磁盘空间不足|空间不足/i;
const PERMISSION_RE = /permission denied|EACCES|EPERM|access (?:is )?denied|unauthorizedaccess|requires elevation|run as administrator|operation not permitted|没有权限|权限不足|拒绝访问|需要管理员/i;
const NETWORK_RE = /could not resolve host|failed to connect|connection (?:refused|reset|timed out|closed)|network is unreachable|no route to host|temporary failure in name resolution|name or service not known|unable to connect to the remote server|remote name could not be resolved|ssl connect error|tls handshake|fetch failed|the operation has timed out|\btimed out\b|no internet|internet connection|无法连接到远程服务器|未能解析此远程名称|基础连接已经关闭|操作超时|找不到主机|无法解析主机|网络不可达/i;

function badRequest(message, status = 400) {
  return Object.assign(new Error(message), { status });
}

function isInstallTool(tool) {
  return typeof tool === 'string' && Object.hasOwn(INSTALL_SCRIPTS, tool);
}

function isLoginTool(tool) {
  return typeof tool === 'string' && LOGIN_TOOLS.includes(tool);
}

function hasCommand(cmd, platform, env) {
  try {
    return commandAvailable(cmd, process.cwd(), platform, { env });
  } catch {
    return false;
  }
}

export function manualFor(tool, platform = platformName(), { missingWinget = false } = {}) {
  const plat = platformName(platform);
  if (tool === 'git') {
    if (plat === 'win') {
      return missingWinget
        ? { text: '打开下载页面安装 Git，装完重开 Yggdrasil', command: '', url: WIN_GIT_URL }
        : { text: '可以手动运行这条命令安装 Git，或直接去官网下载', command: WIN_GIT_CMD, url: WIN_GIT_URL };
    }
    return { text: '可以在终端运行这条命令弹出系统安装窗口', command: gitFix('missing', plat).command, url: '' };
  }
  const fix = setupFix(tool, 'missing', plat);
  if (tool === 'deepseek') return fix;
  return {
    text: `可以在终端粘贴这条命令手动安装 ${TOOL_NAME[tool]}`,
    command: fix?.command || '',
    url: fix?.url || '',
  };
}

export function installCommandSpec(tool, platform = platformName(), env = process.env) {
  if (!isInstallTool(tool)) return null;
  const plat = platformName(platform);
  if (plat === 'linux' && tool === 'git') return null;
  const entry = INSTALL_SCRIPTS[tool];
  const isWin = plat === 'win';
  const script = isWin ? entry.win : entry.mac;
  const timeoutMs = tool === 'git' ? GIT_INSTALL_TIMEOUT_MS : DEFAULT_INSTALL_TIMEOUT_MS;
  const childEnv = withoutDeepSeekKey({ ...env, ...entry.env }, plat);
  if (isWin) {
    // 从 PowerShell 7 里启动的中控会带着它的模块路径，系统自带的 5.1 拿到后连 Get-FileHash 都找不到，官方脚本会装到一半失败。
    // 去掉它，5.1 会用自己默认的
    for (const key of Object.keys(childEnv)) if (key.toLowerCase() === 'psmodulepath') delete childEnv[key];
    return {
      file: powershellCommand({ env }),
      args: ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', `$ErrorActionPreference='Stop'; $ProgressPreference='SilentlyContinue'; ${script}`],
      env: childEnv,
      timeoutMs,
      manual: manualFor(tool, plat),
    };
  }
  return {
    file: '/bin/bash',
    args: ['-c', `set -o pipefail; ${script}`],
    env: childEnv,
    timeoutMs,
    manual: manualFor(tool, plat),
  };
}

function maskHome(text, home) {
  if (!home) return text;
  const trimmed = String(home).replace(/[\\/]+$/, '');
  if (!trimmed || trimmed === '/' || /^[A-Za-z]:$/.test(trimmed)) return text;
  const variants = new Set([trimmed, trimmed.replace(/\\/g, '/'), trimmed.replace(/\//g, '\\')]);
  let out = text;
  for (const v of variants) {
    const esc = v.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const isWinPath = /^[A-Za-z]:[\\/]/.test(v) || v.startsWith('\\\\');
    const re = new RegExp(`${esc}(?=$|[\\\\/\\s'"\`),;:。，；）\\]>])`, isWinPath ? 'gi' : 'g');
    out = out.replace(re, '~');
  }
  return out;
}

// 取最后一行非空输出，去掉颜色控制符和回车覆盖的进度条，主目录换成 ~，最多 160 字。
export function cleanInstallLine(rawText, home = userHome()) {
  if (!rawText) return '';
  const stripped = String(rawText)
    .replace(ANSI_OSC_RE, '')
    .replace(ANSI_CSI_RE, '')
    .replace(ANSI_ESC_RE, '')
    .replace(CTRL_RE, '')
    .replace(/\r\n/g, '\n');
  const lines = stripped.split('\n');
  let chosen = '';
  for (let i = lines.length - 1; i >= 0; i--) {
    const parts = lines[i].split('\r');
    for (let j = parts.length - 1; j >= 0; j--) {
      const candidate = parts[j].replace(/\t+/g, ' ').trim();
      if (candidate) {
        chosen = candidate;
        break;
      }
    }
    if (chosen) break;
  }
  if (!chosen) return '';
  const masked = maskHome(chosen, home);
  const chars = [...masked];
  return chars.length > MAX_LINE_CHARS ? chars.slice(0, MAX_LINE_CHARS - 1).join('') + '…' : masked;
}

function timeoutMessage(tool, timeoutMs) {
  const min = Math.max(1, Math.round(timeoutMs / 60000));
  if (tool === 'git') return `等了 ${min} 分钟还没装好 Git，先停掉了。装好后再点「重新检查」`;
  return `超过 ${min} 分钟没装完，已经停掉了`;
}

export function classifyInstallFailure(code, output = '', { tool, platform = platformName(), timedOut = false, timeoutMs = DEFAULT_INSTALL_TIMEOUT_MS, signal = null, spawnError = null } = {}) {
  const plat = platformName(platform);
  const text = String(output || '');
  if (timedOut) return { why: timeoutMessage(tool, timeoutMs), missingWinget: false };
  if (tool === 'git' && plat === 'win' && MISSING_WINGET_RE.test(text)) {
    return { why: '这台电脑没有 winget，请点下面的下载链接手动装 Git', missingWinget: true };
  }
  if (DISK_FULL_RE.test(text)) {
    return { why: '磁盘空间不够了，清出一点空间后再试', missingWinget: false };
  }
  if (PERMISSION_RE.test(text)) {
    return { why: '没有写入权限，换手动安装试试', missingWinget: false };
  }
  if ((plat !== 'win' && tool !== 'git' && CURL_NET_CODES.has(code)) || NETWORK_RE.test(text)) {
    return { why: '没连上网或连不上官方地址，检查网络后再试', missingWinget: false };
  }
  if (spawnError) {
    return { why: '没能启动安装程序，请用下面的命令手动装', missingWinget: false };
  }
  if (Number.isInteger(code)) {
    return { why: `没装成，退出码 ${code}`, missingWinget: false };
  }
  if (signal) {
    return { why: '没装成，安装被中断了', missingWinget: false };
  }
  return { why: '没装成，退出码 未知', missingWinget: false };
}

function defaultKill(pid, { force = false, platform } = {}) {
  return killTree(pid, { force, platform });
}

function defaultSpawn(file, args, options) {
  return cp.spawn(file, args, options);
}

// ---------- 内存状态 ----------
let installState = null;
let activeInstall = null;
let installGen = 0;

let loginState = null;
let activeLogin = null;
let loginGen = 0;

function cloneInstall(state) {
  if (!state) return null;
  return {
    tool: state.tool,
    status: state.status,
    startedAt: state.startedAt,
    endedAt: state.endedAt,
    line: state.line,
    why: state.why,
    manual: state.manual ? { ...state.manual } : null,
  };
}

export function getInstallState() {
  return cloneInstall(installState);
}

function clearLoginHandle({ removeFile = false } = {}) {
  const prev = activeLogin;
  activeLogin = null;
  loginState = null;
  if (!prev) return;
  clearInterval(prev.timer);
  if (removeFile && prev.scriptPath) {
    try { prev.rmFn(prev.scriptPath, { force: true }); } catch {}
  }
}

export function getLoginState(now = Date.now()) {
  if (!loginState) return null;
  if (activeLogin && now >= activeLogin.deadline) {
    clearLoginHandle({ removeFile: true });
    return null;
  }
  return { ...loginState };
}

export function resetSetupInstallState() {
  installGen++;
  if (activeInstall) {
    clearTimeout(activeInstall.timer);
    clearTimeout(activeInstall.killTimer);
    clearTimeout(activeInstall.settleTimer);
    clearInterval(activeInstall.pollTimer);
    clearInterval(activeInstall.groupPollTimer);
    activeInstall = null;
  }
  installState = null;
  loginGen++;
  clearLoginHandle({ removeFile: false });
}

registerSetupRuntime({
  install: () => getInstallState(),
  login: () => getLoginState(),
});

// ---------- 安装 ----------
function defaultGroupAlive(pid, platform, child) {
  if (!Number.isSafeInteger(pid) || pid <= 0) return false;
  if (platform === 'win') {
    return !!child && child.exitCode === null && child.signalCode === null;
  }
  try {
    process.kill(-pid, 0);
    return true;
  } catch (err) {
    return err?.code !== 'ESRCH';
  }
}

// 按整组发信号，不以最外层进程是否已退出为准；ESRCH 说明整组已经没了。
function sendGroupKill(handle, force = false) {
  const pid = handle.groupPid;
  if (!Number.isSafeInteger(pid) || pid <= 0) return 'gone';
  try {
    const res = handle.killFn(pid, { force, platform: handle.platform });
    if (handle.platform === 'win') return res ? 'sent' : 'gone';
    return 'sent';
  } catch (err) {
    if (err?.code === 'ESRCH') return 'gone';
    return 'error';
  }
}

function isGroupGone(handle) {
  if (!handle.groupPid) return true;
  if (!handle.isGroupAliveFn(handle.groupPid, handle.platform, handle.child)) {
    handle.groupPid = null;
    return true;
  }
  return false;
}

function stopHandleProcess(handle, onGone) {
  clearTimeout(handle.timer);
  handle.timer = null;
  clearInterval(handle.pollTimer);
  handle.pollTimer = null;
  if (!handle.groupPid) return false;
  handle.stopping = true;
  if (sendGroupKill(handle, false) === 'gone' || isGroupGone(handle)) {
    handle.groupPid = null;
    return false;
  }
  const checkDone = () => {
    if (handle.done) return true;
    if (isGroupGone(handle)) {
      onGone();
      return true;
    }
    return false;
  };
  clearInterval(handle.groupPollTimer);
  handle.groupPollTimer = setInterval(checkDone, handle.groupPollMs);
  handle.groupPollTimer.unref?.();
  clearTimeout(handle.killTimer);
  handle.killTimer = setTimeout(() => {
    if (checkDone()) return;
    if (sendGroupKill(handle, true) === 'gone' || checkDone()) {
      handle.groupPid = null;
      onGone();
    }
  }, handle.killGraceMs);
  handle.killTimer.unref?.();
  return true;
}

function recordInstallEvent(appendEventFn, { tool, ok, startedAt, endedAt }) {
  try {
    appendEventFn({
      event: 'setup-install',
      tool,
      ok,
      durationMs: Math.max(0, endedAt - startedAt),
      text: ok ? `装好了 ${TOOL_NAME[tool]}` : `没装成 ${TOOL_NAME[tool]}`,
    });
  } catch {}
}

function isToolFound(tool, setup) {
  if (tool === 'git') return setup?.git?.state === 'ready';
  const eng = setup?.engines?.[tool];
  return eng?.state === 'ready' || eng?.state === 'signed-out' || (eng?.state === 'unknown' && !!eng?.version);
}

export function startInstall(tool, opts = {}) {
  if (activeInstall) {
    throw badRequest(`正在装 ${TOOL_NAME[activeInstall.tool]}，等它装完`, 409);
  }
  if (!isInstallTool(tool)) {
    throw badRequest('只能安装 Claude Code、Codex、Antigravity 或 Git', 400);
  }
  const plat = platformName(opts.platform);
  const env = opts.env ?? process.env;
  const home = opts.home ?? userHome();
  const spawnFn = opts.spawnFn ?? defaultSpawn;
  const killFn = opts.killFn ?? defaultKill;
  const isGroupAliveFn = opts.isGroupAliveFn ?? defaultGroupAlive;
  const hasCmd = opts.hasCmd ?? hasCommand;
  const checkSetupFn = opts.checkSetupFn ?? checkSetup;
  const checkGitFn = opts.checkGitFn ?? checkGit;
  const ensurePathsFn = opts.ensurePathsFn ?? ensureToolPaths;
  const appendEventFn = opts.appendEventFn ?? C.appendEvent;
  const now = opts.now ?? Date.now;
  const pollIntervalMs = opts.pollIntervalMs ?? DEFAULT_POLL_MS;
  const killGraceMs = opts.killGraceMs ?? DEFAULT_KILL_GRACE_MS;
  const groupPollMs = opts.groupPollMs ?? DEFAULT_GROUP_POLL_MS;

  const spec = installCommandSpec(tool, plat, env);
  if (!spec) {
    throw badRequest(`当前系统不支持一键安装 ${TOOL_NAME[tool]}`, 400);
  }
  const timeoutMs = opts.timeoutMs ?? spec.timeoutMs;
  const startedAt = now();

  // Windows 没装 winget 时直接算失败，给出 Git 官方下载地址。
  if (tool === 'git' && plat === 'win' && !hasCmd('winget', plat, env)) {
    const endedAt = now();
    installState = {
      tool,
      status: 'failed',
      startedAt,
      endedAt,
      line: '',
      why: '这台电脑没有 winget，请点下面的下载链接手动装 Git',
      manual: manualFor('git', plat, { missingWinget: true }),
    };
    recordInstallEvent(appendEventFn, { tool, ok: false, startedAt, endedAt });
    return getSetup();
  }

  let lastLineBuf = '';
  let diagHead = '';
  let diagTail = '';
  const appendOutput = (chunk) => {
    const text = typeof chunk === 'string' ? chunk : chunk.toString('utf8');
    if (!text) return;
    lastLineBuf += text;
    if (lastLineBuf.length > LAST_LINE_BUF_MAX) {
      const cut = lastLineBuf.indexOf('\n', lastLineBuf.length - LAST_LINE_BUF_MAX);
      lastLineBuf = cut >= 0 ? lastLineBuf.slice(cut + 1) : lastLineBuf.slice(-LAST_LINE_BUF_MAX);
    }
    if (diagHead.length < DIAG_HEAD_MAX) {
      diagHead += text.slice(0, DIAG_HEAD_MAX - diagHead.length);
    }
    diagTail += text;
    if (diagTail.length > DIAG_TAIL_MAX) diagTail = diagTail.slice(-DIAG_TAIL_MAX);
    const cleaned = cleanInstallLine(lastLineBuf, home);
    if (cleaned && installState?.status === 'running' && activeInstall?.generation === gen) {
      installState.line = cleaned;
    }
  };
  const diagOutput = () => `${diagHead}\n${diagTail}`;

  const gen = ++installGen;
  installState = {
    tool,
    status: 'running',
    startedAt,
    endedAt: null,
    line: '',
    why: '',
    manual: null,
  };

  let resolveDone;
  const donePromise = new Promise((resolve) => { resolveDone = resolve; });

  const handle = {
    tool,
    platform: plat,
    generation: gen,
    child: null,
    groupPid: null,
    timer: null,
    killTimer: null,
    settleTimer: null,
    pollTimer: null,
    groupPollTimer: null,
    killFn,
    isGroupAliveFn,
    killGraceMs,
    groupPollMs,
    stopping: false,
    stopRequested: false,
    timedOut: false,
    done: false,
    deadline: startedAt + timeoutMs,
    donePromise,
    finish(status, { why = '', manual = null } = {}) {
      if (handle.done) return;
      handle.done = true;
      clearTimeout(handle.timer);
      clearTimeout(handle.killTimer);
      clearTimeout(handle.settleTimer);
      clearInterval(handle.pollTimer);
      clearInterval(handle.groupPollTimer);
      handle.timer = handle.killTimer = handle.settleTimer = handle.pollTimer = handle.groupPollTimer = null;
      handle.child = null;
      handle.groupPid = null;
      lastLineBuf = '';
      diagHead = '';
      diagTail = '';
      const endedAt = now();
      if (activeInstall === handle) activeInstall = null;
      if (gen === installGen) {
        installState = {
          tool,
          status,
          startedAt,
          endedAt,
          line: installState?.line || '',
          why,
          manual: status === 'failed' ? manual : null,
        };
      }
      if (status === 'done' || status === 'failed') {
        recordInstallEvent(appendEventFn, { tool, ok: status === 'done', startedAt, endedAt });
      }
      resolveDone();
    },
  };
  activeInstall = handle;

  const failTimeout = () => {
    if (handle.done || handle.stopRequested) return;
    handle.timedOut = true;
    const manual = manualFor(tool, plat);
    const why = timeoutMessage(tool, timeoutMs);
    const finishTimeout = () => handle.finish('failed', { why, manual });
    if (!stopHandleProcess(handle, finishTimeout)) {
      finishTimeout();
      return;
    }
    handle.settleTimer = setTimeout(finishTimeout, killGraceMs + 1500);
    handle.settleTimer.unref?.();
  };

  handle.timer = setTimeout(failTimeout, timeoutMs);
  handle.timer.unref?.();

  let child;
  try {
    child = spawnFn(spec.file, spec.args, spawnOptions({
      stdio: ['ignore', 'pipe', 'pipe'],
      env: spec.env,
      detached: plat !== 'win',
    }, plat));
  } catch (err) {
    const info = classifyInstallFailure(null, '', { tool, platform: plat, spawnError: err });
    handle.finish('failed', { why: info.why, manual: manualFor(tool, plat, info) });
    return getSetup();
  }
  handle.child = child;
  handle.groupPid = Number.isSafeInteger(child?.pid) && child.pid > 0 ? child.pid : null;
  child.stdout?.setEncoding?.('utf8');
  child.stderr?.setEncoding?.('utf8');
  child.stdout?.on?.('data', appendOutput);
  child.stderr?.on?.('data', appendOutput);

  let exited = false;
  child.once?.('error', (err) => {
    if (exited || handle.done) return;
    exited = true;
    handle.child = null;
    if (handle.stopRequested) {
      handle.finish('stopped', { why: '已停止安装' });
      return;
    }
    if (handle.timedOut) {
      handle.finish('failed', { why: timeoutMessage(tool, timeoutMs), manual: manualFor(tool, plat) });
      return;
    }
    const info = classifyInstallFailure(null, diagOutput(), { tool, platform: plat, spawnError: err });
    handle.finish('failed', { why: info.why, manual: manualFor(tool, plat, info) });
  });

  const startMacGitPoll = () => {
    // 「在弹出的系统窗口里点安装」由页面写，这里把命令自己的英文输出收掉
    if (installState?.status === 'running' && activeInstall === handle) installState.line = '';
    let polling = false;
    handle.pollTimer = setInterval(async () => {
      if (handle.done || handle !== activeInstall || polling) return;
      if (now() >= handle.deadline) {
        handle.timedOut = true;
        handle.finish('failed', { why: timeoutMessage(tool, timeoutMs), manual: manualFor(tool, plat) });
        return;
      }
      polling = true;
      let ready = false;
      try {
        const res = await checkGitFn({ platform: plat, env });
        ready = res?.state === 'ready';
      } catch {}
      polling = false;
      if (handle.done || handle !== activeInstall || handle.stopRequested || handle.timedOut) return;
      if (!ready) return;
      clearInterval(handle.pollTimer);
      handle.pollTimer = null;
      try {
        ensurePathsFn({ env, home, platform: plat });
        await checkSetupFn({ fresh: true });
      } catch {}
      if (handle.done || handle !== activeInstall || handle.stopRequested || handle.timedOut) return;
      handle.finish('done', { why: '', manual: null });
    }, pollIntervalMs);
    handle.pollTimer.unref?.();
  };

  const verifyInstalled = async () => {
    const prevLine = installState?.line || '';
    if (installState?.status === 'running' && activeInstall === handle && !prevLine) {
      installState.line = '装完了，正在检查……';
    }
    let setup = null;
    try {
      ensurePathsFn({ env, home, platform: plat });
      setup = await checkSetupFn({ fresh: true });
    } catch {}
    if (handle.done || handle !== activeInstall || handle.stopRequested || handle.timedOut) return;
    if (installState?.status === 'running' && activeInstall === handle && !prevLine) {
      installState.line = '';
    }
    if (!isToolFound(tool, setup)) {
      handle.finish('failed', {
        why: `装完了却找不到 ${TOOL_NAME[tool]}，重开 Yggdrasil 再检查一次`,
        manual: manualFor(tool, plat),
      });
      return;
    }
    handle.finish('done', { why: '', manual: null });
  };

  child.once?.('close', (code, signal) => {
    if (exited || handle.done) return;
    exited = true;
    handle.child = null;
    if (handle.stopRequested) {
      if (isGroupGone(handle)) {
        handle.finish('stopped', { why: '已停止安装' });
      }
      return;
    }
    if (handle.timedOut) {
      if (isGroupGone(handle)) {
        handle.finish('failed', { why: timeoutMessage(tool, timeoutMs), manual: manualFor(tool, plat) });
      }
      return;
    }
    handle.groupPid = null;
    if (code !== 0) {
      const info = classifyInstallFailure(code, diagOutput(), { tool, platform: plat, signal });
      handle.finish('failed', { why: info.why, manual: manualFor(tool, plat, info) });
      return;
    }
    if (tool === 'git' && plat === 'mac') {
      startMacGitPoll();
      return;
    }
    if (tool === 'deepseek') {
      installState.line = INSTALL_HINT;
      handle.finish('done', { why: INSTALL_HINT });
      return;
    }
    verifyInstalled();
  });

  return getSetup();
}

// 后台退出时立刻给正在装的进程组发停止信号（Windows 走 killTree），不等结果、不抛错。
export function stopInstallNow() {
  const handle = activeInstall;
  if (!handle || handle.done) return;
  try {
    handle.stopRequested = true;
    clearTimeout(handle.timer);
    clearTimeout(handle.killTimer);
    clearTimeout(handle.settleTimer);
    clearInterval(handle.pollTimer);
    clearInterval(handle.groupPollTimer);
    handle.timer = handle.killTimer = handle.settleTimer = handle.pollTimer = handle.groupPollTimer = null;
    sendGroupKill(handle, false);
  } catch {}
}

export async function stopInstall(opts = {}) {
  const handle = activeInstall;
  if (!handle || handle.done) return getSetup();
  if (handle.stopping) {
    await handle.donePromise;
    return getSetup();
  }
  if (typeof opts.killFn === 'function') handle.killFn = opts.killFn;
  if (typeof opts.isGroupAliveFn === 'function') handle.isGroupAliveFn = opts.isGroupAliveFn;
  const killGraceMs = opts.killGraceMs ?? handle.killGraceMs;
  handle.killGraceMs = killGraceMs;
  handle.stopRequested = true;
  const finishStop = () => handle.finish('stopped', { why: '已停止安装' });
  if (!stopHandleProcess(handle, finishStop)) {
    finishStop();
    return getSetup();
  }
  handle.settleTimer = setTimeout(() => {
    if (handle.done) return;
    if (isGroupGone(handle)) finishStop();
    else handle.finish('failed', { why: '没能完全停掉安装进程，重开 Yggdrasil 后再试', manual: manualFor(handle.tool, handle.platform) });
  }, killGraceMs + 1500); // 不 unref：有人在等停止的结果，最多几秒
  await handle.donePromise;
  return getSetup();
}

// ---------- 登录 ----------
const psQuote = (s) => `'${String(s).replace(/['‘’‚‛]/g, (c) => c + c)}'`;

export function loginArgsFor(tool, platform = platformName()) {
  if (!isLoginTool(tool)) return null;
  if (tool === 'claude') return ['auth', 'login'];
  if (tool === 'codex') return ['login'];
  const parts = String(platformWording(platform).agyLogin || 'agy').trim().split(/\s+/).filter(Boolean);
  return parts.slice(1);
}

export function findExecutablePath(cmd, {
  platform = platformName(),
  env = process.env,
  home,
  cwd = process.cwd(),
  exists = (file) => {
    try { return fs.statSync(file).isFile(); } catch { return false; }
  },
  executable = (file) => {
    try {
      fs.accessSync(file, fs.constants.X_OK);
      return fs.statSync(file).isFile();
    } catch {
      return false;
    }
  },
} = {}) {
  const raw = String(cmd || '').trim();
  if (!raw) return null;
  const plat = platformName(platform);
  if (plat === 'win') {
    try {
      const r = resolveCommand(raw, [], { platform: 'win', env, cwd, home, exists });
      return { file: r.file, args: [...r.args] };
    } catch {
      return null;
    }
  }
  if (raw.includes('/')) {
    const file = path.isAbsolute(raw) ? raw : path.resolve(cwd, raw);
    return executable(file) ? { file, args: [] } : null;
  }
  const extraDirs = home === undefined
    ? [path.posix.join(userHome(), '.local', 'bin'), '/opt/homebrew/bin']
    : toolInstallDirs({ env, home, platform: plat });
  const baseDirs = String(env.PATH || '').split(':').filter(Boolean);
  const dirs = [...extraDirs, ...baseDirs];
  for (const dir of dirs) {
    const file = path.posix.join(dir, raw);
    if (executable(file)) return { file, args: [] };
  }
  return null;
}

export function buildMacLoginScript(tool, resolved, scriptPath, platform = 'mac') {
  const name = TOOL_NAME[tool];
  const args = loginArgsFor(tool, platform);
  const invoke = [resolved.file, ...(resolved.args || []), ...args].map(C.shQuote).join(' ');
  const cleanup = C.shQuote(`rm -f -- ${C.shQuote(scriptPath)}`);
  return [
    '#!/bin/bash',
    `trap ${cleanup} EXIT`,
    `echo ${C.shQuote(`正在打开 ${name} 登录……`)}`,
    'unset DEEPSEEK_API_KEY',
    invoke,
    'echo ""',
    `echo ${C.shQuote(LOGIN_DONE_HINT)}`,
    '',
  ].join('\n');
}

export function buildWinLoginScript(tool, resolved, scriptPath, platform = 'win') {
  const name = TOOL_NAME[tool];
  const args = loginArgsFor(tool, platform);
  const invoke = `& ${[resolved.file, ...(resolved.args || []), ...args].map(psQuote).join(' ')}`;
  const lines = [
    'try {',
    `  Write-Host ${psQuote(`正在打开 ${name} 登录……`)}`,
    '  $env:DEEPSEEK_API_KEY = $null',
    `  ${invoke}`,
    "  Write-Host ''",
    `  Write-Host ${psQuote(LOGIN_DONE_HINT)}`,
    '} finally {',
    `  Remove-Item -LiteralPath ${psQuote(scriptPath)} -Force -ErrorAction SilentlyContinue`,
    '}',
  ];
  return '\uFEFF' + lines.join('\r\n') + '\r\n';
}

export function buildWinLoginLaunch(scriptPath, psBin = 'powershell.exe') {
  const p = String(scriptPath);
  if (/[%!"\r\n]/.test(p)) {
    throw badRequest('Yggdrasil 目录路径包含特殊字符（% ! " 或换行），没法直接打开登录窗口，请手动运行登录命令', 400);
  }
  const ps = /\s/.test(psBin) ? `"${psBin}"` : psBin;
  const line = `start "" ${ps} -NoExit -NoProfile -ExecutionPolicy Bypass -File "${p}"`;
  return {
    file: 'cmd.exe',
    args: ['/d', '/s', '/c', `"${line}"`],
    windowsVerbatimArguments: true,
  };
}

function launchTerminal(launch, spawnFn, plat) {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(true), 5000);
    const finish = (ok) => { clearTimeout(timer); resolve(ok); };
    try {
      const child = spawnFn(launch.file, launch.args, spawnOptions({
        stdio: 'ignore',
        detached: true,
        ...(launch.windowsVerbatimArguments ? { windowsVerbatimArguments: true } : {}),
      }, plat));
      child.once?.('error', () => finish(false));
      child.once?.('exit', (code) => finish(code === 0));
      child.unref?.();
    } catch {
      finish(false);
    }
  });
}

export async function startLogin(tool, opts = {}) {
  if (!isLoginTool(tool)) {
    throw badRequest('只能登录 Claude Code、Codex 或 Antigravity', 400);
  }
  const plat = platformName(opts.platform);
  if (plat === 'linux') {
    throw badRequest('当前系统不支持自动打开登录窗口，请手动在终端运行登录命令', 400);
  }
  const env = opts.env ?? process.env;
  const cfg = opts.cfg ?? C.loadConfig();
  const tmpDir = opts.tmpDir ?? path.join(C.STATE, 'tmp');
  const spawnFn = opts.spawnFn ?? defaultSpawn;
  const ensurePathsFn = opts.ensurePathsFn ?? ensureToolPaths;
  const findExecFn = opts.findExecFn ?? findExecutablePath;
  const checkOneFn = opts.checkOneFn ?? checkOneEngine;
  const pollIntervalMs = opts.pollIntervalMs ?? DEFAULT_POLL_MS;
  const timeoutMs = opts.timeoutMs ?? DEFAULT_LOGIN_TIMEOUT_MS;
  const now = opts.now ?? Date.now;
  const rmFn = opts.rmFn ?? fs.rmSync;

  ensurePathsFn({ env, ...(opts.home !== undefined ? { home: opts.home } : {}), platform: plat });
  const cmd = cfg?.[tool]?.command || LOGIN_FALLBACK_CMD[tool];
  const resolved = findExecFn(cmd, { platform: plat, env, ...(opts.home !== undefined ? { home: opts.home } : {}) });
  if (!resolved?.file) {
    throw badRequest('先装上再登录', 400);
  }

  const ext = plat === 'win' ? '.ps1' : '.command';
  const scriptPath = path.join(tmpDir, `登录-${tool}${ext}`);
  const launch = plat === 'win'
    ? buildWinLoginLaunch(scriptPath, opts.psBin ?? powershellCommand({ env }))
    : { file: 'open', args: ['-a', 'Terminal', scriptPath] };

  const content = plat === 'win'
    ? buildWinLoginScript(tool, resolved, scriptPath, plat)
    : buildMacLoginScript(tool, resolved, scriptPath, plat);

  fs.mkdirSync(tmpDir, { recursive: true, mode: 0o700 });
  if (plat === 'win') {
    fs.writeFileSync(scriptPath, content, 'utf8');
  } else {
    fs.writeFileSync(scriptPath, content, { encoding: 'utf8', mode: 0o700 });
    fs.chmodSync(scriptPath, 0o700);
  }

  const ok = await launchTerminal(launch, spawnFn, plat);
  if (!ok) {
    try { rmFn(scriptPath, { force: true }); } catch {}
    throw badRequest('没能打开终端窗口，请手动运行登录命令', 500);
  }

  clearLoginHandle({ removeFile: false });
  const gen = ++loginGen;
  const startedAt = now();
  loginState = { tool, startedAt };
  const handle = {
    tool,
    generation: gen,
    scriptPath,
    rmFn,
    deadline: startedAt + timeoutMs,
    timer: null,
    busy: false,
  };
  handle.timer = setInterval(async () => {
    if (activeLogin !== handle || handle.generation !== loginGen) return;
    if (now() >= handle.deadline) {
      clearLoginHandle({ removeFile: true });
      return;
    }
    if (handle.busy) return;
    handle.busy = true;
    let entry = null;
    try {
      entry = await checkOneFn(tool);
    } catch {}
    handle.busy = false;
    if (activeLogin !== handle || handle.generation !== loginGen) return;
    if (entry?.state === 'ready') {
      clearLoginHandle({ removeFile: true });
    }
  }, pollIntervalMs);
  handle.timer.unref?.();
  activeLogin = handle;

  return getSetup();
}
