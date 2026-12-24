import test from 'node:test';
import assert from 'node:assert/strict';
import { diagnosticLine } from '../lib/net-retry.mjs';

test('diagnosticLine 纯文本行原样返回、标题行忽略', () => {
  assert.equal(diagnosticLine('plain text', null), 'plain text');
  assert.equal(diagnosticLine('# heading', null), '');
});

test('diagnosticLine 从 result.error 抽文本', () => {
  assert.equal(diagnosticLine('line', { result: { error: 'boom' } }), '"boom"');
});
