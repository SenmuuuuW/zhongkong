import test from 'node:test';
import assert from 'node:assert/strict';
import { reportPrompt } from '../lib/finance-text.mjs';

const base = { kind: 'daily', id: '2026-01-02', from: 0, to: 1, top: [], wasteItems: [], quota: {}, series: [], numbers: {} };

test('reportPrompt 首行按报表类型给任务名', () => {
  assert.match(reportPrompt(base, 'cfo').split('\n')[0], /^写日报/);
  assert.match(reportPrompt({ ...base, kind: '7d' }, 'cfo').split('\n')[0], /最近 7 天报告/);
  assert.match(reportPrompt({ ...base, kind: 'weekly' }, 'cfo').split('\n')[0], /^写周报/);
});

test('reportPrompt cfo 和文案阶段任务名不同', () => {
  assert.notEqual(reportPrompt(base, 'cfo').split('\n')[0], reportPrompt(base, 'copy').split('\n')[0]);
});
