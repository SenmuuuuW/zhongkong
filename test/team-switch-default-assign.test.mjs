import test from 'node:test';
import assert from 'node:assert/strict';
import { defaultAssign } from '../lib/team-switch.mjs';

test('defaultAssign 返回的引擎与入参一致', () => {
  assert.equal(defaultAssign('claude').engine, 'claude');
  assert.equal(defaultAssign('codex').engine, 'codex');
  assert.equal(defaultAssign('gemini').engine, 'gemini');
});

test('defaultAssign 每家都有默认模型，claude/codex 带强度', () => {
  for (const e of ['claude', 'codex', 'gemini']) {
    const a = defaultAssign(e);
    assert.ok(a.model, e + ' 应有默认模型');
    assert.equal(a.mode, undefined);
  }
  assert.equal(defaultAssign('claude').effort, 'high');
  assert.ok(defaultAssign('codex').effort, 'codex 默认带强度');
});
