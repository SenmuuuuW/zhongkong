// 验收：在副本里跑一条命令、把结果记进工单（zk-check 和推进器共用），以及读每个项目登记过的验收命令。
//
// 登记、删除、开关只写在 lib/zk-check.mjs 里，这里故意只有读：zk 开头的命令是预先放行的，
// 它们能碰到的代码里不能有任何一处写这张表，不然就能不经过用户同意带进来一条新命令。
import path from 'node:path';
import * as C from './core.mjs';
import { checkEnv, killTree, modelOptions, spawn } from './platform.mjs';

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

// 一个项目登记过的命令和要不要自动跑。表坏了、没有这个项目、开关不是明明白白的 true，都按「没登记、不自动跑」
export function projectChecks(project) {
  const rows = C.readJSON(checksFile())?.projects;
  const row = project && Array.isArray(rows) ? rows.find((r) => r?.project === project) : null;
  return { auto: row?.auto === true, commands: Array.isArray(row?.commands) ? row.commands.filter(validCommand) : [] };
}

export const commandText = (argv) => argv.map((a) => (/^[\w./:@=+-]+$/.test(a) ? a : C.shQuote(a))).join(' ');

// cancelled：隔一会儿问一次，返回真就停掉命令，算被打断。onOutput：输出来一段叫一次，拿去数测试，第二个参数是哪一路：stdout 或 stderr
// （Jest 的总数打在标准错误上）。两样都是推进器用，zk-check 不传
export function runCommand(argv, cwd, timeout, { cancelled, onOutput } = {}) {
  return new Promise((resolve) => {
    let tail = '';
    const output = (dest, text) => {
      dest.write(text);
      tail = (tail + text).slice(-4000);
    };
    let done = false;
    let expired = false;
    let exited = false;
    let exitCode = null;
    let child = null;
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
    };
    const finish = (code, interrupted = false) => {
      if (done) return;
      done = true;
      cleanup();
      resolve({ code, tail, interrupted });
    };
    const onSignal = (sig) => {
      killChild();
      releasePipes();
      const code = sig === 'SIGINT' ? 130 : sig === 'SIGHUP' ? 129 : 143;
      finish(code, true);
    };
    const failed = (e) => {
      output(process.stderr, '验收命令启动失败：' + e.message + '\n');
      finish(127);
    };

    try {
      child = spawn(argv[0], argv.slice(1), modelOptions({ cwd, env: checkEnv(), stdio: ['inherit', 'pipe', 'pipe'], allowBatch: true }));
    } catch (e) {
      return failed(e);
    }

    for (const sig of SIGNALS) process.on(sig, onSignal);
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
      const finalCode = expired ? 124 : (exited ? exitCode : (code ?? 1));
      finish(finalCode);
    });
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

// 在这张单的副本里跑一条命令，结果记进工单，返回那条记录。被打断的不记，返回 { interrupted: true, code }
export async function checkCommand(job, argv, timeout, opts) {
  // 命令自己改写了文件时，不能把运行前的结果算到改写后的内容上。
  const tree = C.checkTree(job.worktree);
  const start = Date.now();
  const res = await runCommand(argv, job.worktree, timeout, opts);
  if (res.interrupted) return { interrupted: true, code: res.code };
  let changed;
  const afterTree = C.checkTree(job.worktree);
  if (afterTree !== tree) {
    const diff = C.git(job.worktree, ['-c', 'core.quotepath=false', 'diff', '--name-only', tree, afterTree]);
    const files = diff.ok ? diff.out.split(/\r?\n/).filter(Boolean).slice(0, 20) : [];
    changed = files.length ? files : ['（副本内容有变化）'];
  }
  return saveCheck(job.id, {
    kind: 'run', cmd: commandText(argv), code: res.code, tail: res.tail,
    ms: Date.now() - start, at: C.now(), tree, session: C.currentSession(),
    ...(changed ? { changed } : {}),
  });
}
