import test from 'node:test';
import assert from 'node:assert/strict';
import { parseClaudeModels } from '../lib/models.mjs';

test('parseClaudeModels 跳过 default、只留 claude- 开头', () => {
  const out = parseClaudeModels([
    { value: 'default' },
    { value: 'claude-x', resolvedModel: 'claude-opus-5', displayName: 'Opus', supportedEffortLevels: ['high'] },
    { value: 'gpt-4' },
  ]);
  assert.deepEqual(out, [{ id: 'claude-opus-5', label: 'Opus', efforts: ['high'] }]);
});

test('parseClaudeModels 按 id 去重，保留首次', () => {
  const out = parseClaudeModels([
    { value: 'claude-x', resolvedModel: 'claude-opus-5', displayName: 'First', supportedEffortLevels: ['high'] },
    { value: 'claude-y', resolvedModel: 'claude-opus-5', displayName: 'Second' },
  ]);
  assert.equal(out.length, 1);
  assert.equal(out[0].label, 'First');
});

test('parseClaudeModels 接受 {models} 形态、缺字段给默认 label', () => {
  assert.deepEqual(
    parseClaudeModels({ models: [{ value: 'claude-sonnet-5' }] }),
    [{ id: 'claude-sonnet-5', label: 'claude-sonnet-5', efforts: [] }],
  );
  assert.deepEqual(parseClaudeModels(null), []);
});
