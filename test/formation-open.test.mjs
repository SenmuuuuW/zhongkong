// 「阵型」页上动手的两块（app/public/formation-open.js）：「开打」弹窗，和舞台下面能停、看改动、收下、不要的那一条。
// 页面用假测试台（test/page-harness.mjs），数据和后台说的话照接口的格式编；接口自己在 test/run-page.test.mjs 里测。
import test from 'node:test';
import assert from 'node:assert/strict';
import { badJson, createHarness, okJson, read, settle } from './page-harness.mjs';

const NOW_MS = Date.parse('2026-12-22T08:20:00.000Z');
const ROLES = [
  { id: 'pm', name: '项目经理', engine: 'claude', mode: 'self', main: true },
  { id: 'backend', name: '后端大师', engine: 'codex', mode: 'write' },
  { id: 'frontend', name: '前端大师', engine: 'claude', mode: 'write' },
  { id: 'reviewer', name: '审查官', engine: 'claude', mode: 'review' },
];
const projectsOf = (...names) => names.map((name) => ({ name, state: 'idle', dir: `/tmp/${name}` }));
// 甲和乙里都有 t5，只有项目不一样
const TASKS = {
  甲: [
    { id: 't2', title: '正在写的', status: 'doing', who: 'backend', formation: '单挑' },
    { id: 't3', title: '审一遍', status: 'todo', who: 'reviewer' },
    { id: 't5', title: '加个按钮', status: 'todo', who: 'frontend' },
  ],
  乙: [{ id: 't5', title: '修登录页', status: 'todo', who: 'backend' }],
  丙: [
    { id: 't1', title: '做到一半停了', status: 'blocked', who: 'backend', jobs: ['cx-0'] },
    { id: 't2', title: '还没动过就停了', status: 'blocked', who: 'backend' },
  ],
  丁: [{ id: 't1', title: '早做完的', status: 'done', who: 'backend' }],
};
// 一个位置：谁站着、哪一家
const seat = (key, name, does, who, more = {}) => ({ key, name, does, clones: false, prefer: null, differs: null, cast: who, note: '', ...more });
const FRONT = { role: 'frontend', name: '前端大师', engine: 'claude', model: 'claude-opus-5-6', queued: false };
const BACK = { role: 'backend', name: '后端大师', engine: 'codex', model: 'gpt-6.3-astra', queued: false };
const REVIEW = { role: 'reviewer', name: '审查官', engine: 'claude', model: 'claude-opus-5-6', queued: false };
const DRAFT = {
  ok: true, why: '', formation: '单挑', brief: '加个按钮\n\n放在右上角', running: null, maxTokens: 3000000,
  writer: { id: 'frontend', name: '前端大师', engine: 'claude' }, reviewer: { id: 'reviewer', name: '审查官', engine: 'claude' },
  seats: [seat('writer', '甲', 'write', FRONT), seat('reviewer', '乙', 'review', REVIEW)],
  checks: { auto: true, names: ['全套测试', '打包看看'] },
};
const draftAt = (project, task, formation = '单挑') => `/api/runs/draft?project=${project}&task=${task}&formation=${formation}`;

// 阵型照接口给的样子：act 是一步
const act = (n, what, seats = [], more = {}) => ({ n, do: what, seats, say: '', ...more });
const plan = (name, seats, steps, stops = {}) => ({
  v: 1, name, hard: '难处', line: '怎么打。', use: '用在这种活', avoid: '别用在那种活', gain: '好在这里', proof: { text: '没比过', url: null }, kind: '及格线', from: { text: '自己写的', url: null },
  seats, steps, stops: { rounds: null, stale: null, items: null, budget: null, lines: [], ...stops }, mine: false, blocked: '',
});
const [WRITER, REVIEWER] = [seat('writer', '甲', 'write', BACK), seat('reviewer', '乙', 'review', REVIEW)];
const DATA = {
  enabled: true,
  formations: [
    plan('单挑', [WRITER], [act(1, 'write', ['writer'])]),
    plan('写审改', [WRITER, REVIEWER], [act(1, 'write', ['writer']), act(2, 'review', ['reviewer']), act(3, 'fix', ['writer'])]),
    plan('循环', [WRITER], [act(1, 'write', ['writer']), act(2, 'check', [], { to: 1 })], { rounds: 4, stale: 2 }),
    plan('赛马', [WRITER, seat('writer2', '乙', 'write', FRONT, { differs: 'writer' }), seat('reviewer', '裁判', 'review', REVIEW)], [act(1, 'race', ['writer', 'writer2']), act(2, 'pick', ['reviewer'])]),
  ],
  broken: [],
  seats: { writer: BACK, reviewer: REVIEW },
  totals: {},
};
const DOES = { reviewer: 'review', reader: 'plan' };
const step = (n, who, last, state) => ({
  step: n, do: DOES[who] || (n > 1 ? 'fix' : 'write'), seat: who, jobId: last, last, state, note: null, engine: !last ? null : who === 'writer' ? 'codex' : 'claude', cover: false,
});
const LIVE = {
  id: 'run-1222-160000-ab12', project: '甲', taskId: 't5', taskTitle: '加个按钮', formation: '写审改', status: 'running', reason: null, outcome: null,
  started: '2026-12-22T08:00:00.000Z', ended: null, maxTokens: 3000000, checks: ['全套测试'],
  seats: { writer: { role: '后端大师' }, reviewer: { role: '审查官' } },
  steps: [step(1, 'writer', 'cx-1', 'done'), step(2, 'reviewer', 'cc-2', 'running'), step(3, 'writer', null, 'planned')],
  cost: { fresh: 820000, cached: 0, jobs: 2, running: 0, unmetered: 0, byStep: [] }, receipt: null,
};
// 走完了，有两处要看；CLEAN 是没有要看的
const DONE = {
  ...LIVE, status: 'done', ended: '2026-12-22T08:12:00.000Z',
  steps: [step(1, 'writer', 'cx-1', 'done'), step(2, 'reviewer', 'cc-2', 'done'), step(3, 'writer', 'cx-3', 'done')],
  receipt: { look: ['动了测试文件', '没有自动验收'] },
};
const CLEAN = { ...DONE, id: 'run-1222-150000-cd34', receipt: { look: [] } };
const STUCK = {
  ...LIVE, id: 'run-1222-120000-ef56', status: 'blocked', reason: '审查两次都没返回结果', ended: '2026-12-22T08:12:00.000Z',
  steps: [LIVE.steps[0], step(2, 'reviewer', 'cc-2', 'failed'), LIVE.steps[2]],
};
// 赛马：甲写在 cx-1，乙写在 cx-3，挑中的是甲那份
const racer = (n, who, last, copy) => ({ ...step(n, who, last, 'done'), do: 'race', ...(copy ? { copy } : {}) });
const RACED = {
  ...CLEAN, id: 'run-1222-110000-ab78', formation: '赛马', picked: { step: 1, why: '过得多' },
  seats: { writer: { role: '后端大师' }, writer2: { role: '前端大师' }, reviewer: { role: '审查官' } },
  steps: [racer(1, 'writer', 'cx-1', { passed: 2, total: 2, picked: true }), racer(2, 'writer2', 'cx-3', { passed: 1, total: 2, picked: false }), { ...step(3, 'reviewer', 'cc-2', 'done'), do: 'pick' }],
};
const JOBS = ['cx-1', 'cx-3'].map((id) => ({ id, kind: 'codex', mode: 'write', status: 'done', pid: 11, changes: ['a.js'], role: { id: 'backend', name: '后端大师' } }));
const at = (run, act) => `/api/runs/${run.id}/${act}`;
const DIFF = '/api/jobs/cx-3/diff';
const TREE = '4b825dc642cb6eb9a060e54bf8d69288fbee4904'; // 看到的是哪份改动
const RUNNING = '这件任务正在跑一局。等它走完，或者先停掉再开。';

// calls 记下发过的每个请求。reply 定好某个地址依次回什么，最后一个一直用；hold 压住某个地址，release 才放它回来：
// 回什么在发出去的时候就定了，和真后台一样，晚到的就是旧的
function pageHarness({ runs = [], jobs = JOBS, projects = projectsOf('甲', '乙'), current = '甲' } = {}) {
  const calls = [];
  const replies = new Map();
  const gates = new Map();
  const state = { data: { ...DATA, runs }, draft: DRAFT };
  const copy = (v) => JSON.parse(JSON.stringify(v));
  function answer(method, u) {
    const list = replies.get(u);
    if (list) return list.length > 1 ? list.shift() : list[0];
    if (method === 'POST') return okJson({});
    if (u === '/api/formations') return okJson(copy(state.data));
    if (u.startsWith('/api/runs/draft?')) return okJson(copy(state.draft));
    if (u.endsWith('/diff')) return okJson({ diff: '+ 加了一行', tree: TREE });
    return okJson({ tasks: copy(TASKS[/^\/api\/projects\/(.+)\/tasks$/.exec(u)[1]]) });
  }
  const h = createHarness({
    files: ['app.js', 'monitor.js', 'diff-view.js', 'runs.js', 'formation-open.js', 'formations.js'],
    fetchImpl: async (url, { method = 'GET', body } = {}) => {
      const u = decodeURIComponent(String(url));
      calls.push([method, u, body ? JSON.parse(body) : null]);
      const back = answer(method, u);
      if (gates.has(u)) await new Promise((go) => gates.get(u).push(go));
      return back;
    },
  });
  h.run(`
    globalThis.clock = ${NOW_MS};
    Date.now = () => clock;
    S.roles = ${JSON.stringify(ROLES)};
    S.projects = ${JSON.stringify(projects)};
    S.jobs = ${JSON.stringify(jobs)};
    current = ${JSON.stringify(current)};
    globalThis.went = [];
    refresh = () => went.push('刷新');
    openNewProject = () => went.push('新建项目');
  `);
  const page = h.$('fmBody');
  const dlg = h.$('formationDlg');
  const all = (sel, root = page) => root.querySelectorAll(sel);
  const flat = (el) => h.textOf(el).replace(/ +/g, ' ');
  const title = (b) => h.textOf(b.querySelector('b'));
  return Object.assign(h, {
    state, page, dlg, all,
    text: (sel, root = page) => flat(root.querySelector(sel)),
    texts: (sel, root) => all(sel, root).map(flat),
    button: (text, root = page) => all('button', root).find((b) => h.textOf(b) === text),
    runs: (...list) => {
      state.data = { ...state.data, runs: list };
    },
    reply: (u, ...list) => replies.set(u, list),
    hold: (u) => gates.set(u, []),
    release: async (u) => {
      const list = gates.get(u);
      gates.delete(u);
      for (const go of list) go();
      await settle();
    },
    posts: () => calls.filter(([method]) => method === 'POST').map(([, u, body]) => [u, body]),
    gets: (start) => calls.filter(([method, u]) => method === 'GET' && u.startsWith(start)).map(([, u]) => u),
    toasts: () => h.$('toasts').children.map(h.textOf),
    went: () => JSON.parse(h.run('JSON.stringify(went)')),

    open: async () => {
      h.$('formationsBtn').fire('click');
      await settle();
    },
    // 页面过了 ms 毫秒又刷新一次；touch 让它觉得有变化，没有局在跑时才会重新读
    tick: async (ms = 6000) => {
      h.run(`clock += ${ms}; views.formations.update()`);
      await settle();
    },
    touch: () => h.run("S.rolesVersion = (S.rolesVersion || '') + '改'"),
    card: (name) => all('.fm-card').find((b) => title(b) === name),
    on: () => all('.fm-card').filter((b) => b.getAttribute('aria-pressed') === 'true').map(title).join(),

    // 舞台下面那一条：写着什么、有哪几个按钮；see 打开这一页，把列表里的第 n 局放上台
    bar: () => flat(page.querySelector('.fm-acts')),
    act: (text) => all('.fm-acts button').find((b) => b.textContent === text),
    acts: () => all('.fm-acts button').map((b) => b.textContent + (b.disabled ? '（点不了）' : b.getAttribute('aria-disabled') ? '（在做）' : '')),
    see: async (n = 0) => {
      await h.open();
      all('.fm-row')[n].fire('click');
    },
    look: async () => {
      h.act('看改动').fire('click');
      await settle();
      h.$('diffDlg').close();
    },

    // 问「确定吗」的那个弹窗：正在问什么，没在问是 null；answer 替用户答
    asked: () => (h.$('confirmDlg').open ? ['confirmTitle', 'confirmText', 'confirmOk'].map((id) => h.$(id).textContent) : null),
    answer: async (yes) => {
      const d = h.$('confirmDlg');
      assert.equal(d.open, true, '应该正在问');
      d.returnValue = yes ? 'yes' : '';
      d.close();
      await settle();
    },

    // 「开打」弹窗。foot 是 [取消, 只记着, 开打]，brief 是派活单的输入框，还没出来是 null，said 是按钮上面说的结果
    openDlg: async (name) => {
      h.card(name).fire('click');
      h.act('开打').fire('click');
      await settle();
    },
    choose: async (name) => {
      const select = dlg.querySelector('select');
      select.value = name;
      select.fire('change');
      await settle();
    },
    taskBtn: (name) => all('.fm-tasks button', dlg).find((b) => title(b) === name),
    task: async (name) => {
      h.taskBtn(name).fire('click');
      await settle();
    },
    picked: () => all('.fm-tasks button', dlg).filter((b) => b.getAttribute('aria-pressed') === 'true').map(title).join(),
    foot: () => all('.dlg-actions button', dlg),
    brief: () => {
      const box = dlg.querySelector('textarea');
      return box.parentNode.parentNode.hidden ? null : box;
    },
    why: () => (h.$('fmDlgWhy').hidden ? '' : h.$('fmDlgWhy').textContent),
    tip: () => flat(dlg.querySelector('.fm-dlg-foot .fm-note')),
    said: () => flat(dlg.querySelector('[role="alert"]')),
  });
}

// ---------- 「开打」弹窗 ----------
test('开打：挑任务、改派活单、点一下就开；连点只发一次，开好了关弹窗、台上换成这一局，要说一声的用提示条说', async () => {
  const h = pageHarness();
  await h.open();
  h.card('写审改').fire('click');
  assert.equal(h.bar(), '开打 挑一件任务，按「写审改」跑，走完你来收。');
  h.act('开打').fire('click');
  await settle();
  const [, keep, go] = h.foot();
  assert.deepEqual([h.dlg.open, h.text('h3', h.dlg), h.texts('option', h.dlg)], [true, '按「写审改」开打', ['甲', '乙']]);
  assert.deepEqual(h.texts('.fm-tasks button', h.dlg), ['加个按钮 待开始 · 前端大师', '正在写的 进行中 · 后端大师 · 现在是单挑'], '只列能选「怎么做」的，还没开工的在前');
  assert.deepEqual([go.disabled, keep.disabled, h.brief()], [true, true, null], '还没挑任务');

  await h.task('加个按钮');
  assert.deepEqual(h.gets('/api/runs'), [draftAt('甲', 't5', '写审改')]);
  assert.deepEqual([h.picked(), h.brief().value, h.texts('.fm-seats li', h.dlg)], ['加个按钮', DRAFT.brief, ['甲 写代码 前端大师 Claude Code', '乙 审查 审查官 Claude Code']], '谁上、哪一家，一人一行');
  assert.deepEqual([go.disabled, keep.disabled, h.why()], [false, false, '']);

  h.brief().value = '加个按钮，放左上角';
  h.reply('/api/runs', okJson({ id: LIVE.id, job: 'cx-1', notes: ['任务上选的是「单挑」，这次用的是「写审改」。'] }));
  h.hold('/api/runs');
  go.focus();
  go.fire('click');
  go.fire('click');
  await settle();
  assert.deepEqual([go.textContent, go.disabled, go.getAttribute('aria-disabled'), keep.disabled, h.brief().readOnly], ['正在开…', false, 'true', true, true]);
  assert.equal(h.doc.activeElement, go, '键盘焦点还在这个按钮上');
  go.fire('click');
  h.runs(LIVE);
  await h.release('/api/runs');
  assert.deepEqual(h.posts(), [['/api/runs', {
    project: '甲', task: 't5', formation: '写审改', brief: '加个按钮，放左上角', maxTokens: 3000000, checks: ['全套测试', '打包看看'],
  }]]);
  assert.equal(h.dlg.open, false);
  assert.deepEqual([h.on(), h.text('.fm-where'), h.bar()], ['写审改', '第 2 步，共 3 步 项目：甲 任务： 加个按钮', '停下 再开一局 正在跑，走完了在这里收。']);
  assert.deepEqual(h.toasts(), ['「加个按钮」开打了。任务上选的是「单挑」，这次用的是「写审改」。']);
  assert.deepEqual(h.went(), ['刷新']);
});

test('刚开好、还没读回来：舞台下面先说一声正在放上来，不把别的局顶上去', async () => {
  const other = { ...LIVE, id: 'run-1222-170000-zz99', taskTitle: '另一件' };
  const h = pageHarness({ runs: [{ ...other, formation: '单挑' }] });
  await h.open();
  await h.openDlg('写审改');
  await h.task('加个按钮');
  h.reply('/api/runs', okJson({ id: LIVE.id, job: 'cx-1', notes: [] }));
  h.runs(LIVE, other);
  h.hold('/api/formations');
  h.foot()[2].fire('click');
  await settle();
  assert.deepEqual([h.bar(), h.acts()], ['正在把这一局放上来…', []]);
  await h.release('/api/formations');
  assert.equal(h.text('.fm-where'), '第 2 步，共 3 步 项目：甲 任务： 加个按钮');
});

test('不能开的：「开打」点不了，写清为什么；要说一声的也写出来；这种阵型开不了的，换一种还能开', async () => {
  const h = pageHarness();
  await h.open();
  await h.openDlg('写审改');
  const [, keep, go] = h.foot();
  h.state.draft = { ...DRAFT, ok: false, why: RUNNING, running: LIVE.id };
  await h.task('加个按钮');
  assert.deepEqual([h.why(), go.disabled, go.getAttribute('aria-describedby'), keep.disabled], [RUNNING, true, 'fmDlgWhy', false]);
  go.fire('click');
  await settle();
  assert.deepEqual(h.posts(), []);

  h.state.draft = { ...DRAFT, why: '没写清要做成什么，写两句再开更稳。' };
  await h.task('正在写的');
  assert.deepEqual([h.why(), go.disabled], ['没写清要做成什么，写两句再开更稳。', false]);

  // 有没有审查的职位、登记过验收命令没有，后台按选的阵型说
  const NO_REVIEWER = '职位表里没有审查的职位，去「团队」页加一个再来。';
  const NO_CHECKS = '「循环」每一轮写完都要自动跑验收命令，这个项目还没弄好。';
  const [one, two] = DRAFT.seats;
  h.reply(draftAt('甲', 't5', '写审改'), okJson({ ...DRAFT, ok: false, why: NO_REVIEWER, reviewer: null, seats: [one, { ...two, cast: null }] }));
  h.reply(draftAt('甲', 't5', '循环'), okJson({ ...DRAFT, ok: false, why: NO_CHECKS, seats: [one], checks: { auto: false, names: [] } }));
  h.reply(draftAt('甲', 't5', '单挑'), okJson({ ...DRAFT, seats: [one] }));
  const ALONE = ['写代码 前端大师 Claude Code'];
  for (const [name, why, who] of [['写审改', NO_REVIEWER, ['甲 写代码 前端大师 Claude Code', '乙 审查 没有人能上']], ['循环', NO_CHECKS, ALONE], ['单挑', '', ALONE]]) {
    h.foot()[0].fire('click');
    await h.openDlg(name);
    await h.task('加个按钮');
    assert.deepEqual([h.why(), h.foot().map((b) => b.disabled), h.texts('.fm-seats li', h.dlg)], [why, [false, false, !!why], who], name);
  }
});

test('谁上：带分身的、要先排队的、没按「最好」来的，都写在那个人那一行；后台还没给名单的不留空框', async () => {
  const h = pageHarness();
  await h.open();
  await h.openDlg('单挑');
  const note = '想用 Codex，它额度快满了，先换 Claude Code 上';
  h.state.draft = { ...DRAFT, seats: [seat('writer', '主将', 'write', { ...FRONT, queued: true }, { clones: true, note })] };
  await h.task('加个按钮');
  assert.deepEqual(h.texts('.fm-seats li', h.dlg), [`写代码，带分身 前端大师 Claude Code 要先排队 ${note}`]);
  const { seats, ...old } = DRAFT;
  h.state.draft = old;
  await h.task('正在写的');
  assert.equal(h.dlg.querySelector('.fm-seats').parentNode.hidden, true);
});

test('这个阵型现在开不了：「开打」点不了，旁边写后台说的原因；台上有它的局时也不给「再开一局」', async () => {
  const blocked = '这一步要带分身，只有 Claude Code 会，它现在停用着';
  const h = pageHarness();
  h.state.data = { ...h.state.data, formations: DATA.formations.map((f) => (f.name === '写审改' ? { ...f, blocked } : f)) };
  await h.open();
  assert.deepEqual(h.acts(), ['开打'], '别的阵型照开');
  h.card('写审改').fire('click');
  assert.deepEqual([h.bar(), h.acts()], [`开打 ${blocked}`, ['开打（点不了）']]);
  h.act('开打').fire('click');
  assert.equal(h.dlg.open, false);

  h.runs(LIVE);
  h.touch();
  await h.tick();
  assert.deepEqual([h.text('.fm-where'), h.acts()], ['第 2 步，共 3 步 项目：甲 任务： 加个按钮', ['停下']]);
});

test('别的对话正在做这件：先问要不要接手，答应了才带上 take 再发；不接手就写原因，还能再点', async () => {
  const CLAIMED = 't5 正在由另一个项目经理对话做（最近动静 08:20）。别重复做，确定要接手再开。';
  const h = pageHarness();
  await h.open();
  await h.openDlg('写审改');
  await h.task('加个按钮');
  const go = h.foot()[2];
  h.reply('/api/runs', badJson(409, CLAIMED, { canTake: true }));
  go.fire('click');
  await settle();
  assert.deepEqual(h.asked(), ['接手来开？', CLAIMED, '接手来开']);
  await h.answer(false);
  assert.deepEqual([h.posts().length, h.said(), go.textContent, go.disabled, h.dlg.open], [1, CLAIMED, '开打', false, true]);

  h.reply('/api/runs', badJson(409, CLAIMED, { canTake: true }), okJson({ id: LIVE.id, job: 'cx-1', notes: [] }));
  h.runs(LIVE);
  go.fire('click');
  await settle();
  await h.answer(true);
  const [first, again, taken] = h.posts().map(([, body]) => body);
  assert.deepEqual([again, taken], [first, { ...first, take: true }]);
  assert.deepEqual([h.dlg.open, h.text('.fm-where'), h.toasts()], [false, '第 2 步，共 3 步 项目：甲 任务： 加个按钮', ['「加个按钮」开打了。']]);
});

test('这件已经在跑一局：关上弹窗，直接把那一局放上台，把原因说一声', async () => {
  const h = pageHarness();
  await h.open();
  await h.openDlg('单挑');
  await h.task('加个按钮');
  h.reply('/api/runs', badJson(409, RUNNING, { running: LIVE.id }));
  h.runs(LIVE);
  h.foot()[2].fire('click');
  await settle();
  assert.deepEqual([h.dlg.open, h.on(), h.text('.fm-where')], [false, '写审改', '第 2 步，共 3 步 项目：甲 任务： 加个按钮']);
  assert.deepEqual([h.posts().length, h.toasts()], [1, [RUNNING]]);
});

test('没开成：原样写后台说的原因，改过的派活单还在，还能再点', async () => {
  const WHY = '没能给这一局建好副本，没有开局。过一会儿再试，还是不行就跟项目经理说一声。';
  const h = pageHarness();
  await h.open();
  await h.openDlg('单挑');
  await h.task('加个按钮');
  h.brief().value = '改过的';
  h.reply('/api/runs', badJson(409, WHY));
  const go = h.foot()[2];
  for (const times of [1, 2]) {
    go.fire('click');
    await settle();
    assert.deepEqual([h.posts().length, h.said(), go.textContent, go.disabled, h.brief().value, h.brief().readOnly], [times, WHY, '开打', false, '改过的', false]);
  }
  h.foot()[0].fire('click');
  assert.equal(h.asked()[0], '先不开了？', '没开成，改过的字还算改过');
});

test('派活单改到一半中控重开过：点「开打」「只记着」都说清先把派活单复制出来，字还在框里', async () => {
  const task = '/api/projects/甲/tasks/t5';
  const h = pageHarness();
  await h.open();
  await h.openDlg('单挑');
  await h.task('加个按钮');
  h.brief().value = '改过的';
  for (const url of ['/api/runs', task]) h.reply(url, badJson(403, '页面过期了，刷新一下'));
  const [, keep, go] = h.foot();
  const stuck = (...urls) => assert.deepEqual([h.posts().map(([u]) => u), h.said(), h.dlg.open, h.brief().value, h.brief().readOnly],
    [urls, '后台刚重启过。先把派活单复制出来，再刷新这一页。', true, '改过的', false]);
  go.fire('click');
  await settle();
  stuck('/api/runs');
  keep.fire('click');
  await h.answer(true);
  stuck('/api/runs', task);
});

test('派活单改过：刷新冲不掉；换任务、换项目、关弹窗、只记着，都先问一句，不答应就原样留着', async () => {
  const h = pageHarness();
  await h.open();
  await h.openDlg('写审改');
  await h.task('加个按钮');
  const box = h.brief();
  const [cancel, keep] = h.foot();
  box.value = '我改过的';
  h.touch();
  await h.tick();
  assert.deepEqual([h.brief() === box, box.value], [true, '我改过的']);

  const stays = async (title, ok) => {
    assert.deepEqual(h.asked(), [title, '派活单改过，刚才改的字会丢掉。', ok]);
    await h.answer(false);
    assert.deepEqual([h.dlg.open, h.brief() === box, box.value, h.picked(), h.posts()], [true, true, '我改过的', '加个按钮', []]);
  };
  h.taskBtn('正在写的').fire('click');
  await stays('换一件任务？', '丢掉，换');
  await h.choose('乙');
  await stays('换一个项目？', '丢掉，换');
  assert.equal(h.dlg.querySelector('select').value, '甲', '选的项目也退回去');
  cancel.fire('click');
  await stays('先不开了？', '丢掉，关掉');
  assert.equal(h.dlg.fire('keydown', { key: 'Escape' }).defaultPrevented, true);
  await stays('先不开了？', '丢掉，关掉');
  assert.equal(h.dlg.fire('cancel').defaultPrevented, true);
  await stays('先不开了？', '丢掉，关掉');
  keep.fire('click');
  await stays('只记怎么做？', '丢掉，只记着');
  assert.equal(h.dlg.fire('keydown', { key: 'Escape', isComposing: true }).defaultPrevented, false);
  assert.equal(h.asked(), null, '输入法里按 Esc 是不要刚打的那几个字');

  // 答应了才换；没改过的不问
  h.reply(draftAt('甲', 't2', '写审改'), okJson({ ...DRAFT, brief: '正在写的那件' }));
  h.taskBtn('正在写的').fire('click');
  await h.answer(true);
  assert.deepEqual([h.brief().value, h.picked()], ['正在写的那件', '正在写的']);
  cancel.fire('click');
  assert.deepEqual([h.asked(), h.dlg.open], [null, false]);
});

test('只记着，先不开：把阵型写进这件任务，不开局；连点只存一次，没存上写明原因还能再点；已经开工、做到一半停了的说清下一步', async () => {
  const url = '/api/projects/甲/tasks/t5';
  const h = pageHarness();
  await h.open();
  await h.openDlg('写审改');
  const [, keep, go] = h.foot();
  assert.equal(h.tip(), '「开打」马上开始。「只记着」现在不花额度，以后派这件活就按「写审改」来。');
  await h.task('正在写的');
  assert.equal(h.tip(), '这件已经开工了。只记着的话，这次不变，下次再派才照着走。');
  await h.task('加个按钮');
  h.reply(url, badJson(400, '任务图正忙，稍后再试'));
  keep.fire('click');
  await settle();
  assert.deepEqual([h.said(), h.dlg.open, keep.textContent, keep.disabled], ['任务图正忙，稍后再试', true, '只记着，先不开', false]);

  h.reply(url, okJson({}));
  h.hold(url);
  keep.fire('click');
  keep.fire('click');
  assert.deepEqual([keep.textContent, keep.disabled, go.disabled], ['正在记…', false, true]);
  await h.release(url);
  assert.deepEqual(h.posts().slice(1), [[url, { formation: '写审改' }]], '别的什么都不发');
  assert.deepEqual([h.dlg.open, h.toasts(), h.went()], [false, ['「加个按钮」定好了：写审改'], ['刷新']]);

  const half = pageHarness({ projects: projectsOf('丙'), current: '丙' });
  await half.open();
  await half.openDlg('单挑');
  await half.task('做到一半停了');
  assert.equal(half.tip(), '这件之前做到一半停了。只记着的话，要跟项目经理说一声，让它重新开。');
  await half.task('还没动过就停了');
  assert.equal(half.tip(), '「开打」马上开始。「只记着」现在不花额度，以后派这件活就按「单挑」来。');
});

test('没选项目先选；没有能用的任务、没有项目、没读到，都说得清下一步，没读到的能重试', async () => {
  const h = pageHarness({ projects: projectsOf('甲', '丁'), current: null });
  await h.open();
  await h.openDlg('单挑');
  const empty = () => h.text('.fm-empty', h.dlg);
  assert.deepEqual([h.texts('option', h.dlg), empty(), h.gets('/api/projects')], [['先选一个项目', '甲', '丁'], '先在上面选一个项目。', []]);
  await h.choose('丁');
  assert.equal(empty(), '「丁」里没有能用的任务：要还没做完、负责人是写代码的职位。先在任务图里加一件，或者换个项目。');

  h.reply('/api/projects/甲/tasks', badJson(500, '任务图读不出来'), okJson({ tasks: TASKS.甲 }));
  await h.choose('甲');
  assert.equal(empty(), '没读到任务：任务图读不出来 重试');
  h.button('重试', h.dlg).fire('click');
  await settle();
  h.reply(draftAt('甲', 't5'), badJson(500, '后台正忙'), okJson(DRAFT));
  await h.task('加个按钮');
  assert.deepEqual([empty(), h.brief()], ['没读到派活单：后台正忙 重试', null]);
  assert.deepEqual(h.foot().map((b) => b.disabled), [false, false, true], '开不了，但是能先记着');
  h.button('重试', h.dlg).fire('click');
  await settle();
  assert.deepEqual([h.brief().value, h.foot()[2].disabled], [DRAFT.brief, false]);

  const none = pageHarness({ projects: [], current: null });
  await none.open();
  none.act('开打').fire('click');
  assert.equal(none.text('.dlg-text', none.dlg), '还没有项目。先建一个，加上要做的任务，再回来开打。');
  none.button('新建项目', none.dlg).fire('click');
  assert.deepEqual([none.dlg.open, none.went()], [false, ['新建项目']]);
});

test('「更多」：验收命令默认都勾上，最多花多少按万填；没登记、没打开自动验收的说清要自己看', async () => {
  const h = pageHarness();
  await h.open();
  await h.openDlg('单挑');
  await h.task('加个按钮');
  const go = h.foot()[2];
  const more = h.dlg.querySelector('details');
  const inputs = (type) => h.all('input', h.dlg).filter((el) => el.getAttribute('type') === type);
  const boxes = () => inputs('checkbox');
  const most = () => inputs('number')[0];
  const note = () => h.text('.fs-body .fm-note', h.dlg);
  assert.deepEqual([more.open, h.texts('.deps label', h.dlg), boxes().map((b) => b.checked), most().value, note()], [false, ['全套测试', '打包看看'], [true, true], '300', '']);

  // 它在弹窗最下面：展开时滚到看得见，收起来不动
  let rolled = 0;
  more.querySelector('.fs-body').scrollIntoView = () => {
    rolled += 1;
  };
  for (const open of [true, false]) {
    more.open = open;
    more.fire('toggle');
    assert.equal(rolled, 1, open ? '展开' : '收起来');
  }

  for (const wrong of ['0', '-5', '很多']) {
    more.open = false;
    most().value = wrong;
    go.fire('click');
    assert.deepEqual([h.said(), more.open, h.doc.activeElement === most(), h.posts()], ['最多花多少要填大于 0 的数，单位是万。', true, true, []], wrong);
  }
  h.reply('/api/runs', badJson(409, '没开成'));
  boxes()[1].checked = false;
  most().value = '50.5';
  go.fire('click');
  await settle();
  assert.deepEqual([h.posts()[0][1].checks, h.posts()[0][1].maxTokens], [['全套测试'], 505000]);
  most().value = '';
  go.fire('click');
  await settle();
  assert.equal('maxTokens' in h.posts()[1][1], false, '空着就照设置里的');

  h.state.draft = { ...DRAFT, checks: { auto: true, names: [] } };
  await h.task('正在写的');
  assert.deepEqual([boxes().length, note()], [0, '这个项目还没登记验收命令，走完要你自己看。']);
  go.fire('click');
  await settle();
  assert.equal('checks' in h.posts()[2][1], false);

  h.state.draft = { ...DRAFT, checks: { auto: false, names: ['全套测试'] } };
  await h.task('加个按钮');
  assert.deepEqual([boxes().map((b) => [b.checked, b.disabled]), note()], [[[false, true]], '这个项目没打开自动验收，走完不会自己跑，要你自己看。']);
});

test('验收命令全取消了：循环不让开，说清为什么；别的阵型照开，一条都不跑', async () => {
  for (const [name, sent] of [['循环', null], ['单挑', []]]) {
    const h = pageHarness();
    h.reply('/api/runs', badJson(409, '没开成'));
    await h.open();
    await h.openDlg(name);
    await h.task('加个按钮');
    const boxes = h.all('input', h.dlg).filter((el) => el.getAttribute('type') === 'checkbox');
    assert.equal(boxes.length, 2, name);
    for (const el of boxes) el.checked = false;
    h.foot()[2].fire('click');
    await settle();
    assert.deepEqual(h.posts().map(([, body]) => body.checks), sent ? [sent] : [], name);
    if (sent) continue;
    assert.deepEqual([h.said(), h.dlg.querySelector('details').open, h.doc.activeElement === boxes[0]], ['「循环」靠验收命令判对错，至少留一条。', true, true]);
  }
});

// ---------- 让它自己跑测试 ----------
const SELF = '/api/projects/self-check';
const HINT = { off: '写的时候就能跑测试，没过接着改。', on: '写的时候就能跑测试，一张单最多 10 次。这个项目以后都这样，随时能关。' };
const checksOf = (more = {}) => ({ auto: true, names: ['全套测试', '打包看看'], self: false, shield: 'mac', open: [], ...more });
const savedAs = (more) => okJson({ ok: true, checks: checksOf(more) });
// 打开弹窗、挑好任务。sw 是那个开关，flip 点它一下（真浏览器里先自己变，再告诉页面），self 是 [开着没有, 下面那句小字]，
// ask 是展开的说明，没展开是空的；ticks 是验收命令那几个勾
async function selfPage(checks, { name = '单挑', draft = {} } = {}) {
  const h = pageHarness();
  h.state.draft = { ...DRAFT, ...draft, checks };
  await h.open();
  await h.openDlg(name);
  await h.task('加个按钮');
  const sw = () => h.dlg.querySelector('[role="switch"]');
  return Object.assign(h, {
    sw,
    self: () => [sw().checked, h.text('.fm-self .st-hint', h.dlg)],
    ask: () => h.text('.fm-self-ask p', h.dlg),
    error: () => h.text('.fm-self .form-error', h.dlg),
    ticks: () => h.all('.deps input', h.dlg),
    flip: async () => {
      sw().focus();
      sw().checked = !sw().checked;
      sw().fire('change');
      await settle();
    },
    press: async (text) => {
      const btn = h.button(text, h.dlg);
      assert.ok(btn, `没有「${text}」这个按钮`);
      btn.focus();
      btn.fire('click');
      await settle();
    },
  });
}

test('让它自己跑测试：点开关先就地说清它能做什么，再点一次「打开」才发，连点只发一次；开着时随时能关，关掉不用再问', async () => {
  const h = await selfPage(checksOf());
  assert.deepEqual([h.self(), h.ask()], [[false, HINT.off], '']);
  await h.flip();
  assert.equal(h.ask(), '它只能跑你登记过的这几条：全套测试、打包看看。跑的时候关在它自己那份副本里：改不了别的文件，读不到你的密钥，也上不了网。写完以后我们照样再验一遍。');
  assert.deepEqual([h.self()[0], h.posts(), h.asked()], [false, [], null], '还没点第二下，什么都不发，也不弹窗');
  assert.equal(h.doc.activeElement === h.dlg.querySelector('.fm-self-ask'), true, '读屏接着读说明');
  await h.press('先不开');
  assert.deepEqual([h.self(), h.ask(), h.posts(), h.doc.activeElement === h.sw()], [[false, HINT.off], '', [], true]);

  h.reply(SELF, savedAs({ self: true }), savedAs());
  h.hold(SELF);
  await h.flip();
  await h.press('打开');
  await h.press('正在打开…');
  await h.flip();
  assert.deepEqual([h.self()[0], h.posts()], [false, [[SELF, { project: '甲', on: true }]]], '存好了开关才动');
  await h.release(SELF);
  assert.deepEqual([h.self(), h.ask()], [[true, HINT.on], '']);

  await h.flip();
  assert.deepEqual([h.posts().slice(1), h.self(), h.ask(), h.asked()], [[[SELF, { project: '甲', on: false }]], [false, HINT.off], '', null]);
  assert.equal(h.doc.activeElement === h.sw(), true);
});

test('这台电脑上没有保护：说得明明白白，点了「我知道了，打开」才带上 unprotected；自动验收关着的说一声会一起打开', async () => {
  const RISK = '可是测试里跑的是 AI 刚写的代码，在这台电脑上没有东西拦着它：它能动你的文件，也能上网。信得过这个项目再打开。';
  const h = await selfPage(checksOf({ shield: 'none', auto: false, open: ['打包看看'] }));
  await h.flip();
  assert.deepEqual([h.text('.fm-self-ask b', h.dlg), h.ask()], ['这台电脑上没有保护', `它只能跑你登记过的这几条：全套测试。${RISK}自动验收也会一起打开。`], '登记成不加保护的那条它不跑，不列');
  assert.deepEqual([h.dlg.querySelector('.fm-self-ask').classList.contains('warn'), h.button('打开', h.dlg), h.posts()], [true, undefined, []]);
  h.reply(SELF, savedAs({ shield: 'none', self: true }), savedAs({ shield: 'none' }));
  await h.press('我知道了，打开');
  await h.flip();
  assert.deepEqual(h.posts(), [[SELF, { project: '甲', on: true, unprotected: true }], [SELF, { project: '甲', on: false }]], '关掉不用带');

  // 页面以为有保护，后台说没有：换成没有保护的说明，再点一次才带上
  const late = await selfPage(checksOf());
  late.reply(SELF, badJson(409, '这台电脑上没有保护，要你点头才能打开。', { needOk: true }), savedAs({ shield: 'none', self: true }));
  await late.flip();
  await late.press('打开');
  assert.deepEqual([late.self()[0], late.error(), late.ask().includes(RISK)], [false, '这台电脑上没有保护，要你点头才能打开。', true]);
  await late.press('我知道了，打开');
  assert.deepEqual([late.posts().map(([, body]) => body.unprotected), late.self()[0], late.error()], [[undefined, true], true, '']);
});

test('开关存好以后：自动验收跟着打开，勾能点、都打上；改过的派活单、取消过的勾、填过的上限都还在；原来开不了的能开了', async () => {
  const NOT_READY = '「循环」每一轮写完都要自动跑验收命令，这个项目还没弄好。';
  const h = await selfPage(checksOf({ auto: false }), { name: '循环', draft: { ok: false, why: NOT_READY } });
  const go = h.foot()[2];
  const most = () => h.all('input', h.dlg).find((el) => el.getAttribute('type') === 'number');
  h.brief().value = '我改过的';
  most().value = '50';
  assert.deepEqual([h.ticks().map((b) => [b.checked, b.disabled]), h.why(), go.disabled], [[[false, true], [false, true]], NOT_READY, true]);
  h.reply(SELF, savedAs({ self: true }));
  h.state.draft = { ...DRAFT, brief: '后台那份', checks: checksOf({ self: true }) };
  await h.flip();
  await h.press('打开');
  assert.deepEqual([h.ticks().map((b) => [b.checked, b.disabled]), h.why(), go.disabled], [[[true, false], [true, false]], '', false]);
  assert.deepEqual([h.text('.fs-body .fm-note', h.dlg), h.brief().value, most().value], ['', '我改过的', '50']);

  h.ticks()[1].checked = false;
  h.reply(SELF, savedAs());
  await h.flip();
  assert.deepEqual([h.self()[0], h.ticks().map((b) => b.checked)], [false, [true, false]]);
  h.reply('/api/runs', badJson(409, '没开成'));
  go.fire('click');
  await settle();
  assert.deepEqual(h.posts().at(-1), ['/api/runs', { project: '甲', task: 't5', formation: '循环', brief: '我改过的', maxTokens: 500000, checks: ['全套测试'] }]);
});

test('开关没存上：原因写在旁边，开关还是原来的样子，能再点；弹窗已经关了的用提示条说', async () => {
  const BUSY = '没存上，过一会儿再试。';
  const h = await selfPage(checksOf());
  h.reply(SELF, badJson(500, BUSY));
  await h.flip();
  for (const times of [1, 2]) {
    await h.press('打开');
    assert.deepEqual([h.self(), h.error(), h.posts().length], [[false, HINT.off], BUSY, times]);
  }
  assert.deepEqual([h.foot()[2].disabled, h.brief().value], [false, DRAFT.brief], '不耽误开打');

  const on = await selfPage(checksOf({ self: true }));
  assert.deepEqual(on.self(), [true, HINT.on]);
  on.reply(SELF, badJson(500, BUSY));
  await on.flip();
  assert.deepEqual([on.self(), on.error()], [[true, HINT.on], BUSY]);

  on.hold(SELF);
  await on.flip();
  on.foot()[0].fire('click');
  await on.release(SELF);
  assert.deepEqual([on.dlg.open, on.toasts()], [false, [`「甲」的开关没存上：${BUSY}`]]);
});

test('老后台没有这个开关、项目没登记过验收命令：弹窗照旧，不出现；登记的都是不加保护的：开关点不了，说清为什么', async () => {
  for (const checks of [DRAFT.checks, checksOf({ names: [] })]) {
    const h = await selfPage(checks);
    assert.deepEqual([h.sw(), h.textOf(h.dlg).includes('让它自己跑测试'), h.foot()[2].disabled], [null, false, false]);
  }
  const h = await selfPage(checksOf({ self: true, open: ['全套测试', '打包看看'] }));
  assert.deepEqual([h.self(), h.sw().disabled], [[false, '登记的测试都是不加保护的，它不能自己跑。'], true]);
  await h.flip();
  assert.deepEqual([h.self()[0], h.ask(), h.posts()], [false, '', []]);
});

test('晚到的请求：读任务、读派活单时换了项目或任务，只认后选的；关掉再打开也不混进旧的', async () => {
  const h = pageHarness();
  h.reply(draftAt('甲', 't5'), okJson({ ...DRAFT, brief: '甲的 t5' }));
  h.reply(draftAt('甲', 't2'), okJson({ ...DRAFT, brief: '甲的 t2' }));
  h.reply(draftAt('乙', 't5'), okJson({ ...DRAFT, brief: '乙的 t5' }));
  await h.open();

  // 甲的任务还没读到就换到乙
  h.hold('/api/projects/甲/tasks');
  await h.openDlg('单挑');
  assert.equal(h.text('.fm-empty', h.dlg), '读取中…');
  await h.choose('乙');
  await h.release('/api/projects/甲/tasks');
  assert.deepEqual(h.texts('.fm-tasks button', h.dlg), ['修登录页 待开始 · 后端大师']);

  // t5 的派活单还没读到就换到 t2
  await h.choose('甲');
  h.hold(draftAt('甲', 't5'));
  await h.task('加个按钮');
  assert.deepEqual([h.text('.fm-empty', h.dlg), h.brief(), h.foot()[2].disabled], ['正在准备派活单…', null, true]);
  await h.task('正在写的');
  await h.release(draftAt('甲', 't5'));
  assert.deepEqual([h.brief().value, h.picked()], ['甲的 t2', '正在写的']);

  // 派活单还没读到就换项目：乙里也有 t5
  h.hold(draftAt('甲', 't5'));
  await h.task('加个按钮');
  await h.choose('乙');
  await h.release(draftAt('甲', 't5'));
  assert.deepEqual([h.brief(), h.picked()], [null, '']);
  await h.task('修登录页');
  assert.equal(h.brief().value, '乙的 t5');

  // 读到一半关掉，再打开
  await h.choose('甲');
  h.hold(draftAt('甲', 't5'));
  await h.task('加个按钮');
  h.foot()[0].fire('click');
  assert.equal(h.dlg.open, false);
  await h.openDlg('单挑');
  await h.release(draftAt('甲', 't5'));
  assert.deepEqual([h.brief(), h.picked(), h.foot()[2].disabled], [null, '', true]);

  // 真浏览器里「关上了」这个消息晚一拍才到：关掉马上又打开的，不能算成又关掉了
  h.dlg.close = () => {
    h.dlg.open = false;
  };
  h.foot()[0].fire('click');
  await h.openDlg('单挑');
  h.dlg.fire('close');
  await h.task('加个按钮');
  assert.equal(h.brief().value, '甲的 t5');
});

test('发出去以后换了项目、关了弹窗：请求还是原来那件，结果说清是哪一件，不动眼前的', async () => {
  const sent = async () => {
    const h = pageHarness();
    await h.open();
    await h.openDlg('单挑');
    await h.task('加个按钮');
    h.brief().value = '改过再发';
    h.hold('/api/runs');
    return h;
  };
  const h = await sent();
  const go = h.foot()[2];
  h.reply('/api/runs', okJson({ id: LIVE.id, job: 'cx-1', notes: [] }));
  go.fire('click');
  await h.choose('乙');
  assert.equal(h.asked(), null, '字已经交上去了，不再问');
  await h.task('修登录页');
  assert.deepEqual([go.textContent, go.disabled, h.tip()], ['开打', true, '刚才那件还在开，等它好了再点。']);
  go.fire('click');
  const reads = h.gets('/api/formations').length;
  await h.release('/api/runs');
  assert.deepEqual(h.posts().map(([u, body]) => [u, body.project, body.task, body.brief]), [['/api/runs', '甲', 't5', '改过再发']]);
  assert.deepEqual([h.dlg.open, h.picked(), h.brief().value, h.said(), go.disabled], [true, '修登录页', DRAFT.brief, '「加个按钮」开打了。', false]);
  assert.equal(h.gets('/api/formations').length, reads + 1, '台上马上重新读');

  for (const [reply, text] of [[okJson({ id: LIVE.id, job: 'cx-1', notes: [] }), '「加个按钮」开打了。'], [badJson(409, '没能开局。'), '「加个按钮」没开成：没能开局。']]) {
    const x = await sent();
    x.reply('/api/runs', reply);
    x.foot()[2].fire('click');
    x.foot()[0].fire('click');
    assert.deepEqual([x.asked(), x.dlg.open], [null, false]);
    await x.release('/api/runs');
    assert.deepEqual(x.toasts(), [text]);
  }
});

// ---------- 舞台下面那一条 ----------
test('走完了有要看的：逐条写出来，没看过改动收不了；看过才能收，带上看的是哪一份；换一局、离开再进来都要重新看', async () => {
  const MUST = '收之前，这几处要你看一眼： 动了测试文件 没有自动验收 看改动 收下 先看一眼改动 不要';
  const h = pageHarness({ runs: [DONE, CLEAN] });
  await h.see(0);
  assert.deepEqual([h.bar(), h.acts()], [MUST, ['看改动', '收下（点不了）', '不要']]);
  assert.equal(h.act('收下').getAttribute('aria-describedby'), 'fmActTip');
  h.act('收下').fire('click');
  await settle();
  assert.deepEqual(h.posts(), []);

  h.act('看改动').fire('click');
  await settle();
  assert.deepEqual([h.$('diffDlg').open, h.gets('/api/jobs')], [true, [DIFF]], '看写的人最后那张单');
  h.$('diffDlg').close();
  assert.equal(h.bar(), '改动看过了，这几处没问题就收下： 动了测试文件 没有自动验收 看改动 收下 不要');
  h.touch();
  await h.tick();
  assert.deepEqual(h.acts(), ['看改动', '收下', '不要'], '页面自己刷新不用重看');

  h.all('.fm-row')[1].fire('click');
  assert.equal(h.bar(), '验收都过了，可以直接收下 看改动 收下 不要');
  h.all('.fm-row')[0].fire('click');
  assert.equal(h.bar(), MUST);
  await h.look();
  assert.equal(h.act('收下').disabled, false);
  h.run("showPage('overview')");
  await h.see(0);
  assert.equal(h.bar(), MUST);

  await h.look();
  h.act('收下').fire('click');
  await settle();
  assert.deepEqual(h.posts(), [[at(DONE, 'adopt'), { seen: TREE }]]);
});

test('先告诉用户自动验收过没过：点名的都过了才说过了；没点名的、有没过的、老的局、后来又变过的都不说', async () => {
  const PASSED = '自动验收过了。收之前，这几处还要你看一眼：';
  const PLAIN = '收之前，这几处要你看一眼：';
  for (const [checks, want] of [[{ passed: 2, total: 2 }, PASSED], [{ passed: 1, total: 2 }, PLAIN], [{ passed: 0, total: 0 }, PLAIN], [undefined, PLAIN]]) {
    const h = pageHarness({ runs: [{ ...DONE, receipt: { ...DONE.receipt, checks } }] });
    await h.see(0);
    assert.equal(h.text('.fm-acts-say'), want, JSON.stringify(checks));
  }
  const h = pageHarness({ runs: [{ ...CLEAN, receipt: { look: [], checks: { passed: 1, total: 1 } } }] });
  await h.see(0);
  assert.equal(h.text('.fm-acts-say'), '验收都过了，可以直接收下');
  h.reply(at(CLEAN, 'adopt'), badJson(409, '改动后来又变过，先看一眼改动再收。', { look: ['改动后来又变过'] }));
  h.act('收下').fire('click');
  await settle();
  assert.equal(h.text('.fm-acts-say'), PLAIN, '过的是变之前的那份');
});

test('各写一份的：看的、收的是挑中的那份，先说一声没选中的会一起清掉；还没挑就停了的，给看有改动的那份', async () => {
  const h = pageHarness({ runs: [RACED] });
  await h.see(0);
  assert.equal(h.bar(), '验收都过了，可以直接收下 看改动 收下 不要 收下以后，没选中的那份会一起清掉。');
  h.act('看改动').fire('click');
  await settle();
  assert.deepEqual(h.gets('/api/jobs'), ['/api/jobs/cx-1/diff']);

  const cut = { ...RACED, status: 'stopped', reason: '你停掉了这一局', picked: null, steps: [racer(1, 'writer', 'cx-1'), racer(2, 'writer2', 'cx-3'), { ...step(3, 'reviewer', null, 'planned'), do: 'pick' }] };
  const none = JOBS.map((j) => ({ ...j, changes: [] }));
  const left = pageHarness({ runs: [cut], jobs: [JOBS[0], none[1]] });
  await left.see(0);
  assert.deepEqual(left.acts(), ['看改动', '不要'], '最后那份是空的，前面那份还有');
  left.act('看改动').fire('click');
  await settle();
  assert.deepEqual(left.gets('/api/jobs'), ['/api/jobs/cx-1/diff']);
  const empty = pageHarness({ runs: [cut], jobs: none });
  await empty.see(0);
  assert.deepEqual(empty.acts(), ['再开一局']);
});

test('图纸在等你点头：这一条不放按钮，要点的都在图纸下面；别的窗口先点过了，说一声', async () => {
  const run = {
    ...LIVE, id: 'run-1222-100000-cd90', formation: '图纸', seats: { reader: { role: '审查官' }, writer: { role: '后端大师' } },
    plan: [act(1, 'plan', ['reader']), act(2, 'ok'), act(3, 'write', ['writer'])],
    steps: [step(1, 'reader', 'cc-2', 'done'), { step: 2, do: 'ok', state: 'planned' }, { ...step(3, 'writer', null, 'planned'), do: 'write' }], waiting: { step: 2, text: '多一个按钮' },
  };
  const h = pageHarness({ runs: [run] });
  await h.open();
  assert.deepEqual([h.bar(), h.acts(), h.texts('.run-ask button')], ['图纸在上面，等你一句话。', [], ['照这个做', '补一句再做', '不做了']]);
  const GONE = '这一局已经不在等你了。';
  h.reply(at(run, 'answer'), badJson(409, GONE));
  h.button('照这个做').fire('click');
  h.button('照这个做')?.fire('click');
  await settle();
  assert.deepEqual([h.posts(), h.toasts(), h.text('.run-ask .form-error')], [[[at(run, 'answer'), { go: true, note: '', step: 2 }]], [GONE], GONE], '连点只发一次');
});

test('没读到改动、没等读完就关了、没有改动可看的，都不算看过', async () => {
  const h = pageHarness({ runs: [DONE] });
  await h.see(0);
  h.reply(DIFF, badJson(500, '没读到改动。过一会儿再试。'), okJson({ diff: '（没有可看的改动）' }), okJson({ diff: '+ 一行', tree: TREE }));
  for (const said of ['没读到改动。过一会儿再试。', '（没有可看的改动）']) {
    h.act('看改动').fire('click');
    await settle();
    assert.ok(h.textOf(h.$('diffBody')).includes(said), said);
    h.$('diffDlg').close();
    assert.equal(h.acts()[1], '收下（点不了）', said);
  }

  h.hold(DIFF);
  h.act('看改动').fire('click');
  await settle();
  h.$('diffDlg').close();
  await h.release(DIFF);
  assert.equal(h.acts()[1], '收下（点不了）');

  await h.look();
  assert.equal(h.acts()[1], '收下');
});

test('验收都过了直接收：连点只发一次，过程中写「正在收…」；收下以后只写一句结果，读回来的旧数据盖不掉它', async () => {
  const url = at(CLEAN, 'adopt');
  const said = '改动已经合进项目。任务标成了完成。';
  const h = pageHarness({ runs: [CLEAN] });
  await h.see(0);
  h.reply(url, okJson({ ok: true, message: said }));
  h.hold(url);
  h.act('收下').focus();
  h.act('收下').fire('click');
  h.act('正在收…').fire('click');
  await settle();
  assert.deepEqual(h.acts(), ['看改动（点不了）', '正在收…（在做）', '不要（点不了）']);
  assert.equal(h.doc.activeElement, h.act('正在收…'), '键盘焦点还在这个按钮上');
  const reads = h.gets('/api/formations').length;
  await h.release(url);
  assert.deepEqual([h.posts(), h.bar(), h.acts()], [[[url, {}]], `${said} 再开一局`, ['再开一局']]);
  assert.equal(h.doc.activeElement, h.page.querySelector('.fm-acts-say'), '按钮没了，焦点落在结果上');
  assert.deepEqual([h.gets('/api/formations').length, h.went()], [reads + 1, ['刷新']]);
  h.touch();
  await h.tick();
  assert.equal(h.bar(), `${said} 再开一局`, '这几次读回来的还没写收下了');
});

test('在别处收下、不要了的：外派记录一变就重新读，只写一句结果', async () => {
  for (const [outcome, say] of [['adopted', '已经收下了，改动在项目里。'], ['discarded', '已经不要了，改动清掉了。']]) {
    const h = pageHarness({ runs: [DONE] });
    await h.see(0);
    h.runs({ ...DONE, outcome });
    h.run(`S.jobs = S.jobs.map((j) => ({ ...j, outcome: '${outcome}' }))`);
    await h.tick();
    assert.deepEqual([h.bar(), h.acts()], [`${say} 再开一局`, ['再开一局']]);
  }
});

test('不要：先问一句，写明是哪件任务；不答应什么都不动；答应了清掉，只写一句结果', async () => {
  const url = at(DONE, 'discard');
  const h = pageHarness({ runs: [DONE] });
  await h.see(0);
  h.reply(url, okJson({ ok: true, message: '这一局的改动清掉了，项目没动。' }));
  h.act('不要').fire('click');
  h.act('不要').fire('click');
  assert.deepEqual(h.asked(), ['不要这一局的改动？', '任务：加个按钮\n改动会丢掉，找不回来，任务还在。', '不要了']);
  await h.answer(false);
  assert.deepEqual([h.asked(), h.posts()], [null, []]);

  h.hold(url);
  h.act('不要').fire('click');
  await h.answer(true);
  assert.deepEqual(h.acts(), ['看改动（点不了）', '收下（点不了）', '正在清…（在做）']);
  h.act('正在清…').fire('click');
  await h.release(url);
  assert.deepEqual([h.posts(), h.bar(), h.acts()], [[[url, null]], '这一局的改动清掉了，项目没动。 再开一局', ['再开一局']]);

  // 任务删掉了、没挂任务的，写是哪个项目
  const none = pageHarness({ runs: [{ ...DONE, taskTitle: null }] });
  await none.see(0);
  none.act('不要').fire('click');
  assert.equal(none.asked()[1], '项目：甲\n改动会丢掉，找不回来，任务还在。');
});

test('没收成：原样写后台说的原因，按钮能再点；说还要看的就重新看，说已经处理过的照它显示', async () => {
  const url = at(CLEAN, 'adopt');
  const error = () => h.text('.fm-acts .form-error');
  const h = pageHarness({ runs: [CLEAN] });
  await h.see(0);
  const adopt = async (reply) => {
    h.reply(url, reply);
    h.act('收下').fire('click');
    await settle();
  };
  const BUSY = '有别的对话正在往这个项目里合改动，等了一会儿还没轮到，过一会儿再试。';
  await adopt(badJson(409, BUSY));
  assert.deepEqual([error(), h.acts()], [BUSY, ['看改动', '收下', '不要']]);

  const CHANGED = '改动后来又变过，先看一眼改动再收。';
  await adopt(badJson(409, CHANGED, { look: ['改动后来又变过'] }));
  assert.equal(h.bar(), `收之前，这几处要你看一眼： 改动后来又变过 看改动 收下 先看一眼改动 不要 ${CHANGED}`);
  assert.deepEqual(h.acts(), ['看改动', '收下（点不了）', '不要']);
  await h.look();
  assert.deepEqual([error(), h.acts()], ['', ['看改动', '收下', '不要']]);

  await adopt(badJson(409, '这一局已经不要了，改动清掉了。', { outcome: 'discarded' }));
  assert.deepEqual(h.posts().map(([, body]) => body), [{}, {}, { seen: TREE }]);
  assert.deepEqual([h.bar(), h.acts()], ['这一局已经不要了，改动清掉了。 再开一局', ['再开一局']]);
});

test('再开一局：在跑的、处理完的点一下就是「开打」弹窗；总开关关了就没有', async () => {
  for (const run of [LIVE, { ...DONE, outcome: 'adopted' }]) {
    const h = pageHarness({ runs: [run] });
    await h.see(0);
    h.act('再开一局').fire('click');
    await settle();
    assert.equal(h.dlg.open, true);
    assert.match(h.textOf(h.dlg), /^按「写审改」开打 /);
  }
  const off = pageHarness({ runs: [LIVE] });
  off.state.data = { ...off.state.data, enabled: false };
  await off.see(0);
  assert.deepEqual(off.acts(), ['停下']);
});

test('停下：先问一句，写明是哪件任务，答应了才停；停的过程中写「正在停」，点不动；停好了给看改动、不要', async () => {
  const url = at(LIVE, 'stop');
  const FAILED = '后台出了点问题，没做成。过一会儿再试。';
  const h = pageHarness({ runs: [LIVE] });
  await h.open();
  assert.equal(h.bar(), '停下 再开一局 正在跑，走完了在这里收。');
  h.act('停下').fire('click');
  h.act('停下').fire('click');
  assert.deepEqual(h.asked(), ['停下这一局？', '任务：加个按钮\n已经写好的会留着，这一局不会接着走。', '停下']);
  await h.answer(false);
  assert.deepEqual([h.asked(), h.posts(), h.acts()], [null, [], ['停下', '再开一局']]);

  h.reply(url, badJson(500, FAILED), okJson({ ok: true, message: '正在停，收好尾就停下' }));
  h.act('停下').fire('click');
  await h.answer(true);
  assert.deepEqual([h.text('.fm-acts .form-error'), h.acts()], [FAILED, ['停下', '再开一局']]);

  h.hold(url);
  h.act('停下').fire('click');
  await h.answer(true);
  assert.deepEqual(h.acts(), ['正在停…（在做）', '再开一局']);
  h.act('正在停…').fire('click');
  assert.equal(h.asked(), null);
  await h.release(url);
  assert.deepEqual([h.bar(), h.posts()], ['正在停… 再开一局 正在停，收好尾就停下', [[url, null], [url, null]]]);

  h.runs({ ...LIVE, status: 'stopped', reason: '你停掉了这一局' });
  await h.tick();
  assert.equal(h.bar(), '没走完，写好的还留着。 看改动 不要 想接着做，跟项目经理说一声。');

  // 刷新过、在别的窗口点的停：后台已经写了原因，也认得出
  const other = pageHarness({ runs: [{ ...LIVE, reason: '你停掉了这一局' }] });
  await other.open();
  assert.deepEqual([other.bar(), other.acts()], ['正在停… 再开一局 正在停，收好尾就停下', ['正在停…（在做）', '再开一局']]);

  // 没停成，它自己走完了：停的时候报的错不再挂着
  const late = pageHarness({ runs: [LIVE] });
  await late.open();
  late.reply(url, badJson(500, FAILED));
  late.act('停下').fire('click');
  await late.answer(true);
  late.runs({ ...CLEAN, id: LIVE.id });
  await late.tick();
  assert.equal(late.bar(), '验收都过了，可以直接收下 看改动 收下 不要');
});

test('正在读的时候动了手：读到的那份可能是动手之前的，读完马上再读一次', async () => {
  const h = pageHarness({ runs: [LIVE] });
  await h.open();
  h.hold('/api/formations');
  await h.tick();
  const reads = h.gets('/api/formations').length;
  h.act('停下').fire('click');
  await h.answer(true);
  assert.equal(h.gets('/api/formations').length, reads, '上一次还没读完');
  h.runs({ ...LIVE, status: 'stopped', reason: '你停掉了这一局' });
  await h.release('/api/formations');
  assert.equal(h.gets('/api/formations').length, reads + 1);
  assert.match(h.bar(), /^没走完，写好的还留着。 /);
});

test('停在半路、已停止：下面只说能做什么，有改动的能看、能不要，没留下改动的再开一局；停在哪、为什么由舞台说，整页只说一遍', async () => {
  const TAIL = '想接着做，跟项目经理说一声。';
  const LEFT = `没走完，写好的还留着。 看改动 不要 ${TAIL}`;
  const NONE = `没走完，也没留下改动。 再开一局 ${TAIL}`;
  const bar = async (run, jobs) => {
    const h = pageHarness({ runs: [run], jobs });
    await h.see(0);
    return h.bar();
  };
  assert.equal(await bar(STUCK), LEFT);
  assert.equal(await bar({ ...DONE, status: 'blocked', reason: '到花费上限' }), LEFT, '几步都走完了，停在收尾');
  assert.equal(await bar(STUCK, []), LEFT, '页面手上没有那张单：看不准就当有');

  const mine = { ...STUCK, status: 'stopped', reason: '你停掉了这一局' };
  // 第 3 步排着队就停了，第 1 步写的还在
  assert.equal(await bar({ ...mine, steps: [...DONE.steps.slice(0, 2), step(3, 'writer', 'cx-3', 'failed')] }, [JOBS[0], { id: 'cx-3', kind: 'codex', status: 'stopped' }]), LEFT);
  const first = (last) => ({ ...mine, steps: [step(1, 'writer', last, 'failed'), step(2, 'reviewer', null, 'planned'), step(3, 'writer', null, 'planned')] });
  assert.equal(await bar(first(null)), NONE, '没派出去过');
  assert.equal(await bar(first('cx-1'), [{ id: 'cx-1', kind: 'codex', status: 'stopped' }]), NONE, '排着队就停了');
  assert.equal(await bar(first('cx-1'), [{ ...JOBS[0], changes: [] }]), NONE, '看过了，什么都没改');

  // 循环停下来时副本里换回了最好的那一轮：最后一轮什么都没改，也还有改动
  const jobs = [JOBS[0], { ...JOBS[1], changes: [] }];
  for (const [best, want] of [[true, LEFT], [undefined, NONE]]) {
    assert.equal(await bar({ ...STUCK, formation: '循环', steps: [{ ...step(1, 'writer', 'cx-1', 'done'), best }, step(2, 'writer', 'cx-3', 'done')] }, jobs), want);
  }

  const h = pageHarness({ runs: [{ ...mine, steps: [LIVE.steps[0], { ...STUCK.steps[1], note: mine.reason }, LIVE.steps[2]] }] });
  await h.see(0);
  assert.deepEqual([h.text('.fm-where'), h.text('.run-why'), h.textOf(h.page).split(mine.reason).length - 1],
    ['停在第 2 步，共 3 步 项目：甲 任务： 加个按钮', '原因： 你停掉了这一局', 1]);
});

test('动手的时候别的局开跑了，台上还是这一局；已经去看别的局了，结果用提示条说', async () => {
  const done = { ...CLEAN, id: LIVE.id };
  const other = { ...LIVE, id: 'run-1222-170000-zz99', taskTitle: '另一件' };
  const h = pageHarness({ runs: [LIVE] });
  await h.open();
  h.runs(done);
  await h.tick();
  assert.deepEqual(h.acts(), ['看改动', '收下', '不要'], '走完了先留在台上');
  h.reply(at(done, 'adopt'), okJson({ ok: true, message: '改动已经合进项目。' }));
  h.hold(at(done, 'adopt'));
  h.act('收下').fire('click');
  h.runs(other, done);
  h.touch();
  await h.tick();
  assert.equal(h.acts()[1], '正在收…（在做）');

  h.all('.fm-row')[0].fire('click');
  await h.release(at(done, 'adopt'));
  assert.deepEqual([h.bar(), h.toasts()], ['停下 再开一局 正在跑，走完了在这里收。', ['改动已经合进项目。']]);
  h.all('.fm-row')[1].fire('click');
  assert.equal(h.bar(), '改动已经合进项目。 再开一局');
});

test('从任务面板点过来：台上直接是那一局，太早、不在最近几局里的也行，照样能收；点一下阵型卡就回去', async () => {
  const old = { ...CLEAN, id: 'run-1201-090000-aa11', project: '乙', taskTitle: '修登录页' };
  const h = pageHarness({ runs: [CLEAN] });
  h.run(`views.formations.show(${JSON.stringify(old)})`);
  await settle();
  const where = '共 3 步 项目：乙 任务： 修登录页';
  assert.deepEqual([h.run('page'), h.on(), h.text('.fm-where'), h.acts()], ['formations', '写审改', where, ['看改动', '收下', '不要']]);
  assert.equal(h.all('.fm-row')[0].getAttribute('aria-pressed'), 'false');
  h.touch();
  await h.tick();
  assert.equal(h.text('.fm-where'), where, '刷新也不跳走');
  h.act('收下').fire('click');
  await settle();
  assert.deepEqual([h.posts(), h.bar()], [[[at(old, 'adopt'), {}]], '已经收下了，改动在项目里。 再开一局']);

  // 列表里有的，以刚读到的为准
  h.runs(LIVE);
  h.run(`views.formations.show(${JSON.stringify({ ...LIVE, status: 'done' })})`);
  await settle();
  assert.equal(h.bar(), '停下 再开一局 正在跑，走完了在这里收。');
  h.card('单挑').fire('click');
  assert.equal(h.bar(), '开打 挑一件任务，按「单挑」跑，走完你来收。');
});

test('只用键盘：弹窗开着时下面重画过，关掉以后焦点回到「开打」；看完改动回到「看改动」', async () => {
  const h = pageHarness({ runs: [DONE] });
  // 真浏览器关弹窗时，原来的按钮已经不在了，焦点就落到整页上
  const lost = () => {
    h.doc.activeElement = h.doc.body;
  };
  await h.open();
  await h.openDlg('单挑');
  const open = h.act('开打');
  h.state.data = { ...h.state.data, formations: [{ ...DATA.formations[0], line: '换了个说法。' }, DATA.formations[1]] };
  h.touch();
  await h.tick();
  assert.notStrictEqual(h.act('开打'), open);
  lost();
  h.foot()[0].fire('click');
  assert.equal(h.doc.activeElement, h.act('开打'));

  h.all('.fm-row')[0].fire('click');
  const look = h.act('看改动');
  look.fire('click');
  await settle();
  assert.notStrictEqual(h.act('看改动'), look);
  lost();
  h.$('diffDlg').close();
  assert.equal(h.doc.activeElement, h.act('看改动'));
});

// ---------- 都要守的 ----------
test('任务名、原因、派活单、后台的话里有尖括号：原样当文字放，不变成页面元素', async () => {
  const bad = '<img src=x onerror=alert(1)><script>alert(2)</script>';
  const h = pageHarness({ runs: [{ ...DONE, receipt: { look: [bad] } }, { ...STUCK, reason: bad }] });
  h.reply('/api/projects/甲/tasks', okJson({ tasks: [{ id: 't5', title: bad, status: 'todo', who: 'backend' }] }));
  h.reply('/api/runs', badJson(409, bad));
  h.reply(at(DONE, 'discard'), badJson(409, bad));
  h.state.draft = { ...DRAFT, why: bad, brief: bad, seats: [seat('writer', bad, 'write', { ...FRONT, name: bad }, { note: bad }), DRAFT.seats[1]], checks: { auto: true, names: [bad] } };
  await h.open();
  await h.openDlg('写审改');
  await h.task(bad);
  h.foot()[2].fire('click');
  await settle();
  assert.equal(h.brief().value, bad);
  for (const sel of ['.fm-tasks button', '.fm-seats b', '.fm-seats small', '.deps label', '.warn', '[role="alert"]']) assert.ok(h.text(sel, h.dlg).includes(bad), sel);
  h.foot()[0].fire('click');

  h.all('.fm-row')[0].fire('click');
  h.act('不要').fire('click');
  await h.answer(true);
  assert.equal(h.bar().split(bad).length - 1, 2, '要看的那一条，和没清成的原因');
  h.all('.fm-row')[1].fire('click');
  assert.ok(h.text('.run-why').includes(bad));
  const made = [...h.page.all(), ...h.dlg.all()].filter((el) => el.tagName === 'SCRIPT' || (el.tagName === 'IMG' && !el.src?.startsWith('/avatars/')));
  assert.deepEqual(made, []);
});

test('页面上不出现英文状态名、局号、命令和本机路径', async () => {
  const h = pageHarness();
  await h.open();
  await h.openDlg('写审改');
  await h.task('加个按钮');
  assert.doesNotMatch(h.textOf(h.dlg).replaceAll('Claude Code', ''), /[a-z]/i);
  for (const run of [LIVE, DONE, CLEAN, STUCK, { ...STUCK, status: 'stopped' }, { ...DONE, outcome: 'adopted' }, { ...DONE, outcome: 'discarded' }, RACED]) {
    const x = pageHarness({ runs: [run] });
    await x.see(0);
    assert.ok(x.bar());
    assert.doesNotMatch(x.bar(), /[a-z]/i, `${run.status} ${run.outcome}`);
  }
  // 认不出的状态：不写字，也不留一个空框
  const odd = pageHarness({ runs: [{ ...LIVE, status: 'odd' }] });
  await odd.see(0);
  assert.deepEqual([odd.bar(), odd.page.querySelector('.fm-acts').hidden], ['', true]);
});

test('骨架和写法：脚本排在它用到的几个后面；字都当文字放，不另起定时器', () => {
  const html = read('index.html');
  assert.match(html, /<dialog id="formationDlg" class="glass-dlg fm-dlg" aria-labelledby="fmDlgTitle">/);
  const order = ['app', 'monitor', 'runs', 'formation-open', 'formations'].map((f) => html.indexOf(`<script src="/${f}.js">`));
  assert.ok(order.every((i, n) => i > (order[n - 1] ?? 0)));
  const js = read('formation-open.js').replace(/^\s*\/\/.*$/gm, '');
  assert.doesNotMatch(js, /innerHTML|outerHTML|insertAdjacentHTML|setInterval|setTimeout/);
});
