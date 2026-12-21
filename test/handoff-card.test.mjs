// 交接卡（C）：额度用完接替、顶班、冷却改派、停用/暂停换家、排队换人，都会在新的外派任务上存 handoffCard，
// 且和接替说明共用同一份数据；文件数最多 40（filesCount 保留总数），lastWords 最多 300 字；旧任务没有它也不报错
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { api, codexReviewAndResearch, fixture, until, writeCommand } from './fixture.mjs';

process.env.CODEX_HOME = path.join(os.tmpdir(), `zk-test-no-codex-hc-${process.pid}`);

const HOUR = 3600000;
const CARD_KEYS = ['at', 'files', 'filesCount', 'fromEngine', 'kept', 'lastWords', 'roleId', 'toEngine', 'why'];

function gitInit(project) {
  const git = (...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { cwd: project, encoding: 'utf8' });
  git('init', '-q');
  fs.writeFileSync(path.join(project, 'a.txt'), '原来的');
  git('add', '-A');
  git('commit', '-qm', '起点');
  return git;
}

function writeCodexRollout(f, used, resetsAt) {
  const dir = path.join(f.root, '.codex/sessions/2026/12/21');
  fs.mkdirSync(dir, { recursive: true });
  const line = {
    timestamp: new Date().toISOString(),
    payload: { rate_limits: { primary: { used_percent: used, resets_at: Math.floor(resetsAt / 1000), window_minutes: 300 } } },
  };
  fs.writeFileSync(path.join(dir, 'rollout-test.jsonl'), JSON.stringify(line) + '\n');
}

function installFakes(f, { codexQuota = false, codexLast = '' } = {}) {
  const codex = path.join(f.home, 'fake-codex.mjs');
  const claude = path.join(f.home, 'fake-claude.mjs');
  writeCommand(codex, [
    "const fs = require('node:fs');",
    'const args = process.argv.slice(2);',
    "const o = args.indexOf('-o');",
    "console.log(JSON.stringify({ type: 'thread.started', thread_id: 'codex-hc-session' }));",
    "if (args.some((a) => a.includes('workspace-write'))) fs.writeFileSync('half.txt', 'Codex 写了一半');",
    codexQuota
      ? [
          `if (o >= 0 && args[o + 1]) fs.writeFileSync(args[o + 1], ${JSON.stringify(codexLast)});`,
          "console.log(JSON.stringify({ type: 'error', message: \"You've hit your usage limit. Try again in 2 hours.\" }));",
          'process.exit(1);',
        ].join('\n')
      : "if (o >= 0 && args[o + 1]) fs.writeFileSync(args[o + 1], 'Codex 做好了');",
  ].join('\n'));
  writeCommand(claude, [
    "const fs = require('node:fs');",
    'const args = process.argv.slice(2);',
    "if (args.includes('acceptEdits')) fs.writeFileSync('rest.txt', 'Claude Code 接着写完');",
    "console.log(JSON.stringify({ type: 'system', subtype: 'init', session_id: 'claude-hc-session' }));",
    "console.log(JSON.stringify({ type: 'result', result: '好了', is_error: false }));",
  ].join('\n'));
  return { codex, claude };
}

test('交接卡辅助函数：字段齐全、文件最多 40 且保留总数、lastWords 最多 300 字（不拆代理对）、与说明共用数据', async (t) => {
  const f = await fixture(t);
  const R = await import(pathToFileURL(path.join(f.home, 'lib/relay.mjs')));

  const files = Array.from({ length: 55 }, (_, i) => `?? file-${String(i + 1).padStart(2, '0')}.txt`);
  const tail = '前'.repeat(350) + '结尾😀';
  const prev = { kind: 'codex', mode: 'write', worktree: '/tmp/wt', role: { id: 'backend', name: '后端大师' } };
  const now = 1_766_000_000_000;
  const { handoff, handoffCard } = R.handoffData(prev, 'claude', '套餐额度用完了', { output: tail, changes: files, at: now });

  assert.deepEqual(Object.keys(handoffCard).sort(), CARD_KEYS);
  assert.deepEqual(
    {
      fromEngine: handoffCard.fromEngine,
      toEngine: handoffCard.toEngine,
      roleId: handoffCard.roleId,
      why: handoffCard.why,
      at: handoffCard.at,
      filesCount: handoffCard.filesCount,
      kept: handoffCard.kept,
    },
    {
      fromEngine: 'codex',
      toEngine: 'claude',
      roleId: 'backend',
      why: '套餐额度用完了',
      at: now,
      filesCount: 55,
      kept: 'copy',
    },
  );
  assert.equal(handoffCard.files.length, 40);
  assert.deepEqual(handoffCard.files, files.slice(0, 40));
  assert.ok(handoffCard.lastWords.length <= 300);
  assert.ok(handoffCard.lastWords.startsWith('…'));
  assert.ok(handoffCard.lastWords.endsWith('结尾😀'));
  assert.ok(handoff.includes(handoffCard.files[0]) && handoff.includes(handoffCard.files[39]));
  assert.ok(!handoff.includes(files[40]));
  assert.ok(handoff.includes('结尾😀'));
  assert.equal(handoff, R.handoffNote(prev, '套餐额度用完了', { output: tail, changes: files }));

  // 代理对刚好落在截断边界时不留半个字符
  const edge = 'a' + '😀' + 'b'.repeat(298);
  const edgeCard = R.buildHandoffCard({ fromEngine: 'codex', toEngine: 'gemini', lastWords: edge, at: now });
  assert.ok(edgeCard.lastWords.length <= 300);
  assert.ok(!/[\uDC00-\uDFFF]/.test(edgeCard.lastWords[1] || ''));

  // 只读接替 kept 为 brief
  const readData = R.handoffData({ kind: 'codex', mode: 'read', role: { id: 'checker', name: '核查员' } }, 'claude', '被限流了', { at: now });
  assert.equal(readData.handoffCard.kept, 'brief');
  assert.deepEqual([readData.handoffCard.files, readData.handoffCard.filesCount, readData.handoffCard.lastWords], [[], 0, '']);

  // 顶班、冷却/暂停改派、停用续接
  const cover = R.coverData({ role: { id: 'research', name: '调研员' } }, { from: 'codex', engine: 'claude', until: now + HOUR, reason: '它的 5 小时额度已用 90%' }, { at: now });
  assert.deepEqual(cover.handoffCard, {
    fromEngine: 'codex', toEngine: 'claude', roleId: 'research', why: '它的 5 小时额度已用 90%',
    at: now, files: [], filesCount: 0, lastWords: '', kept: 'brief',
  });
  assert.equal(cover.handoff, R.coverNote({ role: { id: 'research', name: '调研员' } }, { from: 'codex', engine: 'claude', until: now + HOUR, reason: '它的 5 小时额度已用 90%' }));

  const offRead = R.offResumeHandoff({ role: { id: 'research', name: '调研员' } }, { fromEngine: 'codex', toEngine: 'claude', output: '刚查完两篇', at: now });
  assert.deepEqual([offRead.handoffCard.kept, offRead.handoffCard.why, offRead.handoffCard.lastWords], ['brief', '已停用', '刚查完两篇']);
  assert.match(offRead.handoff, /刚查完两篇/);
});

test('额度用完接替、冷却改派、顶班、暂停改派、停用换家（含续接）和排队换人都会存 handoffCard', async (t) => {
  const f = await fixture(t);
  const { C, project, zk } = f;
  codexReviewAndResearch(C);
  gitInit(project);
  const R = await import(pathToFileURL(path.join(f.home, 'lib/relay.mjs')));
  const T = await import(pathToFileURL(path.join(f.home, 'lib/team-switch.mjs')));
  const Z = await import(pathToFileURL(path.join(f.home, 'lib/zk.mjs')));
  const settled = (id) => until(() => C.getJob(id)?.status !== 'running' && C.getJob(id)?.status !== 'queued' && C.getJob(id), 8000);

  // 1) 额度用完接替（write → kept: 'copy'，带文件与 truncated lastWords）
  const longLast = '中'.repeat(350) + '停下前最后一句';
  const f1 = installFakes(f, { codexQuota: true, codexLast: longLast });
  f.config({ failover: { enabled: true, writeOrder: ['claude'], order: ['claude'] }, codex: { command: f1.codex }, claude: { command: f1.claude } });
  const origId = zk(['codex', 'write', project, '写个功能']).match(/工单号：(\S+)/)[1];
  assert.ok(await until(() => C.getJob(origId)?.substitutedBy, 8000), '额度用完后应换人');
  const sub = await settled(C.getJob(origId).substitutedBy);
  assert.deepEqual(Object.keys(sub.handoffCard).sort(), CARD_KEYS);
  assert.deepEqual(
    [sub.handoffCard.fromEngine, sub.handoffCard.toEngine, sub.handoffCard.roleId, sub.handoffCard.why, sub.handoffCard.kept],
    ['codex', 'claude', 'backend', '套餐额度用完了', 'copy'],
  );
  assert.ok(sub.handoffCard.files.includes('?? half.txt') && sub.handoffCard.filesCount >= 1);
  assert.ok(sub.handoffCard.lastWords.length <= 300 && sub.handoffCard.lastWords.endsWith('停下前最后一句'));
  assert.ok(Number.isFinite(sub.handoffCard.at));
  assert.ok(sub.handoff.includes('停下前最后一句'));

  // 2) 冷却改派（brief）
  const coolId = zk(['codex', 'write', project, '冷却期间派的']).match(/工单号：(\S+)/)[1];
  const coolJob = await settled(coolId);
  assert.deepEqual([coolJob.handoffCard.fromEngine, coolJob.handoffCard.toEngine, coolJob.handoffCard.roleId, coolJob.handoffCard.kept],
    ['codex', 'claude', 'backend', 'brief']);
  assert.match(coolJob.handoffCard.why, /套餐额度用完了（约 \d+ 分钟后恢复）/);
  assert.deepEqual([coolJob.handoffCard.files, coolJob.handoffCard.filesCount, coolJob.handoffCard.lastWords], [[], 0, '']);
  R.clearCooldown('codex');

  // 3) 顶班（brief）
  const f2 = installFakes(f, { codexQuota: false });
  f.config({ failover: { enabled: true, writeOrder: ['claude'], order: ['claude'] }, codex: { command: f2.codex }, claude: { command: f2.claude } });
  R.setCover('research', { engine: 'claude', from: 'codex', until: Date.now() + HOUR, reason: '它的 5 小时额度已用 90%', by: 'preset' });
  const coverId = zk(['role', '调研员', project, '查资料']).match(/工单号：(\S+)/)[1];
  const coverJob = await settled(coverId);
  assert.deepEqual(coverJob.handoffCard, {
    ...coverJob.handoffCard,
    fromEngine: 'codex', toEngine: 'claude', roleId: 'research', why: '它的 5 小时额度已用 90%',
    files: [], filesCount: 0, lastWords: '', kept: 'brief',
  });
  R.clearCover('research');

  // 4) 额度暂停改派（brief）
  f.config({ pause: { threshold: 90 }, failover: { enabled: true, writeOrder: ['claude'], order: ['claude'] }, codex: { command: f2.codex }, claude: { command: f2.claude } });
  writeCodexRollout(f, 92, Date.now() + HOUR);
  const pauseId = zk(['codex', 'write', project, '暂停期间派的']).match(/工单号：(\S+)/)[1];
  const pauseJob = await settled(pauseId);
  assert.deepEqual([pauseJob.handoffCard.fromEngine, pauseJob.handoffCard.toEngine, pauseJob.handoffCard.roleId, pauseJob.handoffCard.kept],
    ['codex', 'claude', 'backend', 'brief']);
  assert.match(pauseJob.handoffCard.why, /5 小时额度已用 92%.*已暂停派活/);

  // 5) 先在 Codex 正常跑一单写代码，供下面停用续接和排队续接共用
  writeCodexRollout(f, 10, Date.now() + HOUR);
  const baseId = zk(['codex', 'write', project, '初始实现']).match(/工单号：(\S+)/)[1];
  const baseJob = await settled(baseId);
  assert.equal(baseJob.status, 'done');
  fs.writeFileSync(path.join(baseJob.worktree, '写到一半 1.txt'), '进行中');
  fs.writeFileSync(C.jobResult(baseId), '前'.repeat(350) + '续接前的结论');

  // 停用前先放两张排队单：普通单 + 续接单
  const qPlain = {
    id: 'cx-1221-100001-q001', kind: 'codex', mode: 'read', project: '甲', cwd: project,
    role: { id: 'research', name: '调研员' }, model: 'gpt-6.2-sol', task: '排队的普通单',
    status: 'queued', queueReason: 'pause', statusNote: '排队中：额度暂停', started: C.now(), queuedAt: C.now(), warnings: [],
  };
  const qResume = {
    id: 'cx-1221-100002-q002', kind: 'codex', mode: 'write', project: '甲', repo: project, cwd: baseJob.worktree,
    worktree: baseJob.worktree, branch: baseJob.branch, role: { id: 'backend', name: '后端大师' }, model: 'gpt-6.3-astra',
    parent: baseId, resumeSession: baseJob.sessionId, sessionId: baseJob.sessionId, task: '排队后接着改',
    status: 'queued', queueReason: 'pause', statusNote: '排队中：额度暂停', started: C.now(), queuedAt: C.now(), warnings: [],
  };
  const qRecover = {
    id: 'cc-1221-100003-q003', kind: 'claude', mode: 'consult', project: '甲', cwd: project,
    role: { id: 'sage', name: '大贤者' }, model: 'claude-opus-5-5', task: '恢复后自己跑的单',
    status: 'queued', queueReason: 'pause', statusNote: '排队中：额度暂停', started: C.now(), queuedAt: C.now(), warnings: [],
  };
  for (const q of [qPlain, qRecover]) C.saveJob(q);

  // 6) 停用后换家：新派 + 续接
  T.engineOff('codex');
  const offFreshId = zk(['codex', 'write', project, '停用期间新派']).match(/工单号：(\S+)/)[1];
  const offFresh = await settled(offFreshId);
  assert.deepEqual([offFresh.handoffCard.fromEngine, offFresh.handoffCard.toEngine, offFresh.handoffCard.roleId, offFresh.handoffCard.why, offFresh.handoffCard.kept],
    ['codex', 'claude', null, '已停用', 'brief'], '老命令按工具反推职位：停用后职位都换走了，反推不出来');

  const offResumeId = zk(['codex', 'resume', baseId, '补一个函数']).match(/工单号：(\S+)/)[1];
  const offResume = await settled(offResumeId);
  assert.deepEqual([offResume.handoffCard.fromEngine, offResume.handoffCard.toEngine, offResume.handoffCard.roleId, offResume.handoffCard.why, offResume.handoffCard.kept],
    ['codex', 'claude', 'backend', '已停用', 'copy']);
  assert.ok(offResume.handoffCard.files.includes('?? "写到一半 1.txt"'));
  assert.ok(offResume.handoffCard.lastWords.length <= 300 && offResume.handoffCard.lastWords.endsWith('续接前的结论'));

  // 7) 排队换人：普通单 brief、续接单 copy；自己恢复的没有 handoffCard
  C.saveJob(qResume); // 排着的续接单也占着副本，上面那次续接结束后才放
  const started = Z.dispatchQueuedJobs({ usage: { claude: null, codex: null, gemini: null } });
  assert.deepEqual(started.map((j) => j.id).sort(), [qPlain.id, qResume.id, qRecover.id].sort());
  const qp = await settled(qPlain.id);
  assert.deepEqual([qp.handoffCard.fromEngine, qp.handoffCard.toEngine, qp.handoffCard.roleId, qp.handoffCard.why, qp.handoffCard.kept],
    ['codex', 'claude', 'research', '因额度暂停排队，现在已停用', 'brief']);
  const qr = await settled(qResume.id);
  assert.deepEqual([qr.handoffCard.fromEngine, qr.handoffCard.toEngine, qr.handoffCard.roleId, qr.handoffCard.why, qr.handoffCard.kept],
    ['codex', 'claude', 'backend', '已停用', 'copy']);
  assert.ok(qr.handoffCard.files.includes('?? "写到一半 1.txt"'));
  assert.ok(qr.handoffCard.lastWords.length <= 300 && qr.handoffCard.lastWords.endsWith('续接前的结论'));
  const qok = await settled(qRecover.id);
  assert.equal(qok.handoffCard, undefined, '没换人时不应该有 handoffCard');

  // 8) 占位结果不写进 lastWords
  fs.writeFileSync(C.jobResult(baseId), '（没有拿到回复内容，看运行记录找原因）\n');
  const offEmptyId = zk(['codex', 'resume', baseId, '再补一句']).match(/工单号：(\S+)/)[1];
  const offEmpty = await settled(offEmptyId);
  assert.equal(offEmpty.handoffCard.lastWords, '');
});

test('旧任务没有 handoffCard 时，状态、详情和记录接口都正常返回且不凭空补字段', async (t) => {
  const f = await fixture(t);
  const { C, project } = f;
  const old = {
    id: 'cx-1201-090000-old1', kind: 'codex', mode: 'write', project: '甲', cwd: project,
    role: { id: 'backend', name: '后端大师' }, model: 'gpt-6.3-astra', task: '老任务',
    status: 'done', started: C.now(), ended: C.now(), summary: '做完了', warnings: [],
  };
  C.saveJob(old);
  const request = await api(f);

  const st = await request('/api/state');
  assert.equal(st.code, 200);
  const inState = st.body.jobs.find((j) => j.id === old.id);
  assert.ok(inState);
  assert.equal('handoffCard' in inState, false);

  const detail = await request(`/api/jobs/${old.id}`);
  assert.equal(detail.code, 200);
  assert.equal('handoffCard' in detail.body.job, false);

  const calls = await request('/api/history/calls');
  assert.equal(calls.code, 200);
  const histDetail = await request(`/api/history/detail/job/${old.id}`);
  assert.equal(histDetail.code, 200);
});
