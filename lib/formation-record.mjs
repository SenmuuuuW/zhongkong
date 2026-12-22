// 「阵型」页的成绩单：拿用户做过的几件活，每种做法各重做一遍，谁做对了、花了多少。
// 成绩是重放工具存的（lib/replay.mjs 的 runBatch），数字都用它的 summarize() 算；这里只读，换成页面要的样子。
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

const num = (v) => Number(v) || 0;
// 别处写来的字：去掉本机路径，压成一行
const tidy = (text) => (typeof text === 'string' ? hidePaths({ dir: C.ROOT }, text).replace(/\s+/g, ' ').trim() : '');
// 原因只留冒号前面那半句，已经是完整的一句话。后面跟着的是路径、网址、报错的原话，可能是别的项目的
function brief(why) {
  const chars = [...tidy(why).split('：')[0]];
  return chars.length > NOTE_CHARS ? chars.slice(0, NOTE_CHARS - 1).join('') + '…' : chars.join('');
}

function cellView(cell, rep) {
  if (!cell) return { rep, state: 'todo', fresh: 0, ms: 0, note: '' };
  const state = !cell.done ? 'unfinished' : ['pass', 'void'].includes(cell.verdict) ? cell.verdict : 'fail';
  const why = state === 'unfinished' ? cell.reason || '没说原因' : (state === 'void' ? cell.audit?.hits : cell.audit?.review)?.[0]?.why;
  return { rep, state, fresh: num(cell.usage?.fresh), ms: num(cell.ms), note: brief(why) };
}

// 花费是单挑的几倍。哪边没有用量、没记全，比出来就是错的，给 null
const times = (arm, solo) => (arm.freshPerCell && solo.freshPerCell && !arm.unmetered && !solo.unmetered
  ? Math.round((arm.freshPerCell / solo.freshPerCell) * 100) / 100 : null);

function versusSolo({ arms, pairs }) {
  const solo = arms.find((a) => a.name === SOLO);
  return pairs.filter((p) => p.a === SOLO || p.b === SOLO).map((p) => {
    const [name, better, worse] = p.a === SOLO ? [p.b, p.bBetter, p.aBetter] : [p.a, p.aBetter, p.bBetter];
    return {
      name, better, worse, same: p.both + p.neither + p.even, skipped: p.dropped,
      costTimes: times(arms.find((a) => a.name === name), solo), verdict: p.verdict,
    };
  });
}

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
      freshPerCell: a.freshPerCell, msPerCell: a.pass + a.fail ? Math.round(a.ms / (a.pass + a.fail)) : 0,
    })),
    // 老的批次文件没有名字，用编号
    cases: cases.map((k) => ({
      id: k, title: tidy(titles?.[k]) || k,
      cells: Object.fromEntries(arms.map((arm) => [arm, reps.map((rep) => cellView(cells[cellKey(k, arm, rep)], rep))])),
    })),
    versus: versusSolo(sum),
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
