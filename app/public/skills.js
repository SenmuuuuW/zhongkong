'use strict';
// 团队页的「技能库」：一眼看清 Claude Code、Codex、DeepSeek、Antigravity 和当前项目各自装了什么技能、路径在哪、有没有重名、
// 某个职位实际能用哪些。数据来自 GET /api/skills/native，只看不改（不在这里安装、删除、移动三家的技能）。
// 原来的「把中控技能库里的技能分给职位」还是 roles.js 画，原样接在「中控分配」这个来源下面。
// 上半是不碰页面的部分（筛选、分组、路径缩短、读数据的节奏），页面和 Node 测试共用（同 quota-age.js）；下半是页面。
(function (global) {
  // ---------- 不碰页面的部分 ----------
  const ENGINES = ['claude', 'codex', 'deepseek', 'gemini'];
  const ENGINE_LABEL = { claude: 'Claude Code', codex: 'Codex', deepseek: 'DeepSeek', gemini: 'Antigravity' };
  // 「按来源看」那一排
  const SOURCES = ['all', 'claude', 'codex', 'deepseek', 'gemini', 'project', 'zk'];
  const SOURCE_LABEL = { all: '全部', claude: 'Claude Code', codex: 'Codex', deepseek: 'DeepSeek', gemini: 'Antigravity', project: '当前项目', zk: 'Yggdrasil 分配' };
  // 技能是从哪来的（后台的 scope）；列表按这个顺序分组，只有名字的自带技能排在「自带」后面
  const SCOPE_LABEL = { user: '个人', project: '项目', shared: '共用', synced: '账号同步', plugin: '插件', admin: '管理员', system: '自带', zk: 'Yggdrasil' };
  const SCOPE_ORDER = ['user', 'project', 'shared', 'synced', 'plugin', 'admin', 'system', 'zk'];
  // 摘要那一行的四类
  const KINDS = ['everywhere', 'conflict', 'sameName', 'problem'];
  const KIND_LABEL = { everywhere: '三家都能用', conflict: '重名', sameName: '同名不同内容', problem: '有问题' };
  const PROBLEM_LABEL = { 'no-frontmatter': '没有开头说明', 'no-description': '没写简介', unreadable: '读不了', 'too-large': '文件太大' };
  const POLL_MS = 2000; // 后台还在问 Codex 时，隔多久再要一次

  const list = (v) => (Array.isArray(v) ? v : []);
  const statusOf = (s, engine) => (s && s.engines && s.engines[engine]) || null;
  const scopesOf = (s) => (list(s.scopes).length ? s.scopes : [s.scope || 'user']);
  const words = (q) => String(q || '').toLowerCase().split(/\s+/).filter(Boolean);
  const everywhere = (s) => ENGINES.every((e) => statusOf(s, e) === 'active');
  const troubled = (s) => list(s.problems).length > 0;

  // 来源这一关。选某一家：这一家看得到的都算（能用的、被同名盖住的、关掉的）
  function inSource(s, source) {
    if (!source || source === 'all') return true;
    if (source === 'project') return scopesOf(s).includes('project');
    if (source === 'zk') return !!s.zkId || s.scope === 'zk';
    return statusOf(s, source) != null;
  }

  // 搜索：按名字（显示名、在 Claude Code 里的叫法、文件夹名都算）和简介，空格隔开的几个词都要对得上
  function matchQuery(s, q) {
    const ws = words(q);
    if (!ws.length) return true;
    const hay = [s.name, s.displayName, s.loadedAs, s.folder, s.description].filter(Boolean).join('\n').toLowerCase();
    return ws.every((w) => hay.includes(w));
  }

  // 某个职位实际能用的全部（它坐的那一家里能用的 + 中控分配给它的），后台算好了；没选职位是 null
  function roleKeys(data, role) {
    if (!role) return null;
    return new Set(list(data && data.roles && data.roles[role] && data.roles[role].skills));
  }
  const roleEngine = (data, role) => (role && data && data.roles && data.roles[role] && data.roles[role].engine) || null;

  // 重名的组、同名不同内容的组过不过当前的筛选：选了哪一家就只看牵涉到这一家的；
  // 选了职位时也只看牵涉到这个职位坐的那一家的（重名只算这一家，同名不同内容只留和这一家有关的），且组里有一份在这个职位能用的清单里
  function pickGroups(groups, enginesOf, data, f) {
    const byKey = new Map(list(data && data.skills).map((s) => [s.key, s]));
    const mine = roleKeys(data, f.role);
    const eng = roleEngine(data, f.role);
    const ws = words(f.q);
    return list(groups).filter((g) => {
      const members = list(g.items).map((it) => byKey.get(it.key)).filter(Boolean);
      const engs = enginesOf(g);
      if (ENGINES.includes(f.source)) {
        if (!engs.includes(f.source)) return false;
      } else if (f.source && f.source !== 'all' && !members.some((s) => inSource(s, f.source))) return false;
      if (f.role && (!eng || !engs.includes(eng))) return false;
      if (mine && !list(g.items).some((it) => mine.has(it.key))) return false;
      if (!ws.length) return true;
      const name = String(g.name || '').toLowerCase();
      return ws.every((w) => name.includes(w)) || members.some((s) => matchQuery(s, f.q));
    });
  }
  const conflictGroups = (data, f = {}) => pickGroups(data && data.conflicts, (c) => [c.engine], data, f);
  const sameNameGroups = (data, f = {}) => pickGroups(data && data.sameName, (g) => list(g.engines), data, f);

  // 四种筛选叠在一起：来源、职位、搜索、摘要里点的那一类
  function filterSkills(data, f = {}) {
    const mine = roleKeys(data, f.role);
    const groups = f.kind === 'conflict' ? conflictGroups(data, f) : f.kind === 'sameName' ? sameNameGroups(data, f) : null;
    const keys = groups ? new Set(groups.flatMap((g) => list(g.items).map((it) => it.key))) : null;
    return list(data && data.skills).filter((s) => {
      if (!inSource(s, f.source)) return false;
      if (mine && !mine.has(s.key)) return false;
      if (!matchQuery(s, f.q)) return false;
      if (f.kind === 'everywhere') return everywhere(s);
      if (f.kind === 'problem') return troubled(s);
      return !keys || keys.has(s.key);
    });
  }

  // 摘要那一行的四个数：在来源、职位、搜索筛过以后算（点哪一类不影响别的数）。重名、同名不同内容数的是组
  function summarize(data, f = {}) {
    const base = filterSkills(data, { ...f, kind: null });
    return {
      everywhere: base.filter(everywhere).length,
      conflict: conflictGroups(data, f).length,
      sameName: sameNameGroups(data, f).length,
      problem: base.filter(troubled).length,
    };
  }

  // 「按来源看」每一项的数量。中控分配数的是中控技能库里有几个（页面上那一块画的就是它）
  function sourceCounts(data, zkCount) {
    const all = list(data && data.skills);
    const out = { all: all.length };
    for (const src of ['claude', 'codex', 'deepseek', 'gemini', 'project']) out[src] = all.filter((s) => inSource(s, src)).length;
    out.zk = zkCount == null ? all.filter((s) => inSource(s, 'zk')).length : zkCount;
    return out;
  }

  // 按来源分组：个人、项目、共用……每组带数量。只有名字、没有本地文件的自带技能单独收成一组（bare），不占大行
  function groupSkills(skills) {
    const by = new Map();
    const push = (id, s) => {
      if (!by.has(id)) by.set(id, []);
      by.get(id).push(s);
    };
    for (const s of list(skills)) {
      if (s.nameOnly) push(`bare-${ENGINES.find((e) => statusOf(s, e)) || 'claude'}`, s);
      else push(s.scope || 'user', s);
    }
    const order = [...SCOPE_ORDER.filter((id) => id !== 'zk'), ...ENGINES.map((e) => `bare-${e}`), 'zk'];
    const ids = [...order.filter((id) => by.has(id)), ...[...by.keys()].filter((id) => !order.includes(id))];
    return ids.map((id) => {
      const bare = id.startsWith('bare-');
      return { id, label: bare ? `${ENGINE_LABEL[id.slice(5)]} 自带` : SCOPE_LABEL[id] || id, count: by.get(id).length, items: by.get(id), bare };
    });
  }

  const isWinPath = (p) => /^[A-Za-z]:[\\/]/.test(p) || p.startsWith('\\\\');
  const dirOf = (p) => String(p || '').replace(/[\\/]+[^\\/]*$/, '');

  // 路径开头的用户目录换成 ~（Windows 上也换：不分大小写、正反斜杠都认，后面的分隔符保持原样）
  function shortPath(p, home) {
    const full = String(p || '');
    const base = String(home || '').replace(/[\\/]+$/, '');
    if (!full || !base) return full;
    const norm = isWinPath(base) ? (x) => x.replace(/\//g, '\\').toLowerCase() : (x) => x;
    if (norm(full.slice(0, base.length)) !== norm(base)) return full;
    const rest = full.slice(base.length);
    return rest && !/^[\\/]/.test(rest) ? full : '~' + rest;
  }

  // 一句话里出现的用户目录也换成 ~（后台给的「谁生效」那句带着完整路径）
  function tildeText(text, home) {
    const t = String(text || '');
    const base = String(home || '').replace(/[\\/]+$/, '');
    if (!base) return t;
    const re = new RegExp(base.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '(?![\\w.-])', isWinPath(base) ? 'gi' : 'g');
    return t.replace(re, '~');
  }

  // 太长就中间省略：开头留少一点，结尾（技能自己的文件夹）留多一点
  function midTrim(text, max = 48) {
    const chars = Array.from(String(text || ''));
    if (chars.length <= max || max < 5) return chars.join('');
    const tail = Math.ceil((max - 1) * 0.6);
    return chars.slice(0, max - 1 - tail).join('') + '…' + chars.slice(chars.length - tail).join('');
  }

  // 列表里名字相同的几行，各给一个分得开的说法：文件夹名各不相同就写文件夹名，不然写来源，再不然写所在的目录
  function dupLabels(skills, home) {
    const by = new Map();
    for (const s of list(skills)) {
      if (s.nameOnly) continue;
      const k = String(s.name || '');
      if (!by.has(k)) by.set(k, []);
      by.get(k).push(s);
    }
    const folder = (s) => (s.folder ? `文件夹 ${s.folder}` : '');
    const scope = (s) => SCOPE_LABEL[s.scope] || s.scope || '';
    const where = (s) => midTrim(shortPath(s.dir || dirOf(s.file), home), 36);
    const out = new Map();
    for (const group of by.values()) {
      if (group.length < 2) continue;
      const apart = (fn) => group.every((s) => fn(s)) && new Set(group.map(fn)).size === group.length;
      const pick = apart(folder) ? folder : apart(scope) ? scope : where;
      for (const s of group) out.set(s.key, pick(s));
    }
    return out;
  }

  // 这份技能还从哪几家的目录链接过来：拿链接的路径对着各家扫的目录认；认不出是哪家的只说有几处
  function linkNote(skill, data) {
    const links = list(skill && skill.links);
    if (!links.length) return '';
    const win = links.some((p) => isWinPath(String(p)));
    const norm = (x) => {
      const y = String(x || '').replace(/[\\/]+$/, '');
      return win ? y.replace(/\//g, '\\').toLowerCase() : y;
    };
    const dirsOf = (e) => list((list(data && data.sources).find((x) => x.id === e) || {}).dirs).map((d) => norm(d.path)).filter(Boolean);
    const under = (link, base) => link.startsWith(base) && /^[\\/]/.test(link.slice(base.length));
    const owners = new Set();
    for (const link of links.map(norm)) for (const e of ENGINES) if (dirsOf(e).some((base) => under(link, base))) owners.add(e);
    if (owners.size) return `${ENGINES.filter((e) => owners.has(e)).map((e) => ENGINE_LABEL[e]).join('、')} 这边是链接`;
    return `另有 ${links.length} 处链接到这里`;
  }

  // 一个职位：坐在哪一家、一共能用几个、其中中控分配几个、有没有人在顶班。后台没算到这个职位是 null
  function roleSummary(data, roleId) {
    const r = data && data.roles && data.roles[roleId];
    if (!r) return null;
    return { engine: r.engine, total: list(r.skills).length, assigned: list(r.assigned).length, covering: r.covering || null };
  }

  // 读数据的节奏。load({ project, refresh }) 去后台要一次；后台还在问 Codex（refreshing）就隔 2 秒再要，直到问完。
  // 每次有变化叫 onChange({ list })：list 是 true 才要重画列表（换了项目，或者数据的 updated 变了），别的只是状态变了。
  // 同时要了几次只认最后一次的结果
  function createStore({ load, later = (fn, ms) => setTimeout(fn, ms), cancel = (t) => clearTimeout(t), now = () => Date.now(), explain = (e) => String((e && e.message) || e || ''), onChange = () => {} } = {}) {
    // scanning：用户点了「重新扫描」、还没问完；at：上一次读回来（或没读到）的时间
    const st = { data: null, project: undefined, error: '', loading: false, scanning: false, at: 0 };
    let seq = 0;
    let timer = null;
    let last = Promise.resolve();
    const stop = () => {
      if (timer == null) return;
      cancel(timer);
      timer = null;
    };
    function ask({ project = null, refresh = false } = {}) {
      const mine = ++seq;
      stop();
      st.loading = true;
      if (refresh) st.scanning = true;
      onChange({ list: false });
      last = Promise.resolve()
        .then(() => load({ project, refresh }))
        .then(
          (data) => {
            if (mine !== seq) return;
            const changed = !st.data || st.project !== project || st.data.updated !== data.updated;
            Object.assign(st, { data, project, error: '', loading: false, at: now() });
            if (data.refreshing) {
              timer = later(() => {
                timer = null;
                ask({ project });
              }, POLL_MS);
            } else st.scanning = false;
            onChange({ list: changed });
          },
          (err) => {
            if (mine !== seq) return;
            // 换了项目却没读到：上一个项目的清单不能顶着新项目的名字留着
            const lost = st.project !== project;
            if (lost) st.data = null;
            Object.assign(st, { project, error: explain(err), loading: false, scanning: false, at: now() });
            onChange({ list: lost || !st.data });
          },
        );
      return last;
    }
    return { state: st, ask, stop, wait: () => last, polling: () => timer != null };
  }

  const pure = {
    ENGINES, ENGINE_LABEL, SOURCES, SOURCE_LABEL, SCOPE_LABEL, KINDS, KIND_LABEL, PROBLEM_LABEL, POLL_MS,
    inSource, matchQuery, filterSkills, conflictGroups, sameNameGroups, summarize, sourceCounts, groupSkills,
    dupLabels, shortPath, tildeText, midTrim, dirOf, linkNote, roleSummary, createStore,
  };
  if (typeof module === 'object' && module && module.exports) module.exports = pure;
  global.zkSkills = pure;
  if (typeof document === 'undefined') return;

  // ---------- 页面 ----------
  // 技能库开着时，隔这么久再读一次清单（后台按目录的修改时间缓存，没变就原样返回，列表不重画）
  const STALE_MS = 15000;
  const ZK_HINT = '分配给职位的技能，在合适场景下会自动使用；未分配的技能，仅在你明确指定时才会使用。';
  const KIND_TIP = {
    everywhere: '只看 Claude Code、Codex、DeepSeek、Antigravity 都能用的',
    conflict: '同一家里名字相同的几份：看各是哪几份、谁生效',
    sameName: '不同家之间名字相同、内容不同的，只是提醒',
    problem: '没有开头说明、没写简介或读不了的',
  };
  const PROBLEM_TIP = {
    'no-frontmatter': 'SKILL.md 开头没有写名字和简介的那一段',
    'no-description': 'SKILL.md 里没写简介',
    unreadable: 'SKILL.md 读不了',
    'too-large': 'SKILL.md 超过 1MB，没读全文',
  };
  // 筛选状态只记在页面里：切到别的标签、别的页再回来还在，重新载入页面就回到默认
  const V = { source: 'all', role: null, q: '', kind: null, shut: new Set(), dirs: false };
  // roles.js 给的：zkNodes 画「中控分配」那一块，busy 是分配开关还在保存
  let deps = { zkNodes: () => [], friendlyErr: (e) => String((e && e.message) || e || ''), busy: () => false };
  let active = false; // 现在是不是开着「技能库」这个标签
  let asked; // 上一次是替哪个项目读的（null 是没选项目，undefined 是还没读过）
  let zkVer = 0; // 职位、中控技能库每变一次加一，「中控分配」那一块跟着重画
  let ui = null; // 骨架只建一次，之后只换各块里面的东西：搜索框、滚动位置、键盘焦点都不会被自动刷新冲掉
  const sigs = {}; // 各块上次画的时候用的数据，没变就不动

  const store = createStore({
    load: ({ project, refresh }) => {
      const q = [project ? `project=${enc(project)}` : '', refresh ? 'refresh=1' : ''].filter(Boolean).join('&');
      return api('/api/skills/native' + (q ? `?${q}` : ''));
    },
    explain: (e) => deps.friendlyErr(e),
    onChange: () => {
      // 切走标签或在职位弹窗里读到 refreshing: true 时，不在后台偷偷隔 2 秒问；切回技能库再续上
      if (!active) store.stop();
      else paint();
    },
  });

  const wanted = () => (currentProject() || {}).name || null;
  // 手上的清单是不是给现在这个项目读的：换了项目、新的还没读回来时先当没有
  const shown = () => (store.state.data && store.state.project === (asked === undefined ? null : asked) ? store.state.data : null);
  const filters = () => ({ source: V.source, role: V.role, q: V.q, kind: V.kind });
  const stamp = (t) => {
    const d = new Date(t);
    return Number.isNaN(d.getTime()) ? '' : d.toLocaleString('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false });
  };
  const hm = (t) => new Date(t).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false });

  // 重画一块的时候，键盘焦点原来在这一块里的哪个按钮上，画完放回去（不触发滚动跳动）
  function keepFocus(root, draw) {
    const at = document.activeElement;
    const key = at && root.contains(at) ? at.closest?.('[data-key]')?.dataset?.key : null;
    draw();
    if (key) root.querySelector(`[data-key="${CSS.escape(key)}"]`)?.focus({ preventScroll: true });
  }

  function build() {
    const box = $('skillLib');
    const search = h('input', { type: 'search', placeholder: '按名字或简介搜索', autocomplete: 'off', spellcheck: 'false', 'aria-label': '搜索技能' });
    search.value = V.q;
    const typed = () => {
      V.q = search.value;
      paint();
    };
    // 输入就过滤；用输入法拼到一半的字先不算，选定了再过滤
    search.addEventListener('input', (e) => {
      if (!(e && e.isComposing)) typed();
    });
    search.addEventListener('compositionend', typed);
    const srcBtns = new Map();
    const sources = h(
      'div',
      { class: 'seg skl-src', role: 'tablist', 'aria-label': '按来源看' },
      SOURCES.map((id) => {
        const n = h('span', { class: 'n' });
        const b = h(
          'button',
          {
            type: 'button',
            role: 'tab',
            'data-key': `src::${id}`,
            onclick: () => {
              if (V.source === id) return;
              V.source = id;
              paint();
            },
          },
          SOURCE_LABEL[id],
          n,
        );
        srcBtns.set(id, { b, n });
        return b;
      }),
    );
    const roles = h('div', { class: 'sk-chips skl-roles' });
    const rolePick = h('div', { class: 'skl-rolepick', role: 'group', 'aria-label': '按职位看' }, h('span', { class: 'skl-lbl', text: '按职位看' }), roles);
    const note = h('div', { class: 'skl-note' });
    const sum = h('div', { class: 'skl-sum', role: 'group', 'aria-label': '只看其中一类' });
    const body = h('div', { class: 'skl-body' });
    body.addEventListener('click', onBodyClick);
    ui = { box, search, srcBtns, roles, roleBtns: new Map(), rolePick, note, sum, body };
    for (const k of Object.keys(sigs)) delete sigs[k];
    fill(
      box,
      h('div', { class: 'skl-bar' }, h('span', { class: 'skl-lbl', text: '按来源看' }), sources),
      h('div', { class: 'skl-bar skl-tools' }, h('label', { class: 'hs-search skl-search' }, icon('search'), search), rolePick),
      note,
      sum,
      body,
    );
  }

  function paint() {
    if (!active) return;
    if (!ui || !ui.box.contains(ui.body)) build();
    if (V.role && !(S.roles || []).some((r) => r.id === V.role)) V.role = null;
    if (ui.search.value !== V.q && document.activeElement !== ui.search) ui.search.value = V.q;
    // 在任何会改高度的重画之前先记下滚动位置，全部画完再放回，免得上方提示或列表重画把视野带跑
    const scroller = ui.box.closest?.('.roles-scroll') || null;
    const top = scroller ? scroller.scrollTop : 0;
    paintHead();
    paintSources();
    paintRoles();
    paintNote();
    paintSum();
    paintBody();
    if (scroller && scroller.scrollTop !== top) scroller.scrollTop = top;
  }

  // 页头右上角：上次扫描的时间、「重新扫描」；「打开技能目录」开的是中控的技能目录，只在「中控分配」里出现
  function paintHead() {
    const info = $('skillScanInfo');
    const btn = $('skillRescanBtn');
    const open = $('openSkillsBtn');
    if (open) open.hidden = !(active && V.source === 'zk');
    if (!info || !btn) return;
    info.hidden = btn.hidden = !active;
    if (!active) return;
    const st = store.state;
    const data = shown();
    const asking = !!(data && data.refreshing);
    const busy = asking || st.scanning || (st.loading && !data);
    const text = asking ? '正在向 Codex 核对…' : busy ? '正在扫描…' : data ? `上次扫描：${ago(data.updated)}` : '';
    if (info.textContent !== text) info.textContent = text;
    info.title = data ? `上次扫描：${new Date(data.updated).toLocaleString('zh-CN')}` : '';
    if (sigs.busy === busy) return;
    sigs.busy = busy;
    btn.disabled = busy;
    fill(btn, busy ? h('span', { class: 'spin light', 'aria-hidden': 'true' }) : null, '重新扫描');
  }

  function paintSources() {
    const data = shown();
    const zkCount = (S.skills || []).length;
    const counts = data ? sourceCounts(data, zkCount) : { zk: zkCount };
    for (const [id, { b, n }] of ui.srcBtns) {
      const on = id === V.source;
      b.classList.toggle('on', on);
      b.setAttribute('aria-selected', String(on));
      const text = counts[id] == null ? '' : String(counts[id]);
      if (n.textContent !== text) n.textContent = text;
      if (id === 'project') b.title = asked ? `当前项目：${asked}` : '还没有选中的项目';
    }
  }

  // 「按职位看」：一排职位头像，点一个只看它实际能用的，再点一次取消
  function paintRoles() {
    const hide = V.source === 'zk';
    ui.rolePick.hidden = hide;
    if (hide) return;
    const roles = S.roles || [];
    const sig = JSON.stringify(roles.map((r) => [r.id, r.name, r.color, r.faceUrl, r.crop && r.crop.face]));
    if (sig !== sigs.roles) {
      sigs.roles = sig;
      ui.roleBtns = new Map();
      keepFocus(ui.roles, () =>
        fill(
          ui.roles,
          roles.map((r) => {
            const b = h(
              'button',
              {
                type: 'button',
                class: 'sk-who',
                'data-key': `role::${r.id}`,
                onclick: () => {
                  V.role = V.role === r.id ? null : r.id;
                  paint();
                },
              },
              avatar(r, '', ''),
              h('span', { text: r.name }),
            );
            ui.roleBtns.set(r.id, { b, name: r.name });
            return b;
          }),
        ),
      );
    }
    for (const [id, { b, name }] of ui.roleBtns) {
      const on = id === V.role;
      b.classList.toggle('on', on);
      b.setAttribute('aria-pressed', String(on));
      b.title = on ? `再点一次，不再只看「${name}」的` : `只看「${name}」实际能用的技能`;
    }
  }

  // 列表上面的几句：没读到最新的、这个职位能用多少、这一家的清单是怎么得来的
  function paintNote() {
    const st = store.state;
    const data = shown();
    const role = V.role && V.source !== 'zk' ? (S.roles || []).find((r) => r.id === V.role) : null;
    const sum = role && data ? roleSummary(data, role.id) : null;
    const sig = JSON.stringify([V.source, V.dirs, st.error, data ? [st.project, data.updated] : null, role ? [role.id, role.name, sum] : null]);
    if (sig === sigs.note) return;
    sigs.note = sig;
    const out = [];
    if (st.error && data) {
      out.push(h('p', { class: 'warn' }, `没读到最新的技能清单：${st.error}`, ' ', h('button', { class: 'link', type: 'button', text: '重试', 'data-key': 'note::retry', onclick: reload })));
    }
    if (V.source === 'zk') out.push(h('p', { class: 'skl-how', text: ZK_HINT }));
    if (role) out.push(roleLine(role, sum, data));
    if (data && V.source !== 'zk') out.push(...howNodes(data));
    keepFocus(ui.note, () => fill(ui.note, out));
  }

  function roleLine(role, sum, data) {
    if (!sum) return h('p', { class: 'skl-who-line', text: data ? `还没算出「${role.name}」能用哪些技能，重新扫描后再看` : `正在看「${role.name}」能用哪些技能…` });
    const cov = sum.covering;
    const temp = cov ? (typeof standIn === 'function' ? standIn(cov.engine) : '小时工') : '';
    const tail = cov ? `。现在由${temp}顶班${cov.until ? `，约 ${hm(cov.until)} 换回来` : ''}` : '';
    return h(
      'p',
      { class: 'skl-who-line' },
      h('b', { text: role.name }),
      `坐在 ${ENGINE_LABEL[sum.engine] || sum.engine} 上，能用 `,
      h('b', { text: String(sum.total) }),
      ` 个技能，其中 Yggdrasil 分配 ${sum.assigned} 个${tail}`,
    );
  }

  // 「怎么得来的」：问来的还是按目录扫的，后台有话（note、error）就写上；可以展开看扫了哪些目录、各有几个
  function howNodes(data) {
    const srcs = list(data.sources);
    if (V.source === 'all') {
      // 全部：哪一家有要说的（没问到、没核对、出错）才写一句
      return ENGINES.map((e) => srcs.find((x) => x.id === e))
        .filter((x) => x && (x.note || x.error))
        .map((x) => h('p', { class: 'skl-how' }, h('span', { class: x.error ? 'bad' : null, text: `${ENGINE_LABEL[x.id]}：${[x.note, x.error ? `出错：${x.error}` : ''].filter(Boolean).join('；')}` })));
    }
    const src = srcs.find((x) => x.id === V.source);
    if (!src) return [];
    const parts = [];
    let empty = false;
    if (V.source === 'project') {
      empty = !!data.project && !list(data.skills).some((s) => inSource(s, 'project'));
      parts.push(data.project ? `当前项目是「${data.project}」` : '还没有选中的项目：先在左边点一个项目，再回来看它自带的技能');
      if (empty) parts.push('这个项目自己没带技能');
    } else {
      parts.push(src.how === 'asked' ? `问 ${ENGINE_LABEL[src.id]} 得到的` : '按目录扫的');
      if (src.lastRun) parts.push(`${src.lastRun.at ? `用 ${stamp(src.lastRun.at)} 那次` : '用最近一次'}干活记录核对过，那次加载了 ${src.lastRun.loadedCount} 个`);
      if (src.note) parts.push(src.note);
    }
    const dirs = list(src.dirs);
    // 项目自己没带技能时，扫过哪些目录直接列出来
    const open = dirs.length > 0 && (V.dirs || empty);
    const line = h(
      'p',
      { class: 'skl-how' },
      h('span', { text: parts.join('；') }),
      src.error ? h('span', { class: 'bad', text: `出错：${src.error}` }) : null,
      dirs.length && !empty
        ? h('button', {
            class: 'link',
            type: 'button',
            'data-key': 'note::dirs',
            'aria-expanded': String(open),
            text: open ? '收起目录' : `看扫了哪些目录（${dirs.length} 个）`,
            onclick: () => {
              V.dirs = !V.dirs;
              paint();
            },
          })
        : null,
    );
    return open ? [line, h('ul', { class: 'skl-dirs' }, dirs.map((d) => dirRow(d, data)))] : [line];
  }

  function dirRow(d, data) {
    const who = list(d.engines).map((e) => ENGINE_LABEL[e]).filter(Boolean);
    return h(
      'li',
      { class: d.exists ? null : 'gone' },
      h('code', { text: shortPath(d.path, data.home), title: d.path }),
      h('span', { text: SCOPE_LABEL[d.kind] || d.kind || '' }),
      h('span', { text: d.exists ? `${d.count || 0} 个` : '没有这个目录' }),
      V.source === 'project' && who.length ? h('span', { text: `${who.join('、')} 会读` }) : null,
    );
  }

  // 摘要一行：三家都能用、重名、同名不同内容、有问题，点了只看那一类，再点一次取消；是 0 的不显示
  function paintSum() {
    const data = shown();
    const hide = V.source === 'zk' || !data;
    const counts = hide ? null : summarize(data, filters());
    const sig = JSON.stringify([hide, counts, V.kind]);
    if (sig === sigs.sum) return;
    sigs.sum = sig;
    const chips = hide
      ? []
      : KINDS.filter((k) => counts[k] > 0 || V.kind === k).map((k) =>
          h(
            'button',
            {
              type: 'button',
              class: 'skl-kind' + (V.kind === k ? ' on' : ''),
              'aria-pressed': String(V.kind === k),
              'data-key': `kind::${k}`,
              title: KIND_TIP[k],
              onclick: () => {
                V.kind = V.kind === k ? null : k;
                paint();
              },
            },
            h('span', { text: KIND_LABEL[k] }),
            h('b', { text: String(counts[k]) }),
          ),
        );
    keepFocus(ui.sum, () => fill(ui.sum, chips));
  }

  // 列表：只有换了项目、数据的 updated 变了或者筛选变了才重画；重画前后滚动位置和键盘焦点不变
  function paintBody() {
    const st = store.state;
    const data = shown();
    let sig;
    let nodes;
    if (V.source === 'zk') {
      // 分配开关还在保存时先不重画，免得刚点的开关闪回去；存完 roles.js 会再叫一次
      if (deps.busy()) return;
      sig = JSON.stringify(['zk', zkVer, V.q]);
      nodes = () => deps.zkNodes(V.q ? (s) => matchQuery({ name: s.name, folder: s.id, description: s.description }, V.q) : null);
    } else {
      sig = JSON.stringify(['native', data ? [st.project, data.updated] : [st.loading, st.error], V.source, V.role, V.q, V.kind]);
      nodes = () => bodyNodes(data);
    }
    if (sig === sigs.body) return;
    sigs.body = sig;
    keepFocus(ui.body, () => fill(ui.body, nodes()));
  }

  const none = (text = '没有对得上的技能') => h('p', { class: 'skl-none', text });

  function bodyNodes(data) {
    const st = store.state;
    if (!data) {
      // 还没读到：占位，不留空白；没读到就写清楚，给重试
      if (st.error && !st.loading) {
        return h('div', { class: 'skl-wait' }, h('p', { class: 'warn', text: `没读到技能清单：${st.error}` }), h('button', { class: 'btn small', type: 'button', text: '重试', 'data-key': 'body::retry', onclick: reload }));
      }
      return h('div', { class: 'skl-wait' }, h('span', { class: 'skl-wait-row' }, h('span', { class: 'spin', 'aria-hidden': 'true' }), '正在看每家装了什么技能…'));
    }
    const f = filters();
    if (V.kind === 'conflict') {
      const groups = conflictGroups(data, f);
      return groups.length ? groups.map((c) => conflictCard(c, data)) : none('没有对得上的重名');
    }
    if (V.kind === 'sameName') {
      const groups = sameNameGroups(data, f);
      return groups.length ? groups.map((g) => sameNameCard(g, data)) : none('没有对得上的同名技能');
    }
    const items = filterSkills(data, f);
    if (!items.length) {
      if (!list(data.skills).length) return none('一个技能也没找到');
      // 项目自己没带技能：上面那几句已经写了，并列出了扫过的目录
      return V.source === 'project' && !V.role && !V.q && !V.kind ? [] : none();
    }
    const dup = dupLabels(items, data.home);
    return groupSkills(items).map((g) => groupBox(g, dup, data));
  }

  // 一组：小标题带数量，点一下收起或展开（收没收起记在页面里）
  function groupBox(g, dup, data) {
    const open = !V.shut.has(g.id);
    const rows = g.bare
      ? h('div', { class: 'skl-names', hidden: !open }, g.items.map((s) => h('span', { class: 'skl-nm', text: s.name })))
      : h('div', { class: 'skl-rows', hidden: !open }, g.items.map((s) => row(s, dup, data)));
    const box = h('section', { class: 'fold skl-group' + (open ? ' open' : '') });
    const head = h(
      'button',
      {
        class: 'fold-h skl-gh',
        type: 'button',
        'aria-expanded': String(open),
        'data-key': `group::${g.id}`,
        onclick: () => {
          const show = V.shut.has(g.id);
          if (show) V.shut.delete(g.id);
          else V.shut.add(g.id);
          box.classList.toggle('open', show);
          head.setAttribute('aria-expanded', String(show));
          rows.hidden = !show;
        },
      },
      icon('chev', 'i fold-chev'),
      h('b', { text: g.label }),
      h('span', { class: 'skl-n', text: `${g.count} 个` }),
      g.bare ? h('span', { class: 'skl-hint', text: '只有名字，没有本地文件' }) : null,
    );
    box.append(head, rows);
    return box;
  }

  // 三家的小标记：能用的亮着；被同名盖住的、关掉的划掉，旁边另有一句话写明；这家读不到的很淡。提示里都写了，不只靠颜色
  function engMark(s, e) {
    const st = statusOf(s, e);
    const name = ENGINE_LABEL[e];
    const tip = st === 'active' ? `${name} 能用` : st === 'shadowed' ? `在 ${name} 里被同名的盖住` : st === 'disabled' ? `在 ${name} 里关着` : `${name} 读不到这一份`;
    return h('span', { class: `skl-eng ${st || 'none'}`, style: { '--eng': ENGINE_COLOR[e] }, title: tip, 'aria-label': st ? tip : null, 'aria-hidden': st ? null : 'true', text: name });
  }

  function rowNotes(s, data) {
    const out = [];
    const add = (text, cls, tip) => out.push(h('span', { class: cls || null, text, title: tip || null }));
    if (V.source === 'project') {
      const readers = ENGINES.filter((e) => statusOf(s, e)).map((e) => ENGINE_LABEL[e]);
      if (readers.length) add(`${readers.join('、')} 会读`);
    }
    for (const e of ENGINES) {
      if (statusOf(s, e) === 'shadowed') add(`在 ${ENGINE_LABEL[e]} 里被同名的盖住`, 'warnish');
      if (statusOf(s, e) === 'disabled') add(`在 ${ENGINE_LABEL[e]} 里关着`, 'warnish');
    }
    const link = linkNote(s, data);
    if (link) add(link, null, list(s.links).map((p) => shortPath(p, data.home)).join('\n'));
    for (const p of list(s.problems)) {
      if (p === 'no-description' && !s.description) continue; // 简介那一行已经写了「没写简介」
      add(PROBLEM_LABEL[p] || p, 'bad', PROBLEM_TIP[p]);
    }
    if (s.loadedLastRun === false) add('上次干活时没加载', 'warnish', 'Claude Code 最近一次干活时没有加载这一份');
    return out;
  }

  const openBtn = (key) => h('button', { class: 'link skl-act', type: 'button', text: '打开文件夹', 'data-act': 'open', 'data-skill': key, 'data-key': `${key}::open`, title: `在${FILE_MANAGER}里打开这个技能的文件夹` });
  const copyBtn = (key, dir) => h('button', { class: 'link skl-act', type: 'button', text: '复制路径', 'data-act': 'copy', 'data-path': dir, 'data-key': `${key}::copy`, title: dir });
  // 路径：~ 开头、等宽字、太长中间省略；完整的放在提示里
  const pathCode = (dir, data, tip) => h('code', { class: 'skl-p', text: midTrim(shortPath(dir, data.home), 46), title: tip || dir });

  // 一项一行：名字、一句话简介、来源和路径、三家的小标记、两个小按钮
  function row(s, dup, data) {
    const dir = s.dir || dirOf(s.file);
    const real = dirOf(s.real);
    const scopes = scopesOf(s);
    return h(
      'div',
      { class: 'skl-row', 'data-skill': s.key },
      h(
        'div',
        { class: 'skl-id' },
        h('b', { class: 'skl-name', text: s.displayName || s.name, title: s.displayName && s.displayName !== s.name ? `原名：${s.name}` : s.name }),
        dup.has(s.key) ? h('span', { class: 'tag skl-dup', text: dup.get(s.key), title: '列表里有同名的，看这个分开' }) : null,
        s.loadedAs && s.loadedAs !== s.name ? h('span', { class: 'skl-alias', text: `在 Claude Code 里叫 ${s.loadedAs}` }) : null,
      ),
      h(
        'div',
        { class: 'skl-info' },
        h('p', { class: 'skl-desc' + (s.description ? '' : ' none'), text: s.description || '没写简介', title: s.fullDescription || s.description || null }),
        h(
          'div',
          { class: 'skl-meta' },
          h('span', { class: 'tag', text: SCOPE_LABEL[s.scope] || s.scope || '', title: scopes.length > 1 ? `各家看到的来源：${scopes.map((x) => SCOPE_LABEL[x] || x).join('、')}` : null }),
          dir ? pathCode(dir, data, real && real !== dir ? `${dir}\n实际位置：${real}` : dir) : null,
          rowNotes(s, data),
        ),
      ),
      h('div', { class: 'skl-side' }, h('div', { class: 'skl-engs' }, ENGINES.map((e) => engMark(s, e))), dir ? h('div', { class: 'skl-acts' }, openBtn(s.key), copyBtn(s.key, dir)) : null),
    );
  }

  // 重名的一组：名字、是哪一家、各是哪几份、谁生效、依据
  function conflictCard(c, data) {
    const stText = (it) => (it.status === 'active' ? (c.resolution === 'all-kept' ? '在用' : '生效') : it.status === 'shadowed' ? '被同名的盖住' : it.status === 'disabled' ? '关着' : it.status || '');
    return h(
      'div',
      { class: 'skl-cf' },
      h('div', { class: 'skl-cf-h' }, h('b', { text: c.name }), h('span', { class: 'tag', text: `在 ${c.engineLabel || ENGINE_LABEL[c.engine] || c.engine} 里重名` }), h('span', { class: 'skl-cf-eff', text: tildeText(c.effective, data.home) })),
      h(
        'ul',
        { class: 'skl-cf-items' },
        list(c.items).map((it) => {
          const dir = dirOf(it.file);
          return h(
            'li',
            {},
            h('span', { class: 'tag', text: SCOPE_LABEL[it.scope] || it.scope || '' }),
            pathCode(dir, data),
            h('span', { class: 'skl-cf-st' + (it.status === 'active' ? ' on' : ''), text: stText(it) }),
            dir ? h('span', { class: 'skl-acts' }, openBtn(it.key), copyBtn(it.key, dir)) : null,
          );
        }),
      ),
      c.rule ? h('p', { class: 'skl-cf-rule', text: `依据：${c.rule}` }) : null,
    );
  }

  // 同名不同内容的一组：不同家之间名字相同、内容不同，只是提醒
  function sameNameCard(g, data) {
    return h(
      'div',
      { class: 'skl-cf' },
      h('div', { class: 'skl-cf-h' }, h('b', { text: g.name }), h('span', { class: 'tag', text: list(g.engines).map((e) => ENGINE_LABEL[e] || e).join('、') })),
      h(
        'ul',
        { class: 'skl-cf-items' },
        list(g.items).map((it) => {
          const dir = dirOf(it.file);
          const readers = ENGINES.filter((e) => statusOf(it, e)).map((e) => ENGINE_LABEL[e]);
          return h(
            'li',
            {},
            h('span', { class: 'tag', text: SCOPE_LABEL[it.scope] || it.scope || '' }),
            pathCode(dir, data),
            readers.length ? h('span', { class: 'skl-cf-st', text: `${readers.join('、')} 读这一份` }) : null,
            dir ? h('span', { class: 'skl-acts' }, openBtn(it.key), copyBtn(it.key, dir)) : null,
          );
        }),
      ),
      h('p', { class: 'skl-cf-rule', text: '这几份名字相同、内容不同：各家读的不是同一份，只是提醒。' }),
    );
  }

  // 列表里的「打开文件夹」「复制路径」：一处接住，不给每一行各挂一遍
  async function onBodyClick(e) {
    const b = e.target && e.target.closest ? e.target.closest('[data-act]') : null;
    if (!b) return;
    if (b.dataset.act === 'copy') return copyPath(b.dataset.path);
    if (b.dataset.act !== 'open') return;
    try {
      await api('/api/skills/native/open', { method: 'POST', body: { key: b.dataset.skill } });
    } catch (err) {
      toast(deps.friendlyErr(err), true);
    }
  }

  async function copyPath(text) {
    const val = String(text || '');
    let ok = false;
    try {
      if (val && navigator.clipboard && navigator.clipboard.writeText) {
        await navigator.clipboard.writeText(val);
        ok = true;
      }
    } catch {}
    if (!ok && val) {
      // 有的内嵌浏览器不让网页用新的剪贴板接口，退回老办法
      try {
        const ta = h('textarea', { readonly: true, 'aria-hidden': 'true', style: { position: 'fixed', opacity: '0' } });
        ta.value = val;
        document.body.append(ta);
        ta.select();
        ok = typeof document.execCommand === 'function' && !!document.execCommand('copy');
        ta.remove();
      } catch {}
    }
    toast(ok ? '已复制路径' : '复制失败，请手动选中复制', !ok);
  }

  // 再读一次（不强制重查）；「重新扫描」带 refresh=1 让后台重查
  function reload() {
    asked = wanted();
    store.ask({ project: asked });
  }
  function rescan() {
    asked = wanted();
    store.ask({ project: asked, refresh: true });
  }

  // roles.js 每次刷新（约 2 秒）在「技能库」开着时叫一次。stateChanged：职位、中控技能库这些变了。
  // 这里决定要不要再读一次清单：换了项目、职位那边变了、离上次读过了一阵；正在读、正在等 Codex 时不重复要
  function render({ stateChanged = false } = {}) {
    active = true;
    if (stateChanged) zkVer++;
    const project = wanted();
    const st = store.state;
    const fresh = asked === project && (st.loading || store.polling() || (!stateChanged && !(st.data && st.data.refreshing) && !st.scanning && Date.now() - st.at < STALE_MS));
    if (!fresh) {
      asked = project;
      store.ask({ project });
    }
    paint();
  }

  // 切到、切走「技能库」这个标签：页头的按钮跟着换；切走以后不再隔 2 秒去问
  function show(on) {
    active = !!on;
    if (!active) store.stop();
    paintHead();
  }

  // 职位编辑面板里的「这个职位一共能用 N 个技能」：点了来这里，只看这个职位的
  function pickRole(id) {
    Object.assign(V, { role: id, source: 'all', kind: null, q: '' });
    if (ui) ui.search.value = '';
  }
  // 这个职位一共能用几个；清单还没读到是 null
  function roleCount(id) {
    const sum = roleSummary(shown(), id);
    return sum ? sum.total : null;
  }
  // 读一次最新的清单，读完（或没读到）以后才算完
  function ensure() {
    if (!store.state.loading) reload();
    return store.wait();
  }

  function init(d) {
    deps = { ...deps, ...d };
  }
  $('skillRescanBtn')?.addEventListener('click', rescan);

  global.skillsView = { init, render, show, rescan, pickRole, roleCount, ensure };
})(globalThis);
