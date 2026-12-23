// 重放接上推进器（lib/replay-launch.mjs 和 replay-cli.mjs 的 run）：用假 Codex 写、假 Claude 审，真走几格
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { setup } from './formation-fixture.mjs';

const REPO = fileURLToPath(new URL('..', import.meta.url));
const TMP = fs.realpathSync.native(os.tmpdir());
const BAD = 'export const sum = (a, b) => a - b;\n';
const GOOD = 'export const sum = (a, b) => a + b;\n';
const PROMPT = '求和算错了，改对';
const SELF_CHECK = '交之前，自己对着上面的要求从头检查一遍，发现问题就改好再交。';
const CHECK = "import { sum } from '../src/求和.mjs';\nif (sum(1, 2) !== 3) { console.error('求和不对'); process.exit(1); }\nconsole.log('通过');\n";

const SEAL = '只看你的工作目录和上面交给你的文件，别的文件夹不要翻，翻了这次就作废。';

// 假命令把看到的记在自己旁边的文件里，一次一行
const note = (name, what) => `fs.appendFileSync(require('node:path').join(__dirname, '${name}'), JSON.stringify(${what}) + '\\n');`;

// 假 Codex 在隔离文件夹里干的活：改对求和、新加一个文件、删掉一个文件；审查提了必须修再叫它时，多写一个文件
const CODEX = [
  note('写的.jsonl', "args.at(-1) === '-' ? fs.readFileSync(0, 'utf8') : args.at(-1)"),
  "if (resume) fs.writeFileSync('改过.txt', '按审查改了');",
  'else {',
  `  fs.writeFileSync('src/求和.mjs', ${JSON.stringify(GOOD)});`,
  "  fs.writeFileSync('src/新加.mjs', 'export const x = 1;\\n');",
  "  fs.rmSync('旧的.txt');",
  '}',
  'done();',
].join('\n');

// 假 Claude 审的时候：先翻一下 --add-dir 开给它的文件夹，再读里面的改动，和真的一样留下记录，查偷看时不能算它偷看
const CLAUDE = [
  "const prompt = process.platform === 'win32' ? fs.readFileSync(0, 'utf8') : args[args.indexOf('-p') + 1];",
  "const dir = args[args.indexOf('--add-dir') + 1];",
  'const files = fs.readdirSync(dir);',
  note('审的.jsonl', '{ args, prompt, files }'),
  "say({ type: 'assistant', message: { content: [",
  "  { type: 'tool_use', id: 'a', name: 'Glob', input: { pattern: '*', path: dir } },",
  "  { type: 'tool_use', id: 'b', name: 'Read', input: { file_path: require('node:path').join(dir, files[0]) } },",
  '] } });',
].join('\n');

function write(dir, rel, text) {
  const file = path.join(dir, ...rel.split('/'));
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
}
const read = (dir, rel) => fs.readFileSync(path.join(dir, ...rel.split('/')), 'utf8');
const has = (dir, rel) => fs.existsSync(path.join(dir, ...rel.split('/')));

test('重放真派活：单挑、自查、写审改各走一格，改动搬回副本，判分、工单、花费、型号都对；每张单都封住，审的人只打得开要审的改动；到花费上限停的照常判分', async (t) => {
  const f = await setup(t, { codex: CODEX, claude: CLAUDE, mustFix: 1 });
  for (const name of ['replay-cli.mjs', 'replay-launch.mjs']) fs.copyFileSync(path.join(REPO, 'lib', name), path.join(f.home, 'lib', name));
  // 命令入口的主目录换到项目总文件夹外面：副本放在 <主目录>/.zhongkong-replay 里
  const home = fs.mkdtempSync(path.join(TMP, 'zk-replay-launch-'));
  // 推进器的当前目录就是副本，Windows 上它刚收尾、还没退的那一会儿删不掉（EBUSY），等一等再删
  t.after(async () => {
    for (let tries = 0; ; tries++) {
      try {
        return fs.rmSync(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
      } catch (e) {
        if (e.code !== 'EBUSY' || tries > 100) throw e;
      }
      await new Promise((r) => setTimeout(r, 100));
    }
  });
  // 从一个项目的目录里起命令：派出去的单也不能挂到这个项目名下
  const cli = (...args) => spawnSync(process.execPath, [path.join(f.home, 'lib', 'replay-cli.mjs'), ...args],
    { cwd: f.project, env: { ...f.env, HOME: home, USERPROFILE: home }, encoding: 'utf8', timeout: 150000, killSignal: 'SIGKILL' });

  // 考题：起点求和写错了，成品改对并加了检查
  const repo = path.join(f.root, '题一');
  fs.mkdirSync(repo);
  f.git(repo, 'init', '-q', '-b', 'main');
  write(repo, 'src/求和.mjs', BAD);
  write(repo, '旧的.txt', '该删的\n');
  f.git(repo, 'add', '-A');
  f.git(repo, 'commit', '-qm', '起点');
  const start = f.git(repo, 'rev-parse', 'HEAD');
  write(repo, 'src/求和.mjs', GOOD);
  write(repo, 'test/求和.check.mjs', CHECK);
  f.git(repo, 'add', '-A');
  f.git(repo, 'commit', '-qm', '成品');
  const kase = {
    id: '题一', repo, start, tip: f.git(repo, 'rev-parse', 'HEAD'), tests: ['test/求和.check.mjs'],
    commands: [{ name: '检查', argv: [process.execPath, 'test/求和.check.mjs'], timeoutMin: 1 }], prompt: PROMPT, promptKind: 'user',
  };
  const file = path.join(home, '考题.json');
  fs.writeFileSync(file, JSON.stringify([kase]));

  const out = cli('run', file, '--batch', '试跑', '--max-tokens', '100000', '--concurrency', '1');
  assert.equal(out.status, 0, out.stderr + out.stdout);
  assert.match(out.stdout, /^1 道题 × 3 种做法（单挑、自查、写审改）× 1 遍 = 3 格；每格最多花 100000 新用量，整批最多 300000$/m);
  assert.match(out.stdout, /^题一 \/ 单挑 \/ 第 1 遍：做对了；新用量 70，\d+ 秒$/m);
  assert.match(out.stdout, /^题一 \/ 写审改 \/ 第 1 遍：做对了；新用量 \d+，\d+ 秒$/m);
  assert.match(out.stdout, /批次 试跑：1 道题 × 3 种做法 × 1 遍 = 3 格，做完 3 格/);
  assert.match(out.stdout, /^写审改：做对 1 格，没做对 0 格，作废 0 格；按题算平均做对 100%（1 道题）；有 0 格要人看$/m);
  assert.match(out.stdout, /用的型号：写 Codex \S.*；审 Claude Code \S/);
  assert.match(out.stdout, /样本太少，看不出差别/);
  assert.deepEqual(f.calls().sort(), ['resume', 'review', 'write', 'write', 'write']);

  const state = JSON.parse(fs.readFileSync(path.join(f.C.STATE, 'replays', '试跑.json'), 'utf8'));
  const { runCost } = await f.mod('ledger');
  const runs = f.R.readRuns();
  const base = path.join(home, '.zhongkong-replay', '试跑', '题一');
  for (const [arm, jobCount, files] of [['单挑', 1, 3], ['自查', 1, 3], ['写审改', 3, 4]]) {
    const cell = state.cells[`题一/${arm}/1`];
    const dir = path.join(base, arm, '1');
    assert.deepEqual([cell.done, cell.status, cell.verdict, cell.grade.ok], [true, 'done', 'pass', true], arm);
    assert.deepEqual(cell.audit, { voided: false, hits: [], review: [] }, arm);

    // 改动搬回了副本：修改、新加、删除都对；HEAD 还在起点
    assert.equal(read(dir, 'src/求和.mjs'), GOOD, arm);
    assert.equal(read(dir, 'src/新加.mjs'), 'export const x = 1;\n', arm);
    assert.equal(has(dir, '旧的.txt'), false, arm);
    assert.equal(has(dir, '改过.txt'), arm === '写审改', arm);
    assert.equal(has(dir, 'test/求和.check.mjs'), false, arm);
    const marker = JSON.parse(fs.readFileSync(path.join(dir, '.git', 'zk-replay.json'), 'utf8'));
    assert.equal(f.git(dir, 'rev-parse', 'HEAD'), marker.base, arm);
    assert.equal(cell.grade.changed, files, arm);
    assert.deepEqual([...cell.grade.changedFiles].sort(), ['src/新加.mjs', 'src/求和.mjs', '旧的.txt', ...(arm === '写审改' ? ['改过.txt'] : [])].sort(), arm);

    // 这一局的工单都在，花费和账本算的一样
    const run = runs.find((r) => f.C.realDir(r.dir) === f.C.realDir(dir));
    assert.ok(run, arm);
    assert.deepEqual([run.status, run.project, run.taskId, run.maxTokens, run.checks, run.files], ['done', null, null, 100000, [], []], arm);
    const jobs = f.C.readJobs().filter((j) => j.run === run.id);
    assert.equal(jobs.length, jobCount, arm);
    assert.deepEqual([...cell.jobs].sort(), jobs.map((j) => j.id).sort(), arm);
    assert.ok(jobs.every((j) => !j.project && !j.taskId && !j.session), arm);
    const cost = runCost(run.id);
    assert.deepEqual(cell.usage, { fresh: cost.fresh, cached: cost.cached, jobs: jobCount, running: 0, unmetered: cost.unmetered }, arm);
    if (jobCount === 1) assert.deepEqual([cell.usage.fresh, cell.usage.cached, cell.usage.unmetered], [70, 40, 0], arm);
    else assert.ok(cell.usage.fresh > 70, arm);
    // 型号：每张单一条
    assert.deepEqual(cell.models.map((m) => [m.job, m.seat, m.engine]).sort(), jobs.map((j) => [j.id, j.seat, j.kind]).sort(), arm);
    const first = jobs.find((j) => j.step === 1);
    assert.equal(cell.models.find((m) => m.job === first.id).model, first.model, arm);
    assert.ok(first.model, arm);

    // 派活单：考题的原话，自查的最后多一句
    assert.equal(first.task, arm === '自查' ? `${PROMPT}\n\n${SELF_CHECK}` : PROMPT, arm);
  }
  const seats = f.C.readJobs().filter((j) => state.cells['题一/写审改/1'].jobs.includes(j.id)).map((j) => j.seat).sort();
  assert.deepEqual(seats, ['reviewer', 'writer', 'writer']);

  // 封住：局和派出的每张单都带着记号，审完返工的那张也是；写的人的派活单最后都有那句话
  const seen = (name) => fs.readFileSync(path.join(f.home, name), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  const jobs = f.C.readJobs();
  assert.ok(runs.every((r) => r.sealed === true));
  assert.deepEqual(jobs.map((j) => j.sealed), Array(5).fill(true));
  const review = jobs.find((j) => j.mode === 'review');
  const fix = jobs.find((j) => j.step === 3);
  assert.deepEqual([fix.mode, fix.sealed, fix.run], ['write', true, review.run]);
  const briefs = seen('写的.jsonl');
  assert.equal(briefs.length, 4);
  for (const brief of briefs) assert.ok(brief.endsWith(SEAL), brief.slice(-200));
  // 读不到的背景资料不列：说了可以读、又读不到，自相矛盾
  for (const brief of [...briefs, seen('审的.jsonl')[0].prompt]) assert.ok(!brief.includes('需要更多背景时可以读'), brief.slice(0, 300));
  // 审的人：--add-dir 只有一个，里面只有要审的那份改动；读文件的工具不在放行名单里；不读 settings.local.json
  const [call, ...more] = seen('审的.jsonl');
  assert.deepEqual(more, []);
  const only = path.dirname(review.diffFile);
  assert.notEqual(only, f.C.JOBS);
  assert.deepEqual(call.files, [path.basename(review.diffFile)]);
  assert.ok(fs.readFileSync(review.diffFile, 'utf8').includes('+export const x = 1;'));
  assert.deepEqual(call.args.slice(call.args.indexOf('--output-format')), [
    '--output-format', 'stream-json', '--verbose', '--model', review.model, '--strict-mcp-config', '--settings', '{"disableAllHooks":true}',
    '--add-dir', only, '--tools', 'Read,Glob,Grep',
    '--disallowedTools', 'Edit', 'Write', 'MultiEdit', 'NotebookEdit', 'Bash', 'PowerShell',
    '--setting-sources', 'user,project', '--effort', review.effort,
  ]);
  assert.ok(call.prompt.includes(`完整改动在这个文件里：${review.diffFile}\n`) && call.prompt.endsWith(SEAL));

  // 存盘的内容里没有本机路径
  const text = JSON.stringify(state);
  assert.ok(!text.includes(home) && !text.includes(f.root));

  // 到花费上限：写一次就是 70，超过 50，不再派审查；这一格算做完，照常判分，成绩表里标出来
  const over = cli('run', file, '--batch', '上限', '--max-tokens', '50', '--arms', '写审改');
  assert.equal(over.status, 0, over.stderr + over.stdout);
  assert.match(over.stdout, /^题一 \/ 写审改 \/ 第 1 遍：做对了（到花费上限停的）；新用量 70，\d+ 秒$/m);
  assert.match(over.stdout, /有 1 格是到花费上限停的/);
  const cell = JSON.parse(fs.readFileSync(path.join(f.C.STATE, 'replays', '上限.json'), 'utf8')).cells['题一/写审改/1'];
  assert.deepEqual([cell.done, cell.status, cell.verdict, cell.jobs.length], [true, 'over-budget', 'pass', 1]);
  assert.equal(f.calls().filter((x) => x === 'review').length, 1, '到上限以后没有再派审查');
});
