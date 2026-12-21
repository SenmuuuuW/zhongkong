import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { COMPACT_TIMEOUT_MS, SETUP_WINDOW_MS, projectStage } from '../lib/project-stage.mjs';
import { avatarEntryMeta, cropPixels, imageSize, parseImageSize } from '../lib/avatar-meta.mjs';
import { api, fixture } from './fixture.mjs';

const REPO = fileURLToPath(new URL('..', import.meta.url));
const NOW = 1_750_000_000_000;

test('项目阶段：五种状态判断各自准确', () => {
  // 1. 有 N 件事等你（只算本项目未处理的待处理）
  assert.deepEqual(
    projectStage({
      project: '甲',
      inbox: [
        { project: '甲', status: 'open' },
        { project: '甲', status: 'open' },
        { project: '甲', status: 'resolved' },
        { project: '乙', status: 'open' },
      ],
      now: NOW,
    }),
    { id: 'waiting', label: '有 2 件事等你', count: 2 },
  );

  // 2. 整理对话中（对话状态带 compacting，已结束的对话不算）
  assert.deepEqual(
    projectStage({
      project: '甲',
      sessions: [{ session: 's1', project: '甲', event: 'prompt', t: NOW - 5000, compacting: NOW - 1000 }],
      now: NOW,
    }),
    { id: 'compacting', label: '整理对话中' },
  );
  assert.deepEqual(
    projectStage({
      project: '甲',
      sessions: [{ session: 's1', project: '甲', event: 'end', t: NOW - 5000, compacting: NOW - 1000 }],
      now: NOW,
    }),
    { id: 'off', label: '未运行' },
  );
  // 退回按事件算（没有 sessions 文件）
  assert.deepEqual(
    projectStage({
      project: '甲',
      sessions: null,
      events: [
        { event: 'prompt', project: '甲', session: 's1', t: NOW - 2000 },
        { event: 'compact', project: '甲', session: 's1', t: NOW - 1000 },
      ],
      now: NOW,
    }),
    { id: 'compacting', label: '整理对话中' },
  );
  // compacting 刚好 10 分钟仍算，超过 10 分钟（比如按 Esc 取消后丢下对话、之后没有事件）就不算
  assert.deepEqual(
    projectStage({
      project: '甲',
      sessions: [{ session: 's1', project: '甲', event: 'start', t: NOW - COMPACT_TIMEOUT_MS, compacting: NOW - COMPACT_TIMEOUT_MS }],
      now: NOW,
    }),
    { id: 'compacting', label: '整理对话中' },
  );
  assert.deepEqual(
    projectStage({
      project: '甲',
      sessions: [{ session: 's1', project: '甲', event: 'start', t: NOW - COMPACT_TIMEOUT_MS - 1, compacting: NOW - COMPACT_TIMEOUT_MS - 1 }],
      now: NOW,
    }),
    { id: 'off', label: '未运行' },
  );
  assert.deepEqual(
    projectStage({
      project: '甲',
      sessions: [{ session: 's1', project: '甲', event: 'prompt', t: NOW - 2 * 3600_000, compacting: NOW - 2 * 3600_000 }],
      now: NOW,
    }),
    { id: 'working', label: '工作中' },
  );
  assert.deepEqual(
    projectStage({
      project: '甲',
      sessions: null,
      events: [
        { event: 'start', project: '甲', session: 's1', t: NOW - 2 * 3600_000 },
        { event: 'compact', project: '甲', session: 's1', t: NOW - COMPACT_TIMEOUT_MS - 1 },
      ],
      now: NOW,
    }),
    { id: 'off', label: '未运行' },
  );

  // 3. 正在创建流程：3 分钟内加任务或派第一批活，且没有外派任务在跑
  assert.deepEqual(
    projectStage({
      project: '甲',
      sessions: [{ session: 's1', project: '甲', event: 'prompt', t: NOW - 10000 }],
      events: [{ event: 'task', action: 'add', project: '甲', t: NOW - 60_000 }],
      jobs: [],
      now: NOW,
    }),
    { id: 'planning', label: '正在创建流程' },
  );
  assert.deepEqual(
    projectStage({
      project: '甲',
      sessions: [],
      events: [{ event: 'dispatch', project: '甲', t: NOW - 30_000 }],
      jobs: [],
      now: NOW,
    }),
    { id: 'planning', label: '正在创建流程' },
  );
  // 超过 3 分钟不再算创建流程
  assert.deepEqual(
    projectStage({
      project: '甲',
      sessions: [],
      events: [{ event: 'task', action: 'add', project: '甲', t: NOW - SETUP_WINDOW_MS - 1 }],
      jobs: [],
      now: NOW,
    }),
    { id: 'off', label: '未运行' },
  );
  // 已经有过之前的派活或已结束的外派任务，不算派第一批活
  assert.deepEqual(
    projectStage({
      project: '甲',
      sessions: [],
      events: [
        { event: 'dispatch', project: '甲', t: NOW - 10 * 60_000 },
        { event: 'dispatch', project: '甲', t: NOW - 20_000 },
      ],
      jobs: [{ id: 'j1', project: '甲', status: 'done' }],
      now: NOW,
    }),
    { id: 'off', label: '未运行' },
  );

  // 4. 工作中：对话正在跑一轮，或者有外派任务在跑
  assert.deepEqual(
    projectStage({
      project: '甲',
      sessions: [{ session: 's1', project: '甲', event: 'prompt', t: NOW - 1000 }],
      now: NOW,
    }),
    { id: 'working', label: '工作中' },
  );
  assert.deepEqual(
    projectStage({
      project: '甲',
      sessions: [{ session: 's1', project: '甲', event: 'stop', t: NOW - 1000 }],
      jobs: [{ id: 'j1', project: '甲', status: 'running' }],
      now: NOW,
    }),
    { id: 'working', label: '工作中' },
  );

  // 5. 未运行：都没有（空闲对话无进行中任务也是未运行）
  assert.deepEqual(
    projectStage({
      project: '甲',
      sessions: [{ session: 's1', project: '甲', event: 'stop', t: NOW - 1000 }],
      jobs: [{ id: 'j1', project: '甲', status: 'done' }],
      now: NOW,
    }),
    { id: 'off', label: '未运行' },
  );
});

test('项目阶段：优先级从高到低只返回一个（待处理 > 整理对话中 > 正在创建流程 > 工作中 > 未运行）', () => {
  const base = {
    project: '甲',
    inbox: [{ project: '甲', status: 'open' }],
    sessions: [{ session: 's1', project: '甲', event: 'prompt', t: NOW - 2000, compacting: NOW - 500 }],
    events: [{ event: 'task', action: 'add', project: '甲', t: NOW - 1000 }],
    jobs: [],
    now: NOW,
  };
  assert.equal(projectStage(base).id, 'waiting');
  assert.equal(projectStage({ ...base, inbox: [] }).id, 'compacting');
  assert.equal(
    projectStage({ ...base, inbox: [], sessions: [{ session: 's1', project: '甲', event: 'prompt', t: NOW - 2000 }] }).id,
    'planning',
  );
  // 一旦有外派任务在跑，不再显示「正在创建流程」，进入「工作中」
  assert.equal(
    projectStage({
      ...base,
      inbox: [],
      sessions: [{ session: 's1', project: '甲', event: 'prompt', t: NOW - 2000 }],
      jobs: [{ id: 'j1', project: '甲', status: 'running' }],
    }).id,
    'working',
  );
  // 去掉创建流程事件，主控仍在干活 → 工作中
  assert.equal(
    projectStage({
      ...base,
      inbox: [],
      sessions: [{ session: 's1', project: '甲', event: 'prompt', t: NOW - 2000 }],
      events: [],
    }).id,
    'working',
  );
  // 全部停下 → 未运行
  assert.equal(
    projectStage({
      project: '甲',
      inbox: [],
      sessions: [{ session: 's1', project: '甲', event: 'stop', t: NOW - 2000 }],
      events: [],
      jobs: [],
      now: NOW,
    }).id,
    'off',
  );
});

test('PreCompact 钩子：登记、移除、记录 compacting 状态，压缩完或下一个事件到来后清掉，/api/state 实时同步阶段', async (t) => {
  const f = await fixture(t);
  const { C, zk, project } = f;

  // 安装和移除钩子
  C.writeProjectSettings(project);
  const settings = C.readJSON(path.join(project, C.PROJECT_SETTINGS));
  assert.ok(Array.isArray(settings.hooks?.PreCompact), '项目设置已登记 PreCompact 钩子');
  assert.ok(
    settings.hooks.PreCompact.some((m) => (m.hooks || []).some((h) => [h.command, ...(h.args || [])].join(' ').includes(' hook compact'))),
    'PreCompact 钩子调用 zk hook compact',
  );
  C.removeProjectSettings(project);
  const afterRemove = C.readJSON(path.join(project, C.PROJECT_SETTINGS));
  assert.equal(afterRemove.hooks?.PreCompact, undefined, '移出中控时一并清掉 PreCompact 钩子');

  const request = await api(f);
  const stageOf = async () => (await request('/api/state')).body.projects.find((p) => p.name === '甲').stage;
  const send = (event, session, more = {}) =>
    zk(['hook', event], JSON.stringify({ session_id: session, transcript_path: `/对话/${session}.jsonl`, ...more }));

  // 初始：未运行
  assert.deepEqual(await stageOf(), { id: 'off', label: '未运行' });

  // 工作中
  send('prompt', 's1');
  const promptAt = C.readSessionState('s1').t;
  assert.deepEqual(await stageOf(), { id: 'working', label: '工作中' });

  // 干活中途加任务（还没有外派任务在跑）→ 正在创建流程
  zk(['task', 'add', '搭框架']);
  assert.deepEqual(await stageOf(), { id: 'planning', label: '正在创建流程' });

  // 触发 PreCompact → 整理对话中（优先级高于正在创建流程，保留原有工作状态 event 和 t）
  send('compact', 's1');
  const compactState = C.readSessionState('s1');
  assert.equal(compactState.event, 'prompt');
  assert.equal(compactState.t, promptAt);
  assert.equal(typeof compactState.compacting, 'number');
  assert.deepEqual(await stageOf(), { id: 'compacting', label: '整理对话中' });

  // 来了一条待处理 → 有 1 件事等你（优先级最高）
  const waitItem = C.addInbox({ project: '甲', title: '等你确认方案' });
  assert.deepEqual(await stageOf(), { id: 'waiting', label: '有 1 件事等你', count: 1 });
  C.resolveInbox(waitItem.id);
  assert.deepEqual(await stageOf(), { id: 'compacting', label: '整理对话中' });

  // 压缩完成（SessionStart source=compact）→ 清掉 compacting，原有 prompt 状态和 t 保持不变
  send('start', 's1', { source: 'compact' });
  const afterCompact = C.readSessionState('s1');
  assert.equal(afterCompact.compacting, undefined);
  assert.equal(afterCompact.event, 'prompt');
  assert.equal(afterCompact.t, promptAt);
  // 刚才加的任务还在 3 分钟内且无外派任务在跑 → 回到「正在创建流程」
  assert.deepEqual(await stageOf(), { id: 'planning', label: '正在创建流程' });

  // 挂一个进行中的外派任务 → 立刻进入「工作中」
  C.saveJob({ id: 'cx-run', kind: 'codex', project: '甲', task: '干活', status: 'running', started: C.now() });
  assert.deepEqual(await stageOf(), { id: 'working', label: '工作中' });

  // 再测一次 compact 被 tool / stop 事件清掉
  send('compact', 's1');
  assert.equal(typeof C.readSessionState('s1').compacting, 'number');
  send('tool', 's1', { tool_name: 'Read' });
  assert.equal(C.readSessionState('s1').compacting, undefined, '用完工具后清掉 compacting');
  assert.equal(C.readSessionState('s1').event, 'prompt', '不是等批准恢复，不改原 event');

  send('compact', 's1');
  send('stop', 's1');
  assert.equal(C.readSessionState('s1').compacting, undefined, '下一个事件到来后清掉 compacting');
  assert.equal(C.readSessionState('s1').event, 'stop');
});

test('头像尺寸解析：支持 WebP(VP8X/VP8L/VP8)/PNG/GIF/JPEG，并能为小近照生成高清兜底', (t) => {
  // 构造 VP8X (400x300)
  const vp8x = Buffer.alloc(30);
  vp8x.write('RIFF', 0, 'ascii');
  vp8x.write('WEBP', 8, 'ascii');
  vp8x.write('VP8X', 12, 'ascii');
  const w1 = 400 - 1;
  const h1 = 300 - 1;
  vp8x[24] = w1 & 0xff; vp8x[25] = (w1 >> 8) & 0xff; vp8x[26] = (w1 >> 16) & 0xff;
  vp8x[27] = h1 & 0xff; vp8x[28] = (h1 >> 8) & 0xff; vp8x[29] = (h1 >> 16) & 0xff;
  assert.deepEqual(parseImageSize(vp8x), { width: 400, height: 300 });

  // 构造 VP8L (256x192)
  const vp8l = Buffer.alloc(25);
  vp8l.write('RIFF', 0, 'ascii');
  vp8l.write('WEBP', 8, 'ascii');
  vp8l.write('VP8L', 12, 'ascii');
  vp8l[20] = 0x2f;
  vp8l.writeUInt32LE(((256 - 1) & 0x3fff) | (((192 - 1) & 0x3fff) << 14), 21);
  assert.deepEqual(parseImageSize(vp8l), { width: 256, height: 192 });

  // 构造 VP8 (128x96)
  const vp8 = Buffer.alloc(30);
  vp8.write('RIFF', 0, 'ascii');
  vp8.write('WEBP', 8, 'ascii');
  vp8.write('VP8 ', 12, 'ascii');
  vp8[23] = 0x9d; vp8[24] = 0x01; vp8[25] = 0x2a;
  vp8.writeUInt16LE(128, 26);
  vp8.writeUInt16LE(96, 28);
  assert.deepEqual(parseImageSize(vp8), { width: 128, height: 96 });

  // 构造 PNG (640x480)
  const png = Buffer.alloc(24);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(png, 0);
  png.write('IHDR', 12, 'ascii');
  png.writeUInt32BE(640, 16);
  png.writeUInt32BE(480, 20);
  assert.deepEqual(parseImageSize(png), { width: 640, height: 480 });

  // 构造 GIF (80x60)
  const gif = Buffer.alloc(10);
  gif.write('GIF89a', 0, 'ascii');
  gif.writeUInt16LE(80, 6);
  gif.writeUInt16LE(60, 8);
  assert.deepEqual(parseImageSize(gif), { width: 80, height: 60 });

  // 构造 JPEG (320x240)
  const jpg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x04, 0x00, 0x00, 0xff, 0xc0, 0x00, 0x0b, 0x08, 0x00, 0xf0, 0x01, 0x40, 0x00, 0x00, 0x00]);
  assert.deepEqual(parseImageSize(jpg), { width: 320, height: 240 });

  assert.equal(cropPixels({ width: 900, height: 1200 }, [300, 50, 10]), 300);
  assert.equal(cropPixels({ width: 900, height: 1200 }, ['cover', 50, 20]), 900);

  // 小近照 + 高清全身图：生成 faceFallback
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'zk-avatar-test-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.writeFileSync(path.join(dir, 'full.webp'), png); // 640x480
  fs.writeFileSync(path.join(dir, 'small-head.webp'), gif); // 80x60
  const meta = avatarEntryMeta(
    dir,
    'full.webp',
    { face: [200, 50, 10] },
    { file: 'small-head.webp', crop: [100, 50, 50] },
    '/avatars/full.webp',
  );
  assert.equal(meta.facePixels, 80);
  assert.deepEqual(meta.faceFallback, { url: '/avatars/full.webp', crop: [200, 50, 10], pixels: 320 });

  // 真实头像库文件都能读出正数宽高
  const avatarsDir = path.join(REPO, 'avatars');
  const lib = JSON.parse(fs.readFileSync(path.join(avatarsDir, 'library.json'), 'utf8'));
  for (const [file, v] of Object.entries(lib)) {
    if (file.startsWith('_')) continue;
    const dims = imageSize(path.join(avatarsDir, file));
    assert.ok(dims && dims.width > 0 && dims.height > 0, `${file} 应能解析出原始尺寸`);
    if (v.head?.file) {
      const hDims = imageSize(path.join(avatarsDir, v.head.file));
      assert.ok(hDims && hDims.width > 0 && hDims.height > 0, `${v.head.file} 应能解析出原始尺寸`);
    }
  }
});

test('跨项目外派：fromProject 和旧单子的 session 都让发起项目显示工作中、runningJobs 为 1，且不改单子文件', async (t) => {
  // 纯函数：fromProject 计入 projectStage
  assert.deepEqual(
    projectStage({
      project: '甲',
      sessions: [{ session: 's1', project: '甲', event: 'stop', t: NOW - 1000 }],
      jobs: [{ id: 'j1', project: '乙', fromProject: '甲', status: 'running' }],
      now: NOW,
    }),
    { id: 'working', label: '工作中' },
  );
  assert.deepEqual(
    projectStage({
      project: '甲',
      sessions: [{ session: 's1', project: '甲', event: 'stop', t: NOW - 1000 }],
      jobs: [{ id: 'j2', project: '乙', fromProject: '甲', status: 'running', source: 'finance' }],
      now: NOW,
    }),
    { id: 'off', label: '未运行' },
  );

  const f = await fixture(t);
  const { C, root } = f;
  const dirB = path.join(root, '乙');
  fs.mkdirSync(dirB);
  C.writeJSON(path.join(dirB, C.PROJECT_META), { created: C.now() });
  C.writeSessionState({ session: 'sess-a', project: '甲', event: 'stop', t: Date.now() });

  const request = await api(f);

  // 1. 新单子带 fromProject: '甲'、project: '乙' 在跑
  C.saveJob({ id: 'cx-from-a', kind: 'codex', mode: 'write', project: '乙', fromProject: '甲', task: '跨项目', status: 'running', started: C.now() });
  let st = (await request('/api/state')).body;
  let projA = st.projects.find((p) => p.name === '甲');
  let projB = st.projects.find((p) => p.name === '乙');
  assert.deepEqual(projA.stage, { id: 'working', label: '工作中' });
  assert.equal(projA.runningJobs, 1);
  assert.deepEqual(projB.stage, { id: 'working', label: '工作中' });
  assert.equal(projB.runningJobs, 1);
  assert.equal(st.jobs.find((j) => j.id === 'cx-from-a').fromProject, '甲');

  // 2. 旧单子没有 fromProject、只有 session 指向甲的对话：只在返回里补上，不改磁盘文件
  C.updateJob('cx-from-a', { status: 'done', ended: C.now() });
  C.saveJob({ id: 'cx-legacy-a', kind: 'codex', mode: 'write', project: '乙', session: 'sess-a', task: '旧跨项目', status: 'running', started: C.now() });
  C.saveJob({ id: 'cx-same-a', kind: 'codex', mode: 'write', project: '甲', session: 'sess-a', task: '同项目', status: 'done', started: C.now(), ended: C.now() });

  st = (await request('/api/state')).body;
  projA = st.projects.find((p) => p.name === '甲');
  projB = st.projects.find((p) => p.name === '乙');
  assert.deepEqual(projA.stage, { id: 'working', label: '工作中' });
  assert.equal(projA.runningJobs, 1);
  assert.deepEqual(projB.stage, { id: 'working', label: '工作中' });
  assert.equal(projB.runningJobs, 1);
  assert.equal(st.jobs.find((j) => j.id === 'cx-legacy-a').fromProject, '甲');
  assert.equal(Object.hasOwn(C.getJob('cx-legacy-a'), 'fromProject'), false);
  assert.equal(Object.hasOwn(st.jobs.find((j) => j.id === 'cx-same-a'), 'fromProject'), false);
});

test('失效的等网络重试单：/api/state 去掉 retrying 但不改磁盘；正常等重试的保留', async (t) => {
  const f = await fixture(t);
  const { C } = f;
  const request = await api(f);
  const retryAt = Date.now() + 60_000;
  C.saveJob({
    id: 'cx-stale-retry',
    kind: 'codex',
    mode: 'write',
    project: '甲',
    task: '断网旧单',
    status: 'lost',
    retrying: true,
    netRetryAt: retryAt,
    statusNote: '等重试',
    started: C.now(),
    ended: C.now(),
  });
  C.saveJob({
    id: 'cx-live-retry',
    kind: 'codex',
    mode: 'write',
    project: '甲',
    task: '断网新单',
    status: 'failed',
    retrying: true,
    netRetryAt: retryAt,
    pid: process.pid,
    statusNote: '等重试',
    started: C.now(),
    ended: C.now(),
  });
  C.saveJob({
    id: 'cx-other-retry',
    kind: 'codex',
    mode: 'write',
    project: '甲',
    task: '其他重试',
    status: 'failed',
    retrying: true,
    started: C.now(),
    ended: C.now(),
  });

  const st = (await request('/api/state')).body;
  const stale = st.jobs.find((j) => j.id === 'cx-stale-retry');
  const live = st.jobs.find((j) => j.id === 'cx-live-retry');
  const other = st.jobs.find((j) => j.id === 'cx-other-retry');
  assert.equal(Object.hasOwn(stale, 'retrying'), false);
  assert.equal(stale.netRetryAt, retryAt);
  assert.equal(C.getJob('cx-stale-retry').retrying, true);
  assert.equal(live.retrying, true);
  // 点开详情和列表说法一致
  const detail = async (id) => (await request(`/api/jobs/${id}`)).body.job;
  assert.equal(Object.hasOwn(await detail('cx-stale-retry'), 'retrying'), false);
  assert.equal((await detail(live.id)).retrying, true);
  assert.equal(other.retrying, true);
});
