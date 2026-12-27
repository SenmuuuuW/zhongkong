// 每家现在能用哪些模型，给职位页、自动换新款和中控自查用。
// 各家命令独立检查：Claude Code 用 initialize 握手（不发消息、不花额度），Codex 用
// codex debug models，DeepSeek Harness 只检查 dsh 版本，Antigravity 用 agy models。
// 目录缓存 3 小时，发现版本变了或点「重新查一遍」时提前更新。停用着的那家不问，只看版本号。
import fs from 'node:fs';
import path from 'node:path';
import { StringDecoder } from 'node:string_decoder';
import { execFile, killChild, modelEnv, platformName, samePath, spawn, userHome, withoutDeepSeekKey } from './platform.mjs';
import * as C from './core.mjs';
import * as Dsh from './deepseek.mjs';

const FILE = () => path.join(C.STATE, 'models.json');
const FRESH_MS = 3 * 3600000;
const ERROR_FRESH_MS = 30 * 60000;
const VERSION_CHECK_MS = 5 * 60000;
const CLAUDE_PROBE_TIMEOUT_MS = 15000;
const CLAUDE_EXIT_GRACE_MS = 1500;
const CLAUDE_CLOSE_GRACE_MS = 500;
const CLAUDE_MAX_STDOUT = 8 * 1024 * 1024;
const CLAUDE_MAX_STDERR = 64 * 1024;
const CLAUDE_PROBE_ARGS = [
  '-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose',
  '--tools', '', '--strict-mcp-config', '--no-session-persistence', '--setting-sources', '',
  '--settings', '{"disableAllHooks":true}',
];
const ENGINE_IDS = ['claude', 'codex', 'deepseek', 'gemini'];

const CLAUDE_EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'];
// 从来没查到过 Claude Code 名单时的兜底
export const CLAUDE_MODELS = [
  { id: 'claude-opus-5-5', label: 'Opus 5.5' },
  { id: 'claude-sonnet-5-5', label: 'Sonnet 5.5' },
  { id: 'claude-haiku-5-5', label: 'Haiku 5.5' },
  { id: 'claude-fable-5-2', label: 'Fable 5.2' },
].map((m) => ({ ...m, efforts: CLAUDE_EFFORTS }));
// 查不到时 Codex 用的思考强度（和以前职位页写死的一样）
const CODEX_EFFORTS = ['medium', 'high', 'xhigh', 'ultra'];
export const DEEPSEEK_MODELS = [
  { id: 'deepseek-v4-pro', label: 'DeepSeek V4 Pro', efforts: ['low', 'high', 'max'] },
  { id: 'deepseek-flash', label: 'DeepSeek Flash', efforts: ['low', 'high', 'max'] },
];

function deepSeekModels(cfg) {
  const ids = new Set([...DEEPSEEK_MODELS.map((m) => m.id), cfg.deepseek?.write?.model, cfg.deepseek?.review?.model].filter(Boolean));
  return [...ids].map((id) => DEEPSEEK_MODELS.find((m) => m.id === id) || { id, label: C.modelLabelFromId(id) || id, efforts: ['low', 'high', 'max'] });
}

// Claude Code initialize 握手返回的 models：
// 跳过 value === 'default'；id 用 resolvedModel（没有就用 value），只要 claude- 开头的；按 id 去重
export function parseClaudeModels(models) {
  const list = Array.isArray(models) ? models : Array.isArray(models?.models) ? models.models : [];
  const out = [];
  const seen = new Set();
  for (const m of list) {
    if (!m || typeof m !== 'object' || m.value === 'default') continue;
    const id = typeof m.resolvedModel === 'string' && m.resolvedModel.trim()
      ? m.resolvedModel.trim()
      : typeof m.value === 'string' ? m.value.trim() : '';
    if (!id.startsWith('claude-') || seen.has(id)) continue;
    seen.add(id);
    const efforts = Array.isArray(m.supportedEffortLevels)
      ? m.supportedEffortLevels.filter((e) => typeof e === 'string' && e)
      : [];
    const label = typeof m.displayName === 'string' && m.displayName.trim() ? m.displayName.trim() : id;
    out.push({ id, label, efforts });
  }
  return out;
}

// codex debug models 的 JSON：{ models: [{ slug, display_name, visibility, priority, supported_reasoning_levels: [{ effort }] }] }
// 只要 visibility 不是 hide 的（hide 的是它内部用的）
export function parseCodexModels(json) {
  const list = (Array.isArray(json) ? json : json?.models) || [];
  return list
    .filter((m) => m && typeof m.slug === 'string' && m.visibility !== 'hide')
    .sort((a, b) => (a.priority ?? 99) - (b.priority ?? 99))
    .map((m) => {
      const efforts = (m.supported_reasoning_levels || []).map((l) => (typeof l === 'string' ? l : l?.effort)).filter(Boolean);
      return { id: m.slug, label: m.display_name || m.slug, efforts: efforts.length ? efforts : CODEX_EFFORTS };
    });
}

// agy models：第一行是「Fetching…」，后面每行「模型号<Tab>名字」。只要 Gemini 自己的（它也列 Claude 和编排用的）
export function parseAgyModels(text) {
  const out = [];
  for (const line of String(text || '').split(/\r?\n/)) {
    const [id, label] = line.trim().split(/\t+/);
    if (!/^gemini-/.test(id || '') || /orchestrator/.test(id) || !label) continue;
    out.push({ id, label: label.trim().replace(/\s*\(([^)]+)\)$/, '（$1）') });
  }
  return out;
}

function run(cmd, args, timeout = 30000, { dsh = false } = {}) {
  const env = dsh ? Dsh.environment() : withoutDeepSeekKey(modelEnv());
  return new Promise((resolve) => {
    execFile(cmd, args, { env, timeout, maxBuffer: 32 * 1024 * 1024, encoding: 'utf8', allowBatch: dsh && platformName() === 'win' }, (err, out, errOut) =>
      resolve({ ok: !err, out: out || '', err: String(errOut || err?.message || '').trim() }));
  }).catch((e) => ({ ok: false, out: '', err: e.message }));
}

// 「codex-cli 0.173.0」「1.5.21」→ 版本号；查不到给 null
export const parseVersion = (text) => String(text || '').match(/\d+\.\d+\.\d+[\w.-]*/)?.[0] || null;

// 按数字比版本号（比如 2.1.354 > 2.1.99）；缺的一边更小
export function compareVersions(a, b) {
  const parts = (v) => String(v || '').match(/^\d+(?:\.\d+)*/)?.[0].split('.').map(Number) || [];
  const pa = parts(a);
  const pb = parts(b);
  if (!pa.length && !pb.length) return 0;
  if (!pa.length) return -1;
  if (!pb.length) return 1;
  const len = Math.max(pa.length, pb.length);
  for (let i = 0; i < len; i++) {
    const x = pa[i] ?? 0;
    const y = pb[i] ?? 0;
    if (x !== y) return x > y ? 1 : -1;
  }
  return 0;
}

function envValue(env, name) {
  if (!env || typeof env !== 'object') return undefined;
  return env[name] ?? env[Object.keys(env).find((k) => k.toUpperCase() === name)];
}

function isFileSafe(file) {
  try {
    return fs.statSync(file).isFile();
  } catch {
    return false;
  }
}

function readEntries(dir) {
  try {
    return fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return [];
  }
}

function isDirEntry(dir, entry) {
  if (entry.isDirectory()) return true;
  if (!entry.isSymbolicLink()) return false;
  try {
    return fs.statSync(path.join(dir, entry.name)).isDirectory();
  } catch {
    return false;
  }
}

function joinLike(base, ...parts) {
  const s = String(base || '');
  return (s.includes('\\') || /^[A-Za-z]:/.test(s) ? path.win32 : path.posix).join(s, ...parts);
}

// Windows：%APPDATA%\Claude\claude-code\<版本>\ 下面最多往下找 3 层 claude.exe
function findWinClaudeExe(verDir, p) {
  const queue = [{ dir: verDir, depth: 0 }];
  while (queue.length) {
    const { dir, depth } = queue.shift();
    const entries = readEntries(dir);
    for (const e of entries) {
      if (e.name.toLowerCase() === 'claude.exe') {
        const full = p.join(dir, e.name);
        if (isFileSafe(full)) return full;
      }
    }
    if (depth >= 3) continue;
    for (const e of entries) {
      if (isDirEntry(dir, e)) queue.push({ dir: p.join(dir, e.name), depth: depth + 1 });
    }
  }
  return null;
}

// 找 Claude 桌面软件自带的命令行：返回 { cmd, version } 或 null。
// 版本按目录名数字比较取最大的；找不到或平台不支持时不报错
export function findDesktopClaude({ platform = platformName(), env = process.env, home } = {}) {
  const plat = platformName(platform);
  if (plat !== 'mac' && plat !== 'win') return null;
  let base;
  if (plat === 'mac') {
    const h = home ?? envValue(env, 'HOME') ?? userHome();
    if (!h) return null;
    base = path.posix.join(h, 'Library', 'Application Support', 'Claude', 'claude-code');
  } else {
    const appData = envValue(env, 'APPDATA');
    if (!appData) return null;
    base = joinLike(appData, 'Claude', 'claude-code');
  }
  const p = plat === 'win' && (base.includes('\\') || /^[A-Za-z]:/.test(base)) ? path.win32 : path.posix;
  const versions = readEntries(base)
    .filter((e) => isDirEntry(base, e))
    .map((e) => {
      const version = e.name.match(/^\d+\.\d+(?:\.\d+)*[\w.-]*$/)?.[0] || null;
      return version ? { name: e.name, version } : null;
    })
    .filter(Boolean)
    .sort((a, b) => compareVersions(b.version, a.version));
  for (const { name, version } of versions) {
    const verDir = p.join(base, name);
    if (plat === 'win') {
      const found = findWinClaudeExe(verDir, p);
      if (found) return { cmd: found, version };
    } else {
      const direct = p.join(verDir, 'claude.app', 'Contents', 'MacOS', 'claude');
      if (isFileSafe(direct)) return { cmd: direct, version };
      for (const e of readEntries(verDir)) {
        if (!isDirEntry(verDir, e)) continue;
        const nested = p.join(verDir, e.name, 'claude.app', 'Contents', 'MacOS', 'claude');
        if (isFileSafe(nested)) return { cmd: nested, version };
      }
    }
  }
  return null;
}

const firstLine = (s) => String(s || '').split(/\r?\n/).map((l) => l.trim()).find(Boolean)?.slice(0, 200) || '';

// 向指定的 Claude Code 发 initialize 握手取模型列表（不发消息、不花额度）
export function probeClaudeModels(cmd, { timeout = CLAUDE_PROBE_TIMEOUT_MS, exitGraceMs = CLAUDE_EXIT_GRACE_MS } = {}) {
  return new Promise((resolve) => {
    let child = null;
    let finished = false;
    let gotAnswer = false;
    let outcome = null;
    let buf = '';
    let stdoutBytes = 0;
    let stderrBytes = 0;
    const stderrChunks = [];
    let timeoutTimer = null;
    let exitTimer = null;
    let settleTimer = null;
    const decoder = new StringDecoder('utf8');

    const clearTimers = () => {
      clearTimeout(timeoutTimer);
      clearTimeout(exitTimer);
      clearTimeout(settleTimer);
      timeoutTimer = exitTimer = settleTimer = null;
    };
    const closeStdin = () => {
      if (!child?.stdin || child.stdin.destroyed || child.stdin.writableEnded) return;
      try { child.stdin.end(); } catch {}
    };
    const killNow = () => {
      if (!child) return;
      try { killChild(child); } catch {}
    };
    const finalize = (fallbackOutcome = null) => {
      if (finished) return;
      finished = true;
      clearTimers();
      const res = outcome || fallbackOutcome || { ok: false, models: [], version: null, err: '没收到回应' };
      resolve(res);
    };
    const scheduleSettle = (ms = CLAUDE_CLOSE_GRACE_MS) => {
      if (finished || settleTimer) return;
      settleTimer = setTimeout(() => finalize(), ms);
      settleTimer.unref?.();
    };
    const finishAttempt = (nextOutcome, { waitGrace = false } = {}) => {
      if (gotAnswer || finished) return;
      gotAnswer = true;
      outcome = nextOutcome;
      clearTimeout(timeoutTimer);
      timeoutTimer = null;
      closeStdin();
      if (!child || child.exitCode !== null || child.signalCode !== null) {
        finalize();
        return;
      }
      if (waitGrace) {
        exitTimer = setTimeout(() => {
          killNow();
          scheduleSettle();
        }, exitGraceMs);
        exitTimer.unref?.();
      } else {
        killNow();
        scheduleSettle();
      }
    };
    const handleLine = (line) => {
      if (gotAnswer || finished) return;
      const trimmed = line.trim();
      if (!trimmed.startsWith('{')) return;
      let msg;
      try { msg = JSON.parse(trimmed); } catch { return; }
      if (!msg || typeof msg !== 'object' || msg.type !== 'control_response') return;
      const outer = msg.response;
      if (!outer || typeof outer !== 'object') return;
      if (outer.request_id && outer.request_id !== 'm1') return;
      if (outer.subtype === 'error') {
        finishAttempt({ ok: false, models: [], version: null, err: firstLine(outer.error) || '查询失败' }, { waitGrace: true });
        return;
      }
      const resp = outer.response;
      const models = parseClaudeModels(resp?.models);
      const version = parseVersion(resp?.claude_code_version);
      if (models.length) {
        finishAttempt({ ok: true, models, version, err: '' }, { waitGrace: true });
      } else {
        finishAttempt({ ok: false, models: [], version, err: '没查到' }, { waitGrace: true });
      }
    };
    const drainStdout = (flush = false) => {
      if (flush) buf += decoder.end();
      let idx;
      while ((idx = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, idx).replace(/\r$/, '');
        buf = buf.slice(idx + 1);
        handleLine(line);
        if (gotAnswer || finished) return;
      }
      if (flush && buf) {
        const tail = buf.replace(/\r$/, '');
        buf = '';
        handleLine(tail);
      }
    };

    try {
      C.ensureDirs();
      child = spawn(cmd, CLAUDE_PROBE_ARGS, {
        cwd: C.STATE,
        stdio: ['pipe', 'pipe', 'pipe'],
        env: withoutDeepSeekKey(modelEnv(C.workerEnv({ ZK_BACKGROUND: '1' }))),
      });
      child.stdin?.on('error', () => {});
      child.stdout?.on('error', () => {});
      child.stderr?.on('error', () => {});
      child.on('error', (err) => finishAttempt({ ok: false, models: [], version: null, err: firstLine(err?.message) || '启动失败' }));
      child.stdout?.on('data', (chunk) => {
        if (gotAnswer || finished) return;
        const size = Buffer.isBuffer(chunk) ? chunk.length : Buffer.byteLength(chunk);
        stdoutBytes += size;
        if (stdoutBytes > CLAUDE_MAX_STDOUT) {
          finishAttempt({ ok: false, models: [], version: null, err: '输出太大，已中止' });
          return;
        }
        buf += Buffer.isBuffer(chunk) ? decoder.write(chunk) : chunk;
        drainStdout(false);
      });
      child.stdout?.on('end', () => drainStdout(true));
      child.stderr?.on('data', (chunk) => {
        if (stderrBytes >= CLAUDE_MAX_STDERR) return;
        const b = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
        const take = b.subarray(0, CLAUDE_MAX_STDERR - stderrBytes);
        stderrChunks.push(take);
        stderrBytes += take.length;
      });
      child.once('exit', () => {
        if (gotAnswer) {
          clearTimeout(exitTimer);
          exitTimer = null;
          scheduleSettle();
        }
      });
      child.once('close', (code, signal) => {
        drainStdout(true);
        if (!gotAnswer) {
          const stderr = stderrChunks.length ? Buffer.concat(stderrChunks).toString('utf8') : '';
          finishAttempt({
            ok: false,
            models: [],
            version: null,
            err: firstLine(stderr) || (signal ? `进程被信号 ${signal} 结束` : `退出码 ${code}`),
          });
        } else {
          finalize();
        }
      });
      timeoutTimer = setTimeout(() => {
        finishAttempt({ ok: false, models: [], version: null, err: '查询超时' });
      }, timeout);
      timeoutTimer.unref?.();
      child.stdin?.write(JSON.stringify({ type: 'control_request', request_id: 'm1', request: { subtype: 'initialize' } }) + '\n', 'utf8');
    } catch (err) {
      finalize({ ok: false, models: [], version: null, err: firstLine(err?.message) || '启动失败' });
    }
  });
}

const commands = (cfg) => ({
  claude: cfg.claude?.command || 'claude',
  codex: cfg.codex?.command || 'codex',
  deepseek: cfg.deepseek?.command || 'dsh',
  gemini: cfg.gemini?.command || 'agy',
});
const sameCommands = (a, b) => a?.claude === b?.claude && a?.codex === b?.codex && a?.deepseek === b?.deepseek && a?.gemini === b?.gemini;
const sameVersions = (a, b) =>
  !!a && !!b &&
  a.claude === b.claude &&
  a.claudeCli === b.claudeCli &&
  a.codex === b.codex &&
  (a.deepseek ?? null) === (b.deepseek ?? null) &&
  a.gemini === b.gemini;
const hasErrors = (cat) => !!cat?.errors && Object.keys(cat.errors).length > 0;
// 有一家没查到时缓存只算 30 分钟新鲜，全部查到才算 3 小时
const fresh = (cat) => !!cat?.at && Date.now() - cat.at < (hasErrors(cat) ? ERROR_FRESH_MS : FRESH_MS);
// 停用的那家不查，名单和版本沿用上次查到的，记在 skipped 里；重新启用以后马上补查，不等缓存过期
const reopened = (cat, off = C.enginesOff()) => !!cat?.skipped?.some((k) => !off[k]);
// 各家都失败时不写磁盘；进程里记下上次失败，30 分钟内不重复查（force 照样重试）
let lastAllFail = null;

// 启动、定时自查和页面请求可能同时到达，共用同一次检查。改了命令路径或桌面软件版本变了后不能沿用旧结果。
let versionCheck;
function recentCheck(cmd, desktop) {
  if (!versionCheck || Date.now() - versionCheck.at >= VERSION_CHECK_MS) return undefined;
  if (!sameCommands(versionCheck.cmd, cmd)) return undefined;
  if (desktop !== undefined) {
    if (!samePath(versionCheck.desktopCmd || '', desktop?.cmd || '')) return undefined;
    if ((versionCheck.desktopVersion || null) !== (desktop?.version || null)) return undefined;
  }
  return versionCheck;
}

export function cliVersions(cfg = C.loadConfig(), { force = false } = {}) {
  const cmd = commands(cfg);
  const desktop = findDesktopClaude();
  const recent = recentCheck(cmd, desktop);
  if (recent && (!force || !recent.versions)) return recent.promise;
  const check = { cmd, desktopCmd: desktop?.cmd || '', desktopVersion: desktop?.version || null, at: Date.now() };
  check.promise = Promise.all([
    run(cmd.claude, ['--version'], 10000),
    run(cmd.codex, ['--version'], 10000),
    run(cmd.deepseek, ['--version'], 10000, { dsh: true }),
    run(cmd.gemini, ['--version'], 10000),
  ]).then(([claude, codex, deepseek, gemini]) => {
    const claudeCli = claude.ok ? parseVersion(claude.out) : null;
    const useDesktop = desktop && (!claudeCli || compareVersions(desktop.version, claudeCli) > 0);
    check.versions = {
      claude: useDesktop ? desktop.version : claudeCli,
      claudeCli,
      codex: codex.ok ? parseVersion(codex.out) : null,
      deepseek: deepseek.ok ? parseVersion(deepseek.out) : null,
      gemini: gemini.ok ? parseVersion(gemini.out) : null,
    };
    return check.versions;
  });
  versionCheck = check;
  return check.promise;
}

// 同步自查只用已核实的版本，不等待命令，也不把两个未知版本当成相同。和 checked（上次检查到的版本）比，versions 只用来显示。
export function isModelListCurrent(cat, engine, cfg) {
  if (cat?.errors?.[engine] || cat?.skipped?.includes(engine)) return false;
  const version = recentCheck(commands(cfg))?.versions?.[engine];
  return !!version && version === cat?.checked?.[engine] && fresh(cat);
}

// 找桌面软件自带的和设置里的命令，先问版本新的那个，它失败再问另一个。
// 同一个程序连问两次、以第二次为准：官方分批放开新模型，新版程序第一次握手可能还拿到旧答案（如 Opus 5.5），
// 但这次握手会刷新它自己的本地缓存，等它退出后再问一次才能拿到最新的（如 Opus 5.6）；第二次失败就沿用第一次的。
async function detectClaude(cfgCmd, claudeCliVer, desktop) {
  const candidates = [{ cmd: cfgCmd, version: claudeCliVer }];
  if (desktop && !samePath(desktop.cmd, cfgCmd)) {
    const cmp = compareVersions(desktop.version, claudeCliVer);
    if (cmp > 0) candidates.unshift({ cmd: desktop.cmd, version: desktop.version });
    else candidates.push({ cmd: desktop.cmd, version: desktop.version });
  }
  let lastErr = '';
  for (const cand of candidates) {
    const first = await probeClaudeModels(cand.cmd);
    if (!first.ok || !first.models.length) {
      lastErr = first.err || lastErr;
      continue;
    }
    const second = await probeClaudeModels(cand.cmd);
    const chosen = second.ok && second.models.length ? second : first;
    return { models: chosen.models, version: chosen.version || cand.version || null, cmd: cand.cmd, err: '' };
  }
  return { models: [], version: null, cmd: candidates[0].cmd, err: lastErr || '没查到' };
}

let inflight = null;
export function detectModels(cfg = C.loadConfig(), versions = cliVersions(cfg)) {
  inflight ||= (async () => {
    const cmd = commands(cfg);
    const desktop = findDesktopClaude();
    const prev = cachedModels() || {};
    const off = C.enginesOff();
    const skipped = ENGINE_IDS.filter((k) => off[k]);
    const none = { ok: false, out: '', err: '', models: [], version: null, cmd: '' };
    // 各家同时查，停用的不查；Claude Code 只等版本检查完成就开始，不等 Codex 和 Antigravity
    const claudeTask = off.claude ? none : Promise.resolve(versions).then((v) => detectClaude(cmd.claude, v?.claudeCli ?? null, desktop));
    const [cx, ag, checked, cc] = await Promise.all([
      off.codex ? none : run(cmd.codex, ['debug', 'models']),
      off.gemini ? none : run(cmd.gemini, ['models']),
      versions,
      claudeTask,
    ]);
    let codex = [];
    try {
      if (cx.ok) codex = parseCodexModels(JSON.parse(cx.out));
    } catch {}
    const gemini = ag.ok ? parseAgyModels(ag.out) : [];
    // dsh 只有版本探针，内置名单不算其他工具的探测成功。
    const deepseek = !off.deepseek && checked?.deepseek ? deepSeekModels(cfg) : [];
    const freshLists = { claude: cc.models, codex, deepseek, gemini };
    const errors = {};
    if (!off.claude && !freshLists.claude.length) errors.claude = firstLine(cc.err) || '没查到';
    if (!off.codex && !freshLists.codex.length) errors.codex = firstLine(cx.err) || firstLine(cx.out) || '没查到';
    if (!off.gemini && !freshLists.gemini.length) errors.gemini = firstLine(ag.err) || firstLine(ag.out) || '没查到';
    const now = Date.now();
    const nextCat = {
      at: now,
      claude: freshLists.claude.length ? freshLists.claude : (Array.isArray(prev.claude) ? prev.claude : []),
      codex: freshLists.codex.length ? freshLists.codex : (Array.isArray(prev.codex) ? prev.codex : []),
      deepseek: freshLists.deepseek.length ? freshLists.deepseek : (Array.isArray(prev.deepseek) ? prev.deepseek : []),
      gemini: freshLists.gemini.length ? freshLists.gemini : (Array.isArray(prev.gemini) ? prev.gemini : []),
      errors,
      ...(skipped.length ? { skipped } : {}),
      checked: {
        claude: checked?.claude ?? null,
        claudeCli: checked?.claudeCli ?? null,
        codex: checked?.codex ?? null,
        deepseek: checked?.deepseek ?? null,
        gemini: checked?.gemini ?? null,
      },
      versions: {
        claude: freshLists.claude.length ? cc.version : (prev.versions?.claude ?? null),
        claudeCli: checked?.claudeCli ?? (prev.versions?.claudeCli ?? null),
        codex: freshLists.codex.length ? (checked?.codex ?? null) : (prev.versions?.codex ?? null),
        deepseek: checked?.deepseek ?? (prev.versions?.deepseek ?? null),
        gemini: freshLists.gemini.length ? (checked?.gemini ?? null) : (prev.versions?.gemini ?? null),
      },
      cli: {
        claude: freshLists.claude.length ? path.basename(cc.cmd) : (prev.cli?.claude || path.basename(cmd.claude)),
      },
    };
    // 按家保留上次查到的名单；一家都没查到时磁盘上保留旧的目录、版本和时间不动，进程内记冷却避免反复重查。
    if (ENGINE_IDS.some((k) => freshLists[k].length > 0)) {
      lastAllFail = null;
      C.ensureDirs();
      C.writeJSON(FILE(), nextCat);
    } else {
      lastAllFail = { at: now, cat: nextCat, cmd, desktopCmd: desktop?.cmd || '', desktopVersion: desktop?.version || null };
    }
    return nextCat;
  })().finally(() => {
    inflight = null;
  });
  return inflight;
}

export const cachedModels = () => C.readJSON(FILE(), null);

export async function ensureFreshModels({ cfg = C.loadConfig(), force = false } = {}) {
  const cat = cachedModels();
  const cmd = commands(cfg);
  const desktop = findDesktopClaude();
  if (
    !force && lastAllFail && Date.now() - lastAllFail.at < ERROR_FRESH_MS
    && !reopened(lastAllFail.cat)
    && sameCommands(lastAllFail.cmd, cmd)
    && samePath(lastAllFail.desktopCmd, desktop?.cmd || '')
    && lastAllFail.desktopVersion === (desktop?.version || null)
  ) {
    return lastAllFail.cat;
  }
  const versions = cliVersions(cfg, { force });
  if (!force && fresh(cat) && !reopened(cat) && sameVersions(cat.checked, await versions)) return cat;
  return detectModels(cfg, versions);
}

// 统一把目录整理成页面要的格式：{ at, engines: { claude|codex|deepseek|gemini: { models, detected, error?, cli, version } } }
export function formatModelCatalog(cat, cfg = C.loadConfig()) {
  const src = cat || {};
  const fallback = {
    claude: CLAUDE_MODELS,
    codex: [...new Set([cfg.codex.write.model, cfg.codex.review.model])].map((id) => ({ id, label: C.modelLabelFromId(id) || id, efforts: CODEX_EFFORTS })),
    deepseek: deepSeekModels(cfg),
    gemini: [...new Set([cfg.gemini.model, cfg.gemini.planModel].filter(Boolean))].map((id) => ({ id, label: C.modelLabelFromId(id) || id })),
  };
  const cmd = commands(cfg);
  const engine = (k) => {
    const list = Array.isArray(src[k]) && src[k].length ? src[k] : null;
    const err = src.errors?.[k] || '';
    const ok = !!list && !err;
    const cli = k === 'claude' ? (src.cli?.claude || path.basename(cmd.claude)) : path.basename(cmd[k]);
    return {
      models: C.annotateModels(k === 'deepseek' ? fallback[k] : list || fallback[k]),
      detected: ok,
      ...(ok ? {} : { error: err || '没查到' }),
      cli,
      version: src.versions?.[k] || null,
    };
  };
  // WorkBuddy：命令行没有已核实的「列模型」命令，只给配置里写的默认模型（detected:false，不编其它型号）
  const wbModels = [...new Set([cfg.workbuddy?.model].filter(Boolean))].map((id) => ({ id, label: C.modelLabelFromId(id) || id }));
  return {
    at: src.at || 0,
    engines: {
      claude: engine('claude'), codex: engine('codex'), deepseek: engine('deepseek'), gemini: engine('gemini'),
      workbuddy: { models: C.annotateModels(wbModels), detected: false, fixed: true },
    },
  };
}

export async function modelCatalog({ refresh = false } = {}) {
  const cfg = C.loadConfig();
  const cat = await ensureFreshModels({ cfg, force: refresh });
return formatModelCatalog(cat, cfg);
}

// 模型号 → 名字（页面上显示用），只读缓存，不去查
export function modelLabels() {
  const cat = cachedModels() || {};
  const out = {};
  for (const m of [...CLAUDE_MODELS, ...(cat.codex || []), ...(cat.deepseek || []), ...(cat.gemini || []), ...(cat.claude || [])]) {
    if (m?.id && m?.label) out[m.id] = m.label;
  }
  return out;
}
