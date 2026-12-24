import test from 'node:test';
import assert from 'node:assert/strict';
import { span } from '../lib/voices.mjs';

test('span 一分钟以内写“不到 1 分钟”', () => {
  assert.equal(span(0), '不到 1 分钟');
  assert.equal(span(1000), '不到 1 分钟');
  assert.equal(span(59000), '1 分钟');
});

test('span 按分钟/小时向上取整', () => {
  assert.equal(span(60000), '1 分钟');
  assert.equal(span(90000), '2 分钟');
  assert.equal(span(3600000), '1 小时');
  assert.equal(span(7200000), '2 小时');
  assert.equal(span(86400000), '24 小时');
});
