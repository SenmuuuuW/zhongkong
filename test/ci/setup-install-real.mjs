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

// Windows 上控制台窗口常挂在别的程序名下，所以比较打开前后真正看得见的窗口
const LIST_WINDOWS = `
Add-Type @"
using System; using System.Text; using System.Collections.Generic; using System.Runtime.InteropServices;
public static class W {
  delegate bool P(IntPtr h, IntPtr l);
  [DllImport("user32.dll")] static extern bool EnumWindows(P p, IntPtr l);
  [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetWindowText(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetClassName(IntPtr h, StringBuilder s, int n);
  public static List<string> All() {
    var r = new List<string>();
    EnumWindows((h, l) => {
      if (IsWindowVisible(h)) {
        var t = new StringBuilder(200); var c = new StringBuilder(200);
        GetWindowText(h, t, 200); GetClassName(h, c, 200);
        r.Add(h.ToInt64() + " " + c + " " + t);
      }
      return true;
    }, IntPtr.Zero);
    return r;
  }
}
"@
[W]::All()
`;
const ps = (script) => execFileSync('powershell.exe', ['-NoProfile', '-Command', '-'], { input: `${script}\n\n`, encoding: 'utf8' }).trim();
const windows = () => ps(LIST_WINDOWS).split(/\r?\n/).filter((l) => /^\d+ (ConsoleWindowClass|CASCADIA_HOSTING_WINDOW_CLASS)/.test(l));
const running = () => {
  try {
    return win
      ? ps(`Get-CimInstance Win32_Process | Where-Object { $_.CommandLine -match 'codex.* login' -and $_.Name -notlike 'powershell*' } | ForEach-Object { "$($_.ProcessId) $($_.CommandLine)" }`)
      : execFileSync('pgrep', ['-fl', 'codex.* login'], { encoding: 'utf8' }).trim();
  } catch { return ''; }
};

const before = win ? windows() : [];
await I.startLogin('codex');
assert.equal(getSetup().login.tool, 'codex');
let login = '';
let fresh = [];
for (let i = 0; i < 15 && !(login && (fresh.length || !win)); i++) {
  await wait(1000);
  login = running();
  if (win) fresh = windows().filter((l) => !before.includes(l));
}
console.log(`登录命令：${login || '没跑起来'}`);
if (win) {
  console.log(`新出现的窗口：${fresh.join('；') || '没有'}`);
  if (process.env.RUNNER_TEMP) ps(`
Add-Type -AssemblyName System.Windows.Forms, System.Drawing
$b = [System.Windows.Forms.Screen]::PrimaryScreen.Bounds
$bmp = New-Object System.Drawing.Bitmap($b.Width, $b.Height)
[System.Drawing.Graphics]::FromImage($bmp).CopyFromScreen($b.Location, [System.Drawing.Point]::Empty, $b.Size)
$bmp.Save((Join-Path $env:RUNNER_TEMP 'login-window.png'))
`);
}
assert.ok(login, '登录命令没有跑起来');
if (win) assert.ok(fresh.length, '登录窗口看不见');
process.exit(0);
