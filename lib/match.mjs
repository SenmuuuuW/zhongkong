// 一场：两种阵型从同一个起点、拿同一份派活单、由同一家的同一个模型各做一份，比完出一张成绩单，收下赢的那份。
// 比的是阵型，不是模型。派活、走步子还是一局那一套（lib/formation-run.mjs），这里只管两局怎么摆在一起、谁赢、以前比过几场。
// 页面的接口在 lib/match-page.mjs，命令是 zk match（lib/zk.mjs）。
//
// 开场有两条路：两种一起开；或者拿走完的单挑、做好的写代码单补一份来比（zk match --from <局号或单号> <阵型>）。
// 普通单只在开场时补记成一局单挑，补的那份没派出去就撤掉这次补记。单挑那一局直接当 a 边：
// 不派活、不重跑，它的 status、steps、receipt 都不改，只写上场号。那一份是用户的东西，没比成就把场号去掉，原样放回去，
// 所以停局、清副本的几处（tickMatch、stopMatch、clearCopies）都只碰这一场自己开的边。
//
// 记在 state/matches/<场号>.json：
//   id、status（running 两边在做、judging 裁判在看、done 分出来了、blocked 没开成、stopped 停掉了）、reason、started、ended、
//   project、taskId、title 任务标题、session、repo、dir、task 派活单全文、files 允许改的范围、checks 两边跑的同一批验收命令、
//   button 写代码的自己能跑 checks 里的哪几条，开场时定下来，两局照同一份（空的就是没有按钮）、
//   maxTokens 每一边的上限、base 起点的提交、same 两边一样的 { role 写的职位, engine, model }、
//   opening 正在开场的进程 { pid, t, added 这次从普通单补记了单挑 }，开好了是 null、broken 没开成的原因、stopRequested、settled 任务状态和通知已经收尾、
//   sides 两边 [{ key a / b, formation, runId, external, reused 是拿来就用的那局单挑（开场时就有 end，别的边没有这一项）,
//     end 这一局走完时记下的结果（见 sideEnd）, fresh, unmetered, mustFix, faults 会出错的是哪几处, said }]、
//   order 裁判看到的第 1 份、第 2 份各是哪一边，每场随机、
//   judge { state: todo / running / done / skipped / failed, note, role, jobId 预定单号, kicked 上次替它起进程的时间, fresh }、
//   verdict { winner, kind, title, detail }，怎么判的见 decide
//
// 没有常驻的进程：一局收尾、裁判说完、后台每分钟各叫一次 tickMatch，看着记录往下推一步，谁叫、叫几次都一样。
import fs from 'node:fs';
import path from 'node:path';
import * as C from './core.mjs';
import * as R from './runs.mjs';
import { firstLine } from './feed.mjs';
import { cannot, castBlocked, castSeats, judgeRole, seatFields } from './formation-seats.mjs';
import { OVER_BUDGET, buildReceipt, buttonNames, clip, hidePaths, lastJob, loopChecks, openRun, playable, resultText, saveCopies, stopRun, writeTask } from './formation-run.mjs';
import { historyEvents } from './history.mjs';
import { runCost } from './ledger.mjs';
import { pathKey, samePath } from './platform.mjs';
import { seatTask } from './relay.mjs';
import { commandText, projectChecks } from './run-checks.mjs';
import { lastRework, plain, runOutcome, whyNotJob, whyNotMatch } from './run-page.mjs';
import { span } from './voices.mjs';
import { dieAsError, discard, fmtTokens, followChain, readJob, roleEngines, seatNow, startRunner, stopJob, withRepoLock } from './zk.mjs';

const { SOLO } = R;
const NO_PID_MS = 10000;
const OPENING_MS = 10 * 60000;
const PAGE_MATCHES = 20;
const MAX_FAULTS = 6;
const BUSY = { busy: '这一场的记录正忙，稍后再试' };

// change：要改的字段，或者一个函数（拿到现在的记录，返回要改的字段；返回空就不改、整个返回 null）
function update(id, change) {
  return C.withLock(R.matchFile(id), () => {
    const cur = R.getMatch(id);
    if (!cur) throw new Error(`这一场 ${id} 的记录这会儿读不出来`);
    const patch = typeof change === 'function' ? change(cur) : change;
    if (!patch) return null;
    const next = { ...cur, ...patch };
    C.writeJSON(R.matchFile(id), next);
    return next;
  }, BUSY);
}

// 派没派过只看文件在不在，和推进器一样：Windows 上别的进程正在写时会一时读不出内容
const dispatched = (jobId) => fs.existsSync(C.jobFile(jobId));

// ---------- 开场之前 ----------
// 有「单挑」时单挑总是 a，别的照点的先后
export const inOrder = (a, b) => (b === SOLO ? [b, a] : [a, b]);

// 写的人只能是 Claude Code 的：要带分身，或者挂着外置 harness
const needsClaude = (plan) => plan.seats.some((s) => s.does === 'write' && R.needsClaude(plan, s.key));

// 两边各由谁上场。写代码的两边必须一样：同一个职位、同一家、同一个模型，不然比的就不是阵型了。
// 有一边只有 Claude Code 写得了，两边就都由它来写；否则用点了名的那家，再不然用这个职位现在的那家。审的人照旧。
// 返回 { same 写的人 { role, engine, model }, claude 因为哪一种换成了 Claude Code（没换是空的）, sides: [{ plan, cast, blocked }] }
export function lineUp(plans, { writer, reviewer, engine = null }) {
  const forced = plans.find(needsClaude);
  // 换家、顶班先算好：记的是现在真会来写的那家，后开的、中途才轮到写的那边也还是它
  const wanted = seatNow(writer, engine || writer.engine).engine;
  const use = forced ? 'claude' : wanted;
  const now = seatNow(writer, use);
  // 只能用 Claude Code、它又来不了的，不让别家替：替了一边，两边就不一样了
  const off = C.engineIsOff(use) ? `两边都要由 ${C.ENGINE_NAME[use]} 来写，它现在停用着。去「团队」页启用以后再开。`
    : now.engine !== use ? `两边都要由 ${C.ENGINE_NAME[use]} 来写，它现在接不了活。等它的额度恢复、顶班换回来以后再开。` : '';
  const seen = new Map();
  return {
    same: { role: writer, engine: now.engine, model: now.model },
    claude: forced && wanted !== 'claude' ? forced.name : '',
    sides: plans.map((plan) => {
      const cast = castSeats(plan, { roles: { writer, reviewer }, engine: use, same: true, seen });
      return { plan, cast, blocked: playable(plan) || castBlocked(cast) || off };
    }),
  };
}

// 为了迁就其中一种，两边都换成了 Claude Code：开场的命令和页面说的是同一句
export const claudeNote = (name) => `「${name}」只有 ${C.ENGINE_NAME.claude} 写得了，两边都由它来写。`;

// 分不出来时要请裁判，一个都没有就先别开
export const judgeBlocked = () => (judgeRole() ? '' : '职位表里没有审查的职位，没人当裁判。去「团队」页加一个再来。');

// 两边跑同一批验收命令，不然条数没法比：没点名就是登记过的全部。没打开自动验收，登记了也跑不了，两边都不跑。
// 有循环的，缺登记、没打开都开不了，由 loopChecks 说清怎么办
export function matchChecks(repo, plans, wanted = []) {
  const loop = plans.find((plan) => plan.steps.some((s) => s.do === 'check'));
  if (loop) return loopChecks({ formation: loop.name, repo, checks: wanted });
  const { auto, commands } = projectChecks(C.projectOf(repo));
  const unknown = wanted.filter((name) => !commands.some((c) => c.name === name));
  if (unknown.length) throw new Error(`这几条验收命令没登记：${unknown.join('、')}。登记用 zk-check --allow <名字> -- <命令>。`);
  if (!auto) return [];
  return wanted.length ? wanted : commands.map((c) => c.name);
}

// 裁判以前平均花多少，没请过是 null
export function judgeAverage() {
  const judged = R.readMatches().map((m) => m.judge?.fresh).filter((n) => n > 0);
  return judged.length ? judged.reduce((sum, n) => sum + n, 0) / judged.length : null;
}

// 大概要花多少：要开的这几边以前的平均，加上裁判以前的平均。有一边没跑过就估不出来
export function estimate(totals) {
  if (totals.some((t) => t.avgFresh === null)) return null;
  return Math.round(totals.reduce((sum, t) => sum + t.avgFresh, judgeAverage() ?? 0));
}

// ---------- 先单挑，不放心再补一份 ----------
const elapsed = ({ started, ended }) => Math.max(0, Date.parse(ended) - Date.parse(started)) || 0;
const workTime = (jobs) => jobs.reduce((sum, j) => sum + elapsed(j), 0);

// 只记了单子、局还没写成就断了，仍是普通单。文件在但一时读不出来的不能另开一局。
const hasRun = (id) => R.isRunId(id) && fs.existsSync(R.runFile(id));

// readJobs 新的在前。单号可能指着返工、换人或重试以前的那张，按副本找齐。
function copyJobs(id, jobs) {
  const job = jobs.find((j) => j.id === id);
  if (!job) return [];
  return job.worktree ? jobs.filter((j) => samePath(j.worktree, job.worktree)) : [job];
}

// 只算，不记。局号、指纹、验收单等占住副本再补，算指纹会写临时索引。
function soloFrom(copy) {
  const job = copy[0];
  const { project, taskId, session, repo, worktree, cwd, start, ended } = job;
  const first = copy.at(-1);
  return {
    formation: SOLO, plan: R.planOf({ formation: SOLO }), status: 'done', settled: true,
    project, taskId, session, repo, worktree, start, dir: repo && worktree && cwd ? path.join(repo, path.relative(worktree, cwd)) : repo,
    files: [], checks: [], seats: { writer: { role: job.role?.id, engine: job.kind } },
    started: first.started, ended, workMs: workTime(copy),
    task: seatTask(job), steps: [{ step: 1, seat: 'writer', state: 'done', jobId: first.id, last: job.id }],
  };
}

// 单挑结束后手动返工，原局的步骤和验收仍指向当时的单。只给这场补上后来的要求，
// 不把原单上「只许改这些文件」等随阵型加的说明再抄一遍。
function withRework(run, jobs) {
  const latest = lastRework(run, jobs);
  if (!latest) return run;
  const copy = jobs.filter((j) => j.mode === 'write' && samePath(j.worktree, run.worktree));
  const extra = seatTask(latest).slice(seatTask(lastJob(run, 'writer')).length);
  return { ...run, task: run.task + extra, workMs: workTime(copy), reworkedBy: latest.id };
}

export async function readFrom(id) {
  if (R.isRunId(id)) return withRework(await R.readRun(id), C.readJobs());
  const jobs = C.readJobs();
  const copy = copyJobs(id, jobs);
  if (!copy.length) return null;
  const { run } = copy[0];
  return hasRun(run) ? withRework(await R.readRun(run), jobs) : soloFrom(copy);
}

// 没补记前只在内存里给同一副本的单标同一个号，保留别的单，续接时才能扣掉会话里以前的用量。
export function fromCost(run) {
  if (run.id) return runCost(run.id);
  const id = run.steps[0].last;
  return runCost(id, C.readJobs().map((j) => (run.worktree && samePath(j.worktree, run.worktree) ? { ...j, run: id } : j)));
}

// 写代码的自己能跑哪几条测试。这是权限：补的那份只能有那一局当时就有、现在也还开着的，用户后来关掉了就没有
export const buttonFrom = (run) => buttonNames(run.repo, run.checks).filter((name) => run.button?.includes(name));

// 验收过了几条要能放在一起比：那一局验过的，补的那份也要能照样验。不能的说清原因
function checksGone(run, job, plan) {
  const wanted = run.checks || [];
  if (!wanted.length) {
    return plan.steps.some((s) => s.do === 'check') ? `「${plan.name}」靠验收命令判对错，${SOLO}那一局没有点验收命令，补不了。想比这两种，就选好命令，两种一起开。` : '';
  }
  const { auto, commands } = projectChecks(C.projectOf(run.repo));
  const names = (list) => list.map((name) => `「${name}」`).join('、');
  const gone = wanted.filter((name) => !commands.some((c) => c.name === name));
  if (gone.length) return `${SOLO}那一局用的验收命令${names(gone)}现在没登记了，另一份没法照样验。登记回来再开。`;
  if (!auto) return `${SOLO}那一局跑过验收命令，这个项目的自动验收现在关着，另一份没法照样验。打开再来。`;
  // 过了几条看的是验收单（见 sideEnd），以前的局、验收单没算出来的没有这个数，也不能比
  const odd = wanted.filter((name) => {
    const cmd = commandText(commands.find((c) => c.name === name).argv);
    return !run.receipt?.checks || !job.checks?.some((c) => c.kind === 'run' && c.cmd === cmd);
  });
  return odd.length ? `验收命令${names(odd)}在${SOLO}那一局没跑过，或者后来改过，两边过了几条没法放在一起比。想比就两种一起开。` : '';
}

// 拿走完的那局单挑当一边，只补另一份。写的人照它最后真正写的那张单：职位、哪一家、哪个模型，职位表后来改了、中途换过人都以那张单为准。
// plan 是补的那种，没给就只排单挑那边。返回 { same 和 lineUp 的一样, sides, no 现在为什么不能开 }，命令和页面都问这里
export function lineUpFrom(run, plan) {
  const checked = lastJob(run, 'writer');
  const job = run.reworkedBy ? C.getJob(run.reworkedBy) : checked;
  const role = C.findRole(job?.role?.id);
  const writer = role?.mode === 'write' ? role : null;
  const { kind: engine = null, model = null } = job || {};
  const line = (p) => {
    const cast = castSeats(p, { roles: { writer }, engine, same: true });
    for (const { key, does } of p.seats) if (does === 'write') cast[key] = { ...cast[key], now: { engine, model, queued: false } };
    return { plan: p, cast, blocked: '' };
  };
  const plans = [R.planOf(run), plan].filter(Boolean);
  const sides = writer ? plans.map(line) : [];
  const other = plan && sides[1];
  if (other) {
    const name = C.ENGINE_NAME[engine];
    const now = seatNow(writer, engine);
    const off = cannot(engine) || (now.engine !== engine || now.queued ? '它现在接不了活' : '');
    other.blocked = playable(plan)
      || (needsClaude(plan) && engine !== 'claude' ? `「${plan.name}」只有 ${C.ENGINE_NAME.claude} 写得了，${SOLO}那份是 ${name} 写的，写的人不一样就没法比。想比这两种，就两种一起开。` : '')
      || (off ? `${SOLO}那份是 ${name} 写的，另一份也要由它来写，${off}。等它能接活了再来。` : '')
      || castBlocked(other.cast);
  }
  const unavailable = whyNotMatch(run, { checkHead: true, job: checked });
  const no = unavailable
    || (writer ? '' : `写${SOLO}那份的职位不在了，或者不写代码了，另一份没法由同一个人来写。`)
    || other?.blocked || judgeBlocked() || (plan ? checksGone(run, checked, plan) : '');
  return { same: { role: writer, engine, model }, sides, no, unavailable };
}

// 占住那一局：和收下、不要、建副本拿同一把锁，锁里再看一次。同时点了「收下」和「开始比」只成一个，连点两下也只开得了一场。
// 先把同一个副本的单都挂到补记的局上，再写局、写场、给局记场号。哪一步断了都不动副本。
function claim(id, from, runId, save) {
  withRepoLock(from.repo, () => {
    const jobs = C.readJobs();
    const copy = from.id ? null : copyJobs(from.steps[0].last, jobs);
    if (copy?.length === 0) throw new Error('没有开场。没有这张单，刷新页面再看看。');
    const existing = from.id || (hasRun(copy[0].run) && copy[0].run);
    const run = existing ? withRework(R.getRun(existing), jobs) : soloFrom(copy);
    const no = whyNotMatch(run, { checkHead: true, jobs });
    if (no) throw new Error(`没有开场。${no}`);
    if (from.id !== run.id || from.reworkedBy !== run.reworkedBy || (copy && copy[0].id !== from.steps[0].last)) throw new Error('没有开场。这份副本后来又有人接着做了，刷新后再来比。');
    // 单挑那份的结果只在这里算一次，后面不再重算。这会儿读不出改动、什么都没改的，开了也收不了它，还白花一份：先拦下，什么都不留
    const counted = countFiles(run);
    const end = sideEnd(run, counted);
    if (end.state !== 'done') throw new Error(`没有开场。${SOLO}那份${end.note.replace(/。$/, '')}，没法拿来比。`);
    try {
      if (copy) {
        for (const j of copy) C.updateJob(j.id, { run: runId, seat: 'writer', step: 1 });
        run.id = runId;
        run.steps[0].tree = counted.tree;
        R.createRun({ ...run, receipt: buildReceipt(run, run) });
      }
      save(end);
      R.updateRun(runId, { match: id });
    } catch (e) {
      if (copy) undoAdded(id, runId);
      fs.rmSync(R.matchFile(id), { force: true });
      throw e;
    }
  }, { waitMs: 30000, busy: '另一个对话正在往这个目录合并，等了 30 秒还没完，稍后再开。' });
}

// 另一份没派出去才撤销补记。要在仓库锁里做，先删局，断在清单子时剩下的也都能按普通单处理。
function undoAdded(id, runId) {
  const run = R.getRun(runId);
  if (!run && hasRun(runId)) throw new Error('这一局的记录这会儿读不出来。');
  if (run?.match && run.match !== id) return;
  if (run) R.removeRun(runId);
  for (const j of C.readJobs()) {
    if (j.run === runId) C.updateJob(j.id, { run: undefined, seat: undefined, step: undefined });
  }
}

// 没比成，把单挑那一局放回去：去掉场号，它就还是走完的那一局，能照旧收下、不要，或者再拿来比。做几次都一样
function giveBack(id, runId) {
  if (fs.existsSync(R.runFile(runId))) R.updateRun(runId, (run) => (run.match === id ? { match: undefined } : null));
}

// 这一场还管着哪几边：没比成的，单挑那份已经放回去了，收下、不要都去它自己那一局
export const heldSides = (m) => m.sides.filter((s) => !s.reused || !['blocked', 'stopped'].includes(m.status));

// ---------- 开一场 ----------
// 先把这一场记下来，两局的局号也先定好，再一局接一局地开。sides、same 是 lineUp 给的，base 是起点的提交。
// 第一局没开成就当没来过；第二局没开成，把第一局停掉、副本清掉，不留半场。原因都抛出去。
// from：拿来当 a 边的那局单挑，sides、same 是 lineUpFrom 给的。只开 b 边，没开成也当没来过，把那一局放回去
export async function openMatch({ sides, same, from = null, ...fields }, { take } = {}) {
  const id = C.newId('match');
  const added = from && !from.id;
  const runIds = [from?.id || C.newId('run')];
  while (runIds.length < 2) {
    const next = C.newId('run');
    if (next !== runIds[0]) runIds.push(next);
  }
  const file = R.matchFile(id);
  // 写代码的自己能不能跑测试、能跑哪几条，两边必须一样：在这里算一次，两局都拿它。开第二局之前用户刚好关掉，也不会一边有一边没有
  const button = from ? buttonFrom(from) : buttonNames(fields.repo, fields.checks);
  // 续接不再提醒，取单挑最初派给写的人的那一张。普通单补记的单挑也有这个单号。
  const hints = from && C.getJob(from.steps[0].jobId)?.hints;
  const save = (soloEnd) => C.withLock(file, () => C.writeJSON(file, {
    v: 1, id, status: 'running', reason: '', started: C.now(), ...fields, button,
    same: { role: same.role.id, engine: same.engine, model: same.model },
    opening: { pid: process.pid, t: Date.now(), ...(added ? { added: true } : {}) },
    // external：写代码的位置挂着哪一套外面的 harness、是哪一版
    sides: sides.map(({ plan, cast }, i) => ({ key: 'ab'[i], formation: plan.name, runId: runIds[i],
      external: Object.values(cast).find((s) => s.pack)?.pack ?? null, ...(soloEnd && !i ? { reused: true, end: soloEnd } : {}) })),
    order: Math.random() < 0.5 ? ['a', 'b'] : ['b', 'a'],
    judge: { state: 'todo', note: '' }, verdict: null,
  }), BUSY);
  if (from) claim(id, from, runIds[0], save);
  else save();

  const { base, project, taskId, session, repo, dir, task, files, checks, maxTokens } = fields;
  const jobs = [];
  const notes = [];
  for (const [i, { plan, cast }] of sides.entries()) {
    if (from && !i) continue;
    try {
      // sealed：两边都只读得到自己的副本，读不到对方的，挂着外置 harness 的那边也不会读得比另一边少。
      // system：任务刚由这一场的第一局认领过，不用再查；补一份的没有这一局，照常查
      const opened = openRun({ id: runIds[i], match: id, base, sealed: true, model: same.model, formation: plan.name, plan,
        project, taskId, session, repo, dir, task, ...seatFields(cast), files, checks, button,
        ...(hints?.length ? { hints } : {}),
        maxTokens: Math.min(maxTokens, plan.stops.budget ?? Infinity) }, { take, system: i > 0 && !from });
      jobs.push(...opened.jobs);
      notes.push(...Object.values(opened.run.seatNotes || {}));
    } catch (e) {
      if (i && !from) {
        update(id, { opening: null, broken: e.message });
        await tickMatch(id);
      } else {
        // 开不成的那一局什么都没留下（openRun）。先放回去再删场的记录：断在中间，后台还能照着记录放
        if (added) withRepoLock(from.repo, () => undoAdded(id, runIds[0]));
        else if (from) giveBack(id, from.id);
        fs.rmSync(file, { force: true });
      }
      throw e;
    }
  }
  const match = update(id, { opening: null });
  if (match.stopRequested) await stopMatch(id); // 开到一半被叫停的，后开的那一局还没停
  return { match, jobs, notes };
}

// ---------- 一边走完时的结果 ----------
// 这一边改了多少，{ files, tree, why }。副本没了、读不出来的 files 是 null，why 是为什么
function countFiles(run) {
  const why = '读不出改了什么';
  if (!run.worktree || !fs.existsSync(run.worktree)) return { files: null, why };
  try {
    const tree = C.checkTree(run.worktree);
    const diff = C.git(run.worktree, ['diff', '--numstat', '--no-renames', run.start || 'HEAD', tree]);
    if (!diff.ok) throw new Error(diff.err);
    const rows = diff.out.split('\n').filter(Boolean).map((l) => l.split('\t'));
    const sum = (i) => rows.reduce((n, row) => n + (Number(row[i]) || 0), 0); // 图片这类没有行数，写的是 -
    return { files: { count: rows.length, add: sum(0), del: sum(1) }, tree, why: '' };
  } catch (e) {
    return { files: null, why: C.NESTED_RE.test(e.message) ? e.message : why }; // 里面嵌着别的 Git 仓库的，说清怎么办
  }
}

// 后面判输赢、出成绩单都看记下的这一份，不再去翻副本：副本可能已经收下、清掉了。
// state：done 做成了、也改出了东西，stopped 用户叫停的，failed 别的
function sideEnd(run, counted) {
  if (!run) return { state: 'failed', note: '这一局的记录找不到了', checks: null, files: null, ms: 0, jobId: null };
  const { files, why } = counted || countFiles(run);
  const ok = run.status === 'done' && files?.count > 0;
  const stopped = run.status === 'stopped' && !String(run.reason).startsWith(OVER_BUDGET);
  const { passed = 0, total = 0 } = run.receipt?.checks || {};
  return {
    state: ok ? 'done' : stopped ? 'stopped' : 'failed',
    note: ok ? '' : run.status !== 'done' ? run.reason || '没走完' : files ? '没有改出任何东西' : why,
    checks: total ? { passed, total } : null,
    files,
    ms: run.workMs ?? elapsed(run),
    jobId: run.reworkedBy ?? lastJob(run, 'writer')?.id ?? null,
  };
}

const withCosts = (sides, jobs) => sides.map((s) => {
  const { fresh, unmetered } = runCost(s.runId, jobs);
  return { ...s, fresh, unmetered };
});

// ---------- 判输赢 ----------
// 名字是英文的，和中文挨着时空一格
const pad = (name) => `${/^\w/.test(name) ? ' ' : ''}${name}${/\w$/.test(name) ? ' ' : ''}`;
const tidy = (s) => s.replace(/ {2,}/g, ' ').replace(/([，。：；（「]) /g, '$1').replace(/。+$/, '。').trim();
const metered = (s) => s.fresh > 0 && !s.unmetered;
const saved = (part) => (part >= 0.47 && part <= 0.53 ? '一半' : ` ${Math.round(part * 100)}% `);

// 一边做得更好时，值不值：看它花了另一边的几倍。reason 是好在哪，整句
function worth(kind, win, lose, reason) {
  const [w, l] = [pad(win.formation), pad(lose.formation)];
  const say = (title, detail) => ({ winner: win.key, kind, title: tidy(title), detail: tidy(detail) });
  if (!metered(win) || !metered(lose)) return say(`${w}做得更好`, `${reason}用量没记全，花费没法比。`);
  const part = win.fresh / lose.fresh;
  const times = Math.round(part * 10) / 10;
  if (times > 1) return say(`${w}值这个钱`, `花了${l} ${times} 倍的钱，但${reason}`);
  if (part > 0.95) return say(`${w}做得更好`, `花的钱差不多，但${reason}`);
  return say(`${w}又好又省`, `比${l}省了${saved(1 - part)}的钱，而且${reason}`);
}

// 谁赢了，从上往下看，分出来就停。只看传进来的，不读文件。
// sides 依次是 a、b：{ key, formation, ok 做成了没有, note 没做成的原因, checks, fresh, unmetered }。
// judged 是裁判说的：{ mustFix: { a, b } 各有几处会出错的地方, pick: a / b / same, why 好在哪, note 没听成的原因 }，认不出来的是 null。
// 没给 judged、又非请裁判不可的，返回 null
export function decide(sides, judged = null) {
  const [a, b] = sides;
  const say = (winner, kind, title, detail) => ({ winner, kind, title: tidy(title), detail: tidy(detail) });
  const failed = (s) => `${pad(s.formation)}没做成：${s.note.replace(/[。；]+$/, '')}`;
  if (!a.ok && !b.ok) return say(null, 'none', '两种都没做成', `${failed(a)}；${failed(b)}。`);
  if (!a.ok || !b.ok) {
    const [win, lose] = a.ok ? [a, b] : [b, a];
    return say(win.key, 'only', `只有${pad(win.formation)}做成了`, `${failed(lose)}。`);
  }

  const passed = (s) => s.checks?.passed ?? 0;
  if (passed(a) !== passed(b)) {
    const [win, lose] = passed(a) > passed(b) ? [a, b] : [b, a];
    return worth('checks', win, lose, `验收命令它过了 ${passed(win)} 条，${pad(lose.formation)}${passed(lose) ? `只过了 ${passed(lose)} 条` : '一条都没过'}。`);
  }

  if (!judged) return null;
  const unclear = () => say(null, 'unclear', '没分出高下，你来看', `${judged.note || '裁判的话认不出来'}。两份都留着，看过再挑一份收。`);
  const bad = judged.mustFix;
  if (!Number.isInteger(bad.a) || !Number.isInteger(bad.b)) return unclear();
  if (bad.a !== bad.b) {
    const [win, lose] = bad.a < bad.b ? [a, b] : [b, a];
    const l = pad(lose.formation);
    return worth('mustFix', win, lose, bad[win.key] ? `它比${l}少漏了 ${bad[lose.key] - bad[win.key]} 处会出错的地方。`
      : `${l}漏了 ${bad[lose.key]} 处会出错的地方，它没漏。`);
  }
  if (!judged.pick) return unclear();
  if (judged.pick !== 'same') {
    const [win, lose] = judged.pick === 'a' ? [a, b] : [b, a];
    const why = (judged.why || '').replace(/[。；，]+$/, '');
    return worth('judge', win, lose, `裁判看下来它做得更好${why ? `：${why}` : ''}。`);
  }

  const full = (s) => !s.checks || s.checks.passed === s.checks.total;
  const tie = bad.a ? `两份差不多，各有 ${bad.a} 处会出错的地方` : full(a) && full(b) ? '两份都做对了' : '两份差不多，验收命令都没全过';
  if (!metered(a) || !metered(b)) return say(null, 'even', '这件活，两种都行', `${tie}。用量没记全，花费没法比。`);
  const [cheap, dear] = a.fresh <= b.fresh ? [a, b] : [b, a];
  // 差 20% 以上：贵的那边至少花了便宜的 1.2 倍。再小的差别，重跑一次可能就反过来
  if (dear.fresh < cheap.fresh * 1.2) return say(null, 'even', '这件活，两种都行', `${tie}，花的钱也差不多。`);
  const [c, d] = [pad(cheap.formation), pad(dear.formation)];
  return cheap.formation === SOLO
    ? say(cheap.key, 'cheaper', '这件活，单挑就够了', `${tie}，${d}花了 ${Math.round(dear.fresh / cheap.fresh * 10) / 10} 倍的钱，没多换来什么。`)
    : say(cheap.key, 'cheaper', `这件活，${c}更划算`, `${tie}，${c}省了${saved(1 - cheap.fresh / dear.fresh)}的钱。`);
}

// ---------- 裁判 ----------
// 两份只叫第 1 份、第 2 份：是什么阵型、谁写的、有没有画过图纸，一个字都不告诉他，知道了就会偏心
const judgeTask = (m, files) => [
  `同一张派活单，有两份做好的改动。请你对照派活单，先逐份找会出错的地方，再说哪一份更好。
每一份的改动各是一个文件，都读完再说：
${files.map(({ name, file }) => `- ${name}：${file}`).join('\n')}`,
  `「会出错的地方」只算这几种：正常使用里真的会出错的、会丢数据的、派活单要求了却没做到的。每一处写清是哪个文件、在什么情况下、会怎样。风格、命名、还可以更好的都不算。没有就写 0，不要凑数。
哪一份更好：确实说得出好在哪才选一份，说不出来就写差不多。只看做得怎么样，不用猜是谁做的、怎么做的。`,
  `不用你平时的格式，照下面的样子写，N 换成数字，前后不要写别的：

## 第 1 份
会出错的地方：N 处
- 哪个文件，在什么情况下，会怎样
一句话：写给不懂代码的人看，做到了什么、漏了什么

## 第 2 份
会出错的地方：N 处
- 哪个文件，在什么情况下，会怎样
一句话：写给不懂代码的人看，做到了什么、漏了什么

结论：选第 N 份（分不出来就写「结论：差不多」）
为什么：一句话`,
  `派活单：\n${writeTask(m)}`,
].join('\n\n');

const COPY_HEAD = /^[\s#>*_-]*第\s*(\d+)\s*份[\s*_]*[：:]?[\s*_]*$/;
const COUNT = /^[\s>*_-]*会出错的地方[\s*_]*[：:][\s*_]*(\d+)\s*处/;
const FAULT = /^\s*[-*•]\s+(.+?)\s*$/;
const SAID = /^[\s>*_-]*一句话[\s*_]*[：:][\s*_]*(.+?)[\s*_]*$/;
const END = /^[\s#>*_-]*结论[\s*_]*(?:[：:](.*))?$/;
const PICK = /^[\s>*_`「]*(?:选第\s*(\d+)\s*份|(差不多))(?=[\s*_`」，。,.：:；;（(]|$)/;
const WHY = /^[\s>*_-]*为什么[\s*_]*[：:][\s*_]*(.+?)[\s*_]*$/;

// 认裁判的话：{ mustFix: [第 1 份几处, 第 2 份几处], faults: [各是哪几处], said: [各一句], pick: 0 差不多 / 1 / 2, why }。
// 没写、写了几个不一样的都是 null，不猜
export function readJudge(text) {
  const copies = [1, 2].map(() => ({ counts: new Set(), faults: [], said: '' }));
  const picks = new Set();
  let why = '';
  let copy = null; // 正在读哪一份
  let ending = false;
  for (const line of String(text ?? '').split(/\r?\n/)) {
    const head = line.match(COPY_HEAD);
    const end = line.match(END);
    if (head) {
      copy = copies[head[1] - 1] || null;
      ending = false;
      continue;
    }
    if (end) ending = true;
    if (ending) {
      const pick = (end ? end[1] || '' : line).match(PICK);
      if (pick) picks.add(pick[2] ? 0 : Number(pick[1]));
      why ||= line.match(WHY)?.[1] || '';
      continue;
    }
    const count = copy && line.match(COUNT);
    const said = copy && line.match(SAID);
    if (count) copy.counts.add(Number(count[1]));
    else if (said) copy.said ||= said[1];
    else if (copy && FAULT.test(line)) copy.faults.push(line.match(FAULT)[1]);
  }
  const only = (set) => (set.size === 1 ? [...set][0] : null);
  const pick = only(picks);
  return { mustFix: copies.map((c) => only(c.counts)), faults: copies.map((c) => c.faults), said: copies.map((c) => c.said), pick: [0, 1, 2].includes(pick) ? pick : null, why };
}

// 请裁判。先把单号记下来再派：派到一半断了，下次照同一个单号补，不会请两个。返回这一场现在的记录
function callJudge(m, runs) {
  const role = m.judge.role ? C.findRole(m.judge.role) : judgeRole();
  if (!role) throw new Error('职位表里没有审查的职位');
  const cur = m.judge.jobId ? m : update(m.id, (now) => (now.judge.jobId || now.stopRequested ? null
    : { status: 'judging', judge: { ...now.judge, state: 'running', role: role.id, jobId: C.newId(C.ID_PREFIX[role.engine]) } })) || R.getMatch(m.id);
  const jobId = cur.judge.jobId;
  if (!jobId || dispatched(jobId)) return cur;
  C.withLock(R.matchFile(m.id), () => {
    if (dispatched(jobId) || R.getMatch(m.id)?.stopRequested) return;
    const files = saveCopies(jobId, cur.order.map((key, i) => {
      const { worktree, start } = runs[cur.sides.findIndex((s) => s.key === key)];
      return { name: `第 ${i + 1} 份`, worktree, start, tree: C.checkTree(worktree) };
    }), { apart: true });
    const flags = { ...(m.project ? { project: m.project } : {}), ...(m.taskId ? { task: m.taskId } : {}), system: true };
    try {
      dieAsError(() => readJob(roleEngines(role, {}), 'read', m.dir, judgeTask(m, files), flags, role,
        { play: { id: jobId, match: m.id, sealed: true, diffFile: files[0].file } }));
    } catch (e) {
      if (!dispatched(jobId)) throw e;
      console.error(`${jobId} 挂上了，没起来：${e.message}`); // 后面等的时候会替它起
    }
  }, BUSY);
  return cur;
}

// 单子挂上了、派它的进程就没了：过一会儿还没有进程号，就替它起。同时来看的可能有好几个，只让一个去起
function kick(m, job) {
  const late = (t) => Date.now() - t > NO_PID_MS;
  if (!late(Date.parse(job.started))) return;
  if (!update(m.id, (cur) => (late(cur.judge.kicked || 0) ? { judge: { ...cur.judge, kicked: Date.now() } } : null))) return;
  const now = C.getJob(job.id);
  if (now?.status !== 'running' || now.pid) return;
  if (now.stopRequested) C.updateJob(now.id, { status: 'stopped', ended: C.now() });
  else startRunner(now);
}

// 裁判说完没有：没说完返回 null，说完了返回 { job 最后那张单 }，中途换过人、重试过的顺着找。只看一眼，不在这里等
async function judgeOver(m) {
  const { jobId } = m.judge;
  if (!dispatched(jobId)) return m.stopRequested ? { job: null } : null;
  let waiting;
  const r = await followChain(jobId, { afterMeeting: true, tick: (job, what) => { waiting = what; return true; } });
  if (r.missing) return dispatched(r.missing) ? null : { job: null };
  if (!r.gaveUp) return { job: r.job };
  if (waiting === 'job' && r.job.status === 'running' && !r.job.pid) kick(m, r.job);
  return m.stopRequested && waiting === 'meeting' ? { job: r.job } : null;
}

// 「第 1 份」换成看的人认得的叫法。页面当纯文字放，代码两边的反引号会露出来，去掉
const rename = (text, words) => text.replaceAll('`', '').replace(/第\s*([12])\s*份/g, (_, n) => words[n - 1]);

// 裁判的话对回 a、b 两边：{ state, note, mustFix, faults, said, pick, why }。没做成的不猜，两边都是 null
function hear(m, job) {
  const none = (note) => ({ state: 'failed', note, mustFix: { a: null, b: null }, faults: {}, said: { a: '', b: '' }, pick: null, why: '' });
  if (!job) return none('裁判的记录找不到了');
  if (job.needsHuman) return none('裁判动了不该动的文件，他说的不算');
  if (job.status !== 'done') return none(job.status === 'stopped' ? '裁判被停掉了' : `裁判没做成${job.quota ? `，${C.ENGINE_NAME[job.kind]} ${job.quota.reason}` : ''}`);
  const read = readJudge(resultText(job));
  const bySide = (list) => Object.fromEntries(m.order.map((key, i) => [key, list[i]]));
  const words = (i) => (i ? ['另一份', '这份'] : ['这份', '另一份']);
  const clear = read.mustFix.every(Number.isInteger) && (read.pick !== null || read.mustFix[0] !== read.mustFix[1]);
  return {
    state: 'done', note: clear ? '' : '裁判的话认不出来',
    mustFix: bySide(read.mustFix),
    faults: bySide(read.faults.map((list, i) => list.slice(0, MAX_FAULTS).map((s) => clip(rename(s, words(i)), 300)))),
    said: bySide(read.said.map((s, i) => clip(rename(s, words(i)), 200))),
    pick: read.pick === null ? null : read.pick ? m.order[read.pick - 1] : 'same',
    why: clip(rename(read.why, m.order.map((key) => pad(m.sides.find((s) => s.key === key).formation))), 120),
  };
}

// ---------- 往下推 ----------
const beingOpened = (m) => !!m.opening && C.isAlive(m.opening.pid) && Date.now() - m.opening.t < OPENING_MS;

// 这一场自己开的那几边。拿来就用的单挑不在里面：停局、清副本都只对着这几边做
const ownSides = (m) => m.sides.filter((s) => !s.reused);

// 没开成的一场：开出来的那一局刚起步就停了，用户没看过，副本直接清掉
function clearCopies(m) {
  const jobs = C.readJobs().filter((j) => j.worktree && !j.outcome && ownSides(m).some((s) => s.runId === j.run));
  for (const job of new Map(jobs.map((j) => [j.worktree, j])).values()) {
    try { dieAsError(() => discard(job.id)); } catch (e) { console.error(`${job.id} 的副本没清掉：${e.message}`); }
  }
}

// 这一场结束：任务状态改一次，分出来的发一条通知。中间断了，下次会接着做这一段
function settle(m) {
  if (m.broken) clearCopies(m);
  const solo = m.sides.find((s) => s.reused);
  // 放回去要在标收尾之前：中间断了，下次还会再放一遍
  if (solo && m.status !== 'done') giveBack(m.id, solo.runId);
  return update(m.id, (cur) => {
    if (cur.settled) return null;
    // 没比成又有单挑那份的，补的那份派出去过才把任务改成了进行中，没派过的不用改
    const runs = (cur.status === 'done' ? cur.sides : ownSides(cur)).map((s) => R.getRun(s.runId)).filter(Boolean);
    // 局的记录坏了、读不出来的，从单子里认
    const job = runs.map((run) => lastJob(run, 'writer') || lastJob(run)).filter(Boolean).at(-1)
      || (cur.status === 'done' ? null : C.readJobs().find((j) => ownSides(cur).some((s) => s.runId === j.run)));
    const { verdict } = cur;
    if (job) {
      try {
        // 没比成的：单挑那份还等着验收，没有它才是从头开始。两种都没做成的没有东西可验收，要人看一眼
        C.settleTask(job, cur.status !== 'done' ? (solo ? 'review' : 'todo') : verdict.kind === 'none' ? 'blocked' : 'review', { runEnd: true });
      } catch (e) {
        if (e instanceof C.LockBusyError) throw e;
        console.error(`没改成任务状态：${e.message}`);
      }
    }
    if (cur.status === 'done' && C.loadConfig().notify?.jobs) {
      C.macNotify(...C.noticeArgs('match-done', { 项目: cur.project, 任务: cur.title, 内容: verdict.title },
        cur.project ? { link: C.pageLink({ project: cur.project, view: 'flow' }) } : {}));
    }
    return { settled: true };
  }) || R.getMatch(m.id);
}

const NO_JUDGE = { none: '两边都没做成，不用比', only: '只有一边做成，不用比', checks: '验收命令已经分出来了，没请裁判' };

// 看这一场走到哪了，能往下推就推一步。返回现在的记录，没有这一场返回 null
export async function tickMatch(id) {
  let m = R.getMatch(id);
  if (!m || m.settled || beingOpened(m)) return m;
  if (!R.comparing(m)) return settle(m);
  if (m.opening) {
    // 补记完就断了，另一局连记录都没有，没有推进器会接着派。
    if (m.opening.added && !hasRun(m.sides[1].runId) && !C.readJobs().some((j) => j.run === m.sides[1].runId)) {
      withRepoLock(m.repo, () => {
        undoAdded(id, m.sides[0].runId);
        fs.rmSync(R.matchFile(id), { force: true });
      });
      return null;
    }
    // 开场的进程没了。两局都有了记录就算开好了，没派出去的推进器会补；不然当没开成
    const whole = m.sides.every((s) => fs.existsSync(R.runFile(s.runId)));
    m = update(id, (cur) => (cur.opening ? { opening: null, ...(whole ? {} : { broken: '开到一半断了' }) } : null)) || R.getMatch(id);
  }
  if (m.broken) for (const s of ownSides(m)) if (R.getRun(s.runId)) await stopRun(s.runId);

  const runs = await Promise.all(m.sides.map((s) => R.readRun(s.runId)));
  // 文件在、只是这会儿读不出来的，下次再看，不能当成没了。
  // 用户已经叫停的不等：自己开的那边记录坏了（写到一半断电），一直等下去就停不下来，单挑那份也还不回去
  if (runs.some((run, i) => !run && !(m.stopRequested && !m.sides[i].reused) && fs.existsSync(R.runFile(m.sides[i].runId)))) return m;
  // 先走完的那边先记下来，不等另一边，页面上马上看得到
  const ends = m.sides.map((s, i) => s.end || (R.unfinished(runs[i]) ? null : sideEnd(runs[i])));
  if (ends.some((end, i) => end && !m.sides[i].end)) {
    m = update(id, (cur) => ({ sides: cur.sides.map((s, i) => (s.end || !ends[i] ? s : { ...s, end: ends[i] })) }));
  }
  if (!ends.every(Boolean)) return m;

  const jobs = C.readJobs();
  const sides = withCosts(m.sides, jobs);
  const close = (patch) => settle(update(id, (cur) => (R.comparing(cur) ? { sides, ...patch, ended: C.now() } : null)) || R.getMatch(id));
  if (m.broken) return close({ status: 'blocked', reason: m.broken, judge: { ...m.judge, state: 'skipped', note: '没开成，没有请裁判' } });
  // 补一份来比的，单挑那份早就做完了：补的那份停了，就是不比了
  if (m.stopRequested || sides.every((s) => s.reused || s.end.state === 'stopped')) {
    if (m.judge.jobId && !await judgeOver(m)) return m;
    return close({ status: 'stopped', reason: '你停掉了这一场', judge: { ...m.judge, state: 'skipped', note: '停掉了，没有比完' } });
  }

  const facts = sides.map((s) => ({ ...s, ok: s.end.state === 'done', note: s.end.note, checks: s.end.checks }));
  const early = decide(facts);
  if (early) return close({ status: 'done', verdict: early, judge: { ...m.judge, state: 'skipped', note: NO_JUDGE[early.kind] } });

  let judged;
  try {
    m = callJudge(m, runs);
    const over = m.judge.jobId && await judgeOver(m);
    if (!over) return R.getMatch(id);
    judged = hear(m, over.job);
  } catch (e) {
    if (e instanceof C.LockBusyError) throw e; // 别人正拿着锁，下次再来，单号还是那一个
    console.error(`${id} 的裁判没请成：${e.stack || e}`);
    const why = plain(e.message).replace(/。$/, '');
    judged = { state: 'failed', note: `裁判没请成${why && `（${why}）`}`, mustFix: { a: null, b: null }, faults: {}, said: {}, pick: null, why: '' };
  }
  const verdict = decide(facts, judged);
  // 开场时是同一家，中途额度用完换过人的，要说一声：这一场比的就不全是阵型了
  const [one, two] = runs.map((run) => lastJob(run, 'writer')?.kind);
  if (one !== two) verdict.detail += '两边最后不是同一家写的，中途换过人，这一场只能当参考。';
  const fresh = runCost(id, C.readJobs().map((j) => (j.match === id ? { ...j, run: id } : j))).fresh;
  return close({
    status: 'done', verdict,
    judge: { ...m.judge, state: judged.state, note: judged.note, fresh },
    sides: sides.map((s) => ({ ...s, mustFix: judged.mustFix[s.key] ?? null, faults: judged.faults[s.key] || [], said: judged.said[s.key] || '' })),
  });
}

// 停一场：两局和裁判都停，副本留着，用户还能收或者不要。拿来就用的单挑早走完了，不去碰它
export async function stopMatch(id) {
  const m = update(id, (cur) => (R.comparing(cur) ? { stopRequested: true } : null));
  if (!m) return;
  for (const s of ownSides(m)) if (R.getRun(s.runId)) await stopRun(s.runId);
  if (m.judge.jobId && dispatched(m.judge.jobId)) {
    try { dieAsError(() => stopJob(m.judge.jobId)); } catch (e) { console.error(`停裁判时出错：${e.message}`); }
  }
  await tickMatch(id);
}

// ---------- 给页面看 ----------
// /api/state 传来的单已按开始时间倒排。同一副本只看最新一张，旧的即使做成了也不能越过正在返工的那张。
export function jobsWithVs(jobs) {
  const seen = new Set();
  return jobs.map((job) => {
    if (job.mode !== 'write' || !job.worktree) return job;
    const key = pathKey(job.worktree);
    if (seen.has(key)) return job;
    seen.add(key);
    if (job.outcome || job.fromProject || job.targetProject) return job;
    const done = job.status === 'done' && !job.retrying && !job.failingOver;
    if (!done && !job.run) return job;
    const run = R.getRun(job.run);
    if (!run && hasRun(job.run)) return job;
    const match = R.getMatch(run?.match);
    if (match) {
      const on = R.comparing(match);
      if (!heldSides(match).some((s) => s.runId === run.id) || (!on && matchOutcome(match, jobs).outcome)) return job;
      return { ...job, vs: { match: match.id, on } };
    }
    if (!done || (run ? whyNotMatch(run, { jobs, job }) : whyNotJob(job, jobs))) return job;
    return { ...job, vs: { from: run?.id || job.id } };
  });
}

// 收下了哪一边、是不是都不要了，从两局的副本现看：在命令行里处理的也认得出。放回去的那份单挑不看，它后来怎么样了和这一场无关
export function matchOutcome(m, jobs = C.readJobs()) {
  const sides = heldSides(m);
  const runs = sides.map((s) => R.getRun(s.runId));
  const outcomes = runs.map((run) => (run ? runOutcome(run) : null));
  let adopted = sides[outcomes.indexOf('adopted')]?.key ?? null;
  // 两份分开收下时，成绩单认先收的那份。采纳事件在仓库锁内按顺序写，旧单、返工单都能拿去收。
  if (sides.length === 2 && outcomes.every((o) => o === 'adopted')) {
    const byRun = new Map(sides.map((s) => [s.runId, s.key]));
    const byJob = new Map(jobs.filter((j) => byRun.has(j.run)).map((j) => [j.id, byRun.get(j.run)]));
    const [first] = historyEvents((e) => e.event === 'adopt' && byJob.has(e.job));
    if (first) adopted = byJob.get(first.job);
  }
  const left = jobs.some((j) => j.worktree && !j.outcome && sides.some((s) => s.runId === j.run));
  return { outcome: adopted ? 'adopted' : outcomes.includes('discarded') && !left ? 'discarded' : null, adopted };
}

function viewSide(m, s, jobs) {
  const run = R.getRun(s.runId);
  const { end } = s;
  const hide = (text) => (text ? hidePaths(run || m, text) : '');
  const step = !end && run?.status === 'running' ? run.steps.at(-1) : null;
  const rows = step ? R.layout(run) : [];
  const { fresh, unmetered } = s.fresh === undefined ? runCost(s.runId, jobs()) : s;
  return {
    key: s.key, formation: s.formation, runId: s.runId, external: s.external || null,
    state: end?.state || (R.waitingUser(run) ? 'waiting' : 'running'),
    note: hide(end?.note),
    step: step ? { n: step.step, total: rows.length, do: rows.find((r) => r.step === step.step)?.do ?? null } : null,
    checks: end?.checks || null, mustFix: s.mustFix ?? null, faults: s.mustFix ? (s.faults || []).map(hide) : [], said: hide(s.said),
    fresh, unmetered, ms: end?.ms ?? (run ? Math.max(0, Date.now() - Date.parse(run.started)) : 0),
    files: end?.files || null, jobId: end ? end.jobId : (run && lastJob(run, 'writer')?.id) ?? null,
    look: run?.receipt?.look || [],
    // 写代码的自己跑了几次测试，这一场没有按钮就是 null
    tries: run?.button ? R.selfTries(run, jobs()) : null,
  };
}

// 一场给页面的样子。more：一次看好几场时共用的，免得每场都重读一遍 { roles, jobs, titleOf }
export function viewMatch(m, { roles = C.loadRoles(), jobs = () => C.readJobs(), titleOf = taskTitles() } = {}) {
  const hide = (text) => hidePaths(m, text || '');
  const { verdict, judge, same } = m;
  return {
    id: m.id, status: m.status,
    reason: m.status === 'blocked' ? `没开成${plain(m.reason) && `：${plain(m.reason)}`}` : hide(m.reason),
    project: m.project, taskId: m.taskId, taskTitle: hide(titleOf(m) || m.title), started: m.started, ended: m.ended ?? null, maxTokens: m.maxTokens,
    same: { role: roles.find((r) => r.id === same.role)?.name || '已删掉的职位', engine: same.engine, model: same.model, checks: m.checks },
    sides: m.sides.map((s) => viewSide(m, s, jobs)),
    reused: m.sides.find((s) => s.reused)?.key ?? null, // 哪一边是拿来就用的单挑，花费、用时是它自己跑的时候的
    judge: { state: judge.state, note: hide(judge.note) },
    verdict: verdict && { ...verdict, detail: hide(verdict.detail) },
    ...(R.comparing(m) ? { outcome: null, adopted: null } : matchOutcome(m, jobs())),
  };
}

// 任务现在叫什么，一个项目只读一次。任务删掉了就是空的
function taskTitles() {
  const graphs = new Map();
  return ({ project, taskId }) => {
    if (!project || !taskId) return '';
    if (!graphs.has(project)) graphs.set(project, C.loadTasks(project).tasks);
    return graphs.get(project).find((t) => t.id === taskId)?.title || '';
  };
}

// 战绩：走完的场按项目和这一对阵型归在一起，新比的在前。点的先后不一样的也算同一对：单挑总是 a，别的按名字排
export function matchRecord(matches) {
  const groups = new Map();
  for (const m of [...matches].sort((x, y) => String(x.started).localeCompare(String(y.started)))) {
    if (m.status !== 'done' || !m.verdict || ['none', 'unclear'].includes(m.verdict.kind)) continue;
    const swap = m.sides[0].formation !== SOLO && (m.sides[1].formation === SOLO || m.sides[1].formation < m.sides[0].formation);
    const [a, b] = swap ? [m.sides[1], m.sides[0]] : m.sides;
    const key = JSON.stringify([m.project, a.formation, b.formation]);
    const row = groups.get(key) || { project: m.project, a: a.formation, b: b.formation, times: [], results: [] };
    row.results.push({ [a.key]: 'a', [b.key]: 'b' }[m.verdict.winner] || 'same');
    if (metered(a) && metered(b)) row.times.push(b.fresh / a.fresh);
    groups.delete(key); // 重新放进去就排到最后，最近比过的在前面
    groups.set(key, row);
  }
  return [...groups.values()].reverse().map(({ times, results, ...row }) => {
    const count = (which) => results.filter((r) => r === which).length;
    return { ...row, played: results.length, aBetter: count('a'), bBetter: count('b'), same: count('same'),
      costTimes: times.length ? Math.round(times.reduce((sum, n) => sum + n, 0) / times.length * 10) / 10 : null, last: results.slice(-10) };
  });
}

// GET /api/matches：在比的一定要有，剩下的位置给最近的，新的在前。没挂项目的说不清是哪件任务，不列
export function pageMatches() {
  const all = R.readMatches().filter((m) => m.project);
  const shown = new Set([...new Set([...all.filter(R.comparing), ...all])].slice(0, PAGE_MATCHES));
  let jobs = null;
  const more = { roles: C.loadRoles(), jobs: () => (jobs ||= C.readJobs()), titleOf: taskTitles() };
  return {
    enabled: C.loadConfig().formations?.enabled === true,
    matches: all.filter((m) => shown.has(m)).map((m) => viewMatch(m, more)),
    record: matchRecord(all),
  };
}

// ---------- 命令行里的成绩单 ----------
const STATE = { running: '在做', waiting: '图纸画好了，等用户点头', done: '做成了', failed: '没做成', stopped: '停掉了' };
const STATUS = { running: '在比', judging: '裁判在看', done: '比完了', blocked: '没开成', stopped: '停掉了' };

export function matchLine(m) {
  const { status, verdict, sides: [a, b] } = m;
  return `${m.id}  ${a.formation} 对 ${b.formation}  ${STATUS[status] || status}  ${m.taskId ? m.taskId + '  ' : ''}${firstLine(m.title || m.task, 40)}${verdict ? `  （${verdict.title}）` : ''}`;
}

function sideLines(s) {
  const facts = [
    `${STATE[s.state]}${s.note ? `，${s.note}` : ''}`,
    s.step && `第 ${s.step.n} 步，一共 ${s.step.total} 步`,
    s.checks && `验收过了 ${s.checks.passed} / ${s.checks.total} 条`,
    s.tries !== null && `写的时候自己跑了 ${s.tries} 次测试`,
    s.mustFix !== null && `会出错的地方 ${s.mustFix} 处`,
    `花了 ${fmtTokens(s.fresh)}${s.unmetered ? '（没记全）' : ''}`, `用时 ${span(s.ms)}`,
    s.files && `改了 ${s.files.count} 个文件（+${s.files.add} -${s.files.del}）`,
  ];
  return [`${s.key}  ${s.formation}：${facts.filter(Boolean).join('，')}`, ...(s.said ? [`   裁判说：${s.said}`] : []), ...s.faults.map((text) => `   - ${text}`)];
}

// 下一步怎么办：还在比的等，分出来的收哪份、另一份怎么清。keys 是这一场还管着的几边（见 heldSides）
function nextLines(v, keys) {
  if (R.comparing(v)) {
    return [...v.sides.filter((s) => s.state === 'waiting').map((s) => `${s.formation}的图纸等用户点头：zk run show ${s.runId}`),
      `等结果：zk wait ${v.id}，不比了：zk match stop ${v.id}`];
  }
  const back = v.sides.find((s) => !keys.includes(s.key));
  const kept = back ? [`${back.formation}那份没动，照它自己那一局收下或者不要：zk run show ${back.runId}`] : [];
  if (v.outcome === 'adopted') return [`已经收下了${v.sides.find((s) => s.key === v.adopted).formation}的那份`, ...kept];
  if (v.outcome === 'discarded') return [back ? '补的那份不要了，副本清掉了' : '两份都不要了，副本清掉了', ...kept];
  const left = v.sides.filter((s) => keys.includes(s.key) && s.jobId && C.getJob(s.jobId)?.worktree);
  const ready = left.filter((s) => s.state === 'done').sort((x, y) => (y.key === v.verdict?.winner) - (x.key === v.verdict?.winner));
  if (!left.length) return back ? kept : ['没有留下改动，不用收'];
  const drop = left.map((s) => `zk discard ${s.jobId}`).join(' ； ');
  return [
    ...kept,
    ...ready.map((s) => `${s.key === v.verdict?.winner ? '下一步：收赢的那份' : `要收${s.formation}的那份`}：zk adopt ${s.jobId} "提交说明"${s.look.length ? `（先看改动：${s.look.join('；')}）` : ''}`),
    back ? `补的那份不要就清掉：${drop}` : `收下一份以后，另一份用 zk discard 清掉。都不要就两份都清：${drop}`,
  ];
}

export function matchText(m) {
  const v = viewMatch(m);
  const [a, b] = v.sides;
  const { role, engine, model, checks } = v.same;
  return [
    `成绩单｜${a.formation} 对 ${b.formation}｜${v.id}`,
    `任务：${[v.taskId, firstLine(v.taskTitle || m.task, 80)].filter(Boolean).join(' ')}`,
    v.verdict ? `结论：${v.verdict.title}。${v.verdict.detail}` : `结论：${STATUS[v.status]}${v.reason ? `，${v.reason}` : ''}`,
    `两边一样：都由${role}写（${C.ENGINE_NAME[engine] || engine} ${model}），同一个起点、同一份派活单，${checks.length ? `验收命令 ${checks.join('、')}` : '没有验收命令'}。比的是阵型，不是模型`,
    ...(v.reused ? [`${v.sides.find((s) => s.key === v.reused).formation}那份是先前走完的那一局，没有重做，花费和用时是它自己跑的时候的`] : []),
    ...v.sides.flatMap(sideLines),
    ...(v.judge.note ? [`裁判：${v.judge.note}`] : []),
    ...nextLines(v, heldSides(m).map((s) => s.key)),
  ].join('\n');
}
