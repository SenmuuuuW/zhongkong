import test from 'node:test';
import assert from 'node:assert/strict';
import { millis } from '../lib/history.mjs';

test('millis 数字输入原样返回', () => {
  assert.equal(millis(1000), 1000);
});

test('millis ISO 串转毫秒', () => {
  assert.equal(millis('2026-01-01T00:00:00Z'), 1767225600000);
});

test('millis 无效输入返回 null', () => {
  assert.equal(millis('bad'), null);
  assert.equal(millis(null), null);
});
