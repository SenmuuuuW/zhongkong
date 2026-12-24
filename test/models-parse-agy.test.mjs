import test from 'node:test';
import assert from 'node:assert/strict';
import { parseAgyModels } from '../lib/models.mjs';

test('parseAgyModels 只留 gemini 自有模型、排除编排用', () => {
  const out = parseAgyModels('Fetching...\ngemini-3-pro\tGemini 3 Pro\ngemini-orchestrator\tOrch\nclaude-x\tClaude');
  assert.deepEqual(out, [{ id: 'gemini-3-pro', label: 'Gemini 3 Pro' }]);
});

test('parseAgyModels 把尾部括号改成中文全角', () => {
  const out = parseAgyModels('gemini-2.5-flash\tGemini 2.5 Flash (preview)');
  assert.equal(out[0].label, 'Gemini 2.5 Flash（preview）');
});

test('parseAgyModels 空输入返回空数组', () => {
  assert.deepEqual(parseAgyModels(''), []);
  assert.deepEqual(parseAgyModels(null), []);
});
