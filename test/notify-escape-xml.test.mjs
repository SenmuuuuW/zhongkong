import test from 'node:test';
import assert from 'node:assert/strict';
import { escapeXml } from '../lib/notify.mjs';

test('escapeXml 转义五个 XML 特殊字符', () => {
  assert.equal(escapeXml('<&>"\''), '&lt;&amp;&gt;&quot;&apos;');
});

test('escapeXml 保留普通字符和中文', () => {
  assert.equal(escapeXml('普通中文 abc'), '普通中文 abc');
  assert.equal(escapeXml(''), '');
});
