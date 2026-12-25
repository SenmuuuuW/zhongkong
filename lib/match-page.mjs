// 网页上的「比一比」：两种阵型开一场，或者给走完的单挑补一份来比；停、收下一份、都不要。app/server.mjs 把 /api/matches 下面的都转过来，规矩在这里。
// 怎么比、谁赢在 lib/match.mjs。查能不能开、把命令的原话换成大白话、收下时的检查，都和开一局共用 lib/run-page.mjs 那一套。
import * as R from './runs.mjs';
import { formationTotals } from './formation-run.mjs';
import { castView } from './formation-seats.mjs';
import { buttonFrom, claudeNote, estimate, fromCost, heldSides, inOrder, judgeAverage, judgeBlocked, lineUp, lineUpFrom, matchOutcome, pageMatches, readFrom, stopMatch } from './match.mjs';
import { CLAIMED, NO_PROJECT, NO_TASK, adoptRun, briefOf, command, findPlan, hidePaths, leftJobs, leftover, lookUp, loopNotReady, notInJob, notesOf, pickOne, readLimit, readOrder, refuse, reply, tellPm, why } from './run-page.mjs';

const SAME = '同一种阵型不能和自己比，换一种再开。';

// 开一场要知道的都在这里查，草稿和开场共用。no 是现在为什么不能开，tips 是能开但要说一声的
async function lookBoth(project, taskId, a, b) {
  const f = await lookUp(project, taskId);
  const names = inOrder(a, b);
  const plans = names.map(findPlan);
  const picked = plans.every(Boolean) && names[0] !== names[1];
  const both = picked && f.writer ? lineUp(plans, { writer: f.writer, reviewer: f.reviewer }) : null;
  const loop = plans.find((plan) => plan?.steps.some((s) => s.do === 'check'));
  const no = f.no || (!plans.every(Boolean) ? pickOne() : !picked ? SAME : '')
    || both.sides.map((s) => s.blocked).find(Boolean) || judgeBlocked()
    || (loop && !(f.checks.auto && f.checks.names.length) ? loopNotReady(loop.name) : '');
  const tips = [
    f.swap && `${f.swap}，两边都由${f.writer.name}来写。`,
    both?.claude && claudeNote(both.claude),
    f.left && '上一局的改动还没收下、也没说不要。两边都从头开始，不带那些改动。',
  ].filter(Boolean);
  return { ...f, names, picked, both, no, tips };
}

// 开打之前页面要的东西。不能开时别的字段也给全，页面照样画得出来
async function draft(project, taskId, a, b) {
  const f = await lookBoth(project, taskId, a, b);
  const { brief, tip } = briefOf(f);
  const totals = formationTotals(f.names);
  return {
    ok: !f.no, why: f.no || [...f.tips, tip].join(''), brief, maxTokens: f.maxTokens, checks: f.checks,
    same: { role: f.writer?.name ?? null, engine: f.both?.same.engine ?? null, model: f.both?.same.model ?? null },
    sides: f.names.map((formation, i) => {
      const side = f.both?.sides[i];
      return { key: 'ab'[i], formation, seats: side ? castView(side.plan, side.cast) : [], runs: totals[i].done, avgFresh: totals[i].avgFresh, blocked: side?.blocked ?? '' };
    }),
    estimate: estimate(totals),
  };
}

// ---------- 先单挑，不放心再补一份 ----------
// from 是局号或单号，b 是补哪种阵型。任务、起点、派活单、谁来写都照做好的那一份。
// 命令自己还会在锁里再查一遍，这里查是为了先说清楚
async function lookFrom(from, b) {
  const gone = () => refuse(404, R.isRunId(from) ? '没有这一局，刷新页面再看看。' : '没有这张单，刷新页面再看看。');
  const { project, taskId } = await readFrom(from) || gone();
  const f = await lookUp(project, taskId);
  const run = await readFrom(from) || gone(); // 查的时候可能刚被收下，重读一遍再看
  const plan = findPlan(b);
  const picked = !!plan && plan.name !== R.SOLO;
  const line = lineUpFrom(run, picked ? plan : null);
  // 先说这一局自己的原因，再说任务和项目的。那一局本来就没挂任务的，不用有任务
  const no = line.unavailable || (f.no === NO_TASK && !taskId ? '' : f.no) || (!plan ? pickOne() : !picked ? SAME : '') || line.no;
  return { ...f, ...line, run, names: [R.SOLO, b], picked, no };
}

async function draftFrom(from, b) {
  const f = await lookFrom(from, b);
  const { run, p } = f;
  const totals = formationTotals(f.names);
  const judge = judgeAverage();
  const { fresh } = fromCost(run);
  const names = run.checks || [];
  return {
    ok: !f.no, why: f.no, from, maxTokens: f.maxTokens,
    brief: hidePaths(run.task, [run.worktree, run.dir, run.repo, p?.dir, p?.home]),
    // 只有那一局跑过的那几条。self 是补的那份写的时候真能不能自己跑，不是项目的开关
    checks: { ...f.checks, names, self: f.same.engine === 'claude' && buttonFrom(run).length > 0, open: f.checks.open.filter((name) => names.includes(name)) },
    same: { role: f.same.role?.name ?? null, engine: f.same.engine, model: f.same.model },
    sides: f.names.map((formation, i) => {
      const side = f.sides[i];
      return { key: 'ab'[i], formation, seats: side ? castView(side.plan, side.cast) : [], runs: totals[i].done, avgFresh: totals[i].avgFresh, blocked: side?.blocked ?? '',
        ...(i ? {} : { done: true, fresh }) };
    }),
    // 单挑那份的钱已经花过了，只算还要再花的
    estimate: estimate(totals.slice(1)),
    judge: judge === null ? null : Math.round(judge),
  };
}

// ---------- 开场 ----------
const opening = new Map(); // 正在开的：[项目, 任务号] → 开场的结果，没挂任务的按局号或副本最后一张单的单号

// 同一件任务连点两下只起一条命令。make 拼好命令、开始跑，能不能开在它里面查
async function onceOpening(key, make) {
  if (opening.has(key)) {
    await opening.get(key); // 前一下没开成的，这里报同样的原因
    refuse(409, '这件任务刚开了一场，不用再点。');
  }
  const started = make().finally(() => opening.delete(key));
  opening.set(key, started);
  return started;
}

async function open(body) {
  const f = await lookBoth(body?.project, body?.task, body?.a, body?.b);
  if (!f.t) refuse(400, f.p ? NO_TASK : NO_PROJECT);
  if (!f.picked) refuse(400, f.names[0] === f.names[1] && findPlan(f.names[0]) ? SAME : pickOne());
  const { brief, maxTokens, checks } = readOrder(body, f.checks.names);
  // 不给 --check 时会把登记过的都跑一遍：全取消了不能当成没说
  if (checks && !checks.length && f.checks.auto && f.checks.names.length) refuse(400, '先看哪一边过的验收命令多，至少选一条。');

  return onceOpening(JSON.stringify([f.p.name, f.t.id]), () => {
    if (f.no) refuse(409, f.no);
    const args = ['match', ...f.names, f.dir, '-', '--project', f.p.name, '--task', f.t.id, '--who', f.writer.id];
    if (maxTokens) args.push('--max-tokens', String(maxTokens));
    if (checks?.length) args.push('--check', checks.join(','));
    if (body.take === true) args.push('--take');
    return start(args, brief, f.tips);
  });
}

// 派活单、验收命令、谁来写都照那一局的，页面传了也不看
async function openFrom(body) {
  const f = await lookFrom(body.from, body.b);
  if (!f.picked) refuse(400, body.b === R.SOLO ? SAME : pickOne());
  const maxTokens = readLimit(body);
  const { run } = f;
  return onceOpening(JSON.stringify([run.project, run.taskId || run.id || run.steps[0].last]), () => {
    if (f.no) refuse(409, f.no);
    const args = ['match', '--from', body.from, f.names[1]];
    if (maxTokens) args.push('--max-tokens', String(maxTokens));
    if (body.take === true) args.push('--take');
    return start(args, undefined, []);
  });
}

async function start(args, brief, tips) {
  const r = await command(args, brief);
  const id = /^场号：(\S+)/m.exec(r.out)?.[1]; // 打印过场号就是开成了，不看退出码
  if (!R.isMatchId(id)) refuse(409, why(r, `没能开这一场。过一会儿再试，还是不行就${tellPm()}。`), CLAIMED.test(r.err) ? { canTake: true } : {});
  return { id, notes: [...new Set([...tips, ...notesOf(r)])] };
}

// ---------- 停、收下、不要 ----------
async function stop(m) {
  if (R.comparing(m)) await stopMatch(m.id);
  const now = R.getMatch(m.id) || m;
  return { ok: true, message: R.comparing(now) ? '正在停，收好尾就停下' : now.status === 'done' ? '已经比完了' : '已经停下了' };
}

const HANDLED = { adopted: '这一场已经收下过一份了，改动在项目里。', discarded: '这一场的两份都不要了，改动清掉了。' };
// 补一份来比、没比成的：单挑那份已经放回它自己那一局了，这一场不能再动它
const alone = (m) => heldSides(m).length < m.sides.length;
const GO_BACK = `${R.SOLO}那份没动，去它自己那一局收下或者不要。`;

const handling = new Set(); // 正在收下、正在清的场号
const once = (work) => async (m, body) => {
  if (handling.has(m.id)) refuse(409, '这一场正在处理，稍等一下。');
  handling.add(m.id);
  try {
    if (R.comparing(m)) refuse(409, m.stopRequested ? '这一场正在停，等它停好再来。' : '这一场还在比，等它分出来，或者先停掉。');
    const { outcome } = matchOutcome(m);
    if (outcome) refuse(409, alone(m) ? `补的那份已经${outcome === 'adopted' ? '收下' : '清掉'}了。${GO_BACK}` : HANDLED[outcome], { outcome });
    return await work(m, body);
  } finally {
    handling.delete(m.id);
  }
};

// 清掉一边留下的副本。返回 { failed 没清成的那次, note 要说一声的 }
async function clear(side) {
  const run = R.getRun(side.runId);
  let note = '';
  // 写的人那份放最后：它一清掉这一局就算「不要了」，前面哪份没清成还能再点一次
  for (const job of run ? leftJobs(run).reverse() : []) {
    const r = await command(['discard', job.id]);
    if (!r.ok) return { failed: r, note };
    note ||= leftover(r);
  }
  return { failed: null, note };
}

// 收下一份：和收一局是同一套检查。收成了才清另一份，没收成两边都不动
async function adopt(m, body) {
  const side = m.sides.find((s) => s.key === body?.side) || refuse(400, '没说收哪一份，刷新页面再试。');
  const held = heldSides(m);
  if (!held.includes(side)) refuse(409, `这一场没比成。${GO_BACK}`);
  const { state, note } = side.end || {};
  if (state !== 'done') refuse(409, state === 'stopped' ? '这一份停在半路，没做完，不能收。' : `这一份没做成${note === '没有改出任何东西' ? '，没有改出任何东西' : ''}，不能收。`);
  const run = await R.readRun(side.runId) || refuse(409, '这一份的记录找不到了，收不了。');
  const done = await adoptRun(run, body);
  const other = held.find((s) => s !== side);
  const had = other && R.getRun(other.runId);
  if (!had || !leftJobs(had).length) return done;
  const cleared = await clear(other);
  if (cleared.failed) console.error(`收下了 ${m.id} 的一份，另一份没清掉`, cleared.failed.err);
  return { ...done, message: `${done.message}${cleared.failed ? '另一份的副本没清掉，不影响用。' : '另一份清掉了。'}${cleared.note}` };
}

async function discard(m) {
  const held = heldSides(m);
  if (!held.some((s) => { const run = R.getRun(s.runId); return run && leftJobs(run).length; })) {
    refuse(409, alone(m) ? `补的那份没有留下改动，不用清。${GO_BACK}` : '这一场没有留下改动，不用清。');
  }
  let note = '';
  for (const side of held) {
    const r = await clear(side);
    if (r.failed) refuse(409, why(r.failed, `没清成。过一会儿再试，还是不行就${tellPm()}。`));
    note ||= r.note;
  }
  return { ok: true, message: `${alone(m) ? `补的那份清掉了，项目没动。${GO_BACK}` : '两份改动都清掉了，项目没动。'}${note}` };
}

// ---------- 接口 ----------
const ACTIONS = { stop, adopt: once(adopt), discard: once(discard) };

// rest 是地址里 /api/matches/ 后面的几段。返回 { code, body }，不归这里管的返回 null
export const matchesApi = (method, rest, { query, body } = {}) => {
  const [id, action] = rest;
  if (method === 'GET' && !rest.length) return reply(pageMatches);
  if (method === 'GET' && rest.length === 1 && id === 'draft') {
    if (query.get('from')) return reply(() => draftFrom(query.get('from'), query.get('b')));
    return reply(() => draft(...['project', 'task', 'a', 'b'].map((name) => query.get(name))));
  }
  if (method !== 'POST' || (rest.length && !(rest.length === 2 && Object.hasOwn(ACTIONS, action)))) return null;
  return reply(async () => {
    notInJob('开一场、停一场，也不能收下或不要');
    if (!rest.length) return body?.from ? openFrom(body) : open(body);
    const m = await R.readMatch(id) || refuse(404, '没有这一场，刷新页面再看看。');
    return ACTIONS[action](m, body);
  });
};
