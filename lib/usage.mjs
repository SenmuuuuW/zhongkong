// 各家的额度：5 小时窗口和长窗口各用了多少、什么时候恢复。后台显示、派活前的预警和顶班都用这一份。
// Claude 的数由状态栏和定时采样写进 state/usage-claude.json；
// Codex 由后台定时跑 `codex app-server` 的 account/rateLimits/read（refreshCodexUsage）写进 state/usage-codex.json，并和本地会话记录里谁新用谁；
// Gemini 的数由后台跑 `agy usage --json`（refreshGeminiUsage）写进 state/usage-gemini.json，平时只读这个文件；不定时跑，用一次读一次。
// 后台该不该读看 claudeReadDue、geminiReadDue（Codex 的在 app/server.mjs 的 codexTick）：停用的那一家都不读。
import fs from 'node:fs';
import path from 'node:path';
import { StringDecoder } from 'node:string_decoder';
import zlib from 'node:zlib';
import { execFile, killChild, modelEnv, platformName, platformWording, prepareModelCall, spawn, userHome, writeChildStdin } from './platform.mjs';
import * as C from './core.mjs';

// Claude：状态栏或定时探测更新这两个窗口；refreshClaudeUsage 最多每 5 分钟读一次（5 分钟内用缓存，过期再读）
const CLAUDE_FILE = () => path.join(C.STATE, 'usage-claude.json');
export const CLAUDE_USAGE_TTL = 5 * 60000;
const CLAUDE_PROBE_PROMPT = '只回答：好';
const CLAUDE_PROBE_REST_ARGS = ['--model', 'haiku', '--tools', '', '--strict-mcp-config',
  '--settings', '{"disableAllHooks":true}', '--output-format', 'stream-json', '--verbose'];

export function claudeUsage() {
  const u = C.readJSON(CLAUDE_FILE(), null);
  if (!u?.rate_limits) return null;
  const win = (w) => (w && w.used_percentage != null ? { used: w.used_percentage, resetsAt: w.resets_at ? w.resets_at * 1000 : null } : null);
  return { updated: u.updated || u.t, short: win(u.rate_limits.five_hour), long: win(u.rate_limits.seven_day), shortLabel: '5 小时', longLabel: '7 天' };
}

export function parseClaudeProbe(text) {
  const normReset = (v) => (Number.isFinite(v) && v > 0 ? (v > 1e12 ? Math.floor(v / 1000) : v) : null);
  for (const line of String(text || '').trim().split(/\r?\n/).reverse()) {
    if (!line.startsWith('{')) continue;
    let e;
    try {
      e = JSON.parse(line);
    } catch {
      continue;
    }
    const windows = e?.type === 'rate_limit_event' && e.rate_limit_info?.unifiedWindows;
    if (!windows) continue;
    const valid = (w) => Number.isFinite(w?.utilization) && w.utilization >= 0 && w.utilization <= 1;
    const pct = (w) => (valid(w) ? Number((w.utilization * 100).toFixed(8)) : null);
    const five = pct(windows.five_hour);
    const seven = pct(windows.seven_day);
    if (five !== null || seven !== null) {
      return {
        five,
        seven,
        fiveResetsAt: normReset(windows.five_hour?.resetsAt),
        sevenResetsAt: normReset(windows.seven_day?.resetsAt),
      };
    }
  }
  return null;
}

let claudeRunning = null;
let claudeAttemptAt = 0;
// 读一次 Claude 额度：5 分钟内用缓存（state/usage-claude.json 的 updated 或最近一次尝试），过期再调探针；同一时间只跑一个
export function refreshClaudeUsage({ cfg = C.loadConfig(), timeout = 60000, maxAgeMs = CLAUDE_USAGE_TTL, now = Date.now(), force = false } = {}) {
  const raw = C.readJSON(CLAUDE_FILE(), null);
  const cached = claudeUsage();
  if (!force) {
    if (raw?.updated && now >= raw.updated && now - raw.updated < maxAgeMs && cached) return Promise.resolve(cached);
    if (claudeAttemptAt && now >= claudeAttemptAt && now - claudeAttemptAt < maxAgeMs) return Promise.resolve(cached);
  }
  if (claudeRunning) return claudeRunning;
  claudeAttemptAt = now;
  const cmd = cfg?.claude?.command || 'claude';
  C.ensureDirs();
  claudeRunning = new Promise((resolve) => {
    let child;
    let finished = false;
    let guard = null;
    const done = (stdout = '') => {
      if (finished) return;
      finished = true;
      clearTimeout(guard);
      const parsed = parseClaudeProbe(stdout);
      if (parsed) {
        try {
          const file = CLAUDE_FILE();
          C.withLock(file, () => {
            const prev = C.readJSON(file, {}) || {};
            const rates = { ...(prev.rate_limits || {}) };
            for (const [k, pct, reset] of [
              ['five_hour', parsed.five, parsed.fiveResetsAt],
              ['seven_day', parsed.seven, parsed.sevenResetsAt],
            ]) {
              if (pct !== null) rates[k] = { ...(rates[k] || {}), used_percentage: pct, resets_at: reset };
            }
            C.writeJSON(file, { ...prev, updated: now, rate_limits: rates });
          });
        } catch {}
      }
      resolve(claudeUsage());
    };
    try {
      const { cmd: probeCmd, args: probeArgs, stdin } = prepareModelCall('claude', cmd, CLAUDE_PROBE_REST_ARGS, CLAUDE_PROBE_PROMPT);
      child = execFile(
        probeCmd,
        probeArgs,
        { cwd: C.STATE, timeout, killSignal: 'SIGKILL', encoding: 'utf8', maxBuffer: 4 * 1024 * 1024, env: C.workerEnv({ ZK_BACKGROUND: '1' }) },
        (_e, stdout) => done(stdout || _e?.stdout || ''),
      );
      writeChildStdin(child, stdin);
      guard = setTimeout(() => {
        try {
          killChild(child);
        } catch {}
        done('');
      }, timeout + 5000);
      guard.unref?.();
    } catch {
      done('');
    }
  }).finally(() => {
    claudeRunning = null;
  });
  return claudeRunning;
}
// Codex：后台定时跑 `codex app-server` 的 account/rateLimits/read（refreshCodexUsage）写 state/usage-codex.json，
// 平时和本地会话记录（token_count 事件里的 rate_limits）里谁的 updated 新用谁
const CODEX_FILE = () => path.join(C.STATE, 'usage-codex.json');
const CODEX_MAX_STDOUT = 4 * 1024 * 1024;
const CODEX_MAX_STDERR = 64 * 1024;
const CODEX_EXIT_GRACE_MS = 1000;
const CODEX_CLOSE_GRACE_MS = 500;
let codexCache = { t: 0, dir: '', v: null };

const codexLabel = (minutes, fallback) => (Number.isFinite(minutes) && minutes > 0
  ? (minutes >= 1440 ? `${Math.round(minutes / 1440)} 天` : `${Math.round(minutes / 60)} 小时`)
  : fallback);

function normCodexWin(used, resetsAtSec, minutes) {
  if (used == null || used === '' || !Number.isFinite(Number(used))) return null;
  const reset = Number(resetsAtSec);
  const mins = Number(minutes);
  return {
    used: Number(used),
    resetsAt: Number.isFinite(reset) && reset > 0 ? reset * 1000 : null,
    ...(Number.isFinite(mins) && mins > 0 ? { minutes: mins } : {}),
  };
}

function normStoredCodexWin(w) {
  if (!w || typeof w !== 'object' || w.used == null || w.used === '' || !Number.isFinite(Number(w.used))) return null;
  const reset = Number(w.resetsAt);
  const mins = Number(w.minutes);
  return {
    used: Number(w.used),
    resetsAt: Number.isFinite(reset) && reset > 0 ? reset : null,
    ...(Number.isFinite(mins) && mins > 0 ? { minutes: mins } : {}),
  };
}

// 按窗口长度分短窗口（< 1440 分钟）和长窗口（>= 1440 分钟）；没有长度或两个分到同一边时，照旧 primary 当短、secondary 当长
function splitCodexWindows(primary, secondary) {
  const hasMin = (w) => Number.isFinite(w?.minutes) && w.minutes > 0;
  const side = (w) => (w.minutes < 1440 ? 'short' : 'long');
  if (primary && secondary) {
    if (hasMin(primary) && hasMin(secondary)) {
      const sp = side(primary);
      const ss = side(secondary);
      if (sp !== ss) return sp === 'short' ? { short: primary, long: secondary } : { short: secondary, long: primary };
    }
    return { short: primary, long: secondary };
  }
  const only = primary || secondary;
  if (!only) return { short: null, long: null };
  if (hasMin(only)) return side(only) === 'short' ? { short: only, long: null } : { short: null, long: only };
  return primary ? { short: primary, long: null } : { short: null, long: secondary };
}

function codexSnapshot(updated, short, long) {
  return {
    updated,
    short,
    long,
    shortLabel: codexLabel(short?.minutes, '5 小时'),
    longLabel: codexLabel(long?.minutes, '每周'),
  };
}

// 解析 codex app-server 的 account/rateLimits/read 返回值，只取两个窗口（不留 accountId 等账号信息）
export function parseCodexRateLimits(result) {
  const rl = result?.rateLimitsByLimitId?.codex || result?.rateLimits;
  if (!rl || typeof rl !== 'object') return null;
  const primary = normCodexWin(rl.primary?.usedPercent, rl.primary?.resetsAt, rl.primary?.windowDurationMins);
  const secondary = normCodexWin(rl.secondary?.usedPercent, rl.secondary?.resetsAt, rl.secondary?.windowDurationMins);
  const { short, long } = splitCodexWindows(primary, secondary);
  if (!short && !long) return null;
  return { short, long };
}

function codexSignedOut(out) {
  return /\b(?:not (?:logged|signed) in|not authenticated|unauthenticated|(?:login|sign[- ]?in|authentication) required|please (?:log|sign)[ -]?in|please run [`"']?codex login)\b|未登录|没有登录|请先登录/i.test(out);
}

export function codexSubcommandUnsupported(stderr) {
  // 更早的版本没有这个子命令，会把它当成提示词，去开交互界面
  return /\b(?:unrecognized subcommand|unknown (?:sub)?command)\s+['"]?app-server\b|stdin is not a terminal/i.test(String(stderr || ''));
}

// 用 API key 登录的没有套餐额度，报「chatgpt authentication required …」；没登录的报「codex account authentication required …」，不算这里（0.177.4 实测）
// 只认请求本身被拒的「Invalid request: …」；服务端返回读不懂也会带「invalid type」，那是读取失败
export function isCodexUnsupported(rpcError) {
  if (!rpcError || typeof rpcError !== 'object') return false;
  if (rpcError.code === -32601 || rpcError.code === -32602) return true;
  const text = `${rpcError.data?.reason || ''}\n${rpcError.message || ''}`;
  return /\b(?:usageUnavailable|usage_unavailable)\b|chatgpt authentication required|invalid request:\s*(?:invalid type|unknown variant)|usage\s+unavailable|method not found|unknown method|unsupported method|not supported|not implemented|invalid params|unknown field|unexpected field|unrecognized field|requires (?:a )?chatgpt (?:account|login|subscription)|only available (?:for|with) chatgpt|no (?:plan|subscription|chatgpt|rate|usage) (?:quota|limits?)|(?:rate|usage) limits? (?:are )?(?:not available|unavailable)|(?:no|without|do not|don't|doesn't|does not|not available (?:for|with)|not supported (?:for|with)|unavailable (?:for|with))[^\n]{0,40}api[_ -]?key|api[_ -]?key[^\n]{0,40}(?:not supported|unavailable|no (?:plan|subscription|rate|usage)|doesn't|does not|do not|don't|have no|has no|without)/i.test(text);
}

// 公共的 codex app-server JSON-RPC 握手与单次请求封装（不发模型请求）。
// params 为 undefined 时不带 params 字段（老版本 account/rateLimits/read 不收参数）。
// 返回 { ok: true, result, stderr } 或 { ok: false, unsupported, err?, rpcError?, stderr }
export function callCodexAppServer(
  method,
  params,
  {
    cfg = C.loadConfig(),
    cmd = cfg?.codex?.command || 'codex',
    cwd = C.STATE,
    timeout = 20000,
    maxStdout = CODEX_MAX_STDOUT,
    maxStderr = CODEX_MAX_STDERR,
    env = modelEnv(),
  } = {},
) {
  return new Promise((resolve) => {
    let child = null;
    let finished = false;
    let gotAnswer = false;
    let initDone = false;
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
    const send = (msg) => {
      if (gotAnswer || finished || !child?.stdin || child.stdin.destroyed || child.stdin.writableEnded) return;
      try { child.stdin.write(JSON.stringify(msg) + '\n', 'utf8'); } catch {}
    };
    const finalize = (fallbackOutcome = null) => {
      if (finished) return;
      finished = true;
      clearTimers();
      const res = outcome || fallbackOutcome || { err: new Error('没收到回应') };
      const stderr = stderrChunks.length ? Buffer.concat(stderrChunks).toString('utf8') : '';
      if (res.hasResult) {
        resolve({ ok: true, result: res.result, stderr });
      } else if (res.unsupported) {
        resolve({ ok: false, unsupported: true, ...(res.rpcError ? { rpcError: res.rpcError } : {}), stderr });
      } else {
        resolve({
          ok: false,
          unsupported: false,
          ...(res.err ? { err: res.err } : {}),
          ...(res.rpcError ? { rpcError: res.rpcError } : {}),
          stderr,
        });
      }
    };
    const scheduleSettle = (ms = CODEX_CLOSE_GRACE_MS) => {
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
        }, CODEX_EXIT_GRACE_MS);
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
      if (!msg || typeof msg !== 'object' || Array.isArray(msg) || msg.id == null) return;
      if (msg.id === 1 && !initDone) {
        initDone = true;
        if (msg.error) {
          finishAttempt(isCodexUnsupported(msg.error) ? { unsupported: true, rpcError: msg.error } : { rpcError: msg.error });
          return;
        }
        send({ method: 'initialized' });
        send(params === undefined ? { method, id: 2 } : { method, id: 2, params });
        return;
      }
      if (msg.id === 2 && initDone) {
        if (msg.error) {
          finishAttempt(isCodexUnsupported(msg.error) ? { unsupported: true, rpcError: msg.error } : { rpcError: msg.error }, { waitGrace: true });
          return;
        }
        finishAttempt({ hasResult: true, result: msg.result }, { waitGrace: true });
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
      if (cwd === C.STATE) C.ensureDirs();
      child = spawn(cmd, ['app-server'], {
        cwd,
        stdio: ['pipe', 'pipe', 'pipe'],
        env,
      });
      child.stdin?.on('error', () => {});
      child.stdout?.on('error', () => {});
      child.stderr?.on('error', () => {});
      child.on('error', (err) => finishAttempt({ err }));
      child.stdout?.on('data', (chunk) => {
        if (gotAnswer || finished) return;
        const size = Buffer.isBuffer(chunk) ? chunk.length : Buffer.byteLength(chunk);
        stdoutBytes += size;
        if (stdoutBytes > maxStdout) {
          const mb = Math.max(1, Math.round(maxStdout / (1024 * 1024)));
          finishAttempt({ err: Object.assign(new Error(`输出超过 ${mb}MB`), { code: 'EMSGSIZE' }) });
          return;
        }
        buf += Buffer.isBuffer(chunk) ? decoder.write(chunk) : chunk;
        drainStdout(false);
      });
      child.stdout?.on('end', () => drainStdout(true));
      child.stderr?.on('data', (chunk) => {
        if (stderrBytes >= maxStderr) return;
        const b = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
        const take = b.subarray(0, maxStderr - stderrBytes);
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
          finishAttempt(codexSubcommandUnsupported(stderr)
            ? { unsupported: true }
            : { err: Object.assign(new Error(signal ? `进程被信号 ${signal} 结束` : `进程退出（退出码 ${code}）`), { code, signal }) });
        } else {
          finalize();
        }
      });
      timeoutTimer = setTimeout(() => {
        finishAttempt({ err: Object.assign(new Error('查询超时'), { killed: true, code: 'ETIMEDOUT' }) });
      }, timeout);
      timeoutTimer.unref?.();
      send({ method: 'initialize', id: 1, params: { clientInfo: { name: 'zhongkong', title: null, version: '1' } } });
    } catch (err) {
      finalize({ err });
    }
  });
}

function codexError(err, rpcError, out) {
  const name = C.ENGINE_NAME.codex;
  if (err?.code === 'ENOENT') return `没装 ${name} 命令行（codex）`;
  if (err?.killed || err?.signal === 'SIGTERM' || err?.code === 'ETIMEDOUT') return '读额度超时，稍后自动重试';
  if (err?.code === 'EMSGSIZE') return `读 ${name} 额度时输出太大，已中止`;
  if (codexSignedOut(out)) return `${name} 命令行没登录：在终端运行一次 codex login 登录`;
  if (/\b(?:ENOTFOUND|ECONNREFUSED|ECONNRESET|EAI_AGAIN|ETIMEDOUT|network|fetch failed|unreachable)\b|网络/i.test(out)) {
    return `读 ${name} 额度失败：网络连不上，稍后自动重试`;
  }
  if (!err && !rpcError) {
    const w = platformWording();
    return `读不懂 ${name} 的额度输出，可能要升级命令行（${w.codexUpdate}）`;
  }
  const first = String(rpcError?.message || out || err?.message || err).split(/\r?\n/).map((x) => x.trim()).find(Boolean) || String(err?.message || err);
  return `读 ${name} 额度失败：${first.length > 80 ? first.slice(0, 80) + '…' : first}`;
}

let codexRunning = null;
// 跑一次 codex app-server 的 account/rateLimits/read（只读、不发模型请求），成功写 state/usage-codex.json；
// 失败保留上次的数，查不了的记 unsupported: true（不记 error），其余记 error、errorAt。同一时间只跑一个
export function refreshCodexUsage({ cfg = C.loadConfig(), timeout = 20000 } = {}) {
  if (codexRunning) return codexRunning;
  codexRunning = callCodexAppServer('account/rateLimits/read', undefined, { cfg, timeout }).then((res) => {
    const prev = C.readJSON(CODEX_FILE(), null) || {};
    const keep = {};
    if (Number.isFinite(prev.updated)) keep.updated = prev.updated;
    if (Object.hasOwn(prev, 'short')) keep.short = prev.short;
    if (Object.hasOwn(prev, 'long')) keep.long = prev.long;

    let rec;
    let state = 'error';
    const parsed = res.ok ? parseCodexRateLimits(res.result) : null;
    if (parsed) {
      rec = { updated: Date.now(), short: parsed.short, long: parsed.long };
      state = 'ready';
    } else if (res.unsupported) {
      rec = { ...keep, unsupported: true };
      state = 'unsupported';
    } else {
      const outText = `${res.rpcError?.message || ''}\n${res.stderr || ''}`;
      rec = { ...keep, error: codexError(res.err, res.rpcError, outText), errorAt: Date.now() };
      state = res.err?.code === 'ENOENT' ? 'missing'
        : codexSignedOut(outText) ? 'signed-out'
          : 'error';
    }
    try {
      C.ensureDirs();
      C.writeJSON(CODEX_FILE(), rec);
    } catch {}
    codexCache = { t: 0, dir: '', v: null };
    const usage = codexUsage();
    return state === 'unsupported' ? { ...(usage || {}), unsupported: true, state } : { ...(usage || {}), state };
  }).finally(() => {
    codexRunning = null;
  });
  return codexRunning;
}

export function codexSessionsDir({ env = process.env, home = userHome() } = {}) {
  return path.join(env.CODEX_HOME || path.join(home, '.codex'), 'sessions');
}
function codexRolloutFiles() {
  const base = codexSessionsDir();
  const files = [];
  const dirs = (d) => {
    try {
      return fs.readdirSync(d).filter((x) => /^\d+$/.test(x)).sort().reverse();
    } catch {
      return [];
    }
  };
  for (const y of dirs(base).slice(0, 2))
    for (const m of dirs(path.join(base, y)).slice(0, 2))
      for (const d of dirs(path.join(base, y, m)).slice(0, 3)) {
        const dir = path.join(base, y, m, d);
        try {
          for (const f of fs.readdirSync(dir))
            if (/^rollout-.*\.jsonl(\.zst)?$/.test(f)) files.push({ f: path.join(dir, f), m: fs.statSync(path.join(dir, f)).mtimeMs });
        } catch {}
      }
  return files.sort((a, b) => b.m - a.m).slice(0, 6);
}
function readRollout(file) {
  const raw = fs.readFileSync(file);
  if (!file.endsWith('.zst')) return raw.toString('utf8');
  // 新版 Codex 会把记录压缩成 .zst；较新的 Node 自带解压
  if (zlib.zstdDecompressSync) return zlib.zstdDecompressSync(raw).toString('utf8');
  return '';
}
function readCodexRollout() {
  const base = codexSessionsDir();
  const now = Date.now();
  if (codexCache.t && codexCache.dir === base && now - codexCache.t < 15000) return codexCache.v;
  let v = null;
  try {
    for (const { f, m } of codexRolloutFiles()) {
      const lines = readRollout(f).split(/\r?\n/);
      for (let i = lines.length - 1; i >= 0 && !v; i--) {
        if (!lines[i].includes('rate_limits')) continue;
        try {
          const o = JSON.parse(lines[i]);
          const rl = o.payload?.rate_limits || o.rate_limits || o.msg?.rate_limits;
          if (rl?.primary || rl?.secondary) {
            const primary = normCodexWin(rl.primary?.used_percent, rl.primary?.resets_at, rl.primary?.window_minutes);
            const secondary = normCodexWin(rl.secondary?.used_percent, rl.secondary?.resets_at, rl.secondary?.window_minutes);
            const { short, long } = splitCodexWindows(primary, secondary);
            if (short || long) {
              const ts = o.timestamp ? new Date(o.timestamp).getTime() : m;
              v = codexSnapshot(Number.isFinite(ts) ? ts : m, short, long);
            }
          }
        } catch {}
      }
      if (v) break;
    }
  } catch {}
  codexCache = { t: now, dir: base, v };
  return v;
}
export function codexUsage() {
  // CC Switch 第三方 provider 没有官方 Codex 额度，忽略旧的官方额度缓存。
  if (C.codexUsesCustomProvider()) return null;
  const rollout = readCodexRollout();
  const raw = C.readJSON(CODEX_FILE(), null);
  const file = raw && typeof raw === 'object' ? raw : null;
  const fShort = file ? normStoredCodexWin(file.short) : null;
  const fLong = file ? normStoredCodexWin(file.long) : null;
  const fileData = file && Number.isFinite(file.updated) && (fShort || fLong)
    ? codexSnapshot(file.updated, fShort, fLong)
    : null;
  // 会不会自动查：查过而且查得了就是（偶尔一次失败，10 分钟后还会再查）；没查过、这个版本查不了是 false
  const auto = Boolean(file && !file.unsupported);
  const hasError = Boolean(file?.error);
  const rolloutNewerThanError = Boolean(
    hasError && rollout && Number.isFinite(rollout.updated) && Number.isFinite(file.errorAt) && rollout.updated > file.errorAt,
  );
  const showError = hasError && !rolloutNewerThanError;
  let chosen = null;
  if (rollout && fileData) chosen = rollout.updated > fileData.updated ? rollout : fileData;
  else chosen = fileData || rollout;
  if (!chosen && !showError) return null;
  const out = { ...(chosen || codexSnapshot(null, null, null)), auto };
  if (showError) Object.assign(out, { error: String(file.error), errorAt: file.errorAt || null });
  return out;
}

// Gemini：`agy usage --json` 很慢（约 3 秒），不能在接口和 zk 命令里同步跑。
// 后台和登录检查调 refreshGeminiUsage 写 state/usage-gemini.json（什么时候读见 geminiReadDue）；geminiUsage 只读这个文件。
const GEMINI_FILE = () => path.join(C.STATE, 'usage-gemini.json');
const GEMINI_LABELS = { shortLabel: '5 小时', longLabel: '7 天' };

// 从 agy usage --json 的输出里取 Gemini 那一组的两个窗口；agy 自己的第三方模型（Claude and GPT models）不算。读不懂返回 null
export function parseGeminiUsage(text) {
  let o;
  const s = String(text || '');
  try {
    o = JSON.parse(s);
  } catch {
    // 前后夹了别的字（比如升级提示）时，取第一个 { 到最后一个 } 再试一次
    const a = s.indexOf('{');
    const b = s.lastIndexOf('}');
    if (a < 0 || b <= a) return null;
    try {
      o = JSON.parse(s.slice(a, b + 1));
    } catch {
      return null;
    }
  }
  const groups = o?.command?.data?.groups || o?.data?.groups || o?.groups;
  if (!Array.isArray(groups)) return null;
  const buckets = [];
  for (const g of groups) {
    const isGemini = /gemini/i.test(String(g?.name || ''));
    for (const b of Array.isArray(g?.buckets) ? g.buckets : []) if (isGemini || /^gemini-/i.test(String(b?.id || ''))) buckets.push(b);
  }
  const win = (b) => {
    const left = Number(b?.remaining_fraction);
    if (!b || b.remaining_fraction == null || !Number.isFinite(left)) return null;
    const t = b.reset_time ? Date.parse(b.reset_time) : NaN;
    return { used: Math.min(100, Math.max(0, (1 - left) * 100)), resetsAt: Number.isFinite(t) && t > 0 ? t : null };
  };
  const pick = (re) => buckets.find((b) => re.test(String(b?.window || '')) || re.test(String(b?.id || '')));
  const short = win(pick(/5h|five/i));
  const long = win(pick(/week|7d/i));
  if (!short && !long) return null;
  return { short, long };
}

// 登录检查和额度提示共用。只有明确要求登录才算，认证服务超时、凭据读取失败等都不能据此停用。
function geminiSignedOut(out) {
  return /\b(?:not (?:logged|signed) in|not authenticated|unauthenticated|(?:login|sign[- ]?in|authentication) required|please (?:log|sign)[ -]?in|please run [`"']?agy login)\b|未登录|没有登录|请先登录/i.test(out);
}

// 失败原因写成用户看得懂的话
export function geminiError(e, out, platform = platformName()) {
  const w = platformWording(platform);
  if (e?.code === 'ENOENT') return `没装 ${C.ENGINE_NAME.gemini} 命令行（agy）`;
  if (e?.killed || e?.signal === 'SIGTERM' || e?.code === 'ETIMEDOUT') return `读额度超时，下次用过 ${C.ENGINE_NAME.gemini} 再读`;
  if (geminiSignedOut(out)) return `${C.ENGINE_NAME.gemini} 命令行没登录：在终端运行一次 ${w.agyLogin} 登录`;
  if (!e) return w.agyUpdate
    ? `读不懂 agy usage 的输出，可能要升级命令行（${w.agyUpdate}）`
    : `读不懂 agy usage 的输出，可能要升级 ${C.ENGINE_NAME.gemini} 命令行`;
  const first = String(out || e.message || '').split(/\r?\n/).map((x) => x.trim()).find(Boolean) || String(e.message || e);
  return `读额度失败：${first.length > 80 ? first.slice(0, 80) + '…' : first}`;
}

let geminiRunning = null;
// 跑一次 agy usage --json，成功就写文件；失败保留上一次成功的数，另记 error、errorAt 和连着失败了几次（fails）。同一时间只跑一个
export function refreshGeminiUsage({ cfg = C.loadConfig(), timeout = 20000 } = {}) {
  if (geminiRunning) return geminiRunning;
  const cmd = cfg?.gemini?.command || 'agy';
  geminiRunning = new Promise((resolve) => {
    let child;
    let finished = false;
    let guard = null;
    const done = (e, stdout = '', stderr = '') => {
      if (finished) return;
      finished = true;
      clearTimeout(guard);
      const out = `${stdout || ''}\n${stderr || ''}`;
      const prev = C.readJSON(GEMINI_FILE(), null) || {};
      const parsed = e ? null : parseGeminiUsage(stdout);
      const rec = parsed ? { updated: Date.now(), short: parsed.short, long: parsed.long }
        : { ...prev, error: geminiError(e, out), errorAt: Date.now(), fails: (prev.fails || 0) + 1 };
      try {
        C.writeJSON(GEMINI_FILE(), rec);
      } catch {}
      // 登录检查只认本次结果，不能把上次保留的额度当成已登录。
      const state = parsed ? 'ready' : e?.code === 'ENOENT' ? 'missing'
        : !e?.killed && !e?.signal && (!e || Number.isInteger(e.code)) && geminiSignedOut(out) ? 'signed-out' : 'unknown';
      resolve({ ...geminiUsage(), state });
    };
    try {
      child = execFile(cmd, ['usage', '--json'], { timeout, killSignal: 'SIGKILL', encoding: 'utf8', maxBuffer: 4 * 1024 * 1024, env: modelEnv() }, (e, stdout, stderr) => done(e, stdout, stderr));
      writeChildStdin(child, null);
      // 兜底：命令杀不掉、或者它拉起的子进程一直占着输出管道时，回调永远不来；到点自己收尾，别让后台从此不再读
      guard = setTimeout(() => {
        try {
          killChild(child);
        } catch {}
        done({ killed: true });
      }, timeout + 5000);
      guard.unref?.();
    } catch (e) {
      done(e);
    }
  }).finally(() => {
    geminiRunning = null;
  });
  return geminiRunning;
}

// 只读 state/usage-gemini.json：{ updated, short, long, shortLabel, longLabel }，上次没读成的带 error、errorAt、fails；还没读过返回 null
export function geminiUsage() {
  const u = C.readJSON(GEMINI_FILE(), null);
  if (!u || typeof u !== 'object') return null;
  const win = (w) => (w && w.used != null ? { used: w.used, resetsAt: w.resetsAt || null } : null);
  const out = { updated: u.updated || null, short: win(u.short), long: win(u.long), ...GEMINI_LABELS };
  if (u.error) Object.assign(out, { error: String(u.error), errorAt: u.errorAt || null, fails: u.fails || 1 });
  if (!out.updated && !out.error) return null;
  return out;
}

export const engineUsage = () => ({
  claude: claudeUsage(),
  codex: codexUsage(),
  deepseek: { state: 'api', billing: 'DeepSeek API', short: null, long: null, shortLabel: '5 小时', longLabel: '7 天' },
  gemini: geminiUsage(),
});

// ---------- 后台这一刻该不该读 ----------
// app/server.mjs 启动时和每分钟各问一次。停用的那一家不读，读一次也是在叫它。
const CLAUDE_ACTIVE_MS = 10 * 60000;
// Claude Code：每读一次要发一句话，有人在用才读：启动时、最近 10 分钟有它的活或对话、额度暂停着（paused，要知道什么时候恢复）。
// 停用也算暂停，所以先看停没停用
export function claudeReadDue({ startup = false, paused = false, now = Date.now() } = {}) {
  if (C.engineIsOff('claude')) return false;
  if (startup || paused) return true;
  return C.listJobs(200).some((j) => j.kind === 'claude' && (j.status === 'running' || j.status === 'queued' || now - Date.parse(j.ended) < CLAUDE_ACTIVE_MS)) ||
    !!C.readSessionStates(CLAUDE_ACTIVE_MS, now)?.some((r) => r.event !== 'end' && (!r.engine || r.engine === 'claude'));
}

// 最近一张 Antigravity 的单什么时候结束的，没有是 0。没跑起来就取消的（没有进程号）没用到它，不算
export const geminiEndedAt = (jobs) => Math.max(0, ...jobs.filter((j) => j?.kind === 'gemini' && j.pid).map((j) => Date.parse(j.ended) || 0));

// 会议里 Antigravity 说完一次话，lib/meeting.mjs 记一下。会议和后台读额度在同一个进程里，后台重启时本来就会读一次，不用存盘
let geminiSpokeAt = 0;
export const noteGeminiSpeech = () => { geminiSpokeAt = Date.now(); };
const GEMINI_CHAT_MS = 10 * 60000; // 发言、聊天是一句接一句的，离上次读满这么久才再读

// Antigravity：用一次读一次，不定时读。Google 论坛的工作人员说过（2026 年 11 月 23 日），软件定时去读额度有风险，可能让账号被停用。
// 启动时读一次；之后有它的单结束了，而且结束以后还没读过才读。没读成也算读过，不重试，等下一次用过再读。
// 会议里的发言、项目经理用它聊天没有外派单：用过、而且离上次读满 10 分钟，读一次
export function geminiReadDue({ startup = false, now = Date.now() } = {}) {
  if (C.engineIsOff('gemini')) return false;
  if (startup) return true;
  const u = geminiUsage();
  const read = Math.max(u?.updated || 0, u?.errorAt || 0);
  if (geminiEndedAt(C.listJobs(200)) > read) return true;
  if (now - read < GEMINI_CHAT_MS) return false;
  // 只是打开了对话（start）、换项目经理时收掉的（end），都没有用到它
  return geminiSpokeAt > read || !!C.readSessionStates(now - read, now)?.some((r) =>
    r.engine === 'gemini' && r.t > read && !['start', 'end'].includes(r.event));
}

// 快用完了：5 小时窗口用到 failover.warnAt（默认 85%）以上，而且这个窗口还没到恢复的时间。
// 返回 { engine, used, resetsAt, label } 或 null。warnAt 设成 0 或 100 以上就是关掉预警。
// 停用的工具不算（不提醒、不按它开顶班）：停用期间本来就不派给它
export function lowQuota(engine, { usage = engineUsage(), cfg = C.loadConfig(), now = Date.now() } = {}) {
  if (C.engineIsOff(engine)) return null;
  const at = Number(cfg.failover?.warnAt ?? 85);
  const u = usage?.[engine];
  const w = u?.short;
  if (!(at > 0 && at < 100) || !w || w.used == null || w.used < at) return null;
  if (w.resetsAt && w.resetsAt <= now) return null;
  return { engine, used: Math.round(w.used), resetsAt: w.resetsAt || null, label: u.shortLabel || '5 小时' };
}
