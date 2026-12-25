// 模型目录动态获取（含 Claude Code）、系列/版本比较、职位与设置自动跟最新款、固定与撤回、停用后恢复升级、命令行和自查
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { api, fixture, writeCommand } from './fixture.mjs';

function isolateHome(f, t) {
  const prev = {};
  for (const [k, v] of [['HOME', f.root], ['USERPROFILE', f.root], ['APPDATA', path.join(f.root, 'appdata')]]) {
    prev[k] = process.env[k];
    process.env[k] = v;
    f.env[k] = v;
  }
  t.after(() => {
    for (const [k, v] of Object.entries(prev)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  });
}

async function load(f) {
  const imp = (file) => import(pathToFileURL(path.join(f.home, file)));
  return {
    M: await imp('lib/models.mjs'),
    MF: await imp('lib/model-follow.mjs'),
    T: await imp('lib/team-switch.mjs'),
    H: await imp('lib/health.mjs'),
  };
}

function makeFakeClaude(file, { version, models, fail = false }) {
  return writeCommand(file, [
    "const readline = require('node:readline');",
    'const args = process.argv.slice(2);',
    "if (args.length === 1 && args[0] === '--version') { process.stdout.write(" + JSON.stringify(version + '\n') + '); process.exit(0); }',
    "if (args.includes('stream-json')) {",
    fail
      ? "  console.error('desktop broken'); process.exit(1);"
      : [
          '  const rl = readline.createInterface({ input: process.stdin });',
          "  rl.on('line', (line) => {",
          '    try {',
          '      const msg = JSON.parse(line);',
          "      if (msg.type === 'control_request' && msg.request && msg.request.subtype === 'initialize') {",
          "        process.stdout.write(JSON.stringify({ type: 'control_response', response: { subtype: 'success', request_id: msg.request_id, response: { claude_code_version: " + JSON.stringify(version) + ', models: ' + JSON.stringify(models) + " } } }) + '\\n');",
          '      }',
          '    } catch {}',
          '  });',
        ].join('\n'),
    '} else { process.exit(1); }',
  ].join('\n'));
}

test('parseClaudeModels、系列与版本算法、排序标注、模型展示名', async (t) => {
  const f = await fixture(t);
  const { M } = await load(f);
  const { C } = f;

  // parseClaudeModels：跳过 default、id 用 resolvedModel（兜底 value）、只要 claude-、去重、无 efforts 给 []
  const raw = [
    { value: 'default', resolvedModel: 'claude-opus-5-6', displayName: 'Default (recommended)' },
    { value: 'opus', resolvedModel: 'claude-opus-5-6', displayName: 'Opus 5.6', supportedEffortLevels: ['low', 'medium', 'high', 'xhigh', 'max'] },
    { value: 'claude-opus-5-6', resolvedModel: 'claude-opus-5-6', displayName: 'Opus 5.6 Dup' },
    { value: 'claude-sonnet-5-6', displayName: 'Sonnet 5.6', supportedEffortLevels: ['low', 'high'] },
    { value: 'claude-haiku-4-5-20251001', resolvedModel: 'claude-haiku-4-5-20251001', displayName: 'Haiku 4.5' },
    { value: 'custom', resolvedModel: 'gpt-9', displayName: 'Other' },
  ];
  assert.deepEqual(M.parseClaudeModels(raw), [
    { id: 'claude-opus-5-6', label: 'Opus 5.6', efforts: ['low', 'medium', 'high', 'xhigh', 'max'] },
    { id: 'claude-sonnet-5-6', label: 'Sonnet 5.6', efforts: ['low', 'high'] },
    { id: 'claude-haiku-4-5-20251001', label: 'Haiku 4.5', efforts: [] },
  ]);

  // 接口里列出的 5 个系列与版本例子
  assert.deepEqual(C.parseModelFamily('claude-opus-5-6'), { family: 'claude-opus', version: [5, 6] });
  assert.deepEqual(C.parseModelFamily('claude-haiku-4-5-20251001'), { family: 'claude-haiku', version: [4, 5] });
  assert.deepEqual(C.parseModelFamily('gpt-6.3-astra'), { family: 'gpt-astra', version: [6, 3] });
  assert.deepEqual(C.parseModelFamily('gemini-4-neon-high'), { family: 'gemini-neon-high', version: [4] });
  assert.deepEqual(C.parseModelFamily('gemini-helium-high'), { family: 'gemini-helium-high', version: [] });

  // 版本逐段比大小，短的补 0
  assert.equal(C.compareModelVersion([5, 6], [5]), 1);
  assert.equal(C.compareModelVersion([5, 6], [5, 6, 0]), 0);
  assert.equal(C.compareModelVersion([5, 5], [5, 6]), -1);
  assert.equal(M.compareVersions('2.1.99', '2.1.354'), -1);
  assert.equal(M.compareVersions('2.1.354', '2.1.99'), 1);

  // 最新款在前，旧款在后，各自保持原顺序
  const annotated = C.annotateModels([
    { id: 'claude-opus-5-5', label: 'Opus 5.5' },
    { id: 'claude-sonnet-5-6', label: 'Sonnet 5.6' },
    { id: 'claude-opus-5-6', label: 'Opus 5.6' },
    { id: 'claude-sonnet-5-5', label: 'Sonnet 5.5' },
  ]);
  assert.deepEqual(
    annotated.map((m) => [m.id, m.family, m.latest]),
    [
      ['claude-sonnet-5-6', 'claude-sonnet', true],
      ['claude-opus-5-6', 'claude-opus', true],
      ['claude-opus-5-5', 'claude-opus', false],
      ['claude-sonnet-5-5', 'claude-sonnet', false],
    ],
  );

  // 从型号推出展示名
  assert.equal(C.modelLabelFromId('claude-opus-5-6'), 'Opus 5.6');
  assert.equal(C.modelLabelFromId('claude-haiku-4-5-20251001'), 'Haiku 4.5');
  assert.equal(C.modelLabelFromId('gpt-6.3-astra'), 'GPT-6.3 Astra');
  assert.equal(C.modelLabelFromId('deepseek-v4-pro'), 'DeepSeek V4 Pro');
  assert.equal(C.modelLabelFromId('gemini-4-neon-xhigh'), 'Gemini Neon（极高）');
  assert.equal(C.modelLabelFromId('gemini-helium-high'), 'Gemini Helium（高）');
});

test('findDesktopClaude：Mac（带/不带哈希）和 Windows 路径、数字比版本（2.1.354 > 2.1.99）', async (t) => {
  const f = await fixture(t);
  const { M } = await load(f);

  // Mac：2.1.354（带哈希）应比 2.1.99（不带哈希）新。
  // Mac 路径固定用 / 拼（和 findDesktopClaude 一样），在 Windows 上跑这条测试时才对得上
  const macHome = path.join(f.root, 'mac-home');
  const macBase = path.posix.join(macHome, 'Library', 'Application Support', 'Claude', 'claude-code');
  const oldMac = path.posix.join(macBase, '2.1.99', 'claude.app', 'Contents', 'MacOS', 'claude');
  const newMac = path.posix.join(macBase, '2.1.354', 'abc123def', 'claude.app', 'Contents', 'MacOS', 'claude');
  fs.mkdirSync(path.dirname(oldMac), { recursive: true });
  fs.mkdirSync(path.dirname(newMac), { recursive: true });
  fs.writeFileSync(oldMac, '');
  fs.writeFileSync(newMac, '');
  assert.deepEqual(M.findDesktopClaude({ platform: 'darwin', home: macHome, env: {} }), {
    cmd: newMac,
    version: '2.1.354',
  });

  // Mac 删掉新版后，能退回到不带哈希的 2.1.99
  fs.rmSync(path.join(macBase, '2.1.354'), { recursive: true });
  assert.deepEqual(M.findDesktopClaude({ platform: 'darwin', home: macHome, env: {} }), {
    cmd: oldMac,
    version: '2.1.99',
  });

  // Windows：%APPDATA%\Claude\claude-code\<版本>\ 最多往下找 3 层
  const appData = path.join(f.root, 'win-appdata');
  const winBase = path.join(appData, 'Claude', 'claude-code');
  const winOld = path.join(winBase, '2.1.99', 'claude.exe');
  const winNew = path.join(winBase, '2.1.354', 'l1', 'l2', 'l3', 'Claude.exe');
  const winTooDeep = path.join(winBase, '2.1.999', 'a', 'b', 'c', 'd', 'claude.exe');
  for (const p of [winOld, winNew, winTooDeep]) {
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, '');
  }
  const winFound = M.findDesktopClaude({ platform: 'win32', env: { appdata: appData } });
  assert.deepEqual(winFound, { cmd: winNew, version: '2.1.354' });

  // 找不到或 linux 上不报错，返回 null
  assert.equal(M.findDesktopClaude({ platform: 'win32', env: {} }), null);
  assert.equal(M.findDesktopClaude({ platform: 'linux', home: macHome, env: {} }), null);
});

test('问版本新的 Claude Code，失败时退回另一个；engines.claude.version 报被问的那个版本', async (t) => {
  const f = await fixture(t);
  isolateHome(f, t);
  const { M } = await load(f);

  const cliCmd = makeFakeClaude(path.join(f.root, 'cli-claude.mjs'), {
    version: '2.1.353',
    models: [{ value: 'opus', resolvedModel: 'claude-opus-5-5', displayName: 'Opus 5.5', supportedEffortLevels: ['low', 'high'] }],
  });
  const codexCmd = writeCommand(path.join(f.root, 'cx.mjs'), "if (process.argv[2] === '--version') console.log('codex-cli 0.177.4'); else console.log(JSON.stringify({ models: [{ slug: 'gpt-6.3-astra', display_name: 'GPT-6.3 Astra' }] }));");
  const agyCmd = writeCommand(path.join(f.root, 'ag.mjs'), "if (process.argv[2] === '--version') console.log('1.5.21'); else console.log('gemini-4-neon-high\\tGemini 4 Neon (High)');");
  f.config({ claude: { command: cliCmd }, codex: { command: codexCmd }, gemini: { command: agyCmd } });

  // 桌面软件位置按当前平台放一个 2.1.354（Linux 上跳过桌面软件路径测试）
  const isWin = process.platform === 'win32';
  const deskBin = isWin
    ? path.join(f.root, 'appdata', 'Claude', 'claude-code', '2.1.354', 'hash1', 'claude.exe')
    : path.join(f.root, 'Library', 'Application Support', 'Claude', 'claude-code', '2.1.354', 'hash1', 'claude.app', 'Contents', 'MacOS', 'claude');
  if (process.platform === 'darwin') {
    fs.mkdirSync(path.dirname(deskBin), { recursive: true });
    makeFakeClaude(deskBin, {
      version: '2.1.354',
      models: [{ value: 'opus', resolvedModel: 'claude-opus-5-6', displayName: 'Opus 5.6', supportedEffortLevels: ['low', 'high'] }],
    });
    const cat = await M.modelCatalog({ refresh: true });
    assert.equal(cat.engines.claude.version, '2.1.354');
    assert.deepEqual(cat.engines.claude.models.map((m) => m.id), ['claude-opus-5-6']);
    assert.equal(M.cachedModels().versions.claudeCli, '2.1.353');

    // 桌面软件失败时退回设置里的命令行，version 记被问的 2.1.353
    makeFakeClaude(deskBin, { version: '2.1.354', fail: true });
    const fallback = await M.modelCatalog({ refresh: true });
    assert.equal(fallback.engines.claude.detected, true);
    assert.equal(fallback.engines.claude.version, '2.1.353');
    assert.deepEqual(fallback.engines.claude.models.map((m) => m.id), ['claude-opus-5-5']);
  } else {
    const cat = await M.modelCatalog({ refresh: true });
    assert.equal(cat.engines.claude.version, '2.1.353');
    assert.deepEqual(cat.engines.claude.models.map((m) => m.id), ['claude-opus-5-5']);
  }
});

test('自动跟最新款：同系列升级、固定/跨系列/停用不动、self 也跟、思考强度降档、单份备份与通知、撤回后不再换走', async (t) => {
  const f = await fixture(t);
  isolateHome(f, t);
  const { C } = f;
  const { MF, T } = await load(f);

  // 固定 reviewer，其余不固定；停用 gemini
  C.saveRoles(C.loadRoles().map((r) => (r.id === 'reviewer' ? { ...r, pinned: true } : r)));
  T.engineOff('gemini');
  // 把 ideas（原本 gemini）留作停用后换成别家；再确认停用的 gemini 系列更新不动任何职位

  const notices = [];
  const notify = (title, body) => notices.push({ title, body });
  const cat = {
    at: Date.now(),
    errors: {},
    claude: [
      { id: 'claude-opus-5-7', label: 'Opus 5.7', efforts: ['low', 'medium', 'high'] },
      { id: 'claude-fable-5-2', label: 'Fable 5.2', efforts: ['xhigh'] },
    ],
    codex: [
      { id: 'gpt-6.4-astra', label: 'GPT-6.4 Astra', efforts: ['medium', 'high', 'xhigh'] },
      { id: 'gpt-6.2-sol', label: 'GPT-6.2 Sol', efforts: ['medium', 'xhigh'] },
    ],
    gemini: [
      { id: 'gemini-5-neon-high', label: 'Gemini 5 Neon（高）' },
    ],
  };

  const first = MF.followModels(cat, { notify });
  assert.ok(first.changed.length >= 3);
  assert.equal(first.plan.auto, 'model-update');
  assert.equal(first.plan.name, '换新模型之前');
  assert.equal(notices.length, 1, '多个系列同时更新合为一条通知');
  assert.match(notices[0].body, /Claude Code 出了 Opus 5\.7/);
  assert.match(notices[0].body, /Codex 出了 GPT-6\.4 Astra/);
  assert.match(notices[0].body, /换新模型之前/);

  const role = (id) => C.loadRoles().find((r) => r.id === id);
  assert.equal(role('pm').model, 'claude-opus-5-7', '主控兼任（self）也跟');
  assert.equal(role('frontend').model, 'claude-opus-5-7');
  assert.equal(role('frontend').effort, 'high', '新款不支持 xhigh 时降到支持的最高档 high');
  assert.equal(role('reviewer').model, 'claude-opus-5-5', '固定的职位不动');
  assert.equal(role('reviewer').pinned, true);
  assert.equal(role('sage').model, 'claude-fable-5-2', 'Fable 系列不受 Opus 影响');
  assert.equal(role('backend').model, 'gpt-6.4-astra');
  assert.equal(role('backend').effort, 'xhigh');
  assert.equal(C.recentEvents().filter((e) => e.event === 'model-update').length, 1);

  // 再跑一次：没有变化，不重复备份、不重复记事件、不重复通知
  const second = MF.followModels(cat, { notify });
  assert.deepEqual(second.changed, []);
  assert.equal(notices.length, 1);
  assert.equal(T.listPlans().filter((p) => p.auto === 'model-update').length, 1);

  // 套用「换新模型之前」撤回：包括 pm 在内都换回并标 pinned: true；没被改过的 sage 不标 pinned
  const undone = T.applyPlan(first.plan.id);
  assert.ok(undone.changed.some((c) => c.id === 'pm'));
  assert.equal(role('pm').model, 'claude-opus-5-5');
  assert.equal(role('pm').pinned, true);
  assert.equal(role('frontend').model, 'claude-opus-5-5');
  assert.equal(role('frontend').pinned, true);
  assert.equal(role('backend').model, 'gpt-6.3-astra');
  assert.equal(role('backend').pinned, true);
  assert.equal(role('sage').pinned, undefined, '没改过的职位不能误标固定');

  // 撤回后再跑一次 followModels：不会又被换走
  const third = MF.followModels(cat, { notify });
  assert.deepEqual(third.changed, []);
  assert.equal(role('frontend').model, 'claude-opus-5-5');
  assert.equal(role('backend').model, 'gpt-6.3-astra');
});

test('停用一家、出新款、再启用：不被误判成手动改过，且换回最新款', async (t) => {
  const f = await fixture(t);
  isolateHome(f, t);
  const { C } = f;
  const { MF, T } = await load(f);

  T.engineOff('codex');
  assert.equal(C.loadRoles().find((r) => r.id === 'backend').engine, 'claude');

  // 停用期间 Claude 出了 Opus 5.6，后端大师跟着升级；同时 Codex 出了 GPT-6.4 Astra
  const cat = {
    at: Date.now(),
    errors: {},
    claude: [{ id: 'claude-opus-5-6', label: 'Opus 5.6', efforts: ['low', 'medium', 'high', 'xhigh'] }],
    codex: [{ id: 'gpt-6.4-astra', label: 'GPT-6.4 Astra', efforts: ['medium', 'high', 'xhigh'] }],
    gemini: [],
  };
  C.writeJSON(path.join(C.STATE, 'models.json'), cat);
  MF.followModels(cat, { notify: () => {} });
  assert.equal(C.loadRoles().find((r) => r.id === 'backend').model, 'claude-opus-5-6');

  // 启用 Codex：不应被误判成「之后手动改过」，并直接换回最新的 gpt-6.4-astra
  const on = T.engineOn('codex');
  const backendRestored = on.restored.find((c) => c.id === 'backend');
  assert.ok(backendRestored, `backend 应换回，skipped=${JSON.stringify(on.skipped)}`);
  assert.equal(backendRestored.to.model, 'gpt-6.4-astra');
  assert.equal(C.loadRoles().find((r) => r.id === 'backend').model, 'gpt-6.4-astra');
});

test('models.follow: false 时职位、配置和默认换人都不跟最新款', async (t) => {
  const f = await fixture(t);
  isolateHome(f, t);
  const { C } = f;
  const { MF, T } = await load(f);

  f.config({ models: { follow: false } });
  const cat = {
    at: Date.now(),
    errors: {},
    claude: [{ id: 'claude-opus-5-9', label: 'Opus 5.9', efforts: ['xhigh'] }],
    codex: [{ id: 'gpt-6.9-astra', label: 'GPT-6.9 Astra', efforts: ['xhigh'] }],
    gemini: [{ id: 'gemini-9-neon-high', label: 'Gemini 9 Neon（高）' }],
  };
  C.writeJSON(path.join(C.STATE, 'models.json'), cat);

  const notices = [];
  const res = MF.followModels(cat, { notify: (...args) => notices.push(args) });
  assert.deepEqual(res.changed, []);
  assert.equal(notices.length, 0);
  assert.equal(C.loadRoles().find((r) => r.id === 'backend').model, 'gpt-6.3-astra');
  const cfg = C.loadConfig();
  assert.equal(cfg.claude.model, 'claude-opus-5-5');
  assert.equal(cfg.codex.write.model, 'gpt-6.3-astra');
  assert.equal(cfg.gemini.model, 'gemini-4-neon-high');
  assert.equal(cfg.meeting.seats.backend.model, 'gpt-6.3-astra');
  assert.equal(T.defaultAssign('codex', 'write', cfg).model, 'gpt-6.3-astra');

  // 打开 follow 后 loadConfig 和 defaultAssign 自动跟缓存
  f.config({ models: { follow: true } });
  const cfgFollow = C.loadConfig();
  assert.equal(cfgFollow.claude.model, 'claude-opus-5-9');
  assert.equal(cfgFollow.codex.write.model, 'gpt-6.9-astra');
  assert.equal(cfgFollow.gemini.model, 'gemini-9-neon-high');
  assert.equal(cfgFollow.meeting.seats.backend.model, 'gpt-6.9-astra');
  assert.equal(T.defaultAssign('claude', 'write', cfgFollow).model, 'claude-opus-5-9');
});

test('一家查不到时保留它上次的名单，职位不动；loadConfig / resolveLatestAssign / assignRole 仍用保留名单', async (t) => {
  const f = await fixture(t);
  isolateHome(f, t);
  const { C } = f;
  const { M, MF, T } = await load(f);

  const claude = makeFakeClaude(path.join(f.root, 'cc.mjs'), {
    version: '2.1.354',
    models: [{ value: 'opus', resolvedModel: 'claude-opus-5-6', displayName: 'Opus 5.6', supportedEffortLevels: ['low', 'high', 'xhigh'] }],
  });
  const codex = writeCommand(path.join(f.root, 'cx.mjs'), "if (process.argv[2] === '--version') console.log('codex-cli 0.177.4'); else { console.error('offline'); process.exit(1); }");
  const agy = writeCommand(path.join(f.root, 'ag.mjs'), "if (process.argv[2] === '--version') console.log('1.5.21'); else console.log('gemini-4-neon-high\\tGemini 4 Neon (High)');");
  f.config({ claude: { command: claude }, codex: { command: codex }, gemini: { command: agy } });

  C.writeJSON(path.join(C.STATE, 'models.json'), {
    at: Date.now() - 4 * 3600000,
    claude: [{ id: 'claude-opus-5-5', label: 'Opus 5.5', efforts: ['xhigh'] }],
    codex: [{ id: 'gpt-6.4-astra', label: 'GPT-6.4 Astra', efforts: ['xhigh'] }],
    gemini: [{ id: 'gemini-4-neon-high', label: 'Gemini 4 Neon（高）' }],
    versions: { claude: '2.1.353', claudeCli: '2.1.353', codex: '0.177.4', gemini: '1.5.21' },
    checked: { claude: '2.1.353', claudeCli: '2.1.353', codex: '0.177.4', gemini: '1.5.21' },
  });

  const cat = await M.modelCatalog({ refresh: true });
  assert.equal(cat.engines.claude.detected, true);
  assert.equal(cat.engines.codex.detected, false);
  assert.deepEqual(cat.engines.codex.models.map((m) => m.id), ['gpt-6.4-astra'], '磁盘保留上次查到的 Codex 名单');
  assert.equal(cat.engines.codex.version, '0.177.4');

  // 对这份目录跑 followModels：Claude 升级，Codex 查不到所以职位不动
  MF.followModels(M.cachedModels(), { notify: () => {} });
  assert.equal(C.loadRoles().find((r) => r.id === 'frontend').model, 'claude-opus-5-6');
  assert.equal(C.loadRoles().find((r) => r.id === 'backend').model, 'gpt-6.3-astra');

  // B5：loadConfig、resolveLatestAssign、assignRole 不看 errors，照常用保留下来的上次名单，避免来回跳
  assert.equal(C.loadConfig().codex.write.model, 'gpt-6.4-astra');
  assert.equal(T.resolveLatestAssign({ engine: 'codex', mode: 'write', model: 'gpt-6.3-astra', effort: 'xhigh' }).model, 'gpt-6.4-astra');
  const assigned = T.assignRole('backend', { engine: 'codex', model: 'gpt-6.3-astra' });
  assert.equal(assigned.changed.to.pinned, true);
});

test('命令行 zk role set --pin / --follow / 自动推断、zk role list 显示（固定）、codex 帮助读设置', async (t) => {
  const f = await fixture(t);
  isolateHome(f, t);
  const { C } = f;
  C.writeJSON(path.join(C.STATE, 'models.json'), {
    at: Date.now(),
    claude: [
      { id: 'claude-opus-5-6', label: 'Opus 5.6', efforts: ['xhigh'] },
      { id: 'claude-opus-5-5', label: 'Opus 5.5', efforts: ['xhigh'] },
    ],
    codex: [{ id: 'gpt-6.3-astra', label: 'GPT-6.3 Astra', efforts: ['xhigh'] }],
    gemini: [],
  });

  // 不带 --pin/--follow 且选旧款 -> 自动标 pinned: true
  const outOld = f.zk(['role', 'set', '审查官', 'claude', '--model', 'claude-opus-5-5']);
  assert.match(outOld, /（固定）/);
  assert.equal(C.loadRoles().find((r) => r.id === 'reviewer').pinned, true);
  assert.match(f.zk(['role', 'list']), /claude-opus-5-5（固定）/);

  // 显式 --follow 取消固定，roles.json 不写 pinned: false
  f.zk(['role', 'set', '审查官', 'claude', '--model', 'claude-opus-5-5', '--follow']);
  const rev = C.loadRoles().find((r) => r.id === 'reviewer');
  assert.equal('pinned' in rev, false);

  // 选最新款不固定
  f.zk(['role', 'set', '审查官', 'claude', '--model', 'claude-opus-5-6']);
  assert.equal('pinned' in C.loadRoles().find((r) => r.id === 'reviewer'), false);

  // --pin 强制固定最新款
  f.zk(['role', 'set', '审查官', 'claude', '--model', 'claude-opus-5-6', '--pin']);
  assert.equal(C.loadRoles().find((r) => r.id === 'reviewer').pinned, true);

  // --pin 和 --follow 不能同时用
  assert.throws(() => f.zk(['role', 'set', '审查官', 'claude', '--pin', '--follow']));

  // POST /api/roles/assign 支持 pinned 布尔与自动推断
  const request = await api(f);
  const resPin = await request('/api/roles/assign', 'POST', { id: 'frontend', engine: 'claude', model: 'claude-opus-5-5' });
  assert.equal(resPin.code, 200);
  assert.equal(resPin.body.roles.find((r) => r.id === 'frontend').pinned, true);
  const resUnpin = await request('/api/roles/assign', 'POST', { id: 'frontend', engine: 'claude', model: 'claude-opus-5-5', pinned: false });
  assert.equal(resUnpin.code, 200);
  assert.equal('pinned' in C.loadRoles().find((r) => r.id === 'frontend'), false);

  // codex 帮助文字读当前设置里的型号（die(..., 0) 输出到 stderr）
  f.config({ codex: { write: { model: 'gpt-6.9-nova' }, review: { model: 'gpt-6.8-luna' } } });
  const helpRun = spawnSync(process.execPath, [path.join(f.home, 'lib/zk.mjs'), 'codex'], { cwd: f.project, env: f.env, encoding: 'utf8' });
  assert.equal(helpRun.status, 0);
  assert.match(`${helpRun.stdout}\n${helpRun.stderr}`, /默认 GPT-6\.9 Nova/);
  assert.match(`${helpRun.stdout}\n${helpRun.stderr}`, /默认 GPT-6\.8 Luna/);
});

test('自查：型号比名单里最新的还新不算不能用；Claude 模型报错提示先升级 claude update', async (t) => {
  const f = await fixture(t);
  isolateHome(f, t);
  const { H, M } = await load(f);

  const claude = makeFakeClaude(path.join(f.root, 'cc.mjs'), {
    version: '2.1.353',
    models: [{ value: 'opus', resolvedModel: 'claude-opus-5-5', displayName: 'Opus 5.5', supportedEffortLevels: ['xhigh'] }],
  });
  const codex = writeCommand(path.join(f.root, 'cx.mjs'), "if (process.argv[2] === '--version') console.log('codex-cli 0.177.4'); else console.log(JSON.stringify({ models: [{ slug: 'gpt-6.3-astra' }] }));");
  const agy = writeCommand(path.join(f.root, 'ag.mjs'), "if (process.argv[2] === '--version') console.log('1.5.21'); else console.log('gemini-4-neon-high\\tGemini 4 Neon (High)');");
  f.config({ claude: { command: claude }, codex: { command: codex }, gemini: { command: agy } });
  await M.cliVersions();

  const cat = {
    at: Date.now(),
    versions: { claude: '2.1.353', claudeCli: '2.1.353', codex: '0.177.4', gemini: '1.5.21' },
    checked: { claude: '2.1.353', claudeCli: '2.1.353', codex: '0.177.4', gemini: '1.5.21' },
    claude: [{ id: 'claude-opus-5-5', label: 'Opus 5.5' }],
    codex: [{ id: 'gpt-6.3-astra', label: 'GPT-6.3 Astra' }],
    gemini: [],
  };
  const now = Date.now();
  const newerRole = [{ id: 'frontend', name: '前端大师', engine: 'claude', mode: 'write', model: 'claude-opus-5-6' }];
  // 没报错时：同系列在名单里（即使版本更新）不算不能用
  assert.deepEqual(H.runHealthCheck({ now, roles: newerRole, cachedModels: cat, jobs: [], usage: {}, getReport: () => ({ status: 'done' }), inbox: [] }), []);

  // 外派真报模型错误时：报不能用，fix 写先升级，cmd 写 claude update
  const badJob = {
    id: 'cc-err-1',
    kind: 'claude',
    role: { id: 'frontend', name: '前端大师' },
    model: 'claude-opus-5-6',
    status: 'failed',
    ended: new Date(now - 60000).toISOString(),
    firstError: 'Error: model claude-opus-5-6 not found',
  };
  const problems = H.runHealthCheck({ now, roles: newerRole, cachedModels: cat, jobs: [badJob], usage: {}, getReport: () => ({ status: 'done' }), inbox: [] });
  assert.deepEqual(problems.map((p) => p.id), ['model:frontend', 'job:cc-err-1']);
  for (const p of problems) {
    assert.match(p.fix, /Claude Code 命令行可能太旧，先升级到最新版/);
    assert.match(p.cmd, /^claude update\n/);
  }
});

test('B1：Claude Code 连问两次以第二次为准，第二次失败则沿用第一次', async (t) => {
  const f = await fixture(t);
  isolateHome(f, t);
  const { M } = await load(f);

  const countFile = path.join(f.root, 'cc-count');
  const failSecondFile = path.join(f.root, 'cc-fail-second');
  const claude = writeCommand(path.join(f.root, 'cc-twice.mjs'), [
    "const fs = require('node:fs'), readline = require('node:readline');",
    `const countFile = ${JSON.stringify(countFile)}, failSecond = ${JSON.stringify(failSecondFile)};`,
    'const args = process.argv.slice(2);',
    "if (args.length === 1 && args[0] === '--version') { process.stdout.write('2.1.354\\n'); process.exit(0); }",
    "if (args.includes('stream-json')) {",
    "  const n = fs.existsSync(countFile) ? Number(fs.readFileSync(countFile, 'utf8')) + 1 : 1;",
    '  fs.writeFileSync(countFile, String(n));',
    "  if (n >= 2 && fs.existsSync(failSecond)) { console.error('second failed'); process.exit(1); }",
    "  const id = n === 1 ? 'claude-opus-5-5' : 'claude-opus-5-6';",
    "  const label = n === 1 ? 'Opus 5.5' : 'Opus 5.6';",
    '  const rl = readline.createInterface({ input: process.stdin });',
    "  rl.on('line', (line) => {",
    '    try {',
    '      const msg = JSON.parse(line);',
    "      if (msg.type === 'control_request' && msg.request && msg.request.subtype === 'initialize') {",
    "        process.stdout.write(JSON.stringify({ type: 'control_response', response: { subtype: 'success', request_id: msg.request_id, response: { claude_code_version: '2.1.354', models: [{ value: 'opus', resolvedModel: id, displayName: label, supportedEffortLevels: ['low', 'high'] }] } } }) + '\\n');",
    '      }',
    '    } catch {}',
    '  });',
    '} else { process.exit(1); }',
  ].join('\n'));
  const codex = writeCommand(path.join(f.root, 'cx.mjs'), "if (process.argv[2] === '--version') console.log('codex-cli 0.177.4'); else console.log(JSON.stringify({ models: [{ slug: 'gpt-6.3-astra' }] }));");
  const agy = writeCommand(path.join(f.root, 'ag.mjs'), "if (process.argv[2] === '--version') console.log('1.5.21'); else console.log('gemini-4-neon-high\\tGemini 4 Neon (High)');");
  f.config({ claude: { command: claude }, codex: { command: codex }, gemini: { command: agy } });

  const firstRun = await M.modelCatalog({ refresh: true });
  assert.deepEqual(firstRun.engines.claude.models.map((m) => m.id), ['claude-opus-5-6'], '第一次 5.5、第二次 5.6 时取第二次的 5.6');
  assert.equal(fs.readFileSync(countFile, 'utf8'), '2');

  // 重置计数，第二次失败时沿用第一次的 5.5
  fs.rmSync(countFile, { force: true });
  fs.writeFileSync(failSecondFile, '1');
  const secondRun = await M.modelCatalog({ refresh: true });
  assert.equal(secondRun.engines.claude.detected, true);
  assert.deepEqual(secondRun.engines.claude.models.map((m) => m.id), ['claude-opus-5-5']);
});

test('B2 / B3：checked 避免三种死循环重查；有错误时缓存只算 30 分钟；三家全失败 30 分钟内不重试且 force 照样重试', async (t) => {
  const f = await fixture(t);
  isolateHome(f, t);
  const { C } = f;
  const { M } = await load(f);

  const countLines = (p) => (fs.existsSync(p) ? fs.readFileSync(p, 'utf8').trim().split('\n').filter(Boolean).length : 0);
  const cxLog = path.join(f.root, 'cx.log');
  const cxFail = path.join(f.root, 'cx.fail');
  const cxVer = path.join(f.root, 'cx.ver');
  const ccLog = path.join(f.root, 'cc.log');
  const ccFail = path.join(f.root, 'cc.fail');
  const agLog = path.join(f.root, 'ag.log');
  const agFail = path.join(f.root, 'ag.fail');
  fs.writeFileSync(cxVer, 'codex-cli 0.177.5');

  const claude = writeCommand(path.join(f.root, 'cc.mjs'), [
    "const fs = require('node:fs'), readline = require('node:readline');",
    'const args = process.argv.slice(2);',
    "if (args.length === 1 && args[0] === '--version') { process.stdout.write('2.1.353\\n'); process.exit(0); }",
    "if (args.includes('stream-json')) {",
    `  fs.appendFileSync(${JSON.stringify(ccLog)}, 'init\\n');`,
    `  if (fs.existsSync(${JSON.stringify(ccFail)})) { console.error('cc down'); process.exit(1); }`,
    '  const rl = readline.createInterface({ input: process.stdin });',
    "  rl.on('line', (line) => {",
    '    try {',
    '      const msg = JSON.parse(line);',
    "      if (msg.type === 'control_request' && msg.request && msg.request.subtype === 'initialize') {",
    "        process.stdout.write(JSON.stringify({ type: 'control_response', response: { subtype: 'success', request_id: msg.request_id, response: { claude_code_version: '2.1.353', models: [{ value: 'opus', resolvedModel: 'claude-opus-5-5', displayName: 'Opus 5.5' }] } } }) + '\\n');",
    '      }',
    '    } catch {}',
    '  });',
    '} else { process.exit(1); }',
  ].join('\n'));
  const codex = writeCommand(path.join(f.root, 'cx.mjs'), [
    "const fs = require('node:fs');",
    'const args = process.argv.slice(2);',
    "if (args[0] === '--version') {",
    `  const v = fs.readFileSync(${JSON.stringify(cxVer)}, 'utf8').trim();`,
    "  if (!v) process.exit(1);",
    '  console.log(v); process.exit(0);',
    '}',
    `fs.appendFileSync(${JSON.stringify(cxLog)}, 'models\\n');`,
    `if (fs.existsSync(${JSON.stringify(cxFail)})) { console.error('cx down'); process.exit(1); }`,
    "console.log(JSON.stringify({ models: [{ slug: 'gpt-6.3-astra' }] }));",
  ].join('\n'));
  const agy = writeCommand(path.join(f.root, 'ag.mjs'), [
    "const fs = require('node:fs');",
    'const args = process.argv.slice(2);',
    "if (args[0] === '--version') { console.log('1.5.21'); process.exit(0); }",
    `fs.appendFileSync(${JSON.stringify(agLog)}, 'models\\n');`,
    `if (fs.existsSync(${JSON.stringify(agFail)})) { console.error('ag down'); process.exit(1); }`,
    "console.log('gemini-4-neon-high\\tGemini 4 Neon (High)');",
  ].join('\n'));
  f.config({ claude: { command: claude }, codex: { command: codex }, gemini: { command: agy } });

  let now = Date.now();
  t.mock.method(Date, 'now', () => now);

  // 情况 1（Mac）：桌面软件 2.1.354 握手失败回退到命令行 2.1.353，5 分钟内连调两次只查一次名单
  if (process.platform === 'darwin') {
    const deskBin = path.join(f.root, 'Library', 'Application Support', 'Claude', 'claude-code', '2.1.354', 'h', 'claude.app', 'Contents', 'MacOS', 'claude');
    fs.mkdirSync(path.dirname(deskBin), { recursive: true });
    makeFakeClaude(deskBin, { version: '2.1.354', fail: true });
    await M.ensureFreshModels();
    assert.equal(M.cachedModels().versions.claude, '2.1.353');
    assert.equal(M.cachedModels().checked.claude, '2.1.354');
    assert.equal(countLines(cxLog), 1);
    now += 60000;
    await M.ensureFreshModels();
    assert.equal(countLines(cxLog), 1, '桌面握手失败回退旧命令行后不反复重查');
    fs.rmSync(path.join(f.root, 'Library'), { recursive: true, force: true });
  }

  // 情况 2：某家升级后查名单失败（versions 留旧值 0.177.4，checked 记 0.177.5），5 分钟内连调两次只查一次；满 30 分钟才重查
  C.writeJSON(path.join(C.STATE, 'models.json'), {
    at: now - 4 * 3600000,
    claude: [{ id: 'claude-opus-5-5', label: 'Opus 5.5' }],
    codex: [{ id: 'gpt-6.3-astra', label: 'GPT-6.3 Astra' }],
    gemini: [{ id: 'gemini-4-neon-high', label: 'Gemini 4 Neon（高）' }],
    versions: { claude: '2.1.353', claudeCli: '2.1.353', codex: '0.177.4', gemini: '1.5.21' },
    checked: { claude: '2.1.353', claudeCli: '2.1.353', codex: '0.177.4', gemini: '1.5.21' },
  });
  fs.writeFileSync(cxFail, '1');
  fs.rmSync(cxLog, { force: true });
  await M.ensureFreshModels({ force: true });
  assert.equal(M.cachedModels().versions.codex, '0.177.4');
  assert.equal(M.cachedModels().checked.codex, '0.177.5');
  assert.equal(countLines(cxLog), 1);
  now += 60000;
  await M.ensureFreshModels();
  assert.equal(countLines(cxLog), 1, '查失败留旧版本后 30 分钟内不重查');
  now += 30 * 60000;
  await M.ensureFreshModels();
  assert.equal(countLines(cxLog), 2, '有错误时缓存满 30 分钟就重查');

  // 情况 3：某家卸载了（--version 失败、checked 为 null），5 分钟内连调两次只查一次
  fs.writeFileSync(cxVer, '');
  fs.rmSync(cxLog, { force: true });
  await M.ensureFreshModels({ force: true });
  assert.equal(M.cachedModels().checked.codex, null);
  assert.equal(M.cachedModels().versions.codex, '0.177.4');
  assert.equal(countLines(cxLog), 1);
  now += 60000;
  await M.ensureFreshModels();
  assert.equal(countLines(cxLog), 1, '卸载后 30 分钟内不反复重查');

  // 三家全失败（磁盘不动）：进程内 30 分钟内不重试，force 照样重试
  const beforeAllFail = C.readJSON(path.join(C.STATE, 'models.json'));
  fs.writeFileSync(ccFail, '1');
  fs.writeFileSync(agFail, '1');
  fs.rmSync(agLog, { force: true });
  await M.ensureFreshModels({ force: true });
  assert.deepEqual(C.readJSON(path.join(C.STATE, 'models.json')), beforeAllFail);
  assert.equal(countLines(agLog), 1);
  now += 60000;
  await M.ensureFreshModels();
  assert.equal(countLines(agLog), 1, '三家全失败 30 分钟内不重试');
  await M.ensureFreshModels({ force: true });
  assert.equal(countLines(agLog), 2, 'force 照样重试');
  now += 30 * 60000;
  await M.ensureFreshModels();
  assert.equal(countLines(agLog), 3, '满 30 分钟后重试');
});

test('B4：followModels 没有要换的职位时不写 roles.json', async (t) => {
  const f = await fixture(t);
  isolateHome(f, t);
  const { C } = f;
  const { MF } = await load(f);

  const cat = {
    at: Date.now(),
    errors: {},
    claude: [{ id: 'claude-opus-5-5', label: 'Opus 5.5' }],
    codex: [{ id: 'gpt-6.3-astra', label: 'GPT-6.3 Astra' }],
    gemini: [{ id: 'gemini-4-neon-high', label: 'Gemini 4 Neon（高）' }],
  };
  assert.equal(fs.existsSync(C.ROLES_FILE), false);
  assert.deepEqual(MF.followModels(cat, { notify: () => {} }).changed, []);
  assert.equal(fs.existsSync(C.ROLES_FILE), false, 'roles.json 原来不存在就仍然不存在');

  C.saveRoles(C.loadRoles());
  const past = new Date(Date.now() - 10000);
  fs.utimesSync(C.ROLES_FILE, past, past);
  const beforeMtime = fs.statSync(C.ROLES_FILE).mtimeMs;
  assert.deepEqual(MF.followModels(cat, { notify: () => {} }).changed, []);
  assert.equal(fs.statSync(C.ROLES_FILE).mtimeMs, beforeMtime, 'roles.json 存在且无变动时 mtime 不变');
});

test('B6 / C1：撤回只处理这次自动换过且仍在同一系列的职位；撤回后自查（名单只有 claude-opus-5-6）不误报，系列缺失仍报', async (t) => {
  const f = await fixture(t);
  isolateHome(f, t);
  const { C } = f;
  const { MF, T, H, M } = await load(f);

  const claude = makeFakeClaude(path.join(f.root, 'cc.mjs'), {
    version: '2.1.354',
    models: [{ value: 'opus', resolvedModel: 'claude-opus-5-6', displayName: 'Opus 5.6', supportedEffortLevels: ['xhigh'] }],
  });
  const codex = writeCommand(path.join(f.root, 'cx.mjs'), "if (process.argv[2] === '--version') console.log('codex-cli 0.177.4'); else console.log(JSON.stringify({ models: [{ slug: 'gpt-6.4-astra' }] }));");
  const agy = writeCommand(path.join(f.root, 'ag.mjs'), "if (process.argv[2] === '--version') console.log('1.5.21'); else console.log('gemini-4-neon-high\\tGemini 4 Neon (High)');");
  f.config({ claude: { command: claude }, codex: { command: codex }, gemini: { command: agy } });
  await M.cliVersions();

  const cat = {
    at: Date.now(),
    errors: {},
    versions: { claude: '2.1.354', claudeCli: '2.1.354', codex: '0.177.4', gemini: '1.5.21' },
    checked: { claude: '2.1.354', claudeCli: '2.1.354', codex: '0.177.4', gemini: '1.5.21' },
    claude: [{ id: 'claude-opus-5-6', label: 'Opus 5.6', efforts: ['xhigh'] }],
    codex: [{ id: 'gpt-6.4-astra', label: 'GPT-6.4 Astra', efforts: ['xhigh'] }],
    gemini: [{ id: 'gemini-4-neon-high', label: 'Gemini 4 Neon（高）' }],
  };
  C.writeJSON(path.join(C.STATE, 'models.json'), cat);
  const up = MF.followModels(cat, { notify: () => {} });
  assert.ok(Array.isArray(up.plan.changed) && up.plan.changed.includes('frontend') && up.plan.changed.includes('backend'));
  assert.deepEqual(T.listPlans().find((p) => p.id === up.plan.id).changed, up.plan.changed, 'listPlans 保留 changed 字段');

  // 手动改掉 sage（不在 changed 里）和 backend（在 changed 里但换到了不同系列 gpt-6.2-sol）
  C.saveRoles(C.loadRoles().map((r) => {
    if (r.id === 'sage') return { ...r, model: 'claude-fable-5-3' };
    if (r.id === 'backend') return { ...r, model: 'gpt-6.2-sol' };
    return r;
  }));
  T.applyPlan(up.plan.id);
  const role = (id) => C.loadRoles().find((r) => r.id === id);
  assert.equal(role('frontend').model, 'claude-opus-5-5');
  assert.equal(role('frontend').pinned, true);
  assert.equal(role('sage').model, 'claude-fable-5-3', '不在 changed 里的职位不动');
  assert.equal(role('sage').pinned, undefined);
  assert.equal(role('backend').model, 'gpt-6.2-sol', '已手动换成其他系列的职位不动');
  assert.equal(role('backend').pinned, undefined);

  // B6：撤回后名单里只有 claude-opus-5-6，同系列的 claude-opus-5-5 不误报
  const checkRoles = [role('frontend'), { id: 'ghost', name: '幽灵', engine: 'claude', mode: 'read', model: 'claude-ghost-9' }];
  const problems = H.runHealthCheck({
    now: Date.now(),
    roles: checkRoles,
    cachedModels: cat,
    jobs: [],
    usage: {},
    getReport: () => ({ status: 'done' }),
    inbox: [],
  });
  assert.deepEqual(problems.filter((p) => p.id.startsWith('model:')).map((p) => p.id), ['model:ghost']);
});

test('C2：switchMain 切回上次用过的那家时，没固定的升到最新款，固定的不动', async (t) => {
  const f = await fixture(t);
  isolateHome(f, t);
  const { C } = f;
  const { switchMain } = await import(pathToFileURL(path.join(f.home, 'lib/main-switch.mjs')));
  const setup = { claude: { state: 'ready' }, codex: { state: 'ready' }, gemini: { state: 'ready' } };

  // 先固定 editor 在 claude-opus-5-5，pm 保持不固定
  C.saveRoles(C.loadRoles().map((r) => (r.id === 'editor' ? { ...r, pinned: true } : r)));
  switchMain('codex', { setup, hookOpts: { skip: true } });

  // 离开期间 Claude 出了 Opus 5.6
  C.writeJSON(path.join(C.STATE, 'models.json'), {
    at: Date.now(),
    claude: [{ id: 'claude-opus-5-6', label: 'Opus 5.6', efforts: ['xhigh'] }],
    codex: [{ id: 'gpt-6.3-astra', label: 'GPT-6.3 Astra', efforts: ['xhigh'] }],
    gemini: [],
  });
  switchMain('claude', { setup, hookOpts: { skip: true } });
  const role = (id) => C.loadRoles().find((r) => r.id === id);
  assert.equal(role('pm').model, 'claude-opus-5-6', '未固定的切回时升到最新款');
  assert.equal(role('editor').model, 'claude-opus-5-5', '固定的切回时保持原样');
  assert.equal(role('editor').pinned, true);
});
