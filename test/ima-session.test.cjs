'use strict';

const test = require('node:test');
const assert = require('node:assert');
const S = require('../ima-session.js');

const HOUR = 3600 * 1000;
const DAY = 24 * HOUR;

function sess(over) {
  const now = 1000;
  return Object.assign({
    guid: 'g-1', userId: '42', token: 'tok', refreshToken: 'ref',
    tokenType: 1, idType: 2,
    tokenExpireAt: now + 2 * HOUR,
    refreshExpireAt: now + 30 * DAY
  }, over || {});
}

function resp(body, asText) {
  return {
    status: 200,
    json: async () => body,
    text: async () => (asText != null ? asText : JSON.stringify(body)),
    arrayBuffer: async () => Buffer.from(body)
  };
}

test('会话状态: none / valid / refreshable / expired 四态', () => {
  assert.strictEqual(S.status(null, 1000), 'none');
  assert.strictEqual(S.status({}, 1000), 'none');
  assert.strictEqual(S.status(sess(), 1000), 'valid');
  /* 距过期 4 分钟 -> 进入续期窗口 */
  assert.strictEqual(S.status(sess(), 1000 + 2 * HOUR - 4 * 60 * 1000), 'refreshable');
  /* refresh token 到期 -> 必须重扫 */
  assert.strictEqual(S.status(sess(), 1000 + 31 * DAY), 'expired');
});

test('ensureSession: 有效直接返回, 不发起网络', async () => {
  let calls = 0;
  const s = sess();
  const out = await S.ensureSession(s, { now: () => 1000, request: async () => { calls++; } });
  assert.strictEqual(out, s);
  assert.strictEqual(calls, 0);
});

test('ensureSession: 临近过期自动续期并返回新 token', async () => {
  const s = sess();
  const now = 1000 + 2 * HOUR - 60 * 1000;
  const out = await S.ensureSession(s, {
    now: () => now,
    request: async (url) => {
      assert.match(url, /auth_login\/refresh$/);
      return resp({ code: 0, token: 'tok2', refresh_token: 'ref2', token_valid_time: 7200, refresh_token_valid_time: 2592000 });
    }
  });
  assert.strictEqual(out.token, 'tok2');
  assert.strictEqual(out.refreshToken, 'ref2');
  assert.ok(out.tokenExpireAt > now);
});

test('ensureSession: 续期被拒 -> SESSION_EXPIRED 文案可读', async () => {
  const s = sess();
  await assert.rejects(
    () => S.ensureSession(s, { now: () => 1000 + 2 * HOUR - 1000, request: async () => resp({ code: 100006, msg: 'kicked' }) }),
    (e) => e.code === 'SESSION_EXPIRED' && /重新扫码/.test(e.message)
  );
});

test('ensureSession: 无会话 -> NO_SESSION 提示去扫码', async () => {
  await assert.rejects(
    () => S.ensureSession(null, { request: async () => resp({}) }),
    (e) => e.code === 'NO_SESSION' && /扫码登录/.test(e.message)
  );
});

test('buildHeaders: cookie 带 token, bkn 由 token 推导', () => {
  const h = S.buildHeaders(sess());
  assert.match(h['x-ima-cookie'], /IMA-TOKEN=tok/);
  assert.match(h['x-ima-cookie'], /IMA-UID=42/);
  assert.strictEqual(h['x-ima-bkn'], String(S.bkn('tok')));
  assert.strictEqual(h.from_browser_ima, '1');
});

test('cgiCall: 200001 限流重试后成功, 返回的会话可落盘', async () => {
  let n = 0;
  const out = await S.cgiCall(sess(), 'get_doc', { docid: '1' }, {
    now: () => 1000,
    sleep: async () => {},
    request: async () => (++n === 1 ? resp({ code: 200001 }) : resp({ code: 0, ok: 1 }))
  });
  assert.strictEqual(n, 2);
  assert.strictEqual(out.json.code, 0);
  assert.strictEqual(out.session.userId, '42');
});

test('cgiCall: 401 明确转成重新扫码, 不把裸 401 抛给界面', async () => {
  await assert.rejects(
    () => S.cgiCall(sess(), 'set_doc', {}, { now: () => 1000, request: async () => resp({ code: 401 }) }),
    (e) => e.code === 'SESSION_EXPIRED' && /重新扫码/.test(e.message)
  );
});

test('cgiPost: 走完整路径 /cgi-bin/<前缀>/<动作>, 知识库列表不落在 notebook/logic 下', async () => {
  let seen = '';
  const out = await S.cgiPost(sess(), '/cgi-bin/knowledge_tab_reader/get_addable_knowledge_base_list',
    { limit: 1 }, {
      now: () => 1000,
      request: async (url) => { seen = url; return resp({ code: 0, addable_knowledge_base_list: [] }); }
    });
  assert.match(seen, /\/cgi-bin\/knowledge_tab_reader\/get_addable_knowledge_base_list$/);
  assert.strictEqual(out.json.code, 0);
});

test('扫码: 拉到二维码 -> 轮询 405 -> 换到会话, 二维码只在 onQr 里出现', async () => {
  const seen = [];
  const out = await S.startLogin({
    timeoutMs: 5000,
    sleep: async () => {},
    onQr: (q) => seen.push(q),
    request: async (url) => {
      if (/connect\/qrconnect/.test(url)) return resp({}, '<img src="/connect/qrcode/ABC123">');
      if (/connect\/qrcode\/ABC123/.test(url)) return resp(new Uint8Array([137, 80, 78, 71]));
      if (/long\.open\.weixin\.qq\.com/.test(url)) return resp({}, "window.wx_errcode=405;window.wx_code='CODE1';");
      if (/auth_login\/login/.test(url)) {
        return resp({
          code: 0, user_id: 'u1', token: 't1', refresh_token: 'r1',
          token_type: 1, id_type: 2, token_valid_time: 7200, refresh_token_valid_time: 2592000
        });
      }
      throw new Error('unexpected url ' + url);
    }
  });
  assert.strictEqual(seen.length, 1);
  assert.strictEqual(seen[0].uuid, 'ABC123');
  assert.strictEqual(seen[0].png.length, 4);
  assert.strictEqual(out.token, 't1');
  assert.strictEqual(out.userId, 'u1');
  assert.ok(out.tokenExpireAt > Date.now());
});

test('扫码: 666 过期 -> QR_EXPIRED, 提示重新生成', async () => {
  await assert.rejects(
    () => S.startLogin({
      timeoutMs: 5000,
      sleep: async () => {},
      request: async (url) => {
        if (/connect\/qrconnect/.test(url)) return resp({}, '<img src="/connect/qrcode/ABC">');
        if (/connect\/qrcode\//.test(url)) return resp(new Uint8Array([1]));
        return resp({}, 'window.wx_errcode=666;');
      }
    }),
    (e) => e.code === 'QR_EXPIRED'
  );
});

test('describe: 不泄露 token, 只给状态与有效期', () => {
  const d = S.describe(sess(), 1000);
  assert.strictEqual(d.state, 'valid');
  assert.ok(!/tok|ref/.test(d.text));
  assert.strictEqual(S.describe(null, 1000).state, 'none');
  assert.strictEqual(S.describe(sess(), 1000 + 31 * DAY).state, 'expired');
});

test('优先级: 两套凭据都在时会话优先, 其次 OpenAPI, 都没有为 none', () => {
  assert.strictEqual(S.chooseAuth('valid', true), 'session');
  assert.strictEqual(S.chooseAuth('refreshable', true), 'session');
  assert.strictEqual(S.chooseAuth('expired', true), 'openapi');
  assert.strictEqual(S.chooseAuth('none', true), 'openapi');
  assert.strictEqual(S.chooseAuth('expired', false), 'none');
  assert.strictEqual(S.chooseAuth('none', false), 'none');
});
