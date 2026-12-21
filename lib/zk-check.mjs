// 独立入口。zk 本身会被默认放行，不能从它转到这里执行命令。
import * as C from './core.mjs';
import { killTree, modelOptions, spawn } from './platform.mjs';

const usage = '用法：zk-check <单号> [--timeout 分钟] [--] <命令> [参数…]\n      zk-check <单号> --seen "看了什么、结论"';
const DRAIN_MS = 1000;
const SIGNALS = ['SIGINT', 'SIGTERM', 'SIGHUP'];

function parse(args) {
  const [id, ...rest] = args;
  if (!id || id.startsWith('-')) throw new Error(usage);
  if (rest[0] === '--seen') {
    if (rest.length === 2 && rest[1].trim()) return { id, kind: 'seen', note: rest[1].trim() };
    throw new Error(usage);
  }
  if (rest[0]?.startsWith('--seen=')) {
    const note = rest[0].slice(7).trim();
    if (rest.length === 1 && note) return { id, kind: 'seen', note };
    throw new Error(usage);
  }
  let minutes = 15;
  if (rest[0] === '--timeout') {
    if (rest.length < 2) throw new Error('--timeout 要填有效的正数，单位是分钟。');
    minutes = Number(rest.splice(0, 2)[1]);
  } else if (rest[0]?.startsWith('--timeout=')) {
    minutes = Number(rest.shift().slice(10));
  }
  const timeout = minutes * 60000;
  if (!(timeout >= 1 && timeout <= 2147483647)) throw new Error('--timeout 要填有效的正数，单位是分钟。');
  if (rest[0] === '--') rest.shift();
  else if (rest[0]?.startsWith('--')) throw new Error(usage);
  if (!rest[0]) throw new Error(usage);
  return { id, kind: 'run', argv: rest, timeout };
}

function run(argv, cwd, timeout) {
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
      child = spawn(argv[0], argv.slice(1), modelOptions({ cwd, stdio: ['inherit', 'pipe', 'pipe'], allowBatch: true }));
    } catch (e) {
      return failed(e);
    }

    for (const sig of SIGNALS) process.on(sig, onSignal);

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

    child.stdout.setEncoding('utf8').on('data', (s) => output(process.stdout, s));
    child.stderr.setEncoding('utf8').on('data', (s) => output(process.stderr, s));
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

async function main() {
  if ('ZK_JOB' in process.env) throw new Error('外派任务不能给自己验收，请交回后由' + C.mainRoleName() + '验收。');
  const { id, kind, note, argv, timeout } = parse(process.argv.slice(2));
  const job = C.getJob(id);
  if (!job) throw new Error('找不到工单 ' + id);
  if (job.mode !== 'write' || !job.worktree || job.outcome) throw new Error('只能验收还没采纳或放弃的写代码单。');
  if (['running', 'queued'].includes(job.status) || C.waitingNetworkRetry(job) || C.busyJob(job)) {
    throw new Error('这个副本还有工单在跑或排队，请等交回后再验收。');
  }
  // 命令自己改写了文件时，不能把运行前的结果算到改写后的内容上。
  const tree = C.checkTree(job.worktree);
  const start = Date.now();
  let result;
  let changed;
  if (kind === 'seen') {
    result = { note, code: 0, tail: '' };
  } else {
    const res = await run(argv, job.worktree, timeout);
    if (res.interrupted) {
      process.exitCode = res.code;
      return;
    }
    const afterTree = C.checkTree(job.worktree);
    if (afterTree !== tree) {
      const diff = C.git(job.worktree, ['-c', 'core.quotepath=false', 'diff', '--name-only', tree, afterTree]);
      const files = diff.ok ? diff.out.split(/\r?\n/).filter(Boolean).slice(0, 20) : [];
      changed = files.length ? files : ['（副本内容有变化）'];
    }
    result = {
      cmd: argv.map((a) => /^[\w./:@=+-]+$/.test(a) ? a : C.shQuote(a)).join(' '),
      code: res.code,
      tail: res.tail,
    };
  }
  const check = {
    kind, ...result, ms: Date.now() - start, at: C.now(), tree, session: C.currentSession(),
    ...(changed ? { changed } : {}),
  };
  C.withLock(C.jobFile(id), () => {
    const current = C.getJob(id);
    current.checks = [...(current.checks || []), check].slice(-20);
    C.saveJob(current);
  });
  if (changed && check.code === 0) {
    console.error(`改动的文件：${changed.join('、')}`);
    console.error('这次检查改动了副本，不算数：把产物删掉或加进 .gitignore，再验一次');
    process.exitCode = 3;
  } else {
    if (kind === 'seen') console.log('已记下人工核对。');
    process.exitCode = check.code;
  }
}

main().catch((e) => {
  console.error(e.message);
  process.exitCode = 1;
});
