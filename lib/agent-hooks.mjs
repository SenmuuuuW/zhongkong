// 给 Codex（~/.codex/hooks.json 或 $CODEX_HOME/hooks.json）和 Antigravity（~/.gemini/config/hooks.json）装卸中控钩子。
// 照 lib/global-hooks.mjs 的写法：合并、原子写（保留软链目标和权限）、坏 JSON 原样不动、幂等、只动中控自己那一份。
// 这里只用 fs / path / platform.mjs，不加载 core.mjs。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { hookNodeCommand, hookNodePrefix, platformName, realPath, renameRetry, userHome } from './platform.mjs';

export const ZK_HOME = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const AGENT_HOOK_MARK = 'ZK_GLOBAL_HOOK=1';
export const GEMINI_HOOK_KEY = 'zhongkong';

// [Codex 事件, 传给 global-hook.mjs 的参数]
export const CODEX_HOOKS = [
  ['SessionStart', 'start'],
  ['UserPromptSubmit', 'prompt'],
  ['Stop', 'stop'],
  ['PermissionRequest', 'permission'],
  ['SessionEnd', 'end'],
  ['PreCompact', 'compact'],
  ['PreToolUse', 'guard'],
];

// [Antigravity 事件, 传给 global-hook.mjs 的参数]（Antigravity 没有用户说话事件，用 PreInvocation）
export const GEMINI_HOOKS = [
  ['SessionStart', 'start'],
  ['PreInvocation', 'prompt'],
  ['PreToolUse', 'guard', 'run_command'],
  ['Stop', 'stop'],
];

export function codexHooksFile({ env = process.env, home } = {}) {
  const base = home || env.HOME || env.USERPROFILE || userHome();
  return path.join(env.CODEX_HOME || path.join(base, '.codex'), 'hooks.json');
}

export function geminiHooksFile({ env = process.env, home } = {}) {
  const base = home || env.HOME || env.USERPROFILE || userHome();
  return path.join(base, '.gemini', 'config', 'hooks.json');
}

const shQuote = (s) => `'${String(s).replace(/'/g, `'\\''`)}'`;
const winQuote = (s) => `"${String(s).replace(/"/g, '""')}"`;
const isPlainObject = (v) => !!v && typeof v === 'object' && !Array.isArray(v);

function readSettings(file, { requireHooksObj = false } = {}) {
  let text;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch (e) {
    if (e.code === 'ENOENT') return { data: {}, exists: false };
    return { warning: `读不了 ${file}（${e.code || e.message}），没有改它` };
  }
  let data;
  try {
    data = JSON.parse(text.replace(/^\uFEFF/, ''));
  } catch {
    return { warning: `${file} 不是有效的 JSON，没有改它` };
  }
  if (!isPlainObject(data)) return { warning: `${file} 的内容不是一个设置对象，没有改它` };
  if (requireHooksObj && data.hooks !== undefined && !isPlainObject(data.hooks)) {
    return { warning: `${file} 里的 hooks 格式不对，没有改它` };
  }
  return { data, exists: true };
}

function writeSettingsAtomic(file, data) {
  let target = file;
  try {
    target = realPath(file);
  } catch {}
  fs.mkdirSync(path.dirname(target), { recursive: true });
  let mode;
  try {
    mode = fs.statSync(target).mode & 0o777;
  } catch {}
  const tmp = `${target}.${process.pid}.${Math.random().toString(16).slice(2, 8)}.tmp`;
  try {
    fs.writeFileSync(tmp, JSON.stringify(data, null, 2) + '\n', mode ? { mode } : undefined);
    renameRetry(tmp, target);
  } catch (e) {
    fs.rmSync(tmp, { force: true });
    throw e;
  }
}

export function agentHookCommand(arg, engine, zkHome = ZK_HOME) {
  const p = String(zkHome).includes('\\') ? path.win32 : path.posix;
  const entry = p.join(zkHome, 'lib', arg === 'guard' ? 'guard-hook.mjs' : 'global-hook.mjs');
  return `${AGENT_HOOK_MARK} ${hookNodePrefix(zkHome)} ${shQuote(entry)}${arg === 'guard' ? '' : ' ' + arg} --engine ${engine} 2>/dev/null || true`;
}

export function agentHookCommandWindows(arg, engine, { zkHome = ZK_HOME, nodePath = process.execPath } = {}) {
  const entry = path.win32.join(zkHome, 'lib', arg === 'guard' ? 'guard-hook.mjs' : 'global-hook.mjs');
  const node = hookNodeCommand(nodePath);
  const nodePart = node !== 'node' && /[^A-Za-z0-9_.:\\-]/.test(node) ? winQuote(node) : node;
  return `${nodePart} ${winQuote(entry)}${arg === 'guard' ? '' : ' ' + arg} --engine ${engine}`;
}

export function isCodexHook(h) {
  if (!h || typeof h !== 'object') return false;
  const matchesCmd = (cmd) => typeof cmd === 'string' && (
    (cmd.includes(AGENT_HOOK_MARK) && /--engine\s+(?:codex|deepseek)\b/.test(cmd)) ||
    (/(?:^|[\\/\s"'])lib[\\/](?:global-hook\.mjs["']?\s+\w+|guard-hook\.mjs["']?)\s+--engine\s+(?:codex|deepseek)\b/i.test(cmd))
  );
  return matchesCmd(h.command) || matchesCmd(h.commandWindows);
}

export function isGeminiHook(h) {
  if (!h || typeof h !== 'object') return false;
  const matchesCmd = (cmd) => typeof cmd === 'string' && (
    (cmd.includes(AGENT_HOOK_MARK) && /--engine\s+gemini\b/.test(cmd)) ||
    (/(?:^|[\\/\s"'])lib[\\/](?:global-hook\.mjs["']?\s+\w+|guard-hook\.mjs["']?)\s+--engine\s+gemini\b/i.test(cmd))
  );
  return matchesCmd(h.command) || matchesCmd(h.commandWindows);
}

function codexHookEntry(arg, { zkHome = ZK_HOME, platform, nodePath = process.execPath, engine = 'codex' } = {}) {
  const entry = {
    type: 'command',
    command: agentHookCommand(arg, engine, zkHome),
    // Codex 默认给 additionalContext 约 2500 token 上限，设为 0 才不截断中控的开场内容
    additionalContextLimit: 0,
    timeout: 10,
  };
  if (platformName(platform) === 'win') {
    entry.commandWindows = agentHookCommandWindows(arg, engine, { zkHome, nodePath });
  }
  return entry;
}

function geminiHookEntry(arg, { zkHome = ZK_HOME, platform, nodePath = process.execPath } = {}) {
  if (platformName(platform) === 'win') {
    return {
      type: 'command',
      command: agentHookCommandWindows(arg, 'gemini', { zkHome, nodePath }),
      timeout: 10,
    };
  }
  return {
    type: 'command',
    command: agentHookCommand(arg, 'gemini', zkHome),
    timeout: 10,
  };
}

// 去掉 Codex 里中控的钩子：别人的钩子和分组原样留着（同一个对象），空掉的事件删掉
function withoutCodexMine(hooks) {
  const out = {};
  let removed = false;
  for (const [ev, list] of Object.entries(hooks || {})) {
    if (!Array.isArray(list)) {
      out[ev] = list;
      continue;
    }
    const kept = [];
    let touched = false;
    for (const m of list) {
      const inner = Array.isArray(m?.hooks) ? m.hooks : null;
      if (!inner || !inner.some(isCodexHook)) {
        kept.push(m);
        continue;
      }
      touched = true;
      const rest = inner.filter((h) => !isCodexHook(h));
      if (rest.length) kept.push({ ...m, hooks: rest });
    }
    if (touched) removed = true;
    if (kept.length) out[ev] = touched ? kept : list;
    else if (!touched) out[ev] = list;
  }
  return { hooks: out, removed };
}

export function installCodexHooks({ settingsFile, zkHome = ZK_HOME, platform, nodePath, env, home } = {}) {
  const file = settingsFile || codexHooksFile({ env, home });
  const cur = readSettings(file, { requireHooksObj: true });
  if (cur.warning) return { file, changed: false, warning: cur.warning };
  const { hooks } = withoutCodexMine(cur.data.hooks);
  for (const [ev, arg] of CODEX_HOOKS) {
    const group = { hooks: [codexHookEntry(arg, { zkHome, platform, nodePath })] };
    hooks[ev] = Array.isArray(hooks[ev]) ? [...hooks[ev], group] : [group];
  }
  const next = { ...cur.data, hooks };
  if (cur.exists && JSON.stringify(next) === JSON.stringify(cur.data)) return { file, changed: false };
  writeSettingsAtomic(file, next);
  return { file, changed: true };
}

// DeepSeek Harness 有自己的事件流和 .dsh 配置目录，不使用 Codex hooks.json。
// 保留导出名，兼容旧调用方，但刻意不执行任何文件操作。
export function installDeepSeekHooks() {
  return { file: null, changed: false, skipped: true, reason: 'DeepSeek Harness 不使用 Codex hooks.json' };
}

export function removeCodexHooks({ settingsFile, env, home } = {}) {
  const file = settingsFile || codexHooksFile({ env, home });
  const cur = readSettings(file, { requireHooksObj: true });
  if (cur.warning) return { file, changed: false, warning: cur.warning };
  if (!cur.exists || !cur.data.hooks) return { file, changed: false };
  const { hooks, removed } = withoutCodexMine(cur.data.hooks);
  if (!removed) return { file, changed: false };
  const next = { ...cur.data, hooks };
  if (!Object.keys(hooks).length) delete next.hooks;
  writeSettingsAtomic(file, next);
  return { file, changed: true };
}

function withoutGeminiMine(current) {
  const group = {};
  for (const [ev, list] of Object.entries(current || {})) {
    if (!Array.isArray(list)) {
      group[ev] = list;
      continue;
    }
    const kept = [];
    let touched = false;
    for (const m of list) {
      if (Array.isArray(m?.hooks)) {
        if (!m.hooks.some(isGeminiHook)) {
          kept.push(m);
          continue;
        }
        touched = true;
        const rest = m.hooks.filter((h) => !isGeminiHook(h));
        if (rest.length) kept.push({ ...m, hooks: rest });
      } else if (isGeminiHook(m)) {
        touched = true;
      } else {
        kept.push(m);
      }
    }
    if (kept.length) group[ev] = touched ? kept : list;
    else if (!touched) group[ev] = list;
  }
  return group;
}

export function installGeminiHooks({ settingsFile, zkHome = ZK_HOME, platform, nodePath, env, home } = {}) {
  const file = settingsFile || geminiHooksFile({ env, home });
  const cur = readSettings(file);
  if (cur.warning) return { file, changed: false, warning: cur.warning };
  const group = withoutGeminiMine(cur.data[GEMINI_HOOK_KEY]);
  for (const [ev, arg, matcher] of GEMINI_HOOKS) {
    const entry = geminiHookEntry(arg, { zkHome, platform, nodePath });
    const item = matcher ? { matcher, hooks: [entry] } : entry;
    group[ev] = Array.isArray(group[ev]) ? [...group[ev], item] : [item];
  }
  const next = { ...cur.data, [GEMINI_HOOK_KEY]: group };
  if (cur.exists && JSON.stringify(next) === JSON.stringify(cur.data)) return { file, changed: false };
  writeSettingsAtomic(file, next);
  return { file, changed: true };
}

export function removeGeminiHooks({ settingsFile, env, home } = {}) {
  const file = settingsFile || geminiHooksFile({ env, home });
  const cur = readSettings(file);
  if (cur.warning) return { file, changed: false, warning: cur.warning };
  if (!cur.exists || !Object.hasOwn(cur.data, GEMINI_HOOK_KEY)) return { file, changed: false };
  const group = withoutGeminiMine(cur.data[GEMINI_HOOK_KEY]);
  const next = { ...cur.data, [GEMINI_HOOK_KEY]: group };
  if (!Object.keys(group).length) delete next[GEMINI_HOOK_KEY];
  if (JSON.stringify(next) === JSON.stringify(cur.data)) return { file, changed: false };
  writeSettingsAtomic(file, next);
  return { file, changed: true };
}

export function installAgentHooks(engine, opts = {}) {
  if (engine === 'codex') return installCodexHooks(opts);
  if (engine === 'deepseek') return installDeepSeekHooks(opts);
  if (engine === 'gemini') return installGeminiHooks(opts);
  return { file: null, changed: false };
}

export function removeAgentHooks(engine, opts = {}) {
  if (engine === 'codex') return removeCodexHooks(opts);
  if (engine === 'deepseek') return { file: null, changed: false, skipped: true, reason: 'DeepSeek Harness 不使用 Codex hooks.json' };
  if (engine === 'gemini') return removeGeminiHooks(opts);
  return { file: null, changed: false };
}
