// 独立入口。zk 本身会被默认放行，不能从它转到这里执行命令。
// 登记、删除、开关自动验收也只在这里：写那张表的代码不放进 zk 能引用的文件，理由见 lib/run-checks.mjs 开头。
import fs from 'node:fs';
import * as C from './core.mjs';
import { CHECK_NAME_RE, DEFAULT_TIMEOUT_MIN, checkCommand, checksFile, commandText, projectChecks, saveCheck, timeoutMs } from './run-checks.mjs';

const usage = '用法：zk-check <单号> [--timeout 分钟] [--] <命令> [参数…]\n      zk-check <单号> --seen "看了什么、结论"';
const tableUsage = [
  '登记给 zk run 自动跑的验收命令（记在当前项目，要记到别的项目加 --project 项目名或目录）：',
  '      zk-check --allow <名字> [--timeout 分钟] [--] <程序> [参数…]   登记一条，重名的换掉',
  '      zk-check --disallow <名字>                                     删掉一条',
  '      zk-check --auto on|off                                         这个项目要不要自动跑，默认不跑',
  '      zk-check --list                                                看登记了哪些',
].join('\n');
const TIMEOUT_ERROR = '--timeout 要填有效的正数，单位是分钟。';

function parse(args) {
  const [id, ...rest] = args;
  if (rest[0] === '--seen') {
    if (rest.length === 2 && rest[1].trim()) return { id, kind: 'seen', note: rest[1].trim() };
    throw new Error(usage);
  }
  if (rest[0]?.startsWith('--seen=')) {
    const note = rest[0].slice(7).trim();
    if (rest.length === 1 && note) return { id, kind: 'seen', note };
    throw new Error(usage);
  }
  let minutes = DEFAULT_TIMEOUT_MIN;
  if (rest[0] === '--timeout') {
    if (rest.length < 2) throw new Error(TIMEOUT_ERROR);
    minutes = Number(rest.splice(0, 2)[1]);
  } else if (rest[0]?.startsWith('--timeout=')) {
    minutes = Number(rest.shift().slice(10));
  }
  const timeout = timeoutMs(minutes);
  if (timeout === null) throw new Error(TIMEOUT_ERROR);
  if (rest[0] === '--') rest.shift();
  else if (rest[0]?.startsWith('--')) throw new Error(usage);
  if (!rest[0]) throw new Error(usage);
  return { id, kind: 'run', argv: rest, timeout };
}

// 选项都写在命令前面，先后不限；「--」可以省（PowerShell 会把它吃掉）。lib/guard.mjs 按同样的读法找里面的真命令，改这里要一起改
function parseTable(args) {
  const opts = {};
  let i = 0;
  for (; i < args.length && args[i].startsWith('--'); i++) {
    if (args[i] === '--') { i++; break; }
    const eq = args[i].indexOf('=');
    const key = args[i].slice(2, eq < 0 ? undefined : eq);
    if (!['allow', 'disallow', 'auto', 'list', 'project', 'timeout'].includes(key) || Object.hasOwn(opts, key)) throw new Error(tableUsage);
    if (key === 'list') opts.list = true;
    else opts[key] = eq < 0 ? args[++i] : args[i].slice(eq + 1);
    if (opts[key] === undefined) throw new Error(tableUsage);
  }
  const argv = args.slice(i);
  const actions = ['allow', 'disallow', 'auto', 'list'].filter((k) => k in opts);
  if (actions.length !== 1 || (actions[0] === 'allow' ? !argv[0] : argv.length || 'timeout' in opts)) throw new Error(tableUsage);
  return { action: actions[0], opts, argv };
}

function changeTable(project, change) {
  C.ensureDirs();
  const file = checksFile();
  return C.withLock(file, () => {
    const data = fs.existsSync(file) ? C.readJSON(file) : { v: 1, projects: [] };
    if (!Array.isArray(data?.projects)) throw new Error(`验收命令表读不懂，没有改动：${file}`);
    let row = data.projects.find((r) => r?.project === project);
    if (!row) data.projects.push(row = { project, auto: false, commands: [] });
    if (!Array.isArray(row.commands)) row.commands = [];
    const result = change(row);
    C.writeJSON(file, data);
    return result;
  }, { busy: '验收命令表正忙，稍后再试' });
}

const autoText = (auto) => (auto ? '自动验收：开着，zk run 走完一局会自己跑点到名的命令，循环是每一轮写完都跑。'
  : '自动验收：关着，zk run 不会自己跑命令。要打开就运行 zk-check --auto on。');

async function table(args) {
  const { action, opts, argv } = parseTable(args);
  const { callerProject, resolveProjectRef } = await import('./zk.mjs');
  const project = 'project' in opts ? resolveProjectRef(opts.project) : callerProject();
  if (!project) {
    throw new Error('project' in opts ? `认不出项目「${opts.project.trim() || '（空）'}」。请填已接上的项目名或目录。`
      : '不在已接上的项目里。进项目目录再运行，或者加 --project <项目名或目录>。');
  }
  const name = opts.allow ?? opts.disallow;
  if (name !== undefined && !CHECK_NAME_RE.test(name)) throw new Error('名字用字母、数字或中文开头，最多 40 个字，中间可以有点、横线和下划线。');

  if (action === 'allow') {
    const timeoutMin = 'timeout' in opts ? Number(opts.timeout) : DEFAULT_TIMEOUT_MIN;
    if (timeoutMs(timeoutMin) === null) throw new Error(TIMEOUT_ERROR);
    const { old, auto } = changeTable(project, (row) => {
      const at = row.commands.findIndex((c) => c?.name === name);
      const next = { name, argv, timeoutMin, at: C.now() };
      const old = at < 0 ? null : row.commands.splice(at, 1, next)[0];
      if (at < 0) row.commands.push(next);
      return { old, auto: row.auto === true };
    });
    console.log(`已登记到「${project}」：${name} = ${commandText(argv)}（最多跑 ${timeoutMin} 分钟）`);
    if (old) console.log(`换掉了原来的「${name}」：${Array.isArray(old.argv) ? commandText(old.argv.map(String)) : '（读不懂）'}`);
    console.log(autoText(auto));
  } else if (action === 'disallow') {
    changeTable(project, (row) => {
      const at = row.commands.findIndex((c) => c?.name === name);
      if (at < 0) throw new Error(`「${project}」没登记过「${name}」。zk-check --list 看登记了哪些。`);
      row.commands.splice(at, 1);
    });
    console.log(`已从「${project}」删掉「${name}」。`);
  } else if (action === 'auto') {
    if (!['on', 'off'].includes(opts.auto)) throw new Error('--auto 后面写 on 或 off。');
    changeTable(project, (row) => { row.auto = opts.auto === 'on'; });
    console.log(`「${project}」的${autoText(opts.auto === 'on')}`);
  } else {
    const { auto, commands } = projectChecks(project);
    console.log(`「${project}」登记的验收命令${commands.length ? '：' : '还没有。'}`);
    for (const c of commands) console.log(`  ${c.name} = ${commandText(c.argv)}（最多跑 ${c.timeoutMin} 分钟）`);
    console.log(autoText(auto));
  }
}

async function main() {
  const args = process.argv.slice(2);
  const forTable = /^--(allow|disallow|auto|list|project|timeout)(=|$)/.test(args[0] || '');
  if ('ZK_JOB' in process.env) {
    throw new Error(forTable ? '外派任务里不能登记验收命令，也不能开关自动验收。需要的话写进交回，由' + C.mainRoleName() + '来做。'
      : '外派任务不能给自己验收，请交回后由' + C.mainRoleName() + '验收。');
  }
  if (forTable) return table(args);
  if (!args[0] || args[0].startsWith('-')) throw new Error(usage + '\n' + tableUsage);
  const { id, kind, note, argv, timeout } = parse(args);
  const job = C.getJob(id);
  if (!job) throw new Error('找不到工单 ' + id);
  if (job.mode !== 'write' || !job.worktree || job.outcome) throw new Error('只能验收还没采纳或放弃的写代码单。');
  if (['running', 'queued'].includes(job.status) || C.waitingNetworkRetry(job) || C.busyJob(job)) {
    throw new Error('这个副本还有工单在跑或排队，请等交回后再验收。');
  }
  if (kind === 'seen') {
    const start = Date.now();
    const tree = C.checkTree(job.worktree);
    saveCheck(id, { kind, note, code: 0, tail: '', ms: Date.now() - start, at: C.now(), tree, session: C.currentSession() });
    console.log('已记下人工核对。');
    return;
  }
  const check = await checkCommand(job, argv, timeout);
  if (check.interrupted) {
    process.exitCode = check.code;
  } else if (check.changed && check.code === 0) {
    console.error(`改动的文件：${check.changed.join('、')}`);
    console.error('这次检查改动了副本，不算数：把产物删掉或加进 .gitignore，再验一次');
    process.exitCode = 3;
  } else {
    process.exitCode = check.code;
  }
}

main().catch((e) => {
  console.error(e.message);
  process.exitCode = 1;
});
