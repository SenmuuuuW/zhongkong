// 成绩单的假批次，格式和 lib/replay.mjs 的 runBatch 存的一样。测试用；也能放进隔离副本，在那里起测试后台看页面长什么样：
//   node test/record-fixture.mjs <隔离副本的目录>
// 往它的 state/replays/ 里放几批，文件名都以「演示」开头。正在用的中控不放：页面上会是假数字
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const VERDICT = { P: 'pass', F: 'fail', V: 'void', O: 'fail' };

// 一格。how：P 做对，F 没做对，V 作废，U 没跑完，O 到花费上限被停（照停下时的样子判，没做对）
function cellOf(kase, arm, rep, how, fresh) {
  const cell = {
    case: kase, arm, rep, done: how !== 'U', status: how === 'O' ? 'over-budget' : 'done', ms: Math.round(fresh * 2.4), jobs: [`cx-1220-${rep}`],
    usage: { fresh, cached: fresh * 9, jobs: 1, running: 0, unmetered: 0 },
  };
  if (how === 'U') return { ...cell, status: 'blocked', reason: '网络断了，自动重试也没连上' };
  const hits = how === 'V' ? [{ rule: 'network', index: 3, job: cell.jobs[0], tool: 'Bash', why: '联网了：curl', text: 'curl https://example.com' }] : [];
  return {
    ...cell, verdict: VERDICT[how], audit: { voided: how === 'V', hits, review: [] },
    grade: { case: kase, ok: how === 'P', commands: [{ name: '全套测试', ok: how === 'P', code: how === 'P' ? 0 : 1, tail: '' }] },
  };
}

// 一批。rows 每行是 [考题号, 叫什么, { 做法: [每一遍的结果, 每一遍的新用量] }]：结果一个字母一遍，点是还没跑到
export function batchOf(batch, rows, { arms = ['单挑', '自查', '写审改'], repeats = 1, created = '2026-12-20T03:00:00.000Z', project = '中控' } = {}) {
  const each = (value) => Object.fromEntries(rows.map((row) => [row[0], value(row)]).filter(([, v]) => v));
  return {
    v: 1, batch, created, cases: rows.map(([id]) => id), arms, repeats, seed: 1, fingerprints: each(() => '0123456789abcdef'),
    titles: each(([, title]) => title), projects: each(() => project), prompts: each(([id]) => ({ kind: 'user', text: `${id} 的考题原文` })),
    cells: Object.fromEntries(rows.flatMap(([id, , marks]) => arms.flatMap((arm) => {
      const [hows, fresh] = marks[arm] || ['', 0];
      return [...hows].flatMap((how, i) => (how === '.' ? [] : [[`${id}/${arm}/${i + 1}`, cellOf(id, arm, i + 1, how, fresh)]]));
    }))),
  };
}

// 看样子用的五批，一批一种情况。到花费上限的放在「停在半路」和「每件三遍」里
export function demo() {
  const day = (n) => new Date(Date.now() - n * 86400000).toISOString();
  const rows = (retry, drag, report, windows, sidebar) => [
    ['retry', '断网自动重试', retry], ['drag', '任务图上拖一下就换人', drag], ['report', '日报里的数字对不上', report],
    ['windows', 'Windows 上装不上', windows], ['sidebar', '侧边栏贴着屏幕边会自己收起来，鼠标移过去再出来', sidebar],
  ];
  const [solo, self, trio] = [[230000, 180000, 150000, 310000, 200000], [260000, 190000, 170000, 330000, 210000], [640000, 520000, 430000, 880000, 560000]];
  const all = (a, b, c) => rows(...solo.map((_, i) => ({ 单挑: [a[i], solo[i]], 自查: [b[i], self[i]], 写审改: [c[i], trio[i]] })));
  return [
    batchOf('演示-1-跑完的', all('FPPFP', 'PPPFP', 'PPPPV'), { created: day(0) }),
    batchOf('演示-2-正在跑', all('FP..P', '.P.F.', 'P..P.'), { created: day(1) }),
    batchOf('演示-3-停在半路', all('FP..P', '.PU..', 'PO...'), { created: day(2) }),
    batchOf('演示-4-每件三遍', all(['PFF', 'PPP', 'PPF', 'FFF', 'PPP'], ['PPF', 'PPP', 'PPP', 'FFO', 'PPP'], ['PPP', 'PPP', 'PPV', 'PPF', 'PPP']), { created: day(3), repeats: 3 }),
    batchOf('演示-5-没写名字的', all('PP', 'PF', 'PP').slice(0, 2).map(([id, , marks]) => [id, '', marks]), { created: day(4), project: null }),
  ];
}

if (process.argv[1] && fs.realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const home = process.argv[2];
  const jobs = path.join(home || '', 'state', 'jobs');
  const why = !home || !fs.existsSync(path.join(home, 'app', 'server.mjs')) ? '用法：node test/record-fixture.mjs <隔离副本的目录>'
    : fs.existsSync(jobs) && fs.readdirSync(jobs).length ? '这个中控里有真的派活记录，不往里放假成绩，换一个隔离副本' : '';
  if (why) {
    console.error(why);
    process.exit(1);
  }
  const dir = path.resolve(home, 'state', 'replays');
  fs.mkdirSync(dir, { recursive: true });
  for (const data of demo()) fs.writeFileSync(path.join(dir, data.batch + '.json'), JSON.stringify(data, null, 2));
  // 「正在跑」看的是进程还在不在：借系统自己那个，它一直都在
  fs.writeFileSync(path.join(dir, '演示-2-正在跑.pid'), JSON.stringify({ pid: process.platform === 'win32' ? 4 : 1 }));
  console.log(`放好了：${dir}\n看完把里面「演示」开头的删掉`);
}
