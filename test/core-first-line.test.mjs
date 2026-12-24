import test from 'node:test';
import assert from 'node:assert/strict';
import { firstLine } from '../lib/core.mjs';

test('firstLine 取第一行，超长按码点预算截并补省略号', () => {
  assert.equal(firstLine('第一行\n第二行', 80), '第一行');
  assert.equal(firstLine('你好世界', 3), '你好…');
  assert.equal(firstLine('abc', Infinity), 'abc');
});

test('firstLine 不在代理对或组合表情中间截断', () => {
  assert.equal(firstLine('😀abc', 1), '…');
  assert.equal(firstLine('😀abc', 2), '😀…');
  assert.equal(firstLine('👨‍👩‍👧‍👦abcdef', 8), '👨‍👩‍👧‍👦…');
});

test('firstLine 预算为 0 或非法时返回空串', () => {
  assert.equal(firstLine('abc', 0), '');
  assert.equal(firstLine('abc', -3), '');
  assert.equal(firstLine('abc', NaN), '');
});
