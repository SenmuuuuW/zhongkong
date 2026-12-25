// 安装与登录状态。命令的原始输出只在解析时使用，尤其不能保存 claude auth status 的账号资料。
import fs from 'node:fs';
import path from 'node:path';
import * as C from './core.mjs';
import { historyEvents } from './history.mjs';
import { isSessionEvent } from './feed.mjs';
import { parseVersion } from './models.mjs';
import { commandAvailable, ensureToolPaths, execFile, modelEnv, openUrl, platformName, platformWording, userHome, writeChildStdin } from './platform.mjs';
import { ENGINE_IDS, engineOff, engineOn, updateAutoOffReason } from './team-switch.mjs';
import { refreshGeminiUsage } from './usage.mjs';

const FILE = path.join(C.STATE, 'setup.json');
const STORED_STATES = new Set(['ready', 'missing', 'signed-out', 'unknown']);
const GIT_STORED_STATES = new Set(['ready', 'missing', 'unknown']);
const EVENT_FILE_RE = /^events(?:-\d{12}(?:-\d+)?)?\.jsonl$/;
const isEventFile = (name) => EVENT_FILE_RE.test(name) || name === 'events.jsonl.old';
const TIMEOUT = 15000;

let checking = null;
let noTalkSig = null;
let setupRuntime = { install: () => null, login: () => null };

// 由 lib/setup-install.mjs 注册内存里的安装和登录状态读取器，避免两个模块循环引用。
export function registerSetupRuntime(rt = {}) {
  if (typeof rt.install === 'function') setupRuntime.install = rt.install;
  if (typeof rt.login === 'function') setupRuntime.login = rt.login;
}

const readyListeners = new Set();

// 某一家工具从非 ready 变成 ready、结果存盘且 applyAvailability 完成后通知；监听器抛错不影响检查结果。
export function onEngineReady(fn) {
  if (typeof fn !== 'function') throw new TypeError('onEngineReady 需要函数');
  readyListeners.add(fn);
  return () => readyListeners.delete(fn);
}

// 额度文件里的错误是不是过时了：出错以后又查到这一家已经装好、登录好。通知漏了（命令行里查的、两次检查撞在一起）靠它补上
export function quotaErrorStale(engine, usage, engines = setupEngines()) {
  const e = engines[engine];
  return !!usage?.error && e?.state === 'ready' && e.checkedAt > (usage.errorAt || 0);
}

function notifyEngineReady(engine) {
  for (const fn of [...readyListeners]) {
    try {
      const r = fn(engine);
      if (r && typeof r.catch === 'function') r.catch(() => {});
    } catch {}
  }
}

export function setupFix(engine, state, platform = platformName()) {
  if (state === 'ready') return null;
  const name = C.ENGINE_NAME[engine];
  if (state === 'missing') {
    const installer = (base, shell = 'bash') => platformName(platform) === 'win'
      ? `Invoke-RestMethod -Uri '${base}.ps1' -ErrorAction Stop | Invoke-Expression`
      : `curl -fsSL ${base}.sh | ${shell}`;
    const command = {
      claude: installer('https://claude.ai/install'),
      codex: installer('https://chatgpt.com/codex/install', 'sh'),
      deepseek: platformName(platform) === 'win'
        ? '打开 DeepSeek Harness → Manage dsh Command，注册 dsh 命令'
        : '打开 DeepSeek Harness 后运行 dsh --profile headless --help',
      gemini: installer('https://antigravity.google/cli/install'),
    }[engine];
    return { text: `还没装 ${name} 命令行`, command, url: '' };
  }
  if (state === 'signed-out') {
    const cfg = C.loadConfig();
    if (engine === 'deepseek') {
      return { text: '还没找到 CC Switch 里的 DeepSeek API 凭证', command: '在 CC Switch 的 DeepSeek Harness 页面保存 API Key', url: '' };
    }
    const block = engine === 'deepseek' ? cfg?.deepseek : cfg?.codex;
    const envKey = String(block?.apiKeyEnv || '').trim();
    if ((engine === 'codex' || engine === 'deepseek') && block?.provider && envKey) {
      const command = platformName(platform) === 'win'
        ? `setx ${envKey} "<你的 ${block.provider} API Key>"`
        : `export ${envKey}="<你的 ${block.provider} API Key>"`;
      return { text: `还没设置 ${block.provider} API Key`, command, url: '' };
    }
    const command = { claude: 'claude', codex: 'codex login', gemini: platformWording(platform).agyLogin }[engine];
    return { text: `还没登录 ${name}`, command, url: '' };
  }
  const text = state === 'checking' ? `正在检查 ${name}` : `没查清 ${name} 的状态，请稍后重新检查`;
  return { text, command: 'zk setup --check', url: '' };
}

export function gitFix(state, platform = platformName()) {
  if (state === 'ready') return null;
  if (state === 'missing') {
    if (platformName(platform) === 'win') {
      return {
        text: '还没装 Git',
        command: 'winget install --id Git.Git -e --source winget --accept-source-agreements --accept-package-agreements',
        url: 'https://git-scm.com/download/win',
      };
    }
    return { text: '还没装 Git', command: 'xcode-select --install', url: '' };
  }
  const text = state === 'checking' ? '正在检查 Git' : '没查清 Git 的状态，请稍后重新检查';
  return { text, command: 'zk setup --check', url: '' };
}

function result(engine, state, version = '', checkedAt = 0) {
  return { state, version, checkedAt, fix: setupFix(engine, state) };
}

function gitResult(state, version = '', checkedAt = 0) {
  return { state, version, checkedAt, fix: gitFix(state) };
}

const isRegularFile = (file) => {
  try { return fs.statSync(file).isFile(); } catch { return false; }
};
const isDirectory = (dir) => {
  try { return fs.statSync(dir).isDirectory(); } catch { return false; }
};

// Mac 上不能直接跑 git（没装时会弹出系统安装窗口）：先查 Homebrew 的 git 或 xcode-select -p。
export async function checkGit({
  platform = platformName(),
  timeout = TIMEOUT,
  env = modelEnv(),
  exists = isRegularFile,
  dirExists = isDirectory,
  exec = execFile,
} = {}) {
  const plat = platformName(platform);
  const deadline = Date.now() + timeout;
  const run = (cmd, args) => {
    const left = Math.max(100, deadline - Date.now());
    return new Promise((resolve) => {
      const finish = (error, stdout = '', stderr = '') => {
        if (error?.code === 'ENOENT') return resolve({ kind: 'missing', out: '', err: '' });
        if (error && (error.killed || error.signal || !Number.isInteger(error.code))) return resolve({ kind: 'unknown', out: '', err: '' });
        resolve({ kind: error ? 'failed' : 'ok', out: String(stdout || ''), err: String(stderr || '') });
      };
      try {
        const child = exec(cmd, args, { env, encoding: 'utf8', timeout: left, killSignal: 'SIGKILL' }, finish);
        writeChildStdin(child, null);
      } catch (e) {
        finish(e);
      }
    });
  };
  const make = (state, version = '') => ({ state, version, checkedAt: Date.now(), fix: gitFix(state, plat) });

  if (plat === 'mac') {
    const brewGit = ['/opt/homebrew/bin/git', '/usr/local/bin/git'].find((p) => exists(p));
    if (brewGit) {
      const r = await run(brewGit, ['--version']);
      if (r.kind === 'ok') return make('ready', parseVersion(r.out || r.err) || '');
      if (r.kind === 'missing') return make('missing');
      return make('unknown');
    }
    const xc = await run('xcode-select', ['-p']);
    if (xc.kind === 'ok') {
      const cltDir = xc.out.trim();
      if (!cltDir) return make('missing');
      const cltGit = path.posix.join(cltDir, 'usr', 'bin', 'git');
      if (exists(cltGit)) {
        const vr = await run(cltGit, ['--version']);
        return make('ready', vr.kind === 'ok' ? parseVersion(vr.out || vr.err) || '' : '');
      }
      if (dirExists(cltDir)) {
        if (exists('/usr/bin/git')) {
          const vr = await run('/usr/bin/git', ['--version']);
          return make('ready', vr.kind === 'ok' ? parseVersion(vr.out || vr.err) || '' : '');
        }
        return make('ready', '');
      }
      return make('missing');
    }
    if (xc.kind === 'missing' || xc.kind === 'failed') return make('missing');
    return make('unknown');
  }

  const r = await run('git', ['--version']);
  if (r.kind === 'ok') return make('ready', parseVersion(r.out || r.err) || '');
  if (r.kind === 'missing') return make('missing');
  return make('unknown');
}

// 只取需要的字段，尤其不能向上抛带有 stdout/stderr 的命令错误。
function probe(cmd, args, timeout, parse) {
  const env = modelEnv();
  return new Promise((resolve) => {
    function finish(error, stdout = '', stderr = '') {
      if (error?.code === 'ENOENT') {
        // Unix 上入口脚本在，但脚本指定的解释器不存在也会报 ENOENT。
        const exists = platformName() !== 'win' && commandAvailable(cmd, process.cwd(), process.platform, { env });
        return resolve(exists ? 'unknown' : 'missing');
      }
      if (error && (error.killed || error.signal || !Number.isInteger(error.code))) return resolve('unknown');
      try { resolve(parse(stdout, stderr, !error)); } catch { resolve('unknown'); }
    }
    try {
      const child = execFile(cmd, args, { env, encoding: 'utf8', timeout, killSignal: 'SIGKILL' }, finish);
      writeChildStdin(child, null);
    } catch (e) {
      finish(e);
    }
  });
}

const versionOf = (cmd, timeout) => probe(cmd, ['--version'], timeout, (out, err, ok) =>
  ok ? parseVersion(out || err) || '' : '');

function loginState(engine, cfg, timeout) {
  const cmd = cfg[engine].command;
  if (engine === 'claude') {
    return probe(cmd, ['auth', 'status'], timeout, (out, _, ok) => {
      const loggedIn = JSON.parse(out).loggedIn;
      if (loggedIn === false) return 'signed-out';
      return ok && loggedIn === true ? 'ready' : 'unknown';
    });
  }
  if (engine === 'deepseek') {
    const block = cfg?.deepseek || {};
    const dsh = String(block.command || '').trim();
    const profile = String(block.profile || 'headless').trim();
    const home = String(block.dshHome || '').trim() || path.join(userHome(), '.dsh');
    const envKey = String(block.apiKeyEnv || '').trim();
    let credential = !!(envKey && process.env[envKey]);
    if (!credential) {
      try {
        const text = fs.readFileSync(path.join(home, '.credentials.yaml'), 'utf8');
        const refs = text.split('\nrefs:')[1] || '';
        const ref = String(block.credentialRef || envKey).trim();
        credential = refs.split(/\r?\n/).some((line) => line.slice(0, line.indexOf(':')).trim() === ref && line.slice(line.indexOf(':') + 1).trim());
      } catch {}
    }
    let available = false;
    try { available = commandAvailable(dsh, process.cwd(), process.platform, { allowBatch: platformName() === 'win' }); } catch {}
    const profileFile = path.join(home, 'profiles', profile, 'cordis.patch.yml');
    if (!available) return Promise.resolve('missing');
    if (!credential) return Promise.resolve('signed-out');
    return Promise.resolve(fs.existsSync(profileFile) ? 'ready' : 'unknown');
  }
  if (engine === 'codex') {
    // CC Switch 的 Codex 第三方 provider 可以在 ~/.codex/config.toml 中关闭官方登录要求。
    if (C.codexUsesCustomProvider()) return Promise.resolve('ready');
    const block = cfg?.codex;
    const envKey = String(block?.apiKeyEnv || '').trim();
    if (block?.provider && envKey && process.env[envKey]) return Promise.resolve('ready');
    if (block?.provider && envKey) return Promise.resolve('signed-out');
    return probe(cmd, ['login', 'status'], timeout, (out, err, ok) => {
      const status = `${out}\n${err}`.trim();
      if (/^\s*not logged in\b/im.test(status)) return 'signed-out';
      return ok && /^\s*logged in\b/im.test(status) ? 'ready' : 'unknown';
    });
  }
  return refreshGeminiUsage({ cfg, timeout }).then((r) => r.state);
}

// 停用着的不查登没登录，不再叫它（Antigravity 查登录就是读一次额度）。state 是上次查到的状态。两种照常查：
// 没装、没登录自动停用的，不然登录以后没法自动启用；用户停用的、上次没登录的，不然登录好了也认不出来。
// 账号被停用的一律不查。
const loginUnchecked = (engine, state, off = C.enginesOff()) => {
  const rec = off[engine];
  return !!rec && !rec.auto && (rec.why === 'suspended' || state !== 'signed-out');
};

// 停用着的只看版本号，状态和查的时间沿用上次的。没装看得出来；原来没装、现在有了的，登没登录等启用以后再查。
function keepLastState(engine, v, version) {
  const last = readData().engines?.[engine] || {};
  const was = last.state || 'unknown';
  const state = v === 'missing' ? 'missing' : was === 'missing' && v !== 'unknown' ? 'unknown' : was;
  return result(engine, state, state === 'missing' ? '' : version || last.version || '', state === was ? last.checkedAt || 0 : Date.now());
}

// 同一家的两个命令共用时间上限，正在读的 agy usage 也可能有更长的超时。
async function checkEngine(engine, cfg, timeout) {
  let timer;
  let version = '';
  const skipLogin = loginUnchecked(engine, readData().engines?.[engine]?.state);
  const expired = new Promise((resolve) => { timer = setTimeout(() => resolve('unknown'), timeout); });
  try {
    const versionCheck = engine === 'deepseek'
      ? Promise.resolve((() => { try { return commandAvailable(cfg[engine].command, process.cwd(), process.platform, { allowBatch: platformName() === 'win' }) ? 'ready' : 'missing'; } catch { return 'missing'; } })())
      : versionOf(cfg[engine].command, timeout).then((v) => {
      if (v && v !== 'unknown' && v !== 'missing') version = v;
      return v;
    });
    if (skipLogin) return [engine, keepLastState(engine, await Promise.race([versionCheck, expired]), version)];
    const checked = Promise.all([versionCheck, loginState(engine, cfg, timeout)]).then(([v, state]) => {
      if (v === 'unknown' || (state === 'missing') !== (v === 'missing')) return 'unknown';
      return state;
    });
    const state = await Promise.race([checked, expired]);
    return [engine, result(engine, state, version, Date.now())];
  } finally {
    clearTimeout(timer);
  }
}

function applyAvailability(engines) {
  const off = C.enginesOff();
  const mainEng = C.mainEngine();
  const optional = ENGINE_IDS.filter((key) => key !== mainEng);
  // 先恢复可用的工具，让它能接下这次新停用的职位；仍是自动停用但原因变了（如 missing → signed-out）时同步更新。
  for (const key of optional) {
    const state = engines[key].state;
    if (state === 'ready' && off[key]?.auto) engineOn(key, { auto: true });
    else if (off[key]?.auto && ['missing', 'signed-out'].includes(state) && off[key].auto !== state) {
      updateAutoOffReason(key, state);
    }
  }
  const candidates = optional.filter((key) => !off[key] && ['missing', 'signed-out'].includes(engines[key].state));
  if (!candidates.length) return;
  // 包括升级前、轮换到旧文件里的手动启用和成功外派。自动启用有 auto 标记。
  const events = historyEvents();
  const jobs = C.readJobs();
  for (const key of candidates) {
    if (events.some((e) => e.event === 'engine-on' && !e.auto && e.engine === key)) continue;
    if (jobs.some((j) => j.kind === key && j.status === 'done') ||
        events.some((e) => e.event === 'return' && e.kind === key && e.status === 'done')) continue;
    engineOff(key, { auto: engines[key].state });
  }
}

function readData() {
  const data = C.readJSON(FILE, null);
  return data && typeof data === 'object' && !Array.isArray(data) ? data : {};
}

function updateData(fn) {
  C.ensureDirs();
  return C.withLock(FILE, () => {
    const next = fn(readData());
    C.writeJSON(FILE, next);
    return next;
  }, { busy: '引导状态正忙，稍后再试' });
}

function fileListSig(dir, match) {
  let names;
  try {
    names = fs.readdirSync(dir).filter(match).sort();
  } catch {
    return { files: [], sig: '' };
  }
  const files = [];
  const parts = [];
  for (const name of names) {
    const file = path.join(dir, name);
    try {
      const st = fs.statSync(file);
      if (!st.isFile()) continue;
      files.push({ name, file });
      parts.push(`${name}\0${st.size}\0${st.mtimeMs}`);
    } catch {}
  }
  return { files, sig: parts.join('\n') };
}

function eventFileHasProjectSession(file) {
  let text;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch {
    return false;
  }
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed.startsWith('{') || !trimmed.includes('"project"')) continue;
    try {
      const e = JSON.parse(trimmed);
      if (e?.project && isSessionEvent(e)) return true;
    } catch {}
  }
  return false;
}

// 缓存「没聊过」的结论：只有会话目录或事件文件（文件名、大小、修改时间）变化时才重查，不排序。
function hasTalked() {
  const sessions = fileListSig(C.SESSIONS, (name) => name.endsWith('.json'));
  const events = fileListSig(C.STATE, isEventFile);
  const sig = `${sessions.sig}\0\0${events.sig}`;
  if (noTalkSig === sig) return false;
  for (const { file } of sessions.files) {
    if (C.readJSON(file)?.project) {
      noTalkSig = null;
      return true;
    }
  }
  // 优先扫最新的 events.jsonl，减少读旧轮换文件。
  const ordered = [...events.files].sort((a, b) => (b.name === 'events.jsonl') - (a.name === 'events.jsonl'));
  for (const { file } of ordered) {
    if (eventFileHasProjectSession(file)) {
      noTalkSig = null;
      return true;
    }
  }
  noTalkSig = sig;
  return false;
}

export function setupEngines(data = readData()) {
  const obj = data && typeof data === 'object' && !Array.isArray(data) ? data : {};
  return Object.fromEntries(ENGINE_IDS.map((key) => {
    const raw = obj.engines?.[key];
    const version = typeof raw?.version === 'string' ? raw.version : '';
    const checkedAt = typeof raw?.checkedAt === 'number' && Number.isFinite(raw.checkedAt) ? raw.checkedAt : 0;
    const state = checking ? 'checking' : STORED_STATES.has(raw?.state) ? raw.state : 'unknown';
    return [key, result(key, state, version, checkedAt)];
  }));
}

export function setupGit(data = readData()) {
  const obj = data && typeof data === 'object' && !Array.isArray(data) ? data : {};
  const raw = obj.git;
  const version = typeof raw?.version === 'string' ? raw.version : '';
  const checkedAt = typeof raw?.checkedAt === 'number' && Number.isFinite(raw.checkedAt) ? raw.checkedAt : 0;
  const state = checking ? 'checking' : GIT_STORED_STATES.has(raw?.state) ? raw.state : 'unknown';
  return gitResult(state, version, checkedAt);
}

export function getSetup(projects = C.listProjects()) {
  let data = readData();
  // 带项目名的对话本身就证明曾经有项目，包括已归档、后来被删除的项目。
  if (!data.done && hasTalked()) {
    data = updateData((cur) => ({ ...cur, done: true }));
  }
  const engines = setupEngines(data);
  const git = setupGit(data);
  const install = setupRuntime.install();
  const login = setupRuntime.login();
  const mainEng = C.mainEngine();
  const done = !!data.done;
  // 第 1 步键名留着 claude 兼容前端；项目经理换到别家时按那家算
  const steps = { claude: engines[mainEng].state === 'ready', project: projects.length > 0, talk: done };
  return { engines, git, install, login, steps, done, dismissed: !!data.dismissed, tips: Array.isArray(data.tips) ? data.tips : [] };
}

export function checkSetup({ timeout = TIMEOUT, fresh = false } = {}) {
  const start = async () => {
    while (checking) {
      try { await checking; } catch {}
    }
    return checkSetup({ timeout });
  };
  if (fresh && checking) return start();
  if (checking) return checking;
  ensureToolPaths();
  const cfg = C.loadConfig();
  checking = Promise.all([
    ...ENGINE_IDS.map((key) => checkEngine(key, cfg, timeout)),
    checkGit({ timeout }),
  ])
    .then((results) => {
      const git = results.pop();
      const engines = Object.fromEntries(results);
      applyAvailability(engines);
      // 检查期间页面可能改了提示或引导，对最新状态只更新检查结果。
      let becameReady = [];
      updateData((cur) => {
        const prev = cur.engines && typeof cur.engines === 'object' && !Array.isArray(cur.engines) ? cur.engines : {};
        becameReady = ENGINE_IDS.filter((key) => prev[key]?.state !== 'ready' && engines[key].state === 'ready');
        return { ...cur, engines, git };
      });
      return becameReady;
    })
    .finally(() => { checking = null; })
    .then((becameReady) => {
      for (const key of becameReady) notifyEngineReady(key);
      return getSetup();
    });
  return checking;
}

// 登录窗口打开后只检查这一家，避免一直查另外两家。
export async function checkOneEngine(engine, { timeout = TIMEOUT } = {}) {
  if (!ENGINE_IDS.includes(engine)) throw Object.assign(new Error('只能检查 claude、codex、deepseek 或 gemini'), { status: 400 });
  ensureToolPaths();
  const cfg = C.loadConfig();
  const [, entry] = await checkEngine(engine, cfg, timeout);
  let prevState;
  const saved = updateData((cur) => {
    const prev = cur.engines && typeof cur.engines === 'object' && !Array.isArray(cur.engines) ? cur.engines : {};
    prevState = prev[engine]?.state;
    return { ...cur, engines: { ...prev, [engine]: entry } };
  });
  if (!checking) {
    const merged = Object.fromEntries(ENGINE_IDS.map((key) => {
      const raw = saved.engines?.[key];
      const version = typeof raw?.version === 'string' ? raw.version : '';
      const checkedAt = typeof raw?.checkedAt === 'number' && Number.isFinite(raw.checkedAt) ? raw.checkedAt : 0;
      const state = STORED_STATES.has(raw?.state) ? raw.state : 'unknown';
      return [key, result(key, state, version, checkedAt)];
    }));
    applyAvailability(merged);
    if (prevState !== 'ready' && entry.state === 'ready') notifyEngineReady(engine);
  }
  return entry;
}

export function setupCheckDue(now = Date.now()) {
  const data = readData();
  if (checking || !data.engines || typeof data.engines !== 'object' || Array.isArray(data.engines)) return false;
  const engines = setupEngines(data);
  const off = C.enginesOff();
  return ENGINE_IDS.some((key) => engines[key].state !== 'ready' && !loginUnchecked(key, engines[key].state, off)) &&
    now - Math.max(...ENGINE_IDS.map((key) => engines[key].checkedAt)) > 10 * 60000;
}

export function dismissSetup(dismissed) {
  if (typeof dismissed !== 'boolean') throw Object.assign(new Error('请指定是否收起引导'), { status: 400 });
  updateData((cur) => ({ ...cur, dismissed }));
  return getSetup();
}

export function updateTips(body) {
  const reset = body?.reset === true;
  const id = body?.id;
  if (!reset && (typeof id !== 'string' || !/^[a-z0-9-]{1,32}$/.test(id))) {
    throw Object.assign(new Error('小提示编号不对'), { status: 400 });
  }
  updateData((data) => {
    if (reset) return { ...data, tips: [] };
    const tips = Array.isArray(data.tips) ? data.tips : [];
    if (tips.includes(id)) return data;
    if (tips.length >= 50) throw Object.assign(new Error('最多记住 50 个小提示'), { status: 400 });
    return { ...data, tips: [...tips, id] };
  });
  return getSetup();
}

export function formatSetup({ engines, git }) {
  const lines = ENGINE_IDS.map((key) => {
    const { version, fix } = engines[key];
    const line = fix ? fix.text : `${C.ENGINE_NAME[key]} 已登录`;
    return line + (version ? `（${version}）` : '') + (fix ? `\n  ${fix.command}` : '');
  });
  if (git) {
    const { version, fix } = git;
    const line = fix ? fix.text : 'Git 已安装';
    const extra = fix ? [fix.command, fix.url].filter(Boolean).map((s) => `\n  ${s}`).join('') : '';
    lines.push(line + (version ? `（${version}）` : '') + extra);
  }
  return lines.join('\n');
}

// 官方的打开链接，见帮助中心「Open Claude Desktop with a link」：带上文件夹和第一句话，Claude 会弹窗请用户确认文件夹。
// 不用 claude --desktop：它必须在真终端里运行，后台调用一律报错退出。
export function claudeLink(dir, prompt = '') {
  const enc = (s) => encodeURIComponent(s).replace(/[!'()*]/g, (c) => '%' + c.charCodeAt(0).toString(16).toUpperCase());
  const base = `claude://code/new?folder=${enc(dir)}`;
  const full = prompt ? `${base}&q=${enc(prompt)}` : base;
  // Windows 打开链接最长约 2000 个字符，放不下就不带第一句话，文件夹一定要带对
  return full.length <= 2000 ? full : base;
}

export async function openClaude({ dir, missing }, { prompt, open = openUrl } = {}) {
  if (missing || !fs.existsSync(dir)) return { error: '找不到项目文件夹', dir };
  const text = typeof prompt === 'string' ? prompt.trim() : '';
  if (await open(claudeLink(dir, text))) return { ok: true };
  return { error: '没找到 Claude 桌面软件，先下载安装', url: 'https://claude.ai/download', dir };
}
