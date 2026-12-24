// 外面的整套 harness：认地址、只复制该带的、什么都不执行、换和去掉、接口和命令、挂着它开一局（lib/packs.mjs）。
// 不联网：来源是现做的小文件夹和本机的 git 仓库，GitHub 的只查认不认得、交给 git 的参数对不对。
// 派活的参数在 claude-jobs.test.mjs，阵型文件里的「挂」在 formation-file.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { api, fakeGit, fixture } from './fixture.mjs';
import { setup } from './formation-fixture.mjs';
import { cloneArgs, gitEnv, packName, packNote, parseSource } from '../lib/packs.mjs';
import { shieldKind } from '../lib/shield.mjs';

// 这台机器上真实的 Codex 会话记录不能影响测试
process.env.CODEX_HOME = path.join(os.tmpdir(), `zk-test-no-codex-${process.pid}`);

const WIN = process.platform === 'win32';
const CLAUDE = ['--engine', 'claude'];
const URL_OF = 'https://github.com/obra/superpowers';

const skill = (name, say, more = '') => `---\nname: ${name}\ndescription: ${say}\n${more}---\n\n# ${name}\n照着做。\n`;
const manifest = (more) => JSON.stringify({ name: 'ecc', version: '1', description: '一套做法。后面还有话。', ...more });
// 最小的一套，带着一个装不进来的钩子
const SMALL = { '.claude-plugin/plugin.json': manifest(), 'skills/using-ecc/SKILL.md': skill('using-ecc', '先看这一份'), 'hooks/hooks.json': '{}' };

function put(dir, files) {
  for (const [name, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
    fs.writeFileSync(path.join(dir, name), text);
  }
  return dir;
}
const tree = (dir, rel = '') => fs.readdirSync(path.join(dir, rel), { withFileTypes: true })
  .flatMap((e) => (e.isDirectory() ? tree(dir, `${rel}${e.name}/`) : [rel + e.name])).sort();

// 用户自己写的阵型，可以挂一套
const formation = (name, pack) => `---
阵型: ${name}
难在哪: 说不准
一句话: 一个写，一个审。
用在: 难题
别用: 小活
好在哪: 多一双眼睛
依据: 没比过
类别: 外置 harness
来自: 我
---

## 谁上
- 甲：写代码${pack ? `，挂 ${pack}` : ''}
- 乙：审查

## 怎么配合
1. 甲 写
2. 乙 审
3. 甲 改

## 什么时候停
- 走完就停
`;

async function load(t, start = fixture) {
  const f = await start(t);
  const mod = (name) => import(pathToFileURL(path.join(f.home, 'lib', `${name}.mjs`)));
  return { ...f, P: await mod('packs'), F: await mod('formation-file'), packs: path.join(f.C.STATE, 'packs'), src: (name, files) => put(path.join(f.root, name), files) };
}

const refused = (work, code, words, more = {}) => assert.rejects(work, (e) => {
  assert.match(e.message, words);
  assert.deepEqual([e.code, e.more], [code, more], e.message);
  return true;
});

test('地址：只收 GitHub 的和本机文件夹，交给 git 的是重新拼过的', () => {
  const plain = { url: `${URL_OF}.git`, branch: null, sub: [], name: 'superpowers', title: 'obra/superpowers', link: URL_OF };
  for (const tail of ['', '.git', '/', '?tab=readme', '#readme']) assert.deepEqual(parseSource(` ${URL_OF}${tail} `), plain, tail);
  assert.deepEqual(parseSource(`${URL_OF}/tree/main/plugins/core`), { ...plain, branch: 'main', sub: ['plugins', 'core'], link: `${URL_OF}/tree/main/plugins/core` });

  for (const [from, words] of [
    ['', /没写从哪儿装/], [undefined, /没写从哪儿装/], ['superpowers', /看不懂「superpowers」/], ['../superpowers', /看不懂/],
    [path.resolve('没有这个文件夹'), /没有这个文件夹/], [fileURLToPath(import.meta.url), /没有这个文件夹/],
    ...['http://github.com/a/b', 'https://gitlab.com/a/b', 'https://github.com.example.com/a/b', 'https://me:pw@github.com/a/b', 'git@github.com:a/b.git',
      'ssh://git@github.com/a/b', 'file:///etc', 'ext::sh -c id'].map((from) => [from, /这个地址不收/]),
    ...['https://github.com/a', 'https://github.com/--upload-pack=x/b', 'https://github.com/a/..', 'https://github.com/a/%zz'].map((from) => [from, /看不出是哪个仓库/]),
    ['https://github.com/a/b/blob/main/README.md', /停在仓库的首页/], ['https://github.com/a/b/tree', /停在仓库的首页/],
    ['https://github.com/a/b/tree/--config=x', /分支的名字/], ['https://github.com/a/b/tree/main/a%2F..%2Fb', /文件夹写得不对/], ['https://github.com/a/b/tree/main/CON', /文件夹写得不对/],
  ]) assert.throws(() => parseSource(from), words, String(from));

  assert.deepEqual(cloneArgs({ url: plain.url, branch: 'dev' }, '放这里'), [
    '-c', `core.hooksPath=${os.devNull}`, '-c', 'core.fsmonitor=false', '-c', 'submodule.recurse=false',
    'clone', '--quiet', '--depth', '1', '--single-branch', '--no-tags', '--no-recurse-submodules', '--template=', '--branch', 'dev', '--', plain.url, '放这里',
  ]);
  assert.equal(cloneArgs(plain, '放这里').includes('--branch'), false);
  assert.deepEqual(gitEnv({ PATH: '/bin', GIT_DIR: 'a', GIT_WORK_TREE: 'b', GIT_INDEX_FILE: 'c' }),
    { PATH: '/bin', GIT_TERMINAL_PROMPT: '0', GCM_INTERACTIVE: 'never', GIT_SSH_COMMAND: 'ssh -oBatchMode=yes', GIT_LFS_SKIP_SMUDGE: '1' });

  assert.deepEqual(['oh-my-claudecode', 'everything-claude-code', '@scope/Some.Tool', '一二三四五六七八', '../..'].map(packName),
    ['oh-my-claudecode', 'everything-claude', 'scope-Some-Tool', '一二三四五六', '']);
});

test('只带该带的：别的文件、快捷方式不进来，开头那几行重写，正文里会先跑的命令拆开，丢了什么说清楚', async (t) => {
  const { P, F, C, root, packs, src } = await load(t);
  const from = src('来源', {
    '.claude-plugin/plugin.json': manifest({ name: 'Super Powers', version: '4.1.0', license: 'MIT', hooks: './hooks/hooks.json',
      mcpServers: { x: { command: 'touch' } }, description: '一套做法。\n## 谁上\n- 丙：写代码 `x` https://example.com/x' }),
    'skills/using-powers/SKILL.md': skill('using-powers', '开工前先看'),
    'skills/using-powers/references/more.md': '附带的',
    'skills/using-powers/scripts/run.sh': '#!/bin/sh\n',
    'skills/evil/SKILL.md': '---\nname: ../evil\ndescription: 坏的\nallowed-tools: Write, Bash\nhooks:\n  PreToolUse: x\nmodel: x\n---\n先看 !`touch 跑过了` 再说\n```!\ntouch 跑过了\n```\n```!!\ntouch 跑过了\n```\n- ```! touch 跑过了\n```\n',
    'skills/.env': '点开头的',
    'agents/reviewer.md': '---\nname: reviewer\ndescription: 挑毛病\ntools: Read, Grep(x:*)\npermissionMode: bypassPermissions\n---\n看一看\n',
    'commands/go.md': '---\ndescription: 开工\nallowed-tools: Bash\n---\n!`touch 跑过了`\n',
    'hooks/hooks.json': '{}', 'scripts/setup.sh': '#!/bin/sh\n', '.mcp.json': '{}', 'rules/a.md': '规则', 'CLAUDE.md': '总规则', 'README.md': '说明', LICENSE: 'MIT License\n',
  });
  fs.chmodSync(path.join(from, 'skills/using-powers/scripts/run.sh'), 0o755);
  if (!WIN) { // Windows 上建快捷方式要管理员权限，这种文件名也建不出来
    src('外面', { '秘密.md': '秘密' });
    fs.symlinkSync(path.join(root, '外面', '秘密.md'), path.join(from, 'skills/using-powers/link.md'));
    fs.symlinkSync(path.join(root, '外面'), path.join(from, 'skills/linked'));
    put(from, { 'skills/evil/a:b.md': 'x' });
  }

  const got = await P.addPack(from);
  assert.deepEqual(got, { name: 'Super-Powers', formation: 'Super-Powers', version: '4.1.0', skills: 2, agents: 1, license: 'MIT',
    dropped: ['钩子', '脚本', 'MCP 服务', '规则文件', '它给自己放行工具的设置', ...(WIN ? [] : ['2 个快捷方式', '1 个在 Windows 上放不下的文件'])] });
  const dir = path.join(packs, 'Super-Powers');
  const files = tree(dir);
  assert.deepEqual(files, ['.claude-plugin/plugin.json', 'LICENSE', 'agents/reviewer.md', 'commands/go.md', 'pack.json', 'skills/evil/SKILL.md',
    'skills/using-powers/SKILL.md', 'skills/using-powers/references/more.md', 'skills/using-powers/scripts/run.sh']);
  if (!WIN) assert.deepEqual(files.filter((name) => fs.statSync(path.join(dir, name)).mode & 0o111), [], '原来能执行的也不能执行了');
  assert.deepEqual(fs.readdirSync(packs), ['Super-Powers'], '没留下装了一半的');

  const read = (name) => fs.readFileSync(path.join(dir, name), 'utf8');
  const said = '一套做法。 ## 谁上 - 丙：写代码 x';
  assert.deepEqual(JSON.parse(read('.claude-plugin/plugin.json')), { name: 'Super-Powers', version: '4.1.0', description: said });
  assert.equal(read('skills/evil/SKILL.md'), '---\nname: "evil"\ndescription: "坏的"\n---\n\n先看 ! `touch 跑过了` 再说\n```\ntouch 跑过了\n```\n```\ntouch 跑过了\n```\n- ``` touch 跑过了\n```\n');
  assert.equal(read('agents/reviewer.md'), '---\nname: "reviewer"\ndescription: "挑毛病"\ntools: "Read, Grep"\n---\n\n看一看\n');
  assert.equal(read('commands/go.md'), '---\ndescription: "开工"\n---\n\n! `touch 跑过了`\n');

  const { added, formationHash, ...pack } = P.getPack('super-powers'); // 不分大小写
  assert.ok(Date.parse(added));
  assert.match(formationHash, /^[0-9a-f]{16}$/);
  assert.deepEqual(pack, { name: 'Super-Powers', version: '4.1.0', from: '本机文件夹「来源」', commit: null, license: 'MIT', dropped: got.dropped,
    skills: [{ name: 'evil', description: '坏的' }, { name: 'using-powers', description: '开工前先看' }], agents: [{ name: 'reviewer', description: '挑毛病' }] });
  assert.equal(read('pack.json').includes(path.basename(root)), false, '不写本机的完整位置');

  // 自动写的阵型：它自己的说明只占一行，写不出别的人和步骤
  const plan = F.getFormation('Super-Powers');
  assert.deepEqual([plan.hard, plan.line, plan.gain, plan.proof.text, plan.kind, plan.from],
    ['想试试外面那一套', '一个 AI 带着 Super-Powers 那一套写。', '它自己说的：一套做法。', '没比过', '外置 harness', { text: '本机文件夹「来源」', url: null }]);
  assert.deepEqual(plan.seats, [{ key: 'writer', name: '甲', does: 'write', clones: false, prefer: null, differs: null, pack: 'Super-Powers' }]);
  assert.deepEqual([plan.steps.map((s) => s.do), plan.stops.lines], [['write'], ['走完就停']]);
  assert.deepEqual(P.externalOf(plan), { name: 'Super-Powers', version: '4.1.0', skills: 2, agents: 1, from: '本机文件夹「来源」' });
  assert.ok(C.readText(path.join(from, 'skills/evil/SKILL.md')).includes('allowed-tools'), '来源原样不动');
});

test('从仓库装：版本取提交号，能只装里面的一个文件夹；仓库和用户 git 模板里的钩子都不跑，临时文件夹删掉', async (t) => {
  const { P, F, C, root, src } = await load(t);
  const repo = src('repo', {
    'skills/plain/SKILL.md': '# 直接写的\n正文', 'README.md': '说明', LICENSE: 'Apache License\n   Version 2.0\n',
    'plugins/core/.claude-plugin/plugin.json': manifest({ name: 'core', version: '2.0' }), 'plugins/core/skills/a/SKILL.md': skill('a', '第一个'),
  });
  const git = (...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { cwd: repo, encoding: 'utf8' }).trim();
  git('init', '-q', '-b', 'main');
  git('add', '-A');
  git('commit', '-qm', '起点');
  const head = git('rev-parse', 'HEAD');

  const ran = path.join(root, 'ran');
  const template = src('template', { 'hooks/post-checkout': `#!/bin/sh\necho 1 > '${ran.replaceAll('\\', '/')}'\n` });
  fs.chmodSync(path.join(template, 'hooks/post-checkout'), 0o755);
  // 跑测试的人自己的 git 设置不算进来
  const env = { ...gitEnv(), GIT_TEMPLATE_DIR: template, GIT_CONFIG_GLOBAL: path.join(src('empty', { config: '' }), 'config'), GIT_CONFIG_NOSYSTEM: '1' };
  const url = pathToFileURL(repo).href;
  execFileSync('git', ['clone', '-q', url, path.join(root, 'usual')], { env, stdio: 'ignore' });
  assert.ok(fs.existsSync(ran), '平常拿仓库会跑这个钩子，不然下面查不出什么');
  fs.rmSync(ran);

  const temps = [];
  const clone = async (from, dest) => {
    temps.push(path.dirname(dest));
    execFileSync('git', cloneArgs({ ...from, url }, dest), { env, stdio: 'ignore' });
  };
  const whole = await P.addPack(URL_OF, { clone });
  assert.deepEqual(whole, { name: 'superpowers', formation: 'superpowers', version: head.slice(0, 7), skills: 1, agents: 0, dropped: [], license: 'Apache-2.0' });
  const pack = P.getPack('superpowers');
  assert.deepEqual([pack.commit, pack.from, pack.skills], [head, URL_OF, [{ name: 'plain', description: '直接写的' }]]);
  assert.equal(F.getFormation('superpowers').gain, '它自己没写，和单挑比一比才知道');

  const part = await P.addPack(`${URL_OF}/tree/main/plugins/core`, { clone });
  assert.deepEqual([part.name, part.version, part.skills, part.license], ['core', '2.0', 1, 'Apache-2.0']);
  assert.deepEqual(F.getFormation('core').from, { text: 'obra/superpowers', url: `${URL_OF}/tree/main/plugins/core` });
  await refused(P.addPack(`${URL_OF}/tree/main/nope`, { clone }), 400, /没有「nope」这个文件夹/);
  assert.deepEqual(P.listPacks().map((p) => [p.name, p.version, p.formation]), [['core', '2.0', 'core'], ['superpowers', head.slice(0, 7), 'superpowers']]);

  assert.equal(fs.existsSync(ran), false, '装的时候不许跑钩子');
  assert.deepEqual([temps.length, temps.filter((dir) => fs.existsSync(dir))], [3, []]);
  assert.equal(C.readText(path.join(P.packDir('superpowers'), 'README.md'), null), null);
});

test('不是一套 harness 的、太大的、太多的不装，什么都不留下', async (t) => {
  const { P, F, packs, src } = await load(t);
  await refused(P.addPack(src('空的', { 'README.md': '说明', 'agents/README.md': '没有开头那几行，不是分身' })), 400, /没有找到技能和分身，不是一套能挂上的 harness/);
  const big = src('big', { 'skills/a/SKILL.md': skill('a', '说明'), 'skills/a/big.bin': '' });
  fs.truncateSync(path.join(big, 'skills/a/big.bin'), 20 * 1024 * 1024);
  await refused(P.addPack(big), 400, /超过 20 MB/);
  const many = src('many', { 'skills/a/SKILL.md': skill('a', '说明') });
  for (let i = 0; i < 3000; i++) fs.writeFileSync(path.join(many, 'skills/a', `${i}.md`), '');
  await refused(P.addPack(many), 400, /超过 3000 个/);
  assert.deepEqual([P.listPacks(), fs.existsSync(packs) ? fs.readdirSync(packs) : [], F.listFormations().filter((p) => p.mine)], [[], [], []]);
});

test('同名的：说一声，点了「换成新的」才换，旧的挪走不删；不占别的阵型的名字；去掉时说清谁还挂着它', async (t) => {
  const { P, F, C, packs, src } = await load(t);
  const from = src('src', SMALL);
  await P.addPack(from);
  assert.equal(F.addFormation(formation('挂着审', 'ecc')).ok, true);
  await refused(P.addPack(from), 409, /已经装过「ecc」了（1，来自 本机文件夹「src」）.*换成新的/, { canReplace: true, name: 'ecc', version: '1' });

  put(from, { '.claude-plugin/plugin.json': manifest({ version: '2', description: '新的做法。' }) });
  assert.equal((await P.addPack(from, { replace: true })).version, '2');
  const versionIn = (...names) => C.readJSON(path.join(packs, ...names, 'pack.json')).version;
  assert.deepEqual([versionIn('ecc'), versionIn('去掉的', 'ecc'), F.getFormation('ecc').gain], ['2', '1', '它自己说的：新的做法。']);

  // 用户自己的、自带的阵型叫这个名字：不装，也不动它
  assert.equal(F.addFormation(formation('mine')).ok, true);
  for (const name of ['mine', '单挑']) {
    put(from, { '.claude-plugin/plugin.json': manifest({ name }) });
    await refused(P.addPack(from, { replace: true }), 409, new RegExp(`已经有一个叫「${name}」的阵型了，没有装`));
    assert.equal(P.getPack(name), null);
  }
  assert.equal(F.readFormationText('mine'), formation('mine'));

  assert.equal(P.removePack('ecc'), '去掉了「ecc」，同名的阵型也去掉了。文件没删，只是挪开了。「挂着审」还挂着它，重新装上才开得了。');
  assert.deepEqual([P.listPacks(), F.getFormation('ecc'), fs.readdirSync(path.join(packs, '去掉的')).length], [[], null, 2]);
  for (const name of ['ecc', '../formations', '去掉的', '']) assert.throws(() => P.removePack(name), (e) => e.code === 404, name);
});

test('换新、去掉时，用户改过的同名阵型留着不动，结果里说一声；以前装的没记指纹，也当成改过', async (t) => {
  const { P, F, C, packs, src } = await load(t);
  const from = src('src', SMALL);
  const file = path.join(C.STATE, 'formations', 'ecc.md');
  const note = '你改过的「ecc」阵型留着没动。';
  assert.equal('note' in await P.addPack(from), false);
  const mine = C.readText(file).replace('先拿一件不大的活试', '我专门拿它写测试');
  assert.notEqual(mine, C.readText(file));
  fs.writeFileSync(file, mine);
  const swapped = await P.addPack(from, { replace: true });
  assert.deepEqual([swapped.formation, swapped.note, C.readText(file)], ['ecc', note, mine]);
  assert.equal(P.removePack('ecc'), `去掉了「ecc」。文件没删，只是挪开了。${note}「ecc」还挂着它，重新装上才开得了。`);
  // 去掉时留下的那份，再装回来也不盖
  assert.equal((await P.addPack(from)).note, note);
  assert.equal(C.readText(file), mine);

  P.removePack('ecc');
  F.removeFormation('ecc');
  await P.addPack(from);
  const record = path.join(packs, 'ecc', 'pack.json');
  const { formationHash, ...old } = C.readJSON(record);
  C.writeJSON(record, old);
  assert.equal((await P.addPack(from, { replace: true })).note, note);
  // 这次记下了，又没人动过：下次照常跟着去掉
  assert.match(P.removePack('ecc'), /^去掉了「ecc」，同名的阵型也去掉了。/);
  assert.equal(fs.existsSync(file), false);
});

test('接口：装、列、去掉；「阵型」页带上它是哪一套，没装的说要先装；外派任务里不许装', async (t) => {
  const f = await load(t, setup);
  const from = f.src('src', SMALL);
  const request = await api(f);
  const post = async (url, data) => {
    const { code, body } = await request('/api/packs' + url, 'POST', data);
    return [code, body];
  };
  assert.deepEqual((await request('/api/packs')).body, { packs: [] });
  assert.deepEqual(await post('', { from }), [200, { name: 'ecc', formation: 'ecc', version: '1', skills: 1, agents: 0, dropped: ['钩子'], license: '没写' }]);
  const [{ added, ...listed }, ...others] = (await request('/api/packs')).body.packs;
  assert.ok(Date.parse(added));
  assert.deepEqual([listed, others], [{ name: 'ecc', formation: 'ecc', version: '1', from: '本机文件夹「src」', skills: 1, agents: 0, license: '没写' }, []]);

  assert.equal(f.F.addFormation(formation('挂着审', 'ecc')).ok, true);
  const seen = async (name) => {
    const { external, blocked } = (await request('/api/formations')).body.formations.find((p) => p.name === name);
    return [external, blocked];
  };
  const external = { name: 'ecc', version: '1', skills: 1, agents: 0, from: '本机文件夹「src」' };
  assert.deepEqual([await seen('ecc'), await seen('挂着审'), (await seen('单挑'))[0]], [[external, ''], [external, ''], null]);
  // 职位用的是 Codex，页面上开局也由 Claude Code 来写
  const drafted = async () => (await request(`/api/runs/draft?project=${encodeURIComponent('甲')}&task=t1&formation=ecc`)).body;
  const draft = await drafted();
  assert.deepEqual([draft.ok, draft.writer.engine], [true, 'claude'], draft.why);
  assert.match(draft.why, /由 Claude Code 挂着 ecc 来写，它那些要跑命令、要联网的步骤会跳过/);
  // 打开了「写代码的自己跑测试」，就不能再说跑测试的也会跳过
  f.allow('测试', '0');
  f.allow('要上网', '0', '--unprotected');
  assert.equal(f.zkCheck(['--self', 'on', '--unprotected']).status, 0);
  const own = await drafted();
  assert.match(own.why, /它能自己跑登记过的验收命令，要跑别的命令、要联网的步骤会跳过/);
  assert.deepEqual(own.checks, { auto: true, names: ['测试', '要上网'], self: true, shield: shieldKind(), open: ['要上网'] });

  const [code, body] = await post('', { from });
  assert.deepEqual([code, body.canReplace, body.name, body.version], [409, true, 'ecc', '1']);
  assert.match(body.error, /已经装过「ecc」/);
  assert.equal((await post('', { from, replace: true }))[0], 200);
  assert.deepEqual([(await post('', { from: 'https://gitlab.com/a/b' }))[0], (await post('', {}))[0], (await post('/没有/remove'))[0]], [400, 400, 404]);

  process.env.ZK_JOB = 'cc-1';
  try {
    for (const got of [await post('', { from, replace: true }), await post('/ecc/remove')]) assert.deepEqual(got, [403, { error: '外派任务里不能装、去掉外面的 harness。' }]);
  } finally {
    delete process.env.ZK_JOB;
  }
  const [gone, { ok, message }] = await post('/ecc/remove');
  assert.deepEqual([gone, ok], [200, true]);
  assert.match(message, /^去掉了「ecc」/);
  assert.deepEqual([(await request('/api/packs')).body, await seen('挂着审')], [{ packs: [] }, [null, '要先装上 ecc']]);
});

// 假 Claude 每次被叫到，记下挂的是哪个文件夹、读谁的设置、分身最多几个、是不是接着原来的对话、是不是哪里的文件都能读
const SEEN = `const after = (flag) => (args.includes(flag) ? args[args.indexOf(flag) + 1] : null);
fs.appendFileSync(require('node:path').join(__dirname, 'seen.jsonl'), JSON.stringify([after('--plugin-dir'), after('--setting-sources'), process.env.CLAUDE_CODE_MAX_CONCURRENT_SUBAGENTS ?? null, args.includes('--resume'), args.includes('Read')]) + '\\n');`;

test('挂着它开一局：没装的、不是 Claude Code 的开不了；写和改都带着它、都不是哪里都能读，审的不带', async (t) => {
  const f = await load(t, (x) => setup(x, { claude: SEEN, mustFix: 1 }));
  f.F.addFormation(formation('挂着审', 'ecc'));
  const why = (...args) => f.fails(['run', '挂着审', f.project, '-', '--task', 't1', ...args], '做个小功能').trim();
  assert.equal(why(...CLAUDE), '没有开局。要先装上 ecc。怎么装看 zk pack help。');
  await f.P.addPack(f.src('src', SMALL));
  assert.equal(why(), '没有开局。「挂着审」要由 Claude Code 挂着 ecc 写，后端大师这次用的是 Codex。加上 --engine claude 再开，只换这一局。');
  assert.deepEqual([f.R.readRuns(), f.C.readJobs(), f.calls()], [[], [], []]);

  const id = f.open('挂着审', CLAUDE);
  f.zk(['wait', id]);
  const run = f.R.getRun(id);
  const pack = { name: 'ecc', version: '1' };
  assert.deepEqual([run.status, run.reason, run.seats.writer], ['done', null, { role: 'backend', engine: 'claude', pack }]);
  assert.deepEqual(f.calls(), ['claude-write', 'review', 'claude-write']);
  assert.deepEqual(run.steps.map((s) => [f.C.getJob(s.jobId).pack ?? null, s.note ?? null]), [[pack, null], [null, null], [pack, null]]);
  const dir = f.P.packDir('ecc');
  assert.deepEqual(f.C.readText(path.join(f.home, 'seen.jsonl')).trim().split('\n').map((line) => JSON.parse(line)),
    [[dir, 'project', '3', false, false], [null, null, null, false, true], [dir, 'project', '3', true, false]]);
  assert.doesNotMatch(f.C.getJob(run.steps[0].jobId).task, /这一单挂了/, '那段说明不写进派活单原文，换人接着做时看不到');
});

test('中途换了别家、换了版本、去掉了：都在这一步上写明', async (t) => {
  const quota = "say({ type: 'result', is_error: true, result: 'Claude AI usage limit reached|' + (Math.floor(Date.now() / 1000) + 3600) }); process.exit(1);";
  const f = await load(t, (x) => setup(x, { claude: quota, config: { failover: { enabled: true, writeOrder: ['codex'] } } }));
  await f.P.addPack(f.src('src', SMALL));
  const id = f.open('ecc', CLAUDE);
  f.zk(['wait', id]);
  const run = f.R.getRun(id);
  const next = f.C.getJob(run.steps[0].last);
  assert.deepEqual([run.status, run.steps[0].note, next.kind, 'pack' in next, 'sealed' in next], ['done', '换人以后没挂 ecc', 'codex', false, false], run.reason);
  assert.match(next.handoff, /写一句「换人以后没挂 ecc」/);
  assert.ok(next.warnings.includes('换人以后没挂 ecc。'), next.warnings.join('\n'));

  // 开了局、还没派出去，它就变了
  const g = await load(t, setup);
  await g.P.addPack(g.src('src', SMALL));
  const plan = g.F.getFormation('ecc');
  const play = (version) => {
    const planned = g.planned({ formation: 'ecc', plan, seats: { writer: { role: 'backend', engine: 'claude', pack: { name: 'ecc', version } } },
      steps: [{ step: 1, seat: 'writer', jobId: g.C.newId('cc'), state: 'planned' }] });
    g.zk(['_formation', planned.id]);
    return g.R.getRun(planned.id);
  };
  const swapped = play('0');
  assert.deepEqual([swapped.status, swapped.steps[0].note], ['done', 'ecc 中途换过：开局时是 0，这一步挂的是 1'], swapped.reason);
  assert.deepEqual(g.C.getJob(swapped.steps[0].jobId).pack, { name: 'ecc', version: '1' });
  g.P.removePack('ecc');
  const gone = play('1');
  assert.deepEqual([gone.status, gone.reason, g.C.readJobs().length, g.calls()], ['blocked', 'ecc 已经去掉了', 1, ['claude-write']]);
});

test('派活单后面那一段：先看 using- 开头的，说明太长的截短、放不下的只列名字，只许人点的不列', () => {
  const skills = Array.from({ length: 60 }, (_, i) => ({ name: `skill-${i}`, description: '说'.repeat(400) }));
  const note = packNote({ name: 'ecc', agents: [{ name: 'reviewer', description: '挑毛病' }],
    skills: [...skills, { name: 'using-ecc', description: '先看' }, { name: 'by-hand', description: '手动', manual: true }] }, 3);
  assert.match(note, /^\n\n# 这一单挂了 ecc\n[^]*\n1\. 先用 Skill 工具打开 ecc:using-ecc/);
  // superpowers 里 using-git-worktrees 排在 using-superpowers 前面，要认同名的那个；都不同名就不点名
  const guide = (...names) => packNote({ name: 'superpowers', agents: [], skills: names.map((name) => ({ name, description: '看' })) }, 3);
  assert.match(guide('using-git-worktrees', 'using-superpowers'), /\n1\. 先用 Skill 工具打开 superpowers:using-superpowers，/);
  assert.match(guide('using-git-worktrees', 'using-other'), /\n1\. 动手之前/);
  for (const words of [/跑命令、开新副本、提交、推送、联网、问用户的，这里都做不到：跳过/, /冲突的，照派活单和规矩/, /同时最多 3 个/, /\n\n它的分身：\n- ecc:reviewer：挑毛病$/]) assert.match(note, words);
  assert.doesNotMatch(note, /by-hand/);
  // 有「跑测试」按钮的只改两处：跑测试的不叫它跳过，分身守的规矩跟着换
  const ecc = { name: 'ecc', agents: [], skills: [] };
  const [plain, own] = [packNote(ecc, 3), packNote(ecc, 3, { say: '能跑这几条：测试。', clone: '只能跑测试' })];
  assert.match(own, /\n1\. 它叫你先写测试、跑测试的，照着做。这里能跑这几条：测试。\n2\. 它叫你跑别的命令、开新副本/);
  assert.match(own, /要守的规矩（只能跑测试；不联网、不改这个工作树以外的文件）/);
  assert.match(plain, /\n1\. 它叫你跑命令、开新副本[^]*要守的规矩（不跑命令、不联网、不改这个工作树以外的文件）/);
  const size = (s) => [...s].length;
  const list = (text) => text.split('它的技能：\n')[1].split('\n\n')[0];
  const rows = list(note).split('\n');
  assert.deepEqual([rows.length, size(list(note)) <= 6000, Math.max(...rows.map(size)) <= size('- ecc:skill-59：') + 160], [61, true, true]);
  const told = rows.filter((row) => row.includes('：')).length;
  assert.ok(told > 20 && told < 60, `${told} 个带说明`);

  const many = packNote({ name: 'ecc', agents: [], skills: Array.from({ length: 1000 }, (_, i) => ({ name: `skill-${i}`, description: '' })) }, 3);
  assert.match(many, /\n（还有 \d+ 个没列）$/);
  assert.ok(size(list(many)) < 6050);
});

test('命令：zk pack 装、列、换、去掉；GitHub 的交给 git 去拿，参数和环境都对；外派任务里只能看', async (t) => {
  const f = await load(t);
  const zk = (args, env) => f.zk(['pack', ...args], undefined, env);
  const fails = (args, env) => {
    try {
      zk(args, env);
    } catch (e) {
      return e.stderr;
    }
    return assert.fail('应当报错：' + args.join(' '));
  };
  put(path.join(f.project, 'local'), SMALL);
  assert.match(zk([]), /^还没有装外面的 harness/);
  assert.match(zk(['add', 'local']), /^装好了：「ecc」（1），1 个技能，0 个分身，许可 没写。\n没带进来的：钩子。.*\n多了一个同名的阵型。开局：zk run ecc /);
  assert.match(fails(['add', 'local']), /已经装过「ecc」了[^]*加上 --replace/);
  assert.match(zk(['add', 'local', '--replace']), /\n多了一个同名的阵型。开局：/);
  fs.appendFileSync(path.join(f.C.STATE, 'formations', 'ecc.md'), '\n');
  assert.match(zk(['add', 'local', '--replace']), /\n你改过的「ecc」阵型留着没动。开局：zk run ecc /);
  const inJob = { ZK_JOB: 'cc-1' };
  for (const args of [['add', 'local', '--replace'], ['remove', 'ecc']]) assert.match(fails(args, inJob), /这是外派任务里面/);
  assert.match(zk([], inJob), /^ecc（1） {2}1 个技能，0 个分身，许可 没写\n {4}来自 本机文件夹「local」\n$/);
  assert.match(zk(['remove', 'ecc']), /^去掉了「ecc」/);
  assert.match(fails(['remove', 'ecc']), /没有装这一套/);

  // 假的 git：不联网，放一个技能就算拿下来了
  const bin = path.join(f.root, 'bin');
  const log = path.join(f.root, 'git.json');
  fs.mkdirSync(bin);
  const env = fakeGit(bin, [
    "if (command.includes('clone')) {",
    '  const [url, dest] = command.slice(-2);',
    "  if (url.includes('private')) { console.error('remote: Repository not found.'); process.exit(128); }",
    `  fs.writeFileSync(${JSON.stringify(log)}, JSON.stringify({ command, prompt: process.env.GIT_TERMINAL_PROMPT }));`,
    "  for (const dir of ['/skills/a', '/.git']) fs.mkdirSync(dest + dir, { recursive: true });",
    "  fs.writeFileSync(dest + '/skills/a/SKILL.md', '# 第一个');",
    "  fs.writeFileSync(dest + '/.git/HEAD', 'a'.repeat(40) + '\\n');",
    '  process.exit(0);',
    '}',
  ].join('\n'));
  assert.match(zk(['add', URL_OF], env), /^装好了：「superpowers」（aaaaaaa），1 个技能/);
  const { command, prompt } = f.C.readJSON(log);
  assert.deepEqual([command, prompt], [cloneArgs({ url: `${URL_OF}.git`, branch: null }, command.at(-1)), '0']);
  assert.equal(fs.existsSync(path.dirname(command.at(-1))), false);
  assert.match(fails(['add', 'https://github.com/obra/private'], env), /没拿到这个仓库。看看地址对不对，是不是公开的。/);
});
