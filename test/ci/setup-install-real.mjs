// 只在 GitHub 的干净机器上跑：用「安装」按钮背后的代码真装三家，再看登录窗口有没有打开。不登录，不用密钥。
// 会往当前用户的主目录装东西，别在自己的电脑上跑。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

if (process.env.GITHUB_ACTIONS !== 'true') {
  console.error('这个检查会真的安装三家工具，只在 GitHub 上跑。');
  process.exit(1);
}
const C = await import('../../lib/core.mjs');
const I = await import('../../lib/setup-install.mjs');
const { getSetup } = await import('../../lib/setup.mjs');
const { resolveCommand } = await import('../../lib/platform.mjs');
const win = process.platform === 'win32';
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
C.ensureDirs();

for (const tool of I.LOGIN_TOOLS) {
  I.startInstall(tool);
  assert.throws(() => I.startInstall('git'), (e) => e.status === 409);
  const lines = new Set();
  let st;
  while ((st = I.getInstallState()).status === 'running') {
    if (st.line) lines.add(st.line);
    await wait(500);
  }
  console.log(`${tool}：${st.status}，用了 ${Math.round((st.endedAt - st.startedAt) / 1000)} 秒，${st.why || '没有报错'}`);
  for (const l of [...lines].slice(-6)) console.log(`  ${l}`);
  assert.equal(st.status, 'done', JSON.stringify(st));
  const setup = getSetup();
  console.log(`  装完的状态：${setup.engines[tool].state} ${setup.engines[tool].version}`);
  assert.notEqual(setup.engines[tool].state, 'missing');
}
assert.equal(getSetup().git.state, 'ready');

// 早先打开的软件里 PATH 还是旧的，也要找得到
if (win) {
  const env = { ...process.env, PATH: `${process.env.SystemRoot}\\System32`, Path: undefined };
  for (const cmd of ['claude', 'codex', 'agy']) console.log(`${cmd} → ${resolveCommand(cmd, ['--version'], { env }).file}`);
}

const ps = (script) => execFileSync('powershell.exe', ['-NoProfile', '-Command', script], { encoding: 'utf8' }).trim();
await I.startLogin('codex');
assert.equal(getSetup().login.tool, 'codex');
const script = path.join(C.STATE, 'tmp', win ? '登录-codex.ps1' : '登录-codex.command');
let seen = '';
for (let i = 0; i < 20 && !seen; i++) {
  await wait(1000);
  try {
    // Windows 上 MainWindowHandle 不是 0，才说明窗口真的看得见
    seen = win
      ? ps(`Get-CimInstance Win32_Process -Filter "Name='powershell.exe'" | Where-Object { $_.CommandLine -like '*-NoExit*' } | ForEach-Object { $p = Get-Process -Id $_.ProcessId; if ($p.MainWindowHandle -ne 0) { "$($p.Id) $($p.MainWindowTitle)" } }`)
      : execFileSync('pgrep', ['-fl', 'codex.* login'], { encoding: 'utf8' }).trim();
  } catch {}
}
console.log(`登录窗口：${seen || '没看到'}；脚本还在：${fs.existsSync(script)}`);
if (win && !seen) console.log(ps(`Get-CimInstance Win32_Process -Filter "Name='powershell.exe'" | Select-Object ProcessId, CommandLine | Format-List`));
assert.ok(seen, '登录窗口没有打开');
process.exit(0);
