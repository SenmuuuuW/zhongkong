// 名单更新后自动把没固定、且允许跟新款的职位升到同系列最新款。
// 锁的先后和 lib/team-switch.mjs 一致：停用记录 → 职位表 → 团队方案，两个进程同时跑不会重复换、重复通知。
import * as C from './core.mjs';
import { addPlan } from './team-switch.mjs';

const OFF_LOCK = { busy: '工具停用记录正忙，稍后再试' };

function isDetected(cat, engine) {
  if (!cat || typeof cat !== 'object') return false;
  if (cat.detected && typeof cat.detected === 'object') {
    return cat.detected[engine] === true && Array.isArray(cat[engine]) && cat[engine].length > 0;
  }
  return !cat.errors?.[engine] && Array.isArray(cat[engine]) && cat[engine].length > 0;
}

function groupChanges(changed) {
  const map = new Map();
  for (const c of changed) {
    const key = `${c.engine}:${c.to.model}`;
    let g = map.get(key);
    if (!g) {
      g = { engine: c.engine, family: c.family, model: c.to.model, label: c.label, items: [] };
      map.set(key, g);
    }
    g.items.push(c);
  }
  return [...map.values()].map((g) => {
    const names = g.items.slice(0, 2).map((c) => c.name).join('、');
    const who = g.items.length > 2 ? `${names}等 ${g.items.length} 个职位` : names;
    return { ...g, who };
  });
}

function noticeBody(groups) {
  if (groups.length === 1) {
    const g = groups[0];
    return `${C.ENGINE_NAME[g.engine]} 出了 ${g.label}：${g.who}已换上。想换回去，套用团队方案『换新模型之前』。`;
  }
  const parts = groups.map((g) => `${C.ENGINE_NAME[g.engine]} 出了 ${g.label}（${g.who}）`);
  return `${parts.join('；')}，已换上。想换回去，套用团队方案『换新模型之前』。`;
}

function planUpgrades(list, off, cat) {
  const changed = [];
  const next = list.map((r) => {
    if (!r || r.pinned === true || !r.model || !C.ENGINES[r.engine]) return r;
    if (off[r.engine] || !isDetected(cat, r.engine)) return r;
    const upgraded = C.upgradeModelInList(r.model, cat[r.engine]);
    if (!upgraded) return r;
    const nextEffort = C.pickEffortForModel(r.effort, upgraded, r.engine);
    const label = upgraded.label || C.modelLabelFromId(upgraded.id) || upgraded.id;
    const family = C.parseModelFamily(upgraded.id).family;
    changed.push({
      id: r.id,
      name: r.name,
      engine: r.engine,
      family,
      from: { engine: r.engine, mode: r.mode, model: r.model, ...(r.effort ? { effort: r.effort } : {}) },
      to: { engine: r.engine, mode: r.mode, model: upgraded.id, ...(nextEffort ? { effort: nextEffort } : {}) },
      label,
    });
    const { effort: _oldEffort, ...rest } = r;
    return { ...rest, model: upgraded.id, ...(nextEffort ? { effort: nextEffort } : {}) };
  });
  return { changed, next };
}

// 只在同系列里换，只升不降；主控兼任的职位也跟，停用中和固定的职位不动。
export function followModels(cat, { now = Date.now(), cfg = C.loadConfig(), notify = C.macNotify } = {}) {
  if (!cat || typeof cat !== 'object' || cfg?.models?.follow === false) return { changed: [], plan: null, body: '' };
  // 先不加锁预查一遍：没有要换的直接返回，不调 updateRoles（避免白写 roles.json 和触发 markRolesAdded）
  if (!planUpgrades(C.loadRoles(), C.enginesOff(), cat).changed.length) return { changed: [], plan: null, body: '' };
  let changed = [];
  let plan = null;
  C.withLock(C.ENGINES_OFF_FILE, () => {
    const off = C.enginesOff();
    C.updateRoles((list) => {
      const res = planUpgrades(list, off, cat);
      changed = res.changed;
      if (!changed.length) return list;
      plan = addPlan('换新模型之前', 'model-update', list, now, { changed: changed.map((c) => c.id) });
      return res.next;
    }, { withVersion: true });
  }, OFF_LOCK);
  if (!changed.length) return { changed: [], plan: null, body: '' };
  const groups = groupChanges(changed);
  const body = noticeBody(groups);
  try {
    C.appendEvent({
      event: 'model-update',
      plan: plan?.id || null,
      models: groups.map((g) => ({ engine: g.engine, family: g.family, model: g.model, label: g.label })),
      roles: changed.map(({ id, name, from, to }) => ({ id, name, from, to })),
      text: body,
    });
  } catch {}
  try {
    notify?.('Yggdrasil · 职位已换上新模型', body);
  } catch {}
  return { changed, plan, body };
}
