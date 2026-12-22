'use strict';
// 任务图的第三个视图：「分工表」。
// 一眼看清一批任务里每个人各干了哪一部分。复用 monitor.js 的 loadParts / PART_TEXT / partsText / partRowState / partStateEl 等，
// 复用 flow.js 的 doneDayKey / doneDayLabel。上半部分是不碰页面的纯函数（window.zkPartsTable），测试直接调；
// 下半部分管 DOM 绘制、局部保活（滚动位置、展开状态、筛选、键盘焦点）、悬停浮层和方向键导航（window.partsTable）。

(() => {
  const DONE_PAGE = 20;
  const MAX_CELL_LINES = 3;
  const INSTANT_PARTS = new Set(['merge', 'discard', 'accept']);

  const hasTaskWork = (entry) => !!((entry?.parts && entry.parts.length) || (entry?.people && entry.people.length));
  const personInTask = (entry, who) =>
    !!who && (!!entry?.parts?.some((p) => p.who === who) || !!entry?.people?.some((x) => x.who === who));

  const readGroupOpen = (openGroups, key, fallback) => {
    if (!openGroups) return fallback;
    if (typeof openGroups.get === 'function') return openGroups.has(key) ? !!openGroups.get(key) : fallback;
    if (typeof openGroups.has === 'function') return openGroups.has(key) ? true : fallback;
    if (typeof openGroups === 'object' && Object.hasOwn(openGroups, key)) return !!openGroups[key];
    return fallback;
  };
  const readDayLimit = (dayLimits, key, donePage) => {
    const raw =
      !dayLimits ? 0 : typeof dayLimits.get === 'function' ? dayLimits.get(key) : dayLimits[key];
    const n = Number(raw);
    return Number.isFinite(n) && n > 0 ? n : donePage;
  };

  // 列顺序：项目经理第一列，然后按职位表顺序，已删职位按出场顺序，你，小时工最后
  function colOrder(whoList, roles = [], seenOrder = []) {
    const set = new Set(whoList);
    if (!set.size) return [];
    const out = [];
    const push = (w) => {
      if (set.has(w) && !out.includes(w)) out.push(w);
    };
    push('main');
    for (const r of roles || []) {
      if (!r || !r.id || r.main || r.id === 'temp' || r.id === 'user') continue;
      push(r.id);
    }
    for (const w of seenOrder) {
      if (w === 'main' || w === 'temp' || w === 'user') continue;
      push(w);
    }
    for (const w of whoList) {
      if (w === 'main' || w === 'temp' || w === 'user') continue;
      push(w);
    }
    push('user');
    push('temp');
    return out;
  }

  function personDisplay(who, { roles = [], info = null, pm = '项目经理', temp = '小时工' } = {}) {
    if (who === 'user') return { name: '你', role: null, engine: null, isMain: false, isTemp: false, isUser: true };
    if (who === 'main') {
      const mainR = (roles || []).find((r) => r && r.main) || null;
      return { name: pm, role: mainR, engine: mainR?.engine || info?.engine || null, isMain: true, isTemp: false, isUser: false };
    }
    if (who === 'temp') {
      const tempR = (roles || []).find((r) => r && r.id === 'temp') || null;
      return { name: temp, role: tempR, engine: null, isMain: false, isTemp: true, isUser: false };
    }
    const r = (roles || []).find((x) => x && x.id === who) || null;
    // 职位删了就保留记录里的名字或 id，不拿工具名当人名
    return { name: r?.name || info?.name || who, role: r, engine: r?.engine || info?.engine || null, isMain: false, isTemp: false, isUser: false };
  }

  function buildCellData(who, entry) {
    const parts = (entry?.parts || []).filter((p) => p && p.who === who);
    const person = (entry?.people || []).find((x) => x && x.who === who) || null;
    if (!parts.length && !person) return null;
    const hasLive = parts.some((p) => partLive(p));
    let ms = 0;
    let approxMs = 0;
    if (!hasLive && person) {
      ms = person.ms || 0;
      approxMs = person.approxMs || 0;
    } else {
      for (const p of parts) {
        if (partLive(p) || INSTANT_PARTS.has(p.part) || !(p.ms > 0)) continue;
        if (p.approx) approxMs += p.ms;
        else ms += p.ms;
      }
    }
    const covering = partCovering(parts);
    const shared = [...new Set(parts.flatMap((p) => (Array.isArray(p.shared) ? p.shared : [])).filter(Boolean))];
    const inferred = parts.some((p) => !!p.inferred);
    const tokens = person?.tokens > 0 ? person.tokens : 0;
    return {
      who,
      parts,
      person: person || { who, name: parts[0]?.name || '', engine: parts[0]?.engine || null, parts: [], ms: 0, approxMs: 0, tokens: 0, jobs: 0 },
      ms,
      approxMs,
      tokens,
      hasLive,
      covering,
      shared,
      inferred,
    };
  }

  function buildRowTotal(entry) {
    const people = Array.isArray(entry?.people) ? entry.people : [];
    let jobs = 0;
    let ms = 0;
    let approxMs = 0;
    let tokens = 0;
    for (const x of people) {
      if (!x) continue;
      jobs += x.jobs || 0;
      ms += x.ms || 0;
      approxMs += x.approxMs || 0;
      tokens += x.tokens > 0 ? x.tokens : 0;
    }
    return {
      people: people.length,
      jobs,
      ms,
      approxMs,
      tokens,
      text: people.length ? partsTotal({ people }) : '',
    };
  }

  function cellMetaText(cell) {
    const bits = [];
    if (cell.ms > 0) bits.push(partTook(cell.ms));
    if (cell.approxMs > 0) bits.push(`约 ${partTook(cell.approxMs)}`);
    if (cell.tokens > 0) bits.push(tokenText(cell.tokens));
    return bits.join(' · ');
  }

  function cellNoteText(cell) {
    const bits = [];
    if (cell.shared?.length) {
      const shown = cell.shared.slice(0, 3).join('、');
      bits.push(`和 ${shown}${cell.shared.length > 3 ? ` 等 ${cell.shared.length} 件` : ''} 一起`);
    }
    if (cell.inferred) bits.push('按账本归入');
    return bits.join(' · ');
  }

  // 一格最多 3 行：进行中/排队的各占一行，已结束的合成一行；再放用时/用量和共用/推算注脚。段本身超过 3 行时收成「还有 N 段」。
  function cellLines(cell, { temp = '小时工' } = {}) {
    if (!cell) return [];
    const liveSegs = cell.parts.filter((p) => partLive(p));
    const restSegs = cell.parts.filter((p) => !partLive(p));
    const metaText = cellMetaText(cell);
    const noteText = cellNoteText(cell);

    if (!cell.parts.length) {
      if (cell.tokens > 0) return [{ kind: 'meta', text: `用量 ${tokenText(cell.tokens)}` }];
      return [];
    }

    const segItems = [];
    for (const p of liveSegs) {
      const covering = p.coveringName || '';
      segItems.push({
        kind: p.status === 'queued' ? 'queued' : 'live',
        segs: [p],
        covering,
        count: 1,
        label: covering ? partName(temp, covering) : partText(p),
        sub: covering ? partText(p) : '',
        state: partRowState({ who: cell.who, parts: [p], live: p }),
      });
    }
    const liveCover = new Set(liveSegs.map((p) => p.coveringName || ''));
    if (restSegs.length) {
      const covering = partCovering(restSegs);
      const summary = partsText(restSegs);
      const sameLiveCover = !!(covering && liveSegs.length && liveCover.has(covering));
      segItems.push({
        kind: 'rest',
        segs: restSegs,
        covering,
        count: restSegs.length,
        label: covering && !sameLiveCover ? partName(temp, covering) : summary,
        sub: covering && !sameLiveCover ? summary : '',
        state: partRowState({ who: cell.who, parts: restSegs, live: null }),
      });
    }

    // 接替且只有这一组时，把被接替职位放在第一行、具体干了什么并进第二行（和用时、用量放一起）；
    // 有多组时把具体干了什么拼进那一行，免得只剩「小时工 接替某某」看不到干了什么
    let extraMeta = metaText;
    if (segItems.length === 1 && segItems[0].sub) {
      extraMeta = [segItems[0].sub, metaText].filter(Boolean).join(' · ');
    } else if (segItems.length > 1) {
      for (const it of segItems) {
        if (it.sub) it.label = `${it.label} · ${it.sub}`;
      }
    }

    if (segItems.length > MAX_CELL_LINES) {
      const kept = segItems.slice(0, MAX_CELL_LINES - 1);
      const hidden = segItems.slice(MAX_CELL_LINES - 1).reduce((n, it) => n + it.count, 0);
      return [...kept, { kind: 'more', count: hidden, text: `还有 ${hidden} 段` }];
    }
    if (segItems.length === MAX_CELL_LINES) return segItems;
    if (segItems.length === 2) {
      const tail = [extraMeta, noteText].filter(Boolean).join(' · ');
      return tail ? [...segItems, { kind: 'meta', text: tail }] : segItems;
    }
    const out = [...segItems];
    if (extraMeta) out.push({ kind: 'meta', text: extraMeta });
    if (noteText) out.push({ kind: 'note', text: noteText });
    return out;
  }

  function cellSummary(cell, { temp = '小时工' } = {}) {
    if (!cell) return { cls: 'empty', text: '' };
    if (!cell.parts.length) {
      return cell.tokens > 0 ? { cls: 'meta', text: `用量 ${tokenText(cell.tokens)}` } : { cls: 'empty', text: '' };
    }
    const live = cell.parts.find((p) => partLive(p)) || null;
    const st = partRowState({ who: cell.who, parts: cell.parts, live });
    const cov = cell.covering ? `接替${cell.covering}` : '';
    const what = partsText(cell.parts);
    const tail = st.text || (st.cls === 'live' ? '正在做' : st.cls === 'queued' ? '排队中' : st.cls === 'ok' ? '已完成' : '');
    const meta = cellMetaText(cell);
    const note = cellNoteText(cell);
    const bits = [cov, what, tail, meta, note].filter(Boolean);
    return { cls: st.cls, text: bits.join('，'), state: st, label: cell.covering ? partName(temp, cell.covering) : what };
  }

  // 把任务、分工、职位表、展开状态和筛选条件排成表格结构（纯函数，测试直接用）
  function buildPartsTable({
    tasks = [],
    partsByTask = {},
    roles = [],
    openGroups = null,
    dayLimits = null,
    onlyWho = null,
    now = Date.now(),
    pmName: pm = '项目经理',
    tempName: temp = '小时工',
    donePage = DONE_PAGE,
    doneTime = (t) => t.statusSince || t.updated || t.created,
    dayKey = (at) => doneDayKey(at),
    dayLabel = (key, ts) => doneDayLabel(key, ts),
  } = {}) {
    const allTasks = Array.isArray(tasks) ? tasks : [];
    const map = partsByTask && typeof partsByTask === 'object' ? partsByTask : {};
    const entryOf = (id) => map[id] || null;
    const activeFilter = onlyWho || null;

    const visiblePool = activeFilter ? allTasks.filter((t) => personInTask(entryOf(t.id), activeFilter)) : allTasks;
    const level = taskLevels(visiblePool);
    const ordered = taskOrder(visiblePool, level);

    const activeTasks = [];
    const todoActiveTasks = [];
    const todoEmptyTasks = [];
    for (const t of ordered) {
      if (t.status === 'todo') {
        if (hasTaskWork(entryOf(t.id))) todoActiveTasks.push(t);
        else todoEmptyTasks.push(t);
      } else {
        activeTasks.push(t);
      }
    }

    const timeVal = (t) => {
      const v = doneTime(t);
      if (typeof v === 'number') return Number.isFinite(v) ? v : 0;
      const ms = Date.parse(v);
      return Number.isFinite(ms) ? ms : 0;
    };
    const doneTasks = visiblePool
      .filter((t) => t.status === 'done')
      .sort((a, b) => timeVal(b) - timeVal(a) || taskNum(b) - taskNum(a));

    const byDay = new Map();
    for (const t of doneTasks) {
      const k = dayKey(doneTime(t));
      if (!byDay.has(k)) byDay.set(k, []);
      byDay.get(k).push(t);
    }
    // 从近到远排序；没有日期的 '' 排最后
    const sortedDays = [...byDay.keys()].sort((a, b) => {
      if (!a && !b) return 0;
      if (!a) return 1;
      if (!b) return -1;
      return b.localeCompare(a);
    });

    const makeRow = (t, groupKey, dKey = '') => {
      const entry = entryOf(t.id);
      const whoSet = new Set();
      for (const p of entry?.parts || []) if (p?.who) whoSet.add(p.who);
      for (const x of entry?.people || []) if (x?.who) whoSet.add(x.who);
      const cells = {};
      for (const who of whoSet) {
        const cell = buildCellData(who, entry);
        if (cell) cells[who] = cell;
      }
      return {
        id: t.id,
        task: t,
        groupKey,
        doneDay: dKey,
        cells,
        total: buildRowTotal(entry),
        hasParts: Object.keys(cells).length > 0,
      };
    };

    const groups = [];
    if (activeTasks.length) {
      const rows = activeTasks.map((t) => makeRow(t, 'active'));
      groups.push({ key: 'active', kind: 'active', label: '', dayKey: '', total: rows.length, shown: rows.length, remaining: 0, collapsible: false, open: true, limit: rows.length, rows });
    }
    if (todoActiveTasks.length) {
      const rows = todoActiveTasks.map((t) => makeRow(t, 'todo'));
      groups.push({ key: 'todo', kind: 'todo', label: '', dayKey: '', total: rows.length, shown: rows.length, remaining: 0, collapsible: false, open: true, limit: rows.length, rows });
    }
    if (todoEmptyTasks.length) {
      const open = readGroupOpen(openGroups, 'todo:empty', false);
      const rows = open ? todoEmptyTasks.map((t) => makeRow(t, 'todo:empty')) : [];
      groups.push({
        key: 'todo:empty',
        kind: 'todo-empty',
        label: '还没开始的',
        dayKey: '',
        total: todoEmptyTasks.length,
        shown: rows.length,
        remaining: 0,
        collapsible: true,
        open,
        limit: todoEmptyTasks.length,
        rows,
      });
    }

    sortedDays.forEach((dKey, idx) => {
      const list = byDay.get(dKey);
      const gKey = `day:${dKey}`;
      const open = readGroupOpen(openGroups, gKey, idx === 0);
      const limit = readDayLimit(dayLimits, dKey, donePage);
      const shownList = open ? list.slice(0, limit) : [];
      const rows = shownList.map((t) => makeRow(t, gKey, dKey));
      groups.push({
        key: gKey,
        kind: 'day',
        label: dayLabel(dKey, now),
        dayKey: dKey,
        total: list.length,
        shown: rows.length,
        remaining: open ? Math.max(0, list.length - rows.length) : 0,
        collapsible: true,
        open,
        limit,
        rows,
      });
    });

    const rows = groups.flatMap((g) => g.rows);

    // 只从当前展开的行里收集有分工的人；onlyWho 若有选中，保留该列以便取消筛选
    const stats = new Map();
    const seenOrder = [];
    const ensureStat = (who, info) => {
      if (!stats.has(who)) {
        stats.set(who, { who, segCount: 0, ms: 0, approxMs: 0, tokens: 0, tasksCount: 0, info: info || null });
        seenOrder.push(who);
      } else if (info && !stats.get(who).info) {
        stats.get(who).info = info;
      }
      return stats.get(who);
    };
    for (const r of rows) {
      for (const [who, cell] of Object.entries(r.cells)) {
        const s = ensureStat(who, cell.person);
        s.segCount += cell.parts.length;
        s.ms += cell.ms || 0;
        s.approxMs += cell.approxMs || 0;
        s.tokens += cell.tokens || 0;
        s.tasksCount += 1;
      }
    }
    if (activeFilter && !stats.has(activeFilter)) {
      let info = null;
      for (const t of allTasks) {
        const entry = entryOf(t.id);
        const found = entry?.people?.find((x) => x && x.who === activeFilter) || entry?.parts?.find((p) => p && p.who === activeFilter);
        if (found) {
          info = found;
          break;
        }
      }
      ensureStat(activeFilter, info);
    }

    const columns = colOrder([...stats.keys()], roles, seenOrder).map((who) => {
      const s = stats.get(who);
      const disp = personDisplay(who, { roles, info: s.info, pm, temp });
      return {
        who,
        name: disp.name,
        engine: disp.engine,
        role: disp.role,
        isMain: disp.isMain,
        isTemp: disp.isTemp,
        isUser: disp.isUser,
        segCount: s.segCount,
        ms: s.ms,
        approxMs: s.approxMs,
        tokens: s.tokens,
        tasksCount: s.tasksCount,
        filtered: activeFilter === who,
      };
    });

    const onlyWhoName = activeFilter ? personDisplay(activeFilter, { roles, info: stats.get(activeFilter)?.info, pm, temp }).name : '';

    return {
      columns,
      groups,
      rows,
      counts: {
        totalTasks: allTasks.length,
        filteredTasks: visiblePool.length,
        visibleRows: rows.length,
        active: activeTasks.length,
        todoActive: todoActiveTasks.length,
        todoEmpty: todoEmptyTasks.length,
        done: doneTasks.length,
      },
      onlyWho: activeFilter,
      onlyWhoName,
    };
  }

  function formatRange(p, now = Date.now()) {
    if (p?.started == null) return '';
    const s = new Date(p.started);
    if (!Number.isFinite(s.getTime())) return '';
    const startText = partWhen(p.started, now);
    if (partLive(p)) return p.status === 'queued' ? '排队中' : `${startText} 起`;
    if (INSTANT_PARTS.has(p.part) || p.ended == null) return startText;
    const e = new Date(p.ended);
    if (!Number.isFinite(e.getTime())) return startText;
    const sameDay = doneDayKey(p.started) === doneDayKey(p.ended);
    return `${startText}–${sameDay ? hhmm(e) : partWhen(p.ended, now)}`;
  }

  function colSubText(col) {
    const bits = [];
    if (col.segCount > 0) bits.push(`${col.segCount} 段`);
    if (col.ms > 0) bits.push(partTook(col.ms));
    if (col.approxMs > 0) bits.push(`约 ${partTook(col.approxMs)}`);
    if (!bits.length && col.tokens > 0) bits.push(`用量 ${tokenText(col.tokens)}`);
    return bits.join(' · ');
  }

  // ---------- 导出纯函数，供 Node 测试直接调 ----------
  window.zkPartsTable = {
    DONE_PAGE,
    MAX_CELL_LINES,
    hasTaskWork,
    colOrder,
    personDisplay,
    cellMetaText,
    cellNoteText,
    cellLines,
    cellSummary,
    colSubText,
    formatRange,
    buildPartsTable,
  };

  // ---------- 页面交互 ----------
  const st = {
    project: null,
    openGroups: new Map(), // 'todo:empty' | 'day:<key>' -> boolean
    dayLimits: new Map(),  // dayKey -> number
    onlyWho: null,
    onlyWhoName: '',
    sel: null,
    selWho: '',
    activeKey: '',
    sig: '',
    lastOpts: null,
    wrap: null,
    scroller: null,
    banner: null,
    tip: null,
    tipTarget: null,
    bound: false,
    restoring: false,
  };

  function ensureWrap(container, anchor) {
    if (!st.wrap) {
      st.scroller = h('div', { class: 'pt-scroll' });
      st.banner = h('div', { class: 'pt-status', hidden: true });
      st.wrap = h('div', { class: 'pt-wrap', id: 'flowTable', hidden: true }, st.banner, st.scroller);
      bindEvents();
    }
    if (!st.wrap.parentNode && container) {
      if (anchor?.parentNode === container && anchor.after) anchor.after(st.wrap);
      else container.append(st.wrap);
    }
    return st.wrap;
  }

  function ensureTip() {
    if (st.tip) return st.tip;
    st.tip = h('div', { class: 'pt-tip glass', role: 'tooltip', hidden: true });
    document.body.append(st.tip);
    return st.tip;
  }

  function hideTip() {
    if (st.tip) st.tip.hidden = true;
    st.tipTarget = null;
  }

  function positionTip(anchorEl) {
    const tip = st.tip;
    if (!tip || tip.hidden || !anchorEl?.getBoundingClientRect) return;
    const rect = anchorEl.getBoundingClientRect();
    const vw = (typeof window !== 'undefined' && window.innerWidth) || 1280;
    const vh = (typeof window !== 'undefined' && window.innerHeight) || 800;
    const tipW = tip.offsetWidth || 300;
    const tipH = tip.offsetHeight || 160;
    let left = rect.left;
    let top = rect.bottom + 6;
    if (top + tipH > vh - 10 && rect.top - tipH - 6 >= 10) top = rect.top - tipH - 6;
    else if (top + tipH > vh - 10) top = Math.max(10, vh - tipH - 10);
    if (left + tipW > vw - 10) left = Math.max(10, vw - tipW - 10);
    if (left < 10) left = 10;
    tip.style.left = Math.round(left) + 'px';
    tip.style.top = Math.round(top) + 'px';
  }

  function showCellTip(btn, row, col, cell) {
    const tip = ensureTip();
    const now = Date.now();
    const name = cell.covering ? partName(tempName(), cell.covering) : col.name;
    const head = h(
      'div',
      { class: 'pt-tip-h' },
      h('b', { text: name }),
      h('span', { class: 'pt-tip-task', text: `${row.id} · ${firstLine(row.task.title, 28)}` }),
    );
    const items = cell.parts.map((p) => {
      const cls = partLive(p) ? (p.status === 'queued' ? 'queued' : 'live') : partBad(p) ? 'bad' : p.mustFix || p.unchecked ? 'warn' : 'ok';
      const what = partText(p) + (p.part === 'direct' && p.asName && p.asName !== pmName() ? `（以${p.asName}的身份）` : '');
      const isQueued = p.status === 'queued';
      const range = isQueued ? partWhen(p.started, now) : formatRange(p, now);
      const qJob = isQueued ? jobById(p.jobId) : null;
      const took = partLive(p) ? (isQueued ? (qJob ? queueText(qJob) : '排队中') : '正在做') : partSpan(p);
      const eng = p.engine && ENGINE_NAME[p.engine] ? ENGINE_NAME[p.engine] : '';
      const res = [
        ...partResult(p),
        p.tokens > 0 ? `用量 ${tokenText(p.tokens)}` : '',
        p.shared?.length ? `和 ${p.shared.join('、')} 一起` : '',
        p.inferred ? '按账本归入' : '',
      ].filter(Boolean);
      return h(
        'li',
        { class: `pt-tip-seg is-${cls}` },
        cls === 'live' ? partSpin() : partMark(cls),
        h(
          'div',
          { class: 'pt-tip-body' },
          h(
            'div',
            { class: 'pt-tip-l1' },
            h('span', { class: 'pt-tip-what', text: what }),
            eng && p.who !== 'temp' ? h('small', { text: eng }) : null,
          ),
          range || took
            ? h('div', { class: 'pt-tip-l2', text: [range, took].filter(Boolean).join(' · ') })
            : null,
          res.length ? h('div', { class: 'pt-tip-l3', text: res.join(' · ') }) : null,
        ),
      );
    });
    const notes = [];
    if (cell.shared?.length) notes.push('用时是整项外派的，用量是分到这件任务的那一份');
    if (cell.inferred) notes.push('派活时没挂任务号，按账本归到这件任务');
    if (cell.approxMs > 0) notes.push(APPROX_NOTE);
    if (!cell.parts.length && cell.tokens > 0) {
      notes.push(`用量 ${tokenText(cell.tokens)}（无分段记录）`);
    }
    fill(
      tip,
      head,
      items.length ? h('ul', { class: 'pt-tip-list' }, items) : null,
      notes.length ? h('div', { class: 'pt-tip-notes' }, notes.map((text) => h('div', { text }))) : null,
    );
    tip.hidden = false;
    st.tipTarget = btn;
    positionTip(btn);
  }

  function colAvatar(col) {
    if (col.isUser) return avatar('user', 'pt-av');
    if (col.isMain) return avatar(mainRole(), 'pt-av');
    if (col.isTemp) return avatar(roleById('temp') || { id: 'temp', name: tempName() }, 'pt-av');
    return avatar(col.role || { name: col.name }, 'pt-av');
  }

  function renderLine(line) {
    if (line.kind === 'more') {
      return h('div', { class: 'pt-line pt-more', text: line.text });
    }
    if (line.kind === 'meta') {
      return h('div', { class: 'pt-line pt-meta', text: line.text });
    }
    if (line.kind === 'note') {
      return h('div', { class: 'pt-line pt-note', text: line.text });
    }
    const cls = line.state?.cls || 'ok';
    return h(
      'div',
      { class: `pt-line pt-l-${cls}` },
      h('span', { class: 'pt-what', text: line.label }),
      partStateEl(line.state),
    );
  }

  function toggleFilter(who) {
    hideTip();
    st.onlyWho = st.onlyWho === who ? null : who;
    if (st.lastOpts) {
      st.sig = '';
      paint(st.lastOpts);
      st.lastOpts.onFilterChange?.(st.onlyWho);
      focusKey(`col:${who}`);
    }
  }

  function clearFilter(focusBack = false) {
    const prev = st.onlyWho;
    if (!prev) return;
    hideTip();
    st.onlyWho = null;
    st.onlyWhoName = '';
    if (st.lastOpts) {
      st.sig = '';
      paint(st.lastOpts);
      st.lastOpts.onFilterChange?.(null);
      if (focusBack) {
        if (!focusKey(`col:${prev}`)) $('flowBar')?.querySelector?.('[data-group="table"]')?.focus?.({ preventScroll: true });
      }
    }
  }

  function setActiveEl(el) {
    const key = el?.dataset?.ptKey || '';
    if (!key || !st.scroller) return;
    if (st.activeKey === key && el.getAttribute?.('tabindex') === '0') return;
    for (const old of st.scroller.querySelectorAll('[data-pt-row][data-pt-col][tabindex="0"]')) {
      if (old !== el) old.setAttribute('tabindex', '-1');
    }
    el.setAttribute('tabindex', '0');
    st.activeKey = key;
  }

  function focusKey(key) {
    if (!key || !st.scroller) return false;
    const el = st.scroller.querySelector(`[data-pt-key="${CSS.escape(key)}"]`);
    if (!el) return false;
    setActiveEl(el);
    el.focus({ preventScroll: true });
    return true;
  }

  function toggleGroup(groupKey) {
    hideTip();
    const cur = st.lastModel?.groups?.find((g) => g.key === groupKey);
    const next = cur ? !cur.open : !readGroupOpen(st.openGroups, groupKey, false);
    st.openGroups.set(groupKey, next);
    if (st.lastOpts) {
      st.sig = '';
      paint(st.lastOpts);
      focusKey(`group:${groupKey}`);
    }
  }

  function loadMoreDay(dayKey) {
    hideTip();
    const curModel = st.lastModel;
    const curGroup = curModel?.groups?.find((g) => g.kind === 'day' && g.dayKey === dayKey);
    const prevShown = curGroup ? curGroup.shown : DONE_PAGE;
    const nextLimit = (readDayLimit(st.dayLimits, dayKey, DONE_PAGE)) + DONE_PAGE;
    st.dayLimits.set(dayKey, nextLimit);
    if (st.lastOpts) {
      st.sig = '';
      paint(st.lastOpts);
      const updated = st.lastModel?.groups?.find((g) => g.kind === 'day' && g.dayKey === dayKey);
      if (updated && updated.remaining > 0) focusKey(`more:${dayKey}`);
      else if (updated && updated.rows[prevShown]) focusKey(`task:${updated.rows[prevShown].id}`);
    }
  }

  // 键盘方向键导航：行内左右找可聚焦按钮，跨行上下尽量留在同一逻辑列
  function onTableKeydown(e) {
    if (e.key === 'Escape') {
      if (st.tip && !st.tip.hidden) {
        hideTip();
        e.stopPropagation();
        return;
      }
      if (st.sel && st.lastOpts?.onSelect) {
        e.preventDefault();
        e.stopPropagation();
        st.lastOpts.onSelect(null);
      }
      return;
    }
    if (!['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(e.key)) return;
    const target = e.target?.closest?.('[data-pt-row][data-pt-col]');
    if (!target || !st.scroller?.contains(target)) return;
    const rIdx = Number(target.dataset.ptRow);
    const cIdx = Number(target.dataset.ptCol);
    const all = [...st.scroller.querySelectorAll('[data-pt-row][data-pt-col]')];
    if (!all.length) return;
    const byRow = new Map();
    for (const el of all) {
      const r = Number(el.dataset.ptRow);
      if (!byRow.has(r)) byRow.set(r, []);
      byRow.get(r).push(el);
    }
    const rowIds = [...byRow.keys()].sort((a, b) => a - b);
    const curPos = rowIds.indexOf(rIdx);
    const curRow = byRow.get(rIdx) || [];
    const curColPos = curRow.indexOf(target);
    let next = null;
    if (e.key === 'ArrowRight') next = curRow[curColPos + 1] || null;
    else if (e.key === 'ArrowLeft') next = curRow[curColPos - 1] || null;
    else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      const step = e.key === 'ArrowDown' ? 1 : -1;
      for (let i = curPos + step; i >= 0 && i < rowIds.length; i += step) {
        const list = byRow.get(rowIds[i]);
        if (!list?.length) continue;
        // 尽量对齐同一个逻辑列号，没有就取最近的
        let best = list[0];
        let bestDist = Math.abs(Number(best.dataset.ptCol) - cIdx);
        for (const cand of list) {
          const d = Math.abs(Number(cand.dataset.ptCol) - cIdx);
          if (d < bestDist) {
            best = cand;
            bestDist = d;
          }
        }
        next = best;
        break;
      }
    }
    if (!next) return;
    e.preventDefault();
    setActiveEl(next);
    next.focus({ preventScroll: false });
    next.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
  }

  function bindEvents() {
    if (st.bound || !st.scroller) return;
    st.bound = true;
    st.scroller.addEventListener('scroll', hideTip, { passive: true });
    st.scroller.addEventListener('keydown', onTableKeydown);
  }

  function buildSig(opts, model) {
    const parts = opts.partsState || {};
    const projectJobs = (S.jobs || []).filter((j) => j.project === opts.project).map((j) => [j.id, j.status, j.queueReason]);
    return JSON.stringify([
      opts.project,
      model.onlyWho,
      [...st.openGroups.entries()].sort(),
      [...st.dayLimits.entries()].sort(),
      doneDayKey(opts.now ?? Date.now()),
      !!parts.loaded,
      !parts.loaded && !!parts.failed,
      !parts.loaded && !!parts.reading,
      model.columns.map((c) => [c.who, c.name, c.segCount, Math.floor(c.ms / 60000), Math.floor(c.approxMs / 60000), c.tokens, c.role?.faceUrl, c.role?.crop?.face, c.role?.color]),
      model.groups.map((g) => [g.key, g.label, g.total, g.shown, g.open, g.remaining]),
      model.rows.map((r) => [
        r.id,
        r.task.title,
        r.task.status,
        !!r.task.frozen,
        r.task.waitFor || '',
        r.total.people,
        Math.floor(r.total.ms / 60000),
        Math.floor(r.total.approxMs / 60000),
        r.total.tokens,
        Object.values(r.cells).map((c) => [
          c.who,
          Math.floor(c.ms / 60000),
          Math.floor(c.approxMs / 60000),
          c.tokens,
          c.covering,
          c.inferred,
          c.shared,
          c.parts.map((p) => [
            p.key, p.part, p.mode, p.round, p.status, p.started,
            partLive(p) ? 0 : p.ended, partLive(p) ? 0 : p.ms,
            p.changes, p.mustFix, p.suggestions, p.outcome, p.needsHuman, p.summary, p.tokens, p.coveringName, p.unchecked, p.approx,
          ]),
        ]),
      ]),
      projectJobs,
    ]);
  }

  function applySelClasses() {
    if (!st.scroller) return;
    for (const tr of st.scroller.querySelectorAll('tr.pt-tr')) {
      tr.classList.toggle('is-sel', !!st.sel && tr.dataset.task === st.sel);
    }
    for (const td of st.scroller.querySelectorAll('td.pt-td')) {
      const btn = td.querySelector('button.pt-cell');
      const on = !!btn && !!st.sel && btn.dataset.ptTask === st.sel && !!st.selWho && btn.dataset.ptWho === st.selWho;
      td.classList.toggle('is-sel', on);
    }
  }

  function paint(opts) {
    ensureWrap(opts.container, opts.anchor);
    st.wrap.hidden = false;
    if (st.project !== opts.project) {
      reset();
      st.project = opts.project;
      st.wrap.hidden = false;
    }
    st.lastOpts = opts;
    st.sel = opts.sel || null;
    st.selWho = opts.selWho || '';

    const partsState = opts.partsState || { tasks: {}, loaded: false, failed: false, reading: null };
    const now = opts.now ?? Date.now();
    const model = buildPartsTable({
      tasks: opts.tasks || [],
      partsByTask: partsState.tasks || {},
      roles: opts.roles || [],
      openGroups: st.openGroups,
      dayLimits: st.dayLimits,
      onlyWho: st.onlyWho,
      now,
      pmName: pmName(),
      tempName: tempName(),
      donePage: DONE_PAGE,
      doneTime: opts.doneTime || ((t) => t.statusSince || t.updated || t.created),
    });
    st.lastModel = model;
    st.onlyWhoName = model.onlyWhoName;

    const sig = buildSig({ ...opts, now }, model);
    if (sig === st.sig) {
      applySelClasses();
      return model;
    }
    st.sig = sig;

    const prevLeft = st.scroller.scrollLeft;
    const prevTop = st.scroller.scrollTop;
    const focused = st.scroller.contains(document.activeElement) ? document.activeElement?.dataset?.ptKey || '' : '';
    const hoveredKey = st.tipTarget && !st.tip?.hidden ? st.tipTarget.dataset?.ptKey || '' : '';

    // 状态条：加载中 / 失败
    if (!partsState.loaded && partsState.reading) {
      st.banner.hidden = false;
      fill(st.banner, h('span', { class: 'spin', 'aria-hidden': 'true' }), h('span', { text: '正在读取分工…' }));
    } else if (partsState.failed && !partsState.loaded) {
      st.banner.hidden = false;
      fill(st.banner, h('span', { text: '没读到分工记录，稍后再试' }));
    } else {
      st.banner.hidden = true;
      fill(st.banner);
    }

    // 没有任何任务
    if (!model.counts.totalTasks) {
      hideTip();
      fill(
        st.scroller,
        h(
          'div',
          { class: 'pt-empty' },
          h(
            'div',
            { class: 'empty-card' },
            h('h2', { text: '任务图还是空的' }),
            h('p', { text: '加了任务以后，这里会按人列出每件任务的分工。' }),
            h(
              'div',
              { class: 'acts' },
              opts.onAddPlan ? h('button', { class: 'btn primary', type: 'button', text: '智能加任务', onclick: opts.onAddPlan }) : null,
              opts.onAddTask ? h('button', { class: 'btn', type: 'button', text: '手动加任务', onclick: opts.onAddTask }) : null,
            ),
          ),
        ),
      );
      return model;
    }

    // 筛选后没有任何任务
    if (model.onlyWho && !model.counts.filteredTasks) {
      hideTip();
      fill(
        st.scroller,
        h(
          'div',
          { class: 'pt-empty' },
          h('p', { text: `${model.onlyWhoName}在当前任务里还没有分工记录` }),
          h('button', { class: 'btn small', type: 'button', text: '取消只看', onclick: () => clearFilter(true) }),
        ),
      );
      return model;
    }

    const totalCols = 2 + model.columns.length;
    const headCells = [
      h('th', { scope: 'col', class: 'pt-col-task' }, h('span', { class: 'pt-col-task-lbl', text: '任务' })),
      ...model.columns.map((col, idx) => {
        const sub = colSubText(col);
        const aria = col.filtered
          ? `已只看${col.name}${sub ? `，${sub}` : ''}，再点取消`
          : `${col.name}${sub ? `，${sub}` : ''}，只看他参与的任务`;
        return h(
          'th',
          { scope: 'col', class: 'pt-col-who' + (col.filtered ? ' is-filter' : ''), 'data-who': col.who },
          h(
            'button',
            {
              class: 'pt-col-btn',
              type: 'button',
              'data-pt-key': `col:${col.who}`,
              'data-pt-row': '0',
              'data-pt-col': String(idx + 1),
              'aria-pressed': String(col.filtered),
              'aria-label': aria,
              title: aria,
              onfocus: (e) => setActiveEl(e.currentTarget),
              onclick: () => toggleFilter(col.who),
            },
            colAvatar(col),
            h('span', { class: 'pt-col-meta' }, h('b', { text: col.name }), sub ? h('small', { text: sub }) : null),
          ),
        );
      }),
      h('th', { scope: 'col', class: 'pt-col-total' }, '合计'),
    ];

    let rowCursor = 1;
    const bodyRows = [];

    for (const group of model.groups) {
      if (group.collapsible) {
        const gRow = rowCursor++;
        const label = group.kind === 'todo-empty' ? `${group.label} ${group.total} 件` : `${group.label} ${group.total}`;
        const aria = group.open ? `${label}，收起` : `${label}，展开`;
        bodyRows.push(
          h(
            'tr',
            { class: `pt-group pt-group-${group.kind}${group.open ? ' is-open' : ''}`, 'data-group': group.key },
            h(
              'td',
              { colspan: String(totalCols), class: 'pt-group-cell' },
              h(
                'button',
                {
                  class: 'pt-group-btn',
                  type: 'button',
                  'data-pt-key': `group:${group.key}`,
                  'data-pt-row': String(gRow),
                  'data-pt-col': '0',
                  'aria-expanded': String(group.open),
                  'aria-label': aria,
                  onfocus: (e) => setActiveEl(e.currentTarget),
                  onclick: () => toggleGroup(group.key),
                },
                icon('chev', 'i pt-chev'),
                h('span', { class: 'pt-gname', text: group.label }),
                h('span', { class: 'pt-gcount', text: group.kind === 'todo-empty' ? `${group.total} 件` : String(group.total) }),
              ),
            ),
          ),
        );
      }

      for (const row of group.rows) {
        const rNum = rowCursor++;
        const t = row.task;
        const stChipEl = opts.stChip ? opts.stChip(t.status) : h('span', { class: `st-chip st-${t.status}`, text: TASK_ST[t.status] || t.status });
        const fz = isFrozen(t) ? h('span', { class: 'fz', title: '已冻结' }, snowIcon(), '已冻结') : thawWait(t) ? h('span', { class: 'fz wait', title: `等 ${thawWait(t).join('、')} 解冻` }, snowIcon()) : null;
        const taskCell = h(
          'th',
          { scope: 'row', class: 'pt-col-task' },
          h(
            'button',
            {
              class: 'pt-task-btn',
              type: 'button',
              'data-pt-key': `task:${t.id}`,
              'data-pt-row': String(rNum),
              'data-pt-col': '0',
              title: `${t.id} ${t.title}`,
              onfocus: (e) => setActiveEl(e.currentTarget),
              onclick: (e) => {
                setActiveEl(e.currentTarget);
                hideTip();
                opts.onSelect?.(t.id, '', e.detail === 0);
              },
            },
            h('span', { class: 'pt-task-top' }, h('code', { class: 'pt-id', text: t.id }), stChipEl, fz),
            h('span', { class: 'pt-title', text: t.title }),
          ),
        );

        const dataCells = model.columns.map((col, idx) => {
          const cell = row.cells[col.who];
          const tdCls = 'pt-td' + (col.filtered ? ' is-filter' : '');
          if (!cell) return h('td', { class: tdCls });
          const summary = cellSummary(cell, { temp: tempName() });
          const lines = cellLines(cell, { temp: tempName() });
          const btnCls = `pt-cell is-${summary.cls}`;
          const key = `cell:${t.id}:${col.who}`;
          const btn = h(
            'button',
            {
              class: btnCls,
              type: 'button',
              'data-pt-key': key,
              'data-pt-task': t.id,
              'data-pt-who': col.who,
              'data-pt-row': String(rNum),
              'data-pt-col': String(idx + 1),
              'aria-label': `${t.id}，${col.name}${summary.text ? `，${summary.text}` : ''}`,
              onclick: (e) => {
                setActiveEl(e.currentTarget);
                hideTip();
                opts.onSelect?.(t.id, col.who, e.detail === 0);
              },
            },
            lines.map(renderLine),
          );
          btn.addEventListener('pointerenter', () => showCellTip(btn, row, col, cell));
          btn.addEventListener('pointerleave', hideTip);
          btn.addEventListener('blur', () => {
            if (st.tipTarget === btn) hideTip();
          });
          btn.addEventListener('focus', () => {
            setActiveEl(btn);
            if (!st.restoring && btn.matches?.(':focus-visible')) showCellTip(btn, row, col, cell);
          });
          const isSel = !!st.sel && st.sel === t.id && !!st.selWho && st.selWho === col.who;
          return h('td', { class: tdCls + (isSel ? ' is-sel' : '') }, btn);
        });

        const tot = row.total;
        const totTime = [tot.ms > 0 ? partTook(tot.ms) : '', tot.approxMs > 0 ? `约 ${partTook(tot.approxMs)}` : ''].filter(Boolean).join(' · ');
        const totalCell = h(
          'td',
          { class: 'pt-col-total', title: tot.text || null },
          tot.people > 0
            ? h(
                'div',
                { class: 'pt-tot' },
                h('span', { class: 'pt-tot-n', text: `${tot.people} 人` }),
                totTime ? h('span', { class: 'pt-tot-t', text: totTime }) : null,
                tot.tokens > 0 ? h('span', { class: 'pt-tot-k', text: `用量 ${tokenText(tot.tokens)}` }) : null,
              )
            : null,
        );

        bodyRows.push(
          h(
            'tr',
            { class: `pt-tr st-${t.status}${t.status === 'done' ? ' is-done' : ''}${st.sel === t.id ? ' is-sel' : ''}`, 'data-task': t.id },
            taskCell,
            ...dataCells,
            totalCell,
          ),
        );
      }

      if (group.kind === 'day' && group.open && group.remaining > 0) {
        const mRow = rowCursor++;
        const nextCount = Math.min(DONE_PAGE, group.remaining);
        const btnText = group.remaining > DONE_PAGE ? `再看 ${DONE_PAGE} 件` : `再看剩下 ${nextCount} 件`;
        bodyRows.push(
          h(
            'tr',
            { class: 'pt-more-row' },
            h(
              'td',
              { colspan: String(totalCols) },
              h(
                'button',
                {
                  class: 'pt-more-btn',
                  type: 'button',
                  'data-pt-key': `more:${group.dayKey}`,
                  'data-pt-row': String(mRow),
                  'data-pt-col': '0',
                  'aria-label': `${btnText}，还有 ${group.remaining} 件`,
                  onfocus: (e) => setActiveEl(e.currentTarget),
                  onclick: () => loadMoreDay(group.dayKey),
                },
                h('span', { text: btnText }),
                group.remaining > DONE_PAGE ? h('small', { text: `还有 ${group.remaining} 件` }) : null,
              ),
            ),
          ),
        );
      }
    }

    const table = h(
      'table',
      { class: 'pt-table', 'aria-label': '任务分工表' },
      h('thead', {}, h('tr', {}, headCells)),
      h('tbody', {}, bodyRows),
    );
    // 整张表只留一个 Tab 停靠点（roving tabindex），其余按钮用方向键走
    const navEls = [...table.querySelectorAll('[data-pt-row][data-pt-col]')];
    const navKeys = navEls.map((el) => el.dataset.ptKey).filter(Boolean);
    const keepKey = focused && navKeys.includes(focused) ? focused : st.activeKey && navKeys.includes(st.activeKey) ? st.activeKey : navKeys[0] || '';
    st.activeKey = keepKey;
    for (const el of navEls) el.setAttribute('tabindex', el.dataset.ptKey === keepKey ? '0' : '-1');
    fill(st.scroller, table);
    st.scroller.scrollLeft = prevLeft;
    st.scroller.scrollTop = prevTop;

    if (focused) {
      st.restoring = true;
      focusKey(focused);
      st.restoring = false;
    }
    if (hoveredKey) {
      const nextBtn = st.scroller.querySelector(`[data-pt-key="${CSS.escape(hoveredKey)}"]`);
      if (nextBtn) {
        const r = model.rows.find((x) => x.id === nextBtn.dataset.ptTask);
        const c = model.columns.find((x) => x.who === nextBtn.dataset.ptWho);
        const cell = r?.cells?.[c?.who];
        if (r && c && cell) showCellTip(nextBtn, r, c, cell);
        else hideTip();
      } else hideTip();
    }
    return model;
  }

  function filterChip() {
    if (!st.onlyWho) return null;
    const name = st.onlyWhoName || personDisplay(st.onlyWho, { roles: st.lastOpts?.roles || S.roles || [], pm: pmName(), temp: tempName() }).name;
    return h(
      'button',
      {
        class: 'pt-filter',
        type: 'button',
        'aria-label': `取消只看${name}`,
        title: `取消只看${name}`,
        onclick: () => clearFilter(true),
      },
      h('span', { text: `只看 ${name}` }),
      h('span', { class: 'pt-filter-x', 'aria-hidden': 'true', text: '×' }),
    );
  }

  function selected(id, who = '') {
    st.sel = id || null;
    st.selWho = who || '';
    applySelClasses();
  }

  function reveal(id) {
    if (!id || !st.lastOpts) return false;
    const opts = st.lastOpts;
    const parts = opts.partsState?.tasks || {};
    const t = (opts.tasks || []).find((x) => x.id === id);
    if (!t) return false;
    let changed = false;
    // 若当前被只看某人筛掉，取消筛选才能看到它
    if (st.onlyWho && !personInTask(parts[id], st.onlyWho)) {
      st.onlyWho = null;
      st.onlyWhoName = '';
      changed = true;
    }
    if (t.status === 'todo' && !hasTaskWork(parts[id])) {
      if (!readGroupOpen(st.openGroups, 'todo:empty', false)) {
        st.openGroups.set('todo:empty', true);
        changed = true;
      }
    } else if (t.status === 'done') {
      const doneTimeFn = opts.doneTime || ((x) => x.statusSince || x.updated || x.created);
      const dKey = doneDayKey(doneTimeFn(t));
      const gKey = `day:${dKey}`;
      const curGroup = st.lastModel?.groups?.find((g) => g.key === gKey);
      if (!(curGroup ? curGroup.open : readGroupOpen(st.openGroups, gKey, false))) {
        st.openGroups.set(gKey, true);
        changed = true;
      }
      const timeVal = (x) => {
        const v = doneTimeFn(x);
        if (typeof v === 'number') return Number.isFinite(v) ? v : 0;
        const ms = Date.parse(v);
        return Number.isFinite(ms) ? ms : 0;
      };
      const sameDay = (opts.tasks || [])
        .filter((x) => x.status === 'done' && doneDayKey(doneTimeFn(x)) === dKey)
        .sort((a, b) => timeVal(b) - timeVal(a) || taskNum(b) - taskNum(a));
      const idx = sameDay.findIndex((x) => x.id === id);
      if (idx >= 0) {
        const curLimit = readDayLimit(st.dayLimits, dKey, DONE_PAGE);
        if (idx >= curLimit) {
          st.dayLimits.set(dKey, Math.ceil((idx + 1) / DONE_PAGE) * DONE_PAGE);
          changed = true;
        }
      }
    }
    if (changed) {
      st.sig = '';
      paint(opts);
      opts.onFilterChange?.(st.onlyWho);
    }
    const rowEl = st.scroller?.querySelector(`tr.pt-tr[data-task="${CSS.escape(id)}"]`);
    rowEl?.scrollIntoView?.({ block: 'nearest' });
    return !!rowEl;
  }

  function focusBack(id, who = '') {
    if (!st.scroller || !st.wrap || st.wrap.hidden) return false;
    const candidates = [];
    if (id && who) candidates.push(`cell:${id}:${who}`);
    if (id) candidates.push(`task:${id}`);
    if (st.activeKey) candidates.push(st.activeKey);
    st.restoring = true;
    try {
      for (const key of candidates) {
        if (focusKey(key)) return true;
      }
      const first = st.scroller.querySelector('[data-pt-row][data-pt-col][tabindex="0"]');
      if (!first) return false;
      setActiveEl(first);
      first.focus({ preventScroll: true });
      return true;
    } finally {
      st.restoring = false;
    }
  }

  function hide() {
    hideTip();
    if (st.wrap) st.wrap.hidden = true;
  }

  function reset() {
    hideTip();
    st.project = null;
    st.openGroups = new Map();
    st.dayLimits = new Map();
    st.onlyWho = null;
    st.onlyWhoName = '';
    st.sel = null;
    st.selWho = '';
    st.activeKey = '';
    st.sig = '';
    st.lastModel = null;
    if (st.scroller) fill(st.scroller);
  }

  window.partsTable = {
    render: paint,
    filterChip,
    selected,
    focusBack,
    reveal,
    hide,
    reset,
    clearFilter,
    onlyWho: () => st.onlyWho,
  };
})();
