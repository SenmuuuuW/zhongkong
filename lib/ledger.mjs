// 账本模块：增量流式读 Claude Code 对话记录、汇总外派用量、写入原始账（state/ledger/YYYY-MM.jsonl）、
// 归属到任务（direct / inferred / none）、算每件任务的花费与五段占比。
// 纯计算与文件读写分开，方便单元测试。
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { lockPending, statePath, userHome } from './platform.mjs';
import * as C from './core.mjs';
import * as H from './history.mjs';

export const LEDGER_DIR = path.join(C.STATE, 'ledger');
export const LEDGER_CURSOR = path.join(LEDGER_DIR, 'cursor.json');
export const LEDGER_TASKS = path.join(LEDGER_DIR, 'tasks');
export const LEDGER_LOCK = path.join(LEDGER_DIR, 'sync');
export const LEDGER_STALE_MS = 86400000;
export const LEDGER_WAIT_MS = 10 * 60000;

const LOCK_STALE_MS = 10 * 60000;
const LOCK_NO_OWNER_STALE_MS = 10000;
export const JOB_SETTLED_MS = 15 * 60000;
// 外派用量的算法版本，记在原始账每条的 v 上，没列的是 1。改了算法就加 1，旧单会分批补算；补到哪只看 v，不另存进度。
const JOB_ENTRY_V = { claude: 3, gemini: 2, deepseek: 2 };
// 补旧账每次同步读够这么多日志就停。全部日志有几百 MB，一次读完要占同步很久
const BACKFILL_BYTES = 64 * 1024 * 1024;
const STREAM_CHUNK_BYTES = 256 * 1024;
const MONTH_FILE_RE = /^\d{4}-\d{2}\.jsonl$/;
const TASK_ID_RE = /^t\d+$/;
const REAL_JOB_RE = /^(?:cc|cx|ds|gm)-\d{4}-\d{6}-[0-9a-f]{4}$/;
const JOB_TOKEN_RE = /(?:^|[\s'"=:,;(\[\\/])((?:cc|cx|ds|gm)-[\w-]+)(?=$|[\s'"=:,;)\]\\/.])/g;
// 局号前后的分隔和单号一样。整个号都要对得上，run-tests 这类词不算
const RUN_TOKEN_RE = /(?:^|[\s'"=:,;(\[\\/])(run-\d{4}-\d{6}-[0-9a-f]{4})(?=$|[\s'"=:,;)\]\\/.])/g;
const USAGE_KEYS = ['input_tokens', 'cache_creation_input_tokens', 'cache_read_input_tokens', 'output_tokens'];
const QUERY_SUBCOMMANDS = new Set([
  'status', 'list', 'ls', 'help', '--help', 'inbox', 'sessions', 'health',
  'context', 'ledger', 'parts', 'setup', 'cooldown', 'pause', 'cover', 'engine',
  'plan', 'main', 'hooks', 'hook', 'statusline',
]);
const TASK_VALUE_FLAGS = new Set(['who', 'after', 'desc', 'note', 'status', 'title', 'project']);
const NON_REF_CMDS = new Set(['echo', 'printf']);

export const ledgerMonthFile = (ym) => path.join(LEDGER_DIR, `${ym}.jsonl`);
export const taskLedgerFile = (project) => statePath(LEDGER_TASKS, project, '.json');
export const emptyParts = () => ({ main: 0, first: 0, review: 0, redo: 0, failed: 0 });
export const emptyEngines = () => ({ claude: 0, codex: 0, deepseek: 0, gemini: 0 });
export const emptyCost = () => ({
  total: 0,
  cached: 0,
  parts: emptyParts(),
  engines: emptyEngines(),
  inferred: 0,
  jobs: 0,
  unmetered: 0,
  running: 0,
});

// ---------- 纯计算 ----------

export function monthKey(t) {
  const d = new Date(t);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
}

function localMidnight(t) {
  const d = new Date(t);
  return +new Date(d.getFullYear(), d.getMonth(), d.getDate());
}

// 出报前检查账本是否跟到今天 0 点：
// 没到 8 点或没有该出的报表 → 'go'；已跟到今天 0 点 → 'go'；
// 否则返回 'wait'（先同步，本轮不新算报表），从首次等待算起满 10 分钟返回 'timeout'（照旧出，不带 byTask）。
export function reportGate({ now, updated, due, waitingSince = null }) {
  if (new Date(now).getHours() < 8 || !due) return 'go';
  if (Number.isFinite(updated) && updated >= localMidnight(now)) return 'go';
  if (Number.isFinite(waitingSince) && now - waitingSince >= LEDGER_WAIT_MS) return 'timeout';
  return 'wait';
}

export function splitInt(amount, count) {
  const n = Math.max(0, Math.round(amount || 0));
  if (count <= 0) return [];
  const base = Math.floor(n / count);
  const rem = n - base * count;
  return Array.from({ length: count }, (_, i) => base + (i === 0 ? rem : 0));
}

const intNonNeg = (v) => (Number.isFinite(v) ? Math.max(0, Math.round(v)) : 0);

// 原始 output_tokens 已含思考，若异常情况下 thinking > output 则取两者较大值，和 finance-data.mjs 口径一致。
export function entryTotal(e) {
  return intNonNeg(e?.in) + Math.max(intNonNeg(e?.out), intNonNeg(e?.think));
}

export function dedupeRefs(refs) {
  const tasks = new Map();
  const jobs = new Set();
  for (const r of refs || []) {
    if (!r || typeof r !== 'object') continue;
    if (typeof r.project === 'string' && r.project && typeof r.task === 'string' && r.task) {
      tasks.set(r.project + '\0' + r.task, { project: r.project, task: r.task });
    } else if (typeof r.job === 'string' && r.job) {
      jobs.add(r.job);
    }
  }
  const taskList = [...tasks.values()].sort((a, b) => a.project.localeCompare(b.project) || a.task.localeCompare(b.task));
  const jobList = [...jobs].sort().map((job) => ({ job }));
  return [...taskList, ...jobList];
}

export function entrySignature(e) {
  return JSON.stringify([
    e.v ?? 1, e.id, e.src, e.t, e.project ?? null, e.session ?? null, e.turn ?? null,
    e.engine, e.model ?? null, intNonNeg(e.in), intNonNeg(e.cached), intNonNeg(e.out), intNonNeg(e.think),
    dedupeRefs(e.refs), e.tools, e.skills,
  ]);
}

// 五段判断：审查 → 没做成（失败 / 中断 / 被停掉） → 返工和接替 → 首次
export function jobPart(job) {
  if (job?.mode === 'review') return 'review';
  if (['failed', 'lost', 'stopped'].includes(job?.status)) return 'failed';
  if (job?.parent || job?.substituteFor) return 'redo';
  return 'first';
}

// --task 挂在派活时确定的 project 下，fromProject 和 targetProject 不拥有这张任务图。
export function directJobTarget(job) {
  if (!job?.project || !job.taskId || job.source === 'finance' || job.source === 'task-plan') return null;
  return { project: job.project, task: job.taskId };
}

// 局号 → 这一局所在的任务。同一局以最早开始那单的任务为准，工单什么顺序传进来都一样
export function runTargets(jobs) {
  const first = new Map();
  for (const j of jobs || []) {
    const target = j?.run ? directJobTarget(j) : null;
    if (!target) continue;
    const started = String(j.started ?? '');
    const seen = first.get(j.run);
    if (!seen || started < seen.started) first.set(j.run, { started, target });
  }
  return new Map([...first].map(([run, { target }]) => [run, target]));
}

export function isJobActive(job) {
  return job?.status === 'running' || job?.status === 'queued';
}

export function hasMetering(rows) {
  return Array.isArray(rows) && rows.some((r) =>
    r && ['input', 'cached', 'output', 'thinking'].some((k) => Number.isFinite(r[k])));
}

// Codex 的 input 已含 cached，归一化时扣掉；其余分列。
export function normalizeJobUsage(engine, rows) {
  let inp = 0, cached = 0, out = 0, think = 0;
  for (const r of rows || []) {
    if (!r) continue;
    const c = intNonNeg(r.cached);
    const rawIn = intNonNeg(r.input);
    const i = Math.max(0, rawIn - (engine === 'codex' ? c : 0));
    const th = intNonNeg(r.thinking);
    const rawOut = intNonNeg(r.output);
    inp += i;
    cached += c;
    out += Math.max(rawOut, th);
    think += th;
  }
  return { in: inp, cached, out, think };
}

export function validateClaudeRecord(r) {
  if (typeof r !== 'object' || r === null || Array.isArray(r)) return '记录行不是 JSON 对象';
  if (r.type === 'assistant' && r.message != null) {
    if (typeof r.message !== 'object' || Array.isArray(r.message)) return 'assistant.message 不是对象';
    if (r.message.usage != null) {
      const u = r.message.usage;
      if (typeof u !== 'object' || Array.isArray(u)) return 'assistant.message.usage 不是对象';
      for (const k of USAGE_KEYS) {
        if (u[k] != null && !Number.isFinite(u[k])) return `assistant.message.usage.${k} 不是数字`;
      }
      if (Object.keys(u).length > 0 && !USAGE_KEYS.some((k) => Number.isFinite(u[k]))) {
        return 'assistant.message.usage 缺少已知的用量字段';
      }
      if (r.timestamp != null && H.millis(r.timestamp) == null) return 'assistant.timestamp 无法解析';
    }
  }
  return null;
}

// 去掉 heredoc 正文（<<EOF、<<'EOF'、<<"EOF"、<<\EOF、<<-EOF、<<-'EOF'），不误吞 <<< 或引号里的 <<。
export function stripHeredocs(command) {
  const lines = String(command || '').split(/\r?\n/);
  const out = [];
  const pending = [];
  let joinNextIfParen = false;
  for (const line of lines) {
    if (pending.length) {
      const cur = pending[0];
      const check = cur.dash ? line.replace(/^\t+/, '') : line;
      if (check === cur.delim) {
        pending.shift();
        if (!pending.length && cur.inSubst) joinNextIfParen = true;
      }
      continue;
    }
    if (joinNextIfParen) {
      joinNextIfParen = false;
      if (/^\s*\)/.test(line) && out.length) {
        out[out.length - 1] += line;
        continue;
      }
    }
    const stack = ['cmd'];
    for (let i = 0; i < line.length; i++) {
      const mode = stack.at(-1);
      const ch = line[i];
      if (mode === 'single') {
        if (ch === "'") stack.pop();
        continue;
      }
      if (mode === 'double') {
        if (ch === '\\') { i++; continue; }
        if (ch === '"') { stack.pop(); continue; }
        if (ch === '$' && line[i + 1] === '(') { stack.push('subst'); i++; }
        continue;
      }
      if (ch === '\\') { i++; continue; }
      if (ch === "'") { stack.push('single'); continue; }
      if (ch === '"') { stack.push('double'); continue; }
      if (ch === '$' && line[i + 1] === '(') { stack.push('subst'); i++; continue; }
      if (ch === ')' && mode === 'subst') { stack.pop(); continue; }
      if (ch === '<' && line[i + 1] === '<') {
        if (line[i + 2] === '<') {
          while (i + 1 < line.length && line[i + 1] === '<') i++;
          continue;
        }
        let j = i + 2;
        let dash = false;
        if (line[j] === '-') { dash = true; j++; }
        while (j < line.length && (line[j] === ' ' || line[j] === '\t')) j++;
        let delim = '';
        if (line[j] === "'" || line[j] === '"') {
          const q = line[j++];
          const start = j;
          while (j < line.length && line[j] !== q) j++;
          delim = line.slice(start, j);
          if (j < line.length && line[j] === q) j++;
        } else {
          while (j < line.length && !/[\s;|&()<>]/.test(line[j])) {
            if (line[j] === '\\' && j + 1 < line.length) {
              delim += line[++j];
              j++;
            } else {
              delim += line[j++];
            }
          }
        }
        if (delim) pending.push({ delim, dash, inSubst: mode === 'subst' });
        i = j - 1;
      }
    }
    out.push(line);
  }
  return out.join('\n');
}

export function splitShellSegments(command) {
  const s = String(command || '');
  const segments = [];
  let buf = '';
  let quote = null;
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (quote === "'") {
      buf += ch;
      if (ch === "'") quote = null;
      continue;
    }
    if (quote === '"') {
      buf += ch;
      if (ch === '\\' && i + 1 < s.length) buf += s[++i];
      else if (ch === '"') quote = null;
      continue;
    }
    if (ch === '\\' && i + 1 < s.length) {
      buf += ch + s[++i];
      continue;
    }
    if (ch === "'" || ch === '"') {
      quote = ch;
      buf += ch;
      continue;
    }
    if (ch === ';' || ch === '\n') {
      if (buf.trim()) segments.push(buf.trim());
      buf = '';
      continue;
    }
    if ((ch === '&' || ch === '|') && s[i + 1] === ch) {
      if (buf.trim()) segments.push(buf.trim());
      buf = '';
      i++;
      continue;
    }
    if (ch === '|') {
      if (buf.trim()) segments.push(buf.trim());
      buf = '';
      continue;
    }
    buf += ch;
  }
  if (buf.trim()) segments.push(buf.trim());
  return segments;
}

export function tokenizeSegment(segment) {
  const s = String(segment || '');
  const tokens = [];
  let cur = '';
  let inTok = false;
  let quote = null;
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (quote === "'") {
      if (ch === "'") quote = null;
      else cur += ch;
      continue;
    }
    if (quote === '"') {
      if (ch === '\\' && i + 1 < s.length && (s[i + 1] === '"' || s[i + 1] === '\\')) {
        cur += s[++i];
      } else if (ch === '"') {
        quote = null;
      } else {
        cur += ch;
      }
      continue;
    }
    if (ch === "'" || ch === '"') {
      quote = ch;
      inTok = true;
      continue;
    }
    if (ch === '\\' && i + 1 < s.length && /[\s'"\\]/.test(s[i + 1])) {
      cur += s[++i];
      inTok = true;
      continue;
    }
    if (/\s/.test(ch)) {
      if (inTok) { tokens.push(cur); cur = ''; inTok = false; }
      continue;
    }
    cur += ch;
    inTok = true;
  }
  if (inTok) tokens.push(cur);
  return tokens;
}

const cmdBaseName = (tok) => String(tok || '').split(/[\\/]/).filter(Boolean).at(-1) || '';

function resolveTaskProject(taskId, { hasProjectFlag, projectFlagVal, sessionProject, cwd, resolveProjectFlag, resolveCwdProject, hasTask }) {
  if (!taskId || !TASK_ID_RE.test(taskId)) return null;
  if (hasProjectFlag) {
    const p = resolveProjectFlag ? resolveProjectFlag(projectFlagVal, cwd) : null;
    return p && (!hasTask || hasTask(p, taskId)) ? p : null;
  }
  if (sessionProject && (!hasTask || hasTask(sessionProject, taskId))) return sessionProject;
  const cwdProj = resolveCwdProject ? resolveCwdProject(cwd) : null;
  if (cwdProj && (!hasTask || hasTask(cwdProj, taskId))) return cwdProj;
  return null;
}

function findProjectFlag(args) {
  let has = false;
  let value = '';
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === '--project') {
      has = true;
      value = args[++i] ?? '';
    } else if (a.startsWith('--project=')) {
      has = true;
      value = a.slice('--project='.length);
    }
  }
  return { hasProjectFlag: has, projectFlagVal: value };
}

// 从一条 Bash / PowerShell 命令里提取直接点名的任务和单号（不含 heredoc 正文、不含查看命令、不留命令原文）。
// 点名局号的直接换成那一局所在的任务（ctx.knownRuns），对不上任何工单的忽略。
export function extractCommandRefs(command, ctx = {}) {
  const cleaned = stripHeredocs(H.shellBody(command));
  const refs = [];
  let cwd = ctx.cwd; // 命令里先 cd 到别处的，后面几段按那里认项目
  for (const seg of splitShellSegments(cleaned)) {
    const tokens = tokenizeSegment(seg);
    let idx = 0;
    while (idx < tokens.length && /^[A-Za-z_][A-Za-z0-9_]*=/.test(tokens[idx])) idx++;
    if (idx >= tokens.length) continue;
    let cmdToken = tokens[idx];
    const baseLower = cmdBaseName(cmdToken).toLowerCase().replace(/\.exe$/, '');
    if (baseLower === 'node' && idx + 1 < tokens.length && cmdBaseName(tokens[idx + 1]).toLowerCase() === 'zk.mjs') {
      idx++;
      cmdToken = tokens[idx];
    }
    const cmdName = cmdBaseName(cmdToken).toLowerCase().replace(/\.(?:mjs|cjs|js|cmd|ps1|exe|sh)$/, '');
    const args = tokens.slice(idx + 1);
    if (NON_REF_CMDS.has(cmdName)) continue;
    if (cmdName === 'cd') {
      const dir = args.find((a) => a !== '--');
      if (dir && !/[$`*?]/.test(dir)) cwd = dir === '~' || dir.startsWith('~/') ? path.join(userHome(), dir.slice(1)) : path.resolve(cwd || '/', dir);
      continue;
    }
    if (cmdName === 'zk') {
      const sub = args[0];
      if (!sub || QUERY_SUBCOMMANDS.has(sub)) continue;
      if (sub === 'task' && (!args[1] || ['list', 'ls', 'help', '--help'].includes(args[1]))) continue;
      if (['run', 'match'].includes(sub) && (!args[1] || ['on', 'off', 'help', '--help'].includes(args[1]))) continue;
    }

    const { hasProjectFlag, projectFlagVal } = ['zk', 'codex-worker', 'agy-ask'].includes(cmdName)
      ? findProjectFlag(args)
      : { hasProjectFlag: false, projectFlagVal: '' };
    const resolveCtx = { ...ctx, cwd, hasProjectFlag, projectFlagVal };

    if (cmdName === 'zk' && args[0] === 'task' && (args[1] === 'set' || args[1] === 'done')) {
      for (let i = 2; i < args.length; i++) {
        const a = args[i];
        if (a === '--') continue;
        if (a.startsWith('--') && a.length > 2) {
          const body = a.slice(2);
          if (!body.includes('=') && TASK_VALUE_FLAGS.has(body)) i++;
          continue;
        }
        if (TASK_ID_RE.test(a)) {
          const project = resolveTaskProject(a, resolveCtx);
          if (project) refs.push({ project, task: a });
        }
        break;
      }
    } else if (cmdName === 'zk' && ['run', 'match'].includes(args[0]) && ['show', 'stop'].includes(args[1])) {
      // 看一局、停一局只点了局号，就算到那一局的任务（下面按局号认）。后面写的 --task 不作数。看一场、停一场的场号不认。
      // 补一份来比的 zk match --from <局号或单号> 不写 --task，下面按局号或单号认
    } else if (
      (cmdName === 'zk' && ['role', 'roles', 'run', 'match', 'claude', 'codex', 'deepseek', 'dsh', 'gemini'].includes(args[0])) ||
      cmdName === 'codex-worker' ||
      cmdName === 'agy-ask'
    ) {
      for (let i = 0; i < args.length; i++) {
        const a = args[i];
        let taskId = null;
        if (a === '--task') taskId = args[++i] ?? null;
        else if (a.startsWith('--task=')) taskId = a.slice('--task='.length);
        if (taskId && TASK_ID_RE.test(taskId)) {
          const project = resolveTaskProject(taskId, resolveCtx);
          if (project) refs.push({ project, task: taskId });
        }
      }
    }

    JOB_TOKEN_RE.lastIndex = 0;
    for (const hit of seg.matchAll(JOB_TOKEN_RE)) {
      const id = hit[1];
      if (REAL_JOB_RE.test(id) || ctx.knownJobs?.has(id)) refs.push({ job: id });
    }
    for (const hit of seg.matchAll(RUN_TOKEN_RE)) {
      const target = ctx.knownRuns?.get(hit[1]);
      if (target) refs.push(target);
    }
  }
  return dedupeRefs(refs);
}

// 合并原始账：同一个 id 归第一次记它的对话（分叉对话复制来的忽略）；同一对话后写的盖掉先写的。
export function mergeRawEntries(rows) {
  const entries = new Map();
  const owners = new Map();
  for (const row of rows || []) {
    if (!row || typeof row !== 'object' || !row.id) continue;
    const sid = row.session ?? null;
    if (!owners.has(row.id)) {
      owners.set(row.id, sid);
      entries.set(row.id, row);
    } else if (owners.get(row.id) === sid) {
      entries.set(row.id, row);
    }
  }
  return { entries, owners };
}

function lastMsgBefore(sessionMsgs, t) {
  if (!sessionMsgs?.length || t == null) return null;
  let hit = null;
  for (const m of sessionMsgs) {
    if (m.t <= t) hit = m;
    else break;
  }
  return hit;
}

// 归属三档（direct / inferred / none）和五段。读的时候算，不写进原始账。
export function attributeEntries(entriesInput, jobs = []) {
  const entriesList = entriesInput instanceof Map ? [...entriesInput.values()] : [...(entriesInput || [])];
  const jobById = new Map();
  const directJobTask = new Map();
  for (const j of jobs || []) {
    if (!j?.id) continue;
    jobById.set(j.id, j);
    const target = directJobTarget(j);
    if (target) directJobTask.set(j.id, target);
  }

  const resolveRefs = (refs) => {
    const out = new Map();
    for (const r of refs || []) {
      if (r?.project && r?.task) {
        out.set(r.project + '\0' + r.task, { project: r.project, task: r.task });
      } else if (r?.job && directJobTask.has(r.job)) {
        const hit = directJobTask.get(r.job);
        out.set(hit.project + '\0' + hit.task, hit);
      }
    }
    return [...out.values()].sort((a, b) => a.project.localeCompare(b.project) || a.task.localeCompare(b.task));
  };

  const byId = new Map();
  const mainBySession = new Map();
  for (const e of entriesList) {
    if (e?.src !== 'main') continue;
    const sid = e.session ?? '';
    if (!mainBySession.has(sid)) mainBySession.set(sid, []);
    mainBySession.get(sid).push(e);
  }

  // 主控对话：每轮内先正推（前面最近一次 direct），再给开头没点名的倒推（后面第一次 direct），整轮没提记 none。
  const mainResolvedBySession = new Map();
  for (const [sid, list] of mainBySession) {
    list.sort((a, b) => (a.t ?? 0) - (b.t ?? 0) || (a.turn ?? 0) - (b.turn ?? 0) || String(a.id).localeCompare(String(b.id)));
    const byTurn = new Map();
    const resolvedList = [];
    for (const e of list) {
      const targets = resolveRefs(e.refs);
      if (e.turn == null || e.turn <= 0) {
        const rec = {
          t: e.t,
          tier: targets.length ? 'direct' : 'none',
          part: 'main',
          targets,
        };
        byId.set(e.id, rec);
        resolvedList.push(rec);
      } else {
        if (!byTurn.has(e.turn)) byTurn.set(e.turn, []);
        byTurn.get(e.turn).push({ e, targets });
      }
    }
    const turnNumbers = [...byTurn.keys()].sort((a, b) => a - b);
    for (const turn of turnNumbers) {
      const group = byTurn.get(turn);
      const attrs = group.map(({ targets }) => ({
        tier: targets.length ? 'direct' : 'none',
        part: 'main',
        targets,
      }));
      let lastDirect = null;
      let firstDirect = -1;
      for (let i = 0; i < attrs.length; i++) {
        if (attrs[i].tier === 'direct') {
          if (firstDirect < 0) firstDirect = i;
          lastDirect = attrs[i].targets;
        } else if (lastDirect) {
          attrs[i].tier = 'inferred';
          attrs[i].targets = lastDirect;
        }
      }
      if (firstDirect > 0) {
        for (let i = 0; i < firstDirect; i++) {
          attrs[i].tier = 'inferred';
          attrs[i].targets = attrs[firstDirect].targets;
        }
      }
      for (let i = 0; i < group.length; i++) {
        const rec = { t: group[i].e.t, ...attrs[i] };
        byId.set(group[i].e.id, attrs[i]);
        resolvedList.push(rec);
      }
    }
    resolvedList.sort((a, b) => (a.t ?? 0) - (b.t ?? 0));
    mainResolvedBySession.set(sid, resolvedList);
  }

  // 外派任务：有 project + taskId 直接归；没写任务号且非 finance/task-plan，按派它的对话在 started 前最后一条消息算。
  const jobAttrs = new Map();
  for (const j of jobs || []) {
    if (!j?.id) continue;
    const part = jobPart(j);
    if (j.source === 'finance' || j.source === 'task-plan') {
      jobAttrs.set(j.id, { tier: 'none', part, targets: [] });
      continue;
    }
    if (directJobTask.has(j.id)) {
      jobAttrs.set(j.id, { tier: 'direct', part, targets: [directJobTask.get(j.id)] });
      continue;
    }
    const sid = C.cleanSession(j.session);
    const startedMs = H.millis(j.started);
    const hit = sid ? lastMsgBefore(mainResolvedBySession.get(sid), startedMs) : null;
    if (hit && hit.tier !== 'none' && hit.targets.length) {
      jobAttrs.set(j.id, { tier: 'inferred', part, targets: hit.targets });
    } else {
      jobAttrs.set(j.id, { tier: 'none', part, targets: [] });
    }
  }

  for (const e of entriesList) {
    if (e?.src === 'job') {
      const jobId = e.id.startsWith('job:') ? e.id.slice(4) : e.id;
      const existing = jobAttrs.get(jobId);
      if (existing) {
        byId.set(e.id, existing);
      } else {
        const targets = resolveRefs(e.refs);
        byId.set(e.id, {
          tier: targets.length ? 'direct' : 'none',
          part: jobPart(jobById.get(jobId)),
          targets,
        });
      }
    } else if (e?.src === 'sub') {
      const hit = lastMsgBefore(mainResolvedBySession.get(e.session ?? ''), e.t);
      if (hit && hit.tier !== 'none' && hit.targets.length) {
        byId.set(e.id, { tier: 'inferred', part: 'main', targets: hit.targets });
      } else {
        byId.set(e.id, { tier: 'none', part: 'main', targets: [] });
      }
    }
  }

  return { byId, jobAttrs };
}

// 与花费共用同一条消息的归属。涉及多件任务时平分用量，每件都能看到实际用过的工具和技能。
function addActivity(activity, project, task, e, tokens) {
  if (!activity.has(project)) activity.set(project, {});
  const tasks = activity.get(project);
  const a = tasks[task] ??= { jobs: {}, turns: new Set(), tools: new Map(), skills: new Map(), toolsSince: null };
  if (e.src === 'job') {
    a.jobs[e.id.replace(/^job:/, '')] = tokens;
    return;
  }
  if (e.src === 'main' && e.turn > 0) a.turns.add(e.session + '\0' + e.turn);
  if (!Array.isArray(e.tools)) return;
  if (a.toolsSince == null || e.t < a.toolsSince) a.toolsSince = e.t;
  for (const { tool, n } of e.tools) a.tools.set(tool, (a.tools.get(tool) || 0) + n);
  for (const { name, source } of e.skills || []) a.skills.set(source + '\0' + name, { name, source });
}

function aggregateLedger(entriesInput, jobs, attrs) {
  const entries = entriesInput instanceof Map
    ? entriesInput
    : new Map([...(entriesInput || [])].map((e) => [e.id, e]));
  const byProject = new Map();
  const activity = new Map();
  const getCost = (project, task) => {
    if (!byProject.has(project)) byProject.set(project, {});
    const map = byProject.get(project);
    if (!map[task]) map[task] = emptyCost();
    return map[task];
  };

  for (const e of entries.values()) {
    const attr = attrs.byId.get(e.id);
    if (!attr || attr.tier === 'none' || !attr.targets.length) continue;
    const total = entryTotal(e);
    const cached = intNonNeg(e.cached);
    const totalShares = splitInt(total, attr.targets.length);
    const cachedShares = splitInt(cached, attr.targets.length);
    for (let i = 0; i < attr.targets.length; i++) {
      const { project, task } = attr.targets[i];
      const cost = getCost(project, task);
      addActivity(activity, project, task, e, totalShares[i]);
      cost.total += totalShares[i];
      cost.cached += cachedShares[i];
      cost.parts[attr.part] += totalShares[i];
      if (Object.hasOwn(cost.engines, e.engine)) cost.engines[e.engine] += totalShares[i];
      if (attr.part === 'main' && attr.tier === 'inferred') cost.inferred += totalShares[i];
    }
  }

  for (const j of jobs || []) {
    if (!j?.id) continue;
    const attr = attrs.jobAttrs.get(j.id);
    if (!attr || attr.tier === 'none' || !attr.targets.length) continue;
    const { project, task } = attr.targets[0];
    const cost = getCost(project, task);
    if (isJobActive(j)) {
      cost.running += 1;
    } else {
      cost.jobs += 1;
      if (!entries.has('job:' + j.id)) cost.unmetered += 1;
    }
  }

  for (const tasks of activity.values()) {
    for (const a of Object.values(tasks)) {
      a.turns = a.turns.size;
      a.tools = a.toolsSince == null ? null : [...a.tools].map(([tool, n]) => ({ tool, n })).sort((a, b) => b.n - a.n);
      a.skills = a.toolsSince == null ? null : [...a.skills.values()];
    }
  }
  return { byProject, activity };
}

export function aggregateTasks(entriesInput, jobs = [], attrs = attributeEntries(entriesInput, jobs)) {
  return aggregateLedger(entriesInput, jobs, attrs).byProject;
}

// 一局花了多少：按局号找齐所有单，每次现算，不落盘。失败、中断、被停、接替、续接、重试的都算，在跑的按到现在已经用掉的算。
// jobs 要传全部工单，不能只传这一局的：Codex 和 Claude Code 续接时报的是整个会话的累计值，找得到同会话的上一单才扣得掉。
// fresh 是新输入加输出，cached 是缓存读取，分开给。
export function runCost(runId, jobs = C.readJobs()) {
  const cost = { fresh: 0, cached: 0, jobs: 0, running: 0, unmetered: 0, byStep: [] };
  if (!runId) return cost;
  // H.jobMetering 取第一个对得上的当上一单，要按开始时间倒序
  const all = jobs.filter((j) => j?.id).sort((a, b) => String(b.started).localeCompare(String(a.started)));
  const steps = new Map();
  for (const job of all) {
    if (job.run !== runId) continue;
    const { rows } = H.jobMetering(job, null, all);
    const usage = normalizeJobUsage(job.kind, rows);
    const step = job.step === '' ? null : job.step ?? null; // 空字符串当成没有，第 0 步算数
    const seat = job.seat || null;
    const key = JSON.stringify([step, seat]);
    if (!steps.has(key)) steps.set(key, { step, seat, fresh: 0, cached: 0, jobs: 0 });
    for (const sum of [cost, steps.get(key)]) {
      sum.fresh += entryTotal(usage);
      sum.cached += usage.cached;
      sum.jobs += 1;
    }
    if (isJobActive(job)) cost.running += 1;
    else if (!hasMetering(rows)) cost.unmetered += 1;
  }
  // 没有第几步、没有位置的都排最后。两边都没有第几步时不能相减（Infinity - Infinity 是 NaN）
  const order = (a, b) => (a.step === b.step ? 0 : (a.step ?? Infinity) - (b.step ?? Infinity)) ||
    (!a.seat - !b.seat) || String(a.seat).localeCompare(String(b.seat));
  cost.byStep = [...steps.values()].sort(order);
  return cost;
}

// ---------- 文件读写与增量扫描 ----------

const fileHash = (file) => crypto.createHash('sha1').update(String(file)).digest('hex').slice(0, 16);

export function ledgerUpdated() {
  const cursor = C.readJSON(LEDGER_CURSOR, null);
  return Number.isFinite(cursor?.updated) ? cursor.updated : null;
}

export function ledgerHealth(now = Date.now()) {
  if (!fs.existsSync(LEDGER_CURSOR)) {
    return { updated: null, ageMs: null, stale: false, errors: [], missing: true };
  }
  const cursor = C.readJSON(LEDGER_CURSOR, null);
  if (!cursor || typeof cursor !== 'object' || Array.isArray(cursor)) {
    return {
      updated: null,
      ageMs: null,
      stale: false,
      errors: [{ key: 'cursor.json', kind: 'format', message: '账本进度文件（cursor.json）无法读取或格式有误' }],
      missing: false,
    };
  }
  const updated = Number.isFinite(cursor.updated) ? cursor.updated : null;
  const ageMs = updated != null ? Math.max(0, now - updated) : null;
  const errors = Array.isArray(cursor.errors) ? cursor.errors : [];
  return {
    updated,
    ageMs,
    stale: updated != null && now - updated > LEDGER_STALE_MS,
    errors,
    missing: false,
  };
}

export function readLedgerSnapshot(project) {
  const data = H.cachedJSON(taskLedgerFile(project));
  if (!data || typeof data !== 'object' || !data.tasks || typeof data.tasks !== 'object') {
    return { updated: null, tasks: {}, activity: {} };
  }
  return { updated: Number.isFinite(data.updated) ? data.updated : null, tasks: data.tasks, activity: data.activity || {} };
}

export function readTaskLedger(project) {
  const { updated, tasks } = readLedgerSnapshot(project);
  return { updated, tasks };
}

function readCursor() {
  if (!fs.existsSync(LEDGER_CURSOR)) return { v: 1, updated: null, files: {}, errors: [] };
  const data = C.readJSON(LEDGER_CURSOR, null);
  if (!data || typeof data !== 'object' || Array.isArray(data)) {
    return { v: 1, updated: null, files: {}, errors: [] };
  }
  return {
    v: 1,
    updated: Number.isFinite(data.updated) ? data.updated : null,
    files: data.files && typeof data.files === 'object' && !Array.isArray(data.files) ? data.files : {},
    errors: Array.isArray(data.errors) ? data.errors : [],
  };
}

function parseLineBuffer(buf) {
  const text = buf.toString('utf8').replace(/\r$/, '');
  if (!text.trim()) return { ok: true, obj: null, nonEmpty: false };
  try {
    return { ok: true, obj: JSON.parse(text), nonEmpty: true };
  } catch {
    return { ok: false, obj: null, nonEmpty: true };
  }
}

function readJsonlFileSync(file, onLine) {
  let fd;
  try {
    fd = fs.openSync(file, 'r');
  } catch {
    return { formatError: null };
  }
  let carry = Buffer.alloc(0);
  const chunk = Buffer.allocUnsafe(STREAM_CHUNK_BYTES);
  let formatError = null;
  try {
    for (;;) {
      const read = fs.readSync(fd, chunk, 0, chunk.length, null);
      if (read <= 0) break;
      const view = chunk.subarray(0, read);
      let from = 0;
      for (;;) {
        const nl = view.indexOf(0x0a, from);
        if (nl < 0) break;
        const slice = view.subarray(from, nl);
        const lineBuf = carry.length ? Buffer.concat([carry, slice]) : slice;
        carry = Buffer.alloc(0);
        from = nl + 1;
        const parsed = parseLineBuffer(lineBuf);
        if (!parsed.ok) {
          formatError = { key: path.basename(file), kind: 'format', message: `账本文件 ${path.basename(file)} 存在损坏的记录行`, at: Date.now() };
          continue;
        }
        if (parsed.obj) onLine(parsed.obj);
      }
      if (from < view.length) {
        const rem = view.subarray(from);
        carry = carry.length ? Buffer.concat([carry, rem]) : Buffer.from(rem);
      }
    }
    if (carry.length) {
      const parsed = parseLineBuffer(carry);
      if (parsed.ok && parsed.obj) onLine(parsed.obj);
    }
  } finally {
    fs.closeSync(fd);
  }
  return { formatError };
}

export function readAllRawEntries() {
  const entries = new Map();
  const owners = new Map();
  const formatErrors = [];
  let names = [];
  try {
    names = fs.readdirSync(LEDGER_DIR).filter((f) => MONTH_FILE_RE.test(f)).sort();
  } catch {
    return { entries, owners, formatErrors };
  }
  for (const name of names) {
    const { formatError } = readJsonlFileSync(path.join(LEDGER_DIR, name), (row) => {
      if (!row || typeof row !== 'object' || !row.id) return;
      const sid = row.session ?? null;
      if (!owners.has(row.id)) {
        owners.set(row.id, sid);
        entries.set(row.id, row);
      } else if (owners.get(row.id) === sid) {
        entries.set(row.id, row);
      }
    });
    if (formatError) formatErrors.push(formatError);
  }
  return { entries, owners, formatErrors };
}

async function streamJsonl(file, startOffset, onLine) {
  let pos = startOffset;
  let carry = Buffer.alloc(0);
  let carryStart = startOffset;
  let stopped = false;
  const stream = fs.createReadStream(file, { start: startOffset, highWaterMark: STREAM_CHUNK_BYTES });
  for await (const chunk of stream) {
    let from = 0;
    for (;;) {
      const nl = chunk.indexOf(0x0a, from);
      if (nl < 0) break;
      const slice = chunk.subarray(from, nl);
      const lineBuf = carry.length ? Buffer.concat([carry, slice]) : slice;
      const lineStart = carryStart;
      const nextOffset = pos + nl + 1;
      carry = Buffer.alloc(0);
      from = nl + 1;
      carryStart = nextOffset;
      const parsed = parseLineBuffer(lineBuf);
      if (!parsed.ok) {
        onLine({ ok: false, reason: '读到无法解析的 JSON 行' }, lineStart, nextOffset);
        stopped = true;
        break;
      }
      if (parsed.obj !== null) {
        if (onLine({ ok: true, obj: parsed.obj }, lineStart, nextOffset) === false) {
          stopped = true;
          break;
        }
      } else {
        onLine({ ok: true, obj: null }, lineStart, nextOffset);
      }
    }
    if (stopped) {
      stream.destroy();
      break;
    }
    if (from < chunk.length) {
      const rem = chunk.subarray(from);
      if (!carry.length) carryStart = pos + from;
      carry = carry.length ? Buffer.concat([carry, rem]) : Buffer.from(rem);
    }
    pos += chunk.length;
  }
  if (!stopped && carry.length) {
    const parsed = parseLineBuffer(carry);
    if (parsed.ok && parsed.obj !== null) {
      onLine({ ok: true, obj: parsed.obj }, carryStart, pos);
    }
    // 末尾没有换行的半行（JSON 解析失败）不报错，游标停在 carryStart 等下次补全。
  }
}

export async function scanTranscriptFile(file, {
  src,
  session,
  sessionProject,
  cursorEntry,
  owners,
  resolveProjectFlag,
  resolveCwdProject,
  hasTask,
  knownJobs,
  knownRuns,
  library = [],
}) {
  let stat;
  try {
    stat = fs.statSync(file);
  } catch {
    return null;
  }
  if (!stat.isFile()) return null;
  const ino = stat.ino ? String(stat.ino) : null;
  if (
    cursorEntry &&
    !cursorEntry.error &&
    stat.size === cursorEntry.size &&
    stat.mtimeMs === cursorEntry.mtimeMs &&
    (!ino || !cursorEntry.ino || ino === cursorEntry.ino)
  ) {
    return { skipped: true, cursor: cursorEntry, updates: [], error: null };
  }

  const reset = !cursorEntry || stat.size < (cursorEntry.offset || 0) || (ino && cursorEntry.ino && ino !== cursorEntry.ino);
  const startOffset = reset ? 0 : (cursorEntry.offset || 0);
  let turn = reset ? 0 : (cursorEntry.turn || 0);
  let lastSafeOffset = startOffset;
  let lastSafeTurn = turn;
  let lastAssistant = null;
  let formatError = null;
  const msgs = new Map();

  await streamJsonl(file, startOffset, (item, lineStart, nextOffset) => {
    if (!item.ok) {
      formatError = { message: item.reason, at: Date.now() };
      return false;
    }
    const r = item.obj;
    if (r === null) {
      lastSafeOffset = nextOffset;
      lastSafeTurn = turn;
      return true;
    }
    const verr = validateClaudeRecord(r);
    if (verr) {
      formatError = { message: verr, at: Date.now() };
      return false;
    }
    const t = H.millis(r.timestamp);
    const m = r.message || {};
    const blocks = Array.isArray(m.content) ? m.content : [];
    if (src === 'main') {
      if (H.realUser(r, blocks) && t != null) {
        turn += 1;
        lastAssistant = null;
      }
      if (r.isSidechain) {
        lastSafeOffset = nextOffset;
        lastSafeTurn = turn;
        return true;
      }
    }
    if (r.type === 'assistant' && m.model !== '<synthetic>') {
      const id = m.id || r.uuid || `${src}:${session}:${lineStart}`;
      if (!owners?.has(id) || owners.get(id) === session) {
        let entry = msgs.get(id);
        if (!entry) {
          entry = {
            v: 1,
            id,
            src,
            t: null,
            project: sessionProject ?? null,
            session,
            turn: src === 'main' ? (turn || null) : null,
            engine: 'claude',
            model: null,
            in: 0,
            cached: 0,
            out: 0,
            think: 0,
            refs: [],
            toolIds: new Set(),
            tools: new Map(),
            skills: new Map(),
            hasUsage: false,
            firstOffset: lineStart,
            turnAtStart: turn,
          };
          msgs.set(id, entry);
        }
        lastAssistant = { id, firstOffset: entry.firstOffset, turnAtStart: entry.turnAtStart };
        if (t != null) entry.t = t;
        if (typeof m.model === 'string' && m.model) entry.model = m.model;
        for (const b of blocks) {
          if (b?.type !== 'tool_use' || typeof b.name !== 'string' || !b.name) continue;
          if (b.id && entry.toolIds.has(b.id)) continue;
          if (b.id) entry.toolIds.add(b.id);
          const tool = H.toolName(b.name);
          entry.tools.set(tool, (entry.tools.get(tool) || 0) + 1);
          if (['Bash', 'Read', 'Skill'].includes(tool)) {
            const step = H.toolStep(b.name, b.input || {}, t);
            for (const { name, source } of H.skillUses([step], { library, cwd: r.cwd || '.' })) {
              if (typeof name === 'string' && name && !/[\\/\r\n]/.test(name)) {
                entry.skills.set(source + '\0' + name, { name, source });
              }
            }
            if (src === 'main' && tool === 'Bash' && typeof b.input?.command === 'string' && b.input.command) {
              const found = extractCommandRefs(b.input.command, {
                sessionProject,
                cwd: r.cwd,
                resolveProjectFlag,
                resolveCwdProject,
                hasTask,
                knownJobs,
                knownRuns,
              });
              if (found.length) entry.refs = dedupeRefs([...entry.refs, ...found]);
            }
          }
        }
        if (m.usage) {
          const u = H.claudeJobUsage(m.usage);
          const th = intNonNeg(u.thinking);
          const rawOut = intNonNeg(u.output);
          entry.in = intNonNeg(u.input);
          entry.cached = intNonNeg(u.cached);
          entry.out = Math.max(rawOut, th);
          entry.think = th;
          entry.hasUsage = true;
        }
      }
    }
    lastSafeOffset = nextOffset;
    lastSafeTurn = turn;
    return true;
  });

  const updates = [];
  for (const entry of msgs.values()) {
    if (!entry.hasUsage || entry.t == null) continue;
    updates.push({
      v: 1,
      id: entry.id,
      src: entry.src,
      t: entry.t,
      project: entry.project,
      session: entry.session,
      turn: entry.turn,
      engine: 'claude',
      model: entry.model,
      in: entry.in,
      cached: entry.cached,
      out: entry.out,
      think: entry.think,
      refs: dedupeRefs(entry.refs),
      tools: [...entry.tools].map(([tool, n]) => ({ tool, n })),
      skills: [...entry.skills.values()],
    });
  }

  // 没有格式错误时停在最后一条助手消息的第一行前，防止跨次增量把同一消息拆开；有格式错误时停在坏行前。
  const nextOffset = !formatError && lastAssistant ? lastAssistant.firstOffset : lastSafeOffset;
  const nextTurn = !formatError && lastAssistant ? lastAssistant.turnAtStart : lastSafeTurn;
  const cursor = {
    offset: nextOffset,
    turn: nextTurn,
    size: stat.size,
    mtimeMs: stat.mtimeMs,
    ...(ino ? { ino } : {}),
    ...(formatError ? { error: true } : {}),
  };
  return { skipped: false, cursor, updates, error: formatError };
}

async function withLedgerLock(fn) {
  const dir = LEDGER_LOCK + '.lock';
  fs.mkdirSync(path.dirname(dir), { recursive: true });
  const owner = 'owner-' + crypto.randomUUID();
  let acquired = false;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      fs.mkdirSync(dir);
      acquired = true;
      break;
    } catch (e) {
      if (!lockPending(e.code)) throw e;
    }
    try {
      const [name] = fs.readdirSync(dir);
      const stat = fs.statSync(dir);
      const rec = name && C.readJSON(path.join(dir, name));
      const alive = rec?.pid ? C.isAlive(rec.pid) : null;
      const age = Date.now() - (Number.isFinite(rec?.t) ? Math.min(rec.t, stat.mtimeMs) : stat.mtimeMs);
      if (alive === false || age > (alive ? LOCK_STALE_MS : LOCK_NO_OWNER_STALE_MS)) {
        try { if (name) fs.unlinkSync(path.join(dir, name)); } catch (err) { if (err.code !== 'ENOENT') throw err; }
        try { fs.rmdirSync(dir); } catch (err) { if (err.code !== 'ENOENT' && err.code !== 'ENOTEMPTY') throw err; }
        continue;
      }
    } catch (e) {
      if (e.code !== 'ENOENT' && !lockPending(e.code)) throw e;
    }
    break;
  }
  if (!acquired) return { skipped: true, reason: 'already-running' };
  try {
    fs.writeFileSync(path.join(dir, owner), JSON.stringify({ pid: process.pid, t: Date.now() }));
    return await fn();
  } finally {
    try { fs.unlinkSync(path.join(dir, owner)); } catch (e) { if (e.code !== 'ENOENT') throw e; }
    try { fs.rmdirSync(dir); } catch (e) { if (e.code !== 'ENOENT' && e.code !== 'ENOTEMPTY') throw e; }
  }
}

function firstHookTime(s) {
  let min = Infinity;
  for (const h of s.hooks || []) {
    const t = H.millis(h.t);
    if (t != null && t < min) min = t;
  }
  return min;
}

// 末尾没有换行，说明上次写到一半被结束（断电、磁盘写满）：完整的一条补上换行；半条直接截掉，
// 那时进度还没记，这一条会从对话记录里重新读出来。留着会变成一条永久的坏行，自查一直报红。
function appendJsonlLines(file, lines) {
  if (!lines.length) return;
  let prefix = '';
  let cut = -1;
  try {
    const stat = fs.statSync(file);
    if (stat.size > 0) {
      const fd = fs.openSync(file, 'r');
      try {
        const last = Buffer.alloc(1);
        fs.readSync(fd, last, 0, 1, stat.size - 1);
        if (last[0] !== 0x0a) {
          const buf = fs.readFileSync(file);
          const start = buf.lastIndexOf(0x0a) + 1;
          if (parseLineBuffer(buf.subarray(start)).ok) prefix = '\n';
          else cut = start;
        }
      } finally {
        fs.closeSync(fd);
      }
    }
  } catch (e) {
    if (e.code !== 'ENOENT') throw e;
  }
  if (cut >= 0) fs.truncateSync(file, cut);
  fs.appendFileSync(file, prefix + lines.join('\n') + '\n');
}

// 日志有多大，没有日志是 0。有但这会儿打不开（Windows 上可能正被占用）返回 null：照空的补，旧数就再也改不过来了
function jobLogSize(id) {
  let fd;
  try {
    fd = fs.openSync(C.jobLog(id), 'r');
    return fs.fstatSync(fd).size;
  } catch (e) {
    return e.code === 'ENOENT' ? 0 : null;
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
  }
}

export async function syncLedger({ now = Date.now(), backfillBytes = BACKFILL_BYTES } = {}) {
  return withLedgerLock(async () => {
    fs.mkdirSync(LEDGER_DIR, { recursive: true });
    fs.mkdirSync(LEDGER_TASKS, { recursive: true });
    const cursor = readCursor();
    const { entries, owners, formatErrors } = readAllRawEntries();
    const jobs = C.readJobs();
    const knownJobs = new Set(jobs.map((j) => j.id));
    const knownRuns = runTargets(jobs);
    const settings = H.claudeSettings();
    const library = C.skillLibrary().skills;

    const projects = C.listProjects();
    const projectNames = new Set(projects.map((p) => p.name));
    const cwdCache = new Map();
    const taskSets = new Map();

    const resolveCwdProject = (cwd) => {
      if (!cwd) return null;
      if (cwdCache.has(cwd)) return cwdCache.get(cwd);
      const p = C.projectOf(cwd);
      cwdCache.set(cwd, p);
      return p;
    };
    const resolveProjectFlag = (ref, cwd) => {
      const s = String(ref || '').trim();
      if (!s) return null;
      if (projectNames.has(s)) return s;
      const candidate = path.isAbsolute(s) ? s : path.resolve(cwd || process.cwd(), s);
      return fs.existsSync(candidate) ? resolveCwdProject(candidate) : null;
    };
    const hasTask = (project, taskId) => {
      if (!project || !taskId) return false;
      if (!taskSets.has(project)) {
        taskSets.set(project, new Set(C.loadTasks(project).tasks.map((t) => t.id)));
      }
      return taskSets.get(project).has(taskId);
    };

    const prevErrors = new Map();
    for (const err of cursor.errors) {
      if (err?.key) prevErrors.set(err.key, err);
    }
    const nextErrors = new Map();
    for (const err of formatErrors) nextErrors.set(err.key, err);

    const nextFiles = { ...cursor.files };
    const toAppend = [];
    const recordUpdate = (row) => {
      if (!row?.id) return;
      const sid = row.session ?? null;
      if (owners.has(row.id) && owners.get(row.id) !== sid) return;
      const prev = entries.get(row.id);
      if (prev && entrySignature(prev) === entrySignature(row)) return;
      if (!owners.has(row.id)) owners.set(row.id, sid);
      entries.set(row.id, row);
      toAppend.push(row);
    };

    const sessions = H.sessionIndex(H.historyEvents()).sort(
      (a, b) => firstHookTime(a) - firstHookTime(b) || String(a.session).localeCompare(String(b.session)),
    );
    const scanOne = async (file, src, session, sessionProject) => {
      const key = fileHash(file);
      const res = await scanTranscriptFile(file, {
        src,
        session,
        sessionProject,
        cursorEntry: cursor.files[key],
        owners,
        resolveProjectFlag,
        resolveCwdProject,
        hasTask,
        knownJobs,
        knownRuns,
        library,
      });
      if (!res) return;
      nextFiles[key] = res.cursor;
      if (res.skipped) {
        if (prevErrors.has(key)) nextErrors.set(key, prevErrors.get(key));
      } else if (res.error) {
        const short = String(session).slice(0, 8);
        nextErrors.set(key, {
          key,
          kind: 'format',
          src,
          session: short,
          message: `对话 ${short}${src === 'sub' ? '（子任务）' : ''}：${res.error.message}`,
          at: res.error.at,
        });
      }
      for (const row of res.updates) recordUpdate(row);
    };

    for (const s of sessions) {
      if (!s.file || (s.engine && s.engine !== 'claude')) continue;
      await scanOne(s.file, 'main', s.session, s.project ?? null);
      const subDir = path.join(s.file.replace(/\.jsonl$/, ''), 'subagents');
      let subFiles = [];
      try {
        subFiles = fs.readdirSync(subDir).filter((f) => /^agent-.+\.jsonl$/.test(f)).sort();
      } catch { /* 没有子任务 */ }
      for (const name of subFiles) {
        await scanOne(path.join(subDir, name), 'sub', s.session, s.project ?? null);
      }
    }

    let backfillBudget = backfillBytes, backfillLeft = 0;
    for (const j of jobs) {
      if (!j?.id || isJobActive(j)) continue;
      // 记过的旧单不再解析日志（全部日志有几百 MB）；刚结束的多看几次，等用量记录写全
      const ended = H.millis(j.ended);
      const v = JOB_ENTRY_V[j.kind] ?? 1, old = entries.get('job:' + j.id);
      const settled = ended != null && now - ended > JOB_SETTLED_MS && old?.t === ended;
      let gone = false;
      if (settled) {
        if ((old.v ?? 1) >= v) continue;
        // 按旧算法记的补算一次：从新到旧，读够这次的量就停，剩下的下次接着补
        const size = backfillBudget > 0 ? jobLogSize(j.id) : null;
        if (size == null) { backfillLeft++; continue; }
        backfillBudget -= size;
        gone = !size && !j.usage; // 主将用了多少已经查不到了，只剩分身的，拿去顶会越补越少
      }
      const busy = H.busyReadCount();
      const { rows } = H.jobMetering(j, settings.configSize, jobs);
      // 上一单的日志、对话记录、分身的记录、上一单的工单文件这会儿打不开，算出来的不准：不记，留到下次
      const parentBusy = j.parent && !jobs.some((x) => x.id === j.parent) && fs.existsSync(C.jobFile(j.parent));
      if (H.busyReadCount() > busy || parentBusy) {
        if (settled) backfillLeft++;
        continue;
      }
      const metered = hasMetering(rows) && !gone;
      if (!metered && !settled) continue;
      // 旧单的日志和工单里都查不到用量了，留着原来的数，只标成补过
      const u = metered ? normalizeJobUsage(j.kind, rows) : old;
      const t = ended ?? H.millis(j.started) ?? now;
      const target = directJobTarget(j);
      recordUpdate({
        v,
        id: 'job:' + j.id,
        src: 'job',
        t,
        project: j.project ?? null,
        // 对话号和第一次记的不一样，recordUpdate 不收，这一单就永远补不完
        session: settled ? old.session ?? null : C.cleanSession(j.session),
        turn: null,
        engine: j.kind,
        model: j.actualModel || j.model || null,
        in: u.in,
        cached: u.cached,
        out: u.out,
        think: u.think,
        refs: target ? [target] : [],
      });
    }

    // 先追加原始账，再更新 cursor 和任务聚合：中途退出时下次重读可去重补回，不会丢账。
    const byMonth = new Map();
    for (const row of toAppend) {
      const ym = monthKey(row.t);
      if (!byMonth.has(ym)) byMonth.set(ym, []);
      byMonth.get(ym).push(JSON.stringify(row));
    }
    for (const [ym, lines] of byMonth) {
      appendJsonlLines(ledgerMonthFile(ym), lines);
    }

    const attrs = attributeEntries(entries, jobs);
    const { byProject, activity } = aggregateLedger(entries, jobs, attrs);
    const writeProjects = new Set([...projectNames, ...byProject.keys()]);
    for (const project of writeProjects) {
      C.writeJSON(taskLedgerFile(project), { updated: now, tasks: byProject.get(project) || {}, activity: activity.get(project) || {} });
    }

    const errors = [...nextErrors.values()];
    C.writeJSON(LEDGER_CURSOR, { v: 1, updated: now, files: nextFiles, errors });
    return { skipped: false, updated: now, appended: toAppend.length, backfillLeft, errors, projects: writeProjects.size };
  });
}

export function loadReportIndex(jobs = C.readJobs()) {
  const updated = ledgerUpdated();
  if (updated == null) return null;
  const { entries } = readAllRawEntries();
  const attrs = attributeEntries(entries, jobs);
  return { updated, byId: attrs.byId, jobAttrs: attrs.jobAttrs };
}
