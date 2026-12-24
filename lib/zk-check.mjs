// 独立入口。zk 本身会被默认放行，不能从它转到这里执行命令。
// 登记命令、换命令也只在这里：写那张表的代码（lib/check-switch.mjs）不放进 zk 能引用的文件，理由见 lib/run-checks.mjs 开头。
import * as C from './core.mjs';
import { NO_SHIELD, NoShieldError, changeTable, switchSelf } from './check-switch.mjs';
import { CHECK_NAME_RE, DEFAULT_TIMEOUT_MIN, checkCommand, commandText, projectChecks, saveCheck, timeoutMs } from './run-checks.mjs';
import { shieldKind } from './shield.mjs';

const usage = '用法：zk-check <单号> [--timeout 分钟] [--] <命令> [参数…]\n      zk-check <单号> --seen "看了什么、结论"';
const tableUsage = [
  '登记给 zk run 自动跑的验收命令（记在当前项目，要记到别的项目加 --project 项目名或目录）：',
  '      zk-check --allow <名字> [--timeout 分钟] [--] <程序> [参数…]   登记一条，重名的换掉',
  '      zk-check --allow <名字> --unprotected [--] <程序> [参数…]      登记成不加保护的：要上网、要用副本外面的东西（比如本机的数据库）才这样登记',
  '      zk-check --disallow <名字>                                     删掉一条',
  '      zk-check --auto on|off                                         这个项目要不要自动跑，默认不跑',
  '      zk-check --self on|off                                         写代码的能不能自己跑登记过的命令，默认不能',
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
    if (!['allow', 'disallow', 'auto', 'self', 'list', 'project', 'timeout', 'unprotected'].includes(key) || Object.hasOwn(opts, key)) throw new Error(tableUsage);
    if (key === 'list') opts.list = true;
    else if (key === 'unprotected') opts.unprotected = eq < 0 || undefined; // 不带值：写成 --unprotected=off 的算写错，不能当成要不加保护
    else opts[key] = eq < 0 ? args[++i] : args[i].slice(eq + 1);
    if (opts[key] === undefined) throw new Error(tableUsage);
  }
  const argv = args.slice(i);
  const actions = ['allow', 'disallow', 'auto', 'self', 'list'].filter((k) => k in opts);
  if (actions.length !== 1 || (actions[0] === 'allow' ? !argv[0] : argv.length || 'timeout' in opts)) throw new Error(tableUsage);
  if ('unprotected' in opts && !['allow', 'self'].includes(actions[0])) throw new Error(tableUsage);
  return { action: actions[0], opts, argv };
}

const autoText = (auto) => (auto ? '自动验收：开着，zk run 走完一局会自己跑点到名的命令，循环是每一轮写完都跑。'
  : '自动验收：关着，zk run 不会自己跑命令。要打开就运行 zk-check --auto on。');
const selfText = (self) => (self ? '写代码的自己跑测试：开着，zk run、zk match 里用 Claude Code 写的，能自己跑登记过的命令，一张单最多 10 次。写完照样由我们再验一遍。'
  : '写代码的自己跑测试：关着。要打开就运行 zk-check --self on。');
const OPEN_TEXT = {
  mac: '这一条不加保护：自动验收会直接在你电脑上跑它，能动你的文件、能上网。写代码的自己跑不了这一条。',
  none: '这一条登记成不加保护的。这台电脑本来就没有保护，跑起来没有区别。',
};
const limits = ({ timeoutMin, open }) => `（最多跑 ${timeoutMin} 分钟${open === true ? '，不加保护' : ''}）`;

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
    // 加不加保护照这次写的来，不沿用重名的那条
    const next = { name, argv, timeoutMin, at: C.now(), ...(opts.unprotected ? { open: true } : {}) };
    const { old, auto } = changeTable(project, (row) => {
      const at = row.commands.findIndex((c) => c?.name === name);
      const old = at < 0 ? null : row.commands.splice(at, 1, next)[0];
      if (at < 0) row.commands.push(next);
      return { old, auto: row.auto === true };
    });
    console.log(`已登记到「${project}」：${name} = ${commandText(argv)}${limits(next)}`);
    if (old) console.log(`换掉了原来的「${name}」：${Array.isArray(old.argv) ? commandText(old.argv.map(String)) : '（读不懂）'}${old.open === true ? '（不加保护）' : ''}`);
    if (next.open) console.log(OPEN_TEXT[shieldKind()]);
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
    const had = projectChecks(project).self;
    changeTable(project, (row) => { row.auto = opts.auto === 'on'; });
    console.log(`「${project}」的${autoText(opts.auto === 'on')}`);
    if (projectChecks(project).self) console.log(selfText(true));
    else if (had) console.log('写代码的自己跑测试：跟着停了，自动验收打开以后才又算数。');
  } else if (action === 'self') {
    if (!['on', 'off'].includes(opts.self)) throw new Error('--self 后面写 on 或 off。');
    const on = opts.self === 'on';
    try {
      switchSelf(project, on, { unprotected: opts.unprotected });
    } catch (e) {
      throw e instanceof NoShieldError ? new Error(`没有打开。${e.message}\n愿意这样就再带上 --unprotected：zk-check --self on --unprotected`) : e;
    }
    console.log(`「${project}」的${selfText(on)}`);
    if (!on) return;
    console.log('自动验收也一起打开了。');
    if (shieldKind() === 'none') console.log(NO_SHIELD);
    if (!projectChecks(project).commands.length) console.log('还没登记过命令，现在没有能跑的。先登记：zk-check --allow <名字> -- <命令>');
  } else {
    const { auto, self, commands } = projectChecks(project);
    console.log(`「${project}」登记的验收命令${commands.length ? '：' : '还没有。'}`);
    for (const c of commands) console.log(`  ${c.name} = ${commandText(c.argv)}${limits(c)}`);
    console.log(autoText(auto));
    console.log(selfText(self));
    console.log(shieldKind() === 'mac' ? '保护：有，自动验收和它自己跑测试都关在里面跑，登记成不加保护的除外。' : '保护：这台电脑上没有，命令会直接在你电脑上跑。');
  }
}

async function main() {
  const args = process.argv.slice(2);
  const forTable = /^--(allow|disallow|auto|self|list|project|timeout|unprotected)(=|$)/.test(args[0] || '');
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
