import test from 'node:test';
import assert from 'node:assert/strict';
import { CLAUDE_MODELS } from '../lib/models.mjs';

test('CLAUDE_MODELS 兜底名单非空且 id 格式正确', () => {
  assert.ok(CLAUDE_MODELS.length > 0);
  for (const m of CLAUDE_MODELS) {
    assert.ok(m.id.startsWith('claude-'), m.id + ' 应以 claude- 开头');
    assert.ok(m.label, m.id + ' 应有显示名');
    assert.ok(Array.isArray(m.efforts) && m.efforts.length > 0, m.id + ' 应带 efforts');
  }
});
