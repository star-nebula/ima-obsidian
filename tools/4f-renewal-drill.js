'use strict';

/*
  4F 判据5 实跑：把真实会话复制到仓内临时目录（.tmp-4f-*，已 gitignore），
  把过期时间改成过去，分别跑「续期成功」与「续期失败」两条路径。
  真实 session.json 只读不写；临时副本用完即删；证据不含 token / cookie。
*/

const fs = require('fs');
const path = require('path');
const login = require('./ima-login.js');
const S = require('../ima-session.js');

const ROOT = path.resolve(__dirname, '..');
const OUT = path.join(ROOT, 'docs', 'evidence', '4F-renewal.json');
const DAY = 24 * 3600 * 1000;

function request(url, opts) {
  const o = opts || {};
  return fetch(url, { method: o.method || 'GET', headers: o.headers || {}, body: o.body })
    .then(async (r) => {
      const text = await r.text();
      return {
        status: r.status,
        text: async () => text,
        json: async () => JSON.parse(text),
        arrayBuffer: async () => Buffer.from(text)
      };
    });
}

async function runCase(label, patch) {
  const now = Date.now();
  const real = login.readSession();
  if (!real) throw new Error('本机没有会话，无法演练');
  const copy = Object.assign({}, real, patch);
  const dir = fs.mkdtempSync(path.join(ROOT, '.tmp-4f-'));
  const file = path.join(dir, 'session.json');
  try {
    fs.writeFileSync(file, JSON.stringify(copy, null, 2), { encoding: 'utf8', mode: 0o600 });
    const loaded = JSON.parse(fs.readFileSync(file, 'utf8'));
    try {
      const next = await S.ensureSession(loaded, { request: request, now: () => now });
      fs.writeFileSync(file, JSON.stringify(next, null, 2), { encoding: 'utf8', mode: 0o600 });
      return {
        label: label,
        ok: true,
        stateBefore: S.status(loaded, now),
        stateAfter: S.status(next, now),
        tokenChanged: String(next.token || '') !== String(loaded.token || ''),
        refreshTokenChanged: String(next.refreshToken || '') !== String(loaded.refreshToken || '')
      };
    } catch (e) {
      return {
        label: label,
        ok: false,
        stateBefore: S.status(loaded, now),
        code: e.code || '',
        message: String((e && e.message) || e)
      };
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

async function main() {
  const now = Date.now();
  const success = await runCase('过期 access token + 有效 refresh token', {
    tokenExpireAt: now - 3600 * 1000,
    refreshExpireAt: now + 29 * DAY
  });
  const rejected = await runCase('过期 access token + 被拒的 refresh token', {
    tokenExpireAt: now - 3600 * 1000,
    refreshExpireAt: now + 29 * DAY,
    refreshToken: 'invalid-4f-drill'
  });
  const dead = await runCase('access token 与 refresh token 都过期', {
    tokenExpireAt: now - 2 * 3600 * 1000,
    refreshExpireAt: now - 1000
  });
  const out = {
    at: new Date().toISOString(),
    env: '真实会话只读；副本写入仓内 .tmp-4f-* 后删除',
    success: success,
    rejected: rejected,
    dead: dead,
    pass: !!(success.ok && success.tokenChanged && !rejected.ok && rejected.code === 'SESSION_EXPIRED'
      && !dead.ok && dead.code === 'SESSION_EXPIRED')
  };
  fs.mkdirSync(path.dirname(OUT), { recursive: true });
  fs.writeFileSync(OUT, JSON.stringify(out, null, 2), 'utf8');
  console.log(JSON.stringify(out, null, 2));
  if (!out.pass) process.exit(1);
}

main().catch((e) => {
  console.error(String((e && e.message) || e));
  process.exit(1);
});
