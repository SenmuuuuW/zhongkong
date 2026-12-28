// 新文件夹自动接上、两层布局兼容（项目/、本体/）、派活记到发起的项目、多项目记忆隔离
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import * as Auto from '../lib/auto-project.mjs';
import { gitBashPath, platformName } from '../lib/platform.mjs';
import { projectFeed } from '../lib/feed.mjs';
import { jobNotice } from '../lib/voices.mjs';
import { api, fixture, until, writeCommand } from './fixture.mjs';

const REPO = fileURLToPath(new URL('..', import.meta.url));
const COPY_FILES = [
  'lib/platform.mjs', 'lib/deepseek.mjs', 'lib/auto-project.mjs', 'lib/core.mjs', 'lib/voices.mjs', 'lib/history.mjs', 'lib/zk.mjs', 'lib/workbuddy-engine.mjs', 'lib/track.mjs',
  'lib/runs.mjs', 'lib/formation-file.mjs', 'lib/packs.mjs', 'lib/run-checks.mjs', 'lib/shield.mjs', 'lib/check-switch.mjs', 'lib/check-button.mjs', 'lib/zk-check.mjs', 'lib/guard.mjs', 'lib/guard-hook.mjs', 'lib/feed.mjs', 'lib/project-stage.mjs', 'lib/avatar-meta.mjs', 'lib/sidebar.mjs',
  'lib/meeting.mjs', 'lib/meeting-brief.mjs', 'lib/peers.mjs', 'lib/freeze.mjs',
  'lib/task-plan.mjs', 'lib/finance.mjs', 'lib/finance-data.mjs', 'lib/finance-text.mjs',
  'lib/net-retry.mjs', 'lib/relay.mjs', 'lib/models.mjs', 'lib/model-follow.mjs', 'lib/usage.mjs', 'lib/pause.mjs',
  'lib/decisions.mjs', 'lib/secretary.mjs', 'lib/global-hook.mjs', 'lib/global-hooks.mjs', 'lib/agent-hooks.mjs', 'lib/team-switch.mjs', 'lib/main-switch.mjs', 'lib/health.mjs', 'lib/setup.mjs',
  'rules/MEETING.md', 'rules/CLAUDE-BG.md', 'rules/CLAUDE-WRITE.md', 'rules/CODEX.md',
  'rules/GEMINI.md', 'rules/review-schema.json', 'templates/CLAUDE.md',
];

const git = (cwd, ...args) =>
  execFileSync('git', ['-c', 'user.name=test', '-c', 'user.email=test@localhost', ...args], { cwd, encoding: 'utf8' });

function initRepo(dir, file = 'README.md', content = '起点\n') {
  fs.mkdirSync(dir, { recursive: true });
  git(dir, 'init', '-q', '-b', 'main');
  fs.writeFileSync(path.join(dir, file), content);
  git(dir, 'add', '-A');
  git(dir, 'commit', '-qm', '起点');
}

function makeTempDir(t, prefix = 'zk-auto-') {
  const dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));
  return dir;
}

function runZk(home, env, args, { cwd, input, extraEnv = {} } = {}) {
  return execFileSync(process.execPath, [path.join(home, 'lib/zk.mjs'), ...args], {
    cwd,
    env: { ...env, ...extraEnv },
    input,
    encoding: 'utf8',
  });
}

function fireStart(home, env, dir, session = 'sess-start', extraEnv = {}) {
  return runZk(home, env, ['hook', 'start'], {
    cwd: dir,
    input: JSON.stringify({ session_id: session, cwd: dir }),
    extraEnv: { CLAUDE_PROJECT_DIR: dir, ...extraEnv },
  });
}

// 全局钩子（装在 ~/.claude/settings.json 的那个）：node lib/global-hook.mjs <事件>，对话目录是 dir
function fireGlobal(home, env, event, dir, session, extraEnv = {}) {
  return spawnSync(process.execPath, [path.join(home, 'lib/global-hook.mjs'), event], {
    cwd: dir,
    env: { ...env, CLAUDE_PROJECT_DIR: dir, ...extraEnv },
    input: JSON.stringify({ session_id: session, cwd: dir }),
    encoding: 'utf8',
  });
}

// 项目钩子（.claude/settings.local.json 里的 zk hook <事件>）
function fireProject(home, env, event, dir, session, prompt) {
  return runZk(home, env, ['hook', event], {
    cwd: dir,
    input: JSON.stringify({ session_id: session, cwd: dir, prompt }),
    extraEnv: { CLAUDE_PROJECT_DIR: dir },
  });
}

const sessionEvents = (C, session) => C.recentEvents().filter((e) => e.session === session).map((e) => e.event);

const FAKE_CODEX = [
  "const fs = require('node:fs');",
  'const args = process.argv.slice(2);',
  "console.log(JSON.stringify({ type: 'thread.started', thread_id: 'cx-thread-auto' }));",
  "if (args.some((a) => a.includes('workspace-write'))) fs.writeFileSync('edited.txt', '已修改\\n');",
  "const o = args.indexOf('-o');",
  "if (o >= 0 && args[o + 1]) fs.writeFileSync(args[o + 1], '## 改了什么\\n- edited.txt：完成了\\n## 测试结果\\n已通过\\n## 没做完 / 拿不准的地方\\n无');",
].join('\n');

test('默认配置包含 projects.roots 与 projects.ignore；中控在本体/下时根目录推导到总文件夹', async (t) => {
  const { C, home } = await fixture(t);
  C.writeJSON(path.join(home, 'config.json'), {});
  const cfg = C.loadConfig();
  assert.deepEqual(cfg.projects, { roots: [C.ROOT], ignore: [] });
  assert.deepEqual(C.projectRoots(), [C.ROOT]);

  assert.equal(Auto.deriveRoot('/tmp/General/_zhongkong'), path.resolve('/tmp/General'));
  assert.equal(Auto.deriveRoot('/tmp/General/本体/_zhongkong'), path.resolve('/tmp/General'));
});

test('新文件夹开对话自动注册：建任务图、写设置且不弄脏 git、项目列表与动态可见', async (t) => {
  const f = await fixture(t);
  const { C, root, home, env } = f;
  const fresh = path.join(root, '星图');
  initRepo(fresh);

  fireStart(home, env, fresh, 'sess-star');

  // 项目列表与接口里出现它
  const found = C.listProjects().find((p) => p.name === '星图');
  assert.ok(found, 'listProjects 应包含自动注册的新项目');
  assert.equal(found.auto, true);
  assert.equal(fs.realpathSync.native(found.dir), fs.realpathSync.native(fresh));

  const request = await api(f);
  const state = await request('/api/state');
  assert.ok(state.body.projects.some((p) => p.name === '星图'), '/api/state 应包含新项目');

  // 任务图建好了
  assert.ok(fs.existsSync(C.tasksFile('星图')), '应为新项目建好任务图文件');
  assert.deepEqual(C.loadTasks('星图').tasks, []);

  // Claude 项目设置写好了，且 git 仓库保持干净（通过 .git/info/exclude 忽略，不改 .gitignore）
  const settings = C.readJSON(path.join(fresh, C.PROJECT_SETTINGS));
  assert.ok(settings, '应写好 .claude/settings.local.json');
  assert.ok(settings.permissions?.allow?.includes('Bash(zk:*)'));
  if (platformName() === 'win') assert.ok(settings.permissions?.allow?.includes('PowerShell(zk *)'));
  assert.ok(settings.permissions?.additionalDirectories?.includes(C.ZK_HOME));
  assert.ok(settings.hooks?.SessionStart?.some((m) => (m.hooks || []).some((h) =>
    platformName() === 'win' ? h.args?.[1] === 'hook' && h.args?.[2] === 'start' : h.command.includes(' hook start'))));
  assert.equal(git(fresh, 'status', '--porcelain').trim(), '', '自动写入项目设置不应弄脏 git 工作区');
  assert.equal(fs.existsSync(path.join(fresh, '.gitignore')), false, '不应改动或新建用户的 .gitignore');

  // 动态里记一条「新项目接上了：<名字>」，对话状态也归到这个项目
  const regEvents = C.recentEvents().filter((e) => e.event === 'project' && e.action === 'register' && e.project === '星图');
  assert.equal(regEvents.length, 1);
  assert.equal(regEvents[0].text, '新项目接上了：星图');
  assert.equal(C.readSessionState('sess-star')?.project, '星图');

  const feed = await request(`/api/projects/${encodeURIComponent('星图')}/feed`);
  assert.ok(feed.body.events.some((e) => e.event === 'project' && e.text === '新项目接上了：星图'));
});

test('隐藏文件夹、ignore 里的、容器目录和本体/下的文件夹都不自动注册（中控仓库自己除外）', async (t) => {
  const { C, root, home, env, config } = await fixture(t);
  const absIgnore = path.join(root, '绝对忽略');
  config({ projects: { ignore: ['草稿', '项目/临时测试', absIgnore] } });

  const skipDirs = [
    path.join(root, '.hidden'),
    path.join(root, '_private'),
    path.join(root, '草稿'),
    absIgnore,
    path.join(root, '项目'),
    path.join(root, '项目', '.secret'),
    path.join(root, '项目', '临时测试'),
    path.join(root, '本体'),
    path.join(root, '本体', '侧边栏'),
    path.join(root, '本体', '员工照'),
  ];
  for (const d of skipDirs) fs.mkdirSync(d, { recursive: true });

  for (const [i, d] of skipDirs.entries()) {
    fireStart(home, env, d, `skip-${i}`);
    assert.equal(fs.existsSync(path.join(d, C.PROJECT_SETTINGS)), false, `不应写入项目设置：${d}`);
    assert.equal(C.projectOf(d), null, `不应被认成项目：${d}`);
  }

  const names = new Set(C.listProjects().map((p) => p.name));
  for (const bad of ['.hidden', '_private', '草稿', '绝对忽略', '项目', '.secret', '临时测试', '本体', '侧边栏', '员工照']) {
    assert.equal(names.has(bad), false, `不应出现在项目列表：${bad}`);
  }
  const regEvents = C.recentEvents().filter((e) => e.event === 'project' && e.action === 'register');
  assert.deepEqual(regEvents, []);
});

test('项目/ 两层布局、中控位于本体/下、以及自定义 roots 都正常识别且不移动任何文件夹', async (t) => {
  const { C, root, home, env, config } = await fixture(t);
  fs.writeFileSync(path.join(root, 'CLAUDE.md'), '# 团队总规则测试\n');

  // 1. General/项目/ 下：已有 .zhongkong.json 的直接认出，新建空文件夹开对话自动接上
  const existingInSub = path.join(root, '项目', '旧星尘');
  fs.mkdirSync(existingInSub, { recursive: true });
  C.writeJSON(path.join(existingInSub, C.PROJECT_META), { desc: '早就有配置', created: C.now() });

  const newInSub = path.join(root, '项目', '新星尘');
  fs.mkdirSync(newInSub, { recursive: true });

  assert.ok(C.listProjects().some((p) => p.name === '旧星尘'), '项目/ 下已有 .zhongkong.json 的应直接出现');
  assert.equal(C.listProjects().some((p) => p.name === '新星尘'), false, '开对话前项目/ 下的空文件夹还未注册');

  fireStart(home, env, newInSub, 'sub-new');
  assert.ok(C.listProjects().some((p) => p.name === '新星尘' && fs.realpathSync.native(p.dir) === fs.realpathSync.native(newInSub)));
  assert.equal(C.projectOf(newInSub), '新星尘');
  assert.ok(fs.existsSync(C.tasksFile('新星尘')));

  // 已有 .zhongkong.json 的开对话不重复注册
  fireStart(home, env, existingInSub, 'sub-old');
  assert.equal(
    C.recentEvents().filter((e) => e.event === 'project' && e.action === 'register' && e.project === '旧星尘').length,
    0,
  );

  // 同名撞车时自动避开（General/甲 已存在，General/项目/甲 自动命名为 甲-2）
  const sameName = path.join(root, '项目', '甲');
  fs.mkdirSync(sameName, { recursive: true });
  fireStart(home, env, sameName, 'sub-dup');
  assert.equal(C.projectOf(sameName), '甲-2');
  assert.equal(C.projectOf(path.join(root, '甲')), '甲');

  // 2. 自定义 config.projects.roots（位于 General 外面）：自动注册并注入 General/CLAUDE.md
  const extraRoot = makeTempDir(t, 'zk-extra-root-');
  const extNew = path.join(extraRoot, '外置项目');
  fs.mkdirSync(extNew, { recursive: true });
  config({ projects: { roots: [root, extraRoot], ignore: [] } });

  const extOut = fireStart(home, env, extNew, 'ext-new');
  assert.ok(C.listProjects().some((p) => p.name === '外置项目' && fs.realpathSync.native(p.dir) === fs.realpathSync.native(extNew)));
  assert.match(JSON.parse(extOut).hookSpecificOutput.additionalContext, /团队总规则测试/);

  // 3. 完整两层布局沙箱：中控放在 <sandbox>/本体/_zk，项目在 <sandbox>/项目/，其他工具在 <sandbox>/本体/
  const sandbox = makeTempDir(t, 'zk-twolayer-');
  const zkInCore = path.join(sandbox, '本体', '_zk');
  for (const f of COPY_FILES) {
    fs.mkdirSync(path.dirname(path.join(zkInCore, f)), { recursive: true });
    fs.copyFileSync(path.join(REPO, f), path.join(zkInCore, f));
  }
  const C2 = await import(pathToFileURL(path.join(zkInCore, 'lib/core.mjs')).href);
  C2.ensureDirs();
  C2.writeJSON(path.join(zkInCore, 'config.json'), { notify: { mac: false, jobs: false }, failover: { enabled: false }, pause: { threshold: 0 } });
  assert.equal(fs.realpathSync.native(C2.ROOT), sandbox, '中控放在本体/下时 ROOT 应指向总文件夹');

  const env2 = { ...process.env, HOME: sandbox, USERPROFILE: sandbox };
  for (const k of ['ZK_PROJECT', 'CLAUDE_PROJECT_DIR', 'CLAUDE_ENV_FILE', 'ZK_SESSION', 'CLAUDE_CODE_SESSION_ID', 'ZK_MEETING', 'ZK_BACKGROUND', 'CODEX_HOME']) delete env2[k];

  const appDir = path.join(sandbox, '项目', '飞船');
  const sideDir = path.join(sandbox, '本体', '侧边栏');
  fs.mkdirSync(appDir, { recursive: true });
  fs.mkdirSync(sideDir, { recursive: true });

  fireStart(zkInCore, env2, appDir, 'two-app');
  fireStart(zkInCore, env2, sideDir, 'two-side');
  fireStart(zkInCore, env2, zkInCore, 'two-self');
  fireStart(zkInCore, env2, zkInCore, 'two-self-2');

  const list2 = C2.listProjects().map((p) => p.name).sort();
  assert.deepEqual(list2, ['zk', '飞船'], '项目/ 下和中控仓库自己都接上，本体/ 下的侧边栏不注册');
  assert.equal(C2.projectOf(sideDir), null);
  assert.equal(C2.projectOf(zkInCore), 'zk');
  assert.equal(C2.projectOf(appDir), '飞船');
  assert.equal(
    C2.recentEvents().filter((e) => e.event === 'project' && e.action === 'register' && e.project === 'zk').length,
    1,
    '中控仓库自己重复开对话不应重复注册',
  );
});

test('已经是项目的不重复注册，不覆盖已有任务图', async (t) => {
  const { C, root, home, env } = await fixture(t);

  // 1. createProject 建的正规项目
  const created = C.createProject('正规项目');
  fireStart(home, env, created.dir, 'reg-1');
  fireStart(home, env, created.dir, 'reg-2');
  assert.equal(
    C.recentEvents().filter((e) => e.event === 'project' && e.action === 'register' && e.project === '正规项目').length,
    0,
  );

  // 2. linkProject 接进来的已有文件夹（含中控仓库自己）
  const extDir = makeTempDir(t, 'zk-linked-');
  C.linkProject(extDir, { name: '外链项目' });
  C.linkProject(home, { name: '中控' });
  fireStart(home, env, extDir, 'link-1');
  fireStart(home, env, home, 'link-zk');
  assert.equal(
    C.recentEvents().filter((e) => e.event === 'project' && e.action === 'register').length,
    0,
    '已通过 linkProject 接进来的项目和已链接的中控仓库都不应再自动注册',
  );

  // 3. 自动注册的项目二次开对话：不重复注册、不覆盖已有任务图
  const autoDir = path.join(root, '项目', '二次测试');
  fs.mkdirSync(autoDir, { recursive: true });
  fireStart(home, env, autoDir, 'auto-1');
  C.addTask('二次测试', { title: '必须保留的任务' });
  fireStart(home, env, autoDir, 'auto-2');
  fireStart(home, env, autoDir, 'auto-3');

  assert.equal(
    C.recentEvents().filter((e) => e.event === 'project' && e.action === 'register' && e.project === '二次测试').length,
    1,
  );
  assert.equal(Auto.readRegistry(C.STATE).filter((r) => r.name === '二次测试').length, 1);
  assert.deepEqual(C.loadTasks('二次测试').tasks.map((x) => x.title), ['必须保留的任务']);
});

test('General 下平铺、没有 .zhongkong.json 的老项目开对话：不新增注册记录、不改设置、不发动态', async (t) => {
  const { C, root, home, env } = await fixture(t);

  // 1. 早就在用的老项目：有任务图
  const withTasks = path.join(root, '老项目');
  fs.mkdirSync(withTasks, { recursive: true });
  fs.mkdirSync(path.dirname(C.tasksFile('老项目')), { recursive: true });
  C.writeJSON(C.tasksFile('老项目'), { project: '老项目', next: 2, tasks: [{ id: 't1', title: '旧任务', status: 'todo', who: 'claude', after: [] }] });
  // 2. 早就在用的老项目：装中控时已经写过项目设置（带中控的钩子）
  const withSettings = path.join(root, '老设置');
  fs.mkdirSync(withSettings, { recursive: true });
  C.writeProjectSettings(withSettings);
  const settingsFile = path.join(withSettings, C.PROJECT_SETTINGS);
  const settingsBefore = fs.readFileSync(settingsFile, 'utf8');
  const mtimeBefore = fs.statSync(settingsFile).mtimeMs;

  for (const dir of [withTasks, withSettings]) {
    assert.ok(C.listProjects().some((p) => !p.missing && fs.realpathSync.native(p.dir) === fs.realpathSync.native(dir)), '开对话前已经在项目列表里');
  }
  fireStart(home, env, withTasks, 'old-1');
  fireStart(home, env, withTasks, 'old-2');
  fireStart(home, env, withSettings, 'old-3');

  assert.deepEqual(Auto.readRegistry(C.STATE), [], '不新增注册记录');
  assert.equal(fs.existsSync(path.join(withTasks, C.PROJECT_SETTINGS)), false, '不改老项目的设置');
  assert.equal(fs.readFileSync(settingsFile, 'utf8'), settingsBefore);
  assert.equal(fs.statSync(settingsFile).mtimeMs, mtimeBefore);
  assert.deepEqual(C.recentEvents().filter((e) => e.event === 'project' && e.action === 'register'), [], '不发「新项目接上了」');
  assert.deepEqual(C.loadTasks('老项目').tasks.map((x) => x.title), ['旧任务']);
  assert.equal(C.projectOf(withTasks), '老项目');
  assert.equal(C.projectOf(withSettings), '老设置');
  assert.equal(C.listProjects().find((p) => p.name === '老项目').auto, undefined);

  // 单看 isRegisteredProject：项目列表里有同一个目录（不是 missing）就算已注册
  const projects = C.listProjects();
  assert.equal(Auto.isRegisteredProject(withTasks, { projects, stateDir: C.STATE, projectMeta: C.PROJECT_META }), true);
  const missing = projects.map((p) => (p.name === '老项目' ? { ...p, missing: true } : p));
  assert.equal(Auto.isRegisteredProject(withTasks, { projects: missing, stateDir: C.STATE, projectMeta: C.PROJECT_META }), false);
});

test('跨项目派活记到发起的项目：targetProject、任务图、事件、通知、共享上下文与续接都按发起项目走', async (t) => {
  const { C, H, root, home, env, config } = await fixture(t);
  const dirA = path.join(root, '项目A');
  const dirB = path.join(root, '项目B');
  initRepo(dirA);
  initRepo(dirB);
  C.writeJSON(path.join(dirA, C.PROJECT_META), { created: C.now() });
  C.writeJSON(path.join(dirB, C.PROJECT_META), { created: C.now() });

  const fakeCodex = path.join(home, 'fake-codex.mjs');
  writeCommand(fakeCodex, FAKE_CODEX);
  config({ codex: { command: fakeCodex } });
  const R = await import(pathToFileURL(path.join(home, 'lib/relay.mjs')).href);

  C.addTask('项目A', { title: '跨项目修一下', who: 'backend' });
  const sessA = 'sess-proj-a';
  C.writeSessionState({ session: sessA, project: '项目A', event: 'prompt', t: Date.now() });

  // 在项目A 对话里派活改项目B
  const out = runZk(home, env, ['codex', 'write', dirB, '改项目B的文件', '--task', 't1'], {
    cwd: dirA,
    extraEnv: { CLAUDE_PROJECT_DIR: dirA, ZK_SESSION: sessA },
  });
  const id = out.match(/工单号：(\S+)/)[1];
  assert.ok(await until(() => C.getJob(id)?.status === 'done', 8000), '工单未完成');

  const job = C.getJob(id);
  assert.equal(job.project, '项目A', 'job.project 应记到发起的项目A');
  assert.equal(job.targetProject, '项目B', 'job.targetProject 应记下目标目录的项目B');
  assert.equal(fs.realpathSync.native(job.repo), fs.realpathSync.native(dirB), '实际改动的工作树应在项目B仓库');

  // 任务图按 job.project 走（项目A挂上，项目B不受影响）
  const taskA = C.loadTasks('项目A').tasks.find((x) => x.id === 't1');
  assert.deepEqual([taskA.status, taskA.jobs], ['review', [id]]);
  assert.deepEqual(C.loadTasks('项目B').tasks, []);

  // 事件按 job.project 走
  const evs = C.recentEvents().filter((e) => e.job === id);
  assert.ok(evs.length >= 2);
  assert.ok(evs.every((e) => e.project === '项目A' && e.targetProject === '项目B'));

  // 共享上下文按 job.project 走
  assert.equal(R.readContext('项目A').filter((e) => e.job === id).length, 1);
  assert.deepEqual(R.readContext('项目B'), []);

  // 通知标题按 job.project 走
  const notice = jobNotice(job, undefined, { roles: C.loadRoles(), taskTitle: C.jobTaskTitle(job) });
  assert.match(notice.title, /^项目A · /);
  assert.doesNotMatch(notice.title, /项目B/);

  // 命令行 result、status 和历史接口都按发起项目走
  const resText = runZk(home, env, ['result', id], { cwd: dirA });
  assert.match(resText, /项目：项目A（目标目录项目：项目B）/);
  assert.match(runZk(home, env, ['status'], { cwd: dirA, extraEnv: { CLAUDE_PROJECT_DIR: dirA } }), new RegExp(id));
  assert.doesNotMatch(runZk(home, env, ['status'], { cwd: dirB }), new RegExp(id));
  assert.equal(H.callsPage(new URLSearchParams('project=项目A')).items.find((c) => c.id === id)?.targetProject, '项目B');
  assert.equal(H.callsPage(new URLSearchParams('project=项目B')).items.some((c) => c.id === id), false);

  // 即便对话中途 cd 到了项目B，只要 CLAUDE_PROJECT_DIR 是项目A，派只读活依然记到项目A
  const readOut = runZk(home, env, ['role', 'checker', '.', '查项目B的资料'], {
    cwd: dirB,
    extraEnv: { CLAUDE_PROJECT_DIR: dirA, ZK_SESSION: sessA },
  });
  const readId = readOut.match(/工单号：(\S+)/)[1];
  assert.ok(await until(() => C.getJob(readId)?.status === 'done', 8000));
  assert.deepEqual([C.getJob(readId).project, C.getJob(readId).targetProject], ['项目A', '项目B']);

  // 续接保留 project 和 targetProject
  const followOut = runZk(home, env, ['codex', 'resume', id, '再补一行'], {
    cwd: dirA,
    extraEnv: { CLAUDE_PROJECT_DIR: dirA, ZK_SESSION: sessA },
  });
  const followId = followOut.match(/工单号：(\S+)/)[1];
  assert.ok(await until(() => C.getJob(followId)?.status === 'done', 8000));
  assert.deepEqual([C.getJob(followId).project, C.getJob(followId).targetProject], ['项目A', '项目B']);

  // 同项目派活不写多余的 targetProject
  const sameOut = runZk(home, env, ['role', 'checker', dirA, '查自己'], {
    cwd: dirA,
    extraEnv: { CLAUDE_PROJECT_DIR: dirA },
  });
  const sameId = sameOut.match(/工单号：(\S+)/)[1];
  assert.ok(await until(() => C.getJob(sameId)?.status === 'done', 8000));
  assert.deepEqual([C.getJob(sameId).project, C.getJob(sameId).targetProject], ['项目A', undefined]);

  // 在项目外（无发起项目）直接运行命令行时，退回按目标目录算
  const outsideOut = runZk(home, env, ['role', 'checker', dirB, '外部直接派'], { cwd: root });
  const outsideId = outsideOut.match(/工单号：(\S+)/)[1];
  assert.ok(await until(() => C.getJob(outsideId)?.status === 'done', 8000));
  assert.deepEqual([C.getJob(outsideId).project, C.getJob(outsideId).targetProject], ['项目B', undefined]);

  // 出报表（source: finance）依然不归属项目；task-plan 依然按目标目录归属项目
  const finDir = path.join(C.STATE, 'finance');
  fs.mkdirSync(finDir, { recursive: true });
  const finId = 'cx-1203-010203-a1b2';
  runZk(home, env, ['role', 'cfo', finDir, '写日报'], {
    cwd: dirA,
    extraEnv: { CLAUDE_PROJECT_DIR: dirA, ZK_FINANCE_JOB: finId },
  });
  assert.ok(await until(() => C.getJob(finId)?.status === 'done', 8000));
  assert.deepEqual([C.getJob(finId).project, C.getJob(finId).targetProject], [null, undefined]);

  const Z = await import(pathToFileURL(path.join(home, 'lib/zk.mjs')).href);
  const prevClaudeDir = process.env.CLAUDE_PROJECT_DIR;
  let planJob;
  try {
    process.env.CLAUDE_PROJECT_DIR = dirA;
    planJob = Z.readOnlyRoleJob(dirB, '拆任务：测试', {}, C.findRole('checker'), { source: 'task-plan' });
  } finally {
    if (prevClaudeDir === undefined) delete process.env.CLAUDE_PROJECT_DIR;
    else process.env.CLAUDE_PROJECT_DIR = prevClaudeDir;
  }
  assert.ok(await until(() => C.getJob(planJob.id)?.status === 'done', 8000));
  assert.deepEqual([C.getJob(planJob.id).project, C.getJob(planJob.id).targetProject], ['项目B', undefined]);
});

test('记忆不串：两个项目的共享上下文、任务图、事件、会议纪要和对话提示各自隔离、互不覆盖', async (t) => {
  const { C, root, home, env } = await fixture(t);
  const R = await import(pathToFileURL(path.join(home, 'lib/relay.mjs')).href);
  const M = await import(pathToFileURL(path.join(home, 'lib/meeting.mjs')).href);
  const P = await import(pathToFileURL(path.join(home, 'lib/peers.mjs')).href);

  // 一个在平铺目录，一个在 项目/ 子目录
  const dirA = path.join(root, '阿尔法');
  const dirB = path.join(root, '项目', '贝塔');
  fs.mkdirSync(dirA, { recursive: true });
  fs.mkdirSync(dirB, { recursive: true });
  fireStart(home, env, dirA, 'mem-a1');
  fireStart(home, env, dirB, 'mem-b1');

  // 1. 共享上下文隔离（含中途 cd 到另一个项目目录，以及超过裁剪上限时原子重写）
  runZk(home, env, ['handoff', '阿尔法专属交接内容'], {
    cwd: dirB,
    extraEnv: { CLAUDE_PROJECT_DIR: dirA },
  });
  runZk(home, env, ['handoff', '贝塔专属交接内容'], {
    cwd: dirB,
    extraEnv: { CLAUDE_PROJECT_DIR: dirB },
  });
  // 往阿尔法写入超过裁剪上限（KEEP * 1.5 = 300）的记录，验证原子裁剪不损数据、无残留 tmp 且不影响贝塔
  const seed = Array.from({ length: 300 }, (_, i) =>
    JSON.stringify({ t: Date.now() + i, job: `seed-${i}`, kind: 'handoff', engine: 'claude', status: 'done', handoff: `阿尔法旧记录-${i + 1}` }),
  ).join('\n') + '\n';
  fs.appendFileSync(R.contextFile('阿尔法'), seed);
  R.recordHandoff('阿尔法', { text: '阿尔法记录-50' });
  const ctxA = R.readContext('阿尔法', 300);
  const ctxB = R.readContext('贝塔', 100);
  assert.equal(ctxA.length, 200, '超过阈值后应原子裁剪为最近 200 条');
  assert.ok(ctxA.every((e) => !String(e.handoff || '').includes('贝塔')));
  assert.equal(ctxA.at(-1).handoff, '阿尔法记录-50');
  assert.equal(fs.readdirSync(path.dirname(R.contextFile('阿尔法'))).some((n) => n.endsWith('.tmp')), false);
  assert.equal(ctxB.length, 1);
  assert.equal(ctxB[0].handoff, '贝塔专属交接内容');

  const outA = runZk(home, env, ['context'], { cwd: dirB, extraEnv: { CLAUDE_PROJECT_DIR: dirA } });
  const outB = runZk(home, env, ['context'], { cwd: dirB, extraEnv: { CLAUDE_PROJECT_DIR: dirB } });
  assert.match(outA, /阿尔法记录-50/);
  assert.doesNotMatch(outA, /贝塔专属交接内容/);
  assert.match(outB, /贝塔专属交接内容/);
  assert.doesNotMatch(outB, /阿尔法/);

  const startA = JSON.parse(fireStart(home, env, dirA, 'mem-a2')).hookSpecificOutput.additionalContext;
  const startB = JSON.parse(fireStart(home, env, dirB, 'mem-b2')).hookSpecificOutput.additionalContext;
  assert.match(startA, /阿尔法记录-50/);
  assert.doesNotMatch(startA, /贝塔专属交接内容/);
  assert.match(startB, /贝塔专属交接内容/);
  assert.doesNotMatch(startB, /阿尔法记录-50/);

  // 2. 任务图隔离（即便 cwd 在 dirB，CLAUDE_PROJECT_DIR 在 dirA 时任务也只写进阿尔法）
  runZk(home, env, ['task', 'add', '阿尔法专属任务'], { cwd: dirB, extraEnv: { CLAUDE_PROJECT_DIR: dirA } });
  runZk(home, env, ['task', 'add', '贝塔专属任务'], { cwd: dirB, extraEnv: { CLAUDE_PROJECT_DIR: dirB } });
  assert.deepEqual(C.loadTasks('阿尔法').tasks.map((x) => x.title), ['阿尔法专属任务']);
  assert.deepEqual(C.loadTasks('贝塔').tasks.map((x) => x.title), ['贝塔专属任务']);

  // 3. 事件按项目严格隔离
  const allEvents = C.recentEvents();
  const feedA = projectFeed(allEvents, '阿尔法');
  const feedB = projectFeed(allEvents, '贝塔');
  assert.ok(feedA.length > 0 && feedA.every((e) => e.project === '阿尔法'));
  assert.ok(feedB.length > 0 && feedB.every((e) => e.project === '贝塔'));
  assert.ok(feedA.some((e) => e.title === '阿尔法专属任务') && !feedA.some((e) => e.title === '贝塔专属任务'));
  assert.ok(feedB.some((e) => e.title === '贝塔专属任务') && !feedB.some((e) => e.title === '阿尔法专属任务'));

  // 4. 会议纪要与 meetingContext 按项目隔离；无项目调用不串、不消耗别项目的送达标记
  const makeEndedMeeting = (id, project, topic, decisions, summaryDir) => {
    const mDir = path.join(C.STATE, 'meetings', id);
    fs.mkdirSync(mDir, { recursive: true });
    const summaryPath = summaryDir ? path.join(summaryDir, '会议纪要', `${id}.md`) : path.join(mDir, 'summary.md');
    fs.mkdirSync(path.dirname(summaryPath), { recursive: true });
    fs.writeFileSync(summaryPath, `## 已经定下的事\n\n- ${decisions}\n`);
    C.writeJSON(path.join(mDir, 'meta.json'), {
      id, project, topic, status: 'ended', started: C.now(), ended: C.now(),
      summaryPath, decisions: `- ${decisions}`, tasksAdded: [], proposals: [],
    });
  };
  makeEndedMeeting('mt-1203-010001-aaaa', '阿尔法', '阿尔法议题', '阿尔法拍板', dirA);
  makeEndedMeeting('mt-1203-010002-bbbb', '贝塔', '贝塔议题', '贝塔拍板', dirB);
  makeEndedMeeting('mt-1203-010003-cccc', null, '全局无项目议题', '全局拍板', null);

  assert.deepEqual(M.meetingContext(null), [], '无项目时 meetingContext 不应返回任何会议');
  assert.deepEqual(M.meetingContext(undefined), [], 'undefined 时 meetingContext 不应串到其他项目');

  const mCtxA = M.meetingContext('阿尔法').join('\n');
  const mCtxB = M.meetingContext('贝塔').join('\n');
  assert.match(mCtxA, /阿尔法议题[\s\S]*阿尔法拍板/);
  assert.doesNotMatch(mCtxA, /贝塔|全局/);
  assert.match(mCtxB, /贝塔议题[\s\S]*贝塔拍板/);
  assert.doesNotMatch(mCtxB, /阿尔法|全局/);
  assert.deepEqual(M.listMeetings({ project: '阿尔法' }).map((m) => m.id), ['mt-1203-010001-aaaa']);
  assert.deepEqual(M.listMeetings({ project: '贝塔' }).map((m) => m.id), ['mt-1203-010002-bbbb']);

  // 5. peerContext 记录所属项目，不跨项目互相干扰
  C.writeSessionState({ session: 'peer-only-a', project: '阿尔法', event: 'prompt', t: Date.now() });
  const peerInA = P.peerContext('阿尔法', 'shared-sid').join('\n');
  assert.match(peerInA, /peer-onl/);
  assert.doesNotMatch(peerInA, /mem-b/);
  // 贝塔此前开过 mem-b1/mem-b2，只看得到贝塔自己的对话，看不到阿尔法的
  const peerInB = P.peerContext('贝塔', 'shared-sid').join('\n');
  assert.match(peerInB, /mem-b1/);
  assert.doesNotMatch(peerInB, /peer-onl|mem-a/);
  // 切到一个没有其他在线对话的项目时，不应拿上个项目的快照误报「只剩这一个主控对话」
  const peerInC = P.peerContext('伽马', 'shared-sid').join('\n');
  assert.equal(peerInC, '', '切换项目不应误报上个项目的「只剩这一个主控对话」');
});

test('全局钩子：新文件夹第一个对话就接上（注册、写设置、记动态、写 autolinked 和 CLAUDE_ENV_FILE、zk sessions 能列出）', async (t) => {
  const { C, root, home, env, zk } = await fixture(t);
  const fresh = path.join(root, 'zhongkong222');
  fs.mkdirSync(fresh);
  const envFile = path.join(root, 'claude-env');
  fs.writeFileSync(envFile, '');

  const r = fireGlobal(home, env, 'start', fresh, 'gfirst01', { CLAUDE_ENV_FILE: envFile });
  assert.equal(r.status, 0);
  assert.equal(r.stderr, '');

  const found = C.listProjects().find((p) => p.name === 'zhongkong222');
  assert.ok(found, '出现在项目列表里');
  assert.equal(found.auto, true);
  assert.ok(fs.existsSync(C.tasksFile('zhongkong222')), '有任务图');
  const settings = C.readJSON(path.join(fresh, C.PROJECT_SETTINGS));
  assert.ok(settings?.hooks?.SessionStart?.some((m) => m.hooks.some((h) =>
    platformName() === 'win'
      ? h.args?.[0] === path.join(home, 'lib', 'zk.mjs') && h.args?.[1] === 'hook' && h.args?.[2] === 'start'
      : h.command.includes(path.join(home, 'bin', 'zk')) && h.command.endsWith(' hook start'))), '项目设置里有中控钩子');
  assert.ok(settings.permissions.allow.includes('Bash(zk:*)'));
  const reg = C.recentEvents().filter((e) => e.event === 'project' && e.action === 'register');
  assert.deepEqual(reg.map((e) => e.text), ['新项目接上了：zhongkong222']);

  assert.ok(fs.existsSync(path.join(C.STATE, 'autolinked', 'gfirst01')), '对话号记进 autolinked');
  assert.equal(C.isAutolinked('gfirst01'), true);
  const envText = fs.readFileSync(envFile, 'utf8');
  const expectedBin = platformName() === 'win' ? gitBashPath(C.BIN) : C.BIN;
  assert.ok(envText.includes("export PATH='" + expectedBin + "':\"$PATH\""), '这个对话里 zk 能用');
  assert.match(envText, /^export ZK_SESSION=gfirst01$/m);

  assert.deepEqual(sessionEvents(C, 'gfirst01'), ['start']);
  assert.equal(C.readSessionState('gfirst01')?.project, 'zhongkong222');
  assert.match(zk(['sessions']), /gfirst01 {2}\[zhongkong222\]/);
});

test('全局钩子接上的第一个对话：后续事件由全局钩子记，项目钩子同时被调用时直接退出，每种事件只有一条', async (t) => {
  const { C, root, home, env } = await fixture(t);
  const fresh = path.join(root, '新文件夹');
  fs.mkdirSync(fresh);
  fireGlobal(home, env, 'start', fresh, 'gdedupe1');
  // Claude Code 中途重新读了项目设置：项目钩子也被调用
  fireProject(home, env, 'start', fresh, 'gdedupe1');
  for (const ev of ['prompt', 'stop']) {
    const g = fireGlobal(home, env, ev, fresh, 'gdedupe1');
    assert.equal(g.status, 0);
    assert.equal(g.stderr, '');
    assert.equal(fireProject(home, env, ev, fresh, 'gdedupe1'), '', '项目钩子直接退出，什么都不输出');
  }
  // 用完工具（PostToolUse）只有项目钩子会调，它也直接退出；全局钩子不认 tool
  fireProject(home, env, 'tool', fresh, 'gdedupe1');
  assert.equal(fireGlobal(home, env, 'tool', fresh, 'gdedupe1').stdout, '');
  assert.deepEqual(sessionEvents(C, 'gdedupe1'), ['start', 'prompt', 'stop']);
  assert.equal(C.readSessionState('gdedupe1').event, 'stop');
  assert.equal(C.recentEvents().filter((e) => e.event === 'project' && e.action === 'register').length, 1);

  // 对话结束、整理对话也只记一次
  fireGlobal(home, env, 'end', fresh, 'gdedupe1');
  fireProject(home, env, 'end', fresh, 'gdedupe1');
  assert.deepEqual(sessionEvents(C, 'gdedupe1'), ['start', 'prompt', 'stop', 'end']);
});

test('全局钩子接上的对话：每次有事件都刷新 autolinked 记录，开了超过 7 天也不被清掉', async (t) => {
  const { C, root, home, env } = await fixture(t);
  const G = await import(pathToFileURL(path.join(home, 'lib/global-hooks.mjs')).href);
  const fresh = path.join(root, '开很久');
  fs.mkdirSync(fresh);
  fireGlobal(home, env, 'start', fresh, 'glong001');
  const mark = path.join(C.STATE, 'autolinked', 'glong001');
  const old = new Date(Date.now() - 8 * 86400000);
  fs.utimesSync(mark, old, old);
  // 8 天后这个对话又说了一句话：记录的修改时间刷新成现在
  fireGlobal(home, env, 'prompt', fresh, 'glong001');
  assert.ok(Date.now() - fs.statSync(mark).mtimeMs < 60000, '转交事件前刷新修改时间');
  assert.equal(G.pruneAutolinked({ zkHome: home }), 0);
  assert.equal(fs.existsSync(mark), true);
  assert.deepEqual(sessionEvents(C, 'glong001'), ['start', 'prompt']);
  // 真的 7 天没动静的才清
  fs.utimesSync(mark, old, old);
  assert.equal(G.pruneAutolinked({ zkHome: home }), 1);
  assert.equal(fs.existsSync(mark), false);
});

test('全局钩子接上的对话：批准以后项目钩子的 tool 事件照常清批准状态，不重复记事件', async (t) => {
  const { C, root, home, env } = await fixture(t);
  const fresh = path.join(root, '等批准');
  fs.mkdirSync(fresh);
  fireGlobal(home, env, 'start', fresh, 'gtool001');
  fireGlobal(home, env, 'prompt', fresh, 'gtool001');
  // 等批准由全局钩子记（Notification 的 permission_prompt）
  fireGlobal(home, env, 'permission', fresh, 'gtool001');
  fireProject(home, env, 'permission', fresh, 'gtool001');
  assert.ok(C.readSessionState('gtool001').approval, '记下在等批准');
  assert.equal(C.listInbox().filter((i) => i.key === 'claude-wait:等批准:gtool001').length, 1);
  assert.deepEqual(sessionEvents(C, 'gtool001'), ['start', 'prompt', 'permission']);

  // 批准以后：全局钩子不认 tool，项目钩子照常跑 resumeAfterApproval
  const before = fs.readFileSync(C.EVENTS, 'utf8');
  assert.equal(fireGlobal(home, env, 'tool', fresh, 'gtool001').stdout, '');
  assert.equal(fireProject(home, env, 'tool', fresh, 'gtool001'), '');
  const after = C.readSessionState('gtool001');
  assert.equal(after.approval, undefined, '批准状态清掉了');
  assert.equal(after.event, 'resume');
  assert.deepEqual(C.listInbox().filter((i) => i.key === 'claude-wait:等批准:gtool001'), [], '「项目经理等你批准」关掉了');
  const added = fs.readFileSync(C.EVENTS, 'utf8').slice(before.length).split('\n').filter(Boolean).map((l) => JSON.parse(l));
  assert.deepEqual(added.map((e) => [e.event, e.session]), [['resume', 'gtool001']], '只记一条 resume，没有别的');

  // 不在等批准时 tool 什么都不写；其他事件项目钩子照旧直接退出
  const before2 = fs.readFileSync(C.EVENTS, 'utf8');
  fireProject(home, env, 'tool', fresh, 'gtool001');
  fireProject(home, env, 'stop', fresh, 'gtool001');
  assert.equal(fs.readFileSync(C.EVENTS, 'utf8'), before2);
  fireGlobal(home, env, 'stop', fresh, 'gtool001');
  assert.deepEqual(sessionEvents(C, 'gtool001'), ['start', 'prompt', 'permission', 'resume', 'stop']);
});

test('已经接上的项目：全局钩子什么都不做，说一句话 events 只多一条 prompt、一条 stop', async (t) => {
  const { C, root, home, env } = await fixture(t);
  const fresh = path.join(root, '已接上');
  fs.mkdirSync(fresh);
  fireGlobal(home, env, 'start', fresh, 'glinked0');
  const settingsFile = path.join(fresh, C.PROJECT_SETTINGS);
  const settingsBefore = fs.readFileSync(settingsFile, 'utf8');

  // 之后新开的对话：Claude Code 读到项目设置，项目钩子和全局钩子都会被调用
  const r = fireGlobal(home, env, 'start', fresh, 'glinked1');
  assert.deepEqual([r.status, r.stdout, r.stderr], [0, '', '']);
  fireProject(home, env, 'start', fresh, 'glinked1');
  assert.equal(fs.existsSync(path.join(C.STATE, 'autolinked', 'glinked1')), false, '新对话不进 autolinked');

  const before = fs.readFileSync(C.EVENTS, 'utf8');
  for (const ev of ['prompt', 'stop']) {
    const g = fireGlobal(home, env, ev, fresh, 'glinked1');
    assert.deepEqual([g.status, g.stdout, g.stderr], [0, '', '']);
    fireProject(home, env, ev, fresh, 'glinked1');
  }
  const added = fs.readFileSync(C.EVENTS, 'utf8').slice(before.length).split('\n').filter(Boolean).map((l) => JSON.parse(l));
  assert.deepEqual(added.map((e) => [e.event, e.session]), [['prompt', 'glinked1'], ['stop', 'glinked1']]);
  assert.equal(fs.readFileSync(settingsFile, 'utf8'), settingsBefore, '项目设置不变');
  assert.equal(C.recentEvents().filter((e) => e.event === 'project' && e.action === 'register').length, 1);
});

test('后台任务做完、别的对话有动静的自动通知不算用户说话：记成接着干活；自动通知里带着用户的话的照样算', async (t) => {
  const { C, root, home, env } = await fixture(t);
  const dir = path.join(root, '自动通知');
  fs.mkdirSync(dir);
  fireGlobal(home, env, 'start', dir, 'gauto000'); // 接进来。之后新开的对话归项目钩子管
  fireProject(home, env, 'start', dir, 'gauto001');
  const done = '<task-notification>\n<task-id>b1</task-id>\n<status>completed</status>\n</task-notification>';
  const say = (prompt) => {
    fireProject(home, env, 'prompt', dir, 'gauto001', prompt);
    return [C.recentEvents().findLast((e) => e.session === 'gauto001').event, C.readSessionState('gauto001').event];
  };
  assert.deepEqual(say('先看一下任务图'), ['prompt', 'prompt']);
  assert.deepEqual(say(done), ['resume', 'resume']);
  assert.deepEqual(say(`${done}\n<side-sessions-event>写完了</side-sessions-event>`), ['resume', 'resume']);
  assert.deepEqual(say(`${done}\n顺便把标题改了`), ['prompt', 'prompt']);
  assert.deepEqual(say('页面上怎么写着 <task-notification> 这个词'), ['prompt', 'prompt']);
  assert.deepEqual(say(undefined), ['prompt', 'prompt'], '读不到说了什么的，照旧算用户说的');
});

test('全局钩子：不该接的文件夹什么都不做（隐藏、_ 开头、本体/、ignore、根目录以外、中控仓库和项目的副本）', async (t) => {
  const { C, root, home, env, config } = await fixture(t);
  config({ projects: { ignore: ['草稿'] } });
  const outside = makeTempDir(t, 'zk-outside-');
  const skipDirs = [
    path.join(root, '.hidden'),
    path.join(root, '_private'),
    path.join(root, '本体'),
    path.join(root, '本体', '侧边栏'),
    path.join(root, '草稿'),
    root,
    outside,
    path.join(outside, '别的文件夹'),
    path.join(home, '.zk-worktrees', 'cx-1203-000000-aaaa'),
    path.join(root, '某项目', '.zk-worktrees', 'cx-1203-000000-bbbb'),
  ];
  for (const d of skipDirs) fs.mkdirSync(d, { recursive: true });
  const envFile = path.join(outside, 'claude-env');
  fs.writeFileSync(envFile, '');
  const eventsBefore = C.readText(C.EVENTS, '');

  for (const [i, d] of skipDirs.entries()) {
    for (const ev of ['start', 'prompt', 'stop']) {
      const r = fireGlobal(home, env, ev, d, `gskip-${i}`, { CLAUDE_ENV_FILE: envFile });
      assert.deepEqual([r.status, r.stdout, r.stderr], [0, '', ''], `${d} ${ev}`);
    }
    assert.equal(fs.existsSync(path.join(d, C.PROJECT_SETTINGS)), false, `不应写入项目设置：${d}`);
  }
  assert.equal(fs.existsSync(path.join(home, C.PROJECT_SETTINGS)), false, '中控仓库的副本不接上中控仓库');
  assert.equal(fs.existsSync(path.join(root, '某项目', C.PROJECT_SETTINGS)), false, '项目的副本不接上那个项目');
  assert.equal(C.readText(C.EVENTS, ''), eventsBefore, '不记动态');
  assert.deepEqual(Auto.readRegistry(C.STATE), []);
  assert.equal(fs.existsSync(path.join(C.STATE, 'autolinked')), false);
  assert.equal(fs.readFileSync(envFile, 'utf8'), '');

  // 设置项 globalHooks.enabled 是 false：新文件夹也不接
  config({ globalHooks: { enabled: false } });
  const fresh = path.join(root, '关掉了');
  fs.mkdirSync(fresh);
  const r = fireGlobal(home, env, 'start', fresh, 'gdisabled');
  assert.deepEqual([r.status, r.stdout, r.stderr], [0, '', '']);
  assert.equal(fs.existsSync(path.join(fresh, C.PROJECT_SETTINGS)), false);
  assert.equal(C.readText(C.EVENTS, ''), eventsBefore);
});

test('跨项目显示：对话登记优先于 cwd、--project 显式归属并记 fromProject、事件和双边 feed、续接保留、异常与回退', async (t) => {
  const f = await fixture(t);
  const { C, root, home, env, config } = f;
  const dirA = path.join(root, '项目A');
  const dirB = path.join(root, '项目B');
  initRepo(dirA);
  initRepo(dirB);
  C.writeJSON(path.join(dirA, C.PROJECT_META), { created: C.now() });
  C.writeJSON(path.join(dirB, C.PROJECT_META), { created: C.now() });

  const fakeCodex = path.join(home, 'fake-codex.mjs');
  writeCommand(fakeCodex, FAKE_CODEX);
  const fakeAgy = path.join(home, 'fake-agy.mjs');
  writeCommand(fakeAgy, [
    "console.log(JSON.stringify({ event: 'init', conversation_id: 'gm-conv-auto' }));",
    "console.log(JSON.stringify({ event: 'result', result: { response: '好了' } }));",
  ].join('\n'));
  config({ codex: { command: fakeCodex }, gemini: { command: fakeAgy } });
  const R = await import(pathToFileURL(path.join(home, 'lib/relay.mjs')).href);

  const sessA = 'sess-from-a';
  const sessDeleted = 'sess-deleted-proj';
  C.writeSessionState({ session: sessA, project: '项目A', event: 'stop', t: Date.now() });
  C.writeSessionState({ session: sessDeleted, project: '已删项目', event: 'stop', t: Date.now() });

  const wtDirs = () => (fs.existsSync(path.join(dirB, C.WORKTREE_DIR)) ? fs.readdirSync(path.join(dirB, C.WORKTREE_DIR)) : []);
  const zkRaw = (args, { cwd = dirB, extraEnv = {} } = {}) =>
    spawnSync(process.execPath, [path.join(home, 'lib/zk.mjs'), ...args], {
      cwd,
      env: { ...env, ...extraEnv },
      encoding: 'utf8',
    });

  // 1. 对话登记在 A，命令在 B 目录里跑，不带 CLAUDE_PROJECT_DIR：project 是 A、targetProject 是 B，没有 fromProject
  const out1 = runZk(home, env, ['codex', 'write', '.', '从A派去B'], { cwd: dirB, extraEnv: { ZK_SESSION: sessA } });
  const id1 = out1.match(/工单号：(\S+)/)[1];
  assert.ok(await until(() => C.getJob(id1)?.status === 'done', 8000), '工单1未完成');
  const job1 = C.getJob(id1);
  assert.equal(job1.project, '项目A');
  assert.equal(job1.targetProject, '项目B');
  assert.equal(Object.hasOwn(job1, 'fromProject'), false);

  // zk task list 在 B 目录里跑但归属到 A 时，末尾提醒加 --project 项目B
  const listInB = runZk(home, env, ['task', 'list'], { cwd: dirB, extraEnv: { ZK_SESSION: sessA } });
  assert.match(listInB, /当前目录属于「项目B」，看它的任务图加 --project 项目B$/m);
  const listExplicitB = runZk(home, env, ['task', 'list', '--project', '项目B'], { cwd: dirB, extraEnv: { ZK_SESSION: sessA } });
  assert.doesNotMatch(listExplicitB, /当前目录属于/);

  // --task 指的任务在 project（A）没有、目标目录的项目（B）有时，报错提示加 --project 项目B，不建单子和工作树
  C.addTask('项目B', { title: '挂在B的任务', who: 'backend' });
  const beforeJobs = C.readJobs().length;
  const beforeWts = wtDirs();
  const wrongTask = zkRaw(['codex', 'write', '.', '没加project', '--task', 't1'], { extraEnv: { ZK_SESSION: sessA } });
  assert.equal(wrongTask.status, 1);
  assert.match(wrongTask.stderr, /任务 t1 不在「项目A」的任务图里.*项目B.*--project 项目B/);
  assert.equal(C.readJobs().length, beforeJobs);
  assert.deepEqual(wtDirs(), beforeWts);

  // 2. 同上，加 --project 项目B --task t1：project 是 B、fromProject 是 A，任务图 B 的 t1 挂上，事件带 fromProject，A 和 B 的 feed 都有
  const out2 = runZk(home, env, ['codex', 'write', '.', '明确记到B', '--project', '项目B', '--task', 't1'], {
    cwd: dirB,
    extraEnv: { ZK_SESSION: sessA },
  });
  const id2 = out2.match(/工单号：(\S+)/)[1];
  assert.ok(await until(() => C.getJob(id2)?.status === 'done', 8000), '工单2未完成');
  const job2 = C.getJob(id2);
  assert.equal(job2.project, '项目B');
  assert.equal(job2.targetProject, undefined);
  assert.equal(job2.fromProject, '项目A');
  const taskB = C.loadTasks('项目B').tasks.find((x) => x.id === 't1');
  assert.deepEqual([taskB.status, taskB.jobs], ['review', [id2]]);
  assert.deepEqual(C.loadTasks('项目A').tasks, []);

  const evs2 = C.recentEvents().filter((e) => e.job === id2);
  assert.ok(evs2.length >= 2);
  assert.ok(evs2.every((e) => e.project === '项目B' && e.fromProject === '项目A'));
  assert.ok(projectFeed(C.recentEvents(), '项目A').some((e) => e.job === id2 && e.fromProject === '项目A'));
  assert.ok(projectFeed(C.recentEvents(), '项目B').some((e) => e.job === id2 && e.fromProject === '项目A'));

  const request = await api(f);
  const feedA = await request(`/api/projects/${encodeURIComponent('项目A')}/feed`);
  const feedB = await request(`/api/projects/${encodeURIComponent('项目B')}/feed`);
  assert.ok(feedA.body.events.some((e) => e.job === id2 && e.fromProject === '项目A'));
  assert.ok(feedB.body.events.some((e) => e.job === id2 && e.fromProject === '项目A'));

  // 共享上下文仍只按 job.project 走
  assert.equal(R.readContext('项目B').filter((e) => e.job === id2).length, 1);
  assert.equal(R.readContext('项目A').filter((e) => e.job === id2).length, 0);

  // zk role 和 agy-ask 同样认 --project
  const roleOut = runZk(home, env, ['role', 'checker', '.', 'role记到B', '--project', '项目B'], {
    cwd: dirB,
    extraEnv: { ZK_SESSION: sessA },
  });
  const roleId = roleOut.match(/工单号：(\S+)/)[1];
  assert.ok(await until(() => C.getJob(roleId)?.status === 'done', 8000));
  assert.deepEqual([C.getJob(roleId).project, C.getJob(roleId).fromProject], ['项目B', '项目A']);

  const gemOut = runZk(home, env, ['gemini', 'ask', '.', 'gemini记到B', '--project', '项目B'], {
    cwd: dirB,
    extraEnv: { ZK_SESSION: sessA },
  });
  const gemId = gemOut.match(/工单号：(\S+)/)[1];
  assert.ok(await until(() => C.getJob(gemId)?.status === 'done', 8000));
  assert.deepEqual([C.getJob(gemId).project, C.getJob(gemId).fromProject], ['项目B', '项目A']);

  // 3. --project 写了不存在的项目：报错，不建单子和工作树
  const beforeBad = C.readJobs().length;
  const beforeBadWts = wtDirs();
  for (const args of [
    ['codex', 'write', '.', '不存在项目', '--project', '不存在的项目'],
    ['role', 'checker', '.', '不存在项目', '--project', '不存在的项目'],
  ]) {
    const bad = zkRaw(args, { extraEnv: { ZK_SESSION: sessA } });
    assert.equal(bad.status, 1);
    assert.match(bad.stderr, /认不出项目/);
  }
  assert.equal(C.readJobs().length, beforeBad);
  assert.deepEqual(wtDirs(), beforeBadWts);

  // zk help 和 zk role list 用法包含 --project
  assert.match(zkRaw([], { cwd: root }).stdout, /--project/);
  assert.match(runZk(home, env, ['role', 'list'], { cwd: root }), /--project/);

  // 4. 登记的项目已删：退回当前目录；没有对话号：和现在一样
  const delOut = runZk(home, env, ['role', 'checker', '.', '已删项目退回'], { cwd: dirB, extraEnv: { ZK_SESSION: sessDeleted } });
  const delId = delOut.match(/工单号：(\S+)/)[1];
  assert.ok(await until(() => C.getJob(delId)?.status === 'done', 8000));
  assert.deepEqual([C.getJob(delId).project, C.getJob(delId).targetProject, C.getJob(delId).fromProject], ['项目B', undefined, undefined]);

  const noSessOut = runZk(home, env, ['role', 'checker', '.', '无对话号'], { cwd: dirB });
  const noSessId = noSessOut.match(/工单号：(\S+)/)[1];
  assert.ok(await until(() => C.getJob(noSessId)?.status === 'done', 8000));
  assert.deepEqual([C.getJob(noSessId).project, C.getJob(noSessId).targetProject, C.getJob(noSessId).fromProject], ['项目B', undefined, undefined]);

  // 5. 续接后 fromProject 还在（即使不传 ZK_SESSION 也是从原单照抄）
  const followOut = runZk(home, env, ['codex', 'resume', id2, '再补一句'], { cwd: dirB });
  const followId = followOut.match(/工单号：(\S+)/)[1];
  assert.ok(await until(() => C.getJob(followId)?.status === 'done', 8000));
  const follow = C.getJob(followId);
  assert.deepEqual([follow.project, follow.targetProject, follow.fromProject], ['项目B', undefined, '项目A']);
  assert.ok(C.recentEvents().filter((e) => e.job === followId).every((e) => e.project === '项目B' && e.fromProject === '项目A'));

  // source 是 finance / task-plan 的不写 fromProject
  const finDir = path.join(C.STATE, 'finance');
  fs.mkdirSync(finDir, { recursive: true });
  const finId = 'cx-1221-010203-c3d4';
  runZk(home, env, ['role', 'cfo', finDir, '写日报'], {
    cwd: dirB,
    extraEnv: { ZK_SESSION: sessA, ZK_FINANCE_JOB: finId },
  });
  assert.ok(await until(() => C.getJob(finId)?.status === 'done', 8000));
  assert.deepEqual([C.getJob(finId).project, C.getJob(finId).fromProject], [null, undefined]);

  const Z = await import(pathToFileURL(path.join(home, 'lib/zk.mjs')).href);
  const prevSess = process.env.ZK_SESSION;
  const prevClaudeDir = process.env.CLAUDE_PROJECT_DIR;
  const prevZkProj = process.env.ZK_PROJECT;
  let planJob;
  try {
    process.env.ZK_SESSION = sessA;
    delete process.env.CLAUDE_PROJECT_DIR;
    delete process.env.ZK_PROJECT;
    planJob = Z.readOnlyRoleJob(dirB, '拆任务：测试', {}, C.findRole('checker'), { source: 'task-plan' });
  } finally {
    if (prevSess === undefined) delete process.env.ZK_SESSION;
    else process.env.ZK_SESSION = prevSess;
    if (prevClaudeDir === undefined) delete process.env.CLAUDE_PROJECT_DIR;
    else process.env.CLAUDE_PROJECT_DIR = prevClaudeDir;
    if (prevZkProj === undefined) delete process.env.ZK_PROJECT;
    else process.env.ZK_PROJECT = prevZkProj;
  }
  assert.ok(await until(() => C.getJob(planJob.id)?.status === 'done', 8000));
  assert.deepEqual([C.getJob(planJob.id).project, C.getJob(planJob.id).fromProject], ['项目B', undefined]);
});

test('跨项目防误操作与 --project 校验：任务图提醒与拦截、同名任务警告、resume/ask/decide 拒收无效项目、status/history/watchdog', async (t) => {
  const f = await fixture(t);
  const { C, H, root, home, env, config } = f;
  const dirA = path.join(root, '项目A');
  const dirB = path.join(root, '项目B');
  initRepo(dirA);
  initRepo(dirB);
  C.writeJSON(path.join(dirA, C.PROJECT_META), { created: C.now() });
  C.writeJSON(path.join(dirB, C.PROJECT_META), { created: C.now() });

  const fakeCodex = path.join(home, 'fake-codex.mjs');
  writeCommand(fakeCodex, FAKE_CODEX);
  const fakeAgy = path.join(home, 'fake-agy.mjs');
  writeCommand(fakeAgy, [
    "console.log(JSON.stringify({ event: 'init', conversation_id: 'gm-conv-guard' }));",
    "console.log(JSON.stringify({ event: 'result', result: { response: '好了' } }));",
  ].join('\n'));
  config({ codex: { command: fakeCodex }, gemini: { command: fakeAgy } });

  const D = await import(pathToFileURL(path.join(home, 'lib/decisions.mjs')).href);
  const F = await import(pathToFileURL(path.join(home, 'lib/finance-data.mjs')).href);

  const sessA = 'sess-guard-a';
  C.writeSessionState({ session: sessA, project: '项目A', event: 'stop', t: Date.now() });

  const zkRaw = (args, { cwd = dirB, extraEnv = {} } = {}) =>
    spawnSync(process.execPath, [path.join(home, 'lib/zk.mjs'), ...args], {
      cwd,
      env: { ...env, ...extraEnv },
      encoding: 'utf8',
    });

  // 1. 两个项目都有 t1：在项目B目录里不传 --project 执行 add/set/done/rm，改的是项目A，输出带项目名和提醒
  C.addTask('项目A', { title: '甲的任务一', who: 'backend' });
  C.addTask('项目B', { title: '乙的任务一', who: 'backend' });

  const doneOut = runZk(home, env, ['task', 'done', 't1'], { cwd: dirB, extraEnv: { ZK_SESSION: sessA } });
  assert.match(doneOut, /已完成 t1：甲的任务一（项目：项目A）/);
  assert.match(doneOut, /当前目录属于「项目B」，改它的任务图加 --project 项目B/);
  assert.equal(C.loadTasks('项目A').tasks.find((x) => x.id === 't1').status, 'done');
  assert.equal(C.loadTasks('项目B').tasks.find((x) => x.id === 't1').status, 'todo');

  const addOut = runZk(home, env, ['task', 'add', '甲的任务二'], { cwd: dirB, extraEnv: { ZK_SESSION: sessA } });
  assert.match(addOut, /已加任务 t2：甲的任务二.*（项目：项目A）/);
  assert.match(addOut, /当前目录属于「项目B」，改它的任务图加 --project 项目B/);

  const setOut = runZk(home, env, ['task', 'set', 't2', '--status', 'doing'], { cwd: dirB, extraEnv: { ZK_SESSION: sessA } });
  assert.match(setOut, /已更新 t2：.*甲的任务二（项目：项目A）/);
  assert.match(setOut, /当前目录属于「项目B」，改它的任务图加 --project 项目B/);

  const rmOut = runZk(home, env, ['task', 'rm', 't2'], { cwd: dirB, extraEnv: { ZK_SESSION: sessA } });
  assert.match(rmOut, /已删掉 t2（项目：项目A）/);
  assert.match(rmOut, /当前目录属于「项目B」，改它的任务图加 --project 项目B/);

  // 2. 项目A没有 t2、项目B有 t2：set/done/rm 没传 --project 都报错，两边任务图不变
  C.addTask('项目B', { title: '乙独有任务', who: 'backend' });
  const beforeA = C.loadTasks('项目A').tasks;
  const beforeB = C.loadTasks('项目B').tasks;
  for (const args of [
    ['task', 'set', 't2', '--status', 'done'],
    ['task', 'done', 't2'],
    ['task', 'rm', 't2'],
  ]) {
    const r = zkRaw(args, { cwd: dirB, extraEnv: { ZK_SESSION: sessA } });
    assert.equal(r.status, 1);
    assert.match(r.stderr, /任务 t2 不在「项目A」的任务图里.*项目B.*--project 项目B/);
  }
  assert.deepEqual(C.loadTasks('项目A').tasks, beforeA);
  assert.deepEqual(C.loadTasks('项目B').tasks, beforeB);

  // 传了 --project 项目B：改的是项目B，输出带项目名且没有提醒
  const doneExplicit = runZk(home, env, ['task', 'done', 't2', '--project', '项目B'], { cwd: dirB, extraEnv: { ZK_SESSION: sessA } });
  assert.match(doneExplicit, /已完成 t2：乙独有任务（项目：项目B）/);
  assert.doesNotMatch(doneExplicit, /当前目录属于/);
  assert.equal(C.loadTasks('项目B').tasks.find((x) => x.id === 't2').status, 'done');
  assert.equal(C.loadTasks('项目A').tasks.find((x) => x.id === 't2'), undefined);

  // 3. 派活（write、read、review）两边都有同名任务号且没传 --project：warnings 带提醒；write 的脏目录提醒也不丢
  C.updateTask('项目A', 't1', { status: 'todo' });
  // 删掉的 t2 不会再用，两边新加的都从 t3 排起
  C.addTask('项目A', { title: '甲读任务', who: 'checker' });
  C.addTask('项目B', { title: '乙读任务', who: 'checker' });
  C.addTask('项目A', { title: '甲审任务', who: 'reviewer' });
  C.addTask('项目B', { title: '乙审任务', who: 'reviewer' });
  fs.writeFileSync(path.join(dirB, 'dirty.txt'), '未提交改动\n');

  const wOut = runZk(home, env, ['codex', 'write', '.', '写代码撞号', '--task', 't1'], { cwd: dirB, extraEnv: { ZK_SESSION: sessA } });
  const wId = wOut.match(/工单号：(\S+)/)[1];
  assert.ok(await until(() => C.getJob(wId)?.status === 'done', 8000));
  const wJob = C.getJob(wId);
  assert.ok(wJob.warnings.includes('挂到了「项目A」的 t1「甲的任务一」。要挂到「项目B」的 t1，加 --project 项目B'));
  assert.ok(wJob.warnings.some((w) => w.includes('未提交的改动')));

  const rOut = runZk(home, env, ['role', 'checker', '.', '只读撞号', '--task', 't3'], { cwd: dirB, extraEnv: { ZK_SESSION: sessA } });
  const rId = rOut.match(/工单号：(\S+)/)[1];
  assert.ok(await until(() => C.getJob(rId)?.status === 'done', 8000));
  assert.ok(C.getJob(rId).warnings.includes('挂到了「项目A」的 t3「甲读任务」。要挂到「项目B」的 t3，加 --project 项目B'));

  const vOut = runZk(home, env, ['codex', 'review', '.', '审查撞号', '--task', 't4'], { cwd: dirB, extraEnv: { ZK_SESSION: sessA } });
  const vId = vOut.match(/工单号：(\S+)/)[1];
  assert.ok(await until(() => C.getJob(vId)?.status === 'done', 8000));
  assert.ok(C.getJob(vId).warnings.includes('挂到了「项目A」的 t4「甲审任务」。要挂到「项目B」的 t4，加 --project 项目B'));

  // 明确传 --project 项目B：没有撞号提醒，且记 fromProject
  const explicitOut = runZk(home, env, ['codex', 'write', '.', '明确挂B', '--project', '项目B', '--task', 't1'], {
    cwd: dirB,
    extraEnv: { ZK_SESSION: sessA },
  });
  const explicitId = explicitOut.match(/工单号：(\S+)/)[1];
  assert.ok(await until(() => C.getJob(explicitId)?.status === 'done', 8000));
  assert.ok(!C.getJob(explicitId).warnings.some((w) => w.includes('挂到了「')));

  // 项目经理兼任的职位：下一步的命令也带上同一个 --project，照着敲不会改到项目A 的同号任务
  const selfOut = runZk(home, env, ['role', 'temp', '.', '我来做', '--project', '项目B', '--task', 't3'], { cwd: dirB, extraEnv: { ZK_SESSION: sessA } });
  assert.match(selfOut, /做完 zk task done t3 --project 项目B，要验收就 zk task set t3 --status review --project 项目B。/);
  assert.equal(C.loadTasks('项目B').tasks.find((x) => x.id === 't3').status, 'doing');
  assert.notEqual(C.loadTasks('项目A').tasks.find((x) => x.id === 't3').status, 'doing');

  // 4. resume --project：三个入口都报错且不建新单
  const jobsBeforeResume = C.readJobs().length;
  for (const args of [
    ['claude', 'resume', explicitId, '续接', '--project', '项目B'],
    ['codex', 'resume', explicitId, '续接', '--project', '项目B'],
    ['gemini', 'resume', explicitId, '续接', '--project', '项目B'],
  ]) {
    const res = zkRaw(args, { cwd: dirB, extraEnv: { ZK_SESSION: sessA } });
    assert.equal(res.status, 1, args.join(' '));
    assert.match(res.stderr, /续接沿用原单的项目，不能用 --project 换。要换项目请重新派。/);
  }
  assert.equal(C.readJobs().length, jobsBeforeResume);

  // 5. zk ask / zk decide / zk main / zk task 传不存在的项目名：报错且不落数据；zk decide list 仍按名称筛选
  const inboxBefore = C.listInbox().length;
  const decisionsBefore = D.listDecisions().length;
  for (const args of [
    ['ask', '要定什么', '--project', '不存在的项目'],
    ['ask', '空项目名', '--project'],
    ['decide', '定一个事', '--level', 'small', '--why', '测试', '--project', '不存在的项目'],
    ['decide', '空项目名', '--level', 'small', '--why', '测试', '--project', ''],
    ['task', 'list', '--project', '不存在的项目'],
    ['main', 'codex', '--project', '不存在的项目'],
  ]) {
    const res = zkRaw(args, { cwd: dirB, extraEnv: { ZK_SESSION: sessA } });
    assert.equal(res.status, 1, args.join(' '));
    assert.match(res.stderr, /认不出项目/);
  }
  assert.equal(C.listInbox().length, inboxBefore);
  assert.equal(D.listDecisions().length, decisionsBefore);
  assert.equal(zkRaw(['decide', 'list', '--project', '已归档项目'], { cwd: dirB }).status, 0);

  // 6. zk status：从项目A看得到记在项目B但 fromProject 是项目A的单，并标「记在 项目B」
  const statusA = runZk(home, env, ['status'], { cwd: dirA, extraEnv: { ZK_SESSION: sessA } });
  const explicitLine = statusA.split('\n').find((l) => l.includes(explicitId));
  assert.ok(explicitLine, '项目A 的 zk status 应包含跨项目派出的单');
  assert.match(explicitLine, /记在 项目B/);

  // 7. callsPage 按项目A筛能看到记在项目B、fromProject 是项目A的单；用量报表仍只算在项目B
  const nowIso = C.now();
  C.saveJob({
    id: 'cx-usage-cross',
    kind: 'codex',
    mode: 'read',
    project: '项目B',
    fromProject: '项目A',
    task: '跨项目用量',
    status: 'done',
    started: nowIso,
    ended: nowIso,
    usage: { input: 100, output: 50, cached: 0 },
  });
  const callsA = H.callsPage(new URLSearchParams('project=项目A')).items;
  const callsB = H.callsPage(new URLSearchParams('project=项目B')).items;
  const hitA = callsA.find((c) => c.id === 'cx-usage-cross');
  const hitB = callsB.find((c) => c.id === 'cx-usage-cross');
  assert.ok(hitA && hitB);
  assert.deepEqual([hitA.project, hitA.fromProject], ['项目B', '项目A']);
  const report = F.computeReport('daily', F.midnight(Date.now()));
  assert.equal(report.byProject.find((p) => p.name === '项目B')?.total, 150);
  assert.equal(report.byProject.find((p) => p.name === '项目A')?.total || 0, 0);

  // 8. markLostJob 写 watchdog 事件带上 fromProject
  const deadPid = spawnSync(process.execPath, ['-e', '']).pid;
  C.saveJob({
    id: 'cx-lost-cross',
    kind: 'codex',
    mode: 'write',
    project: '项目B',
    fromProject: '项目A',
    task: '中断跨项目单',
    status: 'running',
    pid: deadPid,
    started: nowIso,
  });
  const lost = C.markLostJob('cx-lost-cross');
  assert.equal(lost.status, 'lost');
  const wdEv = C.recentEvents().find((e) => e.event === 'watchdog' && e.job === 'cx-lost-cross');
  assert.ok(wdEv);
  assert.deepEqual([wdEv.project, wdEv.fromProject], ['项目B', '项目A']);
});
