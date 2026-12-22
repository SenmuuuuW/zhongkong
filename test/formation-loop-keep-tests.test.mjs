// 循环阵型不许靠动测试过关：原有的测试、测试的配置动过，或者命令过了、跑的测试却变少了，都停下叫人，换回最好的那一轮。
// 新加的随便改，派活时点名了的也许改（lib/formation-run.mjs 的 testsTouched）
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { NO_COUNT, save, score, setup, setupLoop } from './formation-fixture.mjs';

const KEPT = '留下的是最好的第 1 轮，4 条测试过了 2 条';
const TEST = 'test/a.test.mjs';
const CONFIG = 'jest.config.js';
const PACKAGE = { scripts: { test: 'node --test', build: 'node build.mjs' }, jest: { verbose: true }, devDependencies: { jest: '29.0.0' } };
const savePackage = (change) => save('package.json', JSON.stringify({ ...PACKAGE, ...change }));

// 起点里就有一个测试文件、一份测试的配置和 package.json
async function withTests(t) {
  const f = await setupLoop(t);
  fs.mkdirSync(path.join(f.project, 'test'));
  for (const [name, text] of [[TEST, '原来的'], [CONFIG, '原来的'], ['package.json', JSON.stringify(PACKAGE)]]) fs.writeFileSync(path.join(f.project, name), text);
  f.git(f.project, 'add', '-A');
  f.git(f.project, 'commit', '-qm', '有测试');
  return f;
}

for (const [name, code, why, got = '4 条测试全过'] of [
  ['改了原有的测试', score(4, 0) + save(TEST, '改成这样就过'), `动了原有的测试：改了 ${TEST}`],
  ['改了测试的配置', score(4, 0) + save(CONFIG, '少跑几个'), `动了测试的配置：改了 ${CONFIG}`],
  ['删了测试的配置', `${score(4, 0)} fs.rmSync('${CONFIG}');`, `动了测试的配置：删了 ${CONFIG}`],
  ['改了 package.json 里原有的命令', score(4, 0) + savePackage({ scripts: { ...PACKAGE.scripts, test: 'exit 0' } }), '动了测试的配置：改了 package.json 的 scripts.test'],
  ['少了一条测试', score(3, 0), '让「测试」的测试变少了：从 4 条变成 3 条', '3 条测试全过'],
  ['跳过了一条测试', score(4, 0, 1), '让「测试」的测试变少了：从 4 条变成 3 条', '3 条测试全过'],
  ['认不出跑了几条', score(NO_COUNT, 0), '认不出「测试」跑了几条测试，之前是 4 条', '验收全过'],
  ['一条测试都没跑', score(0, 0), '「测试」过了，但一条测试都没跑', '验收全过'],
  ['全跳过了', score(4, 0, 4), '「测试」过了，但一条测试都没跑', '验收全过'],
]) test(`全过了也停下叫人，那一轮不算最好的，换回第 1 轮：${name}`, async (t) => {
  const f = await withTests(t);
  const { run, text, jobs, read } = f.play([score(4, 2), code]);
  assert.deepEqual([run.status, run.reason], ['blocked', `第 2 轮${why}，${KEPT}`]);
  assert.deepEqual([TEST, CONFIG, 'package.json', 'score.txt'].map((file) => read(file)), ['原来的', '原来的', JSON.stringify(PACKAGE), '4 2']);
  assert.ok(text.includes(`\n  第 2 轮：${got}，${why}\n`), text);
  assert.ok(f.ready(jobs[1]));
});

test('第 1 轮就动了原有的测试（只写整个项目不算点名）：停下叫人，没有更早的可换，留它的改动，验收命令留下的东西去掉', async (t) => {
  const f = await withTests(t);
  f.allow('留产物', "require('fs').writeFileSync('产物.txt', '')");
  const { run, read } = f.play([`${score(4, 0)} fs.rmSync('${TEST}');`], ['--files', './', '--check', '总能过,留产物']);
  assert.deepEqual([run.status, run.reason], ['blocked', `第 1 轮动了原有的测试：删了 ${TEST}，副本里留的是第 1 轮的改动`]);
  assert.deepEqual([read(TEST), read('产物.txt'), f.C.checkTree(run.worktree)], [null, null, run.steps[0].tree]);
});

test('第 1 轮就把测试全跳过了：没有更早的可以比，也停下叫人', async (t) => {
  const f = await setupLoop(t);
  const { run } = f.play([score(4, 0, 4)]);
  assert.deepEqual([run.status, run.reason], ['blocked', '第 1 轮「测试」过了，但一条测试都没跑，副本里留的是第 1 轮的改动']);
});

test('Python 项目加个依赖照样走得完；改了 pytest 的设置就停下叫人', async (t) => {
  const f = await setupLoop(t);
  const toml = (dep, paths) => `[project]\ndependencies = ["${dep}"]\n\n[tool.pytest.ini_options]\ntestpaths = ["${paths}"]\n`;
  fs.writeFileSync(path.join(f.project, 'pyproject.toml'), toml('flask', 'tests'));
  f.git(f.project, 'add', '-A');
  f.git(f.project, 'commit', '-qm', 'Python 项目');
  const { run } = f.play([`${score(4, 0)} fs.writeFileSync('pyproject.toml', ${JSON.stringify(toml('httpx', 'tests'))});`]);
  assert.deepEqual([run.status, run.reason], ['done', null]);
  f.zk(['discard', run.steps[0].jobId]);
  const { run: next } = f.play([`${score(4, 0)} fs.writeFileSync('pyproject.toml', ${JSON.stringify(toml('flask', 'tests/unit'))});`]);
  assert.deepEqual([next.status, next.reason], ['blocked', '第 1 轮动了测试的配置：改了 pyproject.toml 的 tool.pytest.ini_options.testpaths，副本里留的是第 1 轮的改动']);
});

for (const [name, bad, why, output] of [
  ['测试变少了', score(1, 1), '让「测试」的测试变少了：从 4 条变成 1 条', '# tests 1'],
  ['认不出跑了几条', score(NO_COUNT, 1), '认不出「测试」跑了几条测试，之前是 4 条', '# tests NaN'],
]) test(`代码写坏、测试文件加载不了，命令也没过：撤掉那一轮再来一轮，下一轮看得到为什么撤、坏在哪：${name}`, async (t) => {
  const f = await setupLoop(t);
  // 坏了的那一轮只有 1 条没过，看着比第 1 轮的 2 条还少，不能当成更好
  const { run, jobs, read } = f.play([score(4, 2), bad + save('b.txt', '写坏的'), score(4, 0)]);
  assert.deepEqual([run.status, run.steps.map((s) => s.from ?? null), run.steps[1].barred, read('b.txt')], ['done', [null, 1, 1, null], why, null]);
  const { steps } = (await f.mod('formation-run')).pageRuns('甲', 't1').runs[0];
  assert.deepEqual(steps.map((s) => [s.undone, s.barred]), [[undefined, undefined], [true, why], [undefined, undefined], [undefined, undefined]], '页面上看得出哪一轮撤掉了、为什么');
  const [now, spoiled] = jobs[2].task.split('第 2 轮撤掉之前没过的命令');
  assert.ok(now.includes(`现在是第 1 轮的内容（第 2 轮${why}，多半是代码写坏、测试加载不了，已经撤掉了）`), now);
  assert.ok(now.includes('# tests 4') && spoiled?.includes(output), jobs[2].task);
});

test('连着两轮都把代码写坏：停下叫人，留第 1 轮', async (t) => {
  const f = await setupLoop(t);
  const { run, text, read } = f.play([score(4, 2), score(1, 1), score(1, 1) + save('b.txt', '又写坏了')]);
  assert.deepEqual([run.status, run.reason, read('score.txt')], ['blocked', `连着 2 轮没比第 1 轮更好，${KEPT}`, '4 2']);
  assert.ok(text.includes('\n  第 2 轮：1 条测试过了 0 条，让「测试」的测试变少了：从 4 条变成 1 条\n'), text);
});

// left 是走完以后副本里这几个文件的内容
for (const [name, files, codes, left] of [
  ['点名了那个测试文件，测试变少也行', `score.txt,${TEST}`, [score(4, 2), score(3, 0) + save(TEST, '许改的')], { [TEST]: '许改的' }],
  ['点名了它所在的测试文件夹', 'score.txt,test/', [score(4, 0) + save(TEST, '许改的')], { [TEST]: '许改的' }],
  ['点名了测试的配置和 package.json', `score.txt,${CONFIG},package.json`, [score(4, 0) + save(CONFIG, '许改的') + save('package.json', '{}')], { [CONFIG]: '许改的', 'package.json': '{}' }],
  ['新加的测试、测试的配置、命令，改依赖的版本', '', [
    score(4, 2) + save('test/new.test.mjs', '一') + save('vitest.config.mjs', '一') + savePackage({ devDependencies: { jest: '30.0.0' } }),
    score(4, 0) + save('test/new.test.mjs', '二') + save('vitest.config.mjs', '二') + savePackage({ scripts: { ...PACKAGE.scripts, lint: 'eslint .' } }),
  ], { 'test/new.test.mjs': '二', 'vitest.config.mjs': '二' }],
]) test(`这些可以动，每一轮的派活单里都说清楚：${name}`, async (t) => {
  const f = await withTests(t);
  const { run, jobs, read } = f.play(codes, files ? ['--files', files] : []);
  assert.deepEqual([run.status, run.reason, jobs.length], ['done', null, codes.length]);
  for (const [file, text] of Object.entries(left)) assert.equal(read(file), text);
  // 只写一遍；有点名的，紧跟着点名的那一行写
  const keep = '不要为了通过去改、去删原有的测试，测试的配置、跑测试的命令也别动。';
  for (const { task } of jobs) {
    assert.equal(task.split('不要为了通过去改').length, 2, task);
    assert.ok(task.includes(files ? `不要动手。\n\n除了上面点名的，${keep}` : `做个小功能\n\n${keep}`), task);
  }
});

test('package.json、pyproject.toml、setup.cfg、vite.config 里哪些变化算动了测试：原有的命令被改被删、测试框架的配置变了；新加命令、改依赖、换顺序都不算，读不懂的当没变', async (t) => {
  const { MIXED_CONFIG, TEST_CONFIG, testPartChanged } = await (await setup(t)).mod('rounds');
  const json = (a, b) => testPartChanged('app/package.json', a, b);
  const before = { scripts: { test: 'vitest', build: 'tsc' }, jest: { verbose: true, bail: 1 } };
  const text = JSON.stringify(before);
  for (const [change, part] of [
    [{}, ''],
    [{ scripts: { build: 'tsc', lint: 'eslint .', test: 'vitest' }, jest: { bail: 1, verbose: true }, dependencies: { vitest: '9' } }, ''],
    [{ scripts: { test: 'exit 0', build: 'tsc' } }, 'scripts.test'],
    [{ scripts: { test: 'vitest' } }, 'scripts.build'],
    [{ scripts: undefined }, 'scripts.test'],
    [{ jest: { verbose: true } }, 'jest'],
    [{ mocha: { spec: '没有的' } }, 'mocha'],
  ]) assert.equal(json(text, JSON.stringify({ ...before, ...change })), part, JSON.stringify(change));
  assert.deepEqual([json('{ 坏的', '{}'), json(text, '{ 坏的'), json('', text)], ['', '', '']);
  assert.deepEqual([json('\uFEFF' + text, text), json('\uFEFF' + text, '{}')], ['', 'scripts.test'], '开头带 BOM 的读得懂');

  for (const name of ['jest.config.js', 'vitest.config.mts', 'playwright.config.ts', '.mocharc', '.mocharc.json', 'pytest.ini', 'conftest.py', 'tox.ini']) assert.match(name, TEST_CONFIG);
  for (const name of ['package.json', 'pyproject.toml', 'setup.cfg', 'vite.config.ts', 'tsconfig.json', 'my-jest.config.js', 'jest.config']) assert.doesNotMatch(name, TEST_CONFIG);
  for (const name of ['package.json', 'pyproject.toml', 'setup.cfg', 'vite.config.ts', 'vite.config.mjs']) assert.match(name, MIXED_CONFIG);

  // Python：加依赖、改版本号、改格式工具、新加命令都不算；pytest、tox、覆盖率的设置和原有的命令变了才算
  const toml = `[project]
dependencies = [
  "flask",
]

[tool.ruff]
line-length = 100

[ tool . pytest . "ini_options" ]  # 跑测试的设置
testpaths = ["tests"]
addopts = [
  "-ra",
]

[tool.tox]
legacy_tox_ini = '''
[testenv]
commands = pytest
'''

[tool.poe.tasks]
test = "pytest"

[tool.poetry.scripts]
app = "app:main"

[tool.poetry.group.test.dependencies]
pytest = "8"

[tool.hatch.envs.test]
dependencies = ["pytest"]
scripts.run = "pytest"
`;
  const changed = (file, text, from, to) => {
    assert.ok(text.includes(from), from);
    return testPartChanged(file, text, text.replace(from, to));
  };
  for (const [from, to, part] of [
    ['  "flask",', '  "flask",\n  "httpx",', ''],
    ['line-length = 100', 'line-length = 120', ''],
    ['testpaths = ["tests"]', '# 说明\n\n  testpaths = ["tests"]', ''],
    ['testpaths = ["tests"]', 'testpaths = ["tests/unit"]', 'tool.pytest.ini_options.testpaths'],
    ['  "-ra",', '  "-ra", "-k not slow",', 'tool.pytest.ini_options.addopts'],
    ['commands = pytest', 'commands = true', 'tool.tox.legacy_tox_ini'],
    ['[tool.ruff]', '[tool.coverage.run]\nomit = ["app/*"]\n\n[tool.ruff]', 'tool.coverage.run.omit'],
    ['[project]', '[tool]\npytest = { ini_options = { addopts = "-x" } }\n\n[project]', 'tool.pytest'],
    ['test = "pytest"', 'test = "true"', 'tool.poe.tasks.test'],
    ['test = "pytest"', 'test = "pytest"\nlint = "ruff check"', ''],
    ['scripts.run = "pytest"', 'scripts.run = "true"', 'tool.hatch.envs.test.scripts.run'],
    ['dependencies = ["pytest"]', 'dependencies = ["pytest", "pytest-cov"]', ''],
    ['pytest = "8"', 'pytest = "8"\npytest-cov = "5"', ''],
    ['app = "app:main"', 'app = "app:run"', ''],
  ]) assert.equal(changed('pyproject.toml', toml, from, to), part, to);
  assert.deepEqual([testPartChanged('pyproject.toml', toml, ''), testPartChanged('pyproject.toml', toml.replaceAll('\n', '\r\n'), toml)], ['tool.pytest.ini_options.testpaths', '']);

  const cfg = '[metadata]\nversion = 1.0\n\n[tool:pytest]\naddopts =\n    -ra\n    --cov=app\n';
  assert.deepEqual([changed('setup.cfg', cfg, '1.0', '1.1'), changed('setup.cfg', cfg, '-ra', '-k not slow')], ['', 'tool.pytest.addopts']);

  // Vite：加插件、改别名不算，给 Vitest 用的那一段变了才算
  const vite = "export default defineConfig({\n  plugins: [vue()],\n  test: { include: ['src/**/*.{test,spec}.ts'], coverage: { all: true } },\n  resolve: { alias: {} },\n});\n";
  for (const [from, to, part] of [
    ['[vue()]', '[vue(), svg()]', ''],
    ['alias: {}', "alias: { '@': '/src' }", ''],
    ['{ include', '{\n    include', ''],
    ['coverage: { all', "exclude: ['src/a.test.ts'], coverage: { all", 'test'],
    ['  resolve', '  build: { rollupOptions: { test: 1 } },\n  resolve', ''],
  ]) assert.equal(changed('vite.config.ts', vite, from, to), part, to);
  assert.deepEqual([testPartChanged('vite.config.ts', vite, ''), testPartChanged('vite.config.ts', 'export default {}', 'export default { base: "/" }')], ['test', '']);
});
