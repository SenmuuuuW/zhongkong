import test from 'node:test';
import assert from 'node:assert/strict';
import { parseCodexModels } from '../lib/models.mjs';

test('parseCodexModels 过滤 hide、按 priority 升序', () => {
  const out = parseCodexModels({ models: [
    { slug: 'low', display_name: 'Low', visibility: 'show', priority: 9 },
    { slug: 'high', display_name: 'High', visibility: 'show', priority: 1 },
    { slug: 'internal', visibility: 'hide', priority: 0 },
  ] });
  assert.deepEqual(out.map((m) => m.id), ['high', 'low']);
});

test('parseCodexModels 读 efforts（对象形态），无 efforts 时兜底', () => {
  const out = parseCodexModels({ models: [
    { slug: 'gpt-5', display_name: 'GPT5', visibility: 'show', priority: 2, supported_reasoning_levels: [{ effort: 'high' }, { effort: 'xhigh' }] },
    { slug: 'plain', visibility: 'show', priority: 3 },
  ] });
  assert.deepEqual(out[0].efforts, ['high', 'xhigh']);
  assert.ok(out[1].efforts.length > 0, '无 efforts 时用兜底强度');
});

test('parseCodexModels 兼容数组入参和字符串 efforts', () => {
  const out = parseCodexModels([{ slug: 'm', visibility: 'show', supported_reasoning_levels: ['low', 'high'] }]);
  assert.deepEqual(out[0].efforts, ['low', 'high']);
  assert.equal(out[0].label, 'm');
});
