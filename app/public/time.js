'use strict';
// 「时间轴」：按真实时间摆开，每个人一行：什么时候、谁在干哪件任务的哪一部分、谁在等谁。
// 上半部分是不碰页面的纯函数和常量，供页面和 Node 测试共用。

const TL_HOUR_PX = 120;
const TL_GAP_MIN_MS = 3600e3;
const TL_GAP_PX = 96;
const TL_GAP_EDGE_MS = 5 * 60e3;
const TL_NOW_TAG_HALF = 46;
const TL_BAR_H = 26;
const TL_LANE_GAP = 6;
const TL_ROW_PAD = 10;
const TL_OVERFLOW_H = 22;
const TL_MAX_LANES = 3;
const TL_MARK_GAP_PX = 8;

const TL_RANGES = {
  hour: { label: '1 小时', ms: 3600e3 },
  '3h': { label: '3 小时', ms: 3 * 3600e3 },
  today: { label: '今天', ms: 86400e3 },
};

const tlPad2 = (n) => (n < 10 ? '0' + n : String(n));
function tlHHMM(t) {
  const d = new Date(t);
  return `${tlPad2(d.getHours())}:${tlPad2(d.getMinutes())}`;
}
function tlDayStart(t) {
  const d = new Date(t);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}
function tlDayAdd(t, days) {
  const d = new Date(t);
  d.setHours(0, 0, 0, 0);
  d.setDate(d.getDate() + days);
  return d.getTime();
}
function tlDayLabel(t, now = Date.now()) {
  const d = new Date(t);
  const ds = tlDayStart(t);
  if (ds === tlDayStart(now)) return '今天';
  if (ds === tlDayAdd(now, -1)) return '昨天';
  const y = d.getFullYear();
  const base = `${d.getMonth() + 1} 月 ${d.getDate()} 日`;
  return y === new Date(now).getFullYear() ? base : `${y} 年 ${base}`;
}

// 三档窗口与往前/往后翻屏（offset <= 0，0 表示当前）
function tlWindow(range, offset = 0, now = Date.now()) {
  const r = TL_RANGES[range] ? range : 'hour';
  const off = Math.min(0, Math.trunc(Number(offset) || 0));
  if (r === 'today') {
    if (off === 0) {
      const start = tlDayStart(now);
      return [Math.min(start, now - 3600e3), now + 5 * 60e3];
    }
    return [tlDayAdd(now, off), tlDayAdd(now, off + 1)];
  }
  const ms = TL_RANGES[r].ms;
  if (off === 0) return [now - ms, now + 5 * 60e3];
  const end = now + off * ms;
  return [end - ms, end];
}

// 翻到以前或看任务全程时，在档位旁边写清日期和时段
function tlWindowLabel(range, offset, from, to, now = Date.now(), taskMode = false) {
  if (!taskMode && !offset) return '';
  const sameDay = tlDayStart(from) === tlDayStart(to);
  if (!taskMode && range === 'today' && offset < 0) return tlDayLabel(from, now);
  const a = tlDayLabel(from, now);
  const b = tlDayLabel(to, now);
  if (sameDay) return `${a} ${tlHHMM(from)}–${tlHHMM(to)}`;
  return `${a} ${tlHHMM(from)} – ${b} ${tlHHMM(to)}`;
}

// 「看这件任务全程」的窗口：第一段开始到最后一段结束，前后各留一点空；没有带时间的段返回 null
function tlTaskWindow(spans, now = Date.now()) {
  const list = (spans || []).filter((s) => s && Number.isFinite(s.from));
  if (!list.length) return null;
  let minStart = Infinity;
  let maxEnd = -Infinity;
  for (const s of list) {
    if (s.from < minStart) minStart = s.from;
    const end = Number.isFinite(s.to) ? Math.max(s.from, s.to) : Math.max(s.from, now);
    if (end > maxEnd) maxEnd = end;
  }
  const span = Math.max(0, maxEnd - minStart);
  const pad = span < 10 * 60e3 ? 10 * 60e3 : Math.max(5 * 60e3, Math.min(30 * 60e3, Math.round(span * 0.08)));
  return [minStart - pad, maxEnd + pad];
}

function tlGapShort(ms) {
  if (ms >= 86400e3) {
    const d = Math.floor(ms / 86400e3);
    const h = Math.round((ms % 86400e3) / 3600e3);
    if (h >= 24) return `${d + 1} 天`;
    return h > 0 ? `${d} 天 ${h} 小时` : `${d} 天`;
  }
  const h = Math.max(1, Math.round(ms / 1800e3) / 2);
  return `${h} 小时`;
}

function tlGapText(ms) {
  return `${tlGapShort(ms)}没有动静`;
}

// 折缝不够宽放整句时只写短的（「2 小时」），够宽照旧写整句；整句放在 title 里
function tlFitGapLabel(full, short, gapW = TL_GAP_PX) {
  const avail = gapW - 16;
  if (full && tlTextWidth(full) <= avail) return full;
  return short || full || '';
}

// 时间 ↔ 横坐标的分段换算（纯函数）：超过 1 小时什么都没有的空档折成窄缝，刻度跟着断开
function tlScale(from, to, spans = [], opts = {}) {
  const availW = Math.max(200, Number(opts.availW) || 800);
  const hourPx = opts.hourPx ?? TL_HOUR_PX;
  const minGapMs = opts.minGapMs ?? TL_GAP_MIN_MS;
  const gapPx = opts.gapPx ?? TL_GAP_PX;
  const edgeMs = opts.edgeMs ?? TL_GAP_EDGE_MS;
  const collapse = opts.collapse ?? to - from > 2 * 3600e3;
  const now = opts.now;
  const span = Math.max(1, to - from);

  // 收集落进窗口的活跃区间并合并
  const raw = [];
  for (const s of spans || []) {
    if (!s || !Number.isFinite(s.from)) continue;
    const sTo = Number.isFinite(s.to) ? Math.max(s.from, s.to) : s.from;
    if (sTo < from || s.from > to) continue;
    const a = Math.max(from, s.from - edgeMs);
    const b = Math.min(to, sTo + edgeMs);
    if (b >= a) raw.push({ from: a, to: b });
  }

  let rawSegs = [{ kind: 'active', from, to }];
  if (collapse && raw.length) {
    if (Number.isFinite(now) && now >= from && now <= to) {
      raw.push({ from: Math.max(from, now - edgeMs), to });
    }
    raw.sort((a, b) => a.from - b.from || a.to - b.to);
    const busy = [];
    for (const r of raw) {
      const last = busy[busy.length - 1];
      if (last && r.from <= last.to) last.to = Math.max(last.to, r.to);
      else busy.push({ from: r.from, to: r.to });
    }
    const built = [];
    const pushActive = (a, b) => {
      if (b <= a) return;
      const prev = built[built.length - 1];
      if (prev && prev.kind === 'active' && prev.to === a) prev.to = b;
      else built.push({ kind: 'active', from: a, to: b });
    };
    let cursor = from;
    for (const b of busy) {
      if (b.from - cursor > minGapMs) {
        const ms = b.from - cursor;
        built.push({ kind: 'gap', from: cursor, to: b.from, label: tlGapText(ms), short: tlGapShort(ms) });
        cursor = b.from;
      }
      pushActive(cursor, b.to);
      cursor = Math.max(cursor, b.to);
    }
    if (to - cursor > minGapMs) {
      const ms = to - cursor;
      built.push({ kind: 'gap', from: cursor, to, label: tlGapText(ms), short: tlGapShort(ms) });
    } else if (to > cursor) {
      pushActive(cursor, to);
    }
    if (built.some((s) => s.kind === 'active')) rawSegs = built;
  }

  const activeMs = rawSegs.filter((s) => s.kind === 'active').reduce((sum, s) => sum + (s.to - s.from), 0) || span;
  const gapCount = rawSegs.filter((s) => s.kind === 'gap').length;
  const gapTotalW = gapCount * gapPx;
  const minActiveW = hourPx > 0 ? (activeMs / 3600e3) * hourPx : 0;
  const floorActiveW = gapCount ? Math.max(120, minActiveW) : minActiveW;
  const totalW = Math.max(availW, Math.round(floorActiveW + gapTotalW));
  const activeTotalW = Math.max(1, totalW - gapTotalW);
  const pxPerMs = activeTotalW / activeMs;

  let curX = 0;
  const segments = rawSegs.map((s) => {
    const w = s.kind === 'gap' ? gapPx : (s.to - s.from) * pxPerMs;
    const out = s.kind === 'gap'
      ? { ...s, x0: curX, x1: curX + w, w, display: tlFitGapLabel(s.label, s.short, w) }
      : { ...s, x0: curX, x1: curX + w, w };
    curX += w;
    return out;
  });
  if (segments.length) {
    const last = segments[segments.length - 1];
    last.x1 = totalW;
    last.w = Math.max(0, last.x1 - last.x0);
    if (last.kind === 'gap') last.display = tlFitGapLabel(last.label, last.short, last.w);
  }
  const gaps = segments.filter((s) => s.kind === 'gap');

  function toX(t) {
    if (t <= from) return 0;
    if (t >= to) return totalW;
    for (const s of segments) {
      if (t >= s.from && t <= s.to) {
        return s.to > s.from ? s.x0 + ((t - s.from) / (s.to - s.from)) * s.w : s.x0;
      }
    }
    return totalW;
  }

  function toTime(x) {
    if (x <= 0) return from;
    if (x >= totalW) return to;
    for (const s of segments) {
      if (x >= s.x0 && x <= s.x1) {
        return s.w > 0 ? s.from + ((x - s.x0) / s.w) * (s.to - s.from) : s.from;
      }
    }
    return to;
  }

  function widthOf(a, b) {
    const ca = Math.max(from, Math.min(to, a));
    const cb = Math.max(from, Math.min(to, b));
    return cb > ca ? Math.max(0, toX(cb) - toX(ca)) : 0;
  }

  return { from, to, totalW, pxPerMs, segments, gaps, toX, toTime, widthOf };
}

const tlNowTagX = (nowX, totalW) => Math.min(Math.max(TL_NOW_TAG_HALF, nowX), Math.max(TL_NOW_TAG_HALF, totalW - TL_NOW_TAG_HALF));

// 刻度只在活跃段里生成，折缝处断开；太靠近折缝或「现在」标签的不写文字只画淡网格线
function tlTicks(scale, now) {
  const steps = [5, 10, 15, 30, 60, 120, 180, 360, 720, 1440];
  const stepMin = steps.find((m) => m * 60e3 * scale.pxPerMs >= 58) || 1440;
  const multiDay = tlDayStart(scale.from) !== tlDayStart(scale.to);
  const hasNow = Number.isFinite(now) && now >= scale.from && now <= scale.to;
  const nowTagX = hasNow ? tlNowTagX(scale.toX(now), scale.totalW) : -9999;
  const ticks = [];
  for (const seg of scale.segments) {
    if (seg.kind !== 'active') continue;
    const d = new Date(seg.from);
    d.setSeconds(0, 0);
    if (stepMin < 60) {
      d.setMinutes(Math.ceil(d.getMinutes() / stepMin) * stepMin);
      if (d.getTime() < seg.from) d.setMinutes(d.getMinutes() + stepMin);
    } else if (stepMin < 1440) {
      const hStep = stepMin / 60;
      d.setMinutes(0, 0, 0);
      d.setHours(Math.ceil(d.getHours() / hStep) * hStep);
      if (d.getTime() < seg.from) d.setHours(d.getHours() + hStep);
    } else {
      d.setHours(0, 0, 0, 0);
      if (d.getTime() < seg.from) d.setDate(d.getDate() + 1);
    }
    for (let t = d.getTime(); t <= seg.to; t += stepMin * 60e3) {
      const x = scale.toX(t);
      const dt = new Date(t);
      const midnight = dt.getHours() === 0 && dt.getMinutes() === 0;
      const label = multiDay && midnight ? `${dt.getMonth() + 1}/${dt.getDate()}` : tlHHMM(t);
      const nearGap = (seg.x0 > 0 && x - seg.x0 < 20) || (seg.x1 < scale.totalW && seg.x1 - x < 20);
      const nearNow = hasNow && Math.abs(x - nowTagX) < 58;
      const nearEdge = x < 18 || scale.totalW - x < 18;
      ticks.push({ t, x, label, showLabel: !nearGap && !nearNow && !nearEdge });
    }
  }
  return ticks;
}

// 同一个人时间上重叠的条分到上下小道：按开始时间排，放进第一条不冲突的小道；首尾相接算不重叠；超过 maxLanes 并成「还有 N 段」
function packLanes(bars, maxLanes = TL_MAX_LANES) {
  const sorted = [...(bars || [])]
    .map((bar, idx) => ({ bar, idx }))
    .sort((a, b) => a.bar.from - b.bar.from || a.bar.to - b.bar.to || a.idx - b.idx);
  const ends = [];
  const placed = [];
  const extra = [];
  for (const { bar } of sorted) {
    let lane = -1;
    for (let i = 0; i < ends.length; i++) {
      if (ends[i] <= bar.from) {
        lane = i;
        break;
      }
    }
    if (lane >= 0) {
      ends[lane] = Math.max(ends[lane], bar.to);
      placed.push({ bar, lane });
    } else if (ends.length < maxLanes) {
      lane = ends.length;
      ends.push(bar.to);
      placed.push({ bar, lane });
    } else {
      extra.push(bar);
    }
  }
  const overflow = [];
  for (const bar of extra) {
    const last = overflow[overflow.length - 1];
    if (last && bar.from <= last.to) {
      last.to = Math.max(last.to, bar.to);
      last.bars.push(bar);
      last.count++;
    } else {
      overflow.push({ from: bar.from, to: bar.to, bars: [bar], count: 1 });
    }
  }
  return { lanes: Math.max(1, ends.length), placed, overflow };
}

function tlRowHeight(lanes, hasOverflow = false) {
  const n = Math.max(1, lanes);
  return TL_ROW_PAD * 2 + n * TL_BAR_H + (n - 1) * TL_LANE_GAP + (hasOverflow ? TL_OVERFLOW_H : 0);
}
const tlLaneTop = (lane) => TL_ROW_PAD + lane * (TL_BAR_H + TL_LANE_GAP);
const tlLaneCenter = (lane) => tlLaneTop(lane) + TL_BAR_H / 2;

// 「你」一行挨得很近的消息点（横向相距不到 minGap px）并成一个带数字的点
function tlGroupMarks(marks, toX, minGap = TL_MARK_GAP_PX) {
  const sorted = [...(marks || [])].filter((m) => m && Number.isFinite(m.at)).sort((a, b) => a.at - b.at);
  const groups = [];
  for (const m of sorted) {
    const x = toX(m.at);
    const last = groups[groups.length - 1];
    if (last && x - last.lastX < minGap) {
      last.items.push(m);
      last.to = m.at;
      last.lastX = x;
    } else {
      groups.push({ from: m.at, to: m.at, firstX: x, lastX: x, items: [m] });
    }
  }
  return groups.map((g) => {
    const count = g.items.length;
    const x = count === 1 ? g.firstX : (g.firstX + g.lastX) / 2;
    const title = count === 1 ? g.items[0].title || `${tlHHMM(g.from)} 你发了消息` : `${count} 条消息，${tlHHMM(g.from)}–${tlHHMM(g.to)}`;
    return { from: g.from, to: g.to, x, count, title, items: g.items };
  });
}

// 分工段在时间轴条上的文字（复用 monitor.js 的 PART_TEXT / MODE_TEXT，不另写字表）
function tlPartAction(p, tempLabel = typeof tempName === 'function' ? tempName() : '小时工') {
  if (!p) return '';
  if (p.part === 'rework') return p.round ? `${PART_TEXT.rework} ${p.round}` : PART_TEXT.rework;
  if (p.part === 'review') return p.round > 1 ? `${PART_TEXT.review} 第 ${p.round} 轮` : PART_TEXT.review;
  if (p.part === 'cover') return p.coveringName ? `${tempLabel}${PART_TEXT.cover}${p.coveringName}` : PART_TEXT.cover;
  const base = PART_TEXT[p.part] || MODE_TEXT[p.mode] || '处理任务';
  return p.coveringName ? `${tempLabel}${PART_TEXT.cover}${p.coveringName} · ${base}` : base;
}

// 拼出一条的完整字和短字（任务号）；对得上分工用分工，对不上照旧写法兜底
function tlBarLabel({ taskId = '', part = null, job = null, away = '', waiting = false, tempLabel } = {}) {
  const prefix = away ? `${away} · ` : '';
  const tid = taskId ? `${taskId} ` : '';
  const note = job && typeof networkNote === 'function' ? networkNote(job) : '';
  const wait = waiting && job && typeof queueText === 'function' ? queueText(job) : '';
  if (part) {
    const act = note || wait || tlPartAction(part, tempLabel);
    return { full: `${prefix}${tid}${act}`, short: taskId || '' };
  }
  if (job) {
    const cover = typeof coverLabel === 'function' ? coverLabel(job) : '';
    const base = typeof jobKindBase === 'function' ? jobKindBase(job) : MODE_TEXT[job.mode] || '处理任务';
    const act = [cover, note || wait || base].filter(Boolean).join(' · ');
    return { full: `${prefix}${tid}${act}`, short: taskId || '' };
  }
  return { full: `${prefix}${taskId}`, short: taskId || '' };
}

// 估算 11.5px 字体下文字像素宽，避免每次重画去量 DOM
function tlTextWidth(str) {
  let w = 0;
  for (const ch of String(str || '')) {
    const code = ch.codePointAt(0);
    w += code > 127 ? 12 : code === 32 ? 4 : 7;
  }
  return w;
}

// 宽度不够放全时只放任务号；再窄就不放字，绝不出半截字
function tlFitLabel(full, short, barW, badgeW = 0) {
  const avail = barW - 14 - (badgeW > 0 ? badgeW + 4 : 0);
  if (avail <= 0) return '';
  if (full && tlTextWidth(full) <= avail) return full;
  if (short && tlTextWidth(short) <= avail) return short;
  return '';
}

// 条右端小记号：采纳打勾、放弃打叉、有必须修写数字
function tlBarBadge({ mustFix = null, outcome = null } = {}) {
  if (mustFix > 0) return { kind: 'warn', text: String(mustFix), w: mustFix >= 10 ? 22 : 16, label: `${mustFix} 项必改` };
  if (outcome === 'adopted') return { kind: 'ok', text: '', w: 14, label: '已采纳' };
  if (outcome === 'discarded') return { kind: 'bad', text: '', w: 14, label: '已放弃' };
  return null;
}

// 项目经理行上的动作标记文案：「16:36 验收 t141：跑了 3 次，最后通过」
function tlActionText(taskId, p) {
  const at = p.ended ?? p.started;
  const time = Number.isFinite(at) ? tlHHMM(at) + ' ' : '';
  const tid = taskId ? ` ${taskId}` : '';
  if (p.part === 'check') {
    const ok = p.status === 'done';
    const res = p.runs > 1 ? `跑了 ${p.runs} 次，${ok ? '最后通过' : '最后没过'}` : p.runs === 1 ? `跑了 1 次，${ok ? '通过' : '没过'}` : ok ? '通过' : '没过';
    return `${time}${PART_TEXT.check}${tid}：${res}`;
  }
  if (p.part === 'merge') return `${time}${PART_TEXT.merge}${tid}${p.unchecked ? '：没验就合了' : ''}`;
  if (p.part === 'discard') return `${time}${PART_TEXT.discard}${tid}`;
  return `${time}${tlPartAction(p)}${tid}`;
}

// 悬停小卡的「哪一部分」：接替时名字里已经写了接替谁，这里复用 partText 只写干的是什么，不重复
function tlTipPart(p) {
  if (!p) return '';
  if (p.part === 'rework') return p.round ? `${PART_TEXT.rework} ${p.round}` : PART_TEXT.rework;
  if (p.part === 'review') return p.round > 1 ? `${PART_TEXT.review} 第 ${p.round} 轮` : PART_TEXT.review;
  return typeof partText === 'function' ? partText(p) : PART_TEXT[p.part] || MODE_TEXT[p.mode] || '处理任务';
}
function tlSegNote(seg) {
  if (!seg) return '';
  return [
    seg.shared?.length ? `和 ${seg.shared.join('、')} 一起` : '',
    seg.inferred ? '派活时没挂任务号，按账本归到这件任务' : '',
  ].filter(Boolean).join(' · ');
}

(() => {
  const root = $('timeBody');
  const savedRange = localStorage.getItem('zk.timeRange');
  let range = TL_RANGES[savedRange] ? savedRange : 'hour';
  let offset = 0; // <= 0，0 为最新一屏
  let taskMode = false; // 是否处于「看这件任务全程」
  let visible = false;
  let sel = null;
  let hoverTask = null;
  let hoverKey = null;
  let scrolledKey = '';
  let savedScrollLeft = 0;
  let savedScrollTop = 0;
  let partsWait = null;
  let sig = '';
  let lastPaint = 0;
  let lastHostW = 0;
  let lastTrackW = 0;
  const rowFocusKey = new Map(); // roving tabindex：每行上次停靠的 data-key

  // 持久槽位：自动刷新原地更新内容、不把 .tl-track 移出 DOM，避免打断滚动条拖拽与触发异步 scroll 关小卡
  let topSlot = null;
  let trackEl = null;
  let emptySlot = null;
  let detailSlot = null;
  let trackObserver = null;
  let progScrollPending = false;
  let progScrollLeft = 0;
  let progScrollTimer = 0;
  let tipFollowFocus = false;
  let focusScrollTimer = 0;
  let focusSilentTip = false;
  let tipAnchor = null;

  function clearScrollGuards() {
    progScrollPending = false;
    tipFollowFocus = false;
    clearTimeout(progScrollTimer);
    clearTimeout(focusScrollTimer);
  }
  function armProgScroll(left) {
    progScrollPending = true;
    progScrollLeft = left;
    clearTimeout(progScrollTimer);
    progScrollTimer = setTimeout(() => {
      progScrollPending = false;
    }, 120);
  }
  function armFocusScroll() {
    tipFollowFocus = true;
    clearTimeout(focusScrollTimer);
    focusScrollTimer = setTimeout(() => {
      tipFollowFocus = false;
    }, 120);
  }

  function ensureShell() {
    if (trackEl && root.contains(trackEl) && topSlot && emptySlot && detailSlot) return;
    topSlot = h('div', { class: 'tl-slot' });
    trackEl = h('div', { class: 'tl-track', hidden: true });
    emptySlot = h('div', { class: 'tl-slot', hidden: true });
    detailSlot = h('div', { class: 'tl-slot' });
    // 用户主动滚轮、按下滚动条或触控滑动时，清除程序/方向键滚动宽容标记
    trackEl.addEventListener('wheel', clearScrollGuards);
    trackEl.addEventListener('pointerdown', clearScrollGuards);
    trackEl.addEventListener('touchstart', clearScrollGuards);
    trackEl.addEventListener('scroll', () => {
      savedScrollLeft = Number(trackEl.scrollLeft) || 0;
      savedScrollTop = Number(trackEl.scrollTop) || 0;
      if (progScrollPending && Math.abs(savedScrollLeft - progScrollLeft) <= 2) {
        progScrollPending = false;
        clearTimeout(progScrollTimer);
        if (tipEl && !tipEl.hidden && tipAnchor?.isConnected) positionTip(tipAnchor);
        return;
      }
      if (tipFollowFocus && tipAnchor && document.activeElement === tipAnchor && tipAnchor.isConnected) {
        tipFollowFocus = false;
        clearTimeout(focusScrollTimer);
        if (tipEl && !tipEl.hidden) positionTip(tipAnchor);
        return;
      }
      clearScrollGuards();
      hideTip();
    });
    if (trackObserver) trackObserver.observe(trackEl);
    root.replaceChildren(topSlot, trackEl, emptySlot, detailSlot);
  }

  function tlPadX(el) {
    if (!el || typeof getComputedStyle !== 'function') return 0;
    try {
      const cs = getComputedStyle(el);
      return (parseFloat(cs?.paddingLeft) || 0) + (parseFloat(cs?.paddingRight) || 0);
    } catch {
      return 0;
    }
  }

  // 只有当前在项目页且时间轴视图未隐藏时才算可见（不改 app.js，由这里守住切离项目页的轮询与小卡）
  const isShown = () => visible && page === 'project' && !$('projectView')?.hidden && !$('view-time')?.hidden;

  // 复用的悬停卡片（挂在 body 上，不挡住正在看的那一条，靠边自动翻侧）
  let tipEl = null;
  function ensureTip() {
    if (tipEl && tipEl.isConnected) return tipEl;
    tipEl = h('div', { class: 'tl-tip', role: 'tooltip', hidden: true });
    document.body.append(tipEl);
    return tipEl;
  }
  function hideTip() {
    tipAnchor = null;
    if (tipEl) tipEl.hidden = true;
  }
  function positionTip(anchor) {
    if (!anchor || !tipEl || tipEl.hidden) return;
    const r = anchor.getBoundingClientRect();
    const vw = (typeof window !== 'undefined' && window.innerWidth) || 1280;
    const vh = (typeof window !== 'undefined' && window.innerHeight) || 800;
    const w = Math.min(300, tipEl.offsetWidth || 260);
    const hgt = tipEl.offsetHeight || 96;
    let left = r.left;
    if (left + w > vw - 12) left = Math.max(12, Math.min(r.right - w, vw - w - 12));
    if (left < 12) left = 12;
    let top = r.top - hgt - 8;
    if (top < 12) top = Math.min(vh - hgt - 12, r.bottom + 8);
    if (top < 12) top = 12;
    tipEl.style.left = Math.round(left) + 'px';
    tipEl.style.top = Math.round(top) + 'px';
  }
  function showTip(anchor, data) {
    if (!anchor || !data) return hideTip();
    const el = ensureTip();
    const lines = [];
    if (data.title) lines.push(h('div', { class: 'tl-tip-t', text: data.title }));
    const meta = [data.who, data.part].filter(Boolean).join(' · ');
    if (meta) lines.push(h('div', { class: 'tl-tip-m', text: meta }));
    if (data.when) lines.push(h('div', { class: 'tl-tip-w', text: data.when }));
    if (data.result) lines.push(h('div', { class: 'tl-tip-r' + (data.bad ? ' is-bad' : data.warn ? ' is-warn' : ''), text: data.result }));
    const stats = [data.tokens, data.tools].filter(Boolean).join(' · ');
    if (stats) lines.push(h('div', { class: 'tl-tip-s', text: stats }));
    if (data.note) lines.push(h('div', { class: 'tl-tip-n', text: data.note }));
    fill(el, lines);
    el.hidden = false;
    tipAnchor = anchor;
    positionTip(anchor);
  }

  function applyHighlight() {
    const hot = hoverTask || sel;
    for (const el of root.querySelectorAll('.tl-bar, .tl-act, .tl-link')) {
      const list = el.dataset.tasks ? el.dataset.tasks.split(',') : el.dataset.task ? [el.dataset.task] : [];
      if (!hot) {
        el.classList.remove('hl', 'dim');
      } else if (list.includes(hot)) {
        el.classList.add('hl');
        el.classList.remove('dim');
      } else {
        el.classList.remove('hl');
        el.classList.add('dim');
      }
    }
  }
  function setHover(taskId, key = null) {
    hoverKey = key;
    const next = taskId || null;
    if (hoverTask === next) return;
    hoverTask = next;
    applyHighlight();
  }

  // 主控那一行：从钩子事件里拼出「工作中」「等你批准」的时间段
  function sessionSpans(events, now) {
    const spans = [];
    let cur = null;
    const close = (t) => {
      if (cur && t > cur.from) spans.push({ ...cur, to: t });
      cur = null;
    };
    for (const e of events) {
      const t = evTime(e);
      const ev = e.event === 'notification' ? (e.waitKind === 'permission' ? 'permission' : 'idle') : e.event;
      if (ev === 'prompt' || ev === 'resume') {
        if (!cur || cur.kind !== 'work') {
          close(t);
          cur = { kind: 'work', from: t };
        }
      } else if (ev === 'permission') {
        close(t);
        cur = { kind: 'wait', from: t };
      } else if (ev === 'stop' || ev === 'end' || ev === 'idle') close(t);
    }
    if (cur) spans.push({ ...cur, to: now, open: true });
    return spans;
  }
  const HOOK_EVENTS = new Set(['prompt', 'resume', 'permission', 'notification', 'stop', 'end', 'idle']);
  function mainSpans(events, from, to, now) {
    const bySession = new Map();
    for (const e of events) {
      if (!HOOK_EVENTS.has(e.event)) continue;
      const key = e.session || '';
      if (!bySession.has(key)) bySession.set(key, []);
      bySession.get(key).push(e);
    }
    const out = [];
    for (const kind of ['work', 'wait']) {
      const list = [...bySession.values()]
        .flatMap((evs) => sessionSpans(evs, now))
        .filter((s) => s.kind === kind)
        .sort((a, b) => a.from - b.from);
      for (const s of list) {
        const last = out.length && out[out.length - 1].kind === kind ? out[out.length - 1] : null;
        if (last && s.from <= last.to) {
          last.to = Math.max(last.to, s.to);
          last.open = last.open || s.open;
        } else out.push({ ...s });
      }
    }
    return out.filter((s) => s.to >= from && s.from <= to);
  }

  // 小时工、秘书没有外派时：按任务图上任务在他们名下「进行中」的那段时间画
  function helperSpans(events, now) {
    const open = new Map();
    const spans = [];
    for (const e of events) {
      if (e.event !== 'task' || !e.taskId) continue;
      const cur = open.get(e.taskId);
      const helping = e.status === 'doing' && isHelperWho(e.who);
      if (cur && (!helping || e.who !== cur.who)) {
        spans.push({ ...cur, to: evTime(e) });
        open.delete(e.taskId);
      }
      if (helping && !open.has(e.taskId)) open.set(e.taskId, { from: evTime(e), who: e.who, taskId: e.taskId, title: e.title });
    }
    for (const s of open.values()) spans.push({ ...s, to: now, open: true });
    return spans;
  }

  // 「你」那一行：项目经理问你的事，从问到处理完
  function askSpans(events, now) {
    const open = new Map();
    const spans = [];
    for (const e of events) {
      if (e.event === 'ask') open.set(e.inbox, { from: evTime(e), title: e.title });
      else if (e.event === 'answered' && open.has(e.inbox)) {
        spans.push({ ...open.get(e.inbox), to: evTime(e) });
        open.delete(e.inbox);
      }
    }
    for (const s of open.values()) spans.push({ ...s, to: now, open: true });
    return spans;
  }

  // 某件任务的所有带时间段（供「看这件任务全程」算起止）
  function taskSpansFor(taskId, partsTasks, now) {
    const spans = [];
    const seen = new Set();
    const entry = partsTasks?.[taskId];
    for (const p of entry?.parts || []) {
      if (!Number.isFinite(p.started)) continue;
      if (p.key === p.jobId) seen.add(p.jobId);
      const end = partLive(p) ? now : Number.isFinite(p.ended) ? p.ended : p.started;
      spans.push({ from: p.started, to: Math.max(p.started, end) });
    }
    const t = T.tasks.find((x) => x.id === taskId);
    if (t) {
      for (const j of taskJobs(t)) {
        if (seen.has(j.id)) continue;
        const st = new Date(j.started).getTime();
        if (!Number.isFinite(st)) continue;
        const waiting = j.status === 'queued' || (j.netRetryAt && j.retrying);
        const end = j.status === 'running' || waiting ? now : new Date(j.ended || j.started).getTime();
        spans.push({ from: st, to: Math.max(st, end) });
      }
    }
    return spans;
  }

  function timeSpanText(from, to, { approx = false, live = false, queued = false, now = Date.now() } = {}) {
    const sameDay = tlDayStart(from) === tlDayStart(to);
    const rangeStr = sameDay ? `${partWhen(from, now)}–${tlHHMM(to)}` : `${partWhen(from, now)} – ${partWhen(to, now)}`;
    const pre = approx ? '约 ' : '';
    if (queued) return `${pre}${rangeStr}（排队中）`;
    const ms = Math.max(0, to - from);
    if (live) return `${pre}${rangeStr}（正在做 · 已耗时 ${partTook(ms)}）`;
    return `${pre}${rangeStr}（${pre}${partTook(ms)}）`;
  }

  function render() {
    const p = currentProject();
    if (!p) {
      hoverTask = null;
      hoverKey = null;
      lastTrackW = 0;
      topSlot = trackEl = emptySlot = detailSlot = null;
      clearScrollGuards();
      hideTip();
      return root.replaceChildren();
    }
    // 重画前记下当前焦点（含所在行）、小卡是否本就打开与悬停的 data-key，并先清旧小卡和悬停态
    const activeEl = document.activeElement;
    const inRoot = !!(activeEl && root.contains(activeEl));
    const prevFocusKey = inRoot ? activeEl.dataset?.key || '' : '';
    const prevFocusRow = inRoot ? activeEl.closest?.('.tl-row')?.dataset?.rowKey || '' : '';
    const wasTipOpen = !!(tipEl && !tipEl.hidden);
    const prevHoverKey = hoverKey;
    hoverTask = null;
    hoverKey = null;
    hideTip();
    ensureShell();

    const now = Date.now();
    const partsCache = loadParts(p.name);
    const partsTasks = partsCache.tasks || {};
    const taskById = new Map(T.tasks.map((t) => [t.id, t]));
    if (sel && !taskById.has(sel) && !partsTasks[sel]) {
      sel = null;
      taskMode = false;
    }
    if (!sel) taskMode = false;

    let win = null;
    if (taskMode && sel) {
      win = tlTaskWindow(taskSpansFor(sel, partsTasks, now), now);
      if (!win) taskMode = false;
    }
    if (!win) win = tlWindow(range, offset, now);
    const [from, to] = win;
    const events = MON.events;

    // 建分工索引：jobId -> { taskId, p, tasks }（共用外派保留第一次出现并汇总关联的全部任务号）
    const partByJob = new Map();
    const allParts = [];
    for (const [taskId, entry] of Object.entries(partsTasks)) {
      for (const seg of entry?.parts || []) {
        allParts.push({ taskId, p: seg });
        if (seg.key === seg.jobId) {
          const hit = partByJob.get(seg.jobId);
          const merged = [taskId, ...(seg.shared || [])].filter(Boolean);
          if (!hit) partByJob.set(seg.jobId, { taskId, p: seg, tasks: [...new Set(merged)] });
          else for (const id of merged) if (!hit.tasks.includes(id)) hit.tasks.push(id);
        }
      }
    }

    const bars = [];
    const mainActs = [];
    const mainActByKey = new Map();
    const linkItems = [];
    const seenJobIds = new Set();
    const rowEngines = new Map(); // rowKey -> Set<engine>
    const extraRoles = new Map(); // 已删除职位：rowKey -> { label, av }
    const noteRow = (rowKey, engine, fallbackName, fallbackAv) => {
      if (!rowKey || rowKey === 'user' || rowKey === 'main') return;
      if (!rowEngines.has(rowKey)) rowEngines.set(rowKey, new Set());
      if (engine) rowEngines.get(rowKey).add(engine);
      if (!roleById(rowKey) && !extraRoles.has(rowKey)) {
        extraRoles.set(rowKey, { label: fallbackName || rowKey, av: fallbackAv || avatar({ name: fallbackName || rowKey }) });
      }
    };

    // 1. S.jobs 里的外派（含跨项目、没挂任务号的），按 jobId 对上分工数据
    const jobsAll = S.jobs.filter((j) => jobIn(j, p.name));
    for (const j of jobsAll) {
      seenJobIds.add(j.id);
      const waiting = j.status === 'queued' || (j.netRetryAt && j.retrying);
      const start = new Date(j.started).getTime();
      const end = j.status === 'running' || waiting ? now : new Date(j.ended || j.started).getTime();
      if (!Number.isFinite(start) || end < from || start > to) continue;
      const away = awayProject(j) ? awayText(j) : '';
      const hit = !away ? partByJob.get(j.id) : null;
      const seg = hit?.p || null;
      const taskId = away ? j.taskId || '' : hit?.taskId || j.taskId || '';
      const r = seatRole(j);
      const rowKey = r?.id || seg?.coveringFor || seg?.who;
      if (!rowKey) continue;
      noteRow(rowKey, j.kind, seg?.coveringName || seg?.name || seatName(j, j.kind));
      const { full, short } = tlBarLabel({ taskId, part: seg, job: j, away, waiting });
      const mustFix = seg?.mustFix ?? j.mustFix ?? null;
      const outcome = seg?.outcome ?? j.outcome ?? null;
      const changes = seg?.changes ?? j.changes?.length ?? null;
      const suggestions = seg?.suggestions ?? j.suggestions ?? 0;
      const tokens = seg?.tokens ?? null;
      const toolCount = seg?.toolCount ?? null;
      const errorCount = seg?.errorCount ?? 0;
      const bad = !!(j.needsHuman || j.status === 'failed' || j.status === 'lost' || seg?.needsHuman);
      const resBits = seg
        ? partResult(seg)
        : [
            mustFix != null ? (mustFix ? `${mustFix} 项必改` : '没有必改项') : '',
            suggestions ? `${suggestions} 条建议` : '',
            changes ? `改了 ${changes} 个文件` : '',
            outcome === 'adopted' ? '已采纳' : outcome === 'discarded' ? '已放弃' : '',
          ].filter(Boolean);
      const taskObj = !away && taskId ? taskById.get(taskId) : null;
      const whoText = seg ? partPerson(seg).name + (seg.coveringName ? `接替${seg.coveringName}` : '') : jobWorkerName(j) + coverSuffix(j);
      const partLabel = seg ? tlTipPart(seg) : waiting ? queueText(j) : jobKindBase(j);
      const when = timeSpanText(start, end, { live: j.status === 'running', queued: waiting, now });
      const titleText = away
        ? `${away}${taskId ? ` · ${taskId}` : ''}${j.title ? ` ${j.title}` : ''}`
        : taskObj
          ? `${taskObj.id} ${taskObj.title}`
          : taskId
            ? `${taskId}${j.title ? ` ${j.title}` : ''}`
            : j.title || full;
      const barTasks = away ? [] : hit?.tasks?.length ? hit.tasks : taskId ? [taskId] : [];
      const bar = {
        key: `job:${j.id}`,
        jobId: j.id,
        row: rowKey,
        from: start,
        to: Math.max(start, end),
        cls: waiting ? 'waitbar open' : j.status === 'running' ? 'running' : bad ? 'bad' : '',
        fullLabel: full,
        shortLabel: short,
        tint: waiting ? 'var(--st-review)' : ENGINE_COLOR[j.kind] || 'var(--ink3)',
        task: away ? null : taskId || null,
        tasks: barTasks,
        job: j,
        badge: tlBarBadge({ mustFix, outcome }),
        tip: {
          title: titleText,
          who: whoText,
          part: partLabel,
          when,
          result: resBits.join(' · '),
          bad,
          warn: !bad && mustFix > 0,
          tokens: tokens > 0 ? `用量 ${tokenText(tokens)}` : '',
          tools: toolCount > 0 ? `工具 ${toolCount} 次${errorCount > 0 ? `（${errorCount} 次出错）` : ''}` : '',
          note: tlSegNote(seg),
        },
      };
      bars.push(bar);
      linkItems.push({
        bar,
        rowKey,
        task: bar.task,
        tasks: barTasks,
        start,
        end: j.status !== 'running' && !waiting && j.ended ? new Date(j.ended).getTime() : null,
      });
    }

    // 2. 分工数据里的老外派（S.jobs 已淘汰的）、项目经理动作（验收/合并/放弃）与自己动手（direct）
    const directKeys = []; // 记下已用分工画的 direct，避免和 helperSpans 重复
    for (const { taskId, p: seg } of allParts) {
      if (seg.key === seg.jobId) {
        if (seenJobIds.has(seg.jobId)) continue;
        seenJobIds.add(seg.jobId);
        const live = partLive(seg);
        const waiting = seg.status === 'queued';
        const start = seg.started;
        const end = live ? now : seg.ended ?? seg.started;
        if (!Number.isFinite(start) || end < from || start > to) continue;
        const rowKey = seg.coveringFor || seg.who;
        if (!rowKey) continue;
        const person = partPerson({ who: rowKey, name: seg.coveringName || seg.name, engine: seg.engine });
        noteRow(rowKey, seg.engine, person.name, avatar(person.av));
        const { full, short } = tlBarLabel({ taskId, part: seg, waiting });
        const bad = partBad(seg);
        const taskObj = taskById.get(taskId);
        const whoText = partPerson(seg).name + (seg.coveringName ? `接替${seg.coveringName}` : '');
        const when = timeSpanText(start, end, { live: live && !waiting, queued: waiting, now });
        const barTasks = partByJob.get(seg.jobId)?.tasks || [taskId, ...(seg.shared || [])].filter(Boolean);
        const bar = {
          key: `part:${seg.key}`,
          jobId: seg.jobId,
          row: rowKey,
          from: start,
          to: Math.max(start, end),
          cls: waiting ? 'waitbar open' : live ? 'running' : bad ? 'bad' : '',
          fullLabel: full,
          shortLabel: short,
          tint: waiting ? 'var(--st-review)' : ENGINE_COLOR[seg.engine] || 'var(--ink3)',
          task: taskId,
          tasks: barTasks,
          job: null,
          badge: tlBarBadge({ mustFix: seg.mustFix, outcome: seg.outcome }),
          tip: {
            title: taskObj ? `${taskObj.id} ${taskObj.title}` : taskId,
            who: whoText,
            part: tlTipPart(seg),
            when,
            result: partResult(seg).join(' · '),
            bad,
            warn: !bad && seg.mustFix > 0,
            tokens: seg.tokens > 0 ? `用量 ${tokenText(seg.tokens)}` : '',
            tools: seg.toolCount > 0 ? `工具 ${seg.toolCount} 次${seg.errorCount > 0 ? `（${seg.errorCount} 次出错）` : ''}` : '',
            note: tlSegNote(seg),
          },
        };
        bars.push(bar);
        linkItems.push({
          bar,
          rowKey,
          task: taskId,
          tasks: barTasks,
          start,
          end: !live && Number.isFinite(seg.ended) ? seg.ended : null,
        });
        continue;
      }

      // 项目经理的动作标记：验收、合并、放弃（共用外派出现在多件任务里时按 seg.key 去重并合并任务号）
      if (seg.who === 'main' && ['check', 'merge', 'discard'].includes(seg.part)) {
        const at = seg.ended ?? seg.started;
        if (!Number.isFinite(at) || at < from || at > to) continue;
        const mergedTasks = [...new Set([taskId, ...(seg.shared || [])].filter(Boolean))];
        const existing = mainActByKey.get(seg.key);
        if (existing) {
          for (const id of mergedTasks) if (!existing.tasks.includes(id)) existing.tasks.push(id);
          const others = existing.tasks.filter((id) => id !== existing.task);
          if (others.length) existing.tip.note = `和 ${others.join('、')} 一起`;
          continue;
        }
        const ok = seg.part === 'check' ? seg.status === 'done' : seg.part === 'merge' && !seg.unchecked;
        const warn = seg.part === 'merge' && !!seg.unchecked;
        const bad = (seg.part === 'check' && seg.status !== 'done') || seg.part === 'discard';
        const text = tlActionText(taskId, seg);
        const taskObj = taskById.get(taskId);
        const others = mergedTasks.filter((id) => id !== taskId);
        const act = {
          key: `act:${seg.key}`,
          at,
          task: taskId,
          tasks: mergedTasks,
          part: seg.part,
          cls: bad ? 'is-bad' : warn ? 'is-warn' : ok ? 'is-ok' : '',
          text,
          tip: {
            title: taskObj ? `${taskObj.id} ${taskObj.title}` : taskId,
            who: pmName(),
            part: PART_TEXT[seg.part] || seg.part,
            when: partWhen(at, now),
            result: partResult(seg).join(' · ') || (seg.part === 'merge' ? '已合并' : seg.part === 'discard' ? '已放弃' : ''),
            bad,
            warn,
            note: others.length ? `和 ${others.join('、')} 一起` : '',
          },
        };
        mainActByKey.set(seg.key, act);
        mainActs.push(act);
        continue;
      }

      // 自己动手的段（part 是 direct）：照 helperSpans 的画法，时间前写「约」
      if (seg.part === 'direct') {
        const start = seg.started;
        const live = partLive(seg);
        const end = live ? now : seg.ended ?? seg.started;
        if (!Number.isFinite(start) || end < from || start > to) continue;
        const asRole = roleForWho(seg.as);
        const rowKey = isHelperWho(seg.as) ? asRole?.id || seg.as : 'main';
        if (rowKey !== 'main') noteRow(rowKey, seg.engine || asRole?.engine, seg.asName || asRole?.name);
        directKeys.push({ taskId, rowKey, from: start, to: end });
        const taskObj = taskById.get(taskId);
        const titleShort = taskObj ? firstLine(taskObj.title || '', 24) : '';
        const asWho = seg.asName || (rowKey === 'main' ? pmName() : asRole?.name || '');
        const when = timeSpanText(start, end, { approx: true, live, now });
        bars.push({
          key: `direct:${seg.key}`,
          row: rowKey,
          from: start,
          to: Math.max(start, end),
          cls: 'directbar' + (live ? ' running' : ''),
          fullLabel: `${taskId} ${titleShort || PART_TEXT.direct}`,
          shortLabel: taskId,
          tint: 'var(--claude)',
          task: taskId,
          job: null,
          badge: null,
          tip: {
            title: taskObj ? `${taskObj.id} ${taskObj.title}` : taskId,
            who: asWho,
            part: PART_TEXT.direct,
            when,
            note: APPROX_NOTE,
          },
        });
      }
    }

    // 3. 项目经理对话「工作中」「等你批准」条
    for (const s of mainSpans(events, from, to, now)) {
      const lbl = s.kind === 'wait' ? '等你批准' : '工作中';
      bars.push({
        key: `main:${s.kind}:${s.from}`,
        row: 'main',
        from: s.from,
        to: s.to,
        cls: s.kind === 'wait' ? 'waitbar' : 'mainbar' + (s.open ? ' running' : ''),
        fullLabel: lbl,
        shortLabel: '',
        tint: s.kind === 'wait' ? 'var(--st-review)' : 'var(--claude)',
        task: null,
        job: null,
        badge: null,
        tip: {
          title: lbl,
          who: pmName(),
          when: timeSpanText(s.from, s.to, { live: s.open, now }),
        },
      });
    }

    // 4. 小时工/秘书 helperSpans（旧后台或分工里未覆盖的）
    const helpers = helperSpans(events, now).filter((s) => s.to >= from && s.from <= to);
    for (const s of helpers) {
      const rowKey = roleForWho(s.who)?.id;
      if (!rowKey) continue;
      if (directKeys.some((d) => d.taskId === s.taskId && d.rowKey === rowKey && Math.abs(d.from - s.from) < 60000)) continue;
      noteRow(rowKey, roleForWho(s.who)?.engine);
      const taskObj = taskById.get(s.taskId);
      const titleText = taskObj ? `${taskObj.id} ${taskObj.title}` : `${s.taskId} ${s.title || ''}`.trim();
      bars.push({
        key: `helper:${s.taskId}:${s.from}`,
        row: rowKey,
        from: s.from,
        to: s.to,
        cls: s.open ? 'running' : '',
        fullLabel: `${s.taskId} ${firstLine(s.title || taskObj?.title || '', 24)}`,
        shortLabel: s.taskId,
        tint: 'var(--claude)',
        task: s.taskId,
        job: null,
        badge: null,
        tip: {
          title: titleText,
          who: whoLabel(s.who),
          part: PART_TEXT.direct,
          when: timeSpanText(s.from, s.to, { approx: true, live: s.open, now }),
          note: APPROX_NOTE,
        },
      });
    }

    // 5. 「你」那一行：等你处理的条 + 消息点
    for (const s of askSpans(events, now).filter((x) => x.to >= from && x.from <= to)) {
      const lbl = `${s.open ? '待处理：' : ''}${firstLine(s.title || '', 30)}`;
      bars.push({
        key: `ask:${s.from}:${s.title || ''}`,
        row: 'user',
        from: s.from,
        to: s.to,
        cls: 'waitbar' + (s.open ? ' open' : ''),
        fullLabel: lbl,
        shortLabel: '',
        tint: 'var(--st-review)',
        task: null,
        job: null,
        badge: null,
        tip: {
          title: s.title || '待处理',
          who: '你',
          part: s.open ? '待处理' : '已处理',
          when: timeSpanText(s.from, s.to, { live: s.open, now }),
        },
      });
    }
    const rawMarks = [];
    for (const e of events) {
      const t = evTime(e);
      if (e.event === 'prompt' && t >= from && t <= to) rawMarks.push({ at: t, title: `${tlHHMM(t)} 你发了消息` });
    }

    // 6. 组装各行：你、项目经理、职位表里有活的职位、老任务里已删掉的职位
    const main = mainRole();
    const rows = [
      { key: 'user', label: '你', sub: '拍板、回复', av: avatar('user') },
      { key: 'main', label: pmName(), sub: '派活、验收', av: avatar(main) },
    ];
    let labelWidth = 132;
    for (const r of S.roles) {
      const engines = rowEngines.get(r.id);
      if (!engines) continue;
      if (engines.size > 1) labelWidth = Math.max(labelWidth, engines.size === 2 ? 196 : 240);
      rows.push({ key: r.id, label: r.name, sub: [...engines].sort(byEngine).map(engineText).join('、'), av: avatar(r) });
    }
    for (const [key, info] of extraRoles) {
      const engines = rowEngines.get(key) || new Set();
      rows.push({ key, label: info.label, sub: [...engines].sort(byEngine).map(engineText).join('、'), av: info.av });
    }

    // 7. 计算换算（时间 ↔ 横坐标，含折缝）：扣除 #timeBody 左右 padding 与边框，窄窗判断对齐 #projectView
    if (!trackEl.hidden) {
      savedScrollLeft = Number(trackEl.scrollLeft) || 0;
      savedScrollTop = Number(trackEl.scrollTop) || 0;
    }
    const hostW = root.clientWidth || root.offsetWidth || root.getBoundingClientRect?.().width || 800;
    lastHostW = hostW;
    const padX = tlPadX(root);
    const rootInner = Math.max(200, hostW - padX - 2);
    const liveTrackW = !trackEl.hidden && trackEl.clientWidth > 0 ? trackEl.clientWidth : 0;
    const innerW = liveTrackW > 0 ? Math.min(liveTrackW, rootInner) : rootInner;
    const projW = $('projectView')?.clientWidth || hostW;
    const effLabelW = projW <= 600 ? Math.min(labelWidth, 112) : labelWidth;
    const availW = Math.max(260, innerW - effLabelW);
    const activitySpans = [
      ...bars.map((b) => ({ from: b.from, to: b.to })),
      ...mainActs.map((a) => ({ from: a.at, to: a.at })),
      ...rawMarks.map((m) => ({ from: m.at, to: m.at })),
    ];
    const isHour = !taskMode && range === 'hour';
    const showNow = now >= from && now <= to;
    const scale = tlScale(from, to, activitySpans, {
      availW,
      hourPx: isHour ? 0 : TL_HOUR_PX,
      collapse: !isHour && to - from > 2 * 3600e3,
      now: !taskMode && offset === 0 ? now : NaN,
    });
    const ticks = tlTicks(scale, showNow ? now : NaN);
    const markGroups = tlGroupMarks(rawMarks, scale.toX, TL_MARK_GAP_PX);

    // 8. 每行分小道（packLanes）并计算行顶与行高
    const packedRows = [];
    const barLane = new Map();
    const rowGeo = new Map();
    let yAcc = 0;
    for (const r of rows) {
      const rowBars = bars.filter((b) => b.row === r.key);
      const packed = packLanes(rowBars, TL_MAX_LANES);
      const height = tlRowHeight(packed.lanes, packed.overflow.length > 0);
      rowGeo.set(r.key, { top: yAcc, height, lanes: packed.lanes });
      for (const item of packed.placed) barLane.set(item.bar, item.lane);
      packedRows.push({ row: r, packed, height });
      yAcc += height;
    }

    // 9. 拼装时间轴 DOM
    const nowX = showNow ? scale.toX(now) : 0;
    const nowTagX = showNow ? tlNowTagX(nowX, scale.totalW) : 0;
    const px = (n) => `${Math.round(n * 10) / 10}px`;

    const axisRow = h(
      'div',
      { class: 'tl-axis-row' },
      h('div', { class: 'tl-corner', 'aria-hidden': 'true' }),
      h(
        'div',
        { class: 'tl-axis' },
        ticks.filter((t) => t.showLabel).map((t) => h('span', { style: { left: px(t.x) }, text: t.label })),
        scale.gaps.map((g) => h('span', { class: 'tl-gap-head', style: { left: px(g.x0), width: px(g.w) }, title: g.label, text: g.display || g.label })),
        showNow ? h('span', { class: 'nowtag', style: { left: px(nowTagX) }, text: `现在 ${tlHHMM(now)}` }) : null,
      ),
    );

    const grid = ticks.map((t) => h('span', { class: 'tl-grid', style: { left: px(t.x) } }));
    const gapCols = scale.gaps.map((g) => h('span', { class: 'tl-gap-col', style: { left: px(g.x0), width: px(g.w) }, 'aria-hidden': 'true' }));

    // 派出（实线）和返回（虚线）的竖线：接到对应小道的中心
    const mainGeo = rowGeo.get('main');
    const mainCenterY = mainGeo ? mainGeo.top + tlLaneCenter(0) : 0;
    const links = [];
    for (const lk of linkItems) {
      const geo = rowGeo.get(lk.rowKey);
      const lane = barLane.get(lk.bar);
      if (!geo || lane == null || !mainGeo) continue;
      const workerY = geo.top + tlLaneCenter(lane);
      const topY = Math.min(mainCenterY, workerY);
      const hY = Math.abs(workerY - mainCenterY);
      const taskAttr = lk.task || '';
      const tasksAttr = (lk.tasks || []).join(',');
      if (lk.start >= from && lk.start <= to) {
        links.push(h('span', { class: 'tl-link', 'data-task': taskAttr, 'data-tasks': tasksAttr, style: { left: px(scale.toX(lk.start)), top: px(topY), height: px(hY) } }));
      }
      if (lk.end != null && lk.end >= from && lk.end <= to) {
        links.push(h('span', { class: 'tl-link back', 'data-task': taskAttr, 'data-tasks': tasksAttr, style: { left: px(scale.toX(lk.end)), top: px(topY), height: px(hY) } }));
      }
    }

    const tipByKey = new Map(); // data-key -> { el, task, tip }
    const rowFocusLists = []; // 每行按时间排好的可聚焦元素列表（供左右/上下方向键移动）

    const setRowTabStop = (rowKey, list, target) => {
      for (const el of list) el.setAttribute('tabindex', el === target ? '0' : '-1');
      if (target?.dataset?.key) rowFocusKey.set(rowKey, target.dataset.key);
    };

    const bindInteractive = (el, { key, rowKey, rowList, task, tip, onActivate }) => {
      if (key && tip) tipByKey.set(key, { el, task, tip });
      el.addEventListener('mouseenter', () => {
        setHover(task, key || null);
        if (tip) showTip(el, tip);
      });
      el.addEventListener('mouseleave', () => {
        setHover(null, null);
        hideTip();
      });
      el.addEventListener('focus', () => {
        if (rowList) setRowTabStop(rowKey, rowList, el);
        if (task) setHover(task, hoverKey);
        if (tip && !focusSilentTip) showTip(el, tip);
      });
      el.addEventListener('blur', () => {
        if (task && !hoverKey) setHover(null, null);
        if (!hoverKey) hideTip();
      });
      el.addEventListener('keydown', (e) => {
        if (rowList && (e.key === 'ArrowLeft' || e.key === 'ArrowRight' || e.key === 'Home' || e.key === 'End')) {
          e.preventDefault();
          const cur = rowList.indexOf(el);
          const nextIdx =
            e.key === 'Home'
              ? 0
              : e.key === 'End'
                ? rowList.length - 1
                : Math.max(0, Math.min(rowList.length - 1, cur + (e.key === 'ArrowLeft' ? -1 : 1)));
          const next = rowList[nextIdx];
          if (next && next !== el) {
            setRowTabStop(rowKey, rowList, next);
            armFocusScroll();
            next.focus();
          }
          return;
        }
        if (rowList && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) {
          const ri = rowFocusLists.findIndex((x) => x.list === rowList);
          const step = e.key === 'ArrowUp' ? -1 : 1;
          for (let j = ri + step; j >= 0 && j < rowFocusLists.length; j += step) {
            const targetList = rowFocusLists[j].list;
            if (!targetList.length) continue;
            e.preventDefault();
            const pick = targetList.find((x) => x.getAttribute('tabindex') === '0') || targetList[0];
            armFocusScroll();
            pick.focus();
            return;
          }
          return;
        }
        if (onActivate && (e.key === 'Enter' || e.key === ' ')) {
          e.preventDefault();
          onActivate();
        } else if (e.key === 'Escape') {
          hideTip();
        }
      });
      if (onActivate) el.addEventListener('click', onActivate);
      return el;
    };

    const rowEls = packedRows.map(({ row: r, packed, height }) => {
      const focusEntries = []; // { x, order, el }
      const rowList = [];

      const barEls = packed.placed.map(({ bar: b, lane }) => {
        const x0 = scale.toX(Math.max(from, b.from));
        const rawW = scale.widthOf(b.from, b.to);
        const barW = Math.max(6, rawW - 2);
        const showBadge = b.badge && barW >= b.badge.w + 14;
        const shownText = tlFitLabel(b.fullLabel, b.shortLabel, barW, showBadge ? b.badge.w : 0);
        const fallbackTitle = [b.fullLabel, b.tip?.when, b.tip?.result].filter(Boolean).join('\n');
        const clickable = !!(b.task || b.job);
        const badgeEl = !showBadge
          ? null
          : b.badge.kind === 'warn'
            ? h('span', { class: 'tl-badge-num', 'aria-hidden': 'true', text: b.badge.text })
            : h('i', { class: `pl-mk is-${b.badge.kind} tl-badge`, 'aria-hidden': 'true' });
        const el = h(
          'div',
          {
            class: `tl-bar ${b.cls}${clickable ? '' : ' static'}`,
            'data-task': b.task || '',
            'data-tasks': (b.tasks || (b.task ? [b.task] : [])).join(','),
            'data-key': b.key,
            tabindex: '-1',
            role: clickable ? 'button' : 'note',
            'aria-label': [b.fullLabel, b.tip?.who, b.tip?.when, b.tip?.result].filter(Boolean).join('，'),
            title: fallbackTitle,
            style: { left: px(x0), top: px(tlLaneTop(lane)), width: px(barW), '--tint': b.tint },
          },
          shownText ? h('span', { class: 'tl-bar-txt', text: shownText }) : null,
          badgeEl,
        );
        focusEntries.push({ x: x0, order: lane, el });
        const hoverTid = sel && b.tasks?.includes(sel) ? sel : b.task;
        return bindInteractive(el, {
          key: b.key,
          rowKey: r.key,
          rowList,
          task: hoverTid,
          tip: b.tip,
          onActivate: clickable ? () => (b.task ? choose(b.task) : openJob(b.job.id)) : null,
        });
      });

      // 超过 3 条小道的溢出标记：「还有 N 段」
      const overTop = TL_ROW_PAD + packed.lanes * (TL_BAR_H + TL_LANE_GAP);
      const overEls = packed.overflow.map((g) => {
        const x0 = scale.toX(Math.max(from, g.from));
        const first = g.bars.find((b) => b.task) || g.bars[0];
        const label = `还有 ${g.count} 段`;
        const key = `more:${r.key}:${g.from}`;
        const el = h('button', {
          class: 'tl-more',
          type: 'button',
          'data-key': key,
          tabindex: '-1',
          style: { left: px(x0), top: px(overTop) },
          title: g.bars.map((b) => b.fullLabel).join('\n'),
          'aria-label': `${r.label}${label}，点击查看第一项`,
          text: label,
        });
        focusEntries.push({ x: x0, order: 10, el });
        return bindInteractive(el, {
          key,
          rowKey: r.key,
          rowList,
          task: first?.task || null,
          tip: null,
          onActivate: () => (first?.task ? choose(first.task) : first?.job ? openJob(first.job.id) : null),
        });
      });

      // 项目经理行叠加的动作小标记：验收、合并、放弃
      let actEls = [];
      if (r.key === 'main' && mainActs.length) {
        const sortedActs = [...mainActs].sort((a, b) => a.at - b.at);
        let prevX = -999;
        let stack = 0;
        actEls = sortedActs.map((a) => {
          const x = scale.toX(a.at);
          if (Math.abs(x - prevX) < 12) stack = (stack + 1) % 3;
          else stack = 0;
          prevX = x;
          const topOffset = 15 + stack * 6;
          const mark =
            a.part === 'merge'
              ? h('span', { class: 'tl-act-dot' })
              : h('i', { class: `pl-mk ${a.cls || 'is-ok'}`, 'aria-hidden': 'true' });
          const el = h(
            'button',
            {
              class: `tl-act is-${a.part} ${a.cls}`,
              type: 'button',
              'data-key': a.key,
              'data-task': a.task || '',
              'data-tasks': (a.tasks || (a.task ? [a.task] : [])).join(','),
              tabindex: '-1',
              'aria-label': a.text,
              title: a.text,
              style: { left: px(x), top: px(topOffset) },
            },
            mark,
          );
          focusEntries.push({ x, order: 5 + stack, el });
          const hoverActTid = sel && a.tasks?.includes(sel) ? sel : a.task;
          return bindInteractive(el, {
            key: a.key,
            rowKey: r.key,
            rowList,
            task: hoverActTid,
            tip: a.tip,
            onActivate: () => (a.task ? choose(a.task) : null),
          });
        });
      }

      // 「你」一行合并后的消息点
      let markEls = [];
      if (r.key === 'user' && markGroups.length) {
        markEls = markGroups.map((g) => {
          const key = `mark:${g.from}`;
          const el = h('span', {
            class: 'tl-mark' + (g.count > 1 ? ' multi' : ''),
            'data-key': key,
            tabindex: '-1',
            role: 'img',
            'aria-label': g.title,
            title: g.title,
            style: { left: px(g.x) },
            text: g.count > 1 ? String(g.count) : '',
          });
          focusEntries.push({ x: g.x, order: 4, el });
          return bindInteractive(el, {
            key,
            rowKey: r.key,
            rowList,
            task: null,
            tip: { title: g.title, who: '你' },
          });
        });
      }

      // roving tabindex：每行按时间排好序，只留 1 个元素为 tabindex="0"
      focusEntries.sort((a, b) => a.x - b.x || a.order - b.order);
      for (const e of focusEntries) rowList.push(e.el);
      if (rowList.length) {
        const keep = rowFocusKey.get(r.key);
        const first = (keep && rowList.find((el) => el.dataset.key === keep)) || rowList[0];
        setRowTabStop(r.key, rowList, first);
      }
      rowFocusLists.push({ rowKey: r.key, list: rowList });

      return h(
        'div',
        { class: 'tl-row', 'data-row-key': r.key, style: { height: height + 'px' } },
        h('div', { class: 'tl-lab' }, r.av, h('div', {}, h('b', { text: r.label }), h('small', { text: r.sub }))),
        h('div', { class: 'tl-lane' }, barEls, overEls, actEls, markEls),
      );
    });

    const wrap = h(
      'div',
      { class: 'tl', style: { '--tl-label-raw': labelWidth + 'px', '--tl-w': px(scale.totalW) } },
      axisRow,
      h(
        'div',
        { class: 'tl-body' },
        h(
          'div',
          { class: 'tl-grids' },
          grid,
          gapCols,
          showNow ? h('span', { class: 'tl-now', style: { left: px(nowX) } }) : null,
          h('div', { class: 'tl-links' }, links),
        ),
        rowEls,
      ),
    );

    const winLabel = tlWindowLabel(range, offset, from, to, now, taskMode);
    const hasActivity = activitySpans.length > 0;
    const canTaskFull = !!sel && taskSpansFor(sel, partsTasks, now).length > 0;
    const topBar = h(
      'div',
      { class: 'tl-bar-top' },
      h(
        'div',
        { class: 'seg tiny' },
        Object.entries(TL_RANGES).map(([k, v]) =>
          h('button', {
            type: 'button',
            class: !taskMode && k === range ? 'on' : '',
            'data-range': k,
            'data-key': `ctl:range:${k}`,
            text: v.label,
            onclick: () => setRange(k),
          }),
        ),
      ),
      h(
        'div',
        { class: 'tl-nav' },
        h('button', {
          type: 'button',
          class: 'btn small tl-step',
          'data-key': 'ctl:prev',
          'aria-label': '往前翻一屏',
          title: '往前翻一屏',
          text: '◀',
          onclick: () => stepPage(-1),
        }),
        h('button', {
          type: 'button',
          class: 'btn small tl-step',
          'data-key': 'ctl:next',
          'aria-label': '往后翻一屏',
          title: '往后翻一屏',
          disabled: !taskMode && offset >= 0,
          text: '▶',
          onclick: () => stepPage(1),
        }),
        offset < 0 || taskMode
          ? h('button', { type: 'button', class: 'btn small', 'data-key': 'ctl:now', text: '回到现在', onclick: backNow })
          : null,
      ),
      winLabel ? h('span', { class: 'tl-period', text: winLabel }) : null,
      sel
        ? h('button', {
            type: 'button',
            class: 'btn small' + (taskMode ? ' primary' : ''),
            'data-key': 'ctl:task',
            'aria-pressed': String(taskMode),
            disabled: !canTaskFull,
            title: canTaskFull ? '查看这件任务从开始到结束的全程' : '这件任务还没有时间记录',
            text: '看这件任务全程',
            onclick: toggleTaskMode,
          })
        : null,
      h('span', { class: 'tl-hint', text: '点击任意一段，查看分工与进程。' }),
    );

    const emptyEl = !hasActivity
      ? (range === 'hour' || range === '3h') && offset === 0 && !taskMode
        ? h('div', { class: 'hud-empty tl-empty' }, `最近 ${TL_RANGES[range].label}暂无动态，可切换到`, h('button', { class: 'link', type: 'button', text: '「今天」', onclick: () => setRange('today') }), '查看。')
        : h('div', { class: 'hud-empty tl-empty', text: offset < 0 ? '这段时间暂无动态' : '今天暂无动态，开始对话或派发任务后会在这里记录' })
      : null;

    // 原地更新四个槽位：复用同一个 .tl-track 节点，不打断滚动条拖拽、也不产生虚假的 0 -> savedScrollLeft 跳变
    fill(topSlot, topBar);
    if (hasActivity) {
      trackEl.hidden = false;
      trackEl.replaceChildren(wrap);
      emptySlot.hidden = true;
      emptySlot.replaceChildren();
    } else {
      trackEl.hidden = true;
      trackEl.replaceChildren();
      emptySlot.hidden = false;
      fill(emptySlot, emptyEl);
      scrolledKey = '';
    }
    lastTrackW = hasActivity ? liveTrackW || innerW : 0;
    fill(detailSlot, detail(partsTasks));

    // 滚动定位：仅在真正切换窗口（scrolledKey 变化）时程序化设 scrollLeft/scrollTop，自动刷新保持浏览器原生滚动位置
    const nextKey = `${p.name}|${range}|${offset}|${taskMode ? sel : ''}`;
    if (hasActivity && scrolledKey !== nextKey) {
      scrolledKey = nextKey;
      const targetLeft = !taskMode && offset === 0 && showNow && scale.totalW > availW ? Math.max(0, Math.ceil(scale.totalW - availW)) : 0;
      const curLeft = Number(trackEl.scrollLeft) || 0;
      const curTop = Number(trackEl.scrollTop) || 0;
      trackEl.scrollLeft = targetLeft;
      trackEl.scrollTop = 0;
      const afterLeft = Number(trackEl.scrollLeft) || 0;
      const afterTop = Number(trackEl.scrollTop) || 0;
      savedScrollLeft = afterLeft;
      savedScrollTop = afterTop;
      if (afterLeft !== curLeft || afterTop !== curTop) armProgScroll(afterLeft);
    }

    // 恢复键盘焦点（原元素消失或变禁用时回退到同行停靠点或 ctl:prev；按 Esc 关过小卡时不重弹）
    if (prevFocusKey) {
      const findByKey = (k) => [...root.querySelectorAll('[data-key]')].find((el) => el.dataset.key === k) || null;
      let target = findByKey(prevFocusKey);
      const sameTarget = !!(target && !target.disabled);
      if (!sameTarget) {
        if (prevFocusKey.startsWith('ctl:')) target = findByKey('ctl:prev');
        else if (prevFocusRow) {
          const rowEl = [...root.querySelectorAll('.tl-row')].find((el) => el.dataset.rowKey === prevFocusRow);
          target = rowEl?.querySelector('[tabindex="0"]') || trackEl?.querySelector('[tabindex="0"]') || findByKey('ctl:prev');
        } else target = null;
      }
      if (target && !target.disabled) {
        const silent = !sameTarget || !wasTipOpen;
        focusSilentTip = silent;
        target.focus({ preventScroll: true });
        focusSilentTip = false;
      }
    }
    if (prevHoverKey && tipByKey.has(prevHoverKey)) {
      const hit = tipByKey.get(prevHoverKey);
      if (hit.el.matches?.(':hover')) {
        hoverKey = prevHoverKey;
        hoverTask = hit.task || null;
        if (wasTipOpen) showTip(hit.el, hit.tip);
      }
    }
    applyHighlight();
  }

  function computeSig(p, parts) {
    const now = Date.now();
    const liveWin = !taskMode && offset === 0;
    let from = 0;
    let to = Infinity;
    if (!liveWin) {
      const win = taskMode && sel ? tlTaskWindow(taskSpansFor(sel, parts?.tasks || {}, now), now) : null;
      [from, to] = win || tlWindow(range, offset, now);
    }
    // 看历史或已选任务全程时忽略窗口外的无关新事件，避免无故重画；没选中任务时下面看「最近动态」，照旧跟着最新事件走
    const evs = liveWin || !sel ? MON.events : MON.events.filter((e) => (sel && e.taskId === sel) || (evTime(e) >= from && evTime(e) <= to));
    const jobs = S.jobs.filter((j) => {
      if (!jobIn(j, p?.name)) return false;
      if (liveWin) return true;
      if (sel && j.taskId === sel) return true;
      const st = new Date(j.started).getTime();
      const ed = j.ended ? new Date(j.ended).getTime() : now;
      return ed >= from && st <= to;
    });
    return JSON.stringify([
      p?.name,
      T.tasks,
      S.roles.map((r) => [r.id, r.name, r.faceUrl, r.crop?.face, r.color]),
      jobs.map((j) => [j.id, j.fromProject, j.status, j.ended, j.mustFix, j.outcome, j.queueReason, j.statusNote, jobCardSig(j)]),
      evs.length,
      evs[evs.length - 1]?.t,
      sel,
      range,
      offset,
      taskMode,
      parts?.stamp || 0,
    ]);
  }
  function paintNow() {
    const p = currentProject();
    sig = computeSig(p, p ? loadParts(p.name) : null);
    lastPaint = Date.now();
    keepFold(root, render);
  }

  function setRange(k) {
    range = TL_RANGES[k] ? k : 'hour';
    offset = 0;
    taskMode = false;
    localStorage.setItem('zk.timeRange', range);
    hideTip();
    paintNow();
  }

  function stepPage(delta) {
    if (taskMode) {
      taskMode = false;
      offset = delta < 0 ? -1 : 0;
    } else {
      offset = Math.min(0, offset + delta);
    }
    hideTip();
    paintNow();
  }

  function backNow() {
    offset = 0;
    taskMode = false;
    hideTip();
    paintNow();
  }

  function toggleTaskMode() {
    if (!sel) return;
    taskMode = !taskMode;
    hideTip();
    paintNow();
  }

  function choose(id) {
    sel = id;
    if (!id) taskMode = false;
    monSelect(id);
    hideTip();
    paintNow();
  }

  // 下面：选中的那件任务的分工、进程和动态；没选中照旧是「最近动态」
  function detail(partsTasks) {
    const t = sel && T.tasks.find((x) => x.id === sel);
    if (!t) {
      return h(
        'div',
        { class: 'tl-detail' },
        h(
          'div',
          { class: 'box2' },
          h('div', { class: 'col-h' }, h('span', { text: '最近动态' }), h('button', { class: 'link', type: 'button', text: '全部动态', onclick: openFeedPanel })),
          feedList(feedItems(MON.events, 8)),
        ),
      );
    }
    const jobs = taskJobs(t);
    const partStarts = (partsTasks?.[t.id]?.parts || []).map((p) => p.started).filter(Number.isFinite);
    const jobStart = jobs[0] ? new Date(jobs[0].started).getTime() : NaN;
    const first = [jobStart, ...partStarts].filter(Number.isFinite).sort((a, b) => a - b)[0] ?? null;
    return h(
      'div',
      { class: 'tl-detail' },
      h(
        'div',
        { class: 'box2' },
        h('div', { class: 'mp-head' }, h('h3', {}, h('span', { class: 'id', text: t.id + ' ' }), t.title), h('button', { class: 'btn small', type: 'button', text: '取消选中', onclick: () => choose(null) })),
        h(
          'div',
          { class: 'mp-meta' },
          whoAvatar(t.who),
          h('span', { text: whoLabel(t.who) }),
          h('span', { class: `st-chip st-${t.status}`, text: TASK_ST[t.status] }),
          freezeTag(t),
          first != null ? h('span', { text: t.status === 'done' ? `从派发到完成 ${dur(new Date(first).toISOString(), t.updated)}` : `从派发至今 ${dur(new Date(first).toISOString())}` }) : null,
        ),
        partsBox(t),
        h('div', { class: 'block-title', style: { marginTop: '10px' }, text: '进程' }),
        processView(t),
      ),
      h(
        'div',
        { class: 'box2' },
        h('div', { class: 'col-h' }, h('span', { text: '该任务的动态' })),
        feedList(feedItems(MON.events.filter((e) => e.taskId === t.id && !awayProject(e)), 12), { empty: '该任务暂无动态' }),
      ),
    );
  }

  async function update() {
    if (!isShown()) {
      hoverTask = null;
      hoverKey = null;
      hideTip();
      return;
    }
    await loadFeed();
    if (!isShown()) {
      hoverTask = null;
      hoverKey = null;
      hideTip();
      return;
    }
    const p = currentProject();
    const parts = p ? loadParts(p.name) : null;
    if (parts?.reading && !parts.loaded) await Promise.race([parts.reading, new Promise((r) => setTimeout(r, 600))]);
    if (parts?.reading && partsWait !== parts.reading) {
      const stamp = parts.stamp;
      partsWait = parts.reading;
      parts.reading.then(() => {
        if (!isShown()) {
          hoverTask = null;
          hoverKey = null;
          hideTip();
          return;
        }
        if (parts.stamp !== stamp) update();
      });
    }
    if (!isShown()) {
      hoverTask = null;
      hoverKey = null;
      hideTip();
      return;
    }
    const s = computeSig(p, parts);
    // 正在看当前窗口时，跑着的条每 15 秒跟着时间变长；翻看以前不无故重画
    const liveTick = !taskMode && offset === 0 && Date.now() - lastPaint > 15000;
    if (s !== sig || liveTick) {
      sig = s;
      lastPaint = Date.now();
      keepFold(root, render);
    } else if (sel) {
      refreshParts(root);
    }
    if (MON.panel) renderMonPanel();
  }

  if (typeof ResizeObserver === 'function' && root) {
    const onResize = () => {
      if (!isShown()) {
        hoverTask = null;
        hoverKey = null;
        hideTip();
        return;
      }
      const w = root.clientWidth || root.offsetWidth || 0;
      const tw = trackEl && !trackEl.hidden ? trackEl.clientWidth || 0 : 0;
      if ((w && w !== lastHostW) || (tw && tw !== lastTrackW)) {
        lastHostW = w || lastHostW;
        lastTrackW = tw;
        paintNow();
      }
    };
    trackObserver = new ResizeObserver(onResize);
    trackObserver.observe(root);
  }

  views.time = {
    active: (project, id) => isShown() && !!project && current === project && T.project === project && (!id || sel === id),
    show() {
      visible = true;
      sel = MON.sel || sel;
      sig = '';
      update();
    },
    hide() {
      visible = false;
      hoverTask = null;
      hoverKey = null;
      clearScrollGuards();
      hideTip();
    },
    reset() {
      sel = null;
      offset = 0;
      taskMode = false;
      hoverTask = null;
      hoverKey = null;
      scrolledKey = '';
      savedScrollLeft = 0;
      savedScrollTop = 0;
      lastTrackW = 0;
      rowFocusKey.clear();
      sig = '';
      clearScrollGuards();
      hideTip();
    },
    update,
    selected(id) {
      sel = id;
      if (!id) taskMode = false;
    },
  };
})();
