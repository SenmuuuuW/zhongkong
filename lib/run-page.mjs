// 网页上开一局、停一局、收下、不要，不用回到对话里打命令。app/server.mjs 只管转过来，规矩都在这里。
//
// 开局、收下、不要都是起现成的 zk 命令去做：派活和采纳的规矩只有命令行那一套，这里不另写。
// 命令的原话是写给项目经理看的，带着命令和路径，给页面之前都换成大白话。
import fs from 'node:fs';
import path from 'node:path';
import * as C from './core.mjs';
import * as R from './runs.mjs';
import { treeOf } from './copy-diff.mjs';
import { stopRun } from './formation-run.mjs';
import { execFile, platformName, userHome, writeChildStdin } from './platform.mjs';
import { projectChecks, saveCheck } from './run-checks.mjs';
import { leadBlocked } from './zk.mjs';

const MAX_BRIEF = 20000;
const MAX_MESSAGE = 100;
const SEEN_NOTE = '用户在页面上看过改动后收下';
const CHANGED = '改动后来又变过';
const NO_PROJECT = '没有这个项目，刷新页面再看看。';
const NO_TASK = '没有这件任务，可能已经删掉了，刷新页面再看看。';
const NO_REVIEWER = '职位表里没有审查的职位，去「团队」页加一个再来。';
const IN_RUN = '这件任务正在跑一局。等它走完，或者先停掉再开。';
const WRITING = '已经有人在写这件任务了。等它写完，或者在外派记录里先停掉，再来开局。';
const tellPm = () => `跟${C.mainRoleName()}说一声`;
const loopNotReady = () => `「循环」每一轮写完都要自动跑验收命令，这个项目还没弄好。${tellPm()}「给这个项目登记验收命令，打开自动验收」，弄好再来。`;

// 做不了的：code 是状态码，more 是一起给页面的字段
class Refused extends Error {
  constructor(code, message, more = {}) {
    super(message);
    this.code = code;
    this.more = more;
  }
}
const refuse = (code, message, more) => { throw new Refused(code, message, more); };

// 起一条中控自己的命令，等它的时候后台照常接别的请求。不算在任何对话名下（workerEnv 去掉了 ZK_JOB 和两个对话号）。
// 不设超时：合到一半被杀掉会留下半截；等锁最多等多久，命令自己有数
function command(args, input) {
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

// 不认得的话：按半句拆开，带命令、带路径、整句英文的去掉，内部叫法换掉。什么都不剩就返回空
function plain(text) {
  const parts = String(text ?? '').split(/([，。；：！？\n]+)/);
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
const CLAIMED = /\S+ 正在由另一个.+?对话做（.+?）/;
const OTHER_RUN = /正在跑一局（(run-[\w-]+)）/;
const WHY = [
  [/已经有人在写（/, () => WRITING],
  [CLAIMED, (m) => `${m[0]}。别重复做，确定要接手再开。`],
  [/另一个对话(?:正在|还在)往这个目录合并/, () => '有别的对话正在往这个项目里合改动，等了一会儿还没轮到，过一会儿再试。'],
  [/「循环」每一轮写完都要自动跑验收命令/, loopNotReady],
  [/建工作树失败/, () => `没能给这一局建好副本，没有开局。过一会儿再试，还是不行就${tellPm()}。`],
  [/没有「.*?」这个职位/, () => '职位表里少了要用的职位，去「团队」页看看。'],
  [/合并有冲突（(.+?)），已经退回/, (m) => `${m[1]} 和项目里后来的改动撞上了，合不进去。已经退回，项目没动。${tellPm()}，让它解决了冲突再收。`],
  [/有没提交的改动，这一单也改了它们：(.+?)。可能是/, (m) => `先没合：项目里 ${m[1]} 有还没提交的改动，这一局也改了。把那些改动提交了或者放弃了，再来收。`],
  [/还有没解决的冲突（冲突标记还在）：(.+?)。解决完/, (m) => `先没合：副本里 ${m[1]} 的冲突还没解决完。${tellPm()}，解决了再收。`],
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
function why({ err }, fallback) {
  const text = err.split('\n').filter((l) => !l.startsWith('注意：')).join('\n').split(/(?:^|\n)用法：/)[0];
  const said = translate(WHY, text);
  if (!said) console.error(fallback, err);
  return said || fallback;
}

const notesOf = ({ out, err }) => `${out}\n${err}`.split('\n').filter((l) => l.startsWith('注意：'))
  .map((l) => translate(NOTES, l.slice('注意：'.length))).filter(Boolean);

// 用户写的字（派活单、提交说明）里不露本机用户名：项目里的文件写成相对的，别处的从「~」写起。
// 派活单还要给干活的人看，所以不能换成「中控目录」这种叫法，他会找不到文件
function hidePaths(text, dirs) {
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

const isFormation = (name) => typeof name === 'string' && Object.hasOwn(R.FORMATIONS, name);

// 开局要知道的都在这里查，草稿和开局共用。no 是现在为什么不能开，tips 是能开但要说一声的。
// 不同的阵型要的不一样（审查的职位、验收命令），没说是哪一种就不看这些
async function lookUp(project, taskId, formation) {
  const p = C.listProjects().find((x) => x.name === project) || null;
  const dir = p && !p.missing ? C.projectCodeDir(p) : null;
  const repo = dir && await repoOf(dir);

  // 会变的等 git 回来再读。从这里到记下「正在开」中间不再等别的，连点两下才不会都放过去
  const { enabled, maxTokens } = C.loadConfig().formations || {};
  const tasks = p ? C.loadTasks(p.name).tasks : [];
  const t = tasks.find((x) => x.id === taskId) || null;
  const { frozen, waiting } = C.freezeState(tasks);
  const runs = t ? R.readRuns().filter((r) => r.project === p.name && r.taskId === t.id) : [];
  const running = runs.find((r) => r.status === 'running')?.id || null;

  const roles = C.loadRoles();
  // 老任务的负责人可能还是三家的名字，和页面上一样换成职位
  const owner = t && (roles.find((r) => r.id === t.who) || roles.find((r) => r.engine === t.who && r.main) || roles.find((r) => r.engine === t.who));
  const writers = roles.filter((r) => r.mode === 'write');
  const writer = writers.find((r) => r === owner) || writers.find((r) => r.id === 'backend') || writers[0] || null;
  const reviewers = roles.filter((r) => r.mode === 'review');
  const reviewer = reviewers.find((r) => r.id === 'reviewer') || reviewers[0] || null;
  const { auto, commands } = projectChecks(repo && C.projectOf(repo));
  const parts = isFormation(formation) ? R.FORMATIONS[formation] : [];
  // 蜂群只有 Claude Code 带得了分身：职位用的是别家，这一局也点名它来写
  const lead = parts.includes('lead');
  const blocked = lead && writer ? leadBlocked(writer, 'claude') : '';

  const no = [
    [enabled !== true, '这个功能还没打开。去设置的「额度」里打开「派一次活，自己走完」，再来开局。'],
    [!p, NO_PROJECT],
    [!t, NO_TASK],
    [t?.status === 'done', '这件任务已经完成了。还要接着做，先把它改回「待开始」。'],
    [running, IN_RUN],
    [t && C.writingJob(t), WRITING],
    [frozen.has(t?.id), '这件任务被你冻结了，先解冻再开。'],
    [waiting.has(t?.id), `这件任务要等 ${waiting.get(t?.id)?.join('、')} 解冻，解冻了再开。`],
    [!writer, '职位表里没有写代码的职位，去「团队」页加一个再来。'],
    [!dir, '这个项目的文件夹找不到了，放回原来的地方再来。'],
    [!repo, `这个项目的文件夹还没有版本记录，没法开局。${tellPm()}「给这个项目建好版本记录」，弄好再来。`],
    [parts.includes('review') && !reviewer, NO_REVIEWER],
    [parts.includes('again') && !(auto && commands.length), loopNotReady()],
    [blocked, blocked],
  ].find(([hit]) => hit)?.[1] || '';
  const who = t?.who === 'user' ? '这件任务分给了你自己' : owner ? `${owner.name}不写代码` : '原来的负责人不在职位表里了';
  const tips = [
    t && writer && writer !== owner && `${who}，这一局由${writer.name}来写。`,
    lead && `蜂群现在由 ${C.ENGINE_NAME.claude} 带分身。`,
    !running && runs.some(waitingForUser) && '上一局的改动还没收下、也没说不要。这一局从头开始，不带那些改动。',
  ].filter(Boolean);
  return { p, t, dir, running, lead, writer, reviewer, checks: { auto, names: commands.map((c) => c.name) }, maxTokens, no, tips };
}

// 开打之前页面要的东西。不能开时别的字段也给全，页面照样画得出来
async function draft(project, taskId, formation) {
  const { p, t, dir, running, lead, writer, reviewer, checks, maxTokens, no, tips } = await lookUp(project, taskId, formation);
  const seat = (r, engine = r?.engine) => (r ? { id: r.id, name: r.name, engine } : null);
  const [title, desc, note] = [t?.title, t?.desc, t?.note].map((s) => String(s ?? '').trim());
  const brief = [title, desc, note && `备注：${note}`].filter(Boolean).join('\n\n');
  return {
    ok: !no,
    why: no || [...tips, ...(desc ? [] : ['没写清要做成什么，写两句再开更稳。'])].join(''),
    formation: isFormation(t?.formation) ? t.formation : '单挑',
    brief: hidePaths(brief, [dir, p?.dir, p?.home]),
    writer: seat(writer, lead ? 'claude' : undefined), reviewer: seat(reviewer), checks, maxTokens, running,
  };
}

const opening = new Map(); // 正在开的：[项目, 任务号] → 开局的结果

async function open(body) {
  const f = await lookUp(body?.project, body?.task, body?.formation);
  if (!f.t) refuse(400, f.p ? NO_TASK : NO_PROJECT);
  const { formation, maxTokens = null, checks = null } = body;
  if (!isFormation(formation)) refuse(400, `怎么做只能选${Object.keys(R.FORMATIONS).map((name) => `「${name}」`).join('、')}。`);
  const brief = typeof body.brief === 'string' ? body.brief.replaceAll('\0', '').trim() : '';
  if (!brief) refuse(400, '派活单是空的，写上要做什么再开。');
  if (brief.length > MAX_BRIEF) refuse(400, `派活单太长了，最多 ${MAX_BRIEF} 个字，删短一点再开。`);
  if (maxTokens !== null && !(Number.isSafeInteger(maxTokens) && maxTokens > 0)) refuse(400, '最多花多少要填正整数。');
  if (checks !== null && !(Array.isArray(checks) && checks.every((name) => f.checks.names.includes(name)))) {
    refuse(400, '验收命令只能从这个项目登记过的里面选。');
  }
  // 不给 --check 时，循环会把登记过的都跑一遍：全取消了不能当成没说
  if (checks && !checks.length && R.FORMATIONS[formation].includes('again')) refuse(400, `「${formation}」靠验收命令判对错，至少选一条。`);

  const key = JSON.stringify([f.p.name, f.t.id]);
  if (opening.has(key)) {
    const { id } = await opening.get(key); // 前一下没开成的，这里报同样的原因
    refuse(409, '这件任务刚开了一局，不用再点。', { running: id });
  }
  if (f.no) refuse(409, f.no, f.running ? { running: f.running } : {});
  const args = ['run', formation, f.dir, '-', '--project', f.p.name, '--task', f.t.id, '--who', f.writer.id];
  if (R.FORMATIONS[formation].includes('review')) args.push('--reviewer', f.reviewer.id);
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
// 写的人最后那张单：副本、验收记录、收没收下都记在它上面
function writerJob(run) {
  const steps = (Array.isArray(run.steps) ? run.steps : []).filter((s) => s.seat === 'writer' && s.jobId);
  return steps.map((s) => C.getJob(s.last || s.jobId)).filter(Boolean).at(-1) || null;
}

// adopted 收下了，discarded 不要了，null 还没处理。在命令行里处理的也认得出
export const runOutcome = (run) => writerJob(run)?.outcome ?? null;
// 停下来了，副本还放着，用户没说收下还是不要
function waitingForUser(run) {
  const job = run.status !== 'running' && writerJob(run);
  return !!job?.worktree && !job.outcome && fs.existsSync(job.worktree);
}
// GET /api/runs、GET /api/formations 的每一局都带上它，原来的字段不动
export const withOutcome = ({ runs, ...rest }) => ({ ...rest, runs: runs.map((run) => ({ ...run, outcome: runOutcome(run) })) });

const HANDLED = { adopted: '这一局已经收下了，改动在项目里。', discarded: '这一局已经不要了，改动清掉了。' };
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
const leftover = (r) => (/没删掉/.test(r.out) ? '副本的文件夹还被别的程序占着，没删干净，不影响用。' : '');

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
  if (seen && await treeOf(job.worktree) !== seen) lookFirst(CHANGED);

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

  let message = /没有任何改动/.test(r.out) ? '这一局没有改动，没有东西要合。' : '改动已经合进项目。';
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
  const job = writerJob(run);
  if (!job?.worktree) refuse(409, '这一局没有留下改动，不用清。');
  const r = await command(['discard', job.id]);
  if (!r.ok) {
    notHandled(run);
    refuse(409, why(r, `没清成。过一会儿再试，还是不行就${tellPm()}。`));
  }
  return { ok: true, message: '这一局的改动清掉了，项目没动。' + leftover(r) };
}

// ---------- 接口 ----------
const ACTIONS = { stop, adopt: once(adopt), discard: once(discard) };

// rest 是地址里 /api/runs/ 后面的几段。返回 { code, body }，不归这里管的返回 null
export async function runsApi(method, rest, { query, body } = {}) {
  try {
    if (method === 'GET' && rest.length === 1 && rest[0] === 'draft') {
      return { code: 200, body: await draft(query.get('project'), query.get('task'), query.get('formation')) };
    }
    const [id, action] = rest;
    if (method !== 'POST' || (rest.length && !(rest.length === 2 && Object.hasOwn(ACTIONS, action)))) return null;
    // 起命令时会去掉 ZK_JOB，命令自己就拦不住了，要在这里拦
    if ('ZK_JOB' in process.env) refuse(403, '外派任务里不能开局、停局，也不能收下或不要。');
    if (!rest.length) return { code: 200, body: await open(body) };
    const run = await R.readRun(id) || refuse(404, '没有这一局，刷新页面再看看。');
    return { code: 200, body: await ACTIONS[action](run, body) };
  } catch (e) {
    if (e instanceof Refused) return { code: e.code, body: { error: e.message, ...e.more } };
    if (e instanceof C.LockBusyError) return { code: 409, body: { error: e.message } };
    console.error('页面上处理一局时出错', e);
    return { code: 500, body: { error: '中控这边出了点问题，没做成。过一会儿再试。' } };
  }
}
