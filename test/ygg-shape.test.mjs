// 「阵型」页的树长什么样（app/public/ygg-shape.js）：只看每一步在做什么，不看阵型叫什么。
// 自带的每一种都要长得出来、每一步都有地方写名字；点数要和 ygg-scene.js 对得上，不然整页的树都画不出来
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { parseFormation } from '../lib/formation-file.mjs';

const read = (p) => fs.readFileSync(new URL(p, import.meta.url), 'utf8');
const win = {};
vm.runInNewContext(read('../app/public/ygg-shape.js'), { window: win });
const { of, bandsOf, N } = win.yggShape;
const DIR = new URL('../formations/', import.meta.url);
const plans = fs.readdirSync(DIR).filter((f) => f.endsWith('.md')).map((f) => [f.slice(0, -3), parseFormation(fs.readFileSync(new URL(f, DIR), 'utf8'))])
  .map(([name, r]) => [name, r.plan || r]);
const planOf = (...steps) => ({ steps: steps.map((s, i) => ({ n: i + 1, seats: [], say: '', ...s })), stops: {} });
const kinds = (plan) => [...bandsOf(plan)].map((b) => b.kind).join(' ');

test('点数和 ygg-scene.js 一致', () => {
  const scene = read('../app/public/ygg-scene.js'), num = (name) => Number(new RegExp(`\\b${name} = (\\d+)`).exec(scene)[1]);
  assert.equal(N, num('SEG') - num('ROOT_SEG'));
});

test('自带的每一种都长得出来，每一步都写得上名字，几种样子各不相同', () => {
  assert.ok(plans.length >= 9);
  for (const [name, plan] of plans) {
    const shape = of(plan);
    for (const g of shape.groups) for (let i = 0; i < g.n; i += 7) {
      const line = g.line(g.q(i));
      assert.equal(line.length, N, `${name} 的 ${g.id}`);
      assert.ok(line.every((p) => p.every((v) => Number.isFinite(v) && Math.abs(v) < 4)), `${name} 的 ${g.id} 有点飞出去了`);
    }
    for (const s of plan.steps) assert.ok(shape.marks.some((m) => m.step === s.n), `${name} 第 ${s.n} 步没有地方写名字`);
    for (const m of shape.marks) if (m.limb) assert.ok(shape.groups.some((g) => g.id === m.limb), `${name}：${m.limb} 指到了没有的一股`);
  }
  const looks = plans.map(([, p]) => kinds(p));
  assert.equal(new Set(looks).size, looks.length, looks.join(' | '));
});

test('只看步骤：换个名字、别人写的组合一样能长；没见过的步骤当成写', () => {
  assert.equal(kinds(planOf({ do: 'plan', seats: ['a'] }, { do: 'ok' }, { do: 'race', seats: ['b', 'c', 'd'] }, { do: 'pick', seats: ['e'] }, { do: 'review', seats: ['e'] })), 'cage neck lanes ring wrap');
  assert.equal(kinds(planOf({ do: '以后才有的', seats: ['a'] })), 'rope');
  assert.equal(of(planOf()).groups.length, 1);
});

test('各写一份：没挑上的断在圈外面；几件、几个分身照真的数来', () => {
  const race = planOf({ do: 'race', seats: ['a', 'b'] }, { do: 'pick', seats: ['c'] });
  assert.deepEqual([...of(race, { won: 1 }).groups].filter((g) => g.main).map((g) => g.lost), [true, false]);
  const each = planOf({ do: 'write', seats: ['a'] }, { do: 'each', from: 1, to: 1 });
  assert.equal([...bandsOf(each, { items: 3 })][0].count, 3);
  assert.equal([...bandsOf(planOf({ do: 'lead', seats: ['a'] }), { clones: 6 })][0].count, 6);
});
