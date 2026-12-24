import test from 'node:test';
import assert from 'node:assert/strict';
import { resolveWinNotifyUrl } from '../lib/notify.mjs';

test('resolveWinNotifyUrl 装了软件用自定义协议', () => {
  assert.equal(resolveWinNotifyUrl('inbox?id=abc', { appInstalled: true }), 'zhongkong://open#inbox?id=abc');
});

test('resolveWinNotifyUrl 没装软件用本地 http + 指定端口', () => {
  assert.equal(resolveWinNotifyUrl('inbox?id=abc', { appInstalled: false, port: 9999 }), 'http://127.0.0.1:9999/#inbox?id=abc');
});

test('resolveWinNotifyUrl 非法端口兜底 7788', () => {
  assert.equal(resolveWinNotifyUrl('x', { appInstalled: false, port: 0 }), 'http://127.0.0.1:7788/#x');
});
