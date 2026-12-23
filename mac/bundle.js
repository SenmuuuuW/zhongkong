'use strict';
// 软件自带的中控代码和 Node：第一次打开放到 ~/General/_zhongkong，以后装了新版软件就换上新代码。
// 不依赖 Electron，可直接用 node --test 测；文件系统（fs）、时间（now）、平台（platform）都能从参数换掉。
//
// 软件里的 bundle/ 由 make-bundle.mjs 生成：
//   manifest.json  { version, node: { version, sha256 }, files: [{ path, sha256, exec }] }，node.sha256 是解开后那个程序的
//   node.gz        官方 Node 的单个程序，压缩过
//   code/          中控的代码
//
// 最要紧的一条：用户的任务、职位、设置、技能一个都不能动。升级只碰清单里的文件，KEEP 里的就算清单写了也跳过；
// 换之前先备份，任何一步失败、被杀掉、断电，都能从备份还原成完整的旧版。
const nodeFs = require('fs');
const path = require('path');
const zlib = require('zlib');
const { execFile } = require('child_process');
const { createHash } = require('crypto');
const { pipeline } = require('stream/promises');
const { Transform } = require('stream');

// 升级永远不碰的（_zhongkong 下第一层的名字）
const KEEP = ['state', 'config.json', 'roles.json', 'roles', 'skills', '.claude', 'runtime'];
const AVATAR = /^avatars\/.+\.(webp|png|jpe?g|gif|svg|avif)$/;
const KEEP_BACKUPS = 2;
const TMP = '.zk-new';

const manifestFile = (home) => path.join(home, 'state', 'bundle-manifest.json');
const updateFile = (home) => path.join(home, 'state', 'code-update.json');
const backupRoot = (home) => path.join(home, 'state', 'code-backup');
const runtimeDir = (home) => path.join(home, 'runtime');
const nodeInfoFile = (home) => path.join(runtimeDir(home), 'node.json');
const nodeName = (platform) => (platform === 'win32' ? 'node.exe' : 'node');

// ---------- 小工具 ----------
const sha256 = (buf) => createHash('sha256').update(buf).digest('hex');

// 没有就返回 null，上一级其实是个文件的（ENOTDIR）也算没有
function lstat(fs, file) {
  try {
    return fs.lstatSync(file, { throwIfNoEntry: false }) || null;
  } catch (e) {
    if (e.code === 'ENOTDIR') return null;
    throw e;
  }
}

function removeFile(fs, file) {
  if (lstat(fs, file)) fs.rmSync(file, { force: true });
}

function readJson(file, fs) {
  try {
    const v = JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
    return v && typeof v === 'object' && !Array.isArray(v) ? v : null;
  } catch {
    return null;
  }
}

function sleep(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

// Windows 上杀毒软件会短时间占着刚写好的文件，改名碰到占用就等一下再试，最多 2 秒
function rename(from, to, { fs, platform }) {
  for (let waited = 0, delay = 20; ; waited += delay, delay = Math.min(delay * 2, 200)) {
    try {
      return fs.renameSync(from, to);
    } catch (e) {
      if (platform !== 'win32' || !['EPERM', 'EACCES', 'EBUSY'].includes(e.code) || waited > 2000) throw e;
    }
    sleep(delay);
  }
}

// 先写旁边的临时文件、落盘，再改名换上去：任何时刻原来的位置上都是一个完整的文件。
// 目标是符号链接时换掉的是链接本身，不会写到它指向的地方
function writeFile(file, data, { fs, platform, mode }) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = file + TMP;
  fs.rmSync(tmp, { force: true });
  try {
    const fd = fs.openSync(tmp, 'wx', mode || 0o644);
    try {
      fs.writeFileSync(fd, data);
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
    if (mode && platform !== 'win32') fs.chmodSync(tmp, mode);
    rename(tmp, file, { fs, platform });
  } catch (e) {
    try {
      fs.rmSync(tmp, { force: true });
    } catch {}
    throw e;
  }
}

const writeJson = (file, data, opts) => writeFile(file, JSON.stringify(data, null, 2) + '\n', opts);

// 文件删掉后，把空了的上级文件夹也收掉，到 home 为止
function pruneEmptyDirs(home, rel, fs) {
  const parts = rel.split('/').slice(0, -1);
  while (parts.length) {
    try {
      fs.rmdirSync(path.join(home, ...parts));
    } catch {
      return;
    }
    parts.pop();
  }
}

// ---------- 清单 ----------
function parseManifest(file, fs) {
  const m = readJson(file, fs);
  if (!m || typeof m.version !== 'string' || !m.version) return null;
  if (!m.node || typeof m.node.version !== 'string' || typeof m.node.sha256 !== 'string') return null;
  if (!Array.isArray(m.files) || !m.files.length) return null;
  if (!m.files.every((f) => f && typeof f.path === 'string' && typeof f.sha256 === 'string')) return null;
  return m;
}

// 没有或坏了返回 null
function readManifest(bundleDir, { fs = nodeFs } = {}) {
  return bundleDir ? parseManifest(path.join(bundleDir, 'manifest.json'), fs) : null;
}

// 只认老老实实的相对路径。冒号一律不许：盘符，还有 Windows 的 a.txt:流 写法
function checkPath(rel) {
  const bad = !rel || /[\\:\0]/.test(rel) || rel.split('/').some((s) => !s || s === '.' || s === '..');
  if (bad) throw new Error(`清单里的路径不对：${JSON.stringify(rel)}`);
}

// Mac 和 Windows 的磁盘不分大小写，Windows 还会忽略名字末尾的点和空格，比较时都要算上
const pathKey = (rel) => rel.split('/').map((s) => s.replace(/[. ]+$/, '').toLowerCase()).join('/');
const isKept = (rel) => KEEP.includes(pathKey(rel).split('/')[0]);

// 中间的文件夹是符号链接（或 Windows 的目录联接）时不往里写：那会写到中控外面去
function checkParents(home, rel, fs) {
  const parts = rel.split('/').slice(0, -1);
  for (let i = 1; i <= parts.length; i++) {
    const dir = parts.slice(0, i).join('/');
    if (lstat(fs, path.join(home, dir))?.isSymbolicLink()) throw new Error(`「${dir}」是一个链接，指向 Yggdrasil 外面，没有往里写`);
  }
}

function readBundled(bundleDir, f, fs) {
  const data = fs.readFileSync(path.join(bundleDir, 'code', ...f.path.split('/')));
  if (sha256(data) !== f.sha256) throw new Error(`软件里的「${f.path}」和清单对不上，可能没下载完整`);
  return data;
}

// ---------- 版本 ----------
function compareVersions(a, b) {
  const nums = (v) => String(v || '').replace(/^v/i, '').split('.').map((s) => parseInt(s, 10) || 0);
  const [x, y] = [nums(a), nums(b)];
  for (let i = 0; i < Math.max(x.length, y.length); i++) {
    const d = (x[i] || 0) - (y[i] || 0);
    if (d) return d < 0 ? -1 : 1;
  }
  return 0;
}

// 电脑上那份中控的版本，读不出来是空字符串（按最旧算）
function homeVersion(home, { fs = nodeFs } = {}) {
  try {
    return fs.readFileSync(path.join(home, 'app', 'server.mjs'), 'utf8').match(/^export const ZK_VERSION = '([^']*)'/m)?.[1] || '';
  } catch {
    return '';
  }
}

function pidAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return e.code === 'EPERM';
  }
}

// 有派出去的活正在跑：运行器会随时读 lib/ 里的文件，这时候不能换
function hasRunningJob(home, { fs, alive }) {
  const dir = path.join(home, 'state', 'jobs');
  let names;
  try {
    names = fs.readdirSync(dir);
  } catch {
    return false;
  }
  return names.some((name) => {
    if (!name.endsWith('.json')) return false;
    const job = readJson(path.join(dir, name), fs);
    return job?.status === 'running' && Number.isInteger(job.pid) && job.pid > 0 && alive(job.pid);
  });
}

// none：软件里没带代码；git：用 git 装的，不碰；same / older：不用换；busy：该换，但有活在跑；newer：该换
function updateState({ bundleDir, home, fs = nodeFs, alive = pidAlive }) {
  const manifest = readManifest(bundleDir, { fs });
  if (!manifest) return 'none';
  if (lstat(fs, path.join(home, '.git'))) return 'git';
  const diff = compareVersions(manifest.version, homeVersion(home, { fs }));
  if (diff === 0) return 'same';
  if (diff < 0) return 'older';
  return hasRunningJob(home, { fs, alive }) ? 'busy' : 'newer';
}

// ---------- 第一次放置 ----------
// 先在旁边的临时文件夹里放齐，再整个改名过去：中途失败或被杀掉，home 都不会是半份
function placeCode({ bundleDir, home, fs = nodeFs, platform = process.platform }) {
  const manifest = readManifest(bundleDir, { fs });
  if (!manifest) throw new Error('软件里没带 Yggdrasil 的代码，或者清单坏了');
  for (const f of manifest.files) checkPath(f.path);

  const st = lstat(fs, home);
  if (st && !st.isDirectory()) throw new Error(`${home} 已经存在，而且不是文件夹，没有动它`);
  if (st && fs.readdirSync(home).some((name) => name !== '.DS_Store')) throw new Error(`${home} 里已经有东西了，没有覆盖`);

  const parent = path.dirname(home);
  const staging = home + TMP;
  const rules = path.join(parent, 'CLAUDE.md');
  const hadParent = !!lstat(fs, parent);
  const opts = { fs, platform };
  let placed = false;
  let wroteRules = false;
  try {
    fs.rmSync(staging, { recursive: true, force: true });
    for (const f of manifest.files) {
      // config.json 是出厂设置，第一次要放；其余 KEEP 里的都是用户自己的，清单里不该有
      if (isKept(f.path) && pathKey(f.path) !== 'config.json') continue;
      writeFile(path.join(staging, ...f.path.split('/')), readBundled(bundleDir, f, fs), { ...opts, mode: f.exec ? 0o755 : 0o644 });
    }
    writeJson(manifestFile(staging), manifest, opts);
    const rulesText = fs.readFileSync(path.join(staging, 'templates', '主控规则.md'));

    if (st) {
      fs.rmSync(path.join(home, '.DS_Store'), { force: true });
      fs.rmdirSync(home);
    }
    rename(staging, home, opts);
    placed = true;
    if (!lstat(fs, rules)) {
      writeFile(rules, rulesText, opts);
      wroteRules = true;
    }
  } catch (e) {
    // 只清自己刚放的
    for (const dir of placed ? [staging, home] : [staging]) {
      try {
        fs.rmSync(dir, { recursive: true, force: true });
      } catch {}
    }
    if (!hadParent) {
      try {
        fs.rmdirSync(parent);
      } catch {}
    }
    throw e;
  }
  return { version: manifest.version, files: manifest.files.length, wroteRules };
}

// ---------- 自带的 Node ----------
// 换 Node 时改了名、当时还在用的旧程序，下次打开顺手清掉（还在用的删不掉，留到再下次）
function cleanOldNode(home, { fs = nodeFs } = {}) {
  let names = [];
  try {
    names = fs.readdirSync(runtimeDir(home));
  } catch {}
  for (const name of names) {
    if (!/^node\.old-.*\.exe$/.test(name)) continue;
    try {
      fs.rmSync(path.join(runtimeDir(home), name), { force: true });
    } catch {}
  }
}

// 第一次放置时放好了代码、还没放 Node 就被关掉的，下次打开要补上
function nodeMissing(home, { fs = nodeFs, platform = process.platform } = {}) {
  return !!lstat(fs, manifestFile(home)) && !lstat(fs, path.join(runtimeDir(home), nodeName(platform)));
}

// 真的跑一次 --version，跑不起来或超时就报错
function runNode(file, timeoutMs) {
  return new Promise((resolve, reject) => {
    execFile(file, ['--version'], { timeout: timeoutMs, killSignal: 'SIGKILL', windowsHide: true }, (e) => (e ? reject(e) : resolve()));
  });
}

// 解出 runtime/node，试跑过才换上。已有同版本或更新的版本就跳过，不再试跑。返回 { changed, version }
async function ensureNode({ bundleDir, home, fs = nodeFs, platform = process.platform, now = Date.now, tryNode = runNode, timeoutMs = 30000 }) {
  const manifest = readManifest(bundleDir, { fs });
  if (!manifest) throw new Error('软件里没带 Node，或者清单坏了');
  const dir = runtimeDir(home);
  if (lstat(fs, dir)?.isSymbolicLink()) throw new Error('「runtime」是一个链接，指向 Yggdrasil 外面，没有往里写');
  cleanOldNode(home, { fs });
  const target = path.join(dir, nodeName(platform));
  const have = lstat(fs, target) ? readJson(nodeInfoFile(home), fs)?.version : null;
  if (have && compareVersions(have, manifest.node.version) >= 0) return { changed: false, version: have };

  fs.mkdirSync(dir, { recursive: true });
  const tmp = path.join(dir, 'node' + TMP + (platform === 'win32' ? '.exe' : '')); // Windows 上不以 .exe 结尾跑不了
  let old = null;
  try {
    fs.rmSync(tmp, { force: true });
    const hash = createHash('sha256');
    const tap = new Transform({
      transform(chunk, _enc, done) {
        hash.update(chunk);
        done(null, chunk);
      },
    });
    await pipeline(fs.createReadStream(path.join(bundleDir, 'node.gz')), zlib.createGunzip(), tap, fs.createWriteStream(tmp, { flags: 'wx' }));
    if (hash.digest('hex') !== manifest.node.sha256) throw new Error('软件里带的 Node 和清单对不上，可能没下载完整');
    const fd = fs.openSync(tmp, 'r+');
    try {
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
    if (platform !== 'win32') fs.chmodSync(tmp, 0o755);
    try {
      await tryNode(tmp, timeoutMs);
    } catch (e) {
      throw new Error('自带的 Node 在这台电脑上跑不起来，可能是系统太旧', { cause: e });
    }
    // Windows 上正在用的 exe 不能覆盖，但可以改名
    if (platform === 'win32' && lstat(fs, target)) {
      old = path.join(dir, `node.old-${now()}.exe`);
      rename(target, old, { fs, platform });
    }
    rename(tmp, target, { fs, platform });
    old = null;
    writeJson(nodeInfoFile(home), manifest.node, { fs, platform });
  } catch (e) {
    // 新的没换上，把旧的名字改回来，钩子和后台还要用它
    if (old) {
      try {
        rename(old, target, { fs, platform });
      } catch {}
    }
    try {
      fs.rmSync(tmp, { force: true });
    } catch {}
    throw e;
  }
  return { changed: true, version: manifest.node.version };
}

// ---------- 升级 ----------
function stamp(ms) {
  const d = new Date(ms);
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}

// 算出要写哪些、要删哪些、用户换过的要留哪些。只读，不动任何文件
function planUpdate({ bundleDir, home, next, prev, fs, platform }) {
  const old = new Map((prev?.files || []).map((f) => [pathKey(f.path), f]));
  const names = new Set(next.files.map((f) => pathKey(f.path)));
  const plan = { write: [], remove: [], kept: [] };
  for (const f of next.files) {
    if (isKept(f.path)) continue;
    checkParents(home, f.path, fs);
    const file = path.join(home, ...f.path.split('/'));
    const st = lstat(fs, file);
    if (st && !st.isFile() && !st.isSymbolicLink()) throw new Error(`「${f.path}」应该是文件，电脑上却是文件夹`);
    const cur = st?.isFile() ? sha256(fs.readFileSync(file)) : null;
    // 头像图片：和上次放的不一样，就是用户换过；没有上次的清单，和新的不一样就当用户换过。
    // avatars/ 里的 library.json、提示词.md 不是图片，按普通代码更新
    if (st && AVATAR.test(pathKey(f.path))) {
      const was = old.get(pathKey(f.path));
      if (cur !== (was ? was.sha256 : f.sha256)) {
        plan.kept.push(f.path);
        continue;
      }
    }
    const execOk = platform === 'win32' || !f.exec || !st || !!(st.mode & 0o100);
    if (cur === f.sha256 && execOk) continue;
    readBundled(bundleDir, f, fs); // 软件里的文件有问题，动手之前就发现
    plan.write.push(f);
  }
  for (const f of prev?.files || []) {
    if (names.has(pathKey(f.path)) || isKept(f.path)) continue;
    checkParents(home, f.path, fs);
    const file = path.join(home, ...f.path.split('/'));
    if (!lstat(fs, file)?.isFile()) continue;
    if (sha256(fs.readFileSync(file)) === f.sha256) plan.remove.push(f.path);
    else plan.kept.push(f.path);
  }
  return plan;
}

// 把要换、要删的都抄一份。restore.json 里 complete 为 true 才算备份好了，还原也只认它
function makeBackup({ home, plan, from, to, now, fs, platform }) {
  const base = `${(from || '未知').replace(/[^\p{L}\p{N}._-]/gu, '_')}-${stamp(now())}`;
  let name = base;
  for (let i = 2; lstat(fs, path.join(backupRoot(home), name)); i++) name = `${base}-${i}`;
  const dir = path.join(backupRoot(home), name);
  const opts = { fs, platform };
  const info = { by: 'zhongkong', at: now(), from, to, complete: false, manifest: false, saved: [], added: [] };
  writeJson(path.join(dir, 'restore.json'), info, opts);
  for (const rel of [...plan.write.map((f) => f.path), ...plan.remove]) {
    const file = path.join(home, ...rel.split('/'));
    const st = lstat(fs, file);
    if (!st) {
      info.added.push(rel);
    } else if (st.isSymbolicLink()) {
      info.saved.push({ path: rel, link: fs.readlinkSync(file) });
    } else {
      writeFile(path.join(dir, 'files', ...rel.split('/')), fs.readFileSync(file), opts);
      info.saved.push({ path: rel, mode: st.mode & 0o777 });
    }
  }
  if (lstat(fs, manifestFile(home))) {
    writeFile(path.join(dir, 'bundle-manifest.json'), fs.readFileSync(manifestFile(home)), opts);
    info.manifest = true;
  }
  info.complete = true;
  writeJson(path.join(dir, 'restore.json'), info, opts);
  return { name, dir };
}

// 从备份还原。做到一半再被打断也没关系，重做一遍结果一样
function restoreBackup({ home, name, fs, platform }) {
  const dir = path.join(backupRoot(home), name);
  const info = readJson(path.join(dir, 'restore.json'), fs);
  if (!info?.complete || !Array.isArray(info.saved) || !Array.isArray(info.added)) throw new Error(`备份 ${dir} 不完整`);
  const opts = { fs, platform };
  for (const rel of [...info.added, ...info.saved.map((s) => s.path)]) {
    checkPath(rel);
    if (isKept(rel)) throw new Error(`备份里不该有「${rel}」`);
    checkParents(home, rel, fs);
    removeFile(fs, path.join(home, ...rel.split('/')) + TMP);
  }
  // 先拿掉这次新加的，再放回旧的：旧版的文件可能正好占着新版的文件夹名
  for (const rel of info.added) {
    const file = path.join(home, ...rel.split('/'));
    if (lstat(fs, file)?.isDirectory()) continue;
    removeFile(fs, file);
    pruneEmptyDirs(home, rel, fs);
  }
  for (const s of info.saved) {
    const file = path.join(home, ...s.path.split('/'));
    if (s.link !== undefined) {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.rmSync(file, { force: true });
      fs.symlinkSync(s.link, file);
    } else {
      writeFile(file, fs.readFileSync(path.join(dir, 'files', ...s.path.split('/'))), { ...opts, mode: s.mode });
    }
  }
  if (info.manifest) writeFile(manifestFile(home), fs.readFileSync(path.join(dir, 'bundle-manifest.json')), opts);
  else fs.rmSync(manifestFile(home), { force: true });
}

// 只留最近几份，而且只清自己做的（里面有 restore.json 的）。没备份完的留着也没用，不占名额
function pruneBackups(home, fs) {
  const mine = [];
  for (const name of fs.readdirSync(backupRoot(home))) {
    const dir = path.join(backupRoot(home), name);
    const info = readJson(path.join(dir, 'restore.json'), fs);
    if (info?.by !== 'zhongkong') continue;
    if (info.complete) mine.push({ name, at: Number(info.at) || 0 });
    else fs.rmSync(dir, { recursive: true, force: true });
  }
  mine.sort((a, b) => b.at - a.at || (a.name < b.name ? 1 : -1));
  for (const { name } of mine.slice(KEEP_BACKUPS)) fs.rmSync(path.join(backupRoot(home), name), { recursive: true, force: true });
}

const reasonOf = (e) => String(e?.message || e);

// 换上新代码。返回 { ok: true, from, to, kept } 或 { ok: false, from, to, reason, restored }：
// restored 为 false 说明没还原成，备份还在，下次打开 recoverUpdate 会接着还原
function updateCode({ bundleDir, home, fs = nodeFs, platform = process.platform, now = Date.now }) {
  const opts = { fs, platform };
  const from = homeVersion(home, { fs });
  const next = readManifest(bundleDir, { fs });
  const to = next?.version || '';
  if (!next) return { ok: false, from, to, reason: '软件里没带 Yggdrasil 的代码，或者清单坏了', restored: true };
  if (readJson(updateFile(home), fs)?.status === 'running') {
    return { ok: false, from, to, reason: '上次更新到一半，还没还原', restored: false };
  }

  let backup = null;
  const mark = (status, extra) =>
    writeJson(updateFile(home), { status, backup: backup ? `state/code-backup/${backup.name}` : null, from, to, at: now(), ...extra }, opts);
  let started = false;
  let plan;
  try {
    for (const f of next.files) checkPath(f.path);
    // 上次的清单坏了就当没有：不删旧文件，头像按「没有清单」的办法留
    let prev = parseManifest(manifestFile(home), fs);
    try {
      for (const f of prev?.files || []) checkPath(f.path);
    } catch {
      prev = null;
    }
    plan = planUpdate({ bundleDir, home, next, prev, fs, platform });
    backup = makeBackup({ home, plan, from, to, now, fs, platform });
    mark('running');
    started = true;

    for (const rel of plan.remove) {
      fs.rmSync(path.join(home, ...rel.split('/')), { force: true });
      pruneEmptyDirs(home, rel, fs);
    }
    const fileOf = (f) => path.join(home, ...f.path.split('/'));
    for (const f of plan.write) writeFile(fileOf(f), readBundled(bundleDir, f, fs), { ...opts, mode: f.exec ? 0o755 : 0o644 });
    for (const f of plan.write) {
      if (sha256(fs.readFileSync(fileOf(f))) !== f.sha256) throw new Error(`「${f.path}」写好以后核对不上`);
    }
    writeJson(manifestFile(home), next, opts);
    mark('done');
  } catch (e) {
    const reason = reasonOf(e);
    if (started) {
      try {
        restoreBackup({ home, name: backup.name, fs, platform });
      } catch (e2) {
        return { ok: false, from, to, reason: `${reason}；还原旧版也没成功：${reasonOf(e2)}`, restored: false };
      }
    }
    try {
      mark('failed', { reason });
      pruneBackups(home, fs);
    } catch {}
    return { ok: false, from, to, reason, restored: true };
  }
  try {
    pruneBackups(home, fs);
  } catch {}
  return { ok: true, from, to, kept: plan.kept };
}

// 打开软件时先跑：上次换到一半断电或被杀，从备份还原成旧版。
// 返回 { recovered, from, to }；还原不了时多一个 reason，状态保持 running，下次再试
function recoverUpdate(home, { fs = nodeFs, platform = process.platform, now = Date.now } = {}) {
  const st = readJson(updateFile(home), fs);
  if (st?.status !== 'running') return { recovered: false };
  const { from, to } = st;
  try {
    // 只用文件夹名，不信里面写的位置
    const name = path.posix.basename(String(st.backup || ''));
    if (!name || name === '.' || name === '..' || /[\\:]/.test(name)) throw new Error('更新记录里没写备份在哪');
    restoreBackup({ home, name, fs, platform });
    writeJson(updateFile(home), { ...st, status: 'failed', at: now(), reason: '上次更新到一半被打断，已还原成旧版' }, { fs, platform });
  } catch (e) {
    return { recovered: false, from, to, reason: reasonOf(e) };
  }
  return { recovered: true, from, to };
}

module.exports = {
  KEEP,
  readManifest,
  compareVersions,
  homeVersion,
  updateState,
  placeCode,
  cleanOldNode,
  nodeMissing,
  ensureNode,
  updateCode,
  recoverUpdate,
};
