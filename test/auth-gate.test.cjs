'use strict';

const test = require('node:test');
const assert = require('node:assert');
const G = require('../auth-gate.js');

const NOW = 1_700_000_000_000;
const HOUR = 3600 * 1000;
const DAY = 24 * HOUR;

function sess(over) {
  return Object.assign({
    guid: 'g', userId: 'u', token: 't', refreshToken: 'r',
    tokenType: 1, idType: 2,
    tokenExpireAt: NOW + 2 * HOUR,
    refreshExpireAt: NOW + 30 * DAY
  }, over || {});
}

const ENTRIES = ['pushAll', 'syncAll', 'pullAll', 'pushCurrent'];

test('4F 判据1: 无凭据有会话时四个入口全部选 session', () => {
  const s = sess();
  for (const entry of ENTRIES) {
    const g = G.gate(entry, s, false, NOW);
    assert.strictEqual(g.ok, true, entry);
    assert.strictEqual(g.route, 'session', entry);
    assert.strictEqual(g.message, '', entry);
  }
});

test('4F 判据2: 未登录且无凭据时四个入口都提示扫码登录', () => {
  for (const entry of ENTRIES) {
    const g = G.gate(entry, null, false, NOW);
    assert.strictEqual(g.ok, false, entry);
    assert.strictEqual(g.route, 'none', entry);
    assert.match(g.message, /扫码登录/, entry);
    assert.match(g.message, /设置 → IMA 知识库同步/, entry);
    assert.doesNotMatch(g.message, /^.*请先在设置里填 Client ID \/ API Key$/, entry);
  }
});

test('4F 判据2: 过期会话且无凭据时提示重新扫码', () => {
  const expired = sess({ refreshExpireAt: NOW - 1 });
  for (const entry of ENTRIES) {
    const g = G.gate(entry, expired, false, NOW);
    assert.strictEqual(g.ok, false, entry);
    assert.strictEqual(g.state, 'expired', entry);
    assert.match(g.message, /已过期/, entry);
    assert.match(g.message, /重新扫码/, entry);
  }
});

test('4F: 会话过期但有 OpenAPI 凭据时退回 openapi', () => {
  const expired = sess({ refreshExpireAt: NOW - 1 });
  for (const entry of ENTRIES) {
    const g = G.gate(entry, expired, true, NOW);
    assert.strictEqual(g.ok, true, entry);
    assert.strictEqual(g.route, 'openapi', entry);
  }
});

test('4F: 会话优先于 OpenAPI（两套都在）', () => {
  const g = G.gate('pullAll', sess(), true, NOW);
  assert.strictEqual(g.route, 'session');
});

test('4F 判据1: Markdown 写入通道按路由选择', () => {
  assert.strictEqual(G.mdWriteRoute('session'), 'session');
  assert.strictEqual(G.mdWriteRoute('openapi'), 'import');
  assert.strictEqual(G.mdWriteRoute('none'), 'none');
});
