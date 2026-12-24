import test from 'node:test';
import assert from 'node:assert/strict';
import { sameAssign } from '../lib/team-switch.mjs';

test('sameAssign 相同引擎和模型判等', () => {
  assert.equal(sameAssign({ engine: 'claude', model: 'a' }, { engine: 'claude', model: 'a' }), true);
});

test('sameAssign 不同引擎判不等', () => {
  assert.equal(sameAssign({ engine: 'claude', model: 'a' }, { engine: 'codex', model: 'a' }), false);
});

test('sameAssign 两个空值判不等（无分工不视为相同）', () => {
  assert.equal(sameAssign(null, null), false);
});
