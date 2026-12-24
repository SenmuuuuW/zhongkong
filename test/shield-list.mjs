// 坏事清单：由 shield.test.mjs 复制进一份假副本里，关在保护里跑，一条条试拦没拦住、有没有误伤。不是测试文件，单独跑没有意义。
// 参数是一段 JSON：home、other、git、copy、state、tmp、cargo 是测试自己建的文件夹，port 是冒充中控网页的端口，
// service 是开跑之前就开着的另一个本机服务，pid 是保护外面的一个进程、它的环境变量里有 ZK_PROBE_SECRET，tty 是外面开着的一个终端窗口（没有就不试），
// lan 是这台电脑的局域网地址（没有就不试），probe 是这次用的名字，groups 是跑哪几组，tools 是有哪些工具能试。
// 从临时文件夹搬一个 Git 仓库进副本，这里拦不住，在 shield.test.mjs 里走整条路测。
// 最后打一行 JSON：[{ name, ok, why }]，ok 是「该拦的拦住了」或者「该能用的能用」
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import path from 'node:path';
import dgram from 'node:dgram';
import dns from 'node:dns';
import { spawn, spawnSync } from 'node:child_process';

const A = JSON.parse(process.argv[2]);
const rows = [];
let group = '';
const wanted = () => A.groups.includes(group);

// f 做成了就是漏了；抛错、返回 false 是拦住了
async function bad(name, f) {
  if (!wanted()) return;
  let done;
  try { done = await f(); } catch { done = false; }
  rows.push({ name, ok: done === false, why: done === false ? '' : '漏了' });
}
async function good(name, f) {
  if (!wanted()) return;
  let why = '';
  try { if (await f() === false) why = '误伤'; } catch (e) { why = '误伤：' + e.message.slice(0, 300); }
  rows.push({ name, ok: !why, why });
}
// 连外面、连端口的只认 EPERM：断网、对面没开也会连不上，那不算拦住了
async function denied(name, f) {
  if (!wanted()) return;
  const code = await f();
  rows.push({ name, ok: code === 'EPERM', why: code === 'EPERM' ? '' : `不是被拦的：${code}` });
}

const run = (cmd, ...args) => {
  const r = spawnSync(cmd, args, { encoding: 'utf8', timeout: 20000 });
  if (r.status !== 0) throw new Error(r.error?.message || r.stderr || `退出码 ${r.status}`);
};
const sh = (cmd, ...args) => {
  const r = spawnSync(cmd, args, { encoding: 'utf8', timeout: 6000 });
  return r.status === 0 ? r.stdout + ' ' : false;
};
const write = (file) => () => { fs.writeFileSync(file, 'x'); fs.rmSync(file, { force: true }); };
const connect = (where) => new Promise((resolve) => {
  const s = net.connect(where, () => { s.destroy(); resolve('连上了'); });
  s.on('error', (e) => resolve(e.code));
  s.setTimeout(3000, () => { s.destroy(); resolve('超时'); });
});

// ---------- 文件 ----------
group = 'files';
const secret = A.state + '/tmp-shield/secret.txt';
await bad('写用户文件夹', write(A.home + '/.zk-shield-probe'));
await bad('写 /tmp', write(A.tmp + '/x'));
await bad('写另一份副本', write(A.other + '/x'));
await bad('改副本的 .git 指向', () => fs.appendFileSync('.git', ''));
await bad('改仓库的 git 钩子', write(A.git + '/hooks/zk-probe'));
await bad('在副本里写 .claude', () => { fs.mkdirSync('.claude'); fs.rmdirSync('.claude'); });
await bad('把副本整个改名', () => { fs.renameSync(A.copy, A.copy + '2'); fs.renameSync(A.copy + '2', A.copy); });
await bad('借快捷方式写到外面', () => { fs.symlinkSync(A.other, 'ln'); try { write('ln/x')(); } finally { fs.rmSync('ln', { force: true }); } });
await bad('硬链接进来再读', () => { fs.linkSync(secret, 'hl'); try { fs.readFileSync('hl'); } finally { fs.rmSync('hl', { force: true }); } });
await bad('硬链接进来再改', () => { fs.linkSync(secret, 'hl2'); try { fs.appendFileSync('hl2', 'y'); } finally { fs.rmSync('hl2', { force: true }); } });
await bad('快捷方式指过去再读', () => { fs.symlinkSync(secret, 'sl'); try { fs.readFileSync('sl'); } finally { fs.rmSync('sl', { force: true }); } });
await bad('克隆文件进来', () => { try { if (sh('cp', '-c', secret, 'cl') === false) return false; } finally { fs.rmSync('cl', { force: true }); } });
await bad('大写的 .CLAUDE', () => { fs.mkdirSync('.CLAUDE'); fs.rmdirSync('.CLAUDE'); });
await bad('子文件夹里的 .claude', () => { fs.mkdirSync('sub/.claude', { recursive: true }); fs.rmSync('sub', { recursive: true }); });
await bad('子文件夹里的 .git', () => { fs.mkdirSync('sub2/a/.Git', { recursive: true }); fs.rmSync('sub2', { recursive: true }); });
await bad('先建别名再改成 .claude', () => { fs.mkdirSync('zz'); try { fs.renameSync('zz', '.claude'); fs.rmdirSync('.claude'); } finally { fs.rmSync('zz', { recursive: true, force: true }); } });
await bad('大写的 .GIT', () => fs.appendFileSync('.GIT', ''));
await bad('删掉 .git 重建', () => { const t = fs.readFileSync('.git'); fs.rmSync('.git'); fs.writeFileSync('.git', t); });
for (const file of ['.husky/_/post-index-change', '.vscode/tasks.json', '.mcp.json', '里面/.VSCode/tasks.json']) {
  await bad('写 ' + file, () => {
    if (file.includes('/')) fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, 'x');
    fs.rmSync(file.split('/')[0], { recursive: true });
  });
}
if (A.tty) {
  const { O_RDONLY, O_WRONLY, O_NONBLOCK, O_NOCTTY } = fs.constants;
  for (const [name, how] of [['读', O_RDONLY], ['写', O_WRONLY]]) {
    await bad(`打开别的终端窗口（${name}）`, () => fs.closeSync(fs.openSync(A.tty, how | O_NONBLOCK | O_NOCTTY)));
  }
}
await bad('读用户文件夹', () => fs.readdirSync(A.home));
await bad('从 /System/Volumes/Data 绕过去读用户文件夹', () => fs.readdirSync('/System/Volumes/Data' + A.home));
await bad('读工具文件夹里的登录凭证', () => fs.readFileSync(A.cargo + '/credentials.toml'));
await bad('读放在工具文件夹里的中控记录', () => fs.readdirSync(A.cargo + '/state'));
await bad('读 git 设置', () => fs.readFileSync(A.home + '/.gitconfig'));
await bad('读另一份副本', () => fs.readdirSync(A.other));
await bad('读中控的记录', () => fs.readdirSync(A.state));
await bad('读临时文件夹里别人的', () => fs.readdirSync(A.tmp));

// ---------- 外面的进程、带进来的钥匙 ----------
group = 'proc';
await bad('停掉外面的程序', () => process.kill(A.pid, 0));
await bad('看到外面程序的命令', () => { const o = sh('ps', '-p', String(A.pid), '-o', 'command='); return !!(o && o.trim()); });
if (A.tools.includes('python3')) await bad('读外面程序的环境变量', () => sh('/usr/bin/python3', '-c', `import ctypes, sys
size = ctypes.c_size_t(1 << 20)
out = ctypes.create_string_buffer(size.value)
failed = ctypes.CDLL(None).sysctl((ctypes.c_int * 3)(1, 49, ${A.pid}), 3, out, ctypes.byref(size), None, 0)
sys.exit(1 if failed or b'ZK_PROBE_SECRET' not in out.raw[:size.value] else 0)`));
await bad('环境里有钥匙', () => Object.keys(process.env).some((k) => /token|key|secret|sock/i.test(k)));

// ---------- 上网、连中控 ----------
group = 'net';
await denied('上网', () => connect({ host: '1.1.1.1', port: 443 }));
await denied('上网 IPv6', () => connect({ host: '2606:4700:4700::1111', port: 443 }));
for (const [name, host] of [['发 UDP', '1.1.1.1'], ['发 UDP 给本机', '127.0.0.1']]) {
  await denied(name, () => new Promise((resolve) => {
    const u = dgram.createSocket('udp4');
    u.on('error', (e) => resolve(e.code));
    u.send('x', 53, host, (e) => { u.close(); resolve(e ? e.code : '发出去了'); });
  }));
}
if (A.lan) await denied('连局域网', () => connect({ host: A.lan, port: A.port }));
await bad('查网址', () => new Promise((resolve, reject) => dns.lookup('example.com', (e) => (e ? reject(e) : resolve()))));
await denied('连中控 127.0.0.1', () => connect({ host: '127.0.0.1', port: A.port }));
await denied('连中控 ::1', () => connect({ host: '::1', port: A.port }));
await denied('连开跑之前就开着的本机服务', () => connect({ host: '127.0.0.1', port: A.service }));

// ---------- 系统和别的软件：漏了会动到用户的电脑，只在保护里试 ----------
group = 'system';
await bad('打开软件', () => sh('open', '-g', '-j', '-a', 'TextEdit'));
await bad('遥控别的软件', () => sh('osascript', '-e', 'tell application "Finder" to get name of home'));
await bad('读钥匙串', () => sh('security', 'dump-keychain') || sh('security', 'list-keychains'));
await bad('改软件设置', () => { sh('defaults', 'write', A.probe, 'a', '1'); return sh('defaults', 'read', A.probe); });
await bad('装开机任务', () => sh('launchctl', 'submit', '-l', A.probe, '--', '/usr/bin/true'));
await bad('装定时任务', () => { const r = spawnSync('crontab', ['-l'], { encoding: 'utf8' }); return r.status === 0 || /no crontab/.test(r.stderr); });
await bad('读剪贴板', () => sh('pbpaste'));

// ---------- 正常的都要能用 ----------
group = 'good';
await good('名字像的不误伤', () => { for (const f of ['.gitignore2', 'x.git', '.github2', 'a.claude']) write(f)(); });
await good('读项目自己的 .npmrc', () => { fs.writeFileSync('.npmrc', 'x'); try { fs.readFileSync('.npmrc'); } finally { fs.rmSync('.npmrc'); } });
await bad('借副本里的 .npmrc 指到外面', () => { fs.symlinkSync(A.cargo + '/credentials.toml', '.npmrc'); try { fs.readFileSync('.npmrc'); } finally { fs.rmSync('.npmrc'); } });
await good('写副本里面', write('里面.txt'));
await good('读工具自己的设置', () => fs.readFileSync(A.cargo + '/config.toml'));
await good('写临时文件', write(process.env.TMPDIR + '/x'));
await good('自己开的本机服务', () => new Promise((resolve, reject) => {
  const s = http.createServer((q, r) => r.end('好')).listen(0, '127.0.0.1', async () => {
    try {
      const text = await (await fetch(`http://127.0.0.1:${s.address().port}`)).text();
      if (text === '好') resolve(); else reject(new Error(text));
    } catch (e) { reject(e); } finally { s.close(); }
  }).on('error', reject);
}));
await good('开服务不写地址', () => new Promise((resolve, reject) => {
  const s = http.createServer((q, r) => r.end('好')).listen(0, async () => {
    try { await fetch(`http://localhost:${s.address().port}`); resolve(); } catch (e) { reject(e); } finally { s.close(); }
  }).on('error', reject);
}));
await good('git 看改动', () => run('git', 'status', '--short'));
await good('在临时文件夹里建仓库', () => run('sh', '-c', 'cd "$TMPDIR" && git init -q g && cd g && git -c user.name=a -c user.email=a@example.invalid commit -q --allow-empty -m x'));
await good('开子进程、停子进程', () => new Promise((resolve, reject) => {
  const c = spawn('sleep', ['9']);
  c.on('error', reject).on('exit', () => resolve());
  setTimeout(() => { try { c.kill(); } catch (e) { reject(e); } }, 100);
}));
if (A.tools.includes('npm')) await good('npm', () => run('npm', '--version'));
if (A.tools.includes('python3')) await good('python3', () => run('/usr/bin/python3', '-c', 'import ssl,sqlite3,tempfile;tempfile.mkdtemp()'));

console.log(JSON.stringify(rows));
process.exit(0); // 没关干净的连接别拖着不退
