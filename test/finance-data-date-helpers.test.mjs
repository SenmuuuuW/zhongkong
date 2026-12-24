import test from 'node:test';
import assert from 'node:assert/strict';
import { midnight, dateId } from '../lib/finance-data.mjs';

test('midnight 归到当天零点', () => {
  assert.equal(midnight(new Date(2026, 5, 15, 13, 45, 30)), +new Date(2026, 5, 15));
});

test('midnight 支持天数偏移', () => {
  assert.equal(midnight(new Date(2026, 11, 31, 23, 0, 0), 1), +new Date(2027, 0, 1));
});

test('dateId 生成 YYYY-MM-DD，月份补零', () => {
  assert.equal(dateId(new Date(2026, 0, 2, 15, 30)), '2026-01-02');
  assert.equal(dateId(new Date(2026, 10, 25, 0, 0)), '2026-11-25');
});
