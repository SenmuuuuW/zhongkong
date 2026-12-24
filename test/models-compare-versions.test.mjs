import test from 'node:test';
import assert from 'node:assert/strict';
import { compareVersions } from '../lib/models.mjs';

test('compareVersions 按数字段比较，不用字符串序', () => {
  assert.equal(compareVersions('2.1.354', '2.1.99'), 1);
  assert.equal(compareVersions('2.1.99', '2.1.354'), -1);
  assert.equal(compareVersions('2.1', '2.1.0'), 0);
  assert.equal(compareVersions('1.0', '1.0'), 0);
});

test('compareVersions 对前导非数字串按“无版本”处理', () => {
  assert.equal(compareVersions('abc', '1.0'), -1);
  assert.equal(compareVersions('v1.2.3', '1.2.3'), -1);
  assert.equal(compareVersions('abc', 'xyz'), 0);
});
