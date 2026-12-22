import test from 'node:test';
import assert from 'node:assert/strict';
import { firstLine } from '../lib/feed.mjs';

test('firstLine 取第一行，忽略后续', () => {
  assert.equal(firstLine('A\nB'), 'A');
});

test('firstLine 跳过前导空行', () => {
  assert.equal(firstLine('  \nB'), 'B');
});

test('firstLine 空输入返回空串', () => {
  assert.equal(firstLine(''), '');
});
