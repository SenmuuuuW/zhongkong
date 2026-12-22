import test from 'node:test';
import assert from 'node:assert/strict';
import { escapeXml } from '../lib/notify.mjs';

test('escapeXml 处理数字输入不抛错', () => {
  assert.equal(escapeXml(123), '123');
  assert.equal(escapeXml(0), '0');
});

test('escapeXml 逐个转义所有特殊字符', () => {
  assert.equal(escapeXml('&'), '&amp;');
  assert.equal(escapeXml('<'), '&lt;');
  assert.equal(escapeXml('>'), '&gt;');
  assert.equal(escapeXml('"'), '&quot;');
  assert.equal(escapeXml("'"), '&apos;');
});
