import test from 'node:test';
import assert from 'node:assert/strict';
import { clip } from '../lib/meeting-brief.mjs';

test('clip 超长按码点截断并加省略号', () => {
  assert.equal(clip('abcdefgh', 5), 'abcd…');
  assert.equal(clip('你好世界abc', 3), '你好…');
});

test('clip 不超长原样返回', () => {
  assert.equal(clip('abc', 10), 'abc');
  assert.equal(clip('', 3), '');
});

test('clip 按码点截断，不切 emoji 代理对', () => {
  assert.equal(clip('😀😀😀😀😀', 2), '😀…');
});
