// 验收：在副本里跑一条命令、把结果记进工单（zk-check 和推进器共用），以及读每个项目登记过的验收命令。
//
// 登记、删除、开关只写在 lib/check-switch.mjs 里，这里故意只有读：zk 开头的命令是预先放行的，
// 它们能碰到的代码里不能有任何一处写这张表，不然就能不经过用户同意带进来一条新命令。
import fs from 'node:fs';
import path from 'node:path';
import * as C from './core.mjs';
import { checkEnv, commandAvailable, killTree, modelOptions, spawn } from './platform.mjs';
import { shieldKind, shielded } from './shield.mjs';

const DRAIN_MS = 1000;
const SIGNALS = ['SIGINT', 'SIGTERM', 'SIGHUP'];
export const DEFAULT_TIMEOUT_MIN = 15;
export const checksFile = () => path.join(C.STATE, 'run-checks.json');

// 名字只用来查表。字母、数字、中文开头，后面还能带点、横线、下划线
export const CHECK_NAME_RE = /^[\p{L}\p{N}][\p{L}\p{N}._-]{0,39}$/u;

// 超时（分钟）换成毫秒，填得不对返回 null
export function timeoutMs(minutes) {
  const ms = Number(minutes) * 60000;
  return ms >= 1 && ms <= 2147483647 ? ms : null;
}

const validCommand = (c) => !!c && typeof c === 'object' && CHECK_NAME_RE.test(String(c.name)) &&
  Array.isArray(c.argv) && c.argv.length > 0 && c.argv.every((a) => typeof a === 'string') && !!c.argv[0] && timeoutMs(c.timeoutMin) !== null;

// 一个项目登记过的命令、要不要自动跑（auto）、写代码的能不能自己跑（self）。命令上的 open 是登记成不加保护的。
// 表坏了、没有这个项目、开关不是明明白白的 true，都按「没登记、不自动跑」。自动验收关着时 self 也不算数：它写完必须由我们再验一遍。
// 电脑上没有保护的（kind），还要用户明说过愿意不加保护地跑（bare），不然 self 也不算数
export function projectChecks(project, kind = shieldKind()) {
  const rows = C.readJSON(checksFile())?.projects;
  const row = project && Array.isArray(rows) ? rows.find((r) => r?.project === project) : null;
  const auto = row?.auto === true;
  const self = auto && row.self === true && (kind !== 'none' || row.bare === true);
  return { auto, self, commands: Array.isArray(row?.commands) ? row.commands.filter(validCommand) : [] };
}

// 写代码的自己能跑哪几条，没打开就一条都没有。电脑上有保护的，登记成不加保护的命令不给它跑
export function selfChecks(project, kind = shieldKind()) {
  const { self, commands } = projectChecks(project, kind);
  return self ? commands.filter((c) => kind !== 'mac' || c.open !== true) : [];
}

export const commandText = (argv) => argv.map((a) => (/^[\w./:@=+-]+$/.test(a) ? a : C.shQuote(a))).join(' ');

// 输出里有这些字样，多半是撞上了保护。测试自己也可能印出这几个字，所以只说「可能」
const BLOCKED = /Operation not permitted|EPERM|ENOTFOUND|EAI_AGAIN|Could not resolve host|Network is unreachable/;
export const BLOCKED_NOTE = '没过，可能是被保护拦的：跑测试时不能上网、不能连本机原来就开着的服务、不能改副本外面的东西';

// cwd 是副本。中控网页的端口有两个地方能定：环境变量和设置。这个进程的环境变量不一定和网页那个进程一样，两个都拦
function boxed(argv, cwd) {
  const box = shielded(argv, { copy: cwd, gitDirs: [C.gitCommonDir(cwd)].filter(Boolean), state: C.STATE, port: [process.env.ZK_PORT, C.loadConfig().port || 7788] });
  // 没有这个程序时 sandbox-exec 报的是它自己的退出码，先看一眼，照旧算「跑不起来」
  if (commandAvailable(argv[0], cwd, undefined, { env: box.env })) return box;
  box.clean();
  throw new Error(`找不到命令「${argv[0]}」`);
}

// 返回 { code, tail, interrupted, blocked }，blocked 是没过、又像是被保护拦的。
// cancelled：隔一会儿问一次，返回真就停掉命令，算被打断。onOutput：输出来一段叫一次，拿去数测试，第二个参数是哪一路：stdout 或 stderr
// （Jest 的总数打在标准错误上）。shield：关在保护里跑（lib/shield.mjs），只有 Mac 上能给真。这三样 zk-check 都不传。
// quiet、signal、onStart 只有 lib/check-button.mjs 用：不往自己的标准输出写、马上停、跑起来以后告诉它进程号
export function runCommand(argv, cwd, timeout, { cancelled, onOutput, shield = false, quiet = false, signal, onStart } = {}) {
  return new Promise((resolve) => {
    let tail = '';
    let hit = false;
    const output = (dest, text) => {
      if (!quiet) dest.write(text);
      if (shield) hit ||= BLOCKED.test(tail.slice(-40) + text);
      tail = (tail + text).slice(-4000);
    };
    let done = false;
    let expired = false;
    let exited = false;
    let exitCode = null;
    let child = null;
    let box = null;
    let timer = null;
    let drainTimer = null;
    let forceTimer = null;
    let cancelTimer = null;

    const killChild = () => {
      if (!child?.pid) return;
      try { killTree(child.pid, { force: true }); } catch {}
    };
    const releasePipes = () => {
      try { child?.stdout?.destroy(); } catch {}
      try { child?.stderr?.destroy(); } catch {}
      try { child?.unref(); } catch {}
    };
    const cleanup = () => {
      clearTimeout(timer);
      clearTimeout(drainTimer);
      clearTimeout(forceTimer);
      clearInterval(cancelTimer);
      for (const sig of SIGNALS) process.off(sig, onSignal);
      signal?.removeEventListener('abort', onAbort);
      box?.clean();
    };
    const finish = (code, interrupted = false) => {
      if (done) return;
      done = true;
      cleanup();
      resolve({ code, tail, interrupted, blocked: hit && code !== 0 });
    };
    const onSignal = (sig) => {
      killChild();
      releasePipes();
      const code = sig === 'SIGINT' ? 130 : sig === 'SIGHUP' ? 129 : 143;
      finish(code, true);
    };
    const onAbort = () => onSignal('SIGTERM');
    const failed = (e) => {
      output(process.stderr, '验收命令启动失败：' + e.message + '\n');
      finish(127);
    };

    if (signal?.aborted) return finish(143, true);
    try {
      if (shield) box = boxed(argv, cwd);
      const [cmd, ...args] = box ? box.argv : argv;
      child = spawn(cmd, args, modelOptions({ cwd, env: box ? box.env : checkEnv(), stdio: [shield || quiet ? 'ignore' : 'inherit', 'pipe', 'pipe'], allowBatch: true }));
    } catch (e) {
      return failed(e);
    }

    for (const sig of SIGNALS) process.on(sig, onSignal);
    signal?.addEventListener('abort', onAbort);
    if (cancelled) cancelTimer = setInterval(() => { if (cancelled()) onSignal('SIGTERM'); }, 500);

    timer = setTimeout(() => {
      expired = true;
      output(process.stderr, '\n验收命令超时，已停止。\n');
      killChild();
      forceTimer = setTimeout(() => {
        killChild();
        releasePipes();
        finish(124);
      }, DRAIN_MS);
    }, timeout);

    child.stdout.setEncoding('utf8').on('data', (s) => {
      output(process.stdout, s);
      onOutput?.(s, 'stdout');
    });
    child.stderr.setEncoding('utf8').on('data', (s) => {
      output(process.stderr, s);
      onOutput?.(s, 'stderr');
    });
    child.once('error', failed);
    child.once('exit', (code) => {
      exited = true;
      exitCode = code ?? 1;
      clearTimeout(timer);
      if (done || drainTimer) return;
      drainTimer = setTimeout(() => {
        killChild();
        releasePipes();
        finish(expired ? 124 : exitCode);
      }, DRAIN_MS);
    });
    child.once('close', (code) => {
      if (shield) killChild(); // 它留在后台的进程一起停掉：临时文件夹马上要删，验完以后也不能再有人改副本
      const finalCode = expired ? 124 : (exited ? exitCode : (code ?? 1));
      finish(finalCode);
    });
    if (child.pid) onStart?.(child.pid);
  });
}

export function saveCheck(id, check) {
  C.withLock(C.jobFile(id), () => {
    const current = C.getJob(id);
    current.checks = [...(current.checks || []), check].slice(-20);
    C.saveJob(current);
  });
  return check;
}

// 测试自己建的小仓库留在副本里，后面对着副本的 git 都不敢跑（C.git），整张单就卡住了。所以关在保护里跑完、算指纹之前，
// 把新冒出来的仓库里的 .git 删掉，别的文件留着；跑之前就有的不动。跑之前叫一次，返回的函数跑完再叫，它返回删了哪几个
export function sweeper(dir) {
  const had = new Set(C.nestedRepos(dir, { ignored: true })); // 跑完才没被 .gitignore 盖住的也是早就有的，不能算新的
  const root = fs.realpathSync(dir);
  const gone = [];
  const drop = (name) => {
    const at = path.join(root, name);
    // 路径中间要是换成了快捷方式，删到的就是外面的
    if (fs.realpathSync(at) !== at) return false;
    fs.rmSync(path.join(at, '.git'), { recursive: true, force: true });
    gone.push(`${name}/.git`);
    return true;
  };
  return () => {
    // 外面那层的 .git 删掉以后，套在里面的才看得见，所以要再看一遍。查不了的、删不动的、套得太深的都不在这里报，算指纹时会说
    try {
      for (let round = 0; round < 20; round++) {
        const found = C.nestedRepos(dir).filter((name) => !had.has(name));
        const dropped = found.filter((name) => { try { return drop(name); } catch { return false; } });
        if (!dropped.length) break;
      }
    } catch {}
    return gone;
  };
}

// 命令前后各算一次指纹，返回它改了副本里的哪些文件，没改就是空的。swept 是上面清掉的
export function changedBy(dir, before, after, swept = []) {
  if (before === after) return swept.length ? swept.slice(0, 20) : undefined;
  const diff = C.git(dir, ['-c', 'core.quotepath=false', 'diff', '--name-only', before, after]);
  const files = [...swept, ...(diff.ok ? diff.out.split(/\r?\n/).filter(Boolean) : [])].slice(0, 20);
  return files.length ? files : ['（副本内容有变化）'];
}

// 在这张单的副本里跑一条命令，结果记进工单，返回那条记录。被打断的不记，返回 { interrupted: true, code }
export async function checkCommand(job, argv, timeout, opts) {
  // 命令自己改写了文件时，不能把运行前的结果算到改写后的内容上。
  const tree = C.checkTree(job.worktree);
  const sweep = opts?.shield ? sweeper(job.worktree) : null;
  const start = Date.now();
  const res = await runCommand(argv, job.worktree, timeout, opts);
  const swept = sweep?.(); // 被打断的也要清，副本还要接着用
  if (res.interrupted) return { interrupted: true, code: res.code };
  const changed = changedBy(job.worktree, tree, C.checkTree(job.worktree), swept);
  return saveCheck(job.id, {
    kind: 'run', cmd: commandText(argv), code: res.code, tail: res.tail,
    ms: Date.now() - start, at: C.now(), tree, session: C.currentSession(),
    ...(changed ? { changed } : {}), ...(res.blocked ? { blocked: true } : {}),
  });
}
