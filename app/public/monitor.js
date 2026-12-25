'use strict';
// 三个监控视图（现在、任务图、时间轴）共用的东西：
// 动态（谁什么时候派了什么、交回了什么）、每件任务的进程、实时记录的最后几行、选中的任务在三个视图之间同步。
const MON = { project: null, events: [], fetched: 0, loading: false, sel: null, tails: new Map(), panel: null };

// ---------- 动态 ----------
async function loadFeed(force) {
  const p = currentProject();
  if (!p) return [];
  if (MON.project !== p.name) {
    MON.project = p.name;
    MON.events = [];
    MON.context = [];
    MON.fetched = 0;
    MON.sel = null;
  }
  if (MON.loading || (!force && Date.now() - MON.fetched < 2500)) return MON.events;
  MON.loading = true;
  try {
    const d = await api(`/api/projects/${enc(p.name)}/feed?limit=800`);
    if (MON.project === p.name) {
      MON.events = d.events || [];
      MON.context = d.context || [];
      MON.fetched = Date.now();
    }
  } catch {
    // 后台旧版本没有这个接口时就当没有动态
  } finally {
    MON.loading = false;
  }
  return MON.events;
}

const evTime = (e) => (typeof e.t === 'number' ? e.t : new Date(e.t).getTime());
const roleRef = (ref) => (ref?.id ? roleById(ref.id) || ref : null);
const jobById = (id) => (id ? S.jobs.find((j) => j.id === id) : null) || null;
const TASK_ST = { todo: '待开始', doing: '进行中', review: '待验收', done: '已完成', blocked: '已卡住' };
const KIND_TEXT = { 'claude:consult': '出建议', 'codex:write': '写代码', 'codex:review': '审查', 'codex:read': '调研', 'deepseek:write': '写代码', 'deepseek:review': '审查', 'deepseek:read': '调研', 'gemini:plan': '出方案', 'gemini:copy': '看文案', 'gemini:ask': '咨询' };
// 按位子的干活方式说（接替的外派任务是别家坐上来，干的还是这个位子的活）
const MODE_TEXT = { consult: '出建议', write: '写代码', review: '审查', read: '调研', plan: '出方案', copy: '看文案', ask: '咨询' };
// 分工里一个人干的一段是哪种活（后台 /parts 的 part）。接替、重来、接着做要带上原本在干什么（mode），返工和审查要带第几次，见 partText
const PART_TEXT = {
  write: '写代码', rework: '返工', resume: '接着做', cover: '接替', retry: '重来',
  review: '审查', read: '调研', plan: '出方案', copy: '看文案', consult: '出建议', ask: '咨询',
  check: '验收', merge: '合并', discard: '放弃改动', direct: '自己动手', accept: '改了状态',
};
// 已完成的卡上那句最短的话：按原本是哪种活（mode）各说一个词
const PART_SHORT = { write: '写', review: '审', read: '调研', plan: '方案', copy: '文案', consult: '建议', ask: '咨询' };
// 技能是怎么用上的（后台的 status）→ [说法, 样子]，从哪来的（source）。记录页（history.js）和任务面板的分工共用
const SKILL_ST = {
  'used-assigned': ['已使用（已分配）', 'ok'],
  'used-asked': ['已使用（已指定）', 'ok'],
  'asked-unused': ['指定但未使用', 'warn'],
  'read-failed': ['读取失败', 'bad'],
  unauthorized: ['未分配却使用', 'warn'],
  builtin: ['工具自带', 'plain'],
  'old-record': ['早期记录（无法判断）', 'plain'],
};
const skillSourceText = (source) => (source === 'builtin' ? '工具自带' : '技能库');
const engineText = (e) => S.engines?.[e]?.label || e || '';
// 接手、顶班的人统称小时工：用职位表里 id 为 temp 的那个职位的名字（用户可能改过名），找不到就写「小时工」。app.js、roles.js、now.js 也用
const tempName = () => roleById('temp')?.name || '小时工';
// 「小时工」或「小时工（Antigravity）」：接手的是 Claude Code 只写名字，别家在括号里带上是哪一家
const standIn = (engine) => (engine && engine !== 'claude' ? `${tempName()}（${engineText(engine)}）` : tempName());
const isCover = (j) => !!j?.coveringFor;
// 归属、统计看 seatRole。jobWorker 只用于显示这次干活的人。
const seatRole = (j) => roleRef(j.role) || roleForJob({ kind: j.coveringFor || j.kind, mode: j.mode });
const seatName = (j, engine) => seatRole(j)?.name || j.role?.name || engineText(engine);
function jobWorker(j) {
  if (!isCover(j)) return roleOnEngine(seatRole(j), j.kind);
  const { avatarUrl, faceUrl, crop, color } = roleOnEngine(roleById('temp') || { id: 'temp' }, j.kind);
  return { id: `stand-in:${j.kind}`, name: standIn(j.kind), engine: j.kind, color, avatarUrl, faceUrl, crop };
}
const jobWorkerName = (j) => jobWorker(j)?.name || seatName(j, j.kind);
const coverLabel = (j) => isCover(j) ? `${standIn(j.kind)}顶班` : '';
const coverText = (j) => (isCover(j) ? `接替${seatName(j, j.coveringFor)}` : '');
const coverSuffix = (j) => (isCover(j) ? `（${coverText(j)}）` : '');
function handText(j) {
  if (!isCover(j)) return '';
  const hand = `${seatName(j, j.coveringFor)}的任务由${jobWorkerName(j)}接替`;
  const prev = jobById(j.substituteFor);
  return prev?.quota?.reason ? `${hand}（${engineText(prev.kind)} ${prev.quota.reason}，换${standIn(j.kind)}接着做）` : hand;
}
const eventJob = (e) => jobById(e.job) || e;
const evWorker = (e) => jobWorker(eventJob(e));
const jobKindBase = (j) => j.mode === 'review' && j.round ? `第 ${j.round} 轮审查` : KIND_TEXT[`${j.kind}:${j.mode}`] || MODE_TEXT[j.mode] || '处理任务';
const jobKindText = (j) => jobKindBase(j) + coverSuffix(j);
// 排队的原因：工具停用 / 额度暂停（历史调用记录只带 statusNote、不带 queueReason，排队中时顺带认出来）
function queueText(j) {
  if (j?.queueReason === 'off') return '排队中：工具停用';
  if (!j?.queueReason && j?.status === 'queued' && j.statusNote) return j.statusNote;
  return '排队中：额度暂停';
}
// 跟你对话的那位在页面上怎么称呼：用职位名（用户可能改过名），读不到就写「项目经理」。now.js、member.js、history.js、roles.js 也用
const pmName = () => mainRole()?.name || '项目经理';
const byText = (by) => (by === 'user' ? '你' : by === 'zk' || by === 'claude' || !by ? pmName() : whoLabel(by));
// 回复待处理时发问的对话怎样（answered 事件的 delivery，lib/secretary.mjs 的 DELIVERY）
const answerDelivery = (how) => ({
  working: `${pmName()}做完这一轮就收到`,
  idle: `${pmName()}下次说话时收到`,
  quiet: '发问的对话很久没动静了，还开着的话下次说话时收到',
  offline: '发问的对话已经关了，没送到',
})[how];

// ---------- 点开看更多：验收单、交接卡共用 ----------
// 页面每 2 秒可能重画一次：展开着哪几条记在 foldOpen 里，重画后照样展开；键盘焦点和输出滚到了哪由 keepFold 放回去
const foldOpen = new Set();
function keepFold(root, draw) {
  const a = document.activeElement;
  const spot = (el) => (el?.dataset?.fold ? `按钮 ${el.dataset.fold}` : el?.dataset?.foldOut ? `输出 ${el.dataset.foldOut}` : '');
  const key = spot(a) && root?.contains?.(a) ? spot(a) : '';
  for (const d of root?.querySelectorAll?.('details[data-fold-key]') || []) {
    if (d.hidden) continue;
    if (d.open) foldOpen.add(d.dataset.foldKey);
    else foldOpen.delete(d.dataset.foldKey);
  }
  const outs = () => (foldOpen.size ? [...(root?.querySelectorAll?.('[data-fold-out]') || [])] : []);
  const tops = new Map(outs().map((el) => [el.dataset.foldOut, el.scrollTop]));
  draw();
  for (const el of outs()) if (tops.get(el.dataset.foldOut)) el.scrollTop = tops.get(el.dataset.foldOut);
  if (!key) return;
  const el = [...(root?.querySelectorAll?.('[data-fold], [data-fold-out]') || [])].find((x) => spot(x) === key);
  if (el && el !== a) el.focus({ preventScroll: true });
}
// 一行按钮加底下收着的内容。body() 点开时才算；paint 会传进去，内容晚到时再画一次
function foldRow(key, cls, head, body) {
  const box = h('div', { class: `fold ${cls}` });
  const more = h('div', { class: 'fold-body' });
  const btn = h(
    'button',
    {
      class: 'fold-h',
      type: 'button',
      'data-fold': key,
      onclick: (e) => {
        e.stopPropagation();
        if (foldOpen.has(key)) foldOpen.delete(key);
        else foldOpen.add(key);
        paint();
      },
    },
    ...head,
    icon('chev', 'i fold-chev'),
  );
  function paint() {
    const open = foldOpen.has(key);
    btn.setAttribute('aria-expanded', String(open));
    box.classList.toggle('open', open);
    more.hidden = !open;
    fill(more, open ? body(paint) : null);
  }
  paint();
  box.append(btn, more);
  return box;
}

// ---------- 验收单 ----------
// job.checks：外派任务在自己的副本里跑过的检查（kind 是 run）和人工核对（seen），新的在后面。
// 状态接口里不带输出末尾（tail），点开时向详情接口要一次。没有这个字段（旧后台、旧任务）就什么都不画
const checkKey = (j, c) => `check:${j.id}:${c.at}:${c.cmd || c.note || ''}`;
// changed：命令过了，可检查时自己又改动了副本里的这几个文件，验的不是最后那份，不算数
const checkVoid = (c) => c.kind !== 'seen' && c.code === 0 && Array.isArray(c.changed) && c.changed.length > 0;
const checkState = (c) => (c.kind === 'seen' ? ['seen', '人工看过'] : checkVoid(c) ? ['void', '不算数'] : c.code === 0 ? ['ok', '通过'] : ['bad', '没过']);
// 写代码的做完了、还没采纳也没放弃、确实有改动、后面没有接着改的那一轮：该有验收单
const wantsCheck = (j) =>
  j.mode === 'write' && j.status === 'done' && !j.outcome && !j.needsHuman && !(Array.isArray(j.changes) && !j.changes.length) && !S.jobs.some((x) => x.parent === j.id);
const uncheckedText = (j) => {
  if (!j.unchecked) return '';
  const why = String(typeof j.unchecked === 'string' ? j.unchecked : j.unchecked.reason || '').trim();
  return why ? `没验就合了：${why}` : '没验就合了';
};
// 同一条命令后来又跑过的，前面那次只作参考
const checkLatest = (list) => list.filter((c, i) => c.kind === 'seen' || !list.slice(i + 1).some((x) => x.kind !== 'seen' && x.cmd === c.cmd));
// 任务图卡片上放不下整张验收单，只写一句。没什么可说的返回 null
function checkBrief(j) {
  if (!Array.isArray(j.checks) || !wantsCheck(j)) return null;
  if (!j.checks.length) return { cls: 'none', text: '还没验' };
  const last = checkLatest(j.checks);
  const n = (k) => last.filter((c) => checkState(c)[0] === k).length;
  if (n('bad')) return { cls: 'bad', text: `${n('bad')} 条没过` };
  // 最后一次检查改动了副本，前面通过的也跟着不算数（zk adopt 同样会拒绝）
  if (checkState(last.at(-1))[0] === 'void') return { cls: 'void', text: '要重验' };
  if (n('ok')) return { cls: 'ok', text: `${n('ok')} 条通过` };
  return n('void') ? { cls: 'void', text: '要重验' } : { cls: 'seen', text: '人工看过' };
}
// 重画判断（各视图的签名）里要带上的部分
const jobCardSig = (j) => [j.checks?.length, j.checks?.[j.checks.length - 1]?.at, j.unchecked, j.handoffCard?.at, j.changes?.length];

const checkTails = new Map(); // 单号 → { sig, tails }：tails 是「哪一条 → 输出末尾」，还没读到是 null
function loadCheckTails(j, done) {
  const sig = JSON.stringify(jobCardSig(j));
  const hit = checkTails.get(j.id);
  if (hit?.sig === sig) return hit.tails || (hit.wait.push(done), null);
  const c = { sig, tails: null, wait: [done] };
  checkTails.set(j.id, c);
  api(`/api/jobs/${enc(j.id)}`)
    .then((d) => (c.tails = new Map((d.job?.checks || []).map((x) => [checkKey(j, x), x.tail || '']))))
    .catch(() => {
      // 没读到：这次写明，下次点开再读
      c.tails = new Map();
      c.failed = true;
      checkTails.delete(j.id);
    })
    .then(() => c.wait.splice(0).forEach((fn) => fn(c)));
  return null;
}
function checkBody(j, c, paint) {
  const what = c.kind === 'seen' ? c.note : c.cmd;
  const full = h('div', { class: 'ck-full' + (c.kind === 'seen' ? '' : ' mono'), text: what || '' });
  if (c.kind === 'seen') return [full];
  const took = c.ms == null ? '' : c.ms < 1000 ? '用时不到 1 秒' : `用时 ${dur(new Date(0), new Date(c.ms))}`;
  const key = checkKey(j, c);
  let tail = c.tail;
  let note = '';
  if (tail === undefined) {
    const tails = loadCheckTails(j, (got) => {
      if (got.failed) out.textContent = '没读到输出，收起再点开试试';
      else paint();
    });
    if (tails) tail = tails.get(key) ?? '';
    else note = '读取中…';
  }
  const out = h('pre', { class: 'ck-out' + (note || !tail ? ' empty' : ''), 'data-fold-out': key, tabindex: tail ? '0' : null, 'aria-label': '输出末尾', text: note || plainOutput(tail) || '没有输出' });
  const moved = checkVoid(c) ? h('div', { class: 'ck-moved', text: `检查时改动了这几个文件，要再验一次：${c.changed.join('、')}` }) : null;
  return [full, moved, h('div', { class: 'ck-meta', text: [c.code === 0 ? '' : c.code == null ? '没跑完' : `退出码 ${c.code}`, took, '输出末尾'].filter(Boolean).join(' · ') }), out];
}
// 命令行输出里的颜色控制符去掉，别显示成乱码
const plainOutput = (s) => String(s || '').replace(/\u001b\[[0-9;?]*[A-Za-z]/g, '').trim();

// 验收单：每条检查一行，新的在上。limit 是先列几条，其余点「还有 N 条」展开。没有可写的返回 null
function checksBlock(j, { limit = 6, list = true } = {}) {
  const unchecked = uncheckedText(j);
  const checks = list && Array.isArray(j.checks) ? j.checks : null;
  const none = !!checks && !checks.length && wantsCheck(j);
  if (!unchecked && !none && !checks?.length) return null;
  const box = h('div', { class: 'checks', 'data-checks': j.id });
  if (unchecked) box.append(h('div', { class: 'ck-warn', text: unchecked }));
  if (none) box.append(h('div', { class: 'ck-none' }, h('span', { class: 'ck-mk', 'aria-hidden': 'true' }), h('span', { text: '还没验' })));
  if (!checks?.length) return box;
  const latest = new Set(checkLatest(checks));
  const rows = [...checks].reverse().map((c) => {
    const [cls, text] = checkState(c);
    const what = c.kind === 'seen' ? c.note : c.cmd;
    return () =>
      foldRow(
        checkKey(j, c),
        `ck ${cls}${latest.has(c) ? '' : ' old'}`,
        [h('span', { class: 'ck-mk', 'aria-hidden': 'true' }), h('b', { text }), h('span', { class: 'ck-what' + (c.kind === 'seen' ? '' : ' mono'), text: firstLine(what, 160), title: what }), h('time', { 'data-ago': c.at, text: ago(c.at) })],
        (paint) => checkBody(j, c, paint),
      );
  });
  box.append(...rows.slice(0, limit).map((row) => row()));
  if (rows.length > limit) box.append(foldRow(`checks:${j.id}`, 'ck-rest', [h('span', { text: `还有 ${rows.length - limit} 条` })], () => rows.slice(limit).map((row) => row())));
  return box;
}

// ---------- 交接卡 ----------
// job.handoffCard：换人接着做时存在接手的那项外派任务上。一行说清谁停下、谁接着，点开看带过去了什么
function handoffCard(j) {
  const c = j.handoffCard;
  if (!c || typeof c !== 'object') return null;
  const seat = roleById(c.roleId)?.name || seatName(j, c.fromEngine);
  let why = firstLine(c.why, 40).replace(/[。；;，,\s]+$/, '').replace(/用完了$/, '用完');
  // 「说账号被停用了」要写清是哪一家说的
  if (why.startsWith('说')) why = `${engineText(c.fromEngine)} ${why}`;
  const from = !why ? `${seat}换人` : why.startsWith(seat) ? why : `${seat}的${/^[A-Za-z0-9]/.test(why) ? ' ' : ''}${why}`;
  const to = `${standIn(c.toEngine || j.kind)}${j.mode === 'write' ? '接着写' : '接着做'}`;
  return foldRow(
    `hand:${j.id}`,
    'handoff',
    [h('span', { class: 'ho-txt', title: `${from} → ${to}` }, h('span', { text: from }), h('span', { class: 'arrow', text: ' → ' }), h('b', { text: to }))],
    () => {
      // 后台给的是 git status 的行：去掉前面的记号和带空格文件名外面的引号，只留文件名
      const files = (Array.isArray(c.files) ? c.files : []).map((f) => String(f).replace(/^[ MADRCTU?!]{1,2} /, '').replace(/"$/, '').split(/[\\/]/).pop().replace(/^"/, '')).filter(Boolean);
      const n = c.filesCount ?? files.length;
      const names = files.slice(0, 3).join('、') + (files.length && n > Math.min(3, files.length) ? ' 等' : '');
      const said = plainText(c.lastWords || '').trim();
      return [
        h('div', { class: 'ho-line' }, h('span', { class: 'ho-k', text: '带过去' }), h('span', { text: n ? `${n} 个文件${names ? `：${names}` : ''}` : '没有文件', title: files.join('\n') || null })),
        c.kept ? h('div', { class: 'ho-line' }, h('span', { class: 'ho-k', text: '怎么接' }), h('span', { text: c.kept === 'copy' ? '在同一份副本里接着做' : '只带派活单，重新开始' })) : null,
        said ? h('div', { class: 'ho-line' }, h('span', { class: 'ho-k', text: '停下前最后一句' }), h('span', { class: 'ho-said', text: said })) : null,
      ];
    },
  );
}

// 句子里已经写了任务号（比如派活单开头就是「t82：…」）：句尾不再重复写「（t82）」
const hasTaskId = (text, id) => !!id && new RegExp(`(^|[^A-Za-z0-9])${id}(?![0-9])`).test(String(text || ''));
// 一条动态 → { who: 职位对象 | 'user' | 'main', to?, text, cls }。不想显示的返回 null。
// 文字里模型和后台写的 Markdown 记号（**、反引号、行首 #）在这里去掉，动态、时间轴、主控最近在做的都用它
function eventLine(e, mainRecent = false) {
  const line = eventLineRaw(e, mainRecent);
  // 高危命令那一条要原样显示：命令里的 * 和反引号不是排版记号
  if (line?.text && e.event !== 'guard') line.text = plainText(line.text);
  return line;
}
function eventLineRaw(e, mainRecent) {
  const main = mainRole();
  // 记在别的项目的，任务号前面带上项目名：两个项目可能都有 t1。事件日志旁边本来就写着项目，不用带
  const away = hudAll() ? '' : awayProject(e);
  const tid = e.taskId ? `（${away ? away + ' ' : ''}${e.taskId}）` : '';
  switch (e.event) {
    case 'prompt':
      return { who: 'user', text: `${inMainApp('里')}发了消息` };
    case 'stop':
      return { who: main, text: '已完成本轮处理' };
    case 'start':
      return { who: main, text: '开始了新对话' };
    case 'end':
      return { who: main, text: '对话结束了' };
    case 'compact':
      return { who: main, text: '正在整理对话' };
    case 'resume':
      // 等你批准之后接着往下做：让「等你批准」那一条有个下文。
      // relay：这一轮本来要结束了，中控把你在中控的回复递过去（Stop 钩子拦下），主控接着做
      return { who: main, text: e.relay === 'inbox' ? '收到你在 Yggdrasil 的回复，继续工作' : '继续工作了' };
    case 'permission':
      return { who: main, text: `等你批准${e.message ? '：' + firstLine(e.message, 60) : ''}`, cls: 'ask' };
    case 'notification':
      return e.waitKind === 'permission' ? { who: main, text: `等你批准${e.message ? '：' + firstLine(e.message, 60) : ''}`, cls: 'ask' } : null;
    case 'dispatch': {
      const j = eventJob(e);
      const to = evWorker(e);
      const text = j?.title || e.text || '';
      const task = e.round ? `第 ${e.round} 轮审查` : mainRecent ? text : firstLine(text, 70);
      const qTag = e.queued ? `（${queueText(e.queueReason ? e : j)}）` : '';
      const tag = !away && hasTaskId(task, e.taskId) ? '' : tid;
      if (mainRecent) return { who: main, text: `→ ${whoName(to)}${coverSuffix(j)}：${task}${qTag}${tag}` };
      return { who: main, to, text: `${isCover(j) ? coverText(j) + ' · ' : ''}${task}${qTag}${tag}` };
    }
    case 'return': {
      const r = evWorker(e);
      if (e.netRetryNote) return { who: r, text: e.netRetryNote + tid, cls: 'ask' };
      if (jobById(e.job)?.needsHuman) return { who: r, text: `需要人工干预${tid}`, cls: 'bad' };
      if (e.status === 'failed' && jobById(e.job)?.quota) {
        // 主语写原职位（顶班单本身额度用完时也写被顶的职位），额度是哪一家的放在后面
        const j = jobById(e.job);
        return { who: r, text: `${seatName(j, j.coveringFor || j.kind)}的 ${engineText(j.kind)} ${j.quota.reason}，没做完${tid}`, cls: 'bad' };
      }
      if (e.status === 'failed') return { who: r, text: `已失败${tid}`, cls: 'bad' };
      if (e.status === 'lost') return { who: r, text: `已中断${tid}`, cls: 'bad' };
      if (e.status === 'stopped') return { who: r, text: `已停止${tid}`, cls: '' };
      const bits = [];
      if (e.mustFix != null) bits.push(e.mustFix ? `${e.mustFix} 项必改` : '没有必改项');
      if (e.suggestions) bits.push(`${e.suggestions} 条建议`);
      if (e.changes) bits.push(`改了 ${e.changes} 个文件`);
      const res = bits.length ? bits.join('，') : firstLine(plainText(e.summary || ''), 70);
      return { who: r, text: `提交了结果${tid}${res ? '：' + res : ''}`, cls: e.mustFix ? 'bad' : 'good' };
    }
    case 'failover':
      // 有人倒下了：同一个位子换一家接着做（没人能接就先停下，进待处理）
    {
      // 主语是职位，额度是哪一家的放在后面当补充；接手的人写小时工
      // 头像用实际倒下的那一家；文字的主语用原职位（倒下的那一单本身是顶班单时，也写被顶的职位）
      const r = evWorker(e);
      const j = eventJob(e);
      const seat = seatName(j, j.coveringFor || e.from);
      const down = `${seat || engineText(e.from)}的 ${engineText(e.from)} ${e.reason || '额度用完了'}`;
      return e.to
        ? { who: r, text: `${down}，换${standIn(e.to)}接着做${tid}`, cls: 'ask' }
        : { who: r, text: `${down}，其他工具均不可用，已暂停等待${tid}`, cls: 'bad' };
    }
    case 'adopt':
    case 'discard': {
      const name = (evWorker(e)?.name || '') + coverSuffix(eventJob(e));
      return e.event === 'adopt'
        ? { who: main, text: `采纳了${name}的改动${tid}`, cls: 'good' }
        : { who: main, text: `放弃了${name}的改动${tid}` };
    }
    case 'task': {
      const who = e.by === 'user' ? 'user' : main;
      if (e.action === 'plan-added') return { who, text: `用「智能加任务」添加了 ${Object.keys(e.ids || {}).length} 个任务` };
      const title = `${e.taskId}「${mainRecent ? e.title || '' : firstLine(e.title, 30)}」`;
      if (e.action === 'freeze') return { who, text: `冻结了 ${title}`, cls: 'cold' };
      if (e.action === 'unfreeze') return { who, text: `解冻了 ${title}` };
      if (e.action === 'add') return { who, text: `新建了任务 ${title}，交给${whoLabel(e.who)}` };
      if (e.action === 'remove') return { who, text: `删除了任务 ${title}` };
      // 新事件记了这次改了哪些（fields）：没改状态就按实际改动说；旧事件没有 fields，照旧按状态说
      const f = e.fields;
      if (f && !f.includes('status')) {
        if (f.includes('after')) return { who, text: (e.after || []).length ? `${title} 现在要等 ${e.after.join('、')}` : `${title} 不再等别的任务` };
        if (f.includes('who')) return { who, text: `${title} 改交给${whoLabel(e.who)}` };
        return { who, text: `改了 ${title}` };
      }
      if (e.status) return { who, text: `${title} → ${TASK_ST[e.status] || e.status}`, cls: e.status === 'done' ? 'good' : e.status === 'blocked' ? 'bad' : '' };
      return null;
    }
    case 'ask':
      return { who: main, to: 'user', text: mainRecent ? e.title || '' : firstLine(e.title, 80), cls: 'ask' };
    case 'answered':
      if (e.auto) return { who: { name: 'Yggdrasil' }, text: `${e.note || '你做完了，自动确认'}：${firstLine(e.title || '', 60)}`, cls: 'good' };
      // 回复了的（页面上回的 by: 'user'，总秘书代回的 by: 'chief-secretary'）：写上回复和当时能不能送到
      if (e.answer) {
        const who = e.by === 'chief-secretary' ? roleById('chief-secretary') || { name: '总秘书' } : 'user';
        const sent = answerDelivery(e.delivery);
        return { who, text: `回复了「${firstLine(e.title || '', 40)}」：${firstLine(e.answer, 60)}${sent ? `（${sent}）` : ''}`, cls: e.delivery === 'offline' ? 'bad' : 'good' };
      }
      return { who: 'user', text: `处理了：${firstLine(e.title || '', 60)}`, cls: 'good' };
    case 'decision': {
      const lv = e.level === 'big' ? '大决定' : '小决定';
      const what = firstLine(e.what || '', 80);
      if (e.action === 'revert') return { who: 'user', text: `撤回了${lv}：${what}`, cls: 'ask' };
      return { who: main, text: `做了${lv}：${what}`, cls: e.level === 'big' ? 'ask' : '' };
    }
    case 'guard': {
      // 高危命令：能弹出来问的写「先问你」，问不了的（Codex）直接拦下。命令里像口令的部分后台已经打码
      const cmd = firstLine(e.command || e.cmd || e.text || '', 120);
      const why = firstLine(e.reason || e.why || '', 60);
      const denied = ['deny', 'denied', 'block', 'blocked'].includes(e.decision || e.action);
      return { who: main, text: `要跑高危命令，${denied ? '已拦下' : '先问你'}${cmd ? `：${cmd}` : ''}${why ? `（${why}）` : ''}`, cls: denied ? 'bad' : 'ask' };
    }
    case 'setup-install':
      return e.text ? { who: { name: 'Yggdrasil' }, text: e.text, cls: e.ok ? 'good' : 'bad' } : null;
    case 'project':
      if (e.action === 'register') return { who: { name: 'Yggdrasil' }, text: e.text || `已自动接入项目：${e.project || ''}`, cls: 'good' };
      return null;
    case 'watchdog': {
      // 进度监控（代码里叫 watchdog）：外派任务的事件带着那一项的职位；主控对话、进程退出的没有，算在「进度监控」名下
      const who = (e.job ? evWorker(e) : roleRef(e.role)) || { name: '进度监控' };
      const why = e.reason ? firstLine(e.reason, 90) : '';
      if (e.action === 'retry') return { who, text: `超时后自动重试了一次${why ? `（${why}）` : ''}`, cls: 'bad' };
      if (e.action === 'report') return { who, text: `检测到异常并已报告给你${why ? '：' + why : ''}`, cls: 'bad' };
      if (e.action === 'remind' && e.kind === 'freeze') return { who, text: `已提醒你解冻${why ? '：' + why : ''}`, cls: 'ask' };
      if (e.action === 'remind') return { who, text: '长时间等待批准，已再次提醒你', cls: 'ask' };
      return null;
    }
    case 'report': {
      // 首席财务官出的日报、最近 7 天报告、旧周报（不属于哪个项目，只在「记录 → 事件日志」里看得到）。id 是那一天或起始日的 YYYY-MM-DD
      const who = roleById('cfo') || main;
      const [y, m, d] = String(e.id || '').split('-').map(Number);
      if (!d) return null;
      const end = new Date(y, m - 1, d + 6);
      const multi = e.kind === '7d' || e.kind === 'weekly';
      const when = multi ? `${m}月${d}日–${end.getMonth() + 1}月${end.getDate()}日` : `${m}月${d}日`;
      const name = e.kind === '7d' ? '最近 7 天报告' : e.kind === 'weekly' ? '周报' : '日报';
      if (e.status === 'done') return { who, text: `已生成 ${when} ${name}${e.headline ? '：' + firstLine(e.headline, 60) : ''}`, cls: 'good' };
      if (e.status === 'closed') return { who, text: `${when} 休市，无业务用量` };
      if (e.status === 'text-failed') return { who, text: `${when} ${name}的文字解读生成失败，已保留数据图表`, cls: 'bad' };
      return null;
    }
    default:
      return null;
  }
}

// 动态列表（新的在上）。连着几条一样的只留一条
function feedItems(events, n, include, describe = eventLine) {
  const out = [];
  for (let i = events.length - 1; i >= 0 && out.length < n; i--) {
    const e = events[i];
    if (include && !include(e)) continue;
    const line = describe(e);
    if (!line) continue;
    const prev = out[out.length - 1];
    if (prev && prev.e.job === e.job && prev.line.text === line.text && (prev.line.who === line.who || (e.job && prev.e.event === e.event)) && Math.abs(evTime(prev.e) - evTime(e)) < 60000) continue;
    out.push({ e, line });
  }
  return out;
}
const whoAv = (who, cls = '') => (who === 'user' ? avatar('user', cls) : avatar(who, cls));
const whoName = (who) => (who === 'user' ? '你' : who?.name || (who?.main ? '项目经理' : ''));
const hhmm = (t) => new Date(t).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false });

function feedList(items, { empty = '暂无动态' } = {}) {
  if (!items.length) return h('div', { class: 'hud-empty', text: empty });
  return h(
    'ul',
    { class: 'feed' },
    items.map(({ e, line }) =>
      h(
        'li',
        { class: (line.cls || '') + (e.taskId ? ' clickable' : ''), title: new Date(evTime(e)).toLocaleString('zh-CN'), onclick: e.taskId ? () => openTaskIn(awayProject(e), e.taskId) : null },
        h('span', { class: 'when', text: hhmm(evTime(e)) }),
        whoAv(line.who),
        h('span', { class: 'txt' }, h('b', { text: whoName(line.who) }), line.to ? h('span', { class: 'arrow', text: ' → ' }) : null, line.to ? h('b', { text: whoName(line.to) }) : null, '：', line.text),
      ),
    ),
  );
}

// ---------- 任务和派出去的活 ----------
function taskJobs(t) {
  const ids = new Set(t.jobs || []);
  return S.jobs.filter((j) => j.project === T.project && (j.taskId === t.id || ids.has(j.id))).sort((a, b) => String(a.started).localeCompare(String(b.started)));
}
// 这件活最后做完、还没收的那份，能不能再补一份来比（formation-match.js 的 doubt 要的那几样），没有是 null。任务已经完成的不问了
function taskDoubt(t) {
  const j = t && t.status !== 'done' && taskJobs(t).filter((x) => x.vs || x.odds).at(-1);
  return j ? { vs: j.vs, odds: j.odds, project: T.project, taskId: t.id, title: t.title } : null;
}
// 反过来，这项外派挂在当前任务图的哪个任务上。记在别的项目的不找：那边的 t1 不是这里的 t1
const jobTask = (j) => (j.taskId && !awayProject(j) ? T.tasks.find((t) => t.id === j.taskId) : null) || null;
// 记在别的项目的外派，卡片上加一句「记在 乙 · t1」，点任务号到那个项目看这个任务
function awayNote(j) {
  const away = awayProject(j);
  if (!away) return null;
  const id = j.taskId;
  return h('div', { class: 'meta away-note' }, awayText(j), id ? ' · ' : null, id ? h('button', { class: 'link', type: 'button', text: id, title: `到「${away}」看这个任务`, onclick: () => openTaskIn(away, id) }) : null);
}
// 主控兼任的 Claude Code 职位（工作方式是「项目经理兼任」）；后台顾问（比如大贤者）是派出去跑的，不算
const isClaudeWho = (who) => who !== 'user' && roleForWho(who)?.mode === 'self';
// 小时工、秘书、总秘书也跑在 Claude Code 上，但不是主控本人：他们手上的活单独算
const HELPER_ROLES = new Set(['temp', 'secretary', 'chief-secretary']);
const isHelperWho = (who) => HELPER_ROLES.has(roleForWho(who)?.id);
const isMainHat = (who) => isClaudeWho(who) && !isHelperWho(who);
// 这件任务能不能选「怎么做」：写代码的活、还没完成。任务面板（flow.js）和「阵型」页的「开打」弹窗（formation-open.js）共用
const canPickHow = (who, status) => status !== 'done' && roleForWho(who)?.mode === 'write';
// 主控这会儿在做的那件事：主控自己名下进行中的、最近动过的那个；没有就看小时工、秘书名下的（主控兼任它们时也是在这个对话里做）
function pickDoing(tasks) {
  const latest = (pick) => tasks.filter((t) => t.status === 'doing' && pick(t.who)).sort((a, b) => String(b.updated).localeCompare(String(a.updated)))[0];
  return latest(isMainHat) || latest(isHelperWho) || null;
}
// session 给了：只看这个对话认领的（任务上的 session 对得上）。没给：只有一个对话开着时照旧看全部；
// 开着两个及以上时，被某个在线对话认领的归那个对话，这里只看没认领的（没有 session，或认领它的对话已经不在线）
function mainDoing(tasks, session) {
  if (session) return pickDoing(tasks.filter((t) => t.session === session));
  const p = currentProject();
  if (!multiSession(p)) return pickDoing(tasks);
  return pickDoing(tasks.filter((t) => !sessionOf(p, t.session)));
}
// 任务卡上「正在干的那一步」：任务号 → 那一步。只有一个对话时放在主控最近在做的那张卡上；
// 开着两个及以上对话时，每个在干活的对话在它认领的那张卡上写它自己的那一步
function liveActions(tasks) {
  const p = currentProject();
  const out = new Map();
  if (!multiSession(p)) {
    const act = mainAction(p);
    const t = act ? mainDoing(tasks) : null;
    if (t) out.set(t.id, act);
    return out;
  }
  for (const s of projectSessions(p)) {
    const t = s.state === 'working' && s.action?.text ? mainDoing(tasks, s.session) : null;
    if (t && !out.has(t.id)) out.set(t.id, s.action.text);
  }
  return out;
}
// 进行中、被某个在线对话认领的任务是哪个对话的（只有一个对话开着时不标，给 null）
function taskSession(t) {
  const p = currentProject();
  return t.status === 'doing' && t.session && multiSession(p) ? sessionOf(p, t.session) : null;
}

// 只排未完成的任务。正在处理的放在第 0 步，可以直接开始的放在第 1 步。
function taskLevels(tasks) {
  const byId = new Map(tasks.filter((t) => t.status !== 'done').map((t) => [t.id, t]));
  const level = new Map();
  const stack = new Set();
  const visit = (t) => {
    if (level.has(t.id)) return level.get(t.id);
    if (stack.has(t.id)) return 0;
    stack.add(t.id);
    let L = 0;
    if (t.status === 'todo') {
      L = 1;
      for (const d of t.after || []) if (byId.has(d)) L = Math.max(L, 2, visit(byId.get(d)) + 1);
    }
    stack.delete(t.id);
    level.set(t.id, L);
    return L;
  };
  byId.forEach(visit);
  return level;
}
const taskNum = (t) => parseInt(String(t.id || '').slice(1), 10) || 0;
function taskOrder(tasks, level = taskLevels(tasks)) {
  const priority = (t) => t.status === 'blocked' ? 0 : t.status === 'review' ? 1 : t.who === 'user' ? 2 : 3;
  return tasks.filter((t) => level.has(t.id)).sort((a, b) =>
    level.get(a.id) - level.get(b.id) || priority(a) - priority(b) || taskNum(a) - taskNum(b));
}
// 冻结：frozen 是你直接冻结的，waitFor 是上游有冻结、要等它们解冻的（只对待开始的任务算数）
const isFrozen = (t) => !!t.frozen;
const thawWait = (t) => (t.status === 'todo' && !t.frozen && t.waitFor?.length ? t.waitFor : null);
const thawText = (ids) => `等 ${ids.join('、')} 解冻`;
// 前置都做完了、自己还没开始、也没被冻结的
const isReady = (t) => t.status === 'todo' && !t.frozen && !t.waitFor?.length && (t.after || []).every((d) => T.tasks.find((x) => x.id === d)?.status === 'done');
// 雪花小图标（冻结）
const SNOW_D = (() => {
  let d = '';
  for (let i = 0; i < 6; i++) {
    const a = (Math.PI / 3) * i - Math.PI / 2;
    const [ux, uy] = [Math.cos(a), Math.sin(a)];
    const p = (r, s) => `${(6 + ux * r - uy * s).toFixed(2)} ${(6 + uy * r + ux * s).toFixed(2)}`;
    d += `M6 6L${p(5, 0)}M${p(2.5, 1.5)}L${p(3.8, 0)}L${p(2.5, -1.5)}`;
  }
  return d;
})();
function snowIcon(cls = 'snow') {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 12 12');
  svg.setAttribute('class', cls);
  svg.setAttribute('aria-hidden', 'true');
  svg.innerHTML = `<path d="${SNOW_D}" fill="none" stroke="currentColor" stroke-width="1.25" stroke-linecap="round" stroke-linejoin="round"/>`;
  return svg;
}
// 卡片、面板上的冻结标记：图标加文字，不只靠颜色
function freezeTag(t) {
  if (isFrozen(t)) return h('span', { class: 'fz', title: '项目经理先不会开始，点开卡片可解冻' }, snowIcon(), '已冻结');
  const w = thawWait(t);
  return w ? h('span', { class: 'fz wait', title: thawText(w) }, snowIcon(), thawText(w)) : null;
}

// 主控这会儿在干嘛（后台从对话记录里读出的一句话）
function mainAction(p) {
  return p?.state === 'working' && p.mainAction?.text ? p.mainAction.text : '';
}

// ---------- 实时记录的最后几行 ----------
async function loadTail(jobId) {
  const c = MON.tails.get(jobId) || { raw: '', next: 0, at: 0 };
  if (Date.now() - c.at < 2500) return c;
  c.at = Date.now();
  MON.tails.set(jobId, c);
  try {
    const more = await api(`/api/jobs/${enc(jobId)}/log?from=${c.next}`);
    c.raw = (c.raw + more.text).slice(-200000);
    c.next = more.next;
  } catch {}
  return c;
}
// 把实时记录的最后几行画进 box；读回来后原地更新，不重画整页
function paintTail(box, c) {
  const n = Number(box.dataset.n) || 3;
  const lines = prettyLog(c.raw)
    .filter(([cls]) => cls === 'say' || cls === 'cmd' || cls === 'file' || cls === 'err')
    .slice(-n)
    .map(([cls, text]) => h('div', { class: cls, text: firstLine(text, 140) }));
  fill(box, lines.length ? lines : [h('div', { class: 'meta', text: '刚开始，还没有记录' })]);
}
function tailBox(jobId, n = 3) {
  const box = h('div', { class: 'logbox', 'data-tail': jobId, 'data-n': String(n) });
  const cached = MON.tails.get(jobId);
  if (cached) paintTail(box, cached);
  else box.append(h('div', { class: 'meta', text: '读取中…' }));
  loadTail(jobId).then((c) => paintTail(box, c));
  return box;
}
function refreshTails(scope) {
  scope.querySelectorAll('[data-tail]').forEach((box) => loadTail(box.dataset.tail).then((c) => box.isConnected && paintTail(box, c)));
}

// ---------- 一件任务的进程 ----------
function processSteps(t) {
  const steps = [];
  for (const j of taskJobs(t)) {
    const name = jobWorkerName(j);
    const start = new Date(j.started).getTime();
    steps.push({ t: start, cls: 'done', what: `${j.parent ? '接着让' : '派给'}${name}${coverSuffix(j)}：${jobKindBase(j)}`, hand: j });
    if (j.status === 'queued') {
      steps.push({ t: start, cls: 'warn', what: `${name} · ${queueText(j)}`, job: j });
      continue;
    }
    if (j.status === 'running') {
      steps.push({ t: start, cls: 'doing', what: `${name}在${jobKindBase(j)}`, clock: j.started, job: j, live: true });
      continue;
    }
    const end = j.ended ? new Date(j.ended).getTime() : start;
    if (networkNote(j)) {
      steps.push({ t: end, cls: 'warn', what: `${name}：${j.statusNote}`, job: j });
      continue;
    }
    const bits = [];
    if (j.mustFix != null) bits.push(j.mustFix ? `${j.mustFix} 项必改` : '没有必改项');
    if (j.suggestions) bits.push(`${j.suggestions} 条建议`);
    if (j.changes) bits.push(`改了 ${j.changes.length} 个文件`);
    const bad = j.status === 'failed' || j.status === 'lost' || !!j.needsHuman;
    steps.push({
      t: end,
      cls: bad || j.mustFix ? 'warn' : 'done',
      what: j.needsHuman ? `${name}的外派任务需要人工干预` : j.quota ? `${seatName(j, j.coveringFor || j.kind)}的 ${engineText(j.kind)} ${j.quota.reason}，${j.substitutedBy ? `换${standIn(jobById(j.substitutedBy)?.kind)}接着做` : '其他工具均不可用，已暂停等待'}` : j.status === 'failed' ? `${name}的外派任务已失败` : j.status === 'lost' ? `${name}的外派任务已中断` : j.status === 'stopped' ? `${name}已停止` : `${name}提交了结果`,
      span: [start, end],
      res: bits.length ? bits.join('，') : j.summary ? firstLine(plainText(j.summary), 90) : '',
      bad: bad || !!j.mustFix,
      job: j,
      checks: j,
    });
    if (j.outcome) {
      const ev = MON.events.find((e) => (e.event === 'adopt' || e.event === 'discard') && e.job === j.id);
      steps.push({ t: ev ? evTime(ev) : null, cls: j.outcome === 'adopted' ? 'done' : '', what: j.outcome === 'adopted' ? `${pmName()}采纳了改动` : `${pmName()}放弃了这份改动` });
    }
  }
  // 任务图上的状态变化（谁标的）、冻结和解冻
  for (const e of MON.events) {
    if (e.event !== 'task' || e.taskId !== t.id) continue;
    if (e.action === 'freeze' || e.action === 'unfreeze') {
      steps.push({ t: evTime(e), cls: '', what: `${byText(e.by)}${e.action === 'freeze' ? '冻结了这个任务' : '解冻了这个任务'}` });
      continue;
    }
    if (!e.status || e.action === 'add') continue;
    if (e.fields && !e.fields.includes('status')) continue; // 拉线、改描述这类不算状态变化
    if (e.by === 'zk') continue; // 派活和交回自动改的状态，上面已经有了
    steps.push({ t: evTime(e), cls: e.status === 'done' ? 'done' : '', what: `${byText(e.by)}将状态改为「${TASK_ST[e.status] || e.status}」` });
  }
  // 采纳、放弃的事件可能已经不在动态里（t 为空）：留在它那一单后面，不参与排序
  steps.forEach((s, i) => (s.i = i));
  steps.sort((a, b) => (a.t ?? b.t ?? 0) - (b.t ?? a.t ?? 0) || a.i - b.i);
  if (t.status !== 'done') {
    const wait = (t.after || []).filter((d) => T.tasks.find((x) => x.id === d)?.status !== 'done');
    if (t.status === 'review') steps.push({ cls: 'next', what: '待验收' });
    else if (t.status === 'todo' && isFrozen(t)) steps.push({ cls: 'next frozen', what: '已冻结：项目经理先不会开始，只有你能在任务图里解冻' });
    else if (t.status === 'todo' && thawWait(t)) steps.push({ cls: 'next frozen', what: thawText(thawWait(t)) });
    else if (t.status === 'todo') steps.push({ cls: 'next', what: wait.length ? `等 ${wait.join('、')} 做完` : '可以开始了' });
    else if (t.status === 'doing' && isClaudeWho(t.who)) {
      const act = liveActions(T.tasks).get(t.id) || '';
      const s = taskSession(t);
      steps.push({ cls: 'doing', what: `${whoLabel(t.who)}在做${s ? `（${sessionLabel(s, 16)}）` : ''}`, res: act ? `正在：${act}` : '' });
    } else if (t.status === 'blocked') steps.push({ cls: 'warn', what: '已卡住', res: t.note || '', bad: true });
  }
  return steps;
}

function processView(t) {
  const steps = processSteps(t);
  if (!steps.length) return h('div', { class: 'hud-empty', text: '还没开始' });
  return h(
    'ul',
    { class: 'proc' },
    steps.map((s) => {
      const when = s.span ? `${hhmm(s.span[0])}–${hhmm(s.span[1])} · ${dur(new Date(s.span[0]).toISOString(), new Date(s.span[1]).toISOString())}` : s.t ? hhmm(s.t) : '';
      const acts = [];
      if (s.job && !s.live) acts.push(h('button', { class: 'link', type: 'button', text: s.job.status === 'queued' ? '看详情' : s.job.changes || s.job.diffFile ? '看改动和结果' : '看结果', onclick: () => openJob(s.job.id) }));
      if (s.live) acts.push(h('button', { class: 'link', type: 'button', text: '看实时记录', onclick: () => openJob(s.job.id) }));
      return h(
        'li',
        { class: s.cls || '' },
        h('span', { class: 'mk' }),
        when || s.clock ? h('span', { class: 'when' }, when, s.clock ? h('span', { 'data-since': s.clock, text: `已耗时 ${dur(s.clock)}` }) : null) : null,
        h('span', { class: 'what', text: s.what }),
        s.res ? h('span', { class: 'res' + (s.bad ? ' bad' : ''), text: s.res }) : null,
        s.hand ? handoffCard(s.hand) : null,
        s.checks ? checksBlock(s.checks) : null,
        acts.length ? h('span', { class: 'acts' }, acts) : null,
        s.live ? tailBox(s.job.id, 3) : null,
      );
    }),
  );
}

// ---------- 一件任务花了多少 ----------
// 10 万以上不带小数，和右栏「对话容量」一个写法
const tokenText = (n) => (n >= 100000 ? `${Math.round(n / 10000).toLocaleString('zh-CN')} 万` : n >= 10000 ? `${(n / 10000).toFixed(1)} 万` : Math.round(n || 0).toLocaleString('zh-CN'));
// 五段横条，下面列名称和数字（为 0 的不列）；颜色在 flow.css 的 .cost-*。用量报表「花在哪些任务上」也用，数字按报表的写法传 num。
// 报表里整行是一个按钮，所以里面全用 span
function costParts(parts, num = tokenText) {
  const names = { main: pmName(), first: '首次', review: '审查', redo: '返工和接替', failed: '没做成' };
  const rows = Object.entries(names).filter(([k]) => parts?.[k] > 0);
  return [
    h('span', { class: 'cost-bar', 'aria-hidden': 'true' }, rows.map(([k]) => h('i', { class: `cost-${k}`, style: { flex: String(parts[k]) } }))),
    h('span', { class: 'cost-list' }, rows.map(([k, name]) => h('span', {}, h('i', { class: `cost-${k}` }), h('span', { text: name }), h('b', { text: num(parts[k]) })))),
  ];
}

// 每个项目的账：项目名 → { at, tasks, reading }。两处面板共用，1 分钟内读过（没读到也算）就不再读，同时要的合成一次。
// 没读到时留着上次的数字；一次都没读到过（旧后台没有这个接口）就是空的，页面上不出现这一块
const LEDGER_FRESH = 60000;
const ledgers = new Map();
function loadLedger(project) {
  if (!ledgers.has(project)) ledgers.set(project, { at: 0, tasks: {}, reading: null });
  const c = ledgers.get(project);
  if (c.reading || Date.now() - c.at < LEDGER_FRESH) return c;
  c.at = Date.now();
  c.reading = api(`/api/projects/${enc(project)}/ledger`)
    .then((d) => (c.tasks = d.tasks || {}))
    .catch(() => {})
    .then(() => (c.reading = null));
  return c;
}
const costKey = (project, id) => `cost:${project || ''}:${id}`;
// 手上有数字就马上画好，正在读的等读到再画。默认用原生 details/summary 收成一行，点开看明细；
// 展开状态记在 foldOpen 里，面板重画和数据晚到时都保留展开状态和键盘焦点
function costBox(t) {
  const key = costKey(T.project, t.id);
  const box = h('details', { class: 'cost', hidden: true, 'data-fold-key': key });
  box.addEventListener?.('toggle', () => {
    if (box.hidden || box.isConnected === false) return;
    if (box.open) foldOpen.add(key);
    else foldOpen.delete(key);
  });
  const c = loadLedger(T.project);
  const draw = () => paintCost(box, c.tasks[t.id]);
  draw();
  c.reading?.then(() => {
    if (box.isConnected !== false) draw();
  });
  return box;
}
function paintCost(box, c) {
  const show = c?.total > 0 || c?.unmetered > 0 || c?.running > 0;
  if (!show) {
    box.hidden = true;
    box.open = false;
    return fill(box);
  }
  const key = box.dataset?.foldKey || '';
  const wasOpen = box.hidden ? !!key && foldOpen.has(key) : !!box.open;
  if (key) {
    if (wasOpen) foldOpen.add(key);
    else foldOpen.delete(key);
  }
  const engines = Object.entries(ENGINE_NAME).filter(([k]) => c.engines?.[k] > 0);
  const notes = [
    c.inferred > 0 ? `${pmName()}这部分有 ${tokenText(c.inferred)}${c.inferred >= 10000 ? '' : ' '}是按前后文推算的` : '',
    c.unmetered > 0 ? `有 ${c.unmetered} 项外派没有用量记录，没算进来` : '',
    c.running > 0 ? `还有 ${c.running} 项在跑，做完再算` : '',
  ].filter(Boolean);
  const summary = h(
    'summary',
    { class: 'fold-h cost-h', 'data-fold': key || null },
    h('span', { class: 'cost-lbl', text: '花了多少' }),
    c.total > 0
      ? h('b', { class: 'cost-val', text: tokenText(c.total) })
      : h('span', { class: 'cost-val muted', text: c.running > 0 ? '还在跑，做完再算' : '没有用量记录' }),
    icon('chev', 'i fold-chev'),
  );
  const body = h(
    'div',
    { class: 'cost-body' },
    c.total > 0 && c.cached > 0 ? h('div', { class: 'cost-cached', text: `另有重复读取 ${tokenText(c.cached)}` }) : null,
    c.total > 0 ? costParts(c.parts) : null,
    engines.length ? h('div', { class: 'cost-eng' }, engines.map(([k, name]) => h('span', { text: `${name} ${tokenText(c.engines[k])}` }))) : null,
    notes.map((text) => h('div', { class: 'cost-note', text })),
  );
  keepFold(box, () => {
    box.hidden = false;
    fill(box, summary, body);
    box.open = wasOpen;
  });
}

// ---------- 一件任务的分工：谁干了哪一部分、用了什么 ----------
// 数据来自后台的 /parts（字段见 开发说明.md 的接口那一节）：parts 一项是一个人干的一段，people 一项是一个人在这件任务里的合计。
// 任务卡上的短清单（partsList）、已完成卡上的一排头像（partFacesEl）、任务面板里一人一块的详情（partsBox）都在这里，别的页面也能直接用
const partLive = (p) => p.status === 'running' || p.status === 'queued';
const partBad = (p) => !!p.needsHuman || p.status === 'failed' || p.status === 'lost' || p.status === 'stopped';
// 这几段接替的是谁（当时的职位名）；没有接替给 ''
const partCovering = (list) => [...new Set(list.map((p) => p.coveringName).filter(Boolean))].join('、');

// 一段是哪种活。接替的人名字那里已经写了接替谁，这里写接过来干的是什么
function partText(p) {
  const mode = MODE_TEXT[p.mode] || '';
  if (p.part === 'cover') return mode || PART_TEXT.cover;
  if (p.part === 'retry') return mode ? `${mode}重来` : PART_TEXT.retry;
  if (p.part === 'resume') return p.mode === 'write' ? '接着写' : mode ? `接着${mode}` : PART_TEXT.resume;
  if (p.part === 'review' && p.round > 1) return `第 ${p.round} 轮审查`;
  if (p.part === 'rework' && p.round > 1) return `第 ${p.round} 次返工`;
  if (p.part === 'accept' && p.summary) return `改为「${p.summary}」`;
  return PART_TEXT[p.part] || mode || '处理任务';
}
// 一个人的几段并成一句：「写代码、返工 2 次」「审查 2 轮」。同一种活只写一次，后面带次数；只有一段时照 partText 写（带第几轮）
function partsText(list) {
  if (list.length === 1) return partText(list[0]);
  const count = new Map();
  for (const p of list) {
    const text = p.part === 'review' || p.part === 'rework' ? PART_TEXT[p.part] : partText(p);
    count.set(text, (count.get(text) || 0) + 1);
  }
  return [...count].map(([text, n]) => (n < 2 ? text : `${text} ${n} ${text === PART_TEXT.review ? '轮' : '次'}`)).join('、');
}

// 任务卡上的分工清单怎么排（不碰页面，测试直接用）。parts 已经按开始时间排好。
// 一人一行，按出场先后：同一个人做完的几段并成一行，正在做（排队也算）的那一段单独一行。
// 超过 max 行：每人只留一行（正在做的也并进去，这一行照样算正在做）；还放不下就留 max - 1 行，
// 手上有活的人先留、其余按出场先后，剩下的在 rest 里，more 是剩下几个人（画成「还有 N 人」）
function partRows(parts, max = 4) {
  const list = (parts || []).filter(Boolean);
  const build = (split) => {
    const rows = [];
    const mine = new Map();
    for (const p of list) {
      const live = partLive(p);
      if (live && split) {
        rows.push({ who: p.who, parts: [p], live: p });
        continue;
      }
      if (!mine.has(p.who)) {
        mine.set(p.who, { who: p.who, parts: [], live: null });
        rows.push(mine.get(p.who));
      }
      const row = mine.get(p.who);
      row.parts.push(p);
      if (live) row.live = p;
    }
    return rows;
  };
  let rows = build(true);
  if (rows.length <= max) return { rows, more: 0, rest: [] };
  rows = build(false);
  if (rows.length <= max) return { rows, more: 0, rest: [] };
  const keep = new Set(rows.filter((r) => r.live).slice(0, max - 1));
  for (const r of rows) if (keep.size < max - 1) keep.add(r);
  const rest = rows.filter((r) => !keep.has(r));
  return { rows: rows.filter((r) => keep.has(r)), more: rest.length, rest };
}

// 这一段（或这个人的合计）是谁：头像用哪个、名字怎么写。项目经理用现成的取法（改过名字的写改过的），接替的统称小时工，
// 别的职位写当时的名字；职位已经删掉的只剩名字
function partPerson(p) {
  if (p.who === 'user') return { av: 'user', name: '你' };
  if (p.who === 'main') return { av: mainRole(), name: pmName() };
  if (p.who === 'temp') return { av: roleOnEngine(roleById('temp') || { id: 'temp', name: tempName() }, p.engine), name: tempName() };
  const r = roleById(p.who);
  return { av: r ? roleOnEngine(r, p.engine) : { name: p.name || '' }, name: p.name || r?.name || ENGINE_NAME[p.engine] || '' };
}
// 清单、面板和悬停提示共用「后端大师」「小时工 接替后端大师」
const partName = (name, covering) => covering ? `${name} 接替${covering}` : name;
const partRowName = (row) => partName(partPerson(row.live || row.parts[0]).name, partCovering(row.parts));

const partFailText = (p) => (p.needsHuman ? '需要人工干预' : p.part === 'check' ? '没过' : p.status === 'lost' ? '已中断' : p.status === 'stopped' ? '已停止' : '已失败');
// 没做成的原因，卡片上只写头几个字：额度、账号的问题照写，别的写结果的第一句，都没有就写状态
function partWhy(p) {
  if (p.needsHuman || p.part === 'check' || p.status === 'stopped') return partFailText(p);
  return jobById(p.jobId)?.quota?.reason?.replace(/^说/, '') || firstLine(plainText(p.summary || ''), 8) || partFailText(p);
}
// 清单一行最后的状态：做完的打勾（后面可以带一句结果），在做的转圈加用时，排队的写排队，没做成的打叉、写原因的头几个字。
// 一行里几段时看最后那一段（审了两轮，看第二轮的结论）
function partRowState(row) {
  const p = row.live || row.parts[row.parts.length - 1];
  if (row.live) {
    if (p.status !== 'queued') return { cls: 'live', clock: p.started, approx: !!p.approx };
    const j = jobById(p.jobId);
    return { cls: 'queued', text: j ? queueText(j) : '排队中' };
  }
  if (partBad(p)) return { cls: 'bad', text: partWhy(p) };
  if (p.mustFix) return { cls: 'warn', text: `${p.mustFix} 项必改` };
  if (p.unchecked) return { cls: 'warn', text: '没验就合了' };
  return { cls: 'ok', text: p.suggestions ? `${p.suggestions} 条建议` : '' };
}
// 一段的结果，一条一句：验收跑了几次、改了几个文件、几项必改几条建议、采纳了还是放弃了
function partResult(p) {
  const bits = [];
  if (p.part === 'check' && p.runs) {
    const ok = p.status === 'done';
    bits.push(p.runs > 1 ? `跑了 ${p.runs} 次，${ok ? '最后通过' : '最后没过'}` : `跑了 1 次，${ok ? '通过' : '没过'}`);
  } else if (partBad(p)) bits.push(partFailText(p));
  if (p.changes) bits.push(`改了 ${p.changes} 个文件`);
  if (p.mustFix != null) bits.push(p.mustFix ? `${p.mustFix} 项必改` : '没有必改项');
  if (p.suggestions) bits.push(`${p.suggestions} 条建议`);
  if (p.unchecked) bits.push('没验就合了');
  else if (p.outcome === 'adopted' && p.part !== 'merge') bits.push('已采纳');
  if (p.outcome === 'discarded' && p.part !== 'discard') bits.push('已放弃');
  return bits;
}
// 用了多久（毫秒 → 字），和别处的用时一个写法
const partTook = (ms) => (ms < 1000 ? '不到 1 秒' : dur(new Date(0), new Date(ms)));
// 什么时候：今天的只写几点，别的日子带上日期；没有时间给 ''
function partWhen(t, now = Date.now()) {
  const d = new Date(t ?? NaN);
  if (!Number.isFinite(d.getTime())) return '';
  const day = (x) => `${x.getFullYear()}-${x.getMonth()}-${x.getDate()}`;
  return day(d) === day(new Date(now)) ? hhmm(d) : `${d.getMonth() + 1} 月 ${d.getDate()} 日 ${hhmm(d)}`;
}
// 做完的一段用了多久。合并、放弃、改状态是一下子的事，不写；自己动手的时间是估的，写「约」
const partSpan = (p, label = '') => (['merge', 'discard', 'accept'].includes(p.part) || !(p.ms >= 0) ? '' : `${p.approx ? '约 ' : label}${partTook(p.ms)}`);
const APPROX_NOTE = '从任务标成进行中到状态变了的时间，不是实际干了这么久';
// 一行的完整说明（鼠标停上去看）：谁、干了什么，每一段什么时候、多久、结果、是哪项外派
function partRowTip(row, notes) {
  const lines = [`${partRowName(row)} · ${partsText(row.parts)}`];
  for (const p of row.parts) {
    const took = partLive(p) ? (p.status === 'queued' ? '排队中' : '正在做') : partSpan(p, '用时 ');
    const bits = [partWhen(p.started), took, ...partResult(p), notes?.get(p.key), p.jobId && p.key === p.jobId ? `编号：${p.jobId}` : ''].filter(Boolean);
    lines.push(bits.length ? `${partText(p)}：${bits.join(' · ')}` : partText(p));
  }
  return lines.join('\n');
}

// 状态记号：勾、叉、叹号、排队的小圈，用样式画（style.css 的 .pl-mk）。旁边没有字时读屏念这几个词。
// 状态的类名都带 is-，免得撞上别处的 .warn、.live
const PART_MARK = { ok: '做完了', warn: '要处理', bad: '没做成', queued: '排队中' };
const partMark = (cls) => h('i', { class: `pl-mk is-${cls}`, role: 'img', 'aria-label': PART_MARK[cls] || '' });
const partSpin = () => h('span', { class: 'spin', role: 'img', 'aria-label': '正在做' });
function partStateEl(st) {
  if (st.cls === 'live') {
    const iso = st.clock == null ? null : new Date(st.clock).toISOString();
    return h('span', { class: 'pl-st' }, partSpin(), st.approx ? '约 ' : null, iso ? h('span', { 'data-clock': iso, text: dur(iso) }) : null);
  }
  return h('span', { class: 'pl-st' }, st.cls === 'queued' ? null : partMark(st.cls), st.text ? h('span', { text: st.text }) : null);
}
// 清单的一行。不是按钮（任务卡本身是一个按钮，里面不再套按钮）：data-pl-who 记着是谁，卡片按下时认出点的是哪一行
function partRowEl(row, notes) {
  const person = partPerson(row.live || row.parts[0]);
  const covering = partCovering(row.parts);
  const st = partRowState(row);
  const tip = partRowTip(row, notes);
  return h(
    'div',
    { class: `pl-row is-${st.cls}`, 'data-pl-who': row.who, title: tip },
    avatar(person.av, '', tip),
    h('span', { class: 'pl-who', text: person.name }),
    // 名字那一列各行对齐；后面这一格里左边写干了哪一部分，右边是状态
    h('span', { class: 'pl-rest' }, h('span', { class: 'pl-what', text: (covering ? `接替${covering} · ` : '') + partsText(row.parts) }), partStateEl(st)),
  );
}
// 任务卡上的分工清单；还没人动过的任务（没有分工）返回 null
function partsList(parts, max = 4, notes) {
  const { rows, more, rest } = partRows(parts, max);
  if (!rows.length) return null;
  return h(
    'div',
    { class: 'pl' },
    rows.map((r) => partRowEl(r, notes)),
    more ? h('div', { class: 'pl-more', text: `还有 ${more} 人`, title: rest.map((r) =>
      [`${partRowName(r)}：${partsText(r.parts)}`, ...r.parts.map((p) => notes?.get(p.key))].filter(Boolean).join(' · ')).join('\n') }) : null,
  );
}

// 已经派出重试的只在接着做的那一项上写，免得同一次断网算两项
function jobNetNote(j) {
  if (j.netRetryAt && j.retriedBy) return '';
  const prior = j.status === 'running' && j.parent && jobById(j.parent);
  return networkNote(j) || (prior?.netRetryAt && prior.statusNote) || '';
}

// 已完成的卡上（不碰页面，测试直接用）：参与的人按出场先后，最多 max 个头像、多的给 more；一句最短的话「3 人 · 写、审、返工 1 次」；
// tip 是停上去的提示，一人一行写他干了什么
function partFaces(parts, max = 4) {
  const list = (parts || []).filter(Boolean);
  const by = new Map();
  for (const p of list) {
    if (!by.has(p.who)) by.set(p.who, []);
    by.get(p.who).push(p);
  }
  const people = [...by.values()].map((segs) => ({ who: segs[0].who, segs, tip: `${partRowName({ parts: segs })}：${partsText(segs)}` }));
  const words = [];
  let rework = 0;
  const say = (w) => words.includes(w) || words.push(w);
  for (const p of list) {
    if (p.part === 'rework') {
      rework++;
      say(PART_TEXT.rework);
    } else if (p.part === 'direct') say('自己做');
    else if (PART_SHORT[p.mode]) say(PART_SHORT[p.mode]);
  }
  // 只有验收、合并这类动作的（没有哪种活可说），照清单的说法写
  const said = words.length ? words.map((w) => (w === PART_TEXT.rework ? `${w} ${rework} 次` : w)).join('、') : list.length ? partsText(list) : '';
  return { faces: people.slice(0, max), more: Math.max(0, people.length - max), text: people.length ? `${people.length} 人 · ${said}` : '', tip: people.map((x) => x.tip).join('\n') };
}
// 已完成的卡上那一排：小头像加一句话；没有分工返回 null
function partFacesEl(parts, max = 4) {
  const f = partFaces(parts, max);
  if (!f.faces.length) return null;
  return h(
    'div',
    { class: 'pl-faces', title: f.tip },
    h(
      'span',
      { class: 'pl-avs' },
      f.faces.map((x) => {
        const el = avatar(partPerson(x.segs[0]).av, '', x.tip);
        el.setAttribute('data-pl-who', x.who);
        return el;
      }),
      f.more ? h('span', { class: 'pl-plus', text: `+${f.more}` }) : null,
    ),
    h('span', { class: 'pl-say', text: f.text }),
  );
}

// 每个项目的分工清单：项目名 → { at, key, tasks, sigs, stamp, loaded, failed, reading }。任务卡和面板共用一份。
// 有人在干活时隔 5 秒读一次；没人干活时任务图或外派有变化才读；页面不在前台不读。没读到时留着上次的，1 分钟内不再问；
// 一次都没读到过（旧后台没有这个接口）就是空的：卡片上不画清单，面板里不出现这一块。
// stamp：读回来的和上次不一样就加一，各视图拿它判断要不要重画
const PARTS_LIVE = 5000;
const PARTS_GAP = 2000;
const PARTS_RETRY = 60000;
const PARTS_DETAIL_LIVE = 10000;
const partsOf = new Map();
const partsDetail = new Map();
const partsDetailKey = (project, id) => `${project}\n${id}`;
// 失败时间单独记一分钟，换项目、清掉大块数据后也不重复问
const partsFailures = new Map();
function partsFailed(key) {
  const now = Date.now();
  for (const [k, at] of partsFailures) if (now - at >= PARTS_RETRY) partsFailures.delete(k);
  partsFailures.set(key, now);
}
const partsCooling = (key) => partsFailures.has(key) && Date.now() - partsFailures.get(key) < PARTS_RETRY;
// Map 末尾是最近用过的。清明细时一并清掉「分工」「用了什么」及其子项的展开状态。
function dropPartsDetail(k) {
  partsDetail.delete(k);
  const key = partsFoldKey(...k.split('\n'));
  foldShut.delete(key);
  for (const open of foldOpen) if (open === key || open.startsWith(key + ':')) foldOpen.delete(open);
}
function recentParts(cache, key, create) {
  const c = cache.get(key) || create();
  cache.delete(key);
  cache.set(key, c);
  if (cache === partsOf && cache.size > 3) {
    const project = [...cache.keys()].find((p) => p !== current);
    cache.delete(project);
    for (const k of partsDetail.keys()) if (k.startsWith(project + '\n')) dropPartsDetail(k);
  }
  if (cache === partsDetail && cache.size > 30) {
    const panel = $('flowPanel');
    const keep = !panel.hidden && partsDetailKey(T.project, panel.dataset.id);
    dropPartsDetail([...cache.keys()].find((k) => k !== keep));
  }
  return c;
}
const partsBusy = (project) =>
  (S.jobs || []).some((j) => j.project === project && (j.status === 'running' || j.status === 'queued')) || (S.projects || []).some((p) => p.name === project && p.state === 'working');
// 任务图或外派有没有变（新派、做完、验了、采纳、改了状态、换了人）：变了就该重读
const partsChangeKey = (project) =>
  JSON.stringify([
    T.project === project ? T.tasks.map((t) => [t.id, t.status, t.who, t.updated]) : 0,
    (S.jobs || []).filter((j) => j.project === project).map((j) => [j.id, j.status, j.outcome, j.mustFix, j.checks?.length, !!j.needsHuman]),
  ]);
// 一件任务的分工有没有变（要不要重画）。正在做的那段每次读回来用时都不一样，不算变
const partSig = (e) =>
  JSON.stringify([
    (e?.parts || []).map((p) => [
      p.key, p.who, p.name, p.engine, p.model, p.part, p.mode, p.round, p.status, p.started, p.ended, partLive(p) ? 0 : p.ms,
      p.changes, p.mustFix, p.suggestions, p.outcome, p.needsHuman, p.summary, p.tokens, p.coveringName, p.runs, p.failed, p.unchecked,
      p.approx, p.asName, p.inferred, p.shared, p.toolCount, p.errorCount, p.skills?.length,
    ]),
    (e?.people || []).map((x) => [x.who, x.tokens, x.jobs]),
  ]);
function loadParts(project, force = false) {
  const c = recentParts(partsOf, project, () => ({ at: 0, key: null, tasks: {}, sigs: new Map(), stamp: 0, loaded: false, failed: false, reading: null }));
  if (!project || c.reading || document.hidden || partsCooling(project)) return c;
  const now = Date.now();
  // 上次没读到的，过了 1 分钟直接再读；读到过的看新旧
  if (!force && c.at && !c.failed) {
    const age = now - c.at;
    if (age < PARTS_GAP) return c;
    if (partsBusy(project) ? age < PARTS_LIVE : partsChangeKey(project) === c.key) return c;
  }
  c.at = now;
  c.key = partsChangeKey(project);
  c.reading = api(`/api/projects/${enc(project)}/parts`)
    .then((d) => {
      const tasks = d.tasks && typeof d.tasks === 'object' && !Array.isArray(d.tasks) ? d.tasks : {};
      const sigs = new Map(Object.entries(tasks).map(([id, e]) => [id, partSig(e)]));
      const same = sigs.size === c.sigs.size && [...sigs].every(([id, sig]) => c.sigs.get(id) === sig);
      c.tasks = tasks;
      c.sigs = sigs;
      c.loaded = true;
      c.failed = false;
      partsFailures.delete(project);
      if (!same) c.stamp++;
    })
    .catch(() => {
      c.failed = true;
      partsFailed(project);
    })
    .then(() => {
      // 从读完那一刻起算新旧：后台回得慢时不会一条接一条地问
      c.at = Date.now();
      c.reading = null;
    });
  return c;
}
// 一件任务的明细（每一段用了哪些工具、技能，改了哪些文件，跑了哪些检查；项目经理自己的那一份）：贵一些，只在打开面板时读。
// 做完的读一次就够；还在做的（live）隔 10 秒再读；清单里这件任务变了（ver 对不上）也重读。没读到记 failed，一分钟内不再问。
// ver 是这次问的时候清单是哪一版，got 是手上这份明细对应哪一版
function loadTaskParts(project, id, { live = false, ver = '', force = false } = {}) {
  const k = partsDetailKey(project, id);
  const c = recentParts(partsDetail, k, () => ({ at: 0, ver: null, got: null, data: null, failed: partsCooling(k), reading: null }));
  if (!project || c.reading || document.hidden || partsCooling(k)) return c;
  const age = Date.now() - c.at;
  if (c.at && !(live && (force || age >= PARTS_DETAIL_LIVE)) && !(ver !== c.ver && age >= PARTS_GAP)) return c;
  c.at = Date.now();
  c.ver = ver;
  c.reading = api(`/api/projects/${enc(project)}/parts/${enc(id)}`)
    .then((d) => {
      if (!Array.isArray(d?.parts)) throw new Error('没有分工');
      c.data = d;
      c.got = ver;
      c.failed = false;
      partsFailures.delete(k);
    })
    .catch(() => {
      c.failed = true;
      partsFailed(k);
    })
    .then(() => {
      c.at = Date.now();
      c.reading = null;
    });
  return c;
}

// 工具清单怎么列（不碰页面，测试直接用）：按次数从多到少。接进来的外部工具（名字是 mcp__来源__工具）只写工具名，来源单独给；
// 同一个来源有两个及以上的并成一行（items 里是每一个），点开再看
function toolRows(tools) {
  const rows = [];
  const bySource = new Map();
  for (const x of tools || []) {
    const m = /^mcp__(.+?)__(.+)$/.exec(String(x.tool || ''));
    const row = { name: m ? m[2] : String(x.tool || ''), source: m ? m[1] : '', n: x.n || 0, errors: x.errors || 0 };
    if (!m) rows.push(row);
    else {
      if (!bySource.has(row.source)) bySource.set(row.source, []);
      bySource.get(row.source).push(row);
    }
  }
  for (const [source, items] of bySource) {
    if (items.length < 2) rows.push(items[0]);
    else rows.push({ name: '', source, n: items.reduce((n, x) => n + x.n, 0), errors: items.reduce((n, x) => n + x.errors, 0), items: items.sort((a, b) => b.n - a.n) });
  }
  return rows.sort((a, b) => b.n - a.n);
}
// 实际使用优先，未分配却使用的提醒也要留住。早期记录能确认读过，无法判断当时有没有分配。
function partSkills(list) {
  const rank = { unauthorized: 6, 'used-asked': 5, 'used-assigned': 4, builtin: 3, 'old-record': 2, 'read-failed': 1, 'asked-unused': 0 };
  const skills = new Map();
  for (const s of list) {
    const key = `${s.source} ${s.id ?? s.name}`;
    const prev = skills.get(key);
    const strength = rank[s.status] ?? 2; // 项目经理的使用记录只有来源和名字
    const prior = rank[prev?.status] ?? 2;
    if (!prev || strength > prior || (strength === prior && !prev.evidence && s.evidence)) skills.set(key, s);
  }
  return [...skills.values()];
}
// 一个人在这件任务里用了什么（不碰页面，测试直接用）：把他每一段的明细合起来。segs 是他的每一段，detail 是明细接口的 detail；
// main 只在项目经理那一块传（他自己的工具和技能在 main 里）。tools 是 null 表示没有运行记录；bare 是有几项外派没有运行记录；
// recorded 是技能有没有记录；检查只算在验收的那一段上，免得写代码的人和验收的人各列一遍
function partUsed(segs, detail, main) {
  const tools = new Map();
  const skills = [];
  const files = [];
  const checks = [];
  let logged = 0;
  let bare = 0;
  const addTool = (x) => {
    if (!tools.has(x.tool)) tools.set(x.tool, { tool: x.tool, n: 0, errors: 0 });
    tools.get(x.tool).n += x.n || 0;
    tools.get(x.tool).errors += x.errors || 0;
  };
  for (const p of segs) {
    const d = detail?.[p.key];
    if (!d) continue;
    // 外派才有运行记录（验收、合并这些动作段没有）：老的外派 tools 是 null
    if (p.key === p.jobId) {
      if (d.tools) logged++;
      else bare++;
    }
    for (const x of d.tools || []) addTool(x);
    skills.push(...(d.skills || []));
    for (const f of d.files || []) if (!files.includes(f)) files.push(f);
    if (p.part === 'check') checks.push(...(d.checks || []));
  }
  for (const x of main?.tools || []) addTool(x);
  skills.push(...(main?.skills || []));
  const hasTools = main ? Array.isArray(main.tools) : logged > 0;
  return {
    tools: hasTools ? [...tools.values()].sort((a, b) => b.n - a.n) : null,
    bare,
    recorded: main ? Array.isArray(main.skills) : logged > 0,
    skills: partSkills(skills),
    files,
    checks,
    since: main?.toolsSince ?? null,
  };
}
// 一句话合计：几个人、几项外派、一共做了多久、用量多少。没有的不写，不写 0
function partsTotal(data) {
  const people = data?.people || [];
  const sum = (k) => people.reduce((n, x) => n + (x[k] || 0), 0);
  const [jobs, ms, approx, tokens] = [sum('jobs'), sum('ms'), sum('approxMs'), sum('tokens')];
  return [`${people.length} 人`, jobs ? `${jobs} 项外派` : '', ms ? `共 ${partTook(ms)}` : '', approx ? `约 ${partTook(approx)}` : '', tokens ? `用量 ${tokenText(tokens)}` : ''].filter(Boolean).join(' · ');
}
// 这会儿谁在做什么（面板里这一块收起时的一行摘要）；没有人在做给 ''
function partsNow(parts) {
  return (parts || [])
    .filter(partLive)
    .map((p) => {
      const who = partName(partPerson(p).name, p.coveringName);
      return p.status === 'queued' ? `${who}排队中` : `${who}在${partText(p)}`;
    })
    .join('，');
}

// 默认展开的折叠块（做完的任务的分工）：用户自己合上的记在这里，重画后照样合着；默认收起的照旧记在 foldOpen 里
const foldShut = new Set();
const partsFoldKey = (project, id) => `parts:${project || ''}:${id}`;
// 从任务卡的清单点过来时，要标出哪个人的那一块：{ key, who }
let partsHot = null;
let partsFocus = null;
// 键盘打开时找第一人，点清单或头像时找指定的人。明细可能稍后才到，期间用户移开了焦点就不再抢回来。
function pickPart(project, id, who) {
  const key = partsFoldKey(project, id);
  partsHot = id && who ? { key, who } : null;
  partsFocus = null;
  // 上次没读到、也没有分段可点时，重新打开面板也能重读。仍遵守一分钟间隔。
  const detail = id && partsDetail.get(partsDetailKey(project, id));
  if (detail?.failed) detail.at = 0;
}
function focusPart(box, start = false) {
  if (!box?.isConnected) return;
  const key = box.dataset.foldKey;
  if (!start && partsFocus?.key !== key) return;
  // 等待中卡片也可能重画，普通卡和窄卡上的按钮分别用 data-id、data-keep 认出原来的落点
  const a = document.activeElement;
  const from = a?.dataset?.id || a?.dataset?.keep || a;
  if (start) partsFocus = { key, from };
  const target = box.querySelector(partsHot?.key === key ? '.pp.on' : '.pp');
  const stayed = partsFocus.from === from;
  if (stayed && !target && box.zkPending) return;
  partsFocus = null;
  if (!stayed || !target) return;
  foldOpen.add(key);
  foldShut.delete(key);
  box.open = true;
  target.focus({ preventScroll: true });
}

// 整块收成一行、点标题展开的（任务面板里做完的任务的「进程」「编辑任务」）：原生 details/summary，展开状态记在 foldOpen 里，
// 面板重画后照样；键盘焦点由 keepFold 放回去
function foldBox(key, cls, label, ...kids) {
  const box = h('details', { class: `fold-sect ${cls}`, 'data-fold-key': key }, h('summary', { class: 'fold-h', 'data-fold': key }, h('span', { text: label }), icon('chev', 'i fold-chev')), h('div', { class: 'fs-body' }, ...kids));
  box.open = foldOpen.has(key);
  box.addEventListener?.('toggle', () => {
    if (box.isConnected === false) return;
    if (box.open) foldOpen.add(key);
    else foldOpen.delete(key);
  });
  return box;
}

// 分工块现在在不在看得见的地方：任务图开着的面板，或者时间轴选中的那件任务。哪个视图都不在就不读、不画
const partsActive = (project, id) => !!(views.flow?.active?.(project, id) || views.time?.active?.(project, id));

// 任务面板里的「分工」：一句话合计，下面一人一块。手上有清单就马上画好，明细读回来再补上「用了什么」。
// 做完的任务默认展开，没做完的默认收成一行（写谁在做什么）。这一块自己刷新（syncParts），面板其余的不跟着重画
function partsBox(t, project = T.project) {
  const key = partsFoldKey(project, t.id);
  const box = h('details', { class: 'parts', hidden: true, 'data-parts': t.id, 'data-project': project || '', 'data-fold-key': key });
  box.addEventListener?.('toggle', () => {
    if (box.hidden || box.zkEmpty || box.isConnected === false) return;
    if (box.open) {
      foldOpen.add(key);
      foldShut.delete(key);
    } else {
      foldOpen.delete(key);
      foldShut.add(key);
    }
  });
  syncParts(box);
  return box;
}
// 页面每次刷新时调：root 里的分工块各自看一眼要不要重读、重画
function refreshParts(root, force = false) {
  if (root.hidden || !partsActive(T.project)) return;
  for (const box of root.querySelectorAll('details[data-parts]')) syncParts(box, force);
}
// 数据读回来、清单有变化时只重画这一块：面板别处正在改的字不动，点开的「用了什么」和键盘焦点都留住。没变就不重画
function syncParts(box, force = false) {
  const id = box.dataset.parts;
  const project = box.dataset.project || null;
  if (!partsActive(project, id)) return;
  const key = partsFoldKey(project, id);
  const t = T.tasks.find((x) => x.id === id);
  if (!t) return;
  const done = t.status === 'done';
  const list = loadParts(project);
  const entry = list.tasks[id];
  const ver = `${done}:${list.sigs.get(id) || ''}`;
  // 项目经理的工具、技能和用量独立于动作段，清单里没列出的任务也得看明细
  const live = !done && (t.status === 'doing' || entry?.parts?.some(partLive));
  const d = list.loaded ? loadTaskParts(project, id, { live, ver, force }) : null;
  box.zkPending = !!(list.reading || d?.reading);
  // 正在读的：读回来再看一眼。同一次读只挂一回
  const wait = box.zkWait || (box.zkWait = {});
  for (const [name, c] of [['list', list], ['detail', d]]) {
    const reading = c?.reading;
    if (!reading || wait[name] === reading) continue;
    wait[name] = reading;
    reading.then(() => {
      if (box.isConnected) syncParts(box);
    });
  }
  // 清单比明细新（明细还没跟上）时先照清单画，状态不落后；明细跟上了用明细的
  const known = !!d?.data && d.got === ver;
  let data = known ? d.data : entry;
  const main = d?.data?.main;
  if ((main?.tools?.length || main?.skills?.length || main?.tokens > 0) && !data?.people?.some((p) => p.who === 'main')) {
    data = { ...data, people: [{ who: 'main', tokens: main.tokens }, ...(data?.people || [])] };
  }
  // 合计的用时每分钟才变一个字，按分钟算进来；正在做的那一段自己每秒走字，不用重画
  const sig = JSON.stringify([
    partSig(data), (data?.people || []).map((x) => [Math.floor((x.ms || 0) / 60000), Math.floor((x.approxMs || 0) / 60000)]),
    d?.data ? [d.data.detail, main?.tools, main?.skills, main?.toolsSince] : 0, !!d?.failed, !!d?.reading && !d.data, done, known,
    partsHot?.key === key ? partsHot.who : 0, S.roles.map((r) => [r.id, r.name, r.main, r.faceUrl, r.crop?.face, r.color]),
  ]);
  if (box.zkSig === sig) return;
  box.zkSig = sig;
  keepFold(box, () => paintParts(box, { key, done, known, data, d }));
  focusPart(box);
}
function paintParts(box, { key, done, known, data, d }) {
  const parts = data?.parts || [];
  const people = data?.people || [];
  box.zkEmpty = !people.length;
  if (box.zkEmpty) {
    box.open = false;
    // 做完的任务、后台也读到了，就是没有分工记录：写一句，不空着（点了不展开）。没做完的、还没读到的不占地方
    box.hidden = !(done && known);
    if (box.hidden) return fill(box);
    return fill(box, h('summary', { class: 'fold-h parts-h is-none', 'data-fold': key, tabindex: '-1', onclick: (e) => e.preventDefault() }, h('span', { class: 'parts-lbl', text: '分工' }), h('span', { class: 'parts-sum', text: '没有记录' })));
  }
  const total = partsTotal(data);
  const now = done ? '' : partsNow(parts);
  const started = Math.min(...parts.map((p) => p.started).filter((n) => n != null));
  const ctx = { key, d, box, started };
  const summary = h(
    'summary',
    { class: 'fold-h parts-h', 'data-fold': key },
    h('span', { class: 'parts-lbl', text: '分工' }),
    h('span', { class: 'parts-sum' + (now ? ' is-live' : ''), text: now || total, title: now ? `${now}\n${total}` : total }),
    icon('chev', 'i fold-chev'),
  );
  const body = h(
    'div',
    { class: 'parts-body' },
    now ? h('div', { class: 'parts-total', text: total }) : null,
    people.map((person) => partPersonEl(person, parts.filter((p) => p.who === person.who), ctx)),
  );
  box.hidden = false;
  fill(box, summary, body);
  box.open = foldShut.has(key) ? false : foldOpen.has(key) || done;
}
// 一个人的一块：头像、名字、用的是哪家和哪个模型，右边是他的合计；下面是他的每一段；最下面点开看用了什么
function partPersonEl(person, segs, ctx) {
  const last = segs[segs.length - 1];
  const who = partPerson({ who: person.who, name: person.name, engine: last?.engine ?? person.engine });
  const name = partName(who.name, partCovering(segs));
  const uniq = (list) => [...new Set(list.filter(Boolean))];
  const sub = person.who === 'user' ? '' : [uniq(segs.map((p) => ENGINE_NAME[p.engine] || p.engine)).join('、'), uniq(segs.map((p) => prettyModel(p.model))).join('、')].filter(Boolean).join(' · ');
  const sums = [person.ms ? partTook(person.ms) : '', person.approxMs ? `约 ${partTook(person.approxMs)}` : '', person.tokens > 0 ? `用量 ${tokenText(person.tokens)}` : ''].filter(Boolean).join(' · ');
  const hot = partsHot?.key === ctx.key && partsHot.who === person.who;
  return h(
    'section',
    { class: 'pp' + (hot ? ' on' : ''), 'data-pp': person.who, 'data-fold': `${ctx.key}:person:${person.who}`,
      tabindex: '0', role: 'group', 'aria-label': `${name}的分工` },
    h(
      'div',
      { class: 'pp-h' },
      avatar(who.av),
      h('div', { class: 'pp-id' }, h('b', { text: name, title: name }), sub ? h('small', { text: sub, title: sub }) : null),
      sums ? h('span', { class: 'pp-sum', text: sums, title: person.approxMs ? APPROX_NOTE : null }) : null,
    ),
    segs.length ? h('ul', { class: 'pp-segs' }, segs.map(partSegEl)) : null,
    person.who === 'user' ? null : partUsedFold(person, segs, ctx),
  );
}
// 一段：干了什么、什么时候、多久，下面是结果和用量，再下面是结果的第一句和「看结果」
function partSegEl(p) {
  const cls = partLive(p) ? (p.status === 'queued' ? 'queued' : 'live') : partBad(p) ? 'bad' : p.mustFix || p.unchecked ? 'warn' : 'ok';
  const iso = p.started == null ? null : new Date(p.started).toISOString();
  const when = partWhen(p.started);
  const took = cls === 'live' ? (iso ? h('span', {}, p.approx ? '约 ' : null, h('span', { 'data-clock': iso, text: dur(iso) })) : null) : cls === 'queued' ? '排队中' : partSpan(p) || null;
  const what = partText(p) + (p.part === 'direct' && p.asName && p.asName !== pmName() ? `（以${p.asName}的身份）` : '');
  const res = [
    ...partResult(p),
    p.tokens > 0 ? `用量 ${tokenText(p.tokens)}` : '',
    p.shared?.length ? `和 ${p.shared.join('、')} 一起` : '',
    p.inferred ? '派活时没挂任务号，按账本归到这件任务' : '',
  ].filter(Boolean);
  // 结果只写第一句（改状态那一段的 summary 是状态字样，已经写在「改为…」里了）
  const said = p.part === 'accept' ? '' : firstLine(plainText(p.summary || ''), 120);
  const isJob = !!p.jobId && p.key === p.jobId;
  return h(
    'li',
    { class: `pp-seg is-${cls}`, 'data-part': p.key },
    cls === 'live' ? partSpin() : partMark(cls),
    h(
      'div',
      { class: 'pp-main' },
      h('div', { class: 'pp-l1' }, h('span', { class: 'pp-what', text: what }), h('span', { class: 'pp-when', title: p.approx ? APPROX_NOTE : null }, when, when && took ? ' · ' : null, took)),
      res.length ? h('div', { class: 'pp-res', text: res.join(' · '), title: p.shared?.length ? '用时是整项外派的，用量是分到这件任务的那一份' : null }) : null,
      said ? h('div', { class: 'pp-said', text: said, title: said }) : null,
      isJob
        ? h('button', {
            class: 'link',
            type: 'button',
            'data-fold': `job:${p.jobId}`,
            text: cls === 'live' ? '看实时记录' : cls === 'queued' ? '看详情' : p.changes ? '看改动和结果' : '看结果',
            title: `编号：${p.jobId}`,
            onclick: () => openJob(p.jobId),
          })
        : null,
    ),
  );
}
// 「用了什么」：收着时一行摘要（清单里就有的：工具用了几次、出错几次、几个技能），点开看工具、技能、改的文件、跑的检查
function partUsedFold(person, segs, ctx) {
  const usedKey = `${ctx.key}:used:${person.who}`;
  const full = ctx.d?.data || null;
  const main = person.who === 'main';
  const count = (k) => segs.reduce((n, p) => n + (p[k] || 0), 0);
  const tools = main ? (full?.main?.tools || []).reduce((n, x) => n + (x.n || 0), 0) : count('toolCount');
  const errors = main ? 0 : count('errorCount');
  const skills = partSkills(main ? full?.main?.skills || [] : segs.flatMap((p) => p.skills || [])).length;
  const brief = [tools ? `工具 ${tools} 次` : '', errors ? `${errors} 次出错` : '', skills ? `技能 ${skills} 个` : ''].filter(Boolean).join(' · ');
  const fold = foldRow(usedKey, 'pp-used', [h('span', { text: '用了什么' }), brief ? h('span', { class: 'pp-brief', text: brief }) : null], () => partUsedBody(person, segs, ctx, usedKey));
  // 上次没读到明细：再点开时重读一次
  fold.querySelector?.('.fold-h')?.addEventListener('click', () => {
    const d = ctx.d;
    if (!foldOpen.has(usedKey) || !d?.failed || d.reading) return;
    d.at = 0;
    syncParts(ctx.box);
  });
  return fold;
}
function toolChip(r) {
  const tip = `${r.source ? `${r.source} 的 ` : ''}${r.name}：${r.n} 次${r.errors ? `，其中 ${r.errors} 次出错` : ''}`;
  return h('span', { class: 'tool-chip' + (r.errors ? ' is-bad' : ''), title: tip }, h('span', { text: r.name }), r.source ? h('small', { text: r.source }) : null, h('b', { text: String(r.n) }), r.errors ? h('i', { text: `${r.errors} 次出错` }) : null);
}
function partUsedBody(person, segs, ctx, usedKey) {
  const d = ctx.d;
  const full = d?.data;
  if (!full) return [h('div', { class: 'pu-none', text: d?.failed && !d.reading ? '没读到，1 分钟后再点开试试' : '读取中…' })];
  const main = person.who === 'main' ? full.main || {} : null;
  const u = partUsed(segs, full.detail, main);
  const none = (text = '没有记录') => h('span', { class: 'pu-none', text });
  const row = (label, ...kids) => h('div', { class: 'pu' }, h('span', { class: 'pu-k', text: label }), h('div', { class: 'pu-v' }, ...kids));
  const rows = toolRows(u.tools);
  const plain = rows.filter((r) => !r.items);
  const out = [
    row(
      '工具',
      !u.tools ? none() : !rows.length ? none('没有调用工具') : null,
      plain.length ? h('div', { class: 'tool-chips' }, plain.map(toolChip)) : null,
      rows
        .filter((r) => r.items)
        .map((r) =>
          foldRow(
            `${usedKey}:src:${r.source}`,
            'tool-src',
            [h('span', { class: 'tool-name', text: `${r.source} 的工具`, title: r.items.map((x) => `${x.name} ${x.n} 次`).join('、') }), h('b', { text: `${r.n} 次` }), r.errors ? h('i', { text: `${r.errors} 次出错` }) : null],
            () => [h('div', { class: 'tool-chips' }, r.items.map((x) => toolChip({ ...x, source: '' })))],
          ),
        ),
      !main && u.tools && u.bare ? none(`另有 ${u.bare} 项外派没有运行记录`) : null,
    ),
    row(
      '技能',
      u.skills.length
        ? u.skills.map((s) => {
            const [text, cls] = SKILL_ST[s.status] || ['', 'plain'];
            const from = skillSourceText(s.source);
            return h('div', { class: `pu-skill is-${cls}`, title: s.evidence || null }, h('b', { text: s.name }), h('small', { text: [from, text === from ? '' : text].filter(Boolean).join(' · ') }));
          })
        : none(u.recorded ? '没有用到' : '没有记录'),
    ),
  ];
  if (u.files.length || segs.some((p) => p.mode === 'write')) {
    // 路径长了从目录那一段省略，文件名留着；完整的停上去看
    const file = (f) => {
      const cut = String(f).lastIndexOf('/') + 1;
      return h('div', { class: 'pu-file', title: f }, cut ? h('span', { class: 'pu-dir', text: f.slice(0, cut) }) : null, h('span', { class: 'pu-base', text: f.slice(cut) }));
    };
    out.push(
      row(
        '改的文件',
        u.files.length ? u.files.slice(0, 8).map(file) : none(),
        u.files.length > 8 ? foldRow(`${usedKey}:files`, 'pu-rest', [h('span', { text: `还有 ${u.files.length - 8} 个` })], () => u.files.slice(8).map(file)) : null,
      ),
    );
  }
  if (segs.some((p) => p.part === 'check')) {
    out.push(
      row(
        '跑的检查',
        u.checks.length
          ? u.checks.map((c) => h('div', { class: 'pu-check', title: c.cmd || '' }, partMark(c.ok ? 'ok' : 'bad'), h('span', { class: c.kind === 'seen' ? 'pu-seen' : 'pu-cmd', text: c.cmd || '' }), h('small', { text: c.kind === 'seen' ? '人工看过' : c.ok ? '通过' : '没过' })))
          : none(),
      ),
    );
  }
  // 项目经理的工具和技能是后来才开始记的：这件任务开工比最早的记录还早，就说明更早的没有
  if (main && u.since != null && Number.isFinite(ctx.started) && u.since > ctx.started + 60000) out.push(h('div', { class: 'parts-note', text: '更早的没有记录', title: `工具和技能从 ${partWhen(u.since)} 开始记` }));
  return out;
}

// 交给你的任务：做完了自己标（当前进展的「待你处理」和进程面板里都有）
function userDoneBtn(project, t) {
  const btn = h('button', {
    class: 'btn small',
    type: 'button',
    text: '标为已完成',
    onclick: async (e) => {
      e.stopPropagation();
      btn.disabled = true;
      try {
        await api(`/api/projects/${enc(project)}/tasks/${enc(t.id)}`, { method: 'POST', body: { status: 'done' } });
        toast(`已把 ${t.id} 标为已完成`);
        await refresh();
      } catch (err) {
        toast(err.message, true);
        btn.disabled = false;
      }
    },
  });
  return btn;
}

// ---------- 选中同步 + 进程面板（现在、时间轴用；任务图有自己的面板） ----------
function monSelect(id) {
  MON.sel = id;
  for (const v of Object.values(views)) v.selected?.(id);
}

function openProcess(taskId) {
  if (view === 'flow') return views.flow?.focus?.(taskId);
  const t = T.tasks.find((x) => x.id === taskId);
  if (!t) return;
  monSelect(taskId);
  MON.panel = { kind: 'task', id: taskId };
  renderMonPanel();
}
// 看某个项目的任务：不是当前项目就先切过去，任务图读回来再打开。
// 那个项目不在列表里（归档、删了）或者没读到任务图时不打开，免得落到别的项目里同号的任务上
async function openTaskIn(project, taskId) {
  if (project && project !== current) {
    if (!S.projects.some((p) => p.name === project)) return toast('找不到这个项目了', true);
    await selectProject(project);
    if (T.project !== project) return;
  }
  openProcess(taskId);
}
function openFeedPanel() {
  MON.panel = { kind: 'feed' };
  renderMonPanel();
}
function closeMonPanel() {
  MON.panel = null;
  $('monPanel').hidden = true;
}
// 面板开着时跟着每次刷新整块重画：点开的检查、交接卡和键盘焦点都留住
function renderMonPanel() {
  keepFold($('monPanel'), drawMonPanel);
}
function drawMonPanel() {
  const panel = $('monPanel');
  const m = MON.panel;
  if (!m) return (panel.hidden = true);
  if (m.kind === 'feed') {
    fill(
      panel,
      h('div', { class: 'mp-head' }, h('h3', { text: '全部动态' }), h('button', { class: 'btn small', type: 'button', text: '关闭', onclick: closeMonPanel })),
      feedList(feedItems(MON.events, 200)),
    );
    panel.hidden = false;
    return;
  }
  const t = T.tasks.find((x) => x.id === m.id);
  if (!t) return closeMonPanel();
  fill(
    panel,
    h('div', { class: 'mp-head' }, h('h3', { text: t.title }), h('button', { class: 'btn small', type: 'button', text: '关闭', onclick: closeMonPanel })),
    h('div', { class: 'mp-meta' }, whoAvatar(t.who), h('span', { text: whoLabel(t.who) }), h('span', { class: `st-chip st-${t.status}`, text: TASK_ST[t.status] || t.status }), freezeTag(t), h('code', { text: t.id }), t.after?.length ? h('span', { text: `等待 ${t.after.join('、')}` }) : null),
    t.note ? h('div', { class: 'mp-note', text: t.note }) : null,
    costBox(t),
    h('div', { class: 'block-title', text: '进程' }),
    processView(t),
    h(
      'div',
      { class: 'mp-acts' },
      t.who === 'user' && t.status !== 'done' ? userDoneBtn(T.project, t) : null,
      h('button', { class: 'btn small', type: 'button', text: '在任务图里看', onclick: () => (closeMonPanel(), showView('flow'), views.flow?.focus?.(t.id)) }),
    ),
  );
  panel.hidden = false;
}

// 跑着的计时每秒跳一下
setInterval(() => {
  document.querySelectorAll('[data-since]').forEach((el) => (el.textContent = `已耗时 ${dur(el.dataset.since)}`));
  document.querySelectorAll('[data-clock]').forEach((el) => (el.textContent = dur(el.dataset.clock)));
  // 验收单上的「多久前」：卡片没重画时也跟着走
  document.querySelectorAll('[data-ago]').forEach((el) => {
    const t = el.dataset.ago;
    const text = ago(/^\d+$/.test(t) ? Number(t) : t);
    if (el.textContent !== text) el.textContent = text;
  });
}, 1000);
