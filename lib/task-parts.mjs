// 任务图轮询读工单、事件和项目账本汇总。点开一件任务后才看它的运行记录。
import fs from 'node:fs';
import path from 'node:path';
import * as C from './core.mjs';
import * as H from './history.mjs';
import { firstLine } from './feed.mjs';
import { directJobTarget, entryTotal, hasMetering, isJobActive, normalizeJobUsage, readLedgerSnapshot, splitShellSegments } from './ledger.mjs';
import { insidePath, pathKey } from './platform.mjs';

// ---------- 分段和合计 ----------

function jobKind(job, byId) {
  if (job.resumedFromMeeting) return 'resume';
  const previous = byId.get(job.parent);
  if (job.substituteFor || (job.coveringFor && (!previous?.coveringFor || previous.kind !== job.kind))) return 'cover';
  // 自动重试也沿用原轮数，先看明确的重试标记，再认 --keep-round。
  if (job.autoRetry || previous?.retriedBy === job.id || job.netRetryCount) return 'retry';
  if (job.followRound != null && job.followRound === previous?.followRound) return 'resume';
  if (previous?.networkError && (job.followRound || 0) === (previous.followRound || 0)) return 'retry';
  if (job.mode === 'write' && previous) return 'rework';
  return job.mode;
}

function jobTokens(job, rows) {
  return hasMetering(rows) ? entryTotal(normalizeJobUsage(job.kind, rows)) : null;
}

function jobSegment(job, byId, roles, tokens, now) {
  const started = H.millis(job.started), ended = H.millis(job.ended);
  const part = jobKind(job, byId);
  const previous = byId.get(job.substituteFor || job.parent);
  const seat = job.coveringFor || job.kind;
  const role = job.role || roles.find((r) => r.engine === seat && r.mode === job.mode);
  const covering = job.coveringFor || job.substituteFor;
  const coveredRole = covering ? previous?.role || role : null;
  return {
    key: job.id, who: covering ? 'temp' : role?.id || seat,
    name: covering ? C.tempName(roles) : role?.name || C.ENGINE_NAME[seat], engine: job.kind ?? null,
    model: job.actualModel || job.model || null, part, mode: job.mode ?? null,
    round: part === 'resume' ? null : job.mode === 'review' ? job.round ?? null : part === 'rework' ? job.followRound || null : null,
    jobId: job.id, parent: job.parent || job.substituteFor || null,
    coveringFor: coveredRole?.id ?? null, coveringName: coveredRole?.name ?? null,
    status: job.status, started, ended,
    ms: started == null ? 0 : Math.max(0, (ended ?? (isJobActive(job) ? now : started)) - started),
    changes: job.changes?.length ?? null, mustFix: job.mustFix ?? null, suggestions: job.suggestions ?? null,
    outcome: job.outcome ?? null, needsHuman: !!job.needsHuman, summary: firstLine(job.summary, 90),
    tokens, toolCount: job.toolCount ?? null, errorCount: job.errorCount ?? null,
    skills: (job.skills || []).map(({ id, name, source, status }) => ({ id, name, source, status })),
  };
}

function actions(jobs, byId, events, roles, now) {
  const parts = new Map();
  const pm = C.mainRoleName(roles), engine = C.mainEngine(roles);
  function add(part, started, ended, jobId = null, extra = {}) {
    const user = part === 'accept', who = user ? 'user' : 'main';
    const key = [who, part, jobId ?? started].join(':');
    parts.set(key, {
      key, who, name: user ? '你' : pm, engine: user ? null : engine, model: null, part, mode: null, round: null,
      jobId, parent: null, coveringFor: null, coveringName: null, status: ended == null ? 'running' : 'done',
      started, ended, ms: started == null ? 0 : Math.max(0, (ended ?? now) - started),
      changes: null, mustFix: null, suggestions: null, outcome: null, needsHuman: false,
      summary: '', tokens: null, toolCount: null, errorCount: null, skills: [], ...extra,
    });
  }
  // 同一单的多条检查只算一次验收，用时不含两次检查之间的空档。
  for (const job of jobs) {
    if (!job.checks?.length) continue;
    const first = job.checks[0], last = job.checks.at(-1);
    const at = H.millis(first.at) ?? H.millis(job.ended);
    add('check', at == null ? null : at - (first.ms || 0), H.millis(last.at) ?? at, job.id, {
      ms: job.checks.reduce((sum, c) => sum + (c.ms || 0), 0), status: H.checked(job.checks, last.tree) ? 'done' : 'failed',
      runs: job.checks.length, failed: job.checks.filter((c) => !H.checkOk(c)).length,
    });
  }
  // 同 time.js 的 helperSpans：状态或负责人变化才截断一段，改标题、说明不会重开。
  let open = null;
  function closeDirect(ended) {
    add('direct', open.t, ended, null, { approx: true, as: open.who, asName: open.name });
    open = null;
  }
  for (const e of events) {
    const t = H.millis(e.t);
    if (t == null) continue;
    if (e.event === 'adopt' || e.event === 'discard') {
      const job = byId.get(e.job);
      if (!job) continue;
      if (e.event === 'adopt') add('merge', t, t, e.job, { outcome: 'adopted', ...(job.unchecked ? { unchecked: true } : {}) });
      else add('discard', t, t, e.job, { outcome: 'discarded' });
      continue;
    }
    if (e.event !== 'task' || e.action === 'freeze' || e.action === 'unfreeze') continue;
    const role = roles.find((r) => r.id === e.who) || roles.find((r) => r.main && r.engine === e.who) || roles.find((r) => r.engine === e.who);
    const direct = e.status === 'doing' && role?.mode === 'self';
    if (open && (!direct || open.who !== e.who)) closeDirect(t);
    if (direct && !open) open = { t, who: e.who, name: role.name };
    if (e.by === 'user' && e.status && !['add', 'remove'].includes(e.action) &&
      (!e.fields || e.fields.includes('status'))) {
      add('accept', t, t, null, { summary: C.TASK_STATUS[e.status] || e.status });
    }
  }
  if (open) closeDirect(null);
  return [...parts.values()];
}

function peopleOf(parts) {
  const people = new Map();
  for (const p of parts) {
    if (!people.has(p.who)) people.set(p.who, { who: p.who, name: p.name, engine: p.engine, parts: [], ms: 0, approxMs: 0, tokens: null, jobs: 0 });
    const person = people.get(p.who);
    person.engine = p.engine;
    if (!person.parts.includes(p.part)) person.parts.push(p.part);
    if (p.approx) person.approxMs += p.ms;
    else person.ms += p.ms;
    if (p.tokens != null) person.tokens = (person.tokens ?? 0) + p.tokens;
    if (p.key === p.jobId) person.jobs++;
  }
  const main = people.get('main');
  people.delete('main');
  return main ? [main, ...people.values()] : [...people.values()];
}

function taskParts(group, roles, allJobs, now) {
  const { jobs, events, totals, links, cost, activity } = group;
  const byId = new Map(jobs.map((j) => [j.id, j]));
  const parts = jobs.map((j) => {
    const tokens = isJobActive(j) ? null : totals[j.id] ?? jobTokens(j, [H.savedJobUsage(j, allJobs)]);
    return { ...jobSegment(j, byId, roles, tokens, now), ...links.get(j.id) };
  });
  parts.push(...actions(jobs, byId, events, roles, now));
  parts.sort((a, b) => a.started - b.started);
  const people = peopleOf(parts);
  // 账本只归属到任务，不能再把同一轮的用量记到验收、采纳等每个动作上。
  const mainTokens = cost?.parts.main ?? null;
  if (people[0]?.who === 'main' && (activity?.turns || mainTokens)) people[0].tokens = mainTokens;
  return { parts, people };
}

// ---------- 运行记录投影 ----------

function toolCounts(steps) {
  const counts = new Map();
  for (const step of steps) {
    if (!H.isToolStep(step)) continue;
    const tool = H.toolName(step.tool);
    if (!counts.has(tool)) counts.set(tool, { tool, n: 0, errors: 0 });
    const count = counts.get(tool);
    count.n++;
    if (!step.ok) count.errors++;
  }
  return [...counts.values()].sort((a, b) => b.n - a.n);
}

function changedFiles(job, log) {
  const cwd = job.cwd || log.header.cwd;
  const roots = [job.worktree, job.repo].filter(Boolean);
  if (!roots.length) roots.push(cwd || '.');
  const files = new Map();
  function add(file, base) {
    if (!file || files.size >= 50) return;
    if (!cwd && !job.worktree && !job.repo && path.isAbsolute(file)) return;
    const full = path.resolve(base, file);
    const root = roots.find((r) => insidePath(full, r));
    if (!root) return;
    const relative = path.relative(root, full);
    files.set(pathKey(relative), relative);
  }
  for (const change of job.changes || []) {
    // git status --porcelain，重命名只列新文件名。
    const name = change.replace(/^[ MADRCU?!T]{2} /, '').split(' -> ').at(-1);
    add(name.replace(/^"(.*)"$/, '$1'), roots[0]);
  }
  for (const step of log.steps) if (step.ok) for (const file of step.changed) add(file, cwd || roots[0]);
  return [...files.values()];
}

function checkSummary(c) {
  const text = c.kind === 'seen' ? c.note : splitShellSegments(H.shellBody(c.cmd)).at(-1);
  const cmd = String(text || '').replace(/(["'])(.*?)\1|[^\s"']+/g, (token, quote, quoted) => {
    const arg = quoted ?? token;
    const eq = arg.indexOf('=') + 1;
    const file = arg.slice(eq);
    const paths = path.win32.isAbsolute(file) && !path.posix.isAbsolute(file) ? path.win32 : path.posix;
    return paths.isAbsolute(file) ? arg.slice(0, eq) + paths.basename(file) : token;
  });
  return { kind: c.kind, cmd: firstLine(cmd, 120), ok: H.checkOk(c), t: H.millis(c.at) };
}

function jobDetail(job, log) {
  return {
    tools: log.missing ? null : toolCounts(log.steps), steps: log.missing ? null : log.steps.length,
    files: changedFiles(job, log), checks: (job.checks || []).map(checkSummary),
    skills: (job.skills || []).map(({ id, name, source, status, evidence }) => ({ id, name, source, status, evidence })),
  };
}

// ---------- 文件读取 ----------

function readGroups(project, only) {
  const ledger = readLedgerSnapshot(project);
  const groups = new Map();
  // 单件详情也要从整个任务图反查，才能知道这一单还分给了哪些任务。
  const ledgerTasks = new Map();
  for (const { id, created } of C.loadTasks(project).tasks) {
    const activity = ledger.activity[id], totals = { ...activity?.jobs };
    groups.set(id, { created: H.millis(created), jobs: [], events: [], links: new Map(), totals, activity, cost: ledger.tasks[id] ?? null });
    for (const jobId of Object.keys(totals)) {
      if (!ledgerTasks.has(jobId)) ledgerTasks.set(jobId, new Set());
      ledgerTasks.get(jobId).add(id);
    }
  }
  const jobs = [];
  if (!groups.size || (only && !groups.has(only))) return { groups, jobs };
  const inLifetime = (id, time) => {
    const created = groups.get(id).created;
    return created == null || (time != null && time >= created);
  };
  const jobTasks = new Map();
  for (const name of fs.existsSync(C.JOBS) ? fs.readdirSync(C.JOBS) : []) {
    if (!name.endsWith('.json')) continue;
    const job = H.cachedJSON(path.join(C.JOBS, name));
    if (!job?.id) continue;
    jobs.push(job);
    const target = directJobTarget(job);
    const direct = target?.project === project ? target.task : null;
    const ids = ledgerTasks.get(job.id) || new Set();
    if (groups.has(direct)) ids.add(direct);
    const started = H.millis(job.started);
    const linked = [...ids].filter((id) => inLifetime(id, started));
    for (const id of linked) {
      if (only && only !== id) continue;
      const group = groups.get(id);
      group.jobs.push(job);
      group.links.set(job.id, {
        ...(id !== direct ? { inferred: true } : {}),
        ...(linked.length > 1 ? { shared: linked.filter((other) => other !== id) } : {}),
      });
      if (!jobTasks.has(job.id)) jobTasks.set(job.id, []);
      jobTasks.get(job.id).push(id);
    }
  }
  jobs.sort((a, b) => H.millis(b.started) - H.millis(a.started));
  const events = H.historyEvents((e) => e.project === project &&
    (e.event === 'task' ? (only ? e.taskId === only : groups.has(e.taskId)) : (e.event === 'adopt' || e.event === 'discard') && jobTasks.has(e.job)));
  for (const e of events) {
    const ids = e.event === 'task' ? [e.taskId] : jobTasks.get(e.job);
    for (const id of ids) {
      if ((!e.taskId || e.taskId === id) && inLifetime(id, H.millis(e.t))) groups.get(id).events.push(e);
    }
  }
  return { groups, jobs };
}

// loadRoles 会给旧职位表补新职位。分工接口只读，不触发这一步。
export function readRoles() {
  const roles = C.readJSON(C.ROLES_FILE);
  return Array.isArray(roles) && roles.length ? roles : C.DEFAULT_ROLES;
}

export function readProjectParts(project) {
  const { groups, jobs } = readGroups(project);
  const roles = readRoles(), updated = Date.now(), tasks = {};
  for (const [id, group] of groups) {
    const result = taskParts(group, roles, jobs, updated);
    if (result.parts.length) tasks[id] = result;
  }
  return { updated, tasks };
}

export function readTaskParts(project, taskId, roles = readRoles()) {
  const { groups, jobs } = readGroups(project, taskId);
  const group = groups.get(taskId);
  if (!group) return null;
  const { cost, activity, totals } = group;
  const detail = {};
  let library;
  group.jobs = group.jobs.map((job) => {
    const log = H.jobLogData(job);
    if (!log.missing) {
      const stats = H.jobStats(job, log, library ??= C.skillLibrary().skills, jobs);
      if (totals[job.id] == null && !isJobActive(job)) {
        totals[job.id] = jobTokens(job, H.jobMetering(job, null, jobs).rows);
      }
      job = { ...job, actualModel: job.actualModel || stats.actualModel, toolCount: stats.toolCount, errorCount: stats.errorCount,
        skills: isJobActive(job) ? stats.skills : job.skills ?? stats.skills };
    }
    detail[job.id] = jobDetail(job, log);
    return job;
  });
  const { parts, people } = taskParts(group, roles, jobs, Date.now());
  for (const p of parts) {
    if (p.key === p.jobId) continue;
    detail[p.key] = { tools: null, steps: null, files: [], checks: p.part === 'check' ? detail[p.jobId].checks : [], skills: [] };
  }
  const main = {
    tokens: cost?.parts.main ?? null, inferred: cost?.inferred ?? null, turns: activity?.turns ?? null,
    tools: activity?.tools ?? null, skills: activity?.skills ?? null, toolsSince: activity?.toolsSince ?? null,
  };
  return { taskId, parts, people, cost, detail, main };
}
