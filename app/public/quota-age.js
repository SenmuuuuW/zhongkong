'use strict';
// 额度数是什么时候查的、算新还是旧，以及多久更新一次（不依赖 DOM，右栏、侧边栏和 Node 测试共用，同 burn-rate.js）。四种状态：
// fresh 新的：30 分钟以内，写「刚刚查的」「8 分钟前查的」；
// old 旧数据：满 30 分钟、不到 2 小时，写「15:02 查的」；
// expired 已过期：满 2 小时，也写几点查的（昨天的写「昨天 15:02 查的」，更早写日期）；
// none 没有数：没查到过，写「还没有数据」。
// 查询时间比现在还晚（电脑时钟调过）按刚查的算；有数但没记时间的分不清新旧，按旧数据算，不当成新的
(function (global) {
  const MIN_MS = 60000;
  const OLD_MS = 30 * MIN_MS;
  const EXPIRED_MS = 120 * MIN_MS;
  const TAG = { fresh: '', old: '旧数据', expired: '已过期', none: '' };
  const pad = (n) => String(n).padStart(2, '0');

  function clock(t, now) {
    const d = new Date(t);
    const hm = `${pad(d.getHours())}:${pad(d.getMinutes())}`;
    const today = new Date(now);
    const yesterday = new Date(today.getFullYear(), today.getMonth(), today.getDate() - 1);
    if (d.toDateString() === today.toDateString()) return hm;
    if (d.toDateString() === yesterday.toDateString()) return `昨天 ${hm}`;
    return `${d.getMonth() + 1}月${d.getDate()}日 ${hm}`;
  }

  // updated：查到这个数的时间（毫秒）；has：手上有没有数。返回 { state, tag, text }：状态、小标（没有是空字符串）、什么时候查的
  function quotaAge({ updated, has } = {}, now = Date.now()) {
    const make = (state, text) => ({ state, tag: TAG[state], text });
    if (!has) return make('none', '还没有数据');
    const t = Number(updated);
    if (!(Number.isFinite(t) && t > 0)) return make('old', '不知道什么时候查的');
    const age = Math.max(0, now - t);
    if (age < MIN_MS) return make('fresh', '刚刚查的');
    if (age < OLD_MS) return make('fresh', `${Math.floor(age / MIN_MS)} 分钟前查的`);
    return make(age < EXPIRED_MS ? 'old' : 'expired', `${clock(t, now)} 查的`);
  }

  // 多久更新一次。auto：后台能不能自己查 Codex 的额度；没有这个字段（旧后台、老版本的 Codex）按不能算。
  // Antigravity 不定时查（定时去读可能让账号被停用），用一次读一次
  function refreshHow(engine, auto) {
    if (engine === 'claude') return '活跃时每 5 分钟自动更新';
    if (engine === 'gemini') return '用一次 Antigravity 才更新';
    if (engine === 'workbuddy') return 'WorkBuddy 命令行不提供额度查询';
    if (engine === 'codex' && auto !== true) return '用一次 Codex 才更新';
    return '每 10 分钟自动查一次';
  }

  const api = { quotaAge, refreshHow };
  if (typeof module === 'object' && module && module.exports) module.exports = api;
  global.zkQuotaAge = api;
})(globalThis);
