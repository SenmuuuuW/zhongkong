// 原生技能发现、去重、重名、Codex 握手、Claude 核对、职位汇总、接口与命令行测试。
// 所有测试都把用户目录指到临时目录，并替换 codex 命令，绝不扫真实的 ~/.claude、~/.codex、~/.gemini。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { openPath, platformName } from '../lib/platform.mjs';
import { api, fixture, writeCommand } from './fixture.mjs';

process.env.CODEX_HOME = path.join(os.tmpdir(), `zk-test-no-codex-native-${process.pid}`);

const front = (name, desc, body = '技能说明正文') => [
  '---',
  ...(name != null ? [`name: ${name}`] : []),
  ...(desc != null ? [`description: ${desc}`] : []),
  '---',
  '',
  body,
].join('\n');

function writeSkill(parentDir, folder, content) {
  const dir = path.join(parentDir, folder);
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, 'SKILL.md');
  fs.writeFileSync(file, content, 'utf8');
  return file;
}

function linkDir(target, linkPath) {
  fs.mkdirSync(path.dirname(linkPath), { recursive: true });
  fs.symlinkSync(target, linkPath, platformName() === 'win' ? 'junction' : 'dir');
}

function setupTempHome(t, f) {
  const home = path.join(f.root, 'fake-home');
  const claudeDir = path.join(home, '.claude');
  const codexDir = path.join(home, '.codex');
  fs.mkdirSync(home, { recursive: true });
  const env = { ...f.env, HOME: home, USERPROFILE: home, CLAUDE_CONFIG_DIR: claudeDir, CODEX_HOME: codexDir };
  const keys = ['HOME', 'USERPROFILE', 'CLAUDE_CONFIG_DIR', 'CODEX_HOME'];
  const prev = Object.fromEntries(keys.map((k) => [k, process.env[k]]));
  for (const k of keys) process.env[k] = env[k];
  t.after(() => {
    for (const k of keys) {
      if (prev[k] === undefined) delete process.env[k];
      else process.env[k] = prev[k];
    }
  });
  // 默认指向不存在的命令，防止任何用例意外跑本机 codex
  f.config({ codex: { command: path.join(f.home, 'no-such-codex') } });
  return { home, claudeDir, codexDir, env };
}

async function loadMod(f) {
  return import(pathToFileURL(path.join(f.home, 'lib/native-skills.mjs')));
}

function fakeCodexSkills(f, name, replyFnSource) {
  const file = path.join(f.home, `fake-codex-skills-${name}.mjs`);
  writeCommand(file, [
    "const readline = require('node:readline');",
    "if (process.argv[2] !== 'app-server') { console.error('wrong args: ' + process.argv.slice(2).join(' ')); process.exit(2); }",
    'let inited = false;',
    'const send = (o) => process.stdout.write(JSON.stringify(o) + "\\n");',
    'const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });',
    "rl.on('line', (line) => {",
    '  let msg; try { msg = JSON.parse(line); } catch { return; }',
    "  if (msg.method === 'initialize' && msg.id === 1 && msg.params?.clientInfo?.name === 'zhongkong') {",
    '    send({ id: 1, result: { userAgent: "fake" } });',
    "  } else if (msg.method === 'initialized') {",
    '    inited = true;',
    "  } else if (msg.method === 'skills/list' && msg.id === 2 && inited) {",
    '    process.stdout.write("not json noise\\n");',
    '    send({ method: "remoteControl/status/changed", params: { status: "ok" } });',
    `    const reply = (${replyFnSource})(msg.params);`,
    '    send({ id: 2, ...reply });',
    '  }',
    '});',
  ].join('\n'));
  f.config({ codex: { command: file } });
  return file;
}

test('扫到三家各自、当前项目与中控技能库，跳过 .backups、marketplaces、scratch、vendor_imports', async (t) => {
  const f = await fixture(t);
  const { home, claudeDir, codexDir, env } = setupTempHome(t, f);
  const N = await loadMod(f);

  // Claude：个人、账号同步、项目、已启用插件（跳过停用插件和 marketplaces）
  writeSkill(path.join(claudeDir, 'skills'), 'cc-user', front('cc-user', '个人技能'));
  writeSkill(path.join(claudeDir, 'skills', 'synced', 'bucket-a'), 'cc-sync', front('cc-sync', '同步技能'));
  writeSkill(path.join(f.project, '.claude', 'skills'), 'cc-proj', front('cc-proj', '项目 Claude 技能'));
  const enabledPluginDir = path.join(claudeDir, 'plugins', 'cache', 'mkt', 'helper', '1.0.0', 'skills');
  const disabledPluginDir = path.join(claudeDir, 'plugins', 'cache', 'mkt', 'offplug', '1.0.0', 'skills');
  writeSkill(enabledPluginDir, 'lint', front('lint', '插件技能'));
  writeSkill(disabledPluginDir, 'skip', front('skip', '应跳过'));
  writeSkill(path.join(claudeDir, 'plugins', 'marketplaces', 'mkt', 'skills'), 'from-market', front('from-market', '不该扫'));
  fs.writeFileSync(path.join(claudeDir, 'plugins', 'installed_plugins.json'), JSON.stringify({
    version: 2,
    plugins: {
      'helper@mkt': [{ version: '1.0.0', installPath: path.join(claudeDir, 'plugins', 'cache', 'mkt', 'helper', '1.0.0') }],
      'offplug@mkt': [{ version: '1.0.0', installPath: path.join(claudeDir, 'plugins', 'cache', 'mkt', 'offplug', '1.0.0') }],
    },
  }));
  fs.writeFileSync(path.join(claudeDir, 'settings.json'), JSON.stringify({
    enabledPlugins: { 'helper@mkt': true, 'offplug@mkt': false },
  }));

  // Codex（退回扫目录）：共用、个人、.system；跳过 .backups 和 vendor_imports
  writeSkill(path.join(home, '.agents', 'skills'), 'shared-x', front('shared-x', '共用技能'));
  writeSkill(path.join(codexDir, 'skills'), 'cx-user', front('cx-user', 'Codex 个人技能'));
  writeSkill(path.join(codexDir, 'skills', '.system'), 'cx-sys', front('cx-sys', 'Codex 自带技能'));
  writeSkill(path.join(codexDir, 'skills', '.backups'), 'cx-bak', front('cx-bak', '不该扫'));
  writeSkill(path.join(codexDir, 'vendor_imports'), 'cx-vendor', front('cx-vendor', '不该扫'));

  // Antigravity：四个项目目录、全局、cli 额外目录、builtin；跳过 antigravity/builtin 与 scratch
  writeSkill(path.join(f.project, '.agents', 'skills'), 'proj-agents', front('proj-agents', '项目共用技能'));
  writeSkill(path.join(f.project, '.agent', 'skills'), 'proj-agent', front('proj-agent', '项目 .agent'));
  writeSkill(path.join(f.project, '_agents', 'skills'), 'proj-uagents', front('proj-uagents', '项目 _agents'));
  writeSkill(path.join(f.project, '_agent', 'skills'), 'proj-uagent', front('proj-uagent', '项目 _agent'));
  writeSkill(path.join(home, '.gemini', 'config', 'skills'), 'gm-global', front('gm-global', '全局技能'));
  writeSkill(path.join(home, '.gemini', 'antigravity-cli', 'skills'), 'gm-cli', front('gm-cli', '命令行目录技能'));
  writeSkill(path.join(home, '.gemini', 'skills'), 'gm-dot', front('gm-dot', '兼容目录技能'));
  writeSkill(path.join(home, '.gemini', 'antigravity-cli', 'builtin', 'skills'), 'gm-sys', front('gm-sys', '自带技能'));
  writeSkill(path.join(home, '.gemini', 'antigravity', 'builtin', 'skills'), 'gm-desk', front('gm-desk', '桌面区不该扫'));
  writeSkill(path.join(home, '.gemini', 'antigravity', 'scratch'), 'gm-scratch', front('gm-scratch', '临时区不该扫'));

  // 中控技能库
  writeSkill(path.join(f.home, 'skills'), 'zk-one', front('zk-one', '中控技能'));

  // Claude 不直接读 ~/.agents/skills
  const report = await N.scanNativeSkills({
    project: { name: '甲', dir: f.project },
    home,
    env,
    askCodex: false,
  });
  const byName = new Map(report.skills.map((s) => [s.name, s]));

  // 应扫到的
  for (const name of [
    'cc-user', 'cc-sync', 'cc-proj', 'helper:lint',
    'shared-x', 'cx-user', 'cx-sys',
    'proj-agents', 'proj-agent', 'proj-uagents', 'proj-uagent',
    'gm-global', 'gm-cli', 'gm-dot', 'gm-sys', 'zk-one',
  ]) {
    assert.ok(byName.has(name), `应该扫到 ${name}`);
  }
  assert.equal(byName.get('cc-sync').scope, 'synced');
  assert.equal(byName.get('helper:lint').scope, 'plugin');
  assert.equal(byName.get('helper:lint').engines.claude, 'active');
  assert.equal(byName.get('cx-sys').scope, 'system');
  assert.equal(byName.get('gm-sys').scope, 'system');
  assert.equal(byName.get('shared-x').scope, 'shared');
  assert.deepEqual(byName.get('shared-x').engines, { claude: null, codex: 'active', deepseek: null, gemini: 'active' });
  assert.equal(byName.get('zk-one').scope, 'zk');
  assert.deepEqual(byName.get('zk-one').engines, { claude: null, codex: null, deepseek: null, gemini: null });

  // 不该扫到的
  for (const name of ['offplug:skip', 'from-market', 'cx-bak', 'cx-vendor', 'gm-desk', 'gm-scratch']) {
    assert.equal(byName.has(name), false, `不该扫到 ${name}`);
  }

  // 项目目录汇总写明哪家会读
  const projSrc = report.sources.find((s) => s.id === 'project');
  const agentsDir = projSrc.dirs.find((d) => d.path === path.join(f.project, '.agents', 'skills'));
  const claudeProjDir = projSrc.dirs.find((d) => d.path === path.join(f.project, '.claude', 'skills'));
  assert.deepEqual(agentsDir.engines.sort(), ['codex', 'gemini']);
  assert.deepEqual(claudeProjDir.engines, ['claude']);

  // 退回扫目录时应注明
  const codexSrc = report.sources.find((s) => s.id === 'codex');
  assert.equal(codexSrc.how, 'scanned');
  assert.equal(codexSrc.note, N.CODEX_FALLBACK_NOTE);

  // 没指定项目时不扫项目目录
  const noProj = await N.scanNativeSkills({ project: null, home, env, askCodex: false });
  assert.equal(noProj.skills.some((s) => s.name === 'cc-proj' || s.name === 'proj-agents'), false);
  assert.equal(noProj.project, null);
});

test('符号链接去重：同一个真实文件夹只算一个，engines 三家标对，坏链接不报错', async (t) => {
  const f = await fixture(t);
  const { home, claudeDir, env } = setupTempHome(t, f);
  const N = await loadMod(f);

  const realFile = writeSkill(path.join(home, '.agents', 'skills'), 'combo', front('combo', '三家共用一份'));
  const realDir = path.dirname(realFile);
  linkDir(realDir, path.join(claudeDir, 'skills', 'combo'));
  // 坏链接：指向不存在的目录
  linkDir(path.join(home, 'does-not-exist'), path.join(claudeDir, 'skills', 'broken'));

  const report = await N.scanNativeSkills({ project: null, home, env, askCodex: false });
  const matches = report.skills.filter((s) => s.name === 'combo');
  assert.equal(matches.length, 1, '同一个真实文件夹只算一个技能');
  assert.equal(matches[0].real, realFile);
  assert.deepEqual(matches[0].engines, { claude: 'active', codex: 'active', deepseek: null, gemini: 'active' });
  assert.ok(matches[0].links.includes(path.join(claudeDir, 'skills', 'combo', 'SKILL.md')));
  assert.equal(report.conflicts.length, 0);
  assert.equal(report.sameName.length, 0);
  assert.equal(report.skills.some((s) => s.name === 'broken'), false);
});

test('重名规则：Claude 个人压项目；Antigravity 项目压全局、~/.gemini 压 ~/.agents；Codex 两份都在；跨家同名不同内容进 sameName', async (t) => {
  const f = await fixture(t);
  const { home, claudeDir, codexDir, env } = setupTempHome(t, f);
  const N = await loadMod(f);

  // Claude：个人压项目（插件带前缀不冲突）
  const ccUser = writeSkill(path.join(claudeDir, 'skills'), 'dup-cc', front('dup-cc', '个人版', '个人正文'));
  const ccProj = writeSkill(path.join(f.project, '.claude', 'skills'), 'dup-cc', front('dup-cc', '项目版', '项目正文'));
  const plugDir = path.join(claudeDir, 'plugins', 'cache', 'mkt', 'kit', '1.0.0', 'skills');
  writeSkill(plugDir, 'dup-cc', front('dup-cc', '插件版', '插件正文'));
  fs.writeFileSync(path.join(claudeDir, 'plugins', 'installed_plugins.json'), JSON.stringify({
    version: 2,
    plugins: { 'kit@mkt': [{ version: '1.0.0' }] },
  }));

  // Antigravity：项目压 ~/.gemini，~/.gemini 压 ~/.agents
  const gmProj = writeSkill(path.join(f.project, '.agent', 'skills'), 'dup-gm', front('dup-gm', '项目版', 'gm-proj'));
  const gmGlobal = writeSkill(path.join(home, '.gemini', 'config', 'skills'), 'dup-gm', front('dup-gm', '全局版', 'gm-global'));
  const gmShared = writeSkill(path.join(home, '.agents', 'skills'), 'dup-gm', front('dup-gm', '共用版', 'gm-shared'));

  // Codex：两份都在
  writeSkill(path.join(codexDir, 'skills'), 'dup-cx', front('dup-cx', 'Codex 个人', 'cx-1'));
  writeSkill(path.join(codexDir, 'skills', '.system'), 'dup-cx', front('dup-cx', 'Codex 自带', 'cx-2'));

  // 跨家同名不同内容（进 sameName，不进 conflicts）
  writeSkill(path.join(claudeDir, 'skills'), 'cross-diff', front('cross-diff', '说明 A', '内容 A'));
  writeSkill(path.join(codexDir, 'skills'), 'cross-diff', front('cross-diff', '说明 B', '内容 B'));

  // 跨家同名但内容完全一致（不进 sameName 也不进 conflicts）
  writeSkill(path.join(claudeDir, 'skills'), 'cross-same', front('cross-same', '同一份说明', '相同正文'));
  writeSkill(path.join(codexDir, 'skills'), 'cross-same', front('cross-same', '同一份说明', '相同正文'));

  const report = await N.scanNativeSkills({
    project: { name: '甲', dir: f.project },
    home,
    env,
    askCodex: false,
  });

  const ccConflict = report.conflicts.find((c) => c.engine === 'claude' && c.name === 'dup-cc');
  assert.ok(ccConflict);
  assert.equal(ccConflict.resolution, 'winner');
  assert.equal(ccConflict.items[0].file, ccUser);
  assert.equal(ccConflict.items[0].status, 'active');
  assert.equal(ccConflict.items.find((i) => i.file === ccProj).status, 'shadowed');
  assert.ok(report.skills.some((s) => s.name === 'kit:dup-cc' && s.engines.claude === 'active'));

  const gmConflict = report.conflicts.find((c) => c.engine === 'gemini' && c.name === 'dup-gm');
  assert.ok(gmConflict);
  assert.equal(gmConflict.items.find((i) => i.file === gmProj).status, 'active');
  assert.equal(gmConflict.items.find((i) => i.file === gmGlobal).status, 'shadowed');
  assert.equal(gmConflict.items.find((i) => i.file === gmShared).status, 'shadowed');

  const cxConflict = report.conflicts.find((c) => c.engine === 'codex' && c.name === 'dup-cx');
  assert.ok(cxConflict);
  assert.equal(cxConflict.resolution, 'all-kept');
  assert.equal(cxConflict.effective, '两份都在');
  assert.equal(cxConflict.winnerKey, null);
  assert.ok(cxConflict.items.every((i) => i.status === 'active'));

  // 跨家同名不同内容
  assert.equal(report.sameName.some((s) => s.name === 'cross-diff'), true);
  assert.equal(report.sameName.some((s) => s.name === 'cross-same'), false);
  assert.equal(report.conflicts.some((c) => c.name === 'cross-diff'), false);
  const cross = report.sameName.find((s) => s.name === 'cross-diff');
  assert.deepEqual(cross.engines, ['claude', 'codex']);
});

test('Codex 假 app-server 返回 skills/list：enabled false 标 disabled，shortDescription 优先，问不到退回扫目录', async (t) => {
  const f = await fixture(t);
  const { home, codexDir, env } = setupTempHome(t, f);
  const N = await loadMod(f);

  const fOn = writeSkill(path.join(codexDir, 'skills'), 'cx-on', front('cx-on', '这是很长的完整描述文字，用来确认 fullDescription 保留下来。'));
  const fOff = writeSkill(path.join(codexDir, 'skills'), 'cx-off', front('cx-off', '被用户关掉的技能'));
  const fSys = writeSkill(path.join(codexDir, 'skills', '.system'), 'cx-sys', front('cx-sys', '系统自带'));

  const payload = {
    data: [{
      cwd: f.project,
      skills: [
        { name: 'cx-on', description: '完整描述来自 Codex', interface: { displayName: '展示名', shortDescription: '短简介优先' }, path: fOn, scope: 'user', enabled: true, pluginId: null },
        { name: 'cx-off', description: '关掉了', interface: {}, path: fOff, scope: 'user', enabled: false, pluginId: null },
        { name: 'cx-sys', description: '自带', interface: {}, path: fSys, scope: 'system', enabled: true, pluginId: null },
      ],
      errors: [],
    }],
  };
  fakeCodexSkills(f, 'ok', `() => (${JSON.stringify({ result: payload })})`);

  const asked = await N.scanNativeSkills({
    project: { name: '甲', dir: f.project },
    home,
    env,
    cfg: f.C.loadConfig(),
    askCodex: true,
  });
  const codexSrc = asked.sources.find((s) => s.id === 'codex');
  assert.equal(codexSrc.how, 'asked');
  assert.equal(codexSrc.note, null);
  const on = asked.skills.find((s) => s.name === 'cx-on');
  const off = asked.skills.find((s) => s.name === 'cx-off');
  const sys = asked.skills.find((s) => s.name === 'cx-sys');
  assert.equal(on.engines.codex, 'active');
  assert.equal(on.description, '短简介优先');
  assert.equal(on.displayName, '展示名');
  assert.match(on.fullDescription, /完整描述/);
  assert.equal(off.engines.codex, 'disabled');
  assert.equal(sys.scope, 'system');

  // Codex 目录 count 也要算进从该目录符号链接出去的技能
  const linkedTarget = writeSkill(path.join(codexDir, 'skills'), 'cx-target', front('cx-target', '被链接的目标'));
  linkDir(path.dirname(linkedTarget), path.join(home, '.agents', 'skills', 'cx-target-link'));
  const linkedPayload = {
    data: [{
      cwd: f.project,
      skills: [
        { name: 'cx-target', description: '被链接的目标', interface: {}, path: linkedTarget, scope: 'user', enabled: true, pluginId: null },
      ],
      errors: [],
    }],
  };
  fakeCodexSkills(f, 'linkcount', `() => (${JSON.stringify({ result: linkedPayload })})`);
  const withLink = await N.scanNativeSkills({
    project: { name: '甲', dir: f.project },
    home,
    env,
    cfg: f.C.loadConfig(),
    askCodex: true,
  });
  const cxDirs = withLink.sources.find((s) => s.id === 'codex').dirs;
  assert.equal(cxDirs.find((d) => d.path === path.join(home, '.agents', 'skills')).count, 1);
  assert.equal(cxDirs.find((d) => d.path === path.join(codexDir, 'skills')).count, 1);

  // 问不到（RPC 报错）时退回扫目录并注明，且不带内部字段名
  const runsFile = path.join(f.home, 'codex-unsup-runs.txt');
  fakeCodexSkills(f, 'fail', `() => { require('node:fs').appendFileSync(${JSON.stringify(runsFile)}, 'x'); return { error: { code: -32601, message: "Method not found" } }; }`);
  const fallback = await N.scanNativeSkills({
    project: { name: '甲', dir: f.project },
    home,
    env,
    cfg: f.C.loadConfig(),
    askCodex: true,
  });
  const fbSrc = fallback.sources.find((s) => s.id === 'codex');
  assert.equal(fbSrc.how, 'scanned');
  assert.equal(fbSrc.note, N.CODEX_FALLBACK_NOTE);
  assert.equal(fbSrc.error, '这个版本的 Codex 还不能列出技能，升级后再试');
  assert.equal(N.CONFLICT_RULE.codex, 'Codex 不合并同名技能，两份都在（在 Codex 里关掉的那份不用）');

  // unsupported 结果缓存 1 小时不重问；手动 refresh=1 仍会重问
  fs.writeFileSync(runsFile, '');
  N.clearNativeSkillsCache();
  N.nativeSkills({ project: { name: '甲', dir: f.project }, home, env, cfg: f.C.loadConfig() });
  await N.waitNativeSkillsRefresh();
  assert.equal(fs.readFileSync(runsFile, 'utf8'), 'x');
  const cachedRetry = N.nativeSkills({ project: { name: '甲', dir: f.project }, home, env, cfg: f.C.loadConfig() });
  assert.equal(cachedRetry.refreshing, false);
  await N.waitNativeSkillsRefresh();
  assert.equal(fs.readFileSync(runsFile, 'utf8'), 'x');
  const forcedRetry = N.nativeSkills({ project: { name: '甲', dir: f.project }, home, env, cfg: f.C.loadConfig(), refresh: true });
  assert.equal(forcedRetry.refreshing, true);
  await N.waitNativeSkillsRefresh();
  assert.equal(fs.readFileSync(runsFile, 'utf8'), 'xx');
});

test('Claude Code 运行记录 init 核对：前缀匹配、loadedAs、同名一带一不带各对各、自带补成 nameOnly 计入职位、无记录写 note', async (t) => {
  const f = await fixture(t);
  const { home, claudeDir, env } = setupTempHome(t, f);
  const N = await loadMod(f);

  writeSkill(path.join(claudeDir, 'skills'), 'loaded-skill', front('loaded-skill', '上次加载了'));
  writeSkill(path.join(claudeDir, 'skills'), 'idle-skill', front('idle-skill', '上次没加载'));
  // 同步技能 + manifest.json 兜底（SKILL.md 缺 name 和 description）
  writeSkill(path.join(claudeDir, 'skills', 'synced', 'bucket-a'), 'docx', '# 无开头说明');
  writeSkill(path.join(claudeDir, 'skills', 'synced', 'bucket-a'), 'pdf', front('pdf', '自带简介'));
  fs.writeFileSync(path.join(claudeDir, 'skills', 'synced', 'bucket-a', 'manifest.json'), JSON.stringify({
    skills: [
      { skillId: 'docx', name: 'docx', description: '清单里的 docx 简介' },
      { skillId: 'pdf', name: 'manifest-pdf', description: '不应覆盖 SKILL.md 简介的更长描述文字' },
    ],
  }));

  // 个人插件布局：有 .claude-plugin/plugin.json 和 skills/<子>/SKILL.md（根和子技能各算一个）
  const packDir = path.join(claudeDir, 'skills', 'pack-tool');
  writeSkill(path.join(claudeDir, 'skills'), 'pack-tool', front('pack-tool', '根技能'));
  fs.mkdirSync(path.join(packDir, '.claude-plugin'), { recursive: true });
  fs.writeFileSync(path.join(packDir, '.claude-plugin', 'plugin.json'), JSON.stringify({ name: 'pack-tool' }));
  writeSkill(path.join(packDir, 'skills'), 'pack-tool', front('pack-tool', '子技能'));

  // 有 .claude-plugin/plugin.json 但没有 skills/ 的，只算一个
  const singlePackDir = path.join(claudeDir, 'skills', 'solo-tool');
  writeSkill(path.join(claudeDir, 'skills'), 'solo-tool', front('solo-tool', '单独根技能'));
  fs.mkdirSync(path.join(singlePackDir, '.claude-plugin'), { recursive: true });
  fs.writeFileSync(path.join(singlePackDir, '.claude-plugin', 'plugin.json'), JSON.stringify({ name: 'solo-tool' }));

  // 没有任何记录时不标、不造 nameOnly，且 sources.claude.note 写明原因
  const before = await N.scanNativeSkills({ project: { name: '甲', dir: f.project }, home, env, askCodex: false });
  const beforeCc = before.sources.find((s) => s.id === 'claude');
  assert.equal(beforeCc.lastRun, null);
  assert.equal(beforeCc.note, N.CLAUDE_NO_LOG_NOTE);
  assert.equal(before.skills.find((s) => s.name === 'loaded-skill').loadedLastRun, null);
  assert.equal(before.skills.find((s) => s.name === 'loaded-skill').loadedAs, null);
  assert.equal(before.skills.some((s) => s.nameOnly), false);
  // manifest.json 兜底不覆盖 SKILL.md 自身值
  assert.equal(before.skills.find((s) => s.name === 'docx').description, '清单里的 docx 简介');
  assert.equal(before.skills.find((s) => s.name === 'pdf').description, '自带简介');
  // 插件布局：pack-tool 两个都在，solo-tool 只有一个
  assert.ok(before.skills.some((s) => s.name === 'pack-tool' && s.scope === 'user'));
  assert.ok(before.skills.some((s) => s.name === 'pack-tool:pack-tool' && s.scope === 'plugin'));
  assert.equal(before.skills.filter((s) => s.name.startsWith('solo-tool')).length, 1);

  // 写入一条带 system/init 的假运行记录（共 8 个：精确匹配、任意前缀匹配、同名一带一不带各对各、自带 nameOnly）
  const initSkills = [
    'loaded-skill',
    'any-prefix:docx',
    'anthropic-skills:pdf',
    'pack-tool',
    'pack-tool:pack-tool',
    'solo-tool',
    'builtin-only',
    'code-review',
  ];
  const jobId = 'cc-1221-120000-abcd';
  f.C.saveJob({ id: jobId, kind: 'claude', mode: 'read', project: '甲', status: 'done', started: '2026-12-21T12:00:00.000Z' });
  fs.writeFileSync(f.C.jobLog(jobId), [
    '# 2026-12-21T12:00:00.000Z 运行：claude',
    `# 目录：${f.project}`,
    JSON.stringify({ type: 'system', subtype: 'init', skills: initSkills, plugins: [{ name: 'demo-plug' }] }),
  ].join('\n'));

  const after = await N.scanNativeSkills({ project: { name: '甲', dir: f.project }, home, env, askCodex: false });
  const ccSrc = after.sources.find((s) => s.id === 'claude');
  assert.equal(ccSrc.lastRun.jobId, jobId);
  assert.equal(ccSrc.note, null);
  assert.deepEqual(ccSrc.lastRun.unmatched, ['builtin-only', 'code-review']);
  assert.equal(ccSrc.lastRun.pluginCount, 1);

  const byName = new Map(after.skills.map((s) => [s.name, s]));
  assert.equal(byName.get('loaded-skill').loadedLastRun, true);
  assert.equal(byName.get('loaded-skill').loadedAs, 'loaded-skill');
  assert.equal(byName.get('idle-skill').loadedLastRun, false);
  assert.equal(byName.get('idle-skill').loadedAs, null);
  // 任意前缀匹配
  assert.equal(byName.get('docx').loadedLastRun, true);
  assert.equal(byName.get('docx').loadedAs, 'any-prefix:docx');
  assert.equal(byName.get('pdf').loadedLastRun, true);
  assert.equal(byName.get('pdf').loadedAs, 'anthropic-skills:pdf');
  // 同名一带一不带各对各
  assert.equal(byName.get('pack-tool').loadedLastRun, true);
  assert.equal(byName.get('pack-tool').loadedAs, 'pack-tool');
  assert.equal(byName.get('pack-tool:pack-tool').loadedLastRun, true);
  assert.equal(byName.get('pack-tool:pack-tool').loadedAs, 'pack-tool:pack-tool');
  // 自带技能做成 nameOnly 条目，key 与路径键不撞，且计入 Claude 职位技能列表
  const builtin = byName.get('builtin-only');
  assert.equal(builtin.nameOnly, true);
  assert.equal(builtin.scope, 'system');
  assert.equal(builtin.file, null);
  assert.equal(builtin.dir, null);
  assert.equal(builtin.real, null);
  assert.equal(builtin.folder, null);
  assert.equal(builtin.description, '');
  assert.equal(builtin.engines.claude, 'active');
  assert.equal(builtin.loadedLastRun, true);
  assert.equal(builtin.loadedAs, 'builtin-only');
  assert.ok(builtin.key.startsWith('b-claude-'));
  assert.ok(after.roles.frontend.skills.includes(builtin.key));
  assert.ok(after.roles.frontend.skills.includes(byName.get('code-review').key));

  // 如果去掉磁盘上未加载的 idle-skill，Claude 职位技能总数正好等于 init.skills.length
  fs.rmSync(path.join(claudeDir, 'skills', 'idle-skill'), { recursive: true, force: true });
  const exact = await N.scanNativeSkills({ project: { name: '甲', dir: f.project }, home, env, askCodex: false });
  assert.equal(exact.roles.frontend.skills.length, initSkills.length);
});

test('自带技能之间同名不算重名（都 active，带 folder）；自带与用户同名照旧算冲突', async (t) => {
  const f = await fixture(t);
  const { home, env } = setupTempHome(t, f);
  const N = await loadMod(f);

  const builtinDir = path.join(home, '.gemini', 'antigravity-cli', 'builtin', 'skills');
  writeSkill(builtinDir, 'native_swarm', front('swarm', '说明 A'));
  writeSkill(builtinDir, 'native_swarm_coordination', front('swarm', '说明 B'));
  writeSkill(builtinDir, 'native_swarm_sizing', front('swarm', '说明 C'));

  const onlyBuiltin = await N.scanNativeSkills({ project: null, home, env, askCodex: false });
  assert.equal(onlyBuiltin.conflicts.some((c) => c.engine === 'gemini' && c.name === 'swarm'), false);
  const swarms = onlyBuiltin.skills.filter((s) => s.name === 'swarm');
  assert.equal(swarms.length, 3);
  assert.ok(swarms.every((s) => s.engines.gemini === 'active'));
  assert.deepEqual(swarms.map((s) => s.folder).sort(), ['native_swarm', 'native_swarm_coordination', 'native_swarm_sizing']);

  // 加一个同名的用户全局技能，用户压过全部自带并进 conflicts
  const userSwarm = writeSkill(path.join(home, '.gemini', 'config', 'skills'), 'swarm', front('swarm', '用户覆盖'));
  const mixed = await N.scanNativeSkills({ project: null, home, env, askCodex: false });
  const conflict = mixed.conflicts.find((c) => c.engine === 'gemini' && c.name === 'swarm');
  assert.ok(conflict);
  assert.equal(conflict.items.find((i) => i.file === userSwarm).status, 'active');
  assert.equal(conflict.items.filter((i) => i.scope === 'system' && i.status === 'shadowed').length, 3);
});

test('职位汇总：不同家职位拿到不同技能，含中控分配技能，项目经理兼任跟 mainEngine，顶班保留原 engine', async (t) => {
  const f = await fixture(t);
  const { home, claudeDir, codexDir, env } = setupTempHome(t, f);
  const N = await loadMod(f);

  writeSkill(path.join(claudeDir, 'skills'), 'only-cc', front('only-cc', 'Claude 专用'));
  writeSkill(path.join(codexDir, 'skills'), 'only-cx', front('only-cx', 'Codex 专用'));
  writeSkill(path.join(home, '.gemini', 'config', 'skills'), 'only-gm', front('only-gm', 'Gemini 专用'));
  writeSkill(path.join(f.home, 'skills'), 'zk-assigned', front('zk-assigned', '分配给后端大师'));

  f.C.updateRoles((roles) => roles.map((r) => (r.id === 'backend' ? { ...r, skills: ['zk-assigned'] } : r)));

  const report = await N.scanNativeSkills({
    project: null,
    home,
    env,
    askCodex: false,
    mainEngine: 'gemini',
    covers: { backend: { engine: 'gemini', from: 'codex', until: Date.now() + 3600000, reason: '额度预警' } },
  });
  const byKey = new Map(report.skills.map((s) => [s.key, s]));
  const namesOf = (roleId) => report.roles[roleId].skills.map((k) => byKey.get(k)?.name).sort();

  assert.equal(report.roles.backend.engine, 'codex');
  assert.equal(report.roles.backend.covering.engine, 'gemini');
  assert.deepEqual(report.roles.backend.assigned, ['zk-assigned']);
  assert.deepEqual(namesOf('backend'), ['only-cx', 'zk-assigned']);

  assert.equal(report.roles.frontend.engine, 'claude');
  assert.equal(report.roles.frontend.covering, null);
  assert.deepEqual(namesOf('frontend'), ['only-cc']);

  // 项目经理兼任跟 mainEngine
  assert.equal(report.roles.pm.engine, 'gemini');
  assert.equal(report.roles.editor.engine, 'gemini');
  assert.deepEqual(namesOf('pm'), ['only-gm']);
});

test('同步技能不与个人/项目同名冲突且独占带前缀认领；没选项目写明原因；ffmpeg 插件布局与 Codex 合并保留 loadedAs', async (t) => {
  const f = await fixture(t);
  const { home, claudeDir, codexDir, env } = setupTempHome(t, f);
  const N = await loadMod(f);

  const userPdf = writeSkill(path.join(claudeDir, 'skills'), 'pdf', front('pdf', '个人 PDF'));
  const projPdf = writeSkill(path.join(f.project, '.claude', 'skills'), 'pdf', front('pdf', '项目 PDF'));
  const syncedPdf = writeSkill(path.join(claudeDir, 'skills', 'synced', 'bucket-a'), 'pdf', front('pdf', '同步 PDF'));

  // 个人插件布局子技能也被 Codex 返回、名字不带前缀，合并后 loadedAs 仍为 ffmpeg-skill:ffmpeg-skill
  const packDir = path.join(claudeDir, 'skills', 'ffmpeg-skill');
  writeSkill(path.join(claudeDir, 'skills'), 'ffmpeg-skill', front('ffmpeg-skill', '根技能'));
  fs.mkdirSync(path.join(packDir, '.claude-plugin'), { recursive: true });
  fs.writeFileSync(path.join(packDir, '.claude-plugin', 'plugin.json'), JSON.stringify({ name: 'ffmpeg-skill' }));
  const nestedSkill = writeSkill(path.join(packDir, 'skills'), 'ffmpeg-skill', front('ffmpeg-skill', '子技能'));

  const jobId = 'cc-1221-140000-cdef';
  f.C.saveJob({ id: jobId, kind: 'claude', mode: 'read', project: '甲', status: 'done', started: '2026-12-21T14:00:00.000Z' });
  fs.writeFileSync(f.C.jobLog(jobId), [
    '# 2026-12-21T14:00:00.000Z 运行：claude',
    `# 目录：${f.project}`,
    JSON.stringify({
      type: 'system',
      subtype: 'init',
      skills: ['anthropic-skills:pdf', 'ffmpeg-skill', 'ffmpeg-skill:ffmpeg-skill'],
      plugins: [],
    }),
  ].join('\n'));

  // 没选项目时 note 说明没选项目，不是没有干活记录
  const noProj = await N.scanNativeSkills({ project: null, home, env, askCodex: false });
  assert.equal(noProj.sources.find((s) => s.id === 'claude').note, N.CLAUDE_NO_PROJECT_NOTE);
  assert.equal(noProj.home, home);

  const report = await N.scanNativeSkills({
    project: { name: '甲', dir: f.project },
    home,
    env,
    codexResult: {
      ok: true,
      skills: [{
        name: 'ffmpeg-skill',
        description: '子技能',
        shortDescription: '',
        displayName: '',
        path: nestedSkill,
        scope: 'user',
        enabled: true,
        pluginId: null,
      }],
      errors: [],
    },
  });

  // 个人与项目 pdf 互相冲突（个人压项目），synced pdf 各自 active 不进 conflicts
  const pdfConflict = report.conflicts.find((c) => c.engine === 'claude' && c.name === 'pdf');
  assert.ok(pdfConflict);
  assert.equal(pdfConflict.rule, '管理员 > 个人 > 项目；插件和账号同步的带前缀，不冲突');
  assert.equal(pdfConflict.items.some((i) => i.file === syncedPdf), false);
  assert.equal(pdfConflict.items.find((i) => i.file === userPdf).status, 'active');
  assert.equal(pdfConflict.items.find((i) => i.file === projPdf).status, 'shadowed');

  const byFile = new Map(report.skills.map((s) => [s.file, s]));
  assert.equal(byFile.get(syncedPdf).engines.claude, 'active');
  assert.equal(byFile.get(syncedPdf).loadedLastRun, true);
  assert.equal(byFile.get(syncedPdf).loadedAs, 'anthropic-skills:pdf');
  assert.equal(byFile.get(userPdf).loadedLastRun, false);
  assert.equal(byFile.get(userPdf).loadedAs, null);

  // 合并了 Codex 的插件布局子技能，loadedAs 仍保留 ffmpeg-skill:ffmpeg-skill
  const mergedNested = byFile.get(nestedSkill);
  assert.ok(mergedNested);
  assert.equal(mergedNested.engines.claude, 'active');
  assert.equal(mergedNested.engines.codex, 'active');
  assert.equal(mergedNested.loadedLastRun, true);
  assert.equal(mergedNested.loadedAs, 'ffmpeg-skill:ffmpeg-skill');

  // 个人没有同名 pdf 时，项目 pdf 与同步 pdf 同样都 active、不进 conflicts
  fs.rmSync(path.dirname(userPdf), { recursive: true, force: true });
  const projAndSync = await N.scanNativeSkills({ project: { name: '甲', dir: f.project }, home, env, askCodex: false });
  assert.equal(projAndSync.conflicts.some((c) => c.engine === 'claude' && c.name === 'pdf'), false);
  assert.equal(projAndSync.skills.find((s) => s.file === projPdf).engines.claude, 'active');
  assert.equal(projAndSync.skills.find((s) => s.file === projPdf).loadedLastRun, false);
  assert.equal(projAndSync.skills.find((s) => s.file === syncedPdf).engines.claude, 'active');
  assert.equal(projAndSync.skills.find((s) => s.file === syncedPdf).loadedAs, 'anthropic-skills:pdf');

  // Codex 停用时不问 Codex，直接扫目录并写明原因；也不把旧的问来的缓存当结果
  writeSkill(path.join(codexDir, 'skills'), 'off-cx', front('off-cx', 'Codex 停用测试'));
  f.C.writeJSON(path.join(f.home, 'state', 'engines-off.json'), { codex: { at: Date.now(), plan: 'p1', changed: [] } });
  const countFile = path.join(f.home, 'codex-called.txt');
  fakeCodexSkills(f, 'should-not-run', `() => { require('node:fs').appendFileSync(${JSON.stringify(countFile)}, 'x'); return { result: { data: [] } }; }`);
  const offReport = N.nativeSkills({ project: { name: '甲', dir: f.project }, home, env, cfg: f.C.loadConfig() });
  assert.equal(offReport.refreshing, false);
  assert.equal(offReport.sources.find((s) => s.id === 'codex').how, 'scanned');
  assert.equal(offReport.sources.find((s) => s.id === 'codex').note, N.CODEX_OFF_NOTE);
  assert.equal(fs.existsSync(countFile), false);
});

test('字段与异常检测：缺 name 用文件夹名、缺简介、没有开头那段、读不了、超过 1MB、简介收成一行并截断至 160 字', async (t) => {
  const f = await fixture(t);
  const { home, claudeDir, env } = setupTempHome(t, f);
  const N = await loadMod(f);

  const longDesc = '甲'.repeat(200);
  writeSkill(path.join(claudeDir, 'skills'), 'no-name', front(null, '>\n  第一行\n  第二行'));
  writeSkill(path.join(claudeDir, 'skills'), 'no-desc', front('no-desc', null));
  writeSkill(path.join(claudeDir, 'skills'), 'no-front', '# 只有标题，没有开头那段');
  writeSkill(path.join(claudeDir, 'skills'), 'long-one', front('long-one', longDesc));
  // 把 SKILL.md 建成目录，保证在 macOS/Linux（含 root）/Windows 上都稳定触发读不了
  fs.mkdirSync(path.join(claudeDir, 'skills', 'bad-read', 'SKILL.md'), { recursive: true });
  // 超过 1MB 的 SKILL.md 不读全文，记 too-large
  writeSkill(path.join(claudeDir, 'skills'), 'huge-skill', 'x'.repeat(1024 * 1024 + 10));

  const report = await N.scanNativeSkills({ project: null, home, env, askCodex: false });
  const byName = new Map(report.skills.map((s) => [s.name, s]));

  assert.equal(byName.get('no-name').description, '第一行 第二行');
  assert.deepEqual(byName.get('no-name').problems, []);
  assert.ok(byName.get('no-desc').problems.includes('no-description'));
  assert.ok(byName.get('no-front').problems.includes('no-frontmatter'));
  assert.ok(byName.get('no-front').problems.includes('no-description'));
  assert.ok(byName.get('bad-read').problems.includes('unreadable'));
  assert.deepEqual(byName.get('huge-skill').problems, ['too-large']);
  assert.equal(byName.get('huge-skill').contentHash, null);
  assert.equal(N.PROBLEM_LABEL['too-large'], '文件太大');

  const longSkill = byName.get('long-one');
  assert.equal(Array.from(longSkill.description).length, 160);
  assert.ok(longSkill.description.endsWith('…'));
  assert.equal(longSkill.fullDescription, longDesc);
});

test('HTTP 接口：后台刷新 Codex 不阻塞、缓存生效、open 拒绝扫描结果以外的路径', async (t) => {
  const f = await fixture(t);
  const { codexDir } = setupTempHome(t, f);
  const N = await loadMod(f);
  N.clearNativeSkillsCache();

  const skillFile = writeSkill(path.join(codexDir, 'skills'), 'http-skill', front('http-skill', '接口测试技能'));
  const payload = {
    data: [{
      cwd: f.project,
      skills: [{ name: 'http-skill', description: '接口测试技能', interface: {}, path: skillFile, scope: 'user', enabled: true, pluginId: null }],
      errors: [],
    }],
  };
  fakeCodexSkills(f, 'http', `() => (${JSON.stringify({ result: payload })})`);

  // 写入一条含 nameOnly 自带技能的 Claude init 记录，验证 open 对 nameOnly 回 400
  const jobId = 'cc-1221-130000-bcde';
  f.C.saveJob({ id: jobId, kind: 'claude', mode: 'read', project: '甲', status: 'done', started: '2026-12-21T13:00:00.000Z' });
  const logFile = f.C.jobLog(jobId);
  fs.writeFileSync(logFile, [
    '# 2026-12-21T13:00:00.000Z 运行：claude',
    `# 目录：${f.project}`,
    JSON.stringify({ type: 'system', subtype: 'init', skills: ['builtin-no-dir'], plugins: [] }),
  ].join('\n'));

  const request = await api(f);
  const first = await request('/api/skills/native?project=甲');
  assert.equal(first.code, 200);
  assert.equal(first.body.refreshing, true);
  assert.equal(first.body.home, process.env.HOME);
  assert.deepEqual(first.body.sources.map((s) => s.id), ['claude', 'codex', 'gemini', 'project', 'zk']);

  await N.waitNativeSkillsRefresh();
  const second = await request('/api/skills/native?project=甲');
  assert.equal(second.code, 200);
  assert.equal(second.body.refreshing, false);
  assert.equal(second.body.home, process.env.HOME);
  assert.equal(second.body.sources.find((s) => s.id === 'codex').how, 'asked');

  // 运行中的日志持续追加内容时，只要单号和是否读到 init 没变，缓存照样命中
  fs.appendFileSync(logFile, '\n' + JSON.stringify({ type: 'assistant', message: { content: '还在跑' } }));
  const third = await request('/api/skills/native?project=甲');
  assert.equal(third.code, 200);
  assert.equal(third.body.updated, second.body.updated);

  // refresh=1 触发后台重查
  const refreshed = await request('/api/skills/native?project=甲&refresh=1');
  assert.equal(refreshed.code, 200);
  assert.equal(refreshed.body.refreshing, true);
  await N.waitNativeSkillsRefresh();

  // 项目不存在返回 404
  const badProj = await request('/api/skills/native?project=不存在的项目');
  assert.equal(badProj.code, 404);

  // open 拒绝扫描结果以外的路径、未知键和 nameOnly 自带技能
  const valid = second.body.skills.find((s) => s.name === 'http-skill');
  assert.equal(N.nativeSkillDir(valid.key), valid.dir);
  const builtin = second.body.skills.find((s) => s.name === 'builtin-no-dir');
  assert.equal(builtin.nameOnly, true);
  assert.equal(N.nativeSkillDir(builtin.key), null);
  assert.equal(N.isNameOnlySkill(builtin.key), true);
  const openBuiltin = await request('/api/skills/native/open', 'POST', { key: builtin.key });
  assert.equal(openBuiltin.code, 400);
  for (const payloadBad of [{ key: 'not-exist' }, { key: '/etc/passwd' }, { key: '../secret' }, { path: f.root }, {}]) {
    const res = await request('/api/skills/native/open', 'POST', payloadBad);
    assert.equal(res.code, 400, JSON.stringify(payloadBad));
  }
});

test('zk skills 命令行：--help、按来源分组、--role、--engine 与末尾重名', async (t) => {
  const f = await fixture(t);
  const { home, claudeDir, codexDir, env } = setupTempHome(t, f);

  writeSkill(path.join(claudeDir, 'skills'), 'cli-cc', front('cli-cc', 'CLI Claude'));
  writeSkill(path.join(codexDir, 'skills'), 'cli-cx', front('cli-cx', 'CLI Codex'));
  writeSkill(path.join(codexDir, 'skills', '.system'), 'cli-cx', front('cli-cx', 'CLI Codex 自带'));

  const help = f.zk(['skills', '--help'], undefined, env);
  assert.match(help, /zk skills/);
  assert.match(help, /--project/);
  assert.match(help, /--role/);
  assert.match(help, /--engine/);
  const dsh = f.zk(['skills', '--engine', 'dsh'], undefined, env);
  assert.match(dsh, /DeepSeek Harness.*zk skills --role/);
  assert.doesNotMatch(dsh, /cli-cx/);

  const all = f.zk(['skills', '--project', '甲'], undefined, env);
  assert.match(all, /Claude Code/);
  assert.match(all, /Codex/);
  assert.match(all, /Antigravity/);
  assert.match(all, /当前项目/);
  assert.match(all, /中控技能库/);
  assert.match(all, /cli-cc/);
  assert.match(all, /两份都在/);

  const roleOut = f.zk(['skills', '--project', '甲', '--role', '前端大师'], undefined, env);
  const [roleSection] = roleOut.split('重名（同一家内）：');
  assert.match(roleSection, /「前端大师」实际能用的全部技能/);
  assert.match(roleSection, /说明：还没有 Claude Code 的干活记录/);
  assert.match(roleSection, /cli-cc/);
  assert.doesNotMatch(roleSection, /cli-cx/);

  const codexRoleOut = f.zk(['skills', '--project', '甲', '--role', '后端大师'], undefined, env);
  assert.match(codexRoleOut, /说明：没问到 Codex，按目录列的，可能不全/);

  const engineOut = f.zk(['skills', '--engine', 'codex'], undefined, env);
  assert.match(engineOut, /Codex/);
  assert.match(engineOut, /cli-cx/);
  assert.doesNotMatch(engineOut, /Claude Code（/);

  assert.throws(() => f.zk(['skills', '--engine', 'unknown'], undefined, env));
  assert.throws(() => f.zk(['skills', '--role', '不存在的职位'], undefined, env));
});

test('Windows 路径纯函数：目录拼接、无 /etc/codex/skills、插件防逃逸、大小写不敏感去重', async (t) => {
  const f = await fixture(t);
  const N = await loadMod(f);
  const win = 'win32';
  const winHome = 'C:\\Users\\Alice';
  const winEnv = { USERPROFILE: winHome, CODEX_HOME: 'D:\\CodexHome' };
  const plan = N.buildSkillDirs({
    env: winEnv,
    platform: win,
    projectDir: 'D:\\Work\\Demo\\packages\\api',
    repoRootDir: 'D:\\Work\\Demo',
  });

  assert.equal(plan.claude[0].path, 'C:\\Users\\Alice\\.claude\\skills');
  assert.equal(plan.claude[1].path, 'C:\\Users\\Alice\\.claude\\skills\\synced');
  assert.deepEqual(plan.claude.slice(2).map((d) => d.path), [
    'D:\\Work\\Demo\\packages\\api\\.claude\\skills',
    'D:\\Work\\Demo\\packages\\.claude\\skills',
    'D:\\Work\\Demo\\.claude\\skills',
  ]);
  assert.equal(plan.codex.some((d) => d.path.includes('/etc/codex')), false);
  assert.ok(plan.codex.some((d) => d.path === 'D:\\CodexHome\\skills'));
  assert.ok(plan.codex.some((d) => d.path === 'D:\\CodexHome\\skills\\.system'));
  assert.ok(plan.gemini.some((d) => d.path === 'C:\\Users\\Alice\\.gemini\\config\\skills'));
  assert.ok(plan.gemini.some((d) => d.path === 'C:\\Users\\Alice\\.gemini\\antigravity-cli\\builtin\\skills'));

  const plugins = N.parseInstalledPlugins({
    version: 2,
    plugins: {
      // 有 installPath 且在 plugins/cache 内时优先用 installPath（即使和 version 路径不同）
      'alpha@mkt': [{ version: '1.0.0', installPath: 'C:\\Users\\Alice\\.claude\\plugins\\cache\\mkt\\alpha\\2.0.0' }],
      // installPath 不在 plugins/cache 内时回退到按版本号拼
      'fallback@mkt': [{ version: '3.0.0', installPath: 'C:\\Users\\Alice\\.claude\\plugins\\marketplaces\\mkt\\fallback' }],
      'escape@mkt': [{ installPath: 'C:\\Users\\Alice\\.claude\\plugins\\marketplaces\\mkt\\escape' }],
    },
  }, {}, 'C:\\Users\\Alice\\.claude', win);
  assert.equal(plugins.length, 2);
  assert.equal(plugins.find((x) => x.pluginName === 'alpha').skillsDir, 'C:\\Users\\Alice\\.claude\\plugins\\cache\\mkt\\alpha\\2.0.0\\skills');
  assert.equal(plugins.find((x) => x.pluginName === 'fallback').skillsDir, 'C:\\Users\\Alice\\.claude\\plugins\\cache\\mkt\\fallback\\3.0.0\\skills');

  // openPath({ reveal: true }) 在 Mac 上走 open -R，Windows / Linux 保持原样
  const calls = [];
  const fakeSpawn = (cmd, args) => { calls.push([cmd, args]); return { unref() {} }; };
  openPath('/tmp/demo.app', 'darwin', fakeSpawn, { reveal: true });
  openPath('C:\\tmp\\demo.app', 'win32', fakeSpawn, { reveal: true });
  openPath('/tmp/demo.app', 'linux', fakeSpawn, { reveal: true });
  openPath('/tmp/normal', 'darwin', fakeSpawn);
  assert.deepEqual(calls, [
    ['open', ['-R', '/tmp/demo.app']],
    ['explorer.exe', ['C:\\tmp\\demo.app']],
    ['xdg-open', ['/tmp/demo.app']],
    ['open', ['/tmp/normal']],
  ]);

  const scope = N.classifyCodexScope(
    { path: 'd:\\work\\demo\\.agents\\skills\\tool\\SKILL.md', scope: null, pluginId: null },
    { home: winHome, codexHome: 'D:\\CodexHome', layers: plan.layers, platform: win },
  );
  assert.equal(scope, 'project');

  const merged = N.buildNativeSkillReport({
    platform: win,
    claude: {
      entries: [{ name: 'win-shared', file: 'C:\\Users\\Alice\\.claude\\skills\\win-shared\\SKILL.md', real: 'C:\\Users\\Alice\\.agents\\skills\\win-shared\\SKILL.md', scope: 'user', priority: 3000, enabled: true, contentHash: 'abc', problems: [] }],
      dirs: [],
    },
    codex: {
      how: 'scanned',
      entries: [{ name: 'win-shared', file: 'c:/users/alice/.agents/skills/win-shared/SKILL.md', real: 'c:/users/alice/.agents/skills/win-shared/SKILL.md', scope: 'shared', priority: 0, enabled: true, contentHash: 'abc', problems: [] }],
      dirs: [],
    },
    gemini: { entries: [], dirs: [] },
    zk: { skills: [], missing: [], dirs: [] },
    roles: [],
  });
  assert.equal(merged.skills.length, 1);
  assert.deepEqual(merged.skills[0].engines, { claude: 'active', codex: 'active', deepseek: null, gemini: null });
  assert.equal(merged.conflicts.length, 0);
});
