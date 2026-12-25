// 网页上开一局、停一局、看过图纸回话、收下、不要，不用回到对话里打命令；看阵型的全文，加一个、去掉一个，装、去掉外面的 harness 也在这里。
// app/server.mjs 只管转过来，规矩都在这里。
//
// 开局、收下、不要都是起现成的 zk 命令去做：派活和采纳的规矩只有命令行那一套，这里不另写。
// 命令的原话是写给项目经理看的，带着命令和路径，给页面之前都换成大白话。
import fs from 'node:fs';
import path from 'node:path';
import * as C from './core.mjs';
import * as R from './runs.mjs';
import { treeOf } from './copy-diff.mjs';
import { addFormation, formationNames, getFormation, parseFormation, readFormationText, removeFormation } from './formation-file.mjs';
import { StaleAnswerError, answerRun, stopRun } from './formation-run.mjs';
import { castBlocked, castView, pageCast } from './formation-seats.mjs';
import { PackError, addPack, listPacks, removePack } from './packs.mjs';
import { execFile, platformName, samePath, userHome, writeChildStdin } from './platform.mjs';
import { projectChecks, saveCheck, selfChecks } from './run-checks.mjs';
import { shieldKind } from './shield.mjs';

const MAX_BRIEF = 20000;
const MAX_MESSAGE = 100;
const SEEN_NOTE = '用户在页面上看过改动后收下';
const CHANGED = '改动后来又变过';
export const NO_PROJECT = '没有这个项目，刷新页面再看看。';
export const NO_TASK = '没有这件任务，可能已经删掉了，刷新页面再看看。';
const IN_RUN = '这件任务正在跑一局。等它走完，或者先停掉再开。';
const IN_MATCH = '这件任务正在比一场。等它比完，或者先停掉再开。';
const WRITING = '已经有人在写这件任务了。等它写完，或者在外派记录里先停掉，再来开局。';
export const tellPm = () => `跟${C.mainRoleName()}说一声`;
export const loopNotReady =(name) => `「${name}」每一轮写完都要自动跑验收命令，这个项目还没弄好。${tellPm()}「给这个项目登记验收命令，打开自动验收」，弄好再来。`;

// 做不了的：code 是状态码，more 是一起给页面的字段
class Refused extends Error {
  constructor(code, message, more = {}) {
    super(message);
    this.code = code;
    this.more = more;
  }
}
export const refuse = (code, message, more) => { throw new Refused(code, message, more); };

// 起一条中控自己的命令，等它的时候后台照常接别的请求。不算在任何对话名下（workerEnv 去掉了 ZK_JOB 和两个对话号）。
// 不设超时：合到一半被杀掉会留下半截；等锁最多等多久，命令自己有数
export function command(args, input) {
  const env = C.workerEnv();
  for (const key of ['ZK_PROJECT', 'CLAUDE_PROJECT_DIR', 'CLAUDE_ENV_FILE']) delete env[key];
  return new Promise((resolve) => {
    const child = execFile(process.execPath, [path.join(C.ZK_HOME, 'lib', 'zk.mjs'), ...args],
      { cwd: C.ZK_HOME, env, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 },
      (e, out, err) => resolve({ ok: !e, out, err }));
    writeChildStdin(child, input);
  });
}

// ---------- 命令的原话换成大白话 ----------
const COMMAND = /(?<![\w-])(?:zk|zk-check|codex-worker|agy-ask|git|node|npm|npx)(?![\w-])|(?<![\w-])--[a-z]/i;
const LOCAL_PATH = /file:|~[\\/]|(?<![\w.~\\/-])(?:[a-z]:[\\/]|\\\\|\/[a-z])/i;
const WORDS = [[/这一单|这个工单/g, '这一局'], [/工单/g, '外派任务'], [/主目录/g, '项目目录'], [/隔离副本|工作树/g, '副本']];

// 副本里嵌着别的 Git 仓库（lib/core.mjs 的 nestedNote）：改动读不了，也收不了。text 是报错的原话，不是这一种返回空
export function nestedText(text) {
  const [said] = C.NESTED_RE.exec(String(text ?? '')) || [];
  return said ? `${C.nestedPlain(said)}，也收不了。${tellPm()}，让它清掉再来。` : '';
}

// 不认得的话：按半句拆开，带命令、带路径、整句英文的去掉，内部叫法换掉。什么都不剩就返回空
export function plain(text) {
  const parts = C.nestedPlain(text).split(/([，。；：！？\n]+)/);
  let out = '';
  for (let i = 0; i < parts.length; i += 2) {
    const words = parts[i].trim().replace(/^(?:\w*error|fatal):\s*/i, '');
    if (!/\p{Script=Han}/u.test(words) || COMMAND.test(words) || LOCAL_PATH.test(words)) continue;
    out += words + (parts[i + 1] || '').replace(/^\n+$/, '。').replaceAll('\n', '');
  }
  for (const [re, word] of WORDS) out = out.replace(re, word);
  out = out.replaceAll('主控', C.mainRoleName()).replace(/[，。；：]+$/, '');
  return !out || /[！？]$/.test(out) ? out : out + '。';
}

// 认得的话：原话里有哪一句，换成什么。带文件名的都要在这里认，plain 会把文件名当英文去掉
export const CLAIMED = /\S+ 正在由另一个.+?对话做（.+?）/;
const OTHER_RUN = /正在跑一局（(run-[\w-]+)）/;
const WHY = [
  [/正在比一场（/, () => IN_MATCH],
  [OTHER_RUN, () => IN_RUN],
  [/已经有人在写（/, () => WRITING],
  [CLAIMED, (m) => `${m[0]}。别重复做，确定要接手再开。`],
  [/另一个对话(?:正在|还在)往这个目录合并/, () => '有别的对话正在往这个项目里合改动，等了一会儿还没轮到，过一会儿再试。'],
  [/「([^」]+)」每一轮写完都要自动跑验收命令/, (m) => loopNotReady(m[1])],
  [/建工作树失败/, () => `没能给这一局建好副本，没有开局。过一会儿再试，还是不行就${tellPm()}。`],
  [/没有「.*?」这个职位/, () => '职位表里少了要用的职位，去「团队」页看看。'],
  [/合并有冲突（(.+?)），已经退回/, (m) => `${m[1]} 和项目里后来的改动撞上了，合不进去。已经退回，项目没动。${tellPm()}，让它解决了冲突再收。`],
  [/有没提交的改动，这一单也改了它们：(.+?)。可能是/, (m) => `先没合：项目里 ${m[1]} 有还没提交的改动，这一局也改了。把那些改动提交了或者放弃了，再来收。`],
  [/还有没解决的冲突（冲突标记还在）：(.+?)。解决完/, (m) => `先没合：副本里 ${m[1]} 的冲突还没解决完。${tellPm()}，解决了再收。`],
  [C.NESTED_RE, (m) => nestedText(m[0])],
  [/合并失败|读取副本内容失败|在工作树里(?:暂存|提交)失败/, () => `没合进去，项目没动。${tellPm()}，让它看看是怎么回事。`],
];
const NOTES = [
  [/在任务图上选的是(「.+?」)，这次照命令用(「.+?」)/, (m) => `任务上选的是${m[1]}，这次用的是${m[2]}。`],
  [/原来在做的对话已经不在线/, () => '原来在做这件任务的对话已经不在线，改由这一局接着做。'],
  [/推进器这次没起来/, () => '这一局要等一会儿，一分钟内会自己接着走。'],
  [/有未提交的改动，隔离副本是从最近一次提交建的/, () => '项目里有改了还没提交的东西，这一局看不到它们。'],
  [/「(.+?)」这段时间由 .+? 顶班（约 (.+?) 还给 /, (m) => `「${m[1]}」这段时间由${C.tempName()}顶班（约 ${m[2]} 换回来），这一局由${C.tempName()}来写。`],
  [/^(.+?)，这一单换 .+? 接替来做/, (m) => `${m[1]}，这一局换${C.tempName()}接替来写。`],
];

function translate(table, text) {
  for (const [re, say] of table) {
    const m = re.exec(text);
    if (m) return say(m);
  }
  return plain(text);
}

// 没做成的原因。一句都认不出就用 fallback，原话留在后台的日志里
export function why({ err }, fallback) {
  const text = err.split('\n').filter((l) => !l.startsWith('注意：')).join('\n').split(/(?:^|\n)用法：/)[0];
  const said = translate(WHY, text);
  if (!said) console.error(fallback, err);
  return said || fallback;
}

export const notesOf = ({ out, err }) => `${out}\n${err}`.split('\n').filter((l) => l.startsWith('注意：'))
  .map((l) => translate(NOTES, l.slice('注意：'.length))).filter(Boolean);

// 用户写的字（派活单、提交说明）里不露本机用户名：项目里的文件写成相对的，别处的从「~」写起。
// 派活单还要给干活的人看，所以不能换成「中控目录」这种叫法，他会找不到文件
export function hidePaths(text, dirs) {
  const own = dirs.filter(Boolean).flatMap((d) => [d, C.realDir(d)]).map((d) => [d, '项目目录', '']);
  const rows = [...own, [userHome(), '~', '~/']]
    .filter(([d]) => d.length > 1).sort((a, b) => b[0].length - a[0].length);
  let out = String(text ?? '');
  for (const [dir, name, inside] of rows) {
    for (const form of new Set([dir, dir.replaceAll('\\', '/'), dir.replaceAll('\\', '\\\\')])) {
      // 前一种是里面的文件，后一种是它自己。后面还连着字的是别的文件夹：甲 和 甲乙
      const re = `${form.replace(/[\\^$.*+?()[\]{}|]/g, '\\$&')}(?:([\\\\/]+)(?=[\\p{L}\\p{N}_.@-])|(?![\\p{L}\\p{N}_-]|\\.[\\p{L}\\p{N}]))`;
      out = out.replace(new RegExp(re, platformName() === 'win' ? 'giu' : 'gu'), (_, sep) => (sep ? inside : name));
    }
  }
  return out.replace(/(?<![\p{L}\p{N}_.\-/\\~])(?:[a-z]:)?[\\/]+(?:Users|home)[\\/]+[^\s\\/'"…]*/giu, '~');
}

// ---------- 开局 ----------
// 这个文件夹所在的仓库；不是 git 仓库、还没提交过的返回 null
async function repoOf(dir) {
  const git = (...args) => new Promise((resolve) => {
    execFile('git', ['rev-parse', ...args], { cwd: dir, encoding: 'utf8' }, (e, out) => resolve(e ? '' : out.trim()));
  });
  try {
    const [top, head] = await Promise.all([git('--show-toplevel'), git('--verify', 'HEAD')]);
    return top && head ? C.realDir(path.normalize(top)) : null;
  } catch {
    return null; // Windows 上找不到 git 会直接抛错
  }
}

export const findPlan = (name) => (typeof name === 'string' && formationNames().includes(name) ? getFormation(name) : null);
export const pickOne = () => `怎么做只能选${formationNames().map((name) => `「${name}」`).join('、')}。`;
const has = (plan, act) => !!plan?.steps.some((s) => s.do === act);

// 验收命令给页面的样子。auto 自动验收开着没有，names 登记过哪几条，self 写代码的能不能自己跑，
// shield 这台电脑上有没有保护（mac / none），open 登记成不加保护的是哪几条
export function checksView(project) {
  const { auto, self, commands } = projectChecks(project);
  return { auto, names: commands.map((c) => c.name), self, shield: shieldKind(), open: commands.filter((c) => c.open === true).map((c) => c.name) };
}

// 这个项目的验收命令记在哪个项目名下。和推进器跑的时候一样，按仓库实际所在的项目算；还没有仓库的就是它自己
export async function checksProject(p) {
  const repo = p.missing ? null : await repoOf(C.projectCodeDir(p));
  return (repo && C.projectOf(repo)) || p.name;
}

// 开局要知道的都在这里查，草稿和开局共用，比试（lib/match-page.mjs）也从这里查。no 是现在为什么不能开，tips 是能开但要说一声的。
// 不同的阵型要的不一样（审查的职位、带分身、验收命令），没说是哪一种就不看这些。
// wanted 是这次点名要跑的验收命令，草稿里还没点，按登记过的全部算
export async function lookUp(project, taskId, formation, wanted) {
  const p = C.listProjects().find((x) => x.name === project) || null;
  const dir = p && !p.missing ? C.projectCodeDir(p) : null;
  const repo = dir && await repoOf(dir);

  // 会变的等 git 回来再读。从这里到记下「正在开」中间不再等别的，连点两下才不会都放过去
  const { enabled, maxTokens: limit } = C.loadConfig().formations || {};
  const tasks = p ? C.loadTasks(p.name).tasks : [];
  const t = tasks.find((x) => x.id === taskId) || null;
  const { frozen, waiting } = C.freezeState(tasks);
  const runs = t ? R.readRuns().filter((r) => r.project === p.name && r.taskId === t.id) : [];
  const running = runs.find((r) => r.status === 'running')?.id || null;
  const matching = !!t && R.readMatches().some((m) => R.comparing(m) && m.project === p.name && m.taskId === t.id);

  const roles = C.loadRoles();
  // 老任务的负责人可能还是三家的名字，和页面上一样换成职位
  const owner = t && (roles.find((r) => r.id === t.who) || roles.find((r) => r.engine === t.who && r.main) || roles.find((r) => r.engine === t.who));
  const writers = roles.filter((r) => r.mode === 'write');
  const writer = writers.find((r) => r === owner) || writers.find((r) => r.id === 'backend') || writers[0] || null;
  const reviewers = roles.filter((r) => r.mode === 'review');
  const reviewer = reviewers.find((r) => r.id === 'reviewer') || reviewers[0] || null;
  const owned = repo && C.projectOf(repo);
  const checks = checksView(owned);
  const canTry = selfChecks(owned).some((c) => !Array.isArray(wanted) || wanted.includes(c.name));
  const plan = findPlan(formation);
  // 只有 Claude Code 带得了分身、挂得了外面的 harness：职位用的是别家，这一局也点名它来写（pageCast 里就是这样排的）
  const lead = R.needsClaude(plan);
  const hung = plan?.seats.find((s) => s.key === 'writer')?.pack;
  const cast = plan && pageCast(plan, { roles: { writer, reviewer } });
  const blocked = cast ? castBlocked(cast) : '';
  const maxTokens = plan?.stops.budget ? Math.min(limit, plan.stops.budget) : limit;

  const no = [
    [enabled !== true, '这个功能还没打开。去设置的「额度」里打开「派一次活，自己走完」，再来开局。'],
    [!p, NO_PROJECT],
    [!t, NO_TASK],
    [t?.status === 'done', '这件任务已经完成了。还要接着做，先把它改回「待开始」。'],
    [matching, IN_MATCH],
    [running, IN_RUN],
    [t && C.writingJob(t), WRITING],
    [frozen.has(t?.id), '这件任务被你冻结了，先解冻再开。'],
    [waiting.has(t?.id), `这件任务要等 ${waiting.get(t?.id)?.join('、')} 解冻，解冻了再开。`],
    [!writer, '职位表里没有写代码的职位，去「团队」页加一个再来。'],
    [!dir, '这个项目的文件夹找不到了，放回原来的地方再来。'],
    [!repo, `这个项目的文件夹还没有版本记录，没法开局。${tellPm()}「给这个项目建好版本记录」，弄好再来。`],
    [blocked, blocked],
    [has(plan, 'check') && !(checks.auto && checks.names.length), loopNotReady(formation)],
  ].find(([hit]) => hit)?.[1] || '';
  // 任务的负责人写不了，要换个人来写的原因；就是他写的是空的
  const swap = !t || !writer || writer === owner ? ''
    : t.who === 'user' ? '这件任务分给了你自己' : owner ? `${owner.name}不写代码` : '原来的负责人不在职位表里了';
  const left = !running && runs.some(waitingForUser); // 以前开的局，改动还放着没处理
  const tips = [
    swap && `${swap}，这一局由${writer.name}来写。`,
    R.needsClones(plan) && `${formation}现在由 ${C.ENGINE_NAME.claude} 带分身。`,
    hung && `这一局由 ${C.ENGINE_NAME.claude} 挂着 ${hung} 来写，它${canTry ? '能自己跑登记过的验收命令，要跑别的命令' : '那些要跑命令'}、要联网的步骤会跳过。`,
    left && '上一局的改动还没收下、也没说不要。这一局从头开始，不带那些改动。',
  ].filter(Boolean);
  return { p, t, dir, running, plan, lead, seats: cast ? castView(plan, cast) : [], writer, reviewer, checks, maxTokens, no, tips, swap, left };
}

// 任务上写着的拼成派活单的草稿；什么要求都没写的说一声
export function briefOf({ p, t, dir }) {
  const [title, desc, note] = [t?.title, t?.desc, t?.note].map((s) => String(s ?? '').trim());
  const brief = [title, desc, note && `备注：${note}`].filter(Boolean).join('\n\n');
  return { brief: hidePaths(brief, [dir, p?.dir, p?.home]), tip: desc ? '' : '没写清要做成什么，写两句再开更稳。' };
}

// 开打之前页面要的东西。不能开时别的字段也给全，页面照样画得出来
async function draft(project, taskId, formation) {
  const f = await lookUp(project, taskId, formation);
  const { t, running, lead, seats, writer, reviewer, checks, maxTokens, no, tips } = f;
  const seat = (r, engine = r?.engine) => (r ? { id: r.id, name: r.name, engine } : null);
  const { brief, tip } = briefOf(f);
  return {
    ok: !no,
    why: no || [...tips, tip].join(''),
    formation: findPlan(t?.formation) ? t.formation : R.SOLO,
    brief,
    // seats：要的那种阵型每个位置会是谁上场，和 GET /api/formations 的 seats 一样的写法
    writer: seat(writer, lead ? 'claude' : undefined), reviewer: seat(reviewer), seats, checks, maxTokens, running,
  };
}

// 用户填的花费上限，没填是 null
export function readLimit({ maxTokens = null }) {
  if (maxTokens !== null && !(Number.isSafeInteger(maxTokens) && maxTokens > 0)) refuse(400, '最多花多少要填正整数。');
  return maxTokens;
}

// 用户填的派活单、花费上限、验收命令对不对。known 是这个项目登记过的验收命令；没填的是 null
export function readOrder({ brief, maxTokens: limit, checks = null }, known) {
  const text = typeof brief === 'string' ? brief.replaceAll('\0', '').trim() : '';
  if (!text) refuse(400, '派活单是空的，写上要做什么再开。');
  if (text.length > MAX_BRIEF) refuse(400, `派活单太长了，最多 ${MAX_BRIEF} 个字，删短一点再开。`);
  const maxTokens = readLimit({ maxTokens: limit });
  if (checks !== null && !(Array.isArray(checks) && checks.every((name) => known.includes(name)))) {
    refuse(400, '验收命令只能从这个项目登记过的里面选。');
  }
  return { brief: text, maxTokens, checks };
}

const opening = new Map(); // 正在开的：[项目, 任务号] → 开局的结果

async function open(body) {
  const f = await lookUp(body?.project, body?.task, body?.formation, body?.checks);
  if (!f.t) refuse(400, f.p ? NO_TASK : NO_PROJECT);
  const { formation } = body;
  if (!f.plan) refuse(400, pickOne());
  const { brief, maxTokens, checks } = readOrder(body, f.checks.names);
  // 不给 --check 时，没过就回头的、挑一份的会把登记过的都跑一遍：全取消了不能当成没说。挑一份的没有命令可跑也开得了
  if (checks && !checks.length) {
    if (has(f.plan, 'check')) refuse(400, `「${formation}」靠验收命令判对错，至少选一条。`);
    if (has(f.plan, 'pick') && f.checks.auto && f.checks.names.length) refuse(400, `「${formation}」先看哪一份过的验收命令多，至少选一条。`);
  }

  const key = JSON.stringify([f.p.name, f.t.id]);
  if (opening.has(key)) {
    const { id } = await opening.get(key); // 前一下没开成的，这里报同样的原因
    refuse(409, '这件任务刚开了一局，不用再点。', { running: id });
  }
  if (f.no) refuse(409, f.no, f.running ? { running: f.running } : {});
  const args = ['run', formation, f.dir, '-', '--project', f.p.name, '--task', f.t.id, '--who', f.writer.id];
  if (f.plan.seats.some((s) => s.does === 'review')) args.push('--reviewer', f.reviewer.id);
  if (f.lead) args.push('--engine', 'claude');
  if (maxTokens) args.push('--max-tokens', String(maxTokens));
  if (checks?.length) args.push('--check', checks.join(','));
  if (body.take === true) args.push('--take');
  const started = start(args, brief, f.tips).finally(() => opening.delete(key));
  opening.set(key, started);
  return started;
}

async function start(args, brief, tips) {
  const r = await command(args, brief);
  // 打印过局号就是开成了，不看退出码
  const id = /^局号：(\S+)/m.exec(r.out)?.[1];
  if (!R.isRunId(id)) {
    // 查的时候还没有，命令行里刚好抢先开了一局
    const other = OTHER_RUN.exec(r.err)?.[1];
    if (other) refuse(409, IN_RUN, { running: other });
    refuse(409, why(r, `没能开局。过一会儿再试，还是不行就${tellPm()}。`), CLAIMED.test(r.err) ? { canTake: true } : {});
  }
  return { id, job: R.getRun(id)?.steps[0].jobId ?? null, notes: [...tips, ...notesOf(r)] };
}

// ---------- 停、收下、不要 ----------
const jobsOf = (steps) => steps.filter((s) => s.jobId).map((s) => C.getJob(s.last || s.jobId)).filter(Boolean);
// 写的人最后那张单：副本、验收记录、收没收下都记在它上面。各写一份的，挑中的那份才算
const writerJob = (run) => jobsOf(R.stepsBy(run, 'writer')).at(-1) || null;
// 各写一份的，每一份最后那张单。局的记录里每一份有自己的副本（worktree），给页面的样子里是 copy
const copyJobs = (run) => jobsOf((Array.isArray(run.steps) ? run.steps : []).filter((s) => s.worktree || s.copy)).filter((job) => job.worktree);
// 这一局留下的、还没处理的副本：写的人那份，和各写一份的每一份
export const leftJobs = (run) => [...new Map([writerJob(run), ...copyJobs(run)].filter(Boolean).map((job) => [job.id, job])).values()]
  .filter((job) => job.worktree && !job.outcome);

// adopted 收下了，discarded 不要了，null 还没处理。在命令行里处理的也认得出。
// 没挑出来的，收了其中一份就是收下了，每一份都不要才是不要了
export function runOutcome(run) {
  const copies = run.picked ? [] : copyJobs(run);
  if (!copies.length) return writerJob(run)?.outcome ?? null;
  return copies.some((job) => job.outcome === 'adopted') ? 'adopted' : copies.every((job) => job.outcome) ? 'discarded' : null;
}
// 停下来了，副本还放着，用户没说收下还是不要
const waitingForUser = (run) => run.status !== 'running' && !runOutcome(run) && leftJobs(run).some((job) => fs.existsSync(job.worktree));

const HANDLED = { adopted: '这一局已经收下了，改动在项目里。', discarded: '这一局已经不要了，改动清掉了。' };

// 普通单按同一副本最后一张的结果看。列表也用这一份，先看单子上的字段，最后才看副本。
export function whyNotJob(job, jobs) {
  if (!job) return '没有这张单，刷新页面再看看。';
  if (job.mode !== 'write') return '这张单不是写代码的，不能拿来比。';
  if (job.fromProject || job.targetProject) return '这张单是替别的项目做的，不能拿来比。';
  if (job.outcome) return `这张单已经${job.outcome === 'adopted' ? '收下' : '不要'}了，不能再拿来比。`;
  if (job.status === 'queued') return '这张单还在排队，等它做完再来比。';
  if (job.retrying) return '这张单还在等重试，等它做完再来比。';
  if (job.status === 'running' || job.failingOver) return '这张单还没做完，等它做完再来比。';
  if (job.status === 'stopped') return '这张单停掉了，不能拿来比。';
  if (job.status === 'lost') return '这张单中断了，不能拿来比。';
  if (job.status !== 'done') return '这张单没做成，不能拿来比。';
  if (!job.start) return '没记下这张单是从哪个版本开始的，另一份没法从同一个地方开始。';
  if (C.busyJob(job, jobs)) return '有人还在改这个副本，等改完再来比。';
  return job.worktree && fs.existsSync(job.worktree) ? '' : '这张单的副本已经不在了，没有改动可以比。';
}

// 单挑走完后又返工过，原局不会更新 last。单子按时间倒排，状态列表只给最近 200 张，原单可能不在里面。
export function lastRework(run, jobs) {
  if (run?.formation !== R.SOLO || run.status !== 'done' || !run.worktree) return null;
  const step = run.steps[0];
  const latest = jobs.find((j) => j.mode === 'write' && samePath(j.worktree, run.worktree));
  if (!step || !latest || latest.id === (step.last || step.jobId)) return null;
  const previous = C.getJob(step.last || step.jobId);
  return previous && latest.started > previous.started ? latest : null;
}

// 没有局号的是普通单算出来的单挑。列表只看记录和副本在不在，草稿、命令、占住它的那把锁里才查起点。
export function whyNotMatch(run, { checkHead = false, jobs, job } = {}) {
  if (!run) return '没有这一局，刷新页面再看看。';
  const no = run.id ? whyNotRun(run) : whyNotJob(job || writerJob(run), jobs);
  if (no) return no;
  if (run.id) {
    jobs ??= C.readJobs();
    const rework = lastRework(run, jobs);
    if (rework) {
      const why = whyNotJob(rework, jobs);
      if (why) return why;
    }
  }
  if (run.id && (checkHead || job)) {
    const writer = job || writerJob(run);
    if (writer?.fromProject || writer?.targetProject) return '这张单是替别的项目做的，不能拿来比。';
    if (writer && C.busyJob(writer, jobs)) return '有人还在改这一局的副本，等改完再来比。';
  }
  if (checkHead) {
    const head = C.git(run.worktree, ['rev-parse', '--verify', 'HEAD']);
    if (!head.ok) return '读不出副本现在的版本，没法核对两份的起点。';
    if (head.out !== run.start) return '副本里已经合进过别的改动或提交过了，两份的起点对不上，不能拿来比。';
  }
  return '';
}

function whyNotRun(run) {
  if (run.formation !== R.SOLO) return `只有走完的「${R.SOLO}」能补一份来比，这一局是「${run.formation}」。`;
  if (run.status === 'running') return '这一局还没走完，等它走完再来比。';
  const outcome = runOutcome(run);
  if (outcome) return `${HANDLED[outcome]}不能再拿来比。`;
  if (run.status !== 'done') return '这一局没走完，不能拿来比。重新开一局，或者选两种一起开。';
  // 看文件在不在：Windows 上别的进程正在写时会一时读不出内容，不能当成没在比
  if (run.match && fs.existsSync(R.matchFile(run.match))) {
    return R.getMatch(run.match)?.status === 'done' ? '这一局已经比过一场了，去成绩单上收。' : '这一局正在比。等它比完，或者先停掉那一场。';
  }
  if (R.unfinished(run)) return '这一局刚走完，还在收尾，过一会儿再来。';
  if (!run.worktree || !fs.existsSync(run.worktree)) return '这一局的副本已经不在了，没有改动可以比。';
  return run.start ? '' : '没记下这一局是从哪个版本开始的，另一份没法从同一个地方开始。';
}

// GET /api/runs、GET /api/formations 的每一局都带上这两样，原来的字段不动
export const withOutcome = ({ runs, ...rest }, jobs = C.readJobs()) => ({ ...rest,
  runs: runs.map((run) => ({ ...run, outcome: runOutcome(run), canMatch: !whyNotMatch(R.getRun(run.id), { jobs }) })) });

function notHandled(run) {
  const outcome = runOutcome(run);
  if (outcome) refuse(409, HANDLED[outcome], { outcome });
}

const handling = new Set(); // 正在收下、正在清的局号
const once = (work) => async (run, body) => {
  if (handling.has(run.id)) refuse(409, '这一局正在处理，稍等一下。');
  handling.add(run.id);
  try {
    notHandled(run);
    return await work(run, body);
  } finally {
    handling.delete(run.id);
  }
};

async function stop(run) {
  if (run.status === 'running') await stopRun(run.id);
  const { status } = R.getRun(run.id) || run;
  return { ok: true, message: { running: '正在停，收好尾就停下', done: '已经走完了' }[status] || '已经停下了' };
}

// 停在「你点头」那一步的：照这个做（可以补一句），或者不做了。step 是用户看的那份图纸停在第几步，页面给了就核对
async function answer(run, body) {
  if (typeof body?.go !== 'boolean') refuse(400, '没说是照这个做还是不做，刷新页面再试。');
  if (body.step != null && !Number.isInteger(body.step)) refuse(400, '看不出你看的是哪一份图纸，刷新页面再试。');
  if (body.note != null && typeof body.note !== 'string') refuse(400, '补的那句要写成文字。');
  const note = body.go ? (body.note || '').replaceAll('\0', '').trim() : '';
  if (note.length > MAX_BRIEF) refuse(400, `补的那句太长了，最多 ${MAX_BRIEF} 个字。`);
  if (!await answerRun(run.id, { go: body.go, note, step: body.step, via: 'page' })) refuse(409, '这一局没有在等你点头，刷新页面再看看。');
  return { ok: true, message: body.go ? '收到，照图纸接着做。' : '收到，这一局不做了，收好尾就停下。' };
}

// 提交说明：一句话，没写就用任务标题。开头的横线要去掉，不然命令行会当成参数
function commitText(run, task, message) {
  const tidy = (s) => Array.from(hidePaths(s, [run.worktree, run.dir, run.repo]).replace(/[\s\p{Cc}]+/gu, ' ').replace(/^[ -]+/, ''))
    .slice(0, MAX_MESSAGE).join('').trim();
  return [message, task?.title, C.firstLine(run.task)].map(tidy).find(Boolean) || '这一局的改动';
}

// 采纳前的检查没放行的：原话里有哪一句，跟用户怎么说
const NOT_CHECKED = [[/^(?:验过后副本内容变了|看过以后副本内容又变了)/m, CHANGED], [/^这份改动最后一次验收没过/m, '最后一次验收没过'], [/^这份改动还没验过/m, '这份改动还没验过']];
const lookFirst = (what) => refuse(409, `${what}，先看一眼改动再收。`, { look: [what] });

// Windows 上副本的文件夹可能还开着，删不掉
export const leftover = (r) => (/没删掉/.test(r.out) ? '副本的文件夹还被别的程序占着，没删干净，不影响用。' : '');

async function adopt(run, body) {
  if (run.status === 'running') refuse(409, run.stopRequested ? '这一局正在停，没走完的不能收。' : '这一局还在跑，等它走完再收。');
  if (run.status !== 'done') {
    const reason = plain(run.reason).replace(/。$/, '');
    refuse(409, `这一局没走完${reason && `（${reason}）`}，不能收。可以不要它、重新开一局；想接着做就${tellPm()}。`);
  }
  if (body?.message != null && typeof body.message !== 'string') refuse(400, '提交说明要写成文字。');
  // 看过的是哪份内容：看改动时 GET /api/jobs/<号>/diff 给的指纹
  const seen = typeof body?.seen === 'string' ? body.seen : '';
  const look = run.receipt?.look ?? ['验收单没算出来'];
  if (look.length && !seen) refuse(409, `收之前先看一眼改动：${look.join('；')}。`, { look });
  const job = writerJob(run);
  if (!job?.worktree || !fs.existsSync(job.worktree)) refuse(409, '这一局的副本已经不在了，没有改动可收。');
  if (seen) {
    const tree = await treeOf(job.worktree).catch((e) => {
      const said = nestedText(e.message);
      if (said) refuse(409, said);
      throw e;
    });
    if (tree !== seen) lookFirst(CHANGED);
  }

  // 任务删掉以后重建，号可能一样：上面没有这张单的不是同一件
  const task = (run.project && C.loadTasks(run.project).tasks.find((t) => t.id === run.taskId && t.jobs?.includes(job.id))) || null;
  // 看过的先记一笔人工核对，再照常采纳：采纳前的检查一条都不绕过。记的是用户看到的那份，不重新算，
  // 指纹也交给采纳：这中间副本要是又变了，那边会拦下
  if (seen) saveCheck(job.id, { kind: 'seen', note: SEEN_NOTE, code: 0, tail: '', ms: 0, at: C.now(), tree: seen, session: null });
  const r = await command(['adopt', job.id, commitText(run, task, body?.message), ...(seen ? ['--seen-tree', seen] : [])]);
  if (!r.ok) {
    notHandled(run);
    const unchecked = NOT_CHECKED.find(([re]) => re.test(r.err))?.[1];
    if (unchecked) lookFirst(unchecked);
    refuse(409, why(r, `没收成，项目没动。过一会儿再试，还是不行就${tellPm()}。`));
  }

  // 收成了，没挑中的几份才清。没清掉不影响收下的，说一声
  const others = leftJobs(run).filter((x) => x.id !== job.id);
  let kept = 0;
  for (const other of others) {
    const cleared = await command(['discard', other.id]);
    if (cleared.ok) continue;
    kept += 1;
    console.error(`收下了 ${run.id}，没挑中的 ${other.id} 没清掉`, cleared.err);
  }

  let message = /没有任何改动/.test(r.out) ? '这一局没有改动，没有东西要合。' : '改动已经合进项目。';
  if (others.length) message += kept ? '没挑中的那份副本没清掉，不影响用。' : '没挑中的那份清掉了。';
  if (task && R.readRuns().some((x) => x.id !== run.id && x.project === run.project && x.taskId === task.id && x.status === 'running')) {
    message += '这件任务还有新的一局在跑，先不标完成。';
  } else if (task) {
    try {
      C.updateTask(run.project, task.id, { status: 'done' }, 'user');
      message += '任务标成了完成。';
    } catch (e) {
      console.error(`收下了 ${run.id}，任务没标成完成`, e.message);
      message += '任务没能标成完成，去任务上改一下。';
    }
  }
  return { ok: true, message: message + leftover(r) };
}

async function discard(run) {
  if (run.status === 'running') refuse(409, run.stopRequested ? '这一局正在停，等它停好再来。' : '这一局还在跑，先停下再说不要。');
  // 写的人那份放最后：它一清掉就算「不要了」，前面哪份没清成还能再点一次
  const jobs = leftJobs(run).reverse();
  if (!jobs.length) refuse(409, '这一局没有留下改动，不用清。');
  let note = '';
  for (const job of jobs) {
    const r = await command(['discard', job.id]);
    if (!r.ok) {
      notHandled(run);
      refuse(409, why(r, `没清成。过一会儿再试，还是不行就${tellPm()}。`));
    }
    note ||= leftover(r);
  }
  return { ok: true, message: '这一局的改动清掉了，项目没动。' + note };
}

// ---------- 接口 ----------
// 比试的成绩单也从这里收：看过的指纹、采纳前的检查都是同一套
export const adoptRun = once(adopt);
const discardRun = once(discard);
// 成绩单有结果以后，命令行收了一份留下的另一份，只能回它自己那一局处理。
const alone = (work) => async (run, body) => {
  const match = R.getMatch(run.match);
  if (match && (R.comparing(match) || !(await import('./match.mjs')).matchOutcome(match).outcome)) {
    refuse(409, '这一局在比试里，去成绩单上收。');
  }
  return work(run, body);
};
const ACTIONS = { stop, answer, adopt: alone(adoptRun), discard: alone(discardRun) };

// 起命令时会去掉 ZK_JOB，命令自己就拦不住了，要在这里拦
export function notInJob(what) {
  if ('ZK_JOB' in process.env) refuse(403, `外派任务里不能${what}。`);
}

// rest 是地址里 /api/runs/ 后面的几段。返回 { code, body }，不归这里管的返回 null
export const runsApi = (method, rest, { query, body } = {}) => {
  const [id, action] = rest;
  if (method === 'GET' && rest.length === 1 && id === 'draft') {
    return reply(() => draft(query.get('project'), query.get('task'), query.get('formation')));
  }
  if (method !== 'POST' || (rest.length && !(rest.length === 2 && Object.hasOwn(ACTIONS, action)))) return null;
  return reply(async () => {
    notInJob('开局、停局、回话，也不能收下或不要');
    if (!rest.length) return open(body);
    const run = await R.readRun(id) || refuse(404, '没有这一局，刷新页面再看看。');
    return ACTIONS[action](run, body);
  });
};

// ---------- 阵型：看全文，检查、加、去掉 ----------
// 写错了不算出错，照样回 200：errors 是第几行、怎么改
const formationText = ({ text } = {}) => (typeof text === 'string' && text.trim() ? text : refuse(400, '里面是空的，把整份阵型放进来。'));
const FORMATION_ACTIONS = {
  check(body) {
    const { ok, errors, plan } = parseFormation(formationText(body));
    return ok ? { ok, formation: plan } : { ok, errors };
  },
  add(body) {
    notInJob('加阵型');
    const { ok, errors, name } = addFormation(formationText(body));
    return ok ? { ok, formation: getFormation(name) } : { ok, errors };
  },
  remove(body) {
    notInJob('去掉阵型');
    if (typeof body?.name !== 'string' || !removeFormation(body.name)) refuse(409, '只能去掉自己加的阵型，这个不是。');
    return { ok: true };
  },
};

// rest 是地址里 /api/formations/ 后面的几段，返回的和 runsApi 一样
export const formationsApi = (method, rest, { query, body } = {}) => {
  const [action] = rest;
  if (rest.length !== 1) return null;
  if (method === 'GET' && action === 'text') {
    return reply(() => {
      const text = readFormationText(query.get('name') || '');
      return text === null ? refuse(404, '没有这个阵型，刷新页面再看看。') : { text };
    });
  }
  return method === 'POST' && Object.hasOwn(FORMATION_ACTIONS, action) ? reply(() => FORMATION_ACTIONS[action](body || {})) : null;
};

// ---------- 外面的 harness：装、列、去掉 ----------
// rest 是地址里 /api/packs/ 后面的几段，返回的和 runsApi 一样。已经装过同名的回 409 带 canReplace，再点一次带上 replace 才换
export const packsApi = (method, rest, { body } = {}) => {
  if (method === 'GET' && !rest.length) return reply(() => ({ packs: listPacks() }));
  if (method !== 'POST' || (rest.length && !(rest.length === 2 && rest[1] === 'remove'))) return null;
  return reply(() => {
    notInJob('装、去掉外面的 harness');
    return rest.length ? { ok: true, message: removePack(rest[0]) } : addPack(body?.from, { replace: body?.replace === true });
  });
};

export async function reply(work) {
  try {
    return { code: 200, body: await work() };
  } catch (e) {
    if (e instanceof Refused || e instanceof PackError) return { code: e.code, body: { error: e.message, ...e.more } };
    if (e instanceof C.LockBusyError || e instanceof StaleAnswerError) return { code: 409, body: { error: e.message } };
    console.error('页面上处理一局时出错', e);
    return { code: 500, body: { error: '后台出了点问题，没做成。过一会儿再试。' } };
  }
}
