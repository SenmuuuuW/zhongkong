// 职位一键换人：每个职位换「谁来做」（工具、模型、思考强度、干活方式）、整家工具停用 / 启用、团队方案存档和套用。
// - 停用的工具：state/engines-off.json（core.mjs 的 enginesOff 读；lib/pause.mjs 把它算成 window 'off'，派活一律跳过它）
//   { codex: { at, auto?: 'missing' | 'signed-out', plan: 停用前自动存的方案 id, changed: [{ id, name, from, to, onLow? }] } }（连着停用两家时换人连成一条，见 chainChanges）
//   它的报错说账号被停用了的，另有 why: 'suspended' 和 appeal（申诉网址，没有就不写），见 suspendEngine。
//   这种不带 auto：账号被停用时照样查得到登录着，带了 auto 登录检查会马上又把它打开
// - 团队方案：state/team-plans.json，数组，新的在前：{ id, name, at, auto: null | 'engine-off' | 'before-apply' | 'model-update', assign: { 职位 id: { engine, mode, model, effort?, pinned? } } }
// 职位表一律走 C.updateRoles（在锁里读最新的表再改，别的窗口刚改的字段不会被盖掉），只动 engine、mode、model、effort、pinned 这五项。
// 几把锁的先后固定是：账号被停用（state/suspended）→ 停用记录 → 职位表 → 团队方案，不会互相等死
import path from 'node:path';
import * as C from './core.mjs';
import * as R from './relay.mjs';
import * as D from './decisions.mjs';
import { modelLabels } from './models.mjs';

import * as Dsh from './deepseek.mjs';

// main-switch 只用支持主控处理的名单，启停和安装检查用全部工具。
export const TEAM_ENGINES = Object.keys(C.ENGINES);
export const ENGINE_IDS = TEAM_ENGINES.filter((e) => C.ENGINES[e].modes.includes('self'));
export const PLANS_FILE = path.join(C.STATE, 'team-plans.json');
export const MAX_PLANS = 30; // 手存的
export const MAX_AUTO_PLANS = 5; // 停用、套用、启用前自动存的
const OFF_LOCK = { busy: '工具停用记录正忙，稍后再试' };
const PLANS_LOCK = { busy: '团队方案正忙，稍后再试' };

const label = (e) => C.ENGINES[e]?.label || e;

// 页面 GET /api/state 的 enginesOff 包含尚未启用的可选工具
export const enginesOff = () => C.enginesOff();

// 给用户看的错：接口按 400 回；need-mode 另带 code 和能选的干活方式
function fail(message, extra = {}) {
  return Object.assign(new Error(message), { status: 400, ...extra });
}

function engineKey(engine) {
  const key = C.engineId(String(engine || '').trim().toLowerCase());
  if (!TEAM_ENGINES.includes(key)) throw fail('请指定 claude、codex、deepseek 或 gemini（也支持 workbuddy）');
  return key;
}

// ---------- 「谁来做」：{ engine, mode, model, effort?, pinned? } ----------
export function assignOf(r) {
  return {
    engine: r.engine,
    mode: r.mode,
    model: r.model || '',
    ...(r.effort ? { effort: String(r.effort) } : {}),
    ...(r.pinned === true ? { pinned: true } : {}),
  };
}

const sameAssignCore = (a, b) =>
  !!a && !!b && a.engine === b.engine && a.mode === b.mode && (a.model || '') === (b.model || '') && (a.effort || '') === (b.effort || '');

export const sameAssign = (a, b) => sameAssignCore(a, b) && !!a.pinned === !!b.pinned;

// 判断 cur 是否仍是 recorded 原样，或者是未固定时自动跟到了同系列更高版本
function sameAssignOrFollowed(cur, recorded, catalog) {
  if (sameAssign(cur, recorded)) return true;
  if (!cur || !recorded || cur.pinned || recorded.pinned) return false;
  if (cur.engine !== recorded.engine || cur.mode !== recorded.mode) return false;
  if (!cur.model || !recorded.model) return false;
  const cf = C.parseModelFamily(cur.model);
  const rf = C.parseModelFamily(recorded.model);
  if (!cf.family || cf.family !== rf.family) return false;
  if (C.compareModelVersion(cf.version, rf.version) <= 0) return false;
  const modelObj = Array.isArray(catalog?.[cur.engine]) ? catalog[cur.engine].find((m) => m?.id === cur.model) : null;
  const expectedEffort = modelObj ? C.pickEffortForModel(recorded.effort, modelObj, cur.engine) : recorded.effort;
  return (cur.effort || '') === (expectedEffort || '');
}

// 没固定、且允许跟新款时，按缓存名单把型号升到同系列最新款（并按新款支持度调整思考强度）。
// 不看 errors：某家这次没查到时名单是保留下来的上次的，照样用来判断最新款，避免在旧新款之间来回跳。
export function resolveLatestAssign(a, catalog = C.readCachedModels(), cfg = C.loadConfig()) {
  if (!a || !a.model || a.pinned === true || cfg?.models?.follow === false) return a;
  if (!catalog) return a;
  const next = C.upgradeModelInList(a.model, catalog[a.engine]);
  if (!next) return a;
  const { effort, ...rest } = a;
  const nextEffort = C.pickEffortForModel(effort, next, a.engine);
  return { ...rest, model: next.id, ...(nextEffort ? { effort: nextEffort } : {}) };
}

// 只换这五项，名字、头像、技能、分组、onLow 这些原样留着（onLow 和新工具相同时 normalizeRoles 会去掉）
function withAssign(r, a) {
  const { engine, mode, model, effort, pinned, ...rest } = r;
  return {
    ...rest,
    engine: a.engine,
    mode: a.mode,
    model: a.model,
    ...(a.effort ? { effort: a.effort } : {}),
    ...(a.pinned === true ? { pinned: true } : {}),
  };
}

// 「Codex · GPT-6.3 Astra / xhigh」：模型名查不到就显示原来的号
export function assignText(a, labels = modelLabels()) {
  if (!a?.engine) return '';
  return `${label(a.engine)} · ${labels[a.model] || a.model || '默认模型'}${a.effort ? ' / ' + a.effort : ''}`;
}

// ---------- 换人规则 ----------
// 按干活方式挑下一家：写代码、审查、顾问、调研先找 Claude；方案、文案、咨询先找 Gemini；Codex、DeepSeek Harness 排后面（DeepSeek Harness 只有在对应接替名单里才排），WorkBuddy 排最后
// （WorkBuddy 走 codebuddy 命令行、要花 WorkBuddy 积分，不主动往它身上自动换人，用户自己点名换才用）
const ORDER_STRONG = ['claude', 'gemini', 'codex', 'deepseek', 'workbuddy'];
const ORDER_LIGHT = ['gemini', 'claude', 'codex', 'deepseek', 'workbuddy'];
const LIGHT_MODES = new Set(['plan', 'copy', 'ask']);
// Claude 用 xhigh 思考的干活方式，其余用 high
const XHIGH_MODES = new Set(['write', 'review', 'consult']);

// 某一家坐某种干活方式时默认用的模型和思考强度
export function defaultAssign(engine, mode, cfg = C.loadConfig(), catalog = C.readCachedModels()) {
  let base;
  if (engine === 'claude') {
    base = { engine, mode, model: 'claude-opus-5-5', ...(mode === 'self' ? {} : { effort: XHIGH_MODES.has(mode) ? 'xhigh' : 'high' }) };
  } else if (engine === 'gemini') {
    base = { engine, mode, model: mode === 'copy' ? 'gemini-4-neon-high' : mode === 'self' ? (cfg.gemini?.model || 'gemini-4-neon-high') : 'gemini-4-neon-xhigh' };
  } else if (engine === 'workbuddy') {
    base = { engine, mode, model: cfg.workbuddy?.model || 'deepseek-v4.1-flash' };
  } else {
    const block = engine === 'deepseek' ? cfg.deepseek : cfg.codex;
    const m = (mode === 'write' || mode === 'self' ? block?.write : block?.review) || {};
    base = { engine, mode, model: m.model || '', ...(m.effort ? { effort: m.effort } : {}) };
  }
  return resolveLatestAssign(base, catalog, cfg);
}

// 这个职位停用（或要换掉）它现在这家时换到哪：取第一家没停用、也不是它现在这家的。主控处理的不换（返回 null），找不到也返回 null。
// 干活方式不变：各家都能坐除了主控处理以外的所有干活方式
export function replacementFor(role, offSet, cfg = C.loadConfig()) {
  if (!role || role.mode === 'self') return null;
  const off = offSet instanceof Set ? offSet : new Set(offSet || []);
  const order = LIGHT_MODES.has(role.mode) ? ORDER_LIGHT : ORDER_STRONG;
  const engine = order.find((e) => !off.has(e) && e !== role.engine && (e !== 'deepseek' || Dsh.inOrder(role.mode, cfg)));
  return engine ? defaultAssign(engine, role.mode, cfg) : null;
}

// ---------- 团队方案 ----------
function readPlansRaw() {
  const list = C.readJSON(PLANS_FILE, []);
  return Array.isArray(list)
    ? list.filter((p) => p && typeof p === 'object' && typeof p.id === 'string' && p.assign && typeof p.assign === 'object')
    : [];
}

export function listPlans() {
  return readPlansRaw().map(({ id, name, at, auto, assign, changed }) => ({
    id,
    name,
    at,
    auto: auto || null,
    assign,
    ...(Array.isArray(changed) ? { changed: [...changed] } : {}),
  }));
}

function updatePlans(fn) {
  return C.withLock(PLANS_FILE, () => {
    const next = fn(readPlansRaw());
    C.writeJSON(PLANS_FILE, next);
    return next;
  }, PLANS_LOCK);
}

// 新的在前：自动存的只留最近 MAX_AUTO_PLANS 份，多了删最旧的自动方案；手存的不动。
// 停用记录还引用着的（停用前存的那份，启用时要靠它）不算名额、也不删
function trimAuto(list) {
  const kept = new Set(Object.values(C.enginesOff()).map((r) => r.plan).filter(Boolean));
  let auto = 0;
  return list.filter((p) => !p.auto || kept.has(p.id) || ++auto <= MAX_AUTO_PLANS);
}

// 把职位表现在每个职位用谁存成一份方案。auto 为 null 是手存的：同名的手存方案覆盖掉（沿用它的 id）
export function addPlan(name, auto, roles, now = Date.now(), { changed } = {}) {
  const assign = Object.fromEntries(roles.map((r) => [r.id, assignOf(r)]));
  const changedIds = Array.isArray(changed) && changed.length ? [...new Set(changed.map(String))] : null;
  let plan;
  updatePlans((list) => {
    let rest = list;
    let id = null;
    if (!auto) {
      id = list.find((p) => !p.auto && p.name === name)?.id || null;
      rest = list.filter((p) => !(!p.auto && p.name === name));
      if (rest.filter((p) => !p.auto).length >= MAX_PLANS) throw fail(`手存的团队方案最多 ${MAX_PLANS} 个，先删掉几个再存`);
    }
    plan = { id: id || C.newId('plan'), name, at: now, auto: auto || null, assign, ...(changedIds ? { changed: changedIds } : {}) };
    return trimAuto([plan, ...rest]);
  });
  return plan;
}

// 按 id 或名字找：名字重了先认手存的
export function findPlan(ref) {
  const key = String(ref ?? '').trim();
  if (!key) return null;
  const list = readPlansRaw();
  return list.find((p) => p.id === key) || list.find((p) => !p.auto && p.name === key) || list.find((p) => p.name === key) || null;
}

export function savePlan(name, { now = Date.now() } = {}) {
  const n = String(name ?? '').trim();
  const len = [...n].length;
  if (!len || len > 20) throw fail('方案名要 1～20 个字');
  return addPlan(n, null, C.loadRoles(), now);
}

export function deletePlan(ref) {
  const plan = findPlan(ref);
  if (!plan) throw fail('没有这个团队方案');
  updatePlans((list) => list.filter((p) => p.id !== plan.id));
  return { plan: { id: plan.id, name: plan.name }, teamPlans: listPlans() };
}

// 套用方案：方案里有、职位表里还在的职位才改；主控职位不换（撤回换新模型时允许换回）；方案里用的工具现在停用了的跳过（主控处理的不算用了那家）。
// 没固定的型号套用时换成同系列最新款；例外是 auto 为 model-update 的方案（撤回换新模型），照原样换回旧款并标 pinned: true。
// 真改之前先自动存一份备份，想撤回就套用那一份：套用手存的方案叫「套用「xx」之前」，套用自动存的（就是在撤回）叫「撤回之前」。
// 停没停用在停用记录的锁里判断（锁的先后和 engineOff 一样：停用记录 → 职位表 → 团队方案），不会和同时在停用的那边交错
export function applyPlan(ref, { dryRun = false, now = Date.now(), cfg = C.loadConfig(), catalog = C.readCachedModels() } = {}) {
  const plan = findPlan(ref);
  if (!plan) throw fail('没有这个团队方案');
  const isModelUndo = plan.auto === 'model-update';
  const undoSet = isModelUndo && Array.isArray(plan.changed) ? new Set(plan.changed) : null;
  let off = C.enginesOff();
  const evaluate = (list) => {
    const mainEng = C.mainEngine(list);
    const changed = [];
    const skipped = [];
    for (const r of list) {
      const a = plan.assign[r.id];
      if (!a) continue;
      if (isModelUndo && undoSet && !undoSet.has(r.id)) continue;
      if (r.main && !(isModelUndo && a.engine === mainEng && a.mode === 'self')) continue;
      if (!C.ENGINES[a.engine]?.modes.includes(a.mode)) {
        skipped.push({ id: r.id, name: r.name, why: '方案里这一项设置不对' });
        continue;
      }
      if (a.mode === 'self' && a.engine !== mainEng) {
        skipped.push({ id: r.id, name: r.name, why: `${C.mainRoleName(list)}兼任的职位请用 zk main 一起切换` });
        continue;
      }
      if (off[a.engine] && a.mode !== 'self') {
        skipped.push({ id: r.id, name: r.name, why: `${label(a.engine)} 停用中` });
        continue;
      }
      const raw = {
        engine: a.engine,
        mode: a.mode,
        model: String(a.model || ''),
        ...(a.effort ? { effort: String(a.effort) } : {}),
        ...(a.pinned === true ? { pinned: true } : {}),
      };
      const from = assignOf(r);
      if (isModelUndo) {
        if (sameAssignCore(from, raw)) continue;
        // 撤回只处理同工具、同方式、同系列的职位；之后用户手动换成别的模型的不动
        const curFam = C.parseModelFamily(from.model).family;
        const planFam = C.parseModelFamily(raw.model).family;
        if (from.engine !== raw.engine || from.mode !== raw.mode || !curFam || curFam !== planFam) continue;
        changed.push({ id: r.id, name: r.name, from, to: { ...raw, pinned: true } });
      } else {
        const to = resolveLatestAssign(raw, catalog, cfg);
        if (!sameAssign(from, to)) changed.push({ id: r.id, name: r.name, from, to });
      }
    }
    return { changed, skipped };
  };
  const planRef = { id: plan.id, name: plan.name };
  if (dryRun) return { ok: true, plan: planRef, ...evaluate(C.loadRoles()) };
  let result = { changed: [], skipped: [] };
  let backup = null;
  const saved = C.withLock(C.ENGINES_OFF_FILE, () => {
    off = C.enginesOff();
    return C.updateRoles((list) => {
      result = evaluate(list);
      if (!result.changed.length) return list;
      backup = addPlan(plan.auto ? '撤回之前' : `套用「${plan.name}」之前`, 'before-apply', list, now);
      const byId = new Map(result.changed.map((c) => [c.id, c.to]));
      return list.map((r) => (byId.has(r.id) ? withAssign(r, byId.get(r.id)) : r));
    }, { withVersion: true });
  }, OFF_LOCK);
  if (result.changed.length) {
    try {
      C.appendEvent({ event: 'team-plan', action: 'apply', plan: plan.id, name: plan.name, roles: result.changed.map(({ id, name }) => ({ id, name })),
        text: `套用团队方案「${plan.name}」：${changeText(result.changed)}` });
    } catch {}
  }
  return { ok: true, plan: planRef, ...result, backup: backup ? { id: backup.id, name: backup.name } : null, roles: saved.roles, version: saved.version };
}

// ---------- 单个职位换人 ----------
// 主控职位整个拒绝（它就是主控对话本身）；目标工具停用中拒绝；干活方式没给沿用现在的，现在的对新工具无效时报 need-mode。
// 模型没给用这一家这种干活方式的默认模型；思考强度只对 Claude（主控处理除外）和 Codex 留着，Gemini 去掉；
// pinned 没传时：选的型号不是同系列最新款就当作 pinned: true，是最新款或名单里没有这个系列就不固定
export function assignRole(id, { engine, model, effort, mode, pinned } = {}, { version, cfg = C.loadConfig(), catalog = C.readCachedModels() } = {}) {
  const key = engineKey(engine);
  if (mode != null && mode !== '' && !Object.hasOwn(C.MODE_LABEL, String(mode))) throw fail(`不认识的干活方式：${mode}`);
  let changed = null;
  // 停没停用在停用记录的锁里判断，锁的先后和 engineOff 一样（停用记录 → 职位表）
  const saved = C.withLock(C.ENGINES_OFF_FILE, () => {
    if (C.engineIsOff(key)) throw fail(`${label(key)} 停用中，先启用再换`);
    return C.updateRoles((list) => {
      const r = list.find((x) => x.id === id) || list.find((x) => x.name === id);
      if (!r) throw fail('没有这个职位');
      const mainEng = C.mainEngine(list);
      if (r.main) throw fail(`要换${r.name}用哪家，请用 zk main <claude|codex|gemini|workbuddy>`);
      const modes = key === mainEng ? C.ENGINES[key].modes : C.ENGINES[key].modes.filter((m) => m !== 'self');
      const nextMode = mode ? String(mode) : r.mode;
      if (!modes.includes(nextMode)) {
        throw fail(mode ? `${label(key)} 不能用「${C.MODE_LABEL[nextMode]}」，换一种干活方式` : `换成 ${label(key)} 要选一种干活方式`,
          { code: 'need-mode', modes: [...modes] });
      }
      const d = defaultAssign(key, nextMode, cfg, catalog);
      const keepEffort = key === 'codex' || key === 'deepseek' || key === 'workbuddy' || (key === 'claude' && nextMode !== 'self');
      const e = keepEffort ? String(effort || '').trim() || d.effort || '' : '';
      const nextModel = String(model || '').trim() || d.model;
      if (key === 'deepseek') {
        try { Dsh.validateModel(nextModel, e); } catch (err) { throw fail(err.message); }
      }
      const isPinned = typeof pinned === 'boolean'
        ? pinned
        : !!(catalog && C.upgradeModelInList(nextModel, catalog[key]));
      const to = {
        engine: key,
        mode: nextMode,
        model: nextModel,
        ...(e ? { effort: e } : {}),
        ...(isPinned ? { pinned: true } : {}),
      };
      changed = { id: r.id, name: r.name, from: assignOf(r), to };
      return list.map((x) => (x === r ? withAssign(x, to) : x));
    }, { ...(version !== undefined && version !== null ? { version } : {}), withVersion: true });
  }, OFF_LOCK);
  return { ok: true, changed, roles: saved.roles, version: saved.version };
}

// ---------- 停用 / 启用 ----------
// 没有职位要换时也得留一家能接活的。只加了一份名单时，offChanges 还要逐个职位核对。
function lastEngine(key, off, cfg) {
  return TEAM_ENGINES.every((e) => e === key || off[e] ||
    (e === 'deepseek' && !Dsh.inOrder('write', cfg) && !Dsh.inOrder('read', cfg)));
}

// 停用记录里每个职位记 { id, name, from, to, onLow? }：from 是用户原来的设置，to 是换成的；onLow（额度快用完时怎么办）
// 换到别家时可能被 normalizeRoles 去掉（和新工具相同），记下来启用时补回
function offChanges(list, key, offSet, cfg) {
  const changed = [];
  const stuck = [];
  for (const r of list) {
    if (r.engine !== key || r.mode === 'self') continue;
    const to = replacementFor(r, offSet, cfg);
    if (to) changed.push({ id: r.id, name: r.name, from: assignOf(r), to, ...(r.onLow ? { onLow: r.onLow } : {}) });
    else stuck.push(r.name);
  }
  if (stuck.length) throw fail(`${stuck.join('、')}找不到别家能换，先启用一家能接替的工具再停用 ${label(key)}`, { code: 'no-replacement' });
  return changed;
}

// 连着停用两家：先停 Codex 时后端大师 Codex→Claude，再停 Claude 时它 Claude→Gemini。把两次连起来：
// Codex 那条的 to 改成 Gemini，Claude 这次的记录里不再记它。这样不管先启用哪家，全部启用后都回到用户最早的设置。
// 改的是 all 里别家的记录；返回这次自己要记的
function chainChanges(all, changed, catalog) {
  const own = [];
  for (const c of changed) {
    const link = Object.values(all).flatMap((rec) => rec.changed || []).find((x) => x.id === c.id && sameAssignOrFollowed(c.from, x.to, catalog));
    if (!link) {
      own.push(c);
      continue;
    }
    link.to = c.to;
    if (!link.onLow && c.onLow) link.onLow = c.onLow;
  }
  return own;
}

// 换回去时补回原来的「额度快用完时」设置：职位现在没有才补（之后用户自己设过的不盖），和新工具相同的 normalizeRoles 会去掉
function restoreAssign(r, to, onLow) {
  const next = withAssign(r, to);
  if (!next.onLow && onLow) next.onLow = onLow;
  return next;
}

const backupRef = (p) => (p ? { id: p.id, name: p.name } : null);

function changeText(list, verb = '换成') {
  const labels = modelLabels();
  return list.map((c) => `${c.name}${verb} ${assignText(c.to, labels)}`).join('、');
}

function logDecision(what, why) {
  try {
    D.recordDecision({ what, level: 'small', why, project: null });
  } catch {}
}

// 停用某一家：用它的职位（主控处理的除外）按换人规则换到别家；停用之前自动存一份方案，启用时能换回来。
// 和这家有关的顶班记录一并删掉；停用期间它不派活、不提醒额度（见 lib/pause.mjs、lib/usage.mjs 的 lowQuota）。
// suspended：因为账号被停用，{ appeal: 申诉网址或 null }，由 suspendEngine 传。已经停用着的只补记原因。
// 自动停用没人接替时返回 null，项目经理在用时仍返回 undefined，供待处理区分原因。
export function engineOff(engine, { dryRun = false, now = Date.now(), cfg = C.loadConfig(), auto, suspended = null } = {}) {
  const key = engineKey(engine);
  const why = suspended ? { why: 'suspended', ...(suspended.appeal ? { appeal: suspended.appeal } : {}) } : {};
  let changed = [];
  let planId = null;
  const changeRoles = (off) => {
    if ((auto || suspended) && off[key]) return;
    if (off[key]) throw fail(`${label(key)} 已经停用了`);
    if (lastEngine(key, off, cfg)) {
      if (auto || suspended) return null;
      if (key !== 'deepseek' && !off.deepseek) throw fail('找不到别家能换，至少要留一家能接替的工具开着');
      throw fail('至少要留一家工具开着');
    }
    if ((auto || suspended) && key === C.mainEngine()) return;
    const offSet = new Set([...Object.keys(off), key]);
    const apply = (list) => {
      changed = offChanges(list, key, offSet, cfg);
      // 自动停用不存方案：新用户没停过什么，方案列表里不该凭空多出几份；换回来靠 changed
      if (!auto) planId = addPlan(`停用 ${label(key)} 之前`, 'engine-off', list, now).id;
      const byId = new Map(changed.map((c) => [c.id, c.to]));
      return list.map((r) => (byId.has(r.id) ? withAssign(r, byId.get(r.id)) : r));
    };
    try {
      if (dryRun) return { ok: true, engine: key, changed: offChanges(C.loadRoles(), key, offSet, cfg) };
      return C.updateRoles(apply, { withVersion: true });
    } catch (e) {
      if ((auto || suspended) && e.code === 'no-replacement') return null;
      throw e;
    }
  };
  if (dryRun) return changeRoles(C.enginesOff());
  let noted = false;
  const saved = C.withLock(C.ENGINES_OFF_FILE, () => {
    const cur = C.enginesOff();
    // 用户先停用了它、或者没登录自动停用了，之前派出去的单才报账号被停用：去掉 auto，登录检查就不会又把它打开
    if (suspended && cur[key]) {
      const { auto: _, ...rec } = cur[key];
      cur[key] = { ...rec, ...why };
      C.saveEnginesOff(cur);
      noted = true;
      return null;
    }
    const out = changeRoles(cur);
    if (!out) return out;
    const all = C.enginesOff();
    all[key] = { at: now, ...(auto ? { auto } : {}), ...why, plan: planId, changed: chainChanges(all, changed, C.readCachedModels()) };
    C.saveEnginesOff(all);
    return out;
  }, OFF_LOCK);

  if (noted) return { ok: true, engine: key, changed: [] };
  if (!saved) return saved;
  // 顶班：这家在给别人顶班的、职位原来是这家的（已经换了人），顶班记录都删掉（clearCover）。
  // 不用 releaseCover：那是「用户提前还回去」，watchQuota 会把职位当成这个窗口不再安排顶班；这里还要能重新安排或问用户
  const covers = [];
  const stale = new Set(changed.map((c) => c.id));
  for (const [id, rec] of Object.entries(R.covers(now))) if (rec.engine === key) stale.add(id);
  for (const id of stale) {
    try {
      const rec = R.clearCover(id);
      if (rec && !rec.off) covers.push(id);
    } catch {}
  }
  // 停用这家的提醒直接收起，其他提醒只去掉换了人的职位。
  try { R.dropLowAsks(changed.map((c) => c.id), { disabledEngine: key }); } catch {}
  const action = suspended ? `${label(key)} 说账号被停用了，Yggdrasil 停用了它`
    : auto ? `${label(key)} ${auto === 'missing' ? '还没安装' : '还没登录'}，已自动停用` : `停用 ${label(key)}`;
  const text = `${action}：${changed.length ? changeText(changed) : '没有职位要换'}`;
  try {
    C.appendEvent({ event: 'engine-off', engine: key, ...(auto ? { auto } : {}), ...(suspended ? { why: 'suspended' } : {}), plan: planId, roles: changed.map(({ id, name }) => ({ id, name })), ...(covers.length ? { covers } : {}), text });
  } catch {}
  if (!auto) {
    logDecision(text, suspended
      ? `${label(key)} 的报错说账号被停用了，再派给它也做不成，用它的职位按换人规则换到别家；用户启用它时，没手动改过的换回来`
      : `用户停用了 ${label(key)}，用它的职位按换人规则换到别家；启用时没手动改过的换回来`);
  }
  return { ok: true, engine: key, changed, plan: planId, covers, roles: saved.roles, version: saved.version };
}

// ---------- 账号被停用 ----------
const SUSPENDED_COOL_MIN = 600; // 停用不了的先冷却这么久，和 relay.mjs 里冷却的上限一样
const suspendedKey = (key) => `suspended:${key}`;
// 因为账号被停用停掉它、用户又启用它，都连同放、收那条待处理在这把锁里做完：不然刚停掉，待处理就被前面那次启用收走了
const withSuspended = (fn) => C.withLock(path.join(C.STATE, 'suspended'), fn, { busy: '正在处理账号被停用的事，稍后再试' });

// 待处理里的说明。off 是停用成了没有，last 是没有别家能接替。
function suspendedDetail(key, { said, appeal, off, last, changed }) {
  const hours = SUSPENDED_COOL_MIN / 60;
  const byEngine = new Map();
  for (const c of changed) byEngine.set(c.to.engine, [...(byEngine.get(c.to.engine) || []), c.name]);
  const swaps = [...byEngine].map(([e, names]) => `${names.join('、')}换成了 ${label(e)}，`).join('');
  const state = off ? `Yggdrasil 已经不再叫它干活，${swaps}别的照常。`
    : last && key !== 'deepseek' && !C.engineIsOff('deepseek') ? `DeepSeek Harness 已启用，但不在这类活的接替名单里。${label(key)} 找不到别家能换，Yggdrasil 先 ${hours} 小时不派活给它。可以在「团队」页启用别的工具。`
    : last ? `别家都停用着，只剩它开着，Yggdrasil 没法停用它。现在派的活多半做不成，先在「团队」页启用一家别的，之后 ${hours} 小时里的活会换给那家做。`
      : `它是${C.mainRoleName()}在用的工具，Yggdrasil 没法停用它，先 ${hours} 小时不派活给它，派给它的活换别家做。`;
  return [
    ...(said ? [`它的原话：${said}`] : []),
    state,
    ...(appeal ? [`要恢复得你自己去申诉：${appeal}`] : []),
    // 只有 Antigravity 有这个说法
    ...(key === 'gemini' ? ['Google 的人说过，每个账号只能申诉一次，恢复后再犯就是永久停用（2026 年 11 月 17 日的说法），想清楚再交。'] : []),
    off ? `申诉通过以后，在「团队」页点「启用」${changed.length ? '，换掉的职位会自动换回来' : ''}。`
      : `申诉通过以后，过了这 ${hours} 小时会自己再派给它；想马上用，让${C.mainRoleName()}运行 zk cooldown clear ${key}。`,
  ].join('\n');
}

// 外派任务或会议发言的报错说账号被停用了（lib/relay.mjs 的 detectSuspended）：停用这一家、换掉它的职位，放一条待处理、发一次通知。
// 几张单会同时失败，整段在一把锁里做：前一张处理过了，后面的直接返回 null，不放第二条、不再发通知。
// 停用不了的（项目经理在用，或者没人接替）改成冷却 10 小时
export function suspendEngine(engine, { reason, said = '', appeal = null }, { job = null, now = Date.now(), cfg = C.loadConfig(), notify = C.macNotify } = {}) {
  const key = engineKey(engine);
  return withSuspended(() => {
    if (C.enginesOff()[key]?.why === 'suspended') return null;
    const done = engineOff(key, { now, cfg, suspended: { appeal } });
    if (!done) {
      if (R.cooldowns(now)[key]?.suspended) return null;
      R.setCooldown(key, { until: now + SUSPENDED_COOL_MIN * 60000, reason, job, suspended: true });
    }
    const last = done === null;
    const title = `${label(key)} 说你的账号被停用了`;
    const told = C.listInbox().some((i) => i.key === suspendedKey(key));
    const item = C.addInbox({ key: suspendedKey(key), source: 'zk', session: null, title,
      detail: suspendedDetail(key, { said, appeal, off: !!done, last, changed: done?.changed || [] }) });
    if (!told) notify(...C.noticeArgs('suspended', { 内容: title }, { link: C.pageLink({ inbox: item.id }) }));
    return { engine: key, off: !!done, changed: done?.changed || [], item };
  });
}

// 这件事过去了：冷却和那条待处理一起收掉，再失败会重新放一条。在 withSuspended 里调
function dropSuspended(key) {
  if (R.cooldowns()[key]?.suspended) R.clearCooldown(key);
  C.resolveInbox(suspendedKey(key));
}

// 没停用、只冷却的那种过去了：用户解除了冷却，或者又有单做成了。到点就不冷却了，所以不看还在不在冷却；停用着的等用户点「启用」。
// since：做成的那张单什么时候开始的。报停用以前就在跑的不算，它做成了也说明不了账号好了
export function clearSuspended(engine, { since = null } = {}) {
  const key = engineKey(engine);
  const over = () => {
    const item = C.listInbox().find((i) => i.key === suspendedKey(key));
    // 到点以后又报了一次的，还是原来那条，updated 是最近一次
    return !!item && !C.engineIsOff(key) &&
      (since === null || Date.parse(since) > Math.max(C.inboxCreatedAt(item) || 0, Date.parse(item.updated) || 0));
  };
  // 每张做成的单都会来问一次，多半没有这条，不用拿锁
  if (over()) withSuspended(() => { if (over()) dropSuspended(key); });
}

// 更新自动停用的原因（missing ↔ signed-out）：进锁后重新读，仍是自动停用且原因变了才写；不记动态、不改职位
export function updateAutoOffReason(engine, reason) {
  const key = engineKey(engine);
  const mainEng = C.mainEngine();
  if (key === mainEng || !['missing', 'signed-out'].includes(reason)) return false;
  return C.withLock(C.ENGINES_OFF_FILE, () => {
    const all = C.enginesOff();
    if (!all[key]?.auto || all[key].auto === reason) return false;
    all[key] = { ...all[key], auto: reason };
    C.saveEnginesOff(all);
    return true;
  }, OFF_LOCK);
}

// 启用某一家：restore 时把停用时换掉的职位换回来（只换之后没手动改过的；职位删了、改过的列进 skipped），
// 原来的「额度快用完时」设置一并补回；真换了才先自动存一份方案（backup），想撤回就套用它。
// 换回的设置用的那家还停着（只剩那一家停着时）：按换人规则换到开着的家，记进那家的停用记录，以后启用它时再换回
export function engineOn(engine, { restore = true, dryRun = false, now = Date.now(), cfg = C.loadConfig(), catalog = C.readCachedModels(), auto = false } = {}) {
  const key = engineKey(engine);
  // all：停用记录（含 key 这家）；返回 restored、skipped 给调用方看，onLow、parked 只在这里用
  const evaluate = (list, all) => {
    const restored = [];
    const skipped = [];
    const onLow = {};
    const parked = [];
    if (!restore) return { restored, skipped, onLow, parked };
    const stillOff = new Set(Object.keys(all).filter((e) => e !== key));
    for (const c of all[key].changed || []) {
      const r = list.find((x) => x.id === c.id);
      if (!r) {
        skipped.push({ id: c.id, name: c.name, why: '职位已经删了' });
        continue;
      }
      if (!sameAssignOrFollowed(assignOf(r), c.to, catalog)) {
        skipped.push({ id: c.id, name: r.name, why: '之后手动改过' });
        continue;
      }
      let to = c.from;
      if (stillOff.has(to.engine)) {
        const alt = replacementFor({ engine: to.engine, mode: to.mode }, stillOff, cfg);
        if (!alt) {
          skipped.push({ id: c.id, name: r.name, why: `${label(to.engine)} 停用中` });
          continue;
        }
        parked.push({ engine: to.engine, entry: { id: c.id, name: r.name, from: c.from, to: alt, ...(c.onLow ? { onLow: c.onLow } : {}) } });
        to = alt;
      } else {
        to = resolveLatestAssign(to, catalog, cfg);
      }
      if (c.onLow) onLow[c.id] = c.onLow;
      if (!sameAssign(assignOf(r), to)) restored.push({ id: c.id, name: r.name, from: c.to, to });
    }
    return { restored, skipped, onLow, parked };
  };
  const current = () => {
    const all = C.enginesOff();
    const mainEng = C.mainEngine();
    if (auto && (key === mainEng || !all[key]?.auto)) return null;
    if (!all[key]) throw fail(`${label(key)} 没有停用`);
    if (key === 'deepseek') {
      if (!Dsh.installed(cfg.deepseek.command)) throw fail(`还没找到 DeepSeek Harness 的 dsh 命令。${Dsh.INSTALL_HINT}`);
      if (!Dsh.loginSource()) throw fail(Dsh.LOGIN_HINT);
    }
    return all;
  };
  if (dryRun) {
    const { restored, skipped } = evaluate(C.loadRoles(), current());
    return { ok: true, engine: key, restored, skipped };
  }
  let result = { restored: [], skipped: [], onLow: {}, parked: [] };
  let backup = null;
  const turnOn = () => C.withLock(C.ENGINES_OFF_FILE, () => {
    const all = current();
    if (!all) return null;
    let out = null;
    if (restore && (all[key].changed || []).length) {
      out = C.updateRoles((list) => {
        result = evaluate(list, all);
        if (!result.restored.length) return list;
        if (!auto) backup = addPlan(`启用 ${label(key)} 之前`, 'before-apply', list, now);
        const byId = new Map(result.restored.map((c) => [c.id, c.to]));
        return list.map((r) => (byId.has(r.id) ? restoreAssign(r, byId.get(r.id), result.onLow[r.id]) : r));
      }, { withVersion: true });
    }
    for (const { engine: e, entry } of result.parked) {
      if (all[e]) all[e].changed = [...(all[e].changed || []).filter((x) => x.id !== entry.id), entry];
    }
    delete all[key];
    C.saveEnginesOff(all);
    return out || C.rolesSnapshot();
  }, OFF_LOCK);
  // 写停用记录和收待处理不能分开：中间又有一张单报账号被停用的话，收掉的就是新停用的那条
  const saved = withSuspended(() => {
    const out = turnOn();
    if (out) try { dropSuspended(key); } catch {}
    return out;
  });
  if (!saved) return;
  const planId = backup?.id || null;
  const { restored, skipped } = result;
  const parts = [];
  if (restored.length) parts.push(changeText(restored, '换回'));
  if (skipped.length) parts.push(`${skipped.map((s) => s.name).join('、')}没换回（${[...new Set(skipped.map((s) => s.why))].join('、')}）`);
  if (!restore) parts.push('职位不换回');
  const action = auto ? `${label(key)} 已登录，已自动启用` : `启用 ${label(key)}`;
  const text = action + (parts.length ? '：' + parts.join('；') : '');
  try {
    C.appendEvent({ event: 'engine-on', engine: key, ...(auto ? { auto: true } : {}), restore, ...(planId ? { plan: planId } : {}),
      roles: restored.map(({ id, name }) => ({ id, name })), ...(skipped.length ? { skipped: skipped.map(({ id, name, why }) => ({ id, name, why })) } : {}), text });
  } catch {}
  if (!auto) logDecision(text, restore ? `用户启用了 ${label(key)}，停用时换掉的职位没手动改过的换回原来的` : `用户启用了 ${label(key)}，职位保持现在的分工`);
  return { ok: true, engine: key, restored, skipped, plan: planId, backup: backupRef(backup), roles: saved.roles, version: saved.version };
}

// 各家现在的情况：开着 / 停用（几号起；why 是 'suspended' 就是账号被停用），用它的职位（主控处理的单列）
export function engineStatus(roles = C.loadRoles()) {
  const off = C.enginesOff();
  return TEAM_ENGINES.map((e) => ({
    engine: e,
    label: label(e),
    off: !!off[e],
    at: off[e]?.at ?? null,
    ...(off[e]?.why ? { why: off[e].why } : {}),
    roles: roles.filter((r) => r.engine === e).map((r) => ({ id: r.id, name: r.name, mode: r.mode, model: r.model, ...(r.effort ? { effort: r.effort } : {}), ...(r.pinned === true ? { pinned: true } : {}), ...(r.main ? { main: true } : {}) })),
  }));
}
