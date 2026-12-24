import test from 'node:test';
import assert from 'node:assert/strict';
import { isAllowedNotifyUrl } from '../lib/notify.mjs';

test('isAllowedNotifyUrl 放行 zhongkong://open', () => {
  assert.equal(isAllowedNotifyUrl('zhongkong://open'), true);
  assert.equal(isAllowedNotifyUrl('zhongkong://open#inbox?id=1'), true);
});

test('isAllowedNotifyUrl 放行本地 127.0.0.1 合法端口', () => {
  assert.equal(isAllowedNotifyUrl('http://127.0.0.1:7788/#x'), true);
});

test('isAllowedNotifyUrl 拒绝外部域名、非法端口、控制字符', () => {
  assert.equal(isAllowedNotifyUrl('http://localhost:7788/'), false);
  assert.equal(isAllowedNotifyUrl('http://127.0.0.1:99999/'), false);
  assert.equal(isAllowedNotifyUrl('zhongkong://open#bad<>'), false);
  assert.equal(isAllowedNotifyUrl(''), false);
});
