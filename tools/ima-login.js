'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');

const APPID = 'wx0d63f5de059f1d52';
const ORIGIN = 'https://ima.qq.com';
const STORE_DIR = path.join(process.env.LOCALAPPDATA || os.tmpdir(), 'ima-obsidian');
const STORE_FILE = path.join(STORE_DIR, 'session.json');

function bkn(s) {
  let t = 5381;
  for (const ch of s) t += (t << 5) + ch.charCodeAt(0);
  return t & 2147483647;
}

function newGuid() {
  const b = crypto.randomBytes(16);
  b[6] = (b[6] & 0x0f) | 0x40;
  b[8] = (b[8] & 0x3f) | 0x80;
  const h = b.toString('hex');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

function readSession() {
  try { return JSON.parse(fs.readFileSync(STORE_FILE, 'utf8')); } catch { return null; }
}

function writeSession(s) {
  fs.mkdirSync(STORE_DIR, { recursive: true });
  fs.writeFileSync(STORE_FILE, JSON.stringify(s, null, 2), { mode: 0o600 });
}

function headers(s) {
  return {
    'x-ima-cookie': [
      'PLATFORM=H5',
      'CLIENT-TYPE=3',
      'WEB-VERSION=999.999.999',
      `IMA-GUID=${s.guid}`,
      `IMA-UID=${s.userId}`,
      `IMA-TOKEN=${s.token}`,
      `IMA-REFRESH-TOKEN=${s.refreshToken}`,
      `UID-TYPE=${s.idType}`,
      `TOKEN-TYPE=${s.tokenType}`
    ].join('; '),
    'x-ima-bkn': String(bkn(s.token)),
    from_browser_ima: '1'
  };
}

async function exchange(code, guid) {
  const r = await fetch(`${ORIGIN}/cgi-bin/auth_login/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      account_type: 2, code, auth_appid: APPID,
      client_info: { guid, platform: 4, qimei36: '' }
    })
  });
  const j = await r.json();
  if (j.code !== 0) throw new Error(`login failed: ${j.code} ${j.msg}`);
  const now = Date.now();
  return {
    guid,
    userId: j.user_id,
    token: j.token,
    refreshToken: j.refresh_token,
    tokenType: j.token_type,
    idType: j.id_type,
    tokenExpireAt: now + Number(j.token_valid_time) * 1000,
    refreshExpireAt: now + Number(j.refresh_token_valid_time) * 1000
  };
}

async function refresh(s) {
  const r = await fetch(`${ORIGIN}/cgi-bin/auth_login/refresh`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ user_id: s.userId, refresh_token: s.refreshToken, token_type: s.tokenType })
  });
  const j = await r.json();
  if (j.code !== 0) throw new Error(`refresh failed: ${j.code} ${j.msg}`);
  const now = Date.now();
  const next = {
    ...s,
    token: j.token,
    refreshToken: j.refresh_token || s.refreshToken,
    tokenType: j.token_type ?? s.tokenType,
    tokenExpireAt: now + Number(j.token_valid_time || 7200) * 1000,
    refreshExpireAt: j.refresh_token_valid_time ? now + Number(j.refresh_token_valid_time) * 1000 : s.refreshExpireAt
  };
  writeSession(next);
  return next;
}

async function ensure() {
  const s = readSession();
  if (!s) throw new Error('NO_SESSION');
  if (s.tokenExpireAt - Date.now() > 5 * 60 * 1000) return s;
  return refresh(s);
}

async function call(action, body) {
  const s = await ensure();
  const url = `${ORIGIN}/cgi-bin/notebook/logic/${action}`;
  for (let i = 0; i < 3; i++) {
    const r = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...headers(s) },
      body: JSON.stringify(body || {})
    });
    const txt = await r.text();
    let j; try { j = JSON.parse(txt); } catch { j = { raw: txt }; }
    if (j && j.code === 200001 && i < 2) { await new Promise(x => setTimeout(x, 1500 * (i + 1))); continue; }
    return j;
  }
}

async function login({ qrOut = 'qr.png', timeoutMs = 20 * 60 * 1000, onQr } = {}) {
  const state = 'ima' + Date.now();
  const redirect = encodeURIComponent('https://ima.qq.com/login/');
  const u = `https://open.weixin.qq.com/connect/qrconnect?appid=${APPID}&redirect_uri=${redirect}&response_type=code&scope=snsapi_login&state=${state}&lang=cn&styletype=1&stylelite=1`;
  const r = await fetch(u, { headers: { 'user-agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/120 Safari/537.36' } });
  const html = await r.text();
  const m = html.match(/\/connect\/qrcode\/([A-Za-z0-9_-]+)/);
  if (!m) throw new Error('NO_UUID');
  const uuid = m[1];
  const img = await fetch(`https://open.weixin.qq.com/connect/qrcode/${uuid}`, {
    headers: { 'user-agent': 'Mozilla/5.0', referer: 'https://open.weixin.qq.com/connect/qrconnect' }
  });
  const buf = Buffer.from(await img.arrayBuffer());
  fs.writeFileSync(qrOut, buf);
  if (onQr) onQr({ uuid, file: qrOut, bytes: buf.length });

  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    let txt = '';
    try {
      const p = await fetch(`https://long.open.weixin.qq.com/connect/l/qrconnect?uuid=${uuid}&_=${Date.now()}`, {
        headers: { 'user-agent': 'Mozilla/5.0' }
      });
      txt = await p.text();
    } catch {
      await new Promise(x => setTimeout(x, 2000));
      continue;
    }
    const code = (txt.match(/wx_code='([^']*)'/) || [])[1] || '';
    const err = (txt.match(/wx_errcode=(\d+)/) || [])[1] || '?';
    if (err === '666') throw new Error('QR_EXPIRED');
    if (err === '405' && code) {
      const s = await exchange(code, newGuid());
      writeSession(s);
      return s;
    }
  }
  throw new Error('QR_TIMEOUT');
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
  })().catch(e => { console.error(JSON.stringify({ ok: false, error: e.message })); process.exit(1); });
}
