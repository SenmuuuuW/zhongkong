import test from 'node:test';
import assert from 'node:assert/strict';
import { contextWindow } from '../lib/history.mjs';

test('contextWindow 用配置里的上下文大小', () => {
  assert.equal(contextWindow('claude-opus-4', 'claude', 200000), 200000);
});

test('contextWindow 未知模型+空配置给兜底值', () => {
  assert.equal(contextWindow('unknown', 'codex', null), 200000);
});
