'use strict';
// 任务图和当前进展按同一套步骤排列。按人查看时可以拖动换人。

// ---------- 已完成的怎么分列：不碰页面的纯函数，测试直接用 ----------
// 完成时间落在电脑本地的哪一天，写成 '2026-12-21'；没有完成时间、认不出来的给 ''
function doneDayKey(at) {
  const d = new Date(at ?? NaN);
  if (!Number.isFinite(d.getTime())) return '';
  const two = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`;
}
// 那一天离今天几天，按本地日期算、不按 24 小时算：今天 0、昨天 1；没有日期给 -1
function doneDayAge(key, now = Date.now()) {
  if (!key) return -1;
  const [y, m, d] = key.split('-').map(Number);
  const today = new Date(now);
  return Math.max(0, Math.round((new Date(today.getFullYear(), today.getMonth(), today.getDate()) - new Date(y, m - 1, d)) / 86400000));
}
// 列头和摞卡上写的日期：今天、昨天、12 月 19 日；隔了快一年、分不清是哪年的带上年份；没有日期写「时间未知」
function doneDayLabel(key, now = Date.now()) {
  if (!key) return '时间未知';
  const age = doneDayAge(key, now);
  if (age === 0) return '今天';
  if (age === 1) return '昨天';
  const [y, m, d] = key.split('-').map(Number);
  return `${age > 300 ? `${y} 年 ` : ''}${m} 月 ${d} 日`;
}
const DONE_RECENT = 12; // 已完成的展开到图上时，默认铺开最近做完的多少张
const DONE_PER = 6; // 按进度看：已完成的一小列最多几张
const DONE_PER_LANE = 3; // 按人看：一行里同一天的卡最多摞几张高
// 一天里铺开的卡分成几小列，给出从左到右的每一小列（列里从早到晚）。tasks 已经是从早到晚的。
// 每一行（按进度看只有一行）自己每 per 张一小列，零头放最左边一小列：最右一小列总是最新的那几张、挨着「正在做」，
// 整天铺开或收回时，右边那几整列的卡还在原来那一小列里。各行都往右靠齐，行里卡少的也挨着右边。
function doneSmallCols(tasks, per = DONE_PER, lane = () => '') {
  const rows = new Map();
  for (const t of tasks) {
    const key = lane(t);
    if (!rows.has(key)) rows.set(key, []);
    rows.get(key).push(t);
  }
  const count = Math.max(0, ...[...rows.values()].map((row) => Math.ceil(row.length / per)));
  const cols = Array.from({ length: count }, () => []);
  for (const row of rows.values()) {
    const mine = Math.ceil(row.length / per);
    const odd = row.length - (mine - 1) * per; // 这一行最左边那一小列放几张
    row.forEach((t, i) => cols[count - mine + (i < odd ? 0 : 1 + Math.floor((i - odd) / per))].push(t));
  }
  const order = new Map(tasks.map((t, i) => [t, i]));
  for (const col of cols) col.sort((a, b) => order.get(a) - order.get(b));
  return cols;
}
// 已完成的怎么排到图上：一天是一块，从早到晚排（画出来越新越靠右、挨着「正在做」）。每一天给出：
// tasks 这一天全部（从早到晚）、spread 铺开成卡片的、piled 收在摞卡里的、cols 铺开的分成哪几小列、
// recent 这一天有几张在最近做完的 limit 张里、opened 是不是用户点开的。
// 默认只铺开最近做完的 limit 张，按张算：可以只是最近一天的一部分，也可以跨几天。一天里没铺开的（更早的那些）收成一张摞卡；
// 整天都不在这 limit 张里的，就只有一张摞卡。open 里是用户点开的那几天，整天铺开；从里面去掉就回到默认的样子。
// 没有完成时间的归到最早的一块（key 是 ''）
function doneColumns(done, { at = (t) => t.statusSince || t.updated || t.created, open = new Set(), limit = DONE_RECENT, per = DONE_PER, lane } = {}) {
  const byDay = new Map();
  for (const t of done) {
    const key = doneDayKey(at(t));
    if (!byDay.has(key)) byDay.set(key, []);
    byDay.get(key).push(t);
  }
  const time = (t) => Date.parse(at(t)) || 0;
  const num = (t) => parseInt(String(t.id || '').slice(1), 10) || 0;
  const days = [...byDay.keys()].sort().map((key) => ({ key, tasks: byDay.get(key).sort((a, b) => time(a) - time(b) || num(a) - num(b)) }));
  let left = Math.max(0, limit);
  for (let i = days.length - 1; i >= 0; i--) {
    const day = days[i];
    const n = day.tasks.length;
    day.recent = Math.min(n, left);
    left -= day.recent;
    // 点开了、而且确实比默认多铺开了几张，才算点开的（块头上才有「收回」）
    day.opened = open.has(day.key) && day.recent < n;
    const shown = day.opened ? n : day.recent;
    day.piled = day.tasks.slice(0, n - shown);
    day.spread = day.tasks.slice(n - shown);
    day.cols = doneSmallCols(day.spread, per, lane);
  }
  return days;
}

(() => {
  const ROW_GAP = 14;
  const LANE_PAD = 9;
  const HEAD_H = 42;
  const PILE_PEEK = 8; // 摞卡底下露出来的那两层占的高度（flow.css 的 .done-stack）
  const ALLSET_H = 110; // 「都做完了」那一块大约多高（flow.css 的 .flow-allset）
  const FIT_MIN = 0.45; // 已完成的展开在图上时，「看全部」最小缩到多少：再小就看不清了
  const NS = 'http://www.w3.org/2000/svg';
  const ST = TASK_ST; // 和其他视图同一套说法（monitor.js）
  const ST_ICON = {
    todo: '<circle cx="6" cy="6" r="4.2" fill="none" stroke="currentColor" stroke-width="1.6"/>',
    doing: '<circle cx="6" cy="6" r="4.2" fill="none" stroke="currentColor" stroke-width="1.6" stroke-dasharray="6 3"/>',
    review: '<circle cx="6" cy="6" r="4.2" fill="none" stroke="currentColor" stroke-width="1.6"/><circle cx="6" cy="6" r="1.7" fill="currentColor"/>',
    done: '<circle cx="6" cy="6" r="5" fill="currentColor"/><path d="m3.6 6.1 1.7 1.7 3.2-3.4" fill="none" stroke="var(--card)" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/>',
    blocked: '<circle cx="6" cy="6" r="5" fill="currentColor"/><path d="M6 3.4v3.2M6 8.4v.2" stroke="var(--card)" stroke-width="1.6" stroke-linecap="round"/>',
  };
  // drag：拖卡片换泳道；pan：拖画布；link：从小圆点拉线；edge：选中的那条线 { from, to }（to 要等 from）
  const savedGroup = localStorage.getItem('zk.flowGroup');
  const group = savedGroup === 'person' || savedGroup === 'table' ? savedGroup : 'progress';
  // doneOpen：已完成的展开到图上没有（记在这台电脑上）；dayOpen：用户点开、整天铺开的那几天（日期），收回就从里面去掉，换项目时清掉
  const doneOpen = localStorage.getItem('zk.flowDone') === 'open';
  const f = { group, doneOpen, dayOpen: new Set(), tx: 12, ty: 12, k: 1, sel: null, selWho: '', selFrom: null, history: false, historySig: '', fitted: false, visible: false, project: null, sig: '', L: null, drag: null, pan: null, link: null, edge: null, flash: null };
  const motions = new Set();
  let lastMove = 0;
  // 自动刷新重画后，正把键盘焦点放回原来的按钮上：这一下不许挪视图，不然正在别处看的每刷新一次就被拉回这个按钮
  let quiet = false;
  const reducedMotion = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  const canvas = $('flowCanvas');
  const instructions = canvas.getAttribute('aria-label').replace('Command', IS_WIN ? 'Ctrl' : 'Command');
  const world = $('flowWorld');
  const lanesEl = $('flowLanes');
  const edgesEl = $('flowEdges');
  const nodesEl = $('flowNodes');
  const panel = $('flowPanel');
  // 已完成：收起时是最左边一张窄卡（跟着画布走）；展开到图上以后窄卡不画，换成左下角一条小横条管「收起」和「清单」
  const doneCard = h('div', { class: 'flow-done', hidden: true });
  world.insertBefore(doneCard, edgesEl);
  const doneBar = h('div', { class: 'flow-donebar glass', hidden: true });
  canvas.append(doneBar);
  let listBtn = null; // 「清单」按钮，窄卡上或小横条上的那一个
  const zoomValue = h('button', { type: 'button', title: '默认大小', 'aria-label': '默认大小', onclick: () => zoomBy(1 / f.k) });
  const zoom = h('div', { class: 'flow-zoom glass', hidden: true },
    h('button', { type: 'button', text: '－', title: '缩小', 'aria-label': '缩小', onclick: () => zoomBy(1 / 1.2) }),
    zoomValue,
    h('button', { type: 'button', text: '＋', title: '放大', 'aria-label': '放大', onclick: () => zoomBy(1.2) }),
    h('button', { type: 'button', text: '看全部', onclick: () => fit(false) }));
  canvas.append(zoom);
  // 职位名片单独一层，浮在任务卡上面：任务往左拖时从名片底下滑过，名片始终看得清
  const labelsEl = h('div', { class: 'flow-labels' });
  canvas.append(labelsEl);
  // 列头和画布一起平移缩放；拉线时跟着鼠标的虚线、选中线时的「断开」按钮盖在卡片上面
  const colsEl = h('div', { class: 'flow-cols' });
  world.insertBefore(colsEl, nodesEl);
  const linkSvg = document.createElementNS(NS, 'svg');
  linkSvg.setAttribute('class', 'flow-linkline');
  const edgeUi = h('div', { class: 'flow-edgeui' });
  world.append(linkSvg, edgeUi);
  const linkTip = h('div', { class: 'link-tip', hidden: true });
  canvas.append(linkTip);
  // 有冻结的任务时，工具条下面一条提示
  const freezeBar = h('div', { class: 'flow-freeze', hidden: true });
  $('flowBar').after(freezeBar);

  function stChip(s) {
    const chip = h('span', { class: `st-chip st-${s}` });
    chip.innerHTML = `<svg viewBox="0 0 12 12">${ST_ICON[s] || ST_ICON.todo}</svg>`;
    chip.append(h('span', { text: ST[s] || s }));
    return chip;
  }
  const laneOf = (t) => (t.who === 'user' ? 'user' : roleForWho(t.who)?.id || t.who);
  const flashing = (id) => !!f.flash && Date.now() < f.flash.until && f.flash.ids.has(id);
  const shortTitle = (id) => `「${firstLine(f.L.byId.get(id)?.title || id, 10)}」`;
  const tasksUrl = (project, sub = '') => `/api/projects/${enc(project)}/tasks${sub}`;
  // 提示条：能多放一会儿、可以带一个按钮（撤销）
  function noteToast(text, act, ms = 7000) {
    const el = h('div', { class: 'toast wide' }, h('span', { text }));
    if (act)
      el.append(
        h('button', {
          class: 'toast-act',
          type: 'button',
          text: act.label,
          onclick: () => {
            el.remove();
            act.run();
          },
        }),
      );
    $('toasts').append(el);
    setTimeout(() => el.remove(), ms);
  }
  // 解冻以后：项目经理闲着时不会自己接着做，要你在桌面软件里说一句
  function thawToast(text) {
    const state = currentProject()?.state;
    if (state === 'working') return toast(text);
    noteToast(state === 'off'
      ? `${text}。项目经理当前未运行，请${inMainApp('中')}打开本项目并发送「继续」。`
      : `${text}。项目经理当前空闲，请${inMainApp('中')}发送「继续」。`, null, 12000);
  }

  // 卡片上的实时信息：项目经理正在做的那一步（live：liveActions 给的，每个对话在做的那张卡写它自己的）、
  // 开着两个及以上对话时被哪个对话认领了（sess）
  const extrasOf = (t, live) => ({ live: live.get(t.id) || '', sess: taskSession(t) });
  // 这件任务的分工：谁干了哪一部分（monitor.js 的 loadParts）。还没人动过、还没读到的是空的，卡片上就只有负责人
  const partsFor = (t) => partsOf.get(T.project)?.tasks[t.id]?.parts || [];
  // 按在卡片上时，按的是分工清单里谁的那一行（已完成的卡是谁的头像）；没按在上面给 ''
  const whoAt = (e) => e.target?.closest?.('[data-pl-who]')?.dataset?.plWho || '';

  // 先按最终宽度排好卡片内容，再一次读完高度。标题换行、对话、分工清单有几行都会计入行高。
  // days：已完成的展开到图上时，一天一块（doneColumns 给的，从早到晚），排在「正在做」左边；每一块带着铺开的卡片（day.nodes，
  // 分成 day.cols 那几小列）和这一天没铺开的那张摞卡（day.el，没有就是 null）。没展开时是空的，画法和以前一样
  function layout(tasks, level, nodes, done, days) {
    const width = canvas.getBoundingClientRect().width;
    const compact = width < 600;
    const open = days.length > 0;
    const piles = days.filter((d) => d.el);
    const people = f.group === 'person' && (tasks.length > 0 || days.some((d) => d.nodes.length));
    const doneW = compact ? 112 : width < 700 ? 140 : 154;
    const doneSpace = done.length && !open ? doneW + (compact ? 14 : 18) : 0;
    const labelW = people ? (compact ? 72 : width < 700 ? 92 : 154) : 0;
    const nodeW = compact ? (people ? 148 : 178) : width < 700 ? 198 : 208;
    const stackW = compact ? 100 : 116;
    const gap = compact ? 30 : width < 700 ? 38 : 44;
    // 同一天的几小列之间留的空：比块和块之间（gap）窄，看得出哪几小列是同一天的
    const sub = Math.round(gap * 0.45);
    const colW = nodeW + gap;
    // 最左边一列前面留的地方：职位名片，没有名片就留半个列缝
    const pad = labelW || gap / 2;
    canvas.style.setProperty('--node-w', nodeW + 'px');
    canvas.style.setProperty('--label-w', labelW + 'px');
    canvas.style.setProperty('--stack-w', stackW + 'px');
    doneCard.style.width = doneW + 'px';
    // 页面里的先后就是键盘走的先后：以前做完的 → 最近做完的 → 没完成的；一天里先是「更早的」那张摞卡，再是铺开的卡（从早到晚）
    const els = [...days.flatMap((d) => (d.el ? [d.el, ...d.nodes] : d.nodes)), ...nodes];
    fill(nodesEl, els);
    const high = new Map(els.map((el) => [el.dataset.id, el.offsetHeight]));
    // 已完成的从左到右一天一块：这一天没铺开的那张摞卡在块的最左边，后面是铺开的几小列。stops 是每张摞卡、每一小列的左边，从左到右
    const stops = [];
    let x = open ? pad : doneSpace + labelW || gap / 2;
    for (const day of days) {
      day.x = x;
      if (day.el) {
        stops.push(x);
        x += stackW + (day.cols.length ? sub : gap);
      }
      day.colX = day.cols.map((_, i) => x + i * (nodeW + sub));
      stops.push(...day.colX);
      if (day.cols.length) x += day.cols.length * (nodeW + sub) - sub + gap;
      day.w = x - gap - day.x;
    }
    const x0 = x;
    const cols = [...new Set(tasks.map((t) => level.get(t.id)))];
    const colX = new Map(cols.map((lv, i) => [lv, x0 + i * colW]));
    const pos = new Map();
    const rows = new Map();
    // gl、gr：这张卡左右两边的空有多宽（连线的竖段走在空里）；没写的就是 gap
    const put = (t, x, gl, gr) => {
      const lane = people ? laneOf(t) : '';
      if (!rows.has(lane)) rows.set(lane, { key: lane, height: 0, stack: new Map() });
      const row = rows.get(lane);
      const y = row.stack.get(x) || 0;
      const tall = high.get(t.id);
      pos.set(t.id, { x, y, h: tall, lane, gl, gr });
      row.stack.set(x, y + tall + ROW_GAP);
      row.height = Math.max(row.height, y + tall + 2 * LANE_PAD);
    };
    // 先排没完成的：按人看时，手上有活的人排在上面，只有做完的活的人排在下面
    for (const t of tasks) put(t, colX.get(level.get(t.id)));
    for (const day of days) {
      day.cols.forEach((col, i) => {
        const gl = i || day.el ? sub : gap;
        const gr = i < day.cols.length - 1 ? sub : gap;
        for (const t of col) put(t, day.colX[i], gl, gr);
      });
    }
    // 摞卡不属于哪个人：按人看时单独占最上面一条，不挤进各人的行里，行高不受它影响
    const pileH = Math.max(0, ...piles.map((d) => high.get(d.el.dataset.id) + PILE_PEEK));
    let bottom = HEAD_H + (people && piles.length ? pileH + 2 * LANE_PAD : 0);
    for (const row of rows.values()) {
      row.top = bottom;
      bottom += row.height;
    }
    for (const ps of pos.values()) ps.y += rows.get(ps.lane).top + LANE_PAD;
    for (const day of piles) {
      const id = day.el.dataset.id;
      pos.set(id, { x: day.x, y: HEAD_H + LANE_PAD, h: high.get(id), w: stackW, lane: '', gr: day.cols.length ? sub : gap });
    }
    const lanes = people ? [...rows.values()] : [];
    // 都做完了、已完成的又展开在图上：原来「正在做」那一列的位置放一句话和「智能加任务」
    const allSet = open && !tasks.length;
    const height = Math.max(bottom, doneSpace ? doneCard.offsetHeight : 0, piles.length ? HEAD_H + pileH + 2 * LANE_PAD : 0, allSet ? HEAD_H + ALLSET_H : 0);
    // recentX：最近做完的那 12 张（默认铺开的）从哪一小列起
    const oldest = days.find((d) => d.recent);
    const recentTasks = new Set(oldest?.tasks.slice(-oldest.recent));
    const recentCol = oldest ? oldest.cols.findIndex((col) => col.some((t) => recentTasks.has(t))) : -1;
    const recentX = recentCol < 0 ? stops[stops.length - 1] ?? 0 : oldest.colX[recentCol];
    // 视图停在哪（画布上的横坐标，要放到窗口左边的那个位置）：home 是没展开时打开停的地方（最左边的窄卡）；展开着的时候只拿它算打开时的缩放
    // （「正在做」起；都做完了就从最近做完的那几小列起），停在哪由 nearDone 定。fitLeft 是「看全部」的左边界：最早铺开的那一块起，
    // 它左边更早几天的摞卡放得下才算进去（见 fit）
    const home = !open ? 0 : cols.length ? x0 - pad : recentX - pad;
    const firstSpread = days.find((d) => d.cols.length);
    const fitLeft = firstSpread ? firstSpread.x - pad : home;
    return {
      viewport: width, open, allSet, lanes, pos, cols, colX, nodeW, stackW, colW, gap, pad, doneSpace, labelW, labelX: open ? 0 : doneSpace, x0, stops, recentX, home, fitLeft,
      // 每一块的最左边：dayX 从左到右，dayAt 按日期查
      dayX: days.map((d) => d.x), dayAt: new Map(days.map((d) => [d.key, d.x])),
      width: x0 + (allSet ? nodeW : cols.length * colW - gap), height,
    };
  }

  const hasGraph = () => !!f.L && f.L.nodes.length + f.L.stacks.length > 0;

  function applyView() {
    world.style.transform = `translate(${f.tx}px, ${f.ty}px) scale(${f.k})`;
    // 泳道横条只跟着纵向缩放，横着始终铺满画布
    lanesEl.style.transform = `translate(0px, ${f.ty}px) scaleY(${f.k})`;
    const left = Math.max(0, f.tx + f.L.labelX * f.k);
    labelsEl.style.transform = `translate(${left}px, ${f.ty}px) scale(${f.k})`;
    const percent = Math.round(f.k * 100) + '%';
    if (zoomValue.textContent !== percent) {
      zoomValue.textContent = percent;
      zoomValue.setAttribute('aria-label', `缩放 ${percent}，恢复默认大小`);
    }
    stickHeads();
  }
  // 已完成的一天铺开得宽时，块头贴着这一块看得见的那部分的左边跟着走：拖到右边几小列也看得到日期和「收回」，最远走到这一块最后一小列上面。
  // 只改块头上的一个样式变量（flow.css 用它平移块头、把块头下面那条线截短），卡片不重排
  function stickHeads() {
    const from = (stickAt() - f.tx) / f.k;
    for (const head of f.L.heads) {
      const dx = Math.round(Math.max(0, Math.min(head.room, from - head.x)));
      if (dx === head.dx) continue;
      head.dx = dx;
      head.el.style.setProperty('--day-dx', dx + 'px');
    }
  }

  function stopMotion() {
    lastMove = Date.now();
    for (const motion of motions) motion.cancel();
    motions.clear();
  }

  // shift：这次重画整张图在画布上往右让了多少（已完成的那几列有增减），视图已经跟着让过了，卡片在屏幕上没动的不用过渡
  function placeNodes(nodes, previous, shift = 0) {
    const animate = previous && !f.pan && !f.drag && !f.link && Date.now() - lastMove > 220 && !reducedMotion();
    for (const node of nodes) {
      const id = node.dataset.id;
      const ps = f.L.pos.get(id);
      node.style.left = ps.x + 'px';
      node.style.top = ps.y + 'px';
      if (!animate) continue;
      const old = previous.pos.get(id);
      const dx = old ? old.x + shift - ps.x : 0;
      if (old && !dx && old.y === ps.y) continue;
      const frames = old
        ? [{ transform: `translate(${dx}px, ${old.y - ps.y}px)` }, { transform: 'translate(0, 0)' }]
        : [{ opacity: 0 }, { opacity: 1 }];
      const motion = node.animate(frames, { duration: 220, easing: 'ease-out' });
      motions.add(motion);
      motion.onfinish = () => motions.delete(motion);
    }
  }
  // 视图平滑移过去（move 里改 f.tx、f.ty、f.k）；开了减少动态效果就直接到位。中途滚动、拖动会停下（stopMotion）
  function glide(move) {
    const layers = [world, lanesEl, labelsEl];
    const from = layers.map((el) => el.style.transform);
    move();
    applyView();
    if (!world.animate || reducedMotion()) return;
    layers.forEach((el, i) => {
      if (!from[i] || from[i] === el.style.transform) return;
      const motion = el.animate([{ transform: from[i] }, { transform: el.style.transform }], { duration: 260, easing: 'ease-out' });
      motions.add(motion);
      motion.onfinish = () => motions.delete(motion);
    });
  }

  function svgPath(d, cls) {
    const p = document.createElementNS(NS, 'path');
    p.setAttribute('d', d);
    if (cls) p.setAttribute('class', cls);
    return p;
  }

  // 跨列和回连时，竖段只走列间空隙，横段取沿途所有卡片之间最近的空档。摞卡比任务卡窄，位置里带着自己的宽度（w）；
  // 已完成的同一天几小列之间的空比别处窄，位置里带着左右两边的空有多宽（gl、gr）。
  function connector(a, b) {
    const { nodeW, gap, pos } = f.L;
    const ga = a.gr ?? gap, gb = b.gl ?? gap;
    const x1 = a.x + (a.w || nodeW), y1 = a.y + a.h / 2;
    const x2 = b.x - 4, y2 = b.y + b.h / 2;
    const mx = (x1 + x2) / 2, my = (y1 + y2) / 2;
    if (b.x - x1 === ga) {
      return { d: `M${x1} ${y1} C${mx} ${y1} ${mx} ${y2} ${x2} ${y2}`, mx, my };
    }
    const out = x1 + ga / 2, into = b.x - gb / 2;
    const blocks = [...pos.values()].filter((p) => p.x > Math.min(out, into) && p.x < Math.max(out, into));
    let above = my, below = my;
    blocks.sort((p, q) => p.y - q.y);
    for (const p of blocks) if (below > p.y - 6 && below < p.y + p.h + 6) below = p.y + p.h + 6;
    for (const p of blocks.reverse()) if (above > p.y - 6 && above < p.y + p.h + 6) above = p.y - 6;
    const y = above >= HEAD_H && my - above <= below - my ? above : below;
    const dir = Math.sign(into - out);
    // 拐弯的圆角不超出空隙：窄的空里圆角小一些，进卡片前留一小段直的，箭头才朝右
    const r1 = Math.min(7, ga / 2, Math.abs(y - y1) / 2), r2 = Math.min(7, Math.max(0, x2 - into - 1), Math.abs(y - y2) / 2);
    const dy1 = Math.sign(y - y1) * r1, dy2 = Math.sign(y2 - y) * r2;
    const d = `M${x1} ${y1} H${out - r1} Q${out} ${y1} ${out} ${y1 + dy1} V${y - dy1} Q${out} ${y} ${out + dir * r1} ${y}` +
      ` H${into - dir * r2} Q${into} ${y} ${into} ${y + dy2} V${y2 - dy2} Q${into} ${y2} ${into + r2} ${y2} H${x2}`;
    return { d, mx: (out + into) / 2, my: y };
  }

  function dependencies(tasks) {
    const up = new Map(), down = new Map();
    for (const t of tasks) down.set(t.id, []);
    for (const t of tasks) {
      const parents = (t.after || []).filter((id) => down.has(id));
      up.set(t.id, parents);
      for (const id of parents) down.get(id).push(t.id);
    }
    return { up, down };
  }

  function chain(id, links) {
    const seen = new Set();
    const stack = [id];
    while (stack.length) {
      const next = stack.pop();
      if (seen.has(next)) continue;
      seen.add(next);
      stack.push(...links.get(next));
    }
    return seen;
  }

  function renderEdges() {
    const { up, pos, byId, pileOf, width, height } = f.L;
    edgesEl.setAttribute('width', width + 40);
    edgesEl.setAttribute('height', height + 40);
    const ancestors = new Map();
    const ancestorsOf = (id) => {
      if (!ancestors.has(id)) ancestors.set(id, chain(id, up));
      return ancestors.get(id);
    };
    function indirect(from, parents) {
      return parents.some((other) => {
        if (other === from) return false;
        if (!ancestorsOf(other).has(from)) return false;
        // 环上节点互为祖先时保留编号小的那条，避免整组连线都被省掉
        return !ancestorsOf(from).has(other) || from > other;
      });
    }
    const paths = [];
    const defs = document.createElementNS(NS, 'defs');
    defs.innerHTML = ['arr', 'arrHot'].map((id) =>
      `<marker id="${id}" viewBox="0 0 8 8" refX="7" refY="4" markerWidth="6" markerHeight="6" orient="auto"><path d="M0 0 8 4 0 8z" fill="var(--${id === 'arr' ? 'ink3' : 'accent'})"/></marker>`).join('');
    paths.push(defs);
    let cut = null;
    f.L.edges = [];
    // 线画到哪张卡上：铺开的就是它自己，没铺开的画到那天的摞卡上；同一对卡之间只画一条，pairs 记着它代表哪几对任务
    const end = (id) => pileOf.get(id) || id;
    const drawn = new Map();
    for (const [to, parents] of up) {
      for (const from of parents) {
        // 有一头是已完成的：颜色淡一些，只能看（点不中、断不开）
        const past = !byId.has(from) || !byId.has(to);
        const picked = !past && f.edge?.from === from && f.edge?.to === to;
        if (!picked && f.sel !== from && f.sel !== to && indirect(from, parents)) continue;
        const a = end(from), b = end(to);
        if (a === b) continue;
        const same = drawn.get(a + '>' + b);
        if (same) {
          same.pairs.push([from, to]);
          continue;
        }
        const c = connector(pos.get(a), pos.get(b));
        if (!past) {
          const hit = svgPath(c.d, 'hit');
          hit.dataset.from = from;
          hit.dataset.to = to;
          paths.push(hit);
        }
        const path = svgPath(c.d, 'wire' + (past ? ' past' : isFrozen(byId.get(from)) ? ' cold' : '') + (picked ? ' pick' : ''));
        const edge = { pairs: [[from, to]], path, picked };
        drawn.set(a + '>' + b, edge);
        f.L.edges.push(edge);
        paths.push(path);
        if (picked) cut = { x: c.mx, y: c.my, from, to };
      }
    }
    if (!cut) f.edge = null;
    edgesEl.replaceChildren(...paths);
    fill(edgeUi, cut ? h('button', { class: 'edge-cut', type: 'button', style: { left: cut.x + 'px', top: cut.y + 'px' },
      title: `${shortTitle(cut.to)}不再等${shortTitle(cut.from)}（也可以按 Delete）`, text: '断开', onclick: cutEdge }) : null);
    highlight();
  }

  function highlight() {
    if (!f.L) return;
    const { up, down, edges, nodes, stacks } = f.L;
    const id = f.link || f.drag?.moved ? null : f.hover || f.focus || f.sel;
    const active = up.has(id);
    const before = active && chain(id, up);
    const after = active && chain(id, down);
    const onChain = (key) => before.has(key) || after.has(key);
    for (const n of nodes) {
      const key = n.dataset.id;
      n.classList.toggle('dim', active && !onChain(key));
      n.classList.toggle('related', active && onChain(key));
    }
    // 摞卡里有这条链上的任务，就跟着一起亮
    for (const { el, ids } of stacks) {
      const lit = active && ids.some(onChain);
      el.classList.toggle('dim', active && !lit);
      el.classList.toggle('related', lit);
    }
    for (const { pairs, path, picked } of edges) {
      const hot = active && pairs.some(([from, to]) => (before.has(from) && before.has(to)) || (after.has(from) && after.has(to)));
      path.classList.toggle('hot', hot);
      path.classList.toggle('dim', active && !hot && !picked);
      path.setAttribute('marker-end', hot || picked ? 'url(#arrHot)' : 'url(#arr)');
    }
  }

  const doneTime = (t) => t.statusSince || t.updated || t.created;
  function doneAge(at) {
    const days = Math.floor((Date.now() - Date.parse(at)) / 86400000);
    return days > 0 ? `${days} 天前` : ago(at);
  }
  // 已完成的两个入口：「展开到图上」（展开以后是「收起」）和「清单」。open：这会儿是不是展开在图上
  function renderDone(done, open) {
    const n = done.length;
    doneCard.hidden = !n || open;
    doneBar.hidden = !n || !open;
    const openBtn = h('button', { class: 'done-act done-open', type: 'button', 'data-keep': 'done:open', 'aria-expanded': String(open),
      'aria-label': open ? `已完成 ${n} 件，收起` : `已完成 ${n} 件，展开到图上`,
      text: open ? '收起' : '展开到图上', onclick: () => setDoneOpen(!open) });
    listBtn = h('button', { class: 'done-act done-listbtn', type: 'button', 'data-keep': 'done:list', 'aria-expanded': String(f.history),
      'aria-label': `已完成 ${n} 件，清单`, text: '清单', onclick: showHistory });
    if (open) {
      fill(doneCard);
      fill(doneBar, h('span', { class: 'done-count' }, '已完成', h('b', { text: n })), openBtn, listBtn);
      return;
    }
    fill(doneBar);
    // 最近做完的 3 件各是一个按钮，点了直接看那件任务
    const rows = done.slice(0, 3).map((t) => h('button', {
      class: 'done-preview', type: 'button', 'data-keep': `row:${t.id}`, title: `${t.title} · ${whoLabel(t.who)}`,
      'aria-label': `${t.title}，${whoLabel(t.who)}，看详情`, onclick: (e) => select(t.id, '', e.detail === 0, `row:${t.id}`),
    },
    h('span', { class: 'done-title', text: t.title }), whoAvatar(t.who), h('small', { text: doneAge(doneTime(t)) })));
    // 键盘走到窄卡上的按钮时，窄卡要在看得见的地方（自动刷新重画后把焦点放回来的那一下不算，见 quiet）
    for (const btn of [openBtn, listBtn, ...rows]) {
      btn.addEventListener('focus', () => {
        if (!quiet && btn.matches(':focus-visible')) revealBox({ x: 0, y: 0, h: doneCard.offsetHeight }, doneCard.offsetWidth, 0);
      });
    }
    fill(doneCard, h('span', { class: 'done-heading' }, '已完成', h('b', { text: n })),
      h('span', { class: 'done-acts' }, openBtn, listBtn), rows);
  }

  // 重画前记下键盘焦点停在哪个按钮上（展开、清单、窄卡上最近做完的那几行、摞卡、点开的那一天的块头），重画后放回去
  const keepers = () => [...world.querySelectorAll('[data-keep]'), ...doneBar.querySelectorAll('[data-keep]')];
  function keptFocus() {
    const a = document.activeElement;
    return a?.dataset?.keep && (world.contains(a) || doneBar.contains(a)) ? a.dataset.keep : null;
  }
  function refocus(keep) {
    if (keep) keepers().find((el) => el.dataset.keep === keep)?.focus({ preventScroll: true });
  }

  // 窗口里横着能放下画布上多宽（右边的面板挡住的不算）
  function roomFor(k = f.k) {
    return (canvas.getBoundingClientRect().width - 24 - (panel.hidden ? 0 : panel.offsetWidth + 14)) / k;
  }
  // 已完成的展开着时默认看哪里（打开任务图、点「展开到图上」都停在这）：给出该放到窗口左边的那个横坐标。
  // 「正在做」整列看得见的前提下，往左带上最近做完的那 12 张所在的几小列；窗口窄就少带几列，至少带挨着它的那一小列。
  // 带到的那一小列所在的那一块整块放得下，就从这一块的最左边起：「更早的」那张摞卡和块头不被窗口左边切掉一截
  function nearDone(k = f.k) {
    const L = f.L;
    const room = roomFor(k);
    const fits = (x) => L.x0 + L.nodeW - (x - L.pad) <= room;
    const stop = Math.max(L.stops.find(fits) ?? L.stops[L.stops.length - 1], L.recentX);
    const block = Math.max(...L.dayX.filter((x) => x <= stop));
    return (fits(block) ? block : stop) - L.pad;
  }
  // 画布上看得见的那部分从屏幕上哪里起（横着）：按人看时职位名片盖着左边一条，从名片右边起
  const stickAt = () => (f.L.lanes.length ? Math.max(0, f.tx + f.L.labelX * f.k) + f.L.labelW * f.k : 12);
  // 没完成的那几列横着在不在视野里：「正在做」那一列的左边没出窗口右边就算（正拖到后面几列在看也算）；
  // 它整列在窗口右边外面（正在左边看更早几天）才不算。被右边面板挡住的地方不算窗口里
  function undoneSeen(L) {
    const wide = canvas.getBoundingClientRect().width - (panel.hidden ? 0 : panel.offsetWidth + 14);
    return L.x0 * f.k + f.tx < wide;
  }
  // 视野里有没有卡（没完成的、已完成的、摞卡都算；被右边面板挡住的不算）
  function anySeen() {
    const r = canvas.getBoundingClientRect();
    const wide = r.width - (panel.hidden ? 0 : panel.offsetWidth + 14);
    const x1 = -f.tx / f.k, x2 = (wide - f.tx) / f.k;
    const y1 = -f.ty / f.k, y2 = (r.height - f.ty) / f.k;
    for (const p of f.L.pos.values()) {
      if (p.x + (p.w || f.L.nodeW) > x1 && p.x < x2 && p.y + p.h > y1 && p.y < y2) return true;
    }
    return false;
  }
  // 收起、铺开、收回这类重排之后：视野里一张卡都没有，就回到打开时停的地方（「正在做」那一列），不让人对着一块空白
  function backIfBlank() {
    if (hasGraph() && !anySeen()) fit(true);
  }

  // 展开到图上、收起：记在这台电脑上，下次打开还是这样
  function setDoneOpen(open) {
    f.doneOpen = open;
    localStorage.setItem('zk.flowDone', open ? 'open' : 'closed');
    render('done');
    glide(() => {
      // 展开的那一下，移到最近做完的那一块和「正在做」都看得到的地方；收起以后窄卡在最左边：
      // 正看着「正在做」或更早那几列的，带回到窄卡和「正在做」都看得到的地方；已经拖到后面几列去看的不动
      if (f.L.open) f.tx = 12 - nearDone() * f.k;
      else if (f.tx > 12 - f.L.x0 * f.k) f.tx = 12;
      backIfBlank();
    });
    refocus('done:open');
  }
  // 点摞卡，那一天整天铺开；点那一天的块头，收回到默认的样子（最近做完的那几张留着，更早的回到摞卡）。点的那一块留在原地，右边的跟着让
  function setDay(key, open) {
    if (open) f.dayOpen.add(key);
    else f.dayOpen.delete(key);
    render('day');
    glide(() => {
      // 收回时可能正拖到这一块右边几小列在看（块头是跟着视野走的）：这一块窄回去了，把它的最左边带回视野里，就在刚才块头在的地方
      const x = open ? undefined : f.L.dayAt.get(key);
      if (x !== undefined && x * f.k + f.tx < stickAt()) f.tx = stickAt() - x * f.k;
      backIfBlank();
    });
    refocus(`${open ? 'day' : 'stack'}:${key}`);
  }

  function showHistory() {
    if (f.history) return select(null);
    select(null);
    closeMonPanel();
    f.history = true;
    listBtn?.setAttribute('aria-expanded', 'true');
    renderHistory(true);
    panel.scrollTop = 0;
    panel.querySelector('button')?.focus({ preventScroll: true });
  }

  function renderHistory(force = false) {
    panel.hidden = false;
    delete panel.dataset.id;
    const sig = JSON.stringify([f.L.done.map((t) => [t.id, t.title, t.who, doneTime(t)]), S.roleAvatars, S.roles.map((r) => [r.id, r.name, r.faceUrl, r.crop?.face])]);
    if (!force && f.historySig === sig) return;
    f.historySig = sig;
    const scroll = panel.scrollTop;
    const focusId = panel.contains(document.activeElement) ? document.activeElement.dataset?.id || null : null;
    const rows = [];
    let lastDay;
    for (const t of f.L.done) {
      const at = doneTime(t);
      const day = at ? new Date(at).toLocaleDateString('zh-CN', { year: 'numeric', month: 'long', day: 'numeric' }) : '时间未知';
      if (day !== lastDay) rows.push(h('h4', { text: day }));
      lastDay = day;
      rows.push(h('button', { class: 'done-row', type: 'button', 'data-id': t.id, title: t.title, onclick: (e) => select(t.id, '', e.detail === 0) },
        h('span', { class: 'done-title', text: t.title }), whoAvatar(t.who), h('span', { text: whoLabel(t.who) }), h('time', { text: at ? hhmm(at) : '' })));
    }
    fill(panel, h('h3', {}, `已完成 ${f.L.done.length}`,
      h('button', { class: 'btn small', type: 'button', text: '关闭', onclick: () => select(null) })),
      h('div', { class: 'done-list' }, rows));
    panel.scrollTop = scroll;
    if (focusId) panel.querySelector(`.done-row[data-id="${CSS.escape(focusId)}"]`)?.focus({ preventScroll: true });
  }

  function waitLabel(t, byId) {
    if (isFrozen(t)) return h('span', { class: 'fz', title: '项目经理不会开始，点开卡片可解冻' }, snowIcon(), '已冻结');
    const thaw = thawWait(t);
    const titles = (thaw || t.after || []).map((id) => byId.get(id)?.title).filter(Boolean);
    if (!titles.length) return null;
    const suffix = thaw ? '解冻' : '';
    const text = (titles.length === 1 ? `等「${titles[0]}」` : `等 ${titles.length} 件`) + suffix;
    return h('span', { class: thaw ? 'fz wait' : 'wait', title: titles.map((title) => `等「${title}」${suffix}`).join('\n') },
      thaw ? snowIcon() : null, h('span', { text }));
  }

  function taskNode(t, live, byId) {
    const ex = extrasOf(t, live);
    const name = whoLabel(t.who);
    const doing = t.status === 'doing';
    const wait = t.status === 'todo' || isFrozen(t) ? waitLabel(t, byId) : null;
    // 底下一行没有别的可写时，编号提到名字那一行，卡片矮一截
    const foot = !!(wait || ex.sess);
    const jobs = taskJobs(t);
    // 待验收的：最近那项外派任务验没验过，写一句；每条检查在右边的面板里看
    const brief = t.status === 'review' ? jobs.map(checkBrief).filter(Boolean).pop() : null;
    // 分工清单：一人一行，谁干了哪一部分。点某一行，右边面板打开并滚到那个人
    const parts = partsFor(t);
    // 每项外派的提示跟着它那一段走，卡片底下只占一行
    const notes = new Map();
    const net = [];
    const waiting = [];
    for (const j of jobs) {
      const note = jobNetNote(j);
      if (!note) continue;
      notes.set(j.id, note);
      const p = parts.find((x) => x.key === j.id);
      const who = p ? partName(partPerson(p).name, p.coveringName) : [jobWorkerName(j), coverText(j)].filter(Boolean).join(' ');
      const line = `${who} ${note}`;
      net.push(line);
      if (j.retrying && j.netRetryAt) waiting.push(line);
    }
    // 已经重试、重试用尽的也有网络提示，但不能算作仍在等待
    const netText = waiting.length > 1 ? `${waiting.length} 项在等网络重试` : waiting[0] || net.at(-1);
    const id = h('span', { class: 'id', text: t.id });
    const node = h('div', {
      class: `node st-${t.status}${isFrozen(t) ? ' frozen' : ''}${thawWait(t) ? ' thaw' : ''}${f.sel === t.id ? ' sel' : ''}${flashing(t.id) ? ' flash' : ''}`,
      'data-id': t.id, tabindex: '0', role: 'button', title: t.note || t.title,
    },
    h('div', { class: 'nt', text: t.title, title: t.title }),
    h('div', { class: 'nm' }, whoAvatar(t.who), h('span', { class: 'owner', text: name, title: name }),
      // 清单里正在做的那一行自己带着转圈和用时，名字旁边不再转一个
      !doing ? stChip(t.status) : parts.some((p) => p.status === 'running') ? null : h('span', { class: 'spin', role: 'img', 'aria-label': ST.doing, title: ST.doing }), foot ? null : id),
    ex.live ? h('div', { class: 'step', title: ex.live, text: ex.live }) : null,
    partsList(parts, 4, notes),
    netText || brief ? h('div', { class: 'pl-foot' }, netText ? h('span', { class: 'pl-note', text: netText, title: net.join('\n') }) : null, brief ? h('span', { class: `ck-brief ${brief.cls}`, text: brief.text }) : null) : null,
    !foot ? null : h('div', { class: 'node-foot' }, wait,
      ex.sess ? h('span', { class: 'sess-tag', text: sessionLabel(ex.sess, 10), title: `${sessionLabel(ex.sess)}在做` }) : null,
      id),
    port(t, 'in'), port(t, 'out'));
    return bindNode(node, t);
  }

  // 已完成的卡：比没完成的安静、矮，只写标题、负责人、完成时间，下面一排参与的人的小头像加一句话（谁干了什么停上去看，点开看详细的）；
  // 只读，没有拉线的小圆点，不能拖去换人
  function doneNode(t) {
    const name = whoLabel(t.who);
    const at = doneTime(t);
    const day = doneDayKey(at);
    // 哪一天块头上写着，卡上只写几点：同一天的几小列里看得出先后
    const when = day ? hhmm(at) : '';
    const tick = h('span', { class: 'done-at', title: day ? `${ST.done} · ${new Date(at).toLocaleString('zh-CN')}` : ST.done });
    tick.innerHTML = `<svg viewBox="0 0 12 12" role="img" aria-label="${ST.done}">${ST_ICON.done}</svg>`;
    if (when) tick.append(h('time', { text: when }));
    const node = h('div', {
      class: `node past st-done${f.sel === t.id ? ' sel' : ''}${flashing(t.id) ? ' flash' : ''}`,
      'data-id': t.id, tabindex: '0', role: 'button', title: t.note || t.title,
    },
    h('div', { class: 'nt', text: t.title, title: t.title }),
    h('div', { class: 'nm' }, whoAvatar(t.who), h('span', { class: 'owner', text: name, title: name }), tick),
    partFacesEl(partsFor(t)));
    return bindNode(node, t);
  }

  // 摞卡：一天里没铺开的那些，写日期、件数和做得最多的几个负责人。整天都没铺开的写「12 月 17 日 5 件」；
  // 只铺开了最近几张的，放在这一块的最左边，写「今天更早的 33 件」。点一下，这一天整天铺开
  function stackCard(day, now) {
    const label = doneDayLabel(day.key, now);
    const part = day.spread.length > 0;
    const name = part ? `${label}更早的` : label;
    const n = day.piled.length;
    const count = new Map();
    for (const t of day.piled) count.set(laneOf(t), (count.get(laneOf(t)) || 0) + 1);
    const who = [...count].sort((a, b) => b[1] - a[1]).slice(0, 3).map(([lane]) => lane);
    const id = `day:${day.key}`;
    const el = h('button', {
      class: 'done-stack', type: 'button', 'data-id': id, 'data-keep': `stack:${day.key}`, 'aria-expanded': 'false',
      'aria-label': `${name} ${n} 件，铺开这一天`, title: `${name} · ${n} 件（${who.map(whoLabel).join('、')}${count.size > who.length ? ' 等' : ''}），点一下铺开`,
      onclick: () => setDay(day.key, true),
    },
    // 日期和「更早的」各是一段：放不下一行时整段换到下一行，不从中间断开
    h('span', { class: 'ds-day' }, h('span', { text: label }), part ? h('span', { text: '更早的' }) : null),
    h('span', { class: 'ds-meta' }, h('b', { text: `${n} 件` }), h('span', { class: 'ds-faces' }, who.map((w) => whoAvatar(w)))));
    el.addEventListener('focus', () => {
      if (!quiet && el.matches(':focus-visible')) revealBox(f.L.pos.get(id));
    });
    return el;
  }

  // 已完成那一天的块头：写日期和这一天一共几件（铺开的加摞卡里的），画在这一块的最左边，样子和别的列头一样。
  // 一块不止一列宽时（span）下面有一条细线画到这一块的右边，块头还会跟着视野走（stickHeads）。整天是用户点开的才是按钮，点一下收回到默认的样子
  function dayHead(day, now) {
    const label = doneDayLabel(day.key, now);
    const n = day.tasks.length;
    const attrs = { class: 'col-head past' + (day.w > f.L.nodeW ? ' span' : ''), style: { left: day.x + 'px', '--day-w': day.w + 'px' } };
    const kids = [h('span', { class: 'cn', text: label }), h('span', { class: 'col-count', text: n })];
    if (!day.opened) return h('div', attrs, kids);
    const head = h('button', {
      ...attrs, type: 'button', 'data-keep': `day:${day.key}`, 'aria-expanded': 'true',
      'aria-label': `${label} ${n} 件，收回这一天`, title: '收回这一天', onclick: () => setDay(day.key, false),
    },
    kids, h('span', { class: 'col-fold', text: '收回' }));
    head.addEventListener('focus', () => {
      // 块头跟着视野走过的，按它现在在的地方算
      if (!quiet && head.matches(':focus-visible')) revealBox({ x: day.x + (f.L.heads.find((s) => s.el === head)?.dx || 0), y: 0, h: HEAD_H });
    });
    return head;
  }

  // 没完成的卡和已完成的卡共用：悬停、聚焦点亮前后整条链，点击或回车打开右边的面板
  function bindNode(node, t) {
    node.addEventListener('pointerdown', (e) => nodeDown(e, t, node));
    node.addEventListener('pointerenter', () => { f.hover = t.id; highlight(); });
    node.addEventListener('pointerleave', () => { f.hover = null; highlight(); });
    node.addEventListener('focus', () => {
      // 鼠标按下时焦点也会落上来：正按着拖（拖卡片、按着做完的卡拖画布、拉线）就不挪视图，不然和拖动打架
      if (!f.drag && !f.pan && !f.link && f.focus !== t.id) {
        f.hover = null;
        reveal(t.id);
      }
      f.focus = t.id;
      highlight();
    });
    node.addEventListener('blur', () => { f.focus = null; highlight(); });
    node.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        select(t.id, '', true);
      }
    });
    return node;
  }

  // by：这次重画是谁引起的，决定画面上哪里不动。
  //   'day'：点摞卡、点块头，点的那一块留在原地；
  //   'done'：点展开、收起，没完成的各列在屏幕上不动（接着 setDoneOpen 再挪到该看的地方）；
  //   不写：自动刷新这类。没完成的那几列在视野里，它们在屏幕上不动；「正在做」整列在窗口右边外面（正在左边看更早几天），视图不动，眼前的卡留在原地
  function syncPanelTop() {
    const surface = f.group === 'table' ? $('flowTable') || canvas : canvas;
    panel.style.top = (surface.offsetTop || canvas.offsetTop) + 18 + 'px';
  }
  function render(by = '') {
    const all = T.tasks;
    const isTable = f.group === 'table';
    $('view-flow').classList.toggle('is-table', isTable);
    if (isTable) {
      f.L = null;
      canvas.hidden = true;
      zoom.hidden = true;
      doneCard.hidden = true;
      doneBar.hidden = true;
      ticker.hidden = true;
      $('flowEmpty').hidden = true;
      renderBar(all);
      renderFreezeBar(all);
      window.partsTable?.render?.({
        container: $('view-flow'),
        anchor: canvas,
        tasks: all,
        partsState: partsOf.get(T.project) || { tasks: {}, loaded: false, failed: false, reading: null },
        roles: S.roles,
        project: T.project,
        sel: f.sel,
        selWho: f.selWho,
        stChip,
        doneTime,
        onSelect: (id, who, keyboard) => select(id, who, keyboard),
        onFilterChange: () => {
          renderBar(T.tasks);
          renderFreezeBar(T.tasks);
        },
        onAddPlan: openPlan,
        onAddTask: addTask,
      });
      syncPanelTop();
      return;
    }
    canvas.hidden = false;
    window.partsTable?.hide?.();
    const level = taskLevels(all);
    const tasks = taskOrder(all, level);
    const done = all.filter((t) => t.status === 'done').sort((a, b) => (Date.parse(doneTime(b)) || 0) - (Date.parse(doneTime(a)) || 0) || taskNum(b) - taskNum(a));
    const previous = f.L;
    const focused = nodesEl.contains(document.activeElement) ? f.focus : null;
    const kept = keptFocus();
    f.focus = f.hover = null;
    if (!done.length) {
      f.history = false;
      f.historySig = '';
    }
    if (!all.length) {
      panel.hidden = true;
      f.sel = null;
      f.selFrom = null;
      f.edge = null;
    }
    // 已完成的展开到图上：一天一块，最近做完的那 12 张和用户点开的那几天画成卡片，其余的收在摞卡里。
    // 按进度看一小列最多 6 张；按人看各行排各的，一行里最多摞 3 张高
    const now = Date.now();
    const person = f.group === 'person';
    const days = f.doneOpen ? doneColumns(done, { at: doneTime, open: f.dayOpen, per: person ? DONE_PER_LANE : DONE_PER, lane: person ? laneOf : undefined }) : [];
    const open = days.length > 0;
    renderBar(all);
    renderFreezeBar(all);
    renderTicker();
    renderDone(done, open);
    zoom.hidden = !tasks.length && !open;
    const empty = $('flowEmpty');
    empty.hidden = !!tasks.length || open;
    if (!tasks.length) {
      fill(empty, h('div', { class: 'empty-card' },
        done.length ? null : h('div', { class: 'empty-faces' }, S.roles.slice(0, 5).map((r) => avatar(r))),
        h('h2', { text: done.length ? '都做完了' : '任务图还是空的' }),
        done.length ? null : h('p', { text: '把想法告诉项目经理，项目经理会在这里排出每一步：做什么、交给谁、要等哪几步。' }),
        h('div', { class: 'acts' }, h('button', { class: 'btn primary', type: 'button', text: '智能加任务', onclick: openPlan }),
          done.length ? null : h('button', { class: 'btn', type: 'button', text: '手动加任务', onclick: addTask }))));
    }
    const live = liveActions(tasks);
    const byId = new Map(tasks.map((t) => [t.id, t]));
    const nodes = tasks.map((t) => taskNode(t, live, byId));
    for (const day of days) {
      day.nodes = day.spread.map(doneNode);
      day.el = day.piled.length ? stackCard(day, now) : null;
    }
    const piles = days.filter((d) => d.el);
    const L = f.L = {
      ...layout(tasks, level, nodes, done, days),
      // 展开时已完成的也算在前后关系里（线照画、整条链照亮）；没展开时和以前一样只看没完成的
      ...dependencies(open ? [...tasks, ...done] : tasks),
      nodes: [...days.flatMap((d) => d.nodes), ...nodes],
      stacks: piles.map((d) => ({ el: d.el, ids: d.piled.map((t) => t.id) })),
      // 没铺开的任务 → 它那天的摞卡
      pileOf: new Map(piles.flatMap((d) => d.piled.map((t) => [t.id, d.el.dataset.id]))),
      byId, done,
      // 会跟着视野走的块头（不止一列宽的那几块），下面画好了再填
      heads: [],
    };
    empty.style.left = done.length ? L.doneSpace + 12 + 'px' : '';
    // 已完成的那几列有增减时，「正在做」往后的各列在屏幕上不动
    let shift = by !== 'day' && previous && f.fitted && (previous.open || L.open) ? L.x0 - previous.x0 : 0;
    // 自动刷新时「正在做」那一列在窗口右边外面（正在左边看更早几天，刚好又做完一件）：更早那几天在画布上的位置本来就不变，视图不动，眼前的卡就留在原地
    if (shift && !by && !undoneSeen(previous)) shift = 0;
    f.tx -= shift * f.k;
    placeNodes([...L.nodes, ...L.stacks.map((s) => s.el)], previous, shift);
    labelsEl.hidden = !L.lanes.length;
    labelsEl.style.height = L.height + 'px';
    fill(lanesEl, L.lanes.map((l) => h('div', { class: 'lane', 'data-lane': l.key, style: { top: l.top + 'px', height: l.height + 'px' } })));
    const busy = new Set(tasks.map(laneOf));
    fill(labelsEl, L.lanes.map((l) => {
      const r = l.key === 'user' ? null : roleById(l.key);
      const name = l.key === 'user' ? '你' : r?.name || '原职位已删除';
      // 职位删掉了、这一行只剩做完的活：没有要改派的
      const detail = l.key === 'user' ? '拍板、验收' : r ? prettyModel(r.model) : busy.has(l.key) ? '记得把任务改派给别人' : '';
      return h('div', { class: 'lane-label', title: detail ? `${name} · ${detail}` : name, style: { top: l.top + l.height / 2 + 'px' } },
        l.key === 'user' ? avatar('user') : avatar(r), h('div', {}, h('b', { text: name }), detail ? h('small', { text: detail }) : null));
    }));
    const spreadDays = days.filter((d) => d.nodes.length);
    const dayHeads = spreadDays.map((d) => dayHead(d, now));
    L.heads = spreadDays.map((d, i) => ({ el: dayHeads[i], x: d.x, room: d.w - L.nodeW, dx: 0 })).filter((s) => s.room > 0);
    fill(colsEl, dayHeads,
      L.cols.map((lv) => colHead(tasks.filter((t) => level.get(t.id) === lv), lv, L.colX.get(lv))),
      L.allSet ? h('div', { class: 'flow-allset', style: { left: L.x0 + 'px' } }, h('b', { text: '都做完了' }),
        h('button', { class: 'btn small primary', type: 'button', text: '智能加任务', onclick: openPlan })) : null);
    renderEdges();
    if (!f.fitted || !hasGraph()) fit(true);
    else applyView();
    if (focused && L.pos.has(focused)) {
      f.focus = focused;
      L.nodes.find((n) => n.dataset.id === focused).focus({ preventScroll: true });
    } else {
      // 自动刷新把焦点放回原来的按钮：不挪视图。用户自己点的展开、收起、铺开、收回不拦（键盘按的，焦点落到的按钮要看得见）
      quiet = !by;
      refocus(kept);
      quiet = false;
    }
  }

  // 卡片左右边缘中间的小圆点：从右边的点拖出去 = 那张卡要等这张；从左边的点拖出去 = 这张卡要等那张
  function port(t, side) {
    const el = h('span', { class: `port ${side}`, title: side === 'out' ? `拖到别的卡片上，让它等「${t.title}」做完` : `拖到别的卡片上，让「${t.title}」等它做完` });
    el.addEventListener('pointerdown', (e) => linkStart(e, t, side));
    return el;
  }

  function closeColumnMenu() {
    const menu = colsEl.querySelector('.col-menu.open');
    if (!menu) return;
    menu.classList.remove('open');
    menu.hidden = true;
    const more = menu.parentNode.querySelector('.col-more');
    more.setAttribute('aria-expanded', 'false');
    return more;
  }
  document.addEventListener('pointerdown', (e) => {
    if (!e.target.closest('.col-head')) closeColumnMenu();
  });

  function colHead(here, lv, x) {
    const name = ['正在做', '可以开始', '接着做', '再往后'][lv] || '';
    const head = h('div', { class: 'col-head' + (lv === 0 ? ' current' : ''), style: { left: x + 'px' } },
      name ? h('span', { class: 'cn', text: name }) : null, h('span', { class: 'col-count', text: here.length }));
    const cold = here.filter(isFrozen);
    const warm = here.filter((t) => t.status === 'todo' && !isFrozen(t));
    if (!cold.length && !warm.length) return head;
    const action = (items, freeze) => {
      const verb = freeze ? '冻结' : '解冻';
      return h('button', { class: 'col-btn', type: 'button', title: `${verb}这一列的 ${items.length} 个任务`,
        onclick: () => {
          closeColumnMenu();
          setFrozen(items.map((t) => t.id), freeze, (n) => `已${verb}这一列的 ${n} 个任务`);
        } }, snowIcon(), verb + '此列');
    };
    const menu = h('div', { class: 'col-menu', hidden: true }, cold.length ? action(cold, false) : null, warm.length ? action(warm, true) : null);
    const label = `${name || '再往后'}，列操作`;
    const more = h('button', { class: 'col-more' + (cold.length ? ' cold' : ''), type: 'button', 'aria-label': label, title: label,
      'aria-expanded': 'false', onclick: () => {
        const open = menu.hidden;
        closeColumnMenu();
        if (!open) return;
        menu.hidden = false;
        menu.classList.add('open');
        more.setAttribute('aria-expanded', 'true');
        menu.querySelector('button').focus({ preventScroll: true });
      } }, cold.length ? snowIcon() : null, icon('more'));
    more.addEventListener('focus', () => {
      if (more.matches(':focus-visible')) revealBox({ x, y: 0, h: HEAD_H + 76 });
    });
    head.append(more, menu);
    head.addEventListener('focusout', (e) => {
      if (e.relatedTarget && !head.contains(e.relatedTarget)) closeColumnMenu();
    });
    return head;
  }

  async function setFrozen(ids, frozen, done) {
    try {
      const r = await api(tasksUrl(T.project, '/freeze'), { method: 'POST', body: { ids, frozen } });
      await reload();
      const n = r.ids?.length || 0;
      if (!n) toast(frozen ? '没有可以冻结的任务' : '没有冻结的任务');
      else if (frozen) toast(done(n));
      else thawToast(done(n));
      return n;
    } catch (e) {
      toast(e.message, true);
      return 0;
    }
  }

  function renderFreezeBar(all) {
    const cold = all.filter(isFrozen);
    freezeBar.hidden = !cold.length;
    if (cold.length)
      fill(
        freezeBar,
        snowIcon(),
        h('span', { class: 'fz-text', text: `${cold.length} 个任务已冻结：项目经理不会开始，正在做的不受影响；新加的任务也会默认冻结。` }),
        h('button', { class: 'btn small', type: 'button', text: '全部解冻', onclick: () => setFrozen(cold.map((t) => t.id), false, () => '已全部解冻') }),
      );
    // 右边面板从画布顶上开始，不压住提示条
    syncPanelTop();
  }

  function renderBar(tasks) {
    const count = {};
    for (const t of tasks) count[t.status] = (count[t.status] || 0) + 1;
    const P = plans.get(T.project);
    canvas.setAttribute('aria-label', f.group === 'person' ? instructions : instructions.replace('把任务拖到另一行就换人', '切到按人后，把任务拖到另一行就换人'));
    function groupButton(value, text) {
      const on = f.group === value;
      return h('button', { class: on ? 'on' : '', type: 'button', text, 'data-group': value, 'aria-pressed': String(on),
        onclick: () => {
          if (on) return;
          const wasTable = f.group === 'table';
          f.group = value;
          localStorage.setItem('zk.flowGroup', value);
          if (wasTable) window.partsTable?.hide?.();
          if (value === 'table') {
            f.edge = null;
            f.history = false;
            f.historySig = '';
            listBtn?.setAttribute('aria-expanded', 'false');
            f.L = null;
            if (!f.sel) panel.hidden = true;
          }
          f.fitted = false;
          f.sig = '';
          render();
          $('flowBar').querySelector(`[data-group="${value}"]`).focus({ preventScroll: true });
        } });
    }
    const bar = $('flowBar');
    const actEl = document.activeElement;
    const keepGroup = bar.contains?.(actEl) ? actEl?.dataset?.group || '' : '';
    const keepFilter = !keepGroup && bar.contains?.(actEl) && actEl?.classList?.contains?.('pt-filter');
    fill(bar,
      h('button', { class: 'btn small primary', type: 'button', title: P?.phase === 'running' ? `${pmName()}正在拆任务` : P?.phase === 'done' ? '拆好了，点开确认' : P?.phase === 'failed' ? '没拆成，点开看原因' : `说说想做什么，${pmName()}帮你拆成任务`, onclick: openPlan },
        P?.phase === 'running' ? h('span', { class: 'spin light' }) : P?.phase === 'done' || P?.phase === 'failed' ? h('span', { class: 'plan-dot' + (P.phase === 'failed' ? ' bad' : '') }) : null,
        '智能加任务'),
      h('button', { class: 'btn small', type: 'button', text: '手动加任务', onclick: addTask }),
      h('div', { class: 'seg', role: 'group', 'aria-label': '任务分组' }, groupButton('progress', '按进度'), groupButton('person', '按人'), groupButton('table', '分工表')),
      f.group === 'table' ? window.partsTable?.filterChip?.() : null,
      h('div', { class: 'legend' }, Object.keys(ST).filter((s) => count[s]).map((s) =>
        h('span', { title: `${ST[s]} ${count[s]}`, 'aria-label': `${ST[s]} ${count[s]}` }, stChip(s), String(count[s])))));
    if (keepGroup) bar.querySelector(`[data-group="${keepGroup}"]`)?.focus({ preventScroll: true });
    else if (keepFilter) (bar.querySelector('.pt-filter') || bar.querySelector(`[data-group="${f.group}"]`))?.focus({ preventScroll: true });
  }

  function fit(readable) {
    if (!f.L) return;
    const r = canvas.getBoundingClientRect();
    const L = f.L;
    const availW = r.width - 24 - (panel.hidden ? 0 : panel.offsetWidth + 14);
    const availH = r.height - (ticker.hidden ? 62 : 108);
    if (!readable) stopMotion();
    // 从画布上的 from 起往右全放进窗口，要缩到多少
    const scale = (from) => Math.max(0.01, Math.min(1, availW / (L.width - from), availH / L.height));
    // 「看全部」把铺开的已完成也算进去，从最早铺开的那一块算起；它左边更早几天的摞卡很小，一起放进来还不低于 FIT_MIN 就也算上
    const far = L.open ? L.stops[0] - L.pad : L.fitLeft;
    let left = readable ? L.home : scale(far) >= FIT_MIN ? far : L.fitLeft;
    const all = scale(left);
    // 首屏至少放下前两列；再远的列可以平移查看。
    const first = L.x0 - left + Math.min(2, L.cols.length) * L.colW - L.gap;
    f.k = readable && all < 0.85 ? Math.max(0.85, Math.min(1, availW / first)) : all;
    // 「看全部」时已完成的铺开得多、装不下：不缩到看不清，停在 FIT_MIN。没完成的各列放得下就都留着，再往左能带几小列、几张摞卡就带几个；
    // 连没完成的都放不下，就保证「正在做」和它左边最近的那几小列在视野里，其余的拖着看
    if (!readable && L.open && all < FIT_MIN) {
      f.k = FIT_MIN;
      const whole = L.stops.find((x) => L.width - (x - L.pad) <= availW / FIT_MIN);
      left = whole === undefined ? nearDone(FIT_MIN) : whole - L.pad;
    }
    // 打开时已完成的展开着：停的地方和刚点完「展开到图上」一样（「正在做」和它左边最近的那一块），不用自己往左拖才看得到
    if (readable && L.open) left = nearDone(f.k);
    const any = hasGraph();
    if (!any) f.k = 1;
    f.tx = 12 - left * f.k;
    f.ty = 12;
    f.fitted = any;
    applyView();
  }
  function zoomBy(m, cx, cy) {
    const r = canvas.getBoundingClientRect();
    stopMotion();
    const px = cx ?? (r.width - (panel.hidden ? 0 : panel.offsetWidth + 14)) / 2;
    const py = cy ?? r.height / 2;
    const k2 = Math.max(Math.min(0.3, f.k), Math.min(2, f.k * m));
    f.tx = px - ((px - f.tx) * k2) / f.k;
    f.ty = py - ((py - f.ty) * k2) / f.k;
    f.k = k2;
    applyView();
  }
  // 卡片不在看得见的地方（被职位名片、右边面板、底部动态挡着也算）就挪过去
  function reveal(id) {
    const ps = f.L?.pos.get(id);
    if (ps) revealBox(ps);
  }
  function revealBox(ps, width = ps.w || f.L.nodeW, inset = labelsEl.hidden ? 0 : labelsEl.offsetWidth) {
    const r = canvas.getBoundingClientRect();
    const left = inset * f.k + 12;
    const right = r.width - (panel.hidden ? 16 : panel.offsetWidth + 26);
    const bottom = r.height - (ticker.hidden ? 50 : 100);
    const x1 = ps.x * f.k + f.tx;
    const x2 = (ps.x + width) * f.k + f.tx;
    const y1 = ps.y * f.k + f.ty;
    const y2 = (ps.y + ps.h) * f.k + f.ty;
    if (x1 < left) f.tx += left - x1;
    else if (x2 > right) f.tx -= Math.min(x2 - right, x1 - left);
    if (y1 < 12) f.ty += 12 - y1;
    else if (y2 > bottom) f.ty -= Math.min(y2 - bottom, y1 - 12);
    applyView();
  }

  // ---------- 拖动、缩放、点线 ----------
  canvas.addEventListener(
    'wheel',
    (e) => {
      e.preventDefault();
      if (!hasGraph()) return;
      const r = canvas.getBoundingClientRect();
      if (e.ctrlKey || e.metaKey) zoomBy(Math.exp(-e.deltaY * 0.01), e.clientX - r.left, e.clientY - r.top);
      else {
        stopMotion();
        f.tx -= e.deltaX;
        f.ty -= e.deltaY;
        applyView();
      }
      if (f.link) linkHover();
    },
    { passive: false },
  );
  canvas.addEventListener('pointerdown', (e) => {
    if (e.target.closest('.node, button, .flow-donebar') || e.button !== 0 || f.link) return;
    if (!hasGraph()) return select(null);
    stopMotion();
    // 按在线上：没拖动就算点中这条线，拖了就是拖画布
    const hit = e.target.closest('path.hit');
    f.pan = { x: e.clientX, y: e.clientY, tx: f.tx, ty: f.ty, moved: false, edge: hit ? { from: hit.dataset.from, to: hit.dataset.to } : null };
    canvas.setPointerCapture(e.pointerId);
    canvas.classList.add('panning');
  });
  canvas.addEventListener('pointermove', (e) => {
    if (f.link) linkMove(e);
    else if (f.pan) {
      const dx = e.clientX - f.pan.x;
      const dy = e.clientY - f.pan.y;
      if (Math.abs(dx) + Math.abs(dy) > 3) f.pan.moved = true;
      f.tx = f.pan.tx + dx;
      f.ty = f.pan.ty + dy;
      applyView();
    } else if (f.drag) dragMove(e);
  });
  const endPointer = (e) => {
    if (f.link) linkEnd(e.type === 'pointercancel');
    else if (f.pan) {
      const { moved, edge, open, who } = f.pan;
      f.pan = null;
      canvas.classList.remove('panning');
      if (moved) {
        // 按着已完成的卡拖了画布：按下时焦点落到了这张卡上，松手拿掉。不然它那条链一直亮着，别的卡一直是淡的
        const a = document.activeElement;
        if (open && a?.dataset?.id === open && nodesEl.contains(a)) a.blur();
        return;
      }
      // 按在已完成的卡上没拖动：点开这件任务（按在谁的头像上，面板滚到那个人）
      if (open) {
        if (e.type !== 'pointercancel') select(open, who);
      } else if (edge) pickEdge(edge);
      else if (f.sel || f.edge || f.history) select(null);
    } else if (f.drag) dragEnd(e);
  };
  canvas.addEventListener('pointerup', endPointer);
  canvas.addEventListener('pointercancel', endPointer);
  canvas.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      const more = closeColumnMenu();
      if (more) more.focus({ preventScroll: true });
      else if (f.link) linkEnd(true);
      else if (f.edge) pickEdge(null);
      else select(null);
    } else if ((e.key === 'Delete' || e.key === 'Backspace') && f.edge) {
      e.preventDefault();
      cutEdge();
    }
  });

  function laneAt(clientY) {
    if (!f.L) return null;
    const r = canvas.getBoundingClientRect();
    const wy = (clientY - r.top - f.ty) / f.k;
    return f.L.lanes.find((l) => wy >= l.top && wy < l.top + l.height) || null;
  }
  function nodeDown(e, t, node) {
    if (e.button !== 0 || f.link) return;
    e.stopPropagation();
    stopMotion();
    // 按在分工清单的某一行上：没拖动的话，点开以后面板滚到那个人
    const who = whoAt(e);
    // 已完成的卡只读，不能拖去换人：按住拖动就是拖画布，没拖动算点开
    if (t.status === 'done') {
      f.pan = { x: e.clientX, y: e.clientY, tx: f.tx, ty: f.ty, moved: false, edge: null, open: t.id, who };
      canvas.classList.add('panning');
    } else f.drag = { t, node, x: e.clientX, y: e.clientY, moved: false, lane: laneOf(t), who };
    canvas.setPointerCapture(e.pointerId);
  }
  function dragMove(e) {
    const d = f.drag;
    const dx = (e.clientX - d.x) / f.k;
    const dy = (e.clientY - d.y) / f.k;
    if (!d.moved && Math.abs(dx) + Math.abs(dy) < 5) return;
    if (!d.moved) {
      d.moved = true;
      highlight();
    }
    if (f.group !== 'person') return;
    d.node.classList.add('dragging');
    d.node.style.transform = `translate(${dx}px, ${dy}px)`;
    const l = laneAt(e.clientY);
    if (d.target === l) return;
    d.target = l;
    lanesEl.querySelectorAll('.lane').forEach((el) => el.classList.toggle('drop', !!l && el.dataset.lane === l.key && l.key !== d.lane));
  }
  async function dragEnd(e) {
    const d = f.drag;
    f.drag = null;
    lanesEl.querySelectorAll('.lane.drop').forEach((el) => el.classList.remove('drop'));
    highlight();
    if (e.type !== 'pointercancel' && !d.moved) return select(d.t.id, d.who);
    const l = laneAt(e.clientY);
    d.node.style.transform = '';
    d.node.classList.remove('dragging');
    if (e.type === 'pointercancel' || !l || l.key === d.lane) return;
    try {
      await saveTask(d.t.id, { who: l.key });
      toast(`「${d.t.title}」交给了${whoLabel(l.key)}`);
    } catch (err) {
      toast(err.message, true);
    }
  }

  // 拉线时成环仍按完整任务图判断，已完成的任务也可能在链上。
  const linkPair = (origin, side, other) => (side === 'out' ? { src: origin, dep: other } : { src: other, dep: origin });
  function toWorld(cx, cy) {
    const r = canvas.getBoundingClientRect();
    return [(cx - r.left - f.tx) / f.k, (cy - r.top - f.ty) / f.k];
  }
  function linkStart(e, t, side) {
    if (e.button !== 0 || f.link) return;
    e.stopPropagation();
    e.preventDefault();
    const ps = f.L?.pos.get(t.id);
    if (!ps) return;
    stopMotion();
    const { up, down } = dependencies(T.tasks);
    const blocked = chain(t.id, side === 'out' ? up : down);
    const linked = new Set((side === 'out' ? down : up).get(t.id));
    const why = new Map();
    for (const id of f.L.byId.keys()) {
      why.set(id, id === t.id ? '不能连自己' : linked.has(id) ? '已经连着了' : blocked.has(id) ? '会互相等待' : '');
    }
    // 铺在图上的已完成的卡只读，线连不到它上面
    for (const n of f.L.nodes) if (!why.has(n.dataset.id)) why.set(n.dataset.id, '已经做完了');
    f.link = { id: t.id, side, ax: side === 'out' ? ps.x + f.L.nodeW : ps.x, ay: ps.y + ps.h / 2, cx: e.clientX, cy: e.clientY, why, over: null };
    canvas.setPointerCapture(e.pointerId);
    canvas.focus({ preventScroll: true });
    highlight();
    canvas.classList.add('linking');
    nodesEl.querySelectorAll('.node').forEach((n) => {
      const r = why.get(n.dataset.id);
      if (n.dataset.id === t.id) n.classList.add('link-from');
      else if (r) {
        n.classList.add('nolink');
        n.title = r;
      }
    });
    linkHover();
    f.link.raf = requestAnimationFrame(linkTick);
  }
  function linkMove(e) {
    f.link.cx = e.clientX;
    f.link.cy = e.clientY;
    linkHover();
  }
  // 鼠标下面是哪张卡、能不能连；画跟着鼠标的虚线和旁边的一句提示
  function linkHover() {
    const k = f.link;
    const el = document.elementFromPoint(k.cx, k.cy)?.closest('.node');
    const id = el && nodesEl.contains(el) ? el.dataset.id : null;
    if (id !== k.over) {
      nodesEl.querySelector('.node.link-to')?.classList.remove('link-to');
      k.over = id;
      if (id && !k.why.get(id)) el.classList.add('link-to');
    }
    const [x, y] = toWorld(k.cx, k.cy);
    const dir = k.side === 'out' ? 1 : -1;
    const dx = Math.max(30, Math.abs(x - k.ax) / 2);
    linkSvg.replaceChildren(svgPath(`M ${k.ax} ${k.ay} C ${k.ax + dir * dx} ${k.ay}, ${x - dir * dx} ${y}, ${x} ${y}`, 'temp'));
    if (!k.over) return (linkTip.hidden = true);
    const bad = k.why.get(k.over);
    const { src, dep } = linkPair(k.id, k.side, k.over);
    const r = canvas.getBoundingClientRect();
    linkTip.textContent = bad || `${shortTitle(dep)}要等${shortTitle(src)}`;
    linkTip.className = 'link-tip' + (bad ? ' bad' : '');
    linkTip.hidden = false;
    linkTip.style.left = Math.min(k.cx - r.left + 14, r.width - linkTip.offsetWidth - 8) + 'px';
    linkTip.style.top = Math.min(k.cy - r.top + 16, r.height - linkTip.offsetHeight - 8) + 'px';
  }
  // 拖到画布边上：慢慢往那边移（不移出任务图太远）
  function linkTick() {
    const k = f.link;
    if (!k) return;
    const r = canvas.getBoundingClientRect();
    const right = panel.hidden ? r.right : panel.getBoundingClientRect().left;
    const bottom = zoom.getBoundingClientRect().top;
    const E = 48;
    const V = 11;
    const sp = (d) => (d < E ? ((E - Math.max(0, d)) / E) * V : 0);
    let vx = sp(k.cx - r.left - labelsEl.offsetWidth * f.k) - sp(right - k.cx);
    let vy = sp(k.cy - r.top) - sp(bottom - k.cy);
    const minX = Math.min(24, right - r.left - (f.L.width + 30) * f.k);
    const minY = Math.min(16, bottom - r.top - (f.L.height + 20) * f.k);
    if ((vx > 0 && f.tx >= 24) || (vx < 0 && f.tx <= minX)) vx = 0;
    if ((vy > 0 && f.ty >= 16) || (vy < 0 && f.ty <= minY)) vy = 0;
    if (vx || vy) {
      f.tx += vx;
      f.ty += vy;
      applyView();
      linkHover();
    }
    k.raf = requestAnimationFrame(linkTick);
  }
  async function linkEnd(cancel) {
    const k = f.link;
    f.link = null;
    cancelAnimationFrame(k.raf);
    canvas.classList.remove('linking');
    linkSvg.replaceChildren();
    linkTip.hidden = true;
    f.sig = '';
    const id = cancel ? null : k.over;
    if (!id || k.why.get(id)) return render();
    const { src, dep } = linkPair(k.id, k.side, id);
    const t = T.tasks.find((x) => x.id === dep);
    try {
      await saveTask(dep, { after: [...(t?.after || []), src] });
      toast(`已连上，${shortTitle(dep)}要等${shortTitle(src)}`);
    } catch (err) {
      toast(err.message, true);
      render();
    }
  }

  // ---------- 选中线、断开 ----------
  function pickEdge(edge) {
    f.edge = edge;
    canvas.focus({ preventScroll: true });
    renderEdges();
  }
  async function cutEdge() {
    const e = f.edge;
    f.edge = null;
    const t = e && T.tasks.find((x) => x.id === e.to);
    if (!t) return render();
    try {
      await saveTask(t.id, { after: (t.after || []).filter((a) => a !== e.from) });
      noteToast(`已断开，${shortTitle(e.to)}不再等${shortTitle(e.from)}`, {
        label: '撤销',
        run: async () => {
          const cur = T.tasks.find((x) => x.id === e.to);
          if (!cur) return toast(`${e.to} 已经不在任务图里了`, true);
          try {
            await saveTask(cur.id, { after: [...new Set([...(cur.after || []), e.from])] });
            toast(`已恢复，${shortTitle(e.to)}要等${shortTitle(e.from)}`);
          } catch (err) {
            toast(err.message, true);
          }
        },
      }, 10000);
    } catch (err) {
      toast(err.message, true);
      render();
    }
  }

  // ---------- 编辑面板 ----------
  // 关面板时如果焦点原本在面板里，把焦点放回刚才那张卡（从窄卡那三行打开的放回那一行，不挪画布）；不在图上了就放回画布
  function restoreFocus(id, keep, who = '') {
    if (f.group === 'table' && window.partsTable?.focusBack?.(id, who)) return;
    const fromRow = keep && !doneCard.hidden && doneCard.querySelector(`[data-keep="${CSS.escape(keep)}"]`);
    if (fromRow) {
      quiet = true;
      try {
        fromRow.focus({ preventScroll: true });
      } finally {
        quiet = false;
      }
      return;
    }
    const card = !canvas.hidden && id && nodesEl.querySelector(`.node[data-id="${CSS.escape(id)}"]`);
    const fallback = canvas.hidden ? $('flowBar')?.querySelector?.(`[data-group="${f.group}"]`) : canvas;
    (card || fallback)?.focus?.({ preventScroll: true });
  }
  // who：从卡片的分工清单点过来的，是点了谁的那一行。面板里「分工」展开、那个人的那一块标出来，滚到看得见的地方；
  // keep：从左边窄卡那三行点过来的，记下它的 data-keep，关面板时放回那一行
  function select(id, who = '', keyboard = false, keep = '') {
    const wasHistory = f.history;
    const prevSel = f.sel;
    const prevKeep = f.selFrom;
    const prevWho = f.selWho;
    const inPanel = !id && !panel.hidden && panel.contains(document.activeElement);
    f.history = false;
    f.historySig = '';
    listBtn?.setAttribute('aria-expanded', 'false');
    f.sel = id;
    f.selFrom = id ? keep || null : null;
    f.selWho = who || '';
    f.edge = null;
    if (id) {
      MON.sel = id;
      closeMonPanel();
    }
    nodesEl.querySelectorAll('.node').forEach((n) => n.classList.toggle('sel', n.dataset.id === id));
    if (f.group === 'table') window.partsTable?.selected?.(id, f.selWho);
    pickPart(T.project, id, who);
    renderPanel(true);
    panel.scrollTop = 0;
    if (wasHistory) (id ? panel.querySelector('button') : listBtn)?.focus({ preventScroll: true });
    if (id && (who || keyboard)) focusPart(panel.querySelector('details.parts'), true);
    const hot = who ? panel.querySelector('.pp.on') : null;
    if (hot) panel.scrollTop = Math.max(0, Math.round(hot.getBoundingClientRect().top - panel.getBoundingClientRect().top) - 12);
    if (f.L) renderEdges();
    if (!id && !wasHistory && inPanel) restoreFocus(prevSel, prevKeep, prevWho);
    if (id && f.group !== 'table') reveal(id);
  }
  // 任务有变化时面板能不能整块重画：改了还没保存的（字、负责人、状态、等待的任务）不冲掉；
  // 焦点停在折叠按钮或某个人的分工上不算在改，照常刷新，keepFold 会按 data-fold 把焦点放回去
  // 图纸等点头时补的那一句是给那一局的（runs.js 自己留着），不算任务改过；正在打的时候也先不整块重画
  const inAsk = (el) => !!el?.closest?.('.run-ask');
  for (const type of ['input', 'change']) {
    panel.addEventListener(type, (e) => {
      if (!inAsk(e.target)) f.dirty = true;
    });
  }
  panel.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape' || e.isComposing || e.keyCode === 229 || e.defaultPrevented) return;
    const t = e.target;
    const type = String(t?.getAttribute?.('type') ?? t?.type ?? '').toLowerCase();
    if (t && (t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || (t.tagName === 'INPUT' && !['checkbox', 'radio', 'button', 'submit', 'reset'].includes(type)) || t.isContentEditable)) return;
    e.preventDefault();
    select(null);
  });
  function canRedraw() {
    if (!f.sel) return true;
    const a = document.activeElement;
    if (a?.tagName === 'INPUT' && inAsk(a)) return false;
    return !f.dirty && (!panel.contains(a) || !!a.dataset?.fold);
  }
  function renderPanel(force) {
    const t = T.tasks.find((x) => x.id === f.sel);
    if (!t) {
      // 用户把面板关掉了：里面改了一半的字不要了，不再算没保存（app.js 的 forgetTyped）。
      // 还选着、只是一时找不到这件任务（任务图没读到）的先留着，免得后台重启时被自动重新载入冲掉
      if (!f.sel) forgetTyped(panel);
      panel.hidden = true;
      return;
    }
    if (!force && !panel.hidden && panel.dataset.id === t.id) return;
    panel.hidden = false;
    panel.dataset.id = t.id;
    f.dirty = false;
    const hows = S.formations || []; // 能选哪几种由后台给，总开关关着是空的
    const st = { who: t.who, status: t.status, formation: hows.includes(t.formation) ? t.formation : '', after: new Set(t.after || []) };
    const how0 = st.formation; // 没动过就不提交，免得把别的窗口刚选的盖掉
    const title = h('input', { value: t.title, maxlength: '120' });
    const desc = h('textarea', { class: 'desc', placeholder: '要做什么、做到什么程度算完成' });
    desc.value = t.desc || '';
    const note = h('textarea', { placeholder: '状态说明，比如卡住的原因' });
    note.value = t.note || '';
    const whoBox = h('div', { class: 'who-pick' });
    const drawWho = () =>
      fill(
        whoBox,
        [{ key: 'user', label: '你' }, ...S.roles.map((r) => ({ key: r.id, label: r.name, r }))].map((o) =>
          h(
            'button',
            {
              type: 'button',
              class: (roleForWho(st.who)?.id || st.who) === o.key ? 'on' : '',
              title: o.r ? `${o.r.name} · ${prettyModel(o.r.model)}` : '你自己',
              onclick: () => {
                st.who = o.key;
                f.dirty = true;
                drawWho();
                drawHow();
              },
            },
            o.key === 'user' ? avatar('user') : avatar(o.r),
            o.label,
          ),
        ),
      );
    drawWho();
    const stBox = h('div', { class: 'st-pick' });
    const drawSt = () =>
      fill(
        stBox,
        Object.keys(ST).map((s) =>
          h('button', {
            type: 'button',
            class: `st-${s}${st.status === s ? ' on' : ''}`,
            text: ST[s],
            onclick: () => {
              st.status = s;
              f.dirty = true;
              drawSt();
              drawHow();
            },
          }),
        ),
      );
    drawSt();
    // 怎么做：只有写代码的活、还没完成时能选。按钮不重建，只换选中的样子，键盘焦点留在原处。
    // 名字后面写它治什么难处（runs.js 从阵型名单里读，读到了再补上），读不到就只有名字
    const hardEls = ['', ...hows].map(() => h('span'));
    const drawHard = () => ['', ...hows].forEach((key, i) => {
      hardEls[i].textContent = (key && window.runsView?.hardOf(key)) || '';
      hardEls[i].hidden = !hardEls[i].textContent;
    });
    drawHard();
    if (hows.length) window.runsView?.needHard(drawHard);
    const howBtns = ['', ...hows].map((key, i) =>
      h(
        'button',
        {
          type: 'button',
          onclick: () => {
            st.formation = key;
            f.dirty = true;
            drawHow();
          },
        },
        h('b', { text: key || `${pmName()}定` }),
        hardEls[i],
      ),
    );
    const howField = h('div', { class: 'field' }, h('span', { text: '怎么做' }), h('div', { class: 'how-pick', role: 'group', 'aria-label': '怎么做' }, howBtns));
    const drawHow = () => {
      howField.hidden = !hows.length || !canPickHow(st.who, st.status);
      ['', ...hows].forEach((key, i) => {
        howBtns[i].classList.toggle('on', st.formation === key);
        howBtns[i].setAttribute('aria-pressed', String(st.formation === key));
      });
    };
    drawHow();
    const others = T.tasks.filter((x) => x.id !== t.id);
    const deps = h(
      'div',
      { class: 'deps' },
      others.length
        ? others.map((o) => {
            const cb = h('input', { type: 'checkbox' });
            cb.checked = st.after.has(o.id);
            cb.addEventListener('change', () => (cb.checked ? st.after.add(o.id) : st.after.delete(o.id)));
            return h('label', { title: o.title }, cb, h('code', { text: o.id }), o.title);
          })
        : h('span', { class: 'hud-empty', text: '没有别的任务' }),
    );
    // 做完的任务：最上面是分工（谁负责了什么，默认展开），「进程」「编辑任务」各收成一行，点开再看
    const done = t.status === 'done';
    // 进程和冻结按钮：冻结、解冻马上生效，只重画这一块，正在改的字不丢
    const procBox = h('div', { class: 'proc-wrap' });
    const drawProc = (focus) => {
      const cur = T.tasks.find((x) => x.id === t.id) || t;
      const btn = isFrozen(cur)
        ? h('button', { class: 'btn small fz-btn', type: 'button', onclick: () => freezeOne(cur, false) }, snowIcon(), '解冻此任务')
        : cur.status === 'todo'
          ? h('button', { class: 'btn small fz-btn', type: 'button', onclick: () => freezeOne(cur, true) }, snowIcon(), '冻结此任务')
          : null;
      // 收成一行时标题写在那一行上，这里不再写一遍
      fill(procBox, done ? null : h('div', { class: 'block-title', text: '进程' }), processView(cur), btn ? h('div', { class: 'fz-act' }, btn) : null);
      if (focus) procBox.querySelector('.fz-btn')?.focus();
    };
    const freezeOne = async (cur, on) => {
      await setFrozen([cur.id], on, () => (on ? `已冻结 ${cur.id}` : `已解冻 ${cur.id}`));
      if (panel.dataset.id === t.id && !panel.hidden) drawProc(true);
    };
    drawProc();
    const fields = [
      h('label', { class: 'field' }, h('span', { text: '任务名称' }), title),
      h('label', { class: 'field' }, h('span', { text: '任务描述' }), desc),
      h('div', { class: 'field' }, h('span', { text: '负责人' }), whoBox),
      hows.length ? howField : null,
      h('div', { class: 'field' }, h('span', { text: '状态' }), stBox),
      h('div', { class: 'field' }, h('span', { text: '等待这些任务完成' }), deps),
      h('label', { class: 'field' }, h('span', { text: '备注' }), note),
      t.updatedBy ? h('div', { class: 'kv', style: { marginBottom: '10px' } }, `最后由${t.updatedBy === 'user' ? '你' : whoLabel(t.updatedBy)}更新 · ${ago(t.updated)}`) : null,
      h(
        'div',
        { class: 'panel-acts' },
        h('button', {
          class: 'btn small danger',
          type: 'button',
          text: '删除',
          onclick: async () => {
            if (!(await confirmDlg(`删除任务 ${t.id}？`, `「${t.title}」会从任务图里去掉，等它的任务不再受它限制。`, '删除', true))) return;
            try {
              await api(tasksUrl(T.project, `/${enc(t.id)}/delete`), { method: 'POST' });
              f.sel = null;
              f.selFrom = null;
              f.selWho = '';
              await reload();
            } catch (e) {
              toast(e.message, true);
            }
          },
        }),
        h('button', {
          class: 'btn small primary',
          type: 'button',
          text: '保存',
          onclick: async () => {
            try {
              await saveTask(t.id, { title: title.value.trim() || t.title, desc: desc.value, who: st.who, status: st.status, note: note.value, after: [...st.after], ...(howField.hidden || st.formation === how0 ? {} : { formation: st.formation }) });
              // 存好了：面板里打过的字不再算没保存（后台重启时照常自动重新载入）
              forgetTyped(panel);
              toast('已保存');
              keepFold(panel, () => renderPanel(true));
            } catch (e) {
              toast(e.message, true);
            }
          },
        }),
      ),
    ];
    const foldKey = (what) => `${what}:${T.project || ''}:${t.id}`;
    // 这一局（runs.js，用阵型跑的才有）和分工（partsBox）自己读、自己刷新：数据晚到、有人做完一段时只重画它那一块，这里正在改的字不动
    fill(
      panel,
      h('h3', {}, `任务 ${t.id}`, h('button', { class: 'btn small', type: 'button', text: '关闭', onclick: () => select(null) })),
      window.runsView?.box(t),
      partsBox(t),
      costBox(t),
      done ? null : doubtBox(t),
      done
        ? [foldBox(foldKey('proc'), 'proc-fold', '进程', procBox), foldBox(foldKey('edit'), 'edit-box', '编辑任务', fields)]
        : [procBox, h('div', { class: 'edit-fold', text: '编辑任务' }), ...fields],
    );
    focusPart(panel.querySelector('details.parts'));
    return title;
  }

  // 这件活最后做完的那份能不能再补一份来比。和「分工」一样自己刷新
  function doubtBox(t) {
    const box = h('div', { class: 'doubt', hidden: true, 'data-doubt': t.id });
    syncDoubt(box);
    return box;
  }
  function syncDoubt(box) {
    const work = taskDoubt(T.tasks.find((x) => x.id === box.dataset.doubt));
    const sig = JSON.stringify(work);
    if (box.zkSig === sig) return;
    box.zkSig = sig;
    const el = work && views.formations?.doubt(work);
    box.hidden = !el;
    keepFold(box, () => fill(box, el));
  }

  async function saveTask(id, patch) {
    await api(tasksUrl(T.project, `/${enc(id)}`), { method: 'POST', body: patch });
    await reload();
  }
  async function reload() {
    await loadTasks();
    f.sig = '';
    await update();
    renderTeamSafe();
  }
  function renderTeamSafe() {
    try {
      renderHud();
    } catch {}
  }
  // 手动加任务：建一张「新任务」，挪到看得见的地方，打开面板，光标在标题上
  async function addTask() {
    try {
      const t = await api(tasksUrl(T.project || current), { method: 'POST', body: { title: '新任务' } });
      await reload();
      select(t.id);
      const input = panel.querySelector('input');
      input?.focus();
      input?.select();
    } catch (e) {
      toast(e.message, true);
    }
  }

  // ---------- 智能加任务 ----------
  // 每个项目一单：{ project, phase: input|running|done|failed, text, freeze, job, started, rows, pick, error, busy }
  // 中途关掉弹窗不丢，再点「智能加任务」回到这一单；确认加入以后才清掉
  const planDlg = $('planDlg');
  const planBody = $('planBody');
  const plans = new Map();
  const pmName = () => mainRole()?.name || '项目经理';

  function openPlan() {
    const name = T.project || current;
    if (!name) return;
    let P = plans.get(name);
    if (!P) plans.set(name, (P = { project: name, phase: 'input', text: '', freeze: T.tasks.some(isFrozen), error: '' }));
    drawPlan(P);
    if (!planDlg.open) planDlg.showModal();
    if (P.phase === 'input') planBody.querySelector('textarea')?.focus();
  }
  // 状态变了：弹窗开着就重画，工具条上的按钮也跟着变
  function planChanged(P) {
    if (planDlg.open && planDlg.dataset.project === P.project) drawPlan(P);
    if (f.visible && T.project === P.project) renderBar(T.tasks);
  }
  function backToInput(P) {
    Object.assign(P, { phase: 'input', job: null, rows: null, error: '', busy: false });
    planChanged(P);
    planBody.querySelector('textarea')?.focus();
  }
  async function startPlan(P) {
    if (P.busy || !P.text.trim()) return;
    P.busy = true;
    P.error = '';
    try {
      const r = await api(tasksUrl(P.project, '/plan'), { method: 'POST', body: { text: P.text } });
      Object.assign(P, { phase: 'running', job: r.job, started: new Date().toISOString(), rows: null });
      setTimeout(() => pollPlan(P, r.job), 2000);
    } catch (e) {
      P.error = e.message;
    }
    P.busy = false;
    planChanged(P);
  }
  async function pollPlan(P, job) {
    if (P.phase !== 'running' || P.job !== job) return;
    try {
      const r = await api(tasksUrl(P.project, `/plan/${enc(job)}`));
      if (P.phase !== 'running' || P.job !== job) return;
      if (r.status === 'done') {
        P.rows = (r.proposals || []).map((x) => ({ ...x, desc: x.desc || '', after: [...(x.after || [])] }));
        P.pick = new Set(P.rows.map((x) => x.key));
        P.phase = 'done';
      } else if (r.status === 'failed') {
        P.phase = 'failed';
        P.error = r.error || '拆任务没有完成';
      }
    } catch (e) {
      if (e.status === 404) {
        P.phase = 'failed';
        P.error = e.message;
      }
    }
    if (P.phase === 'running') setTimeout(() => pollPlan(P, job), 2000);
    else planChanged(P);
  }
  async function confirmPlan(P) {
    const picked = P.rows.filter((r) => P.pick.has(r.key));
    P.busy = true;
    P.error = '';
    P.foot?.();
    try {
      const r = await api(tasksUrl(P.project, '/batch'), {
        method: 'POST',
        body: { tasks: picked.map(({ key, title, who, after, desc }) => ({ key, title: title.trim(), who, after, desc })), frozen: P.freeze, text: P.text },
      });
      plans.delete(P.project);
      if (planDlg.dataset.project === P.project) planDlg.close();
      const ids = Object.values(r.ids || {});
      toast(`已加入 ${ids.length} 个任务${P.freeze ? '（已冻结）' : ''}`);
      if (T.project === P.project) {
        f.flash = { ids: new Set(ids), until: Date.now() + 2400 };
        await reload();
        if (ids[0]) reveal(ids[0]);
      }
    } catch (e) {
      P.busy = false;
      P.error = e.message;
      P.foot?.();
    }
  }

  const freezeCheck = (P) => {
    const cb = h('input', { type: 'checkbox', disabled: !!P.busy });
    cb.checked = !!P.freeze;
    cb.addEventListener('change', () => (P.freeze = cb.checked));
    return h('label', { class: 'plan-freeze' }, cb, snowIcon(), '加入后先冻结（项目经理暂不开始）');
  };
  const said = (P) => h('div', { class: 'plan-said', text: P.text });

  function drawPlan(P) {
    planDlg.dataset.project = P.project;
    P.foot = null;
    const head = h('h3', { text: '智能加任务' });
    const close = (text = '关闭') => h('button', { class: 'btn', type: 'button', text, 'data-close': '' });
    const again = (text = '放弃并重写') => h('button', { class: 'link plan-back', type: 'button', text, disabled: !!P.busy, onclick: () => backToInput(P) });
    if (P.phase === 'input') {
      const ta = h('textarea', { rows: '6', maxlength: '4000', placeholder: '比如：首页加一个搜索框，先出两版样稿给我挑，定了再做' });
      ta.value = P.text;
      const go = h('button', { class: 'btn primary', type: 'button', text: '开始拆任务', disabled: !P.text.trim() || !!P.busy, onclick: () => startPlan(P) });
      ta.addEventListener('input', () => {
        P.text = ta.value;
        go.disabled = !ta.value.trim();
      });
      ta.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
          e.preventDefault();
          startPlan(P);
        }
      });
      return fill(planBody, head, h('label', { class: 'field' }, h('span', { text: '说说你想做什么' }), ta), freezeCheck(P), P.error ? h('p', { class: 'form-error', text: P.error }) : null, h('div', { class: 'dlg-actions' }, close('取消'), go));
    }
    if (P.phase === 'running')
      return fill(
        planBody,
        head,
        h('div', { class: 'plan-wait' }, h('span', { class: 'spin' }), h('span', { text: `${pmName()}正在拆任务…` }), h('span', { class: 'plan-clock', 'data-since': P.started, text: `已耗时 ${dur(P.started)}` })),
        said(P),
        h('p', { class: 'plan-hint', text: '关掉窗口也不影响，拆好后再点「智能加任务」查看。' }),
        h('div', { class: 'dlg-actions' }, again(), close('先关闭')),
      );
    if (P.phase === 'failed')
      return fill(
        planBody,
        head,
        h('div', { class: 'plan-fail' }, h('b', { text: '没拆成' }), h('span', { text: /JSON|key|代码块/.test(P.error || '') ? `${pmName()}拆出来的内容格式不对，点「重新拆」再试一次。` : P.error || '拆任务没有完成' })),
        said(P),
        h('div', { class: 'dlg-actions' }, again('修改描述'), close(), h('button', { class: 'btn primary', type: 'button', text: '重新拆', disabled: !!P.busy, onclick: () => startPlan(P) })),
      );
    // 拆好了：每条可以勾选、改标题、改交给谁、改任务描述
    const rows = P.rows;
    const waits = new Map();
    const afterText = (r) =>
      r.after
        .map((k) => {
          const q = rows.find((x) => x.key === k);
          if (q) return `「${q.title.trim() || '未命名'}」`;
          const t = T.tasks.find((x) => x.id === k);
          return t ? `${t.id}「${firstLine(t.title, 24)}」` : k;
        })
        .join('、');
    const drawWaits = () => rows.forEach((r) => waits.get(r.key) && (waits.get(r.key).textContent = `要等：${afterText(r)}`));
    const whoOpts = [{ v: 'user', n: '你' }, ...S.roles.map((r) => ({ v: r.id, n: r.name }))];
    const list = h(
      'ul',
      { class: 'plan-rows' },
      rows.map((r) => {
        const cb = h('input', { type: 'checkbox', 'aria-label': '加入这一项' });
        cb.checked = P.pick.has(r.key);
        const title = h('input', { class: 'pt', value: r.title, maxlength: '120', 'aria-label': '任务名称' });
        const who = h('select', { 'aria-label': '交给谁' }, whoOpts.map((o) => h('option', { value: o.v, text: o.n })));
        who.value = r.who;
        const desc = h('textarea', { rows: '3', 'aria-label': '任务描述' });
        desc.value = r.desc;
        const wait = r.after.length ? h('div', { class: 'pmeta', text: `要等：${afterText(r)}` }) : null;
        if (wait) waits.set(r.key, wait);
        const li = h('li', { class: 'plan-row' + (cb.checked ? '' : ' off') }, cb, h('div', { class: 'pbody' }, h('div', { class: 'ptop' }, title, who), desc, wait, r.why ? h('div', { class: 'pwhy', text: `理由：${r.why}` }) : null));
        cb.addEventListener('change', () => {
          if (cb.checked) P.pick.add(r.key);
          else P.pick.delete(r.key);
          li.classList.toggle('off', !cb.checked);
          drawFoot();
        });
        title.addEventListener('input', () => {
          r.title = title.value;
          drawWaits();
          drawFoot();
        });
        who.addEventListener('change', () => (r.who = who.value));
        desc.addEventListener('input', () => (r.desc = desc.value));
        return li;
      }),
    );
    const foot = h('div', { class: 'plan-foot' });
    const drawFoot = () => {
      const picked = rows.filter((r) => P.pick.has(r.key));
      // 勾了的要等一条没勾的：前置不能悄悄丢，先不让确认
      let gap = '';
      for (const r of picked) {
        const q = r.after.map((k) => rows.find((x) => x.key === k)).find((x) => x && !P.pick.has(x.key));
        if (q) {
          gap = `「${r.title.trim()}」要等「${q.title.trim()}」，请勾选「${q.title.trim()}」或取消「${r.title.trim()}」`;
          break;
        }
      }
      if (!gap && picked.some((r) => !r.title.trim())) gap = '请填写勾选任务的名称';
      if (!picked.length) gap = '请先勾选要加入的任务';
      fill(
        foot,
        freezeCheck(P),
        gap ? h('div', { class: 'plan-gap', text: gap }) : null,
        P.error ? h('p', { class: 'form-error', text: P.error }) : null,
        h(
          'div',
          { class: 'dlg-actions' },
          again(),
          close(),
          h('button', { class: 'btn primary', type: 'button', text: `确认加入（${picked.length}）`, disabled: !picked.length || !!gap || !!P.busy, onclick: () => confirmPlan(P) }),
        ),
      );
    };
    P.foot = drawFoot;
    drawFoot();
    fill(planBody, h('h3', { text: `${pmName()}拆成了 ${rows.length} 个任务` }), said(P), list, foot);
  }

  // 底部一行动态：最新的一条，点「全部动态」看全部
  const ticker = h('div', { class: 'flow-ticker glass' });
  $('view-flow').append(ticker);
  function renderTicker() {
    const [it] = feedItems(MON.events, 1);
    ticker.hidden = !it && !T.tasks.length;
    fill(
      ticker,
      h('span', { class: 'lbl', text: '动态' }),
      it
        ? h('span', { class: 'ev', title: it.line.text }, h('span', { class: 'when', text: hhmm(evTime(it.e)) }), whoAv(it.line.who), `${whoName(it.line.who)}${it.line.to ? ' → ' + whoName(it.line.to) : ''}：${it.line.text}`)
        : h('span', { class: 'ev', text: '暂无动态' }),
      h('button', { class: 'link', type: 'button', text: '全部动态', onclick: () => (select(null), openFeedPanel()) }),
    );
  }

  function syncProject() {
    if (f.project === T.project) return;
    views.flow.reset();
    f.project = T.project;
  }

  const active = (project, id) => f.visible && page === 'project' && view === 'flow' && !!project && current === project && T.project === project
    && (!id || (f.sel === id && !panel.hidden));
  async function update() {
    const project = T.project;
    if (!active(project)) return;
    await loadFeed();
    if (!active(project)) return;
    // 卡片上的分工清单（谁干了哪一部分）：loadParts 自己掌握多久读一次。这个项目头一回读就等它读回来再画（最多等 0.6 秒），
    // 免得卡片先矮后高跳一下
    const force = f.entering;
    f.entering = false;
    const parts = loadParts(project, force);
    if (parts.reading && !parts.loaded) await Promise.race([parts.reading, new Promise((r) => setTimeout(r, 600))]);
    if (!active(project)) return;
    // 还在读（平时的刷新，或者头一回没等到）：读回来和现在不一样（stamp 变了）就马上再画一次，不等下一轮刷新
    if (parts.reading && f.partsWait !== parts.reading) {
      const stamp = parts.stamp;
      const loaded = parts.loaded;
      const failed = parts.failed;
      f.partsWait = parts.reading;
      parts.reading.then(() => {
        if (active(project) && (parts.stamp !== stamp || (f.group === 'table' && !loaded && (parts.loaded !== loaded || parts.failed !== failed)))) update();
      });
    }
    if (f.drag || f.link || f.pan) return;
    syncProject();
    // 面板里的「分工」和「这一局」自己看要不要重画，和面板别处能不能重画无关（正在改字时也照常更新）
    if (f.sel && !panel.hidden) {
      refreshParts(panel, force);
      window.runsView?.refresh(panel, force);
      for (const box of panel.querySelectorAll('[data-doubt]')) syncDoubt(box);
    }
    const p = currentProject();
    // 已完成的展开在图上时，过了半夜「今天」「昨天」和「几天前」要跟着变，把今天的日期也算进去
    const sig = JSON.stringify([T.tasks, S.formations || [], S.roleAvatars, S.roles.map((r) => [r.id, r.name, r.mode, r.customAvatar, r.avatarUrl, r.faceUrl, r.crop?.face, r.color]), S.jobs.filter((j) => j.project === T.project).map((j) => [j.id, j.kind, j.coveringFor, j.status, j.outcome, j.mustFix, j.queueReason, j.statusNote, j.networkError, j.netRetryAt, j.retrying, j.retriedBy, jobCardSig(j)]), mainAction(p), projectSessions(p).map((s) => [s.session, s.title, s.state, s.action?.text]), MON.events.length, MON.events[MON.events.length - 1]?.t, f.doneOpen && doneDayKey(Date.now()), parts.stamp, f.group === 'table' ? ['table', parts.loaded, !parts.loaded && parts.failed, !parts.loaded && !!parts.reading, doneDayKey(Date.now())] : '']);
    if (sig === f.sig) {
      doneCard.querySelectorAll('small').forEach((el, i) => {
        if (!f.L?.done[i]) return;
        const age = doneAge(doneTime(f.L.done[i]));
        if (el.textContent !== age) el.textContent = age;
      });
      return;
    }
    f.sig = sig;
    render();
    if (f.history) renderHistory();
    else if (canRedraw()) keepFold(panel, () => renderPanel(true));
    if (MON.panel) renderMonPanel();
  }

  views.flow = {
    active,
    show() {
      if (!f.visible || f.project !== current) f.entering = true;
      f.visible = true;
      f.sig = '';
      update();
    },
    hide() {
      f.visible = false;
      partsFocus = null;
      window.partsTable?.hide?.();
    },
    reset() {
      f.sel = null;
      f.selFrom = null;
      f.selWho = '';
      f.edge = null;
      f.fitted = false;
      f.sig = '';
      f.history = false;
      f.historySig = '';
      f.dayOpen = new Set();
      f.L = null;
      f.flash = null;
      panel.hidden = true;
      window.partsTable?.reset?.();
    },
    update,
    // 从「现在」「时间轴」或动态里点过来：选中这个任务，挪到看得见的地方
    focus(id) {
      if (!active(T.project) || !T.tasks.some((t) => t.id === id)) return;
      syncProject();
      if (f.group === 'table') {
        if (!f.sig) render();
        window.partsTable?.reveal?.(id);
        select(id);
        return;
      }
      if (!f.L || !f.sig) render();
      select(id);
      if (!f.L.pos.has(id)) return;
      // 从别处跳过来的：卡片闪两下，一眼找到（这段时间里重画也带着）
      f.flash = { ids: new Set([id]), until: Date.now() + 2400 };
      const el = nodesEl.querySelector(`[data-id="${CSS.escape(id)}"]`);
      if (el) {
        el.classList.remove('flash');
        void el.offsetWidth;
        el.classList.add('flash');
        setTimeout(() => el.classList.remove('flash'), 2600);
      }
    },
    selected(id) {
      if (f.visible || f.sel === id) return;
      f.sel = id;
      f.selFrom = null;
      f.selWho = '';
      f.history = false;
      f.sig = '';
    },
  };
  new ResizeObserver(() => {
    if (!active(f.project) || f.drag || f.link || f.pan) return;
    if (f.group === 'table') return syncPanelTop();
    if (!f.L) return;
    if (canvas.getBoundingClientRect().width !== f.L.viewport) {
      f.fitted = false;
      render();
      if (f.sel) reveal(f.sel);
    }
    syncPanelTop();
  }).observe($('view-flow'));
})();
