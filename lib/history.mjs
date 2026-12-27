import { insidePath, pathKey, samePath, userHome } from './platform.mjs';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import * as C from './core.mjs';
import * as Dsh from './deepseek.mjs';
import { describeToolUse, firstLine, isApprovalEvent, jobTitle, latestMainAction, parseReview, resultSummary } from './feed.mjs';

export function millis(value) {
  const n = typeof value === 'number' ? value : Date.parse(value);
  return Number.isFinite(n) ? n : null;
}
const clip = (value, n) => String(value ?? '').slice(0, n);
function* records(text, needle = '') {
  for (const line of text.split(/\r?\n/)) {
    if (!line.startsWith('{') || (needle && !line.includes(needle))) continue;
    let obj;
    try { obj = JSON.parse(line); } catch { continue; }
    if (obj) yield obj;
  }
}

const caches = new Map();
// 文件在、但这会儿读不到（Windows 上可能正被占用）一共碰上过几次。补旧账每单只写一次，算的时候碰上了就先不写
const BUSY = ['EACCES', 'EPERM', 'EBUSY', 'ERR_ACCESS_DENIED'];
let busyReads = 0;
export const busyReadCount = () => busyReads;

function cached(file, parse, tag = '') {
  if (!file) return null;
  let stat;
  try { stat = fs.statSync(file); } catch { return null; }
  if (!stat?.isFile()) return null;
  const key = tag + '\0' + file;
  const old = caches.get(key);
  if (old?.size === stat.size && old.mtime === stat.mtimeMs) return old.value;
  let value;
  try { value = parse(file, stat.size); } catch (e) {
    if (BUSY.includes(e.code)) busyReads++;
    else if (e.code !== 'ENOENT' && !file.endsWith('.zst')) throw e;
    return null;
  }
  caches.set(key, { size: stat.size, mtime: stat.mtimeMs, value });
  return value;
}

// 文件暂时读不到时让 cached 跳过本次写缓存，只有内容损坏才缓存空结果。
export function cachedJSON(file) {
  return cached(file, (f) => {
    const text = fs.readFileSync(f, 'utf8').replace(/^\uFEFF/, '');
    try { return JSON.parse(text); } catch { return null; }
  }, 'json');
}

function sumUsage(rows) {
  let sum = null;
  for (const row of rows) {
    if (!row) continue;
    sum ||= { input: null, cached: null, output: null, thinking: null };
    for (const key of Object.keys(sum)) if (Number.isFinite(row[key])) sum[key] += row[key];
  }
  return sum;
}

function errorText(error) {
  if (Array.isArray(error)) return error.map((e) => e?.text || '').filter(Boolean).join('\n');
  return typeof error === 'string' ? error : error?.message || (error ? JSON.stringify(error) : '');
}

const PS_SHELL = /^(?:"(?:[^"]*[\\/])?(?:pwsh|powershell)(?:\.exe)?"|'(?:[^']*[\\/])?(?:pwsh|powershell)(?:\.exe)?'|(?:\S*[\\/])?(?:pwsh|powershell)(?:\.exe)?)\s+(?:-[a-z]+(?:[:=](?:[^\s'"]+|"[^"]*"|'[^']*'))?(?:\s+(?!-)(?:[^\s'"]+|"[^"]*"|'[^']*'))?\s+)*-(?:c|command)\s+(?:(['"])([\s\S]*)\1|(?!['"])([\s\S]+))$/i;
const CMD_SHELL = /^(?:"(?:[^"]*[\\/])?cmd(?:\.exe)?"|'(?:[^']*[\\/])?cmd(?:\.exe)?'|(?:\S*[\\/])?cmd(?:\.exe)?)\s+\/c\s+(?:(['"])([\s\S]*)\1|(?!['"])([\s\S]+))$/i;

export function shellBody(cmd = '') {
  return String(cmd || '')
    .trim()
    .replace(/^(?:\S*[\\/])?(?:bash|zsh|sh)(?:\.exe)? -[a-z]*c (['"])([\s\S]*)\1$/i, '$2')
    .replace(PS_SHELL, (_, quote, quoted, bare) => (quote === '"' ? quoted.replaceAll('\\"', '"') : quoted ?? bare))
    .replace(CMD_SHELL, (_, _q, quoted, bare) => quoted ?? bare)
    .replaceAll("'\"'\"'", "'").replaceAll('"\'"', "'");
}

// 只把读取命令里的文件参数算作技能证据，避免把 echo、搜索文件名或派活提示词算成读取。
const SKILL_READ_CMDS = new Set(['cat', 'head', 'tail', 'less', 'more', 'sed', 'awk', 'rg', 'grep', 'get-content', 'gc', 'type', 'select-string', 'sls']);
const PATTERN_FIRST_CMDS = new Set(['sed', 'awk', 'rg', 'grep', 'select-string', 'sls']);
const baseName = (p) => String(p || '').split(/[\\/]/).filter(Boolean).at(-1) || '';

function skillReads(command) {
  const files = [];
  let dir = '.', args = [];
  // 只解释字面路径。引号内的分号和 here-document 的正文不是第二条命令。
  const tokens = command.split('<<', 1)[0].match(/(?:[^\s;&|'"\\]|\\.|'[^']*'|"(?:\\.|[^"\\])*")+|[;&|\n]+/g) || [];
  for (const token of [...tokens, ';']) {
    if (!/^[;&|\n]+$/.test(token)) {
      args.push(token.replace(/(['"])(.*?)\1/g, '$2').replace(/\\ /g, ' ').replace(/^(?:~|\$HOME|\$\{HOME\})(?=[\\/])/, userHome()));
      continue;
    }
    const [cmd, ...params] = args;
    args = [];
    const cmdName = baseName(cmd).toLowerCase();
    if ((cmdName === 'cd' || cmdName === 'set-location' || cmdName === 'sl') && params.length === 1) {
      dir = path.isAbsolute(params[0]) ? params[0] : path.join(dir, params[0]);
    }
    if (!SKILL_READ_CMDS.has(cmdName) || params.includes('--files')) continue;
    const redirect = params.findIndex((p) => /^\d*>/.test(p));
    const operands = (redirect < 0 ? params : params.slice(0, redirect)).filter((p) => !p.startsWith('-'));
    if (PATTERN_FIRST_CMDS.has(cmdName)) operands.shift();
    for (const file of operands) {
      if (samePath(baseName(file), 'SKILL.md') && !/[$*?<>\x60]/.test(file)) {
        const isAbs = path.isAbsolute(file) || /^[a-zA-Z]:[\\/]/.test(file);
        files.push(isAbs ? file : path.join(dir, file));
      }
    }
  }
  return files;
}

const aliases = {
  PowerShell: 'Bash', bash: 'Bash',
  command_execution: 'Bash', run_command: 'Bash', read_file: 'Read', view_file: 'Read',
  write_to_file: 'Write', write_file: 'Write', edit_file: 'Edit', replace_file_content: 'Edit', multi_replace_file_content: 'Edit',
  sed_file: 'Edit', notebook_edit: 'NotebookEdit', search_web: 'WebSearch', web_search: 'WebSearch',
  read_url_content: 'WebFetch', open_browser_url: 'WebFetch', grep_search: 'Grep', find_by_name: 'Glob', list_dir: 'Glob',
  update_steps: 'TodoWrite', invoke_subagent: 'Agent',
};

export const toolName = (tool) => Object.hasOwn(aliases, tool) ? aliases[tool] : tool;
export const isToolStep = (step) => !['error','Codex','agent_response','error_message','runner'].includes(step.tool);
const stringArg = (value) => typeof value === 'string' ? value : '';

export function toolStep(tool, input, t, err = '', complete = true) {
  const name = toolName(tool);
  const file = stringArg(input.file_path || input.notebook_path || input.path || input.Path || input.AbsolutePath || input.TargetFile || input.File);
  const command = shellBody(stringArg(input.command || input.CommandLine));
  const skill = stringArg(input.skill);
  const read = name === 'Read' && samePath(path.basename(file || ''), 'SKILL.md') ? [file] : name === 'Bash' ? skillReads(command) : [];
  // 不保留 prompt、助手正文、文件内容或成功命令的输出。
  const text = name === 'Bash' ? '运行 ' + (firstLine(command, 100) || '命令')
    : describeToolUse({ name, input: { file_path: file, pattern: stringArg(input.pattern), skill } });
  return { t, tool, text, ok: !err, error: clip(err, 4000) || null, read: complete ? read : [],
    changed: ['Edit','Write','MultiEdit','NotebookEdit'].includes(name) && file ? [file] : [],
    namedSkill: complete && name === 'Skill' && skill ? skill : null };
}

function publicStep({ t, tool, text, ok, error }) { return { t, tool, text, ok, error }; }

function logHeader(text, fallback) {
  const [a, b] = text.split(/\r?\n/, 2);
  const head = a?.match(/^# (\S+) 运行：(.*)$/);
  return { command: head?.[2] || null, cwd: b?.match(/^# 目录：(.*)$/)?.[1] || null, t: millis(head?.[1]) ?? fallback };
}

function logSteps(steps, text, t) {
  const out = [...steps.values()];
  // 旧记录里写的是「工单运行器启动失败：」
  const failure = text.match(/^(?:工单运行器|外派任务)?启动失败：[^\r\n]+/m)?.[0];
  if (failure) out.push({ ...toolStep('runner', {}, t, failure), text: '启动外派任务', order: Infinity });
  return out;
}

function codexTokens(u) {
  return { input: u.input_tokens, cached: u.cached_input_tokens, output: u.output_tokens, thinking: u.reasoning_output_tokens };
}

export function parseCodex(text, fallback = null) {
  const header = logHeader(text, fallback);
  const steps = new Map(), usages = [];
  let actualModel = null, session = null, order = 0;
  for (const e of records(text)) {
    order++;
    const t = millis(e.timestamp) ?? header.t;
    if (e.type === 'thread.started') session = e.thread_id;
    if (['thread.started','turn.started','turn.completed'].includes(e.type) && typeof e.model === 'string') actualModel = e.model;
    if (e.type === 'turn.completed' && e.usage) {
      usages.push({ t: millis(e.timestamp) ?? fallback, ...codexTokens(e.usage) });
    }
    if (e.type === 'error' || e.type === 'turn.failed') {
      const err = errorText(e.error || e.message);
      if (err && !steps.has('error:' + err)) steps.set('error:' + err, { ...toolStep('Codex', {}, t, err), order });
    }
    const i = e.item;
    if (!i || !['item.started', 'item.completed', 'item.updated'].includes(e.type)) continue;
    if (!['command_execution', 'file_change', 'mcp_tool_call', 'web_search', 'collab_tool_call', 'dynamic_tool_call', 'error'].includes(i.type)) continue;
    const complete = e.type === 'item.completed';
    const failed = i.type === 'error' || i.status === 'failed' || (i.exit_code != null && i.exit_code !== 0) || i.error;
    const err = failed ? errorText(i.error || i.message || i.aggregated_output) || '步骤失败' : '';
    const key = i.id ?? steps.size;
    if (i.type === 'file_change') {
      const files = (i.changes || []).map((c) => c.path);
      const step = toolStep('Edit', { file_path: files[0] }, t, err, complete);
      step.order = order;
      step.changed = files;
      if (files.length > 1) step.text = '改 ' + files.map((f) => path.basename(f)).join('、');
      steps.set(key, step);
    } else {
      const tool = i.tool || i.type;
      steps.set(key, { ...toolStep(tool, i.type === 'command_execution' ? i : i.arguments || {}, t, err, complete), order });
    }
  }
  return { header, actualModel, session, usage: sumUsage(usages), usageRows: usages, steps: logSteps(steps, text, header.t) };
}

// dsh 每次 step_end 都是这一步的独立用量。inputTokens 没有包含缓存，续接也不用扣上一单。
export function parseDeepSeek(text, fallback = null) {
  const header = logHeader(text, fallback);
  const steps = new Map(), calls = new Map(), usageRows = [];
  let session = null, order = 0;
  for (const e of records(text)) {
    order++;
    const t = millis(e.timestamp) ?? header.t;
    if (e.type === 'session' || e.type === 'final') session = e.sessionId || session;
    if (e.type === 'status' && e.phase === 'step_end' && e.usage) {
      const u = e.usage;
      usageRows.push({ t, input: u.inputTokens, cached: (u.cacheReadTokens ?? 0) + (u.cacheWriteTokens ?? 0), output: u.outputTokens });
    }
    if (e.type === 'tool_call') {
      const call = { tool: e.tool, input: e.input || {}, t, order };
      calls.set(e.callId, call);
      steps.set(e.callId, { ...toolStep(call.tool, call.input, t, '', false), order });
    }
    if (e.type === 'tool_result' && calls.has(e.callId)) {
      const call = calls.get(e.callId);
      const err = e.status === 'error' ? errorText(e.result) || '步骤失败' : '';
      steps.set(e.callId, { ...toolStep(call.tool, call.input, call.t, err), order: call.order });
    }
    const error = Dsh.errorMessage(e);
    if (error) steps.set('error:' + order, { ...toolStep('error', {}, t, error), text: C.ENGINE_NAME.deepseek, order });
  }
  return { header, actualModel: null, session, usage: sumUsage(usageRows), usageRows, steps: logSteps(steps, text, header.t) };
}

function geminiTokens(u) {
  return { input: u.input_tokens, cached: u.cache_read_tokens, output: u.output_tokens, thinking: u.thinking_tokens };
}

export function parseGemini(text, fallback = null) {
  const header = logHeader(text, fallback);
  const steps = new Map(), usages = new Map();
  let actualModel = null, session = null, order = 0, resultUsage = null;
  for (const e of records(text)) {
    order++;
    if (e.result?.usage) resultUsage = geminiTokens(e.result.usage);
    if (e.init) { actualModel = e.init.model || null; session = e.conversation_id || null; }
    const s = e.step_update;
    if (!s) continue;
    const key = s.step_index ?? steps.size;
    if (s.step_type === 'agent_response' && s.state === 'DONE' && s.usage) {
      usages.set(s.step_index ?? usages.size, { t: millis(s.timestamp) ?? millis(e.timestamp) ?? fallback, ...geminiTokens(s.usage) });
    }
    const info = s.tool_info || {};
    if (!s.tool_name && !info.name && s.state !== 'ERROR' && !info.error) continue;
    const err = errorText(info.error) || (s.state === 'ERROR' ? errorText(s.error || info.output) || '步骤状态 ERROR' : '');
    const step = toolStep(s.tool_name || info.name || s.step_type, info.parameters || {}, millis(e.timestamp || s.timestamp) ?? header.t, err, s.state === 'DONE' || !!err);
    step.order = order;
    steps.set(key, step);
  }
  return { header, actualModel, session, usage: sumUsage(usages.values()), usageRows: [...usages.values()], resultUsage, steps: logSteps(steps, text, header.t) };
}

export function skillUses(steps, { library = [], root = C.SKILLS, assigned = null, asked = [], cwd = '.', t = null, finished = true } = {}) {
  const uses = [];
  for (const step of steps) {
    const add = (id, name, evidence) => {
      const source = id == null ? 'builtin' : 'library';
      const status = !step.ok ? 'read-failed' : !id ? 'builtin' : asked.includes(id) ? 'used-asked'
        : !assigned ? 'old-record' : assigned.includes(id) ? 'used-assigned' : 'unauthorized';
      uses.push({ id, name, source, status, evidence, t: step.t });
    };
    for (const file of step.read) {
      const full = path.resolve(cwd, file.replace(/^~[\\/]/, userHome() + path.sep));
      const meta = library.find((s) => samePath(s.file, full));
      const rel = path.relative(root, full);
      const id = meta?.id ?? (insidePath(full, root) ? path.dirname(rel) : null);
      add(id, meta?.name || path.basename(path.dirname(full)), '读取 ' + full);
    }
    if (step.namedSkill) {
      const meta = library.find((s) => s.id === step.namedSkill || s.name === step.namedSkill);
      add(meta?.id ?? null, meta?.name || step.namedSkill, '调用技能 ' + step.namedSkill);
    }
  }
  for (const id of asked) if (finished && !uses.some((u) => u.id === id)) {
    uses.push({ id, name: library.find((s) => s.id === id)?.name || id, source: 'library', status: 'asked-unused', evidence: '派活时指定，未见读取记录', t });
  }
  return uses;
}

const contextUsed = (u) => (u.input_tokens || 0) + (u.cache_creation_input_tokens || 0) + (u.cache_read_input_tokens || 0);

function claudeToolError(step, block, order) {
  step.order = order;
  step.ok = false;
  step.error = clip(errorText(block.content) || '工具返回错误', 4000);
}

export function claudeJobUsage(u) {
  return { input: (u.input_tokens || 0) + (u.cache_creation_input_tokens || 0), cached: u.cache_read_input_tokens ?? null,
    output: u.output_tokens ?? null, thinking: u.output_tokens_details?.thinking_tokens ?? u.thinking_tokens ?? null };
}

// result 里的 modelUsage 是整个会话到现在的累计，一个型号一份，主将、分身、上网用的小模型、压缩对话都在里面。
// 空的、比同一条里的 usage（只有这一轮）还少的，是没给全，当没有，不当成 0：不然续接的下一单会把以前的全算到自己头上。
export function claudeModelTotal(modelUsage, usage) {
  const total = { input: 0, cached: 0, output: 0 }, n = (x) => (Number.isFinite(x) ? x : 0);
  for (const u of Object.values(modelUsage || {})) {
    total.input += n(u?.inputTokens) + n(u?.cacheCreationInputTokens);
    total.cached += n(u?.cacheReadInputTokens);
    total.output += n(u?.outputTokens);
  }
  const keys = Object.keys(total);
  return keys.some((k) => total[k] > 0) && keys.every((k) => total[k] >= (usage?.[k] ?? 0)) ? total : null;
}

// own 是会话累计减掉以前的，也就是这一次的。减不出来，或者比 usage（只有主将自己、只有这一轮）还少，说明累计对不上，按 usage 算。
// 思考用量累计里没有，从 usage 拿。外派单和开会的席位共用。
export function claudeOwn(own, usage) {
  const fits = ['input', 'cached', 'output'].every((k) => Number.isFinite(own?.[k]) && own[k] >= (usage?.[k] ?? 0));
  return fits ? { ...own, thinking: usage?.thinking ?? null } : usage;
}

// 主将开的分身，从运行记录的 system 事件里认：开了 task_started，正在做什么 task_progress，做完、没做完 task_updated 和 task_notification。
// 被拒绝没开成的没有 task_started，不算一个
function noteClone(clones, row) {
  const id = row.task_id;
  if (row.subtype === 'task_started' && !clones.has(id)) clones.set(id, { id, name: stringArg(row.description), state: 'running', doing: '' });
  const clone = clones.get(id);
  if (!clone) return;
  if (row.subtype === 'task_progress') clone.doing = stringArg(row.description);
  const status = { task_updated: row.patch?.status, task_notification: row.status }[row.subtype];
  if (status && !['pending', 'running'].includes(status)) clone.state = status === 'completed' ? 'done' : 'failed';
}

// result.usage 只有主将自己、只有这一轮。sessionUsage 是整个会话的累计，这一单用了多少由 claudeUsage 减出来。
// 没有结果行（正在跑、被停、断掉）时按消息计量，同一消息的多个内容块只计一次。日志里的输出只有开头那一下，全的由 withTranscript 补。
function parseClaudeJob(text, fallback) {
  const header = logHeader(text, fallback);
  const steps = new Map(), messages = new Map(), agentMessages = [], clones = new Map();
  let actualModel = null, usage = null, sessionUsage = null, hasResult = false, used = null, order = 0;
  for (const row of records(text)) {
    order++;
    if (row.type === 'system' && row.subtype === 'init') actualModel = row.model || null;
    if (row.type === 'system' && typeof row.task_id === 'string') noteClone(clones, row);
    if (row.type === 'result') {
      hasResult = true;
      if (row.usage) usage = claudeJobUsage(row.usage);
      sessionUsage = claudeModelTotal(row.modelUsage, claudeJobUsage(row.usage || {})) ?? sessionUsage;
    }
    if (row.type !== 'assistant' && row.type !== 'user') continue;
    const m = row.message;
    if (row.type === 'assistant' && m?.usage) {
      const full = contextUsed(m.usage);
      if (!row.parent_tool_use_id) used = full; // 上下文占用只看主将自己的，分身各有各的
      const id = m.id || row.uuid;
      const message = { ...(id ? { id } : {}), t: millis(row.timestamp) ?? fallback, used: full, ...claudeJobUsage(m.usage) };
      messages.set(id || order, message);
      if (row.parent_tool_use_id) agentMessages.push(message);
    }
    if (!Array.isArray(m?.content)) continue;
    for (const b of m.content) {
      if (b.type === 'tool_use' && !steps.has(b.id)) {
        steps.set(b.id, toolStep(b.name, b.input || {}, millis(row.timestamp) ?? header.t));
      } else if (b.type === 'tool_result' && b.is_error && steps.has(b.tool_use_id)) {
        claudeToolError(steps.get(b.tool_use_id), b, order);
      }
    }
  }
  // 按累计算的单，思考用量只有主将自己的。分身消息上的不去掉，各条加起来会比总量多，就没法按时间分开记了
  if (sessionUsage) for (const message of agentMessages) message.thinking = null;
  const assistantUsage = sumUsage(messages.values());
  if (usage) usage.thinking ??= assistantUsage?.thinking ?? null;
  return { header, actualModel, usage: usage || assistantUsage, sessionUsage, hasResult, usageRows: [...messages.values()], used, clones: [...clones.values()],
    steps: logSteps(steps, text, header.t) };
}

export function contextWindow(model, statusSize, configSize) {
  return [statusSize, configSize].find((n) => Number.isFinite(n) && n > 0) || (/opus/i.test(model) ? 1000000 : 200000);
}
export function realUser(r, blocks) {
  return r.type === 'user' && !r.isSidechain && !r.isMeta && !r.isCompactSummary &&
    (typeof r.message?.content === 'string' ? !!r.message.content.trim() : blocks.some((b) => b.type !== 'tool_result'));
}

// 用户这一轮说的话的第一行（最多 200 字）。历史页保留原话（用户拍板的例外）。
// 系统加的整段去掉（系统提醒、后台任务完成的通知，那一轮没有用户的话）；用户贴进来的内容只去掉标签、留下正文
const SYSTEM_BLOCK = /<(system-reminder|task-notification)>[\s\S]*?(?:<\/\1>|$)/g;
const PASTED_TAG = /<\/?pasted_content\b[^>]*>/g;
export function promptLine(content) {
  const text = typeof content === 'string' ? content
    : Array.isArray(content) ? content.filter((b) => b?.type === 'text' && typeof b.text === 'string').map((b) => b.text).join('\n') : '';
  return firstLine(text.replace(SYSTEM_BLOCK, '').replace(PASTED_TAG, ''), 200) || null;
}

function assistantRow(r) {
  const m = r.message, t = millis(r.timestamp);
  if (r.type !== 'assistant' || !m?.usage || m.model === '<synthetic>' || t == null) return null;
  const u = claudeJobUsage(m.usage);
  const id = m.id || r.uuid;
  return { ...(id ? { id } : {}), t, used: contextUsed(m.usage), input: u.input, cached: u.cached ?? 0, output: u.output ?? 0, thinking: u.thinking ?? 0 };
}

// 压缩对话的那次调用：发出去一行、收回来一行，用量在收回来的那行。used 是上下文占用，这里不是主将说话，不给。
function modelCallRow(r) {
  const came = r.attachment?.type === 'model_call' ? r.attachment.came : null;
  const row = came?.usage ? assistantRow({ type: 'assistant', uuid: r.uuid, timestamp: r.timestamp, message: { id: came.requestId, usage: came.usage } }) : null;
  return row && { ...row, used: null };
}

// 一份记录里每次用了多少，同一个编号的只留最后一行。word 是这种行里一定有的字，没有的不用解析。
// 文件正被占用时不当成空的记住，下次再读。
function recordRows(file, tag, word, toRow) {
  try {
    return cached(file, (f) => {
      const rows = new Map();
      for (const r of records(fs.readFileSync(f, 'utf8'), word)) {
        const row = toRow(r);
        if (row) rows.set(row.id || rows.size, row);
      }
      return [...rows.values()];
    }, tag) || [];
  } catch { return []; }
}

// 一份对话记录里每条消息的用量，分身的、外派单会话的都用它。
export const subagentRows = (file) => recordRows(file, 'agent-usage', '"assistant"', assistantRow);

export function parseClaude(text, ungrouped = new Map()) {
  const turns = [];
  let turn, tools, messages, agents, forks, order = 0;
  function finish() {
    if (!turn) return;
    // 没有计量记录时是 null（没记录），不当成 0
    turn.usageRows = [...messages.values()];
    turn.usage = sumUsage(turn.usageRows);
    turn.subtasks = Math.max(agents.size, forks.size);
  }
  for (const r of records(text)) {
    order++;
    const t = millis(r.timestamp);
    const m = r.message || {};
    const blocks = Array.isArray(m.content) ? m.content : [];
    if (realUser(r, blocks) && t != null) {
      finish();
      turn = { turn: turns.length + 1, started: t, last: t, ended: null, model: null, used: null,
        prompt: promptLine(m.content), compacted: false, compactions: [], dispatched: [], steps: [], cwd: r.cwd };
      turns.push(turn);
      tools = new Map(); messages = new Map(); agents = new Set(); forks = new Set();
    }
    if (!turn) {
      const row = !r.isSidechain && assistantRow(r);
      if (row) ungrouped.set(row.id || order, row);
      continue;
    }
    if (r.isSidechain) {
      if (r.agentId) forks.add(r.agentId);
      else if (['assistant', 'user'].includes(r.type)) forks.add(r.sessionId || 'sidechain');
      continue;
    }
    if (r.type === 'system' && r.subtype === 'compact_boundary') {
      turn.compacted = true;
      turn.compactions.push(t ?? turn.last);
    }
    if (!['system','assistant','user'].includes(r.type) || t == null) continue;
    turn.last = t;
    if (r.type === 'system' && r.subtype === 'turn_duration') turn.ended = t;
    if (r.type === 'assistant') {
      turn.firstAssistant ??= t;
      if (m.model && m.model !== '<synthetic>') turn.model = m.model;
      const row = assistantRow(r);
      if (row) {
        turn.used = row.used;
        messages.set(row.id || order, row);
      }
      turn.ended = m.stop_reason === 'end_turn' ? t : null;
      for (const b of blocks) if (b.type === 'tool_use' && !tools.has(b.id)) {
        const step = toolStep(b.name, b.input || {}, t);
        tools.set(b.id, step);
        turn.steps.push(step);
        if (b.name === 'Agent' || b.name === 'Task') agents.add(b.id);
      }
    }
    for (const b of blocks) if (b.type === 'tool_result') {
      const step = tools.get(b.tool_use_id);
      if (!step) continue;
      if (b.is_error) {
        claudeToolError(step, b, order);
      } else if (step.tool === 'Bash' || step.tool === 'PowerShell') {
        for (const hit of errorText(b.content).matchAll(/(?:^|\r?\n)已派出[：:][^\r\n]*\r?\n工单号[：:]\s*((?:cc|cx|ds|gm)-[\w-]+)/g)) {
          if (!turn.dispatched.includes(hit[1])) turn.dispatched.push(hit[1]);
        }
      }
    }
  }
  finish();
  return turns;
}

export function problemCodes(c) {
  const out = [];
  if (['failed','lost','stopped'].includes(c.status)) out.push(c.status);
  if (c.exitCode != null && c.exitCode !== 0) out.push('exit');
  if (c.kind === 'job' && c.status !== 'running' && c.status !== 'queued' && (!c.summary || c.summary.startsWith('（没有拿到回复内容'))) out.push('empty');
  if (c.warnings?.length) out.push('warning');
  if (c.warnings?.some((w) => w.includes(`${C.ENGINE_NAME.gemini} 动了文件`) || w.includes('Gemini 动了文件'))) out.push('gemini-wrote');
  if (c.needsHuman) out.push('needs-human');
  if (c.mustFix > 0) out.push('mustfix');
  if (c.errorCount > 0) out.push('tool-error');
  for (const [status, code] of [['asked-unused','skill-unused'],['read-failed','skill-failed'],['unauthorized','skill-unauthorized']]) {
    if (c.skills?.some((s) => s.status === status)) out.push(code);
  }
  if (c.compacted) out.push('compacted');
  if (c.context?.window > 0 && c.context.used >= c.context.window * .8) out.push('ctx-high');
  if (!c.project && c.source !== 'finance') out.push('no-project');
  if ((c.status === 'running' || (c.kind === 'turn' && c.ended == null)) && c.durationMs >= 1800000) out.push('long-running');
  return out;
}

export function copyText(call, steps, snapshot, log) {
  const job = call.kind === 'job';
  const list = (items) => items?.length ? items.join('、') : '无';
  const name = job ? call.role?.name || '未指定' : C.mainRoleName();
  const lines = [job ? '外派任务 ' + call.id : name + '对话 ' + call.session + ' 第 ' + call.turn + ' 轮',
    ...(job ? [] : ['用户的话：' + (call.prompt || '没记录')]),
    '项目：' + (call.project || '未归属项目'), '职位：' + name,
    '请求模型：' + (job ? call.model || '未知' : '未记录') + '　实际模型：' + ((job ? call.actualModel : call.model) || '未知'),
    '状态：' + ({ queued: call.statusNote || '排队中：额度暂停', running: '进行中', done: '已完成', failed: '已失败', stopped: '已停止', lost: '已中断' }[call.status] || (call.ended ? '已结束' : '进行中')) +
    '　退出码：' + (call.exitCode ?? '无') + '　用时：' + Math.round(call.durationMs / 1000) + ' 秒',
    '警告：' + list(call.warnings), '分配的技能：' + (snapshot?.assignedSkills == null ? '未记录' : list(snapshot.assignedSkills)),
    '指定的技能：' + list(snapshot?.askedSkills), '实际读到的技能：' + list([...new Set(call.skills.filter((s) => !['asked-unused','read-failed'].includes(s.status)).map((s) => s.name))])];
  for (const s of steps.filter((s) => !s.ok).slice(0, 5)) lines.push('出错步骤：' + s.text + '\n' + clip(s.error, 800));
  return [...lines, '运行记录：' + log].join('\n');
}

// 钩子和运行中的工单只需最后一次计量，从文件尾分块查；单条 JSON 跨块时保留整行。
function lastRecord(file, size, needle, select) {
  const fragments = [];
  const fd = fs.openSync(file, 'r');
  try {
    while (size > 0) {
      const length = Math.min(size, 64 * 1024);
      size -= length;
      const block = Buffer.allocUnsafe(length);
      fs.readSync(fd, block, 0, length, size);
      let end = length;
      while (end > 0) {
        const start = block.lastIndexOf(10, end - 1) + 1;
        const part = block.subarray(start, end);
        if (!start && size) {
          fragments.push(part);
          break;
        }
        const line = fragments.length ? Buffer.concat([part, ...fragments.reverse()]) : part;
        fragments.length = 0;
        if (line.includes(needle)) {
          let row;
          try { row = JSON.parse(line); } catch {}
          const value = row && select(row);
          if (value != null) return value;
        }
        end = start - 1;
      }
    }
  } finally { fs.closeSync(fd); }
  return null;
}

export function latestClaudeContext(file, statusSize, configSize) {
  const latest = cached(file, (f, size) => lastRecord(f, size, '"assistant"', (r) => {
    const m = r.message;
    if (r.type === 'assistant' && !r.isSidechain && m?.usage && m.model !== '<synthetic>') {
      return { used: contextUsed(m.usage), model: m.model };
    }
  }), 'latest-assistant');
  return latest && { used: latest.used, window: contextWindow(latest.model, statusSize, configSize) };
}

// 主控对话在桌面软件里的标题：记录里最后一条 custom-title。没有就 null。
// 记录文件只会往后追加：记下读到哪了，文件变长只读新加的那段；变短了（换了文件）从头读。
// 读到哪了记两份：进程内（后台常驻用）和 state/titles.json（钩子、状态栏这种每次都是新进程的用），磁盘上只留最近写过的 50 个文件
const titles = new Map();
const TITLES = path.join(C.STATE, 'titles.json');
const TITLES_KEEP = 50;
function lastTitle(text) {
  let title;
  for (const r of records(text, '"custom-title"')) {
    if (r.type === 'custom-title' && typeof r.customTitle === 'string' && r.customTitle.trim()) title = r.customTitle.trim();
  }
  return title;
}
function diskTitle(file) {
  const hit = C.readJSON(TITLES, null)?.[file];
  return hit && Number.isFinite(hit.size) ? { size: hit.size, title: typeof hit.title === 'string' ? hit.title : null } : null;
}
function saveDiskTitle(file, rec) {
  try {
    C.withLock(TITLES, () => {
      const all = C.readJSON(TITLES, null);
      const out = all && typeof all === 'object' && !Array.isArray(all) ? all : {};
      delete out[file]; // 重新放到最后：最近写的在后面，多了从前面丢
      out[file] = { size: rec.size, title: rec.title };
      const keys = Object.keys(out);
      for (const k of keys.slice(0, Math.max(0, keys.length - TITLES_KEEP))) delete out[k];
      C.writeJSON(TITLES, out);
    }, { waitMs: 1000, busy: '标题缓存正忙' });
  } catch {} // 只是缓存：写不进去下次多读一点
}
export function sessionTitle(file) {
  if (!file) return null;
  let size;
  try { size = fs.statSync(file).size; } catch { return null; }
  let old = titles.get(file);
  if (old?.size !== size) {
    // 进程内没有（或落后了）时看磁盘上的，取读得更远、又没超过现在大小的那份
    const disk = diskTitle(file);
    if (disk && disk.size <= size && (!old || old.size > size || disk.size > old.size)) old = disk;
  }
  if (old?.size === size) {
    titles.set(file, old);
    return old.title;
  }
  const from = old && old.size < size ? old.size : 0;
  let title = from ? old.title : null;
  try {
    const fd = fs.openSync(file, 'r');
    try {
      // 从上次读到的那一行开头接着读（上次可能停在半行）
      const start = from ? Math.max(0, from - 64 * 1024) : 0;
      const buf = Buffer.alloc(size - start);
      fs.readSync(fd, buf, 0, buf.length, start);
      title = lastTitle(buf.toString('utf8')) ?? title;
    } finally { fs.closeSync(fd); }
  } catch { return old?.title ?? null; }
  titles.set(file, { size, title });
  saveDiskTitle(file, { size, title });
  return title;
}

// 主控对话正在干的那一步（页面上「正在…」）：只读记录文件尾 64KB，按记录文件缓存（同一项目几个对话各算各的），
// 文件大小和修改时间不变就用上次的。最多记 100 个文件，多了丢掉最早的
const actions = new Map();
export function transcriptAction(file) {
  if (!file) return null;
  try {
    const { size, mtimeMs } = fs.statSync(file);
    const hit = actions.get(file);
    if (hit?.size === size && hit.mtimeMs === mtimeMs) return hit.action;
    const action = latestMainAction(C.readTail(file, 64 * 1024, size));
    actions.delete(file);
    actions.set(file, { size, mtimeMs, action });
    if (actions.size > 100) actions.delete(actions.keys().next().value);
    return action;
  } catch {
    return null;
  }
}

const rollouts = new Map();
export function rolloutPath(session) {
  const root = path.join(process.env.CODEX_HOME || path.join(userHome(), '.codex'), 'sessions');
  const cacheKey = root + '\0' + session;
  const prev = rollouts.get(cacheKey);
  if (prev && fs.existsSync(prev)) return prev;
  function index(dir, depth) {
    let entries;
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      const file = path.join(dir, e.name);
      if (depth < 3) {
        if (e.isDirectory() && /^\d+$/.test(e.name)) index(file, depth + 1);
      } else {
        const id = e.name.match(/^rollout-.*?-([\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12})\.jsonl(?:\.zst)?$/i)?.[1];
        if (id) rollouts.set(root + '\0' + id, file);
        else if (e.name.startsWith('rollout-') && (e.name.endsWith(session + '.jsonl') || e.name.endsWith(session + '.jsonl.zst'))) rollouts.set(cacheKey, file);
      }
    }
  }
  rollouts.delete(cacheKey);
  index(root, 0);
  return rollouts.get(cacheKey) || null;
}

function codexContext(job, session) {
  if (!session) return null;
  const start = millis(job.started), end = millis(job.ended) ?? Infinity;
  const select = (r) => {
    const t = millis(r.timestamp);
    const info = r.payload?.type === 'token_count' && r.payload.info;
    if (info?.last_token_usage?.input_tokens != null && info.model_context_window > 0 && t >= start && t <= end) {
      return { used: info.last_token_usage.input_tokens, window: info.model_context_window };
    }
  };
  return cached(rolloutPath(session), (f, size) => {
    if (!f.endsWith('.zst')) return lastRecord(f, size, '"token_count"', select);
    if (!zlib.zstdDecompressSync) return null;
    const lines = zlib.zstdDecompressSync(fs.readFileSync(f)).toString().split(/\r?\n/);
    for (const line of lines.reverse()) if (line.includes('"token_count"')) {
      for (const row of records(line)) { const context = select(row); if (context) return context; }
    }
    return null;
  }, job.id + ':' + end);
}

export function jobLogData(job) {
  // WorkBuddy Code CLI 的 stream-json 和 Claude Code 同形（system/init、assistant、user、result），直接用同一套解析
  const parse = { claude: parseClaudeJob, gemini: parseGemini, codex: parseCodex, deepseek: parseDeepSeek, workbuddy: parseClaudeJob }[job.kind] || parseCodex;
  return cached(C.jobLog(job.id), (f) => parse(fs.readFileSync(f, 'utf8'), millis(job.started))) || { ...parse('', millis(job.started)), missing: true };
}

// 同一会话可以续接多项任务。只取本项运行期间的 token_count，忽略只更新额度时重复播出的计量。
function codexUsageRows(session, from, to) {
  const rows = cached(rolloutPath(session), (file) => {
    const raw = fs.readFileSync(file);
    const content = file.endsWith('.zst') ? zlib.zstdDecompressSync(raw) : raw;
    const out = [];
    let previous;
    for (const e of records(content.toString(), '"token_count"')) {
      const info = e.payload?.type === 'token_count' && e.payload.info;
      if (!info?.last_token_usage) continue;
      const count = info.total_token_usage?.total_tokens;
      if (count != null && count === previous) continue;
      previous = count;
      const t = millis(e.timestamp);
      if (t != null) out.push({ t, ...codexTokens(info.last_token_usage), used: info.last_token_usage.input_tokens, window: info.model_context_window });
    }
    return out;
  }, 'finance-codex');
  return (rows || []).filter((r) => r.t >= from && r.t <= to);
}

// Antigravity 的分身不在主将的日志里：主会话的 subagents 文件夹里一个分身一个文件，文件名就是子会话号，用量在子会话自己的记录里。
// 只认文件名，不跟着文件里写的路径走。会话号里没有点和斜杠才拿去拼路径，拼不出别的目录。
const AGY_ID = /^[\w-]{8,128}$/;
const AGY_DEPTH = 10;
const agyPath = (session, ...names) => path.join(userHome(), '.gemini', 'antigravity-cli', 'brain', session, '.system_generated', ...names);

// 文件夹里有哪些文件；没有这个文件夹、这会儿读不到，都是空的
function listDir(dir) {
  try { return fs.readdirSync(dir); } catch (e) {
    if (BUSY.includes(e.code)) busyReads++;
    return [];
  }
}

function agyAgents(session) {
  return listDir(agyPath(session, 'subagents')).filter((name) => name.endsWith('.json')).map((name) => name.slice(0, -5)).filter((id) => AGY_ID.test(id));
}

function agyTranscript(session) {
  try {
    return cached(agyPath(session, 'logs', 'transcript.jsonl'), (file) => {
      const steps = new Map();
      for (const s of records(fs.readFileSync(file, 'utf8'))) {
        const row = { t: millis(s.created_at), ...geminiTokens(s) };
        if (row.t == null || ![row.input, row.cached, row.output].some(Number.isFinite)) continue;
        steps.set(s.step_index == null ? steps.size : s.step_index + ' ' + row.t, row);
      }
      return [...steps.values()];
    }, 'agy-agent') || [];
  } catch { return []; } // 坏了的只算读得到的，不拖垮整单
}

// 这一单的各层分身，只取本单开始到结束之间的：续接的几单共用一个会话，在跑的算到现在。
function agyAgentRows(job, parsed) {
  if (job.kind !== 'gemini') return [];
  const session = String(job.sessionId || parsed.session || '');
  // 日志里没有用量、只能拿工单里存的，那里面已经含分身
  const saved = job.usage && !parsed.usageRows.length && !parsed.resultUsage;
  if (saved || !AGY_ID.test(session)) return [];
  const from = millis(job.started), to = millis(job.ended) ?? Infinity;
  const seen = new Set([session]), rows = [];
  let level = [session];
  for (let depth = 0; depth < AGY_DEPTH && level.length; depth++) {
    level = level.flatMap(agyAgents).filter((id) => !seen.has(id) && seen.add(id));
    for (const id of level) rows.push(...agyTranscript(id).filter((r) => r.t >= from && r.t <= to));
  }
  return rows;
}

// Claude Code 的对话记录：projects 下一个工作目录一个文件夹，里面一个会话一个 <会话号>.jsonl，分身的在 <会话号>/subagents 里。
// 会话号里没有点和斜杠才拿去拼路径，拼不出别的目录。
const CLAUDE_ID = /^[\w-]+$/;
const LOOK_AGAIN_MS = 60000;
const sessionFiles = new Map();

function claudeSessionFile(job) {
  const session = String(job.sessionId || '');
  if (!CLAUDE_ID.test(session)) return null;
  const root = path.join(process.env.CLAUDE_CONFIG_DIR || path.join(userHome(), '.claude'), 'projects');
  // 文件夹名是工作目录，字母和数字以外的都换成横杠
  const usual = path.join(root, String(job.cwd || '').replace(/[^a-zA-Z0-9]/g, '-'), session + '.jsonl');
  const key = path.join(root, session), old = sessionFiles.get(key);
  const known = [usual, old?.file].find((file) => file && fs.existsSync(file));
  if (known) return known;
  // 工作目录太长、经过链接的，文件夹名对不上，往下翻一层找，找到的记住。没找到的一分钟内不再翻
  if (old && !old.file && Date.now() - old.at < LOOK_AGAIN_MS) return null;
  let folders;
  try { folders = fs.readdirSync(root); } catch (e) {
    if (BUSY.includes(e.code)) busyReads++;
    return null;
  }
  const file = folders.map((name) => path.join(root, name, session + '.jsonl')).find((f) => fs.existsSync(f)) ?? null;
  sessionFiles.set(key, { file, at: Date.now() });
  return file;
}

// 这一单在对话记录里的消息，主将和各个分身的，加上自动压缩对话的那几次调用（对话记录里没有，另记在 model-calls 里）。
// 只取本单开始到结束之间的：续接的几单共用一个文件，在跑的算到现在。
// 崩了、过后才补上结束时间的，算到同一会话的下一单开始为止，不把别人的算进来。
function claudeSessionRows(job, jobs) {
  const file = claudeSessionFile(job);
  if (!file) return [];
  const from = millis(job.started);
  const next = (jobs ?? C.readJobs()).filter((j) => j.sessionId === job.sessionId && !neverRan(j)).map((j) => millis(j.started)).filter((t) => t > from);
  const to = Math.min(millis(job.ended) ?? Infinity, ...next.map((t) => t - 1));
  const dir = path.join(file.slice(0, -'.jsonl'.length), 'subagents');
  const agents = listDir(dir).filter((name) => name.endsWith('.jsonl')).map((name) => path.join(dir, name));
  const calls = recordRows(path.join(dir, 'model-calls', 'calls.jsonl.record'), 'model-calls', '"model_call"', modelCallRow);
  return [...[file, ...agents].flatMap((f) => subagentRows(f)), ...calls].filter((r) => r.t >= from && r.t <= to);
}

// 蜂群的主将这一单开了哪些分身，按开的先后：[{ id, name, state: running | done | failed, doing 正在做什么 }]。
// 主将停了、没做成，还没做完的分身也就没做完
export function jobClones(job) {
  const live = ['queued', 'running'].includes(job.status);
  return (jobLogData(job).clones || []).map((c) => (live || c.state !== 'running' ? c : { ...c, state: 'failed' }));
}

// 一个分身的每条消息用了多少，从它自己的对话记录里数。读不到就是空的
export function cloneRows(job, id) {
  const file = CLAUDE_ID.test(id) && claudeSessionFile(job);
  return file ? subagentRows(path.join(file.slice(0, -'.jsonl'.length), 'subagents', `agent-${id}.jsonl`)) : [];
}

// 没有结果行的单（正在跑、被停、断掉）：日志里每条消息的输出只有开头那一下，全的在对话记录里。两边按消息编号合起来，
// 同一条用输出大的那份，只有一边有的也算。对话记录还没写到、读不到，就还是日志里的数；被清掉了的，工单里存过更全的就用存的。
// 有结果行的不去读。
function withTranscript(job, parsed, jobs) {
  if (job.kind !== 'claude' || parsed.hasResult || parsed.missing) return parsed;
  const extra = claudeSessionRows(job, jobs);
  if (!extra.length) return (job.usage?.output ?? 0) > (parsed.usage?.output ?? 0) ? { ...parsed, usage: job.usage } : parsed;
  const messages = new Map();
  for (const row of [...parsed.usageRows, ...extra]) {
    const key = row.id || row, old = messages.get(key);
    if (!old || row.output > (old.output ?? 0)) messages.set(key, row);
  }
  const usageRows = [...messages.values()];
  return { ...parsed, usageRows, usage: sumUsage(usageRows) };
}

// Codex 的 turn.completed、Antigravity 的 result、Claude Code 的 modelUsage 在续接时含整个会话。
// 只有累计值时，从上一次同会话已结束的快照扣除旧用量。
function sessionDelta(current, previous) {
  if (!current || !previous) return null;
  const delta = {};
  for (const key of ['input', 'cached', 'output', 'thinking']) {
    if (Number.isFinite(current[key]) && Number.isFinite(previous[key]) && current[key] >= previous[key]) {
      delta[key] = current[key] - previous[key];
    }
  }
  return delta;
}

// 从没跑起来过：还在排队、排着队就被取消，或者没等运行器起来就停了
const neverRan = (j) => j.status === 'queued' || (!j.pid && !!(j.queuedAt || j.stopRequested));

// 续接时找同会话上一张已结束的单。调用方传入的工单按开始时间倒序排列。
// 扣谁都不对的返回 null，当成找不到：上一单的记录删了；有一单还没结束，或者比上一单、这一单结束得都晚（崩掉以后才补上结束时间、两单同时在跑）。
// 跳过它去扣更早的，会把它用的又算一遍。
function previousSnapshot(job, jobs, session) {
  const resumed = job.resumeSession || (session && job.parent && jobs.some((j) => j.id === job.parent && j.sessionId === session));
  if (!resumed) return undefined;
  if (job.parent && !jobs.some((j) => j.id === job.parent)) return null;
  const start = millis(job.started), end = (j) => millis(j.ended) ?? Infinity;
  const earlier = jobs.filter((j) => j.id !== job.id && j.kind === job.kind && !neverRan(j) &&
    j.sessionId === (session || resumed) && millis(j.started) <= start);
  const [prior = null] = earlier;
  return earlier.some((j) => end(j) > start || end(j) > end(prior)) ? null : prior;
}

// 任务图轮询只用工单已保存的快照。Codex 续接的累计值缺基数时不能当成本单用量。
// Claude Code 和 Antigravity 存的就是这一单自己的，含分身（见 jobUsage）。
export function savedJobUsage(job, jobs) {
  if (job.kind !== 'codex' || !job.usage) return job.usage;
  const prior = previousSnapshot(job, jobs, job.sessionId);
  return prior === undefined ? job.usage : sessionDelta(job.usage, prior?.usage);
}

// 这一单开始前，会话已经累计了多少；不是续接的是 0。上一单没有会话累计（被停、断掉，没有结果行）的，
// 拿它自己的用量加上再上一单的累计。找不到上一单，或者查不出它用了多少，返回 null。
function claudeBefore(job, jobs) {
  const before = { input: 0, cached: 0, output: 0 }, seen = new Set([job.id]);
  let prior = previousSnapshot(job, jobs, job.sessionId);
  while (prior && !seen.has(prior.id)) {
    seen.add(prior.id);
    const log = withTranscript(prior, jobLogData(prior), jobs), usage = log.sessionUsage ?? log.usage ?? prior.usage;
    if (!usage && log.missing) return null;
    for (const k of Object.keys(before)) before[k] += usage?.[k] ?? 0;
    if (log.sessionUsage) return before;
    prior = previousSnapshot(prior, jobs, prior.sessionId);
  }
  return prior === undefined ? before : null;
}

// Claude Code 一单的用量。没有会话累计的旧记录、断掉的单，照 usage 算。只有续接的才用得到全部工单，没传就自己读。
function claudeUsage(job, parsed, jobs) {
  if (!parsed.sessionUsage) return parsed.usage;
  const before = claudeBefore(job, jobs ?? (job.resumeSession || job.parent ? C.readJobs() : []));
  return claudeOwn(sessionDelta(parsed.sessionUsage, before), parsed.usage);
}

// 外派单的用量，逐条带时间。账本、报表、每件任务花多少、一局的花费上限都从这里拿。jobs 传全部工单，续接的要找上一单。
export function jobMetering(job, configSize, jobs) {
  const parsed = withTranscript(job, jobLogData(job), jobs);
  const main = mainMetering(job, parsed, configSize, jobs), agents = agyAgentRows(job, parsed);
  return agents.length ? { ...main, rows: [...main.rows, ...agents] } : main;
}

// Antigravity 的分身另算，其余都在这里面。
function mainMetering(job, parsed, configSize, jobs) {
  const start = millis(job.started), session = job.sessionId || parsed.session;
  let rows = parsed.usageRows, hasRollout = false;
  if (job.kind === 'codex' && session) {
    const steps = codexUsageRows(session, start, millis(job.ended) ?? Infinity);
    if (steps.length) { rows = steps; hasRollout = true; }
  }
  const window = job.kind === 'claude' ? contextWindow(parsed.actualModel || job.model, null, configSize) : null;
  const highAt = rows.find((r) => (r.window || window) && r.used >= .8 * (r.window || window))?.t ??
    (job.context?.window && job.context.used >= .8 * job.context.window ? millis(job.ended) ?? start : null);
  if (hasRollout || (['gemini', 'deepseek'].includes(job.kind) && rows.length)) return { rows, highAt };

  let total = job.usage ?? parsed.usage;
  // Claude Code 和 Antigravity 以日志为准，日志里没有才用工单里存的：旧单存的不全，Antigravity 存的还可能已经含分身
  if (job.kind === 'claude') total = claudeUsage(job, parsed, jobs) ?? job.usage;
  if (job.kind === 'gemini' && parsed.resultUsage) total = null;
  const prior = previousSnapshot(job, jobs, session);
  if (prior !== undefined && (job.kind === 'codex' || (job.kind === 'gemini' && !total))) {
    const oldLog = prior && jobLogData(prior);
    total = job.kind === 'codex' ? sessionDelta(total, oldLog?.usage || prior?.usage) : sessionDelta(parsed.resultUsage, oldLog?.resultUsage);
    return { rows: [{ t: rows.at(-1)?.t ?? start, ...total }], highAt };
  }
  total ??= parsed.resultUsage;
  // 逐步日志只覆盖一部分（例如后台顾问的 result 还含额外用量）时，无法定位的余量记在开始时间。
  if (!rows.length) return { rows: [{ t: start, ...total }], highAt };
  if (!total) return { rows, highAt };
  const sum = sumUsage(rows), remainder = {};
  for (const k of Object.keys(sum)) {
    if (total[k] == null) continue;
    if (sum[k] > total[k]) {
      // 不完整的累计快照无法拆回各步，保留本单已核定的总量。
      return { rows: [{ t: start, ...total }], highAt };
    }
    if (total[k] > (sum[k] ?? 0)) remainder[k] = total[k] - (sum[k] ?? 0);
  }
  if (Object.keys(remainder).length) rows = [...rows, { ...remainder, t: start, calls: 0 }];
  // 加总时每条取 output 和 thinking 里大的那个，拆开后有一条思考比输出多，加起来就会超过会话累计：这一单也不拆
  if (parsed.sessionUsage && rows.some((r) => r.thinking > (r.output ?? 0))) rows = [{ t: start, ...total }];
  return { rows, highAt };
}

function errorStats(steps) {
  const errors = steps.filter((s) => !s.ok).sort((a, b) => a.order - b.order);
  return { errorCount: errors.length, firstError: clip(errors[0]?.error, 300) || null };
}

function jobContext(job, parsed) {
  if (job.kind === 'codex') return codexContext(job, job.sessionId || (parsed || jobLogData(job)).session);
  if (job.kind !== 'claude') return null;
  const { used, actualModel } = parsed || jobLogData(job);
  return used == null ? null : { used, window: contextWindow(actualModel || job.model, null, C.loadConfig().claude.contextWindow) };
}

export const checkOk = (c) => c.code === 0 && !c.changed?.length;

// 采纳和分工共用：只看指定副本内容上的检查，同一条命令只认最后一次。
export function checked(checks = [], tree) {
  const seen = new Set();
  for (let i = checks.length - 1; i >= 0; i--) {
    const c = checks[i];
    if (c.tree !== tree) continue;
    if (c.kind === 'seen' && c.note && checkOk(c)) return true;
    if (c.kind !== 'run' || !c.cmd || seen.has(c.cmd)) continue;
    if (checkOk(c)) return true;
    seen.add(c.cmd);
  }
  return false;
}

// 存进工单的用量：Claude Code 和 Antigravity 是这一单自己的，含分身，和 jobMetering 加起来一样；Codex 续接的是会话累计，用的时候再扣。
function jobUsage(job, parsed, jobs) {
  if (job.kind === 'claude') return claudeUsage(job, withTranscript(job, parsed, jobs), jobs);
  const agents = agyAgentRows(job, parsed);
  return agents.length ? sumUsage([...mainMetering(job, parsed, null, jobs ?? C.readJobs()).rows, ...agents]) : parsed.usage;
}

export function jobStats(job, parsed = jobLogData(job), library = C.skillLibrary().skills, jobs) {
  return { actualModel: parsed.actualModel, usage: jobUsage(job, parsed, jobs), toolCount: parsed.steps.filter(isToolStep).length,
    ...errorStats(parsed.steps), skills: skillUses(parsed.steps, { library, assigned: job.assignedSkills, asked: job.askedSkills,
      cwd: job.cwd, t: millis(job.started), finished: job.status !== 'running' && job.status !== 'queued' }), context: jobContext(job, parsed) };
}

function jobCall(job, library, children = [], now = Date.now(), jobs) {
  const started = millis(job.started), ended = millis(job.ended);
  const stats = Object.hasOwn(job, 'context') && job.status !== 'running' && job.status !== 'queued' ? job : jobStats(job, undefined, library, jobs);
  const role = job.role && { id: job.role.id, name: job.role.name };
  const review = job.mode === 'review' && job.mustFix == null
    ? cached(C.jobLast(job.id), (f) => parseReview(C.readText(f))) : null;
  const call = { kind: 'job', id: job.id, ...(job.source ? { source: job.source } : {}), project: job.project ?? null, ...(job.targetProject ? { targetProject: job.targetProject } : {}), ...(job.fromProject ? { fromProject: job.fromProject } : {}), taskId: job.taskId ?? null, task: jobTitle(job.task, 200), role: role || null,
    engine: job.kind, mode: job.mode, model: job.model, actualModel: stats.actualModel ?? null, effort: job.effort ?? null,
    started, ended, durationMs: Math.max(0, (ended ?? now) - started), status: job.status,
    ...(job.networkError ? { networkError: true, netRetryAt: job.netRetryAt, statusNote: job.statusNote, retryError: job.retryError } : {}),
    // 排队中的：「排队中：额度暂停」或「排队中：工具停用」
    ...(job.status === 'queued' && job.statusNote ? { statusNote: job.statusNote } : {}),
    outcome: job.outcome ?? null, exitCode: job.exitCode ?? null, summary: job.summary ?? cached(C.jobResult(job.id), (f) => resultSummary(C.readText(f))) ?? '',
    mustFix: job.mustFix ?? review?.mustFix ?? null, suggestions: job.suggestions ?? review?.suggestions ?? null,
    changes: job.changes?.length ?? null, warnings: job.warnings || [], needsHuman: !!job.needsHuman, usage: stats.usage ?? null, toolCount: stats.toolCount,
    errorCount: stats.errorCount, firstError: stats.firstError, context: stats.context, skills: stats.skills,
    parent: job.parent ?? null, children, ...(job.coveringFor ? { coveringFor: job.coveringFor } : {}) };
  call.problems = problemCodes(call);
  return call;
}

function jobDetail(job, call, jobs, dispatchedBy) {
  const parsed = jobLogData(job);
  const sandbox = parsed.header.command?.match(/(?:--(?:sandbox|permission-mode)\s+|sandbox_mode=["']?)(workspace-write|read-only|danger-full-access)/)?.[1];
  const snapshot = { command: parsed.header.command, cwd: parsed.header.cwd || job.cwd, worktree: job.worktree ?? null,
    branch: job.branch ?? null, base: job.base ?? null, sandbox: sandbox || null, assignedSkills: job.assignedSkills ?? null,
    askedSkills: job.askedSkills || [], warnings: call.warnings };
  const steps = parsed.steps.map(publicStep);
  const sameTask = call.taskId ? jobs.filter((j) => j.id !== job.id && j.taskId === job.taskId && j.project === job.project).map((j) => j.id) : [];
  // 有没有改动可看：和 /api/jobs/<号> 的判断一样
  return { call, snapshot, steps, chain: { parent: call.parent, children: call.children, sameTask, dispatchedBy },
    hasDiff: !!(job.worktree || job.diffFile), copyText: copyText(call, steps, snapshot, C.jobLog(job.id)) };
}

export function jobCopyText(job) {
  return jobDetail(job, jobCall(job), [], null).copyText;
}

export function historyEvents(select) {
  if (!fs.existsSync(C.STATE)) return [];
  const files = fs.readdirSync(C.STATE).filter((f) => /^events(?:-\d{12}(?:-\d+)?)?\.jsonl$/.test(f) || f === 'events.jsonl.old');
  return files.flatMap((name) => {
    const rows = cached(path.join(C.STATE, name), (file) => [...records(C.readText(file))]) || [];
    return select ? rows.filter(select) : rows;
  }).sort((a, b) => a.t - b.t);
}

// 主控对话的钩子事件。resume：批准以后接着干活（用完工具时由钩子补记）
const SESSION_EVENTS = ['start','prompt','resume','stop','idle','permission','notification','end'];
export function sessionIndex(events) {
  const sessions = new Map();
  for (const e of events) if (e.session && SESSION_EVENTS.includes(e.event)) {
    const s = sessions.get(e.session) || { session: e.session, hooks: [] };
    if (e.transcript) s.file = e.transcript;
    if (e.project) s.project = e.project;
    if (e.engine) s.engine = e.engine;
    s.t = e.t;
    s.hooks.push(e);
    sessions.set(e.session, s);
  }
  return [...sessions.values()];
}

export function claudeTranscript(file) {
  return cached(file, (f) => {
    const ungrouped = new Map();
    const turns = parseClaude(C.readText(f), ungrouped);
    return { turns, ungrouped: [...ungrouped.values()] };
  }) || { turns: [], ungrouped: [] };
}

export const turnId = (session, turn) => 'cl-' + session.slice(0, 8) + '-' + turn;

function sessionTurns(s, settings, library, now) {
  if (s.engine && s.engine !== 'claude') return [];
  const rows = claudeTranscript(s.file).turns;
  return rows.map((r, i) => {
    const next = rows[i + 1]?.started ?? Infinity;
    // 这一轮里最后一个钩子：stop / end 是结束；prompt / resume（批准以后接着干）说明还在干
    const lastHook = s.hooks.findLast((e) => ['end','stop','prompt','resume'].includes(e.event) && e.t >= r.started && e.t < next);
    const endedByHook = ['end','stop'].includes(lastHook?.event) ? lastHook.t : null;
    const endedByLog = ['prompt','resume'].includes(lastHook?.event) && lastHook.t > r.ended ? null : r.ended;
    const ended = endedByHook ?? endedByLog ?? (next < Infinity ? r.last : null);
    const context = r.used == null ? null : { used: r.used, window: contextWindow(r.model, statusWindow(settings.contexts, s.project, s.session), settings.configSize) };
    const assigned = s.hooks.findLast((e) => e.t <= (r.firstAssistant ?? r.started) && Array.isArray(e.assignedSkills))?.assignedSkills ?? null;
    const skills = skillUses(r.steps, { library, assigned, t: r.started, cwd: r.cwd });
    const call = { kind: 'turn', id: turnId(s.session, r.turn), session: s.session, turn: r.turn,
      prompt: r.prompt, project: s.project ?? null, started: r.started, ended, durationMs: Math.max(0, (ended ?? now) - r.started),
      model: r.model, usage: r.usage, toolCount: r.steps.length, ...errorStats(r.steps), compacted: r.compacted,
      subtasks: r.subtasks, dispatched: r.dispatched, context, skills };
    call.problems = problemCodes(call);
    return { call, file: s.file, steps: r.steps, assigned };
  });
}

export const claudeSettings = () => ({ contexts: C.readJSON(path.join(C.STATE, 'usage-claude.json'))?.contexts || {},
  configSize: C.loadConfig().claude.contextWindow });
// 状态栏记下的窗口大小：只有会话号对得上才用（同项目可能开着窗口大小不同的对话），否则按配置或模型推
export function statusWindow(contexts, project, session) {
  const c = contexts?.[project];
  return c?.session && c.session === session && Number.isFinite(c.size) ? c.size : null;
}

function historyData() {
  const jobs = C.readJobs(), events = historyEvents(), roles = C.loadRoles(), library = C.skillLibrary().skills;
  const main = roles.find((r) => r.main);
  const settings = claudeSettings(), now = Date.now();
  const turns = sessionIndex(events).flatMap((s) => sessionTurns(s, settings, library, now));
  const children = new Map();
  for (const j of jobs) if (j.parent) {
    if (!children.has(j.parent)) children.set(j.parent, []);
    children.get(j.parent).push(j.id);
  }
  const calls = jobs.map((j) => jobCall(j, library, children.get(j.id), now, jobs));
  return { jobs, calls, turns, roles, main, library };
}

function page(rows, query, time, defaultLimit) {
  const before = Number(query.get('before') || Infinity);
  const requested = Number(query.get('limit') || defaultLimit);
  const limit = Number.isFinite(requested) ? Math.max(1, Math.trunc(requested)) : defaultLimit;
  const sorted = rows.filter((r) => time(r) < before).sort((a, b) => time(b) - time(a));
  // 游标只有毫秒。相同时间的一组放在同一页，翻页才不会遗漏其中的记录。
  let end = limit;
  while (end < sorted.length && time(sorted[end]) === time(sorted[end - 1])) end++;
  return { items: sorted.slice(0, end), next: end < sorted.length ? time(sorted[end - 1]) : null };
}

function projectMatch(project, query, fromProject) {
  const want = query.get('project');
  return !want || (want === '__none__' ? !project : project === want || fromProject === want);
}

// 一条事件涉及的职位 [{ id, engine }]，和历史页事件视图的「谁 → 谁」一致：派出算主控和接活的职位，交回算接活的职位，
// 任务图按谁改的，看门狗按卡住的那一单（主控对话的算主控），发消息和处理待办是你自己、不算职位，其余算主控
function eventRoles(e, ctx) {
  const jobRole = () => {
    const job = ctx.jobs.get(e.job);
    const kind = job?.kind ?? (C.ENGINES[e.kind] ? e.kind : null), mode = job?.mode ?? e.mode;
    const id = e.role?.id ?? job?.role?.id;
    if (id) return { id, engine: kind ?? ctx.roles.find((r) => r.id === id)?.engine };
    const seat = job?.coveringFor || kind;
    const r = ctx.roles.find((x) => x.engine === seat && x.mode === mode) || ctx.roles.find((x) => x.engine === seat);
    return r ? { id: r.id, engine: kind } : null;
  };
  switch (e.event) {
    case 'prompt': case 'answered': case 'project': case 'setup-install': return [];
    case 'dispatch': return [ctx.main, jobRole()];
    case 'return': case 'report': return [jobRole()];
    case 'task': return e.by === 'user' ? [] : [ctx.main];
    case 'watchdog': return [e.job ? jobRole() : ctx.main];
    default: return [ctx.main];
  }
}

// 出问题的事件，和历史页「仅看异常」一致：看门狗、失败或中断的交回、有必改项的审查、需要人工干预的交回、任务卡住
function eventBad(e) {
  if (e.event === 'watchdog') return true;
  if (e.event === 'report') return e.status === 'text-failed';
  if (e.event === 'return') return ['failed', 'lost'].includes(e.status) || (e.status !== 'stopped' && e.mustFix > 0) || !!e.needsHuman;
  if (e.event === 'task') return !['add', 'remove'].includes(e.action) && e.status === 'blocked';
  return false;
}

// 动态和历史会翻到 /api/state 最近 200 单之外。旧事件没有顶班信息，按单号补回实际工具与原职位。
export function eventsWithWorkers(events, jobs) {
  const fields = (j) => j && ({
    kind: j.kind, mode: j.mode,
    ...(j.role?.id ? { role: { id: j.role.id, name: j.role.name } } : {}),
    ...(j.coveringFor ? { coveringFor: j.coveringFor } : {}),
  });
  return events.map((e) => {
    if (!e.job || !/^[a-zA-Z0-9_-]+$/.test(e.job)) return e;
    const info = fields(jobs ? jobs.get(e.job) : cachedJSON(C.jobFile(e.job)));
    return info ? { ...e, ...info } : e;
  });
}

export function eventPage(query) {
  const types = query.get('type')?.split(',').filter(Boolean);
  // 批准以后接着干活（resume）算在主控对话里
  if (types?.includes('prompt') && !types.includes('resume')) types.push('resume');
  const q = query.get('q')?.toLowerCase();
  const role = query.get('role'), engine = query.get('engine'), problems = query.get('problems') === '1';
  const jobs = new Map(C.readJobs().map((j) => [j.id, j]));
  let ctx = null;
  if (role || engine) {
    const roles = C.loadRoles(), main = roles.find((r) => r.main);
    ctx = { roles, main: main ? { id: main.id, engine: main.engine } : null, jobs };
  }
  // 交回的那一单被标了需要人工干预（交回事件里没写，按外派任务补上）
  const flag = (e) => (e.event === 'return' && jobs.get(e.job)?.needsHuman ? { ...e, needsHuman: true } : e);
  const selected = historyEvents().map(flag).filter((e) => {
    if (!projectMatch(e.project, query) || e.t < Number(query.get('since') || 0) || (types?.length && !types.includes(e.event))) return false;
    if (problems && !eventBad(e)) return false;
    if (ctx) {
      const people = eventRoles(e, ctx).filter(Boolean);
      if (role && !people.some((r) => r.id === role)) return false;
      if (engine && !people.some((r) => r.engine === engine)) return false;
    }
    return !q || JSON.stringify(e).toLowerCase().includes(q);
  });
  const { items, next } = page(selected, query, (e) => e.t, 200);
  return { events: eventsWithWorkers(items, jobs), next };
}

export function callsPage(query) {
  const data = historyData();
  const raw = new Map(data.jobs.map((j) => [j.id, j]));
  const q = query.get('q')?.toLowerCase(), role = query.get('role'), engine = query.get('engine');
  const turnSteps = new Map(data.turns.map((r) => [r.call.id, r.steps]));
  const rows = [...data.calls, ...data.turns.map((v) => v.call)].filter((c) => {
    if (!projectMatch(c.project, query, c.fromProject) || c.started < Number(query.get('since') || 0) ||
      (engine && engine !== (c.engine || 'claude')) || (role && role !== (c.kind === 'turn' ? data.main?.id : c.role?.id)) ||
      (query.get('problems') === '1' && !c.problems.length)) return false;
    if (!q) return true;
    const j = raw.get(c.id);
    const matches = (v) => v?.toLowerCase().includes(q);
    const fileMatches = (v) => pathKey(v)?.toLowerCase().includes(pathKey(q));
    if ([j?.task, c.prompt, c.id, c.taskId, c.summary, c.firstError, ...c.skills.map((s) => s.name)].some(matches) || j?.changes?.some(fileMatches)) return true;
    return (j ? jobLogData(j).steps : turnSteps.get(c.id)).some((s) => s.changed.some(fileMatches));
  });
  return page(rows, query, (c) => c.started, 100);
}

export function historyDetail(kind, id, turn) {
  const data = historyData();
  if (kind === 'job') {
    const call = data.calls.find((c) => c.id === id);
    if (!call) return null;
    const by = data.turns.find((r) => r.call.dispatched.includes(id))?.call;
    return jobDetail(data.jobs.find((j) => j.id === id), call, data.jobs, by ? { session: by.session, turn: by.turn } : null);
  }
  // 会话号可以是完整的，也可以是前 8 位（调用编号 cl-<前 8 位>-<轮次> 里的那段）
  const item = data.turns.filter((r) => r.call.turn === Number(turn) &&
    (r.call.session === id || (String(id).length === 8 && r.call.session.startsWith(id))))
    .sort((a, b) => (b.call.session === id) - (a.call.session === id) || b.call.started - a.call.started)[0];
  if (!item) return null;
  const steps = item.steps.map(publicStep);
  return { call: item.call, steps, dispatched: data.calls.filter((c) => item.call.dispatched.includes(c.id)),
    copyText: copyText(item.call, steps, { assignedSkills: item.assigned }, item.file) };
}

const BAD_SKILL = ['asked-unused', 'read-failed', 'unauthorized'];
// role、engine 筛的是用技能的那一次调用（主控那一轮算主控、Claude）；problems 只留指定未用、读取出错、未分配使用的。
// 每个技能的 roles 是职位表里分配了它的职位（谁用过看下面的使用明细）
export function skillsPage(query) {
  const data = historyData(), uses = [];
  const wantRole = query.get('role'), wantEngine = query.get('engine'), problems = query.get('problems') === '1';
  const skills = new Map();
  function row(id, name, source) {
    const key = source + ':' + (id ?? name);
    if (!skills.has(key)) skills.set(key, { id, name, source, roles: data.roles.filter((r) => r.skills?.includes(id)).map((r) => r.id),
      counts: { used: 0, askedUnused: 0, failed: 0, unauthorized: 0 }, lastUsed: null });
    return skills.get(key);
  }
  for (const s of data.library) row(s.id, s.name, 'library');
  for (const call of [...data.calls, ...data.turns.map((r) => r.call)]) {
    if (!projectMatch(call.project, query)) continue;
    const role = call.kind === 'turn' ? data.main?.id : call.role?.id;
    if ((wantRole && wantRole !== role) || (wantEngine && wantEngine !== (call.engine || 'claude'))) continue;
    for (const s of call.skills) {
      if (s.t < Number(query.get('since') || 0)) continue;
      const r = row(s.id, s.name, s.source);
      const counter = ({ 'asked-unused': 'askedUnused', 'read-failed': 'failed', unauthorized: 'unauthorized' })[s.status] || 'used';
      r.counts[counter]++;
      if (counter === 'used' || counter === 'unauthorized') r.lastUsed = Math.max(s.t, r.lastUsed || 0);
      if (problems && !BAD_SKILL.includes(s.status)) continue;
      uses.push({ ...s, callId: call.id, project: call.project, role: role || null,
        engine: call.engine, mode: call.mode, coveringFor: call.coveringFor });
    }
  }
  return { skills: [...skills.values()], uses: uses.sort((a, b) => b.t - a.t) };
}

function modifiedTime(file) {
  if (!file) return 0;
  try { return Math.trunc(fs.statSync(file).mtimeMs); } catch { return 0; }
}

export function historyContexts(events = historyEvents(), jobs = C.readJobs()) {
  const settings = claudeSettings();
  const main = C.loadRoles().find((r) => r.main);
  const byProject = new Map();
  for (const s of sessionIndex(events).sort((a,b) => a.t - b.t)) byProject.set(s.project ?? null, s);
  const items = [];
  const add = (kind, id, project, role, context, t, job) => {
    const used = context?.used ?? null, window = context?.window ?? null;
    items.push({ kind, id, project: project ?? null, role: role ?? null, used, window,
      ...(job ? { engine: job.kind, mode: job.mode, coveringFor: job.coveringFor } : {}),
      pct: used != null && window ? Math.round(1000 * used / window) / 10 : null, t });
  };
  for (const s of byProject.values()) {
    const context = s.engine && s.engine !== 'claude'
      ? null
      : latestClaudeContext(s.file, statusWindow(settings.contexts, s.project, s.session), settings.configSize);
    add('session', s.session, s.project, main?.id, context, Math.max(s.t, modifiedTime(s.file)));
  }
  for (const j of jobs.filter((j) => j.status === 'running')) {
    const file = C.jobLog(j.id);
    const context = jobContext(j);
    add('job', j.id, j.project, j.role?.id, context, modifiedTime(file) || millis(j.started), j);
  }
  return { items: items.sort((a,b) => b.t - a.t) };
}

// 每个对话分别算（和侧栏一样按对话，不按项目最后一条钩子）：最近 7 天有动静、记录文件还在的对话。
// quiet(会话号, 最后动静的时间) 返回安静了多久；后台用单调时钟算（见 runMainWatchdog），默认按墙上时钟
const SESSION_WINDOW = 7 * 86400000;
export function watchdogSessions(events, thresholds, now = Date.now(), modified = modifiedTime, quiet = (session, activity) => now - activity) {
  const sessions = new Map(), reports = new Map();
  for (const e of events) {
    if (e.event === 'watchdog' && e.session) reports.set(e.session + ':' + e.action, e.t);
    if (!e.session || !SESSION_EVENTS.includes(e.event)) continue;
    const prev = sessions.get(e.session);
    const waiting = isApprovalEvent(e);
    sessions.set(e.session, { ...e, project: e.project || prev?.project || null, waiting,
      waitSince: prev?.waiting && waiting ? prev.waitSince : e.t, transcript: e.transcript || prev?.transcript || null });
  }
  const states = [];
  for (const e of sessions.values()) {
    if (!e.project || now - e.t > SESSION_WINDOW) continue;
    const changed = e.transcript ? modified(e.transcript) : 0;
    if (!changed) continue;
    const working = e.event === 'prompt' || e.event === 'resume';
    const activity = Math.max(e.t, working ? changed : 0);
    const stalled = working && quiet(e.session, activity) >= thresholds.mainSilentMin * 60000;
    const overdue = e.waiting && now - e.waitSince >= thresholds.permissionRemindMin * 60000;
    const reported = reports.get(e.session + ':report') ?? -Infinity;
    const reminded = reports.get(e.session + ':remind') ?? -Infinity;
    states.push({ ...e, activity, stalled, overdue, report: stalled && reported < activity, remind: overdue && reminded < e.waitSince });
  }
  return states;
}

// 后台进程里记「上次看到变化」的单调时钟：电脑睡眠的时间不算成没动静
const mainQuiet = C.quietTracker();
export function runMainWatchdog(quiet = mainQuiet) {
  const cfg = C.loadConfig().watchdog;
  const events = historyEvents();
  const states = watchdogSessions(events, cfg, Date.now(), modifiedTime, quiet);
  const main = C.loadRoles().find((r) => r.main);
  const role = main ? { id: main.id, name: main.name } : undefined;
  const sessions = new Map(sessionIndex(events).map((s) => ['stall:' + s.session, s]));
  for (const i of C.listInbox().filter((i) => i.key?.startsWith('stall:'))) {
    const s = sessions.get(i.key);
    if (s && Math.max(s.t, modifiedTime(s.file)) >= millis(i.created)) C.resolveInbox(i.key);
  }
  for (const e of states) {
    if (!e.session || !(e.report || e.remind)) continue;
    const who = `${e.project}的${main?.name || '项目经理'}`;
    const title = who + (e.report ? '可能卡住了' : '还在等你批准');
    const where = e.engine && e.engine !== 'claude' ? C.ENGINE_NAME[e.engine] : 'Claude 桌面软件';
    const reason = e.report ? who + ' ' + cfg.mainSilentMin + ' 分钟没动静了，可能卡在某一步。去 ' + where + ' 里看一眼。' : title;
    if (e.report) C.addInbox({ key: 'stall:' + e.session, project: e.project, title, detail: reason, source: 'zk', session: null });
    C.appendEvent({ event: 'watchdog', project: e.project, session: e.session, role, action: e.report ? 'report' : 'remind', reason });
    C.macNotify(...C.noticeArgs(e.report ? 'stall' : 'approval-wait', { 项目: e.project, 分钟: cfg.mainSilentMin, engine: e.engine }, e.project ? { link: C.pageLink({ project: e.project, view: 'now' }) } : {}));
  }
}

// auto：哪几家后台会自己查额度（{ Codex: true }），还没查到时换个说法
export function healthChecks(quotas, now = Date.now(), { auto = {} } = {}) {
  const jobs = C.readJobs(), events = historyEvents(), cfg = C.loadConfig().watchdog;
  const states = watchdogSessions(events, cfg, now, modifiedTime, mainQuiet);
  const active = states.filter((e) => e.event !== 'end');
  const since = now - 7 * 86400000;
  const finance = new Set(jobs.filter((j) => j.source === 'finance').map((j) => j.id));
  const unassigned = [events.filter((e) => !e.project && e.t >= since && !['report', 'engine-off', 'engine-on', 'setup-install'].includes(e.event) && !finance.has(e.job) && e.source !== 'finance').length,
    jobs.filter((j) => !j.project && millis(j.started) >= since && !finance.has(j.id)).length];
  const openTrees = [...new Set(jobs.filter((j) => j.mode === 'write' && j.worktree && !j.outcome && fs.existsSync(j.worktree)).map((j) => j.worktree))]
    .filter((tree) => !jobs.some((j) => samePath(j.worktree, tree) && (j.status === 'running' || j.status === 'queued')));
  const lost = jobs.filter((j) => j.status === 'lost');
  const missing = C.skillLibrary().missing;
  const high = historyContexts(events, jobs).items.filter((i) => i.used != null && i.window && i.used / i.window >= .8);
  const silentJobs = jobs.filter((j) => !j.pausedByMeeting && j.status === 'running' && now - Math.max(millis(j.started), modifiedTime(C.jobLog(j.id))) >= cfg.jobSilentMin * 60000);
  const stuck = [...states.filter((e) => e.stalled).map((e) => e.project), ...silentJobs.map((j) => j.id),
    ...C.listInbox().filter((i) => i.key?.startsWith('watchdog:')).map((i) => i.jobId)];
  // 没有额度记录、而这个工具还没用过：只是提示，不算异常
  const unused = { Claude: !events.some((e) => e.session && (!e.engine || e.engine === 'claude')) && !jobs.some((j) => j.kind === 'claude'), Codex: !jobs.some((j) => j.kind === 'codex') };
  const quota = Object.entries(quotas).map(([key, t]) => ({ name: C.ENGINE_NAME[key.toLowerCase()] || key, t, unused: t == null && !!unused[key], auto: !!auto[key] }));
  const checks = [];
  const add = (key, ok, title, detail) => checks.push({ key, ok, title, detail });
  add('hooks', !active.some((e) => e.stalled), `${C.mainRoleName()}对话连接`, active.map((e) => e.project + ' ' + Math.max(0, Math.floor((now - e.t) / 60000)) + ' 分钟前').join('、') || '当前没有进行中的项目对话');
  add('unassigned', !unassigned.some(Boolean), '近 7 天未归属项目的记录', unassigned[0] + ' 条事件，' + unassigned[1] + ' 项外派任务');
  add('quota', quota.every((q) => q.t != null || q.unused), '额度更新时间', quota.map((q) => q.name + ' ' +
    (q.t ? new Date(q.t).toLocaleString('zh-CN') : q.unused ? (q.auto ? '还没查到，每 10 分钟自动查一次' : '尚未使用过，使用一次后自动更新') : '没有记录')).join('、'));
  add('worktrees', !openTrees.length, '待处理的隔离副本', openTrees.join('、') || '无');
  add('lost', !lost.length, '已中断的外派任务', lost.map((j) => j.id).join('、') || '无');
  add('skillsMissing', !missing.length, '技能库中无法识别的文件夹', missing.length ? '缺少 SKILL.md：' + missing.join('、') : '无');
  add('contextHigh', !high.length, '上下文用量偏高（≥ 80%）', high.map((i) => (i.project || i.id) + ' ' + i.pct + '%').join('、') || '无');
  add('stuck', !stuck.length, '疑似卡住的任务或对话', stuck.join('、') || '无');
  return { checks };
}
