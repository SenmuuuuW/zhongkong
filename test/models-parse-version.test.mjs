import test from 'node:test';
import assert from 'node:assert/strict';
import { parseVersion } from '../lib/models.mjs';

test('parseVersion 从文字里抽出三段版本号', () => {
  assert.equal(parseVersion('codex-cli 0.173.0'), '0.173.0');
  assert.equal(parseVersion('1.5.21'), '1.5.21');
});

test('parseVersion 保留版本号后面的合法后缀', () => {
  assert.equal(parseVersion('codex-cli 0.173.0-beta.1'), '0.173.0-beta.1');
});

test('parseVersion 找不到版本号返回 null', () => {
  assert.equal(parseVersion('no version'), null);
  assert.equal(parseVersion(''), null);
  assert.equal(parseVersion(null), null);
});
