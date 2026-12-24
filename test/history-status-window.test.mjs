import test from 'node:test';
import assert from 'node:assert/strict';
import { statusWindow } from '../lib/history.mjs';

test('statusWindow 空配置返回 null', () => {
  assert.equal(statusWindow({}, 'proj', 'sess'), null);
  assert.equal(statusWindow(null, 'proj', 'sess'), null);
});

test('statusWindow 命中项目+会话都匹配的配置', () => {
  const contexts = { proj: { session: 'sess', size: 123456 } };
  assert.equal(statusWindow(contexts, 'proj', 'sess'), 123456);
});

test('statusWindow 会话不匹配时返回 null', () => {
  const contexts = { proj: { session: 'other', size: 123456 } };
  assert.equal(statusWindow(contexts, 'proj', 'sess'), null);
});
