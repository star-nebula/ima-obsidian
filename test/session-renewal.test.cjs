'use strict';

const test = require('node:test');
const assert = require('node:assert');
const S = require('../ima-session.js');

const NOW = 1_700_000_000_000;
const HOUR = 3600 * 1000;
const DAY = 24 * HOUR;

function pastAccessTokenSession(over) {
  return Object.assign({
    guid: 'g', userId: 'u', token: 'old-token', refreshToken: 'old-refresh',
    tokenType: 1, idType: 2,
    tokenExpireAt: NOW - HOUR,
    refreshExpireAt: NOW + 29 * DAY
  }, over || {});
}

function resp(body) {
  return {
    status: 200,
    json: async () => body,
    text: async () => JSON.stringify(body),
    arrayBuffer: async () => Buffer.from(JSON.stringify(body))
  };
}

test('4F 判据5: 过期 access token 且 refresh token 有效 -> 续期成功', async () => {
  const old = pastAccessTokenSession();
  const calls = [];
  const next = await S.ensureSession(old, {
    now: () => NOW,
    request: async (url, opts) => {
      calls.push({ url, body: JSON.parse(opts.body) });
      return resp({
        code: 0,
        token: 'new-token',
        refresh_token: 'new-refresh',
        token_type: 1,
        token_valid_time: 7200,
        refresh_token_valid_time: 2592000
      });
    }
  });
  assert.strictEqual(calls.length, 1);
  assert.match(calls[0].url, /auth_login\/refresh$/);
  assert.strictEqual(calls[0].body.refresh_token, 'old-refresh');
  assert.strictEqual(next.token, 'new-token');
  assert.strictEqual(next.refreshToken, 'new-refresh');
  assert.strictEqual(S.status(next, NOW), 'valid');
});

test('4F 判据5: 续期请求被拒 -> 续期失败, 提示重新扫码', async () => {
  const old = pastAccessTokenSession({ refreshToken: 'revoked' });
  await assert.rejects(
    () => S.ensureSession(old, {
      now: () => NOW,
      request: async () => resp({ code: 100006, msg: 'refresh token invalid' })
    }),
    (e) => e.code === 'SESSION_EXPIRED' && /重新扫码/.test(e.message)
  );
});

test('4F 判据5: refresh token 也已过期 -> 不联网, 直接提示重新扫码', async () => {
  const old = pastAccessTokenSession({ refreshExpireAt: NOW - 1 });
  let calls = 0;
  await assert.rejects(
    () => S.ensureSession(old, {
      now: () => NOW,
      request: async () => { calls++; return resp({ code: 0 }); }
    }),
    (e) => e.code === 'SESSION_EXPIRED' && /重新扫码/.test(e.message)
  );
  assert.strictEqual(calls, 0);
});
