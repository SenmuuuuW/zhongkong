// 项目自己的老账。统计和提醒用同一批外派任务，不查副本，也不保存结果。
import { jobTitle } from './feed.mjs';
import { pathKey, platformName } from './platform.mjs';
import { getRun, isTestFile, SOLO } from './runs.mjs';

// 12 月 25 日看了中控自己的 128 件活。改 0 到 2 个代码文件的 23 件返工 3 件，
// 改 3 个以上的 105 件返工 55 件。用这个差别定分档和提醒的界线，样本少时只报数。
const SMALL_MAX = 2, MID_MAX = 5;
const MIN_CASES = 5, TAKE_RATE = 0.25, LOOK_RATE = 0.40;
const MIN_TOUCHES = 4, SPOT_RATE = 0.75; // 平均就有四五成返工，六成左右的多半只是谁都会碰的大文件，说了等于没说
const MAX_SPOTS = 5, MAX_PAST = 160;
const compare = (a, b) => a < b ? -1 : a > b ? 1 : 0;
const sizeOf = (n) => n <= SMALL_MAX ? 'small' : n <= MID_MAX ? 'mid' : 'big';
const isSpot = ({ total, redone }) => total >= MIN_TOUCHES && redone / total >= SPOT_RATE;
const byRate = (a, b) => b.redone / b.total - a.redone / a.total || b.total - a.total || compare(a.file, b.file);

const NON_CODE = /\.(?:md|txt|rst|png|jpe?g|gif|svgz?|webp|avif|bmp|tiff?|ico|icns|heic|heif|woff2?|ttf|ttc|otf|eot|lockb?)$/i;
const LOCK_FILE = /(?:^|\/)(?:package-lock\.json|npm-shrinkwrap\.json|pnpm-lock\.ya?ml|packages\.lock\.json)$/i;

// git status --porcelain。改名两头可能各有一对引号，老单的中文还可能写成八进制字节。
function changePath(line) {
  let file = line.slice(3);
  if (/[RC]/.test(line.slice(0, 2))) file = file.replace(/^(?:"(?:\\.|[^"\\])*"|.*?) -> /, '');
  if (file.startsWith('"') && file.endsWith('"')) {
    file = file.slice(1, -1).replace(/(?:\\[0-7]{3})+|\\["\\]/g, (s) => s.length === 2 ? s[1]
      : Buffer.from(s.slice(1).split('\\').map((n) => parseInt(n, 8))).toString());
  }
  return file.replaceAll('\\', '/');
}

function codeFiles(job) {
  const files = new Map();
  const platform = platformOf(job.repo);
  for (const line of job.changes) {
    const file = changePath(line);
    if (!file || isTestFile(file) || NON_CODE.test(file) || LOCK_FILE.test(file)) continue;
    files.set(pathKey(file, platform), file);
  }
  return files;
}

const platformOf = (repo) => /^(?:[a-z]:[\\/]|\\\\)/i.test(repo) ? 'win' : platformName();
function mainRepo(repo) {
  const copy = platformOf(repo) === 'win' ? /[\\/]\.zk-worktrees[\\/][^\\/]/i : /\/\.zk-worktrees\/[^/]/;
  const at = repo.search(copy);
  return at < 0 ? repo : repo.slice(0, at);
}

const localWrite = (j) => j.mode === 'write' && j.repo && !j.fromProject && !j.targetProject && !j.match;
const repoKey = (repo) => pathKey(mainRepo(repo), platformOf(repo));
const time = (j) => j.started ?? j.ended;

// 顺着前一张找到头，断了就停。沿途的单都记住属于哪一串，从旧单分头续接也只算一件。
function chains(jobs, runOf) {
  const runs = new Map();
  const byId = new Map();
  for (const job of jobs) {
    if (!localWrite(job)) continue;
    if (job.run) {
      if (!runs.has(job.run)) runs.set(job.run, runOf(job.run));
      const run = runs.get(job.run);
      // 先做好的单挑拿去比也会记 match。只有场里新开的那份还带 sealed。
      if (run?.formation !== SOLO || (run.match && (run.sealed || job.sealed))) continue;
    }
    byId.set(job.id, job);
  }
  const groups = [];
  const known = new Map();
  for (const job of byId.values()) {
    if (known.has(job.id)) continue;
    const branch = new Set();
    let cur = job;
    while (cur && !known.has(cur.id) && !branch.has(cur)) {
      branch.add(cur);
      cur = byId.get(cur.parent || cur.substituteFor);
    }
    let group = cur && known.get(cur.id);
    if (!group) {
      group = [];
      groups.push(group);
    }
    for (const j of [...branch].reverse()) {
      known.set(j.id, group);
      group.push(j);
    }
  }
  return groups;
}

const counts = () => ({ total: 0, redone: 0 });
function add(row, rounds) {
  row.total++;
  if (rounds) row.redone++;
}

const baseName = (file) => file.slice(file.lastIndexOf('/') + 1);
const escapePattern = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// 同名看全项目，不能只看经常返工的那几个。正文和派活单用同一个匹配式。
function filePattern(file, unique, repo, win) {
  const name = escapePattern(file);
  const root = escapePattern(repo.replaceAll('\\', '/').replace(/\/$/, ''));
  const prefix = unique ? '(?<![\\w.-])' : '(?<![\\w./-])';
  const path = unique ? escapePattern(baseName(file))
    : '(?:\\./|' + root + '/)' + (file.includes('/') ? '?' : '') + name;
  return new RegExp(prefix + path + '(?![\\w-])', win ? 'i' : '');
}

const NUMBER = /^[A-Za-z]*\d+(?:\.(?!\w)|[、)）])\s*/;
const SKIP = /^(?:怎么修|为什么|测试|(?:node|npm|npx|git|zk)(?:\.(?:exe|cmd|ps1))?(?:\s|$))|[：:]$/i;

// 位置可能是一串，例如 a.js:12、15，b.js 20–30。数正文长度时也要扣掉中间的位置。
// 把实际文件名也列进去，带空格、中文或没有扩展名的文件也能去掉。
function locations(spots) {
  const names = spots.flatMap(({ row }) => [row.file, baseName(row.file)]);
  const known = [...new Set(names)].sort((a, b) => b.length - a.length)
    .map((s) => escapePattern(s).replaceAll('/', '[/\\\\]')).join('|');
  const file = String.raw`(?:[a-z]:)?[\w./\\-]+\.[a-z\d]+`;
  const numbers = String.raw`(?:[：:\s]+(?:第\s*)?\d+(?:\s*[-–—、,，:]\s*\d+)*行?)?`;
  const at = '(?:' + known + '|' + file + ')(?![\\w-])' + numbers;
  return {
    all: new RegExp(at, 'gi'),
    first: new RegExp('(?:' + known + '|' + file + ')(?![\\w-])', 'i'),
    leading: new RegExp('^(?:' + at + '(?:\\s*附近)?[\\s，,、；;：:]*)+', 'i'),
  };
}

function reason(raw, { all, leading }) {
  const must = raw.includes('【必须修】');
  // 编号要去两次：「1.【必须修】`a.js`」先去记号就成了「1.a.js」，和文件名连在一起；编号也可能写在记号后面
  const bare = raw.trim().replace(/^[-*+]\s+/, '');
  let line = bare.replace(NUMBER, '').replace(/【[^】]*】|`/g, '').trim();
  const numbered = NUMBER.test(bare) || NUMBER.test(line);
  line = line.replace(NUMBER, '');
  const bold = line.match(/^\*\*([^*]+)\*\*/);
  line = line.replaceAll('**', '').trim();
  if (SKIP.test(line)) return null;
  // 加粗的位置也可能是「说明文件某一节、代码文件若干行」这样的混合写法。
  const prefix = line.match(leading)?.[0] || '';
  const position = bold && (prefix || /\.\w+[、：:]/.test(bold[1]));
  const end = position && line.length > bold[1].length ? Math.max(prefix.length, bold[1].length) : prefix.length;
  const where = line.slice(0, end);
  line = line.slice(end).replace(/^[\s：:，,]+/, '');
  if (Array.from(line.replace(all, '').replace(/\s/g, '')).length < 12) return null;
  return { text: line, where, rank: must || position ? 2 : numbered ? 1 : 0 };
}

function clipReason(line) {
  const chars = Array.from(line);
  if (chars.length <= 120) return line;
  const start = chars.slice(0, 119).join('');
  const stop = Math.max(start.lastIndexOf('。'), start.lastIndexOf('；'), start.lastIndexOf(';'));
  return stop < 0 ? start.trimEnd() + '…' : start.slice(0, stop + 1); // 停在整句上就不用省略号
}

// 去掉的位置里没有这个文件，说明这句讲的是别的文件，只是提到了它：把那个文件名留着，不然看不出在说谁
function reasonFor({ pattern }, { text, where }, { first }) {
  const other = where && !pattern.test(where.replaceAll('\\', '/')) ? where.match(first)?.[0] : '';
  return clipReason(other ? other + '：' + text : text);
}

function findReasons({ byFile, record }, { names, follows }) {
  const win = platformOf(record.repo) === 'win';
  const spots = [...byFile.values()].filter(isSpot).sort(byRate).map((row) => {
    const name = baseName(row.file);
    const unique = names.get(win ? name.toLowerCase() : name) !== null;
    return { row, pattern: filePattern(row.file, unique, record.repo, win), choices: [] };
  });
  if (!spots.length) return spots;
  const paths = locations(spots);
  for (const job of follows) {
    const best = new Map();
    let fence;
    if (typeof job.task !== 'string') continue;
    for (const raw of job.task.split(/\r?\n/)) {
      const marker = raw.trimStart().match(/^(`{3,}|~{3,})/)?.[0];
      if (marker) {
        if (!fence) fence = marker;
        else if (marker.startsWith(fence)) fence = null;
        continue;
      }
      if (fence) continue;
      const line = raw.replaceAll('\\', '/');
      const hits = spots.filter((s) => s.pattern.test(line));
      if (!hits.length) continue;
      const item = reason(raw, paths);
      if (!item) continue;
      for (const hit of hits) {
        if (!best.has(hit) || best.get(hit).rank < item.rank) best.set(hit, item);
      }
    }
    for (const [hit, item] of best) hit.choices.push({ ...item, text: reasonFor(hit, item, paths), job: job.id, at: job.started });
  }
  for (const { row, choices } of spots) {
    row.why = [];
    choices.sort((a, b) => b.rank - a.rank || compare(b.at, a.at));
    for (const { text, job, at } of choices) {
      if (!row.why.some((v) => v.text === text)) row.why.push({ text, job, at });
      if (row.why.length === 3) break;
    }
  }
  return spots.map(({ row, pattern }) => ({ row, pattern }));
}

export function warningsFor(task, repo, records) {
  if (!task || !repo || !records?.[INDEX]) return [];
  const project = records[INDEX].projects.get(repoKey(repo));
  if (!project?.spots) return [];
  const body = task.replaceAll('\\', '/');
  return project.spots.filter(({ row, pattern }) => row.why.length && pattern.test(body)).slice(0, 3)
    .map(({ row }) => ({ ...row, why: row.why.slice(0, 2) }));
}

// past 和 spots 只供展示。扣除自己时可能要找第 161 件活、第 6 个文件，
// 所以同时保留单号和文件的完整索引。它随这批结果一起释放，不进 JSON。
const INDEX = Symbol('track');
export function trackRecords(jobs, { runOf = getRun } = {}) {
  const projects = new Map();
  const byJob = new Map();
  const sources = new Map();
  for (const group of chains(jobs, runOf)) {
    group.sort((a, b) => compare(time(a), time(b)));
    const last = group.at(-1);
    const repo = mainRepo(last.repo);
    const key = pathKey(repo, platformOf(repo));
    let project = projects.get(key);
    if (!project) {
      const sizes = ['small', 'mid', 'big'].map((id) => ({ id, ...counts() }));
      const record = { project: last.project, repo, ...counts(), hinted: counts(), sizes, spots: [], past: [] };
      project = { record, latest: time(last), byFile: new Map() };
      projects.set(key, project);
      sources.set(project, { names: new Map(), follows: [] });
    }
    const { record, byFile } = project;
    if (project.latest == null || time(last) > project.latest) {
      record.project = last.project;
      project.latest = time(last);
    }
    const at = group.findIndex((j) => j.status === 'done');
    const first = group[at];
    // 返工时才出现的另一个同名文件也会造成歧义，但不计入第一次改动的文件数。
    const { names, follows } = sources.get(project);
    let files;
    for (const j of group) {
      if (!Array.isArray(j.changes)) continue;
      const changed = codeFiles(j);
      if (j === first) files = changed;
      if (repoKey(j.repo) !== key) continue;
      for (const path of changed.keys()) {
        const name = baseName(path.replaceAll('\\', '/'));
        if (!names.has(name)) names.set(name, path);
        else if (names.get(name) !== path) names.set(name, null);
      }
    }
    if (at < 0) continue;
    // 返工后再用 --keep-round 解冲突，会沿用已有的非零轮号。老单没记轮号的按单号数。
    const follow = group.slice(at + 1).filter((j) => j.parent && j.followRound !== 0);
    for (const j of follow) {
      if (repoKey(j.repo) === key) follows.push(j);
    }
    const rounds = new Set(follow.map((j) => j.followRound ?? j.id)).size;
    // git status 没读出来时无法分档，不能把它当成改了 0 个文件的小活。
    const counted = Array.isArray(first.changes) && (rounds > 0 || group.some((j) => j.outcome === 'adopted'));
    const item = { id: first.id, counted, redone: rounds > 0 };
    for (const j of group) byJob.set(j.id, item);
    if (!counted) continue;
    const size = sizeOf(files.size);
    add(record, rounds);
    if (group[0].hints?.length) add(record.hinted, rounds);
    add(record.sizes.find((s) => s.id === size), rounds);
    for (const [name, file] of files) {
      if (!byFile.has(name)) byFile.set(name, { file, ...counts() });
      add(byFile.get(name), rounds);
    }
    record.past.push({ id: first.id, title: jobTitle(first.task), taskId: first.taskId ?? null,
      size, files: files.size, redone: rounds, at: first.ended });
  }

  const records = [];
  for (const [project, source] of sources) {
    const { record } = project;
    if (!record.total) continue;
    project.spots = findReasons(project, source);
    record.spots = project.spots.slice(0, MAX_SPOTS).map(({ row }) => row);
    record.past = record.past.sort((a, b) => compare(b.at, a.at)).slice(0, MAX_PAST);
    records.push(record);
  }
  Object.defineProperty(records, INDEX, { value: { projects, byJob } });
  return records.sort((a, b) => b.total - a.total);
}

export function oddsOf(job, records, jobs) {
  if (!job || !localWrite(job) || job.status !== 'done' || !records?.[INDEX]) return null;
  const { projects, byJob } = records[INDEX];
  const item = byJob.get(job.id);
  if (job.run && !item) return null;
  const first = item && item.id !== job.id ? jobs.find((j) => j.id === item.id) : job;
  if (!Array.isArray(first?.changes)) return null;
  const project = projects.get(repoKey(first.repo));
  const files = codeFiles(first);
  const size = sizeOf(files.size);
  const exclude = (row) => ({
    total: row.total - (item?.counted ? 1 : 0),
    redone: row.redone - (item?.redone ? 1 : 0),
  });
  const { total, redone } = exclude(project?.record.sizes.find((s) => s.id === size) ?? counts());
  const rate = redone / total;
  const call = total < MIN_CASES ? null : rate <= TAKE_RATE ? 'take' : rate >= LOOK_RATE ? 'look' : null;
  let spot = null;
  for (const key of files.keys()) {
    const row = project?.byFile.get(key);
    if (!row) continue;
    const other = { file: row.file, ...exclude(row) };
    if (isSpot(other) && (!spot || byRate(other, spot) < 0)) spot = other;
  }
  return { files: files.size, size, total, redone, call, spot };
}
