// 中控网页的后端：只监听本机。项目状态看 Claude Code 钩子报上来的事件，管小 AI 工单、任务图和待处理
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { ensureToolPaths, execFile, insidePath, killChild, openPath, parsePickFolderResult, pathKey, platformName, powershellArgs, powershellCommand, realPath, samePath, spawn, spawnSync, userHome } from '../lib/platform.mjs';
import { fileURLToPath } from 'node:url';
import * as C from '../lib/core.mjs';
import { jobTitle, projectEventStates, projectFeed, projectSessionList, projectSessionStates } from '../lib/feed.mjs';
import { startMeeting, getMeeting, listMeetings, followUp, shutdownMeetings } from '../lib/meeting.mjs';
import * as history from '../lib/history.mjs';
import { runFreezeReminders } from '../lib/freeze.mjs';
import { startTaskPlan, taskPlanResult } from '../lib/task-plan.mjs';
import { financeDir, getReport, hasDueReports, listReports, quotaSampler, reportScheduler, reportWaitingForQuota, retryReportText } from '../lib/finance.mjs';
import { LEDGER_WAIT_MS, ledgerUpdated, readTaskLedger, reportGate } from '../lib/ledger.mjs';
import { readProjectParts, readTaskParts } from '../lib/task-parts.mjs';
import { askNoticeVars, covers, cooldowns, readContext, releaseCover, startCover, watchQuota } from '../lib/relay.mjs';
import { span } from '../lib/voices.mjs';
import { ensureFreshModels, formatModelCatalog, modelLabels } from '../lib/models.mjs';
import { followModels } from '../lib/model-follow.mjs';
import { claudeReadDue, claudeUsage, codexUsage, engineUsage, geminiReadDue, lowQuota, refreshClaudeUsage, refreshCodexUsage, refreshGeminiUsage } from '../lib/usage.mjs';
import { allPauseStates, resumePause, watchPause } from '../lib/pause.mjs';
import { dispatchQueuedJobs } from '../lib/zk.mjs';
import { formationNames } from '../lib/formation-file.mjs';
import { pageFormations, pageRuns, resumeRuns } from '../lib/formation-run.mjs';
import { projectStage } from '../lib/project-stage.mjs';
import { avatarEntryMeta } from '../lib/avatar-meta.mjs';
import { buildSidebar } from '../lib/sidebar.mjs';
import { listDecisions, revertDecision } from '../lib/decisions.mjs';
import { answerInbox, checkAutoConfirm, chooseInbox } from '../lib/secretary.mjs';
import { applyPlan, assignRole, deletePlan, engineOff, engineOn, enginesOff, listPlans, savePlan } from '../lib/team-switch.mjs';
import { ensureHealthSince, resolveFixedHealthInbox, runHealthCheck, setupHealth, syncHealthInbox, syncProjectSettingsInbox } from '../lib/health.mjs';
import { checkSetup, dismissSetup, getSetup, onEngineReady, openClaude, quotaErrorStale, setupCheckDue, updateTips } from '../lib/setup.mjs';
import { startInstall, startLogin, stopInstall, stopInstallNow } from '../lib/setup-install.mjs';
import { mainState, openMain, switchMain } from '../lib/main-switch.mjs';
import { isNameOnlySkill, nativeSkillDir, nativeSkills } from '../lib/native-skills.mjs';
import { matchesApi } from '../lib/match-page.mjs';
import { jobsWithVs } from '../lib/match.mjs';
import { checksProject, checksView, formationsApi, nestedText, packsApi, runsApi, withOutcome } from '../lib/run-page.mjs';
import { NoShieldError, switchSelf } from '../lib/check-switch.mjs';
import { copyDiff } from '../lib/copy-diff.mjs';
import { pageRecord } from '../lib/formation-record.mjs';
import { oddsOf, trackRecords } from '../lib/track.mjs';

const APP = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC = path.join(APP, 'public');
const ZK = path.join(C.ZK_HOME, 'lib', 'zk.mjs');
const AVATARS = path.join(C.ZK_HOME, 'avatars');
const avatarUrl = (file) => `/avatars/${encodeURIComponent(file)}`;
function pageLibrary(lib, roles) {
  const names = { pm: roles.find((r) => r.id === 'pm')?.name || '项目经理', cfo: roles.find((r) => r.id === 'cfo')?.name || '财务官' };
  const imageName = (v) => {
    const role = /^ai-(?:claude|chatgpt|gemini)-(pm|cfo)\.webp$/.exec(v.file)?.[1];
    return role && v.name ? v.name.replace(/ · .+$/, () => ' · ' + names[role]) : v.name || v.file;
  };
  return lib.map((v) => ({
    file: v.file, name: imageName(v), engine: v.engine || null,
    url: avatarUrl(v.file), faceUrl: avatarUrl(v.faceFile), crop: v.crop,
    ...avatarEntryMeta(AVATARS, v.file, v, v.head, avatarUrl(v.file)),
  }));
}

function roleAvatar(role, lib, engine) {
  const av = C.roleImage(role, lib, { engine });
  return {
    avatarUrl: av ? avatarUrl(av.file) : null,
    faceUrl: av ? avatarUrl(av.faceFile) : null,
    crop: av?.crop || null,
    customAvatar: !!av?.custom,
  };
}

// 换人预览、恢复默认、临时换家和顶班都从同一套默认头像里取，不把显示字段写进职位表。
function roleAvatars(roles, lib) {
  const ids = new Set([...roles.map((r) => r.id), 'temp']);
  return Object.fromEntries([...ids].map((id) => [id, Object.fromEntries(
    Object.keys(C.ENGINES).map((engine) => [engine, roleAvatar({ id, engine }, lib)]),
  )]));
}

let cfg = C.loadConfig();
const PORT = Number(process.env.ZK_PORT || cfg.port || 7788);
// 版本号：启动脚本和 Mac 软件靠它认出还在跑的旧后台，换成新的
export const ZK_VERSION = '75';
export const STARTED_AT = Date.now();
const HOST = '127.0.0.1';
const TOKEN = crypto.randomBytes(16).toString('hex');

if (!/UTF-?8/i.test(process.env.LANG || '')) process.env.LANG = 'en_US.UTF-8';
// 后台如果从某个 Claude 对话的终端里启动，不能继承那个对话的 ZK_SESSION / CLAUDE_CODE_SESSION_ID，否则后台建的待处理会挂到该对话名下
delete process.env.ZK_SESSION;
delete process.env.CLAUDE_CODE_SESSION_ID;

const WEB_REVERT_LOCK = { waitMs: 3000, busy: '有对话正在合并，稍后再撤回' };

// ---------- 状态 ----------
// 每个项目的对话状态：钩子给每个对话写的最新状态（state/sessions，最近 7 天改过的），按项目合并。
// 一个状态文件都还没有（刚升级、还没有对话触发过新钩子）时，退回按事件文件里每个项目的最后一件事算。
// 事件到状态的对应（STATE_OF_EVENT、isSessionEvent，含 resume：批准以后接着干活）在 lib/feed.mjs。
// 等批准不改项目状态（之前在干活就还是干活中），还没批准的对话单独列在每个项目的 approvals 里
function projectStates(records, events) {
  return records ? projectSessionStates(records) : projectEventStates(events ?? C.recentEvents());
}

// 这个项目开着的每个主控对话（页面上两个及以上时按对话分开显示）：字段见开发说明的 projects[].sessions。
// 每个对话只读记录文件尾（正在干的那一步、上下文），标题走 sessionTitle 的增量缓存
function projectSessions(p, records, contexts, nowMs) {
  if (!records?.some((r) => r?.project === p.name)) return [];
  return projectSessionList(records, {
    project: p.name,
    tasks: C.loadTasks(p.name).tasks,
    nowMs,
    staleHours: cfg.sessions?.staleHours ?? 4,
    detail: (r, state) => (r.engine && r.engine !== 'claude'
      ? { title: null, action: null, context: null }
      : {
        title: history.sessionTitle(r.transcript),
        action: state === 'working' ? history.transcriptAction(r.transcript) : null,
        context: r.transcript ? projectContext(p.name, r, contexts) : null,
      }),
  });
}

// 自查结果缓存 60 秒，避免每 2 秒一次的 /api/state 轮询反复扫日志和日报；
// 职位表版本或停用工具变化时立刻重算，自查本身出错时返回空列表不拖垮接口。
const HEALTH_CACHE_MS = 60000;
let healthCache = null;
function invalidateHealthCache() {
  healthCache = null;
}
function cachedHealthCheck({ nowMs, rolesSnap, off, jobs, usage, cfg, setupEngines }) {
  const key = `${rolesSnap.version}|${Object.keys(off).sort().join(',')}|${JSON.stringify(setupEngines)}`;
  if (healthCache && healthCache.key === key && nowMs - healthCache.at < HEALTH_CACHE_MS) {
    return healthCache.value;
  }
  let value = [];
  try {
    value = runHealthCheck({ now: nowMs, roles: rolesSnap.roles, enginesOff: off, jobs, usage, cfg, setupEngines });
  } catch (e) {
    console.error('中控自查失败', e?.message || e);
  }
  healthCache = { at: nowMs, key, value };
  return value;
}

// 等网络重试的进程已经不在时，只在返回结果里去掉 retrying，不改磁盘文件
function dropDeadRetry(j) {
  if (!j?.retrying || !j.netRetryAt || C.waitingNetworkRetry(j)) return j;
  const { retrying: _, ...rest } = j;
  return rest;
}

// 状态页只发最近 200 张，老账要用全部。两处接口共用上一次的统计。
let trackCache;
function cachedTracks(jobs) {
  const key = jobs.map((j) => `${j.id}:${j.status}:${j.outcome}:${j.ended}`).join('|');
  if (trackCache?.key !== key) trackCache = { key, records: trackRecords(jobs) };
  return trackCache.records;
}

function jobsWithOdds(jobs, allJobs) {
  const tracks = cachedTracks(allJobs);
  const seen = new Set();
  return jobs.map((job) => {
    if (job.mode !== 'write' || !job.worktree) return job;
    const key = pathKey(job.worktree);
    if (seen.has(key)) return job;
    seen.add(key); // 最新一张还在做，前一张也不提醒
    if (job.status !== 'done' || job.outcome) return job;
    const odds = oddsOf(job, tracks, allJobs);
    return odds ? { ...job, odds } : job;
  });
}

function snapshotState() {
  const usage = engineUsage();
  cfg = C.loadConfig();
  const records = C.readSessionStates();
  const events = C.recentEvents();
  const states = projectStates(records, events);
  const sessionProjects = new Map();
  for (const r of records || []) {
    const sid = C.cleanSession(r?.session);
    if (sid && r.project) sessionProjects.set(sid, r.project);
  }
  const allJobs = C.listJobs(Infinity);
  const jobs = allJobs.slice(0, 200).map((j) => {
    const out = dropDeadRetry(j);
    if (j.source === 'finance' || j.source === 'task-plan') {
      if (!Object.hasOwn(out, 'fromProject')) return out;
      const { fromProject: _, ...rest } = out;
      return rest;
    }
    const from = j.fromProject || (j.session ? sessionProjects.get(C.cleanSession(j.session)) : null);
    if (from && from !== j.project) return out.fromProject === from ? out : { ...out, fromProject: from };
    if (!Object.hasOwn(out, 'fromProject')) return out;
    const { fromProject: _, ...rest } = out;
    return rest;
  });
  const inbox = C.listInbox();
  const contexts = claudeContexts();
  const lib = C.avatarLibrary();
  const rolesSnap = C.rolesSnapshot();
  const nowMs = Date.now();
  const mainEng = C.mainEngine(rolesSnap.roles);
  const projects = C.listProjects().map((p) => {
    const s = states.get(p.name);
    const state = s?.state || 'off';
    const isClaudeSession = !s?.engine || s.engine === 'claude';
    return {
      ...p,
      state,
      stage: projectStage({ project: p.name, inbox, sessions: records, events, jobs, now: nowMs }),
      since: s?.since ?? null,
      approvals: s?.approvals || [],
      mainAction: state === 'working' && isClaudeSession && mainEng === 'claude' ? mainActionFor(p, s.transcript) : null,
      runningJobs: jobs.filter((j) => (j.project === p.name || j.fromProject === p.name) && j.status === 'running').length,
      context: s?.transcript && isClaudeSession ? projectContext(p.name, s, contexts) : null,
      sessions: projectSessions(p, records, contexts, nowMs),
    };
  });
  const off = enginesOff();
  const setup = getSetup(projects);
  const cool = cooldowns(nowMs);
  const pauses = allPauseStates({ usage, cfg, now: nowMs });
  const main = mainState({ now: nowMs, usage, cfg, roles: rolesSnap.roles, off, setup: setup.engines, cool, pauses });
  const health = cachedHealthCheck({ nowMs, rolesSnap, off, jobs, usage, cfg, setupEngines: setup.engines });
  const visible = jobsWithOdds(cfg.formations?.enabled === true ? jobsWithVs(jobs) : jobs, allJobs);
  return {
    now: Date.now(),
    projects,
    // 技能证据和调用统计只在历史接口取，避免随状态轮询重复传输。
    jobs: visible.map(({ assignedSkills, actualModel, usage, toolCount, errorCount, firstError, skills, context, checks, hints, ...j }) =>
      ({ ...j, ...(hints?.length ? { hinted: true } : {}),
        ...(Array.isArray(checks) ? { checks: checks.map(({ tail, ...check }) => check) } : {}), title: jobTitle(j.task), task: j.task?.length > 4000 ? j.task.slice(0, 4000) + '…' : j.task })),
    // canReply：主控问的、没有按钮的，页面上画回复框（等批准、上下文快满、自查这些提醒不画）
    inbox: inbox.map((i) => ({ ...i, canReply: C.canReplyInbox(i) })),
    archived: C.listArchived(),
    rolesVersion: rolesSnap.version,
    roles: pageRoles(rolesSnap.roles, lib),
    avatarLibrary: pageLibrary(lib, rolesSnap.roles),
    roleAvatars: roleAvatars(rolesSnap.roles, lib),
    ...skillsState(),
    engines: C.ENGINES,
    cooldowns: cool,
    usage,
    // 额度快用完的（过了 failover.warnAt）、达到阈值暂停派活的、正在顶班的职位：成员栏、额度面板、职位页标出来
    lowQuota: Object.fromEntries(Object.keys(C.ENGINES).map((e) => [e, lowQuota(e, { usage, cfg })]).filter(([, l]) => l)),
    pauses,
    // 停用的工具（停用的 pauses[engine].window 是 'off'）和团队方案（新的在前）
    enginesOff: off,
    setup,
    main,
    health,
    teamPlans: listPlans(),
    covers: covers(),
    warnAt: cfg.failover?.warnAt ?? 85,
    // 任务上「怎么做」能选哪几种；总开关关着是空的，页面就不出这一栏
    formations: cfg.formations?.enabled === true ? formationNames() : [],
    modelLabels: modelLabels(),
    models: {
      claude: cfg.claude.model,
      codexWrite: cfg.codex.write.model,
      codexReview: cfg.codex.review.model,
      deepseekWrite: cfg.deepseek?.write?.model || 'deepseek-flash',
      deepseekReview: cfg.deepseek?.review?.model || 'deepseek-flash',
      gemini: cfg.gemini.model,
    },
  };
}

const OVERVIEW_DONE_MS = 24 * 3600000;

function parseTimeMs(v) {
  if (typeof v === 'number' && Number.isFinite(v)) return v;
  if (typeof v === 'string' && v) {
    const ms = Date.parse(v);
    if (Number.isFinite(ms)) return ms;
  }
  return null;
}

// 全局总览页数据：只汇总各项目任务图里 doing、blocked 和 24 小时内 done 的任务（项目阶段、外派任务和待处理均由 /api/state 提供）
function snapshotOverview() {
  const nowMs = Date.now();
  const doneCutoff = nowMs - OVERVIEW_DONE_MS;
  const blocked = [];
  const doing = [];
  const done = [];

  for (const p of C.listProjects()) {
    const list = C.loadTasks(p.name).tasks || [];
    for (const t of list) {
      if (!t || !Object.hasOwn(C.TASK_STATUS, t.status)) continue;
      if (t.status !== 'doing' && t.status !== 'blocked' && t.status !== 'done') continue;
      const updated = t.updated ?? t.statusSince ?? t.created ?? null;
      const updatedMs = parseTimeMs(updated);
      if (t.status === 'done' && (updatedMs == null || updatedMs < doneCutoff)) continue;
      const item = {
        project: p.name,
        id: t.id,
        title: t.title,
        who: t.who,
        status: t.status,
        ...(updated != null ? { updated } : {}),
        ...(t.statusSince ? { statusSince: t.statusSince } : {}),
        ...(t.note ? { note: t.note } : {}),
      };
      if (t.status === 'blocked') blocked.push(item);
      else if (t.status === 'doing') doing.push(item);
      else done.push(item);
    }
  }

  const byUpdatedDesc = (a, b) => (parseTimeMs(b.updated) ?? 0) - (parseTimeMs(a.updated) ?? 0);
  blocked.sort(byUpdatedDesc);
  doing.sort(byUpdatedDesc);
  done.sort(byUpdatedDesc);

  return {
    now: nowMs,
    tasks: { blocked, doing, done },
  };
}

// 页面用的职位表：职位本身的字段加上页面显示用的（只读、工具名、干活方式名、头像）。
// GET /api/state 和换人、停用、套用方案的接口返回同一个形状
function pageRoles(roles, lib = C.avatarLibrary()) {
  return roles.map((r) => ({
    ...r,
    readOnly: C.roleReadOnly(r),
    engineLabel: C.ENGINES[r.engine].label,
    modeLabel: C.MODE_LABEL[r.mode],
    ...roleAvatar(r, lib),
  }));
}

// 换人、停用、方案接口出错：版本对不上 409（照 /api/roles），缺干活方式 400 带 code 和能选的方式，其余按错误上的 status，
// 没写 status 的：系统错误（写不了文件这类，带 code）500，别的 400
function switchError(res, e) {
  if (e instanceof C.RolesChangedError) throw e;
  if (e.code === 'need-mode') return send(res, 400, { error: e.message, code: 'need-mode', modes: e.modes || [] });
  return send(res, e.status || (e.code ? 500 : 400), { error: e.message });
}

// 技能库：页面只要名字、说明和编号，不给本机路径
function skillsState() {
  const { skills, missing } = C.skillLibrary();
  return { skills: skills.map(({ id, name, description }) => ({ id, name, description })), skillsMissing: missing };
}

function findProject(name) {
  return C.listProjects().find((p) => p.name === name) || null;
}

function runZk(args, options = {}) {
  const r = spawnSync(process.execPath, [ZK, ...args], { encoding: 'utf8', env: process.env, ...options });
  return { ok: r.status === 0, out: ((r.stdout || '') + (r.stderr || '')).trim() };
}

function runStop(id) {
  return new Promise((resolve) => {
    execFile(process.execPath, [ZK, 'stop', id], { encoding: 'utf8' }, (err, stdout, stderr) => {
      const out = ((stdout || '') + (stderr || '')).trim();
      resolve({ ok: !err, out: out || err?.message || '' });
    });
  });
}

export function dispatchReport(role, id, prompt) {
  return runZk(['role', role, financeDir, '-'], { cwd: financeDir, input: prompt, env: { ...process.env, ZK_FINANCE_JOB: id } });
}

const reportResponse = (report) => ({ ...report, waitingForQuota: reportWaitingForQuota(report) });

// 「看改动」：{ diff, tree, files }。副本还在、还没处理的才有 tree 和 files，读不出来就抛错
async function jobDiff(job) {
  if (job.mode === 'review' && job.diffFile) return { diff: C.readText(job.diffFile, '（找不到改动记录文件）') };
  if (!job.outcome && job.worktree && fs.existsSync(job.worktree)) return copyDiff(job);
  return { diff: job.outcome === 'adopted' ? '（该改动已采纳并合并，可在项目版本记录中查看）' : '（没有可看的改动）' };
}

const HOME = userHome();

// ---------- 额度 ----------
function claudeContexts() {
  return C.readJSON(path.join(C.STATE, 'usage-claude.json'), {})?.contexts || {};
}
// 右边栏的上下文：从这个项目当前那个主控对话的记录里算（桌面软件不跑状态栏，状态栏记的数可能是别的对话、很久以前的）。
// 状态栏记的窗口大小只在会话号对得上时用，否则按配置或模型推，和历史页、上下文提醒同一个算法
function projectContext(project, s, contexts) {
  if (s?.engine && s.engine !== 'claude') return null;
  const c = history.latestClaudeContext(s.transcript, history.statusWindow(contexts, project, s.session), cfg.claude.contextWindow);
  if (!c?.window) return null;
  return { used: Math.round((1000 * c.used) / c.window) / 10, tokens: c.used, size: c.window };
}


// ---------- 主控现在在做什么：读 Claude Code 的会话记录 ----------
// fromHook：决定项目状态的那个对话的记录文件
function transcriptFor(p, fromHook) {
  if (fromHook && fs.existsSync(fromHook)) return fromHook;
  // 还没收到钩子：按 Claude Code 的目录规则找这个项目最新的会话记录
  const dir = path.join(HOME, '.claude', 'projects', p.dir.replace(/[^a-zA-Z0-9]/g, '-'));
  try {
    const files = fs
      .readdirSync(dir)
      .filter((f) => f.endsWith('.jsonl'))
      .map((f) => ({ f: path.join(dir, f), m: fs.statSync(path.join(dir, f)).mtimeMs }))
      .sort((a, b) => b.m - a.m);
    return files[0]?.f || null;
  } catch {
    return null;
  }
}

// 按记录文件缓存（history.transcriptAction）：同一项目几个对话各算各的，不会互相顶掉
function mainActionFor(p, transcript) {
  return history.transcriptAction(transcriptFor(p, transcript));
}

// ---------- HTTP ----------
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
};

const okHosts = new Set([`127.0.0.1:${PORT}`, `localhost:${PORT}`]);
const okOrigins = new Set([`http://127.0.0.1:${PORT}`, `http://localhost:${PORT}`]);
const hostOk = (req) => okHosts.has(String(req.headers.host || ''));
const originOk = (req) => !req.headers.origin || okOrigins.has(req.headers.origin);

function send(res, code, body, type = 'application/json; charset=utf-8') {
  const data = typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body);
  res.writeHead(code, { 'Content-Type': type, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
  res.end(data);
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('error', reject);
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size <= 12 * 1024 * 1024) chunks.push(chunk);
      else reject(Object.assign(new Error('请求内容太大'), { status: 413 }));
    });
    req.on('end', () => {
      try { resolve(size ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {}); }
      catch { resolve({}); }
    });
  });
}

function serveFile(res, file, type) {
  fs.readFile(file, (err, data) => {
    if (err) return send(res, 404, '没找到', 'text/plain; charset=utf-8');
    send(res, 200, data, type || MIME[path.extname(file)] || 'application/octet-stream');
  });
}

// 系统的「选择文件夹」窗口（Mac 用 osascript，Windows 用 lib/win/pick-folder.ps1）。窗口出现在最前面；点取消返回 cancelled，出错返回 error
function pickFolder(promptText = '选一个已有的项目文件夹') {
  const plat = platformName();
  if (plat === 'win') {
    const script = path.join(C.ZK_HOME, 'lib', 'win', 'pick-folder.ps1');
    const prompt = String(promptText || '选一个已有的项目文件夹');
    const args = powershellArgs(script, ['-Prompt', prompt], { sta: true });
    return new Promise((resolve) => {
      execFile(powershellCommand(), args, { timeout: 10 * 60000, encoding: 'utf8' }, (err, out, errOut) => {
        resolve(parsePickFolderResult(err, out, errOut));
      });
    });
  }
  if (plat !== 'mac') return Promise.resolve({ error: '当前系统不支持弹出选择窗口，请直接填写文件夹名或路径' });
  const safe = String(promptText || '选一个已有的项目文件夹').replace(/["\\]/g, '');
  const script = ['activate', `POSIX path of (choose folder with prompt "${safe}")`];
  return new Promise((resolve) => {
    execFile('osascript', script.flatMap((l) => ['-e', l]), { timeout: 10 * 60000, encoding: 'utf8' }, (err, out, errOut) => {
      if (!err) return resolve({ path: out.trim().replace(/(.)\/$/, '$1') });
      if (/-128|cancel|取消/i.test(`${errOut} ${err.message}`)) return resolve({ cancelled: true });
      resolve({ error: '选择窗口没能打开：' + String(errOut || err.message).trim().slice(0, 200) });
    });
  });
}

async function handleApi(req, res, url) {
  const parts = url.pathname.split('/').filter(Boolean).map(decodeURIComponent); // ['api', ...]
  const method = req.method;
  const body = method === 'POST' ? await readBody(req) : {};

  if (parts[1] === 'main' && method === 'POST' && parts.length === 2) {
    try {
      const r = switchMain(body?.engine, { project: typeof body?.project === 'string' && body.project.trim() ? body.project.trim() : null });
      try { resolveFixedHealthInbox(); } catch {}
      invalidateHealthCache();
      return send(res, 200, r);
    } catch (e) {
      return send(res, e.status || (e.code ? 500 : 400), { error: e.status ? e.message : e.code ? '切换失败，请稍后重试' : e.message });
    }
  }
  if (parts[1] === 'setup') {
    if (method === 'GET' && parts.length === 2) return send(res, 200, getSetup());
    if (method === 'POST') {
      if (parts.length === 3 && parts[2] === 'check') return send(res, 200, await checkSetup());
      if (parts.length === 3 && parts[2] === 'dismiss') return send(res, 200, dismissSetup(body?.dismissed));
      if (parts.length === 3 && parts[2] === 'tips') return send(res, 200, updateTips(body));
      if (parts.length === 3 && (parts[2] === 'install' || parts[2] === 'login')) {
        if ('ZK_JOB' in process.env) return send(res, 403, { error: '外派任务里不能安装或登录工具' });
        try {
          const next = parts[2] === 'install' ? startInstall(body?.tool) : await startLogin(body?.tool);
          return send(res, 200, next);
        } catch (e) {
          return send(res, e.status || (e.code ? 500 : 400), { error: e.message });
        }
      }
      if (parts.length === 4 && parts[2] === 'install' && parts[3] === 'stop') {
        if ('ZK_JOB' in process.env) return send(res, 403, { error: '外派任务里不能停止安装' });
        try {
          return send(res, 200, await stopInstall());
        } catch (e) {
          return send(res, e.status || (e.code ? 500 : 400), { error: e.message });
        }
      }
    }
  }

  // 职位页的模型下拉框：每家能用哪些模型（?refresh=1 重新问一遍各家）
  if (method === 'GET' && parts[1] === 'models' && parts.length === 2) {
    const curCfg = C.loadConfig();
    const refresh = url.searchParams.get('refresh') === '1';
    const cat = await ensureFreshModels({ cfg: curCfg, force: refresh });
    if (refresh && PORT === Number(curCfg.port || 7788)) {
      try {
        const followed = followModels(cat, { cfg: curCfg });
        if (followed.changed.length) {
          try { resolveFixedHealthInbox(); } catch {}
          invalidateHealthCache();
        }
      } catch (e) {
        console.error('自动换新模型失败', e.message);
      }
    }
    return send(res, 200, formatModelCatalog(cat, curCfg));
  }
  // 新建项目或设置忽略文件夹时选文件夹：弹出系统的选择窗口，返回选中的路径、默认的项目名和能不能用
  if (method === 'POST' && parts[1] === 'pick-folder' && parts.length === 2) {
    const promptText = body?.purpose === 'ignore' ? '选一个要忽略的文件夹' : '选一个已有的项目文件夹';
    const r = await pickFolder(promptText);
    if (r.path) Object.assign(r, { name: C.defaultProjectName(r.path), problem: C.linkProblem(r.path) });
    return send(res, 200, r);
  }
  // 页面设置：读取当前生效值与默认值；提交改动过的项，校验后原子写入 state/settings.json（不动 config.json）并立即生效
  if (parts[1] === 'config' && parts.length === 2) {
    if (method === 'GET') return send(res, 200, C.editableConfig());
    if (method === 'POST') {
      try {
        const saved = C.updateConfig(body);
        cfg = C.loadConfig();
        return send(res, 200, saved);
      } catch (e) {
        return send(res, e.status || (e.code ? 500 : 400), {
          error: e.message,
          ...(e.field ? { field: e.field } : {}),
          ...(e.errors ? { errors: e.errors } : {}),
        });
      }
    }
  }

  if (method === 'GET' && parts[1] === 'reports') {
    if (parts.length === 2) {
      const kind = url.searchParams.get('kind');
      if (!['daily', '7d', 'weekly'].includes(kind)) return send(res, 400, { error: '请选择日报、最近 7 天或周报' });
      return send(res, 200, { items: listReports(kind) });
    }
    const report = parts.length === 4 && getReport(parts[2], parts[3]);
    return report ? send(res, 200, reportResponse(report)) : send(res, 404, { error: '这一期没有报表' });
  }
  if (method === 'POST' && parts[1] === 'reports' && parts.length === 5 && parts[4] === 'retry') {
    try {
      const report = retryReportText(parts[2], parts[3]);
      try { resolveFixedHealthInbox(); } catch {}
      invalidateHealthCache();
      return send(res, 200, reportResponse(report));
    } catch (e) {
      if (e instanceof C.LockBusyError) return send(res, 409, { error: e.message });
      return send(res, e.status || 500, { error: e.status ? e.message : '没能开始补写，请稍后重试' });
    }
  }

  if (parts[1] === 'meetings') {
    if (parts.length === 2) {
      if (method === 'POST') return send(res, 200, startMeeting(body));
      if (method === 'GET') {
        const project = url.searchParams.get('project');
        // 还挂着散会中、写纪要中的，经 getMeeting 认一下：上次后台没走完的会改成失败提示
        const meetings = listMeetings({ project: project || undefined, status: url.searchParams.get('status') })
          .map((m) => (m.ending || m.summarizing ? getMeeting(m.id).meta : m));
        return send(res, 200, { meetings });
      }
    }
    const room = getMeeting(parts[2]);
    const action = parts[3];
    if (method === 'GET' && parts.length === 3) return send(res, 200, { meta: room.meta, messages: room.messages,
      summary: room.meta.ended ? C.readText(path.join(room.dir, 'summary.md')) : null, usage: room.usage() });
    if (method === 'GET' && action === 'files' && parts.length === 5) {
      const file = room.image(parts[4]);
      const type = path.extname(file).slice(1);
      return serveFile(res, file, 'image/' + (type === 'jpg' ? 'jpeg' : type));
    }
    if (method === 'GET' && action === 'stream' && parts.length === 4) {
      const after = Number(url.searchParams.get('after') || req.headers['last-event-id'] || 0);
      if (!Number.isSafeInteger(after) || after < 0) return send(res, 400, { error: '无效的消息序号' });
      res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff' });
      const unsubscribe = room.subscribe(after, (name, data) => {
        const id = name === 'message' ? 'id: ' + (data.updatedSeq || data.seq) + '\n' : '';
        res.write(id + 'event: ' + name + '\ndata: ' + JSON.stringify(data) + '\n\n');
      });
      const timer = setInterval(() => res.write(': keepalive\n\n'), 20000);
      res.once('close', () => { clearInterval(timer); unsubscribe(); });
      return;
    }
    if (method === 'POST' && parts.length === 4) {
      const quota = () => {
        const short = codexUsage()?.short;
        return claudeUsage()?.short?.used >= 80 || ((!short?.minutes || short.minutes === 300) && short?.used >= 80);
      };
      switch (action) {
        case 'upload': return send(res, 200, room.upload(body.dataUrl));
        case 'say': case 'again': case 'pm': return send(res, 200, room.startRound(action, body, quota));
        case 'retry': return send(res, 200, room.retry(body.seat, quota));
        case 'skip': return send(res, 200, room.skip(body.seat));
        case 'interrupt': room.requireOpen(); await room.interrupt(); return send(res, 200, room.meta);
        case 'end': return send(res, 200, await room.end());
        case 'summary': return send(res, 200, await room.regenerateSummary());
        case 'tasks': return send(res, 200, room.accept(body.accept));
      }
    }
    return send(res, 404, { error: '没有这个会议接口' });
  }

  if (method === 'GET' && parts[1] === 'history') {
    const query = url.searchParams;
    if (parts.length === 3) {
      switch (parts[2]) {
        case 'calls': return send(res, 200, history.callsPage(query));
        case 'events': return send(res, 200, history.eventPage(query));
        case 'skills': return send(res, 200, history.skillsPage(query));
        case 'contexts': return send(res, 200, history.historyContexts());
        case 'health': {
          const codex = codexUsage();
          const report = history.healthChecks({ Claude: claudeUsage()?.updated, Codex: codex?.updated }, Date.now(), { auto: { Codex: codex?.auto && !C.enginesOff().codex } });
          const setup = setupHealth();
          // 异常项已由 /api/state 的 health 列出，清单只补充正常项和提示。
          if (setup.ok) report.checks.unshift(setup);
          return send(res, 200, report);
        }
      }
    }
    if (parts[2] === 'detail' && ((parts[3] === 'job' && parts.length === 5) ||
      (parts[3] === 'turn' && parts.length === 6 && /^\d+$/.test(parts[5])))) {
      const detail = history.historyDetail(parts[3], parts[4], parts[5]);
      return send(res, detail ? 200 : 404, detail || { error: '没有这条调用' });
    }
    return send(res, 404, { error: '没有这个接口' });
  }

  if (method === 'GET' && parts[1] === 'state') {
    return send(res, 200, snapshotState());
  }

  if (method === 'GET' && parts[1] === 'overview' && parts.length === 2) {
    return send(res, 200, snapshotOverview());
  }

  // 任务面板里看一局怎么跑：这件任务最近 10 局
  if (method === 'GET' && parts[1] === 'runs' && parts.length === 2) {
    const jobs = C.readJobs();
    return send(res, 200, withOutcome(pageRuns(url.searchParams.get('project'), url.searchParams.get('task'), jobs), jobs));
  }

  // 「阵型」页：有哪些阵型、现在派活会是谁上场、读不懂的文件、最近 20 局、每种走完几局
  if (method === 'GET' && parts[1] === 'formations' && parts.length === 2) {
    const jobs = C.readJobs();
    const tracks = cachedTracks(jobs).map(({ repo, ...track }) => track);
    return send(res, 200, { ...withOutcome(pageFormations(jobs), jobs), tracks });
  }

  // 「阵型」页的成绩单：拿旧活考过的最近 10 批
  if (method === 'GET' && parts[1] === 'formations' && parts[2] === 'record' && parts.length === 3) {
    return send(res, 200, pageRecord());
  }

  if (method === 'GET' && parts[1] === 'sidebar' && parts.length === 2) {
    const data = buildSidebar({ record: true });
    const roles = C.loadRoles();
    const roleById = new Map(roles.map((r) => [r.id, r]));
    const lib = C.avatarLibrary();
    const faceOf = (role, engine) => {
      if (!role) return null;
      const av = roleAvatar(role, lib, engine);
      return av.faceUrl ? { url: av.faceUrl, crop: av.crop?.face || ['cover', 50, 20] } : null;
    };
    const working = (data.working || []).map((w) => ({
      ...w,
      face: faceOf(w.covering ? roleById.get('temp') || { id: 'temp' } : roleById.get(w.roleId), w.engine),
    }));
    const main = roles.find((r) => r.main) || roles[0] || null;
    const mainAv = main ? roleAvatar(main, lib) : null;
    const mainFace = main
      ? {
          url: mainAv?.faceUrl || null,
          crop: mainAv?.faceUrl ? mainAv.crop?.face || ['cover', 50, 20] : null,
          name: main.name || '项目经理',
          color: main.color || '#7b8494',
        }
      : null;
    return send(res, 200, { ...data, working, mainFace });
  }

  if (parts[1] === 'decisions') {
    if (method === 'GET' && parts.length === 2) {
      const items = listDecisions({
        q: url.searchParams.get('q') || '',
        project: url.searchParams.get('project') || '',
        level: url.searchParams.get('level') || '',
        status: url.searchParams.get('status') || '',
      });
      return send(res, 200, { items, total: items.length });
    }
    if (method === 'POST' && parts.length === 4 && parts[3] === 'revert') {
      try {
        const r = revertDecision(parts[2], WEB_REVERT_LOCK);
        return send(res, 200, { ok: true, decision: r.decision, message: r.message });
      } catch (e) {
        return send(res, e.status || (e.code ? 500 : 400), {
          error: e.message,
          ...(e.conflicts ? { conflicts: e.conflicts } : {}),
        });
      }
    }
    return send(res, 404, { error: '没有这个决定记录接口' });
  }

  if (parts[1] === 'roles' && parts[2] === 'arrange' && method === 'POST' && parts.length === 3) {
    return send(res, 200, C.arrangeRoles(body));
  }
  // 职位一键换人（lib/team-switch.mjs）：单个职位换「谁来做」、整家工具停用 / 启用、团队方案。
  // 改了职位表的都返回和 /api/state 同样形状的 roles 和新的版本
  const strOf = (v) => (typeof v === 'string' ? v : undefined);
  if (parts[1] === 'roles' && parts[2] === 'assign' && method === 'POST' && parts.length === 3) {
    try {
      const r = assignRole(String(body?.id || ''), { engine: body?.engine, model: strOf(body?.model), effort: strOf(body?.effort), mode: strOf(body?.mode), pinned: typeof body?.pinned === 'boolean' ? body.pinned : undefined },
        typeof body?.version === 'string' ? { version: body.version } : {});
      try { resolveFixedHealthInbox(); } catch {}
      invalidateHealthCache();
      return send(res, 200, { ok: true, roles: pageRoles(r.roles), version: r.version });
    } catch (e) {
      return switchError(res, e);
    }
  }
  if (parts[1] === 'engines' && (parts[2] === 'off' || parts[2] === 'on') && method === 'POST' && parts.length === 3) {
    try {
      const engine = String(body?.engine || '');
      const dryRun = body?.dryRun === true;
      const after = (r) => ({ roles: pageRoles(r.roles), version: r.version, enginesOff: enginesOff(), teamPlans: listPlans() });
      if (parts[2] === 'off') {
        const r = engineOff(engine, { dryRun });
        if (!dryRun) {
          try { resolveFixedHealthInbox(); } catch {}
          invalidateHealthCache();
        }
        const base = { ok: true, engine: r.engine, changed: r.changed.map(({ id, name, from, to }) => ({ id, name, from, to })) };
        return send(res, 200, dryRun ? base : { ...base, ...after(r) });
      }
      const r = engineOn(engine, { restore: body?.restore !== false, dryRun });
      if (!dryRun) {
        try { resolveFixedHealthInbox(); } catch {}
        invalidateHealthCache();
      }
      const base = { ok: true, engine: r.engine, restored: r.restored, skipped: r.skipped };
      // backup：这次换回之前实际存下的方案（{ id, name }），什么都没换回就是 null
      return send(res, 200, dryRun ? base : { ...base, backup: r.backup, ...after(r) });
    } catch (e) {
      return switchError(res, e);
    }
  }
  if (parts[1] === 'team-plans' && method === 'POST' && (parts.length === 2 || (parts.length === 3 && ['apply', 'delete'].includes(parts[2])))) {
    try {
      if (parts.length === 2) {
        savePlan(body?.name);
        return send(res, 200, { ok: true, teamPlans: listPlans() });
      }
      if (parts[2] === 'delete') {
        deletePlan(String(body?.id || ''));
        return send(res, 200, { ok: true, teamPlans: listPlans() });
      }
      const dryRun = body?.dryRun === true;
      const r = applyPlan(String(body?.id || ''), { dryRun });
      if (!dryRun) {
        try { resolveFixedHealthInbox(); } catch {}
        invalidateHealthCache();
      }
      const base = { ok: true, changed: r.changed, skipped: r.skipped };
      // backup：这次套用之前实际存下的备份（{ id, name }），什么都没换就是 null、也不存
      return send(res, 200, dryRun ? base : { ...base, backup: r.backup, roles: pageRoles(r.roles), version: r.version, teamPlans: listPlans() });
    } catch (e) {
      return switchError(res, e);
    }
  }
  if (parts[1] === 'roles' && method === 'POST' && !parts[2]) {
    // 页面存职位表必须带上拿到表时的版本（没带的是升级前打开的旧页面，同样按「改过了」拒绝）
    // 返回的版本按这次实际写进去的内容算，和返回的表是同一份
    const saved = C.saveRoles(body.roles, { version: typeof body.version === 'string' ? body.version : null, withVersion: true });
    try { resolveFixedHealthInbox(); } catch {}
    invalidateHealthCache();
    return send(res, 200, saved);
  }
  if (parts[1] === 'roles' && parts.length === 4 && parts[3] === 'doc' && (method === 'GET' || method === 'POST')) {
    try {
      const id = parts[2];
      if (method === 'GET') return send(res, 200, C.roleDocForEdit(id));
      return send(res, 200, body?.reset === true ? C.resetRoleDoc(id) : C.saveRoleDoc(id, body?.text));
    } catch (e) {
      return send(res, e.code ? 500 : 400, { error: e.message });
    }
  }
  // 换头像：选头像库里的（body.library）、上传（body.dataUrl）、恢复默认（body.reset）
  if (parts[1] === 'roles' && parts[2] && parts[3] === 'avatar' && method === 'POST') {
    // 版本已经对不上的先拒绝，免得上传的图片白存一份（写的时候在锁里还会再核对一次）
    if (typeof body.version === 'string' && body.version !== C.rolesVersion()) throw new C.RolesChangedError();
    const roles = C.loadRoles();
    const r = roles.find((x) => x.id === parts[2]);
    if (!r) return send(res, 404, { error: '没有这个职位' });
    if (body.reset) {
      delete r.image;
      delete r.imagePicked;
      delete r.focus;
    } else if (body.library) {
      if (!C.avatarLibrary().some((x) => x.file === body.library)) return send(res, 400, { error: '头像库里没有这张' });
      r.image = body.library;
      r.imagePicked = true;
      delete r.focus;
    } else if (body.dataUrl) {
      const m = String(body.dataUrl).match(/^data:image\/(png|jpeg|jpg|webp|gif);base64,(.+)$/);
      if (!m) return send(res, 400, { error: '只支持 png、jpg、webp、gif 图片' });
      const buf = Buffer.from(m[2], 'base64');
      if (buf.length > 8 * 1024 * 1024) return send(res, 400, { error: '图片太大了（最多 8MB）' });
      fs.mkdirSync(AVATARS, { recursive: true });
      const file = `role-${r.id.replace(/[^a-zA-Z0-9_-]/g, '')}-${Date.now()}.${m[1] === 'jpeg' ? 'jpg' : m[1]}`;
      fs.writeFileSync(path.join(AVATARS, file), buf);
      r.image = file;
      r.imagePicked = true;
    }
    if (body.focus != null) r.focus = Math.max(0, Math.min(100, Number(body.focus) || 0));
    // 只把头像相关字段写回最新的职位表，别的字段以锁里读到的为准。
    // 页面的职位弹窗会带上它那份快照的版本：对不上（别处改过）就拒绝；没带版本的照旧按最新的表改
    const saved = C.updateRoles((list) => list.map((x) => {
      if (x.id !== r.id) return x;
      return { ...x, image: r.image, imagePicked: r.imagePicked, focus: r.focus };
    }), { ...(typeof body.version === 'string' ? { version: body.version } : {}), withVersion: true });
    return send(res, 200, saved);
  }

  // 技能库：在访达里打开（没有就先建好）、把一个技能移到废纸篓（职位上的勾选一起去掉）
  if (parts[1] === 'skills' && method === 'POST') {
    if (parts[2] === 'open' && !parts[3]) {
      fs.mkdirSync(C.SKILLS, { recursive: true });
      openPath(C.SKILLS);
      return send(res, 200, { ok: true });
    }
    if (parts[2] === 'trash' && body.id) return send(res, 200, C.trashSkill(String(body.id)));
  }
  // 原生技能列表与打开文件夹：只查缓存并在后台刷新 Codex，不拖慢 /api/state；open 只认扫描结果里有的键
  if (parts[1] === 'skills' && parts[2] === 'native') {
    if (method === 'GET' && parts.length === 3) {
      const projectName = url.searchParams.get('project') || '';
      let project = null;
      if (projectName) {
        project = findProject(projectName);
        if (!project) return send(res, 404, { error: '没有这个项目' });
      }
      const refresh = url.searchParams.get('refresh') === '1';
      return send(res, 200, nativeSkills({ project, refresh }));
    }
    if (method === 'POST' && parts[3] === 'open' && parts.length === 4) {
      const key = typeof body?.key === 'string' ? body.key.trim() : '';
      if (isNameOnlySkill(key)) return send(res, 400, { error: '这个技能没有本地文件夹可打开' });
      const dir = nativeSkillDir(key);
      if (!dir) return send(res, 400, { error: '只认这次扫描结果里的技能，不能打开其他路径' });
      if (!fs.existsSync(dir)) return send(res, 404, { error: '这个技能的文件夹已经不在了' });
      openPath(dir, undefined, undefined, { reveal: true });
      return send(res, 200, { ok: true });
    }
  }

  // 归档里的项目：恢复、彻底删除（移到废纸篓）。只认归档列表里名字完全一样的文件夹
  if (parts[1] === 'archived' && parts.length === 4 && method === 'POST' && ['restore', 'delete'].includes(parts[3])) {
    if (!C.listArchived().some((a) => a.folder === parts[2])) return send(res, 404, { error: '归档里没有这个项目' });
    if (parts[3] === 'restore') return send(res, 200, { name: C.restoreArchived(parts[2]) });
    return send(res, 200, C.trashProject(parts[2], true));
  }

  if (method === 'GET' && parts[1] === 'samples' && parts.length === 2) {
    return send(res, 200, { samples: C.listSamples() });
  }

  if (parts[1] === 'projects') {
    if (method === 'POST' && parts.length === 2) {
      // 名字、文件夹、样板不对是要用户改的（400）；别的出错（比如写不了文件）照常 500
      const hasSample = body.sample !== undefined && body.sample !== null && body.sample !== '';
      let sample = null;
      if (hasSample) {
        sample = typeof body.sample === 'string' ? C.findSample(body.sample) : null;
        if (!sample) return send(res, 400, { error: '没有这个样板' });
      }
      const idea = typeof body.idea === 'string' && body.idea.trim() ? body.idea : sample ? sample.idea : '';
      let p;
      try {
        p = body.folder
          ? C.linkProject(String(body.folder), { name: body.name || '', idea })
          : C.createProject(body.name || (sample ? sample.name : ''), null, idea);
      } catch (e) {
        return send(res, e.code ? 500 : 400, { error: e.message });
      }
      if (!sample) return send(res, 200, p);
      let tasks;
      try {
        tasks = C.applySample(p.name, sample);
      } catch (e) {
        return send(res, e.code ? 500 : 400, { error: e.message });
      }
      return send(res, 200, { ...p, sample: sample.id, firstPrompt: sample.firstPrompt, tasks });
    }
    // 写代码的能不能自己跑测试。这里只能开关：登记命令、换命令要跟项目经理说，由 zk-check 去做。
    // 规矩写在这里，不和开局的那些一起放在 lib/run-page.mjs：那个文件 zk 命令也用，不能碰到写表的代码
    if (method === 'POST' && parts[2] === 'self-check' && parts.length === 3) {
      if ('ZK_JOB' in process.env) return send(res, 403, { error: '外派任务里不能开关自动验收。' });
      const { project, on, unprotected } = body || {};
      const p = typeof project === 'string' && project ? findProject(project) : null;
      if (!p) return send(res, 404, { error: '没有这个项目，刷新页面再看看。' });
      if (typeof on !== 'boolean') return send(res, 400, { error: '没说是打开还是关掉，刷新页面再试。' });
      const name = await checksProject(p);
      if (on && !checksView(name).names.length) {
        return send(res, 409, { error: `这个项目还没登记过验收命令，没有能跑的。先跟${C.mainRoleName()}说一声「给这个项目登记验收命令」，再来打开。` });
      }
      try {
        switchSelf(name, on, { unprotected: unprotected === true });
      } catch (e) {
        if (e instanceof NoShieldError) return send(res, 409, { error: e.message, needOk: true });
        console.error(`没改成 ${name} 的「写代码的自己跑测试」`, e.message); // 原话里带着本机路径
        return send(res, 500, { error: `没改成。过一会儿再试，还是不行就跟${C.mainRoleName()}说一声。` });
      }
      return send(res, 200, { ok: true, checks: checksView(name) });
    }
    const p = findProject(parts[2]);
    if (!p) return send(res, 404, { error: '没有这个项目' });
    const action = parts[3];
    if (method === 'POST' && action === 'open-claude' && parts.length === 4) {
      const result = await openClaude(p, { prompt: body?.prompt });
      return send(res, result.ok ? 200 : 400, result);
    }
    if (method === 'POST' && action === 'open-main' && parts.length === 4) {
      const result = await openMain(p, { prompt: body?.prompt });
      return send(res, result.ok ? 200 : 400, result);
    }
    if (method === 'GET' && action === 'feed') {
      const events = projectFeed(C.recentEvents(2 * 1024 * 1024), p.name, url.searchParams.get('limit'));
      // 顺带这个项目的团队共享上下文（「当前进展」里列最近几件）
      return send(res, 200, { events: history.eventsWithWorkers(events), context: readContext(p.name, 12) });
    }
    if (method === 'GET' && action === 'ledger' && parts.length === 4) {
      return send(res, 200, readTaskLedger(p.name));
    }
    if (method === 'GET' && action === 'parts' && parts.length === 4) {
      return send(res, 200, readProjectParts(p.name));
    }
    if (method === 'GET' && action === 'parts' && parts.length === 5) {
      const task = readTaskParts(p.name, parts[4]);
      return task ? send(res, 200, task) : send(res, 404, { error: '没有这个任务' });
    }
    if (method === 'POST' && (action === 'archive' || action === 'delete')) {
      // 移动成功以后才清「等你批准」（这个项目里每个对话的）：移动失败时项目和对话都还在
      const r = action === 'archive' ? { where: C.archiveProject(p.name) } : C.trashProject(p.name);
      if (action === 'delete') C.clearTasks(p.name);
      C.resolveInbox((i) => String(i.key || '').startsWith(`claude-wait:${p.name}:`));
      return send(res, 200, r);
    }
    if (method === 'GET' && action === 'info') {
      const branch = C.git(p.dir, ['rev-parse', '--abbrev-ref', 'HEAD']);
      return send(res, 200, { dir: p.dir, branch: branch.ok ? branch.out : null, home: HOME });
    }
    // 任务图
    if (action === 'tasks') {
      const [, , , , target, sub] = parts;
      try {
        if (method === 'GET' && !target) {
          const tasks = C.loadTasks(p.name).tasks;
          const { frozen, waiting } = C.freezeState(tasks);
          return send(res, 200, { type: p.type, tasks: tasks.map((t) => frozen.has(t.id) ? { ...t, frozen: true }
            : waiting.has(t.id) ? { ...t, waitFor: waiting.get(t.id) } : t) });
        }
        if (method === 'GET' && target === 'plan' && parts.length === 6) return send(res, 200, taskPlanResult(p.name, sub));
        if (method === 'POST' && !target) {
          const main = C.loadRoles().find((r) => r.main) || C.loadRoles()[0];
          return send(res, 200, C.addTask(p.name, { ...body, who: body.who || main.id, by: 'user' }));
        }
        if (method === 'POST' && parts.length === 5) {
          if (target === 'plan') return send(res, 200, startTaskPlan(p, body.text));
          if (target === 'batch') return send(res, 200, C.addTaskBatch(p.name, body));
          if (target === 'freeze') return send(res, 200, { ids: C.setTasksFrozen(p.name, body.ids, body.frozen) });
          const patch = {};
          for (const k of ['title', 'who', 'status', 'desc', 'note', 'formation', 'after']) if (body[k] !== undefined) patch[k] = body[k];
          return send(res, 200, C.updateTask(p.name, target, patch, 'user'));
        }
        if (method === 'POST' && parts.length === 6 && sub === 'delete') {
          C.removeTask(p.name, target, 'user');
          return send(res, 200, { ok: true });
        }
      } catch (e) {
        return send(res, e.status || (e.code ? 500 : 400), { error: e.message });
      }
    }
    if (method === 'POST' && action === 'open') {
      openPath(p.dir);
      return send(res, 200, { ok: true });
    }
  }

  // 网页上开一局、停一局、看过图纸回话、收下、不要，看全文、加、去掉一个阵型，和装、去掉外面的 harness，规矩都在 lib/run-page.mjs；
  // 两种阵型比一场在 lib/match-page.mjs
  const api = { runs: runsApi, formations: formationsApi, packs: packsApi, matches: matchesApi };
  if (Object.hasOwn(api, parts[1] ?? '')) {
    const r = await api[parts[1]](method, parts.slice(2), { query: url.searchParams, body });
    if (r) return send(res, r.code, r.body);
  }

  if (parts[1] === 'jobs' && parts[2]) {
    const job = C.getJob(parts[2]);
    if (!job) return send(res, 404, { error: '没有这项外派任务' });
    const action = parts[3];
    if (method === 'GET' && !action)
      return send(res, 200, { job: dropDeadRetry(job), maxFollowRound: C.maxFollowRound(job), result: C.readText(C.jobResult(job.id)), hasDiff: !!(job.worktree || job.diffFile) });
    if (method === 'GET' && action === 'log') {
      const from = Number(url.searchParams.get('from') || 0);
      return send(res, 200, C.readFrom(C.jobLog(job.id), from));
    }
    if (method === 'GET' && action === 'diff') {
      try {
        return send(res, 200, await jobDiff(job));
      } catch (e) {
        // 没读到要当错误说，不能写成「没有改动」：页面会以为看过了
        console.error(`没读出 ${job.id} 的改动`, e.message);
        return send(res, 500, { error: nestedText(e.message) || `没读到改动。过一会儿再试，还是不行就跟${C.mainRoleName()}说一声。` });
      }
    }
    if (method === 'POST' && action === 'stop') return send(res, 200, await runStop(job.id));
    if (method === 'POST' && action === 'resume') {
      const text = String(body.text || '').trim();
      if (!text) return send(res, 400, { error: '追加内容不能为空' });
      // 同一个会话或工作树上已经有一单在跑（这一单自己、或者自动重来的那一单）：409，带上那一单的号
      const busy = () => {
        const cur = C.markLostJob(job.id);
        return cur?.status === 'running' || cur?.status === 'queued' ? cur : C.busyJob(cur || job);
      };
      let b = busy();
      if (b) return send(res, 409, { error: `${b.id} ${b.status === 'queued' ? '还在排队中' : '还在跑'}，等它结束`, job: b.id });
      const flags = body.keepRound === true ? ['--keep-round'] : body.force === true ? ['--force'] : [];
      const r = runZk([job.kind, 'resume', job.id, '-', ...flags], { input: text });
      if (!r.ok && (b = busy())) return send(res, 409, { error: `${b.id} ${b.status === 'queued' ? '还在排队中' : '还在跑'}，等它结束`, job: b.id });
      // 被拒绝（比如开会期间被会议暂停的）：把原因当报错回给页面
      if (!r.ok) return send(res, 400, { error: r.out.split(/\r?\n/).filter(Boolean).pop() || '没能接着做' });
      return send(res, 200, r);
    }
  }

  // 待处理里点了选项（比如额度快用完时「交给小时工」、7 天额度暂停时「继续」、大决定「撤回」「知道了」）：照选的做，再把这一条标成已处理
  if (parts[1] === 'inbox' && parts[2] && parts[3] === 'choose' && method === 'POST') {
    try {
      // expect：页面上点的那个按钮。这一条在后台刚重画过、同一个序号换成了别的按钮，就回 409 不执行
      const r = chooseInbox(parts[2], body?.index, { revertOpts: WEB_REVERT_LOCK, expect: body?.expect });
      return send(res, 200, {
        ok: true,
        covers: covers(),
        pauses: allPauseStates({ usage: engineUsage(), cfg: C.loadConfig() }),
        // 顶班：给哪几个职位安排了、哪些没换、「以后也这样」存没存上，页面直接拿来提示
        ...(r.cover?.text ? { message: r.cover.text } : {}),
        ...(r.decision ? { decision: r.decision, message: r.message } : {}),
      });
    } catch (e) {
      return send(res, e.status || 400, { error: e.message, ...(e.conflicts ? { conflicts: e.conflicts } : {}) });
    }
  }
  // 解除某家工具的 7 天额度暂停，并立即派出排队中的外派任务
  if (parts[1] === 'pause' && parts[2] === 'resume' && !parts[3] && method === 'POST') {
    try {
      const engine = String(body?.engine || '').trim().toLowerCase();
      const r = resumePause(engine, { usage: engineUsage(), cfg: C.loadConfig() });
      const dispatched = dispatchQueuedJobs();
      return send(res, 200, {
        ok: true,
        resumed: r.resumed,
        reason: r.reason || null,
        dispatched: dispatched.map((j) => j.id),
        pauses: allPauseStates({ usage: engineUsage(), cfg: C.loadConfig() }),
      });
    } catch (e) {
      return send(res, 400, { error: e.message });
    }
  }
  // 顶班：{ role, engine } 让这一家临时坐这个职位；{ role, off: true } 提前还回去
  if (parts[1] === 'cover' && method === 'POST' && !parts[2]) {
    try {
      const role = C.findRole(String(body?.role || ''));
      if (!role) throw new Error('没有这个职位');
      if (body.off === true) releaseCover(role.id);
      else startCover(role, String(body.engine || ''), { usage: engineUsage() });
      return send(res, 200, { covers: covers() });
    } catch (e) {
      return send(res, 400, { error: e.message });
    }
  }
  if (parts[1] === 'inbox' && parts[2] && parts[3] === 'resolve' && method === 'POST') {
    C.resolveInbox(parts[2]);
    return send(res, 200, { ok: true });
  }
  // 不带动作按钮的待处理在页面上直接回复（点快捷回复也走这里）：记下回复、关掉，递给发问的主控对话。
  // deliveryText 按那个对话现在的状态写清什么时候能收到；带动作按钮的回 400，要点按钮
  if (parts[1] === 'inbox' && parts[2] && parts[3] === 'answer' && method === 'POST') {
    try {
      const r = answerInbox(parts[2], typeof body?.answer === 'string' ? body.answer : '', { by: 'user' });
      return send(res, 200, { ok: true, delivered: r.delivered, delivery: r.delivery, deliveryText: r.deliveryText });
    } catch (e) {
      return send(res, e.status || 400, { error: e.message });
    }
  }

  return send(res, 404, { error: '没有这个接口' });
}

function checkSetupInBackground() {
  checkSetup().catch(() => console.error('没能完成安装和登录检查'));
}

export const server = http.createServer(async (req, res) => {
  try {
    if (!hostOk(req)) return send(res, 403, '只允许本机访问', 'text/plain; charset=utf-8');
    const url = new URL(req.url, `http://${req.headers.host}`);
    if (url.pathname === '/healthz') return send(res, 200, { ok: true, version: ZK_VERSION, startedAt: STARTED_AT });
    if (url.pathname.startsWith('/api/')) {
      if (!originOk(req) || req.headers['x-zk-token'] !== TOKEN) return send(res, 403, { error: '页面过期了，刷新一下' });
      return await handleApi(req, res, url);
    }
    if (req.method !== 'GET') return send(res, 405, '不支持', 'text/plain; charset=utf-8');
    if (url.pathname === '/' || url.pathname === '/index.html') {
      if (setupCheckDue()) setImmediate(checkSetupInBackground);
      const html = C.readText(path.join(PUBLIC, 'index.html')).replaceAll('__ZK_TOKEN__', TOKEN).replaceAll('__ZK_PLATFORM__', platformName());
      return send(res, 200, html, MIME['.html']);
    }
    if (url.pathname === '/sidebar' || url.pathname === '/sidebar.html') {
      const html = C.readText(path.join(PUBLIC, 'sidebar.html')).replaceAll('__ZK_TOKEN__', TOKEN).replaceAll('__ZK_PLATFORM__', platformName());
      return send(res, 200, html, MIME['.html']);
    }
    if (url.pathname.startsWith('/avatars/')) {
      const name = path.basename(decodeURIComponent(url.pathname.slice('/avatars/'.length)));
      const type = { '.webp': 'image/webp', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png', '.gif': 'image/gif' }[path.extname(name).toLowerCase()];
      if (!type) return send(res, 404, '没找到', 'text/plain; charset=utf-8');
      return serveFile(res, path.join(AVATARS, name), type);
    }
    const file = path.normalize(path.join(PUBLIC, url.pathname));
    if (!insidePath(file, PUBLIC)) return send(res, 403, '不允许', 'text/plain; charset=utf-8');
    return serveFile(res, file);
  } catch (e) {
    return send(res, e.status || 500, { error: e.message || String(e) });
  }
});

server.on('error', (e) => {
  if (e.code === 'EADDRINUSE') console.error(`端口 ${PORT} 被占用了：可能中控已经在跑，直接打开 http://127.0.0.1:${PORT}`);
  else console.error(e);
  process.exit(1);
});
if (process.argv[1] && fs.existsSync(process.argv[1]) && samePath(realPath(process.argv[1]), realPath(fileURLToPath(import.meta.url)))) {
  C.ensureDirs();
  ensureToolPaths();
  const invalidSettings = C.writeAllProjectSettings();
  // 全局钩子：新文件夹第一个对话就能接上中控。设置项 globalHooks.enabled 是 false 时去掉；顺手清掉 7 天没动静的 autolinked 记录。
  // 只在真的占到正式端口（server.listen 成功）的中控上做：端口被另一份中控占着时，这个进程马上就会退出，不能先把全局钩子改指到自己；
  // 隔离副本里起的后台也不做，免得全局钩子指到副本
  async function syncGlobal() {
    try {
      const G = await import('../lib/global-hooks.mjs');
      if (G.isWorktreeHome(C.ZK_HOME)) return;
      // 主控改用 Codex、DeepSeek Harness 或 Antigravity 时，不安装 Claude Code 的全局钩子。
      // 这样电脑上没有 Claude Code 也不会被中控调用。
      const currentCfg = C.loadConfig();
      const res = G.syncGlobalHooks({ enabled: currentCfg.globalHooks?.enabled !== false && C.mainEngine() === 'claude' });
      if (res.warning) console.error('全局钩子：' + res.warning);
      G.pruneAutolinked();
      // 升级时项目经理可能已经换过，当前这家的 hooks.json 也要补上新事件。
      const engine = C.mainEngine();
      // DeepSeek Harness 使用自己的 .dsh 配置和 headless 入口，不读取 Codex hooks.json。
      // 只为真正支持这份 hooks 格式的客户端补钩子，避免后台重启时把 DeepSeek 写进 Codex。
      if (engine === 'codex' || engine === 'gemini') {
        const { installAgentHooks } = await import('../lib/agent-hooks.mjs');
        const agent = installAgentHooks(engine);
        if (agent.warning) console.error('全局钩子：' + agent.warning);
      }
    } catch (e) {
      console.error('全局钩子没装上', e.message);
    }
  }
  const runReports = reportScheduler(dispatchReport);
  const sampleQuota = quotaSampler(codexUsage);
  let ledgerReportWaitAt = null;
  let ledgerReportTickAt = 0;
  function financeTick({ retrySync = true, now = Date.now() } = {}) {
    let computeNew = true;
    // 等账本的 10 分钟不算电脑睡着的时间：离上次定时超过 3 分钟（睡过）或系统时间往回拨过，从现在重新计时
    if (ledgerReportWaitAt != null && (now - ledgerReportTickAt > 3 * 60000 || now < ledgerReportWaitAt)) ledgerReportWaitAt = null;
    ledgerReportTickAt = now;
    try {
      const gate = reportGate({ now, updated: ledgerUpdated(), due: hasDueReports(now), waitingSince: ledgerReportWaitAt });
      if (gate === 'wait') {
        computeNew = false;
        if (ledgerReportWaitAt == null) ledgerReportWaitAt = now;
        if (retrySync) spawnLedgerSync();
      } else {
        ledgerReportWaitAt = null;
      }
      C.listJobs(); // 先认出后台离线期间中断的外派任务，再结算白花的用量。
      runReports(now, { computeNew });
    } catch (e) { console.error('出报失败', e.message); }
    sampleQuota().catch((e) => console.error('额度采样失败', e.message));
  }
  // 定时的活（出报表、读额度、进度监控、冻结提醒、会议落实提醒）只在用户正在用的那个中控（配置里的端口）上跑：
  // 开发时另起的测试后台（ZK_PORT 换了端口）和它共用数据，一起跑会重复派单、重复花额度、重复提醒
  const primary = PORT === Number(cfg.port || 7788);
  // 额度快用完：按职位的预设换人顶班，没预设的同一家合成一条进待处理让用户选；到点的顶班还回去。每件事发一条通知（合成的那一问一家只发一条）
  function quotaTick() {
    for (const ev of watchQuota({ usage: engineUsage() })) {
      // 通知里不写工具名，只说职位（文字在 lib/voices.mjs）
      if (ev.kind === 'ask') C.macNotify(...C.noticeArgs('cover-ask', askNoticeVars(ev), { link: C.pageLink({ inbox: ev.item.id }) }));
      else if (ev.kind === 'start') C.macNotify(...C.noticeArgs('cover-start', { 职位: ev.role.name, 时长: span(ev.rec.until - Date.now()) }));
      else if (ev.kind === 'end') C.macNotify(...C.noticeArgs('cover-end', { 职位: ev.role.name }));
    }
  }
  // 额度暂停巡检：7 天额度到阈值进待处理发通知，5 小时重置或用户点继续后自动派出排队中的外派任务
  function pauseTick() {
    try {
      const usage = engineUsage();
      const curCfg = C.loadConfig();
      watchPause({ usage, cfg: curCfg });
      dispatchQueuedJobs({ usage, cfg: curCfg });
    } catch (e) { console.error('额度暂停检查失败', e.message); }
  }
  // 动手事项自动确认：每分钟检查带 check（restart / rebuild）的待处理，满足就关掉、记动态、给原对话递话
  function autoConfirmTick() {
    checkAutoConfirm({ port: PORT }).catch((e) => console.error('自动确认检查失败', e.message));
  }
  // 免打扰时段结束后补发汇总通知（期间有被压下的通知才发一条，点开进总览）
  function quietTick() {
    try {
      C.flushQuietSummary();
    } catch (e) { console.error('免打扰汇总通知失败', e.message); }
  }
  // Claude 额度：活跃或暂停期间在后台读，停用了不读（claudeReadDue）。refreshClaudeUsage 自己管 5 分钟缓存（5 分钟内直接返回缓存，过期再读）
  function claudeTick(startup = false) {
    try {
      const curCfg = C.loadConfig();
      const nowMs = Date.now();
      const { paused } = allPauseStates({ usage: engineUsage(), cfg: curCfg, now: nowMs }).claude;
      if (!claudeReadDue({ startup, paused, now: nowMs })) return;
      refreshClaudeUsage({ cfg: curCfg }).then(() => pauseTick()).catch((e) => console.error(`读 ${C.ENGINE_NAME.claude} 额度失败`, e.message));
    } catch (e) { console.error(`读 ${C.ENGINE_NAME.claude} 额度失败`, e.message); }
  }
  // Codex 的额度：codex app-server 的 account/rateLimits/read（只读、不发模型请求），写进 state/usage-codex.json。
  // 启动时读一次；之后满 10 分钟读一次；有 Codex 外派任务结束后的下一次定时里再读一次。
  // Codex 被停用时不读；老版本或用 API key 查不了（unsupported）时改成 6 小时查一次。同一时间只跑一个（refreshCodexUsage 自己管）
  let codexAt = 0;
  let codexUnsupported = false;
  let codexRunningJobs = new Set();
  function codexTick(force = false) {
    // DeepSeek 等 API provider 没有 ChatGPT 订阅额度接口，跳过 app-server
    // 的 rateLimits/read，避免把 API provider 误报成 Codex 登录或额度故障。
    const codexCfg = C.loadConfig().codex || {};
    if (codexCfg.provider && codexCfg.apiKeyEnv) return;
    let ended = false;
    try {
      const running = new Set(C.listJobs(200).filter((j) => j.kind === 'codex' && j.status === 'running').map((j) => j.id));
      ended = [...codexRunningJobs].some((id) => !running.has(id));
      codexRunningJobs = running;
    } catch {}
    if (C.enginesOff().codex) return;
    if (!force) force = quotaErrorStale('codex', C.readJSON(path.join(C.STATE, 'usage-codex.json'), null));
    const interval = codexUnsupported ? 6 * 3600000 : 10 * 60000;
    if (!force && (codexUnsupported ? Date.now() - codexAt < interval : (!ended && Date.now() - codexAt < interval))) return;
    codexAt = Date.now();
    refreshCodexUsage({ cfg: C.loadConfig() })
      .then((r) => {
        codexUnsupported = !!r?.unsupported;
        pauseTick();
      })
      .catch((e) => console.error(`读 ${C.ENGINE_NAME.codex} 额度失败`, e.message));
  }
  // Gemini 的额度：agy usage 要跑几秒，放在后台读，写进 state/usage-gemini.json。
  // 不定时读，用一次读一次：启动时读一次；有 Gemini 外派任务结束后的下一次定时里再读一次；
  // 会议发言、项目经理用它聊天，用过而且离上次读满 10 分钟再读一次；停用了不读（geminiReadDue）。
  // 同一时间只跑一个（refreshGeminiUsage 自己管）
  function geminiTick(startup = false) {
    try {
      if (!geminiReadDue({ startup })) return;
      refreshGeminiUsage({ cfg: C.loadConfig() }).then(() => pauseTick()).catch((e) => console.error(`读 ${C.ENGINE_NAME.gemini} 额度失败`, e.message));
    } catch (e) { console.error(`读 ${C.ENGINE_NAME.gemini} 额度失败`, e.message); }
  }
  // 中控自查：启动和电脑唤醒后延后 10 分钟再跑第一次，不和读额度、补日报挤在同一轮；之后每小时跑一次（外派失败进待处理在外派结束时立即做）
  const HEALTH_DELAY_MS = 10 * 60000;
  const HEALTH_INTERVAL_MS = 3600000;
  let healthDueAt = 0;
  let healthRunning = false;
  let healthTickWall = 0;
  let healthTickMono = 0;
  function scheduleHealthLater(nowMs = Date.now(), nowMono = C.monotonicMs()) {
    healthTickWall = nowMs;
    healthTickMono = nowMono;
    healthDueAt = Math.max(healthDueAt, nowMs + HEALTH_DELAY_MS);
  }
  async function healthTick(force = false) {
    const nowMs = Date.now();
    const nowMono = C.monotonicMs();
    const wallGap = healthTickWall > 0 ? nowMs - healthTickWall : 0;
    const monoGap = healthTickWall > 0 ? nowMono - healthTickMono : 0;
    healthTickWall = nowMs;
    healthTickMono = nowMono;
    if (!force && (wallGap > 3 * 60000 || wallGap - monoGap > 2 * 60000)) {
      healthDueAt = Math.max(healthDueAt, nowMs + HEALTH_DELAY_MS);
      return;
    }
    if (healthRunning || (!force && nowMs < healthDueAt)) return;
    healthDueAt = nowMs + HEALTH_INTERVAL_MS;
    healthRunning = true;
    try {
      const cat = await ensureFreshModels();
      try {
        followModels(cat);
      } catch (e) {
        console.error('自动换新模型失败', e.message);
      }
      syncHealthInbox(runHealthCheck({ now: nowMs }), { now: nowMs });
      invalidateHealthCache();
    } catch (e) {
      console.error('中控自查失败', e.message);
    } finally {
      healthRunning = false;
    }
  }
  // 账本同步（独立子进程，不在后台主进程扫记录文件）：每 5 分钟及每次有外派做完时跑一次，上一次没跑完就跳过；
  // 满 10 分钟没退出就结束它按失败处理。出报前由 reportGate 判断账本是否跟到今天 0 点，同步完成后马上再判断一次。
  const LEDGER_SYNC_MS = 5 * 60000;
  let ledgerSyncRunning = false;
  let ledgerSyncAt = 0;
  let ledgerActiveJobs = new Set();
  function spawnLedgerSync() {
    if (ledgerSyncRunning) return false;
    ledgerSyncRunning = true;
    ledgerSyncAt = Date.now();
    let finished = false;
    let outTail = '';
    let errTail = '';
    let killTimer = null;
    const done = (errMsg, skipped = false) => {
      if (finished) return;
      finished = true;
      if (killTimer) {
        clearTimeout(killTimer);
        killTimer = null;
      }
      ledgerSyncRunning = false;
      if (errMsg) console.error('账本同步失败', errMsg);
      invalidateHealthCache();
      if (ledgerReportWaitAt != null && ((!errMsg && !skipped) || Date.now() - ledgerReportWaitAt >= LEDGER_WAIT_MS)) {
        financeTick({ retrySync: false });
      }
    };
    try {
      const child = spawn(process.execPath, [ZK, 'ledger', 'sync'], {
        cwd: C.ZK_HOME,
        stdio: ['ignore', 'pipe', 'pipe'],
        env: C.workerEnv(),
      });
      child.stdout?.setEncoding('utf8');
      child.stdout?.on('data', (chunk) => { outTail = (outTail + chunk).slice(-500); });
      child.stderr?.setEncoding('utf8');
      child.stderr?.on('data', (chunk) => { errTail = (errTail + chunk).slice(-500); });
      killTimer = setTimeout(() => {
        try { killChild(child); } catch {}
        done('同步超时（超过 10 分钟），已结束进程');
      }, LEDGER_WAIT_MS);
      killTimer.unref?.();
      child.once('error', (e) => done(e?.message || String(e)));
      child.once('close', (code) => {
        const skipped = code === 0 && outTail.includes('这次跳过');
        done(code === 0 ? '' : errTail.trim() || `退出码 ${code}`, skipped);
      });
      return true;
    } catch (e) {
      done(e?.message || String(e));
      return false;
    }
  }
  function ledgerTick(force = false) {
    let jobEnded = false;
    try {
      const running = new Set(C.listJobs(200).filter((j) => j.status === 'running' || j.status === 'queued').map((j) => j.id));
      jobEnded = [...ledgerActiveJobs].some((id) => !running.has(id));
      ledgerActiveJobs = running;
    } catch {}
    if (!force && !jobEnded && Date.now() - ledgerSyncAt < LEDGER_SYNC_MS) return;
    spawnLedgerSync();
  }
  if (primary) setInterval(() => {
    financeTick();
    claudeTick();
    codexTick();
    geminiTick();
    healthTick();
    ledgerTick();
    quietTick();
    resumeRuns();
    try {
      history.runMainWatchdog();
      runFreezeReminders();
      followUp();
      quotaTick();
      pauseTick();
      autoConfirmTick();
    } catch (e) { console.error('看门狗检查失败', e.message); }
  }, 60000).unref();
  const shutdown = async () => {
    stopInstallNow();
    server.close();
    server.closeAllConnections();
    await shutdownMeetings();
    process.exit(0);
  };
  for (const signal of ['SIGTERM', 'SIGINT', 'SIGHUP']) process.once(signal, shutdown);
  server.listen(PORT, HOST, () => {
    if (primary) {
      try { syncProjectSettingsInbox(invalidSettings); } catch (e) { console.error('项目设置提醒失败', e.message); }
      syncGlobal();
      ledgerTick(true);
      financeTick();
      claudeTick(true);
      onEngineReady((engine) => {
        if (engine === 'codex') codexTick(true);
      });
      setImmediate(() => {
        checkSetupInBackground();
        codexTick(true);
        geminiTick(true); // 和登录检查共用这次 agy usage
      });
      pauseTick();
      autoConfirmTick();
      quietTick();
      scheduleHealthLater();
      ensureFreshModels()
        .then((cat) => {
          try {
            followModels(cat);
          } catch (e) {
            console.error('自动换新模型失败', e.message);
          }
          invalidateHealthCache();
        })
        .catch((e) => console.error('刷新模型列表失败', e.message));
      try { ensureHealthSince(healthTickWall); } catch {}
    } else console.log('这是测试用的后台：不跑出报表、读额度、各种提醒这些定时的活。');
    console.log(`中控已启动：http://127.0.0.1:${PORT}`);
    console.log('关掉这个窗口会停掉中控网页，但正在进行的对话和外派任务不受影响。');
  });
}
