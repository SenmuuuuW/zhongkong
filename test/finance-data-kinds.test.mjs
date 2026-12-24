import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { kinds, RECENT_KIND, reportFile, financeDir } from '../lib/finance-data.mjs';

test('kinds 恰好三种报表', () => {
  assert.deepEqual(kinds, ['daily', '7d', 'weekly']);
  assert.equal(RECENT_KIND, '7d');
});

test('reportFile 按类型拼报表文件路径（跨平台）', () => {
  const p = reportFile('daily', '2026-01-02');
  assert.equal(p, path.join(financeDir, 'daily', '2026-01-02.json'));
});
