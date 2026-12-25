// 读阵型文件：自带的都读得懂、写错了一次报全、自己加和去掉（lib/formation-file.mjs，格式见 投稿阵型.md）
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { fixture } from './fixture.mjs';
import { parseFormation } from '../lib/formation-file.mjs';

const REPO = fileURLToPath(new URL('..', import.meta.url));
const BUILTIN = ['单挑', '自查', '探路', '蜂群', '图纸', '循环', '逐件', '写审改', '赛马']; // 页面上的先后
const builtin = (name) => fs.readFileSync(path.join(REPO, 'formations', `${name}.md`), 'utf8');

const GOOD = [
  '---', // 1
  '阵型: 试试',
  '难在哪: 说不准',
  '一句话: 一个写，一个审。',
  '用在: 难题', // 5
  '别用: 小活',
  '好在哪: 多一双眼睛',
  '依据: 没比过',
  '类别: 传统框架',
  '来自: 我', // 10
  '---',
  '',
  '## 谁上',
  '- 甲：写代码',
  '- 乙：审查', // 15
  '',
  '## 怎么配合',
  '1. 甲 写',
  '   > 照着做。',
  '2. 乙 审', // 20
  '3. 甲 改',
  '',
  '## 什么时候停',
  '- 走完就停',
];
// 按行号换掉几行。给数组是换成好几行，给 [] 是删掉这一行，后面的行号跟着变
const edit = (changes = {}) => GOOD.flatMap((row, i) => changes[i + 1] ?? row).join('\n');

// expected：[行号, 要出现的字]，一条不多一条不少
function wrong(changes, expected) {
  const { ok, errors, plan } = parseFormation(typeof changes === 'string' ? changes : edit(changes));
  assert.deepEqual([ok, plan], [false, null]);
  assert.deepEqual(errors.map((e) => e.line), expected.map(([line]) => line), JSON.stringify(errors, null, 1));
  expected.forEach(([, words], i) => assert.match(errors[i].text, words));
  for (const e of errors) assert.doesNotMatch(e.text, /第 ?\d+ ?行/, '行号只放在 line 里');
}

const seat = (key, name, does, more) => ({ key, name, does, clones: false, prefer: null, differs: null, pack: null, ...more });
const step = (n, kind, seats, say = '', more) => ({ n, do: kind, seats, say, ...more });

test('自带的都读得懂，说明里的例子也是', () => {
  const names = fs.readdirSync(path.join(REPO, 'formations')).filter((n) => n.endsWith('.md')).map((n) => n.slice(0, -3));
  assert.deepEqual(BUILTIN.filter((name) => !names.includes(name)), []);
  for (const name of names) { // 以后收进来的也要读得懂
    const { ok, errors, plan } = parseFormation(builtin(name));
    assert.deepEqual([ok, errors, plan?.name], [true, [], name]);
  }
  const examples = [...fs.readFileSync(path.join(REPO, '投稿阵型.md'), 'utf8').matchAll(/```markdown\r?\n([\s\S]*?)```/g)].map((m) => parseFormation(m[1]));
  assert.deepEqual(examples.map((r) => r.errors), [[], []]);
  assert.equal(examples[1].plan.seats[0].pack, 'superpowers');
});

test('赛马、逐件、循环：整份对一遍', () => {
  assert.deepEqual(parseFormation(builtin('赛马')).plan, {
    v: 1,
    name: '赛马',
    hard: '说不准哪条路对',
    line: '两个 AI 各做一份，谁过得多收谁的。',
    use: '有好几种做法、一次做不对的难题',
    avoid: '做法很明确的活，白花一份钱',
    gain: '一个走进死胡同，还有另一个。最好换一家来比，同一家的错常常错在一处',
    proof: { text: '只用自己的答案，正确率 57.4%；把别家交的也放进来挑，66.2%', url: 'https://github.com/ScalingIntelligence/codemonkeys' },
    kind: '传统框架',
    from: { text: 'CodeMonkeys', url: 'https://github.com/ScalingIntelligence/codemonkeys' },
    seats: [seat('writer', '甲', 'write'), seat('writer2', '乙', 'write', { differs: 'writer' }), seat('reviewer', '裁判', 'review')],
    steps: [
      step(1, 'race', ['writer', 'writer2']),
      step(2, 'pick', ['reviewer'], '先看哪一份把要求都做到了，再看哪一份改得少、好懂。说清为什么选它，另一份里值得借的也写一句。'),
    ],
    stops: { rounds: null, stale: 2, items: null, budget: null, lines: ['挑出一份就停'] },
  });
  assert.deepEqual(parseFormation(builtin('逐件')).plan, {
    v: 1,
    name: '逐件',
    hard: '一长串事，怕做歪',
    line: '拆成几件，做一件审一件，审过了再做下一件。',
    use: '有先后、一件接一件的长活',
    avoid: '一口气能做完的活，或者几件之间互不相干（用蜂群更快）',
    gain: '第一件做歪了当场就改，不会带着错做到最后。每件都是新对话，不会越做越糊涂',
    proof: { text: '没比过', url: null },
    kind: '外置 harness',
    from: { text: 'Superpowers', url: 'https://github.com/obra/superpowers' },
    seats: [seat('reader', '工头', 'read'), seat('writer', '甲', 'write'), seat('reviewer', '乙', 'review')],
    steps: [
      step(1, 'split', ['reader'], '每一件都要能单独做完、单独检查。排好先后，后一件要用到前一件的什么，写清楚。'),
      step(2, 'write', ['writer'], '只做这一件。后面几件不要提前做。'),
      step(3, 'review', ['reviewer'], '先看这一件要求的做到没有、有没有多做，再看写得好不好。'),
      step(4, 'fix', ['writer']),
      step(5, 'each', [], '', { from: 2, to: 4 }),
    ],
    stops: { rounds: null, stale: 2, items: 5, budget: null, lines: ['每一件都做完就停', '最多 5 件'] },
  });
  assert.deepEqual(parseFormation(builtin('循环')).plan, {
    v: 1,
    name: '循环',
    hard: '改来改去老不对',
    line: '做完就验，没过就换个新对话接着改，过了才停。',
    use: '有测试、能自动判对错的活',
    avoid: '对不对要靠人看的活，比如文案、样式',
    gain: '每一轮都是清醒的新对话，不会越改越乱；最后留下最好的那一轮',
    proof: { text: '时间拉长以后，定期换新对话的那一组，前期进展每次都更快', url: 'https://arxiv.org/abs/2611.33893' },
    kind: '外置 harness',
    from: { text: 'Ralph', url: 'https://github.com/snarktank/ralph' },
    seats: [seat('writer', '甲', 'write')],
    steps: [step(1, 'write', ['writer']), step(2, 'check', [], '', { to: 1 })],
    stops: { rounds: 4, stale: 2, items: null, budget: null, lines: ['验收都过了就停', '最多 4 轮', '连着 2 轮没有变好就停'] },
  });
});

test('其他写法：带分身、最好是哪家、好几行话、花多少', () => {
  assert.deepEqual(parseFormation(builtin('探路')).plan.seats, [seat('writer', '主将', 'write', { clones: true })]);
  assert.equal(parseFormation(builtin('探路')).plan.steps[0].do, 'scout');
  assert.equal(parseFormation(builtin('蜂群')).plan.steps[0].do, 'lead');
  assert.deepEqual(parseFormation(builtin('写审改')).plan.seats.map((s) => s.prefer), ['codex', 'claude']);
  assert.equal(parseFormation(edit({ 14: '- 甲：写代码，最好是 DeepSeek Harness' })).plan.seats[0].prefer, 'deepseek');
  const { steps } = parseFormation(builtin('图纸')).plan;
  assert.deepEqual(steps.map((s) => [s.do, s.seats]), [['plan', ['reader']], ['ok', []], ['write', ['writer']]]);
  assert.match(steps[0].say, /^写给不懂代码的人看.*\n有歧义的地方.*建议。$/);
  assert.equal(parseFormation(edit({ 24: ['- 走完就停', '- 最多花 150 万'] })).plan.stops.budget, 1500000);
});

test('Windows 的换行、BOM、全角半角标点，读出来都一样', () => {
  const plan = parseFormation(edit()).plan;
  const loose = edit({ 14: '- 甲: 写代码', 18: '1、甲 写。', 20: '2) 乙 审' }).replace(/^(\S+): /gm, '$1：').replaceAll('\n', '\r\n');
  assert.match(loose, /阵型：试试\r\n/);
  assert.deepEqual(parseFormation('\uFEFF' + loose), { ok: true, errors: [], plan });
  const seats = parseFormation(edit({ 15: '- 乙:审查,最好是 claude code、最好和 甲 不同家' })).plan.seats;
  assert.deepEqual(seats[1], seat('reviewer', '乙', 'review', { prefer: 'claude', differs: 'writer' }));
  wrong(edit({ 9: '类别: 别的' }).replaceAll('\n', '\r\n'), [[9, /类别/]]);
});

test('好几处错一次报全，按行号排', () => {
  wrong({ 3: '难在哪: 一二三四五六七八九十一二三', 14: '- 甲：写代码，最好是 Cursor', 18: '1. 甲 飞', 24: '- 最多 5 件' }, [
    [3, /最多 12 个字，现在有 13 个，要去掉 1 个/],
    [14, /Cursor.*Codex、Claude Code、Antigravity/],
    [18, /不认得「甲 飞」.*「谁 做什么」.*写、带分身写、带分身查，再写、各写一份、挑一份、出图纸、点头、拆单、审、改/],
    [24, /「拆单」/],
  ]);
  wrong('随便写点什么', [[1, /---/], [1, /看不懂「随便写点什么」/], [1, /少了「阵型」「难在哪」/], [1, /## 谁上/], [1, /## 怎么配合/], [1, /## 什么时候停/]]);
  wrong('', [[1, /空的/]]);
});

test('开头那几行', () => {
  wrong({ 1: [] }, [[1, /---/]]);
  wrong({ 11: [] }, [[1, /收尾/]]);
  wrong({ 5: [], 8: [] }, [[1, /少了「用在」「依据」.*没比过/]]);
  wrong({ 6: '别用:', 7: ['好在哪: 甲', '好在哪: 乙', '作者: 我'] }, [[6, /空的/], [8, /两遍/], [9, /看不懂「作者: 我」.*阵型、难在哪/]]);
  wrong({ 8: '依据: 听说很好', 9: '类别: 别的' }, [[8, /链接.*没比过/], [9, /及格线、自带编排、外置 harness、传统框架/]]);
  wrong({ 8: '依据: 比过 http://a.com', 10: '来自: https://a.com' }, [[8, /https:\/\//], [10, /不能只有链接/]]);
  for (const name of ['一二三四五六七', '甲 乙', '../x', 'a/b', 'a.b', 'show', 'OK', '无', 'CON', 'nul', '-abc', 'a'.repeat(21), 'super-试试']) wrong({ 2: `阵型: ${name}` }, [[2, /不能当名字/]]);
  for (const name of ['superpowers', 'oh-my-claudecode', 'a'.repeat(20)]) assert.equal(parseFormation(edit({ 2: `阵型: ${name}` })).plan?.name, name);
});

test('谁上，和谁能做什么', () => {
  wrong({ 14: '- 甲：只看' }, [[18, /「甲」.*「只看」.*不能「写」/]]);
  wrong({ 18: '1. 甲 带分身写' }, [[18, /带分身/]]);
  wrong({ 15: ['- 乙：审查', '- 丙：审查'] }, [[16, /「丙」没有用到/]]);
  wrong({ 15: '- 乙：审查，最好和丁不同家' }, [[15, /没有「丁」.*甲、乙/]]);
  wrong({ 14: '- 甲：写代码，带分身，最好是 Codex' }, [[14, /只有 Claude Code 能带分身/]]);
  wrong({ 15: '- 乙：审查，跑得快' }, [[15, /不认得「跑得快」.*带分身/]]);
  wrong({ 14: '- 甲：画画' }, [[14, /不认得「画画」.*写代码、审查、只看/]]);
  wrong({ 20: '2. 丙 审', 15: [] }, [[19, /没有「丙」/]]);
  wrong({ 15: ['- 乙：审查', '- 丙：审查', '- 丁：审查', '- 戊：审查'], 20: '2. 乙 审', 21: ['3. 丙 审', '4. 丁 审', '5. 戊 审'] }, [[18, /最多 4 个人，现在有 5 个/]]);
});

test('挂外面的 harness：写代码的人才能挂，最多一套，只有 Claude Code 挂得了', () => {
  const seatOf = (row) => parseFormation(edit({ 14: row })).plan?.seats[0];
  assert.deepEqual(seatOf('- 甲：写代码，挂 superpowers'), seat('writer', '甲', 'write', { pack: 'superpowers' }));
  assert.deepEqual(seatOf('- 甲：写代码，带分身，最好是 Claude Code，挂oh-my-claudecode'), seat('writer', '甲', 'write', { clones: true, prefer: 'claude', pack: 'oh-my-claudecode' }));
  wrong({ 14: '- 甲：写代码，挂 superpowers，挂 ecc' }, [[14, /「挂」只能写一个/]]);
  wrong({ 14: '- 甲：写代码，挂 ../x' }, [[14, /「挂 superpowers」.*「\.\.\/x」不像一个名字/]]);
  wrong({ 14: '- 甲：写代码，挂' }, [[14, /不认得「挂」.*挂 superpowers/]]);
  wrong({ 15: '- 乙：审查，挂 superpowers' }, [[15, /只有「写代码」的人能挂/]]);
  wrong({ 14: '- 甲：写代码，挂 superpowers，最好是 Codex' }, [[14, /现在只有 Claude Code 挂得了外面的 harness/]]);
});

test('哪一步前面要有哪一步', () => {
  wrong({ 18: '1. 乙 审', 19: [], 20: [], 21: '2. 甲 改' }, [[18, /先有人写/]]);
  wrong({ 20: [], 21: '2. 甲 改', 15: [] }, [[19, /先有人审/]]);
  wrong({ 21: '3. 乙 改' }, [[21, /甲 改/]]);
  wrong({ 15: '- 乙：写代码', 20: '2. 乙 写', 21: [] }, [[20, /只能有一个人写/]]);
  wrong({ 15: '- 乙：写代码', 18: '1. 甲、乙 各写一份', 20: [], 21: [] }, [[18, /挑一份/]]);
  wrong({ 15: ['- 乙：写代码', '- 丙：审查'], 18: '1. 甲，乙 各写一份', 20: '2. 丙 挑一份' }, [[22, /挑完就结束/]]);
  wrong({ 15: [], 20: '2. 你 点头', 21: [] }, [[19, /出图纸/]]);
  wrong({ 15: ['- 乙：写代码', '- 丙：审查'], 20: '2. 甲、乙 各写一份', 21: '3. 丙 挑一份' }, [[21, /前面不能先有人写/]]);
  wrong({ 21: '3. 验收，没过就回第 1 步' }, [[21, /两步/]]);
  wrong({ 20: '3. 乙 审', 21: '4. 甲 改' }, [[20, /应该是 2/], [21, /应该是 3/]]);
  wrong({ 21: ['3. 甲 改', '4. 乙 审', '5. 甲 改', '6. 乙 审', '7. 甲 改', '8. 乙 审', '9. 甲 改'] }, [[27, /最多 8 步，现在有 9 步/]]);
  wrong({ 14: '- 甲：只看', 15: [], 18: '1. 甲 出图纸', 20: [], 21: [] }, [[16, /至少要有一步是写/]]);
});

test('拆单以后，每一件走哪几步', () => {
  const split = (more) => ({ 15: ['- 乙：审查', '- 工头：只看'], 18: ['1. 工头 拆单', '2. 甲 写'], 20: '3. 乙 审', 21: ['4. 甲 改', '5. 每一件都走第 2 到 4 步'], ...more });
  assert.deepEqual(parseFormation(edit(split())).errors, []);
  wrong(split({ 21: ['4. 甲 改', '5. 每一件都走第 1 到 4 步'] }), [[24, /应该写「每一件都走第 2 到 4 步」/]]);
  wrong(split({ 21: '4. 甲 改' }), [[19, /「5\. 每一件都走第 2 到 4 步」/]]);
  wrong({ 21: '3. 每一件都走第 1 到 2 步' }, [[21, /先有一步「拆单」/]]);
  wrong({ 15: ['- 乙：审查', '- 工头：只看'], 18: ['1. 工头 拆单', '2. 乙 审', '3. 甲 写'], 20: '4. 乙 审', 21: ['5. 甲 改', '6. 每一件都走第 2 到 5 步'] },
    [[20, /先有人写/], [20, /第一步必须是「写」/]]);
});

test('什么时候停：只认那几种，还要和步骤对得上', () => {
  wrong({ 24: '- 差不多就停' }, [[24, /走完就停、验收都过了就停.*最多花 150 万/]]);
  wrong({ 24: ['- 验收都过了就停', '- 最多 3 轮'] }, [[24, /没有「验收，没过就回第 1 步」/], [25, /没有「验收，没过就回第 1 步」/]]);
  wrong({ 24: ['- 走完就停', '- 走完就停'] }, [[25, /重复/]]);
  const loop = { 15: [], 20: '2. 验收，没过就回第 1 步', 21: [] };
  assert.equal(parseFormation(edit({ ...loop, 24: '- 最多 6 轮' })).plan.stops.rounds, 6);
  wrong({ ...loop, 24: '- 最多 9 轮' }, [[22, /1 到 6/]]);
});

test('不能带代码、HTML 和别的内容，也不能太长', () => {
  wrong({ 19: ['```sh', 'rm -rf /', '```'] }, [[19, /代码/]]);
  wrong('```markdown\n' + edit() + '\n```', [[1, /框住/]]);
  wrong({ 19: '   > 看 <b>这里</b>' }, [[19, /HTML/]]);
  wrong({ 12: '前言', 24: ['- 走完就停', '', '## 备注', '随便写'] }, [[12, /看不懂「前言」/], [26, /「## 谁上」「## 怎么配合」「## 什么时候停」/]]);
  wrong({ 19: `   > ${'字'.repeat(650)}` }, [[19, /最多 600 个字，现在有 650 个，要去掉 50 个/]]);
  wrong({ 19: `   > ${'字'.repeat(3000)}` }, [[1, /最多 8 KB/]]);
});

// 临时的中控目录里跑，不碰真的 state。自带的只放这 9 个，以后收了新的，这里不用跟着改
async function setup(t) {
  const f = await fixture(t);
  fs.copyFileSync(path.join(REPO, 'lib/formation-file.mjs'), path.join(f.home, 'lib/formation-file.mjs'));
  const dir = path.join(f.home, 'formations');
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(dir);
  for (const name of BUILTIN) fs.writeFileSync(path.join(dir, `${name}.md`), builtin(name));
  const F = await import(pathToFileURL(path.join(f.home, 'lib/formation-file.mjs')));
  return { ...f, F, mine: path.join(f.C.STATE, 'formations') };
}

test('列出来：自带的在前，自己加的读不懂不影响别的', async (t) => {
  const { F, root, mine } = await setup(t);
  assert.deepEqual([F.formationNames(), F.brokenFormations()], [BUILTIN, []]);

  fs.mkdirSync(mine, { recursive: true });
  const put = (name, text) => fs.writeFileSync(path.join(mine, name), text);
  put('试试.md', edit());
  put('坏的.md', edit({ 2: '阵型: 坏的', 18: '1. 甲 飞' }));
  put('改名.md', edit());
  put('赛马.md', edit({ 2: '阵型: 赛马' }));
  put('太大.md', '字'.repeat(20000));
  put('笔记.txt', '不是阵型');
  fs.mkdirSync(path.join(mine, '文件夹.md'));
  if (process.platform !== 'win32') { // Windows 上建快捷方式要管理员权限
    fs.writeFileSync(path.join(root, '外面.md'), edit({ 2: '阵型: 外面' }));
    fs.symlinkSync(path.join(root, '外面.md'), path.join(mine, '外面.md'));
  }
  assert.deepEqual(F.listFormations().map((p) => [p.name, p.mine]), [...BUILTIN.map((name) => [name, false]), ['试试', true]]);
  const broken = Object.fromEntries(F.brokenFormations().map((b) => [b.file, b.errors]));
  assert.deepEqual(Object.keys(broken).sort(), ['坏的.md', '太大.md', '改名.md', '赛马.md'].sort());
  assert.deepEqual([broken['坏的.md'][0].line, broken['改名.md'][0].line, broken['赛马.md'][0].line], [18, 2, 2]);
  assert.match(broken['改名.md'][0].text, /文件名是「改名」.*「试试」/);
  assert.match(broken['太大.md'][0].text, /最多 8 KB/);

  assert.equal(F.getFormation('没有'), null);
  assert.equal(F.readFormationText('没有'), null);
  assert.equal(F.readFormationText('../formations/赛马'), null);
  assert.equal(F.readFormationText('赛马'), builtin('赛马'), '重名时给自带的');

  // 别人往拿到的那份上加东西，不影响下一次；文件改了，下一次就是新的
  F.getFormation('试试').seats[0].cast = { name: '后端大师' };
  assert.deepEqual(F.getFormation('试试'), parseFormation(edit()).plan);
  put('试试.md', edit({ 4: '一句话: 换了一种说法。' }));
  assert.equal(F.getFormation('试试').line, '换了一种说法。');
});

test('自己加一个：重名不收，去掉只是挪走，还能再加', async (t) => {
  const { F, mine } = await setup(t);
  assert.deepEqual(F.addFormation(edit()), { ok: true, name: '试试' });
  assert.equal(fs.readFileSync(path.join(mine, '试试.md'), 'utf8'), edit());
  assert.equal(F.listFormations().at(-1).mine, true);

  const refused = (text) => {
    const r = F.addFormation(text);
    assert.equal(r.ok, false);
    return r.errors;
  };
  const again = refused(edit());
  assert.deepEqual(again.map((e) => e.line), [2]);
  assert.match(again[0].text, /已经加过「试试」/);
  const more = refused(edit({ 2: '阵型: 赛马', 18: '1. 甲 飞' }));
  assert.deepEqual(more.map((e) => e.line), [2, 18], '重名和别的错一起报');
  assert.match(more[0].text, /自带/);
  refused(edit({ 2: '阵型: ../x' }));
  assert.deepEqual(fs.readdirSync(mine), ['试试.md']);

  assert.deepEqual([F.removeFormation('赛马'), F.removeFormation('../试试')], [false, false], '自带的去不掉');
  assert.equal(F.removeFormation('试试'), true);
  assert.equal(F.removeFormation('试试'), false);
  assert.deepEqual([F.formationNames(), F.brokenFormations()], [BUILTIN, []]);
  const gone = path.join(mine, '去掉的');
  assert.deepEqual(fs.readdirSync(gone), ['试试.md']);

  assert.deepEqual(F.addFormation(edit({ 4: '一句话: 第二份。' })), { ok: true, name: '试试' });
  assert.equal(F.getFormation('试试').line, '第二份。');
  assert.equal(F.removeFormation('试试'), true);
  assert.equal(fs.readdirSync(gone).length, 2, '第一次去掉的那份还在');
  assert.equal(fs.readFileSync(path.join(gone, '试试.md'), 'utf8'), edit());
});
