import test from 'node:test';
import assert from 'node:assert/strict';
import { parseReply } from '../lib/finance-text.mjs';

test('parseReply 读纯 JSON 对象', () => {
  assert.deepEqual(parseReply('{"a":1}'), { a: 1 });
});

test('parseReply 从围栏和前后文字中抽出对象', () => {
  assert.deepEqual(parseReply('前言\n```json\n{"a":1}\n```\n后语'), { a: 1 });
  assert.deepEqual(parseReply('```\n{"y":3}\n```'), { y: 3 });
  assert.deepEqual(parseReply('here {"x":2} there'), { x: 2 });
});

test('parseReply 非对象（数组/垃圾）返回 null', () => {
  assert.equal(parseReply('[1,2]'), null);
  assert.equal(parseReply('not json'), null);
  assert.equal(parseReply(''), null);
});
