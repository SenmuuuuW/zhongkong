// 「比一比」（app/public/formation-match.js）：成绩单、开比的弹窗、存成图片、最近几局合成一行、「挂一套外面的」。
// 页面用假测试台（test/page-harness.mjs），数据照 /api/matches、/api/packs 的格式编。谁赢了是后台算的，这里只看页面照着显示没有。
import test from 'node:test';
import assert from 'node:assert/strict';
import { badJson, createHarness, okJson, read, settle } from './page-harness.mjs';

const NOW_MS = Date.parse('2026-12-24T08:20:00.000Z');
const PROJECT = '记账小本';
const TASK = '读得懂各种写法的金额';
const TREE = '4b825dc642cb6eb9a060e54bf8d69288fbee4904';
const ID = 'match-1224-100000-ab12';
const ROLES = [
  { id: 'pm', name: '项目经理', engine: 'claude', mode: 'self', main: true },
  { id: 'backend', name: '后端大师', engine: 'claude', mode: 'write' },
  { id: 'reviewer', name: '审查官', engine: 'claude', mode: 'review' },
];
const BACK = { role: 'backend', name: '后端大师', engine: 'claude', model: 'claude-opus-5-6', queued: false };
const REVIEW = { role: 'reviewer', name: '审查官', engine: 'claude', model: 'claude-opus-5-6', queued: false };
const seat = (key, name, does, cast) => ({ key, name, does, clones: false, prefer: null, differs: null, cast, note: '' });
const act = (n, what, seats = [], more = {}) => ({ n, do: what, seats, say: '', ...more });
const plan = (name, line, steps, more = {}) => ({
  v: 1, name, hard: '难处', line, use: '用在这种活', avoid: '别用在那种活', gain: '好在这里', proof: { text: '没比过', url: null }, kind: '及格线', from: { text: '自己写的', url: null },
  seats: [seat('writer', '甲', 'write', BACK), seat('reviewer', '乙', 'review', REVIEW)], steps, stops: { lines: [] }, mine: false, blocked: '', external: null, ...more,
});
const PACK = plan('superpowers', '一个 AI 带着 superpowers 那一套写。', [act(1, 'write', ['writer'])], {
  mine: true, kind: '外置 harness', external: { name: 'superpowers', version: '5.1.0', skills: 14, agents: 0, from: 'https://github.com/obra/superpowers' },
});
const DATA = {
  enabled: true,
  formations: [
    plan('单挑', '一个 AI 从头做到尾。', [act(1, 'write', ['writer'])]),
    plan('写审改', '一个写，换个人审，再改。', [act(1, 'write', ['writer']), act(2, 'review', ['reviewer']), act(3, 'fix', ['writer'])]),
    plan('循环', '写完就验，没过再来。', [act(1, 'write', ['writer']), act(2, 'check', [], { to: 1 })]),
  ],
  broken: [], seats: { writer: BACK, reviewer: REVIEW }, runs: [], totals: { 单挑: { done: 6, avgFresh: 71000 } },
};
const DRAFT = {
  ok: true, why: '', brief: '读得懂金额\n\n三十二块五也算', maxTokens: 3000000, checks: { auto: true, names: ['测试'] },
  same: { role: '后端大师', engine: 'claude', model: 'claude-opus-5-6' },
  sides: [{ key: 'a', formation: '单挑', seats: [], runs: 6, avgFresh: 71000, blocked: '' }, { key: 'b', formation: '写审改', seats: [], runs: 3, avgFresh: 152000, blocked: '' }],
  estimate: 223000,
};
const side = (key, formation, more = {}) => ({
  key, formation, runId: `run-${key}`, external: null, state: 'done', note: '', step: null, checks: { passed: 3, total: 3 }, mustFix: 0, said: '',
  ...(key === 'a' ? { fresh: 73000, ms: 78000, files: { count: 2, add: 41, del: 6 } } : { fresh: 168000, ms: 260000, files: { count: 3, add: 60, del: 9 } }),
  unmetered: 0, jobId: `cx-${key}`, look: [], ...more,
});
const CHEAPER = { winner: 'a', kind: 'cheaper', title: '这件活，单挑就够了', detail: '两份都做对了，写审改花了 2.3 倍的钱，没多换来什么。' };
const match = (more = {}) => ({
  id: ID, status: 'done', reason: '', project: PROJECT, taskId: 't5', taskTitle: TASK, started: '2026-12-24T08:00:00.000Z', ended: '2026-12-24T08:10:00.000Z', maxTokens: 3000000,
  same: { role: '后端大师', engine: 'claude', model: 'claude-opus-5-6', checks: ['测试'] },
  sides: [side('a', '单挑'), side('b', '写审改')], judge: { state: 'done', note: '' }, verdict: CHEAPER, outcome: null, adopted: null, ...more,
});
const LIVE = match({
  status: 'running', ended: null, verdict: null, judge: { state: 'todo', note: '' },
  sides: [
    side('a', '单挑', { checks: null, mustFix: null, files: null }),
    side('b', '写审改', { state: 'running', step: { n: 2, total: 3, do: 'review' }, checks: null, mustFix: null, files: null, jobId: null }),
  ],
});
const RECORD = { project: PROJECT, a: '单挑', b: '写审改', played: 4, aBetter: 3, bBetter: 1, same: 0, costTimes: 2.1, last: ['a', 'a', 'a', 'b'] };
const step = (n, who, last, state) => ({ step: n, do: who === 'reviewer' ? 'review' : n > 1 ? 'fix' : 'write', seat: who, jobId: last, last, state, note: null, engine: last ? 'claude' : null, cover: false });
const run = (id, formation, more = {}) => ({
  id, project: PROJECT, taskId: 't5', taskTitle: TASK, formation, status: 'done', reason: null, outcome: null, started: '2026-12-24T08:00:00.000Z', ended: null, maxTokens: 3000000, checks: [],
  seats: { writer: { role: '后端大师' }, reviewer: { role: '审查官' } }, steps: [step(1, 'writer', 'cx-1', 'done')],
  cost: { fresh: 73000, cached: 0, jobs: 1, running: 0, unmetered: 0, byStep: [] }, receipt: { look: [] }, ...more,
});

// 每个地址回什么用 reply 定，最后一个一直用。text 把空白都去掉再比：页面上一句话常拆成几段加粗
function pageHarness({ matches = [], record = [], runs = [] } = {}) {
  const calls = [];
  const replies = new Map();
  const state = { matches, record, data: { ...DATA, runs }, draft: DRAFT };
  const copy = (v) => JSON.parse(JSON.stringify(v));
  function answer(method, u) {
    const list = replies.get(u);
    if (list) return list.length > 1 ? list.shift() : list[0];
    if (method === 'POST') return okJson({});
    if (u === '/api/formations') return okJson(copy(state.data));
    if (u === '/api/matches') return state.matches ? okJson(copy({ enabled: true, matches: state.matches, record: state.record })) : badJson(404, '没有这个接口');
    if (u.startsWith('/api/matches/draft?')) return okJson(copy(state.draft));
    if (u.endsWith('/diff')) return okJson({ diff: '+ 加了一行', tree: TREE });
    return okJson({ tasks: [{ id: 't5', title: TASK, status: 'todo', who: 'backend' }] });
  }
  const h = createHarness({
    files: ['app.js', 'monitor.js', 'diff-view.js', 'runs.js', 'formation-open.js', 'formation-match.js', 'formation-add.js', 'formations.js'],
    fetchImpl: async (url, { method = 'GET', body } = {}) => {
      const u = decodeURIComponent(String(url));
      calls.push([method, u, body ? JSON.parse(body) : null]);
      return answer(method, u);
    },
  });
  h.run(`
    globalThis.clock = ${NOW_MS};
    Date.now = () => clock;
    S.roles = ${JSON.stringify(ROLES)};
    S.projects = ${JSON.stringify([{ name: PROJECT, state: 'idle', dir: '/tmp/x' }])};
    S.jobs = [];
    current = ${JSON.stringify(PROJECT)};
    refresh = () => {};
  `);
  const page = h.$('fmBody');
  const all = (sel, root = page) => root.querySelectorAll(sel);
  const tight = (el) => h.textOf(el).replace(/\s+/g, '');
  return Object.assign(h, {
    state, page, all, tight,
    dlg: h.$('formationMatchDlg'),
    add: h.$('formationAddDlg'),
    sheet: () => page.querySelector('.vs'),
    text: (sel, root = page) => tight(root.querySelector(sel)),
    texts: (sel, root = page) => all(sel, root).map(tight),
    button: (text, root = page) => all('button', root).find((b) => tight(b) === text.replace(/\s+/g, '')),
    acts: () => all('.vs-acts button').map((b) => b.textContent),
    names: () => all('.vs-mid').map((el) => el.textContent).filter(Boolean),
    cells: (i) => all(i ? '.vs-cell.is-b' : '.vs-cell.is-a').map(tight),
    reply: (u, ...list) => replies.set(u, list),
    posts: () => calls.filter(([method]) => method === 'POST').map(([, u, body]) => [u, body]),
    gets: (start) => calls.filter(([method, u]) => method === 'GET' && u.startsWith(start)).map(([, u]) => u),
    toasts: () => h.$('toasts').children.map(h.textOf),
    open: async () => {
      h.$('formationsBtn').fire('click');
      await settle();
    },
    // 右上角「比一比」先叫你单挑，从那里点到「两种一起开」
    both: async () => {
      h.$('fmMatchBtn').fire('click');
      await settle();
      await h.press('等不及，两种一起开', h.dlg);
    },
    // 又刷新一次，数据换了；没有在比的时候，页面觉得有变化才会重新读
    tick: async (list = state.matches) => {
      state.matches = list;
      h.run("clock += 6000; S.rolesVersion = (S.rolesVersion || '') + '改'; views.formations.update()");
      await settle();
    },
    // 打开这一页，把最近几局里的第一行放上台
    see: async () => {
      await h.open();
      all('.fm-row')[0].fire('click');
    },
    press: async (text, root) => {
      const btn = h.button(text, root);
      assert.ok(btn, `没有「${text}」这个按钮`);
      btn.fire('click');
      await settle();
    },
    answer: async (yes) => {
      const d = h.$('confirmDlg');
      assert.equal(d.open, true, '应该正在问');
      d.returnValue = yes ? 'yes' : '';
      d.close();
      await settle();
    },
  });
}
// 两边都没有的那几样
const BARE = { checks: null, mustFix: null, files: null };

// ---------- 成绩单 ----------
test('每一种结果：大字和那句解释照后台给的写，金色只给赢的那边，赢的按钮放前面；没有赢家时两个按钮一样重', async () => {
  const h = pageHarness({ matches: [match()] });
  await h.see();
  const A = ['看改动，收下单挑这份', '看写审改那份', '存成图片', '都不要'];
  const B = ['看改动，收下写审改这份', '看单挑那份', '存成图片', '都不要'];
  const NONE = ['看单挑那份', '看写审改那份', '存成图片', '都不要'];
  for (const [winner, kind, title, detail, acts] of [
    ['a', 'cheaper', CHEAPER.title, CHEAPER.detail, A],
    ['b', 'only', '只有写审改做成了', '单挑写到一半停了。', B],
    ['b', 'checks', '写审改值这个钱', '花了单挑 2.3 倍的钱，但它多过了 1 条验收。', B],
    ['b', 'mustFix', '写审改又好又省', '单挑漏了 2 处会出错的地方，它没漏。', B],
    ['a', 'judge', '单挑又好又省', '裁判说它更好懂。', A],
    [null, 'even', '这件活，两种都行', '两份都做对了，花的钱也差不多。', NONE],
    [null, 'unclear', '没分出高下，你来看', '裁判的话没认出来。', NONE],
    [null, 'none', '两种都没做成', '两边都没改出东西。', NONE],
  ]) {
    await h.tick([match({ verdict: { winner, kind, title, detail } })]);
    const tight = (s) => s.replace(/\s+/g, '');
    assert.deepEqual([h.text('.vs-say'), h.text('.vs-sub'), h.acts()], [tight(title), tight(detail), acts], kind);
    assert.deepEqual(h.texts('.vs-side.is-win .vs-name'), winner ? [winner === 'a' ? '单挑赢了' : '写审改赢了'] : [], kind);
    assert.equal(h.all('.vs-acts .primary').length, winner ? 1 : 0, kind);
  }
  assert.equal(h.page.querySelector('.fm-stage').hidden, true, '占的是舞台的位置');
  assert.equal(h.page.querySelector('.fm-acts').hidden, true);
});

test('五行对照：横杠按大的那边算满格，漏了的红、没漏的绿；没有的那行整行不显示，裁判没说话就没有那一块', async () => {
  const h = pageHarness({ matches: [match({ sides: [side('a', '单挑', { mustFix: 2, faults: ['写「圆」会记成 0', '空行会停下'], said: '漏了「圆」。' }), side('b', '写审改', { said: '都认出来了。' })] })] });
  await h.see();
  assert.deepEqual(h.names(), ['验收过了', '会出错的地方', '花了多少', '用了多久', '动了多少']);
  assert.deepEqual([h.cells(0), h.cells(1)], [['3/3', '2处', '7.3万', '1分18秒', '改了2个文件'], ['3/3', '0处', '16.8万', '4分20秒', '改了3个文件']]);
  assert.deepEqual(h.all('.vs-bar').map((el) => el.style['--vs-w']), ['0.435', '1.000', '0.300', '1.000']);
  assert.deepEqual([h.texts('b.is-bad'), h.texts('b.is-ok')], [['2处'], ['3/3', '3/3', '0处']]);
  assert.deepEqual(h.texts('.vs-way'), ['一个人写', '写换个人审改']);
  assert.equal(h.text('.vs-judge'), '裁判怎么说裁判不知道哪份是谁做的单挑漏了「圆」。写「圆」会记成0空行会停下写审改都认出来了。');
  assert.equal(h.all('.vs-judge ul').length, 1, '没有会出错的地方就不列');
  assert.equal(h.text('.vs-top'), `${TASK}${PROJECT}同一个起点、同一份派活单、都是ClaudeCode，只有阵型不同`);

  await h.tick([match({ sides: [side('a', '单挑', BARE), side('b', '写审改', { ...BARE, unmetered: 1 })] })]);
  assert.deepEqual([h.names(), h.cells(1)], [['花了多少', '用了多久'], ['16.8万（没算全）', '4分20秒']]);
  assert.equal(h.page.querySelector('.vs-judge'), null);
});

test('自己跑了几次测试：跟在「验收过了」下面，一次没跑写「没跑」，不标颜色、不画条；这一场没有按钮的，没有这一行', async () => {
  const ROW = '自己跑了几次测试';
  const sheet = async (a, b) => {
    const h = pageHarness({ matches: [match({ sides: [side('a', '单挑', { tries: a }), side('b', '写审改', { tries: b })] })] });
    await h.see();
    return h;
  };
  const h = await sheet(3, 0);
  assert.deepEqual([h.names().indexOf(ROW), h.cells(0)[1], h.cells(1)[1]], [1, '3次', '没跑']);
  for (const el of [h.all('.vs-cell.is-a')[1], h.all('.vs-cell.is-b')[1]]) assert.equal(h.all('.is-ok, .is-bad, .vs-bar', el).length, 0);
  for (const none of [null, undefined]) assert.equal((await sheet(none, none)).names().includes(ROW), false, `${none}`);
});

test('没做成的那边：写原因，数字灰掉；没留下改动的没有「看」的按钮', async () => {
  const h = pageHarness({ matches: [match({
    verdict: { winner: 'b', kind: 'only', title: '只有写审改做成了', detail: '单挑写到一半停了。' },
    sides: [side('a', '单挑', { ...BARE, state: 'failed', note: '花到上限停的', jobId: null }), side('b', '写审改', { mustFix: null })],
  })] });
  await h.see();
  assert.equal(h.text('.vs-side.is-a .vs-state'), '花到上限停的');
  assert.equal(h.all('.vs-cell.is-a').every((el) => el.classList.contains('is-off')), true);
  assert.equal(h.all('.is-b.is-off').length, 0);
  assert.deepEqual([h.names(), h.cells(0)], [['验收过了', '花了多少', '用了多久', '动了多少'], ['没跑到', '7.3万', '1分18秒', '没有记录']]);
  assert.deepEqual(h.acts(), ['看改动，收下写审改这份', '存成图片', '都不要']);
});

test('看过才能收：先打开那份改动，看过了才变成「收下」，带上看的是哪份；没读到的不算看过；收完写后台说的话', async () => {
  const h = pageHarness({ matches: [match({ sides: [side('a', '单挑', { look: ['动了测试文件'] }), side('b', '写审改')] })] });
  await h.see();
  assert.deepEqual([h.text('.vs-look'), h.texts('.run-look li')], ['收「单挑」之前，这几处要你看一眼：', ['动了测试文件']]);

  h.reply('/api/jobs/cx-a/diff', badJson(500, '读不出来'), okJson({ diff: '+ 一行', tree: TREE }));
  await h.press('看改动，收下单挑这份');
  h.$('diffDlg').close();
  assert.deepEqual([h.acts()[0], h.posts()], ['看改动，收下单挑这份', []], '没读到');
  await h.press('看改动，收下单挑这份');
  assert.equal(h.$('diffTitle').textContent, '「单挑」这份改动');
  h.$('diffDlg').close();
  assert.deepEqual([h.acts().slice(0, 2), h.text('.vs-look')], [['收下单挑这份', '看写审改那份'], '「单挑」的改动看过了。收下它，另一份就清掉，找不回来。这几处没问题就收下：再看一遍']);

  // 后来又变过：后台让重新看
  const url = `/api/matches/${ID}/adopt`;
  h.reply(url, badJson(409, '改动又变过了，再看一眼。', { look: ['改动变过'] }), okJson({ ok: true, message: '收下了，改动在项目里。' }));
  await h.press('收下单挑这份');
  assert.deepEqual(h.posts(), [[url, { side: 'a', seen: TREE }]]);
  assert.deepEqual([h.acts()[0], h.texts('.run-look li'), h.text('[role="alert"]')], ['看改动，收下单挑这份', ['改动变过'], '改动又变过了，再看一眼。']);
  await h.press('看改动，收下单挑这份');
  h.$('diffDlg').close();
  await h.press('收下单挑这份');
  assert.deepEqual([h.acts(), h.text('.vs-done')], [['存成图片'], '收下了，改动在项目里。']);
});

test('没赢的那份看过以后也能收；「都不要」先问一句，不答应什么都不做', async () => {
  const h = pageHarness({ matches: [match()] });
  await h.see();
  await h.press('都不要');
  assert.equal(h.$('confirmTitle').textContent, '两份都不要？');
  await h.answer(false);
  assert.deepEqual(h.posts(), []);
  await h.press('看写审改那份');
  h.$('diffDlg').close();
  await h.press('收下写审改那份');
  assert.deepEqual(h.posts(), [[`/api/matches/${ID}/adopt`, { side: 'b', seen: TREE }]]);

  const none = pageHarness({ matches: [match()] });
  await none.see();
  await none.press('都不要');
  await none.answer(true);
  assert.deepEqual([none.posts(), none.text('.vs-done')], [[[`/api/matches/${ID}/discard`, null]], '两份都不要了，改动清掉了。']);
});

test('在比的：一进来就在台上，写两边做到第几步、花了多少，不先给金色；图纸等点头的能过去看；能停；请裁判时说一声', async () => {
  const h = pageHarness({ matches: [LIVE], runs: [run('run-b', '写审改', { match: ID, status: 'running' })] });
  await h.open();
  assert.deepEqual([h.text('.vs-say'), h.texts('.vs-state'), h.names()], ['正在比', ['做完了', '第2步，共3步：换个人审'], ['花了多少', '用了多久']]);
  assert.deepEqual([h.all('.is-win').length, h.acts()], [0, ['停下']]);

  await h.press('停下');
  await h.answer(true);
  assert.deepEqual([h.posts(), h.acts()], [[[`/api/matches/${ID}/stop`, null]], ['正在停…']]);

  const wait = pageHarness({ matches: [match({ ...LIVE, sides: [LIVE.sides[0], side('b', '写审改', { ...BARE, state: 'waiting' })] })], runs: [run('run-b', '写审改', { match: ID, status: 'running' })] });
  await wait.open();
  assert.equal(wait.texts('.vs-state')[1], '图纸等你点头');
  await wait.press('去看图纸');
  assert.deepEqual([wait.sheet().hidden, wait.page.querySelector('.fm-stage').hidden], [true, false]);
  assert.deepEqual(wait.texts('.fm-acts button'), ['看成绩单'], '比试里的一局不单独停、单独收');
  await wait.press('看成绩单');
  assert.equal(wait.sheet().hidden, false);

  await wait.tick([match({ ...LIVE, status: 'judging', judge: { state: 'running', note: '' } })]);
  assert.equal(wait.text('.vs-sub'), '裁判在看，不告诉他哪份是谁做的。');
});

test('比完那一下金色只展开一次：亲眼看着比完的才有，再画、重新打开页面都不再播', async () => {
  const h = pageHarness({ matches: [LIVE] });
  await h.open();
  const isNew = () => h.page.querySelector('.vs-table').classList.contains('is-new');
  assert.equal(isNew(), false);
  await h.tick([match()]);
  assert.deepEqual([h.text('.vs-say'), isNew()], ['这件活，单挑就够了', true], '比完先留在台上');
  h.state.record = [RECORD];
  await h.tick();
  assert.equal(isNew(), false);
  const again = pageHarness({ matches: [match()] });
  await again.see();
  assert.equal(again.page.querySelector('.vs-table').classList.contains('is-new'), false);
});

test('战绩：这个项目里这一对的一句话，小圆点有文字说明；只比过一场写「先当参考」；阵型卡底下是所有项目加起来的', async () => {
  const h = pageHarness({ matches: [match()], record: [RECORD, { ...RECORD, project: '别的', played: 1, aBetter: 1, bBetter: 0, costTimes: null }] });
  await h.see();
  assert.equal(h.text('.vs-record'), `在${PROJECT}里，单挑和写审改比过4场：单挑就够3场，写审改更好1场。写审改平均要花2.1倍的钱。`);
  assert.equal(h.page.querySelector('.vs-dots').getAttribute('aria-label'), '从旧到新：单挑更好、单挑更好、单挑更好、写审改更好');
  assert.deepEqual(h.texts('.vs-tally'), ['和单挑比过5场，1场更好，平均花2.1倍的钱'], '没比过的不写');
  h.state.record = [{ ...RECORD, played: 1, aBetter: 1, bBetter: 0, last: ['a'] }];
  await h.tick();
  assert.equal(h.text('.vs-record'), '第一次比，先当参考。');
});

// ---------- 最近几局 ----------
test('最近几局：同一场的两局合成一行，写结果和两边一共花了多少；点开看成绩单，点阵型卡回到舞台', async () => {
  const other = run('run-z', '循环');
  const h = pageHarness({ matches: [match()], runs: [run('run-b', '写审改'), other, run('run-a', '单挑')] });
  await h.open();
  assert.equal(h.sheet().hidden, true, '没有在比的，不抢台');
  assert.deepEqual(h.texts('.fm-row b'), ['单挑对写审改', '循环']);
  const row = h.texts('.fm-row')[0];
  for (const part of ['单挑就够了', '用量24万', PROJECT]) assert.ok(row.includes(part), `${row} 里要有 ${part}`);
  h.all('.fm-row')[0].fire('click');
  assert.deepEqual([h.sheet().hidden, h.all('.fm-row')[0].getAttribute('aria-pressed')], [false, 'true']);
  h.all('.fm-card')[1].fire('click');
  assert.deepEqual([h.sheet().hidden, h.page.querySelector('.fm-stage').hidden], [true, false]);
});

test('旧后台没有这个接口：阵型页照旧，不报错', async () => {
  const h = pageHarness({ runs: [run('run-a', '单挑')] });
  h.state.matches = null;
  await h.open();
  assert.deepEqual([h.sheet().hidden, h.texts('.fm-row b'), h.toasts()], [true, ['单挑'], []]);
});

// ---------- 开比的弹窗 ----------
test('两种一起开：单挑先站好，点一片换掉选着的那张卡，单挑总在左边；挑好任务写清两边一样的和大约花多少，点一下就比', async () => {
  const h = pageHarness();
  await h.open();
  await h.both();
  const cards = () => h.texts('.vs-card b', h.dlg);
  const chips = () => h.texts('.vs-chip', h.dlg);
  const go = () => h.all('.dlg-actions button', h.dlg).at(-1);
  assert.deepEqual([h.dlg.open, cards(), chips()], [true, ['单挑', '跟谁比？'], ['写审改', '循环', '＋挂一套外面的harness']]);
  assert.equal(h.texts('.vs-card small', h.dlg)[0], '你这里跑过6局，平均7.1万');
  h.all('.fm-tasks button', h.dlg)[0].fire('click');
  await settle();
  assert.deepEqual([h.gets('/api/matches/draft'), go().disabled], [[], true], '还没挑齐，不去问');

  await h.press('写审改', h.dlg);
  const draftAt = (a, b) => `/api/matches/draft?project=${PROJECT}&task=t5&a=${a}&b=${b}`;
  assert.deepEqual([h.gets('/api/matches/draft'), cards(), go().disabled], [[draftAt('单挑', '写审改')], ['单挑', '写审改'], false]);
  assert.equal(h.text('.vs-same', h.dlg), '两边一样的：起点、派活单、后端大师（ClaudeCode）、验收命令。只有阵型不同。按你以前跑过的算，这一场大约花22万。比完收下赢的那份，活也就做完了。');

  // 换阵型，改过的派活单还在；估不出来的照实说
  const brief = h.dlg.querySelector('textarea');
  brief.value = '我改过的';
  h.state.draft = { ...DRAFT, estimate: null, ok: false, why: '「循环」现在开不了。' };
  await h.press('循环', h.dlg);
  assert.deepEqual([cards(), brief.value, h.$('vsDlgWhy').textContent, go().disabled], [['单挑', '循环'], '我改过的', '「循环」现在开不了。', true]);
  assert.ok(h.text('.vs-same', h.dlg).endsWith('有一边没跑过，估不出来，每一边最多花300万。'));

  // 左边换成写审改，右边再点单挑：单挑还是到左边
  h.state.draft = DRAFT;
  h.all('.vs-card', h.dlg)[0].fire('click');
  await h.press('写审改', h.dlg);
  h.all('.vs-card', h.dlg)[1].fire('click');
  await h.press('单挑', h.dlg);
  assert.deepEqual(cards(), ['单挑', '写审改']);

  h.reply('/api/matches', okJson({ id: ID, notes: [], enabled: true, matches: [LIVE], record: [] }));
  go().fire('click');
  await settle();
  assert.deepEqual(h.posts(), [['/api/matches', { project: PROJECT, task: 't5', a: '单挑', b: '写审改', brief: '我改过的', maxTokens: 3000000, checks: ['测试'] }]]);
  assert.deepEqual([h.dlg.open, h.text('.vs-say'), h.toasts()], [false, '正在比', [`「${TASK}」比上了。`]]);
});

test('让它自己跑测试：开比的弹窗里也能打开、关掉，就在「两边一样的」下面，开着时那一句带上它；老后台没有就不出现', async () => {
  const URL = '/api/projects/self-check';
  const checks = { ...DRAFT.checks, self: false, shield: 'mac', open: [] };
  const h = pageHarness();
  const foot = () => h.dlg.querySelector('.fm-dlg-foot');
  const sw = () => foot().querySelector('[role="switch"]');
  const flip = async () => {
    sw().checked = !sw().checked;
    sw().fire('change');
    await settle();
  };
  const same = () => h.text('.vs-same', h.dlg);
  await h.open();
  await h.both();
  h.all('.fm-tasks button', h.dlg)[0].fire('click');
  await h.press('写审改', h.dlg);
  assert.equal(sw(), null, '老后台没有这几样');

  h.state.draft = { ...DRAFT, checks };
  await h.press('循环', h.dlg);
  assert.deepEqual([h.all('[role="switch"]', h.dlg).length, sw().checked, same().includes('都能自己跑测试')], [1, false, false]);
  await flip();
  assert.ok(h.text('.fm-self-ask', h.dlg).startsWith('它只能跑你登记过的这几条：测试。跑的时候关在它自己那份副本里'));
  assert.deepEqual(h.posts(), []);
  h.reply(URL, okJson({ ok: true, checks: { ...checks, self: true } }), okJson({ ok: true, checks }));
  await h.press('打开', h.dlg);
  assert.equal(sw().checked, true);
  assert.ok(same().startsWith('两边一样的：起点、派活单、后端大师（ClaudeCode）、验收命令，都能自己跑测试。只有阵型不同。'), same());
  await flip();
  assert.deepEqual([h.posts(), sw().checked, same().includes('都能自己跑测试')], [[[URL, { project: PROJECT, on: true }], [URL, { project: PROJECT, on: false }]], false, false]);
});

// ---------- 先单挑，不放心再比 ----------
const SOLO_RUN = run('run-solo', '单挑', { canMatch: true });
const FROM = {
  ...DRAFT, from: 'run-solo', estimate: 120000, judge: 42000,
  sides: [{ key: 'a', formation: '单挑', done: true, fresh: 35000, runs: 6, avgFresh: 71000, blocked: '' }, { key: 'b', formation: '写审改', runs: 3, avgFresh: 78000, blocked: '' }],
};
const fromAt = (id, b) => `/api/matches/draft?from=${id}&b=${b}`;

test('手上没有做好的单挑：「比一比」「拿它比一比」都先单挑，只开一局；做完了再点，想比的那个已经站好', async () => {
  const h = pageHarness({ record: [{ ...RECORD }] });
  await h.open();
  assert.deepEqual(h.texts('.fm-acts button'), ['开打', '拿它比一比']);
  h.all('.fm-card')[2].fire('click');
  await h.press('拿它比一比');
  assert.equal(h.text('h3', h.dlg), '先单挑一份');
  assert.ok(h.text('.vs-first', h.dlg).startsWith('先让一个AI做一份，只花1份用量。做完看着不放心，再拿「循环」来比，这份直接算一边，不用重做。'));
  assert.ok(h.text('.vs-first', h.dlg).includes('这个项目比过4场，3场单挑就够了，1场别的做得更好。'), h.text('.vs-first', h.dlg));
  assert.equal(h.all('.vs-card', h.dlg).length, 0);
  h.reply(`/api/runs/draft?project=${PROJECT}&task=t5&formation=单挑`, okJson({ ok: true, why: '', brief: '读得懂金额', maxTokens: 3000000, seats: [], checks: { auto: false, names: [] } }));
  h.all('.fm-tasks button', h.dlg)[0].fire('click');
  await settle();
  h.reply('/api/runs', okJson({ id: 'run-solo', notes: [] }));
  h.state.data = { ...h.state.data, runs: [SOLO_RUN] };
  await h.press('先单挑', h.dlg);
  assert.deepEqual(h.posts(), [['/api/runs', { project: PROJECT, task: 't5', formation: '单挑', brief: '读得懂金额', maxTokens: 3000000 }]]);
  assert.equal(h.dlg.open, false);

  // 做完了：台上这一局多一句「不放心」，写着以前比出来的结果
  h.state.draft = FROM;
  assert.equal(h.text('.fm-doubt p'), '不放心？这份不用重做，再补一份来比。这个项目比过4场，3场单挑就够了，1场别的做得更好。');
  await h.press('再来一份比比');
  assert.deepEqual([h.text('h3', h.dlg), h.texts('.vs-card b', h.dlg)], ['再来一份比比', ['单挑', '循环']]);
});

test('先单挑：想比的只有 Claude Code 写得了、单挑会是别家写的，先说清做完没法拿它来比', async () => {
  const h = pageHarness();
  h.state.data = { ...DATA, formations: [...DATA.formations, PACK] };
  await h.open();
  h.all('.fm-card').at(-1).fire('click');
  const tip = () => h.texts('.fm-dlg-foot .fm-note', h.dlg)[0];
  for (const [engine, want] of [['claude', ''], ['codex', '「superpowers」只有ClaudeCode写得了，这次单挑会是Codex写，做完没法拿它来比。想比它，点上面的「两种一起开」，两份都由ClaudeCode写。']]) {
    h.reply(`/api/runs/draft?project=${PROJECT}&task=t5&formation=单挑`, okJson({ ok: true, why: '', brief: 'x', maxTokens: 3000000, checks: {}, seats: [{ ...seat('writer', '', 'write', { ...BACK, engine }) }] }));
    await h.press('拿它比一比');
    h.all('.fm-tasks button', h.dlg)[0].fire('click');
    await settle();
    assert.equal(tip(), want);
    await h.press('取消', h.dlg);
  }
});

test('再来一份比比：任务、派活单都不用再填，写清还要再花多少、以前比过的结果；点一下只补另一份', async () => {
  const h = pageHarness({ runs: [SOLO_RUN], record: [RECORD] });
  h.state.draft = FROM;
  await h.open();
  h.$('fmMatchBtn').fire('click');
  await settle();
  assert.deepEqual([h.texts('.vs-card b', h.dlg), h.gets('/api/matches/draft')], [['单挑', '写审改'], [fromAt('run-solo', '写审改')]]);
  assert.equal(h.text('.vs-card.is-done', h.dlg), `单挑${TASK}已经做好了，花了3.5万`);
  assert.deepEqual([h.all('.fm-tasks', h.dlg).length, h.all('textarea', h.dlg).length, h.all('select', h.dlg).length, h.all('[role="switch"]', h.dlg).length], [0, 0, 0, 0]);
  assert.equal(h.texts('.vs-chip', h.dlg).includes('单挑'), false);
  assert.equal(h.text('.vs-same', h.dlg), '做好的那份不用重做。再花大约12.0万：写审改7.8万，裁判4.2万。以前单挑和写审改比过4场：单挑就够3场，写审改更好1场。写审改平均要花2.1倍的钱。');

  // 换一种：没跑过的估不出来，写最多花多少
  h.state.draft = { ...FROM, estimate: null };
  await h.press('循环', h.dlg);
  assert.equal(h.gets('/api/matches/draft').at(-1), fromAt('run-solo', '循环'));
  assert.equal(h.text('.vs-same', h.dlg), '做好的那份不用重做。循环还没跑过，估不出来，最多花300万就停。');
  // 开不了的：写原因，点不了
  h.state.draft = { ...FROM, ok: false, why: '这份单挑是 Codex 写的，「写审改」现在开不了。' };
  await h.press('写审改', h.dlg);
  const go = () => h.all('.dlg-actions button', h.dlg).at(-1);
  assert.deepEqual([go().disabled, h.$('vsDlgWhy').textContent], [true, '这份单挑是 Codex 写的，「写审改」现在开不了。']);
  h.state.draft = FROM;
  await h.press('循环', h.dlg);

  h.reply('/api/matches', okJson({ id: ID, notes: [], enabled: true, matches: [{ ...LIVE, reused: 'a' }], record: [] }));
  go().fire('click');
  go().fire('click');
  await settle();
  assert.deepEqual(h.posts(), [['/api/matches', { from: 'run-solo', b: '循环', maxTokens: 3000000 }]]);
  assert.deepEqual([h.dlg.open, h.text('.vs-say'), h.text('.vs-sub'), h.text('.vs-side.is-a .vs-state')], [false, '正在比', '单挑那份是现成的，正在补写审改这份。', '先做好的那份']);
});

test('不止一份做好的单挑：能换着挑；收过的、别的阵型没有「再来一份比比」；老后台没有这一项', async () => {
  const second = { ...SOLO_RUN, id: 'run-two', taskTitle: '导出成表格' };
  const h = pageHarness({ runs: [SOLO_RUN, second, run('run-c', '写审改'), run('run-d', '单挑', { outcome: 'adopted', canMatch: false })] });
  h.state.draft = FROM;
  await h.open();
  for (const [i, want] of [[0, 1], [1, 1], [2, 0], [3, 0]]) {
    h.all('.fm-row')[i].fire('click');
    await settle();
    assert.equal(h.all('.fm-doubt').length, want, `第 ${i} 行`);
  }
  h.$('fmMatchBtn').fire('click');
  await settle();
  const list = h.dlg.querySelector('select');
  assert.equal(list.children.length, 2);
  list.value = 'run-two';
  list.fire('change', { currentTarget: list });
  await settle();
  assert.equal(h.gets('/api/matches/draft').at(-1), fromAt('run-two', '写审改'));
  assert.ok(h.text('.vs-card.is-done', h.dlg).includes('导出成表格'));
});

// 平时派的活没有局：能不能比，后台写在单子的 vs 上
const JOB = { id: 'cx-9', kind: 'codex', mode: 'write', status: 'done', project: PROJECT, taskId: 't5', title: '导出成表格', started: '2026-12-24T08:01:00.000Z', ended: '2026-12-24T08:05:00.000Z', outcome: null };

test('平时派的活做完了：「比一比」直接拿最新做好的那份来比，单挑局和普通的单都能换着挑；想做别的，也能先单挑', async () => {
  const h = pageHarness({ runs: [SOLO_RUN] });
  h.run(`S.jobs = ${JSON.stringify([{ ...JOB, vs: { from: 'cx-9' } }, { ...JOB, id: 'cx-8', vs: { from: 'run-solo' } }, { ...JOB, id: 'cx-7' }])}`);
  h.state.draft = { ...FROM, from: 'cx-9' };
  await h.open();
  h.$('fmMatchBtn').fire('click');
  await settle();
  assert.deepEqual([h.text('h3', h.dlg), h.gets('/api/matches/draft')], ['再来一份比比', [fromAt('cx-9', '写审改')]]);
  assert.equal(h.text('.vs-card.is-done', h.dlg), '单挑导出成表格已经做好了，花了3.5万');
  const options = h.dlg.querySelector('select').children.map((o) => o.getAttribute('value'));
  assert.deepEqual(options, ['cx-9', 'run-solo'], '补记成一局的只算一次，不能比的不列');

  await h.press('想做别的活？先单挑一份', h.dlg);
  assert.equal(h.text('h3', h.dlg), '先单挑一份');
});

test('别的页面上那一句：能比的点了就开弹窗，开好了到「阵型」页看；在比的、比完的带去成绩单；不能比的不出现', async () => {
  const h = pageHarness();
  const work = { project: PROJECT, taskId: 't5', title: '导出成表格' };
  const doubt = (vs) => h.run(`views.formations.doubt(${JSON.stringify({ ...work, vs })})`);
  assert.equal(doubt(undefined), null);
  assert.equal(h.tight(doubt({ match: ID, on: true })), '正在补另一份来比，比完再收。看成绩单');
  assert.equal(h.tight(doubt({ match: ID, on: false })), '比完了，去成绩单上收赢的那份。看成绩单');

  h.state.draft = { ...FROM, from: 'cx-9' };
  const el = doubt({ from: 'cx-9' });
  assert.equal(h.tight(el), '不放心？这份不用重做，再补一份来比。再来一份比比');
  el.querySelector('button').fire('click');
  await settle();
  assert.deepEqual([h.dlg.open, h.run('page'), h.gets('/api/formations').length], [true, 'overview', 1], '没进过「阵型」页，先把有哪些阵型读回来');
  assert.equal(h.all('select', h.dlg).length + h.all('.vs-other', h.dlg).length, 0, '点的就是这一件，不用再挑');

  h.reply('/api/matches', okJson({ id: ID, notes: [], enabled: true, matches: [{ ...LIVE, reused: 'a' }], record: [] }));
  await h.press('开始比', h.dlg);
  await settle();
  assert.deepEqual(h.posts(), [['/api/matches', { from: 'cx-9', b: '写审改', maxTokens: 3000000 }]]);
  assert.deepEqual([h.dlg.open, h.run('page'), h.text('.vs-say')], [false, 'formations', '正在比']);
});

test('补的那份停掉了、没开成：做好的单挑还给它自己，去它那里收，不在这里收', async () => {
  const stopped = match({ status: 'stopped', reason: '你停的。', verdict: null, reused: 'a', sides: [side('a', '单挑', { runId: 'run-solo' }), side('b', '写审改', { state: 'stopped' })] });
  const h = pageHarness({ matches: [{ ...stopped, status: 'running', reason: '', ended: null }], runs: [SOLO_RUN] });
  await h.open();
  await h.press('停下');
  assert.ok(h.$('confirmText').textContent.includes('「单挑」那份不动，照样能收'), h.$('confirmText').textContent);
  await h.answer(false);
  await h.tick([stopped]);
  assert.deepEqual(h.acts(), ['去收单挑那份', '清掉补的那份']);
  await h.press('清掉补的那份');
  assert.ok(h.$('confirmText').textContent.endsWith('补的改动会丢掉，找不回来。「单挑」那份不动。'));
  h.reply(`/api/matches/${ID}/discard`, okJson({ message: '补的那份清掉了，项目没动。' }));
  await h.answer(true);
  assert.deepEqual([h.acts(), h.text('.vs-look')], [['去收单挑那份'], '补的那份清掉了，项目没动。']);
  assert.deepEqual(h.texts('.fm-row b'), ['单挑', '单挑对写审改'], '做好的单挑自己占一行');
  await h.press('去收单挑那份');
  assert.deepEqual([h.sheet().hidden, h.all('.fm-doubt').length, h.texts('.fm-acts-row button').includes('收下')], [true, 1, true]);
});

// ---------- 存成图片 ----------
test('存成图片：默认不带任务名和项目名，勾上才带任务名；文件名里去掉 Windows 不许有的字', async () => {
  const h = pageHarness({ matches: [match({ sides: [side('a', '单挑', { tries: 3 }), side('b', '写/审改', { tries: 0 })] })], record: [{ ...RECORD, b: '写/审改' }] });
  // 假画布：只记下写了哪些字
  const El = Object.getPrototypeOf(h.page);
  let wrote = [];
  const saved = [];
  const pen = { measureText: (t) => ({ width: [...t].length * 20 }), fillText: (t) => wrote.push(t), createRadialGradient: () => ({ addColorStop() {} }) };
  for (const k of ['beginPath', 'roundRect', 'fill', 'arc', 'stroke', 'scale', 'fillRect', 'drawImage']) pen[k] = () => {};
  Object.assign(El, {
    getContext: () => pen,
    toBlob: (done) => done({}),
    click() {
      saved.push(this.getAttribute('download'));
    },
  });
  h.run("globalThis.URL = { createObjectURL: () => 'blob:1', revokeObjectURL() {} }; globalThis.Image = class { set src(v) { this.onerror(); } }");
  await h.see();
  await h.press('存成图片');
  const dlg = h.$('formationShotDlg');
  const words = () => wrote.join('');
  assert.equal(dlg.open, true);
  for (const part of [CHEAPER.title, '同一个 AI，只换阵型', 'Yggdrasil', '赢了', '16.8 万', '单挑就够 3 场', '自己跑了几次测试', '3 次', '没跑']) assert.ok(words().includes(part), part);
  for (const part of [TASK, PROJECT]) assert.equal(words().includes(part), false, `不该有 ${part}`);
  const cv = dlg.querySelector('canvas');
  assert.deepEqual([cv.width, cv.height > 1000], [2400, true]);

  wrote = [];
  const box = dlg.querySelector('input');
  box.checked = true;
  box.fire('change');
  assert.deepEqual([words().includes(TASK), words().includes(PROJECT)], [true, false]);
  await h.press('存下来', dlg);
  assert.deepEqual([saved, dlg.open], [['比一比-单挑-写审改.png'], false]);
});

// ---------- 挂一套外面的 ----------
test('挂一套外面的：装上写清带了什么、没带什么，接着就能和单挑比；装过同名的再点一次才换；介绍里能去掉', async () => {
  const h = pageHarness();
  await h.open();
  h.$('fmAddBtn').fire('click');
  await h.press('挂一套外面的', h.add);
  const box = () => h.add.querySelector('.fa-from');
  box().value = 'https://github.com/obra/superpowers';
  box().fire('input');
  const got = { name: 'superpowers', formation: 'superpowers', version: '5.1.0', skills: 14, agents: 0, dropped: ['钩子', '脚本'], license: 'MIT', note: '你改过的「superpowers」阵型留着没动。' };
  // 没拿下来不等于装过同名的：再点一次还是「装上」，不能直接换掉旧的
  h.reply('/api/packs', badJson(409, '没拿到这个仓库，多半是网络不通。'), badJson(409, '已经装过 superpowers 了。', { canReplace: true }), okJson(got));
  await h.press('装上', h.add);
  await h.press('装上', h.add);
  assert.equal(h.text('[role="alert"]', h.add), '已经装过superpowers了。');
  h.state.data = { ...h.state.data, formations: [...DATA.formations, PACK, { ...PACK, name: '挂着审' }] };
  await h.press('换成新的', h.add);
  const from = 'https://github.com/obra/superpowers';
  assert.deepEqual(h.posts(), [['/api/packs', { from }], ['/api/packs', { from }], ['/api/packs', { from, replace: true }]]);
  assert.deepEqual(h.texts('.fa-facts dd', h.add), ['14个', '没有', '钩子、脚本', 'MIT']);
  assert.equal(h.texts('.dlg-text', h.add).at(-1), '你改过的「superpowers」阵型留着没动。');
  await h.press('拿它和单挑比一场', h.add);
  assert.deepEqual([h.add.open, h.dlg.open, h.text('.vs-first b', h.dlg)], [false, true, '「superpowers」']);
  await h.press('等不及，两种一起开', h.dlg);
  assert.deepEqual(h.texts('.vs-card b', h.dlg), ['单挑', 'superpowers']);
  await h.press('取消', h.dlg);

  // 自己写的、挂着它的阵型：去掉的只是这一个，不动那一整套
  h.all('.fm-card').at(-1).fire('click');
  await h.press('去掉');
  h.state.data = { ...h.state.data, formations: h.state.data.formations.slice(0, -1) };
  await h.answer(true);
  assert.deepEqual(h.posts().at(-1), ['/api/formations/remove', { name: '挂着审' }]);

  h.all('.fm-card').at(-1).fire('click');
  const info = h.text('.fm-from');
  for (const part of ['版本5.1.0，14个技能', 'github.com/obra/superpowers']) assert.ok(info.includes(part), info);
  await h.press('去掉');
  assert.equal(h.$('confirmTitle').textContent, '去掉「superpowers」？');
  await h.answer(true);
  assert.deepEqual(h.posts().at(-1), ['/api/packs/superpowers/remove', null]);
});

// ---------- 别处来的字、样式 ----------
test('别处来的字都当纯文字放，不当网页代码', async () => {
  const BAD = '<img src=x onerror=alert(1)>';
  const h = pageHarness({ matches: [match({
    taskTitle: BAD, project: BAD, verdict: { ...CHEAPER, detail: BAD },
    sides: [side('a', '单挑', { said: BAD, look: [BAD] }), side('b', '写审改', { state: 'failed', note: BAD })],
  })] });
  await h.see();
  assert.equal(h.all('img', h.sheet()).length, 0);
  const tight = BAD.replace(/\s+/g, '');
  assert.equal(h.tight(h.sheet()).split(tight).length - 1, 6, '任务名、项目名、解释、裁判的话、要看的地方、原因');
  const js = read('formation-match.js').replace(/^\s*\/\/.*$/gm, '');
  assert.doesNotMatch(js, /innerHTML|outerHTML|insertAdjacentHTML|setInterval|setTimeout|foreignObject/);
});

test('样式：只用现有的变量，动画只在没开「减少动态效果」时有，0.6 秒以内；页面按先后接上', () => {
  const css = read('formation-match.css').replace(/\/\*[\s\S]*?\*\//g, '');
  assert.doesNotMatch(css, /#[0-9a-f]{3,8}\b|\b(?:rgb|hsl)a?\(/i);
  assert.doesNotMatch(css, /transition|backdrop-filter/);
  const known = new Set(['--vs-w', ...[css, read('style.css'), read('ygg.css')].flatMap((s) => [...s.matchAll(/(--[\w-]+)\s*:/g)].map((m) => m[1]))]);
  assert.deepEqual([...css.matchAll(/var\((--[\w-]+)/g)].map((m) => m[1]).filter((name) => !known.has(name)), []);
  assert.doesNotMatch(css.replace(/@media \(prefers-reduced-motion: no-preference\) \{[\s\S]*?\n\}/, ''), /animation\s*:/);
  assert.deepEqual([...css.matchAll(/animation: vs-gold ([\d.]+)s/g)].map((m) => Number(m[1]) <= 0.6), [true]);
  assert.match(css, /@container fm \(max-width: 520px\)/);

  const html = read('index.html');
  const inOrder = (...parts) => parts.map((s) => html.indexOf(s)).every((at, i, all) => at > (all[i - 1] ?? 0));
  assert.ok(inOrder('href="/formation-record.css"', 'href="/formation-match.css"', 'href="/ygg.css"'));
  assert.ok(inOrder('src="/formation-open.js"', 'src="/formation-match.js"', 'src="/formations.js"'));
  assert.ok(inOrder('id="fmMatchBtn"', 'id="fmAddBtn"', 'id="fmBody"'), '「比一比」在「加一个阵型」左边');
  assert.match(html, /<dialog id="formationMatchDlg"[^>]*aria-labelledby="vsDlgTitle"/);
});
