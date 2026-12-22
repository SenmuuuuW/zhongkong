import test from 'node:test';
import assert from 'node:assert/strict';
import { kinds, RECENT_KIND, reportFile } from '../lib/finance-data.mjs';

test('kinds 恰好三种报表', () => {
  assert.deepEqual(kinds, ['daily', '7d', 'weekly']);
  assert.equal(RECENT_KIND, '7d');
});

test('reportFile 按类型拼报表文件路径', () => {
  const p = reportFile('daily', '2026-01-02');
  assert.ok(p.endsWith('/finance/daily/2026-01-02.json'));
});
