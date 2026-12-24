// 报表页文字格式化（M7：5 位以上裸整数换成「万」并补齐中英文/数字空格）与本批前端文件术语统一检查
import test from 'node:test';
import { ENGINE_NAME } from '../lib/core.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const REPO = fileURLToPath(new URL('..', import.meta.url));

function loadReportPolish() {
  const ctx = vm.createContext({
    ENGINE_NAME,
    document: { querySelectorAll: () => [] },
    $: () => ({ addEventListener() {} }),
    views: {},
  });
  vm.runInContext(fs.readFileSync(path.join(REPO, 'app/public/report.js'), 'utf8'), ctx, { filename: 'report.js' });
  return ctx.views.report.polishCopy;
}

test('报表文字格式化：5 位以上裸整数换「万」并补空格，年份、时间、百分比、小数和单号里的数字不换', () => {
  const polishCopy = loadReportPolish();

  // 两句走查原话
  assert.equal(polishCopy('Codex额度触顶100%，白花171634用量'), 'Codex 额度触顶 100%，白花 17.2 万用量');
  assert.equal(polishCopy('20点那一波，Claude Code用量冲到1166527'), '20 点那一波，Claude Code 用量冲到 116.7 万');

  // 年份、时间、百分比、小数、单号里的数字不换单位
  assert.equal(polishCopy('2026年12月16日，20:30开始，同比+100%'), '2026 年 12 月 16 日，20:30 开始，同比+100%');
  assert.equal(polishCopy('2026-12-16'), '2026-12-16');
  assert.equal(
    polishCopy('用了10000%，2026年共12345.6用量，单号cx-1216-120637-f303，占比0.12345'),
    '用了 10000%，2026 年共 12345.6 用量，单号cx-1216-120637-f303，占比 0.12345',
  );

  // 4 位整数与带「点」的不换，5 位裸整数起换「万」
  assert.equal(polishCopy('9999次正常，10000次起换万，12345点不开会'), '9999 次正常，1.0 万次起换万，12345 点不开会');

  // 中英文名之间补空格；已格式化的文本保持幂等
  const spaced = '用 Claude Code 和 Codex、Antigravity 跑了 10.0 万';
  assert.equal(polishCopy('用Claude Code和Codex、Antigravity跑了100000'), spaced);
  assert.equal(polishCopy(spaced), spaced);
  assert.equal(polishCopy('旧报表里Claude和Gemini的用量'), '旧报表里 Claude 和 Gemini 的用量');
  assert.equal(polishCopy('用Antigravity和Codex跑了100000'), '用 Antigravity 和 Codex 跑了 10.0 万');
  assert.equal(polishCopy('Codex 额度触顶 100%，白花 17.2 万用量'), 'Codex 额度触顶 100%，白花 17.2 万用量');
  assert.equal(polishCopy(''), '');
  assert.equal(polishCopy(null), '');
});

test('报表、侧边栏、职位、技能库、一键换人、额度暂停和会议室源码不包含已淘汰旧词', () => {
  const files = [
    'app/public/report.js',
    'app/public/sidebar.js',
    'app/public/sidebar.html',
    'app/public/roles.js',
    'app/public/skills.js',
    'app/public/team-switch.js',
    'app/public/pause.js',
    'app/public/meeting.js',
  ];
  const banned = ['重置', '干活方式', '再试一次', '停用中', '历时', '快捷条'];
  for (const rel of files) {
    const src = fs.readFileSync(path.join(REPO, rel), 'utf8');
    for (const word of banned) {
      assert.equal(src.includes(word), false, `${rel} 不应再出现「${word}」`);
    }
  }
});

function reportPage(post) {
  let now = Date.now();
  const daily = { kind: 'daily', id: '2026-12-16', from: now, to: now + 86400000, status: 'text-failed' };
  const older = { ...daily, id: '2026-12-15' };
  const reports = [daily, older, { ...daily, kind: '7d' }, { ...daily, kind: 'weekly' }];
  const posts = [], messages = [], jumps = [];
  const bar = {}, body = { dataset: {}, classList: { add() {}, remove() {} } };
  const ctx = vm.createContext({
    ENGINE_NAME,
    page: 'report', views: {}, enc: encodeURIComponent,
    Date: class extends Date { static now() { return now; } },
    document: { querySelectorAll: () => [], querySelector: () => null },
    $: (id) => ({ rpBar: bar, rpBody: body })[id] || { addEventListener() {} },
    h: (tag, attrs, ...kids) => ({ tag, ...attrs, kids: kids.flat().filter(Boolean) }),
    fill: (el, ...kids) => { el.kids = kids.flat().filter(Boolean); },
    icon: () => null,
    setInterval: () => 0,
    S: { projects: [{ name: '甲' }, { name: '乙' }] },
    mainRole: () => null,
    showPage: (name) => jumps.push(`页面 ${name}`),
    showView: (name) => jumps.push(`视图 ${name}`),
    toast: (...args) => messages.push(args),
    api: async (url, opts) => {
      if (opts?.method === 'POST') {
        posts.push(url);
        return post(url);
      }
      if (url.includes('?kind=')) return { items: reports.filter((r) => url.endsWith('=' + r.kind)) };
      const r = reports.find((r) => url === '/api/reports/' + r.kind + '/' + r.id);
      return { ...r };
    },
  });
  // 五段横条（costParts）在 monitor.js 里，和 index.html 一样先载入它
  for (const file of ['monitor.js', 'report.js']) vm.runInContext(fs.readFileSync(path.join(REPO, 'app/public', file), 'utf8'), ctx, { filename: file });
  ctx.openTaskIn = (project, id) => jumps.push(`任务 ${project} ${id}`);
  const view = ctx.views.report;
  const flush = () => new Promise((resolve) => setImmediate(resolve));
  const nodes = (el) => [el, ...(el.kids || []).flatMap(nodes)];
  return {
    daily, posts, messages, jumps, bar, reports, ctx, body,
    all: (cls) => nodes(body).filter((el) => String(el.class || '').split(' ').includes(cls)),
    titles: () => nodes(body).filter((el) => el.tag === 'h3').map((el) => el.text),
    say: (el) => nodes(el).map((x) => x.text || (typeof x === 'string' ? x : '')).filter(Boolean).join(' '),
    button: () => nodes(body).find((el) => el.tag === 'button'),
    text: () => nodes(body).map((el) => el.text || (typeof el === 'string' ? el : '')).join(''),
    open: async (r) => { view.open(r.kind, r.id); await flush(); },
    poll: async () => { now += 11000; view.update(); await flush(); },
    flush,
  };
}

test('报表页：按期禁用补写按钮，重画、翻期、重进不重复提交，轮询写成后显示文字', async () => {
  const pending = Promise.withResolvers();
  const p = reportPage(() => pending.promise);
  await p.open(p.daily);
  assert.match(p.text(), /这期的文字解读没生成出来，数字和图表可以正常看。重新写一次/);
  const button = p.button();
  assert.equal(button.class, 'btn small');
  const sending = button.onclick();
  button.onclick();
  assert.equal(p.button().disabled, true);
  assert.equal(p.button().text, '正在写…');
  p.bar.kids[0].onclick(); // 翻到另一期，读完之前页面调暗、还留着上一期的按钮
  await p.flush();
  assert.equal(p.button().disabled, false);
  p.bar.kids[2].onclick();
  assert.equal(p.button().disabled, true);
  await p.open(p.daily);
  assert.equal(p.button().disabled, true);
  p.button().onclick();
  assert.deepEqual(p.posts, ['/api/reports/daily/2026-12-16/retry']);
  p.bar.kids[0].onclick();
  await p.flush();
  Object.assign(p.daily, { status: 'cfo', textRetryAt: Date.now() });
  pending.resolve({ ...p.daily });
  await sending;
  assert.equal(p.button().text, '重新写一次', '上一期的请求结束不改当前期次');
  p.bar.kids[2].onclick();
  assert.equal(p.button().text, '正在写…');
  assert.equal(p.button().disabled, true);
  Object.assign(p.daily, { status: 'done', copy: { headline: '这期写好了', mood: '平稳' } });
  await p.poll();
  assert.match(p.text(), /这期写好了/);
  assert.equal(p.button(), undefined);
  assert.deepEqual(p.messages, []);
});

test('报表页：三家都不能写时说明在等额度，补写按钮保持禁用，恢复后轮询改回正在写', async () => {
  const p = reportPage(() => {
    Object.assign(p.daily, { status: 'copy', textRetryAt: Date.now(), waitingForQuota: true });
    return { ...p.daily };
  });
  const waiting = '三家现在都没额度，等恢复了会自动补上，不用管它。';
  const normal = '算好后会自动显示，稍等片刻。';
  const subtitle = () => p.all('rp-head-t')[0].kids.find((el) => el.tag === 'p').text;
  const recent = p.reports[2];
  Object.assign(recent, { status: 'cfo', waitingForQuota: true });
  await p.open(recent);
  assert.equal(subtitle(), waiting);
  assert.equal(p.button(), undefined);
  recent.waitingForQuota = false;
  await p.poll();
  assert.equal(subtitle(), normal);

  await p.open(p.daily);
  await p.button().onclick();
  assert.equal(subtitle(), waiting);
  assert.equal(p.button().text, '在等额度');
  assert.equal(p.button().disabled, true);
  p.daily.waitingForQuota = false;
  await p.poll();
  assert.equal(subtitle(), normal);
  assert.equal(p.button().text, '正在写…');
  assert.equal(p.button().disabled, true);
  assert.equal(p.posts.length, 1);
});

test('最近 7 天补写出错用页面提示，409 跟进真实进度，晚到的读取不覆盖补写，旧周报只读', async () => {
  const pending = Promise.withResolvers();
  const p = reportPage(() => {
    if (p.posts.length === 1) throw new Error('Failed to fetch');
    if (p.posts.length === 2) throw Object.assign(new Error('这一期正在写'), { status: 409 });
    return pending.promise;
  });
  const [, , recent, weekly] = p.reports;
  await p.open(weekly);
  assert.match(p.text(), /文字解读没生成出来/);
  assert.equal(p.button(), undefined);
  await p.open(recent);
  await p.button().onclick();
  assert.deepEqual(p.messages[0], ['连不上后台，请确认 Yggdrasil 正在运行后重试', true]);
  assert.equal(p.button().disabled, false);
  Object.assign(recent, { status: 'copy', textRetryAt: Date.now() });
  await p.button().onclick();
  assert.deepEqual(p.messages[1], ['这一期正在写', true]);
  assert.equal(p.button().disabled, true);
  recent.status = 'text-failed';
  await p.poll();
  assert.equal(p.button().disabled, false);
  const sending = p.button().onclick();
  const old = Promise.withResolvers();
  const api = p.ctx.api;
  p.ctx.api = (url) => url.includes('/reports/7d/') ? old.promise : api(url);
  await p.open(recent);
  pending.resolve({ ...recent, status: 'copy' });
  await sending;
  old.resolve({ ...recent });
  await p.flush();
  assert.equal(p.button().text, '正在写…');
  assert.deepEqual(p.posts, Array(3).fill('/api/reports/7d/2026-12-16/retry'));
});

// 花在哪些任务上：各行加起来正好是这一期总用量 100 万
const withTasks = () => ({
  status: 'numbers-only', series: [], numbers: { total: 1000000, prevTotal: null, cacheRate: null, cached: 0, waste: 0 },
  byTask: [
    { project: '甲', task: 't83', title: '大改导航', total: 500000, parts: { main: 200000, first: 0, review: 50000, redo: 150000, failed: 100000 } },
    { project: '乙', task: 't1', title: '先记账', total: 200000, parts: { main: 0, first: 195000, review: 5000, redo: 0, failed: 0 } },
    { project: '甲', task: 't12', title: '', total: 100000, parts: { main: 100000, first: 0, review: 0, redo: 0, failed: 0 } },
  ],
  taskOther: { rest: 50000, none: 150000 },
});

test('报表：各项目占比下面列出最贵的任务，五段写名称和数字、为 0 的不列，最后是其他任务和没归到任务的', async () => {
  const p = reportPage();
  Object.assign(p.daily, withTasks());
  await p.open(p.daily);
  assert.deepEqual(p.titles(), ['各时段用量', '各职位占比', '各项目占比', '花在哪些任务上', '额度变化']);
  assert.deepEqual(p.all('rp-task').map(p.say), [
    '大改导航 甲 · t83 50.0 万 50% 项目经理 20.0 万 审查 5.0 万 返工和接替 15.0 万 没做成 10.0 万',
    '先记账 乙 · t1 20.0 万 20% 首次 19.5 万 审查 5,000',
    '已删的任务 t12 甲 10.0 万 10% 项目经理 10.0 万',
    '其他任务 5.0 万 5%',
    '没归到任务的 15.0 万 15%',
  ]);
  assert.deepEqual(p.all('cost-bar')[0].kids.map((el) => [el.class, el.style.flex]), [['cost-main', '200000'], ['cost-review', '50000'], ['cost-redo', '150000'], ['cost-failed', '100000']]);
  assert.deepEqual(p.all('rp-task').map((el) => el.style?.['--w']), ['100.0%', '40.0%', '20.0%', undefined, undefined], '横条按最贵的那件比');
});

test('报表：点一件任务先切到任务图再打开它；已删的任务点不了；项目不在了留在报表', async () => {
  const p = reportPage();
  Object.assign(p.daily, withTasks());
  await p.open(p.daily);
  const rows = p.all('rp-task');
  assert.deepEqual(rows.map((el) => el.tag), ['button', 'button', 'div', 'div', 'div']);
  rows[1].onclick();
  assert.deepEqual(p.jumps, ['页面 project', '视图 flow', '任务 乙 t1']);
  p.jumps.length = 0;
  p.ctx.S.projects = [];
  rows[0].onclick();
  assert.deepEqual(p.jumps, ['任务 甲 t83'], '由 openTaskIn 提示找不到项目，不离开报表');
});

test('报表：没有 byTask 的旧报表不出这张卡；其他任务、没归到任务的为 0 时不列', async () => {
  const p = reportPage();
  Object.assign(p.daily, withTasks(), { taskOther: { rest: 0, none: 0 } });
  await p.open(p.daily);
  assert.equal(p.all('rp-task').length, 3);
  assert.doesNotMatch(p.text(), /其他任务|没归到任务的/);
  delete p.daily.byTask;
  delete p.daily.taskOther;
  await p.open(p.daily);
  assert.deepEqual(p.titles(), ['各时段用量', '各职位占比', '各项目占比', '额度变化']);
  assert.equal(p.all('rp-task').length, 0);
});

function loadReportExports() {
  const ctx = vm.createContext({
    ENGINE_NAME,
    document: { querySelectorAll: () => [] },
    $: () => ({ addEventListener() {} }),
    views: {},
  });
  vm.runInContext(fs.readFileSync(path.join(REPO, 'app/public/report.js'), 'utf8'), ctx, { filename: 'report.js' });
  return ctx.views.report;
}

function assertBoxesDisjoint(items, gapX = 0, gapY = 0) {
  for (let i = 0; i < items.length; i++) {
    for (let j = i + 1; j < items.length; j++) {
      const a = items[i].box;
      const b = items[j].box;
      const hit = a.left < b.right + gapX && b.left < a.right + gapX && a.top < b.bottom + gapY && b.top < a.bottom + gapY;
      assert.equal(hit, false, `标签「${items[i].text}」与「${items[j].text}」重叠：${JSON.stringify([a, b])}`);
    }
  }
}

test('额度变化图文字排布：优先保住「最高」标签，避开重叠，近 7 天和旧周报的 5 小时图不写恢复文字', () => {
  const { placeQuotaLabels } = loadReportExports();
  const bounds = { left: 42, right: 586, top: 2, bottom: 172, plotTop: 28 };
  const checkInside = (items, b = bounds) => {
    for (const it of items) {
      assert.ok(it.box.left >= b.left - 0.5 && it.box.right <= b.right + 0.5, `${it.text} 横向越界：${JSON.stringify(it.box)}`);
      assert.ok(it.box.top >= b.top - 0.5 && it.box.bottom <= b.bottom + 0.5, `${it.text} 纵向越界：${JSON.stringify(it.box)}`);
    }
  };

  // 日报 5 小时图：Claude Code 和 Codex 都在 14:20 附近顶到 100%，Antigravity 在右侧贴底，旁边密集多条恢复线
  const dailyPeaks = [
    { key: 'claude', text: 'Claude Code 最高 100%', x: 365, y: 28, w: 126, h: 14 },
    { key: 'codex', text: 'Codex 最高 100%', x: 372, y: 28, w: 94, h: 14 },
    { key: 'gemini', text: 'Antigravity 最高 0%', x: 560, y: 174, w: 108, h: 14 },
  ];
  const dailyResets = [
    { key: 'claude', text: '02:00 恢复', x: 87, w: 60, h: 13 },
    { key: 'codex', text: '02:10 恢复', x: 91, w: 60, h: 13 },
    { key: 'claude', text: '07:00 恢复', x: 200, w: 60, h: 13 },
    { key: 'codex', text: '08:00 恢复', x: 223, w: 60, h: 13 },
    { key: 'claude', text: '12:00 恢复', x: 314, w: 60, h: 13 },
    { key: 'claude', text: '14:20 恢复', x: 368, w: 60, h: 13 },
    { key: 'codex', text: '14:25 恢复', x: 370, w: 60, h: 13 },
    { key: 'codex', text: '19:00 恢复', x: 473, w: 60, h: 13 },
    { key: 'claude', text: '22:00 恢复', x: 540, w: 60, h: 13 },
  ];
  const dailyOut = placeQuotaLabels({ peaks: dailyPeaks, resets: dailyResets, kind: 'daily', win: 'short', bounds });
  assert.equal(dailyOut.peaks.length, 3, '三个最高点标签都应保住');
  assert.ok(dailyOut.resets.length > 0 && dailyOut.resets.length < dailyResets.length, '能放下的恢复标签照写，撞到最高标签的跳过');
  assert.equal(dailyOut.resets.some((r) => r.text === '14:20 恢复' || r.text === '14:25 恢复'), false, '和 100% 最高标签重合的恢复文字应让路');
  assertBoxesDisjoint([...dailyOut.peaks, ...dailyOut.resets], 6, 3);
  checkInside([...dailyOut.peaks, ...dailyOut.resets]);

  // 近 7 天与旧周报的 5 小时图：十几条恢复线，文字标签一个都不写，最高标签照常排开
  const weekResets = Array.from({ length: 16 }, (_, i) => ({
    key: i % 2 ? 'codex' : 'claude',
    text: `${String((i * 5) % 24).padStart(2, '0')}:20 恢复`,
    x: 60 + i * 32,
    w: 60,
    h: 13,
  }));
  for (const kind of ['7d', 'weekly']) {
    const out = placeQuotaLabels({ peaks: dailyPeaks.slice(0, 2), resets: weekResets, kind, win: 'short', bounds });
    assert.equal(out.resets.length, 0, `${kind} 5 小时图不写恢复文字标签`);
    assert.equal(out.peaks.length, 2);
    assertBoxesDisjoint(out.peaks, 6, 3);
    checkInside(out.peaks);
  }

  // 近 7 天的 7 天额度图：恢复标签照写且不与最高标签重叠
  const longResets = [
    { key: 'claude', text: '12月15日恢复', x: 160, w: 72, h: 13 },
    { key: 'codex', text: '12月18日恢复', x: 430, w: 72, h: 13 },
  ];
  const longOut = placeQuotaLabels({ peaks: dailyPeaks.slice(0, 2), resets: longResets, kind: '7d', win: 'long', bounds });
  assert.equal(longOut.peaks.length, 2);
  assert.ok(longOut.resets.length >= 1);
  assertBoxesDisjoint([...longOut.peaks, ...longOut.resets], 6, 3);
  checkInside([...longOut.peaks, ...longOut.resets]);

  // 窄宽下三家最高点都在同一点 100%：也能错开不重叠
  const narrow = { left: 42, right: 226, top: 2, bottom: 172, plotTop: 28 };
  const stacked = [
    { key: 'claude', text: 'Claude Code 最高 100%', x: 130, y: 28, w: 126, h: 14 },
    { key: 'codex', text: 'Codex 最高 100%', x: 130, y: 28, w: 94, h: 14 },
    { key: 'gemini', text: 'Antigravity 最高 100%', x: 130, y: 28, w: 120, h: 14 },
  ];
  const stackedOut = placeQuotaLabels({ peaks: stacked, resets: [], kind: 'daily', win: 'long', bounds: narrow });
  assert.equal(stackedOut.peaks.length, 3);
  assertBoxesDisjoint(stackedOut.peaks, 6, 3);
  checkInside(stackedOut.peaks, narrow);
});
