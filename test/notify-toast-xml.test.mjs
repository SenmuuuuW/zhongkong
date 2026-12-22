import test from 'node:test';
import assert from 'node:assert/strict';
import { buildToastXml } from '../lib/notify.mjs';

test('buildToastXml 生成带 toast 根元素的字符串', () => {
  const xml = buildToastXml({ title: 'T', body: 'B' });
  assert.equal(typeof xml, 'string');
  assert.ok(xml.includes('<toast'), '应含 toast 根元素');
  assert.ok(xml.includes('T'), '应含标题');
});

test('buildToastXml 转义标题里的特殊字符', () => {
  const xml = buildToastXml({ title: '<&>' });
  assert.ok(!xml.includes('<&>'), '特殊字符应被转义');
  assert.ok(xml.includes('&lt;&amp;&gt;'));
});
