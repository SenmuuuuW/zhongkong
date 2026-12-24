import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeMainEngine } from '../lib/main-switch.mjs';

test('normalizeMainEngine 保持三家标准名', () => {
  assert.equal(normalizeMainEngine('claude'), 'claude');
  assert.equal(normalizeMainEngine('codex'), 'codex');
  assert.equal(normalizeMainEngine('gemini'), 'gemini');
});

test('normalizeMainEngine 把 antigravity 别名映射到 gemini', () => {
  assert.equal(normalizeMainEngine('antigravity'), 'gemini');
});

test('normalizeMainEngine 未知名抛 400', () => {
  assert.throws(() => normalizeMainEngine('bogus'), (e) => e.status === 400);
});
