// 中控公共模块：路径、配置、工单、待处理、项目、事件
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { bundledNode, classifyWinTrashPath, filenameProblem, gitArgs, hookNodeCommand, hookNodePrefix, insidePath, isTooBroadDir, lockPending, parseTrashResult, platformName, powershellArgs, powershellCommand, realPath, renameRetry, samePath, spawn, spawnSync, statePath, stripPathQuotes, userHome } from './platform.mjs';
import { fileURLToPath } from 'node:url';
import { jobNotice, notice } from './voices.mjs';
import { jobTitle } from './feed.mjs';
import * as Auto from './auto-project.mjs';
import { formationNames, getFormation, listFormations } from './formation-file.mjs';
import { comparing, getMatch, getRun, heldByRun, needsClaude } from './runs.mjs';

export const ZK_HOME = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const ROOT = Auto.deriveRoot(ZK_HOME); // 项目总文件夹（General）；中控放在「本体/」下时再上一级
export const BIN = path.join(ZK_HOME, 'bin');
export const STATE = path.join(ZK_HOME, 'state');
export const JOBS = path.join(STATE, 'jobs');
export const INBOX = path.join(STATE, 'inbox');
export const EVENTS = path.join(STATE, 'events.jsonl');
export const RULES = path.join(ZK_HOME, 'rules');
export const TEMPLATES = path.join(ZK_HOME, 'templates');
export const PROJECT_META = '.zhongkong.json';
export const WORKTREE_DIR = '.zk-worktrees';

export function ensureDirs() {
  for (const d of [STATE, JOBS, INBOX]) fs.mkdirSync(d, { recursive: true });
}

// ---------- 配置 ----------
const DEFAULT_CONFIG = {
  port: 7788,
  adopt: { requireCheck: true },
  guard: { enabled: true },
  sessions: { staleHours: 4 },
  claude: { command: 'claude', model: 'claude-opus-5-5', contextWindow: null },
  codex: {
    command: 'codex',
    windowsSandbox: 'unelevated',
    write: { model: 'gpt-6.3-astra', effort: 'xhigh' }, // 写代码
    review: { model: 'gpt-6.2-sol', effort: 'xhigh' }, // 审查
    ignoreUserConfig: false,
    extraArgs: [],
  },
  deepseek: {
    command: 'dsh',
    write: { model: 'deepseek-flash', effort: 'high' },
    review: { model: 'deepseek-flash', effort: 'high' },
    extraArgs: [],
  },
  gemini: {
    command: 'agy',
    model: 'gemini-4-neon-high',
    planModel: 'gemini-4-neon-xhigh',
    outputFormat: 'stream-json',
    resumeFlag: '--conversation',
    extraArgs: ['--print-timeout', '30m'],
    // 写代码（--mode accept-edits）时的权限：能读副本以外的文件（读规则、任务图），命令一律拒绝（拒绝后它接着干，不会整单停下）
    writeSettings: { permissions: { allow: ['read_file(*)'], deny: ['command(*)'] } },
    // 只读（plan 模式）的单也要带：plan 模式下想跑一次命令（比如 git diff）就会整单停掉，拒绝掉命令它才会接着用读文件做完
    readSettings: { permissions: { allow: ['read_file(*)'], deny: ['command(*)', 'read_url(*)', 'execute_url(*)'] } },
  },
  // WorkBuddy Code CLI（官方 codebuddy / cbc）：模型名照 codebuddy --help 列出的 ID；extraArgs 里改工具、权限、会话、模型的会被去掉
  workbuddy: {
    command: 'codebuddy',
    model: 'deepseek-v4.1-flash',
    maxTurns: null,
    extraArgs: [],
    disableHooks: true,
  },
  research: {
    webFetchDomains: [
      'github.com', 'raw.githubusercontent.com', 'docs.github.com', 'docs.anthropic.com',
      'docs.claude.com', 'developers.openai.com', 'platform.openai.com', 'ai.google.dev',
      'developer.mozilla.org', 'nodejs.org', 'www.npmjs.com', 'pypi.org',
    ],
  },
  meeting: {
    timeoutSeconds: 90, followUpHours: 4, maxPublicPerRound: 6, maxTurnsPerSeat: 2,
    seats: {
      content: { engine: 'claude', model: 'claude-sonnet-5-5' },
      backend: { engine: 'codex', model: 'gpt-6.3-astra', effort: 'medium' },
      ideas: { engine: 'gemini', model: 'gemini-4-neon-medium' },
      gate: { engine: 'codex', model: 'gpt-6.2-sol', effort: 'medium' },
      pm: { engine: 'claude', model: 'claude-opus-5-5' },
    },
    // 会前简报：用这个模型把主控对话、共享上下文和任务图压成 300～500 字；conversationChars 是主控对话最多取多少字
    brief: { model: 'claude-haiku-5-5', timeoutSeconds: 60, conversationChars: 6000 },
  },
  netRetry: { max: 3, delaysMin: [1, 3, 10] },
  watchdog: { jobSilentMin: 30, mainSilentMin: 30, permissionRemindMin: 10, freezeIdleMin: 10, freezeQuietMin: 30, freezeRepeatMin: 120 },
  notify: { mac: true, jobs: true, claudeDone: false, quiet: { enabled: false, from: '22:00', to: '08:00' } },
  sidebar: { enabled: true },
  // 接力：某一家额度用完（或被限流）时，同一个职位换一家接着做；冷却到点前新派的活也直接换人。
  // warnAt：5 小时额度用到这个百分比算「快用完了」，派活单加交接提醒，职位按预设换人顶班或先问用户（0 是关掉）
  // order：只读的位子（审查、调研、方案……）找人接的顺序；writeOrder：写代码的位子找人接的顺序（谁接都在同一个隔离副本里接着改）：
  // 先找 Gemini 分担，再找 Codex（能跑测试），最后 Claude（省主控的额度）。DeepSeek Harness 按量付费，默认不在名单里：启用了也不会自己顶上去花钱，用户在设置里点了才加
  failover: { enabled: true, order: ['claude', 'codex', 'gemini'], writeOrder: ['gemini', 'codex', 'claude'], cooldownMin: 60, warnAt: 85 },
  // 额度暂停：任何一家 5 小时或 7 天额度达到阈值（默认 90%，0 为关闭）就暂停给它派新活
  pause: { threshold: 90 },
  // 项目根目录与自动接上忽略名单：roots 默认中控仓库上一级目录（General）；根下若有「项目/」，它下面的一层也算根目录
  projects: { roots: [ROOT], ignore: [] },
  // 全局钩子（装在 ~/.claude/settings.json）：新文件夹第一个对话就能接上中控。设成 false 时不装，已经装的下次启动中控时去掉
  globalHooks: { enabled: true },
  // 职位和设置里的默认模型自动跟同一系列的最新款；设成 false 就照写的用
  models: { follow: true },
  // 按阵型走一局（zk run）：enabled 总开关，默认关；maxTokens 一局最多花多少新用量，到了就停；checkMin 跑的时候隔几分钟查一次花费；
  // clones 蜂群里主将同时最多带几个分身（2 到 5）；pollMs 等单、等局时隔多久看一眼；beatMs 推进器隔多久记一次心跳（最多 20 秒）
  formations: { enabled: false, maxTokens: 3000000, checkMin: 1, clones: 3, pollMs: 500, beatMs: 10000 },
};

function deepMerge(base, over) {
  if (Array.isArray(base) || typeof base !== 'object' || base === null) return over ?? base;
  const out = { ...base };
  for (const [k, v] of Object.entries(over || {})) {
    out[k] = typeof v === 'object' && v !== null && !Array.isArray(v) ? deepMerge(base[k] ?? {}, v) : v;
  }
  return out;
}

const CONFIG_FILE = path.join(ZK_HOME, 'config.json');
export const SETTINGS_FILE = path.join(STATE, 'settings.json');

function isPlainObject(v) {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

// ---------- 模型系列、版本与缓存 ----------
const EFFORT_ORDER = ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra'];
const GEMINI_EFFORT_CN = { low: '低', medium: '中', high: '高', xhigh: '极高', max: '最高', ultra: '超高' };
const capWord = (s) => (s ? s[0].toUpperCase() + s.slice(1) : '');

// 按 - 拆开：纯数字和带点的数字段是版本，6 位以上的纯数字（日期）忽略，剩下的拼起来是系列
export function parseModelFamily(id) {
  const raw = String(id || '').trim();
  if (!raw) return { family: '', version: [] };
  const fam = [];
  const version = [];
  for (const p of raw.split('-')) {
    if (/^\d{6,}$/.test(p)) continue;
    if (/^\d+(?:\.\d+)*$/.test(p)) {
      for (const n of p.split('.')) version.push(Number(n));
    } else if (p) {
      fam.push(p);
    }
  }
  return { family: fam.join('-'), version };
}

// 版本逐段比大小，短的补 0
export function compareModelVersion(a, b) {
  const va = Array.isArray(a) ? a : parseModelFamily(a).version;
  const vb = Array.isArray(b) ? b : parseModelFamily(b).version;
  const len = Math.max(va.length, vb.length);
  for (let i = 0; i < len; i++) {
    const x = va[i] ?? 0;
    const y = vb[i] ?? 0;
    if (x !== y) return x > y ? 1 : -1;
  }
  return 0;
}

// 给列表加上 family 和 latest，最新款在前、旧款在后，各自保持原来的顺序
export function annotateModels(list) {
  const items = Array.isArray(list) ? list : [];
  const maxByFamily = new Map();
  const parsed = items.map((m) => {
    const info = parseModelFamily(m?.id);
    if (info.family) {
      const prev = maxByFamily.get(info.family);
      if (!prev || compareModelVersion(info.version, prev) > 0) maxByFamily.set(info.family, info.version);
    }
    return { m, info };
  });
  const latest = [];
  const older = [];
  for (const { m, info } of parsed) {
    const isLatest = !!info.family && compareModelVersion(info.version, maxByFamily.get(info.family)) === 0;
    const out = { ...m, family: info.family, latest: isLatest };
    (isLatest ? latest : older).push(out);
  }
  return [...latest, ...older];
}

export function latestInFamily(list, family) {
  if (!family || !Array.isArray(list)) return null;
  let best = null;
  let bestVer = null;
  for (const m of list) {
    if (!m || typeof m.id !== 'string') continue;
    const info = parseModelFamily(m.id);
    if (info.family !== family) continue;
    if (!best || compareModelVersion(info.version, bestVer) > 0) {
      best = m;
      bestVer = info.version;
    }
  }
  return best;
}

// 只在同系列里找版本更高的最新款；没有或已经最新/更新返回 null
export function upgradeModelInList(modelId, list) {
  if (!modelId || !Array.isArray(list) || !list.length) return null;
  const cur = parseModelFamily(modelId);
  if (!cur.family) return null;
  const latest = latestInFamily(list, cur.family);
  if (!latest || latest.id === modelId) return null;
  return compareModelVersion(parseModelFamily(latest.id).version, cur.version) > 0 ? latest : null;
}

// 型号比列表里同系列最新的还新（比如桌面软件删了、只剩旧命令行）
export function isModelNewerThanList(modelId, list) {
  if (!modelId || !Array.isArray(list) || !list.length) return false;
  const cur = parseModelFamily(modelId);
  if (!cur.family) return false;
  const latest = latestInFamily(list, cur.family);
  if (!latest) return false;
  return compareModelVersion(cur.version, parseModelFamily(latest.id).version) > 0;
}

// 保留思考强度；新款不支持这个强度时，取支持的里面最接近又不更高的
export function pickEffortForModel(effort, model, engine) {
  if (!effort || engine === 'gemini') return undefined;
  const cur = String(effort);
  if (!Array.isArray(model?.efforts)) return cur;
  if (!model.efforts.length) return undefined;
  if (model.efforts.includes(cur)) return cur;
  const curIdx = EFFORT_ORDER.indexOf(cur);
  if (curIdx < 0) return undefined;
  let best = null;
  let bestIdx = -1;
  for (const e of model.efforts) {
    const idx = EFFORT_ORDER.indexOf(e);
    if (idx >= 0 && idx < curIdx && idx > bestIdx) {
      best = e;
      bestIdx = idx;
    }
  }
  return best || undefined;
}

// 从型号推出给人看的名字（名单里查得到时优先用名单里的）
export function modelLabelFromId(id) {
  const raw = String(id || '').trim();
  if (!raw) return '';
  const { family, version } = parseModelFamily(raw);
  const ver = version.join('.');
  if (raw.startsWith('claude-')) {
    const name = family.replace(/^claude-/, '').split('-').filter(Boolean).map(capWord).join(' ');
    return [name, ver].filter(Boolean).join(' ') || raw;
  }
  if (raw.startsWith('gpt-')) {
    const name = family.replace(/^gpt-/, '').split('-').filter(Boolean).map(capWord).join(' ');
    return `GPT${ver ? '-' + ver : ''}${name ? ' ' + name : ''}`;
  }
  if (raw.startsWith('gemini-')) {
    const parts = family.replace(/^gemini-/, '').split('-').filter(Boolean);
    const last = parts.at(-1)?.toLowerCase();
    if (last && GEMINI_EFFORT_CN[last] && parts.length > 1) {
      const name = parts.slice(0, -1).map(capWord).join(' ');
      return `Gemini ${name}（${GEMINI_EFFORT_CN[last]}）`;
    }
    const name = parts.map(capWord).join(' ');
    return `Gemini${name ? ' ' + name : ''}`;
  }
  if (raw.startsWith('deepseek-')) return 'DeepSeek ' + raw.slice(9).split('-').filter(Boolean).map(capWord).join(' ');
  return raw;
}

let cachedModelsEntry = { file: '', sig: '', data: null };
// 只读 state/models.json 缓存，按文件状态避免 loadConfig 每次重解析大文件
export function readCachedModels() {
  const file = path.join(STATE, 'models.json');
  let st;
  try {
    st = fs.statSync(file);
  } catch {
    cachedModelsEntry = { file, sig: '', data: null };
    return null;
  }
  const sig = `${st.ino}:${st.mtimeMs}:${st.ctimeMs}:${st.size}`;
  if (cachedModelsEntry.file === file && cachedModelsEntry.sig === sig) return cachedModelsEntry.data;
  const data = readJSON(file, null);
  cachedModelsEntry = { file, sig, data };
  return data;
}

function upgradeModelId(id, engine, cat) {
  if (!id) return id;
  return upgradeModelInList(id, cat?.[engine])?.id || id;
}

function upgradeModelTarget(obj, engine, cat) {
  if (!isPlainObject(obj) || !obj.model) return obj;
  const next = upgradeModelInList(obj.model, cat?.[engine]);
  if (!next) return obj;
  const out = { ...obj, model: next.id };
  if (out.effort !== undefined) {
    const eff = pickEffortForModel(out.effort, next, engine);
    if (eff) out.effort = eff;
    else delete out.effort;
  }
  return out;
}

function followConfigModels(cfg) {
  if (cfg?.models?.follow === false) return cfg;
  const cat = readCachedModels();
  if (!cat) return cfg;
  const out = { ...cfg };
  if (isPlainObject(out.claude) && out.claude.model) {
    out.claude = { ...out.claude, model: upgradeModelId(out.claude.model, 'claude', cat) };
  }
  if (isPlainObject(out.codex)) {
    out.codex = {
      ...out.codex,
      ...(isPlainObject(out.codex.write) ? { write: upgradeModelTarget(out.codex.write, 'codex', cat) } : {}),
      ...(isPlainObject(out.codex.review) ? { review: upgradeModelTarget(out.codex.review, 'codex', cat) } : {}),
    };
  }
  if (isPlainObject(out.deepseek)) {
    out.deepseek = {
      ...out.deepseek,
      ...(isPlainObject(out.deepseek.write) ? { write: upgradeModelTarget(out.deepseek.write, 'deepseek', cat) } : {}),
      ...(isPlainObject(out.deepseek.review) ? { review: upgradeModelTarget(out.deepseek.review, 'deepseek', cat) } : {}),
    };
  }
  if (isPlainObject(out.gemini)) {
    out.gemini = {
      ...out.gemini,
      ...(out.gemini.model ? { model: upgradeModelId(out.gemini.model, 'gemini', cat) } : {}),
      ...(out.gemini.planModel ? { planModel: upgradeModelId(out.gemini.planModel, 'gemini', cat) } : {}),
    };
  }
  if (isPlainObject(out.meeting)) {
    const meeting = { ...out.meeting };
    if (isPlainObject(meeting.seats)) {
      const seats = {};
      for (const [k, seat] of Object.entries(meeting.seats)) {
        seats[k] = isPlainObject(seat) && Object.hasOwn(ENGINE_NAME, seat.engine) ? upgradeModelTarget(seat, seat.engine, cat) : seat;
      }
      meeting.seats = seats;
    }
    if (isPlainObject(meeting.brief) && meeting.brief.model) {
      meeting.brief = { ...meeting.brief, model: upgradeModelId(meeting.brief.model, 'claude', cat) };
    }
    out.meeting = meeting;
  }
  return out;
}

// 合并顺序：默认值 ← state/detected.json ← config.json ← state/settings.json（页面设置优先）
export function loadConfig() {
  const obj = (v) => (isPlainObject(v) ? v : {});
  const detected = obj(readJSON(path.join(STATE, 'detected.json'), {}));
  const user = obj(readJSON(CONFIG_FILE, {}));
  const settings = obj(readJSON(SETTINGS_FILE, {}));
  const cfg = deepMerge(deepMerge(deepMerge(DEFAULT_CONFIG, detected), user), settings);
  // 标准席位换成 dsh 时，不沿用原工具的默认模型和思考档位。
  for (const [name, seat] of Object.entries(user.meeting?.seats || {})) {
    if (seat?.engine === 'deepseek') cfg.meeting.seats[name] = { ...cfg.deepseek.review, ...seat };
  }
  return followConfigModels(cfg);
}

// ---------- 页面可改设置（读取、校验、原子写入 state/settings.json，不改动 config.json） ----------
// workbuddy = 官方 WorkBuddy Code CLI（命令 codebuddy / cbc），能当职位引擎和项目经理，也能用 zk wb 直接派活
export const ENGINE_NAME = { claude: 'Claude Code', codex: 'Codex', deepseek: 'DeepSeek Harness', gemini: 'Antigravity', workbuddy: 'WorkBuddy' };
export const engineId = (name) => name === 'dsh' ? 'deepseek' : name;
// 失败接力、冷却、额度预警只覆盖另外四家：顺序清单里不加 WorkBuddy，老配置照旧有效
const ENGINE_ORDER_LIST = ['claude', 'codex', 'deepseek', 'gemini'];
const CLOCK_RE = /^(?:[01]\d|2[0-3]):[0-5]\d$/;
const FORBIDDEN_CONFIG_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

function validateBool(label) {
  return (v) => (typeof v === 'boolean' ? { value: v } : { error: `「${label}」必须是开关值` });
}

function validateInt(label, min, max, unit = '') {
  return (v) => {
    if (typeof v !== 'number' || !Number.isInteger(v) || v < min || v > max) {
      return { error: `「${label}」必须是 ${min} 到 ${max} 之间的整数${unit ? `（${unit}）` : ''}` };
    }
    return { value: v };
  };
}

function validateClock(label) {
  return (v) => {
    if (typeof v !== 'string' || !CLOCK_RE.test(v)) {
      return { error: `「${label}」必须是 HH:MM 格式的时间（比如 22:00）` };
    }
    return { value: v };
  };
}

function validateOrder(label) {
  const error = `「${label}」必须包含 Claude Code、Codex、Antigravity 各一次，可另含 DeepSeek Harness 一次`;
  return (v) => {
    if (!Array.isArray(v) || v.length !== ENGINE_ORDER_LIST.length - (v.includes('deepseek') ? 0 : 1)) {
      return { error };
    }
    const seen = new Set();
    for (const item of v) {
      if (typeof item !== 'string' || !ENGINE_ORDER_LIST.includes(item) || seen.has(item)) {
        return { error };
      }
      seen.add(item);
    }
    return { value: [...v] };
  };
}

function validateIgnoreList(label) {
  return (v) => {
    if (!Array.isArray(v)) return { error: `「${label}」必须是文件夹列表` };
    if (v.length > 200) return { error: `「${label}」最多 200 项` };
    const out = [];
    const seen = new Set();
    for (let i = 0; i < v.length; i++) {
      if (typeof v[i] !== 'string') return { error: `「${label}」第 ${i + 1} 项必须是文字` };
      const s = v[i].trim();
      if (!s) return { error: `「${label}」第 ${i + 1} 项不能为空` };
      if (/[\r\n\0]/.test(s)) return { error: `「${label}」第 ${i + 1} 项不能包含换行符` };
      if (s.length > 500) return { error: `「${label}」第 ${i + 1} 项太长了` };
      if (!seen.has(s)) {
        seen.add(s);
        out.push(s);
      }
    }
    return { value: out };
  };
}

export function validateWebFetchDomains(list) {
  const label = '「调研能打开的网站」';
  if (!Array.isArray(list)) return { error: label + '必须是域名列表' };
  const domains = new Set();
  for (const [index, item] of list.entries()) {
    const entry = label + '第 ' + (index + 1) + ' 项';
    if (typeof item !== 'string') return { error: entry + '必须是文字' };
    const host = item.trim();
    if (!host) return { error: entry + '不能为空' };
    const parts = host.split('.');
    if (host.length > 253 || parts.length < 2 || parts.some((p) => !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i.test(p))) {
      return { error: entry + '「' + host + '」必须是含点的纯域名（如 docs.github.com），每段为 1 到 63 个字母或数字，中间可用短横线；总长最多 253 个字符，不能带协议、路径、端口或通配符' };
    }
    if (/^\d+$/.test(parts.at(-1))) return { error: entry + '「' + host + '」的最后一段不能全为数字，请填写域名' };
    domains.add(host.toLowerCase());
  }
  return { value: [...domains] };
}

export const EDITABLE_CONFIG_FIELDS = {
  'adopt.requireCheck': { label: '没验过不许合并', validate: validateBool('没验过不许合并') },
  'guard.enabled': { label: '高危命令先问我', validate: validateBool('高危命令先问我') },
  'notify.mac': { label: '系统通知总开关', validate: validateBool('系统通知总开关') },
  'notify.jobs': { label: '外派任务完成通知', validate: validateBool('外派任务完成通知') },
  'notify.claudeDone': { label: '项目经理每轮说完通知', validate: validateBool('项目经理每轮说完通知') },
  'notify.quiet.enabled': { label: '免打扰开关', validate: validateBool('免打扰开关') },
  'notify.quiet.from': { label: '免打扰开始时间', validate: validateClock('免打扰开始时间') },
  'notify.quiet.to': { label: '免打扰结束时间', validate: validateClock('免打扰结束时间') },
  'sidebar.enabled': { label: '屏幕边缘侧边栏', validate: validateBool('屏幕边缘侧边栏') },
  'failover.warnAt': { label: '快用完预警线', validate: validateInt('快用完预警线', 0, 100) },
  'failover.enabled': { label: '额度用完自动换人', validate: validateBool('额度用完自动换人') },
  'failover.cooldownMin': { label: '默认冷却时间', validate: validateInt('默认冷却时间', 5, 600, '分钟') },
  'failover.order': { label: '只读换人顺序', validate: validateOrder('只读换人顺序') },
  'failover.writeOrder': { label: '写代码换人顺序', validate: validateOrder('写代码换人顺序') },
  'pause.threshold': { label: '暂停派活线', validate: validateInt('暂停派活线', 0, 100) },
  'formations.enabled': { label: '派一次活，自己走完', validate: validateBool('派一次活，自己走完') },
  'formations.clones': { label: '蜂群同时带几个分身', validate: validateInt('蜂群同时带几个分身', 2, 5, '个') },
  'projects.ignore': { label: '忽略的项目文件夹', validate: validateIgnoreList('忽略的项目文件夹') },
  'research.webFetchDomains': { label: '调研能打开的网站', validate: validateWebFetchDomains },
  'watchdog.mainSilentMin': { label: '项目经理无动静提醒间隔', validate: validateInt('项目经理无动静提醒间隔', 1, 1440, '分钟') },
  'watchdog.jobSilentMin': { label: '外派任务无动静提醒间隔', validate: validateInt('外派任务无动静提醒间隔', 1, 1440, '分钟') },
  'watchdog.permissionRemindMin': { label: '等待批准再提醒间隔', validate: validateInt('等待批准再提醒间隔', 1, 1440, '分钟') },
};

const EDITABLE_CONFIG_PREFIXES = new Set();
for (const key of Object.keys(EDITABLE_CONFIG_FIELDS)) {
  const segs = key.split('.');
  for (let i = 1; i < segs.length; i++) EDITABLE_CONFIG_PREFIXES.add(segs.slice(0, i).join('.'));
}

function getConfigPath(obj, dotPath) {
  let cur = obj;
  for (const seg of dotPath.split('.')) {
    if (!isPlainObject(cur) || !Object.hasOwn(cur, seg)) return undefined;
    cur = cur[seg];
  }
  return cur;
}

function setConfigPath(obj, dotPath, value) {
  const segs = dotPath.split('.');
  let cur = obj;
  for (let i = 0; i < segs.length - 1; i++) {
    const seg = segs[i];
    if (!isPlainObject(cur[seg])) cur[seg] = {};
    cur = cur[seg];
  }
  cur[segs[segs.length - 1]] = Array.isArray(value) ? [...value] : value;
}

function deleteConfigPath(obj, dotPath) {
  const segs = dotPath.split('.');
  const chain = [];
  let cur = obj;
  for (let i = 0; i < segs.length - 1; i++) {
    const seg = segs[i];
    if (!isPlainObject(cur) || !Object.hasOwn(cur, seg)) return;
    chain.push([cur, seg]);
    cur = cur[seg];
  }
  const leaf = segs[segs.length - 1];
  if (!isPlainObject(cur) || !Object.hasOwn(cur, leaf)) return;
  delete cur[leaf];
  for (let i = chain.length - 1; i >= 0; i--) {
    const [parent, seg] = chain[i];
    if (isPlainObject(parent[seg]) && Object.keys(parent[seg]).length === 0) delete parent[seg];
    else break;
  }
}

function sameConfigValue(a, b) {
  if (Array.isArray(a) || Array.isArray(b)) {
    return Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((x, i) => x === b[i]);
  }
  return a === b;
}

function pickEditableConfig(src) {
  const out = {};
  for (const key of Object.keys(EDITABLE_CONFIG_FIELDS)) {
    const v = getConfigPath(src, key);
    setConfigPath(out, key, v === undefined ? getConfigPath(DEFAULT_CONFIG, key) : v);
  }
  return out;
}

export function editableConfig(cfg = loadConfig()) {
  return {
    config: pickEditableConfig(cfg),
    defaults: pickEditableConfig(DEFAULT_CONFIG),
  };
}

// 解析并校验 POST /api/config 的改动体（点路径和嵌套对象都支持）
export function validateConfigPatch(input, currentCfg = loadConfig()) {
  if (!isPlainObject(input)) {
    throw Object.assign(new Error('请求内容格式不对，需要是 JSON 对象'), { status: 400 });
  }
  const flat = new Map();
  const errors = [];
  const pushErr = (field, message) => errors.push({ field, message });

  function walk(obj, prefix = '') {
    for (const [k, v] of Object.entries(obj)) {
      if (FORBIDDEN_CONFIG_KEYS.has(k) || k.split('.').some((seg) => FORBIDDEN_CONFIG_KEYS.has(seg))) {
        pushErr(k, `不允许修改「${k}」`);
        continue;
      }
      const full = prefix ? `${prefix}.${k}` : k;
      if (Object.hasOwn(EDITABLE_CONFIG_FIELDS, full)) {
        if (flat.has(full) && !sameConfigValue(flat.get(full), v)) {
          pushErr(full, `「${EDITABLE_CONFIG_FIELDS[full].label}」重复传入了不同的值`);
          continue;
        }
        flat.set(full, v);
      } else if (EDITABLE_CONFIG_PREFIXES.has(full)) {
        if (!isPlainObject(v)) {
          pushErr(full, `「${full}」格式不对，需要是对象`);
          continue;
        }
        walk(v, full);
      } else {
        pushErr(full, `不支持在设置页修改「${full}」`);
      }
    }
  }
  walk(input);

  const validated = new Map();
  for (const [field, rawVal] of flat) {
    const res = EDITABLE_CONFIG_FIELDS[field].validate(rawVal);
    if (res.error) pushErr(field, res.error);
    else validated.set(field, res.value);
  }

  // 免打扰启用时，开始和结束时间不能一样
  if (!errors.some((e) => e.field.startsWith('notify.quiet'))) {
    const enabled = validated.has('notify.quiet.enabled') ? validated.get('notify.quiet.enabled') : !!currentCfg.notify?.quiet?.enabled;
    const from = validated.has('notify.quiet.from') ? validated.get('notify.quiet.from') : currentCfg.notify?.quiet?.from || '22:00';
    const to = validated.has('notify.quiet.to') ? validated.get('notify.quiet.to') : currentCfg.notify?.quiet?.to || '08:00';
    if (enabled && from === to) {
      pushErr('notify.quiet.to', '「免打扰时段」开始时间和结束时间不能相同');
    }
  }

  if (errors.length) {
    throw Object.assign(new Error(errors.map((e) => e.message).join('；')), {
      status: 400,
      field: errors[0].field,
      errors,
    });
  }
  return validated;
}

// 原子更新 state/settings.json（不动 config.json）：
// 基准为 默认值 ← state/detected.json ← config.json；新值等于基准值时从 settings.json 删掉并清理空对象，不等则写入
export function updateConfig(patchInput) {
  ensureDirs();
  return withLock(
    SETTINGS_FILE,
    () => {
      let existing;
      try {
        existing = readSettingsFile(SETTINGS_FILE);
      } catch (e) {
        if (!(e instanceof SyntaxError)) throw e;
        throw Object.assign(new Error('设置记录文件格式有误，请先检查后再保存'), { status: 400 });
      }
      if (!isPlainObject(existing)) {
        throw Object.assign(new Error('设置记录文件顶层必须是对象'), { status: 400 });
      }
      const obj = (v) => (isPlainObject(v) ? v : {});
      const detected = obj(readJSON(path.join(STATE, 'detected.json'), {}));
      const user = obj(readJSON(CONFIG_FILE, {}));
      const baseCfg = deepMerge(deepMerge(DEFAULT_CONFIG, detected), user);
      const currentCfg = deepMerge(baseCfg, existing);
      const validated = validateConfigPatch(patchInput, currentCfg);
      const changed = [];
      for (const [field, value] of validated) {
        changed.push(field);
        const baseVal = getConfigPath(baseCfg, field);
        if (sameConfigValue(value, baseVal)) deleteConfigPath(existing, field);
        else setConfigPath(existing, field, value);
      }
      if (changed.length) {
        writeTextAtomic(SETTINGS_FILE, JSON.stringify(existing, null, 2) + '\n');
      }
      const afterCfg = deepMerge(baseCfg, existing);
      return {
        ok: true,
        changed,
        ...editableConfig(afterCfg),
      };
    },
    { waitMs: 5000, busy: '设置记录正忙，稍后再试' },
  );
}

// zk run on|off：和设置页的「派一次活，自己走完」是同一个开关，写法也走同一条路
export const setFormationsEnabled = (enabled) => updateConfig({ 'formations.enabled': !!enabled });

// ---------- 文件工具 ----------
const readJsonText = (file) => fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '');

function parseJsonFile(file) {
  return JSON.parse(readJsonText(file));
}

// 只有文件确实不存在、或者是空的（没有内容可丢）才从空对象开始写，失效的符号链接也要保留。
function readSettingsFile(file) {
  try {
    const text = readJsonText(file);
    return text.trim() ? JSON.parse(text) : {};
  } catch (e) {
    if (e.code === 'ENOENT' && !fs.lstatSync(file, { throwIfNoEntry: false })) return {};
    throw e;
  }
}

export function readJSON(file, fallback = null) {
  try {
    return parseJsonFile(file);
  } catch {
    return fallback;
  }
}

export function writeTextAtomic(file, text) {
  const tmp = `${file}.${process.pid}.${crypto.randomBytes(3).toString('hex')}.tmp`;
  try {
    fs.writeFileSync(tmp, text);
    renameRetry(tmp, file);
  } catch (e) {
    fs.rmSync(tmp, { force: true });
    throw e;
  }
}

export function writeJSON(file, obj) {
  writeTextAtomic(file, JSON.stringify(obj, null, 2));
}

const lockWait = new Int32Array(new SharedArrayBuffer(4));
export class LockBusyError extends Error {}

// owner 文件名每次都不同。两个进程同时清理残锁时，只能删自己看到的那一代。
function releaseLock(dir, owner) {
  try {
    if (owner) fs.unlinkSync(path.join(dir, owner));
    fs.rmdirSync(dir);
  } catch (e) {
    if (e.code !== 'ENOENT' && e.code !== 'ENOTEMPTY') throw e;
  }
}

// waitMs：最多等多久；staleMs：锁拿了这么久还没放算残留；busy：等超时的报错；onWait：第一次没抢到时调一次
export function withLock(file, fn, { waitMs = 5000, staleMs = 10000, busy = '任务图正忙，稍后再试', onWait } = {}) {
  const dir = file + '.lock';
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const deadline = performance.now() + waitMs;
  const owner = 'owner-' + crypto.randomUUID();
  let waited = false;
  for (;;) {
    try {
      fs.mkdirSync(dir);
      break;
    } catch (e) {
      if (!lockPending(e.code)) throw e;
    }
    try {
      const [name] = fs.readdirSync(dir);
      const stat = fs.statSync(dir);
      const rec = name && readJSON(path.join(dir, name));
      // 拿锁的进程不在了马上清；还活着的（睡眠唤醒、负载高时会拿得久）超过 6 倍才清；
      // 还没有 owner 文件（刚建好目录还没写，或者写失败了）按目录的修改时间算
      const alive = rec?.pid ? isAlive(rec.pid) : null;
      const age = Date.now() - (Number.isFinite(rec?.t) ? Math.min(rec.t, stat.mtimeMs) : stat.mtimeMs);
      if (alive === false || age > (alive ? staleMs * 6 : staleMs)) {
        releaseLock(dir, name);
        continue;
      }
    } catch (e) {
      if (e.code !== 'ENOENT' && !lockPending(e.code)) throw e;
    }
    if (!waited) {
      waited = true;
      onWait?.();
    }
    if (performance.now() >= deadline) throw new LockBusyError(busy);
    Atomics.wait(lockWait, 0, 0, 20);
  }
  try {
    fs.writeFileSync(path.join(dir, owner), JSON.stringify({ pid: process.pid, t: Date.now() }));
    return fn();
  } finally {
    releaseLock(dir, owner);
  }
}

export function readText(file, fallback = '') {
  try {
    return fs.readFileSync(file, 'utf8');
  } catch {
    return fallback;
  }
}

// JSONL 由解析器跳过截断的行，窗口正好从行首开始时也能读到这条记录。
export function readTail(file, maxBytes, size) {
  const fd = fs.openSync(file, 'r');
  try {
    size ??= fs.fstatSync(fd).size;
    const length = Math.min(size, maxBytes);
    const buf = Buffer.alloc(length);
    const bytesRead = fs.readSync(fd, buf, 0, length, size - length);
    return buf.toString('utf8', 0, bytesRead);
  } finally {
    fs.closeSync(fd);
  }
}

export function tailText(file, maxBytes = 256 * 1024) {
  try {
    const { size } = fs.statSync(file);
    const text = readTail(file, maxBytes, size);
    return size > maxBytes ? text.slice(text.indexOf('\n') + 1) : text;
  } catch {
    return '';
  }
}

export function readFrom(file, offset) {
  try {
    const st = fs.statSync(file);
    if (offset >= st.size) return { text: '', next: st.size };
    const fd = fs.openSync(file, 'r');
    const len = Math.min(st.size - offset, 512 * 1024);
    const buf = Buffer.alloc(len);
    fs.readSync(fd, buf, 0, len, offset);
    fs.closeSync(fd);
    // 不切断 UTF-8 多字节字符
    let end = len;
    while (end > 0 && (buf[end - 1] & 0xc0) === 0x80) end--;
    if (end > 0 && buf[end - 1] >= 0xc0) end--;
    if (end === 0) end = len;
    return { text: buf.subarray(0, end).toString('utf8'), next: offset + end };
  } catch {
    return { text: '', next: offset };
  }
}

export function shQuote(s) {
  return `'${String(s).replace(/'/g, `'\\''`)}'`;
}

// child 在 parent 里面（不能是 parent 本身）。两边都应当是解析过的路径
export function isInside(parent, child) {
  return insidePath(child, parent);
}

const firstLineSegments = new Intl.Segmenter(undefined, { granularity: 'grapheme' });
export function firstLine(s, n = 80) {
  const line = String(s || '').trim().split(/\r?\n/)[0] || '';
  if (!Number.isFinite(n)) return n === Infinity ? line : '';
  if (n <= 0) return '';
  const budget = Math.floor(n);
  if ([...line].length <= budget) return line;
  let remaining = budget - 1, end = 0;
  for (const { segment } of firstLineSegments.segment(line)) {
    remaining -= [...segment].length;
    if (remaining < 0) break;
    end += segment.length;
  }
  return line.slice(0, end) + '…';
}

export function now() {
  return new Date().toISOString();
}

export function newId(prefix) {
  const d = new Date();
  const p = (x) => String(x).padStart(2, '0');
  const ts = `${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
  return `${prefix}-${ts}-${crypto.randomBytes(2).toString('hex')}`;
}

export function isAlive(pid) {
  if (!pid) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return e.code === 'EPERM';
  }
}

// ---------- git ----------
// 隔离副本里是 AI 刚写的东西，它写的测试也在里面跑过。对着副本跑 git，不能照里面的设置去执行别的命令：
// - 钩子和 fsmonitor 一律关掉；
// - 副本里要是嵌着别的 Git 仓库，add、status 这些会进去照那个仓库的设置办，所以跑之前先查，查到就不跑。
//   关在保护里的测试也做得到：在临时文件夹里建好仓库再整个改名搬进来，沙箱只看得到最外面那层的名字（lib/shield.mjs）。
// 是不是副本只在 copyRoot 这一处判断。后台不能停下来等 git，lib/copy-diff.mjs 自己起，用的也是下面这几样
export const SAFE_GIT = ['-c', `core.hooksPath=${os.devNull}`, '-c', 'core.fsmonitor=false'];

// dir 在哪个副本里：<仓库>/.zk-worktrees/<单号>。不在副本里是 null
export function copyRoot(dir) {
  const parts = path.resolve(dir || '.').split(path.sep);
  const at = parts.findLastIndex((part) => samePath(part, WORKTREE_DIR));
  return at > 0 && parts[at + 1] ? parts.slice(0, at + 2).join(path.sep) : null;
}

// 只看 git 自己的记录、不看文件夹里有什么的，不用先查
const RECORDS_ONLY = new Set(['rev-parse', 'rev-list', 'merge-base', 'symbolic-ref', 'cat-file', 'write-tree', 'ls-files', 'config']);
// 这条命令会不会进到嵌套的仓库里去。没列在上面的都当会。read-tree 不带 -u 时只写索引，diff --no-index 只比给它的两个文件
export function entersNested(args) {
  let i = 0;
  while (args[i] === '-c') i += 2;
  if (args[i] === 'read-tree') return args.includes('-u');
  return !RECORDS_ONLY.has(args[i]) && !(args[i] === 'diff' && args[i + 1] === '--no-index');
}

// 找嵌套的仓库要问的两句，都在副本的根上问：没登记过的（以「/」结尾的就是）、登记成子模块的。ignored 连 .gitignore 盖住的也找
export const nestedAsks = (ignored) => [['ls-files', '-o', ...(ignored ? [] : ['--exclude-standard']), '-z'], ['ls-files', '-s', '-z']];
// 照两句的回答算出有哪几个，路径从副本的根写起。项目本来就有的子模块在副本里是空文件夹，不算
export function nestedFrom(root, [others, staged]) {
  const has = (dir) => { try { return !!fs.lstatSync(path.join(root, dir, '.git')); } catch { return false; } };
  return [...others.split('\0').filter((name) => name.endsWith('/')).map((name) => name.slice(0, -1)),
    ...staged.split('\0').filter((row) => row.startsWith('160000 ')).map((row) => row.slice(row.indexOf('\t') + 1)).filter(has)];
}
export const nestedNote = (dir) => `副本里多了一个 Git 仓库：${dir}。删掉它里面的 .git 再来`;
export const NESTED_RE = /副本里多了一个 Git 仓库：(.+?)。删掉它里面的 \.git 再来/s;
// 上面那句给页面看的说法，前后别的话照旧
export const nestedPlain = (text) => String(text ?? '').replace(NESTED_RE, (_, dir) => `副本里的「${dir}」文件夹带着它自己的版本记录，改动读不了`);

// 副本里嵌着哪几个仓库，查不出来就抛错
export function nestedRepos(root, { env, ignored = false } = {}) {
  return nestedFrom(root, nestedAsks(ignored).map((args) => {
    // 几十万个文件的项目，名单也有几十 MB
    const r = runGit(root, [...SAFE_GIT, ...args], { ...(env ? { env } : {}), maxBuffer: 512 * 1024 * 1024 });
    if (!r.ok) throw new Error(r.err || '查不出副本里有没有嵌着别的 Git 仓库');
    return r.out;
  }));
}

export function git(cwd, args, opts = {}) {
  const copy = copyRoot(cwd);
  if (!copy) return runGit(cwd, args, opts);
  if (entersNested(args)) {
    try {
      const [dir] = nestedRepos(copy, opts);
      if (dir !== undefined) throw new Error(nestedNote(dir));
    } catch (e) {
      return { ok: false, out: '', err: e.message, status: null };
    }
  }
  return runGit(cwd, [...SAFE_GIT, ...args], opts);
}

function runGit(cwd, args, opts) {
  let r;
  try {
    r = spawnSync('git', gitArgs(args), { cwd, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, ...opts });
  } catch (e) {
    return { ok: false, out: '', err: e.message, status: null };
  }
  return { ok: r.status === 0, out: (r.stdout || '').trimEnd(), err: (r.stderr || '').trim(), status: r.status };
}

export function repoRoot(dir) {
  const r = git(dir, ['rev-parse', '--show-toplevel']);
  return r.ok ? realOr(path.normalize(r.out)) : null;
}

// 从 HEAD 建临时索引，保留已跟踪但后来被忽略的文件。不能复制真实索引的时间戳缓存，
// 否则刚检出就等长改写的文件可能被 git add 当成没改过。
export function checkTree(dir) {
  const tmp = fs.mkdtempSync(path.join(STATE, 'check-'));
  const index = path.join(tmp, 'index');
  const opts = { env: { ...process.env, GIT_INDEX_FILE: index } };
  try {
    const base = git(dir, ['read-tree', 'HEAD'], opts);
    if (!base.ok) throw new Error(base.err);
    const add = git(dir, ['add', '-A'], opts);
    if (!add.ok) throw new Error(add.err);
    const tree = git(dir, ['write-tree'], opts);
    if (!tree.ok || !tree.out) throw new Error(tree.err);
    return tree.out;
  } finally {
    // Windows 上刚用完的文件会被占着一会儿，要重试。还是清不掉也不影响算好的指纹
    try { fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); } catch {}
  }
}

// ---------- 工单 ----------
export const jobFile = (id) => statePath(JOBS, id, '.json');
export const jobStop = (id) => statePath(JOBS, id, '.stop');
export const jobLog = (id) => statePath(JOBS, id, '.log');
export const jobResult = (id) => statePath(JOBS, id, '.result.md');
export const jobLast = (id) => statePath(JOBS, id, '.last.txt');
export const jobDiff = (id) => statePath(JOBS, id, '.diff');
// 封住的单（重放和比试派的，job.sealed）：要审的改动单独放一个文件夹，里面只有这一份。开给审的人的是整个文件夹，
// 不能放在 state/jobs 里，那里有别的单的改动和记录
export const sealedDiff = (id) => path.join(statePath(JOBS, id, '.review'), path.basename(jobDiff(id)));
// 封住的单除了工作目录还打得开的那个文件夹，没有就是 null。断网重试、接替的单用的是前一张单的，所以从 diffFile 算，不从单号算
export const sealedDir = (job) => (job.sealed && job.diffFile ? path.dirname(job.diffFile) : null);

export function getJob(id) {
  return readJSON(jobFile(id));
}

export function saveJob(job) {
  ensureDirs();
  writeJSON(jobFile(job.id), job);
  return job;
}

export function updateJob(id, patch) {
  return withLock(jobFile(id), () => {
    const job = getJob(id);
    if (!job) throw new Error(`找不到外派任务 ${id}`);
    Object.assign(job, patch);
    return saveJob(job);
  });
}

export function readJobs() {
  if (!fs.existsSync(JOBS)) return [];
  return fs.readdirSync(JOBS).filter((f) => f.endsWith('.json'))
    .map((f) => readJSON(path.join(JOBS, f))).filter(Boolean)
    .sort((a, b) => String(b.started).localeCompare(String(a.started)));
}

// 工单写着进行中、运行进程却已经退出：标成中断（会议暂停的标成已停止），报告一次（按工单号去重）。
// 后台每分钟的检查和 zk wait 都走这里，谁先发现谁报告。报告出错不影响标记和返回。
// 返回这一单现在的样子（没这一单返回 null）
export function markLostJob(id, unverified = null) {
  // 停单超时后 PID 可能仍在，但已无法确认是原运行器。锁内再核对，不能覆盖刚写好的结果。
  const lost = (job) => job?.status === 'running' && job.pid && (unverified
    ? job.pid === unverified.pid && job.stopRequested
    : !isAlive(job.pid));
  const seen = getJob(id);
  if (!lost(seen)) return seen;
  const j = withLock(jobFile(id), () => {
    const current = getJob(id);
    if (!lost(current)) return current;
    const stopped = current.pausedByMeeting || (platformName() === 'win' && current.stopRequested);
    current.status = !unverified && stopped ? 'stopped' : 'lost';
    if (unverified) current.statusNote = unverified.reason;
    current.ended ||= now();
    return saveJob(current);
  });
  if (j?.status !== 'lost') return j;
  try {
    const reason = unverified ? `${j.id} 已中断。${unverified.reason}` : `${j.id} 的运行进程已经退出，外派任务已中断。请查看运行记录。`;
    if (addInbox({ key: `lost:${j.id}`, once: true, project: j.project, jobId: j.id, source: 'zk', session: null,
      title: '外派任务已中断', detail: reason })) {
      appendEvent({ event: 'watchdog', action: 'report', project: j.project ?? null,
        ...(j.fromProject ? { fromProject: j.fromProject } : {}), job: j.id,
        role: j.role ? { id: j.role.id, name: j.role.name } : undefined, reason });
      if (j.source !== 'finance') notifyJob(j, 'lost', { reason: unverified?.reason });
    }
  } catch {}
  return j;
}

export function listJobs(limit = 300) {
  const jobs = readJobs();
  for (const j of jobs) {
    if (j.status !== 'running' || !j.pid || isAlive(j.pid)) continue;
    try {
      const current = markLostJob(j.id);
      if (current) Object.assign(j, current);
    } catch {}
  }
  return jobs.slice(0, limit);
}

export function waitingNetworkRetry(job) {
  return !!(job?.retrying && job.netRetryAt && isAlive(job.pid));
}

function sameSessionOrWorktree(a, b) {
  return (a.worktree && samePath(a.worktree, b.worktree)) ||
    (a.sessionId && (a.sessionId === b.sessionId || a.sessionId === b.resumeSession)) ||
    (a.resumeSession && (a.resumeSession === b.sessionId || a.resumeSession === b.resumeSession));
}

// 从较早的工单续接，也要算上同一会话或副本后来已经返工的轮数。
export function maxFollowRound(job, jobs = readJobs()) {
  let round = job.followRound || 0;
  for (const other of jobs) {
    if (sameSessionOrWorktree(job, other)) round = Math.max(round, other.followRound || 0);
  }
  return round;
}

// 同一个会话或工作树上正在跑、排队或等网络重试的另一单。
export function busyJob(job, jobs = readJobs()) {
  return jobs.find((j) => j.id !== job.id && (waitingNetworkRetry(j) || j.status === 'queued' || (j.status === 'running' && (!j.pid || isAlive(j.pid)))) &&
    sameSessionOrWorktree(job, j)) || null;
}

// ---------- 时钟 ----------
// 单调时钟（毫秒）：Mac 睡眠时不走，系统时间被改也不受影响。算「多久没动静」都用它
export const monotonicMs = () => performance.now();

// 工单多久没输出：touch() 记下一次输出，silent() 看是不是已经连续 limitMs 没输出
export function silenceMeter(limitMs, clock = monotonicMs) {
  let last = clock();
  return { touch() { last = clock(); }, silent() { return clock() - last >= limitMs; } };
}

// 后台的主控检查：每个 key 记下「上次看到 activity 变化」的单调时间，返回到现在安静了多久。
// 第一次见到时按墙上时钟估一次（后台刚启动，不知道之前的事），之后只按单调时钟算
export function quietTracker(clock = monotonicMs, wall = Date.now) {
  const seen = new Map();
  return (key, activity) => {
    const t = clock();
    const prev = seen.get(key);
    if (prev && prev.activity === activity) return t - prev.at;
    const at = prev ? t : t - Math.max(0, wall() - activity);
    seen.set(key, { activity, at });
    return t - at;
  };
}

// 页面改图与每分钟的冻结检查在同一后台。操作发生时就记单调时间，避免第一次检查前合盖被算作空闲。
export const freezeQuiet = quietTracker();

// 工单的名字：引擎 + 干的活。外派的工作方式一样，每个组合都有名字
const JOB_WORK = { consult: '顾问', write: '写代码', review: '审查', read: '调研', plan: '方案', copy: '文案', ask: '咨询' };
export const JOB_LABEL = Object.fromEntries(
  Object.entries(ENGINE_NAME).flatMap(([e, name]) => Object.entries(JOB_WORK).map(([m, w]) => [`${e}:${m}`, `${name} ${w}`])),
);

// 接手、顶班的人统称小时工：用职位表里 id 为 temp 的那个职位的名字（用户可能改过名），找不到就写「小时工」
export function tempName(roles = loadRoles()) {
  return roles.find((r) => r?.id === 'temp')?.name || '小时工';
}

// 「小时工」或「小时工（Antigravity）」：接手的是 Claude 只写名字，别家在括号里带上是哪一家
export function standIn(engine, roles = loadRoles()) {
  const name = tempName(roles);
  return engine && engine !== 'claude' ? `${name}（${ENGINES[engine]?.label || engine}）` : name;
}

// 已经在括号里时用的写法：「小时工接替」「小时工接替 · Antigravity」
export function standInTag(engine, roles = loadRoles()) {
  const name = tempName(roles);
  return `${name}接替${engine && engine !== 'claude' ? ` · ${ENGINES[engine]?.label || engine}` : ''}`;
}

const MODE_SHORT = { consult: '出建议', write: '写代码', review: '审查', read: '调研', plan: '出方案', copy: '看文案', ask: '咨询' };

// 接替的外派任务：干的还是这个位子的活，按位子的干活方式说，后面标「小时工接替」（不是 Claude 接手的带上是哪一家）
export function jobLabel(job) {
  if (job.coveringFor) return `${MODE_SHORT[job.mode] || MODE_LABEL[job.mode] || job.mode}（${standInTag(job.kind)}）`;
  return JOB_LABEL[`${job.kind}:${job.mode}`] || `${ENGINES[job.kind]?.label || job.kind} ${MODE_LABEL[job.mode] || job.mode}`;
}

// ---------- 待处理 ----------
const validInboxId = (id) => typeof id === 'string' && /^[A-Za-z0-9_-][A-Za-z0-9._-]*$/.test(id) && !id.includes('..');
export const inboxFile = (id) => (validInboxId(id) ? statePath(INBOX, id, '.json') : null);

// 兼容旧数据：优先取毫秒时间戳 createdAt，没有时解析 created / updated
export function inboxCreatedAt(item) {
  if (!item || typeof item !== 'object') return null;
  if (Number.isFinite(item.createdAt)) return item.createdAt;
  if (typeof item.createdAt === 'string') {
    const ms = Date.parse(item.createdAt);
    if (Number.isFinite(ms)) return ms;
  }
  const ms = Date.parse(item.created || item.updated || '');
  return Number.isFinite(ms) ? ms : null;
}

export function getInbox(id) {
  const file = inboxFile(id);
  return file ? readJSON(file) : null;
}

export function updateInbox(id, fn) {
  const file = inboxFile(id);
  if (!file) return null;
  return withLock(
    file,
    () => {
      const cur = readJSON(file);
      if (!cur) return null;
      const next = fn(cur);
      if (!next) return null;
      writeJSON(file, next);
      return next;
    },
    { busy: '待处理正忙，稍后再试' },
  );
}

export function addInbox({
  project = null,
  title,
  detail = '',
  source = 'claude',
  key = null,
  jobId = null,
  once = false,
  choices = null,
  session = undefined,
  createdAt = undefined,
  check = null,
  options = null,
  ask = false,
  runEnd = false,
}) {
  // 一局里的单不单独进待处理，整局结束时由推进器放一条（runEnd）
  if (jobId && !runEnd && heldByRun(getJob(jobId))) return null;
  ensureDirs();
  // 快捷回复（zk ask --option）：几段现成的回复文字，点了等于用它回复；和要执行动作的 choices 不是一回事
  const opts = Array.isArray(options) ? [...new Set(options.map((o) => String(o ?? '').trim()).filter(Boolean))] : [];
  const sid = session !== undefined ? cleanSession(session) : source === 'claude' ? currentSession() : null;
  const parsedAt = Number.isFinite(createdAt)
    ? createdAt
    : typeof createdAt === 'string' && Number.isFinite(Date.parse(createdAt))
      ? Date.parse(createdAt)
      : Date.now();
  const isoAt = new Date(parsedAt).toISOString();
  if (key && !once) {
    const existing = listInbox().find((i) => i.key === key);
    if (existing) {
      const updated = updateInbox(existing.id, (cur) => {
        const next = { ...cur, title, detail, updated: now() };
        if (!Number.isFinite(next.createdAt)) {
          const oldAt = inboxCreatedAt(next);
          if (oldAt != null) next.createdAt = oldAt;
        }
        if (sid && !next.session) next.session = sid;
        if (check) next.check = check;
        return next;
      });
      return updated || existing;
    }
  }
  const item = {
    id: newId('in'),
    project,
    title,
    detail,
    source,
    key,
    jobId,
    created: isoAt,
    createdAt: parsedAt,
    ...(sid ? { session: sid } : {}),
    ...(check ? { check } : {}),
    status: 'open',
    ...(Array.isArray(choices) && choices.length ? { choices } : {}),
    ...(opts.length ? { options: opts } : {}),
    ...(ask ? { ask: true } : {}),
  };
  if (once && key) {
    // 同一阈值的钩子可能同时到达。只有首次发布该 key 的进程发通知，处理过也保留标记。
    item.id = 'in-' + crypto.createHash('sha256').update(key).digest('hex');
    const tmp = path.join(INBOX, newId('pending') + '.tmp');
    fs.writeFileSync(tmp, JSON.stringify(item));
    try {
      fs.linkSync(tmp, path.join(INBOX, `${item.id}.json`));
    } catch (e) {
      if (e.code === 'EEXIST') return null;
      throw e;
    } finally {
      fs.unlinkSync(tmp);
    }
  } else writeJSON(path.join(INBOX, `${item.id}.json`), item);
  return item;
}

// 主控用 zk ask 问用户的事（不是钩子、后台建的提醒）：新建的记 ask: true。
// 加这个标记以前建的旧条目：source 是 claude、没有 key、没挂外派任务的就是（钩子建的「主控等你批准」、上下文快满都有 key，
// 后台建的卡住、冻结、自查、额度、决定、会议、外派中断这些都有 key，source 也不是 claude）
export const isAskInbox = (item) => !!item && (item.ask === true || (item.source === 'claude' && !item.key && !item.jobId));
// 能在中控页面上直接回复：是主控问的，而且没有要点的按钮（choices）。总秘书用命令行 zk inbox answer 不受这个限制
export const canReplyInbox = (item) => isAskInbox(item) && !(Array.isArray(item.choices) && item.choices.length);

export function listInbox(includeResolved = false) {
  if (!fs.existsSync(INBOX)) return [];
  const items = fs
    .readdirSync(INBOX)
    .filter((f) => f.endsWith('.json'))
    .map((f) => readJSON(path.join(INBOX, f)))
    .filter(Boolean)
    .filter((i) => includeResolved || i.status === 'open');
  items.sort((a, b) => (inboxCreatedAt(b) ?? 0) - (inboxCreatedAt(a) ?? 0) || String(b.created || '').localeCompare(String(a.created || '')));
  return items;
}

// 按编号或 key 关掉；也可以传一个判断函数，关掉所有符合的
export function resolveInbox(idOrKey, extra = null) {
  const hit = typeof idOrKey === 'function' ? idOrKey : (i) => i.id === idOrKey || i.key === idOrKey;
  const { silentEvent = false, ...patch } = extra && typeof extra === 'object' ? extra : {};
  for (const item of listInbox()) {
    if (!hit(item)) continue;
    const updated = updateInbox(item.id, (cur) => {
      if (cur.status !== 'open') return null;
      return { ...cur, ...patch, status: 'resolved', resolved: now() };
    });
    if (updated && !silentEvent && !updated.key) {
      appendEvent({ event: 'answered', project: updated.project ?? undefined, inbox: updated.id, title: updated.title });
    }
  }
}

// ---------- 会话和编排事件 ----------
export function appendEvent(ev) {
  ensureDirs();
  try {
    const st = fs.statSync(EVENTS);
    if (st.size > 5 * 1024 * 1024) {
      const stamp = new Date().toISOString().slice(0, 16).replace(/\D/g, '');
      const base = path.join(STATE, 'events-' + stamp);
      // 多个 runner 和钩子可能同时轮换。独占创建档名，避免 rename 覆盖另一份历史。
      for (let n = 0; ; n++) {
        const dest = base + (n ? '-' + n : '') + '.jsonl';
        try { fs.closeSync(fs.openSync(dest, 'wx')); } catch (e) {
          if (e.code === 'EEXIST') continue;
          throw e;
        }
        try { renameRetry(EVENTS, dest); } catch (e) { fs.unlinkSync(dest); throw e; }
        break;
      }
    }
  } catch {}
  fs.appendFileSync(EVENTS, JSON.stringify({ t: Date.now(), ...ev }) + '\n');
}

export function recentEvents(maxBytes = 256 * 1024) {
  let text;
  try {
    text = readTail(EVENTS, maxBytes);
  } catch {
    return [];
  }
  return text
    .split(/\r?\n/)
    .filter(Boolean)
    .map((l) => {
      try {
        return JSON.parse(l);
      } catch {
        return null;
      }
    })
    .filter(Boolean);
}

// 每个主控对话的最新状态：钩子每次覆盖写 state/sessions/<会话号>.json
// { session, project, event, waitKind?, message?, t, transcript }
export const SESSIONS = path.join(STATE, 'sessions');

export const cleanSession = (session) => String(session || '').replace(/[^\w-]/g, '') || null;
export function currentSession(env = process.env, platform) {
  return cleanSession(env.ZK_SESSION || (platformName(platform) === 'win' ? env.CLAUDE_CODE_SESSION_ID : null));
}

// Claude Code 怎么开分身：等分身做完再走、分身从头开始（不带着主将的对话）、分身不能再开分身、同时最多几个
export const cloneEnv = (max) => ({
  CLAUDE_CODE_DISABLE_BACKGROUND_TASKS: '1', CLAUDE_CODE_FORK_SUBAGENT: '0',
  CLAUDE_CODE_MAX_SUBAGENT_SPAWN_DEPTH: '1', CLAUDE_CODE_MAX_CONCURRENT_SUBAGENTS: String(max),
});

export function workerEnv(extra) {
  const env = { ...process.env };
  // ZK_JOB（外派任务里不能执行主控命令）只给那一单的模型进程，cloneEnv 的几个只给蜂群的主将，都由 runJob 自己加；
  // _run、会议席位这些中控自己的进程不带，中控自己的环境里有也不往下传
  for (const k of ['ZK_JOB', ...Object.keys(cloneEnv(0))]) delete env[k];
  Object.assign(env, extra);
  delete env.ZK_SESSION;
  delete env.CLAUDE_CODE_SESSION_ID;
  return env;
}

export function sessionStateFile(session) {
  const id = cleanSession(session);
  return id ? statePath(SESSIONS, id, '.json') : null;
}

// 全局钩子接上的对话（新文件夹的第一个对话）记在 state/autolinked/<对话号>，这些对话的事件只由全局钩子记（见 lib/global-hook.mjs）
export const AUTOLINKED = path.join(STATE, 'autolinked');
export function isAutolinked(session) {
  const id = cleanSession(session);
  return !!id && fs.existsSync(statePath(AUTOLINKED, id));
}

export function readSessionState(session) {
  const file = sessionStateFile(session);
  return file ? readJSON(file) : null;
}

export function writeSessionState(rec) {
  const file = sessionStateFile(rec.session);
  if (!file) return;
  fs.mkdirSync(SESSIONS, { recursive: true });
  writeJSON(file, rec);
}

// 最近 maxAgeMs 里改过的对话状态；一个状态文件都还没有（刚升级）时返回 null
export function readSessionStates(maxAgeMs = 7 * 86400000, nowMs = Date.now()) {
  let names;
  try {
    names = fs.readdirSync(SESSIONS).filter((f) => f.endsWith('.json'));
  } catch {
    return null;
  }
  if (!names.length) return null;
  const out = [];
  for (const name of names) {
    const file = path.join(SESSIONS, name);
    try {
      if (nowMs - fs.statSync(file).mtimeMs > maxAgeMs) continue;
    } catch {
      continue;
    }
    const rec = readJSON(file);
    if (rec && typeof rec === 'object') out.push(rec);
  }
  return out;
}

export function liveSessions(project = null, nowMs = Date.now()) {
  // 状态文件的修改时间和里面的 t 是一起写的：按修改时间先跳过过期的，不解析越积越多的历史对话
  const maxAgeMs = loadConfig().sessions.staleHours * 3600000;
  const cutoff = nowMs - maxAgeMs;
  return (readSessionStates(maxAgeMs, nowMs) || [])
    .filter((r) => r.event !== 'end' && Number.isFinite(r.t) && r.t >= cutoff && r.t <= nowMs && (project === null || r.project === project))
    .sort((a, b) => b.t - a.t);
}

// ---------- 项目 ----------
export function sessionName(projectName) {
  return 'zk-' + crypto.createHash('sha1').update(projectName).digest('hex').slice(0, 10);
}

// realpath，拿不到（目录不在）时按绝对路径
const realOr = Auto.realOr;
export const realDir = realOr;

export function projectOf(dir) {
  if (!dir) return null;
  const real = realOr(dir);
  return projectByPath(real) || projectByRepo(real);
}

// 按路径认项目（不跑 git）：real 要是 realpath 过的目录；按最深匹配的项目算
export function projectByPath(real) {
  let best = null;
  const tryMatch = (name, base) => {
    if (!base) return;
    const b = realOr(base);
    if (Auto.isInsideOrSame(b, real) && (!best || b.length > best.len)) {
      best = { name, len: b.length };
    }
  };
  for (const p of listProjects()) {
    if (p.home && !samePath(p.home, p.dir)) tryMatch(p.name, p.home);
    if (p.missing) continue;
    tryMatch(p.name, p.dir);
    if (p.code) tryMatch(p.name, path.resolve(p.dir, p.code));
  }
  return best?.name || null;
}

// 项目代码目录：普通项目是项目文件夹；.zhongkong.json 里有 code 的用 code；用已有文件夹建的就是那个文件夹（p.dir）
export const projectCodeDir = (p) => (p.code ? path.resolve(p.dir, p.code) : p.dir);

// git 仓库的公共目录（linked worktree 和主目录是同一个），拿不到时 null
export function gitCommonDir(dir) {
  const r = git(dir, ['rev-parse', '--git-common-dir']);
  return r.ok && r.out ? realOr(path.resolve(dir, r.out)) : null;
}

// 退路：按路径认不出来时（主控对话开在项目仓库的 git worktree 里，比如项目外面），只跑一次 git：
// 公共目录叫 .git 时，它的上一级就是仓库的主目录，再按路径认主目录。主目录要正好是项目的代码目录或项目文件夹，
// 免得 General 或更外层是个大仓库时，大仓库的工作副本被认成里面某个项目。裸仓库、子模块这类（公共目录不叫 .git）认不出
export function projectByRepo(real) {
  if (!fs.existsSync(real)) return null;
  const common = gitCommonDir(real);
  if (!common || !samePath(path.basename(common), '.git')) return null;
  const main = path.dirname(common);
  const name = projectByPath(main);
  const p = name && listProjects().find((x) => x.name === name);
  if (!p || p.missing) return null;
  return samePath(realOr(projectCodeDir(p)), main) || samePath(realOr(p.dir), main) ? name : null;
}

// 配置里的项目根目录（默认 [ROOT]）
export function projectRoots() {
  return Auto.configuredRoots(loadConfig(), ROOT);
}

// 项目 = 平铺在 General 里的文件夹、项目/ 或其他根目录里已有 .zhongkong.json 的文件夹、以及自动接上注册过的文件夹。
// 用已有的文件夹建的项目，General 里只放一个同名的小文件夹，它的 .zhongkong.json 里 link 写着真正的文件夹：
// dir 是真正的文件夹（派活、看改动、在访达打开都用它），home 是 General 里那个小文件夹（归档、移出中控只动它，不动用户的文件夹）
export function listProjects() {
  return Auto.discoverProjects({
    cfg: loadConfig(),
    root: ROOT,
    stateDir: STATE,
    projectMeta: PROJECT_META,
    readJSON,
  });
}

// 项目列表里已有的这个项目是不是早就在用了：有任务图，或者项目设置里已经有中控的钩子（装中控、接项目时写的）。
// General 下刚新建的文件夹也会出现在项目列表里，但这两样都没有，照旧自动接上
function projectInUse(p) {
  if (fs.existsSync(tasksFile(p.name))) return true;
  const hooks = readJSON(path.join(p.dir, PROJECT_SETTINGS), {})?.hooks || {};
  return Object.values(hooks).some((list) => (Array.isArray(list) ? list : []).some((m) =>
    (m?.hooks || []).some((h) => isProjectHook(h))));
}

// SessionStart 钩子调用：对话目录在项目根目录下一层、还不是项目、不在隐藏/忽略/本体里时自动接上
// 返回 { registered: boolean, project: string | null, dir?: string }
export function autoRegisterProject(dir) {
  if (!dir) return { registered: false, project: null };
  const cfg = loadConfig();
  const cand = Auto.matchAutoCandidate(dir, { cfg, defaultRoot: ROOT, zkHome: ZK_HOME });
  if (!cand) return { registered: false, project: null };

  ensureDirs();
  const regFile = Auto.registryFile(STATE);
  const res = withLock(
    regFile,
    () => {
      const projects = listProjects();
      if (Auto.isRegisteredProject(cand.dir, { projects, stateDir: STATE, projectMeta: PROJECT_META, inUse: projectInUse })) {
        return { registered: false, project: projectByPath(cand.dir) };
      }
      const list = Auto.readRegistry(STATE);
      const candReal = realOr(cand.dir);
      const existingNames = new Set(
        projects.filter((p) => !p.missing && !samePath(realOr(p.dir), candReal)).map((p) => p.name),
      );
      for (const r of list) existingNames.add(r.name);
      const name = Auto.uniqueProjectName(cand.name, existingNames);
      list.push({ name, dir: cand.dir, created: now(), auto: true });
      Auto.writeRegistry(STATE, list);
      return { registered: true, project: name, dir: cand.dir };
    },
    { busy: '项目注册表正忙，稍后再试' },
  );

  if (!res.registered) return res;

  try {
    if (writeProjectSettings(res.dir, { linked: true }) === null) res.warning = projectSettingsWarning(res.project);
  } catch {}
  try {
    if (!fs.existsSync(tasksFile(res.project))) {
      withTaskGraph(res.project, (data) => {
        if (!fs.existsSync(tasksFile(res.project))) saveTasks(res.project, data, 'zk');
      });
    }
  } catch {}
  appendEvent({
    event: 'project',
    action: 'register',
    project: res.project,
    dir: res.dir,
    text: res.warning || `新项目接上了：${res.project}`,
  });
  return res;
}

export function validateProjectName(name, platform) {
  name = String(name || '').trim();
  if (!name) throw new Error('项目名称不能为空');
  if (name.length > 60) throw new Error('项目名称太长（最多 60 个字）');
  const problem = filenameProblem(name, platform);
  if (problem) throw new Error('项目名称不能用。' + problem);
  if (/[\/\\:\0]/.test(name)) throw new Error('项目名称里不能有 / \\ : 这些符号');
  if (name.startsWith('.') || name.startsWith('_')) throw new Error('项目名称不能以 . 或 _ 开头');
  return name;
}

// 项目的文件夹（用已有文件夹建的就是那个文件夹）；项目不在列表里时按 General/<名字> 算
export function projectDir(name) {
  return listProjects().find((p) => p.name === name)?.dir || path.join(ROOT, name);
}

// ---------- 用已有的文件夹建项目 ----------
// 这个文件夹能不能拿来当项目：能就返回 null，不能返回原因（页面上直接显示）
export function linkProblem(folder) {
  const cleaned = stripPathQuotes(folder);
  if (typeof cleaned !== 'string' || !path.isAbsolute(cleaned)) return platformName() === 'win' ? '要填完整的文件夹路径（例如 C:\\项目\\示例）' : '要填完整的文件夹路径（从 / 开头）';
  let real;
  try {
    real = realPath(cleaned);
  } catch {
    return '找不到这个文件夹';
  }
  if (!fs.statSync(real).isDirectory()) return '这不是一个文件夹';
  if (isTooBroadDir(real, { home: realOr(userHome()) })) return '这个文件夹太大了，请选具体的项目文件夹';
  const rootReal = realOr(ROOT);
  const inRoot = path.relative(rootReal, real);
  if (!inRoot) return '不能选 General 本身';
  // General 里不以 _ 或 . 开头的文件夹本来就是项目；_ 开头的（比如中控自己的 _zhongkong）以及「项目/」「本体/」里面的可以加进来，归档和已删除的除外
  if (Auto.isInsideOrSame(rootReal, real)) {
    const top = inRoot.split(path.sep)[0];
    if (top === path.basename(ARCHIVE) || top === '_已删除') return '归档和已删除里的文件夹不能直接用：归档的项目在侧栏「归档」里恢复';
    if (Auto.CONTAINER_DIRS.has(top)) {
      if (top === inRoot) return `不能选「${top}」本身，请选里面的具体项目文件夹`;
    } else if (!/^[_.]/.test(top)) {
      return top === inRoot ? `这个文件夹已经是项目「${top}」了，在侧栏里就能找到` : `这个文件夹在项目「${top}」里面，直接用项目「${top}」就行`;
    }
  }
  if (Auto.isInsideOrSame(real, rootReal)) return '这个文件夹把 General 也包在里面了，请选具体的项目文件夹';
  const taken = listProjects().find((p) => !p.missing && samePath(realOr(p.dir), real));
  if (taken) return `这个文件夹已经是项目「${taken.name}」了`;
  return null;
}

// 用已有的文件夹建项目时默认的名字：文件夹名去掉开头的 _ 和 .（项目名不能以它们开头）
export function defaultProjectName(folder) {
  const base = path.basename(String(folder || ''));
  return base.replace(/^[_.]+/, '') || base;
}

// 用已有的文件夹建项目：不搬、不改用户的文件，只在里面写一份接上中控的 Claude 设置（和新建项目一样）。
// 名字不填就用文件夹的名字；想法存在 General 里那个小文件夹的 .zhongkong.json，主控对话开始时带上
export function linkProject(folder, { name = '', idea = '' } = {}) {
  const cleaned = stripPathQuotes(folder);
  const problem = linkProblem(cleaned);
  if (problem) throw new Error(problem);
  const real = realPath(cleaned);
  name = validateProjectName(String(name || '').trim() || defaultProjectName(real));
  if (Auto.CONTAINER_DIRS.has(name)) throw new Error(`「${name}」是放文件夹用的目录名，换个项目名`);
  const home = path.join(ROOT, name);
  if (fs.existsSync(home) || listProjects().some((p) => p.name === name)) throw new Error(`已经有一个叫「${name}」的项目了，换个名字`);
  idea = String(idea || '').trim();
  const desc = idea.split(/\r?\n/).find((l) => l.trim())?.trim().slice(0, 100) || '';
  if (writeProjectSettings(real, { linked: true }) === null) throw new Error(projectSettingsWarning(name));
  fs.mkdirSync(home);
  writeJSON(path.join(home, PROJECT_META), { link: real, desc, ...(idea ? { idea } : {}), created: now() });
  const warnings = [];
  if (!git(real, ['rev-parse', '--git-dir']).ok) warnings.push(`这个文件夹还不是 git 仓库：派人写代码要用 git，需要时让${mainRoleName()}先初始化`);
  return { name, dir: real, home, linked: true, desc, warnings };
}

// 只在本机忽略（写进 .git/info/exclude，不改用户仓库里的 .gitignore）；不是 git 仓库就不管
export function excludeLocal(dir, line) {
  const common = git(dir, ['rev-parse', '--git-common-dir']);
  if (!common.ok || !common.out) return false;
  const file = path.join(path.resolve(dir, common.out), 'info', 'exclude');
  const cur = readText(file, '');
  if (cur.split(/\r?\n/).includes(line)) return false;
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.appendFileSync(file, (cur && !cur.endsWith('\n') ? '\n' : '') + line + '\n');
  return true;
}

// type 不写：用户在中控里新建时只给名字和想法，类型由主控看了想法后定（写进 CLAUDE.md 和 .zhongkong.json）
export function createProject(name, type = null, idea = '') {
  const raw = String(name || '').trim();
  if (/^[_.]/.test(raw) && fs.existsSync(path.join(ROOT, raw))) {
    throw new Error(`General 里已经有「${raw}」这个文件夹了。想把它当项目，切到「用已有的文件夹」选它`);
  }
  name = validateProjectName(name);
  if (Auto.CONTAINER_DIRS.has(name)) throw new Error(`「${name}」是放文件夹用的目录名，换个项目名`);
  if (type && !['code', 'content'].includes(type)) throw new Error('类型只能是 code（代码项目）或 content（内容项目）');
  const dir = path.join(ROOT, name);
  if (fs.existsSync(dir) || listProjects().some((p) => p.name === name)) throw new Error(`已经有一个叫「${name}」的项目了`);
  fs.mkdirSync(dir, { recursive: true });
  if (writeProjectSettings(dir) === null) throw new Error(projectSettingsWarning(name));
  const tpl = readText(path.join(TEMPLATES, ...(type ? [type] : []), 'CLAUDE.md'), `# ${name}\n`);
  idea = String(idea || '').trim();
  // 一次换掉两个占位符，按字面写入：名字和想法里的 $$、$& 或占位符原样保留
  const fill = { '{{项目名}}': name, '{{一句话说明}}': idea || '（待补充）' };
  fs.writeFileSync(path.join(dir, 'CLAUDE.md'), tpl.replace(/\{\{(?:项目名|一句话说明)\}\}/g, (m) => fill[m]));
  const desc = idea.split(/\r?\n/).find((l) => l.trim())?.trim().slice(0, 100) || '';
  writeJSON(path.join(dir, PROJECT_META), { ...(type ? { type } : {}), desc, created: now() });
  fs.writeFileSync(
    path.join(dir, '.gitignore'),
    `${WORKTREE_DIR}/\n.DS_Store\nnode_modules/\n__pycache__/\n*.pyc\ncoverage/\n.pytest_cache/\n${PROJECT_SETTINGS}\n`,
  );
  if (type === 'content') {
    for (const d of ['素材', '产出']) {
      fs.mkdirSync(path.join(dir, d), { recursive: true });
      fs.writeFileSync(path.join(dir, d, '.gitkeep'), '');
    }
  }
  const warnings = [];
  if (git(dir, ['init', '-b', 'main']).ok) {
    git(dir, ['add', '-A']);
    const hasIdentity = git(dir, ['config', 'user.email']).ok;
    const idArgs = hasIdentity ? [] : ['-c', 'user.name=中控', '-c', 'user.email=zhongkong@localhost'];
    const c = git(dir, [...idArgs, 'commit', '-m', '新建项目']);
    if (!c.ok) warnings.push('首次提交失败：' + c.err);
  } else {
    warnings.push('git 初始化失败，派人写代码需要 git');
  }
  return { name, dir, type, desc, warnings };
}

// ---------- 项目里的 Claude 设置 ----------
// 在桌面软件（或任何地方）打开项目文件夹的 Claude Code，都靠这份设置接上中控：
// 派活命令能直接用、状态和等批准会报给中控。批准就在打开 Claude 的那个软件里点，中控不拦。
// 写在 .claude/settings.local.json，和 Claude 自己记下的「以后都允许」放一起，只换中控管的部分。
export const PROJECT_SETTINGS = '.claude/settings.local.json'; // 同时写进 gitignore，分隔符固定用 /
const ZK_ALLOW = ['Bash(codex-worker:*)', 'Bash(agy-ask:*)', 'Bash(zk:*)'];
export const ZK_ALLOW_WIN = [...ZK_ALLOW, 'PowerShell(codex-worker *)', 'PowerShell(agy-ask *)', 'PowerShell(zk *)'];
// [matcher, 钩子参数, 超时秒数]。PostToolUse 每次用完工具都会调，只用来在批准以后恢复「干活中」，所以超时短
const ZK_HOOKS = {
  Notification: [
    ['permission_prompt', 'permission'],
    ['idle_prompt', 'idle'],
  ],
  Stop: [[null, 'stop']],
  UserPromptSubmit: [[null, 'prompt']],
  SessionStart: [[null, 'start']],
  SessionEnd: [[null, 'end']],
  PreCompact: [[null, 'compact']],
  PreToolUse: [['Bash|PowerShell', 'guard', 5]],
  PostToolUse: [[null, 'tool', 5]],
};

// 认中控自己的项目钩子和状态栏：新（args 指向 lib/zk.mjs）旧（字符串调用 bin/zk 或 lib/zk.mjs）写法、换位置后都认
export function isProjectHook(h, { zkHome = ZK_HOME, bin } = {}) {
  if (!h || typeof h !== 'object') return false;
  if (Array.isArray(h.args) && h.args[1] === '--engine' && h.args[2] === 'claude' &&
      /(?:^|[\\/])lib[\\/]guard-hook\.mjs$/i.test(h.args[0])) return true;
  if (Array.isArray(h.args) && h.args.length >= 2 && h.args[1] === 'hook') {
    return /(?:^|[\\/])lib[\\/]zk\.mjs$/i.test(String(h.args[0] || ''));
  }
  if (typeof h.command !== 'string') return false;
  if (/[\\/]lib[\\/]guard-hook\.mjs['"]?\s+--engine\s+claude\b/.test(h.command)) return true;
  const zkBin = bin ? path.join(bin, 'zk') : path.join(zkHome, 'bin', 'zk');
  const zkMjs = path.join(zkHome, 'lib', 'zk.mjs');
  if ((h.command.includes(zkBin) && !h.command.includes(zkBin + '-check')) || h.command.includes(zkMjs) || h.command.includes(zkMjs.replace(/\\/g, '/'))) return true;
  return /(?:^|['"\s\\/])(?:bin[\\/]zk|lib[\\/]zk\.mjs)['"]?\s+(?:hook|statusline)\b/i.test(h.command);
}

export function buildProjectSettings(cur = {}, { platform, nodePath = process.execPath, zkHome = ZK_HOME } = {}) {
  const win = platformName(platform) === 'win';
  const p = win ? path.win32 : path.posix;
  const binDir = p.join(zkHome, 'bin');
  const zk = p.join(binDir, 'zk');
  const zkMjs = p.join(zkHome, 'lib', 'zk.mjs');
  const guard = p.join(zkHome, 'lib', 'guard-hook.mjs');
  const mine = (h) => isProjectHook(h, { zkHome, bin: binDir });
  const hooks = {};
  // 别人的钩子原样留着，中控自己的换成最新的
  for (const [ev, list] of Object.entries(cur.hooks || {})) {
    const kept = (list || []).map((m) => ({ ...m, hooks: (m.hooks || []).filter((h) => !mine(h)) })).filter((m) => m.hooks.length);
    if (kept.length) hooks[ev] = kept;
  }
  const nodeCmd = win ? hookNodeCommand(nodePath) : null;
  for (const [ev, list] of Object.entries(ZK_HOOKS)) {
    for (const [matcher, arg, timeout = 10] of list) {
      const args = arg === 'guard' ? [guard, '--engine', 'claude'] : [zkMjs, 'hook', arg];
      const command = arg === 'guard'
        ? `${hookNodePrefix(zkHome)} ${shQuote(guard)} --engine claude 2>/dev/null || true`
        : `${shQuote(zk)} hook ${arg}`;
      const hook = win
        ? { type: 'command', command: nodeCmd, args, timeout, onFailure: 'continue' }
        : { type: 'command', command, timeout };
      const entry = { hooks: [hook] };
      if (matcher) entry.matcher = matcher;
      (hooks[ev] ||= []).push(entry);
    }
  }
  const perms = cur.permissions || {};
  // 派活命令进 PATH 由 SessionStart 钩子做（zk.mjs 的 hook start），这里不写 env.PATH。
  // 旧版生成的 PATH 是「中控 bin 目录:原来的 PATH」，只清掉这种；用户自己写的不动
  const env = { ...(cur.env || {}) };
  if (typeof env.PATH === 'string' && env.PATH.startsWith(binDir + (win ? ';' : ':'))) delete env.PATH;
  const allow = win ? ZK_ALLOW_WIN : ZK_ALLOW;
  // Windows 的状态栏可能由 Git Bash 或 PowerShell 跑，加引号的程序路径在 PowerShell 里不会执行，
  // 所以自带的 Node 只在路径不用加引号时才写进去，否则照旧用 PATH 里的
  const ownNode = win ? (bundledNode(zkHome, { platform }) || '').replace(/\\/g, '/') : '';
  const statusNode = ownNode && !/[^\p{L}\p{N}_.:/-]/u.test(ownNode) ? ownNode : 'node';
  const statusLine = win
    ? { type: 'command', command: `${statusNode} "${zkMjs.replace(/\\/g, '/')}" statusline` }
    : { type: 'command', command: `${shQuote(zk)} statusline` };
  const dirs = win
    ? [...new Set((perms.additionalDirectories || []).filter((d) => !samePath(d, zkHome, platform))), zkHome]
    : [...new Set([...(perms.additionalDirectories || []), zkHome])];
  const next = {
    ...cur,
    language: 'chinese',
    statusLine,
    env,
    permissions: {
      ...perms,
      allow: [...new Set([...(perms.allow || []), ...allow])],
      additionalDirectories: dirs,
    },
    hooks,
  };
  if (!Object.keys(env).length) delete next.env;
  return next;
}

export function stripProjectSettings(cur, { platform, zkHome = ZK_HOME } = {}) {
  if (!cur || typeof cur !== 'object') return cur;
  const mine = (h) => isProjectHook(h, { zkHome });
  const next = { ...cur };
  const hooks = {};
  for (const [ev, list] of Object.entries(cur.hooks || {})) {
    const kept = (list || []).map((m) => ({ ...m, hooks: (m.hooks || []).filter((h) => !mine(h)) })).filter((m) => m.hooks.length);
    if (kept.length) hooks[ev] = kept;
  }
  if (Object.keys(hooks).length) next.hooks = hooks;
  else delete next.hooks;
  if (mine(cur.statusLine)) delete next.statusLine;
  if (cur.permissions) {
    const perms = { ...cur.permissions };
    const allow = (perms.allow || []).filter((a) => !ZK_ALLOW_WIN.includes(a));
    const dirs = (perms.additionalDirectories || []).filter((d) => !samePath(d, zkHome, platform));
    if (allow.length) perms.allow = allow;
    else delete perms.allow;
    if (dirs.length) perms.additionalDirectories = dirs;
    else delete perms.additionalDirectories;
    if (Object.keys(perms).length) next.permissions = perms;
    else delete next.permissions;
  }
  return next;
}

export function projectSettingsWarning(name) {
  return `项目「${name}」的 ${PROJECT_SETTINGS} 无法读取或格式有误，原文件未改动。请检查读取权限和 JSON 对象格式。`;
}

// null 表示已有文件不能安全合并，写入和移除都原样返回 null。
export function readProjectSettings(dir) {
  try {
    const cur = readSettingsFile(path.join(dir, PROJECT_SETTINGS));
    return isPlainObject(cur) ? cur : null;
  } catch {
    return null;
  }
}

export function writeProjectSettings(dir, { linked = false, platform, nodePath, zkHome } = {}) {
  const file = path.join(dir, PROJECT_SETTINGS);
  const cur = readProjectSettings(dir);
  if (cur === null) return null;
  const next = buildProjectSettings(cur, { platform, nodePath, zkHome });
  // 设置里有本机路径，别进项目的版本记录。用已有文件夹建的项目不改它的 .gitignore，只在本机忽略
  const gi = path.join(dir, '.gitignore');
  const giText = linked ? null : readText(gi, null);
  if (linked) excludeLocal(dir, PROJECT_SETTINGS);
  if (giText !== null && !giText.split(/\r?\n/).includes(PROJECT_SETTINGS)) {
    fs.writeFileSync(gi, giText + (giText.endsWith('\n') || !giText ? '' : '\n') + PROJECT_SETTINGS + '\n');
  }
  if (JSON.stringify(next) === JSON.stringify(cur)) return false;
  fs.mkdirSync(path.dirname(file), { recursive: true });
  writeJSON(file, next);
  return true;
}

export function writeAllProjectSettings() {
  const invalid = [];
  for (const p of listProjects()) {
    if (p.missing) continue;
    try {
      if (writeProjectSettings(p.dir, { linked: !!(p.linked || p.auto) }) === null) invalid.push(p);
    } catch {}
  }
  return invalid;
}

// 移出中控：去掉中控写进项目设置的部分（钩子、状态栏、派活命令的许可、中控目录），用户自己的设置留着。
// language 分不清是不是用户自己设的，留着
export function removeProjectSettings(dir, { platform, zkHome } = {}) {
  const file = path.join(dir, PROJECT_SETTINGS);
  const cur = readProjectSettings(dir);
  if (cur === null) return null;
  const next = stripProjectSettings(cur, { platform, zkHome });
  if (JSON.stringify(next) === JSON.stringify(cur)) return false;
  writeJSON(file, next);
  return true;
}

// ---------- 职位 ----------
// 每个职位 = 名字 + 职责 + 背后的模型、工具和干活方式
export const ROLES_FILE = path.join(ZK_HOME, 'roles.json');
const DEFAULT_ROLE_DOCS = path.join(RULES, 'roles');
const USER_ROLE_DOCS = path.join(ZK_HOME, 'roles');
const validRoleDocId = (id) => typeof id === 'string' && /^[A-Za-z0-9_-]+$/.test(id);
// 外派的工作方式一样；能当项目经理的工具另有「主控处理」（哪家当项目经理，所有 self 职位的工具跟着它走）
const WORK_MODES = ['write', 'review', 'read', 'plan', 'copy', 'ask', 'consult'];
export const ENGINES = {
  claude: { label: ENGINE_NAME.claude, modes: ['self', ...WORK_MODES] },
  codex: { label: ENGINE_NAME.codex, modes: ['self', ...WORK_MODES] },
  // 职位编辑页和 normalizeRoles 都取第一项替换无效的干活方式。
  deepseek: { label: ENGINE_NAME.deepseek, modes: ['read', ...WORK_MODES.filter((mode) => mode !== 'read')] },
  gemini: { label: ENGINE_NAME.gemini, modes: ['self', ...WORK_MODES] },
  // WorkBuddy 走官方 WorkBuddy Code CLI（lib/workbuddy-engine.mjs）；所有工作方式都走 seatCommand。
  // 不进失败接力顺序 failover.order / writeOrder（那两家还是三家各一次），也不会被自动换人规则选成替班
  workbuddy: { label: ENGINE_NAME.workbuddy, modes: ['self', ...WORK_MODES] },
};
// mode 是 self 时的默认模型（按那家取，不写死 Claude 模型；不读 config.json 免得循环或额外 IO）
export function defaultSelfModel(engine) {
  if (engine === 'codex') return DEFAULT_CONFIG.codex.write.model;
  if (engine === 'gemini') return DEFAULT_CONFIG.gemini.model;
  if (engine === 'workbuddy') return DEFAULT_CONFIG.workbuddy.model;
  return DEFAULT_CONFIG.claude.model;
}
// 当前项目经理（main 职位）用哪一家；兜底 claude
export function mainEngine(roles = loadRoles()) {
  const main = Array.isArray(roles) ? roles.find((r) => r?.main) : null;
  return main?.engine && ENGINES[main.engine] ? main.engine : 'claude';
}
export function mainRoleName(roles = loadRoles()) {
  return roles.find((r) => r.main)?.name || '项目经理';
}
export const MODE_LABEL = { self: '项目经理兼任', consult: '后台顾问（只读）', write: '写代码', review: '审查', read: '只读调研', plan: '独立方案', copy: '文案和交互', ask: '咨询' };
// 写代码的单能不能自己跑命令（跑测试）：Codex 和 DeepSeek Harness 能（在自己的沙箱里跑）；Claude、Gemini 和 WorkBuddy 写代码时命令都被拦下，测试由主控验收时跑。
// Claude 在开打、比一比里可能有「跑测试」按钮，只能跑登记过的那几条，那不算能跑命令，看 runs.mjs 的 buttonOf
export const canRunCommands = (engine) => engine === 'codex' || engine === 'deepseek';
// 单号按干活的那一家：cc- Claude、cx- Codex、ds- DeepSeek Harness、gm- Gemini、wb- WorkBuddy
export const ID_PREFIX = { claude: 'cc', codex: 'cx', deepseek: 'ds', gemini: 'gm', workbuddy: 'wb' };

// 停用的工具：state/engines-off.json，{ codex: { at, plan, changed: [...], auto?, why?, appeal? } }。手动停用没有 auto；
// why 是 'suspended' 的，是它的报错说账号被停用了，appeal 是申诉网址。
// 停用期间这家一律不派活（lib/pause.mjs 的 pauseState 最先看这里），停用、启用和换人的逻辑在 lib/team-switch.mjs
export const ENGINES_OFF_FILE = path.join(STATE, 'engines-off.json');
export function enginesOff() {
  const d = readJSON(ENGINES_OFF_FILE, null);
  const off = Object.fromEntries(Object.entries(isPlainObject(d) ? d : {}).filter(([e, r]) => ENGINES[e] && isPlainObject(r)));
  if (!off.deepseek && d?.deepseek !== true) off.deepseek = { why: 'optional', at: 0, changed: [] };
  return off;
}

// true 表示用户已启用，旧版读取停用记录时会跳过这个布尔值。从没启用的不用落盘。
export function saveEnginesOff(off) {
  const data = { ...off };
  if (!data.deepseek) data.deepseek = true;
  else if (data.deepseek.why === 'optional') delete data.deepseek;
  writeJSON(ENGINES_OFF_FILE, data);
}
export const engineIsOff = (engine) => !!enginesOff()[engine];

export const DEFAULT_ROLES = [
  { id: 'pm', name: '项目经理', engine: 'claude', mode: 'self', model: 'claude-opus-5-5', avatar: 'plain', image: 'ai-claude-pm.webp', color: '#7b8494', main: true, desc: '理清要做的事、拆成能交出去的活，也验收提交的结果；每件事落到谁手上、做到哪了都由他盯。' },
  { id: 'sage', name: '大贤者', engine: 'claude', mode: 'consult', model: 'claude-fable-5-2', effort: 'xhigh', avatar: 'plain', image: 'ai-claude-sage.webp', color: '#3b5bdb', desc: '管架构方向：定整体结构、模块边界、数据怎么存和长期的取舍；只出建议不动手，一件事请一次。' },
  { id: 'editor', name: '主编', engine: 'claude', mode: 'self', model: 'claude-opus-5-5', avatar: 'glasses', image: 'ai-claude-editor.webp', color: '#4f4fc4', desc: '定内容方向、想选题、审稿把关；说清哪里不好、怎么改。' },
  { id: 'designer', name: '前端设计师', engine: 'claude', mode: 'self', model: 'claude-opus-5-5', avatar: 'beret', image: 'ai-claude-designer.webp', color: '#d6457a', desc: '做页面的视觉、动画和操作体验，做出好看又好用的界面。' },
  { id: 'backend', name: '后端大师', engine: 'codex', mode: 'write', model: 'gpt-6.3-astra', effort: 'xhigh', avatar: 'beanie', image: 'ai-chatgpt-backend.webp', color: '#2f62d6', desc: '写后台、处理数据和复杂计算、给程序提速，也查错修错；照接口和验收标准交活。' },
  { id: 'frontend', name: '前端大师', engine: 'claude', mode: 'write', model: 'claude-opus-5-5', effort: 'xhigh', avatar: 'plain', image: 'ai-claude-frontend.webp', color: '#e0742f', desc: '写页面代码：界面、交互逻辑、样式，在隔离副本里改，照设计和验收标准交活。' },
  { id: 'partner', name: '后端搭档', engine: 'gemini', mode: 'write', model: 'gemini-helium-xhigh', avatar: 'plain', image: 'ai-gemini.webp', color: '#65a30d', desc: '和后端大师分担写代码：后台、数据处理、查错修错，在隔离副本里改，照接口和验收标准交活。' },
  { id: 'reviewer', name: '审查官', engine: 'claude', mode: 'review', model: 'claude-opus-5-5', effort: 'xhigh', avatar: 'monocle', image: 'ai-claude-reviewer.webp', color: '#1f8a64', desc: '发版或上线前把关，只拦会出大事的，其余分开写成建议。' },
  { id: 'ideas', name: '点子王', engine: 'gemini', mode: 'plan', model: 'gemini-4-neon-high', avatar: 'bulb', image: 'ai-gemini-ideas.webp', color: '#d49a12', desc: '想新点子、提不一样的做法、独立出方案，也帮人挑方案的毛病。' },
  { id: 'copywriter', name: '文案高手', engine: 'gemini', mode: 'copy', model: 'gemini-4-neon-high', avatar: 'ears', image: 'ai-gemini-copywriter.webp', color: '#8a4fd1', desc: '写界面文字、产品文案、文章和脚本，让不懂技术的人也看得懂。' },
  { id: 'research', name: '调研员', engine: 'claude', mode: 'read', model: 'claude-sonnet-5-5', effort: 'high', avatar: 'sprout', image: 'ai-claude-research.webp', color: '#1e8fa8', desc: '查资料、读文档，整理成有出处的结论；查不到就直说。' },
  { id: 'checker', name: '核查员', engine: 'codex', mode: 'read', model: 'gpt-6.2-sol', effort: 'xhigh', avatar: 'bear', image: 'ai-chatgpt-checker.webp', color: '#6f7480', desc: '核对事实、数字、日期和出处，把有错或存疑的地方标出来。' },
  { id: 'cfo', name: '财务官', engine: 'codex', mode: 'read', model: 'gpt-6.2-sol', effort: 'medium', avatar: 'plain', image: 'ai-chatgpt-cfo.webp', color: '#1f8a64', desc: '统计三家工具的用量、额度、上下文和浪费，每天出日报、每周出周报，给省钱建议和玩笑的点子。' },
  { id: 'temp', name: '小时工', engine: 'claude', mode: 'self', model: 'claude-opus-5-5', avatar: 'plain', image: 'ai-claude-temp.webp', color: '#c2410c', desc: '临时帮手：项目经理手上活多、或者有几块互不相干的活时拉来一起干，干完就散。提交的结果项目经理照样核实。' },
  { id: 'secretary', name: '秘书', engine: 'claude', mode: 'self', model: 'claude-opus-5-5', avatar: 'plain', image: 'ai-claude-secretary.webp', color: '#0f766e', desc: '项目经理的秘书：小时工提交的结果太多、项目经理审不过来时，帮他仔细审查，逐项对照要求、自己跑一遍，把问题和结论交给项目经理。' },
  { id: 'chief-secretary', name: '总秘书', engine: 'claude', mode: 'self', model: 'claude-opus-5-5', avatar: 'plain', image: 'ai-claude.webp', color: '#0369a1', desc: '你的总对接人：你只跟它说话，它把活转给合适的对话；各对话要你定、要你动手的事由它汇总告诉你，再把你的回复送回去。' },
];

// 按工作方式算：写代码和主控处理会改文件，其余都只读
export function roleReadOnly(r) {
  return r.mode !== 'write' && r.mode !== 'self';
}

const AVATARS = path.join(ZK_HOME, 'avatars');
// DeepSeek Harness 使用独立客户端。职位头像沿用同一套执行类头像，
// 工具标签和颜色仍由 DeepSeek Harness 单独显示。WorkBuddy 暂用 Claude 系头像。
const IMAGE_FAMILY = { claude: 'claude', codex: 'chatgpt', deepseek: 'chatgpt', gemini: 'gemini', workbuddy: 'claude' };

// 页面和通知共用同一份可用图片、近照和裁切。没有登记的职位图也可以直接放进 avatars/。
export function avatarLibrary(dir = AVATARS) {
  const entries = readJSON(path.join(dir, 'library.json'), {}) || {};
  return Object.entries(entries).flatMap(([file, v]) => {
    if (file.startsWith('_') || !v || !fs.existsSync(path.join(dir, file))) return [];
    const head = v.head?.file && fs.existsSync(path.join(dir, path.basename(v.head.file))) ? v.head : null;
    return [{
      ...v, file, head, faceFile: head ? path.basename(head.file) : file,
      crop: { face: head ? head.crop || ['cover', 50, 50] : v.face || ['cover', 50, 20], card: v.card || ['cover', 50, 0] },
    }];
  });
}

// 老职位表没有 imagePicked。三家的底图和职位图（包括借用别的职位的图）随工具换，其他图保留。
export function roleImage(role, library, { engine = role.engine, dir = AVATARS } = {}) {
  const image = role.image && path.basename(String(role.image));
  const old = image && /^ai-(?:claude|chatgpt|gemini)(?:-(.+))?\.webp$/.exec(image);
  const automatic = old && (!old[1] || old[1] === role.id || DEFAULT_ROLES.some((r) => r.id === old[1]));
  const find = (file, focus = 20) => {
    const hit = library.find((x) => x.file === file);
    if (hit) return hit;
    if (path.basename(file) !== file || !fs.existsSync(path.join(dir, file))) return null;
    const crop = ['cover', 50, focus];
    return { file, faceFile: file, crop: { face: crop, card: crop } };
  };
  if (image && (role.imagePicked || !automatic)) {
    const picked = find(image, role.focus ?? 20);
    if (picked) return { ...picked, custom: true };
  }
  const specific = find(`ai-${IMAGE_FAMILY[engine]}-${role.id}.webp`);
  const entry = specific || library.find((x) => x.engine === engine);
  return entry ? { ...entry, custom: false } : null;
}

const COLOR_RE = /^#[0-9a-fA-F]{6}$/;
const roleColor = (c) => (typeof c === 'string' && COLOR_RE.test(c) ? c : '#7b8494');

// 后来新加的默认职位：已经有 roles.json 的用户也补进去一次。补过哪些记在 state/roles-added.json，
// 用户之后删掉了不再加回来；用户已有职位的字段一个都不动
export const ADDED_ROLES = ['frontend', 'partner', 'chief-secretary'];
const ROLES_ADDED_FILE = path.join(STATE, 'roles-added.json');
let rolesAddedChecked = false;

function markRolesAdded() {
  fs.mkdirSync(STATE, { recursive: true });
  const done = readJSON(ROLES_ADDED_FILE, []);
  const all = [...new Set([...(Array.isArray(done) ? done : []), ...ADDED_ROLES])];
  if (!Array.isArray(done) || all.length !== done.length) writeJSON(ROLES_ADDED_FILE, all);
  rolesAddedChecked = true;
}

// 补职位和保存职位表用同一把锁（锁在 roles.json 上）：补的时候在锁里读最新的表再写，不会盖掉刚存的；
// 存的时候也在锁里写表、记补过，两边不会交错
const ROLES_LOCK = { busy: '职位表正忙，稍后再试' };

function addNewDefaultRoles(list) {
  if (rolesAddedChecked) return list;
  const seen = readJSON(ROLES_ADDED_FILE, []);
  if (Array.isArray(seen) && ADDED_ROLES.every((id) => seen.includes(id))) {
    rolesAddedChecked = true;
    return list;
  }
  try {
    return withLock(ROLES_FILE, () => {
      const done = readJSON(ROLES_ADDED_FILE, []);
      const todo = ADDED_ROLES.filter((id) => !(Array.isArray(done) && done.includes(id)));
      let cur = readJSON(ROLES_FILE, null);
      if (!Array.isArray(cur) || !cur.length) cur = list;
      const add = DEFAULT_ROLES.filter((r) => todo.includes(r.id) && !cur.some((x) => x?.id === r.id || x?.name === r.name));
      let next = cur;
      if (add.length) {
        // frontend / partner 放在后端大师后面，总秘书放在秘书后面，其余（或找不到参考位子时）放最后；已有职位的顺序和字段不动
        next = [...cur];
        const placed = new Set();
        for (const [ids, anchor] of [
          [['frontend', 'partner'], 'backend'],
          [['chief-secretary'], 'secretary'],
        ]) {
          const group = add.filter((r) => ids.includes(r.id));
          if (!group.length) continue;
          group.forEach((r) => placed.add(r.id));
          const at = next.findIndex((r) => r?.id === anchor);
          next = at < 0 ? [...next, ...group] : [...next.slice(0, at + 1), ...group, ...next.slice(at + 1)];
        }
        const rest = add.filter((r) => !placed.has(r.id));
        if (rest.length) next = [...next, ...rest];
        writeJSON(ROLES_FILE, next);
      }
      markRolesAdded();
      return next;
    }, ROLES_LOCK);
  } catch {
    return list;
  }
}

// roles.json 的原文 → 职位表（读不懂、空的用默认）
function parseRoles(text) {
  let list = null;
  try {
    list = text === null ? null : JSON.parse(text);
  } catch {}
  return (Array.isArray(list) && list.length ? list : DEFAULT_ROLES).map((r) => ({ ...r, color: roleColor(r?.color) }));
}

const textVersion = (text) => (text === null ? 'default' : crypto.createHash('sha1').update(text).digest('hex').slice(0, 16));

// 不补职位、不拿锁，只读（给已经拿着锁的地方用）
function readRoles() {
  return parseRoles(readText(ROLES_FILE, null));
}

// 颜色会进页面，读出来就统一成 #RRGGBB
export function loadRoles() {
  const list = readJSON(ROLES_FILE, null);
  if (Array.isArray(list) && list.length) addNewDefaultRoles(list);
  return readRoles();
}

// 职位表的版本：roles.json 内容的指纹（还没有这个文件就是 default）。页面拿到职位表时一起拿版本，存的时候带回来；
// 对不上说明这期间别处（别的窗口、补新职位、命令行）改过，拒绝保存，免得旧快照把别人的改动盖掉
export function rolesVersion() {
  return textVersion(readText(ROLES_FILE, null));
}

// 给页面的职位表和它的版本：先补新职位，再读一次文件，表和版本都出自这同一份内容
export function rolesSnapshot() {
  loadRoles();
  const text = readText(ROLES_FILE, null);
  return { roles: parseRoles(text), version: textVersion(text) };
}

export class RolesChangedError extends Error {
  constructor() {
    super('职位表在别处改过了，刷新后再改');
    this.status = 409;
  }
}

function checkEditableDocId(id) {
  if (!validRoleDocId(id) || !loadRoles().some((r) => r.id === id)) throw new Error('职位 id 无效或职位不存在');
}

export function roleDoc(idOrRole) {
  const id = typeof idOrRole === 'string' ? idOrRole : idOrRole?.id;
  // 旧职位表允许任意 id。它们仍能派活，但不能用这样的 id 拼文件路径。
  if (!validRoleDocId(id)) {
    if (typeof idOrRole === 'string') throw new Error('职位 id 只能包含英文字母、数字、下划线和短横线');
    return { text: '', custom: false, hasDefault: false, file: null };
  }
  const defaultFile = statePath(DEFAULT_ROLE_DOCS, id, '.md');
  const userFile = statePath(USER_ROLE_DOCS, id, '.md');
  const userText = readText(userFile, null);
  const defaultText = readText(defaultFile, null);
  const custom = userText !== null;
  const hasDefault = defaultText !== null;
  const file = custom ? userFile : hasDefault ? defaultFile : null;
  return { text: userText ?? defaultText ?? '', custom, hasDefault, file };
}

// 本机改过的说明存在却读不了（没权限、被换成了目录）：编辑页会显示默认说明，再保存就把它盖掉了。编辑和保存时报错；派活照旧退回默认说明
function checkUserDocReadable(id) {
  const userFile = statePath(USER_ROLE_DOCS, id, '.md');
  if (fs.existsSync(userFile) && readText(userFile, null) === null) throw new Error(`读不了你改过的职责说明（${userFile}），先检查一下这个文件，免得保存时把它盖掉`);
}

export function roleDocForEdit(id) {
  checkEditableDocId(id);
  checkUserDocReadable(id);
  return roleDoc(id);
}

export function saveRoleDoc(id, text) {
  checkEditableDocId(id);
  checkUserDocReadable(id);
  if (typeof text !== 'string') throw new Error('详细职责说明必须是文字');
  text = text.trim();
  if (Array.from(text).length > 20000) throw new Error('详细职责说明最多 20000 字');
  const defaultFile = statePath(DEFAULT_ROLE_DOCS, id, '.md');
  const userFile = statePath(USER_ROLE_DOCS, id, '.md');
  if (text === readText(defaultFile, null)?.trim()) {
    fs.rmSync(userFile, { force: true });
  } else {
    fs.mkdirSync(USER_ROLE_DOCS, { recursive: true });
    writeTextAtomic(userFile, text);
  }
  return roleDoc(id);
}

export function resetRoleDoc(id) {
  checkEditableDocId(id);
  fs.rmSync(statePath(USER_ROLE_DOCS, id, '.md'), { force: true });
  return roleDoc(id);
}

function roleDocHeading(text, title) {
  const headings = [...text.matchAll(/^##[ \t]+([^\r\n]*)/gm)];
  const index = headings.findIndex((h) => h[1].trim() === title);
  return index < 0 ? null : { heading: headings[index], end: headings[index + 1]?.index ?? text.length };
}

export function roleDocSection(text, title) {
  const found = roleDocHeading(text, title);
  if (!found) return '';
  const { heading, end } = found;
  return text.slice(heading.index + heading[0].length, end).trim();
}

// 去掉一整节（标题和正文）；没有这一节时原样返回
export function dropRoleDocSection(text, title) {
  const found = roleDocHeading(text, title);
  if (!found) return text;
  return (text.slice(0, found.heading.index) + text.slice(found.end)).trimEnd();
}

// 存职位表。opts.version：页面拿到职位表时的版本（rolesVersion），对不上就拒绝（RolesChangedError）；
// 不带 version 的是程序里在最新表上改的（命令行、测试），照常存。
// opts.withVersion：返回 { roles, version }，version 按这次实际写进去的内容算（给页面接着存用），不在锁外另读
export function saveRoles(list, opts = {}) {
  const out = normalizeRoles(list);
  const saved = withLock(ROLES_FILE, () => {
    if (opts.version !== undefined && opts.version !== rolesVersion()) throw new RolesChangedError();
    return writeRoles(out);
  }, ROLES_LOCK);
  return opts.withVersion ? saved : saved.roles;
}

// 在最新的职位表上改：先补新职位（拿锁前），再在锁里读、改、写，读和写之间别人插不进来。
// opts.version、opts.withVersion 同 saveRoles：带了版本就在锁里核对，对不上拒绝
export function updateRoles(fn, opts = {}) {
  loadRoles();
  const saved = withLock(ROLES_FILE, () => {
    const text = readText(ROLES_FILE, null);
    if (opts.version !== undefined && opts.version !== textVersion(text)) throw new RolesChangedError();
    return writeRoles(normalizeRoles(fn(parseRoles(text))));
  }, ROLES_LOCK);
  return opts.withVersion ? saved : saved.roles;
}

// 只在拿着 roles.json 的锁时调。返回写进去的表和按写进去的原文算的版本
function writeRoles(out) {
  const text = JSON.stringify(out, null, 2);
  writeTextAtomic(ROLES_FILE, text);
  // 用户自己存过职位表：新加的默认职位算补过了，之后删掉的不再加回来
  markRolesAdded();
  return { roles: out, version: textVersion(text) };
}

function normalizeRoles(list) {
  if (!Array.isArray(list) || !list.length) throw new Error('至少要有一个职位');
  const ids = new Set();
  const names = new Set();
  const out = list.map((r) => {
    const name = String(r.name || '').trim();
    if (!name) throw new Error('职位名不能为空');
    if (/[\s@]/.test(name)) throw new Error(`职位名「${name}」里不能有空格或 @`);
    const id = String(r.id || '').trim() || 'r' + crypto.randomBytes(3).toString('hex');
    if (ids.has(id) || names.has(name)) throw new Error(`职位「${name}」重复了`);
    ids.add(id);
    names.add(name);
    const engine = ENGINES[r.engine] ? r.engine : 'claude';
    const mode = ENGINES[engine].modes.includes(r.mode) ? r.mode : ENGINES[engine].modes[0];
    return {
      id,
      name,
      engine,
      mode,
      model: String(r.model || '').trim() || (mode === 'self' ? defaultSelfModel(engine) : ''),
      ...(r.effort ? { effort: String(r.effort) } : {}),
      ...(r.pinned === true ? { pinned: true } : {}),
      avatar: String(r.avatar || 'plain'),
      color: roleColor(r.color),
      desc: String(r.desc || ''),
      ...(r.main ? { main: true } : {}),
      ...(String(r.group || '').trim() ? { group: String(r.group).trim().slice(0, 12) } : {}),
      ...(r.image ? { image: path.basename(String(r.image)) } : {}),
      ...(r.image && r.imagePicked === true ? { imagePicked: true } : {}),
      ...(r.focus != null && r.image ? { focus: Number(r.focus) || 0 } : {}),
      ...(Array.isArray(r.skills) && r.skills.length ? { skills: [...new Set(r.skills.map(String))] } : {}),
// 额度快用完时：没有 = 先问用户；'none' = 不换；'claude' | 'codex' | 'deepseek' | 'gemini' | 'workbuddy' = 交给它顶班（不能是自己这家）
      ...(['none', 'claude', 'codex', 'deepseek', 'gemini', 'workbuddy'].includes(r.onLow) && r.onLow !== engine ? { onLow: r.onLow } : {}),
    };
  });
  // 主控只能是「主控处理」的职位（三家都行；后台顾问等外派方式不能当主控），而且只能有一个：标了好几个的留第一个
  let seenMain = false;
  for (const r of out) {
    if (r.main && (r.mode !== 'self' || seenMain)) delete r.main;
    if (r.main) seenMain = true;
  }
  if (!out.some((r) => r.main)) {
    const first = out.find((r) => r.mode === 'self');
    if (!first) throw new Error(`至少要留一个工作方式是「${MODE_LABEL.self}」的职位来当项目经理`);
    first.main = true;
  }
  // 所有「主控处理」职位的工具跟着主控走
  const main = out.find((r) => r.main);
  for (const r of out) {
    if (r.mode === 'self' && r.engine !== main.engine) {
      if (r.model === defaultSelfModel(r.engine)) r.model = defaultSelfModel(main.engine);
      r.engine = main.engine;
      if (r.onLow === r.engine) delete r.onLow;
    }
  }
  return out;
}

// 成员排序和分组：在最新的职位表上只改顺序和分组，别的字段不动（页面上连着拖几下、别的窗口刚改了职位，都不会被旧快照盖掉）
// op：{ kind: 'move', id, group, target, after } 把 id 挪到 target 前后（没有 target 就放到 group 分组最后）；
//     { kind: 'rename', from, to }；{ kind: 'dissolve', name } 组里的成员回到未分组
export function arrangeRoles(op = {}) {
  return updateRoles((list) => arrangeList(list.map((r) => ({ ...r })), op));
}

function arrangeList(roles, op) {
  const group = (g) => String(g || '').trim().slice(0, 12) || undefined;
  if (op.kind === 'move') {
    const i = roles.findIndex((r) => r.id === op.id);
    if (i < 0) throw new Error('没有这个职位');
    const [item] = roles.splice(i, 1);
    item.group = group(op.group);
    let at = op.target ? roles.findIndex((r) => r.id === op.target) : -1;
    if (at >= 0) at += op.after ? 1 : 0;
    else {
      const last = roles.map((r) => r.group || '').lastIndexOf(item.group || '');
      at = last < 0 ? roles.length : last + 1;
    }
    roles.splice(at, 0, item);
  } else if (op.kind === 'rename') {
    const to = group(op.to);
    if (!to) throw new Error('分组名称不能为空');
    for (const r of roles) if ((r.group || '') === op.from) r.group = to;
  } else if (op.kind === 'dissolve') {
    for (const r of roles) if ((r.group || '') === op.name) delete r.group;
  } else throw new Error('不认识的整理操作');
  return roles;
}

export function findRole(key) {
  const k = String(key || '').replace(/^@/, '').trim();
  return loadRoles().find((r) => r.id === k || r.name === k) || null;
}

// 任务的分配对象：user、职位 id，或老的三家名字
export function whoName(who) {
  if (who === 'user') return '你';
  const r = loadRoles().find((x) => x.id === who);
  if (r) return r.name;
  return ENGINE_NAME[who] || who;
}

// ---------- 技能库 ----------
// 技能放在 _zhongkong/skills 里（不进版本记录），各家工具都不会自己去扫这里，
// 所以只有派活时告诉了谁，谁才知道。每个技能是一个文件夹，里面有 SKILL.md（开头写 name 和 description）。
// 一个文件夹里装了好几个技能（技能合集仓库）也认：往下找一层，以及它的 skills/ 下一层。
export const SKILLS = path.join(ZK_HOME, 'skills');
const skillMetaCache = new Map(); // SKILL.md 路径 → { mtime, meta }

// 只取 name 和 description；支持引号、| 和 > 写的多行。读不懂就当没写，不报错
export function parseSkillFront(text) {
  const out = {};
  const m = String(text || '').match(/^\uFEFF?---\r?\n([\s\S]*?)\r?\n---/);
  if (!m) return out;
  const lines = m[1].split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const kv = lines[i].match(/^(name|description):\s*(.*)$/);
    if (!kv) continue;
    let v = kv[2].trim();
    if (/^[|>][-+]?$/.test(v)) {
      const folded = v.startsWith('>');
      const buf = [];
      while (i + 1 < lines.length && (/^\s+\S/.test(lines[i + 1]) || lines[i + 1].trim() === '')) buf.push(lines[++i].trim());
      v = buf.join(folded ? ' ' : '\n').trim();
    } else if (/^(['"]).*\1$/.test(v)) v = v.slice(1, -1);
    out[kv[1]] = v.replace(/\s+/g, ' ').trim();
  }
  return out;
}

function skillMeta(file) {
  let mtime = 0;
  try {
    mtime = fs.statSync(file).mtimeMs;
  } catch {
    return {};
  }
  const hit = skillMetaCache.get(file);
  if (hit && hit.mtime === mtime) return hit.meta;
  let meta = {};
  try {
    meta = parseSkillFront(fs.readFileSync(file, 'utf8').slice(0, 20000));
  } catch {}
  skillMetaCache.set(file, { mtime, meta });
  return meta;
}

// 符号链接指到技能库外面的文件夹不算技能：移到废纸篓时不能动到库外的东西
function skillsRootReal() {
  try {
    return realPath(SKILLS);
  } catch {
    return null;
  }
}

function insideSkills(root, dir) {
  try {
    return isInside(root, realPath(dir));
  } catch {
    return false;
  }
}

// { skills: [{ id, name, description, file }], missing: [没找到 SKILL.md 的文件夹名] }
export function skillLibrary() {
  let ents;
  const root = skillsRootReal();
  try {
    ents = fs.readdirSync(SKILLS, { withFileTypes: true });
  } catch {
    return { skills: [], missing: [] };
  }
  const ids = [];
  const missing = [];
  const reals = new Set(); // 同一个真实文件夹只算一次
  const isSkill = (d) => insideSkills(root, d) && fs.existsSync(path.join(d, 'SKILL.md'));
  const add = (dir) => {
    const real = realPath(dir);
    if (reals.has(real)) return;
    reals.add(real);
    ids.push(path.relative(SKILLS, dir));
  };
  const isLink = (p) => {
    try {
      return fs.lstatSync(p).isSymbolicLink();
    } catch {
      return false;
    }
  };
  for (const e of ents) {
    if (!e.isDirectory() || e.name.startsWith('.')) continue;
    const dir = path.join(SKILLS, e.name);
    if (!insideSkills(root, dir)) continue;
    if (isSkill(dir)) {
      add(dir);
      continue;
    }
    let found = false;
    // 合集里的 skills 是符号链接（指到库里别处或库外）时不顺着找：库里别处的技能在它自己的位置算
    for (const base of [dir, path.join(dir, 'skills')]) {
      if (base !== dir && isLink(base)) continue;
      let subs = [];
      try {
        subs = fs.readdirSync(base, { withFileTypes: true });
      } catch {}
      for (const s of subs) {
        if (!s.isDirectory() || s.name.startsWith('.') || !isSkill(path.join(base, s.name))) continue;
        add(path.join(base, s.name));
        found = true;
      }
    }
    if (!found) missing.push(e.name);
  }
  const skills = ids.map((id) => {
    const file = path.join(SKILLS, id, 'SKILL.md');
    const meta = skillMeta(file);
    return { id, name: meta.name || path.basename(id), description: meta.description || '', file };
  });
  skills.sort((a, b) => a.name.localeCompare(b.name));
  return { skills, missing };
}

// 职位分到的技能（只算技能库里还在的）
export function roleSkills(role, lib = skillLibrary().skills) {
  const want = new Set(role?.skills || []);
  return lib.filter((s) => want.has(s.id));
}

export function trashSkill(id) {
  const s = skillLibrary().skills.find((x) => x.id === id);
  if (!s) throw new Error('技能库里没有这个技能');
  // 合集里的单个技能也只删它自己那个文件夹。移之前再核一次：真实位置必须在中控技能库里面，不能是技能库本身
  const root = skillsRootReal();
  let real = null;
  try {
    real = realPath(path.dirname(s.file));
  } catch {}
  if (!root || !real || !isInside(root, real)) throw new Error('这个技能的文件夹不在技能库里面，没有移动');
  const where = trashPath(real);
  if (loadRoles().some((r) => (r.skills || []).includes(id))) updateRoles((roles) => roles.map((r) => ({ ...r, skills: (r.skills || []).filter((x) => x !== id) })));
  return where;
}

// ---------- 任务图 ----------
export const TASKS = path.join(STATE, 'tasks');
export const WHO = { user: '你', ...ENGINE_NAME };
export const ROLE = { user: '拍板', claude: '项目经理', codex: '执行与审查', deepseek: '执行与审查', gemini: '顾问' };
export const TASK_STATUS = { todo: '待做', doing: '进行中', review: '待验收', done: '完成', blocked: '卡住' };

export const tasksFile = (project) => path.join(TASKS, `${sessionName(project)}.json`);

export function loadTasks(project) {
  const d = readJSON(tasksFile(project), null);
  return d && Array.isArray(d.tasks) ? d : { project, next: 1, tasks: [] };
}

export function withTaskGraph(project, change) {
  let thawed = false;
  const result = withLock(tasksFile(project), () => {
    const data = loadTasks(project);
    const hadFreeze = data.freezeTouchedAt != null || !!data.freezeReminded;
    const value = change(data);
    thawed = hadFreeze && data.freezeTouchedAt == null && !data.freezeReminded;
    return value;
  });
  if (thawed) resolveInbox('freeze:' + project);
  return result;
}

export function saveTasks(project, data, by) {
  const frozen = data.tasks.some((t) => t.frozenAt != null);
  if (frozen && by === 'user') {
    if (data.freezeTouchedAt == null) {
      const firstFreeze = data.tasks.reduce((at, t) => Math.min(at, t.frozenAt ?? Infinity), Infinity);
      freezeQuiet('idle:' + project, firstFreeze);
    }
    data.freezeTouchedAt = Date.now();
    freezeQuiet('edit:' + project, data.freezeTouchedAt);
  }
  if (!frozen && (data.freezeTouchedAt != null || data.freezeReminded)) {
    delete data.freezeTouchedAt;
    delete data.freezeReminded;
  }
  fs.mkdirSync(TASKS, { recursive: true });
  data.project = project;
  data.updated = now();
  writeJSON(tasksFile(project), data);
  return data;
}

function cleanAfter(data, after, selfId) {
  const list = (Array.isArray(after) ? after : String(after || '').split(/[,，\s]+/)).map((s) => String(s).trim()).filter(Boolean);
  const ids = new Set(data.tasks.map((t) => t.id));
  for (const a of list) if (!ids.has(a)) throw new Error(`没有任务 ${a}`);
  const out = [...new Set(list)];
  if (selfId) {
    // 不能形成循环：selfId 不能是任何前置任务的上游
    const byId = new Map(data.tasks.map((t) => [t.id, t]));
    const seen = new Set();
    const stack = [...out];
    while (stack.length) {
      const id = stack.pop();
      if (id === selfId) throw new Error('这样会连成环');
      if (seen.has(id)) continue;
      seen.add(id);
      stack.push(...(byId.get(id)?.after || []));
    }
  }
  return out;
}

function checkWho(who) {
  const w = String(who || '').replace(/^@/, '');
  if (Object.hasOwn(WHO, w)) return w;
  const r = findRole(w);
  if (r) return r.id;
  throw new Error(`没有「${w}」这个职位（user 表示你自己；职位用名字或 id，zk role list 可以看）`);
}
function checkStatus(s) {
  if (!Object.hasOwn(TASK_STATUS, s)) throw new Error('状态只能是 todo / doing / review / done / blocked');
  return s;
}
// 任务上选的「怎么做」。空的就是没选，由项目经理定
function checkFormation(v) {
  if (v === undefined || v === null || v === '') return null;
  const names = formationNames();
  if (!names.includes(v)) throw new Error(`没有「${v}」这种做法，只能选 ${names.join('、')}，不选就是项目经理定`);
  return v;
}

// extra：改任务时记下这次真改了哪些（fields），动态才不会把拉线、改描述说成「→ 待开始」
function taskEvent(project, action, task, by, extra = {}) {
  const { id, title, who, status } = task;
  appendEvent({ event: 'task', project, taskId: id, action, title, who, status, by, ...extra });
}

function taskChildren(tasks) {
  const children = new Map();
  for (const task of tasks) {
    for (const parent of task.after || []) {
      if (!children.has(parent)) children.set(parent, []);
      children.get(parent).push(task.id);
    }
  }
  return children;
}

// 从每个未完成的冻结任务向下找，经过已完成的中间节点时继续走。
export function freezeState(tasks) {
  const frozen = new Set(tasks.filter((t) => t.frozenAt != null).map((t) => t.id));
  const waiting = new Map();
  if (!frozen.size) return { frozen, waiting };
  const children = taskChildren(tasks);
  for (const task of tasks) {
    if (!frozen.has(task.id) || task.status === 'done') continue;
    const seen = new Set([task.id]);
    const stack = [...(children.get(task.id) || [])];
    while (stack.length) {
      const id = stack.pop();
      if (seen.has(id)) continue;
      seen.add(id);
      if (!waiting.has(id)) waiting.set(id, []);
      waiting.get(id).push(task.id);
      stack.push(...(children.get(id) || []));
    }
  }
  return { frozen, waiting };
}

export class TaskFrozenError extends Error {}

function assertNotFrozen(tasks, id) {
  const { frozen, waiting } = freezeState(tasks);
  if (frozen.has(id)) throw new TaskFrozenError(id + ' 被你冻结了，解冻前不能开始');
  if (waiting.has(id)) throw new TaskFrozenError(id + ' 要等 ' + waiting.get(id).join('、') + ' 解冻');
}

export class TaskClaimedError extends Error {}

export function assertTaskStart(tasks, id, project, { session = currentSession(), take = false, by = 'claude' } = {}) {
  assertNotFrozen(tasks, id);
  const t = tasks.find((task) => task.id === id);
  if (by === 'zk' || t?.status !== 'doing' || !t.session || t.session === session) return;
  const owner = liveSessions(project).find((r) => cleanSession(r.session) === t.session);
  if (!owner) return '原来在做的对话已经不在线，改由这个对话接手';
  if (!take) {
    const time = new Date(owner.t).toTimeString().slice(0, 5);
    throw new TaskClaimedError(`${id} 正在由另一个${mainRoleName()}对话做（对话 ${t.session.slice(0, 8)}，最近动静 ${time}）。别重复做；确定要接手就加 --take。`);
  }
}

// 一次用户操作留一份留言，文件名开头是投递时间。各对话的进度独立保存在 seen/。
const taskMessages = (project) => path.join(TASKS, sessionName(project) + '.messages');
function retainedMessages(dir, at) {
  if (!fs.existsSync(dir)) return [];
  const cutoff = at - 7 * 86400000;
  return fs.readdirSync(dir).filter((name) => {
    if (!name.endsWith('.json')) return false;
    if (parseInt(name, 10) >= cutoff) return true;
    fs.unlinkSync(path.join(dir, name));
    return false;
  }).sort();
}

export function queueTaskMessage(project, message) {
  const dir = taskMessages(project);
  withLock(dir, () => {
    const at = Date.now();
    retainedMessages(dir, at);
    fs.mkdirSync(dir, { recursive: true });
    const name = at + '-' + process.hrtime.bigint() + '-' + crypto.randomUUID() + '.json';
    writeJSON(path.join(dir, name), message);
  });
}

// 用户在任务上选了「怎么做」的，开工前告诉主控该用哪条命令；总开关关着时不提。
// 每个对话记下说过哪些：开场（恢复、压缩也算）全说一遍，之后只说新选的、改了的、清掉的
function formationNote(project, dir, id, event) {
  if (loadConfig().formations?.enabled !== true) return '';
  const mark = id && statePath(path.join(dir, 'formation'), id, '.json');
  const told = (mark && readJSON(mark)) || {};
  const { tasks } = loadTasks(project);
  const { frozen, waiting } = freezeState(tasks);
  const roles = loadRoles();
  const picked = {};
  const rows = [];
  for (const t of tasks) {
    const started = t.status !== 'todo' && !(t.status === 'blocked' && !t.jobs?.length);
    if (started || frozen.has(t.id) || waiting.has(t.id)) continue;
    if (!t.formation) {
      if (told[t.id]) rows.push(`- ${t.id}「${firstLine(t.title)}」用户改回由你定`);
      continue;
    }
    // 老任务的负责人可能还是三家的名字，和页面上一样换成职位
    const role = roles.find((r) => r.id === t.who) || roles.find((r) => r.engine === t.who && r.main) || roles.find((r) => r.engine === t.who);
    const plan = getFormation(t.formation); // 用户自己加的阵型可能已经去掉了，去掉的开不了局，不提
    if (role?.mode !== 'write' || !plan) continue;
    // 只有 Claude Code 带得了分身，职位用的是别家就这一局换过来
    const swap = needsClaude(plan) && role.engine !== 'claude';
    const cmd = `zk run ${t.formation} <项目目录> - --task ${t.id}${role.id === 'backend' ? '' : ` --who ${role.id}`}${swap ? ' --engine claude' : ''}`;
    picked[t.id] = cmd;
    if (event === 'start' || told[t.id] !== cmd) rows.push(`- ${t.id}「${firstLine(t.title)}」用户选了${t.formation}：用 ${cmd} 开局`);
  }
  if (mark && JSON.stringify(picked) !== JSON.stringify(told)) {
    fs.mkdirSync(path.dirname(mark), { recursive: true });
    writeJSON(mark, picked);
  }
  if (!rows.length) return '';
  const loops = listFormations().filter((p) => p.steps.some((s) => ['check', 'pick'].includes(s.do))).map((p) => p.name).join('、');
  return [`用户在任务图上选了「怎么做」，开工时照着用。走完要自动跑验收命令，就加上 --check <名字>（登记过哪些看 zk-check --list）；${loops}不加也会跑登记过的全部：`, ...rows].join('\n');
}

export function taskContext(project, session, event = 'prompt') {
  if (!project) return [];
  const dir = taskMessages(project);
  const id = cleanSession(session);
  return withLock(dir, () => {
    const at = Date.now();
    const names = retainedMessages(dir, at);
    const mark = id && statePath(path.join(dir, 'seen'), id, '.json');
    const seen = mark ? readJSON(mark) : null;
    const latest = names.at(-1) ?? seen ?? '';
    let messages = [];
    if (event === 'prompt') {
      const cutoff = seen === null ? at - loadConfig().sessions.staleHours * 3600000 : null;
      messages = names.filter((name) => seen === null ? parseInt(name, 10) >= cutoff : name > seen)
        .map((name) => readJSON(path.join(dir, name))).filter((m) => typeof m === 'string');
    }
    // 恢复或压缩也会触发 start，已有进度的对话要把未读留言留到 prompt。
    if (mark && latest !== seen && (event === 'prompt' || seen === null)) {
      fs.mkdirSync(path.dirname(mark), { recursive: true });
      writeJSON(mark, latest);
    }
    const note = formationNote(project, dir, id, event);
    return note ? [...messages, note] : messages;
  });
}

function freezeEvents(project, tasks, frozen) {
  if (!tasks.length) return;
  const action = frozen ? 'freeze' : 'unfreeze';
  for (const { id, title } of tasks) appendEvent({ event: 'task', action, project, taskId: id, title, by: 'user' });
  queueTaskMessage(project, '用户在中控里' + (frozen ? '冻结' : '解冻') + '了 ' + taskTitles(tasks));
}

const taskTitles = (tasks) => tasks.map((t) => t.id + '「' + t.title + '」').join('、');

export function setTasksFrozen(project, ids, frozen) {
  if (!Array.isArray(ids) || typeof frozen !== 'boolean') throw new Error('请提供任务号列表和冻结状态');
  const changed = withTaskGraph(project, (data) => {
    const byId = new Map(data.tasks.map((t) => [t.id, t]));
    const changed = [];
    const at = Date.now();
    for (const id of new Set(ids)) {
      const t = byId.get(id);
      if (!t) throw new Error('没有任务 ' + id);
      if (frozen === (t.frozenAt != null) || (frozen && t.status !== 'todo')) continue;
      if (frozen) t.frozenAt = at;
      else delete t.frozenAt;
      t.updated = now();
      t.updatedBy = 'user';
      changed.push(t);
    }
    if (changed.length) saveTasks(project, data, 'user');
    return changed;
  });
  freezeEvents(project, changed, frozen);
  return changed.map((t) => t.id);
}

function freezeNewTasks(tasks, frozen) {
  if (frozen !== undefined && typeof frozen !== 'boolean') throw new Error('frozen 要用 true 或 false');
  return frozen ?? tasks.some((t) => t.frozenAt != null);
}

function newTask(data, { title, who, after, note = '', desc, formation, status = 'todo', by }, frozen) {
  title = String(title || '').trim();
  if (!title) throw new Error('任务标题不能为空');
  const how = checkFormation(formation);
  const id = `t${data.next++}`;
  const at = now();
  const task = {
    id,
    title,
    who,
    status: checkStatus(status),
    after,
    note: String(note || ''),
    jobs: [],
    by,
    ...(desc !== undefined ? { desc: String(desc) } : {}),
    ...(how ? { formation: how } : {}),
    ...(frozen && status === 'todo' ? { frozenAt: Date.now() } : {}),
    created: at,
    updated: at,
  };
  data.tasks.push(task);
  return task;
}

export function addTask(project, { title, who = 'claude', after = [], note, desc, formation, frozen, status = 'todo', by = 'claude', take = false }) {
  const task = withTaskGraph(project, (data) => {
    const task = newTask(data, { title, who: checkWho(who), after: cleanAfter(data, after), note, desc, formation, status, by },
      by === 'user' && freezeNewTasks(data.tasks, frozen));
    if (by !== 'user' && status === 'doing') {
      const session = currentSession();
      assertTaskStart(data.tasks, task.id, project, { session, take, by });
      if (session) task.session = session;
    }
    saveTasks(project, data, by);
    return task;
  });
  taskEvent(project, 'add', task, by);
  if (task.frozenAt != null) freezeEvents(project, [task], true);
  return task;
}

// 用原始 key 校验，确认依赖都成立后才分配任务号。预览和确认都对当时的完整任务图执行同一套校验。
export function validateTaskBatch(existing, rows, preview = false) {
  if (!Array.isArray(rows) || !rows.length) throw new Error('至少需要一项任务');
  const ids = new Set(existing.map((t) => t.id));
  const roles = new Set(['user', ...loadRoles().map((r) => r.id)]);
  const tasks = rows.map((row) => {
    const { key, title, who, desc, why } = row || {};
    const after = !preview && row?.after === undefined ? [] : row?.after;
    if (typeof key !== 'string' || !key.trim() || key !== key.trim() || ids.has(key)) throw new Error('任务 key 为空或重复：' + key);
    ids.add(key);
    if (typeof title !== 'string' || !title.trim()) throw new Error('任务标题不能为空');
    if (!roles.has(who)) throw new Error('没有这个职位 id：' + who);
    if (!Array.isArray(after) || after.some((a) => typeof a !== 'string' || !a.trim() || a !== a.trim())) throw new Error(key + ' 的 after 要用任务号或 key 列表');
    if ((desc !== undefined || preview) && typeof desc !== 'string') throw new Error(key + ' 缺少任务描述');
    if (preview && (!desc.trim() || typeof why !== 'string' || !why.trim())) throw new Error(key + ' 缺少任务描述或理由');
    const formation = checkFormation(row.formation);
    return { key, title: title.trim(), who, after: [...new Set(after)], ...(desc !== undefined ? { desc } : {}), ...(formation ? { formation } : {}), ...(preview ? { why } : {}) };
  });
  const graph = [...existing, ...tasks.map((t) => ({ id: t.key, after: t.after }))];
  const children = taskChildren(graph);
  for (const parent of children.keys()) if (!ids.has(parent)) throw new Error('没有任务 ' + parent);
  const remaining = new Map(graph.map((t) => [t.id, t.after?.length || 0]));
  const ready = graph.filter((t) => !remaining.get(t.id)).map((t) => t.id);
  for (let i = 0; i < ready.length; i++) {
    for (const child of children.get(ready[i]) || []) {
      const count = remaining.get(child) - 1;
      remaining.set(child, count);
      if (!count) ready.push(child);
    }
  }
  if (ready.length !== graph.length) throw new Error('这样会连成环');
  return tasks;
}

export function addTaskBatch(project, { tasks, frozen, text = '' }) {
  const { added, freeze, ids } = withTaskGraph(project, (data) => {
    const rows = validateTaskBatch(data.tasks, tasks);
    const freeze = freezeNewTasks(data.tasks, frozen);
    const ids = new Map(rows.map((r, i) => [r.key, 't' + (data.next + i)]));
    const added = rows.map((r) => newTask(data, { ...r, after: r.after.map((a) => ids.get(a) ?? a), by: 'user' }, freeze));
    saveTasks(project, data, 'user');
    return { added, freeze, ids };
  });
  for (const t of added) taskEvent(project, 'add', t, 'user');
  if (freeze) freezeEvents(project, added, true);
  const original = firstLine(text, Infinity);
  const result = Object.fromEntries(ids);
  appendEvent({ event: 'task', action: 'plan-added', project, ids: result, text: original, by: 'user' });
  queueTaskMessage(project, '用户用智能加任务确认加入了 ' + taskTitles(added) + (original ? '\n用户原话：' + original : ''));
  return { ids: result };
}

// 更新和工单结算都在同一份图上做判断并写回。没有实际结算的返回值沿用工单接口。
function writeTaskUpdate(project, by, change, onNotice) {
  const result = withTaskGraph(project, (data) => {
    const result = change(data);
    if (result?.task) {
      try {
        for (const job of result.jobs || []) saveJob(job);
        saveTasks(project, data, by);
      } catch (e) {
        for (const job of result.jobs || []) fs.rmSync(jobFile(job.id), { force: true });
        throw e;
      }
    }
    return result;
  });
  if (!result?.task) return result;
  const { task, fields, notice } = result;
  if (fields.length) taskEvent(project, 'update', task, by, { fields, ...(fields.includes('after') ? { after: task.after } : {}) });
  if (notice) onNotice?.(notice);
  return task;
}

// system：中控自己发起的挂任务（额度用完接替、卡住自动重来、散会后恢复），只查冻结，不查认领、不改任务上的对话
function patchTask(project, data, t, patch, by, { session = currentSession(), take, system = false } = {}) {
  const id = t.id;
  const before = { ...t, after: [...(t.after || [])] };
  let notice;
  if (by !== 'user' && patch.status === 'doing' && system) assertNotFrozen(data.tasks, id);
  else if (by !== 'user' && patch.status === 'doing') {
    notice = assertTaskStart(data.tasks, id, project, { session, take, by });
    if (session) t.session = session;
    else delete t.session;
  }
  if (patch.title !== undefined) {
    const title = String(patch.title).trim();
    if (!title) throw new Error('任务标题不能为空');
    t.title = title;
  }
  if (patch.who !== undefined) t.who = checkWho(patch.who);
  if (patch.status !== undefined && t.status !== patch.status) {
    t.status = checkStatus(patch.status);
    t.statusSince = now();
  }
  if (patch.note !== undefined) t.note = String(patch.note);
  if (patch.desc !== undefined) t.desc = String(patch.desc);
  if (patch.formation !== undefined) {
    const how = checkFormation(patch.formation);
    if (how) t.formation = how;
    else delete t.formation;
  }
  if (patch.after !== undefined) t.after = cleanAfter(data, patch.after, id);
  if (by !== 'user' && patch.status === 'doing' && patch.after !== undefined) assertNotFrozen(data.tasks, id);
  if (patch.job) t.jobs = [...new Set((t.jobs || []).concat(patch.job))];
  const fields = ['title', 'who', 'status', 'note', 'desc', 'formation', 'after'].filter((k) => JSON.stringify(before[k] ?? null) !== JSON.stringify(t[k] ?? null));
  t.updated = now();
  t.updatedBy = by;
  return { task: t, fields, notice };
}

function taskById(data, id) {
  const task = data.tasks.find((t) => t.id === id);
  if (!task) throw new Error(`没有任务 ${id}`);
  return task;
}

export function updateTask(project, id, patch, by = 'claude', options = {}) {
  return writeTaskUpdate(project, by, (data) => patchTask(project, data, taskById(data, id), patch, by, options), options.onNotice);
}

export class TaskInRunError extends Error {}

// 任务上正在写的那张单：排队、在跑、在等重试或换人接手的都算
export function writingJob(task) {
  return (task.jobs || []).map(getJob).find((j) => j?.mode === 'write' &&
    (j.status === 'queued' || (j.status === 'running' && (!j.pid || isAlive(j.pid))) || ((j.retrying || j.failingOver) && isAlive(j.pid)))) || null;
}

// 一件任务一次只跑一局：有局在跑时，不再开别的局、不再派别人来写；有人在写时，也不再开局。
// 网页和命令行都能开局，各开各的会把同一件活做两遍。在图锁里看，同时来的只有先挂上任务的算数。只读的（审查、查资料）不碍事，照常派。
// 同一场比试的两局就是要一起跑，互相不拦；别的局要等这一场分出来，裁判还在看的时候也算
function assertNoOtherRun(task, job) {
  if (!job.run && job.mode !== 'write') return;
  const jobs = (task.jobs || []).map(getJob).filter(Boolean);
  const runs = new Map(jobs.filter((j) => j.run).map((j) => [j.run, null]));
  for (const id of runs.keys()) runs.set(id, getRun(id));
  const match = job.run && getRun(job.run)?.match;
  const mine = (id) => id === job.run || (!!match && runs.get(id)?.match === match);
  const others = [...runs].filter(([id, run]) => run && !mine(id)).map(([, run]) => run);
  const rival = others.map((run) => getMatch(run.match)).find(comparing);
  if (rival) throw new TaskInRunError(`${task.id} 正在比一场（${rival.id}）。等它比完，或者先停掉：zk match stop ${rival.id}`);
  const other = others.find((run) => run.status === 'running')?.id;
  if (other) throw new TaskInRunError(`${task.id} 正在跑一局（${other}）。等它走完，或者先停掉：zk run stop ${other}`);
  // 只在刚开局时看：走到一半的，这一局已经有单挂在任务上了
  const writing = job.run && !jobs.some((j) => j.run === job.run) && writingJob({ jobs: jobs.filter((j) => !j.run || !mine(j.run)).map((j) => j.id) });
  if (writing) throw new TaskInRunError(`${task.id} 已经有人在写（${writing.id}）。等它写完，或者先停掉：zk stop ${writing.id}`);
}

// 同一批只认领一次。释放图锁前发布全部工单，第一份返回时就能看见其他几份。
export function linkJobTask(first, id, take, { system = false, others = [] } = {}) {
  const jobs = [first, ...others];
  return writeTaskUpdate(first.project, 'claude', (data) => {
    const task = taskById(data, id);
    assertNoOtherRun(task, first);
    const isReadOnly = first.mode != null && roleReadOnly(first);
    const hasWriteJob = (task.jobs || []).some((jid) => {
      const j = getJob(jid);
      return j?.mode != null && !roleReadOnly(j);
    });
    // 审查单审的是别人做好的东西：任务已经动过工（不是待做），负责人就是做的人，没有工单的兼任职位也一样。
    // 一局里先画图纸、先拆单的也不算负责人，后面写的人才是
    const keepWho = isReadOnly && (hasWriteJob || (!!first.run && !!task.who) || (first.mode === 'review' && !!task.who && task.status !== 'todo'));
    const patch = {
      status: 'doing',
      ...(keepWho ? {} : { who: first.role?.id || first.kind }),
      job: jobs.map((j) => j.id),
    };
    const result = patchTask(first.project, data, task, patch, 'claude', { session: first.session ?? null, take, system });
    if (result.notice) first.warnings.push(result.notice);
    for (const job of jobs) job.taskId = id;
    return { ...result, jobs };
  });
}

// 同一个任务还有别的工单在跑时等最后一单。删掉后重建的同号任务不能结算到。
// 一局里的单做完、失败、停下都不改任务，整局结束时推进器带着 runEnd 改一次
export function settleTask(job, next, { runEnd = false } = {}) {
  if (!job.taskId || !job.project) return;
  if (!runEnd && heldByRun(job)) return false;
  return writeTaskUpdate(job.project, 'zk', (data) => {
    const t = data.tasks.find((x) => x.id === job.taskId);
    if (t?.status === 'done') return;
    if (!t?.jobs?.includes(job.id)) return 'unlinked';
    const others = t.jobs.filter((id) => id !== job.id).map(getJob).filter(Boolean);
    const continued = new Set([job, ...others].flatMap((j) => [j.parent, j.substituteFor]).filter(Boolean));
    const running = others.some((j) => j.status === 'queued' || (j.status === 'running' && (!j.pid || isAlive(j.pid))) ||
      ((j.retrying || j.failingOver) && !continued.has(j.id) && isAlive(j.pid)));
    if (running) return false;
    // 同批有一份失败或被停掉，不能因为最后结束的那份成功就转为待验收。已接替的看续单。
    if (job.siblings) {
      const peers = new Set(job.siblings);
      for (const j of others) {
        if (peers.has(j.parent) || peers.has(j.substituteFor)) peers.add(j.id);
      }
      const results = others.filter((j) => peers.has(j.id) && !continued.has(j.id));
      if (results.some((j) => ['failed', 'lost'].includes(j.status))) next = 'blocked';
      else if (next === 'review' && results.some((j) => j.status === 'stopped')) next = 'todo';
    }
    return patchTask(job.project, data, t, { status: next }, 'zk', { session: job.session ?? null });
  });
}

export function removeTask(project, id, by = 'claude') {
  const removed = withTaskGraph(project, (data) => {
    const index = data.tasks.findIndex((t) => t.id === id);
    if (index < 0) throw new Error(`没有任务 ${id}`);
    const [removed] = data.tasks.splice(index, 1);
    for (const t of data.tasks) t.after = (t.after || []).filter((a) => a !== id);
    saveTasks(project, data, by);
    return removed;
  });
  taskEvent(project, 'remove', removed, by);
}

export function clearTasks(project) {
  const file = tasksFile(project);
  withLock(file, () => fs.rmSync(file, { force: true }));
  const dir = taskMessages(project);
  withLock(dir, () => fs.rmSync(dir, { recursive: true, force: true }));
  resolveInbox('freeze:' + project);
}

// ---------- 归档和删除 ----------
export const ARCHIVE = path.join(ROOT, '_归档');

function stamp(seconds = false) {
  const d = new Date();
  const p = (x) => String(x).padStart(2, '0');
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${seconds ? p(d.getSeconds()) : ''}`;
}

function moveDir(from, to) {
  try {
    renameRetry(from, to);
  } catch (e) {
    if (platformName() === 'win') throw new Error('移动失败：' + e.message);
    const r = spawnSync('mv', [from, to], { encoding: 'utf8' });
    if (r.status !== 0) throw new Error(`移动失败：${(r.stderr || e.message).trim()}`);
  }
}

// 已有的项目：按项目列表里的原名精确匹配，直接用那一项的目录。名字的规范化（去空格等）只用于新建
// 用已有文件夹建的项目只动 General 里那个小文件夹（home），用户的文件夹原地不动
function existingProjectDir(name) {
  const p = typeof name === 'string' ? listProjects().find((x) => x.name === name) : null;
  const dir = p ? p.home || p.dir : null;
  if (!dir || !fs.existsSync(dir)) throw new Error('没有这个项目');
  return dir;
}

export function archiveProject(name) {
  const dir = existingProjectDir(name);
  fs.mkdirSync(ARCHIVE, { recursive: true });
  let target = path.join(ARCHIVE, name);
  if (fs.existsSync(target)) target = path.join(ARCHIVE, `${name}-${stamp()}`);
  const metaFile = path.join(dir, PROJECT_META);
  const meta = readJSON(metaFile, {});
  const parent = path.dirname(dir);
  writeJSON(metaFile, {
    ...meta,
    archived: { from: name, at: now(), ...(!samePath(realOr(parent), realOr(ROOT)) ? { parent } : {}) },
  });
  moveDir(dir, target);
  Auto.removeFromRegistry(STATE, (r) => r.name === name, withLock);
  return target;
}

export function listArchived() {
  try {
    return fs
      .readdirSync(ARCHIVE, { withFileTypes: true })
      .filter((e) => e.isDirectory() && !e.name.startsWith('.'))
      .map((e) => {
        const dir = path.join(ARCHIVE, e.name);
        const meta = readJSON(path.join(dir, PROJECT_META), {});
        return { folder: e.name, name: meta.archived?.from || e.name, type: meta.type || 'code', desc: meta.desc || '', at: meta.archived?.at || null,
          ...(typeof meta.link === 'string' ? { link: meta.link } : {}) };
      })
      .sort((a, b) => String(b.at || '').localeCompare(String(a.at || '')));
  } catch {
    return [];
  }
}

// 归档里的一个项目文件夹：名字必须和 listArchived() 里的某一项完全一样，解析后还在 _归档 里面
function archivedDir(folder) {
  const name = typeof folder === 'string' ? folder : '';
  const root = path.resolve(ARCHIVE);
  const dir = path.resolve(root, name);
  // 空、「.」「..」、带路径的都解析不到 _归档 的直接子文件夹
  if (!name || name === '.' || name === '..' || !samePath(path.dirname(dir), root) || !listArchived().some((a) => a.folder === name)) {
    throw new Error('归档里没有这个项目');
  }
  return dir;
}

export function restoreArchived(folder) {
  const src = archivedDir(folder);
  const metaFile = path.join(src, PROJECT_META);
  const meta = readJSON(metaFile, {});
  const name = validateProjectName(meta.archived?.from || folder);
  const parent = typeof meta.archived?.parent === 'string' && path.isAbsolute(meta.archived.parent) && fs.existsSync(meta.archived.parent)
    ? meta.archived.parent
    : ROOT;
  const dest = path.join(parent, name);
  if (fs.existsSync(dest)) throw new Error(`已经有一个叫「${name}」的项目了，先改掉其中一个的名字`);
  delete meta.archived;
  writeJSON(metaFile, meta);
  moveDir(src, dest);
  return name;
}

// 删除：移到废纸篓（Finder 里能「放回原处」）；不行就移到 General/_已删除
// 用已有文件夹建的项目：只把 General 里那个小文件夹移到废纸篓，再去掉中控写进用户文件夹的设置
export function trashProject(name, fromArchive = false) {
  const dir = fromArchive ? archivedDir(name) : existingProjectDir(name);
  if (!fs.existsSync(dir)) throw new Error('没有这个项目');
  const link = readJSON(path.join(dir, PROJECT_META), {})?.link;
  const r = trashPath(dir);
  if (!fromArchive) Auto.removeFromRegistry(STATE, (rec) => rec.name === name, withLock);
  if (typeof link === 'string' && path.isAbsolute(link) && fs.existsSync(link)) {
    try {
      if (removeProjectSettings(link) === null) return { ...r, linked: true, warnings: [projectSettingsWarning(name)] };
    } catch {}
    return { ...r, linked: true };
  }
  return r;
}

// 移到废纸篓（Windows 为回收站）；不行就挪进 General/_已删除（名字加上到秒的时间和随机串，不会撞名）。不直接删用户的文件
export function trashPath(dir) {
  const plat = platformName();
  if (plat === 'mac') {
    const r = spawnSync(
      'osascript',
      ['-e', 'on run argv', '-e', 'tell application "Finder" to delete (POSIX file (item 1 of argv))', '-e', 'end run', dir],
      { encoding: 'utf8', timeout: 20000 },
    );
    if (r.status === 0 && !fs.existsSync(dir)) return { where: '废纸篓' };
  } else if (plat === 'win') {
    const abs = path.win32.isAbsolute(dir) ? dir : path.resolve(dir);
    if (classifyWinTrashPath(abs) === 'check') {
      const script = path.join(ZK_HOME, 'lib', 'win', 'trash.ps1');
      if (fs.existsSync(script)) {
        const existedBefore = fs.existsSync(abs);
        try {
          const r = spawnSync(powershellCommand(), powershellArgs(script), {
            input: JSON.stringify({ path: abs }),
            encoding: 'utf8',
            timeout: 120000,
          });
          const existsAfter = fs.existsSync(abs);
          const parsed = parseTrashResult(r.status, r.stdout, r.error ? r.error.message : r.stderr, { exists: existsAfter });
          if (parsed.ok || (existedBefore && !existsAfter)) return { where: '回收站' };
        } catch {
          if (existedBefore && !fs.existsSync(abs)) return { where: '回收站' };
        }
      }
    }
  }
  const bin = path.join(ROOT, '_已删除');
  fs.mkdirSync(bin, { recursive: true });
  const target = path.join(bin, `${path.basename(dir)}-${stamp(true)}-${crypto.randomBytes(3).toString('hex')}`);
  moveDir(dir, target);
  return { where: 'General/_已删除', path: target };
}

// ---------- 通知 ----------
// 点开通知后跳到中控页面里的哪里（页面网址 # 后面那段，app/public/app.js 的 followLink 认）：
// { overview: '1' }、{ job }、{ inbox }、{ project, view: now|flow|time }、{ report: '<daily|7d|weekly>/<号>' }、{ meeting }、{ decision }
// 默认带上 flash=1，打开后对应那一项高亮闪一下
export const pageLink = (where) => {
  const params = new URLSearchParams(where);
  if (!params.has('flash')) params.set('flash', '1');
  return params.toString();
};

export const QUIET_FILE = path.join(STATE, 'quiet.json');

export function parseClockMinutes(str) {
  if (typeof str !== 'string' || !CLOCK_RE.test(str)) return null;
  const [h, m] = str.split(':').map(Number);
  return h * 60 + m;
}

// 当前时间是否在免打扰时段内（半开区间 [from, to)，支持跨午夜，比如 22:00–08:00：23:30 和 07:59 在内，08:00 不在内）
export function isQuietTime(quiet, nowMs = Date.now()) {
  if (!quiet?.enabled) return false;
  const from = parseClockMinutes(quiet.from);
  const to = parseClockMinutes(quiet.to);
  if (from == null || to == null || from === to) return false;
  const d = nowMs instanceof Date ? nowMs : new Date(nowMs);
  if (Number.isNaN(d.getTime())) return false;
  const cur = d.getHours() * 60 + d.getMinutes();
  return from < to ? cur >= from && cur < to : cur >= from || cur < to;
}

export function readQuietState() {
  const d = readJSON(QUIET_FILE, null);
  const count = Number.isInteger(d?.count) && d.count > 0 ? d.count : 0;
  return {
    count,
    since: count > 0 && Number.isFinite(d?.since) ? d.since : null,
    lastAt: count > 0 && Number.isFinite(d?.lastAt) ? d.lastAt : null,
  };
}

function recordQuietSuppressed(nowMs = Date.now()) {
  ensureDirs();
  return withLock(
    QUIET_FILE,
    () => {
      const prev = readQuietState();
      const next = {
        count: prev.count + 1,
        since: prev.count > 0 && prev.since != null ? prev.since : nowMs,
        lastAt: nowMs,
      };
      writeJSON(QUIET_FILE, next);
      return next;
    },
    { waitMs: 2000, busy: '免打扰记录正忙' },
  );
}

// opts 都可以不给：sender 职位 id（通知右边附上这个职位的头像）、engine 实际工具、subtitle 小标题、link 点开后跳到哪（pageLink 的结果）
// 测试可传 now、cfg、send、bypassQuiet 注入时钟和发送器，避免在测试里弹出真实系统通知
export function macNotify(title, body, opts = {}) {
  const cfg = opts?.cfg || loadConfig();
  if (!cfg.notify?.mac) return { status: 'off' };
  const nowMs = opts?.now ?? Date.now();
  if (!opts?.bypassQuiet && isQuietTime(cfg.notify?.quiet, nowMs)) {
    try {
      const rec = recordQuietSuppressed(nowMs);
      return { status: 'quiet', count: rec.count };
    } catch {
      return { status: 'quiet', count: 0 };
    }
  }
  if (typeof opts?.send === 'function') {
    opts.send(String(title ?? ''), String(body ?? ''), opts);
    return { status: 'sent' };
  }
  if (!['mac', 'win'].includes(platformName())) return { status: 'off' };
  // 交给 lib/notify.mjs（Mac 用「中控通知」小程序，Windows 用 lib/win/toast.ps1）。单独起一个进程而不是 import：
  // 钩子发完通知马上 process.exit，等不到异步加载；测试环境也不用多复制一个文件
  const more = [];
  for (const k of ['sender', 'engine', 'subtitle', 'link']) if (opts?.[k]) more.push('--' + k, String(opts[k]));
  try {
    spawn(process.execPath, [path.join(ZK_HOME, 'lib', 'notify.mjs'), 'send', String(title ?? ''), String(body ?? ''), ...more],
      { stdio: 'ignore', detached: true }).unref();
  } catch {}
  return { status: 'sent' };
}

// 免打扰时段结束后，如果期间有被压下的通知，补发一条汇总（点开进总览）；
// 不在免打扰时段且系统通知总开关关着时，只把计数清零不发通知，避免之后重新打开总开关时补发过期汇总
export function flushQuietSummary({ now = Date.now(), cfg = loadConfig(), notify = macNotify, send } = {}) {
  if (isQuietTime(cfg?.notify?.quiet, now)) return null;
  const peek = readQuietState();
  if (peek.count <= 0) return null;
  let flushed = null;
  try {
    flushed = withLock(
      QUIET_FILE,
      () => {
        const cur = readQuietState();
        if (cur.count <= 0) return null;
        writeJSON(QUIET_FILE, { count: 0, since: null, lastAt: null });
        return cur;
      },
      { waitMs: 2000, busy: '免打扰记录正忙' },
    );
  } catch {
    return null;
  }
  if (!flushed) return null;
  if (!cfg?.notify?.mac) return null;
  const [title, body, noticeOpts] = noticeArgs('quiet-summary', { 个数: flushed.count }, {
    link: pageLink({ overview: '1' }),
    now,
    cfg,
    bypassQuiet: true,
    ...(typeof send === 'function' ? { send } : {}),
  });
  notify(title, body, noticeOpts);
  return { count: flushed.count, since: flushed.since, lastAt: flushed.lastAt, title, body, link: noticeOpts.link };
}

// 外派任务在通知里怎么称呼：挂在任务图上的用任务标题，没挂的用派活单（voices.mjs 再截成简称）
export function jobTaskTitle(job) {
  try {
    if (job.taskId && job.project) return loadTasks(job.project).tasks.find((t) => t.id === job.taskId)?.title || jobTitle(job.task);
  } catch {}
  return jobTitle(job.task);
}

// 外派任务结束：由那个职位自己报（文字在 lib/voices.mjs）。kind 不给就按结果算；files：只读职位动过的文件清单
// 一局里的单不报，整局结束时推进器发一条
export function notifyJob(job, kind, extra = {}) {
  if (heldByRun(job)) return;
  const n = jobNotice(job, kind, { roles: loadRoles(), taskTitle: jobTaskTitle(job), ...extra });
  macNotify(n.title, extra.reason || n.body, { sender: n.sender, engine: job.kind, link: pageLink({ job: job.id }) });
}

// 其余通知：文字按 lib/voices.mjs 的 NOTICES 表，发送者是职位的带上它的头像。返回 macNotify 的三个参数
export function noticeArgs(kind, vars, opts = {}) {
  const n = notice(kind, vars, loadRoles());
  return [n.title, n.body, { ...(n.sender ? { sender: n.sender } : {}), ...opts }];
}

// ---------- 项目样板 ----------
// 样板放在 templates/样板/<id>.json；格式不对、依赖有环或重名的单份跳过，不影响其他样板
export const SAMPLES_DIR = path.join(TEMPLATES, '样板');

function isValidSampleGraph(tasks) {
  const ids = new Set(tasks.map((t) => t.key));
  const children = taskChildren(tasks.map((t) => ({ id: t.key, after: t.after })));
  for (const parent of children.keys()) if (!ids.has(parent)) return false;
  const remaining = new Map(tasks.map((t) => [t.key, t.after.length]));
  const ready = tasks.filter((t) => !remaining.get(t.key)).map((t) => t.key);
  for (let i = 0; i < ready.length; i++) {
    for (const child of children.get(ready[i]) || []) {
      const count = remaining.get(child) - 1;
      remaining.set(child, count);
      if (!count) ready.push(child);
    }
  }
  return ready.length === tasks.length;
}

function parseSample(data) {
  if (!isPlainObject(data)) return null;
  const id = typeof data.id === 'string' ? data.id.trim() : '';
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(id)) return null;
  const label = typeof data.label === 'string' ? data.label.trim() : '';
  const firstPrompt = typeof data.firstPrompt === 'string' ? data.firstPrompt.trim() : '';
  if (!label || typeof data.note !== 'string' || typeof data.idea !== 'string' || !firstPrompt) return null;
  let name;
  try {
    name = validateProjectName(data.name);
  } catch {
    return null;
  }
  if (!Array.isArray(data.tasks) || !data.tasks.length) return null;
  const keys = new Set();
  const tasks = [];
  for (const raw of data.tasks) {
    if (!isPlainObject(raw)) return null;
    const key = typeof raw.key === 'string' ? raw.key.trim() : '';
    const title = typeof raw.title === 'string' ? raw.title.trim() : '';
    const who = typeof raw.who === 'string' ? raw.who.trim() : '';
    const afterRaw = raw.after === undefined ? [] : raw.after;
    const desc = raw.desc === undefined ? '' : raw.desc;
    if (!key || key !== raw.key || keys.has(key) || !title || !who) return null;
    if (!Array.isArray(afterRaw) || afterRaw.some((a) => typeof a !== 'string' || !a.trim() || a !== a.trim())) return null;
    if (typeof desc !== 'string') return null;
    keys.add(key);
    tasks.push({ key, title, who, after: [...new Set(afterRaw)], desc });
  }
  if (!isValidSampleGraph(tasks)) return null;
  return { id, label, note: data.note.trim(), name, idea: data.idea.trim(), tasks, firstPrompt };
}

export function listSamples(dir = SAMPLES_DIR) {
  let entries;
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return [];
  }
  const files = entries
    .filter((e) => e.isFile() && e.name.endsWith('.json') && !e.name.startsWith('.'))
    .map((e) => e.name)
    .sort((a, b) => a.localeCompare(b));
  const out = [];
  const seen = new Set();
  for (const file of files) {
    const sample = parseSample(readJSON(path.join(dir, file), null));
    if (!sample || seen.has(sample.id)) continue;
    seen.add(sample.id);
    out.push(sample);
  }
  return out;
}

export function findSample(id, dir = SAMPLES_DIR) {
  const key = typeof id === 'string' ? id.trim() : '';
  if (!key) return null;
  return listSamples(dir).find((s) => s.id === key) || null;
}

function resolveSampleWho(who, roles) {
  if (who === 'user') return 'user';
  if (roles.some((r) => r.id === who)) return who;
  const main = roles.find((r) => r.main) || roles[0];
  return main?.id || 'pm';
}

export function applySample(project, sample) {
  const added = withTaskGraph(project, (data) => {
    const roles = loadRoles();
    const mapped = sample.tasks.map((t) => ({
      key: t.key,
      title: t.title,
      who: resolveSampleWho(t.who, roles),
      after: t.after,
      desc: t.desc ?? '',
    }));
    const rows = validateTaskBatch(data.tasks, mapped);
    const ids = new Map(rows.map((r, i) => [r.key, 't' + (data.next + i)]));
    const created = rows.map((r) => newTask(data, {
      ...r,
      after: r.after.map((a) => ids.get(a) ?? a),
      by: 'user',
    }, false));
    saveTasks(project, data, 'user');
    return created;
  });
  for (const t of added) taskEvent(project, 'add', t, 'user');
  return added;
}
