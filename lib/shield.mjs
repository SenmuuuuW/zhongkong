// 跑测试时的保护：测试跑的是 AI 刚写的代码，Mac 上关在系统自带的 sandbox-exec 里跑。
// 能用的：副本、这一次的临时文件夹、自己开的本机服务、装好的开发工具。
// 不能的：上网、连开跑之前就开着的本机服务（中控的网页也在内）、读用户的文件和登录凭证、写别处、碰别的软件和终端窗口。
// Windows 和别的系统没有这层。
//
// 规则是在真的 Mac 上一条条试出来的，要改先对着 test/shield.test.mjs 里的坏事清单跑一遍：
// 后写的盖过先写的，先后不能换；network* 的 local 和 remote 写进同一条，会变成能上外网。
// 有一样这里拦不住：在临时文件夹里建好 Git 仓库，整个文件夹改名搬进副本，沙箱只看得到最外面那层的名字。
// 那一样靠跑完以后清掉（lib/run-checks.mjs 的 sweeper），和对着副本跑 git 之前先查（lib/core.mjs 的 git）
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { insidePath, platformName, spawnSync, userHome } from './platform.mjs';

const SANDBOX = '/usr/bin/sandbox-exec';
const NETSTAT = '/usr/sbin/netstat';

// 带进去的环境变量只有这些，用户的钥匙、口令多半也在环境变量里
const KEEP = /^(PATH|LANG|LC_\w+|TZ|TERM|USER|LOGNAME|SHELL|CI|NODE_ENV|FORCE_COLOR|NO_COLOR|JAVA_HOME|DEVELOPER_DIR|SDKROOT)$/;
// 工具自己的文件夹：HOME 换掉以后，靠这些变量找得回来
const TOOLS = { NVM_DIR: '.nvm', VOLTA_HOME: '.volta', PYENV_ROOT: '.pyenv', RBENV_ROOT: '.rbenv', ASDF_DATA_DIR: '.asdf', CARGO_HOME: '.cargo', RUSTUP_HOME: '.rustup', GOPATH: 'go', BUN_INSTALL: '.bun' };

const quote = (s) => JSON.stringify(s);
const real = (p) => { try { return fs.realpathSync(p); } catch { return path.resolve(p); } };
const subpaths = (dirs) => dirs.map((d) => `(subpath ${quote(d)})`).join(' ');

export function shieldKind(platform = process.platform) {
  return platformName(platform) === 'mac' && fs.existsSync(SANDBOX) ? 'mac' : 'none';
}

// Node 装在哪：…/bin/node 的上一级（npm 在旁边的 lib 里）。软件自带的是 _zhongkong/runtime/node，
// 再往上一级就是整个中控，记录和口令都在里面，只能给 runtime 这一层
function runtimeDir(runtime) {
  const dir = path.dirname(real(runtime));
  return path.basename(dir) === 'bin' ? path.dirname(dir) : dir;
}

// 副本的 node_modules 是连到原项目那份的，把真的那份给它读。连到别处的不给：测试自己就能在副本里建一个指到任何地方的快捷方式
function linkedModules(copy, gitDirs) {
  const link = path.join(copy, 'node_modules');
  try {
    if (!fs.lstatSync(link).isSymbolicLink()) return [];
    const dir = fs.realpathSync(link);
    return gitDirs.some((git) => real(path.join(path.dirname(git), 'node_modules')) === dir) ? [dir] : [];
  } catch {
    return [];
  }
}

// 本机现在开着哪些 tcp 端口，别的用户、系统开的也在内（lsof 看不全）。查不到就抛错：不能不拦就跑
function listening(netstat = NETSTAT) {
  const r = spawnSync(netstat, ['-an', '-p', 'tcp'], { encoding: 'utf8', timeout: 5000, maxBuffer: 64 * 1024 * 1024 });
  if (r.status !== 0) throw new Error('查不到本机开着哪些服务，没法拦住它们，所以没跑');
  return r.stdout.split('\n').filter((l) => /\bLISTEN\b/.test(l)).map((l) => Number(l.trim().split(/\s+/)[3]?.split('.').pop()));
}

// copy 副本，tmp 这一次的临时文件夹，gitDirs 原仓库的 .git（副本是工作树，git 要读它），state 中控自己的记录，
// port 中控网页的端口，可以给几个，没开着也拦：测试连得上，就能打开网页拿到口令、替用户点按钮。返回 { profile, env }
export function shield({ copy, tmp, gitDirs = [], state = null, home = userHome(), port = 7788, runtime = process.execPath, netstat }) {
  copy = real(copy);
  tmp = real(tmp);
  home = real(home);
  gitDirs = gitDirs.map(real);
  const env = {};
  for (const [k, v] of Object.entries(process.env)) if (KEEP.test(k)) env[k] = v;
  const tools = [];
  for (const [k, d] of Object.entries(TOOLS)) {
    const dir = process.env[k] || path.join(home, d);
    if (!fs.existsSync(dir)) continue;
    env[k] = dir;
    tools.push(real(dir));
  }
  Object.assign(env, {
    HOME: tmp, TMPDIR: tmp, TMP: tmp, TEMP: tmp, XDG_CACHE_HOME: `${tmp}/cache`, GOCACHE: `${tmp}/go-build`,
    npm_config_cache: `${tmp}/npm`, npm_config_update_notifier: 'false', PYTHONDONTWRITEBYTECODE: '1',
  });
  // 用户文件夹和它外面的几层不能整个打开：有人把 GOPATH 就设成用户文件夹
  const reads = [copy, tmp, ...gitDirs, ...tools, runtimeDir(runtime), ...linkedModules(copy, gitDirs)]
    .filter((d) => d !== '/' && d !== home && !insidePath(home, d));
  // 副本里任何一层的这几样都不许写，大小写怎么写都算：以后在副本里跑的 git、打开副本的编辑器和 Claude Code，会照里面的设置执行命令
  const letter = (c) => (c === '.' ? '[.]' : `[${c}${c.toUpperCase()}]`);
  const inCopy = (name) => `(regex #"^${copy.replace(/[\\^$.*+?()[\]{}|]/g, '\\$&').replaceAll('"', '.')}/(.*/)?[.]${[...name].map(letter).join('')}(/|$)")`;
  // 开跑之前就开着的本机服务一个都不许连：代理连上就等于能上网，调试端口、数据库、中控网页也都在里面。只能连自己开的
  const ports = [...new Set([port, listening(netstat)].flat().map(Number).filter((n) => n > 0 && n < 65536))];
  // 工具文件夹里的登录凭证不给读。副本里的不拦：那是项目自己的文件，写代码的本来就看得到
  const profile = `(version 1)
(allow default)
(deny network*)
(allow network-bind (local ip "*:*"))
(allow network-inbound (local ip "localhost:*"))
(allow network-outbound (remote tcp "localhost:*"))
(allow network* (local unix-socket (subpath ${quote(tmp)})) (remote unix-socket (subpath ${quote(tmp)})))
(deny network-outbound ${ports.map((p) => `(remote ip "localhost:${p}")`).join(' ')})
(deny file-write*)
(allow file-write* ${subpaths([copy, tmp])} (literal "/dev/null") (literal "/dev/zero") (literal "/dev/tty") (literal "/dev/dtracehelper") (regex #"^/dev/fd/"))
(deny file-write* (literal ${quote(copy)}) ${['git', 'claude', 'husky', 'vscode', 'mcp.json'].map(inCopy).join(' ')})
(deny file-read* (subpath ${quote(home)}) (subpath "/private/tmp") (subpath "/private/var/folders") (subpath "/Volumes") (subpath "/Users/Shared"))
(allow file-read-metadata)
(allow file-read* ${subpaths(reads)})
${state ? `(deny file-read* (subpath ${quote(real(state))}))\n` : ''}(deny file-read* file-write* (regex #"^/dev/ttys"))
(deny file-read* (regex #"/(credentials([.]toml)?|[.]npmrc|[.]netrc|[.]git-credentials)$"))
(allow file-read* ${subpaths([copy, tmp])})
(deny sysctl-read (sysctl-name-regex #"^kern[.]procargs"))
(deny signal)
(allow signal (target same-sandbox))
(deny process-info*)
(allow process-info* (target same-sandbox))
(deny appleevent-send)
(deny job-creation)
(deny lsopen)
(deny user-preference-write)
(deny mach-lookup)
(allow mach-lookup (global-name "com.apple.system.opendirectoryd.libinfo") (global-name "com.apple.system.opendirectoryd.membership") (global-name "com.apple.system.logger") (global-name "com.apple.system.notification_center") (global-name "com.apple.logd") (global-name "com.apple.diagnosticd") (global-name "com.apple.trustd.agent") (global-name "com.apple.FSEvents") (global-name "com.apple.SystemConfiguration.configd") (global-name "com.apple.bsd.dirhelper") (global-name "com.apple.PowerManagement.control"))
`;
  return { profile, env };
}

// 把一条命令包进保护里，连同这一次用的临时文件夹。opts 是上面 shield 要的那些，tmp 在这里新建。
// 返回 { argv, env, clean }；跑完、超时、被打断都要叫 clean，把临时文件夹删掉
export function shielded(argv, opts) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'zk-'));
  // 刚停掉的进程可能还在写最后几个文件，删不动就再试几次。还是删不掉也不影响这次的结果
  const clean = () => { try { fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); } catch {} };
  try {
    const { profile, env } = shield({ ...opts, tmp });
    return { argv: [SANDBOX, '-p', profile, ...argv], env, clean };
  } catch (e) {
    clean();
    throw e;
  }
}
