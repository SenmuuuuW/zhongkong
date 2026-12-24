import test from 'node:test';
import assert from 'node:assert/strict';
import { shortTask } from '../lib/voices.mjs';

test('shortTask 短标题原样返回', () => {
  assert.equal(shortTask('短'), '短');
  assert.equal(shortTask('写一个笔记软件'), '写一个笔记软件');
});

test('shortTask 超长标题截断加省略号', () => {
  assert.equal(shortTask('一二三四五六七八九十一二三四五六七八九十甲乙'), '一二三四五六七八九十一二…');
});

test('shortTask 不拆开 ZWJ 组合表情', () => {
  const family = '👨‍👩‍👧‍👦';
  assert.equal(shortTask(family + 'abcdef', 3), family + 'ab…');
  assert.equal(shortTask(family + 'abcdef', 1), family + '…');
  assert.equal(shortTask(family + 'abcdef', 0), '');
});
