// WorkBuddy 引擎适配：只走腾讯官方公开的 WorkBuddy Code CLI（命令 codebuddy / cbc，npm 包 @tencent-ai/codebuddy-code）。
// - 无头模式：-p（--print）+ --output-format stream-json；不操控 WorkBuddy 桌面端，不读它的内部接口、账号库或 cookies。
// - 和 lib/zk.mjs 里的 claude / codex / gemini 对齐：buildWorkbuddyCommand 给出 { cmd, args, stdin, cwd }，
//   parseWorkbuddyStream 从运行记录里读出会话号、模型、回复、用量和报错。两个都是纯函数，不启动进程、不写文件、不改 ~/.codebuddy。
// - 不开 -y / --dangerously-skip-permissions，也不带 --fallback-model：不悄悄全放行，不悄悄换到别的（可能收费的）模型。
//   后台派活不要用户的钩子和 MCP：带 --strict-mcp-config，默认 --settings {"disableAllHooks":true}（和 CLAUDE_NO_HOOKS 一个意思）。
import { prepareModelCall } from './platform.mjs';

export const WORKBUDDY_COMMAND = 'codebuddy';
// codebuddy --help 列出的思考强度档位
export const WORKBUDDY_EFFORTS = ['minimal', 'low', 'medium', 'high', 'xhigh', 'max'];
export const WORKBUDDY_NO_HOOKS = ['--settings', JSON.stringify({ disableAllHooks: true })];

const READ_TOOLS = ['Read', 'Glob', 'Grep'];
const WEB_TOOLS = ['WebSearch', 'WebFetch'];
const WRITE_TOOLS = ['Read', 'Glob', 'Grep', 'Edit', 'Write', 'MultiEdit'];
const DENY_READONLY = ['Edit', 'Write', 'MultiEdit', 'NotebookEdit', 'Bash', 'PowerShell'];
const DENY_WRITE = ['Bash', 'PowerShell', 'NotebookEdit'];
// 能联网查的只读活（和 zk.mjs 里 Claude 的 CLAUDE_WEB_MODES 一样）；出报表、拆任务不放开网页
const WEB_MODES = ['read', 'consult', 'plan', 'copy', 'ask'];
const DATA_SOURCES = ['finance', 'task-plan'];

// config.json 里 workbuddy.extraArgs 不能改掉上面定好的范围：工具、权限、会话、设置、模型、守护/服务/沙箱这些一律去掉，
// 免得配置里多写一个 -y 或 --continue 就把只读单变成全放行或接到别的会话上。--max-turns 这类普通选项照常带上
export const WORKBUDDY_GUARDED = new Set([
  'p', 'print', 'prompt', 'output-format', 'input-format', 'include-partial-messages', 'json-schema', 'verbose', 'debug', 'd',
  'y', 'dangerously-skip-permissions', 'permission-mode', 'permission-mode-before-plan', 'subagent-permission-mode',
  'tools', 'allowedTools', 'disallowedTools', 'mcp-config', 'strict-mcp-config', 'channels', 'dangerously-load-development-channels',
  'plugin-dir', 'agents', 'agent', 'tool-mode', 'multitask', 'settings', 'setting-sources',
  'system-prompt', 'system-prompt-file', 'append-system-prompt', 'prompt-vars-file',
  'c', 'continue', 'r', 'resume', 'session-id', 'resume-create-missing', 'fork-session', 'replay-user-messages', 'no-session-persistence',
  'w', 'worktree', 'worktree-branch', 'tmux', 'tmux-classic', 'sandbox', 'sandbox-upload-dir', 'sandbox-new', 'sandbox-id', 'sandbox-kill',
  'teleport', 'bg', 'background', 'name', 'exec', 'swarm', 'remote-control',
  'serve', 'open', 'port', 'host', 'base-path', 'auth', 'ide', 'acp', 'acp-transport', 'brief', 'prepare-offline', 'only',
  'model', 'fallback-model', 'text-to-image-model', 'image-to-image-model', 'context-window', 'autocompact', 'effort',
  'header', 'H',
]);
// 不带值的开关（--verbose 这类）：不带 = 时后面跟的不是它的值，别当成值吞掉
const WORKBUDDY_SWITCHES = new Set([
  'verbose', 'debug', 'd', 'y', 'dangerously-skip-permissions', 'strict-mcp-config', 'include-partial-messages', 'replay-user-messages',
  'c', 'continue', 'resume-create-missing', 'fork-session', 'no-session-persistence', 'tmux', 'tmux-classic', 'sandbox-upload-dir',
  'sandbox-new', 'sandbox-kill', 'bg', 'background', 'swarm', 'serve', 'open', 'ide', 'acp', 'brief', 'prepare-offline', 'multitask',
  'ide', 'remote-control',
]);

// 选项名：去掉开头的一个或两个横线、去掉 = 后面的值；不是选项（不以横线开头，或者只是 - / --）返回 null
const optionName = (a) => (/^--?[^-=]/.test(a) ? a.replace(/^--?/, '').split('=')[0] : null);

// 返回 { kept, dropped }：dropped 是 extraArgs 里被去掉的（记进这一单的提醒，和人看得到的日志）
export function splitWorkbuddyExtra(extra) {
  const list = (Array.isArray(extra) ? extra : []).map(String);
  const kept = [];
  const dropped = [];
  for (let i = 0; i < list.length; i++) {
    const a = list[i];
    const flag = optionName(a);
    if (!flag || !WORKBUDDY_GUARDED.has(flag)) {
      kept.push(a);
      continue;
    }
    const item = [a];
    // 值可能不止一个（--add-dir /a /b、--header k:v ...）：后面不是选项的都算它的
    if (!a.includes('=') && !WORKBUDDY_SWITCHES.has(flag)) while (i + 1 < list.length && !list[i + 1].startsWith('-')) item.push(list[++i]);
    dropped.push(item.join(' '));
  }
  return { kept, dropped };
}

// 这一单的工具白名单 / 黑名单：写代码只许在隔离副本里改文件（命令拦下，测试由主控验收时跑，和 Claude 写单一一样）；
// 只读的只给 Read/Glob/Grep，能联网的工作方式再加 WebSearch/WebFetch，改文件和跑命令一律拦下
export function workbuddyToolArgs(job) {
  const write = job.mode === 'write';
  const web = !write && WEB_MODES.includes(job.mode) && !DATA_SOURCES.includes(job.source);
  const tools = write ? [...WRITE_TOOLS] : [...READ_TOOLS, ...(web ? WEB_TOOLS : [])];
  return [
    '--tools', tools.join(','),
    '--allowedTools', tools.join(','),
    '--disallowedTools', (write ? DENY_WRITE : DENY_READONLY).join(','),
  ];
}

// 和一个引擎的 buildCommand 分支同形：返回 { cmd, args, stdin, cwd, dropped }。
// job：{ mode, model?, effort?, resumeSession?, source?, cwd }；cfg 是 loadConfig() 的结果，只读 cfg.workbuddy 和 cfg.research。
// options.addDir：只读单可额外访问的目录（中控仓库根，rules 在那里）；出报表、拆任务不加，和 Claude 一样
export function buildWorkbuddyCommand(job, prompt, cfg = {}, platform, { addDir = null } = {}) {
  const wb = cfg && typeof cfg === 'object' && cfg.workbuddy && typeof cfg.workbuddy === 'object' ? cfg.workbuddy : {};
  const cmd = typeof wb.command === 'string' && wb.command.trim() ? wb.command.trim() : WORKBUDDY_COMMAND;
  const model = job.model || (typeof wb.model === 'string' ? wb.model : '');
  const write = job.mode === 'write';
  const rest = ['--output-format', 'stream-json', '--verbose', '--strict-mcp-config'];
  if (wb.disableHooks !== false) rest.push(...WORKBUDDY_NO_HOOKS);
  if (model) rest.push('--model', model);
  if (job.effort && WORKBUDDY_EFFORTS.includes(job.effort)) rest.push('--effort', job.effort);
  rest.push(...workbuddyToolArgs(job));
  // 写单显式 acceptEdits；只读单显式 default——本机 ~/.codebuddy/settings.json 可能配了 permissions.defaultMode=bypassPermissions，
  // 2026-12-27 真 CLI 实测不带 --permission-mode 时 init 报的权限模式就是 bypassPermissions，带上 default 才会压回 default（Read/Glob/Grep 照常可用）
  if (write) rest.push('--permission-mode', 'acceptEdits');
  else rest.push('--permission-mode', 'default');
  if (!write && addDir && !DATA_SOURCES.includes(job.source)) rest.push('--add-dir', addDir);
  if (Number.isInteger(wb.maxTurns) && wb.maxTurns > 0) rest.push('--max-turns', String(wb.maxTurns));
  if (job.resumeSession) rest.push('--resume', String(job.resumeSession));
  const { kept, dropped } = splitWorkbuddyExtra(wb.extraArgs);
  rest.push(...kept);
  const call = prepareModelCall('workbuddy', cmd, rest, prompt, { platform });
  return { ...call, cwd: job.cwd, dropped };
}

// Claude Code 同形的用量字段（input 含缓存写入，cached 是缓存读取，thinking 单列）
function jobUsage(u) {
  return {
    input: (u.input_tokens || 0) + (u.cache_creation_input_tokens || 0),
    cached: u.cache_read_input_tokens ?? null,
    output: u.output_tokens ?? null,
    thinking: u.output_tokens_details?.thinking_tokens ?? u.thinking_tokens ?? null,
  };
}

// 真实 CLI（2.191.6，2026-12-27 真机样本）的时间戳放在 __timestamp，Claude Code 风格的记录才是 timestamp
const rowTime = (row, fallback) => {
  const ts = row.timestamp ?? row.__timestamp;
  return Number.isFinite(ts) ? ts : Number.isFinite(Date.parse(ts)) ? Date.parse(ts) : fallback;
};
// 真实 CLI 的 usage_update 不带顶层 usage：用量和积分配额消耗在 _meta['codebuddy.ai/turnUsage'].delta 里（阶段事件），
// 同一模型调用稍后的 assistant.message.usage 是同一份数字，按消息 id 去重只留一行
const turnUsage = (row) => row?._meta?.['codebuddy.ai/turnUsage'];

// 从运行记录（stream-json，一行一个 JSON）里读结果。格式照官方文档和 2026-12-27 真 CLI 实测：
// 开头 system/init（带 session_id、model），中间 system/status、system/usage_update（阶段事件，不和终态累加）、
// assistant / user（消息和 tool_use / tool_result），最后一条 result（result、is_error、usage，_meta 里有本单 credits）。
// 返回：{ sessionId, model, reply, result, assistant, isError, errors, usage, credits, usageRows, tools, toolErrors, rawLines }
// - reply：优先用 result.result，没有就用最后一段助手正文；都没有是空串
// - isError：result.is_error、result 的 subtype 以 error 开头、或日志里出现 error 行
// - credits：官方 CLI 的积分消耗（result._meta['codebuddy.ai/sessionCost'].total.credits）；拿不到是 null
// - 不是 JSON 的行原样收进 rawLines（诊断用），不当中断
export function parseWorkbuddyStream(text, { fallback = null } = {}) {
  const out = { sessionId: null, model: null, result: '', assistant: '', reply: '', isError: false, errors: [], usage: null, credits: null, usageRows: [], tools: [], toolErrors: 0, rawLines: [] };
  let resultSeen = false;
  let order = 0;
  const usageIndex = new Map();
  const addUsage = (key, row) => {
    if (key && usageIndex.has(key)) { out.usageRows[usageIndex.get(key)] = row; return; }
    if (key) usageIndex.set(key, out.usageRows.length);
    out.usageRows.push(row);
  };
  for (const raw of String(text ?? '').split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    let row;
    try { row = JSON.parse(line); } catch { out.rawLines.push(line); continue; }
    if (!row || typeof row !== 'object' || Array.isArray(row)) { out.rawLines.push(line); continue; }
    order++;
    const t = rowTime(row, fallback);
    if (row.type === 'system' && row.subtype === 'init') {
      if (typeof row.session_id === 'string' && row.session_id) out.sessionId ??= row.session_id;
      if (typeof row.model === 'string' && row.model) out.model ??= row.model;
    } else if (row.type === 'system' && row.subtype === 'usage_update') {
      const turn = turnUsage(row);
      const u = row.usage && typeof row.usage === 'object' ? row.usage : turn?.delta?.usage;
      if (u && typeof u === 'object') addUsage(row._messageId || null, { t, ...jobUsage(u) });
      if (Number.isFinite(turn?.delta?.credits)) out.credits = Math.round(((out.credits ?? 0) + turn.delta.credits) * 1e6) / 1e6;
    } else if (row.type === 'system' && row.subtype === 'error') {
      out.isError = true;
      out.errors.push(String(row.message || row.error || 'system error').slice(0, 500));
    } else if (row.type === 'error') {
      out.isError = true;
      out.errors.push(String(row.message || row.error || 'error').slice(0, 500));
    } else if (row.type === 'assistant') {
      const m = row.message || {};
      const blocks = Array.isArray(m.content) ? m.content : typeof m.content === 'string' ? [{ type: 'text', text: m.content }] : [];
      const textBlocks = blocks.filter((b) => b && b.type === 'text' && typeof b.text === 'string').map((b) => b.text).join('\n').trim();
      if (textBlocks) out.assistant = textBlocks;
      for (const b of blocks) if (b && b.type === 'tool_use') out.tools.push({ id: b.id ?? null, name: b.name || 'tool', ...(b.input !== undefined ? { input: b.input } : {}) });
      if (m.usage && typeof m.usage === 'object') addUsage(m.id || row._messageId || null, { t, ...jobUsage(m.usage) });
    } else if (row.type === 'user') {
      const m = row.message || {};
      const blocks = Array.isArray(m.content) ? m.content : [];
      for (const b of blocks) {
        if (b && b.type === 'tool_result' && b.is_error) {
          out.toolErrors++;
          out.errors.push(`工具返回错误${b.tool_use_id ? '（' + b.tool_use_id + '）' : ''}`.slice(0, 500));
        }
      }
    } else if (row.type === 'result') {
      resultSeen = true;
      if (typeof row.result === 'string') out.result = row.result.trim();
      if (row.is_error) {
        out.isError = true;
        // 真机实测：模型名不存在时 CLI 退出码仍是 0，错误原因只在 result.result 里（如 400 model [...] service info not found）
        const msg = typeof row.result === 'string' ? row.result.trim() : '';
        if (msg && !out.errors.includes(msg.slice(0, 500))) out.errors.push(msg.slice(0, 500));
      }
      if (typeof row.subtype === 'string' && /^error/i.test(row.subtype)) out.isError = true;
      if (typeof row.session_id === 'string' && row.session_id) out.sessionId = out.sessionId || row.session_id;
      if (row.usage && typeof row.usage === 'object') out.usage = jobUsage(row.usage);
      const credits = row._meta?.['codebuddy.ai/sessionCost']?.total?.credits;
      if (Number.isFinite(credits)) out.credits = credits;
    }
  }
  out.reply = (out.result || out.assistant || '').trim();
  if (!resultSeen) out.result = '';
  return out;
}

// 2026-12-27 在 Windows（DESKTOP-FEHB038）用已登录官方账号的 codebuddy 2.191.6 真跑过无头单后的核对结果：
// - 真跑通过：只读单（--permission-mode default + Read/Glob/Grep）、写单（acceptEdits + Edit/Write）、--effort、
//   --resume 续接（同一 session_id 且记得上文）、--add-dir、--strict-mcp-config、--settings disableAllHooks、stream-json 事件与 result 用量/credits
// - 真机未见：额度用完/限流时的报错文案、CLI 是否提供官方登录状态查询（所以 setup 仍把登录态记 unknown）
export const WORKBUDDY_LIMITS = Object.freeze({
  headlessFlagsSeen: ['-p', '--output-format', 'stream-json', '--verbose', '--model', '--effort', '--resume', '--tools', '--allowedTools', '--disallowedTools', '--permission-mode', '--strict-mcp-config', '--settings', '--add-dir', '--max-turns'],
  realVerified: ['login', 'billing-credits', 'read-only-tools', 'permission-mode-default', 'write-acceptEdits', 'add-dir', 'effort', 'resume', 'disableAllHooks'],
  unverified: ['quota-error-shape', 'login-status-probe', 'hooks-roundtrip'],
});