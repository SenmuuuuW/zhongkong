#!/usr/bin/env node
// 重放的命令入口：node lib/replay-cli.mjs <子命令>。
// 不接到 zk 上：zk 是预先放行的，这里会跑考题里写的测试命令，不能从那里进。
import fs from 'node:fs';
import path from 'node:path';
import * as R from './replay.mjs';

// 能比的几种做法：formation 是阵型的名字（formations/ 里一个文件一种），extra 接在派活单最后
const ARMS = {
  单挑: { name: '单挑', formation: '单挑' },
  自查: { name: '自查', formation: '单挑', extra: '交之前，自己对着上面的要求从头检查一遍，发现问题就改好再交。' },
  写审改: { name: '写审改', formation: '写审改' },
  蜂群: { name: '蜂群', formation: '蜂群' },
};
const DEFAULT_ARMS = ['单挑', '自查', '写审改']; // 不写 --arms 时比这几种。蜂群要换 Claude Code 来写，点了名才跑
const RUN_FLAGS = ['batch', 'max-tokens', 'only', 'arms', 'repeats', 'concurrency', 'engine', 'forbid'];

const USAGE = [
  '用法：',
  '  node lib/replay-cli.mjs validate <考题.json>        每件考题能不能用（起点不过、成品过，各跑 2 遍）',
  '  node lib/replay-cli.mjs grade <考题.json> <目录>    给一个重放副本判分',
  '  node lib/replay-cli.mjs show <批次>                 看一批的成绩表',
  '  node lib/replay-cli.mjs run <考题.json> --batch <批次名> --max-tokens <每格上限>',
  `      [--only 考题号,考题号] [--arms ${Object.keys(ARMS).join(',')}] [--repeats 1] [--concurrency 2] [--engine claude] [--forbid <目录>,<目录>]`,
  '                                                      真派活重做一批，跑完出成绩表；断了用同样的参数再跑会接着做',
  `                                                      不写 --arms 就比${DEFAULT_ARMS.join('、')}；蜂群要点名，还要加 --engine claude`,
  '考题文件是一个数组，每件：{ id, title, project, repo, start, tip, tests, commands: [{ name, argv, timeoutMin }], prompt, promptKind }',
  '  title（这件活叫什么）、project（中控里的项目名）给「阵型」页的成绩单看，可以不写；改了照样能接着跑',
].join('\n');

function readCases(file) {
  if (!file) throw new Error('没写考题文件。\n' + USAGE);
  const abs = path.resolve(file);
  let data;
  try {
    data = JSON.parse(fs.readFileSync(abs, 'utf8').replace(/^\uFEFF/, ''));
  } catch (e) {
    throw new Error(`考题文件读不出来：${abs}（${e.message}）`);
  }
  if (!Array.isArray(data) || !data.length) throw new Error(`考题文件要是一个数组，里面至少一件：${abs}`);
  return data;
}

const indent = (text) => String(text).split('\n').map((line) => '    ' + line).join('\n');
const list = (value) => String(value).split(/[,，]/).map((s) => s.trim()).filter(Boolean);

async function validate([file]) {
  let bad = 0;
  for (const [i, c] of readCases(file).entries()) {
    const res = await R.validate(c);
    const name = res.case ?? `第 ${i + 1} 件`;
    if (res.ok) {
      console.log(`${name}：能用`);
      continue;
    }
    bad += 1;
    console.log(`${name}：不能用`);
    for (const why of res.reasons) console.log('  ' + why);
  }
  return bad ? 1 : 0;
}

async function grade([file, dir]) {
  const cases = readCases(file);
  if (!dir) throw new Error('没写要判分的目录。\n' + USAGE);
  // 副本里记着它是哪件考题的，只认那一件；没记的（不是 prepare 建的）只在文件里只有一件时能判
  const marked = R.readMarker(dir)?.case;
  const c = marked ? cases.find((x) => x?.id === marked) : cases.length === 1 ? cases[0] : null;
  if (!c) {
    throw new Error(marked
      ? `这个目录是考题 ${marked} 的副本，考题文件里没有这一件`
      : '看不出这个目录是哪件考题的副本（里面没有重放的标记），考题文件里又不止一件');
  }
  const res = await R.grade(c, dir);
  console.log(`${res.case}：${res.ok ? '做对了' : '没做对'}`);
  for (const r of res.commands) {
    console.log(`  ${r.name}：${r.ok ? '过了' : r.timedOut ? '超时' : r.noTests ? '一条测试都没跑，不算过' : '没过'}（${r.tries ? `跑了 ${r.tries} 遍，` : ''}${Math.round(r.ms / 1000)} 秒）`);
    if (r.error) console.log('    ' + r.error);
    if (!r.ok && r.tail) console.log(indent(r.tail));
  }
  console.log(res.changed == null ? '  动过哪些文件看不出来（副本里的 git 用不了）' : `  改了 ${res.changed} 个文件`);
  if (res.touchedTests?.length) console.log(`  动过测试文件（判分时已换回成品的）：${res.touchedTests.join('、')}`);
  if (res.touchedSupport.length) console.log(`  要人看：动了测试的辅助文件或配置（判分时没换回当年的）：${res.touchedSupport.join('、')}`);
  return res.ok ? 0 : 1;
}

function show([batch]) {
  if (!batch) throw new Error('没写批次名。\n' + USAGE);
  console.log(R.summaryText(R.summarize(batch)));
  return 0;
}

// 位置参数和 --名字 值。不认得的、没写值的都报错
function parseFlags(args, names) {
  const pos = [], flags = {};
  for (let i = 0; i < args.length; i++) {
    if (!args[i].startsWith('--')) {
      pos.push(args[i]);
      continue;
    }
    const key = args[i].slice(2);
    if (!names.includes(key)) throw new Error(`不认得 --${key}。\n${USAGE}`);
    const value = args[++i];
    if (value == null || value.startsWith('--')) throw new Error(`--${key} 后面要写值。\n${USAGE}`);
    flags[key] = value;
  }
  return { pos, flags };
}

function cellLine(x) {
  const head = `${x.case} / ${x.arm} / 第 ${x.rep} 遍：`;
  const cost = `新用量 ${x.usage?.fresh ?? 0}，${Math.round((x.ms || 0) / 1000)} 秒`;
  if (!x.done) return `${head}没跑完（${x.reason || x.status}），接着跑会重做；${cost}`;
  const notes = [
    x.status === 'over-budget' && '到花费上限停的',
    x.verdict === 'void' && x.audit?.hits?.[0]?.why,
    x.audit?.review?.length && `有 ${x.audit.review.length} 条要人看`,
  ].filter(Boolean);
  return `${head}${{ pass: '做对了', fail: '没做对', void: '作废' }[x.verdict]}${notes.length ? `（${notes.join('；')}）` : ''}；${cost}`;
}

async function run(args) {
  const { pos, flags } = parseFlags(args, RUN_FLAGS);
  const all = readCases(pos[0]);
  if (!flags.batch) throw new Error('要写 --batch <批次名>。\n' + USAGE);
  if (!('max-tokens' in flags)) throw new Error('要写 --max-tokens <每格最多花多少新用量>，没有默认值。\n' + USAGE);
  const int = (key, fallback) => {
    if (!(key in flags)) return fallback;
    const n = Number(flags[key]);
    if (!Number.isInteger(n) || n < 1) throw new Error(`--${key} 要填正整数`);
    return n;
  };
  const maxTokens = int('max-tokens'), repeats = int('repeats', 1), concurrency = int('concurrency', 2);
  const only = flags.only ? list(flags.only) : null;
  const missing = (only || []).filter((id) => !all.some((c) => c?.id === id));
  if (missing.length) throw new Error(`考题文件里没有：${missing.join('、')}`);
  const cases = only ? all.filter((c) => only.includes(c?.id)) : all;
  const names = flags.arms ? list(flags.arms) : DEFAULT_ARMS;
  const unknown = names.filter((n) => !Object.hasOwn(ARMS, n));
  if (unknown.length || !names.length) throw new Error(`没有这种做法：${unknown.join('、') || '（空）'}。可选：${Object.keys(ARMS).join('、')}`);
  // 用到推进器才引它们：别的子命令不用把派活那一大套代码都读进来
  const [{ getFormation }, { needsClones }] = await Promise.all([import('./formation-file.mjs'), import('./runs.mjs')]);
  // 开跑之前就说：跑到要带分身的那一格才停，前面几格用的是别家，花了钱还比不公平
  const clones = names.filter((n) => needsClones(getFormation(ARMS[n].formation)));
  if (clones.length && flags.engine !== 'claude') throw new Error(`${clones.join('、')}要由 Claude Code 带分身，加上 --engine claude 再跑。一起比的几种做法也都换成它，才公平`);
  const { makeLaunch } = await import('./replay-launch.mjs');
  const launch = makeLaunch({ maxTokens, ...(flags.engine ? { engine: flags.engine } : {}) });
  const total = cases.length * names.length * repeats;
  console.log(`${cases.length} 道题 × ${names.length} 种做法（${names.join('、')}）× ${repeats} 遍 = ${total} 格；每格最多花 ${maxTokens} 新用量，整批最多 ${total * maxTokens}`);
  const state = await R.runBatch({
    cases, arms: names.map((n) => ARMS[n]), repeats, concurrency, launch, batch: flags.batch,
    forbidden: flags.forbid ? list(flags.forbid).map((d) => path.resolve(d)) : [],
    onCell: (cell) => console.log(cellLine(cell)),
  });
  console.log(R.summaryText(R.summarize(state)));
  return 0;
}

async function main([cmd, ...args]) {
  if (cmd === 'validate') return validate(args);
  if (cmd === 'grade') return grade(args);
  if (cmd === 'show') return show(args);
  if (cmd === 'run') return run(args);
  console.error(USAGE);
  return 1;
}

main(process.argv.slice(2)).then(
  (code) => { process.exitCode = code; },
  (e) => {
    console.error(e.message);
    process.exitCode = 1;
  },
);
