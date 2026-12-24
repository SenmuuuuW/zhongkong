// 「跑测试」的按钮：node lib/check-button.mjs <单号>。只有一个工具的 MCP 服务，由写代码的 Claude Code 拉起来
// （lib/zk.mjs 的 seatCommand 里接上），标准输入输出上一行一条 JSON-RPC。
//
// 写代码的 Claude Code 没有命令行。这个按钮只能按名字跑用户登记过的验收命令：命令只从登记表里拿，多传了别的参数就不跑；
// 每按一次都重新查一遍还能不能跑，用户中途关掉，马上就按不动。Mac 上关在保护里跑（lib/shield.mjs）。
// 跑了几次记在工单的 tries：[{ name, code, ms, at }]，还在跑的 code 是 null，另有 pid。
// 不能记进 checks：那是我们验收的结果，采纳时要看，它自己跑的不能算。
import readline from 'node:readline';
import * as C from './core.mjs';
import * as R from './runs.mjs';
import { BLOCKED_NOTE, changedBy, projectChecks, runCommand, sweeper, timeoutMs } from './run-checks.mjs';
import { shieldKind } from './shield.mjs';

const TOOL = 'run_check';
const MAX_MIN = 5; // 每次最多跑几分钟，登记的更短就用更短的

const id = process.argv[2];
const closing = new AbortController();
const send = (message) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...message }) + '\n');

// 现在能不能跑这一条。能跑返回 { job, command }，不能的返回 { why }
function lookUp({ name, ...more }) {
  if (Object.keys(more).length) return { why: '只收 name 这一个参数，别的都不认' };
  const job = C.getJob(id);
  if (job?.status !== 'running' || job.stopRequested || job.outcome || !job.worktree) return { why: '这张单已经不在跑了' };
  const run = R.getRun(job.run);
  const names = R.buttonOf(job, run);
  if (!names.length) return { why: '这张单不能自己跑测试' };
  if (typeof name !== 'string' || !names.includes(name)) return { why: `没有登记过这一条，能跑的只有：${names.join('、')}` };
  // 按仓库实际在哪个项目查，和推进器验收时一样：别的项目登记的命令、打开的开关，管不到这里
  const { auto, self, commands } = projectChecks(C.projectOf(run.repo));
  if (!auto) return { why: '这个项目的自动验收关掉了' };
  if (!self) return { why: '用户关掉了「写代码的自己跑测试」' };
  const command = commands.find((c) => c.name === name);
  if (!command) return { why: '登记表里已经没有这一条了' };
  if (command.open === true && shieldKind() === 'mac') return { why: '这一条登记成不加保护的，只有验收时才跑' };
  return { job, command };
}

// 在锁里改这张单的 tries，返回 change 返回的东西；change 返回空就不写
function record(change) {
  return C.withLock(C.jobFile(id), () => {
    const job = C.getJob(id);
    if (!job) throw new Error('工单找不到了');
    const tries = [...(job.tries || [])];
    const result = change(tries);
    if (result) C.saveJob({ ...job, tries });
    return result;
  }, { busy: '工单正忙，稍后再试' });
}

// 先记一次再跑，服务重启也不会从头算。返回这是第几次，用完了返回 0
const claim = (name, at) => record((tries) => (tries.length < R.MAX_TRIES ? tries.push({ name, code: null, ms: null, at }) : 0));

async function press(input) {
  if (closing.signal.aborted) return { why: '这张单停了' };
  const { why, job, command } = lookUp(input);
  if (why) return { why };
  const { name } = command;
  const before = C.checkTree(job.worktree);
  const shield = shieldKind() === 'mac';
  const sweep = shield ? sweeper(job.worktree) : null;
  const at = C.now();
  const nth = claim(name, at);
  if (!nth) return { why: `这一单的 ${R.MAX_TRIES} 次用完了` };
  // 次数上面已经记下了，这里只补结果：没补上不影响这次跑
  const note = (row) => { try { record((tries) => (tries[nth - 1] = { name, code: null, ms: null, at, ...row })); } catch {} };

  const minutes = Math.min(MAX_MIN, command.timeoutMin);
  const start = Date.now();
  const res = await runCommand(command.argv, job.worktree, timeoutMs(minutes), {
    shield, quiet: true, signal: closing.signal,
    // 进程号只留到跑完。这个服务被强行停掉、来不及收尾时，由看着这张单的进程去停（lib/zk.mjs 的 runJob）
    onStart: (pid) => note({ pid }),
  });
  note({ code: res.code, ms: Date.now() - start });
  const swept = sweep?.();
  if (res.interrupted) return { why: '这张单停了，测试没跑完' };
  const changed = changedBy(job.worktree, before, C.checkTree(job.worktree), swept);
  const how = res.code === 0 ? '过了' : res.code === 124 ? `没过（超时，最多跑 ${minutes} 分钟）` : res.code === 127 ? '没过（跑不起来）' : `没过（退出码 ${res.code}）`;
  return { text: [
    `「${name}」${how}。还能跑 ${R.MAX_TRIES - nth} 次。`,
    res.blocked && `${BLOCKED_NOTE}。真是这样就不是你的代码错了，不要为它改代码，写进交回。`,
    changed && `跑的时候，副本里这些文件被测试改了：${changed.join('、')}。不该留下的改回去，改不回去的写进交回。`,
    `输出的最后一段：\n${res.tail.trim() || '（没有输出）'}`,
  ].filter(Boolean).join('\n') };
}

// 同时来几个就排队，一次只跑一个：蜂群的分身也能按，几个一起跑会互相踩
let queue = Promise.resolve();
function call(input) {
  const turn = queue.then(() => press(input)).catch((e) => ({ why: C.firstLine(e.message, 200) }));
  queue = turn;
  return turn;
}

function tools() {
  const names = R.buttonOf(C.getJob(id));
  if (!names.length) return [];
  return [{
    name: TOOL,
    description: `在这个工作树里跑一条登记过的验收命令，返回过没过和最后一段输出。只有这几条：${names.join('、')}。一张单最多跑 ${R.MAX_TRIES} 次，每次最多 ${MAX_MIN} 分钟。`,
    inputSchema: { type: 'object', properties: { name: { type: 'string', enum: names, description: '跑哪一条' } }, required: ['name'], additionalProperties: false },
  }];
}

async function answer({ method, params }) {
  if (method === 'initialize') {
    return { protocolVersion: params?.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'zk', version: '1' } };
  }
  if (method === 'ping') return {};
  if (method === 'tools/list') return { tools: tools() };
  if (method !== 'tools/call') return null;
  const { why, text } = params?.name === TOOL ? await call(params.arguments || {}) : { why: `只有 ${TOOL} 这一个工具` };
  return { ...(why ? { isError: true } : {}), content: [{ type: 'text', text: why ? `跑不了：${why}` : text }] };
}

async function receive(line) {
  let message;
  try { message = JSON.parse(line); } catch { return; }
  if (message?.id === undefined || typeof message.method !== 'string') return; // 通知，和看不懂的，都不用回
  const result = await answer(message);
  send({ id: message.id, ...(result ? { result } : { error: { code: -32601, message: '没有这个方法' } }) });
}

// 那头断开、叫停：正在跑的测试连同它起的进程马上停掉，临时文件夹删掉（runCommand 里做），再退出
function close() {
  if (closing.signal.aborted) return;
  closing.abort();
  queue.finally(() => process.exit(0));
}

process.stdout.on('error', () => {}); // 那头已经不在了
for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(sig, close);
readline.createInterface({ input: process.stdin }).on('line', receive).on('close', close);
