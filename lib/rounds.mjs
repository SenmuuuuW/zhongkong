// 循环阵型用的几样东西：从验收输出里认测试数、看测试的配置变没变、比哪一轮好、把副本换回某一轮的内容。
// 只算和换，不派活、不写局的记录，那些在 lib/formation-run.mjs
import fs from 'node:fs';
import path from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import * as C from './core.mjs';
import { platformName } from './platform.mjs';

// ---------- 测试的配置 ----------
// 常见测试框架的配置，按文件名认：改了它，同样的测试命令跑出来的可能不是同一回事。重放判分（lib/replay.mjs）也用这一份。
// package.json 不在里面：它多半写的是别的，要看改了哪几处，见 testPartChanged
export const TEST_CONFIG = /^(?:(?:jest|vitest|playwright|karma|ava|cypress)\.config\.[\w.]+|\.mocharc(?:\.\w+)?|pytest\.ini|conftest\.py|tox\.ini|pyproject\.toml)$/i;

// package.json 从 before 变成 after（都是全文），和测试有关的第一处变化，比如 scripts.test、jest。算的是原有的命令被改、被删，
// 测试框架的配置变了；新加一条命令、改依赖都不算，读不懂的当没变。没有就是空的
export function testPartChanged(before, after) {
  let a;
  let b;
  try {
    [a, b] = [before, after].map((text) => JSON.parse(text.replace(/^\uFEFF/, '')));
  } catch {
    return '';
  }
  const script = Object.keys(a?.scripts ?? {}).find((name) => !isDeepStrictEqual(a.scripts[name], b?.scripts?.[name]));
  if (script !== undefined) return `scripts.${script}`;
  return ['jest', 'vitest', 'mocha', 'ava'].find((key) => !isDeepStrictEqual(a?.[key], b?.[key])) || '';
}

// ---------- 认 node --test 的输出 ----------
// 行首的记号：tap 格式是 #，spec 格式是 \u2139（ℹ）；spec 里没过的那条是 \u2716（✖）
const SUMMARY = /^(?:#|\u2139) (tests|suites|pass|fail|cancelled|skipped|todo) (\d+)$/;
const SPEC_FAILED = /^\u2716 (.+) \(\d+(?:\.\d+)?ms\)$/;
const TAP_FAILED = /^not ok \d+ - (.+)$/;
const MAX_NAMES = 20;
const MAX_LINE = 10000;

// 一段段喂标准输出进来，数出一共几条测试、真的跑了几条（总数减去跳过和待做的）、没过几条、没过的叫什么：{ total, ran, failed, names }。
// tap 和 spec 两种格式都认，一条命令里跑了几次 node --test 的加在一起。认不出来，result() 就是 null
export function testCounter() {
  const names = new Set();
  let found = null;
  let block = null; // 正在读的那一段总数：这几行是连着的，中间插了别的就不是
  let rest = '';

  function readLine(raw) {
    const line = raw.replace(/\x1b\[[0-9;]*m/g, '').trim();
    const [, key, digits] = line.match(SUMMARY) || [];
    const count = Number(digits);
    if (key === 'tests') block = { total: count, failed: 0, counted: false };
    else if (!key) block = null;
    else if (block?.counted) { // 读到 cancelled 就算进去了，后面紧跟着的是跳过和待做的
      if (key === 'skipped' || key === 'todo') found.ran -= count;
    } else if (block && key === 'fail') block.failed = count;
    else if (block && key === 'cancelled') {
      found ??= { total: 0, ran: 0, failed: 0 };
      found.total += block.total;
      found.ran += block.total;
      found.failed += block.failed + count;
      block.counted = true;
    }
    if (key || names.size >= MAX_NAMES) return;
    const tap = line.match(TAP_FAILED)?.[1];
    // 标了 TODO、SKIP 的没过也不算
    const name = tap ? !/(?<!\\)# (?:TODO|SKIP)\b/i.test(tap) && tap.replace(/\\([\\#])/g, '$1') : line.match(SPEC_FAILED)?.[1];
    if (name) names.add(Array.from(name).slice(0, 100).join(''));
  }

  return {
    write(text) {
      const lines = (rest + text).split(/\r?\n/);
      rest = lines.pop().slice(-MAX_LINE); // 一直不换行的（进度条）只留最后一截
      lines.forEach(readLine);
    },
    result() {
      if (rest) readLine(rest);
      rest = '';
      return found && { ...found, names: [...names] };
    },
  };
}

// 最后 max 个字，从整行开始
export function lastPart(text, max) {
  const s = String(text || '').trimEnd();
  if (s.length <= max) return s;
  const part = s.slice(-max);
  return part.slice(part.indexOf('\n') + 1).replace(/^[\uDC00-\uDFFF]/, '');
}

// ---------- 比哪一轮好 ----------
export const passedCount = (step) => step.checks.filter((c) => c.state === 'passed').length;

// 这条命令的结果算不了数的原因：没跑（没登记、没打开自动验收）、跑不起来、超时、自己改了副本里的文件。算数的是空的
export function unusable(c) {
  if (c.state === 'none' || [124, 127].includes(c.code)) return c.note;
  return c.changed ? `它改了副本里的文件 ${c.changed[0]}${c.changed.length > 1 ? ` 等 ${c.changed.length} 个` : ''}` : '';
}

// 没过的命令里一共几条测试没过。有一条命令认不出测试数，就是 null
export function failedTests(step) {
  const failed = step.checks.filter((c) => c.state !== 'passed');
  return failed.every((c) => c.tests) ? failed.reduce((sum, c) => sum + c.tests.failed, 0) : null;
}

// 正数是 a 更好，0 是一样好。先比过了几条命令，一样多再比过了几条测试，两边都认得出测试数的命令才比。
// 不能只看谁没过的少：没过的少、跑的也少，多半是有测试文件没加载
export function compareRounds(a, b) {
  const more = passedCount(a) - passedCount(b);
  if (more) return more;
  const passed = ({ tests }) => tests.ran - tests.failed;
  return a.checks.reduce((sum, c, i) => (c.tests && b.checks[i]?.tests ? sum + passed(c) - passed(b.checks[i]) : sum), 0);
}

// 到现在最好的一轮，一样好的算先做出来的，一轮都没有就是 null。不能算的：没跑过验收的、动了原有测试或测试变少的（barred）、有命令不算数的
export const bestRound = (steps) => steps.filter((s) => Array.isArray(s.checks) && !s.barred && !s.checks.some(unusable))
  .reduce((best, s) => (best && compareRounds(s, best) <= 0 ? best : s), null);

// 下一轮从第几轮的内容接着改：刚做完的不比最好的差就接着它改，差了、测试变少了就回到最好的那一轮
export function nextFrom(steps) {
  const last = steps.at(-1);
  const best = bestRound(steps);
  return last.barred || compareRounds(last, best) < 0 ? best.step : last.step;
}

// ---------- 把副本换回某一轮 ----------
// 把副本从 now 换成 tree（都是 C.checkTree 算的指纹）：后来新加的去掉，删掉的补回来，改过的改回去。
// 用临时索引换，不动真正的索引。被 .gitignore 盖住的不在索引里，不会动
function swapTree(dir, now, tree) {
  const tmp = fs.mkdtempSync(path.join(C.STATE, 'check-'));
  const opts = { env: { ...process.env, GIT_INDEX_FILE: path.join(tmp, 'index') } };
  const git = (...args) => {
    const r = C.git(dir, args, opts);
    if (!r.ok) throw new Error(r.err || `git ${args.join(' ')} 没成功`);
    return r.out;
  };
  // 仓库里存的是什么就写什么。照 Windows 上的习惯换行的话，有的文件换回来以后指纹对不上
  const raw = ['-c', 'core.autocrlf=false', '-c', 'core.eol=lf'];
  try {
    // 哪些文件算被盖住，要按换回的那一轮的 .gitignore 看，所以先换 .gitignore，再记副本现在有什么。
    // 不然这期间 .gitignore 少写了一行，node_modules 这种就会被当成新加的文件删掉
    const rules = git('diff', '--name-status', '--no-renames', '-z', now, tree, '--', ':(glob)**/.gitignore').split('\0');
    const back = [];
    for (let i = 0; i + 1 < rules.length; i += 2) {
      if (rules[i][0] === 'D') fs.rmSync(path.join(dir, rules[i + 1]), { force: true });
      else back.push(rules[i + 1]);
    }
    if (back.length) {
      git('read-tree', tree);
      git(...raw, 'checkout-index', '-f', '--', ...back);
    }
    // 和 C.checkTree 同一个办法：从 HEAD 起，加上副本里现在有的
    git('read-tree', 'HEAD');
    git('add', '-A');
    git(...raw, 'read-tree', '--reset', '-u', tree);
  } finally {
    // Windows 上刚用完的文件会被占着一会儿，要重试。还是清不掉也不影响换没换好
    try { fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); } catch {}
  }
}

// 把副本换成 tree 这个指纹的内容，换完核对，对不上就抛错。本来就一样的不动，返回 null；
// 换了的返回换之前的指纹，那份内容还存在 git 里。
// Windows 上文件会被别的程序占着一会儿，隔一会儿再试，最多约 5 秒；别的系统只试一次
export async function putBack(dir, tree, { platform } = {}) {
  const end = Date.now() + (platformName(platform) === 'win' ? 5000 : 0);
  let before = null;
  for (let delay = 100; ; delay = Math.min(delay * 2, 500)) {
    let why = '换完核对，内容对不上';
    try {
      const now = C.checkTree(dir);
      if (now === tree) return before;
      before ??= now;
      swapTree(dir, now, tree);
      if (C.checkTree(dir) === tree) return before;
    } catch (e) {
      why = e.message;
    }
    if (Date.now() >= end) throw new Error(why);
    await new Promise((r) => setTimeout(r, delay));
  }
}
