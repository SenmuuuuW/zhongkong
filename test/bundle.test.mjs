// 软件自带代码和 Node（mac/bundle.js、mac/make-bundle.mjs）、找 Node 的顺序、一行安装脚本 install.sh。
// 全部在临时文件夹里跑，不碰真实的 ~/General 和「应用程序」。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { createHash } from 'node:crypto';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import * as M from '../mac/make-bundle.mjs';
import * as P from '../lib/platform.mjs';
import * as C from '../lib/core.mjs';
import * as G from '../lib/global-hooks.mjs';
import * as A from '../lib/agent-hooks.mjs';

const require = createRequire(import.meta.url);
const B = require('../mac/bundle.js');
const REPO = fileURLToPath(new URL('..', import.meta.url));
const ON_WIN = process.platform === 'win32';
const sha = (data) => createHash('sha256').update(data).digest('hex');
const server = (version) => `export const ZK_VERSION = '${version}';\n`;

function tempDir(t) {
  const dir = fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()), 'zk-bundle-test-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 }));
  return dir;
}

function put(root, files) {
  for (const [rel, text] of Object.entries(files)) {
    const file = path.join(root, ...rel.split('/'));
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, text);
  }
}

// 做一份假的 bundle：files 是 { 路径: 内容 }，bin/ 下的算可执行
function makeBundle(dir, version, files, { node = 'node-A', nodeVersion = '24.1.0', extra = [] } = {}) {
  fs.rmSync(dir, { recursive: true, force: true });
  const all = { 'app/server.mjs': server(version), 'templates/主控规则.md': '# 规则\n', ...files };
  put(path.join(dir, 'code'), all);
  fs.writeFileSync(path.join(dir, 'node.gz'), zlib.gzipSync(node));
  const manifest = {
    version,
    node: { version: nodeVersion, sha256: sha(node) },
    files: [...Object.entries(all).map(([p, text]) => ({ path: p, sha256: sha(text), exec: p.startsWith('bin/') })), ...extra],
  };
  fs.writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify(manifest));
  return dir;
}

// 除 state/ 以外的全部文件和内容，用来比「一个字都没变」
function snapshot(root, skip = ['state']) {
  const out = {};
  const walk = (dir, rel) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const r = rel ? `${rel}/${e.name}` : e.name;
      if (skip.includes(r)) continue;
      if (e.isDirectory()) walk(path.join(dir, e.name), r);
      else out[r] = e.isSymbolicLink() ? '-> ' + fs.readlinkSync(path.join(dir, e.name)) : fs.readFileSync(path.join(dir, e.name), 'utf8');
    }
  };
  walk(root, '');
  return out;
}

const readJSON = (file) => JSON.parse(fs.readFileSync(file, 'utf8'));
const status = (home) => readJSON(path.join(home, 'state', 'code-update.json')).status;

const OLD = {
  'lib/a.mjs': 'a 旧',
  'lib/gone.mjs': '新版不要了',
  'lib/gone-edited.mjs': '新版不要了，但用户改过',
  'old-dir/deep/x.md': '整个文件夹都不要了',
  'bin/zk': '#!/bin/sh\n旧',
  'avatars/ai-1.webp': '头像1 旧',
  'avatars/ai-2.webp': '头像2 旧',
  'config.json': '{"port":7788}',
};
const NEW = {
  'lib/a.mjs': 'a 新',
  'lib/b/new.mjs': '新加的',
  'bin/zk': '#!/bin/sh\n新',
  'avatars/ai-1.webp': '头像1 新',
  'avatars/ai-2.webp': '头像2 新',
  'config.json': '{"port":9999}',
};
const USER = {
  'config.json': '{"port":8123}',
  'roles.json': '[{"id":"我的职位"}]',
  'roles/backend.md': '我的职责说明',
  'skills/我的技能/SKILL.md': '技能',
  '.claude/settings.local.json': '{}',
  'state/tasks/p.json': '{"t1":1}',
  'state/settings.json': '{"a":1}',
  'avatars/自己的.png': '我的图',
};

// 放好旧版，再放上用户自己的东西
function installed(t) {
  const root = tempDir(t);
  const home = path.join(root, 'General', '_zhongkong');
  const bundleDir = path.join(root, 'bundle');
  B.placeCode({ bundleDir: makeBundle(bundleDir, '9', OLD), home });
  put(home, USER);
  return { root, home, bundleDir };
}

test('清单没有或坏了返回 null；版本号按数字比', (t) => {
  const dir = tempDir(t);
  assert.equal(B.readManifest(''), null);
  assert.equal(B.readManifest(dir), null);
  for (const text of ['', '{', '[]', '{"version":"1"}', '{"version":"1","node":{"version":"1","sha256":"x"},"files":[]}',
    '{"version":"1","node":{"version":"1","sha256":"x"},"files":[{"path":1}]}']) {
    fs.writeFileSync(path.join(dir, 'manifest.json'), text);
    assert.equal(B.readManifest(dir), null, text);
  }
  assert.equal(B.readManifest(makeBundle(path.join(dir, 'ok'), '64', {})).version, '64');
  assert.equal(B.compareVersions('9', '10'), -1);
  assert.equal(B.compareVersions('64', '64.0'), 0);
  assert.equal(B.compareVersions('v24.10.0', '24.9.9'), 1);
});

test('第一次放置：代码、清单、上一层的规则都放好；已有规则不动', (t) => {
  const root = tempDir(t);
  const home = path.join(root, 'General', '_zhongkong');
  const bundleDir = makeBundle(path.join(root, 'bundle'), '9', OLD);
  B.placeCode({ bundleDir, home });
  assert.equal(fs.readFileSync(path.join(home, 'lib/a.mjs'), 'utf8'), 'a 旧');
  assert.equal(fs.readFileSync(path.join(home, 'config.json'), 'utf8'), OLD['config.json'], '出厂设置第一次要放');
  assert.equal(readJSON(path.join(home, 'state/bundle-manifest.json')).version, '9');
  assert.equal(fs.readFileSync(path.join(root, 'General/CLAUDE.md'), 'utf8'), '# 规则\n');
  if (!ON_WIN) assert.ok(fs.statSync(path.join(home, 'bin/zk')).mode & 0o100, '命令要能执行');
  assert.deepEqual(fs.readdirSync(path.join(root, 'General')).sort(), ['CLAUDE.md', '_zhongkong'], '不留临时文件夹');

  // 规则已经有了：不动。home 是空文件夹：可以放
  const other = path.join(root, '另一处', '_zhongkong');
  fs.mkdirSync(other, { recursive: true });
  fs.writeFileSync(path.join(root, '另一处/CLAUDE.md'), '用户自己的规则');
  B.placeCode({ bundleDir, home: other });
  assert.equal(fs.readFileSync(path.join(root, '另一处/CLAUDE.md'), 'utf8'), '用户自己的规则');
  assert.ok(fs.existsSync(path.join(other, 'app/server.mjs')));
});

test('第一次放置：有东西就不覆盖；中途失败只清自己放的', (t) => {
  const root = tempDir(t);
  const home = path.join(root, 'General', '_zhongkong');
  const bundleDir = makeBundle(path.join(root, 'bundle'), '9', OLD);
  put(home, { '我的.txt': '别动' });
  assert.throws(() => B.placeCode({ bundleDir, home }), /已经有东西/);
  assert.deepEqual(snapshot(home, []), { '我的.txt': '别动' });

  // 软件里的文件和清单对不上
  const bad = path.join(root, '甲', '_zhongkong');
  fs.writeFileSync(path.join(bundleDir, 'code/lib/a.mjs'), '被改过');
  assert.throws(() => B.placeCode({ bundleDir, home: bad }), /对不上/);
  assert.equal(fs.existsSync(path.join(root, '甲')), false, '自己建的上一层也收掉');

  // 上一层原来就有东西：留着
  put(path.join(root, '乙'), { '项目/a.txt': '用户的' });
  assert.throws(() => B.placeCode({ bundleDir, home: path.join(root, '乙', '_zhongkong') }));
  assert.deepEqual(snapshot(path.join(root, '乙'), []), { '项目/a.txt': '用户的' });

  // 已经改名过去、写规则时才失败：也清掉
  makeBundle(bundleDir, '9', OLD);
  const late = path.join(root, '丙', '_zhongkong');
  const broken = { ...fs, renameSync(from, to) {
    if (path.basename(to) === 'CLAUDE.md') throw new Error('磁盘满了');
    return fs.renameSync(from, to);
  } };
  assert.throws(() => B.placeCode({ bundleDir, home: late, fs: broken }), /磁盘满了/);
  assert.equal(fs.existsSync(path.join(root, '丙')), false);
});

test('清单里的越界路径：放置和升级都直接报错，外面什么都没写', (t) => {
  const { root, home, bundleDir } = installed(t);
  const before = snapshot(home);
  for (const bad of ['../外面.txt', 'lib/../../外面.txt', '/etc/外面.txt', 'C:/外面.txt', 'C:外面.txt', 'lib\\外面.txt', './a', 'lib//a', 'a.txt:流']) {
    makeBundle(bundleDir, '10', NEW, { extra: [{ path: bad, sha256: sha('x'), exec: false }] });
    const r = B.updateCode({ bundleDir, home });
    assert.equal(r.ok, false, bad);
    assert.match(r.reason, /路径不对/, bad);
    assert.throws(() => B.placeCode({ bundleDir, home: path.join(root, '新', '_zhongkong') }), /路径不对/, bad);
  }
  assert.deepEqual(snapshot(home), before);
  assert.equal(fs.existsSync(path.join(root, '新')), false);
});

test('升级：代码换新，用户的任务、职位、设置、技能、换过的头像一样不动', (t) => {
  const { home, bundleDir } = installed(t);
  fs.writeFileSync(path.join(home, 'avatars/ai-2.webp'), '用户换的头像');
  fs.writeFileSync(path.join(home, 'lib/gone-edited.mjs'), '用户改过');
  // 清单里不小心写了用户的东西，也要跳过
  makeBundle(bundleDir, '10', { ...NEW, 'state/tasks/p.json': '坏', 'roles.json': '坏', 'Roles/backend.md': '坏', 'skills/x.md': '坏', '.claude/settings.local.json': '坏', 'runtime/node': '坏' });
  assert.equal(B.updateState({ bundleDir, home }), 'newer');
  const r = B.updateCode({ bundleDir, home });
  assert.equal(r.ok, true, r.reason);
  assert.deepEqual([r.from, r.to], ['9', '10']);

  const read = (rel) => fs.readFileSync(path.join(home, ...rel.split('/')), 'utf8');
  for (const [rel, text] of Object.entries(USER)) assert.equal(read(rel), text, rel);
  assert.equal(read('lib/a.mjs'), 'a 新');
  assert.equal(read('lib/b/new.mjs'), '新加的');
  assert.equal(read('avatars/ai-1.webp'), '头像1 新', '没换过的头像跟着更新');
  assert.equal(read('avatars/ai-2.webp'), '用户换的头像');
  assert.equal(fs.existsSync(path.join(home, 'lib/gone.mjs')), false, '新版不要、没改过的删掉');
  assert.equal(read('lib/gone-edited.mjs'), '用户改过', '改过的不删');
  assert.equal(fs.existsSync(path.join(home, 'old-dir')), false, '空了的文件夹收掉');
  assert.equal(fs.existsSync(path.join(home, 'skills/x.md')), false);
  assert.equal(fs.existsSync(path.join(home, 'runtime')), false);
  assert.equal(status(home), 'done');
  assert.equal(readJSON(path.join(home, 'state/bundle-manifest.json')).version, '10');
  assert.equal(B.updateState({ bundleDir, home }), 'same');
  assert.deepEqual(Object.keys(snapshot(home)).filter((f) => f.includes('.zk-new')), []);

  // 再升一版：上次留下的头像还是用户的
  makeBundle(bundleDir, '11', { ...NEW, 'avatars/ai-2.webp': '头像2 更新' });
  assert.equal(B.updateCode({ bundleDir, home }).ok, true);
  assert.equal(read('avatars/ai-2.webp'), '用户换的头像');
});

test('升级：没有上次的清单（解压安装的老用户），头像不一样就留着，不删任何旧文件', (t) => {
  const { home, bundleDir } = installed(t);
  fs.rmSync(path.join(home, 'state/bundle-manifest.json'));
  makeBundle(bundleDir, '10', NEW);
  assert.equal(B.updateCode({ bundleDir, home }).ok, true);
  assert.equal(fs.readFileSync(path.join(home, 'avatars/ai-1.webp'), 'utf8'), '头像1 旧');
  assert.equal(fs.readFileSync(path.join(home, 'lib/a.mjs'), 'utf8'), 'a 新');
  assert.ok(fs.existsSync(path.join(home, 'lib/gone.mjs')));
  for (const [rel, text] of Object.entries(USER)) assert.equal(fs.readFileSync(path.join(home, ...rel.split('/')), 'utf8'), text, rel);
});

test('升级中途失败：每一步改名都失败一次，全部还原成完整的旧版', (t) => {
  const { home, bundleDir } = installed(t);
  makeBundle(bundleDir, '10', NEW);
  const before = snapshot(home);
  const manifest = fs.readFileSync(path.join(home, 'state/bundle-manifest.json'), 'utf8');
  const targets = ['app/server.mjs', 'lib/a.mjs', 'lib/b/new.mjs', 'bin/zk', 'state/bundle-manifest.json'];
  for (const rel of targets) {
    const target = path.join(home, ...rel.split('/'));
    let hit = false;
    const broken = { ...fs, renameSync(from, to) {
      if (!hit && to === target) {
        hit = true;
        throw new Error('磁盘满了');
      }
      return fs.renameSync(from, to);
    } };
    const r = B.updateCode({ bundleDir, home, fs: broken });
    assert.equal(hit, true, rel);
    assert.deepEqual([r.ok, r.restored, r.reason], [false, true, '磁盘满了'], rel);
    assert.deepEqual(snapshot(home), before, rel);
    assert.equal(fs.readFileSync(path.join(home, 'state/bundle-manifest.json'), 'utf8'), manifest, rel);
    assert.equal(status(home), 'failed', rel);
  }
  for (const [rel, text] of Object.entries(USER)) assert.equal(fs.readFileSync(path.join(home, ...rel.split('/')), 'utf8'), text, rel);
  // 失败过以后还能正常升级
  assert.equal(B.updateCode({ bundleDir, home }).ok, true);
});

test('升级写到一半被杀掉：再打开是完整的旧版；还原时又被打断，下次接着还原', (t) => {
  const { home, bundleDir } = installed(t);
  makeBundle(bundleDir, '10', NEW);
  const before = snapshot(home);
  // 从第 n 次写新文件开始，什么都不让写了，包括还原：等于进程没了
  const dieAt = (rel) => {
    let dead = false;
    const guard = (name) => (...args) => {
      if (name === 'renameSync' && args[1] === path.join(home, ...rel.split('/'))) dead = true;
      if (dead) throw new Error('断电');
      return fs[name](...args);
    };
    return { ...fs, ...Object.fromEntries(['renameSync', 'rmSync', 'openSync', 'mkdirSync', 'rmdirSync'].map((n) => [n, guard(n)])) };
  };
  for (const rel of ['app/server.mjs', 'lib/b/new.mjs', 'bin/zk', 'state/bundle-manifest.json']) {
    const r = B.updateCode({ bundleDir, home, fs: dieAt(rel) });
    assert.deepEqual([r.ok, r.restored], [false, false], rel);
    assert.equal(status(home), 'running', rel);
    assert.notDeepEqual(snapshot(home), before, '确实停在半新半旧');

    // 还没还原就再升级：不许，会把备份的记录盖掉
    assert.equal(B.updateCode({ bundleDir, home }).ok, false);
    assert.equal(status(home), 'running');

    const again = B.recoverUpdate(home, { fs: dieAt('lib/a.mjs') });
    assert.equal(again.recovered, false);
    assert.ok(again.reason);
    assert.equal(status(home), 'running');

    assert.equal(B.recoverUpdate(home).recovered, true);
    assert.deepEqual(snapshot(home), before, rel);
    assert.equal(status(home), 'failed');
    assert.equal(B.homeVersion(home), '9');
    assert.deepEqual(B.recoverUpdate(home), { recovered: false }, '还原过就不再动');
  }
});

test('备份只留最近 2 份，别人放在那里的不碰', (t) => {
  const { home, bundleDir } = installed(t);
  put(home, { 'state/code-backup/我自己的/a.txt': '别删' });
  let now = Date.parse('2026-12-21T10:00:00Z');
  for (let v = 10; v < 15; v++) {
    makeBundle(bundleDir, String(v), { ...NEW, 'lib/a.mjs': 'a ' + v });
    now += 60000;
    assert.equal(B.updateCode({ bundleDir, home, now: () => now }).ok, true);
  }
  const names = fs.readdirSync(path.join(home, 'state/code-backup')).sort();
  assert.equal(names.length, 3);
  assert.ok(names.includes('我自己的'));
  assert.ok(names.some((n) => n.startsWith('12-')) && names.some((n) => n.startsWith('13-')), names.join());
});

test('符号链接：不会跟着写到中控外面', { skip: ON_WIN && 'Windows 上建符号链接要管理员权限' }, (t) => {
  const { root, home, bundleDir } = installed(t);
  const outside = path.join(root, '外面');
  put(outside, { 'a.mjs': '外面的文件', 'dir/x.txt': '外面的' });
  // 文件是链接：换掉链接本身
  fs.rmSync(path.join(home, 'lib/a.mjs'));
  fs.symlinkSync(path.join(outside, 'a.mjs'), path.join(home, 'lib/a.mjs'));
  makeBundle(bundleDir, '10', NEW);
  assert.equal(B.updateCode({ bundleDir, home }).ok, true);
  assert.equal(fs.readFileSync(path.join(outside, 'a.mjs'), 'utf8'), '外面的文件');
  assert.equal(fs.lstatSync(path.join(home, 'lib/a.mjs')).isSymbolicLink(), false);

  // 文件夹是链接：不写，说明原因
  fs.rmSync(path.join(home, 'lib/b'), { recursive: true });
  fs.symlinkSync(path.join(outside, 'dir'), path.join(home, 'lib/b'));
  makeBundle(bundleDir, '11', NEW);
  const before = snapshot(home);
  const r = B.updateCode({ bundleDir, home });
  assert.equal(r.ok, false);
  assert.match(r.reason, /链接/);
  assert.deepEqual(snapshot(home), before);
  assert.deepEqual(fs.readdirSync(path.join(outside, 'dir')), ['x.txt']);
});

test('要不要换：没带代码、git 装的、同版本、旧版本、有活在跑', (t) => {
  const { root, home, bundleDir } = installed(t);
  assert.equal(B.updateState({ bundleDir: path.join(root, '没有'), home }), 'none');
  assert.equal(B.updateState({ bundleDir, home }), 'same');
  makeBundle(bundleDir, '8', NEW);
  assert.equal(B.updateState({ bundleDir, home }), 'older');
  makeBundle(bundleDir, '10', NEW);
  assert.equal(B.updateState({ bundleDir, home }), 'newer', '9 比 10 旧，不能按文字比');

  const job = path.join(home, 'state/jobs/cx-1.json');
  put(home, { 'state/jobs/cx-1.json': JSON.stringify({ status: 'running', pid: 4242 }), 'state/jobs/坏的.json': '{' });
  assert.equal(B.updateState({ bundleDir, home, alive: (pid) => pid === 4242 }), 'busy');
  assert.equal(B.updateState({ bundleDir, home, alive: () => false }), 'newer', '进程没了就不算在跑');
  fs.writeFileSync(job, JSON.stringify({ status: 'running', pid: process.pid }));
  assert.equal(B.updateState({ bundleDir, home }), 'busy');
  fs.writeFileSync(job, JSON.stringify({ status: 'done', pid: process.pid }));
  assert.equal(B.updateState({ bundleDir, home }), 'newer');

  fs.writeFileSync(path.join(home, '.git'), 'gitdir: x');
  assert.equal(B.updateState({ bundleDir, home }), 'git', '.git 是文件也算');
  fs.rmSync(path.join(home, '.git'));
  fs.mkdirSync(path.join(home, '.git'));
  assert.equal(B.updateState({ bundleDir, home }), 'git');
});

test('自带的 Node：解出来核对、同版本和更新的跳过、对不上不换', async (t) => {
  const { home, bundleDir } = installed(t);
  const platform = 'darwin';
  const file = path.join(home, 'runtime/node');
  assert.equal(B.nodeMissing(home, { platform }), true);
  assert.deepEqual(await B.ensureNode({ bundleDir, home, platform }), { changed: true, version: '24.1.0' });
  assert.equal(fs.readFileSync(file, 'utf8'), 'node-A');
  assert.equal(B.nodeMissing(home, { platform }), false);
  if (!ON_WIN) assert.ok(fs.statSync(file).mode & 0o100);
  assert.equal((await B.ensureNode({ bundleDir, home, platform })).changed, false);

  makeBundle(bundleDir, '10', NEW, { node: 'node-B', nodeVersion: '24.0.9' });
  assert.equal((await B.ensureNode({ bundleDir, home, platform })).changed, false, '电脑上的更新，不换旧的');
  makeBundle(bundleDir, '10', NEW, { node: 'node-B', nodeVersion: '24.10.0' });
  fs.writeFileSync(path.join(bundleDir, 'node.gz'), zlib.gzipSync('被改过'));
  await assert.rejects(B.ensureNode({ bundleDir, home, platform }), /对不上/);
  assert.equal(fs.readFileSync(file, 'utf8'), 'node-A');
  assert.deepEqual(fs.readdirSync(path.join(home, 'runtime')).sort(), ['node', 'node.json']);
  makeBundle(bundleDir, '10', NEW, { node: 'node-B', nodeVersion: '24.10.0' });
  assert.equal((await B.ensureNode({ bundleDir, home, platform })).changed, true);
  assert.equal(fs.readFileSync(file, 'utf8'), 'node-B');
});

test('Windows 换正在用的 node.exe：旧的改名让位，下次清掉；没换成就改回来', async (t) => {
  const { home, bundleDir } = installed(t);
  const platform = 'win32';
  const dir = path.join(home, 'runtime');
  const exe = path.join(dir, 'node.exe');
  await B.ensureNode({ bundleDir, home, platform });
  makeBundle(bundleDir, '10', NEW, { node: 'node-B', nodeVersion: '24.2.0' });

  const broken = { ...fs, renameSync(from, to) {
    if (to === exe && !path.basename(from).startsWith('node.old-')) throw new Error('放不进去');
    return fs.renameSync(from, to);
  } };
  await assert.rejects(B.ensureNode({ bundleDir, home, platform, fs: broken, now: () => 1 }), /放不进去/);
  assert.equal(fs.readFileSync(exe, 'utf8'), 'node-A');

  await B.ensureNode({ bundleDir, home, platform, now: () => 123 });
  assert.equal(fs.readFileSync(exe, 'utf8'), 'node-B');
  assert.equal(fs.readFileSync(path.join(dir, 'node.old-123.exe'), 'utf8'), 'node-A');
  B.cleanOldNode(home);
  assert.deepEqual(fs.readdirSync(dir).sort(), ['node.exe', 'node.json']);
});

test('make-bundle：参数、官方文件名、校验值、挑哪些文件', (t) => {
  assert.deepEqual(M.parseArgs(['--platform', 'darwin', '--arch', 'arm64']), { platform: 'darwin', arch: 'arm64' });
  for (const bad of [[], ['--platform', 'linux', '--arch', 'x64'], ['--platform', 'win32'], ['--别的', '1']]) assert.throws(() => M.parseArgs(bad));
  assert.deepEqual(M.nodeArchive({ platform: 'darwin', arch: 'arm64', version: '24.1.0' }),
    { file: 'node-v24.1.0-darwin-arm64.tar.xz', member: 'node-v24.1.0-darwin-arm64/bin/node' });
  assert.deepEqual(M.nodeArchive({ platform: 'win32', arch: 'x64', version: '24.1.0' }),
    { file: 'node-v24.1.0-win-x64.zip', member: 'node-v24.1.0-win-x64/node.exe' });
  assert.match(M.NODE_VERSION, /^24\.\d+\.\d+$/);
  const h = 'a'.repeat(64);
  assert.equal(M.expectedSha(`${'b'.repeat(64)}  x.zip.sig\n${h}  x.zip\n`, 'x.zip'), h);
  assert.throws(() => M.expectedSha(`${h}  y.zip\n`, 'x.zip'), /没有 x\.zip/);

  const repo = tempDir(t);
  const git = (...args) => execFileSync('git', args, { cwd: repo });
  put(repo, {
    'app/server.mjs': server('64'), 'lib/中文 名.mjs': 'x', 'bin/zk': 'x', 'install.sh': 'x', '没提交.txt': 'x',
    'docs/a.webp': 'x', 'test/a.mjs': 'x', '.github/workflows/a.yml': 'x', 'mac/main.js': 'x', 'mac/icon.png': 'x', 'mac/notifier/main.swift': 'x', '试跑.command': 'x', '打包Mac软件.command': 'x',
  });
  git('init', '-q');
  git('add', '-A');
  git('update-index', '--chmod=+x', 'bin/zk');
  git('rm', '-q', '--cached', '没提交.txt');
  const out = path.join(repo, 'mac/bundle/code');
  const files = M.copyCode({ repo, out });
  assert.deepEqual(files.map((f) => f.path).sort(), ['app/server.mjs', 'bin/zk', 'install.sh', 'lib/中文 名.mjs', 'mac/icon.png', 'mac/notifier/main.swift'].sort());
  assert.deepEqual(files.filter((f) => f.exec).map((f) => f.path), ['bin/zk']);
  for (const f of files) assert.equal(sha(fs.readFileSync(path.join(out, ...f.path.split('/')))), f.sha256);
  assert.equal(M.codeVersion(repo), '64');
});

test('找 Node：钩子有自带的才变，两种写法都认得、不重复装', { skip: ON_WIN && '这是 Mac 的钩子写法' }, (t) => {
  const root = tempDir(t);
  const home = path.join(root, "带 空格'引号", '_zhongkong');
  const usual = 'PATH="$PATH:/opt/homebrew/bin:/usr/local/bin" node';
  assert.equal(P.hookNodePrefix(home), usual);
  const files = { claude: path.join(root, 'claude.json'), codex: path.join(root, 'codex.json'), gemini: path.join(root, 'gemini.json') };
  const install = () => [
    G.installGlobalHooks({ settingsFile: files.claude, zkHome: home, platform: 'darwin' }),
    A.installCodexHooks({ settingsFile: files.codex, zkHome: home, platform: 'darwin' }),
    A.installGeminiHooks({ settingsFile: files.gemini, zkHome: home, platform: 'darwin' }),
  ].map((r) => r.changed);
  const count = () => Object.values(files).map((f) => fs.readFileSync(f, 'utf8').split('_zhongkong/lib/').length - 1);
  install();
  const before = count();
  const project = C.buildProjectSettings({}, { platform: 'darwin', zkHome: home });
  const guardOf = (s) => s.hooks.PreToolUse.flatMap((m) => m.hooks);
  assert.ok(guardOf(project)[0].command.startsWith(usual + ' '));

  put(home, { 'runtime/node': 'x' });
  assert.equal(P.hookNodePrefix(home), `PATH='${home.replace(/'/g, `'\\''`)}/runtime':"$PATH:/opt/homebrew/bin:/usr/local/bin" node`);
  assert.deepEqual(install(), [true, true, true]);
  assert.deepEqual(count(), before, '换成新写法，不多出一份');
  assert.deepEqual(install(), [false, false, false]);
  const next = C.buildProjectSettings(project, { platform: 'darwin', zkHome: home });
  assert.equal(guardOf(next).length, 1);
  assert.ok(guardOf(next)[0].command.startsWith("PATH='"));
  assert.equal(guardOf(C.buildProjectSettings(next, { platform: 'darwin', zkHome: home })).length, 1);

  // 自带的 Node 没了：换回原来的写法
  fs.rmSync(path.join(home, 'runtime'), { recursive: true });
  install();
  assert.deepEqual(count(), before);
  assert.ok(fs.readFileSync(files.codex, 'utf8').includes('ZK_GLOBAL_HOOK=1 PATH=\\"$PATH:'));
});

test('找 Node：钩子和 bin 命令真的先用自带的', { skip: ON_WIN && '用 sh 脚本假扮 node' }, (t) => {
  const home = path.join(tempDir(t), '带 空格', '_zhongkong');
  for (const name of ['zk', 'zk-check', 'agy-ask', 'codex-worker']) {
    put(home, { [`bin/${name}`]: fs.readFileSync(path.join(REPO, 'bin', name)) });
  }
  // PATH 里放一个假的 node，区分用的是哪一份
  const pathDir = path.join(home, '..', 'path-bin');
  put(pathDir, { node: '#!/bin/sh\necho "电脑上的 $*"\n' });
  fs.chmodSync(path.join(pathDir, 'node'), 0o755);
  const run = (cmd) => spawnSync('/bin/sh', cmd, { encoding: 'utf8', env: { PATH: `${pathDir}:/usr/bin:/bin` } }).stdout.trim();
  const bin = (name) => run([path.join(home, 'bin', name), 'a b']);
  assert.match(bin('zk'), /^电脑上的 .*lib\/zk\.mjs a b$/);
  put(home, { 'runtime/node': '#!/bin/sh\necho "自带的 $*"\n' });
  fs.chmodSync(path.join(home, 'runtime/node'), 0o755);
  assert.match(bin('zk'), /^自带的 .*lib\/zk\.mjs a b$/);
  assert.match(bin('zk-check'), /^自带的 .*lib\/zk-check\.mjs a b$/);
  assert.match(bin('agy-ask'), /^自带的 .*lib\/zk\.mjs gemini a b$/);
  assert.match(bin('codex-worker'), /^自带的 .*lib\/zk\.mjs codex a b$/);
  assert.match(run(['-c', G.globalHookCommand('start', home)]), /^自带的 .*global-hook\.mjs start$/);
});

test('Windows 状态栏：自带的 Node 路径不用加引号时才写进去', (t) => {
  const root = tempDir(t);
  const line = (zkHome) => C.buildProjectSettings({}, { platform: 'win32', zkHome, nodePath: 'node.exe' }).statusLine;
  assert.match(line(path.join(root, 'zk')).command, /^node "/);
  if (!ON_WIN) return;
  put(root, { 'zk/runtime/node.exe': 'x', '有 空格/runtime/node.exe': 'x' });
  assert.match(line(path.join(root, 'zk')).command, /runtime\/node\.exe "/);
  assert.match(line(path.join(root, '有 空格')).command, /^node "/);
  assert.equal(C.isProjectHook(line(path.join(root, 'zk')), { zkHome: 'C:\\别处' }), true);
});

// ---------- install.sh ----------
const MAC_ONLY = { skip: process.platform !== 'darwin' && '一行安装只给 Mac 用' };

async function installer(t, { arch = 'arm64', sums } = {}) {
  const root = tempDir(t);
  const web = path.join(root, 'web');
  const bin = path.join(root, 'bin');
  const home = path.join(root, 'home');
  const apps = path.join(root, 'apps');
  const log = path.join(root, 'log.txt');
  for (const dir of [web, bin, home, apps]) fs.mkdirSync(dir);
  const make = (text) => {
    const src = path.join(root, 'src');
    fs.rmSync(src, { recursive: true, force: true });
    put(src, { '中控.app/Contents/MacOS/中控': text });
    const zip = path.join(web, `ZhongKong-mac-${arch}.zip`);
    fs.rmSync(zip, { force: true });
    execFileSync('ditto', ['-c', '-k', '--sequesterRsrc', '--keepParent', path.join(src, '中控.app'), zip]);
    fs.writeFileSync(path.join(web, 'SHA256SUMS'), sums || `${sha(fs.readFileSync(zip))}  ZhongKong-mac-${arch}.zip\n`);
  };
  make('第一版');
  const fake = (name, body) => fs.writeFileSync(path.join(bin, name), `#!/bin/sh\n${body}\n`, { mode: 0o755 });
  fake('open', `echo "open $*" >> '${log}'`);
  fake('osascript', `echo "osascript $*" >> '${log}'`);
  fake('sysctl', `echo ${arch === 'arm64' ? 1 : 0}`);
  fake('uname', 'case "$1" in -s) echo Darwin ;; *) echo x86_64 ;; esac');
  const srv = http.createServer((req, res) => {
    const file = path.join(web, path.basename(decodeURIComponent(req.url)));
    if (!fs.existsSync(file)) return res.writeHead(404).end();
    res.end(fs.readFileSync(file));
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  t.after(() => srv.close());
  // 照真实用法从标准输入喂给 bash。异步跑：假服务器就在这个进程里
  const run = (script = fs.readFileSync(path.join(REPO, 'install.sh'))) => new Promise((resolve) => {
    const child = spawn('/bin/bash', [], { env: {
      PATH: `${bin}:/usr/bin:/bin:/usr/sbin:/sbin`, HOME: home, TMPDIR: root,
      ZK_DOWNLOAD_BASE: `http://127.0.0.1:${srv.address().port}`, ZK_APPS_DIR: apps,
    } });
    let out = '';
    child.stdout.on('data', (d) => (out += d));
    child.stderr.on('data', (d) => (out += d));
    child.stdin.on('error', () => {});
    child.on('close', (code) => resolve({ code, out }));
    child.stdin.end(script);
  });
  return { root, home, apps, make, run, installed: () => fs.readFileSync(path.join(apps, '中控.app/Contents/MacOS/中控'), 'utf8'),
    log: () => (fs.existsSync(log) ? fs.readFileSync(log, 'utf8') : '') };
}

test('install.sh：装好、打开；再装一次旧的进废纸篓；记下自己打包的旧软件用的位置', MAC_ONLY, async (t) => {
  const f = await installer(t);
  const first = await f.run();
  assert.equal(first.code, 0, first.out);
  assert.equal(f.installed(), '第一版');
  assert.match(f.log(), /open .*apps\/中控\.app/);
  assert.deepEqual(fs.readdirSync(f.apps), ['中控.app'], '不留临时的');

  put(f.apps, { '中控.app/Contents/Resources/app.asar': 'main.js…{ "home": "/Users/x/Documents/General/_zhongkong" }\n…' });
  f.make('第二版');
  const second = await f.run();
  assert.equal(second.code, 0, second.out);
  assert.equal(f.installed(), '第二版');
  const trash = fs.readdirSync(path.join(f.home, '.Trash'));
  assert.equal(trash.length, 1);
  assert.equal(fs.readFileSync(path.join(f.home, '.Trash', trash[0], 'Contents/MacOS/中控'), 'utf8'), '第一版');
  assert.deepEqual(readJSON(path.join(f.home, 'Library/Application Support/中控/home.json')), { home: '/Users/x/Documents/General/_zhongkong' });
});

test('install.sh：英特尔芯片下载 x64', MAC_ONLY, async (t) => {
  const f = await installer(t, { arch: 'x64' });
  const r = await f.run();
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /ZhongKong-mac-x64\.zip/);
});

test('install.sh：校验不对不装；脚本只下载到一半什么都不做', MAC_ONLY, async (t) => {
  const f = await installer(t, { sums: `${'0'.repeat(64)}  ZhongKong-mac-arm64.zip\n` });
  const r = await f.run();
  assert.equal(r.code, 1);
  assert.match(r.out, /对不上，没有安装/);
  const text = fs.readFileSync(path.join(REPO, 'install.sh'), 'utf8');
  assert.match(text, /\nmain "\$@"\n$/, '最后一行才执行');
  assert.doesNotMatch(text, /\bsudo\b|\.zshrc|\.bash_profile/);
  await f.run(text.slice(0, Math.floor(text.length * 0.8)));
  assert.deepEqual(fs.readdirSync(f.apps), []);
  assert.equal(f.log(), '');
});
