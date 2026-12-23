// 团队页「技能库」不碰页面的部分（app/public/skills.js）：来源、职位、搜索、摘要四种筛选叠加，分组和数量，
// 路径缩短（Mac 和 Windows 两种写法），只有名字的自带技能收成一组，重名的行分得开，
// 后台还在问 Codex 时隔 2 秒再要一次、数据没变不叫页面重画；以及页面骨架接没接上。
// 在假页面里真的画出来的那几条在 test/main-switch-ui.test.mjs 末尾（用那边现成的假页面）。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { HOME, sk, sampleNative } from './skills-sample.mjs';

const PUBLIC = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'app', 'public');
const read = (file) => fs.readFileSync(path.join(PUBLIC, file), 'utf8');

// 同 quota-age.js：不碰页面的部分挂在 globalThis 上，Node 里直接用
await import('../app/public/skills.js');
const zk = globalThis.zkSkills;

test('筛选：来源、职位、搜索、摘要四类能叠加', () => {
  const data = sampleNative();
  const keys = (f) => zk.filterSkills(data, f).map((s) => s.key).join('');

  // 来源：选某一家，这一家看得到的都算（被同名盖住的 e 也在 Antigravity 里）
  assert.equal(keys({}), 'abcdefigh');
  assert.equal(keys({ source: 'all' }), 'abcdefigh');
  assert.equal(keys({ source: 'claude' }), 'acgh');
  assert.equal(keys({ source: 'codex' }), 'bcdfi');
  assert.equal(keys({ source: 'gemini' }), 'bcde');
  assert.equal(keys({ source: 'project' }), 'd');
  assert.equal(keys({ source: 'zk' }), '');
  // 职位：后台算好的「实际能用的全部」，坐在不同家的职位结果不同
  assert.equal(keys({ role: 'pm' }), 'acgh');
  assert.equal(keys({ role: 'backend' }), 'bcdfi');
  assert.equal(keys({ role: '没有这个职位' }), '');
  // 搜索：名字、文件夹名、简介，不分大小写，几个词都要对得上
  assert.equal(keys({ q: 'DEPLOY' }), 'de');
  assert.equal(keys({ q: 'deploy 上线' }), 'e');
  assert.equal(keys({ q: 'deploy-old' }), 'e');
  assert.equal(keys({ q: '表单' }), 'b');
  assert.equal(keys({ q: '   ' }), 'abcdefigh');
  // 摘要里的四类
  assert.equal(keys({ kind: 'everywhere' }), 'c');
  assert.equal(keys({ kind: 'conflict' }), 'defi');
  assert.equal(keys({ kind: 'sameName' }), 'ab');
  assert.equal(keys({ kind: 'problem' }), 'd');
  // 叠加
  assert.equal(keys({ source: 'gemini', role: 'backend' }), 'bcd');
  assert.equal(keys({ source: 'gemini', role: 'backend', q: 'pdf' }), 'b');
  assert.equal(keys({ source: 'gemini', role: 'backend', q: 'pdf', kind: 'sameName' }), 'b');
  assert.equal(keys({ source: 'gemini', role: 'backend', q: 'pdf', kind: 'everywhere' }), '');
  assert.equal(keys({ role: 'pm', kind: 'everywhere' }), 'c');
  assert.equal(keys({ source: 'codex', kind: 'problem' }), 'd');

  // 重名的组：选了哪一家只看这一家的；按职位看只算这个职位坐的那一家（后端大师在 Codex 上，不算 Antigravity 的重名）
  const conflicts = (f) => zk.conflictGroups(data, f).map((c) => `${c.engine}:${c.name}`);
  assert.deepEqual(conflicts({}), ['codex:imagegen', 'gemini:deploy']);
  assert.deepEqual(conflicts({ source: 'codex' }), ['codex:imagegen']);
  assert.deepEqual(conflicts({ source: 'gemini' }), ['gemini:deploy']);
  assert.deepEqual(conflicts({ source: 'claude' }), []);
  assert.deepEqual(conflicts({ source: 'project' }), ['gemini:deploy']);
  assert.deepEqual(conflicts({ role: 'pm' }), []);
  assert.deepEqual(conflicts({ role: 'backend' }), ['codex:imagegen']);
  assert.equal(keys({ role: 'backend', kind: 'conflict' }), 'fi');
  assert.deepEqual(conflicts({ role: 'backend', q: '画图' }), ['codex:imagegen']);
  // 同名不同内容的组：按职位看也只留和这个职位坐的那一家有关的
  const same = (f) => zk.sameNameGroups(data, f).map((g) => g.name);
  assert.deepEqual(same({}), ['pdf']);
  assert.deepEqual(same({ source: 'claude' }), ['pdf']);
  assert.deepEqual(same({ source: 'project' }), []);
  assert.deepEqual(same({ role: 'backend' }), ['pdf']);
  assert.deepEqual(same({ q: 'word' }), []);
  const withCgSame = {
    ...data,
    sameName: [
      ...data.sameName,
      { name: 'cg-only', engines: ['claude', 'gemini'], items: [{ key: 'c', file: data.skills[2].file, real: data.skills[2].real, folder: 'docx', scope: 'shared', engines: { claude: 'active', codex: null, gemini: 'active' } }] },
    ],
  };
  assert.deepEqual(zk.sameNameGroups(withCgSame, { role: 'backend' }).map((g) => g.name), ['pdf']);
  assert.deepEqual(zk.sameNameGroups(withCgSame, { role: 'pm' }).map((g) => g.name), ['pdf', 'cg-only']);

  // 摘要的四个数：在来源、职位、搜索筛过以后算；点了哪一类不影响这几个数
  assert.deepEqual(zk.summarize(data, {}), { everywhere: 1, conflict: 2, sameName: 1, problem: 1 });
  assert.deepEqual(zk.summarize(data, { kind: 'problem' }), zk.summarize(data, {}));
  assert.deepEqual(zk.summarize(data, { source: 'claude' }), { everywhere: 1, conflict: 0, sameName: 1, problem: 0 });
  assert.deepEqual(zk.summarize(data, { source: 'codex', role: 'backend', q: 'deploy' }), { everywhere: 0, conflict: 0, sameName: 0, problem: 1 });

  // 「按来源看」每一项的数量；中控分配数的是中控技能库里有几个
  assert.deepEqual(zk.sourceCounts(data, 3), { all: 9, claude: 4, codex: 5, gemini: 4, project: 1, zk: 3 });
  assert.equal(zk.sourceCounts(data).zk, 0);

  // 一个职位：坐在哪一家、一共能用几个、其中中控分配几个
  assert.deepEqual(zk.roleSummary(data, 'backend'), { engine: 'codex', total: 5, assigned: 0, covering: null });
  assert.equal(zk.roleSummary(data, '没有这个职位'), null);
  assert.equal(zk.roleSummary(null, 'pm'), null);
});

test('分组和数量：按来源分组，只有名字的自带技能收成一组、不占大行', () => {
  const data = sampleNative();
  const groups = zk.groupSkills(data.skills);
  assert.deepEqual(
    groups.map((g) => [g.id, g.label, g.count, g.bare]),
    [
      ['user', '个人', 3, false],
      ['project', '项目', 1, false],
      ['shared', '共用', 2, false],
      ['system', '自带', 1, false],
      ['bare-claude', 'Claude Code 自带', 2, true],
    ],
  );
  // 只有名字的两个都在那一组里，别的组里一个也没有
  assert.deepEqual(groups.find((g) => g.bare).items.map((s) => s.name), ['review', 'init']);
  assert.equal(groups.filter((g) => !g.bare).every((g) => g.items.every((s) => !s.nameOnly)), true);
  assert.equal(groups.reduce((n, g) => n + g.count, 0), data.skills.length);

  // 选了某一家也按来源分组，数量跟着筛选走
  assert.deepEqual(zk.groupSkills(zk.filterSkills(data, { source: 'codex' })).map((g) => [g.label, g.count]), [['个人', 1], ['项目', 1], ['共用', 2], ['自带', 1]]);
  // 中控的排最后
  const withZk = zk.groupSkills([sk('z', '发布', { scope: 'zk', zkId: '发布' }), ...data.skills]);
  assert.deepEqual(withZk.map((g) => g.id), ['user', 'project', 'shared', 'system', 'bare-claude', 'zk']);
  assert.equal(withZk.at(-1).label, 'Yggdrasil');
  assert.deepEqual(zk.groupSkills([]), []);
});

test('路径缩短：用户目录换成 ~，Mac 和 Windows 两种写法都认；太长中间省略', () => {
  assert.equal(zk.shortPath('/Users/me/.claude/skills/pdf', '/Users/me'), '~/.claude/skills/pdf');
  assert.equal(zk.shortPath('/Users/me', '/Users/me/'), '~');
  assert.equal(zk.shortPath('/Users/me2/.claude', '/Users/me'), '/Users/me2/.claude', '名字只是开头一样的别的用户目录不换');
  assert.equal(zk.shortPath('/users/me/x', '/Users/me'), '/users/me/x', '不是 Windows 的写法照原样比');
  assert.equal(zk.shortPath('/work/甲/.agents/skills', '/Users/me'), '/work/甲/.agents/skills');
  assert.equal(zk.shortPath('', '/Users/me'), '');
  assert.equal(zk.shortPath('/a/b', ''), '/a/b');

  // Windows：不分大小写，正反斜杠都认，后面的分隔符保持原样
  const WIN = 'C:\\Users\\Me';
  assert.equal(zk.shortPath('C:\\Users\\Me\\.codex\\skills\\pdf', WIN), '~\\.codex\\skills\\pdf');
  assert.equal(zk.shortPath('c:\\users\\me\\.codex\\skills', WIN), '~\\.codex\\skills');
  assert.equal(zk.shortPath('C:/Users/Me/.agents/skills', WIN), '~/.agents/skills');
  assert.equal(zk.shortPath('C:\\Users\\Me2\\x', WIN), 'C:\\Users\\Me2\\x');
  assert.equal(zk.shortPath('D:\\work\\x', WIN), 'D:\\work\\x');

  // 上一级目录
  assert.equal(zk.dirOf('/a/b/SKILL.md'), '/a/b');
  assert.equal(zk.dirOf('C:\\a\\b\\SKILL.md'), 'C:\\a\\b');
  assert.equal(zk.dirOf(''), '');

  // 一句话里的用户目录也换（后台给的「谁生效」那句带着完整路径）
  assert.equal(zk.tildeText('个人（/Users/me/.gemini/config/skills/x/SKILL.md）生效', '/Users/me'), '个人（~/.gemini/config/skills/x/SKILL.md）生效');
  assert.equal(zk.tildeText('/Users/me2/x 和 /Users/me/x', '/Users/me'), '/Users/me2/x 和 ~/x');
  assert.equal(zk.tildeText('个人（c:\\users\\me\\.codex\\skills\\x\\SKILL.md）生效', WIN), '个人（~\\.codex\\skills\\x\\SKILL.md）生效');
  assert.equal(zk.tildeText('两份都在', '/Users/me'), '两份都在');

  // 太长中间省略：开头和结尾（技能自己的文件夹）都留着
  assert.equal(zk.midTrim('abcdefghij', 7), 'ab…ghij');
  assert.equal(zk.midTrim('short', 46), 'short');
  const long = zk.midTrim('~/.claude/plugins/cache/market/plugin/1.2.3/skills/frontend-design', 46);
  assert.equal(Array.from(long).length, 46);
  assert.ok(long.startsWith('~/.claude/'), long);
  assert.ok(long.endsWith('/skills/frontend-design'), long);
  assert.ok(long.includes('…'), long);

  // 链接：对着各家扫的目录认出是哪一家这边的链接
  const data = sampleNative();
  assert.equal(zk.linkNote(data.skills.find((s) => s.key === 'c'), data), 'Claude Code 这边是链接');
  assert.equal(zk.linkNote({ links: [`${HOME}/.agents/skills/x/SKILL.md`] }, data), 'Codex、Antigravity 这边是链接');
  assert.equal(zk.linkNote({ links: ['/somewhere/else/x/SKILL.md'] }, data), '另有 1 处链接到这里');
  assert.equal(zk.linkNote({ links: [] }, data), '');
});

test('重名的行分得开：文件夹名不同写文件夹名，不然写来源，再不然写所在的目录', () => {
  const data = sampleNative();
  const labels = zk.dupLabels(data.skills, HOME);
  // pdf 两份文件夹名一样，来源不同
  assert.deepEqual([labels.get('a'), labels.get('b')], ['个人', '共用']);
  // deploy 两份文件夹名不同
  assert.deepEqual([labels.get('d'), labels.get('e')], ['文件夹 deploy', '文件夹 deploy-old']);
  assert.deepEqual([labels.get('i'), labels.get('f')], ['个人', '自带']);
  // 名字只出现一次的、只有名字的自带技能不标
  assert.equal(labels.has('c'), false);
  assert.equal(labels.has('g'), false);
  // 同一个名字的几行，说法各不相同
  for (const name of ['pdf', 'deploy', 'imagegen']) {
    const got = data.skills.filter((s) => s.name === name).map((s) => labels.get(s.key));
    assert.equal(new Set(got).size, got.length, name);
  }
  // 文件夹名、来源都一样：写所在的目录
  const twins = [sk('x', 'lint', { dir: `${HOME}/.claude/skills/pack-a/lint` }), sk('y', 'lint', { dir: `${HOME}/.claude/skills/pack-b/lint` })];
  const where = zk.dupLabels(twins, HOME);
  assert.deepEqual([where.get('x'), where.get('y')], ['~/.claude/skills/pack-a/lint', '~/.claude/skills/pack-b/lint']);
  // 筛到只剩一份就不用标了
  assert.equal(zk.dupLabels(zk.filterSkills(data, { source: 'claude' }), HOME).size, 0);
});

test('读数据的节奏：后台还在问 Codex 就隔 2 秒再要一次，问完就停；数据的 updated 没变不叫页面重画列表', async () => {
  const replies = [
    { updated: 1, refreshing: true },
    { updated: 1, refreshing: true },
    { updated: 2, refreshing: false },
    { updated: 2, refreshing: false },
    { updated: 2, refreshing: false },
  ];
  const calls = [];
  const timers = [];
  const changes = [];
  const store = zk.createStore({
    load: async (q) => {
      calls.push(q);
      return replies[calls.length - 1];
    },
    later: (fn, ms) => {
      timers.push({ fn, ms, off: false });
      return timers.length;
    },
    cancel: (id) => {
      timers[id - 1].off = true;
    },
    now: () => 5000,
    onChange: (c) => changes.push(c.list),
  });

  // 第一次：先扫盘的结果，后台还在问 Codex → 列表要画，2 秒后再要
  await store.ask({ project: '甲' });
  assert.deepEqual(calls, [{ project: '甲', refresh: false }]);
  assert.deepEqual(changes, [false, true], '开始读只是状态变了，读回来才画列表');
  assert.equal(store.state.data.updated, 1);
  assert.equal(store.state.at, 5000);
  assert.deepEqual(timers.map((t) => t.ms), [2000]);
  assert.equal(store.polling(), true);

  // 2 秒到了再要一次：还在问、updated 没变 → 不重画，接着等
  timers[0].fn();
  await store.wait();
  assert.equal(calls.length, 2);
  assert.deepEqual(calls[1], { project: '甲', refresh: false }, '接着要的那一次不带强制重查');
  assert.deepEqual(changes.slice(2), [false, false], '数据没变不重画');
  assert.deepEqual(timers.map((t) => t.ms), [2000, 2000]);

  // 问完了：updated 变了 → 重画一次，不再接着要
  timers[1].fn();
  await store.wait();
  assert.deepEqual(changes.slice(4), [false, true]);
  assert.equal(timers.length, 2);
  assert.equal(store.polling(), false);

  // 「重新扫描」：带强制重查；读回来的还是同一份 → 不重画；扫描中的标记读完就收起
  const scan = store.ask({ project: '甲', refresh: true });
  assert.equal(store.state.scanning, true);
  await scan;
  assert.deepEqual(calls.at(-1), { project: '甲', refresh: true });
  assert.deepEqual(changes.slice(6), [false, false]);
  assert.equal(store.state.scanning, false);

  // 换了项目：哪怕 updated 一样也要重画
  await store.ask({ project: '乙' });
  assert.deepEqual(changes.slice(8), [false, true]);
  assert.equal(store.state.project, '乙');
});

test('读数据：等着再要的时候又要了一次，原来那次不再重复；没读到写清原因；同时要了两次只认后一次', async () => {
  // 等着 2 秒后再要的时候用户点了「重新扫描」：原来定的那一次取消
  const timers = [];
  let n = 0;
  const store = zk.createStore({
    load: async () => ({ updated: 1, refreshing: ++n === 1 }),
    later: (fn) => {
      timers.push({ fn, off: false });
      return timers.length;
    },
    cancel: (id) => {
      timers[id - 1].off = true;
    },
  });
  await store.ask({ project: null });
  assert.equal(store.polling(), true);
  await store.ask({ project: null, refresh: true });
  assert.equal(timers[0].off, true);
  assert.equal(store.polling(), false);

  // 没读到：原因写进 error，手上没有清单时要重画（换成出错的说明）
  const changes = [];
  const failing = zk.createStore({
    load: async () => {
      throw new Error('没有这个项目');
    },
    onChange: (c) => changes.push(c.list),
  });
  await failing.ask({ project: '丢了' });
  assert.equal(failing.state.error, '没有这个项目');
  assert.equal(failing.state.data, null);
  assert.equal(failing.state.loading, false);
  assert.deepEqual(changes, [false, true]);

  // 同时要了两次：先要的那次后回来，不能盖掉后要的
  let release;
  const racing = zk.createStore({
    load: ({ project }) => (project === '慢' ? new Promise((done) => (release = () => done({ updated: 9 }))) : Promise.resolve({ updated: 3 })),
  });
  const slow = racing.ask({ project: '慢' });
  await racing.ask({ project: '快' });
  release();
  await slow;
  assert.equal(racing.state.data.updated, 3);
  assert.equal(racing.state.project, '快');
});

test('页面骨架：skills.js 在 roles.js 之前引入，页头有「重新扫描」，roles.js 把技能库交给它画；这一段样式只用变量、不加一直动的效果', () => {
  const html = read('index.html');
  assert.ok(html.indexOf('src="/skills.js"') > html.indexOf('src="/app.js"'), 'skills.js 要在 app.js 之后');
  assert.ok(html.indexOf('src="/skills.js"') < html.indexOf('src="/roles.js"'), 'skills.js 要在 roles.js 之前');
  assert.match(html, /id="skillRescanBtn"[^>]*>重新扫描</);
  assert.match(html, /id="skillScanInfo"/);
  assert.match(html, /id="openSkillsBtn"[^>]*>打开技能目录</);
  assert.match(html, /id="skillLib"/);

  const roles = read('roles.js');
  assert.match(roles, /window\.skillsView\?\.render\(\{ stateChanged: !same \}\)/);
  assert.match(roles, /window\.skillsView\?\.init\(\{ zkNodes: libNodes, friendlyErr, busy: \(\) => pending > 0 \}\)/);
  assert.match(roles, /if \(tab === 'skills' && pending\) return;/, '分配开关保存中先不重画，这一条还在');
  assert.match(roles, /skills: '看 Claude Code、Codex、Antigravity 和当前项目各自装了什么技能/);
  assert.match(roles, /这个职位一共能用 \$\{n\} 个技能/);

  // 页面上该有的几句
  const js = read('skills.js');
  for (const text of ['按来源看', '按职位看', '正在向 Codex 核对…', '重新扫描', '只有名字，没有本地文件', '这个项目自己没带技能', '没有这个目录', '按目录扫的', '得到的', '被同名的盖住', '里关着', '没写简介', '没有开头说明', '上次干活时没加载', '打开文件夹', '复制路径', '在 Claude Code 里叫']) {
    assert.ok(js.includes(text), `skills.js 里应该有「${text}」`);
  }
  assert.equal(js.includes('没有开头那段'), false, '统一写「没有开头说明」，不再写「没有开头那段」');
  assert.match(js, /refresh=1/);
  assert.match(js, /\/api\/skills\/native\/open/);
  // 不碰页面的部分不依赖页面：Node 里能直接用（上面几条测试就是这么用的），页面部分在有 document 时才建
  assert.match(js, /if \(typeof document === 'undefined'\) return;/);

  // 样式：这一段在 style.css 末尾，颜色只用变量，不加动效（转圈用现成的 .spin）
  const css = read('style.css');
  const at = css.indexOf('/* 技能库：每家装了什么技能');
  assert.ok(at > 0, 'style.css 里应该有技能库那一段');
  const block = css.slice(at);
  assert.doesNotMatch(block, /animation|@keyframes/);
  assert.deepEqual([...block.matchAll(/#[0-9a-fA-F]{3,8}\b/g)].map((m) => m[0]), []);
  assert.match(block, /\.seg\.skl-src \{[^}]*flex-wrap: wrap/, '来源那一排窄了能换行');
  assert.match(block, /\.skl-eng\.none \{[^}]*\}/);
  assert.doesNotMatch(block, /\.skl-eng\.none \{[^}]*opacity:\s*0\.4/, '读不到的小标记不再压到 0.4 不透明度');
  assert.match(block, /@container roles \(max-width: 760px\)[\s\S]*contain-intrinsic-size:/, '窄窗口有单独的排法和行高估计');
});
