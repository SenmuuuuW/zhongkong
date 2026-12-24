import test from 'node:test';
import assert from 'node:assert/strict';
import { isFatalRow } from '../lib/net-retry.mjs';

test('isFatalRow 认出三种致命行', () => {
  assert.equal(isFatalRow({ type: 'turn.failed' }), true);
  assert.equal(isFatalRow({ type: 'result', is_error: true }), true);
  assert.equal(isFatalRow({ type: 'result', result: { status: 'ERROR' } }), true);
  assert.equal(isFatalRow({ event: 'result', result: { error: 'x' } }), true);
});

test('isFatalRow 普通 result 和空值返回 false', () => {
  assert.equal(isFatalRow({ type: 'result' }), false);
  assert.equal(isFatalRow(null), false);
});
