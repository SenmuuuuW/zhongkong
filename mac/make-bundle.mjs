// 生成 mac/bundle/：软件里带的中控代码和官方 Node。打包软件前跑，GitHub 上的打包流程会自动跑。
//   node mac/make-bundle.mjs --platform darwin|win32 --arch arm64|x64
// 怎么用这些文件见 bundle.js。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import https from 'node:https';
import zlib from 'node:zlib';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { pipeline } from 'node:stream/promises';
import { fileURLToPath } from 'node:url';

// nodejs.org 的 24 LTS。要升级就手改这里，下载后会和官方的 SHASUMS256.txt 核对
export const NODE_VERSION = '24.24.0';

const SELF = fileURLToPath(import.meta.url);
const REPO = path.resolve(path.dirname(SELF), '..');
const OUT = path.join(REPO, 'mac', 'bundle');
const SKIP_DIRS = ['docs/', 'test/', '.github/', 'mac/'];
const SKIP_FILES = ['试跑.command', '打包Mac软件.command'];
// mac/ 里只带「中控通知」小程序的源码和图标：电脑上有系统开发工具时，中控会自己编译它（lib/notify.mjs）
const KEEP_MAC = ['mac/notifier/', 'mac/icon.png'];

export function parseArgs(argv) {
  const opts = {};
  for (let i = 0; i < argv.length; i += 2) {
    const name = { '--platform': 'platform', '--arch': 'arch' }[argv[i]];
    if (!name) throw new Error(`不认识的参数：${argv[i]}`);
    opts[name] = argv[i + 1];
  }
  if (!['darwin', 'win32'].includes(opts.platform)) throw new Error('--platform 只能是 darwin 或 win32');
  if (!['arm64', 'x64'].includes(opts.arch)) throw new Error('--arch 只能是 arm64 或 x64');
  return opts;
}

// 官方压缩包的名字，和里面那个 node 程序的位置
export function nodeArchive({ platform, arch, version = NODE_VERSION }) {
  const base = `node-v${version}-${platform === 'win32' ? 'win' : 'darwin'}-${arch}`;
  return platform === 'win32'
    ? { file: `${base}.zip`, member: `${base}/node.exe` }
    : { file: `${base}.tar.xz`, member: `${base}/bin/node` };
}

export function expectedSha(sums, file) {
  for (const line of sums.split(/\r?\n/)) {
    const m = line.match(/^([0-9a-f]{64})\s+\*?(\S+)$/);
    if (m && m[2] === file) return m[1];
  }
  throw new Error(`SHASUMS256.txt 里没有 ${file}`);
}

export const isBundled = (rel) => KEEP_MAC.some((keep) => rel.startsWith(keep))
  || (!SKIP_DIRS.some((dir) => rel.startsWith(dir)) && !SKIP_FILES.includes(rel));

// git 记着的文件。能不能执行也以 git 为准：Windows 的磁盘上没有这个标记
export function trackedFiles(repo) {
  const out = execFileSync('git', ['ls-files', '-s', '-z'], { cwd: repo, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  return out.split('\0').filter(Boolean).map((row) => {
    const tab = row.indexOf('\t');
    const mode = row.slice(0, 6);
    const rel = row.slice(tab + 1);
    if (mode !== '100644' && mode !== '100755') throw new Error(`「${rel}」不是普通文件（${mode}），不能打进软件`);
    return { path: rel, exec: mode === '100755' };
  });
}

const sha256 = (data) => createHash('sha256').update(data).digest('hex');

export function copyCode({ repo, out }) {
  const files = [];
  for (const f of trackedFiles(repo).filter((x) => isBundled(x.path))) {
    const data = fs.readFileSync(path.join(repo, ...f.path.split('/')));
    const to = path.join(out, ...f.path.split('/'));
    fs.mkdirSync(path.dirname(to), { recursive: true });
    fs.writeFileSync(to, data, { mode: f.exec ? 0o755 : 0o644 });
    files.push({ path: f.path, sha256: sha256(data), exec: f.exec });
  }
  return files;
}

export function codeVersion(repo) {
  const text = fs.readFileSync(path.join(repo, 'app', 'server.mjs'), 'utf8');
  const version = text.match(/^export const ZK_VERSION = '([^']*)'/m)?.[1];
  if (!version) throw new Error('app/server.mjs 里没找到 ZK_VERSION');
  return version;
}

function get(url) {
  return new Promise((resolve, reject) => {
    const req = https.get(url, { timeout: 60000 }, (res) => {
      if (res.statusCode === 200) return resolve(res);
      res.resume();
      reject(new Error(`下载失败（${res.statusCode}）：${url}`));
    });
    req.on('timeout', () => req.destroy(new Error(`下载超时：${url}`)));
    req.on('error', reject);
  });
}

async function getText(url) {
  let text = '';
  const res = await get(url);
  res.setEncoding('utf8');
  for await (const chunk of res) text += chunk;
  return text;
}

async function hashFile(file) {
  const hash = createHash('sha256');
  for await (const chunk of fs.createReadStream(file)) hash.update(chunk);
  return hash.digest('hex');
}

// Windows 上点名用系统自带的 tar：Git Bash 里的那个 tar 不会解 zip
const tarCommand = () => (process.platform === 'win32'
  ? path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe')
  : 'tar');

async function fetchNode({ platform, arch, out }) {
  const { file, member } = nodeArchive({ platform, arch });
  const base = `https://nodejs.org/dist/v${NODE_VERSION}/`;
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'zk-bundle-'));
  try {
    console.log(`下载 ${file}…`);
    const want = expectedSha(await getText(base + 'SHASUMS256.txt'), file);
    const archive = path.join(tmp, file);
    await pipeline(await get(base + file), fs.createWriteStream(archive));
    const got = await hashFile(archive);
    if (got !== want) throw new Error(`${file} 校验不对：应该是 ${want}，实际是 ${got}`);
    execFileSync(tarCommand(), ['-xf', file, member], { cwd: tmp, stdio: 'inherit' });
    const program = path.join(tmp, ...member.split('/'));
    const sha = await hashFile(program);
    await pipeline(fs.createReadStream(program), zlib.createGzip({ level: 9 }), fs.createWriteStream(out));
    return { version: NODE_VERSION, sha256: sha };
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

async function main() {
  const { platform, arch } = parseArgs(process.argv.slice(2));
  fs.rmSync(OUT, { recursive: true, force: true });
  fs.mkdirSync(OUT, { recursive: true });
  const files = copyCode({ repo: REPO, out: path.join(OUT, 'code') });
  const node = await fetchNode({ platform, arch, out: path.join(OUT, 'node.gz') });
  const version = codeVersion(REPO);
  fs.writeFileSync(path.join(OUT, 'manifest.json'), JSON.stringify({ version, node, files }, null, 2) + '\n');
  const mb = (n) => (n / 1024 / 1024).toFixed(1) + ' MB';
  const codeSize = files.reduce((sum, f) => sum + fs.statSync(path.join(OUT, 'code', ...f.path.split('/'))).size, 0);
  console.log(`做好了：中控 ${version}（${files.length} 个文件，${mb(codeSize)}），Node ${node.version} ${platform} ${arch}（压缩后 ${mb(fs.statSync(path.join(OUT, 'node.gz')).size)}）`);
}

if (process.argv[1] && fs.realpathSync(process.argv[1]) === fs.realpathSync(SELF)) {
  main().catch((e) => {
    console.error('没做成：' + e.message);
    process.exitCode = 1;
  });
}
