import test from 'node:test';
import assert from 'node:assert/strict';
import { NOTICES, VERBS } from '../lib/voices.mjs';

test('NOTICES 和 VERBS 是结构完整的表', () => {
  assert.ok(NOTICES && typeof NOTICES === 'object' && !Array.isArray(NOTICES));
  assert.ok(Object.keys(NOTICES).length > 0);
  assert.ok(VERBS && typeof VERBS === 'object' && Object.keys(VERBS).length > 0);
  for (const k of Object.keys(NOTICES)) {
    const v = NOTICES[k];
    if (typeof v === 'string') assert.ok(v.length > 0, k + ' 文案不应为空');
    else assert.ok(v && typeof v === 'object' && v.title, k + ' 通知对象应有 title');
  }
  // 通知对象要有来源和标题
  assert.equal(NOTICES.lost.title, '外派任务已中断');
  assert.ok(NOTICES.lost.body);
});
