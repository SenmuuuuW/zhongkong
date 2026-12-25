import test from 'node:test';
import assert from 'node:assert/strict';
import { modelInput } from '../lib/finance-text.mjs';

const report = (kind) => ({
  kind, id: 'x', from: +new Date(2026, 0, 2, 9, 5), to: +new Date(2026, 0, 2, 18, 0),
  series: [{ t: +new Date(2026, 0, 2, 14, 30), claude: 1, codex: 2, gemini: 0, deepseek: 3 }],
  quota: {}, byRole: [], byProject: [], top: [], wasteItems: [], numbers: {},
});

test('modelInput 日报把时段写成 HH:mm', () => {
  const out = modelInput(report('daily'));
  assert.equal(out.series.rows[0].time, '14:30');
});

test('modelInput 多日报表把时段写成 MM-DD 周X', () => {
  const out = modelInput(report('7d'));
  assert.match(out.series.rows[0].time, /^01-02 周/);
});

test('modelInput series.total 汇总各家全期用量', () => {
  const out = modelInput(report('daily'));
  assert.deepEqual(out.series.total, { claude: 1, codex: 2, gemini: 0, deepseek: 3 });
});
