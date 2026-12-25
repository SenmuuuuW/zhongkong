// 原生技能发现、去重、重名检测与按职位汇总。
// 纯计算（不碰磁盘、不起进程）放在上半部分；读盘、问 Codex 和缓存放在下半部分。
// 各家目录与规则依据（2026-12-21 本机核对：codex-cli 0.177.4、agy 1.6.1）：
// - Codex：优先 codex app-server 的 skills/list；问不到退回扫目录（不扫 .backups、vendor_imports）；重名不合并。
// - Claude Code：扫 $CLAUDE_CONFIG_DIR/skills（含 synced/<桶>/<技能>）、项目 .claude/skills、已启用插件 cache（不扫 marketplaces）；
//   再用该项最近一次外派运行记录（state/jobs/cc-*.log）的 system/init 核对实际加载了哪些；管理员 > 个人 > 项目；插件和账号同步的带前缀，不冲突。
// - Antigravity：扫项目 .agents/.agent/_agents/_agent 的 skills、~/.gemini/config/skills、可选的 ~/.gemini/antigravity-cli/skills 与 ~/.gemini/skills、
//   ~/.agents/skills、~/.gemini/antigravity-cli/builtin/skills（不扫 ~/.gemini/antigravity）；项目 > 全局（~/.gemini 压过 ~/.agents/skills）> 自带。
// - 中控技能库：复用 core.mjs 的 skillLibrary() 与 roleSkills()，只读不改现有行为。
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { insidePath, modelEnv, pathKey, platformName, realPath, samePath, userHome } from './platform.mjs';
import * as C from './core.mjs';
import { callCodexAppServer } from './usage.mjs';
import { covers as activeCovers } from './relay.mjs';

export const ENGINE_ORDER = ['claude', 'codex', 'deepseek', 'gemini'];
export const ENGINE_LABEL = C.ENGINE_NAME;

export const SCOPE_LABEL = {
  user: '个人',
  project: '项目',
  shared: '共用',
  system: '自带',
  plugin: '插件',
  synced: '账号同步',
  admin: '管理员',
  zk: '中控',
};

export const PROBLEM_LABEL = {
  'no-frontmatter': '没有开头说明',
  'no-description': '没写简介',
  unreadable: '读不了',
  'too-large': '文件太大',
};

export const CONFLICT_RULE = {
  claude: '管理员 > 个人 > 项目；插件和账号同步的带前缀，不冲突',
  codex: 'Codex 不合并同名技能，两份都在（在 Codex 里关掉的那份不用）',
  gemini: '项目 > 全局（~/.gemini 压过 ~/.agents/skills）> 自带（同名只留一份生效）',
};

export const CODEX_FALLBACK_NOTE = '没问到 Codex，按目录列的，可能不全';
export const CODEX_OFF_NOTE = 'Codex 停用了，按目录列的，可能不全';
export const CLAUDE_NO_LOG_NOTE = '还没有 Claude Code 的干活记录，它自带的技能列不出来';
export const CLAUDE_NO_PROJECT_NOTE = '没选项目，没核对 Claude Code 自带的技能；选一个项目就能看到';

const MAX_SKILL_MD_BYTES = 1024 * 1024;

const FRONT_RE = /^\uFEFF?---\r?\n([\s\S]*?)\r?\n---/;
const SCOPE_MERGE_ORDER = ['project', 'admin', 'zk', 'shared', 'synced', 'plugin', 'system', 'user'];
const GEMINI_PROJECT_DIRS = ['.agents', '.agent', '_agents', '_agent'];

const isWin = (platform) => platformName(platform) === 'win';
const pathLib = (platform) => (isWin(platform) ? path.win32 : path.posix);

function envValue(env, name) {
  if (!env || typeof env !== 'object') return undefined;
  if (Object.hasOwn(env, name) && env[name] != null) return env[name];
  const upper = name.toUpperCase();
  const key = Object.keys(env).find((k) => k.toUpperCase() === upper);
  return key ? env[key] : undefined;
}

// ---------- 纯函数 ----------

export function resolveUserHome({ env = process.env, platform = platformName(), home } = {}) {
  if (home) return home;
  const fromEnv = isWin(platform) ? envValue(env, 'USERPROFILE') : envValue(env, 'HOME');
  return fromEnv || userHome();
}

export function hasFrontmatter(text) {
  return FRONT_RE.test(String(text || ''));
}

export function oneLineDescription(text, max = 160) {
  const s = String(text || '').replace(/\s+/g, ' ').trim();
  if (!s) return '';
  const chars = Array.from(s);
  if (chars.length <= max) return s;
  return chars.slice(0, Math.max(0, max - 1)).join('').trimEnd() + '…';
}

export function contentHash(text) {
  if (text == null) return null;
  return crypto.createHash('sha1').update(String(text).replace(/\r\n/g, '\n')).digest('hex').slice(0, 16);
}

export function skillKey(real, platform = platformName()) {
  const norm = pathKey(String(real || ''), platform);
  return 's-' + crypto.createHash('sha1').update(norm).digest('hex').slice(0, 12);
}

// 没有本地文件的自带技能（如 Claude Code init 里独有的）：按引擎和名字生成稳定键，与路径键 s- 前缀不撞
export function builtinSkillKey(name, engine = 'claude') {
  return `b-${engine}-` + crypto.createHash('sha1').update(String(name || '')).digest('hex').slice(0, 12);
}

// 从项目目录往上走到仓库根（含两端），内层在前、外层在后
export function walkProjectDirs(projectDir, repoRootDir = null, platform = platformName()) {
  if (!projectDir) return [];
  const p = pathLib(platform);
  const start = p.normalize(String(projectDir));
  if (!repoRootDir) return [start];
  const root = p.normalize(String(repoRootDir));
  if (samePath(start, root, platform)) return [start];
  if (!insidePath(start, root, platform)) return [start];
  const out = [];
  let cur = start;
  for (let i = 0; i < 64; i++) {
    out.push(cur);
    if (samePath(cur, root, platform)) break;
    const parent = p.dirname(cur);
    if (!parent || samePath(parent, cur, platform)) break;
    cur = parent;
  }
  return out;
}

// 构造三家各自要扫（或展示）的目录清单；纯函数，便于在 Mac 上验证 Windows 路径规则
export function buildSkillDirs({
  home,
  env = process.env,
  platform = platformName(),
  projectDir = null,
  repoRootDir = null,
} = {}) {
  const p = pathLib(platform);
  const win = isWin(platform);
  const userDir = resolveUserHome({ env, platform, home });
  const claudeConfigDir = envValue(env, 'CLAUDE_CONFIG_DIR') || p.join(userDir, '.claude');
  const codexHome = envValue(env, 'CODEX_HOME') || p.join(userDir, '.codex');
  const layers = projectDir ? walkProjectDirs(projectDir, repoRootDir, platform) : [];
  const layerCount = layers.length;

  const claude = [
    { path: p.join(claudeConfigDir, 'skills'), kind: 'user', priority: 3000, engines: ['claude'], skipNames: ['synced'], allowPluginLayout: true },
    { path: p.join(claudeConfigDir, 'skills', 'synced'), kind: 'synced', priority: 2000, engines: ['claude'], nestedBuckets: true },
    ...layers.map((layer, i) => ({
      path: p.join(layer, '.claude', 'skills'),
      kind: 'project',
      priority: 1000 + (layerCount - i),
      engines: ['claude'],
      allowPluginLayout: true,
    })),
  ];

  const codex = [
    { path: p.join(userDir, '.agents', 'skills'), kind: 'shared', engines: ['codex'] },
    { path: p.join(codexHome, 'skills'), kind: 'user', engines: ['codex'], skipNames: ['.backups', '.system'] },
    { path: p.join(codexHome, 'skills', '.system'), kind: 'system', engines: ['codex'], optional: true },
    ...layers.map((layer) => ({
      path: p.join(layer, '.agents', 'skills'),
      kind: 'project',
      engines: ['codex'],
    })),
    ...(!win ? [{ path: '/etc/codex/skills', kind: 'admin', engines: ['codex'], optional: true }] : []),
  ];

  const gemini = [
    ...layers.flatMap((layer, i) => GEMINI_PROJECT_DIRS.map((sub, j) => ({
      path: p.join(layer, sub, 'skills'),
      kind: 'project',
      priority: 10000 + (layerCount - i) * 10 + (GEMINI_PROJECT_DIRS.length - j),
      engines: ['gemini'],
    }))),
    { path: p.join(userDir, '.gemini', 'config', 'skills'), kind: 'user', priority: 5000, engines: ['gemini'] },
    { path: p.join(userDir, '.gemini', 'antigravity-cli', 'skills'), kind: 'user', priority: 4500, engines: ['gemini'], optional: true },
    { path: p.join(userDir, '.gemini', 'skills'), kind: 'user', priority: 4000, engines: ['gemini'], optional: true },
    { path: p.join(userDir, '.agents', 'skills'), kind: 'shared', priority: 3000, engines: ['gemini'] },
    { path: p.join(userDir, '.gemini', 'antigravity-cli', 'builtin', 'skills'), kind: 'system', priority: 1000, engines: ['gemini'] },
  ];

  return {
    home: userDir,
    claudeConfigDir,
    codexHome,
    layers,
    claude,
    codex,
    gemini,
  };
}

// 解析 Claude Code 的 plugins/installed_plugins.json，只返回启用且位于 plugins/cache 里的插件 skills 目录（绝不扫 marketplaces）
export function parseInstalledPlugins(installedJson, settingsJson, claudeConfigDir, platform = platformName()) {
  const plugins = installedJson && typeof installedJson === 'object' ? installedJson.plugins : null;
  if (!plugins || typeof plugins !== 'object' || Array.isArray(plugins)) return [];
  const p = pathLib(platform);
  const cacheRoot = p.join(claudeConfigDir, 'plugins', 'cache');
  const enabledMap = settingsJson?.enabledPlugins && typeof settingsJson.enabledPlugins === 'object' && !Array.isArray(settingsJson.enabledPlugins)
    ? settingsJson.enabledPlugins
    : null;
  const out = [];
  const seen = new Set();

  for (const [pluginKey, rawEntries] of Object.entries(plugins)) {
    if (enabledMap && Object.hasOwn(enabledMap, pluginKey) && enabledMap[pluginKey] === false) continue;
    const entries = Array.isArray(rawEntries)
      ? rawEntries
      : (rawEntries && typeof rawEntries === 'object' ? [rawEntries] : []);
    const at = pluginKey.lastIndexOf('@');
    const pluginName = at > 0 ? pluginKey.slice(0, at) : pluginKey;
    const marketplace = at > 0 ? pluginKey.slice(at + 1) : '';
    if (!pluginName) continue;

    for (const entry of entries) {
      if (!entry || typeof entry !== 'object') continue;
      if (entry.enabled === false) continue;
      let skillsDir = null;
      if (typeof entry.installPath === 'string' && entry.installPath.trim()) {
        const candidate = p.join(entry.installPath.trim(), 'skills');
        if (insidePath(candidate, cacheRoot, platform)) skillsDir = candidate;
      }
      if (!skillsDir && marketplace && entry.version != null && String(entry.version).trim()) {
        const candidate = p.join(cacheRoot, marketplace, pluginName, String(entry.version).trim(), 'skills');
        if (insidePath(candidate, cacheRoot, platform)) skillsDir = candidate;
      }
      if (!skillsDir) continue;
      const key = pathKey(skillsDir, platform);
      if (seen.has(key)) continue;
      seen.add(key);
      out.push({
        pluginKey,
        pluginName,
        marketplace: marketplace || null,
        version: entry.version != null ? String(entry.version).trim() : null,
        skillsDir,
      });
    }
  }
  return out;
}

// 解析 Claude Code 账号同步桶里的 manifest.json（{ skills: [{ skillId, name, description }] }）
export function parseSyncedManifest(json) {
  const map = new Map();
  const list = json && typeof json === 'object' && Array.isArray(json.skills) ? json.skills : [];
  for (const item of list) {
    if (!item || typeof item !== 'object') continue;
    const id = typeof item.skillId === 'string' ? item.skillId.trim() : '';
    if (!id) continue;
    map.set(id, {
      name: typeof item.name === 'string' ? item.name.trim() : '',
      description: typeof item.description === 'string' ? item.description.trim() : '',
    });
  }
  return map;
}

// 用 Claude Code init 里的技能名单逐一对上磁盘扫到的条目（一对一、精确优先、再按 <任意前缀>:<名字> 匹配）。
// 返回 { matchedByReal: Map<pathKey, loadedAs>, unmatched: [string] }
export function matchClaudeInit(dedupedEntries, statuses, initSkills, platform = platformName()) {
  const matchedByReal = new Map();
  const uniqueInit = [...new Set((initSkills || []).filter((n) => typeof n === 'string' && n.trim()).map((n) => n.trim()))];
  const consumed = new Set();

  // active 排在前面，同名冲突时优先让生效的那份认领
  const ordered = [...(dedupedEntries || [])].sort((a, b) => {
    const sa = statuses.get(pathKey(a.real, platform)) === 'active' ? 0 : 1;
    const sb = statuses.get(pathKey(b.real, platform)) === 'active' ? 0 : 1;
    return sa - sb || (b.priority ?? 0) - (a.priority ?? 0) || String(a.file).localeCompare(String(b.file));
  });

  // 第一轮：精确同名（防止 ffmpeg-skill 和 ffmpeg-skill:ffmpeg-skill 互相抢）
  for (const item of ordered) {
    const rk = pathKey(item.real, platform);
    if (matchedByReal.has(rk)) continue;
    if (uniqueInit.includes(item.name) && !consumed.has(item.name)) {
      consumed.add(item.name);
      matchedByReal.set(rk, item.name);
    }
  }

  // 第二轮：只让账号同步（synced）的条目按 <任意前缀>:<名字> 匹配；个人、项目和插件布局都只认完全同名
  for (const item of ordered) {
    if (item.scope !== 'synced') continue;
    const rk = pathKey(item.real, platform);
    if (matchedByReal.has(rk)) continue;
    const suffix = `:${item.name}`;
    const hit = uniqueInit.find((n) => !consumed.has(n) && n.endsWith(suffix));
    if (hit) {
      consumed.add(hit);
      matchedByReal.set(rk, hit);
    }
  }

  const unmatched = uniqueInit.filter((n) => !consumed.has(n));
  return { matchedByReal, unmatched };
}
export function parseClaudeInitLog(text) {
  for (const line of String(text || '').split(/\r?\n/)) {
    if (!line.startsWith('{')) continue;
    let obj;
    try { obj = JSON.parse(line); } catch { continue; }
    if (obj && obj.type === 'system' && obj.subtype === 'init' && Array.isArray(obj.skills)) {
      return {
        skills: obj.skills.filter((s) => typeof s === 'string' && s.trim()).map((s) => s.trim()),
        plugins: Array.isArray(obj.plugins) ? obj.plugins : [],
      };
    }
  }
  return null;
}

// 解析 codex app-server 的 skills/list 返回值
export function parseCodexSkillsResult(result) {
  if (!result || typeof result !== 'object' || !Array.isArray(result.data)) return null;
  const skills = [];
  const errors = [];
  for (const bucket of result.data) {
    if (!bucket || typeof bucket !== 'object') continue;
    if (Array.isArray(bucket.errors)) {
      for (const err of bucket.errors) {
        if (err) errors.push(typeof err === 'string' ? err : err.message || JSON.stringify(err));
      }
    }
    if (!Array.isArray(bucket.skills)) continue;
    for (const s of bucket.skills) {
      if (!s || typeof s !== 'object' || typeof s.path !== 'string' || !s.path.trim()) continue;
      skills.push({
        name: typeof s.name === 'string' ? s.name.trim() : '',
        description: typeof s.description === 'string' ? s.description : '',
        shortDescription: typeof s.interface?.shortDescription === 'string' ? s.interface.shortDescription : '',
        displayName: typeof s.interface?.displayName === 'string' ? s.interface.displayName : '',
        path: s.path.trim(),
        scope: typeof s.scope === 'string' ? s.scope.trim() : null,
        enabled: s.enabled !== false,
        pluginId: s.pluginId || null,
      });
    }
  }
  return { skills, errors };
}

export function classifyCodexScope(skill, { home, codexHome, layers = [], platform = platformName() } = {}) {
  if (skill.pluginId) return 'plugin';
  if (skill.scope === 'system') return 'system';
  if (skill.scope === 'admin') return 'admin';
  if (skill.scope === 'repo' || skill.scope === 'project') return 'project';
  const p = pathLib(platform);
  const file = String(skill.path || '');
  if (layers.some((layer) => insidePath(file, p.join(layer, '.agents', 'skills'), platform))) return 'project';
  if (home && insidePath(file, p.join(home, '.agents', 'skills'), platform)) return 'shared';
  if (codexHome && insidePath(file, p.join(codexHome, 'skills', '.system'), platform)) return 'system';
  if (!isWin(platform) && insidePath(file, '/etc/codex/skills', platform)) return 'admin';
  return 'user';
}

function mergeProjectDirs(lists, platform) {
  const map = new Map();
  for (const list of lists) {
    for (const d of list || []) {
      if (d.kind !== 'project') continue;
      const k = pathKey(d.path, platform);
      const prev = map.get(k);
      if (!prev) {
        map.set(k, {
          path: d.path,
          kind: 'project',
          exists: !!d.exists,
          count: d.count || 0,
          engines: [...new Set(d.engines || [])],
        });
      } else {
        prev.exists = prev.exists || !!d.exists;
        prev.count = Math.max(prev.count, d.count || 0);
        prev.engines = [...new Set([...prev.engines, ...(d.engines || [])])];
      }
    }
  }
  return [...map.values()];
}

// 在单一一家内按真实路径去重，再按 name 检测重名冲突并算出 active / shadowed / disabled
function resolveEngine(entries, engine, platform) {
  const p = pathLib(platform);
  const byReal = new Map();
  for (const e of entries || []) {
    const rk = pathKey(e.real, platform);
    const prev = byReal.get(rk);
    if (!prev) {
      byReal.set(rk, { ...e });
      continue;
    }
    const nextPriority = e.priority ?? 0;
    const prevPriority = prev.priority ?? 0;
    if (nextPriority > prevPriority) {
      byReal.set(rk, { ...e, enabled: prev.enabled !== false || e.enabled !== false });
    } else if (prev.enabled === false && e.enabled !== false) {
      prev.enabled = true;
    }
  }

  const byName = new Map();
  for (const item of byReal.values()) {
    // Claude Code 账号同步的技能实际带前缀（如 anthropic-skills:pdf），不和个人/项目里不带前缀的同名放一组
    const groupKey = engine === 'claude' && item.scope === 'synced'
      ? `synced:${pathKey(item.real, platform)}`
      : item.name;
    const group = byName.get(groupKey);
    if (group) group.push(item);
    else byName.set(groupKey, [item]);
  }

  const statuses = new Map(); // pathKey(real) -> 'active' | 'shadowed' | 'disabled'
  const conflicts = [];

  for (const [name, group] of byName.entries()) {
    if (group.length === 1) {
      const only = group[0];
      statuses.set(pathKey(only.real, platform), only.enabled === false ? 'disabled' : 'active');
      continue;
    }
    // 同一家自带的技能之间同名（官方按名字挂载），不算重名、都标 active
    if (group.every((item) => item.scope === 'system')) {
      for (const item of group) {
        statuses.set(pathKey(item.real, platform), item.enabled === false ? 'disabled' : 'active');
      }
      continue;
    }
    group.sort((a, b) => (b.priority ?? 0) - (a.priority ?? 0) || String(a.file).localeCompare(String(b.file)));
    if (engine === 'codex') {
      for (const item of group) {
        statuses.set(pathKey(item.real, platform), item.enabled === false ? 'disabled' : 'active');
      }
      conflicts.push({
        name,
        engine,
        engineLabel: ENGINE_LABEL[engine],
        resolution: 'all-kept',
        effective: group.length === 2 ? '两份都在' : `${group.length} 份都在`,
        winnerKey: null,
        rule: CONFLICT_RULE.codex,
        items: group.map((item) => ({
          key: skillKey(item.real, platform),
          file: item.file,
          real: item.real,
          folder: item.folder || p.basename(p.dirname(item.file)),
          scope: item.scope,
          status: item.enabled === false ? 'disabled' : 'active',
          priority: item.priority ?? 0,
        })),
      });
    } else {
      const winnerIdx = Math.max(0, group.findIndex((item) => item.enabled !== false));
      const winner = group[winnerIdx];
      group.forEach((item, idx) => {
        const status = item.enabled === false ? 'disabled' : (idx === winnerIdx ? 'active' : 'shadowed');
        statuses.set(pathKey(item.real, platform), status);
      });
      conflicts.push({
        name,
        engine,
        engineLabel: ENGINE_LABEL[engine],
        resolution: 'winner',
        effective: `${SCOPE_LABEL[winner.scope] || winner.scope}（${winner.file}）生效`,
        winnerKey: skillKey(winner.real, platform),
        rule: CONFLICT_RULE[engine],
        items: group.map((item, idx) => ({
          key: skillKey(item.real, platform),
          file: item.file,
          real: item.real,
          folder: item.folder || p.basename(p.dirname(item.file)),
          scope: item.scope,
          status: item.enabled === false ? 'disabled' : (idx === winnerIdx ? 'active' : 'shadowed'),
          priority: item.priority ?? 0,
        })),
      });
    }
  }

  return { statuses, conflicts, deduped: [...byReal.values()] };
}

function pickScope(scopes) {
  const unique = [...new Set(scopes.filter(Boolean))];
  unique.sort((a, b) => {
    const ia = SCOPE_MERGE_ORDER.indexOf(a);
    const ib = SCOPE_MERGE_ORDER.indexOf(b);
    return (ia < 0 ? 99 : ia) - (ib < 0 ? 99 : ib);
  });
  return unique;
}

// 纯汇总：把各家扫到的原始条目、中控技能库、职位表与顶班信息合成最终返回结构
export function buildNativeSkillReport({
  platform = platformName(),
  home = null,
  project = null,
  updated = Date.now(),
  claude = { entries: [], dirs: [], note: null, error: null, lastRun: null },
  codex = { how: 'scanned', entries: [], dirs: [], note: null, error: null },
  gemini = { entries: [], dirs: [], note: null, error: null },
  zk = { skills: [], missing: [], dirs: [] },
  roles = [],
  mainEngine = 'claude',
  covers = {},
} = {}) {
  const p = pathLib(platform);
  const resolved = {
    claude: resolveEngine(claude.entries, 'claude', platform),
    codex: resolveEngine(codex.entries, 'codex', platform),
    // DeepSeek Harness 使用独立的 .dsh 配置和技能发现机制。这里不把 Codex 的
    // app-server 返回或 .codex/skills 目录标成 DeepSeek Harness 可用，避免 UI 误报混用。
    deepseek: resolveEngine([], 'deepseek', platform),
    gemini: resolveEngine(gemini.entries, 'gemini', platform),
  };

  const hasClaudeRun = !!(claude.lastRun && Array.isArray(claude.lastRun.skills));
  const claudeMatch = hasClaudeRun
    ? matchClaudeInit(resolved.claude.deduped, resolved.claude.statuses, claude.lastRun.skills, platform)
    : null;
  let claudeLastRun = null;
  if (claudeMatch) {
    claudeLastRun = {
      jobId: claude.lastRun.jobId || null,
      at: claude.lastRun.at || null,
      loadedCount: claude.lastRun.skills.length,
      pluginCount: Array.isArray(claude.lastRun.plugins) ? claude.lastRun.plugins.length : 0,
      plugins: Array.isArray(claude.lastRun.plugins) ? claude.lastRun.plugins : [],
      unmatched: claudeMatch.unmatched,
    };
  }

  const allRaw = [
    ...(claude.entries || []).map((e) => ({ ...e, engine: 'claude' })),
    ...(codex.entries || []).map((e) => ({ ...e, engine: 'codex' })),
    ...(gemini.entries || []).map((e) => ({ ...e, engine: 'gemini' })),
    ...(zk.skills || []).map((s) => ({
      engine: 'zk',
      zkId: s.id,
      name: s.name,
      displayName: null,
      description: oneLineDescription(s.description, 160),
      shortDescription: '',
      fullDescription: String(s.description || '').trim(),
      file: s.file,
      real: s.real || s.file,
      scope: 'zk',
      pluginId: null,
      contentHash: s.contentHash ?? null,
      problems: s.problems || [],
    })),
  ];

  const grouped = new Map();
  for (const e of allRaw) {
    const rk = pathKey(e.real, platform);
    const list = grouped.get(rk);
    if (list) list.push(e);
    else grouped.set(rk, [e]);
  }

  const skills = [];
  for (const [rk, items] of grouped.entries()) {
    const real = items[0].real;
    const canonical = items.find((x) => samePath(x.file, real, platform)) || items[0];
    const file = canonical.file;
    const linkSeen = new Set([pathKey(file, platform)]);
    const links = [];
    for (const x of items) {
      const fk = pathKey(x.file, platform);
      if (linkSeen.has(fk)) continue;
      linkSeen.add(fk);
      links.push(x.file);
    }

    const scopes = pickScope(items.map((x) => x.scope));
    const engines = {
      claude: resolved.claude.statuses.get(rk) ?? null,
      codex: resolved.codex.statuses.get(rk) ?? null,
      deepseek: resolved.deepseek.statuses.get(rk) ?? null,
      gemini: resolved.gemini.statuses.get(rk) ?? null,
    };

    const nonPlugin = items.find((x) => x.scope !== 'plugin' && x.name);
    const name = nonPlugin?.name || items.find((x) => x.name)?.name || p.basename(p.dirname(file));
    const displayName = items.find((x) => x.displayName)?.displayName || null;
    const shortDesc = items.find((x) => x.shortDescription)?.shortDescription || '';
    let fullDescription = '';
    for (const x of items) {
      const cand = String(x.fullDescription || '').trim();
      if (cand.length > fullDescription.length) fullDescription = cand;
    }
    const description = oneLineDescription(shortDesc || fullDescription || items.find((x) => x.description)?.description || '', 160);
    const pluginId = items.find((x) => x.pluginId)?.pluginId || null;
    const zkId = items.find((x) => x.zkId)?.zkId || null;
    const hash = items.find((x) => x.contentHash)?.contentHash || null;
    const problems = [...new Set(items.flatMap((x) => x.problems || []))];
    const loadedAs = claudeMatch && engines.claude !== null
      ? (claudeMatch.matchedByReal.get(rk) ?? null)
      : null;
    const loadedLastRun = claudeMatch && engines.claude !== null ? loadedAs !== null : null;

    skills.push({
      key: skillKey(real, platform),
      name,
      folder: p.basename(p.dirname(file)),
      displayName,
      description,
      fullDescription,
      file,
      dir: p.dirname(file),
      real,
      links,
      nameOnly: false,
      scope: scopes[0] || 'user',
      scopes,
      engines,
      pluginId,
      zkId,
      loadedLastRun,
      loadedAs,
      problems,
      contentHash: hash,
    });
  }

  // Claude Code 自带的技能（只在 init 记录里出现、磁盘上没有文件）：补成 nameOnly 条目计入技能列表和职位汇总
  if (claudeMatch) {
    for (const name of claudeMatch.unmatched) {
      skills.push({
        key: builtinSkillKey(name, 'claude'),
        name,
        folder: null,
        displayName: null,
        description: '',
        fullDescription: '',
        file: null,
        dir: null,
        real: null,
        links: [],
        nameOnly: true,
        scope: 'system',
        scopes: ['system'],
        engines: { claude: 'active', codex: null, deepseek: null, gemini: null },
        pluginId: null,
        zkId: null,
        loadedLastRun: true,
        loadedAs: name,
        problems: [],
        contentHash: null,
      });
    }
  }

  skills.sort((a, b) => a.name.localeCompare(b.name, 'zh-CN') || String(a.file || '').localeCompare(String(b.file || '')));

  const conflicts = [
    ...resolved.claude.conflicts,
    ...resolved.codex.conflicts,
    ...resolved.gemini.conflicts,
  ].sort((a, b) => ENGINE_ORDER.indexOf(a.engine) - ENGINE_ORDER.indexOf(b.engine) || a.name.localeCompare(b.name, 'zh-CN'));

  // 不同家之间同名不同内容（只提示，不算冲突）
  const crossByName = new Map();
  for (const s of skills) {
    if (!ENGINE_ORDER.some((e) => s.engines[e] !== null)) continue;
    const list = crossByName.get(s.name);
    if (list) list.push(s);
    else crossByName.set(s.name, [s]);
  }
  const sameName = [];
  for (const [name, group] of crossByName.entries()) {
    if (group.length < 2) continue;
    let diffAcrossEngines = false;
    for (let i = 0; i < group.length && !diffAcrossEngines; i++) {
      const a = group[i];
      if (!a.contentHash) continue;
      const aEngines = ENGINE_ORDER.filter((e) => a.engines[e] !== null);
      for (let j = i + 1; j < group.length; j++) {
        const b = group[j];
        if (!b.contentHash || a.contentHash === b.contentHash) continue;
        const bEngines = ENGINE_ORDER.filter((e) => b.engines[e] !== null);
        if (aEngines.some((ea) => bEngines.some((eb) => ea !== eb))) {
          diffAcrossEngines = true;
          break;
        }
      }
    }
    if (!diffAcrossEngines) continue;
    const enginesInGroup = ENGINE_ORDER.filter((e) => group.some((s) => s.engines[e] !== null));
    sameName.push({
      name,
      engines: enginesInGroup,
      items: group.map((s) => ({
        key: s.key,
        file: s.file,
        real: s.real,
        folder: s.folder,
        scope: s.scope,
        engines: s.engines,
        contentHash: s.contentHash,
      })),
    });
  }
  sameName.sort((a, b) => a.name.localeCompare(b.name, 'zh-CN'));

  // 各职位实际能用的全部技能：只按职位表上写的 engine 算（项目经理兼任按 mainEngine），另标注顶班状态
  const keyByZkId = new Map();
  for (const s of skills) if (s.zkId) keyByZkId.set(s.zkId, s.key);
  const rolesOut = {};
  for (const role of roles || []) {
    if (!role?.id) continue;
    const engine = role.mode === 'self'
      ? (C.ENGINES[mainEngine] ? mainEngine : 'claude')
      : (C.ENGINES[role.engine] ? role.engine : 'claude');
    const cov = covers && covers[role.id];
    const covering = cov && cov.engine && !cov.off
      ? { engine: cov.engine, from: cov.from || engine, until: cov.until || null, reason: cov.reason || '' }
      : null;
    const assigned = C.roleSkills(role, zk.skills || []).map((s) => s.id);
    const activeKeys = skills.filter((s) => s.engines[engine] === 'active').map((s) => s.key);
    const assignedKeys = assigned.map((id) => keyByZkId.get(id)).filter(Boolean);
    rolesOut[role.id] = {
      engine,
      covering,
      skills: [...new Set([...activeKeys, ...assignedKeys])],
      assigned,
    };
  }

  const projectDirs = project
    ? mergeProjectDirs([claude.dirs, codex.dirs, gemini.dirs], platform)
    : [];
  const cleanDir = ({ path: dPath, kind, exists, count, optional, engines }) => ({
    path: dPath,
    kind,
    exists: !!exists,
    count: count || 0,
    ...(optional ? { optional: true } : {}),
    ...(engines ? { engines } : {}),
  });
  const zkNote = zk.missing?.length ? `有 ${zk.missing.length} 个文件夹没找到 SKILL.md` : null;

  const noRunNote = !claudeLastRun
    ? (project ? CLAUDE_NO_LOG_NOTE : CLAUDE_NO_PROJECT_NOTE)
    : null;
  const claudeNote = [claude.note, noRunNote].filter(Boolean).join('；') || null;
  const sources = [
    {
      id: 'claude',
      how: 'scanned',
      note: claudeNote,
      error: claude.error || null,
      dirs: (claude.dirs || []).map(cleanDir),
      lastRun: claudeLastRun,
    },
    {
      id: 'codex',
      how: codex.how === 'asked' ? 'asked' : 'scanned',
      note: codex.note || null,
      error: codex.error || null,
      dirs: (codex.dirs || []).map(cleanDir),
    },
    {
      id: 'gemini',
      how: 'scanned',
      note: gemini.note || null,
      error: gemini.error || null,
      dirs: (gemini.dirs || []).map(cleanDir),
    },
    {
      id: 'project',
      how: 'scanned',
      note: project ? null : '未指定项目',
      error: null,
      dirs: projectDirs.map(cleanDir),
    },
    {
      id: 'zk',
      how: 'scanned',
      note: zkNote,
      error: null,
      dirs: (zk.dirs || []).map(cleanDir),
    },
  ];

  return {
    updated,
    home,
    project,
    sources,
    skills,
    conflicts,
    sameName,
    roles: rolesOut,
  };
}

// ---------- 读盘与问 Codex ----------

function safeRealPath(file, platform) {
  try { return realPath(file, platform); } catch { return null; }
}

function isReadableDir(dir) {
  try { return fs.statSync(dir).isDirectory(); } catch { return false; }
}

function readSkillMeta(skillMd, {
  fallbackName = '',
  fallbackDescription = '',
  preferMetaDescription = false,
  shortDescription = '',
  displayName = '',
  namePrefix = '',
  platform = platformName(),
} = {}) {
  const p = pathLib(platform);
  const folder = p.basename(p.dirname(skillMd));
  const withPrefix = (base) => {
    if (!namePrefix) return base;
    const prefix = `${namePrefix}:`;
    return base.startsWith(prefix) ? base : `${prefix}${base}`;
  };
  const realDir = safeRealPath(p.dirname(skillMd), platform);
  const realFile = safeRealPath(skillMd, platform) || (realDir ? p.join(realDir, 'SKILL.md') : skillMd);

  let stat;
  try {
    stat = fs.statSync(skillMd);
  } catch {
    return {
      name: withPrefix(fallbackName || folder),
      folder,
      displayName: displayName || null,
      description: oneLineDescription(shortDescription || fallbackDescription, 160),
      shortDescription: shortDescription || '',
      fullDescription: String(fallbackDescription || shortDescription || '').trim(),
      file: skillMd,
      real: realFile,
      contentHash: null,
      problems: ['unreadable'],
    };
  }
  if (!stat.isFile()) {
    return {
      name: withPrefix(fallbackName || folder),
      folder,
      displayName: displayName || null,
      description: oneLineDescription(shortDescription || fallbackDescription, 160),
      shortDescription: shortDescription || '',
      fullDescription: String(fallbackDescription || shortDescription || '').trim(),
      file: skillMd,
      real: realFile,
      contentHash: null,
      problems: ['unreadable'],
    };
  }
  if (stat.size > MAX_SKILL_MD_BYTES) {
    return {
      name: withPrefix(fallbackName || folder),
      folder,
      displayName: displayName || null,
      description: oneLineDescription(shortDescription || fallbackDescription, 160),
      shortDescription: shortDescription || '',
      fullDescription: String(fallbackDescription || shortDescription || '').trim(),
      file: skillMd,
      real: realFile,
      contentHash: null,
      problems: ['too-large'],
    };
  }

  let raw;
  try {
    raw = fs.readFileSync(skillMd, 'utf8');
  } catch {
    return {
      name: withPrefix(fallbackName || folder),
      folder,
      displayName: displayName || null,
      description: oneLineDescription(shortDescription || fallbackDescription, 160),
      shortDescription: shortDescription || '',
      fullDescription: String(fallbackDescription || shortDescription || '').trim(),
      file: skillMd,
      real: realFile,
      contentHash: null,
      problems: ['unreadable'],
    };
  }

  const hasFront = hasFrontmatter(raw);
  const meta = C.parseSkillFront(raw.slice(0, 65536));
  const problems = [];
  if (!hasFront) problems.push('no-frontmatter');
  const fullDesc = preferMetaDescription
    ? String(meta.description || fallbackDescription || '').trim()
    : (fallbackDescription && fallbackDescription.length > (meta.description || '').length)
      ? String(fallbackDescription).trim()
      : String(meta.description || fallbackDescription || '').trim();
  if (!meta.description && !fallbackDescription && !shortDescription) problems.push('no-description');

  return {
    name: withPrefix(meta.name || fallbackName || folder),
    folder,
    displayName: displayName || null,
    description: oneLineDescription(shortDescription || fullDesc, 160),
    shortDescription: shortDescription || '',
    fullDescription: fullDesc || String(shortDescription || '').trim(),
    file: skillMd,
    real: realFile,
    contentHash: contentHash(raw),
    problems,
  };
}

function lstatExists(file) {
  try {
    fs.lstatSync(file);
    return true;
  } catch {
    return false;
  }
}

function readPluginName(entryDir, folderName, platform) {
  const p = pathLib(platform);
  const pluginJson = p.join(entryDir, '.claude-plugin', 'plugin.json');
  if (!lstatExists(pluginJson)) return null;
  const data = C.readJSON(pluginJson, null);
  const raw = data && typeof data.name === 'string' ? data.name.trim() : '';
  return raw || folderName;
}

function scanSingleDir(spec, platform) {
  const p = pathLib(platform);
  const exists = isReadableDir(spec.path);
  if (!exists) return { dir: { ...spec, exists: false, count: 0 }, entries: [] };
  const skip = new Set(spec.skipNames || []);
  const entries = [];

  const scanChildDir = (parentDir, { manifestMap = null, allowPluginLayout = false, namePrefix = spec.namePrefix || '', scope = spec.kind, priority = spec.priority ?? 0, pluginId = spec.pluginId || null } = {}) => {
    let ents;
    try {
      ents = fs.readdirSync(parentDir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of ents) {
      if (e.name.startsWith('.') || skip.has(e.name)) continue;
      // 符号链接和 Windows 目录联接在 withFileTypes 里 isDirectory() 为 false，必须跟随 statSync 判断
      if (!e.isDirectory() && !e.isSymbolicLink()) continue;
      const entryDir = p.join(parentDir, e.name);
      if (!isReadableDir(entryDir)) continue; // 坏链接跳过不报错
      const skillMd = p.join(entryDir, 'SKILL.md');
      if (lstatExists(skillMd)) {
        const manifest = manifestMap?.get(e.name);
        const info = readSkillMeta(skillMd, {
          fallbackName: manifest?.name || '',
          fallbackDescription: manifest?.description || '',
          preferMetaDescription: !!manifest,
          namePrefix,
          platform,
        });
        entries.push({
          ...info,
          scope,
          priority,
          enabled: true,
          pluginId,
        });
      }
      // 个人和项目目录里，自带 .claude-plugin/plugin.json 且有 skills/<子>/SKILL.md 的插件布局，把子技能也扫出来（如 ffmpeg-skill:ffmpeg-skill）
      if (allowPluginLayout) {
        const nestedPluginName = readPluginName(entryDir, e.name, platform);
        const nestedSkillsDir = nestedPluginName ? p.join(entryDir, 'skills') : null;
        if (nestedSkillsDir && isReadableDir(nestedSkillsDir)) {
          scanChildDir(nestedSkillsDir, {
            allowPluginLayout: false,
            namePrefix: nestedPluginName,
            scope: 'plugin',
            priority: 3500,
            pluginId: nestedPluginName,
          });
        }
      }
    }
  };

  if (spec.nestedBuckets) {
    let buckets;
    try {
      buckets = fs.readdirSync(spec.path, { withFileTypes: true });
    } catch {
      buckets = [];
    }
    for (const b of buckets) {
      if (b.name.startsWith('.')) continue;
      if (!b.isDirectory() && !b.isSymbolicLink()) continue;
      const bucketDir = p.join(spec.path, b.name);
      if (!isReadableDir(bucketDir)) continue;
      const manifestMap = parseSyncedManifest(C.readJSON(p.join(bucketDir, 'manifest.json'), null));
      scanChildDir(bucketDir, { manifestMap, allowPluginLayout: false });
    }
  } else {
    scanChildDir(spec.path, { allowPluginLayout: !!spec.allowPluginLayout });
  }

  return { dir: { ...spec, exists: true, count: entries.length }, entries };
}

function scanClaudePlugins(claudeConfigDir, platform) {
  const p = pathLib(platform);
  const pluginsDir = p.join(claudeConfigDir, 'plugins');
  const cacheRoot = p.join(pluginsDir, 'cache');
  const installed = C.readJSON(p.join(pluginsDir, 'installed_plugins.json'), null);
  const settings = C.readJSON(p.join(claudeConfigDir, 'settings.json'), null);
  const specs = parseInstalledPlugins(installed, settings, claudeConfigDir, platform);
  if (!specs.length) {
    return {
      dirs: [{ path: cacheRoot, kind: 'plugin', exists: isReadableDir(cacheRoot), count: 0 }],
      entries: [],
    };
  }
  const dirs = [];
  const entries = [];
  for (const sp of specs) {
    const res = scanSingleDir({
      path: sp.skillsDir,
      kind: 'plugin',
      priority: 3500,
      namePrefix: sp.pluginName,
      pluginId: sp.pluginKey,
    }, platform);
    dirs.push(res.dir);
    entries.push(...res.entries);
  }
  return { dirs, entries };
}

const claudeInitCache = new Map(); // jobLog 路径 -> 已读到的 init 结果（只缓存读到过的阳性结果）

function latestClaudeJobId(projectName, jobs = null) {
  if (!projectName) return null;
  try {
    const list = Array.isArray(jobs) ? jobs : C.readJobs();
    return list.find((j) => j && j.kind === 'claude' && j.project === projectName)?.id || null;
  } catch {
    return null;
  }
}

function readLatestClaudeInit(projectName, jobs = null) {
  if (!projectName) return null;
  let list;
  try {
    list = Array.isArray(jobs) ? jobs : C.readJobs();
  } catch {
    return null;
  }
  for (const j of list) {
    if (!j || j.kind !== 'claude' || j.project !== projectName) continue;
    const logFile = C.jobLog(j.id);
    const cached = claudeInitCache.get(logFile);
    if (cached) return { jobId: j.id, at: j.started || null, ...cached };
    let fd;
    try {
      fd = fs.openSync(logFile, 'r');
      const buf = Buffer.alloc(512 * 1024);
      const n = fs.readSync(fd, buf, 0, buf.length, 0);
      const parsed = parseClaudeInitLog(buf.subarray(0, n).toString('utf8'));
      if (parsed) {
        claudeInitCache.set(logFile, parsed);
        return { jobId: j.id, at: j.started || null, ...parsed };
      }
    } catch {
      continue;
    } finally {
      if (fd !== undefined) {
        try { fs.closeSync(fd); } catch {}
      }
    }
  }
  return null;
}

function scanZkSkills(platform) {
  const lib = C.skillLibrary();
  const skills = lib.skills.map((s) => {
    const info = readSkillMeta(s.file, {
      fallbackName: s.name,
      fallbackDescription: s.description,
      platform,
    });
    return {
      id: s.id,
      name: s.name || info.name,
      description: s.description || info.fullDescription,
      file: s.file,
      real: info.real,
      contentHash: info.contentHash,
      problems: info.problems,
    };
  });
  return {
    skills,
    missing: lib.missing || [],
    dirs: [{ path: C.SKILLS, kind: 'zk', exists: isReadableDir(C.SKILLS), count: skills.length }],
  };
}

function countCodexSkillDir(file, codexDirs, platform) {
  const p = pathLib(platform);
  const grandparent = p.dirname(p.dirname(file));
  const exact = codexDirs.find((d) => samePath(d.path, grandparent, platform));
  if (exact) return exact;
  let best = null;
  for (const d of codexDirs) {
    if (insidePath(file, d.path, platform) && (!best || d.path.length > best.path.length)) best = d;
  }
  return best;
}

export async function askCodexSkills({
  projectDir = null,
  home = resolveUserHome(),
  cfg = C.loadConfig(),
  timeout = 15000,
  env,
} = {}) {
  const targetCwd = projectDir || home;
  const cmd = cfg?.codex?.command || 'codex';
  const cwd = isReadableDir(C.STATE) ? C.STATE : targetCwd;
  const opts = { cfg, cmd, cwd, timeout, maxStdout: 16 * 1024 * 1024, env: modelEnv(env || process.env) };
  const res = await callCodexAppServer('skills/list', { cwds: [targetCwd] }, opts);
  if (res.ok) {
    const parsed = parseCodexSkillsResult(res.result);
    if (parsed) return { ok: true, skills: parsed.skills, errors: parsed.errors };
    return { ok: false, unsupported: false, error: '读不懂 Codex 返回的技能列表' };
  }
  if (res.unsupported) return { ok: false, unsupported: true, error: '这个版本的 Codex 还不能列出技能，升级后再试' };
  if (res.err?.code === 'ENOENT') return { ok: false, missing: true, error: '没装 Codex 命令行（codex）' };
  if (res.err?.killed || res.err?.code === 'ETIMEDOUT') return { ok: false, error: '询问 Codex 技能超时' };
  if (res.err?.code === 'EMSGSIZE') return { ok: false, error: 'Codex 技能列表输出太大' };
  const first = String(res.rpcError?.message || res.stderr || res.err?.message || '未知错误')
    .split(/\r?\n/).map((l) => l.trim()).find(Boolean) || '未知错误';
  return { ok: false, error: first.length > 100 ? first.slice(0, 100) + '…' : first };
}

// 收集目录里所有符号链接/目录联接指向的 SKILL.md 真实路径，用来准确统计 Codex 各目录「从这里进来的」项数
function collectDirLinkTargets(dir, skipNames, platform) {
  const p = pathLib(platform);
  const skip = new Set(skipNames || []);
  const targets = new Set();
  let ents;
  try {
    ents = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return targets;
  }
  for (const e of ents) {
    if (e.name.startsWith('.') || skip.has(e.name) || !e.isSymbolicLink()) continue;
    const entryDir = p.join(dir, e.name);
    if (!isReadableDir(entryDir)) continue;
    const skillMd = p.join(entryDir, 'SKILL.md');
    if (!lstatExists(skillMd)) continue;
    const real = safeRealPath(skillMd, platform);
    if (real) targets.add(pathKey(real, platform));
  }
  return targets;
}

function buildCodexFromAsked(codexResult, plan, platform) {
  const dirs = plan.codex.map((d) => {
    const exists = isReadableDir(d.path);
    return {
      ...d,
      exists,
      count: 0,
      _counted: new Set(),
      _linkTargets: exists ? collectDirLinkTargets(d.path, d.skipNames, platform) : new Set(),
    };
  });
  const entries = [];
  for (const s of codexResult.skills || []) {
    const scope = classifyCodexScope(s, {
      home: plan.home,
      codexHome: plan.codexHome,
      layers: plan.layers,
      platform,
    });
    if (!plan.layers.length && scope === 'project') continue;
    const info = readSkillMeta(s.path, {
      fallbackName: s.name,
      fallbackDescription: s.description,
      shortDescription: s.shortDescription,
      displayName: s.displayName,
      platform,
    });
    entries.push({
      ...info,
      scope,
      priority: 0,
      enabled: s.enabled !== false,
      pluginId: s.pluginId || null,
    });
    const rk = pathKey(info.real, platform);
    const matchedDir = countCodexSkillDir(s.path, dirs, platform);
    if (matchedDir) matchedDir._counted.add(rk);
    for (const d of dirs) {
      if (d._linkTargets.has(rk)) d._counted.add(rk);
    }
  }
  const cleanDirs = dirs.map(({ _counted, _linkTargets, ...d }) => ({ ...d, count: _counted.size }));
  const note = codexResult.errors?.length
    ? `Codex 报了 ${codexResult.errors.length} 个技能读取错误：${codexResult.errors[0].slice(0, 80)}`
    : null;
  return { how: 'asked', entries, dirs: cleanDirs, note, error: null };
}

function buildCodexFromScan(plan, platform, error = null, note = CODEX_FALLBACK_NOTE) {
  const dirs = [];
  const entries = [];
  for (const sp of plan.codex) {
    const res = scanSingleDir(sp, platform);
    dirs.push(res.dir);
    entries.push(...res.entries);
  }
  return {
    how: 'scanned',
    entries,
    dirs,
    note,
    error: error || null,
  };
}

function resolveProjectInfo(project) {
  if (!project) return { name: null, dir: null, repoRootDir: null };
  const name = typeof project === 'string' ? project : (project.name || null);
  const rawDir = typeof project === 'string' ? C.projectDir(project) : project.dir;
  const dir = rawDir ? (safeRealPath(rawDir) || rawDir) : null;
  const repoRootDir = dir && isReadableDir(dir) ? C.repoRoot(dir) : null;
  return { name, dir, repoRootDir };
}

function scanAllSync({
  project = null,
  home,
  env = process.env,
  platform = platformName(),
  codexResult = null,
  roles,
  mainEngine,
  covers,
  jobs = null,
} = {}) {
  const proj = resolveProjectInfo(project);
  const plan = buildSkillDirs({
    home,
    env,
    platform,
    projectDir: proj.dir,
    repoRootDir: proj.repoRootDir,
  });

  // Claude Code
  const claudeDirs = [];
  const claudeEntries = [];
  for (const sp of plan.claude) {
    const res = scanSingleDir(sp, platform);
    claudeDirs.push(res.dir);
    claudeEntries.push(...res.entries);
  }
  const plugins = scanClaudePlugins(plan.claudeConfigDir, platform);
  claudeDirs.push(...plugins.dirs);
  claudeEntries.push(...plugins.entries);
  const lastRun = readLatestClaudeInit(proj.name, jobs);

  // Codex（停用时直接扫目录；给了问来的结果就用它，否则退回扫目录）
  const codexData = codexResult?.off
    ? buildCodexFromScan(plan, platform, null, CODEX_OFF_NOTE)
    : codexResult?.ok
      ? buildCodexFromAsked(codexResult, plan, platform)
      : buildCodexFromScan(plan, platform, codexResult?.error || null);

  // Antigravity
  const geminiDirs = [];
  const geminiEntries = [];
  for (const sp of plan.gemini) {
    const res = scanSingleDir(sp, platform);
    geminiDirs.push(res.dir);
    geminiEntries.push(...res.entries);
  }

  // 中控技能库
  const zkData = scanZkSkills(platform);

  const roleList = roles || C.loadRoles();
  const mainEng = mainEngine || C.mainEngine(roleList);
  const coverMap = covers || activeCovers();

  return buildNativeSkillReport({
    platform,
    home: plan.home,
    project: proj.name,
    updated: Date.now(),
    claude: { entries: claudeEntries, dirs: claudeDirs, note: null, error: null, lastRun },
    codex: codexData,
    gemini: { entries: geminiEntries, dirs: geminiDirs, note: null, error: null },
    zk: zkData,
    roles: roleList,
    mainEngine: mainEng,
    covers: coverMap,
  });
}

// 命令行和测试用：直接等待一次 askCodexSkills 再汇总（不留后台定时器）
export async function scanNativeSkills({
  project = null,
  home,
  env = process.env,
  platform = platformName(),
  cfg = C.loadConfig(),
  askCodex = true,
  codexResult = null,
  codexTimeout = 15000,
  roles,
  mainEngine,
  covers,
  jobs = null,
} = {}) {
  const proj = resolveProjectInfo(project);
  const resolvedHome = resolveUserHome({ env, platform, home });
  let cx = codexResult;
  if (C.engineIsOff('codex')) {
    cx = { ok: false, off: true };
  } else if (askCodex && !cx) {
    cx = await askCodexSkills({
      projectDir: proj.dir,
      home: resolvedHome,
      cfg,
      timeout: codexTimeout,
      env,
    });
  }
  const report = scanAllSync({
    project: proj.name ? { name: proj.name, dir: proj.dir } : null,
    home: resolvedHome,
    env,
    platform,
    codexResult: cx,
    roles,
    mainEngine,
    covers,
    jobs,
  });
  return report;
}

// ---------- 缓存与后台刷新（给 HTTP 接口用，绝不阻塞主线程和 /api/state） ----------

const CODEX_CACHE_TTL_MS = 5 * 60000;
const CODEX_ERROR_TTL_MS = 60000;
const CODEX_UNAVAILABLE_TTL_MS = 60 * 60000;
const codexCache = new Map();
const codexInflight = new Map();
const scanCache = new Map();
const knownKeys = new Map();
const nameOnlyKeys = new Set();

function rebuildKnownKeys() {
  knownKeys.clear();
  nameOnlyKeys.clear();
  for (const entry of scanCache.values()) {
    for (const s of entry.data?.skills || []) {
      if (!s?.key) continue;
      if (s.nameOnly || !s.dir) nameOnlyKeys.add(s.key);
      else knownKeys.set(s.key, s.dir);
    }
  }
}

function statSig(file) {
  try {
    const st = fs.statSync(file);
    return `${st.mtimeMs}:${st.size}`;
  } catch {
    return '-';
  }
}

function dirMtimeSig(spec, platform) {
  const p = pathLib(platform);
  let st;
  try {
    st = fs.statSync(spec.path);
    if (!st.isDirectory()) return `${spec.path}:!dir`;
  } catch {
    return `${spec.path}:-`;
  }
  const skip = new Set(spec.skipNames || []);
  const parts = [`${spec.path}:${st.mtimeMs}`];
  const pushChild = (parentDir, allowPluginLayout = false) => {
    let ents;
    try { ents = fs.readdirSync(parentDir, { withFileTypes: true }); } catch { return; }
    for (const e of ents.sort((a, b) => a.name.localeCompare(b.name))) {
      if (e.name.startsWith('.') || skip.has(e.name)) continue;
      if (!e.isDirectory() && !e.isSymbolicLink()) continue;
      const childDir = p.join(parentDir, e.name);
      parts.push(`${e.name}=${statSig(childDir)}/${statSig(p.join(childDir, 'SKILL.md'))}`);
      if (allowPluginLayout) {
        const pluginJson = p.join(childDir, '.claude-plugin', 'plugin.json');
        if (lstatExists(pluginJson)) {
          parts.push(`plugin=${statSig(pluginJson)}`);
          pushChild(p.join(childDir, 'skills'), false);
        }
      }
    }
  };
  if (spec.nestedBuckets) {
    let buckets;
    try { buckets = fs.readdirSync(spec.path, { withFileTypes: true }); } catch { buckets = []; }
    for (const b of buckets.sort((a, b) => a.name.localeCompare(b.name))) {
      if (b.name.startsWith('.') || (!b.isDirectory() && !b.isSymbolicLink())) continue;
      const bDir = p.join(spec.path, b.name);
      parts.push(`[${b.name}:${statSig(bDir)}:${statSig(p.join(bDir, 'manifest.json'))}]`);
      pushChild(bDir, false);
    }
  } else {
    pushChild(spec.path, !!spec.allowPluginLayout);
  }
  return parts.join('|');
}

function computeSignature(plan, proj, platform) {
  const p = pathLib(platform);
  const codexSig = plan.codex.map((d) => dirMtimeSig(d, platform)).join(';;');
  let latestClaudeJob = '-';
  if (proj.name) {
    const hit = readLatestClaudeInit(proj.name);
    latestClaudeJob = hit ? `init:${hit.jobId}` : `none:${latestClaudeJobId(proj.name) || '-'}`;
  }
  const restSig = [
    ...plan.claude.map((d) => dirMtimeSig(d, platform)),
    statSig(p.join(plan.claudeConfigDir, 'plugins', 'installed_plugins.json')),
    statSig(p.join(plan.claudeConfigDir, 'settings.json')),
    ...plan.gemini.map((d) => dirMtimeSig(d, platform)),
    dirMtimeSig({ path: C.SKILLS }, platform),
    statSig(C.ROLES_FILE),
    statSig(p.join(C.STATE, 'cover.json')),
    C.engineIsOff('codex') ? 'codex:off' : 'codex:on',
    latestClaudeJob,
  ].join(';;');
  return { codexSig, fullSig: `${codexSig}||${restSig}` };
}

function makeCacheKey({ platform, plan, proj, codexCmd }) {
  return JSON.stringify([platform, plan.home, plan.claudeConfigDir, plan.codexHome, C.SKILLS, proj.name || '', proj.dir || '', codexCmd]);
}

function triggerCodexRefresh(cacheKey, { proj, home, env, platform, cfg, codexSig }) {
  const existing = codexInflight.get(cacheKey);
  if (existing) return existing;
  const promise = askCodexSkills({
    projectDir: proj.dir,
    home,
    cfg,
    env,
  }).then((res) => {
    codexCache.set(cacheKey, { at: Date.now(), sig: codexSig, result: res });
    try {
      const freshPlan = buildSkillDirs({
        home,
        env,
        platform,
        projectDir: proj.dir,
        repoRootDir: proj.repoRootDir,
      });
      const sig = computeSignature(freshPlan, proj, platform);
      const data = scanAllSync({
        project: proj.name ? { name: proj.name, dir: proj.dir } : null,
        home,
        env,
        platform,
        codexResult: res,
      });
      scanCache.set(cacheKey, { sig: sig.fullSig, data });
      rebuildKnownKeys();
    } catch {}
    return res;
  }).finally(() => {
    codexInflight.delete(cacheKey);
  });
  codexInflight.set(cacheKey, promise);
  return promise;
}

// 给 GET /api/skills/native 用：命中缓存直接回；Codex 放到后台刷新，先回现有结果并标 refreshing: true
export function nativeSkills({
  project = null,
  refresh = false,
  home,
  env = process.env,
  platform = platformName(),
  cfg = C.loadConfig(),
  skipCodex = false,
} = {}) {
  const proj = resolveProjectInfo(project);
  const resolvedHome = resolveUserHome({ env, platform, home });
  const plan = buildSkillDirs({
    home: resolvedHome,
    env,
    platform,
    projectDir: proj.dir,
    repoRootDir: proj.repoRootDir,
  });
  const codexOff = C.engineIsOff('codex');
  const codexCmd = cfg?.codex?.command || 'codex';
  const cacheKey = makeCacheKey({ platform, plan, proj, codexCmd });
  const { codexSig, fullSig } = computeSignature(plan, proj, platform);
  const prevScan = scanCache.get(cacheKey);
  const prevCodex = codexCache.get(cacheKey);
  const now = Date.now();
  const codexTtl = prevCodex?.result?.ok
    ? CODEX_CACHE_TTL_MS
    : (prevCodex?.result?.missing || prevCodex?.result?.unsupported ? CODEX_UNAVAILABLE_TTL_MS : CODEX_ERROR_TTL_MS);
  const needCodex = !skipCodex && !codexOff && (
    refresh
    || !prevCodex
    || prevCodex.sig !== codexSig
    || now - prevCodex.at > codexTtl
  );

  if (refresh && prevScan && !codexOff) {
    if (!skipCodex) triggerCodexRefresh(cacheKey, { proj, home: resolvedHome, env, platform, cfg, codexSig });
    return { ...prevScan.data, refreshing: codexInflight.has(cacheKey) };
  }

  let data;
  if (!refresh && prevScan && prevScan.sig === fullSig) {
    data = prevScan.data;
  } else {
    data = scanAllSync({
      project: proj.name ? { name: proj.name, dir: proj.dir } : null,
      home: resolvedHome,
      env,
      platform,
      codexResult: codexOff ? { ok: false, off: true } : (prevCodex?.result || null),
    });
    scanCache.set(cacheKey, { sig: fullSig, data });
    rebuildKnownKeys();
  }

  if (needCodex) {
    triggerCodexRefresh(cacheKey, { proj, home: resolvedHome, env, platform, cfg, codexSig });
  }
  return { ...data, refreshing: !codexOff && codexInflight.has(cacheKey) };
}

// 只认当前缓存的扫描结果里存在且有本地文件夹的键，绝不接受任意路径或 nameOnly 项
export function nativeSkillDir(key) {
  if (typeof key !== 'string' || !key.trim()) return null;
  const k = key.trim();
  if (nameOnlyKeys.has(k)) return null;
  return knownKeys.get(k) || null;
}

export function isNameOnlySkill(key) {
  return typeof key === 'string' && nameOnlyKeys.has(key.trim());
}

export function waitNativeSkillsRefresh() {
  return Promise.all([...codexInflight.values()]);
}

export function clearNativeSkillsCache() {
  codexCache.clear();
  codexInflight.clear();
  scanCache.clear();
  knownKeys.clear();
  nameOnlyKeys.clear();
  claudeInitCache.clear();
}
