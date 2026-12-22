// 「阵型」页的成绩单：拿用户做过的几件活，每种做法各重做一遍，谁做对了、花了多少。
// 成绩是重放工具存的（lib/replay.mjs 的 runBatch），做对几件、谁多谁少、平均花多少都用它的 summarize() 算；
// 这里只读，换成页面要的样子，自己算的只有花费是单挑的几倍（costTimes）。
// 考题原文、命令输出、查到偷看的原话都不给页面：里面可能有别的项目的内容。
import fs from 'node:fs';
import path from 'node:path';
import * as C from './core.mjs';
import { hidePaths } from './formation-run.mjs';
import { REPLAY_STATE, cellKey, summarize } from './replay.mjs';

const MAX_BATCHES = 10;
const NOTE_CHARS = 80;
const SOLO = '单挑';
const LABELS = new Map([['写审改', '写、审、改'], ['自查', '单挑，交前自查']]);
// 这一种的原因是路径打头，没有冒号可截，换成固定的说法
const FIXED_WHY = { 'above-forbidden': '读了不许看的地方的上级目录' };
const SEE_LOG = '看运行记录找原因';

const num = (v) => Number(v) || 0;
// 别处写来的字：去掉本机路径，压成一行
const tidy = (text) => (typeof text === 'string' ? hidePaths({ dir: C.ROOT }, text).replace(/\s+/g, ' ').trim() : '');
// 原因只留冒号前面那半句，已经是完整的一句话。后面跟着的是路径、网址、报错的原话，可能是别的项目的。
// 截在括号里的，那半个括号不要。留下的还带着路径，或者一个汉字都没有（程序报错的原话），就让人去看运行记录
function brief(why, rule) {
  if (Object.hasOwn(FIXED_WHY, rule)) return FIXED_WHY[rule];
  const whole = tidy(why);
  if (!whole) return '';
  const text = whole.split(/：|: /)[0].replace(/[（(][^）)]*$/, '').trim();
  if (/[\\/]/.test(text) || !/\p{Script=Han}/u.test(text)) return SEE_LOG;
  const chars = [...text];
  return chars.length > NOTE_CHARS ? chars.slice(0, NOTE_CHARS - 1).join('') + '…' : text;
}

function cellView(cell, rep) {
  if (!cell) return { rep, state: 'todo', overBudget: false, fresh: 0, unmetered: 0, ms: 0, note: '' };
  const state = !cell.done ? 'unfinished' : ['pass', 'void'].includes(cell.verdict) ? cell.verdict : 'fail';
  const told = state === 'unfinished' ? { why: cell.reason || '没说原因' } : (state === 'void' ? cell.audit?.hits : cell.audit?.review)?.[0];
  return {
    rep, state, overBudget: cell.status === 'over-budget', fresh: num(cell.usage?.fresh), unmetered: num(cell.usage?.unmetered), ms: num(cell.ms),
    note: brief(told?.why, told?.rule),
  };
}

// 花费是单挑的几倍：只拿两边都有算数成绩的活比，每件先各算各的平均，加起来再相除。没有这样的活，给 null；
// 这些格里有一格没有用量、没记全，或者到花费上限被停（花费被截断了），比出来就是错的，也给 null
function costTimes({ cases, repeats, cells }, name) {
  const valid = (id, arm) => Array.from({ length: repeats }, (_, i) => cells[cellKey(id, arm, i + 1)]).filter((x) => x?.done && x.verdict !== 'void');
  const both = cases.map((id) => [valid(id, name), valid(id, SOLO)]).filter((pair) => pair.every((list) => list.length));
  const exact = (x) => num(x.usage?.fresh) && !num(x.usage?.unmetered) && x.status !== 'over-budget';
  if (!both.length || !both.flat(2).every(exact)) return null;
  const spent = (side) => both.reduce((sum, pair) => sum + pair[side].reduce((n, x) => n + num(x.usage.fresh), 0) / pair[side].length, 0);
  return Math.round((spent(0) / spent(1)) * 100) / 100;
}

const versusSolo = (data, { pairs }) => pairs.filter((p) => p.a === SOLO || p.b === SOLO).map((p) => {
  const [name, better, worse] = p.a === SOLO ? [p.b, p.bBetter, p.aBetter] : [p.a, p.aBetter, p.bBetter];
  return { name, better, worse, same: p.both + p.neither + p.even, skipped: p.dropped, costTimes: costTimes(data, name), verdict: p.verdict };
});

// 一批换成页面要的样子。不是重放存的格式就返回 null
function batchView(id, data) {
  const { cases, arms, repeats, cells, created = null, titles, projects } = data || {};
  const list = (v) => Array.isArray(v) && v.length > 0 && v.every((x) => typeof x === 'string' && x);
  if (!list(cases) || !list(arms) || !Number.isInteger(repeats) || repeats < 1 || !cells || typeof cells !== 'object') return null;
  const sum = summarize(data);
  const reps = Array.from({ length: repeats }, (_, i) => i + 1);
  const from = [...new Set(cases.map((k) => tidy(projects?.[k])))];
  return {
    id, project: (from.length === 1 && from[0]) || null, created, repeats,
    cells: { total: sum.cells.total, done: sum.cells.done },
    arms: sum.arms.map((a) => ({
      name: a.name, label: LABELS.get(a.name) ?? a.name, pass: a.pass, fail: a.fail, voided: a.voided, unfinished: a.unfinished,
      overBudget: a.overBudget, freshPerCell: a.freshPerCell, unmetered: a.unmetered, msPerCell: a.pass + a.fail ? Math.round(a.ms / (a.pass + a.fail)) : 0,
    })),
    // 老的批次文件没有名字，用编号
    cases: cases.map((k) => ({
      id: k, title: tidy(titles?.[k]) || k,
      cells: Object.fromEntries(arms.map((arm) => [arm, reps.map((rep) => cellView(cells[cellKey(k, arm, rep)], rep))])),
    })),
    versus: versusSolo(data, sum),
    spent: { fresh: sum.spent.fresh },
  };
}

// 批次文件可能有几 MB：没变就用上次整理好的，读不懂的也记着，不反复解析。
// 文件这会儿读不到（Windows 上可能正被占用）不算读不懂：先用上次的，下次再读
const seen = new Map(); // 文件名 → { sig, view }
function viewOf(name) {
  const file = path.join(REPLAY_STATE, name);
  const old = seen.get(name);
  let sig, text;
  try {
    const { mtimeMs, size } = fs.statSync(file);
    sig = `${mtimeMs}:${size}`;
    if (old?.sig === sig) return old.view;
    text = fs.readFileSync(file, 'utf8');
  } catch {
    return old?.view ?? null;
  }
  let view = null;
  try { view = batchView(name.slice(0, -'.json'.length), JSON.parse(text)); } catch {}
  seen.set(name, { sig, view });
  return view;
}

// 跑这一批的进程还在不在：和 runBatch 认的是同一个 .pid
const running = (id) => C.isAlive(C.readJSON(path.join(REPLAY_STATE, id + '.pid'), null)?.pid);

// 新的在前，最多 10 批。还没拿旧活考过就是空的
export function pageRecord() {
  let names = [];
  try {
    names = fs.readdirSync(REPLAY_STATE).filter((n) => n.endsWith('.json'));
  } catch (e) {
    if (e.code !== 'ENOENT') throw e;
  }
  for (const name of seen.keys()) if (!names.includes(name)) seen.delete(name);
  const when = (view) => Date.parse(view.created) || 0;
  const batches = names.map(viewOf).filter(Boolean).sort((a, b) => when(b) - when(a)).slice(0, MAX_BATCHES);
  // 状态会自己变（进程没了），每次现看
  return { batches: batches.map((v) => ({ ...v, state: v.cells.done >= v.cells.total ? 'done' : running(v.id) ? 'running' : 'partial' })) };
}
