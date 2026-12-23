// 一局的记录：state/runs/<局号>.json。这里只管读写和判断，不派活（派活在 lib/formation-run.mjs）。
//
// 局：v 格式版本、id、formation 阵型、kind（现在只有 real）、project、taskId、session、repo、dir（派活时给的目录）、
//   seats（每个位置是哪个职位、临时换哪家）、task 派活单全文、files 允许改的范围、checks 验收命令的名字、maxTokens、
//   sealed（重放开的局才有：派出的单只打得开自己的工作目录和要审的改动）、
//   status、reason、stopRequested、pid（正在走这一局的进程）、launches / launchedAt（拉起过几次、最近一次）、
//   started、ended、worktree、start 起点版本、steps、receipt 验收单、settled（任务状态和待处理已经收尾）
// 步：step 第几步、seat 位置、jobId 预定单号、state、last 这一步最后那张单（中途换过人、重试过时和 jobId 不同）、
//   tree 结束时的副本指纹、note 跳过或失败的原因。
//   循环的一步就是一轮，另有：from 从第几轮的内容接着改（第 1 轮没有）、
//   checks 这一轮每条验收命令的结果 [{ name, state, note, cmd, code, changed 命令自己改了哪些文件,
//   tests { total, ran 真的跑了几条, failed, names }，认不出来是 null, tail 输出的最后一段 }]
//   （没跑就没有这一项：没走到、内容和验过的一样）、barred 动了原有测试、测试的配置，或者测试变少了，写着原因，有它就不能算最好的一轮、
//   redo 测试变少是因为代码写坏了（命令没过），还能再来一轮
// 花费不存，要看时用 lib/ledger.mjs 的 runCost 现算。蜂群的分身也不存，从主将那张单的运行记录里现读（lib/history.mjs 的 jobClones）。
// 心跳另存 state/runs/<局号>.beat：{ pid, t }，走这一局的进程隔一会儿写一次，走完删掉。
import fs from 'node:fs';
import path from 'node:path';
import * as C from './core.mjs';
import { processCommandLine, statePath } from './platform.mjs';

export const RUN_VERSION = 1;
export const RUN_ID_RE = /^run-\d{4}-\d{6}-[0-9a-f]{4}$/;
export const isRunId = (id) => typeof id === 'string' && RUN_ID_RE.test(id);

// 阵型：一步步做什么。任务上选「怎么做」（core.mjs）和推进器（formation-run.mjs）都以这份为准。
// 循环的一步就是一轮，最多几轮看这里有几步。蜂群只有一步：主将带着自己的分身一起写
export const FORMATIONS = { 单挑: ['write'], 写审改: ['write', 'review', 'fix'], 循环: ['write', 'again', 'again', 'again'], 蜂群: ['lead'] };
// 没点名时谁来写、谁来审（职位编号）。zk run 先看任务的负责人，他不写代码才用这里的；「阵型」页台上还没挑任务，先按这一份站
export const DEFAULT_SEATS = { writer: 'backend', reviewer: 'reviewer' };

// core.mjs 也引用这个文件，路径要用的时候再算，不能在这里直接取 C.STATE
const runsDir = () => path.join(C.STATE, 'runs');
export const runFile = (id) => statePath(runsDir(), id, '.json');
export const runLog = (id) => statePath(runsDir(), id, '.log');
const beatFile = (id) => statePath(runsDir(), id, '.beat');

const setting = (key, fallback) => {
  const n = Number(C.loadConfig().formations?.[key]);
  return n > 0 ? n : fallback;
};
// 隔多久看一眼、隔多久记一次心跳。心跳不能比 BEAT_STALE_MS 还稀
export const pollMs = () => setting('pollMs', 500);
export const beatMs = () => Math.min(setting('beatMs', 10000), 20000);
const BEAT_STALE_MS = 60000;
// 蜂群里主将同时最多带几个分身。config.json 能手改，填得不对就按 3 个
export function cloneLimit() {
  const n = C.loadConfig().formations?.clones;
  return Number.isInteger(n) && n >= 2 && n <= 5 ? n : 3;
}

const BUSY = { busy: '这一局的记录正忙，稍后再试' };

export function getRun(id) {
  return isRunId(id) ? C.readJSON(runFile(id)) : null;
}

// 要拿它办事的（等、停、收下、看验收单）用这个。文件在、只是这会儿读不出来，多半是别的进程正在写（Windows 上常见），等一下再读
export async function readRun(id) {
  for (let i = 0; ; i++) {
    const run = getRun(id);
    if (run || i === 5 || !isRunId(id) || !fs.existsSync(runFile(id))) return run;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
}

export function createRun(fields) {
  const run = { v: RUN_VERSION, id: C.newId('run'), kind: 'real', status: 'running', started: C.now(), ...fields };
  C.withLock(runFile(run.id), () => C.writeJSON(runFile(run.id), run), BUSY);
  return run;
}

// change：要改的字段，或者一个函数（拿到现在的记录，返回要改的字段；返回空就不改、整个返回 null）
export function updateRun(id, change) {
  return C.withLock(runFile(id), () => {
    const run = getRun(id);
    if (!run) throw new Error(`找不到这一局 ${id}`);
    const patch = typeof change === 'function' ? change(run) : change;
    if (!patch) return null;
    const next = { ...run, ...patch };
    C.writeJSON(runFile(id), next);
    return next;
  }, BUSY);
}

// 第 1 步没派出去、什么都没留下的局：记录收掉
export function removeRun(id) {
  C.withLock(runFile(id), () => fs.rmSync(runFile(id), { force: true }), BUSY);
  clearBeat(id);
}

// 新的在前
export function readRuns() {
  let names = [];
  try { names = fs.readdirSync(runsDir()); } catch {}
  return names.filter((f) => f.endsWith('.json') && isRunId(f.slice(0, -5))).map((f) => getRun(f.slice(0, -5))).filter(Boolean)
    .sort((a, b) => String(b.started).localeCompare(String(a.started)));
}

// 还要有人往下走：没走完的，或者走完了但任务状态、待处理还没收尾的
export const unfinished = (run) => !!run && (run.status === 'running' || !run.settled);

// 记一次心跳。单独一个文件：不用抢局的锁，别人读局的时候也不会撞上正在写。少记一次没关系，旧了会去核对命令行
export function beat(id) {
  try { C.writeJSON(beatFile(id), { pid: process.pid, t: Date.now() }); } catch {}
}
export function clearBeat(id) {
  try { fs.rmSync(beatFile(id), { force: true }); } catch {}
}

// 这条命令行是不是真在走这一局：推进器 node … zk.mjs _formation <局号>，或者正在开局的 zk run <阵型> …。
// 不拆成一个个参数：Mac 上 ps 给的命令行没有引号，路径里有空格就拆不准
export function walksRun(line, id) {
  const zk = '^(?:.*[\\\\/])?node(?:\\.exe)?\\s.*[\\\\/]zk\\.mjs\\s+';
  return new RegExp(`${zk}(?:_formation\\s+${id}$|run\\s+(?!\\s|(?:show|stop|on|off|help)(?:\\s|$)))`, 'is')
    .test(String(line).replaceAll('"', '').trim());
}

// 核对过的命令行：「局号 进程号」→ { at, alive, unknown }，一分钟内不重查（Windows 上查一次要好几秒）
const checked = new Map();
const recent = (t) => Math.abs(Date.now() - t) <= BEAT_STALE_MS;

// 这一局有没有人在走。进程在、心跳也新就是有。心跳旧了，可能是电脑睡过，也可能是推进器早没了、进程号给了别的程序：
// 核对那个进程的命令行，对不上才算没人。读不出来按有人算，在这一局的日志里写一句
export async function attended(run, { commandLine = processCommandLine } = {}) {
  if (!run?.pid || !C.isAlive(run.pid)) return false;
  const last = C.readJSON(beatFile(run.id));
  if (recent(Math.max(last?.pid === run.pid ? last.t : 0, run.launchedAt || 0))) return true;
  const key = `${run.id} ${run.pid}`;
  const old = checked.get(key);
  if (old && recent(old.at)) return old.alive;
  let line = null;
  try { line = await commandLine(run.pid); } catch {}
  const unknown = !line || /^node(?:\.exe)?$/i.test(line.trim()); // 只给了程序名 node 的，分不出是不是它
  const alive = unknown || walksRun(line, run.id);
  checked.set(key, { at: Date.now(), alive, unknown });
  if (unknown && !old?.unknown) {
    try { fs.appendFileSync(runLog(run.id), `# ${C.now()} 读不出进程 ${run.pid} 的命令行，先当它还在走这一局，不接手\n`); } catch {}
  }
  return alive;
}

// 没人在走才接手，返回改好的记录；有人在走、已经走完、被别人抢先都返回 null。
// 核对可能要几秒，放在锁外面做；拿到锁再看一眼，走的人还是刚才核对过的那个才算数
export async function takeOver(id, change) {
  const seen = getRun(id);
  if (!unfinished(seen) || await attended(seen)) return null;
  return updateRun(id, (cur) => (unfinished(cur) && cur.pid === seen.pid && cur.launchedAt === seen.launchedAt ? change(cur) : null));
}

// 这张单归一局管：它的结果不单独改任务状态、不发通知、不进待处理，整局结束时统一做一次。
// 局结束以后再手动续接的单（开始得比局结束晚）照普通单处理；找不到局的记录也照普通单处理
export function heldByRun(job) {
  const run = job?.run ? getRun(job.run) : null;
  if (!run) return false;
  return run.status === 'running' || !run.ended || String(job.started) <= run.ended;
}

// 局还没走完时，里面的单不能手动采纳、放弃、续接。返回要告诉用户的话，可以动就返回空字符串
export function runBusyNote(job) {
  const run = job?.run ? getRun(job.run) : null;
  return run?.status === 'running' ? `这一局还没走完，先等它结束，或者 zk run stop ${run.id}` : '';
}
