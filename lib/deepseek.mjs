// DeepSeek Harness 的 headless 入口。密钥由 dsh 自己取，中控只在内存里用它遮掉输出中的密钥。
import fs from 'node:fs';
import path from 'node:path';
import { parseEnv } from 'node:util';
import { commandAvailable, modelEnv, platformName, samePath, userHome } from './platform.mjs';

export const INSTALL_URL = 'https://github.com/deepseek-ai/deepseek-harness';
export const INSTALL_HINT = '装好打开它一次，在它的菜单里注册 dsh 命令，再回来点重新检查';
export const LOGIN_HINT = '请在 DeepSeek Harness 登录，或把 DEEPSEEK_API_KEY 写进 ~/.dsh/.env 后重新检查';

export function inOrder(mode, cfg) {
  const order = mode === 'write' ? cfg.failover?.writeOrder : cfg.failover?.order;
  return Array.isArray(order) && order.includes('deepseek');
}

const dshHome = (cwd = process.cwd()) => process.env.DSH_HOME ? path.resolve(cwd, process.env.DSH_HOME) : path.join(userHome(), '.dsh');

function fileKey(dir) {
  try {
    return parseEnv(fs.readFileSync(path.join(dir, '.env'), 'utf8')).DEEPSEEK_API_KEY || '';
  } catch { return ''; }
}

export function loginSource(home = dshHome(), apiKey = process.env.DEEPSEEK_API_KEY || fileKey(home)) {
  if (apiKey) return 'api';
  return fs.existsSync(path.join(home, '.credentials.yaml')) ? 'account' : null;
}

export function installed(command, cwd = process.cwd()) {
  try {
    return commandAvailable(command, cwd, process.platform, { allowBatch: platformName() === 'win', env: modelEnv() });
  } catch { return false; }
}

export function environment(source = process.env) {
  const env = modelEnv({ ...source });
  for (const key of Object.keys(env)) {
    if ((platformName() === 'win' ? key.toUpperCase() : key) === 'DEEPSEEK_API_KEY' && env[key] === '') delete env[key];
  }
  return env;
}

// 一次启动只读一次，先替换长的，免得短的恰好是它的前缀。
function redactor(values) {
  const variants = new Set();
  for (const key of values) {
    if (!key || [...key].length < 8) continue;
    variants.add(key);
    variants.add(JSON.stringify(key).slice(1, -1)); // 标准输出是 JSON，标准错误也可能是纯文本。
  }
  const keys = [...variants].sort((a, b) => b.length - a.length);
  return (line) => {
    for (const key of keys) line = line.replaceAll(key, '[已隐藏]');
    return line;
  };
}

export function validateModel(model, effort) {
  for (const [name, value] of [['模型名', model], ['思考档位', effort]]) {
    if (typeof value !== 'string' || !/^[a-zA-Z0-9._/-]+$/.test(value)) {
      throw new Error(`DeepSeek Harness 的${name}只能包含字母、数字、点、横线、下划线和斜杠`);
    }
  }
  if (!['low', 'high', 'max'].includes(effort)) throw new Error('DeepSeek Harness 的思考档位只能是 low、high 或 max');
}

function extraArgs(extra) {
  const list = Array.isArray(extra) ? extra.map(String) : [];
  const kept = [];
  for (let i = 0; i < list.length; i++) {
    const arg = list[i];
    if (!/^--(?:permission-mode|approval-policy|patch|profile|session-id|add-dir|from-default-profile)(?:=|$)/.test(arg)) kept.push(arg);
    else if (!arg.includes('=') && list[i + 1] && !list[i + 1].startsWith('-')) i++;
  }
  return kept;
}

export function command(block, { model, effort, mode, sessionId, patch, prompt, cwd = process.cwd() }) {
  validateModel(model, effort);
  const home = dshHome(cwd);
  const homeKey = fileKey(home);
  const envKey = process.env.DEEPSEEK_API_KEY;
  const redact = redactor([envKey, homeKey, samePath(cwd, home) ? null : fileKey(cwd)]);
  const yaml = [
    '- id: agent-default-model',
    '  config:',
    '    provider: deepseek-official',
    '    model: ' + model,
    '    reasoningEffort: ' + effort,
  ];
  if (loginSource(home, envKey || homeKey) === 'account') {
    for (const id of ['credentials', 'authorization', 'deepseek-account']) yaml.push('- id: ' + id, '  disabled: false');
  }
  fs.writeFileSync(patch, yaml.join('\n') + '\n');
  const args = ['--profile', 'headless', '--patch', patch, '--json', '--permission-mode',
    mode === 'write' ? 'workspace-write' : 'read-only', '--approval-policy', 'never'];
  if (sessionId) args.push('--session-id', sessionId);
  return { cmd: block.command, args: [...args, ...extraArgs(block.extraArgs), '-'], stdin: prompt, redact };
}

export function errorMessage(row) {
  if (row?.type === 'error') return row.message || 'DeepSeek Harness 启动失败';
  if (row?.type !== 'final' || row.reason?.kind === 'completed') return '';
  const { code, message } = row.reason?.error || {};
  return [code, message, code === 'MISSING_CREDENTIAL' && LOGIN_HINT].filter(Boolean).join(' · ')
    || 'DeepSeek Harness 未完成任务' + (row.reason?.kind ? '（' + row.reason.kind + '）' : '');
}
