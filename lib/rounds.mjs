// 循环阵型用的几样东西：从验收输出里认测试数、看测试的配置变没变、比哪一轮好、把副本换回某一轮的内容。
// 只算和换，不派活、不写局的记录，那些在 lib/formation-run.mjs
import fs from 'node:fs';
import path from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import * as C from './core.mjs';
import { platformName } from './platform.mjs';

// ---------- 测试的配置 ----------
// 常见测试框架的配置，按文件名认：改了它，同样的测试命令跑出来的可能不是同一回事。重放判分（lib/replay.mjs）也用这两份
export const TEST_CONFIG = /^(?:(?:jest|vitest|playwright|karma|ava|cypress)\.config\.[\w.]+|\.mocharc(?:\.\w+)?|pytest\.ini|conftest\.py|tox\.ini)$/i;
// 这几种里大半写的是别的（依赖、打包），要看改了哪几处，见 testPartChanged
export const MIXED_CONFIG = /^(?:package\.json|pyproject\.toml|setup\.cfg|vite\.config\.\w+)$/i;

// 上面这几种文件从 before 变成 after（都是全文），和测试有关的第一处变化，比如 scripts.test、tool.pytest.ini_options.addopts。
// 没有就是空的
export function testPartChanged(file, before, after) {
  const part = /\.json$/i.test(file) ? jsonPart : /\.(?:toml|cfg)$/i.test(file) ? tomlPart : vitePart;
  return part(before, after);
}

// 算的是原有的命令被改、被删，测试框架的配置变了；新加一条命令、改依赖都不算，读不懂的当没变
function jsonPart(before, after) {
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

// pyproject.toml、setup.cfg 读成「小节.键」到原文的表。值不解析，写了好几行的都接在同一个键后面；注释、空行不算
const NAME = '(?:[\\w-]+|"[^"]*"|\'[^\']*\')(?:\\s*[.:]\\s*(?:[\\w-]+|"[^"]*"|\'[^\']*\'))*';
const SECTION = new RegExp(`^\\[{1,2}\\s*(${NAME})\\s*\\]{1,2}\\s*(?:[#;].*)?$`);
const KEY = new RegExp(`^(${NAME})\\s*=`);
function keysOf(text) {
  const out = {};
  const tidy = (name) => name.replace(/["']/g, '').replace(/\s*[.:]\s*/g, '.');
  let section = '';
  let key = '';
  let quote = ''; // 正在写了好几行的字符串里面，等的是这个引号收尾
  for (const raw of String(text ?? '').replace(/^\uFEFF/, '').split(/\r?\n/)) {
    const line = raw.trim();
    if (!quote) {
      if (!line || /^[#;]/.test(line)) continue;
      const head = line.match(SECTION);
      if (head) {
        [section, key] = [tidy(head[1]), ''];
        continue;
      }
      const name = line.match(KEY);
      if (name) key = [section, tidy(name[1])].filter(Boolean).join('.');
    }
    if (key) out[key] = `${out[key] ?? ''}${line}\n`;
    for (const q of line.match(/"""|'''/g) || []) quote = quote ? (quote === q ? '' : quote) : q;
  }
  return out;
}

// 算的是测试框架、覆盖率的设置变了，跑测试的环境和原有的命令被改、被删；新加一条命令、加依赖都不算。
// Poetry 的 scripts 是装好以后的命令，不是跑测试的
const TEST_TOOL = /^(?:tool\.)?(?:pytest|tox|nox|coverage)\b/i;
const TEST_RUN = /^tool\.(?!poetry\.)(?:.*\.)?(?:envs|scripts|tasks)\.(?!.*dependencies$)/i;
function tomlPart(before, after) {
  const [a, b] = [before, after].map(keysOf);
  return Object.keys({ ...a, ...b }).find((key) => a[key] !== b[key] && (TEST_TOOL.test(key) || (Object.hasOwn(a, key) && TEST_RUN.test(key)))) || '';
}

// vite.config：只看里面给 Vitest 用的 test: { … } 那一段，空白不算
function vitePart(before, after) {
  const [a, b] = [before, after].map((text) => {
    const at = String(text ?? '').search(/(?<![\w.$])test\s*:\s*\{/);
    if (at < 0) return '';
    let end = text.indexOf('{', at);
    for (let depth = 0; end < text.length; end++) {
      if (text[end] === '{') depth++;
      else if (text[end] === '}' && !--depth) break;
    }
    return text.slice(at, end + 1).replace(/\s+/g, '');
  });
  return a === b ? '' : 'test';
}

// ---------- 认测试框架打的总数 ----------
// node --test。行首的记号：tap 格式是 #，spec 格式是 \u2139（ℹ）；spec 里没过的那条是 \u2716（✖）
const SUMMARY = /^(?:#|\u2139) (tests|suites|pass|fail|cancelled|skipped|todo) (\d+)$/;
const SPEC_FAILED = /^\u2716 (.+) \(\d+(?:\.\d+)?ms\)$/;
const TAP_FAILED = /^not ok \d+ - (.+)$/;
const MAX_NAMES = 20;
const MAX_LINE = 10000;

// 别家的总数写在一行里，是一份一份的「数字 叫法」。整行对得上那一家的写法才认，行首空几格也算在内：
// 普通的打印、测试自己打的「5 passed」不算，别人的输出贴在报错里、多缩进了几格的也不算
const list = (sep, labels) => `\\d+ (?:${labels})(?:${sep}\\d+ (?:${labels}))*`;
const PYTEST = `(${list(', ', 'failed|passed|skipped|deselected|xfailed|xpassed|warnings?|errors?|rerun|retried|subtests (?:passed|failed|skipped)')}|no tests ran) in \\d+\\.\\d\\ds(?: \\([\\w:, ]+\\))?`;
const TOTALS = [
  `Tests: {7}(?:(${list(', ', 'failed|skipped|todo|passed')}), )?(\\d+) total`, // Jest
  `(?: {6})?Tests {2}(?:(${list(' \\| ', 'failed|passed|expected fail|skipped|todo')}) \\((\\d+)\\)|no tests)`, // Vitest
  `=+ ${PYTEST} =+`, // pytest
  PYTEST, // pytest -q，两边没有等号
  'test result: (?:ok|FAILED)\\. (\\d+ passed; \\d+ failed; \\d+ ignored; \\d+ measured; \\d+ filtered out)(?:; finished in \\d+\\.\\d+s)?', // cargo test
].map((re) => new RegExp(`^${re}$`));
// Mocha 的总数是连着的两三行，先后不变，没有的那一行不打
const MOCHA = [/^(?: {2})?\d+ passing \(\d+(?:ms|[smhd])\)$/, /^(?: {2})?\d+ pending$/, /^(?: {2})?\d+ failing$/];
// 每个叫法算哪一种。不在这里的（被筛掉的、警告、重跑了几次）不是这次的一条测试，总数里也没有
const PASSED = ['passed', 'passing', 'xfailed', 'xpassed', 'expected fail', 'measured', 'subtests passed'];
const FAILED = ['failed', 'failing', 'error', 'errors', 'subtests failed'];
const NOT_RUN = ['skipped', 'pending', 'todo', 'ignored', 'subtests skipped'];
// 这几种会把一条测试数两遍，或者数进不是测试的：pytest 的测试过了、收尾出错，passed 和 error 各算一次，子测试另算；Mocha 的钩子出错也算一条 failing。
// 修好以后总数自然变少，不能当成少跑了测试
const MAYBE_TWICE = ['failing', 'error', 'errors', 'subtests passed', 'subtests failed'];
// cargo 的颜色收尾是 \x1b(B\x1b[m，在 tmux 里是 \x1b[m\x0f
const COLORS = /\x1b(?:\[[\d;]*m|\(B)|\x0f/g;
// failedNames 认得、但不是别家没过的测试：node --test 的另外认，Jest 用 ● 打头的还有这几种小标题
const NOT_FAILED = /^\s*(?:\u2716|not ok |\u25CF\s+(?:(?:Console|Test suite failed to run)$|(?:Validation|Deprecation) (?:Warning|Error)|Cannot log after tests are done|process\.exit called with))/;

// 一段段喂验收命令的输出进来，数出一共几条测试、真的跑了几条（总数减去跳过和待做的）、没过几条、没过的叫什么：{ total, ran, failed, names }。
// ran 里可能有数了两遍的，就再带一个 least：至少跑了几条。认得 node --test、Jest、Vitest、Mocha、pytest、cargo test，一条命令里跑了几次的、混着几家的加在一起。都认不出来，result() 就是 null。
// 宁可认不出也不能认错：认错了会把差的一轮当成好的，或者冤枉这一轮少跑了测试
export function testCounter() {
  const node = nodeCounter();
  const [out, err] = [otherCounter(), otherCounter()];
  const streams = { stdout: byLine((line, cut) => { node.readLine(line); out.readLine(line, cut); }), stderr: byLine(err.readLine) };
  return {
    // stream 是从哪一路来的：Jest 的总数打在标准错误上，别家的在标准输出。两路各读各的，半行、连着的几行不会串到一起。
    // node --test 只看标准输出
    write: (text, stream = 'stdout') => streams[stream].write(text),
    result() {
      for (const s of Object.values(streams)) s.end();
      const seen = [node, out, err].map((c) => c.result()).filter(Boolean);
      const sum = (key) => seen.reduce((n, s) => n + s[key], 0);
      if (!seen.length) return null;
      const twice = sum('twice');
      return { total: sum('total'), ran: sum('ran'), failed: sum('failed'), names: [...new Set(seen.flatMap((s) => s.names))].slice(0, MAX_NAMES), ...(twice ? { least: sum('ran') - twice } : {}) };
    },
  };
}

// 一段段来的文字拼成一行行，一行叫一次 onLine。最后没有换行的那半行等 end() 才给，这时第二个参数是 true
function byLine(onLine) {
  let rest = '';
  return {
    write(text) {
      const lines = (rest + text).split(/\r?\n/);
      rest = lines.pop().slice(-MAX_LINE); // 一直不换行的（进度条）只留最后一截
      for (const line of lines) onLine(line);
    },
    end() {
      if (rest) onLine(rest, true);
      rest = '';
    },
  };
}

// 别家的，写法见 TOTALS 和 MOCHA
function otherCounter() {
  const names = new Set();
  let found = null;
  let mocha = null; // Mocha 正在读的那几行：读到第几种、写了什么。中间插了别的就是读完了
  let sub = 0; // pytest 没过的子测试，总数里和它所在的那条测试都算 failed。点名的行在总数前面

  // text 是那几份「数字 叫法」。total 是它自己写的总数，没写的就是加起来的
  function add(text = '', total) {
    const rows = [...text.matchAll(/(\d+) ([a-z]+(?: [a-z]+)?)/g)];
    const [passed, failed, idle, twice] = [PASSED, FAILED, NOT_RUN, MAYBE_TWICE].map((labels) => rows.reduce((sum, [, n, label]) => (labels.includes(label) ? sum + Number(n) : sum), 0));
    const all = total === undefined ? passed + failed + idle : Number(total);
    if (passed + failed + idle > all) return; // 加起来比它写的总数还多，不是它打的
    // cargo test 的 0 条不算认出来了：文档里没有例子的都会打一行，前面用 nextest 真跑的又认不出，不能说成一条都没跑
    if (!all && /measured/.test(text)) return;
    found ??= { total: 0, ran: 0, failed: 0, twice: 0 };
    found.total += all;
    found.ran += passed + failed;
    found.failed += failed;
    found.twice += Math.min(passed + failed, twice + sub);
    sub = 0;
  }

  return {
    // cut：输出断在这一行中间，后面没有换行
    readLine(raw, cut) {
      const line = raw.replace(COLORS, '').trimEnd();
      const total = TOTALS.map((re) => line.match(re)).find(Boolean);
      if (total) add(total[1], total[2]);
      if (/^SUBFAILED[[(]/.test(line)) sub += 1;
      const at = MOCHA.findIndex((re) => re.test(line));
      if (mocha && at > mocha.at) mocha = { at, text: `${mocha.text} ${line}` };
      else {
        if (mocha && !(cut && at < 0)) add(mocha.text); // 断在半行上的，后面可能还有没过的，不算
        mocha = at === 0 ? { at, text: line } : null;
      }
      // Jest 会给同一条点两次名：✕ 减法、● 算术 › 减法。这里多留一倍，最后换成写全了的那个，重复的就没了
      if (names.size < MAX_NAMES * 2 && !NOT_FAILED.test(line)) for (const name of failedNames(line)) names.add(name);
    },
    result() {
      if (mocha) add(mocha.text);
      mocha = null;
      const whole = [...names].map((a, i, all) => all.find((b) => b.endsWith(` \u203A ${a}`)) ?? a);
      return found && { ...found, names: [...new Set(whole)].map((name) => Array.from(name).slice(0, 100).join('')) };
    },
  };
}

// node --test 的，tap 和 spec 两种格式都认
function nodeCounter() {
  const names = new Set();
  let found = null;
  let block = null; // 正在读的那一段总数：这几行是连着的，中间插了别的就不是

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

  return { readLine, result: () => found && { ...found, twice: 0, names: [...names] } };
}

// 没过的那几行：jest、vitest、pytest、go、cargo 点名哪条没过的写法，node --test 的也认。认不出来是空的，同一条只留一次。
// 上面数别家的时候，名字也靠它认；go 不打总数，上面数不了，这里照样认得出名字。Mocha 写的是「1) 名字」，和普通的编号分不开，不认
const FAILED_LINES = [/^[\u2716\u2715\u2717\u00D7\u25CF]\s+(.+)$/, /^not ok \d+ (?:- )?(.+?)(?:\s+#.*)?$/, /^FAILED (\S+)/, /^--- FAIL: (\S+)/, /^test (.+) \.\.\. FAILED$/];
export function failedNames(out) {
  const found = new Set();
  for (const raw of String(out || '').replace(/\x1b\[[\d;]*m/g, '').split(/\r?\n/)) {
    const line = raw.trim();
    const name = FAILED_LINES.map((re) => line.match(re)?.[1]).find(Boolean)?.replace(/\s+\(?\d[\d.]*\s?m?s\)?$/, '');
    if (name && name !== 'failing tests:') found.add(name);
  }
  return [...found];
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

// 这一轮一共过了几条测试、跑了几条，数得出来的命令加在一起；一条都数不出来是 null。页面拿它画一轮比一轮好
export function testScore(step) {
  const seen = step.checks.filter((c) => c.tests).map((c) => c.tests);
  return seen.length ? { passed: seen.reduce((sum, t) => sum + t.ran - t.failed, 0), total: seen.reduce((sum, t) => sum + t.ran, 0) } : null;
}

// 这一轮过了多少，写给人看。没过的命令都数得出测试的，说测试过了几条；不然说验收命令过了几条
export function scoreText(step) {
  const passed = passedCount(step);
  const all = passed === step.checks.length;
  const tests = failedTests(step) === null ? null : testScore(step);
  if (tests?.total) return `${tests.total} 条测试${all ? '全过' : `过了 ${tests.passed} 条`}`;
  return all ? '验收全过' : `${step.checks.length} 条验收过了 ${passed} 条`;
}

// 正数是 a 更好，0 是一样好。先比过了几条命令，一样多再比过了几条测试。没过又认不出测试数的，多半是编译就没过、测试没跑起来，
// 算过了 0 条；过了但认不出的不比。不能只看谁没过的少：没过的少、跑的也少，多半是有测试文件没加载
export function compareRounds(a, b) {
  const more = passedCount(a) - passedCount(b);
  if (more) return more;
  const passed = (c) => (c.tests ? c.tests.ran - c.tests.failed : c.state === 'passed' ? null : 0);
  return a.checks.reduce((sum, c, i) => {
    const [x, y] = [passed(c), passed(b.checks[i])];
    return x === null || y === null ? sum : sum + x - y;
  }, 0);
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

// 改动已经撤掉的那几轮，给页面画。从副本里现在是的那一轮（live 是还在走，就是最后一轮；停下了是最好的那一轮，都不能算最好的就是第 1 轮）
// 往回找它是接着谁改的，不在这条线上的就是撤掉了
export function undoneRounds(steps, live) {
  const kept = new Set();
  for (let s = live ? steps.at(-1) : bestRound(steps) || steps[0]; s && !kept.has(s); s = steps.find((x) => x.step === s.from)) kept.add(s);
  return steps.filter((s) => Array.isArray(s.checks) && !kept.has(s));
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
