// 推进器：用户派一次活，按阵型把这一局走完，最后交一页验收单。一局一个进程（zk _formation <局号>）。
//
// 怎么做到断了不多派、不漏派：每一步先把预定单号写进局里，再派。重新拉起时按单号对账，单子在就接着等，不在才派。
// 谁在走看局里的 pid 和心跳：认领、交接都在局的锁里做，走的人还在就轮不到别人（lib/runs.mjs 的 attended、takeOver）。
// 验收命令只按名字从 lib/run-checks.mjs 的表里取，局里写了别的也没用。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as C from './core.mjs';
import * as R from './runs.mjs';
import { firstLine } from './feed.mjs';
import { extractJobError } from './health.mjs';
import { JOB_SETTLED_MS, runCost } from './ledger.mjs';
import { platformName, runnerOptions, spawn, userHome } from './platform.mjs';
import { seatTask } from './relay.mjs';
import { checkCommand, projectChecks, timeoutMs } from './run-checks.mjs';
import { RESUME_TOOL, dieAsError, fmtTokens, followChain, followJob, removeWorktree, reviewJob, roleEngines, seatNow, startRunner, stopJob, withRepoLock, writeJob } from './zk.mjs';

const ZK = fileURLToPath(new URL('./zk.mjs', import.meta.url));

// 阵型：名单在 lib/runs.mjs，任务上选「怎么做」也用那一份
export const FORMATIONS = R.FORMATIONS;
const SEAT = { write: 'writer', review: 'reviewer', fix: 'writer' };
const NEXT_STATUS = { done: 'review', blocked: 'blocked', stopped: 'todo' };
export const OVER_BUDGET = '到花费上限';
const NO_PID_MS = 3000;

// 这一局到此为止
class Ended extends Error {
  constructor(status, reason) {
    super(reason);
    this.status = status;
  }
}
// 这一局换了别的进程在走，或者自己这会儿走不下去：什么都不写，直接退，等下次拉起
class Quit extends Error {}

// ---------- 读写这一局（只有正在走它的进程能写） ----------
function own(id, patch) {
  const run = R.updateRun(id, (cur) => (cur.pid === process.pid ? (typeof patch === 'function' ? patch(cur) : patch) : null));
  if (!run) throw new Quit('换了别的进程在走');
  return run;
}

function current(id) {
  const run = R.getRun(id);
  if (run?.pid !== process.pid) throw new Quit('换了别的进程在走');
  return run;
}

// 要往下走一步之前用：要停的不走
function going(id) {
  const run = current(id);
  if (run.stopRequested) throw new Ended('stopped', run.reason || '这一局被停掉了');
  return run;
}

const setStep = (id, step, patch, more = {}) =>
  own(id, (cur) => ({ ...more, steps: cur.steps.map((s) => (s.step === step ? { ...s, ...patch } : s)) }));

// 派没派过只看文件在不在：Windows 上别的进程正在写时会一时读不出内容，不能当成没派过又派一张
const dispatched = (jobId) => fs.existsSync(C.jobFile(jobId));
const stepJob = (step) => (step?.jobId ? C.getJob(step.last || step.jobId) : null);
// 这个位置最后那张单；不写位置就是整局最后那张
const lastJob = (run, seat) => run.steps.filter((s) => !seat || s.seat === seat).map(stepJob).filter(Boolean).at(-1) || null;

// 从起点到现在改了哪些文件，[{ how: A 新加 / M 改 / D 删, file }]
export function changedFiles(run) {
  if (!run.worktree || !fs.existsSync(run.worktree)) return [];
  const diff = C.git(run.worktree, ['diff', '--name-status', '--no-renames', '-z', run.start || 'HEAD', C.checkTree(run.worktree)]);
  if (!diff.ok) throw new Error('读不出副本改了什么：' + diff.err);
  const parts = diff.out.split('\0');
  const files = [];
  for (let i = 0; i + 1 < parts.length; i += 2) files.push({ how: parts[i][0], file: parts[i + 1] });
  return files;
}

// ---------- 派一步 ----------
function seatRole(run, seat) {
  const role = C.findRole(run.seats?.[seat]?.role);
  if (!role) throw new Ended('blocked', `职位「${run.seats?.[seat]?.role}」不在了，没法往下派`);
  return role;
}

function stepPrefix(run, part) {
  const engine = part === 'fix' ? lastJob(run, 'writer')?.kind : run.seats?.[SEAT[part]]?.engine || seatRole(run, SEAT[part]).engine;
  return C.ID_PREFIX[engine];
}

const writeTask = (run) => run.files.length
  ? `${run.task}\n\n只许改这些文件和文件夹：${run.files.join('、')}。要改别处的，写进「没做完 / 拿不准的地方」，不要动手。`
  : run.task;

const reviewNote = (run) => `对照下面的派活单，审查写的人交回的改动：该做的做到没有，有没有会出问题的地方。
「必须修」只写真的非改不可的：写的人只改这一次，改完不再复审。

派活单：
${writeTask(run)}`;

const fixTask = (review) => `你的改动审过了，提了 ${review.mustFix} 条必须修。把它们改好，「建议」不用改，别的地方不动。改完按原来的格式交回。

审查意见：
${C.readText(C.jobResult(review.id)).trim()}`;

// 同步派出，出错就抛。system：推进器派的，不查任务被哪个对话认领
function dispatchStep(run, step, { take, system = true } = {}) {
  const part = FORMATIONS[run.formation][step.step - 1];
  const play = { id: step.jobId, run: run.id, seat: step.seat, step: step.step };
  const flags = {
    ...(run.project ? { project: run.project } : {}),
    ...(run.taskId ? { task: run.taskId } : {}),
    ...(take ? { take } : {}),
    ...(system ? { system } : {}),
  };
  return dieAsError(() => {
    if (part === 'fix') {
      const old = lastJob(run, 'writer');
      const text = fixTask(lastJob(run, 'reviewer'));
      const fresh = !old.sessionId || (old.kind === 'gemini' && !C.loadConfig().gemini.resumeFlag);
      return followJob(old, fresh ? `${seatTask(old)}\n\n${text}` : text, {}, { fresh, play });
    }
    const role = seatRole(run, step.seat);
    const { engine } = run.seats[step.seat];
    const engines = roleEngines(role, engine ? { engine } : {});
    if (part === 'review') return reviewJob(run.worktree, reviewNote(run), { ...flags, ...(run.start ? { base: run.start } : {}) }, role, engines, play);
    return writeJob(run.dir, writeTask(run), flags, role, engines, play);
  });
}

// 上次建好了副本、还没挂单就断了：副本干净、分支就是这个预定单号的才清掉重建。有改动、看不准的都不碰。
// 清的时候拿仓库锁，和别的对话往这个目录合并错开。锁正忙就抛 LockBusyError：这次先退出，等下次拉起
function clearLeftover(run, step) {
  const worktree = path.join(run.repo, C.WORKTREE_DIR, step.jobId);
  const branch = `zk/${step.jobId}`;
  const hasBranch = () => C.git(run.repo, ['rev-parse', '--verify', '--quiet', `refs/heads/${branch}`]).ok;
  if (!fs.existsSync(worktree) && !hasBranch()) return;
  withRepoLock(run.repo, () => {
    const hasTree = fs.existsSync(worktree);
    // 不是完整的副本时，git 会读到外面那个仓库的分支，名字对不上
    const status = hasTree ? C.git(worktree, ['status', '--porcelain', '-uall']) : { ok: true, out: '' };
    const clean = status.ok && !status.out &&
      (!hasTree || C.git(worktree, ['symbolic-ref', '--short', 'HEAD']).out === branch) &&
      (!hasBranch() || C.git(run.repo, ['rev-list', '--count', `HEAD..${branch}`]).out === '0');
    if (!clean) throw new Ended('blocked', `上次建到一半的副本里有东西，没有动它，请看一下再决定要不要删：${worktree}`);
    const { removed } = removeWorktree(run.repo, worktree, branch, { force: false, prune: true });
    if (!removed || hasBranch()) throw new Ended('blocked', `上次建到一半的副本没清掉，没法重新派：${worktree}`);
  }, { waitMs: 1000, busy: '另一个对话正在往这个目录合并，上次建到一半的副本先不清' });
}

// ---------- 等一步 ----------
const overBudget = (run) => runCost(run.id).fresh > run.maxTokens;

function stopQuietly(jobId) {
  try { dieAsError(() => stopJob(jobId)); } catch (e) { console.log(`停 ${jobId} 时出错：${e.message}`); }
}

function follow(id, jobId) {
  const asked = new Set();
  const noPid = new Map();
  const every = Math.max(0, Number(C.loadConfig().formations?.checkMin) || 0) * 60000;
  let costAt = Date.now() + every;
  return followChain(jobId, { interval: R.pollMs(), afterMeeting: true, tick(job, waiting) {
    let run = current(id);
    // 单子挂上了、运行器还没起来，派活的进程就没了：等几秒还没有进程号，就替它起。已经要停的不起，直接记成停下
    if (waiting === 'job' && job.status === 'running' && !job.pid) {
      if (!noPid.has(job.id)) noPid.set(job.id, Date.now());
      else if (Date.now() - noPid.get(job.id) > NO_PID_MS) {
        noPid.delete(job.id);
        if (job.stopRequested) C.updateJob(job.id, { status: 'stopped', ended: C.now() });
        else startRunner(job);
      }
    }
    if (!run.stopRequested && Date.now() >= costAt) {
      costAt = Date.now() + every;
      if (overBudget(run)) run = own(id, { stopRequested: true, reason: OVER_BUDGET });
    }
    if (run.stopRequested) {
      if (waiting === 'meeting') return true;
      const key = `${job.id} ${job.status} ${waiting}`;
      if (!job.stopRequested && !asked.has(key)) {
        asked.add(key);
        stopQuietly(job.id);
      }
    }
    return false;
  } });
}

// 这一步能不能往下走。能走返回 null，不能走返回这一局怎么结束
function verdict(run, part, { job, missing, meetingError }) {
  if (run.stopRequested) return new Ended('stopped', run.reason || '这一局被停掉了');
  if (missing) return new Ended('blocked', `外派任务 ${missing} 的记录找不到了`);
  const who = C.findRole(job.role?.id)?.name || job.role?.name || '外派任务';
  if (meetingError) return new Ended('blocked', `散会以后${who}没能接着做：${meetingError}`);
  if (job.needsHuman) return new Ended('blocked', `${who}动了不该动的文件，要人看一下`);
  if (job.status === 'done') {
    return part === 'review' && !Number.isInteger(job.mustFix) ? new Ended('blocked', `${who}交回的格式认不出来，不知道有没有必须修的`) : null;
  }
  if (job.status === 'stopped') {
    // 看门狗停的不带 stopRequested；排着队就被取消的没有进程号
    return job.stopRequested || !job.pid ? new Ended('stopped', `${who}这一步被停掉了`) : new Ended('blocked', `${who}卡住了，自动重来也没好`);
  }
  if (job.status === 'lost') return new Ended('blocked', `${who}这一步的进程中断了`);
  if (job.quota) return new Ended('blocked', `${who}${job.quota.reason}，没人能接着做`);
  if (job.networkError) return new Ended('blocked', '网络断了，自动重试也没连上');
  return new Ended('blocked', `${who}这一步没做成：${extractJobError(job) || '看运行记录找原因'}`);
}

// ---------- 走完一局 ----------
function skipNote(run, part) {
  if (part === 'review') return changedFiles(run).length ? '' : '没有改动，不用审';
  if (part !== 'fix') return '';
  const review = run.steps.find((s) => s.seat === 'reviewer');
  if (review?.state === 'skipped') return review.note;
  return stepJob(review)?.mustFix === 0 ? '审查没提必须修的' : '';
}

async function playStep(id, part, n) {
  let run = current(id);
  let step = run.steps.find((s) => s.step === n);
  if (['done', 'skipped'].includes(step?.state)) return;
  if (!step) {
    run = going(id);
    const note = skipNote(run, part);
    step = { step: n, seat: SEAT[part], ...(note ? { state: 'skipped', note } : { jobId: C.newId(stepPrefix(run, part)), state: 'planned' }) };
    run = own(id, (cur) => ({ steps: [...cur.steps, step] }));
    if (note) return;
  }
  if (!dispatched(step.jobId)) {
    run = going(id);
    if (overBudget(run)) throw new Ended('stopped', OVER_BUDGET);
    if (part === 'write') clearLeftover(run, step);
    try {
      dispatchStep(run, step);
    } catch (e) {
      if (!dispatched(step.jobId)) throw e;
      console.log(`${step.jobId} 挂上了，没起来：${e.message}`); // 下面等的时候会替它起
    }
  }
  const first = C.getJob(step.jobId);
  if (!first) throw new Quit(`${step.jobId} 的记录这会儿读不出来`);
  setStep(id, n, { state: 'running' }, part === 'write' ? { worktree: first.worktree, start: first.start || null } : {});
  const result = await follow(id, step.jobId);
  if (result.missing && dispatched(result.missing)) throw new Quit(`${result.missing} 的记录这会儿读不出来`);
  run = current(id);
  const end = verdict(run, part, result);
  const last = result.job ? { last: result.job.id } : {};
  if (end) {
    setStep(id, n, { state: 'failed', ...last, note: end.message });
    throw end;
  }
  setStep(id, n, { state: 'done', ...last, tree: C.checkTree(run.worktree) });
}

// 返回每条验收命令的结果 [{ name, state: passed | failed | none, note, tail }]
async function runChecks(id) {
  const run = going(id);
  const names = Array.isArray(run.checks) ? run.checks : [];
  if (!names.length) return [];
  if (!changedFiles(run).length) return names.map((name) => ({ name, state: 'none', note: '没有改动' }));
  const job = lastJob(run, 'writer');
  // 按仓库实际在哪个项目查，不按记账的项目：别的项目登记的命令、打开的开关，管不到这里
  const project = C.projectOf(run.repo);
  const out = [];
  for (const name of names) {
    going(id);
    const { auto, commands } = projectChecks(project);
    const command = commands.find((c) => c.name === name);
    if (!command || !auto) {
      out.push({ name, state: 'none', note: command ? '这个项目没打开自动验收' : '没登记' });
      continue;
    }
    const check = await checkCommand(job, command.argv, timeoutMs(command.timeoutMin), { cancelled: () => !!R.getRun(id)?.stopRequested });
    if (check.interrupted) {
      going(id);
      throw new Quit('验收命令被打断');
    }
    out.push({ name, check });
  }
  const tree = C.checkTree(run.worktree);
  return out.map(({ name, state, note, check }) => {
    if (!check) return { name, state, note };
    const { code, changed, ms } = check;
    if (code === 0 && !changed && check.tree === tree) return { name, state: 'passed', note: `${Math.max(1, Math.round(ms / 1000))} 秒` };
    const why = code === 124 ? '超时' : code === 127 ? '跑不起来' : code !== 0 ? `退出码 ${code}`
      : changed ? `命令改了副本里的文件：${changed.slice(0, 5).join('、')}` : '后面的命令又改了副本，这次不算';
    return { name, state: 'failed', note: why, tail: check.tail };
  });
}

// 整局结束：任务状态改一次，受阻的放一条待处理，发一条通知。中间断了重新拉起会接着做这一段
function settle(run) {
  const job = lastJob(run);
  if (job) {
    try {
      C.settleTask(job, NEXT_STATUS[run.status], { runEnd: true });
    } catch (e) {
      if (e instanceof C.LockBusyError) throw e;
      console.log(`没改成任务状态：${e.message}`);
    }
  }
  const title = job ? C.jobTaskTitle(job) : firstLine(run.task, 40);
  if (run.status === 'blocked') {
    C.addInbox({ key: `run:${run.id}`, once: true, runEnd: true, project: run.project, jobId: job?.id ?? null, source: 'zk', session: null,
      title: `这一局没走完：${firstLine(title, 40)}`, detail: `${run.reason}\n看验收单：zk run show ${run.id}` });
  }
  R.clearBeat(run.id); // 要在标收尾之前删：等着的人一看到走完，就不该再有东西留着
  own(run.id, { settled: true, pid: null });
  if (run.status !== 'blocked' && !C.loadConfig().notify?.jobs) return;
  const text = run.status === 'done' ? (run.receipt?.look?.length ? '改动要看一眼再采纳' : '可以直接采纳') : run.reason;
  C.macNotify(...C.noticeArgs('run-' + run.status, { 项目: run.project, 任务: title, 内容: firstLine(text, 60) },
    job ? { link: C.pageLink({ job: job.id }) } : {}));
}

// zk _formation <局号>：认领这一局，走到结束
export async function advance(id) {
  if (!R.isRunId(id) || !R.getRun(id)) return console.log(`找不到这一局 ${id}`);
  // 拉起我的进程在锁里写好了我的进程号，就是交给我的；不是交给我的，要没人在走才能接手
  const mine = () => ({ pid: process.pid });
  let run = R.updateRun(id, (cur) => (R.unfinished(cur) && cur.pid === process.pid ? mine() : null)) || await R.takeOver(id, mine);
  if (!run) return console.log('这一局已经走完，或者有别的进程在走。');
  // 等单、跑验收命令都不占着这个进程，定时器照常走，跑多长的命令心跳都不会断
  R.beat(id);
  const beating = setInterval(() => R.beat(id), R.beatMs());
  // 派出去的单、记下的验收都算在开局的那个对话名下
  if (run.session) process.env.ZK_SESSION = run.session;
  console.log(`# ${C.now()} 接着走 ${id}`);
  try {
    if (run.status === 'running') {
      let end = { status: 'done', reason: null };
      let results = [];
      try {
        const parts = Object.hasOwn(FORMATIONS, run.formation) ? FORMATIONS[run.formation] : null;
        if (!parts) throw new Ended('blocked', `不认得阵型「${run.formation}」`);
        for (const [i, part] of parts.entries()) await playStep(id, part, i + 1);
        results = await runChecks(id);
        going(id);
      } catch (e) {
        if (e instanceof Quit || e instanceof C.LockBusyError) throw e;
        if (!(e instanceof Ended)) console.log(e.stack || String(e));
        end = { status: e instanceof Ended ? e.status : 'blocked', reason: firstLine(e.message, 200) };
      }
      run = own(id, { ...end, ended: C.now(), receipt: buildReceipt(current(id), end, results) });
    }
    settle(run);
    console.log(`# ${C.now()} 结束：${run.status}${run.reason ? '，' + run.reason : ''}`);
  } catch (e) {
    // 锁正忙这类一时的问题：局还是 running，后台每分钟的检查和 zk wait 会再拉起来
    if (!(e instanceof Quit) && !(e instanceof C.LockBusyError)) throw e;
    console.log(`# ${C.now()} 先退出：${e.message}`);
  } finally {
    clearInterval(beating);
  }
}

// ---------- 开局、停、拉起 ----------
function spawnRunner(run) {
  const fd = fs.openSync(R.runLog(run.id), 'a');
  const child = spawn(process.execPath, [ZK, '_formation', run.id], runnerOptions({
    stdio: ['ignore', fd, fd],
    cwd: fs.existsSync(run.dir) ? run.dir : C.ZK_HOME,
    env: C.workerEnv(),
  }));
  fs.closeSync(fd);
  child.once('error', () => {}); // 没起来的，下一次检查再拉
  child.unref();
  return child;
}

// 起一个推进器，把它的进程号写进局里。要在局的锁里叫
const launch = (run) => ({ pid: spawnRunner(run).pid ?? null, launches: (run.launches || 0) + 1, launchedAt: Date.now() });

// 没人在走就拉起推进器，返回这次有没有拉起。拉起来又退掉的，越往后隔得越久，最多隔一分钟
export async function ensureRunner(id) {
  return !!await R.takeOver(id, (cur) =>
    (Date.now() - (cur.launchedAt || 0) < Math.min(60, cur.launches || 0) * 1000 ? null : launch(cur)));
}

// 后台每分钟叫一次：没走完、推进器又不在了的局，接着走。核对命令行可能要几秒，上一轮没完就不叠着来
let resuming = false;
export async function resumeRuns() {
  if (resuming) return;
  resuming = true;
  try {
    for (const run of R.readRuns()) {
      if (!R.unfinished(run)) continue;
      try { await ensureRunner(run.id); } catch (e) { console.error(`拉起 ${run.id} 失败`, e.message); }
    }
  } catch (e) {
    console.error('检查没走完的局失败', e.message);
  } finally {
    resuming = false;
  }
}

// 开一局：写下预定单号，派出第 1 步，交给推进器。第 1 步派不出去就不留这一局，把原因抛出去
export function openRun(fields, { take } = {}) {
  const { engine, role } = fields.seats.writer;
  const step = { step: 1, seat: 'writer', jobId: C.newId(C.ID_PREFIX[engine || C.findRole(role).engine]), state: 'planned' };
  // pid 先写自己：第 1 步派好之前，后台的检查不会再拉一个推进器来派
  const run = R.createRun({ ...fields, steps: [step], pid: process.pid });
  R.beat(run.id);
  try {
    dispatchStep(run, step, { take, system: false });
  } catch (e) {
    if (!dispatched(step.jobId)) {
      R.removeRun(run.id);
      throw e;
    }
    console.error(`注意：${e.message}`); // 单子已经挂上了，留给推进器对账
  }
  try {
    // 把自己手上的交给推进器
    R.updateRun(run.id, (cur) => (R.unfinished(cur) && cur.pid === process.pid ? launch(cur) : null));
  } catch (e) {
    console.error(`注意：推进器这次没起来（${e.message}），后台一分钟内会再拉起，zk wait 也会。`);
  }
  return { run, job: C.getJob(step.jobId) };
}

// 停一局：先写下要停，再停它手上的单，推进器看到以后自己收尾。不去杀推进器：Windows 上会连它派出的单一起带走
export async function stopRun(id) {
  const run = R.updateRun(id, (cur) => (cur.status === 'running' ? { stopRequested: true, reason: cur.reason || '你停掉了这一局' } : null));
  if (!run) return;
  for (const job of C.readJobs()) {
    if (job.run === id && !job.stopRequested && (['running', 'queued'].includes(job.status) || C.waitingNetworkRetry(job))) stopQuietly(job.id);
  }
  await ensureRunner(id);
}

// ---------- 给页面看 ----------
// 不露本机路径：副本、项目目录、中控目录、用户目录换成叫法。被截断的路径只剩半截，按用户目录的样子再认一遍
export function hidePaths(run, text) {
  const names = [[run.worktree, '副本'], [run.dir, '项目目录'], [run.repo, '项目目录'], [C.ZK_HOME, '中控目录'], [userHome(), '~']];
  let out = String(text ?? '');
  for (const [dir, name] of names.filter(([d]) => d && d.length > 1).sort((a, b) => b[0].length - a[0].length)) {
    for (const form of new Set([dir, dir.replaceAll('\\', '/'), dir.replaceAll('\\', '\\\\')])) {
      out = out.replace(new RegExp(form.replace(/[\\^$.*+?()[\]{}|]/g, '\\$&'), platformName() === 'win' ? 'gi' : 'g'), () => name);
    }
  }
  return out.replace(/(?<![\p{L}\p{N}_.\-/\\~])(?:[a-z]:)?[\\/]+(?:Users|home)[\\/]+[^\s\\/'"…]*/giu, '~');
}

// 一张单后来由哪张接着做：断网重试、自动重来、换人、散会恢复
function latestJob(id, jobs, byId) {
  const seen = new Set();
  for (let cur = id; ;) {
    seen.add(cur);
    const job = byId.get(cur);
    const next = job?.retriedBy || job?.substitutedBy ||
      (job?.pausedByMeeting && jobs.find((j) => j.parent === cur && j.resumedFromMeeting === job.pausedByMeeting)?.id);
    if (!next || seen.has(next) || !byId.has(next)) return cur;
    cur = next;
  }
}

function pageRun(run, jobs, byId, roles, cost = runCost(run.id, jobs)) {
  const hide = (text) => (text ? hidePaths(run, text) : null);
  const parts = Object.hasOwn(FORMATIONS, run.formation) ? FORMATIONS[run.formation] : [];
  const walked = Array.isArray(run.steps) ? run.steps : [];
  // 职位删掉了就用干活时的名字，不给编号
  const roleName = (seat, id) => roles.find((r) => r.id === id)?.name ||
    jobs.find((j) => j.run === run.id && j.seat === seat && j.role?.name)?.role.name || '已删掉的职位';
  const steps = [
    ...walked.map((s) => ({ step: s.step, seat: s.seat, jobId: s.jobId || null, state: s.state,
      last: s.last || (byId.has(s.jobId) ? latestJob(s.jobId, jobs, byId) : null), note: hide(s.note) })),
    // 还没走到的也列出来，页面才画得全
    ...parts.map((part, i) => ({ step: i + 1, seat: SEAT[part], jobId: null, state: 'planned', last: null, note: null }))
      .filter((s) => !walked.some((w) => w.step === s.step)),
  ].sort((a, b) => a.step - b.step);
  return {
    id: run.id, formation: run.formation, status: run.status, reason: hide(run.reason), taskId: run.taskId ?? null,
    started: run.started, ended: run.ended ?? null, maxTokens: run.maxTokens ?? null,
    checks: (Array.isArray(run.checks) ? run.checks : []).map(hide).filter(Boolean),
    seats: Object.fromEntries(Object.entries(run.seats || {}).map(([seat, s]) =>
      [seat, { role: roleName(seat, s?.role), ...(s?.engine ? { engine: s.engine } : {}) }])),
    steps, cost,
    receipt: run.receipt ? { look: run.receipt.look || [], text: hide(run.receipt.text) || '' } : null,
  };
}

// 一件任务最近 10 局，新的在前。项目、任务对不上就是空的
export function pageRuns(project, taskId) {
  const enabled = C.loadConfig().formations?.enabled === true;
  const runs = project && taskId ? R.readRuns().filter((r) => r.project === project && r.taskId === taskId).slice(0, 10) : [];
  if (!runs.length) return { enabled, runs: [] };
  const jobs = C.readJobs();
  const byId = new Map(jobs.map((j) => [j.id, j]));
  const roles = C.loadRoles();
  return { enabled, runs: runs.map((run) => pageRun(run, jobs, byId, roles)) };
}

// 单子都结束了的局，花费不会再变：算过一次就记着，不用每次都把全部工单排一遍、再去翻日志。
// 单子变了（又续接了一次）会重算；刚结束的先不记，等用量记录写全
const settledCosts = new Map(); // 局号 → { key, cost }
function pageCost(run, jobs, mine) {
  const key = JSON.stringify(mine.map((j) => [j.id, j.status, j.ended, j.usage]));
  const old = settledCosts.get(run.id);
  if (old?.key === key) return old.cost;
  const cost = runCost(run.id, jobs);
  if (mine.every((j) => Date.now() - Date.parse(j.ended) > JOB_SETTLED_MS)) settledCosts.set(run.id, { key, cost });
  return cost;
}

// 「阵型」页要的一次给齐：开放的阵型、现在派活会是谁上场、最近的局、每种走完几局。只读，不开局；总开关关着也照给。
// 没挂项目的局不算：重放考题（lib/replay-launch.mjs）就是这样开的，页面上说不清是哪件任务，混进来还会带偏平均数
const PAGE_RUNS = 20;
export function pageFormations() {
  const roles = C.loadRoles();
  // 和 zk run 没点名时一样挑人。职位删掉了、改了干活方式，zk run 开不了局，这里给 null
  const seat = (key, mode) => {
    const role = C.findRole(key);
    if (role?.mode !== mode) return null;
    const { engine, model, queued } = seatNow(role);
    return { role: role.id, name: role.name, engine, model, ...(queued ? { queued } : {}) };
  };
  const all = R.readRuns().filter((r) => r.project);
  const jobs = all.length ? C.readJobs() : [];
  const byId = new Map(jobs.map((j) => [j.id, j]));
  const byRun = new Map(all.map((r) => [r.id, []]));
  for (const j of jobs) byRun.get(j.run)?.push(j);
  const cost = (run) => pageCost(run, jobs, byRun.get(run.id));
  const graphs = new Map(); // 项目 → 它的任务，一个项目只读一次
  const taskTitle = (run) => {
    if (!run.taskId) return null;
    if (!graphs.has(run.project)) graphs.set(run.project, C.loadTasks(run.project).tasks);
    const title = graphs.get(run.project).find((t) => t.id === run.taskId)?.title;
    return title ? hidePaths(run, title) : null;
  };
  // 在跑的一定要有，剩下的位置给最近的；顺序还是新的在前
  const shown = new Set([...new Set([...all.filter((r) => r.status === 'running'), ...all])].slice(0, PAGE_RUNS));
  const view = (run) => {
    const { steps, receipt, ...rest } = pageRun(run, jobs, byId, roles, cost(run));
    return {
      ...rest, project: run.project, taskTitle: taskTitle(run),
      // engine 是这一步实际在做的那一家，换过人的和职位表里的不一样；cover 是由别家顶上的
      steps: steps.map((s) => {
        const job = byId.get(s.last || s.jobId);
        return { ...s, engine: job?.kind ?? null, cover: !!job?.coveringFor };
      }),
      receipt: receipt && { look: receipt.look }, // 全文不给，要看去任务面板
    };
  };
  // 只算走完的。平均只用用量记录齐全的局算：少了几张单的会把平均数拉低
  const total = (name) => {
    const done = all.filter((r) => r.formation === name && r.status === 'done');
    const fresh = done.map(cost).filter((c) => c.fresh > 0 && !c.unmetered).map((c) => c.fresh);
    return { done: done.length, avgFresh: fresh.length ? Math.round(fresh.reduce((sum, n) => sum + n, 0) / fresh.length) : null };
  };
  return {
    enabled: C.loadConfig().formations?.enabled === true,
    formations: Object.entries(FORMATIONS).map(([name, steps]) => ({ name, steps })),
    seats: { writer: seat(R.DEFAULT_SEATS.writer, 'write'), reviewer: seat(R.DEFAULT_SEATS.reviewer, 'review') },
    runs: all.filter((r) => shown.has(r)).map(view),
    totals: Object.fromEntries(Object.keys(FORMATIONS).map((name) => [name, total(name)])),
  };
}

// ---------- 验收单 ----------
const MAX_LINES = 40;
const TEST_FILE = /(^|\/)(tests?|__tests__|specs?|e2e)\/|(^|\/)test_[^/]*\.py$|(^|[/._-])(test|spec)\.[^/]+$/i;
const cut = (s, max = 160) => {
  const chars = Array.from(String(s ?? '').replace(/\s+/g, ' ').trim());
  return chars.length > max ? chars.slice(0, max).join('') + '…' : chars.join('');
};
const names = (list, max = 5) => list.slice(0, max).join('、') + (list.length > max ? ` 等 ${list.length} 个` : '');

function inScope(files, file) {
  const key = (s) => (platformName() === 'win' ? s.toLowerCase() : s);
  return files.some((f) => {
    const base = key(f.replace(/\/+$/, ''));
    return base === '.' || key(file) === base || key(file).startsWith(base + '/');
  });
}

// 派活单里「验收标准」那一节的条目。标题认「## 验收标准」和单独一行的「验收标准：」，
// 到下一个同级或更高的标题为止，小标题下面的也算
export function acceptance(task) {
  const out = [];
  let level = 0; // 正在读的那一节是几级标题，0 是不在里面；「验收标准：」这种没有 # 的算 7
  let fence = false;
  const wanted = (title) => /^[\d.、（）()一二三四五六七八九十\s*]*验收标准/.test(title);
  for (const line of String(task || '').split(/\r?\n/)) {
    if (/^\s*(```|~~~)/.test(line)) {
      fence = !fence;
      continue;
    }
    if (fence || !line.trim()) continue;
    const head = line.match(/^(#{1,6})\s+(.+)$/);
    if (head) {
      if (!level || head[1].length <= level) level = wanted(head[2]) ? head[1].length : 0;
      continue;
    }
    const item = line.match(/^\s*(?:[-*+]|\d+[.、)）])\s+(?:\[[ xX]\]\s*)?(.+)$/)?.[1] ?? line.match(/^\s*\d+[、)）](.+)$/)?.[1];
    const label = item ? null : line.match(/^\s*(?:\*\*)?([^*：:]{2,20}?)(?:\*\*)?\s*[：:]\s*(?:\*\*)?\s*(.*)$/);
    if (label && wanted(label[1])) {
      level = 7;
      if (label[2]) out.push(label[2]);
    } else if (label && !label[2] && level === 7) level = 0;
    else if (!level) continue;
    else if (item || !out.length || !/^\s/.test(line)) out.push((item || line).trim());
    else out.push(out.pop() + ' ' + line.trim()); // 上一条的续行
  }
  return out;
}

// 交回里「没做完 / 拿不准」那一节，写「无」就是没有
function leftovers(result) {
  const text = String(result || '').match(/^#{1,4}\s*没做完[^\n]*\n([\s\S]*?)(?=^#{1,4}\s|(?![\s\S]))/m)?.[1] || '';
  const rows = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  return rows.length === 1 && /^[-*\s（(]*无[)）。.]?$/.test(rows[0]) ? [] : rows;
}

function checkLines(checks) {
  const label = { passed: '过', failed: '没过', none: '没自动验' };
  const shown = checks.slice(0, 6);
  let room = 10 - shown.length - (checks.length > shown.length ? 1 : 0);
  const lines = [];
  for (const c of shown) {
    lines.push(`  ${label[c.state]}  ${cut(c.name, 60)}${c.note ? `（${cut(c.note)}）` : ''}`);
    if (c.state !== 'failed') continue;
    const tail = String(c.tail || '').split(/\r?\n/).filter((l) => l.trim()).slice(-Math.min(3, room));
    if (!room || !tail.length) continue;
    room -= tail.length;
    for (const l of tail) lines.push(`      ${cut(l, 120)}`);
  }
  if (checks.length > shown.length) {
    const rest = checks.slice(shown.length);
    lines.push(`  另外 ${rest.length} 条：${['passed', 'failed', 'none'].map((s) => [s, rest.filter((c) => c.state === s).length]).filter(([, n]) => n).map(([s, n]) => `${label[s]} ${n}`).join('，')}`);
  }
  return lines;
}

function reviewLine(run) {
  if (!FORMATIONS[run.formation]?.includes('review')) return null;
  const step = run.steps.find((s) => s.seat === 'reviewer');
  const review = stepJob(step);
  if (step?.state === 'skipped') return `审查：${step.note}`;
  if (step?.state !== 'done' || !review) return '审查：没走完';
  if (!review.mustFix) return `审查：没有必须修的${review.suggestions ? `，另有 ${review.suggestions} 条建议（zk result ${review.id}）` : ''}`;
  const fixed = run.steps.find((s) => s.step === 3)?.state === 'done';
  return `审查：提了 ${review.mustFix} 条必须修（zk result ${review.id}），${fixed ? '原来的人改过一次，改完没有复审' : '还没改完'}`;
}

function nextLines(run, writer, { status, look, files, checks }) {
  if (!writer?.worktree || !fs.existsSync(writer.worktree)) return ['下一步：处理好上面的原因，重新开一局'];
  const drop = `不要就 zk discard ${writer.id}`;
  if (status !== 'done') return [`下一步：接着做用 ${RESUME_TOOL[writer.kind]} resume ${writer.id} "要做什么"，${drop}`];
  if (!files.length) return [`下一步：zk discard ${writer.id} 清掉副本，把派活单写清楚再开一局`];
  const at = `git -C ${C.shQuote(writer.worktree)}`;
  const verify = checks.some((c) => c.state === 'passed') ? '' : `用 zk-check ${writer.id} -- <命令> 验过，`;
  return [
    ...(look.length ? [`看改动：${at} diff ${(run.start || 'HEAD').slice(0, 12)} ；新文件用 ${at} status`] : []),
    `下一步：${verify}合格就 zk adopt ${writer.id} "提交说明"，${drop}`,
  ];
}

export function buildReceipt(run, { status, reason }, results = []) {
  const head = [`验收单｜${run.formation}｜${run.id}`, `任务：${run.taskId ? run.taskId + ' ' : ''}${cut(firstLine(run.task, 120))}`];
  try {
    const writer = lastJob(run, 'writer');
    const files = changedFiles(run);
    const scope = Array.isArray(run.files) ? run.files : [];
    const outside = scope.length ? files.filter((f) => !inScope(scope, f.file)).map((f) => f.file) : [];
    const tests = files.filter((f) => TEST_FILE.test(f.file));
    const standards = acceptance(run.task);
    const wanted = Array.isArray(run.checks) ? run.checks : [];
    const checks = wanted.map((name) => results.find((r) => r.name === name) || { name, state: 'none', note: '没走到这一步' });
    const look = [
      status !== 'done' && '这一局没走完',
      !files.length && '没有改出任何东西',
      tests.length && '动了测试文件',
      !scope.length ? '派活时没写明能改哪些文件' : outside.length && '改了范围以外的文件',
      standards.length && '有标准没法用命令验',
      !checks.length ? '没有自动验收' : checks.some((c) => c.state !== 'passed') && '有验收命令没过或没跑',
    ].filter(Boolean);
    const body = [
      ...head,
      `结论：${look.length ? `必须看改动（${look.join('；')}）` : '可以直接采纳'}`,
      ...(reason ? [`为什么停在这里：${cut(reason)}`] : []),
    ];

    body.push(checks.length ? '验收命令：' : '验收命令：没点名，没自动验', ...checkLines(checks));
    if (standards.length) {
      body.push('验收标准（要人看）：', ...standards.slice(0, 8).map((s) => `  - ${cut(s)}`));
      if (standards.length > 8) body.push(`  还有 ${standards.length - 8} 条，看派活单`);
    } else body.push('验收标准：派活单没写验收标准');

    body.push(files.length ? `改了 ${files.length} 个文件：${files.slice(0, 20).map((f) => f.file).join('、')}${files.length > 20 ? '……' : ''}` : '改了 0 个文件');
    if (outside.length) body.push(`  范围以外：${names(outside, 20)}`);
    if (tests.length) {
      const by = [['A', '新加'], ['M', '改了'], ['D', '删了']].map(([how, word]) => [word, tests.filter((f) => (how === 'M' ? !['A', 'D'].includes(f.how) : f.how === how)).map((f) => f.file)]);
      body.push(`  测试文件：${by.filter(([, list]) => list.length).map(([word, list]) => `${word} ${names(list)}`).join('；')}`);
    }
    const review = reviewLine(run);
    if (review) body.push(review);
    const open = writer ? leftovers(C.readText(C.jobResult(writer.id))) : [];
    if (open.length) body.push('交回里写的没做完、拿不准的：', ...open.slice(0, 5).map((l) => `  ${cut(l)}`));

    const cost = runCost(run.id);
    const tail = [
      `花费：新用量 ${fmtTokens(cost.fresh)}，缓存 ${fmtTokens(cost.cached)}，${cost.jobs} 张单${cost.unmetered ? `（${cost.unmetered} 张没计量）` : ''}`,
      ...nextLines(run, writer, { status, look, files, checks }),
    ];
    return { look, text: [...body.slice(0, MAX_LINES - tail.length), ...tail].join('\n') };
  } catch (e) {
    // 副本坏了、被人删了：验收单出不全也要能收尾
    return { look: ['验收单没算出来'], text: [...head, `结论：必须看改动（验收单没算出来：${cut(e.message)}）`, ...(reason ? [`为什么停在这里：${cut(reason)}`] : [])].join('\n') };
  }
}
