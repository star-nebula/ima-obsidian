'use strict';

/*
  扫码登录 CLI（开发/诊断用）。
  协议与续期判定都在 ima-session.js，这里只提供 Node fetch 适配器 + 文件存储。
  插件运行时不再依赖本文件：会话存在插件 data.json，二维码显示在 Obsidian 界面里。
*/

const fs = require('fs');
const os = require('os');
const path = require('path');
const session = require('../ima-session.js');

const STORE_DIR = path.join(process.env.LOCALAPPDATA || os.tmpdir(), 'ima-obsidian');
const STORE_FILE = path.join(STORE_DIR, 'session.json');

function request(url, opts) {
  const o = opts || {};
  return fetch(url, { method: o.method || 'GET', headers: o.headers, body: o.body }).then((r) => ({
    status: r.status,
    text: () => r.text(),
    json: () => r.json(),
    arrayBuffer: () => r.arrayBuffer()
  }));
}

function readSession() {
  try { return JSON.parse(fs.readFileSync(STORE_FILE, 'utf8')); } catch { return null; }
}

function writeSession(s) {
  fs.mkdirSync(STORE_DIR, { recursive: true });
  fs.writeFileSync(STORE_FILE, JSON.stringify(s, null, 2), { mode: 0o600 });
}

function headers(s) {
  return session.buildHeaders(s);
}

async function login({ qrOut = 'qr.png', timeoutMs, onQr } = {}) {
  const s = await session.startLogin({
    request,
    timeoutMs,
    onQr: (q) => {
      fs.writeFileSync(qrOut, q.png);
      if (onQr) onQr({ uuid: q.uuid, file: qrOut, bytes: q.png.length });
    }
  });
  writeSession(s);
  return s;
}

async function refresh(s) {
  const next = await session.refreshSession(s, { request });
  writeSession(next);
  return next;
}

async function ensure() {
  const next = await session.ensureSession(readSession(), { request });
  writeSession(next);
  return next;
}

async function call(action, body) {
  const r = await session.cgiCall(readSession(), action, body, {
    request,
    sleep: (ms) => new Promise((x) => setTimeout(x, ms))
  });
  writeSession(r.session);
  return r.json;
}

module.exports = { login, refresh, ensure, call, headers, readSession, writeSession, STORE_FILE };

if (require.main === module) {
  const [cmd, ...rest] = process.argv.slice(2);
  (async () => {
    if (cmd === 'status') {
      const s = readSession();
      if (!s) return console.log(JSON.stringify({ session: false }));
      return console.log(JSON.stringify({
        session: true,
        state: session.status(s),
        userId: s.userId,
        tokenExpiresInSec: Math.round((s.tokenExpireAt - Date.now()) / 1000),
        refreshExpiresInSec: Math.round((s.refreshExpireAt - Date.now()) / 1000),
        store: STORE_FILE
      }, null, 2));
    }
    if (cmd === 'login') {
      const s = await login({ qrOut: rest[0] || 'qr.png', onQr: (q) => console.error(`QR_READY ${q.uuid} ${q.bytes}B ${q.file}`) });
      return console.log(JSON.stringify({ ok: true, userId: s.userId, tokenExpiresInSec: Math.round((s.tokenExpireAt - Date.now()) / 1000) }));
    }
    if (cmd === 'refresh') {
      const s = readSession();
      if (!s) throw new Error('NO_SESSION');
      const n = await refresh(s);
      return console.log(JSON.stringify({ ok: true, tokenExpiresInSec: Math.round((n.tokenExpireAt - Date.now()) / 1000) }));
    }
    if (cmd === 'call') {
      const action = rest[0];
      let raw = rest[1] || '{}';
      if (!raw.trim().startsWith('{')) raw = fs.readFileSync(raw, 'utf8');
      const body = JSON.parse(raw);
      return console.log(JSON.stringify(await call(action, body)));
    }
    console.error('usage: ima-login.js status|login [qrOut]|refresh|call <action> [json]');
    process.exit(2);
  })().catch(e => { console.error(JSON.stringify({ ok: false, error: e.message, code: e.code })); process.exit(1); });
}
