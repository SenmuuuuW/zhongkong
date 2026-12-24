import test from 'node:test';
import assert from 'node:assert/strict';
import { assignText } from '../lib/team-switch.mjs';

test('assignText 默认模型写法', () => {
  assert.equal(assignText({ engine: 'claude' }), 'Claude Code · 默认模型');
  assert.equal(assignText({ engine: 'gemini' }), 'Antigravity · 默认模型');
});

test('assignText 带模型/强度写法', () => {
  assert.equal(assignText({ engine: 'codex', model: 'gpt-5' }), 'Codex · gpt-5');
  assert.equal(assignText({ engine: 'gemini', effort: 'high' }), 'Antigravity · 默认模型 / high');
});

test('assignText 空分工返回空串', () => {
  assert.equal(assignText(null), '');
});

test('assignText 缺少引擎的空分工返回空串，不显示 undefined', () => {
  assert.equal(assignText({}), '');
  assert.equal(assignText({ model: 'gpt-5' }), '');
});
