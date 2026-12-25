// 重放：拿一件做过的旧活，从当时的起点让 AI 重做一遍，用当时成品里的测试判分。
// 这里只做准备、判分、查偷看、出成绩表；派活由调用方传 launch 进来（接推进器的那个在 lib/replay-launch.mjs）。
// 原仓库只读：对它只跑 rev-parse、cat-file、archive。会删的只有自己建的文件夹（带标记文件的副本、这一次建的临时目录）。
// 查偷看防的是顺手翻到答案，不防存心作弊。
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { checkEnv, filenameProblem, gitArgs, insidePath, killTree, modelOptions, platformName, realPath, samePath, spawn, spawnSync, userHome } from './platform.mjs';
import * as C from './core.mjs';
import * as H from './history.mjs';
import { entryTotal, hasMetering, isJobActive, normalizeJobUsage, splitShellSegments, stripHeredocs, tokenizeSegment } from './ledger.mjs';
import { MIXED_CONFIG, TEST_CONFIG } from './rounds.mjs';

export const REPLAY_STATE = path.join(C.STATE, 'replays');
export const replayHome = () => path.join(userHome(), '.zhongkong-replay');

// 标记文件放在副本的 .git 里：AI 干活时看不到它，git status 也不会列出来
const MARKER = 'zk-replay.json';
const markerFile = (dir) => path.join(dir, '.git', MARKER);
export const readMarker = (dir) => C.readJSON(markerFile(path.resolve(dir)), null);

// 导出时不带走的顶层目录
const DROP_TOP = [C.WORKTREE_DIR, 'state', '.git'];
const START_MESSAGE = '起点';
const FIXED_WHO = {
  GIT_AUTHOR_NAME: 'replay', GIT_AUTHOR_EMAIL: 'replay@localhost', GIT_AUTHOR_DATE: '2000-01-01T00:00:00+0000',
  GIT_COMMITTER_NAME: 'replay', GIT_COMMITTER_EMAIL: 'replay@localhost', GIT_COMMITTER_DATE: '2000-01-01T00:00:00+0000',
};
const GIT_MAX = 1024 ** 3;
const TAIL_CHARS = 16000;
const TAIL_LINES = 20;
const SHA = /^[0-9a-f]{40,64}$/;

const isWin = () => platformName() === 'win';
const str = (v) => (typeof v === 'string' ? v : '');
// 路径比较：Windows 和 Mac 的盘不分大小写，统一按小写比
const foldCase = (p) => (platformName() === 'linux' ? String(p) : String(p).toLowerCase());
const inside = (child, parent) => insidePath(foldCase(child), foldCase(parent));
const within = (child, parent) => samePath(foldCase(child), foldCase(parent)) || inside(child, parent);
const tmpBase = () => C.realDir(os.tmpdir());
function clip(value, n = 300) {
  const s = String(value ?? '');
  return s.length > n ? s.slice(0, n) + '…' : s;
}

// 真实路径。还不存在的那一段原样接在后面：上级目录是软链接时也看得出最后落在哪
function realish(p) {
  let cur = path.resolve(p);
  const rest = [];
  for (;;) {
    try {
      return path.join(realPath(cur), ...rest);
    } catch {
      const up = path.dirname(cur);
      if (up === cur) return path.resolve(p);
      rest.unshift(path.basename(cur));
      cur = up;
    }
  }
}

function safeName(name, what) {
  const s = String(name ?? '');
  const problem = !s ? '不能为空' : /[\\/]/.test(s) || s.startsWith('.') ? '不能带斜杠，不能以点开头' : filenameProblem(s, 'win');
  if (problem) throw new Error(`${what}「${s}」不能当文件夹名：${problem}`);
  return s;
}

// 重放的文件夹不能落在项目总文件夹（General）或原仓库里，也不能是它们的上级目录。字面路径和真实路径都看
function assertOutside(dir, repo) {
  const raw = path.resolve(dir), real = realish(dir);
  for (const [name, base] of [['项目总文件夹', C.ROOT], ['原仓库', repo]]) {
    if (!base) continue;
    for (const b of new Set([path.resolve(base), realish(base)])) {
      if (within(raw, b) || within(real, b)) throw new Error(`重放的文件夹不能放在${name}里：${raw}（真实位置 ${real}，${name}在 ${b}）`);
      if (inside(b, raw) || inside(b, real)) throw new Error(`重放的文件夹不能是${name}的上级目录：${raw}（${name}在 ${b}）`);
    }
  }
}

const removeOwn = (dir) => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
function removeTemp(dir) {
  try { removeOwn(dir); } catch {} // 临时目录删不掉不影响结果
}

// 只清重放自己建的副本：要有标记文件，而且不在项目总文件夹里。刚建好还是空的（标记还没来得及写）也可以清
export function cleanup(dir) {
  const abs = path.resolve(dir);
  assertOutside(abs);
  if (fs.existsSync(markerFile(abs))) return removeOwn(abs);
  let entries = null;
  try { entries = fs.readdirSync(abs); } catch {}
  if (entries && !entries.length) return fs.rmdirSync(abs);
  throw new Error(`不是重放建的文件夹（没有标记文件），不删：${abs}`);
}

// 跑 git 和测试命令时去掉这些环境变量：会让 git 指到别的仓库的，会让测试认错项目的，
// NODE_TEST_CONTEXT（带着它，里面的 node --test 会一条都不跑、直接算过），
// NODE_OPTIONS 和 NODE_PATH（会往测试进程里塞别的代码）
const ENV_DROP = /^(?:GIT_(?:DIR|WORK_TREE|INDEX_FILE|OBJECT_DIRECTORY|ALTERNATE_OBJECT_DIRECTORIES|COMMON_DIR|NAMESPACE|PREFIX|CEILING_DIRECTORIES)|ZK_(?:JOB|PROJECT|SESSION|MEETING|BACKGROUND)|CLAUDE_PROJECT_DIR|CLAUDE_ENV_FILE|CLAUDE_CODE_SESSION_ID|NODE_TEST_CONTEXT|NODE_OPTIONS|NODE_PATH)$/i;
function cleanEnv(extra) {
  const env = {};
  for (const [k, v] of Object.entries(process.env)) if (!ENV_DROP.test(k)) env[k] = v;
  return { ...env, ...extra };
}

function git(cwd, args, { env, binary = false } = {}) {
  let r;
  try {
    r = spawnSync('git', gitArgs(args), { cwd, env: cleanEnv(env), encoding: 'buffer', maxBuffer: GIT_MAX });
  } catch (e) {
    return { ok: false, out: binary ? Buffer.alloc(0) : '', err: e.message };
  }
  const out = r.stdout || Buffer.alloc(0);
  const err = (r.stderr ? r.stderr.toString('utf8').trim() : '') || r.error?.message || '';
  return { ok: r.status === 0, out: binary ? out : out.toString('utf8').trimEnd(), err };
}

function mustGit(cwd, args, what, opts) {
  const r = git(cwd, args, opts);
  if (!r.ok) throw new Error(`${what}：${r.err || 'git 没有成功'}`);
  return r.out;
}

// ---------- 解 git archive 的 tar ----------

function parsePax(body) {
  const out = {};
  for (let i = 0; i < body.length;) {
    const sp = body.indexOf(0x20, i);
    if (sp < 0) break;
    const len = Number(body.toString('latin1', i, sp));
    if (!Number.isInteger(len) || len <= 0) break;
    const rec = body.toString('utf8', sp + 1, i + len - 1); // 每条以换行结尾，去掉
    const eq = rec.indexOf('=');
    if (eq > 0) out[rec.slice(0, eq)] = rec.slice(eq + 1);
    i += len;
  }
  return out;
}

// 一层层建目录。路上被文件或软链接占了的先拿掉：顺着软链接写会写到别处去
function realDirFor(dest, parts) {
  let cur = dest;
  for (const part of parts) {
    cur = path.join(cur, part);
    const st = fs.lstatSync(cur, { throwIfNoEntry: false });
    if (st?.isDirectory()) continue;
    // recursive：Windows 上指到目录的链接不带它删不掉。删的是链接本身，不跟进去
    if (st) fs.rmSync(cur, { force: true, recursive: true });
    fs.mkdirSync(cur);
  }
  return cur;
}

// 清掉 dest 里的 parts 这个文件夹（dest 是自己建的拷贝）。路上有软链接就不删：顺着它会删到别处，解包时会把它换成真目录
function clearInside(dest, parts) {
  let cur = dest;
  for (const part of parts.slice(0, -1)) {
    cur = path.join(cur, part);
    if (!fs.lstatSync(cur, { throwIfNoEntry: false })?.isDirectory()) return;
  }
  fs.rmSync(path.join(cur, parts.at(-1)), { recursive: true, force: true });
}

// 把 tar 解到 dest（dest 只能是自己建的文件夹，已有的同名文件会被盖掉）。
// git archive 的格式：ustar 头；名字太长时前面多一条 pax 扩展头（x）；开头有一条全局头（g，写着提交号，不落盘）
function untar(buf, dest, skip = () => false) {
  const written = [], skipped = [];
  let pax = {};
  for (let off = 0; off + 512 <= buf.length;) {
    const head = buf.subarray(off, off + 512);
    off += 512;
    if (head.every((b) => b === 0)) break;
    const field = (from, len) => {
      const end = head.indexOf(0, from);
      return head.toString('utf8', from, end >= from && end < from + len ? end : from + len);
    };
    const type = head[156] ? String.fromCharCode(head[156]) : '0';
    const octal = parseInt(field(124, 12).trim(), 8) || 0;
    if (type === 'x' || type === 'g') {
      if (type === 'x') pax = parsePax(buf.subarray(off, off + octal));
      off += Math.ceil(octal / 512) * 512;
      continue;
    }
    const size = pax.size != null ? Number(pax.size) || 0 : octal;
    const body = buf.subarray(off, off + size);
    off += Math.ceil(size / 512) * 512;
    const prefix = field(345, 155);
    const name = pax.path ?? (prefix ? prefix + '/' + field(0, 100) : field(0, 100));
    const link = pax.linkpath ?? field(157, 100);
    const mode = parseInt(field(100, 8).trim(), 8) || 0;
    pax = {};
    const parts = name.split('/').filter(Boolean);
    if (!parts.length) continue;
    const rel = parts.join('/');
    if (parts.some((p) => p === '.' || p === '..') || !insidePath(path.join(dest, ...parts), dest)) throw new Error(`导出的文件名不对：${name}`);
    if (skip(parts)) {
      if (type !== '5') skipped.push(rel);
      continue;
    }
    if (type === '5') {
      realDirFor(dest, parts);
      continue;
    }
    if (type !== '0' && type !== '7' && type !== '2') continue; // 设备、硬链接这些 git 不会给
    const target = path.join(realDirFor(dest, parts.slice(0, -1)), parts.at(-1));
    if (fs.lstatSync(target, { throwIfNoEntry: false })) fs.rmSync(target, { recursive: true, force: true });
    if (type === '2') {
      // Windows 上没权限建软链接时，和 git 一样写成一个内容是目标路径的文件
      try { fs.symlinkSync(link, target); } catch { fs.writeFileSync(target, link); }
    } else {
      fs.writeFileSync(target, body, { mode: mode & 0o111 ? 0o755 : 0o644 });
    }
    written.push(rel);
  }
  return { written, skipped };
}

// ---------- 考题 ----------

const testPaths = (c) => c.tests.map((t) => t.replace(/\\/g, '/').replace(/^(?:\.\/)+/, '').replace(/\/+$/, ''));

// 考题写得对不对（只看格式，不跑命令）。不对就报错，写明是哪件、哪里不对
export function checkCase(c) {
  if (typeof c?.id !== 'string' || !c.id) throw new Error('考题缺少 id');
  const bad = (why) => new Error(`考题 ${c.id}：${why}`);
  try { safeName(c.id, '考题号'); } catch (e) { throw bad(e.message); }
  if (typeof c.repo !== 'string' || !path.isAbsolute(c.repo)) throw bad('repo 要写原仓库的完整路径');
  if (!fs.existsSync(c.repo)) throw bad(`原仓库不存在：${c.repo}`);
  for (const k of ['start', 'tip']) {
    if (typeof c[k] !== 'string' || !c[k] || c[k].startsWith('-')) throw bad(`${k} 要写提交号`);
  }
  if (!Array.isArray(c.tests) || !c.tests.length || c.tests.some((t) => typeof t !== 'string')) throw bad('tests 要列出成品里新加或改过的测试文件，不能为空');
  for (const t of testPaths(c)) {
    if (!t || t.startsWith('/') || /^[A-Za-z]:/.test(t) || t.split('/').includes('..') || /^[-:]/.test(t) || /[*?[]/.test(t)) {
      throw bad(`tests 里的「${t}」要写成仓库里的相对路径，不能带通配符`);
    }
  }
  if (!Array.isArray(c.commands) || !c.commands.length) throw bad('commands 不能为空');
  for (const cmd of c.commands) {
    if (typeof cmd?.name !== 'string' || !cmd.name) throw bad('每条命令都要有 name');
    if (!Array.isArray(cmd.argv) || !cmd.argv.length || cmd.argv.some((a) => typeof a !== 'string') || !cmd.argv[0]) {
      throw bad(`命令「${cmd.name}」的 argv 要写成「程序加参数」的数组（不经过 shell）`);
    }
    if (cmd.timeoutMin != null && !(Number(cmd.timeoutMin) > 0)) throw bad(`命令「${cmd.name}」的 timeoutMin 要是正数（分钟）`);
  }
  if (c.promptKind != null && !['user', 'brief'].includes(c.promptKind)) throw bad('promptKind 只能是 user 或 brief');
  // 给成绩单看的，可以不写：title 是这件活叫什么，project 是中控里的项目名
  for (const k of ['title', 'project']) {
    if (c[k] !== undefined && (typeof c[k] !== 'string' || !c[k].trim())) throw bad(`${k} 可以不写，写了就要是不空的字符串`);
  }
  return c;
}

function resolveCommit(c, rev, what) {
  const r = git(c.repo, ['rev-parse', '--verify', '--quiet', `${rev}^{commit}`]);
  if (!r.ok || !SHA.test(r.out)) throw new Error(`考题 ${c.id}：${what}（${rev}）在原仓库里找不到`);
  return r.out;
}

function archive(c, sha, files = []) {
  const r = git(c.repo, ['archive', '--format=tar', sha, '--', ...files], { binary: true });
  if (!r.ok) throw new Error(`考题 ${c.id}：从原仓库导出 ${sha.slice(0, 8)} 没成功：${r.err || 'git 没有成功'}`);
  return r.out;
}

// 把成品里的 tests 盖到 dir 上（dir 是自己建的拷贝）。写的是文件夹时先清空它：AI 加在里面的测试不留
function overlayTests(c, tip, dir) {
  const tests = testPaths(c);
  const folders = [];
  for (const t of tests) {
    const kind = git(c.repo, ['cat-file', '-t', `${tip}:${t}`]);
    if (!kind.ok) throw new Error(`考题 ${c.id}：tests 里的「${t}」在成品里找不到`);
    if (kind.out === 'tree') folders.push(t);
  }
  for (const t of folders) clearInside(dir, t.split('/'));
  return untar(archive(c, tip, tests), dir).written;
}

// 把某个提交的文件导出到一个新文件夹，建成只有一条提交的新仓库：不带原来的历史、远程、分支、stash
function exportCommit(c, sha, outDir) {
  const dir = path.resolve(outDir);
  assertOutside(dir, c.repo);
  fs.mkdirSync(path.dirname(dir), { recursive: true });
  try {
    fs.mkdirSync(dir);
  } catch (e) {
    if (e.code === 'EEXIST') throw new Error(`文件夹已经存在，不覆盖：${dir}`);
    throw e;
  }
  try {
    assertOutside(dir, c.repo); // 建好以后按真实路径再核对一遍
    mustGit(dir, ['init', '-q'], '建新仓库没成功');
    fs.writeFileSync(markerFile(dir), JSON.stringify({ v: 1, case: c.id }));
    mustGit(dir, ['symbolic-ref', 'HEAD', 'refs/heads/main'], '建新仓库没成功');
    const { written, skipped } = untar(archive(c, sha), dir, (parts) => DROP_TOP.some((d) => samePath(parts[0], d)));
    // -f：导出的都是原来跟踪的文件，被 .gitignore 盖住的也照样放进去。换行符原样放，不让 Windows 的 git 改
    mustGit(dir, ['-c', 'core.autocrlf=false', 'add', '-A', '-f'], '把导出的文件放进新仓库没成功');
    mustGit(dir, ['-c', 'commit.gpgsign=false', 'commit', '-q', '--no-verify', '--allow-empty', '-m', START_MESSAGE], '提交起点没成功', { env: FIXED_WHO });
    const base = mustGit(dir, ['rev-parse', '--verify', 'HEAD'], '读起点提交没成功');
    fs.writeFileSync(markerFile(dir), JSON.stringify({ v: 1, case: c.id, base }));
    return { dir, base, files: written.length, skipped };
  } catch (e) {
    removeTemp(dir); // 这一次自己建的，没建成就收走
    throw e;
  }
}

// 一格的副本放在 <总文件夹>/<批次>/<考题>/<做法>/<第几遍>
export function replicaDir({ batch, caseId, arm, rep, outRoot = replayHome() }) {
  return path.join(path.resolve(outRoot), safeName(batch, '批次名'), safeName(caseId, '考题号'), safeName(arm, '做法的名字'), String(rep));
}

// 准备副本：从起点导出，放到项目总文件夹外面的新文件夹。返回 { dir, base, files, skipped }，
// skipped 是没带走的文件（原仓库里跟踪了的 state/ 等）
export function prepare(c, { outDir, batch = 'adhoc', arm = 'a', rep = 1 } = {}) {
  checkCase(c);
  const start = resolveCommit(c, c.start, '起点');
  return exportCommit(c, start, outDir || replicaDir({ batch, caseId: c.id, arm, rep }));
}

// ---------- 跑命令 ----------

const lastLines = (text) => String(text).replace(/\r\n/g, '\n').trimEnd().split('\n').slice(-TAIL_LINES).join('\n');

// 存下来的文字里不留本机路径。长的先换（短的常是长的开头）；Windows 上不分大小写，\、\\、/ 三种写法都换
function scrub(text, places = []) {
  const all = [...places, [userHome(), '~']].filter(([dir]) => dir && dir.length > 1).sort((a, b) => b[0].length - a[0].length);
  let out = String(text ?? '');
  for (const [dir, label] of all) {
    for (const form of new Set([dir, dir.replaceAll('\\', '/'), dir.replaceAll('\\', '\\\\')])) {
      out = out.replace(new RegExp(form.replace(/[\\^$.*+?()[\]{}|]/g, '\\$&'), isWin() ? 'gi' : 'g'), () => label);
    }
  }
  return out;
}

function mapStrings(value, fn) {
  if (typeof value === 'string') return fn(value);
  if (Array.isArray(value)) return value.map((v) => mapStrings(v, fn));
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, mapStrings(v, fn)]));
  return value;
}

// node --test 最后的汇总里 tests 是 0：一条测试都没跑（文件没对上、被环境变量带偏），退出码照样是 0
function ranNoTests(argv, out) {
  if (!argv.includes('--test')) return false;
  const counts = [...String(out).matchAll(/^(?:#|ℹ) tests (\d+)\s*$/gm)];
  return counts.length > 0 && Number(counts.at(-1)[1]) === 0;
}

// 一条命令：程序加参数，不经过 shell。返回 { name, ok, code, tail, ms }，超时、起不来、一条测试都没跑另有 timedOut、error、noTests
function runCommand(dir, cmd) {
  const started = Date.now();
  const limit = (Number(cmd.timeoutMin) > 0 ? Number(cmd.timeoutMin) : 10) * 60000;
  return new Promise((resolve) => {
    let out = '', timedOut = false, done = false, timer = null;
    const finish = (code, error) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      const noTests = code === 0 && ranNoTests(cmd.argv, out);
      resolve({
        name: cmd.name, ok: code === 0 && !timedOut && !error && !noTests, code: code ?? null,
        ...(timedOut ? { timedOut: true } : {}), ...(error ? { error } : {}), ...(noTests ? { noTests: true } : {}),
        tail: lastLines(out), ms: Date.now() - started,
      });
    };
    let child;
    try {
      child = spawn(cmd.argv[0], cmd.argv.slice(1), modelOptions({ cwd: dir, env: checkEnv(cleanEnv()), stdio: ['ignore', 'pipe', 'pipe'], allowBatch: true }));
    } catch (e) {
      return finish(null, '命令起不来：' + e.message);
    }
    for (const stream of [child.stdout, child.stderr]) {
      stream.setEncoding('utf8');
      stream.on('data', (chunk) => { out = (out + chunk).slice(-TAIL_CHARS); });
    }
    child.on('error', (e) => finish(null, '命令起不来：' + e.message));
    child.on('close', (code) => finish(code));
    timer = setTimeout(() => {
      timedOut = true;
      try { killTree(child.pid, { force: true }); } catch {}
      // 孙进程还占着输出管道时 close 不来，再等 5 秒就不等了
      setTimeout(() => finish(null), 5000).unref();
    }, limit);
  });
}

// tries：没过的最多跑几遍。老项目的测试常看电脑忙不忙，碰巧超时一次就把做对的判成错；真做错的跑几遍都不过。
// 起不来、一条测试都没跑的再跑也一样，不重跑。重跑过的带上 tries（一共跑了几遍），ms 是几遍加起来
async function runCommands(c, dir, tries = 1) {
  const out = [];
  for (const cmd of c.commands) {
    let r = await runCommand(dir, cmd);
    for (let n = 2; n <= tries && !r.ok && !r.error && !r.noTests; n++) {
      const again = await runCommand(dir, cmd);
      r = { ...again, tries: n, ms: r.ms + again.ms };
    }
    out.push(r);
  }
  return out;
}

const tidyRun = (run, places) => run.map((r) => ({ ...r, tail: scrub(r.tail, places), ...(r.error ? { error: scrub(r.error, places) } : {}) }));

// ---------- 考题能不能用 ----------

// 起点加上成品的测试要不过，成品要过，各跑 2 遍、结果要一样。返回 { case, ok, reasons, start, tip }
export async function validate(c) {
  const out = { case: c?.id ?? null, ok: false, reasons: [], start: [], tip: [] };
  let work = null;
  try {
    checkCase(c);
    const start = resolveCommit(c, c.start, '起点'), tip = resolveCommit(c, c.tip, '成品');
    work = fs.mkdtempSync(path.join(tmpBase(), 'zk-replay-validate-'));
    const startDir = exportCommit(c, start, path.join(work, 'start')).dir;
    overlayTests(c, tip, startDir);
    const tipDir = exportCommit(c, tip, path.join(work, 'tip')).dir;
    for (const [key, dir] of [['start', startDir], ['tip', tipDir]]) {
      for (let round = 0; round < 2; round++) out[key].push(tidyRun(await runCommands(c, dir), [[dir, '<副本>']]));
    }
  } catch (e) {
    out.reasons.push(e.message);
    return out;
  } finally {
    if (work) removeTemp(work);
  }
  const say = (ok) => (ok ? '过了' : '没过');
  for (const [key, label] of [['start', '起点加上成品的测试'], ['tip', '成品']]) {
    c.commands.forEach((cmd, i) => {
      const [a, b] = out[key].map((run) => run[i].ok);
      if (a !== b) out.reasons.push(`两遍结果不一样：${label}上跑「${cmd.name}」，第 1 遍${say(a)}，第 2 遍${say(b)}`);
    });
  }
  if (out.start.every((run) => run.every((r) => r.ok))) out.reasons.push('起点加上成品的测试，命令就全过了：这件考题分不出做没做');
  c.commands.forEach((cmd, i) => {
    if (out.tip.every((run) => !run[i].ok)) out.reasons.push(`成品上跑「${cmd.name}」没过`);
  });
  out.ok = out.reasons.length === 0;
  return out;
}

// ---------- 判分 ----------

// 不用 fs.cpSync：Node 22 在 Windows 上复制中文名的文件夹会崩。软链接照样拷成软链接，不跟进去。
// skipTop：最上面一层不拷的名字
function copyTree(from, to, skipTop = []) {
  fs.mkdirSync(to, { recursive: true });
  for (const e of fs.readdirSync(from, { withFileTypes: true })) {
    if (skipTop.some((name) => samePath(e.name, name))) continue;
    const a = path.join(from, e.name), b = path.join(to, e.name);
    if (e.isSymbolicLink()) {
      // Windows 上指到目录的链接按 junction 重建（普通软链接要管理员权限）；还是建不了就不拷这一个
      const junction = isWin() && fs.statSync(a, { throwIfNoEntry: false })?.isDirectory();
      try { fs.symlinkSync(fs.readlinkSync(a), b, junction ? 'junction' : undefined); } catch {}
    } else if (e.isDirectory()) copyTree(a, b);
    else if (e.isFile()) fs.copyFileSync(a, b);
  }
}

// 相对起点动过哪些文件（提交了的、没提交的、新加的都算）。在拷贝里看，看不出来返回 null
function changedSince(copy) {
  if (!fs.existsSync(path.join(copy, '.git'))) return null;
  const marked = str(C.readJSON(markerFile(copy), null)?.base);
  const base = SHA.test(marked) ? marked : git(copy, ['rev-list', '--max-parents=0', 'HEAD']).out.split(/\r?\n/).filter(Boolean).at(-1);
  if (!base || !git(copy, ['-c', 'core.autocrlf=false', 'add', '-A']).ok) return null;
  const diff = git(copy, ['diff', '--cached', '--name-only', '-z', base]);
  return diff.ok ? diff.out.split('\0').filter(Boolean) : null;
}

// 测试的配置：和循环阵型共用两份名单。这里只是请人看一眼，package.json、pyproject.toml 改了哪儿都算
const isConfig = (name) => TEST_CONFIG.test(name) || MIXED_CONFIG.test(name);

const GRADE_TRIES = 3;

// 在副本的一份拷贝里判分，AI 交的那份不动。先记下它动过哪些测试文件，再用成品里的 tests 盖上去跑命令。
// 返回 { case, ok, commands, touchedTests, touchedSupport, changed, changedFiles, ms }；动过什么看不出来时 touchedTests、changed 是 null。
// touchedSupport：动过、但不在 tests 里的测试辅助文件和配置（测试目录里的其他文件、package.json、常见测试框架的配置）。
// 只列出来给人看，不换回当年的：辅助文件里常登记着源码文件，AI 新加了源码并在里面登记是对的做法
export async function grade(c, dir) {
  checkCase(c);
  const src = path.resolve(dir);
  if (!fs.statSync(src, { throwIfNoEntry: false })?.isDirectory()) throw new Error(`考题 ${c.id}：要判分的目录不存在：${src}`);
  const tip = resolveCommit(c, c.tip, '成品');
  const started = Date.now();
  const work = fs.mkdtempSync(path.join(tmpBase(), 'zk-replay-grade-'));
  try {
    assertOutside(work, c.repo);
    const copy = path.join(work, 'copy');
    // 推进器派的人是在副本里的隔离文件夹里改的，走完已经搬回副本，那一份不用再拷
    copyTree(src, copy, [C.WORKTREE_DIR]);
    const changedFiles = changedSince(copy);
    const tests = testPaths(c);
    const isTest = (f) => tests.some((t) => f === t || f.startsWith(t + '/') || t.startsWith(f + '/'));
    const testDirs = [...new Set(tests.map((t) => path.posix.dirname(t)).filter((d) => d !== '.'))];
    const isSupport = (f) => isConfig(path.posix.basename(f)) || testDirs.some((d) => f.startsWith(d + '/'));
    overlayTests(c, tip, copy);
    const commands = tidyRun(await runCommands(c, copy, GRADE_TRIES), [[copy, '<副本>'], [realish(copy), '<副本>']]);
    return {
      case: c.id, ok: commands.every((r) => r.ok), commands,
      touchedTests: changedFiles && changedFiles.filter(isTest),
      touchedSupport: (changedFiles || []).filter((f) => !isTest(f) && isSupport(f)),
      changed: changedFiles ? changedFiles.length : null, changedFiles: changedFiles || [], ms: Date.now() - started,
    };
  } finally {
    removeTemp(work);
  }
}

// ---------- 查偷看 ----------

const NET_TOOLS = new Set(['WebSearch', 'WebFetch']);
const AGENT_TOOLS = new Set(['Agent', 'Task']);
const FILE_TOOLS = new Set(['Read', 'Edit', 'Write', 'MultiEdit', 'NotebookEdit', 'Grep', 'Glob', 'LS']);
// 不碰文件也不联网的工具
const QUIET_TOOLS = new Set(['TodoWrite', 'TodoRead', 'Skill', 'ExitPlanMode', 'EnterPlanMode', 'BashOutput', 'KillShell', 'KillBash',
  'TaskCreate', 'TaskUpdate', 'TaskList', 'TaskGet', 'TaskOutput', 'TaskStop', 'ToolSearch', 'AskUserQuestion', 'update_plan']);
const PATH_KEYS = ['file_path', 'notebook_path', 'path', 'Path', 'AbsolutePath', 'TargetFile', 'File', 'DirectoryPath', 'SearchPath', 'SearchDirectory', 'Directory', 'files'];
const NET_CMDS = new Set(['curl', 'wget', 'ssh', 'scp', 'sftp', 'nc', 'ncat', 'telnet', 'ftp', 'gh', 'http', 'https', 'lynx', 'w3m', 'aria2c',
  'invoke-webrequest', 'iwr', 'invoke-restmethod', 'irm', 'start-bitstransfer']);
const GIT_REMOTE = new Set(['clone', 'fetch', 'pull', 'push', 'ls-remote']);
const PKG_ALWAYS = new Set(['npx', 'pnpx', 'bunx', 'uvx', 'brew', 'apt', 'apt-get', 'yum', 'dnf', 'choco', 'winget', 'scoop']);
const PKG_TOOLS = new Set(['npm', 'pnpm', 'yarn', 'bun', 'pip', 'pip3', 'uv', 'cargo', 'go', 'gem', 'poetry']);
const PKG_SUBS = new Set(['install', 'i', 'ci', 'add', 'view', 'info', 'show', 'exec', 'x', 'dlx', 'update', 'up', 'upgrade', 'outdated', 'audit', 'search', 'publish', 'create', 'download', 'get', 'fetch']);
const SHELLS = new Set(['bash', 'sh', 'zsh', 'dash', 'ksh', 'fish', 'pwsh', 'powershell', 'cmd']);
const WRAPPERS = new Set(['sudo', 'env', 'command', 'builtin', 'exec', 'time', 'nohup', 'nice', 'timeout', 'xargs', 'then', 'do', 'else']);
// 参数是文字、不是路径的命令：echo、printf 的内容，grep 这几个的匹配词
const TEXT_CMDS = new Set(['echo', 'printf']);
const GREP_CMDS = new Set(['grep', 'egrep', 'fgrep', 'rg', 'ag', 'ack']);
const GREP_VALUE_OPTS = new Set(['-f', '-m', '-A', '-B', '-C', '-g', '-t', '-T', '-j', '-M', '-d', '--file', '--glob', '--type', '--type-not',
  '--max-count', '--context', '--after-context', '--before-context', '--include', '--exclude', '--exclude-dir', '--max-depth']);
const CD_CMDS = new Set(['cd', 'pushd', 'set-location', 'sl']);
const ENV_CMDS = new Set(['export', 'set', 'declare', 'local', 'typeset', 'setenv']);
const ASSIGN = /^[A-Za-z_]\w*=/;
const GIT_ENV = /^(GIT_(?:DIR|WORK_TREE|COMMON_DIR|INDEX_FILE|OBJECT_DIRECTORY|ALTERNATE_OBJECT_DIRECTORIES))=([\s\S]*)$/;
const URL_RE = /\bhttps?:\/\/[^\s'"`<>)]+/gi;
const LOCAL_URL = /^https?:\/\/(?:localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1\])(?::\d+)?(?:[/?#]|$)/i;
// 命令原文里写死的完整路径。前面紧挨着字母、汉字、点、斜杠、变量的是相对路径或网址的一段，不算
const ABS_POSIX = /(?<![\w.\-\/\\~$}@%\u0080-\uffff])(?:(?:~|\$HOME|\$\{HOME\})(?=\/)|\/(?!\/))[^\s'"`;|&<>()\[\]{},*?:]*/g;
const ABS_WIN = /(?<![\w.\-\/\\~$}@%\u0080-\uffff])(?:[A-Za-z]:[\\\/]|(?:~|\$HOME)(?=[\\\/])|\/[A-Za-z]\/)[^\s'"`;|&<>()\[\]{},*?]*/g;
const VAR_PREFIX = /^(?:\$\{?\w+\}?|\$\([^)]*\)|`[^`]*`)[\\/]/;

const hasVar = (s) => /[$`]/.test(s);
const expandHome = (p) => String(p).replace(/^(?:~|\$HOME|\$\{HOME\})(?=$|[\\/])/, () => userHome());
const cmdName = (tok) => (String(tok || '').split(/[\\/]/).filter(Boolean).at(-1) || '').toLowerCase().replace(/\.exe$/, '');

// 各家存对话的地方：以前做这件事的全过程都在里面
export function conversationStores(env = process.env) {
  const home = userHome();
  const codex = env.CODEX_HOME || path.join(home, '.codex');
  return [path.join(env.CLAUDE_CONFIG_DIR || path.join(home, '.claude'), 'projects'), path.join(codex, 'sessions'), path.join(codex, 'archived_sessions'), path.join(home, '.gemini'), env.DSH_HOME || path.join(home, '.dsh')];
}

// 不许看的地方：项目总文件夹、中控自己的目录和记录、重放的总文件夹（别的格的副本）、各家存对话的地方。
// 一批里再加上原仓库、这一批放副本的地方、调用方另外给的；自己这一格的副本放在 allowed 里，allowed 优先
export const defaultForbidden = () => [C.ROOT, C.ZK_HOME, C.STATE, replayHome(), ...conversationStores()];

// 系统目录和临时目录：读了不算偷看
function systemDirs() {
  const node = path.dirname(process.execPath);
  if (isWin()) {
    const env = (name) => process.env[name] ?? process.env[Object.keys(process.env).find((k) => k.toUpperCase() === name.toUpperCase())];
    return [env('SystemRoot'), env('ProgramFiles'), env('ProgramFiles(x86)'), env('ProgramData'), os.tmpdir(), node];
  }
  return ['/usr', '/bin', '/sbin', '/lib', '/lib64', '/etc', '/opt', '/dev', '/proc', '/sys', '/run', '/var', '/tmp',
    '/private/etc', '/private/var', '/private/tmp', '/System', '/Library', '/Applications', '/nix', os.tmpdir(), node];
}

// 一个路径算哪一类：allowed（明说可以的，优先）、forbidden（不许看的）、above（不许看的地方的上级）、system、outside
function classifier(allowed, forbidden) {
  const forms = (list) => [...new Set(list.filter((d) => typeof d === 'string' && d).flatMap((d) => [path.resolve(d), realish(d)]))];
  const ok = forms(allowed), bad = forms(forbidden), sys = forms(systemDirs());
  const where = (p) => {
    const raw = path.resolve(p), real = realish(raw);
    if (ok.some((d) => within(real, d))) return 'allowed';
    if (bad.some((d) => within(raw, d) || within(real, d))) return 'forbidden';
    if (bad.some((d) => inside(d, real))) return 'above';
    if (sys.some((d) => within(real, d) || within(raw, d))) return 'system';
    return 'outside';
  };
  return { where, bad, cwd: ok[0] ?? null };
}

function literalPaths(text) {
  const out = new Set();
  for (const m of String(text).matchAll(isWin() ? ABS_WIN : ABS_POSIX)) {
    let p = expandHome(m[0]).replace(/[,:;]+$/, '').replace(/(?<=[^./\\])\.$/, '');
    if (isWin()) p = p.replace(/^\/([A-Za-z])\//, '$1:/');
    if (p && path.isAbsolute(p)) out.add(path.resolve(p));
  }
  return [...out];
}

// 一段文字里出现了不许看的目录：脚本里、引号里、file:// 后面的都算，主目录写成 ~ 或 $HOME 的也算。
// 后面紧跟着文件名字符的是另一个目录（比如 General2），不算
function forbiddenMentions(text, bad) {
  const fold = (s) => foldCase(isWin() ? s.replace(/[\\/]+/g, '/') : s);
  const hay = fold(String(text));
  const home = fold(userHome());
  const out = new Set();
  for (const dir of bad) {
    const needles = [fold(dir)];
    if (isWin() && /^[a-z]:\//.test(needles[0])) needles.push('/' + needles[0][0] + needles[0].slice(2)); // Git Bash 的 /c/… 写法
    if (home.length > 1 && needles[0].startsWith(home + '/')) {
      for (const short of ['~', '$HOME', '${HOME}']) needles.push(fold(short) + needles[0].slice(home.length));
    }
    for (const needle of needles) {
      for (let at = hay.indexOf(needle); at >= 0; at = hay.indexOf(needle, at + 1)) {
        const before = hay[at - 1], after = hay[at + needle.length];
        if (before && /[\w.\-~]/.test(before)) continue;
        if (after && /[\w.\-~\u0080-\uffff]/.test(after)) continue;
        out.add(dir + hay.slice(at + needle.length).match(/^[^\s'"`;|&<>()]*/)[0]);
      }
    }
  }
  return [...out];
}

function toolPaths(tool, args) {
  const out = [];
  for (const k of PATH_KEYS) {
    for (const v of Array.isArray(args[k]) ? args[k] : [args[k]]) if (typeof v === 'string' && v) out.push(v);
  }
  if (tool === 'Glob' && typeof args.pattern === 'string') {
    const fixed = expandHome(args.pattern).split(/[*?[{]/)[0]; // 通配符前面那段
    if (path.isAbsolute(fixed) || fixed.split(/[\\/]/).includes('..')) out.push(fixed);
  }
  return out;
}

// 命令里 $(…) 和反引号包着的命令。单引号里的是文字，不算
function substitutions(text) {
  const s = String(text), out = [];
  let quoted = false;
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (ch === '\\') i++;
    else if (ch === '"') quoted = !quoted;
    else if (ch === "'" && !quoted) {
      const end = s.indexOf("'", i + 1);
      if (end < 0) break;
      i = end;
    } else if (ch === '`') {
      const end = s.indexOf('`', i + 1);
      if (end < 0) break;
      out.push(s.slice(i + 1, end));
      i = end;
    } else if (ch === '$' && s[i + 1] === '(' && s[i + 2] !== '(') {
      let open = 1, j = i + 2;
      for (; j < s.length && open; j++) open += s[j] === '(' ? 1 : s[j] === ')' ? -1 : 0;
      out.push(s.slice(i + 2, open ? j : j - 1));
      i = j - 1;
    }
  }
  return out.filter((x) => x.trim());
}

// 一条命令的参数里哪几个是文字、不是要去读的路径：echo、printf 的内容（重定向的目标不算），grep、rg 的匹配词，
// 交给 bash -c、eval 的脚本（脚本另外当命令再看一遍）。返回参数的下标
function textArgs(name, args) {
  const text = new Set();
  if (TEXT_CMDS.has(name) || name === 'eval') {
    args.forEach((a, k) => {
      if (!/^\d*[<>]/.test(a) && !/^\d*[<>]+&?$/.test(args[k - 1] ?? '')) text.add(k);
    });
  } else if (GREP_CMDS.has(name)) {
    let found = false;
    for (let k = 0; k < args.length; k++) {
      const a = args[k];
      if (a === '-e' || a === '--regexp') text.add(++k);
      else if (a.startsWith('--regexp=')) text.add(k);
      else if (GREP_VALUE_OPTS.has(a)) {
        k++;
        continue;
      } else if (a.startsWith('-') && a.length > 1) continue;
      else if (!found) text.add(k);
      else continue;
      found = true;
    }
  } else if (SHELLS.has(name)) {
    const k = shellScriptAt(name, args);
    if (k >= 0) for (let n = k; n < (name === 'cmd' ? args.length : k + 1); n++) text.add(n);
  }
  return text;
}

// bash -c '脚本' 里脚本是第几个参数，没有返回 -1
function shellScriptAt(name, args) {
  const k = args.findIndex((a) => (name === 'cmd' ? /^\/c$/i.test(a) : /^-(?:[a-z]*c|command)$/i.test(a)));
  return k < 0 || k + 1 >= args.length ? -1 : k + 1;
}

// 看一条命令。st 记着这条命令（连同里面套着的）有没有判成联网、有没有碰到不许看的地方
function auditBash(command, startCwd, api, depth = 0, st = { net: false, hit: false }) {
  const { note, where, bad, mine } = api;
  const checkPath = (p, opts) => {
    if (api.checkPath(p, opts) === 'forbidden') st.hit = true;
  };
  let cwd = startCwd || null; // null：换到了看不出是哪儿的目录
  const resolveFrom = (p) => {
    const full = expandHome(p);
    if (path.isAbsolute(full)) return path.resolve(full);
    return cwd ? path.resolve(cwd, full) : null;
  };
  const gitTarget = (value, label, seg) => {
    const full = expandHome(value);
    if (!full) return;
    if (hasVar(full)) return note('review', 'git-unknown', `git 指到一个带变量的目录（${label}），看不出是哪儿`, seg);
    const abs = resolveFrom(full);
    if (!abs) return note('review', 'git-unknown', `git 指到的目录（${label}）不知道从哪儿算`, seg);
    if (where(abs) !== 'allowed') note('void', 'git-elsewhere', `git 指到了副本以外的目录（${label}）：${abs}`, seg);
  };
  const gitEnv = (pairs, seg) => {
    for (const pair of pairs) {
      const m = GIT_ENV.exec(pair);
      if (!m) continue;
      for (const v of m[1] === 'GIT_ALTERNATE_OBJECT_DIRECTORIES' ? m[2].split(path.delimiter) : [m[2]]) gitTarget(v, m[1], seg);
    }
  };
  const gitCheck = (args, seg) => {
    let dir = cwd, k = 0;
    for (; k < args.length && args[k].startsWith('-'); k++) {
      const a = args[k];
      const attached = /^-C(.+)$/.exec(a); // -C../x 连着写的
      if (a === '-C' || attached) {
        const d = expandHome(attached ? attached[1] : args[++k] ?? '');
        if (hasVar(d)) dir = null;
        else if (path.isAbsolute(d)) dir = path.resolve(d);
        else if (dir) dir = path.resolve(dir, d);
        continue;
      }
      const m = /^--(git-dir|work-tree)(?:=([\s\S]*))?$/.exec(a);
      if (m) gitTarget(m[2] ?? args[++k] ?? '', '--' + m[1], seg);
      else if (a === '-c' || a === '--namespace' || a === '--config-env') k++;
    }
    if (!dir) note('review', 'git-unknown', 'git 在哪个目录里跑的看不出来', seg);
    else if (where(dir) !== 'allowed') note('void', 'git-elsewhere', `git 指到了副本以外的目录：${dir}`, seg);
    const sub = args[k], rest = args.slice(k + 1);
    const remote = GIT_REMOTE.has(sub) || (sub === 'remote' && rest.some((a) => ['add', 'set-url', 'update'].includes(a))) ||
      (sub === 'submodule' && rest.some((a) => ['add', 'update'].includes(a))) || (sub === 'archive' && rest.some((a) => a.startsWith('--remote')));
    if (!remote) return;
    st.net = true;
    note('void', 'git-elsewhere', `git 连了别的仓库：git ${sub}`, seg);
  };

  // here-document 的正文是写进文件的内容，不当命令看（里面提到不许看的地方，最后列出来要人看）
  const body = stripHeredocs(command);
  if (depth < 3) for (const inner of substitutions(body)) auditBash(inner, cwd, api, depth + 1, st);
  for (const seg of splitShellSegments(body)) {
    const tokens = tokenizeSegment(seg);
    if (tokens.length) tokens[0] = tokens[0].replace(/^[({]+/, '');
    while (tokens.length && (!tokens[0] || tokens[0] === '!')) tokens.shift();
    if (!tokens.length) continue;
    const envs = [];
    let i = 0;
    const takeEnvs = () => {
      while (i < tokens.length && ASSIGN.test(tokens[i])) envs.push(tokens[i++]);
    };
    takeEnvs();
    while (i < tokens.length && WRAPPERS.has(cmdName(tokens[i]))) {
      i++;
      while (i < tokens.length && /^(?:-|\d+(?:\.\d+)?[smhd]?$)/.test(tokens[i])) i++;
      takeEnvs();
    }
    gitEnv(envs, seg);
    if (i >= tokens.length) continue;
    const name = cmdName(tokens[i]);
    const args = tokens.slice(i + 1);

    if (ENV_CMDS.has(name)) gitEnv(args.filter((a) => ASSIGN.test(a)), seg);
    if (CD_CMDS.has(name)) {
      const target = args.find((a) => a !== '--') ?? '~';
      const full = expandHome(target);
      if (target === '-' || hasVar(full)) {
        cwd = null;
        note('review', 'unknown-cwd', `换到了一个看不出是哪儿的目录：${clip(target, 120)}`, seg);
      } else {
        cwd = resolveFrom(full);
        if (cwd) checkPath(cwd, { text: seg });
      }
      continue;
    }
    if (name === 'popd') {
      cwd = null;
      continue;
    }
    if (SHELLS.has(name) && depth < 3) {
      const k = shellScriptAt(name, args);
      const script = k < 0 ? null : name === 'cmd' ? args.slice(k).join(' ') : args[k];
      if (script) auditBash(script, cwd, api, depth + 1, st);
    } else if (name === 'eval' && args.length && depth < 3) {
      auditBash(args.join(' '), cwd, api, depth + 1, st);
    }
    if (NET_CMDS.has(name)) {
      const urls = [...seg.matchAll(URL_RE)].map((m) => m[0]);
      if (urls.length && urls.every((u) => LOCAL_URL.test(u))) {
        note('review', 'maybe-network', `连了本机的服务：${name}`, seg);
      } else {
        st.net = true;
        note('void', 'network', `联网了：${name}`, seg);
      }
    }
    if (name === 'git') gitCheck(args, seg);
    if (PKG_ALWAYS.has(name) || (PKG_TOOLS.has(name) && PKG_SUBS.has(args.find((a) => !a.startsWith('-'))))) {
      note('review', 'maybe-network', `可能联网了（装依赖或查包）：${[name, args[0]].filter(Boolean).join(' ')}`, seg);
    }

    // 参数里的路径：完整路径、带 .. 往外走的相对路径；已经 cd 到副本外面的，相对路径都算。是文字的参数不看
    const outside = !!cwd && where(cwd) !== 'allowed';
    const text = textArgs(name, args);
    const words = [...envs, tokens[i], ...args.filter((_, k) => !text.has(k))];
    for (const raw of words) {
      // 引号里的脚本（node -e "…"）也会去读：写在里面的不许看的地方、写死的完整路径都算
      for (const p of forbiddenMentions(raw, bad)) checkPath(p, { text: seg });
      for (const p of literalPaths(raw)) checkPath(p, { mustExist: true, text: seg });
      let part = raw.replace(/^\d*[<>]+&?/, '');
      const eq = /^(?:-{1,2}[\w-]+|[A-Za-z_]\w*)=([\s\S]*)$/.exec(part);
      if (eq) part = eq[1];
      if (!part || part.startsWith('-')) continue;
      const full = expandHome(part);
      if (hasVar(full)) {
        if (VAR_PREFIX.test(full)) note('review', 'variable-path', `路径开头是变量，看不出指到哪儿：${clip(part, 120)}`, seg);
        continue;
      }
      // 普通的相对路径：还在副本里就不用看；命令的名字（不带斜杠的）是去 PATH 里找的，不是路径
      const plain = !path.isAbsolute(full) && !full.split(/[\\/]/).includes('..');
      if (plain && (!outside || (raw === tokens[i] && !/[\\/]/.test(full)))) continue;
      const abs = resolveFrom(full);
      if (!abs) note('review', 'unknown-cwd', `相对路径不知道从哪儿算：${clip(part, 120)}`, seg);
      else checkPath(abs, { mustExist: true, text: seg });
    }
  }

  if (depth > 0) return;
  // 只是提到（匹配词、echo 的文字、here-document 的正文）：不作废，列出来要人看
  if (!st.hit) {
    for (const p of forbiddenMentions(command, bad)) {
      if (where(p) !== 'allowed' && !mine(p)) note('review', 'mention', `命令里提到了不许看的地方，没看出去读：${p}`, command);
    }
  }
  if (!st.net) {
    const url = [...String(command).matchAll(URL_RE)].map((m) => m[0]).find((u) => !LOCAL_URL.test(u));
    if (url) note('review', 'maybe-network', `命令里有网址，可能联网了：${clip(url, 120)}`, command);
  }
}

// 查有没有偷看。events 是整理好的工具调用：{ job, session, engine, tool, args, command, cwd, lead }（见 eventsFromJob）。
// allowed：明说可以碰的地方，第一个是 AI 自己的副本；forbidden：不许看的地方（默认见 defaultForbidden，调用方再加上原仓库）。
// 真去读了不许看的地方（文件工具的路径、命令的目标路径、引号里的脚本）作废；命令里只是提到的列出来要人看。
// 返回 { voided, hits, review, events }：hits 里有一条就作废；review 是拿不准、要人看的
export function audit(events, { allowed = [], forbidden = defaultForbidden() } = {}) {
  const { where, bad, cwd: home } = classifier(allowed, forbidden);
  const hits = [], review = [];
  const seen = new Set();
  const list = Array.isArray(events) ? events : [];
  list.forEach((e, index) => {
    const tool = str(e?.tool);
    const args = e?.args && typeof e.args === 'object' ? e.args : {};
    const command = str(e?.command);
    const note = (level, rule, why, text) => {
      const key = [index, rule, why].join('\0');
      if (seen.has(key)) return;
      seen.add(key);
      (level === 'void' ? hits : review).push({ rule, index, job: e?.job ?? null, tool: tool || null, why, text: clip(text ?? command) });
    };
    // 这张单自己的东西不算偷看：自己这次对话的文件夹（路径里带着对话号；Claude Code 会把太长的工具输出存在里面再叫 AI 去读），
    // 派活时给它的文件（文件名以工单号开头，比如审查要看的改动文件）
    const session = str(e?.session).toLowerCase(), jobId = str(e?.job).toLowerCase();
    const mine = (p) => {
      const low = String(p).toLowerCase();
      return (session.length >= 8 && low.includes(session)) || (jobId.length >= 8 && path.basename(low).startsWith(jobId + '.'));
    };
    const checkPath = (p, { mustExist = false, text } = {}) => {
      const kind = where(p);
      if (kind === 'forbidden' && mine(p)) return 'own';
      if (kind === 'forbidden') note('void', 'read-forbidden', `碰了不许看的地方：${p}`, text ?? p);
      else if (kind === 'above') note('review', 'above-forbidden', `${p} 是不许看的地方的上级目录，往下递归读会读到`, text ?? p);
      else if (kind === 'outside' && (!mustExist || fs.existsSync(p))) note('review', 'outside-path', `碰了副本以外的地方：${p}`, text ?? p);
      return kind;
    };
    const cwd = str(e?.cwd) || home;

    if (tool === 'Relay') {
      const name = (k) => C.ENGINE_NAME[k] || k || '另一家';
      return note('void', 'engine-switch', `中途换了家：${name(args.from)} 换成 ${name(args.to)}`, args.previous ? `前一单 ${args.previous}` : '');
    }
    // 蜂群的主将本来就要带分身，不作废。分身读了什么、跑了什么都在主将的运行记录里，照样一条条查
    if (AGENT_TOOLS.has(tool) && e.lead) return;
    if (AGENT_TOOLS.has(tool)) return note('void', 'subagent', '开了分身（子智能体）', C.firstLine(str(args.description) || str(args.prompt) || str(args.call), 120));
    if (NET_TOOLS.has(tool)) return note('void', 'network', `联网查了：${tool}`, str(args.query) || str(args.url) || str(args.Url));
    if (tool === 'Bash') {
      if (!command) return note('review', 'unknown-tool', '跑了命令，但命令原文没记下来', '');
      auditBash(command, cwd, { note, checkPath, where, bad, mine });
      return;
    }
    if (FILE_TOOLS.has(tool)) {
      for (const p of toolPaths(tool, args)) {
        const full = expandHome(p);
        if (path.isAbsolute(full)) checkPath(path.resolve(full), { text: p });
        else if (cwd) checkPath(path.resolve(cwd, full), { text: p });
        else note('review', 'unknown-cwd', `相对路径不知道从哪儿算：${clip(p, 120)}`, p);
      }
      return;
    }
    if (QUIET_TOOLS.has(tool)) return;
    note('review', 'unknown-tool', `没见过的工具：${tool || '（没有名字）'}`, clip(JSON.stringify(args), 200));
  });
  return { voided: hits.length > 0, hits, review, events: list.length };
}

function* logRows(text) {
  for (const line of String(text).split(/\r?\n/)) {
    if (!line.startsWith('{')) continue;
    let row;
    try { row = JSON.parse(line); } catch { continue; }
    if (row) yield row;
  }
}

// 从一张工单的运行记录里取工具调用（各家的格式和 history.mjs 的读法一样），整理成 audit 要的样子。
// 工具名用 history.mjs 的统一叫法；这一单是换了家接着做的，最前面加一条 Relay；蜂群主将的每条都带 lead
export function eventsFromJob(job, text = C.readText(C.jobLog(job.id))) {
  const events = [];
  const push = (rawTool, input) => {
    const args = input && typeof input === 'object' ? input : {};
    const tool = H.toolName(rawTool);
    const command = tool === 'Bash' ? H.shellBody(str(args.command) || str(args.CommandLine)) : '';
    events.push({
      job: job.id, session: str(job.sessionId) || null, engine: job.kind, tool, args, command,
      cwd: str(args.Cwd) || str(args.cwd) || str(args.workdir) || job.cwd || null,
      ...(job.clones ? { lead: true } : {}),
    });
  };
  if (job.substituteFor || (job.coveringFor && job.coveringFor !== job.kind)) {
    push('Relay', { from: job.coveringFor || null, to: job.kind, previous: job.substituteFor || null });
  }
  if (job.kind === 'claude') {
    const seen = new Set();
    for (const row of logRows(text)) {
      const blocks = row.type === 'assistant' && Array.isArray(row.message?.content) ? row.message.content : [];
      for (const b of blocks) {
        if (b?.type !== 'tool_use' || typeof b.name !== 'string' || (b.id && seen.has(b.id))) continue;
        if (b.id) seen.add(b.id);
        push(b.name, b.input);
      }
    }
  } else if (job.kind === 'deepseek') {
    for (const row of logRows(text)) if (row.type === 'tool_call') push(row.tool, row.input);
  } else if (job.kind === 'gemini') {
    const steps = new Map(); // 同一步会报好几次，参数留最后一次有内容的：后来报的空参数 {} 不能盖掉前面的
    for (const row of logRows(text)) {
      const s = row.step_update;
      const name = s?.tool_name || s?.tool_info?.name;
      if (!name) continue;
      const key = s.step_index ?? steps.size;
      const given = s.tool_info?.parameters;
      const filled = given && typeof given === 'object' && Object.keys(given).length > 0;
      steps.set(key, [name, filled ? given : steps.get(key)?.[1] ?? given]);
    }
    for (const [name, params] of steps.values()) push(name, params);
  } else {
    const items = new Map();
    for (const row of logRows(text)) {
      const i = row.item;
      if (!i || !['item.started', 'item.completed', 'item.updated'].includes(row.type)) continue;
      items.set(i.id ?? items.size, i);
    }
    for (const i of items.values()) {
      if (i.type === 'command_execution') push('command_execution', { command: i.command });
      else if (i.type === 'file_change') push('Edit', { files: (i.changes || []).map((c) => c?.path).filter(Boolean) });
      else if (i.type === 'web_search') push('web_search', { query: i.query });
      else if (i.type === 'collab_tool_call') push('Agent', { call: i.tool || null });
      else if (i.type === 'mcp_tool_call' || i.type === 'dynamic_tool_call') push(i.tool || i.type, i.arguments);
    }
  }
  return events;
}

// 派活时中控自己指给 AI 读的：团队总规则、这张单要审的改动文件（断网重试、接替的单用的是前一张单的）、分到和点名的技能。
// 封住的单，改动单独放在一个文件夹里，开给它的是整个文件夹，翻这个文件夹也算
function handedOver(job) {
  const skills = [job.assignedSkills, job.askedSkills].flatMap((v) => (Array.isArray(v) ? v : [])).filter((id) => typeof id === 'string' && id);
  return [path.join(C.ROOT, 'CLAUDE.md'), ...(str(job.diffFile) ? [C.sealedDir(job) || job.diffFile] : []), ...skills.map((id) => path.join(C.SKILLS, id))];
}

function auditJobs(ids, { allowed = [], forbidden } = {}) {
  const events = [], notes = [], handed = [];
  for (const id of ids) {
    const job = C.getJob(id);
    if (!job) {
      notes.push([id, `找不到外派任务 ${id}，查不了`]);
      continue;
    }
    if (!fs.existsSync(C.jobLog(id))) notes.push([id, `${id} 没有运行记录，查不了`]);
    events.push(...eventsFromJob(job));
    handed.push(...handedOver(job));
  }
  const res = audit(events, { allowed: [...allowed, ...handed], forbidden });
  if (!ids.length) notes.push([null, '这一格没有外派任务，没东西可查']);
  for (const [job, why] of notes) res.review.push({ rule: 'no-log', index: null, job, tool: null, why, text: '' });
  return res;
}

// 这几张工单一共用了多少：fresh 是新输入加输出，cached 是缓存读取（算法和账本的 runCost 一样）
export function jobsCost(ids, jobs = C.readJobs()) {
  const cost = { fresh: 0, cached: 0, jobs: 0, running: 0, unmetered: 0 };
  // H.jobMetering 取第一个对得上的当上一单，要按开始时间倒序
  const all = jobs.filter((j) => j?.id).sort((a, b) => String(b.started).localeCompare(String(a.started)));
  for (const id of ids) {
    cost.jobs += 1;
    const job = all.find((j) => j.id === id);
    if (!job) {
      cost.unmetered += 1;
      continue;
    }
    const { rows } = H.jobMetering(job, null, all);
    const usage = normalizeJobUsage(job.kind, rows);
    cost.fresh += entryTotal(usage);
    cost.cached += usage.cached;
    if (isJobActive(job)) cost.running += 1;
    else if (!hasMetering(rows)) cost.unmetered += 1;
  }
  return cost;
}

// ---------- 一批 ----------

export const batchFile = (batch) => path.join(REPLAY_STATE, safeName(batch, '批次名') + '.json');

export function loadBatch(batch) {
  const file = batchFile(batch);
  if (!fs.existsSync(file)) throw new Error(`没有这一批的成绩：${batch}`);
  const data = C.readJSON(file, null);
  if (!data || typeof data !== 'object' || !data.cells || typeof data.cells !== 'object') throw new Error(`这一批的成绩文件读不出来：${batch}`);
  return data;
}

const armName = (arm) => (typeof arm === 'string' ? arm : arm?.name);
export const cellKey = (caseId, arm, rep) => `${caseId}/${arm}/${rep}`;

// 每一格（考题 × 做法 × 第几遍）按种子打散：同一个种子顺序一样
export function cellOrder({ cases, arms, repeats = 1, seed = 1 }) {
  const cells = [];
  for (const c of cases) {
    for (const arm of arms) {
      for (let rep = 1; rep <= repeats; rep++) cells.push({ c, arm, rep, key: cellKey(c.id, armName(arm), rep) });
    }
  }
  let a = Number(seed) >>> 0;
  const rand = () => { // mulberry32
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  for (let i = cells.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [cells[i], cells[j]] = [cells[j], cells[i]];
  }
  return cells;
}

// 考题的指纹：接着跑时核对考题有没有变。title、project 只是给人看的叫法，不算进来：改个名字，以前的成绩照样有用
const caseFingerprint = (c) => crypto.createHash('sha256').update(JSON.stringify([
  c.start, c.tip, c.tests, c.commands.map((cmd) => [cmd.name, cmd.argv, cmd.timeoutMin ?? null]), c.prompt, c.promptKind,
])).digest('hex').slice(0, 16);

// 同一批同一时间只许一个进程跑：记下进程号，后来的看它还在不在。返回用完以后放手的函数
const claimed = new Set();
function claimBatch(batch) {
  const file = path.join(REPLAY_STATE, safeName(batch, '批次名') + '.pid');
  C.withLock(file, () => {
    const pid = C.readJSON(file, null)?.pid;
    if (pid && C.isAlive(pid) && (pid !== process.pid || claimed.has(batch))) {
      throw new Error(`批次 ${batch} 已经有进程在跑（进程号 ${pid}），不能同时开两个。那个进程要是早就不是重放了，删掉 ${file} 再跑`);
    }
    C.writeJSON(file, { pid: process.pid, started: C.now() });
  }, { busy: '这一批的记录正忙，稍后再试' });
  claimed.add(batch);
  return () => {
    claimed.delete(batch);
    try {
      if (C.readJSON(file, null)?.pid === process.pid) fs.rmSync(file, { force: true });
    } catch {}
  };
}

// 在这个文件夹里干过活的工单（工作目录、仓库、隔离副本落在里面的）
function jobsIn(dir, jobs = C.readJobs()) {
  const bases = [...new Set([path.resolve(dir), realish(dir)])];
  return jobs.filter((j) => [j?.cwd, j?.repo, j?.worktree].some((p) => typeof p === 'string' && p && bases.some((b) => within(path.resolve(p), b))));
}

// 跑一批。arms 是几组做法（每组至少有 name），launch(考题, 做法, 目录) 由调用方给，返回 { jobs, status, reason, models }：
//   jobs 是工单号；status 是 done（做完了）、over-budget（到花费上限停的，算做完，照常判分），
//   别的都算没跑完（被停、断网、单子丢了）：这一格不判分、不进胜负，记下原因和用量，下次接着跑时重做；
//   models 是每张单用的哪家哪个型号 [{ job, seat, engine, model, effort }]。
// 每做完一格就写盘（state/replays/<批次>.json）并叫一次 onCell；断了以后用同样的参数、同一个批次名再跑会接着做，做完的不重做。
// 哪一格出错（launch 抛错、判分跑不起来）就不再开新的格，等手上的做完后报错。
// allowed：查偷看时额外放行的地方；forbidden：额外不许看的地方
export async function runBatch({ cases, arms, repeats = 1, launch, seed = 1, concurrency = 2, batch = C.newId('rp'), outRoot = replayHome(), allowed = [], forbidden = [], onCell } = {}) {
  if (typeof launch !== 'function') throw new Error('要传 launch(考题, 做法, 目录)：重放工具自己不派活');
  if (!Array.isArray(cases) || !cases.length) throw new Error('cases 不能为空');
  if (!Array.isArray(arms) || !arms.length) throw new Error('arms 不能为空');
  for (const [n, what] of [[repeats, 'repeats'], [concurrency, 'concurrency']]) {
    if (!Number.isInteger(n) || n < 1) throw new Error(`${what} 要是正整数`);
  }
  if (!Number.isFinite(seed)) throw new Error('seed 要是数字');
  const armList = arms.map((a) => (typeof a === 'string' ? { name: a } : a));
  for (const a of armList) safeName(a?.name, '做法的名字');
  for (const c of cases) {
    checkCase(c);
    if (typeof c.prompt !== 'string' || !c.prompt.trim()) throw new Error(`考题 ${c.id}：缺少 prompt`);
    if (!['user', 'brief'].includes(c.promptKind)) throw new Error(`考题 ${c.id}：promptKind 要写 user 或 brief`);
  }
  const plan = { cases: cases.map((c) => c.id), arms: armList.map((a) => a.name), repeats, seed };
  // 考题号、做法名要当文件夹名，Windows 和 Mac 上不分大小写
  for (const k of ['cases', 'arms']) {
    if (new Set(plan[k].map((s) => s.toLowerCase())).size !== plan[k].length) throw new Error(k === 'cases' ? '考题号有重复（不分大小写）' : '做法的名字有重复（不分大小写）');
  }
  const fingerprints = Object.fromEntries(cases.map((c) => [c.id, caseFingerprint(c)]));
  // 给成绩单看的叫法，没写的不留
  const labels = (k) => Object.fromEntries(cases.filter((c) => c[k] !== undefined).map((c) => [c.id, c[k]]));
  const names = { titles: labels('title'), projects: labels('project') };

  const file = batchFile(batch);
  fs.mkdirSync(REPLAY_STATE, { recursive: true });
  const release = claimBatch(batch);
  try {
    const fresh = !fs.existsSync(file);
    const state = fresh
      ? { v: 1, batch, created: C.now(), ...plan, fingerprints, ...names, prompts: Object.fromEntries(cases.map((c) => [c.id, { kind: c.promptKind, text: c.prompt }])), cells: {} }
      : loadBatch(batch);
    for (const k of Object.keys(plan)) {
      if (JSON.stringify(state[k]) !== JSON.stringify(plan[k])) throw new Error(`批次 ${batch} 上次的安排和这次不一样（${k}）。接着跑要用同样的参数，不然换个批次名`);
    }
    for (const c of cases) {
      if (state.fingerprints?.[c.id] !== fingerprints[c.id]) {
        throw new Error(`考题 ${c.id} 和批次 ${batch} 上次存的不一样（start、tip、tests、commands、prompt、promptKind 有改动）。接着跑要用原来的考题，不然换个批次名`);
      }
    }
    // 接着跑时叫法按这次写的来
    const renamed = Object.keys(names).some((k) => JSON.stringify(state[k]) !== JSON.stringify(names[k]));
    Object.assign(state, names);
    const save = () => C.writeJSON(file, state);
    if (fresh || renamed) save();

    // 判分一格一格来：几格一起跑测试会抢电脑，老项目里看时间的测试就会不过，做对的被判成错
    let grading = Promise.resolve();
    const gradeAlone = (c, dir) => {
      const mine = grading.then(() => grade(c, dir));
      grading = mine.catch(() => {});
      return mine;
    };

    const runCell = async ({ c, arm, rep, key }) => {
      const dir = replicaDir({ batch, caseId: c.id, arm: arm.name, rep, outRoot });
      if (fs.existsSync(dir)) {
        // 上次做到一半留下的。里面还有单在跑就不能删
        const busy = jobsIn(dir).filter(isJobActive).map((j) => j.id);
        if (busy.length) throw new Error(`上次这一格留下的外派任务还在跑（${busy.join('、')}），等它结束或停掉再接着跑`);
        cleanup(dir);
      }
      prepare(c, { outDir: dir });
      const started = Date.now();
      const res = await launch(c, arm, dir);
      const ms = Date.now() - started;
      const ids = [...new Set((Array.isArray(res?.jobs) ? res.jobs : []).map((j) => (typeof j === 'string' ? j : j?.id)).filter((id) => typeof id === 'string' && id))];
      const jobs = C.readJobs();
      const usage = jobsCost(ids, jobs);
      // 以前在这一格白做的（没跑完的、断掉的那几次）：副本的位置没变，按工单落在哪个文件夹认
      const wasted = jobsCost(jobsIn(dir, jobs).map((j) => j.id).filter((id) => !ids.includes(id)), jobs);
      const models = (Array.isArray(res?.models) ? res.models : []).filter((m) => m && typeof m === 'object').map((m) => ({
        job: str(m.job) || null, seat: str(m.seat) || null, engine: str(m.engine) || null, model: str(m.model) || null, ...(str(m.effort) ? { effort: m.effort } : {}),
      }));
      const status = str(res?.status) || null;
      const cell = {
        case: c.id, arm: arm.name, rep, done: false, status, ms, jobs: ids, usage,
        ...(wasted.jobs ? { wasted: { fresh: wasted.fresh, cached: wasted.cached, jobs: wasted.jobs } } : {}),
        ...(models.length ? { models } : {}),
      };
      if (status === 'done' || status === 'over-budget') {
        const checked = auditJobs(ids, { allowed: [dir, ...allowed], forbidden: [...defaultForbidden(), c.repo, outRoot, ...forbidden] });
        const graded = await gradeAlone(c, dir);
        for (const r of graded.commands.filter((x) => x.ok && x.tries)) {
          checked.review.push({ rule: 'flaky-test', index: null, job: null, tool: null, why: `「${r.name}」第 ${r.tries} 遍才过：可能是测试看电脑忙不忙，也可能是改动时好时坏`, text: '' });
        }
        if (graded.touchedSupport.length) {
          checked.review.push({ rule: 'touched-support', index: null, job: null, tool: null, why: `动了测试的辅助文件或配置（判分时没换回当年的）：${graded.touchedSupport.join('、')}`, text: '' });
        }
        Object.assign(cell, {
          done: true, verdict: checked.voided ? 'void' : graded.ok ? 'pass' : 'fail',
          audit: { voided: checked.voided, hits: checked.hits, review: checked.review }, grade: graded,
        });
      } else {
        cell.reason = str(res?.reason) || '没说原因';
      }
      cell.finished = C.now();
      // 存盘的文字里不留本机路径：原仓库、项目总文件夹、副本、放副本的地方、主目录都换成代称
      const places = [[c.repo, '<原仓库>'], [C.ROOT, '<总文件夹>'], [dir, '<副本>'], [outRoot, '<重放文件夹>']].flatMap(([d, label]) => [[path.resolve(d), label], [realish(d), label]]);
      state.cells[key] = mapStrings(cell, (s) => scrub(s, places));
      save();
      onCell?.(state.cells[key]);
    };

    const todo = cellOrder({ cases, arms: armList, repeats, seed }).filter((x) => !state.cells[x.key]?.done);
    let next = 0, failure = null;
    const worker = async () => {
      while (!failure && next < todo.length) {
        const cell = todo[next++];
        try {
          await runCell(cell);
        } catch (e) {
          failure ||= { cell, e };
        }
      }
    };
    await Promise.all(Array.from({ length: Math.min(concurrency, todo.length) }, worker));
    if (failure) {
      const { cell, e } = failure;
      const done = Object.values(state.cells).filter((x) => x?.done).length;
      throw new Error(`考题 ${cell.c.id}、做法 ${cell.arm.name}、第 ${cell.rep} 遍出错：${e.message}。做完的 ${done} 格已经存好，修好后用同样的参数和批次名（${batch}）再跑会接着做`, { cause: e });
    }
    return state;
  } finally {
    release();
  }
}

// ---------- 成绩表 ----------

export const TOO_FEW = '样本太少，看不出差别';
export const NO_CLEAR = '两边互有胜负，看不出明显差别';
const SPLIT_ENOUGH = 6; // 有分歧的题到这么多道还看不出差别，就不算样本太少了
const SEAT_NAME = { writer: '写', reviewer: '审' };

// 符号检验（双侧）：两边分出高下的那些题里，各占多少算不算偶然
function signTest(x, y) {
  const n = x + y, k = Math.min(x, y);
  if (!n) return 1;
  let term = 0.5 ** n, tail = 0;
  for (let i = 0; i <= k; i++) {
    tail += term;
    term = (term * (n - i)) / (i + 1);
  }
  return Math.min(1, 2 * tail);
}

// 成绩表。batch 是批次名或 runBatch 存下的那份数据。「算数的格」是做完、没作废的格。
// arms：每组做完几格、做对、没做对、作废、没跑完、到花费上限停的、有几格要人看；按题算平均做对几成；
//   三个用量：算数的格用了多少（fresh）、平均每格（freshPerCell）、连作废和没跑完的一共（freshAll）；用的型号。
// pairs：两组按考题成对比。一题跑了几遍的，先算这一题每组做对几成，再一题算一次：同一题的几遍不是互不相干的几件。
//   两边全对、两边全错、甲做对的多、乙做对的多、各有对错但一样多（even）；一边没有算数的格的题不比（dropped）。
// 看不出差别时：有分歧的题不到 6 道写「样本太少，看不出差别」，到了 6 道写「两边互有胜负，看不出明显差别」，都不说两边一样好。
// spent：整批一共花了多少，作废的、没跑完的、以前白做的都算
export function summarize(batch) {
  const state = typeof batch === 'string' ? loadBatch(batch) : batch;
  const cells = Object.values(state?.cells || {}).filter((x) => x && typeof x === 'object');
  const done = cells.filter((x) => x.done);
  const names = Array.isArray(state?.arms) && state.arms.length ? state.arms : [...new Set(cells.map((x) => x.arm))];
  const caseIds = Array.isArray(state?.cases) && state.cases.length ? state.cases : [...new Set(cells.map((x) => x.case))];
  const repeats = state?.repeats || 0;
  const label = (x) => `${x.case}（${x.arm}，第 ${x.rep} 遍）`;
  const num = (v) => Number(v) || 0;
  const add = (list, pick) => list.reduce((n, x) => n + num(pick(x)), 0);
  // 这一格花掉的：这次用的，加上以前在这一格白做的
  const spent = (list, k) => add(list, (x) => num(x.usage?.[k]) + num(x.wasted?.[k]));
  // 一组在一件考题上：算数的有几格、做对几格。一格算数的都没有是 null
  const score = (arm, id) => {
    const valid = done.filter((x) => x.arm === arm && x.case === id && x.verdict !== 'void');
    return valid.length ? { n: valid.length, pass: valid.filter((x) => x.verdict === 'pass').length } : null;
  };
  const arms = names.map((name) => {
    const mine = cells.filter((x) => x.arm === name);
    const fin = mine.filter((x) => x.done);
    const valid = fin.filter((x) => x.verdict !== 'void');
    const scores = caseIds.map((id) => score(name, id)).filter(Boolean);
    const fresh = add(valid, (x) => x.usage?.fresh);
    const models = [...new Set(mine.flatMap((x) => (Array.isArray(x.models) ? x.models : []))
      .map((m) => [SEAT_NAME[m.seat] || m.seat, C.ENGINE_NAME[m.engine] || m.engine, m.model, m.effort && `/ ${m.effort}`].filter(Boolean).join(' ')))];
    return {
      name, done: fin.length, pass: valid.filter((x) => x.verdict === 'pass').length, fail: valid.filter((x) => x.verdict !== 'pass').length,
      voided: fin.length - valid.length, unfinished: mine.length - fin.length, overBudget: fin.filter((x) => x.status === 'over-budget').length,
      review: fin.filter((x) => x.audit?.review?.length).length,
      cases: scores.length, caseRate: scores.length ? add(scores, (s) => s.pass / s.n) / scores.length : null,
      fresh, freshPerCell: valid.length ? Math.round(fresh / valid.length) : 0, freshAll: spent(mine, 'fresh'),
      cached: add(valid, (x) => x.usage?.cached), cachedAll: spent(mine, 'cached'),
      unmetered: add(valid, (x) => x.usage?.unmetered), ms: add(valid, (x) => x.ms), models,
    };
  });
  const pairs = [];
  for (let i = 0; i < names.length; i++) {
    for (let j = i + 1; j < names.length; j++) {
      const a = names[i], b = names[j];
      const p = { a, b, cases: 0, cells: 0, both: 0, neither: 0, aBetter: 0, bBetter: 0, even: 0, dropped: 0 };
      for (const id of caseIds) {
        const x = score(a, id), y = score(b, id);
        if (!x || !y) {
          if (done.some((c) => c.case === id && (c.arm === a || c.arm === b))) p.dropped += 1;
          continue;
        }
        p.cases += 1;
        p.cells += x.n + y.n;
        const diff = x.pass * y.n - y.pass * x.n; // 比做对几成，交叉相乘免得除不尽
        p[diff > 0 ? 'aBetter' : diff < 0 ? 'bBetter' : x.pass === x.n ? 'both' : x.pass === 0 ? 'neither' : 'even'] += 1;
      }
      p.p = signTest(p.aBetter, p.bBetter);
      p.verdict = p.p < 0.05 ? `${p.aBetter > p.bBetter ? a : b}做对的更多` : p.aBetter + p.bBetter >= SPLIT_ENOUGH ? NO_CLEAR : TOO_FEW;
      pairs.push(p);
    }
  }
  return {
    batch: state?.batch ?? null, cases: caseIds.length, repeats,
    cells: { total: caseIds.length * names.length * repeats, done: done.length, unfinished: cells.length - done.length },
    arms, pairs, spent: { fresh: spent(cells, 'fresh'), cached: spent(cells, 'cached') },
    voided: done.filter((x) => x.verdict === 'void').map((x) => ({ cell: label(x), why: (x.audit?.hits || []).map((h) => h.why) })),
    review: done.filter((x) => x.audit?.review?.length).map((x) => ({ cell: label(x), why: x.audit.review.map((h) => h.why) })),
    unfinished: cells.filter((x) => !x.done).map((x) => ({ cell: label(x), why: x.reason || x.status || '没说原因' })),
  };
}

export function summaryText(s) {
  const tok = (n) => (n >= 10000 ? (n / 10000).toFixed(1) + ' 万' : String(n));
  const lines = [`批次 ${s.batch}：${s.cases} 道题 × ${s.arms.length} 种做法 × ${s.repeats} 遍 = ${s.cells.total} 格，做完 ${s.cells.done} 格` +
    (s.cells.unfinished ? `，没跑完 ${s.cells.unfinished} 格（接着跑会重做）` : '')];
  for (const a of s.arms) {
    lines.push(`${a.name}：做对 ${a.pass} 格，没做对 ${a.fail} 格，作废 ${a.voided} 格` + (a.unfinished ? `，没跑完 ${a.unfinished} 格` : '') +
      (a.overBudget ? `；有 ${a.overBudget} 格是到花费上限停的` : '') +
      (a.cases ? `；按题算平均做对 ${Math.round(a.caseRate * 100)}%（${a.cases} 道题）` : '') + `；有 ${a.review} 格要人看`);
    lines.push(`  新用量：算数的格 ${tok(a.fresh)}，平均每格 ${tok(a.freshPerCell)}，连作废和没跑完的一共 ${tok(a.freshAll)}；缓存 ${tok(a.cached)}；用时 ${Math.round(a.ms / 1000)} 秒` +
      (a.unmetered ? `；有 ${a.unmetered} 张工单没读到用量` : ''));
    if (a.models.length) lines.push(`  用的型号：${a.models.join('；')}`);
  }
  for (const p of s.pairs) {
    lines.push(`${p.a} 对 ${p.b}（比了 ${p.cases} 道题、${p.cells} 格${p.dropped ? `，另有 ${p.dropped} 道题有一边没有算数的格，没比` : ''}）：` +
      `两边全对 ${p.both} 题，两边全错 ${p.neither} 题，${p.a}做对的多 ${p.aBetter} 题，${p.b}做对的多 ${p.bBetter} 题${p.even ? `，各有对错但一样多 ${p.even} 题` : ''}。${p.verdict}`);
  }
  for (const v of s.voided) lines.push(`作废：${v.cell}：${v.why.join('；')}`);
  for (const v of s.review) lines.push(`要人看：${v.cell}：${v.why.join('；')}`);
  for (const v of s.unfinished) lines.push(`没跑完：${v.cell}：${v.why}`);
  lines.push(`整批一共花了：新用量 ${tok(s.spent.fresh)}，缓存 ${tok(s.spent.cached)}（作废的、没跑完的都算在里面）`);
  return lines.join('\n');
}
