// 一局的记录：state/runs/<局号>.json。这里只管读写和判断，不派活（派活在 lib/formation-run.mjs）。
//
// 局：v 格式版本、id、formation 阵型的名字、plan 开局时那份阵型（整个存下来，后来文件改了、删了都照它走；老的局没有，按名字取）、
//   kind（现在只有 real）、project、taskId、session、repo、dir（派活时给的目录）、
//   seats（每个位置是哪个职位、临时换哪家；auto 是按阵型里的「最好」挑的那家，不是用户点的；
//   pack 是挂着的那套外面的 harness，开局时的 { name, version }）、seatNotes（哪个位置没按「最好」来，一句话）、
//   task 派活单全文、files 允许改的范围、checks 验收命令的名字、maxTokens、
//   button 写代码的自己能跑 checks 里的哪几条（lib/check-button.mjs 的按钮，开局时定下来；一条都不能跑就没有这一项）、
//   sealed（重放和比试开的局才有：派出的单只打得开自己的工作目录和要审的改动）、
//   status、reason、stopRequested、pid（正在走这一局的进程）、launches / launchedAt（拉起过几次、最近一次）、
//   started、ended、worktree、start 起点版本、steps、receipt 验收单、settled（任务状态和待处理已经收尾）、
//   items 拆出来的每一件 [{ title, text }]、picked 挑中了哪一步的那份 { step, why }、waiting 停下来等用户点头 { step, text 还没点过头的图纸全文 }
//   比试里的一局另有：match 场号、base 副本从哪个提交开始建、model 写代码的人用哪个模型（两边一样，中途改了职位表也照开场时的）。
//   补开的局另有可选的 hints，照抄单挑头一张写代码单的提醒。
//   走完的单挑被拿去和别的阵型比，只多一个 match，别的都不动；没比成就去掉，它还是原来那一局
//   普通写代码单开场时补记的单挑没有 pid，直接是 done、settled。started、ended 取副本首尾两单，workMs 是各单用时之和，不含中间的空档。
//   同一副本所有单都记 run、seat: writer、step: 1。单子有 run 但局还没写成，照普通单处理。
// 步：step 第几步、seat 位置、jobId 预定单号、state、last 这一步最后那张单（中途换过人、重试过时和 jobId 不同）、
//   tree 结束时的副本指纹、note 跳过或失败的原因。
//   一件一件走的，写的那一步另有 before：这一件开始前的副本指纹。用户点头的那一步另有 said：用户补的那一句，
//   via：回话从哪来的（page 用户在页面上点的、cli 项目经理用命令转达的，以前的局没有）。
//   各写一份的一步是一份，另有 worktree、start（自己的副本和起点），挑的时候跑过验收的还有 trial：每条验收命令的结果，写法和下面的 checks 一样。
//   循环的一步就是一轮，另有：from 从第几轮的内容接着改（第 1 轮没有）、
//   checks 这一轮每条验收命令的结果 [{ name, state, note, cmd, code, changed 命令自己改了哪些文件,
//   tests { total, ran 真的跑了几条, failed, names }，认不出来是 null, tail 输出的最后一段 }]
//   （没跑就没有这一项：没走到、内容和验过的一样）、barred 动了原有测试、测试的配置，或者测试变少了，写着原因，有它就不能算最好的一轮、
//   redo 测试变少是因为代码写坏了（命令没过），还能再来一轮
// 花费不存，要看时用 lib/ledger.mjs 的 runCost 现算。蜂群的分身也不存，从主将那张单的运行记录里现读（lib/history.mjs 的 jobClones）。
// 心跳另存 state/runs/<局号>.beat：{ pid, t }，走这一局的进程隔一会儿写一次，走完删掉。
//
// 一场：两局放在一起比，记在 state/matches/<场号>.json，字段说明在 lib/match.mjs 开头。读一场的几个小函数也在这里：core.mjs、zk.mjs 都要用。
import fs from 'node:fs';
import path from 'node:path';
import * as C from './core.mjs';
import { getFormation } from './formation-file.mjs';
import { processCommandLine, statePath } from './platform.mjs';

export const RUN_VERSION = 1;
export const RUN_ID_RE = /^run-\d{4}-\d{6}-[0-9a-f]{4}$/;
export const isRunId = (id) => typeof id === 'string' && RUN_ID_RE.test(id);

// 别的阵型都跟它比。走完了不放心，能拿它当一边、只补另一份的也只有它
export const SOLO = '单挑';

// 验收单、看改动和项目老账共用。派活时也要查老账，这里不引入推进器。
const TEST_FILE = /(^|\/)(tests?|__tests__|specs?|e2e)\/|(^|\/)test_[^/]*\.py$|(^|[/._-])(test|spec)\.[^/]+$/i;
export const isTestFile = (file) => TEST_FILE.test(file);

// 没点名时谁来写、谁来审、谁来看（职位编号）。zk run 先看任务的负责人，他不写代码才用这里的；「阵型」页台上还没挑任务，先按这一份站
export const DEFAULT_SEATS = { writer: 'backend', reviewer: 'reviewer', reader: 'ideas' };

// 这一局照着走的那份阵型。老的局没存，按名字取；文件也没了就是 null
export const planOf = (run) => run?.plan || getFormation(run?.formation) || null;

// 这个位置要不要带分身，不写位置就是问写的人。带分身的只有 Claude Code 做得了
export function needsClones(plan, key = 'writer') {
  return !!plan?.seats.find((s) => s.key === key)?.clones || !!plan?.steps.some((s) => ['lead', 'scout'].includes(s.do) && s.seats.includes(key));
}

// 这个位置是不是只能由 Claude Code 来：带分身的，还有挂着外面的 harness 的
export const needsClaude = (plan, key = 'writer') => needsClones(plan, key) || !!plan?.seats.find((s) => s.key === key)?.pack;

// 把阵型的步子展开成一排，编号从 1 连着数：[{ step, n 阵型文件里的第几步, do, seat, item, back }]。
// - 验收没过就回头的：每多走一轮是一步，do 记成 again，back 是回到阵型的第几步，最多几轮看阵型的 rounds。
// - 各写一份的一人一步，编号挨着。
// - 每一件都走的：第 1 件就是原来那几步，后面几件接着排，item 是第几件。还没拆就先按 1 件排，拆完只往后加，走过的编号不变
export function layout(run) {
  const plan = planOf(run);
  const rows = [];
  if (!plan) return rows;
  const each = plan.steps.find((s) => s.do === 'each');
  const inEach = (s) => !!each && s.n >= each.from && s.n <= each.to;
  const add = (s, more) => {
    for (const seat of s.seats.length ? s.seats : [null]) rows.push({ step: rows.length + 1, n: s.n, do: s.do, seat, ...more });
  };
  for (const s of plan.steps) {
    if (s.do === 'check') {
      const seats = plan.steps.find((w) => w.n === s.to)?.seats || ['writer'];
      for (let i = 1; i < plan.stops.rounds; i++) add({ n: s.n, do: 'again', seats }, { back: s.to });
    } else if (s === each) {
      for (let item = 2; item <= (run.items?.length || 1); item++) for (const one of plan.steps.filter(inEach)) add(one, { item });
    } else add(s, inEach(s) ? { item: 1 } : {});
  }
  return rows;
}

// 某一类位置走过的步子。位置的叫法是 writer、writer2……，按开头认。挑过一份以后，写的人就是挑中的那一份
export function stepsBy(run, kind) {
  const steps = Array.isArray(run?.steps) ? run.steps : [];
  if (kind === 'writer' && run?.picked) return steps.filter((s) => s.step === run.picked.step);
  return steps.filter((s) => String(s.seat || '').startsWith(kind));
}

// 停下来等用户点头：不占进程，用户回了话、叫停之前谁都不许把它拉起来
export const waitingUser = (run) => run?.status === 'running' && !!run.waiting && !run.stopRequested;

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

// 文件在、只是这会儿读不出来，多半是别的进程正在写（Windows 上常见），等一下再读
async function steady(read, file) {
  for (let i = 0; ; i++) {
    const row = read();
    if (row || i === 5 || !fs.existsSync(file)) return row;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
}
// 要拿它办事的（等、停、收下、看验收单）用这个
export const readRun = async (id) => (isRunId(id) ? steady(() => getRun(id), runFile(id)) : null);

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

// ---------- 一场 ----------
const MATCH_ID_RE = /^match-\d{4}-\d{6}-[0-9a-f]{4}$/;
export const isMatchId = (id) => typeof id === 'string' && MATCH_ID_RE.test(id);
const matchesDir = () => path.join(C.STATE, 'matches');
export const matchFile = (id) => statePath(matchesDir(), id, '.json');
export const getMatch = (id) => (isMatchId(id) ? C.readJSON(matchFile(id)) : null);
export const readMatch = async (id) => (isMatchId(id) ? steady(() => getMatch(id), matchFile(id)) : null); // 和 readRun 一样，拿它办事时用

// 新的在前
export function readMatches() {
  let names = [];
  try { names = fs.readdirSync(matchesDir()); } catch {}
  return names.filter((f) => f.endsWith('.json')).map((f) => getMatch(f.slice(0, -5))).filter(Boolean)
    .sort((a, b) => String(b.started).localeCompare(String(a.started)));
}

// 还没分出来
export const comparing = (match) => ['running', 'judging'].includes(match?.status);

// 同一场里别的局：两边互相看不到对方做了什么，裁判也不知道哪份是谁做的
export function rivalRuns(job) {
  const match = getMatch(job.match || (job.run && getRun(job.run)?.match));
  return match ? match.sides.map((s) => s.runId).filter((id) => id !== job.run) : [];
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

// 这条命令行是不是真在走这一局：推进器 node … zk.mjs _formation <局号>，或者正在开局的 zk run <阵型> …、zk match <阵型> <阵型> …、
// zk match --from <局号或单号> <阵型> …。
// 不拆成一个个参数：Mac 上 ps 给的命令行没有引号，路径里有空格就拆不准
export function walksRun(line, id) {
  const zk = '^(?:.*[\\\\/])?node(?:\\.exe)?\\s.*[\\\\/]zk\\.mjs\\s+';
  return new RegExp(`${zk}(?:_formation\\s+${id}$|(?:run|match)\\s+(?!\\s|(?:show|stop|ok|no|on|off|help)(?:\\s|$)))`, 'is')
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

// 没人在走才接手，返回改好的记录；有人在走、已经走完、在等用户点头、被别人抢先都返回 null。
// 核对可能要几秒，放在锁外面做；拿到锁再看一眼，走的人还是刚才核对过的那个才算数
export async function takeOver(id, change) {
  const seen = getRun(id);
  if (!unfinished(seen) || waitingUser(seen) || await attended(seen)) return null;
  return updateRun(id, (cur) => (unfinished(cur) && !waitingUser(cur) && cur.pid === seen.pid && cur.launchedAt === seen.launchedAt ? change(cur) : null));
}

// 这张单归一局管：它的结果不单独改任务状态、不发通知、不进待处理，整局结束时统一做一次。
// 局结束以后再手动续接的单（开始得比局结束晚）照普通单处理；找不到局的记录也照普通单处理。
// 比试里裁判的单归那一场管，也是一样
export function heldByRun(job) {
  const run = job?.run ? getRun(job.run) : getMatch(job?.match);
  if (!run) return false;
  return run.status === 'running' || !run.ended || String(job.started) <= run.ended;
}

// ---------- 写代码的自己跑测试 ----------
export const MAX_TRIES = 10; // 一张单最多自己跑几次

// 这张单自己能跑哪几条登记过的验收命令，没有按钮就是空的。只看是不是 Claude Code 在写、这一局开局时定了哪几条，
// 所以续接、重来、换人接着做的单都重新算，比试的两边也一样。Codex 和 DeepSeek Harness 自己能跑命令，不用按钮
export function buttonOf(job, run = job?.run ? getRun(job.run) : null) {
  return run && job.run === run.id && job.kind === 'claude' && job.mode === 'write' && Array.isArray(run.button) ? run.button : [];
}

// 这一局写代码的单一共自己跑了几次。没有按钮的局、没有一张单用得上的，是 null
export function selfTries(run, jobs = C.readJobs()) {
  const mine = run?.button ? jobs.filter((j) => buttonOf(j, run).length) : [];
  return mine.length ? mine.reduce((n, j) => n + (j.tries?.length || 0), 0) : null;
}

// 局还没走完时，里面的单不能手动采纳、放弃、续接。比试里的要等分出来：先收走一份，裁判就没得比了。
// 返回要告诉用户的话，可以动就返回空字符串
export function runBusyNote(job) {
  const run = job?.run ? getRun(job.run) : null;
  const match = getMatch(job?.match || run?.match);
  if (comparing(match)) return `这一场还没比完，先等它分出来，或者 zk match stop ${match.id}`;
  return run?.status === 'running' ? `这一局还没走完，先等它结束，或者 zk run stop ${run.id}` : '';
}
