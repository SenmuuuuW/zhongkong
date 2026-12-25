// 重放接上推进器：给 lib/replay.mjs 的 runBatch 用的 launch。一格开一局（lib/formation-run.mjs 的 openRun），
// 等它走完，把改动搬回副本，交回这一局的工单、结果和用的型号。
// 只从 node lib/replay-cli.mjs run 进，不接到 zk 上。不看 formations.enabled：那是给用户开局用的开关。
import fs from 'node:fs';
import path from 'node:path';
import * as C from './core.mjs';
import * as R from './runs.mjs';
import { getFormation } from './formation-file.mjs';
import { OVER_BUDGET, ensureRunner, openRun } from './formation-run.mjs';
import { castSeats, seatFields } from './formation-seats.mjs';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// 这几个环境变量会让中控把派出去的单认到某个项目、某个对话名下：提示词里就会带上那个项目的共享上下文。
// 推进器是这个进程起的，会照样带着，所以直接从这个进程里去掉
const WHO_ENV = ['ZK_PROJECT', 'CLAUDE_PROJECT_DIR', 'ZK_SESSION', 'CLAUDE_CODE_SESSION_ID'];

// 人是在副本里的隔离文件夹（<副本>/.zk-worktrees/<单号>）里改的，副本本身没变：把那棵树搬过来，新加、修改、删除都跟上。
// 副本的 HEAD 留在起点，判分时才看得出改了什么。没有隔离文件夹就什么都不搬
function bringBack(run, dir) {
  if (!run.worktree || !fs.existsSync(run.worktree)) return;
  const tree = C.checkTree(run.worktree);
  const r = C.git(dir, ['-c', 'core.autocrlf=false', 'read-tree', '--reset', '-u', tree]);
  if (!r.ok) throw new Error('把改动搬回副本没成功：' + r.err);
}

// maxTokens：每一格最多花多少新用量，到了就停；engine：写的人这次换哪一家；writer、reviewer：写和审的职位。
// 返回 launch(考题, 做法, 目录)。做法是 { name, formation, extra }：formation 是阵型，extra 接在派活单最后。
// launch 返回 { jobs, status, reason, models }：status 是 done、over-budget（到花费上限停的），别的是这一局停下时的状态
export function makeLaunch({ maxTokens, engine, writer = 'backend', reviewer = 'reviewer' } = {}) {
  if (!Number.isInteger(maxTokens) || maxTokens < 1) throw new Error('每格最多花多少新用量（maxTokens）要填正整数');
  engine = C.engineId(engine);
  if (engine != null && !Object.hasOwn(C.ENGINES, engine)) throw new Error(`引擎名不对：${engine}，可选 ${Object.keys(C.ENGINES).join('、')}`);
  const seat = (key, mode, what) => {
    const role = C.findRole(key);
    if (!role) throw new Error(`没有「${key}」这个职位`);
    if (role.mode !== mode) throw new Error(`「${role.name}」不是${what}的职位`);
    return role;
  };

  return async function launch(c, arm, dir) {
    const formation = arm?.formation;
    const plan = getFormation(formation);
    if (!plan) throw new Error(`做法「${arm?.name}」的阵型不对：${formation}`);
    // 考题是一批一批自己跑的，没有人在旁边点头
    if (plan.steps.some((s) => s.do === 'ok')) throw new Error(`「${formation}」走到一半要等用户点头，重放里没有人点，不能拿来比。换别的做法`);
    const abs = path.resolve(dir);
    const repo = C.repoRoot(abs);
    if (!repo) throw new Error(`副本不是 git 仓库：${abs}`);
    // 字段和 zk run 开局时一样；不挂项目和任务，不带验收命令（判分由重放自己做），不限改哪些文件。
    // sealed：写的人和审的人都只打得开自己的工作目录和要审的改动。平时的只读单能看整个 General，这里看了就作废，不能一边递给它一边判它偷看
    const review = plan.seats.some((s) => s.does === 'review');
    const cast = castSeats(plan, { roles: { writer: seat(writer, 'write', '写代码'), ...(review ? { reviewer: seat(reviewer, 'review', '审查') } : {}) }, engine });
    const empty = Object.values(cast).find((s) => !s.role);
    if (empty) throw new Error(empty.blocked);
    const fields = {
      formation, plan, project: null, taskId: null, session: null, repo, dir: abs,
      task: arm.extra ? `${c.prompt}\n\n${arm.extra}` : c.prompt,
      ...seatFields(cast),
      files: [], checks: [], maxTokens: Math.min(maxTokens, plan.stops.budget ?? Infinity), sealed: true,
    };
    for (const k of WHO_ENV) delete process.env[k];
    // 派活时还会按当前目录认项目：开局这一下换到副本里（副本在项目总文件夹外面），开完换回来。openRun 是同步的，几格同时跑也不会串
    const back = process.cwd();
    process.chdir(abs);
    let run;
    try {
      ({ run } = openRun(fields));
    } finally {
      process.chdir(back);
    }
    // 等这一局收尾。这里可能没有后台在盯，隔一会儿自己看一眼，推进器不在了就拉起来
    // 别的进程正在写记录时会一时读不出来（Windows 上常见），连着好多次都读不出来才算丢了
    for (let misses = 0; misses < 20;) {
      const cur = R.getRun(run.id);
      misses = cur ? 0 : misses + 1;
      if (cur) run = cur;
      if (cur && !R.unfinished(cur)) break;
      try { await ensureRunner(run.id); } catch {} // 记录正忙，下一轮再看
      await sleep(R.pollMs());
    }
    // 这一局的全部工单：接替、重试、续接的都带着局号
    const jobs = C.readJobs().filter((j) => j.run === run.id).sort((a, b) => String(a.started).localeCompare(String(b.started)));
    const out = {
      jobs: jobs.map((j) => j.id),
      models: jobs.map((j) => ({ job: j.id, seat: j.seat || null, engine: j.kind, model: j.model || null, ...(j.effort ? { effort: j.effort } : {}) })),
    };
    if (R.unfinished(run)) return { ...out, status: 'lost', reason: '这一局的记录读不出来了' };
    // 没走完的不判分，改动不用搬
    const over = run.reason === OVER_BUDGET;
    if (run.status !== 'done' && !over) return { ...out, status: run.status || 'unknown', reason: run.reason || '没写原因' };
    bringBack(run, abs);
    return over ? { ...out, status: 'over-budget', reason: run.reason } : { ...out, status: 'done', reason: null };
  };
}
