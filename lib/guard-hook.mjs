// PreToolUse 每次跑命令都会触发。只加载轻量模块，不启动 git 或整套命令行。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const home = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const state = path.join(home, 'state');

function readJSON(file, fallback = null) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '')); }
  catch { return fallback; }
}

function preview(command) {
  const masked = command
    .replace(/(^|[\s;&|("'`])(echo|printf)\s+(?:[^|;&\n"']|"[^"]*"|'[^']*')+(\|\s*(?:[^\s|;&]*\/)?sudo\b[^|;&\n]*?(?:-[A-Za-z]*S\b|--stdin\b))/g, '$1$2 *** $3')
    .replace(/(<<<\s*)(?:"[^"]*"|'[^']*'|[^\s;&|]+)/g, '$1***')
    .replace(/(\bsshpass\s+(?:-v\s+)?-p\s*)(?:"[^"]*"|'[^']*'|[^\s;&|]+)/g, '$1***')
    .replace(/(\b(?:mysql|mysqldump|mysqladmin|mysqlsh|mariadb)\b[^;&|\n]*?\s+-p)(?:(?:"[^"]*"|'[^']*'|[^\s;&|]+)|(\s+)(?:"[^"]*"|'[^']*'|[^\s;&|-][^\s;&|]*))/g, (_, head, sp) => head + (sp || '') + '***')
    .replace(/(https?:\/\/)[^/\s@]+@/gi, '$1***@')
    .replace(/(\b(?:bearer|basic)\s+)[^\s'"]+/gi, '$1***')
    .replace(/(\s(?:-u|--user)(?:\s*=\s*|\s+))(?:"[^":\s]+:[^"]*"|'[^':\s]+:[^']*'|[^\s:'"]+:[^\s;&|]+)/gi, '$1***')
    .replace(/(\b[A-Za-z0-9_-]*(?:pass|pwd|key)["']?\s*[:=]\s*)(?:"[^"]*"|'[^']*'|[^\s;&|]+)/gi, '$1***')
    .replace(/((?:password|passwd|secret|token|api[_-]?key|access[_-]?key|authorization|cookie)["']?(?:\s*[:=]\s*|\s+))(?:"[^"]*"|'[^']*'|[^\s;&|]+)/gi, '$1***')
    .replace(/\b(?:sk-|gh[pousr]_|github_pat_|npm_)[\w-]+/g, '***');
  return Array.from(masked.replace(/\s+/g, ' ')).slice(0, 120).join('');
}

function decision(engine, reason) {
  if (engine === 'gemini') return { decision: 'force_ask', reason };
  const deny = engine === 'codex' || engine === 'deepseek';
  return { hookSpecificOutput: {
    hookEventName: 'PreToolUse',
    permissionDecision: deny ? 'deny' : 'ask',
    permissionDecisionReason: deny ? reason + '。这一步要用户自己做：把命令告诉用户，请他在终端里跑' : reason,
  } };
}

// 一般从对话记录或 General 下第一层目录就能定位，不能每跑一条命令都读所有项目的设置。
function findProject(Auto, cfg, root, base, active) {
  const top = path.relative(root, base).split(path.sep)[0];
  const name = active || top;
  if (name && !/^[_.]|[\\/]/.test(name) && !Auto.CONTAINER_DIRS.has(name)) {
    const folder = path.join(root, name);
    if (fs.statSync(folder, { throwIfNoEntry: false })?.isDirectory() && !Auto.isIgnoredDir(folder, name, cfg, root)) {
      const link = readJSON(path.join(folder, '.zhongkong.json'))?.link;
      const dir = Auto.realOr(typeof link === 'string' && path.isAbsolute(link) ? link : folder);
      if (active || Auto.isInsideOrSame(dir, base)) return { name, dir };
    }
    const registered = active && Auto.readRegistry(state).find((p) => p.name === active);
    if (registered && !Auto.isIgnoredDir(registered.dir, active, cfg, root)) return { name, dir: Auto.realOr(registered.dir) };
  }
  // 其他根目录、自动接入、外部链接和嵌套路径沿用项目发现规则。
  const projects = Auto.discoverProjects({ cfg, root, stateDir: state, projectMeta: '.zhongkong.json', readJSON });
  let match;
  for (const p of projects) {
    if (p.missing) continue;
    const dir = Auto.realOr(p.dir);
    if (active ? p.name === active || dir === active : Auto.isInsideOrSame(dir, base) && (!match || dir.length > match.dir.length)) {
      match = { name: p.name, dir };
    }
  }
  return match;
}

async function run() {
  if (['ZK_JOB', 'ZK_MEETING', 'ZK_BACKGROUND'].some((key) => key in process.env)) return;
  const engine = process.argv[3];
  if (process.argv[2] !== '--engine' || !['claude', 'gemini', 'codex', 'deepseek'].includes(engine)) return;
  const [{ lightConfig, lightMainEngine }, Auto] = await Promise.all([import('./global-hook.mjs'), import('./auto-project.mjs')]);
  const root = Auto.deriveRoot(home);
  const cfg = lightConfig(root);
  if (cfg.guard.enabled === false || lightMainEngine() !== engine) return;

  const input = JSON.parse(fs.readFileSync(0, 'utf8'));
  const args = engine === 'gemini' ? input.toolCall?.args : input.tool_input;
  const tool = input.tool_name || input.toolCall?.name;
  if (tool && !/^(?:bash|powershell|shell|shell_command|exec_command|run_command)$/i.test(tool)) return;
  let command = engine === 'gemini' ? args?.CommandLine : args?.command ?? args?.cmd;
  if (Array.isArray(command)) {
    command = command.map((s) => /^[\w./:=+-]+$/.test(s) ? s : "'" + s.replace(/'/g, "'\\''") + "'").join(' ');
  }
  if (typeof command !== 'string' || !command.trim()) return;
  const session = String(input.session_id || input.thread_id || input.conversationId || input.conversation_id || '').replace(/[^\w-]/g, '');
  const [{ statePath }, { risky }] = await Promise.all([import('./platform.mjs'), import('./guard.mjs')]);
  const previous = session && readJSON(statePath(path.join(state, 'sessions'), session, '.json'));
  const workspace = (engine === 'claude' && process.env.CLAUDE_PROJECT_DIR) || input.workspacePaths?.[0] || input.cwd || process.cwd();
  const base = Auto.realOr(workspace);
  const match = findProject(Auto, cfg, root, base, previous?.project || process.env.ZK_PROJECT);
  if (!match) return;
  const { name, dir: project } = match;
  const cwd = Auto.realOr(path.resolve(input.cwd || base, args.Cwd || args.cwd || args.workdir || '.'));
  const hit = risky(command, { cwd, project, home: Auto.realOr(os.homedir()), platform: process.platform });
  if (!hit) return;
  const action = engine === 'codex' || engine === 'deepseek' ? 'deny' : 'ask';
  const shown = preview(command);
  const event = {
    t: Date.now(), event: 'guard', engine, project: name, session: session || null, action,
    command: shown, ...hit,
    text: (action === 'deny' ? '已拦下' : '已请求确认') + '：' + shown + '（' + hit.reason + '）',
  };
  fs.mkdirSync(state, { recursive: true });
  fs.appendFileSync(path.join(state, 'events.jsonl'), JSON.stringify(event) + '\n');
  fs.writeSync(1, JSON.stringify(decision(engine, hit.reason)) + '\n');
}

// 包括读输入、加载规则和写动态失败。钩子自己出错不改变命令的权限。
try { await run(); } catch {}
