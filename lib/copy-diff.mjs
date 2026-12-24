// 「看改动」的后台部分（GET /api/jobs/<号>/diff）：副本里改了什么，每个文件一行摘要。网页上收下前核对指纹也用这里的 treeOf。
//
// 这些都在后台主进程里做，git 一律异步起：项目再大，等它的时候别的页面照常能用。
// 改动的文字边读边截，放不下的只数行数，不留在内存里。
import fs from 'node:fs';
import path from 'node:path';
import * as C from './core.mjs';
import { clip, isTestFile } from './formation-run.mjs';
import { gitArgs, killChild, spawn } from './platform.mjs';

const GIT_MS = 3 * 60000; // 一条 git 命令最多等多久。等的时候不占着后台，特别大的项目多等一会儿没关系
const MAX_LINE = 2000; // 一行最多放几个字
const MAX_FILE_LINES = 2000; // 一个文件最多放几行、多大
const MAX_FILE_BYTES = 200 * 1024;
const MAX_BYTES = 2 * 1024 * 1024; // 加起来最多放多大
const LINE_BYTES = (MAX_LINE + 1) * 4; // 读的时候一行留下几个字节：一个字最多 4 个，多留一个字才看得出超没超

// 用户的 git 可能设了带颜色、换别的工具来比、不认改名、不写 a/ b/，那样分不清一个个文件；
// 也可能设了不看子模块、先转成别的文字再比，那样看到的和真要收下的对不上。这里都固定成平常的样子
const PLAIN = ['--no-color', '--no-ext-diff', '--no-textconv', '--find-renames', '--ignore-submodules=none', '--submodule=short',
  '--src-prefix=a/', '--dst-prefix=b/'];

// 和 C.git 一样，只是等它的时候不占着后台；到时候还没做完就停掉、抛错。给了 take 就读到一段交一段，不攒着。
// 对着副本跑的规矩也一样：钩子和 fsmonitor 关掉，会进到嵌套仓库里的先查一遍，查到就不跑（见 lib/core.mjs 的 SAFE_GIT）
async function git(cwd, args, opts = {}) {
  const copy = C.copyRoot(cwd);
  if (!copy) return runGit(cwd, args, opts);
  if (C.entersNested(args)) {
    const asked = await Promise.all(C.nestedAsks().map((ask) => runGit(copy, ask, { env: opts.env, wait: opts.wait, safe: true })));
    const failed = asked.find((r) => !r.ok);
    if (failed) return failed;
    const [dir] = C.nestedFrom(copy, asked.map((r) => r.out));
    if (dir !== undefined) return { ok: false, out: '', err: C.nestedNote(dir) };
  }
  return runGit(cwd, args, { ...opts, safe: true });
}

function runGit(cwd, args, { env, wait = GIT_MS, take, safe = false }) {
  return new Promise((resolve, reject) => {
    const out = [];
    let err = '';
    let child, timer;
    const done = (ok, why) => {
      clearTimeout(timer);
      resolve({ ok, out: Buffer.concat(out).toString('utf8').trimEnd(), err: why.trim() });
    };
    try {
      child = spawn('git', gitArgs(safe ? [...C.SAFE_GIT, ...args] : args), { cwd, env, stdio: ['ignore', 'pipe', 'pipe'] });
    } catch (e) {
      return done(false, e.message); // Windows 上找不到 git 会直接抛错
    }
    timer = setTimeout(() => {
      reject(new Error(`git ${args.join(' ')} 等了 ${wait / 1000} 秒还没做完，停掉了`));
      try { killChild(child); } catch {}
      for (const pipe of [child.stdout, child.stderr]) pipe?.destroy(); // 它起的别的进程可能还占着，不等了
    }, wait);
    // 没人接的 error 会让整个后台退掉，起不来、读到一半断了都要接住
    for (const from of [child, child.stdout, child.stderr]) from?.on('error', (e) => done(false, e.message));
    child.stdout?.on('data', take || ((chunk) => out.push(chunk)));
    child.stderr?.setEncoding('utf8').on('data', (text) => { err = (err + text).slice(-4000); });
    child.on('close', (code) => done(code === 0, err));
  });
}

// 算副本的指纹。和 C.checkTree 是同一个算法，要改两边一起改（test/copy-diff.test.mjs 会比）；后台里用这个，那个会把整个后台卡住
export async function treeOf(dir, { wait } = {}) {
  const tmp = fs.mkdtempSync(path.join(C.STATE, 'check-'));
  const env = { ...process.env, GIT_INDEX_FILE: path.join(tmp, 'index') };
  const run = async (...args) => {
    const { ok, out, err } = await git(dir, args, { env, wait });
    if (!ok) throw new Error(err || `git ${args.join(' ')} 没成功`);
    return out;
  };
  try {
    await run('read-tree', 'HEAD');
    await run('add', '-A');
    return await run('write-tree');
  } finally {
    // Windows 上刚停掉的进程还会占着文件一会儿，多试几次。还是清不掉也不影响算出来的指纹
    await fs.promises.rm(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }).catch(() => {});
  }
}

// 路径里有引号、换行这类字符时，git 会加上引号再转义，换回原样
const ESCAPED = { a: '\x07', b: '\b', t: '\t', n: '\n', v: '\v', f: '\f', r: '\r' };
const plainPath = (name) => (name.startsWith('"')
  ? name.slice(1, -1).replace(/\\([0-7]{3}|.)/g, (_, c) => (c.length === 3 ? String.fromCharCode(parseInt(c, 8)) : ESCAPED[c] ?? c))
  : name);

// 「diff --git a/甲 b/甲」里的路径。路径里可能有空格、有「 b/」，不能按空格切；两边一样长，从正中间分开。
// 改了名的两边不一样，要看后面的「rename to」
function headPath(line) {
  const both = line.slice('diff --git '.length);
  return plainPath(both.slice(0, (both.length - 1) / 2)).slice('a/'.length);
}

// 「@@」前面的几行：是新加的、删掉的，还是改了名
function readHeader(file, line) {
  const [, what, name] = /^(new file|deleted file|rename from|rename to) (.+)$/s.exec(line) || [];
  if (what === 'new file') file.state = 'added';
  if (what === 'deleted file') file.state = 'deleted';
  if (what === 'rename from') Object.assign(file, { state: 'renamed', was: plainPath(name) });
  if (what === 'rename to') file.path = plainPath(name);
}

// 收 git diff 的输出：读到一段叫一次 take，读完叫 end。text 是放进来的文字，files 每个文件一项，先后和 text 里一样
function cutter() {
  const lines = []; // 放进来的每一行
  const files = [];
  let used = 0; // 已经放了多大
  let full = false; // 加起来放满了
  let cur = null; // 正在读的文件：total 一共几行，shown 放进来的，bytes 它们多大，long 里面几行截短了，inHunk 读过「@@」了，over 放不下了
  let half = []; // 正在读的那一行，读到的几截
  let size = 0; // 这一行到现在多长

  // 一个文件读完了，没放全的在末尾说一声。加起来放不下的，连同后面的，都只留第一行
  function close() {
    if (!cur) return;
    full ||= used + cur.bytes > MAX_BYTES;
    const shown = full ? cur.shown.slice(0, 1) : cur.shown;
    const cut = cur.total - shown.length;
    const long = full ? 0 : cur.long;
    lines.push(...shown);
    if (cut) lines.push(full ? '（改动太多，这个文件没放进来）' : `（这个文件太长，还有 ${cut} 行没放进来）`);
    if (long) lines.push(`（有 ${long} 行太长，只放了前面 ${MAX_LINE} 个字）`);
    if (!full) used += cur.bytes;
    files.push({ ...cur.file, cut, long });
    cur = null;
  }

  function read(raw) {
    const line = raw.toString('utf8');
    if (line.startsWith('diff --git ')) {
      close();
      cur = { file: { path: headPath(line), state: 'changed', add: 0, del: 0 }, total: 0, shown: [], bytes: 0, long: 0, inHunk: false, over: false };
    }
    if (!cur) return;
    cur.total += 1;
    if (line.startsWith('@@')) cur.inHunk = true;
    else if (!cur.inHunk) readHeader(cur.file, line);
    else if (line[0] === '+') cur.file.add += 1;
    else if (line[0] === '-') cur.file.del += 1;
    if (cur.over) return;
    const kept = clip(line, MAX_LINE);
    const bytes = Buffer.byteLength(kept) + 1;
    cur.over = cur.total > MAX_FILE_LINES || cur.bytes + bytes > MAX_FILE_BYTES;
    if (cur.over) return;
    cur.shown.push(kept);
    cur.bytes += bytes;
    if (kept !== line) cur.long += 1;
    cur.over = full; // 前面已经放满了，只要第一行
  }

  return {
    take(chunk) {
      let from = 0;
      for (;;) {
        const at = chunk.indexOf(10, from); // 10 是换行
        const piece = chunk.subarray(from, at < 0 ? chunk.length : at);
        if (size < LINE_BYTES) half.push(piece.subarray(0, LINE_BYTES - size));
        size += piece.length;
        if (at < 0) return;
        read(Buffer.concat(half));
        half = [];
        size = 0;
        from = at + 1;
      }
    },
    end() {
      if (size) read(Buffer.concat(half));
      close();
      return { text: lines.join('\n').trimEnd(), files };
    },
  };
}

// --numstat -z 里行数写成「-」的，是图片这类没有行数的文件。改了名的，后面另跟两段路径：原来的、现在的
function binaries(out) {
  const parts = out.split('\0');
  return new Set(parts.flatMap((row, i) => (row.startsWith('-\t-\t') ? row.slice(4) || parts[i + 2] : [])));
}

// 副本里的改动，和收下以后会合进项目的一样：已经提交在副本分支上的（收下过、没合进去的）、还没提交的、新加的文件都在里面。
// tree 是看到的那份内容的指纹，收下时拿它核对后来有没有又变过。改动直接拿指纹那份内容去比，两样才一定对得上
async function readCopy(job, wait) {
  const ask = async (dir, ...args) => (await git(dir, args, { wait })).out; // 没有就是空的
  const tree = await treeOf(job.worktree, { wait });
  // 从副本和项目现在的版本分开的地方算起，别人后来合进项目的不算进来。副本正合着项目的新版本（在解决冲突）时，那边的也算已经有了
  const main = await ask(job.repo, 'rev-parse', '-q', '--verify', 'HEAD');
  const merging = await ask(job.worktree, 'rev-parse', '-q', '--verify', 'MERGE_HEAD');
  const base = await ask(job.worktree, 'merge-base', main, 'HEAD', ...(merging ? [merging] : [])) || job.start;
  if (!base) throw new Error('找不到副本是从哪个版本开始改的');

  const diff = (flags, take) =>
    git(job.worktree, ['-c', 'core.quotepath=false', 'diff', ...PLAIN, ...flags, base, tree, '--'], { wait, take });
  const reader = cutter();
  const [patch, stat] = await Promise.all([diff([], reader.take), diff(['--numstat', '-z'])]);
  for (const { ok, err } of [patch, stat]) if (!ok) throw new Error(err || '读改动失败');
  const { text, files } = reader.end();
  const binary = binaries(stat.out);
  for (const f of files) {
    if (binary.has(f.path)) Object.assign(f, { add: null, del: null });
    f.test = [f.path, f.was].some((p) => p && isTestFile(p)); // 从测试文件夹里搬走的也算，验收单也是两边都看
  }
  return { diff: text || '（没有改动）', tree, files };
}

const reading = new Map(); // 正在算的：单号 → 结果。同一张单连点两下，等的是同一份

// { diff, tree, files }，读不出来就抛错。wait 是每条 git 命令最多等多久，测试用
export function copyDiff(job, { wait } = {}) {
  if (!reading.has(job.id)) reading.set(job.id, readCopy(job, wait).finally(() => reading.delete(job.id)));
  return reading.get(job.id);
}
