'use strict';

/*
  ima 扫码会话（插件内唯一认证主路径）。

  纯逻辑 + 注入式网络：模块不 require('obsidian')，也不碰磁盘。
  插件侧用 requestUrl + data.json 存储，CLI（tools/ima-login.js）用 fetch + 文件存储，
  两边共用同一份协议与续期判定，避免行为漂移。

  request(url, {method, headers, body}) -> { status, text(), json(), arrayBuffer() }
*/

const crypto = require('crypto');

const APPID = 'wx0d63f5de059f1d52';
const ORIGIN = 'https://ima.qq.com';
const REFRESH_AHEAD_MS = 5 * 60 * 1000;
const LOGIN_TIMEOUT_MS = 20 * 60 * 1000;

function err(code, message) {
  const e = new Error(message || code);
  e.code = code;
  return e;
}

/* 腾讯网关的 bkn: djb2 变体, 取正 31 位 */
function bkn(s) {
  let t = 5381;
  for (const ch of String(s || '')) t += (t << 5) + ch.charCodeAt(0);
  return t & 2147483647;
}

function newGuid() {
  const b = crypto.randomBytes(16);
  b[6] = (b[6] & 0x0f) | 0x40;
  b[8] = (b[8] & 0x3f) | 0x80;
  const h = b.toString('hex');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

function buildHeaders(session) {
  return {
    'x-ima-cookie': [
      'PLATFORM=H5',
      'CLIENT-TYPE=3',
      'WEB-VERSION=999.999.999',
      `IMA-GUID=${session.guid}`,
      `IMA-UID=${session.userId}`,
      `IMA-TOKEN=${session.token}`,
      `IMA-REFRESH-TOKEN=${session.refreshToken}`,
      `UID-TYPE=${session.idType}`,
      `TOKEN-TYPE=${session.tokenType}`
    ].join('; '),
    'x-ima-bkn': String(bkn(session.token)),
    from_browser_ima: '1'
  };
}

/* none | valid | refreshable | expired
   refreshable = access token 即将过期(<=5 分钟)但 refresh token 还活着 */
function status(session, now) {
  const t = typeof now === 'number' ? now : Date.now();
  if (!session || !session.token || !session.refreshToken) return 'none';
  if (session.refreshExpireAt && t >= session.refreshExpireAt) return 'expired';
  if (!session.tokenExpireAt) return 'refreshable';
  return session.tokenExpireAt - t > REFRESH_AHEAD_MS ? 'valid' : 'refreshable';
}

async function readJson(resp) {
  try {
    if (resp && typeof resp.json === 'function') return await resp.json();
  } catch (e) { /* 非 JSON 响应, 走下面的 text 兜底 */ }
  try {
    const txt = resp && typeof resp.text === 'function' ? await resp.text() : '';
    return JSON.parse(txt);
  } catch (e) {
    return {};
  }
}

async function refreshSession(session, deps) {
  const now = deps.now ? deps.now() : Date.now();
  const resp = await deps.request(ORIGIN + '/cgi-bin/auth_login/refresh', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      user_id: session.userId,
      refresh_token: session.refreshToken,
      token_type: session.tokenType
    })
  });
  const j = await readJson(resp);
  if (!j || j.code !== 0) {
    throw err('SESSION_EXPIRED', '登录已过期，请重新扫码（' + ((j && (j.code || j.msg)) || 'refresh failed') + '）');
  }
  return {
    ...session,
    token: j.token,
    refreshToken: j.refresh_token || session.refreshToken,
    tokenType: j.token_type != null ? j.token_type : session.tokenType,
    tokenExpireAt: now + Number(j.token_valid_time || 7200) * 1000,
    refreshExpireAt: j.refresh_token_valid_time
      ? now + Number(j.refresh_token_valid_time) * 1000
      : session.refreshExpireAt
  };
}

/* 返回可直接用的会话; 需要续期时返回新对象, 由调用方落盘 */
async function ensureSession(session, deps) {
  const st = status(session, deps && deps.now ? deps.now() : Date.now());
  if (st === 'none') throw err('NO_SESSION', '尚未登录 IMA，请在设置里扫码登录');
  if (st === 'expired') throw err('SESSION_EXPIRED', '登录已过期，请重新扫码');
  if (st === 'valid') return session;
  return refreshSession(session, deps);
}

/* 内部 CGI: 自动续期 + 200001 限流重试。
   path 是 /cgi-bin/<前缀>/<动作> 全路径; 笔记接口走 notebook/logic, 知识库/空间接口走另一前缀。
   返回 { json, session } —— session 可能是续期后的新对象, 调用方负责保存。 */
async function cgiPost(session, path, body, deps) {
  let s = await ensureSession(session, deps);
  const url = ORIGIN + (path.charAt(0) === '/' ? path : '/cgi-bin/' + path);
  const retries = deps && typeof deps.retries === 'number' ? deps.retries : 2;
  for (let i = 0; ; i++) {
    const resp = await deps.request(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...buildHeaders(s) },
      body: JSON.stringify(body || {})
    });
    const j = await readJson(resp);
    if (j && j.code === 200001 && i < retries) {
      if (deps.sleep) await deps.sleep(1500 * (i + 1));
      continue;
    }
    /* 401/登录失效类返回: 明确提示重新扫码, 而不是把裸 401 丢给用户 */
    if (j && (j.code === 401 || j.code === 100001 || j.code === 200002)) {
      throw err('SESSION_EXPIRED', '登录状态已失效，请重新扫码（' + j.code + '）');
    }
    return { json: j, session: s };
  }
}

/* 笔记接口便捷入口: action 即 get_doc / set_doc / add_doc 等 */
function cgiCall(session, action, body, deps) {
  return cgiPost(session, '/cgi-bin/notebook/logic/' + action, body, deps);
}

/* 扫码登录: 拉微信二维码 -> 轮询 -> 换 token。
   deps.onQr({uuid, png: Buffer}) 由调用方把二维码显示在自己的界面里;
   二维码不落盘、不进日志、不经过聊天转发。 */
async function startLogin(deps) {
  const timeoutMs = deps.timeoutMs || LOGIN_TIMEOUT_MS;
  const sleep = deps.sleep || ((ms) => new Promise((r) => setTimeout(r, ms)));
  const state = 'ima' + Date.now();
  const redirect = encodeURIComponent('https://ima.qq.com/login/');
  const qrUrl = 'https://open.weixin.qq.com/connect/qrconnect?appid=' + APPID +
    '&redirect_uri=' + redirect +
    '&response_type=code&scope=snsapi_login&state=' + state + '&lang=cn&styletype=1&stylelite=1';

  const page = await deps.request(qrUrl, {
    method: 'GET',
    headers: { 'user-agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/120 Safari/537.36' }
  });
  const html = typeof page.text === 'function' ? await page.text() : '';
  const m = html.match(/\/connect\/qrcode\/([A-Za-z0-9_-]+)/);
  if (!m) throw err('QR_FAILED', '无法获取二维码，请稍后重试');
  const uuid = m[1];

  const img = await deps.request('https://open.weixin.qq.com/connect/qrcode/' + uuid, {
    method: 'GET',
    headers: { 'user-agent': 'Mozilla/5.0', referer: 'https://open.weixin.qq.com/connect/qrconnect' }
  });
  const png = Buffer.from(await img.arrayBuffer());
  if (!png.length) throw err('QR_FAILED', '二维码图片为空，请重试');
  if (deps.onQr) deps.onQr({ uuid, png });

  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (deps.shouldStop && deps.shouldStop()) throw err('QR_CANCELLED', '已取消扫码');
    let txt = '';
    try {
      const p = await deps.request(
        'https://long.open.weixin.qq.com/connect/l/qrconnect?uuid=' + uuid + '&_=' + Date.now(),
        { method: 'GET', headers: { 'user-agent': 'Mozilla/5.0' } }
      );
      txt = typeof p.text === 'function' ? await p.text() : '';
    } catch (e) {
      await sleep(2000);
      continue;
    }
    const code = (txt.match(/wx_code='([^']*)'/) || [])[1] || '';
    const errcode = (txt.match(/wx_errcode=(\d+)/) || [])[1] || '';
    if (errcode === '666') throw err('QR_EXPIRED', '二维码已过期，请重新生成');
    if (errcode === '408' && deps.onScanned) deps.onScanned();
    if (errcode === '405' && code) {
      const now = deps.now ? deps.now() : Date.now();
      const guid = newGuid();
      const resp = await deps.request(ORIGIN + '/cgi-bin/auth_login/login', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          account_type: 2, code, auth_appid: APPID,
          client_info: { guid, platform: 4, qimei36: '' }
        })
      });
      const j = await readJson(resp);
      if (!j || j.code !== 0) throw err('LOGIN_FAILED', '登录失败：' + ((j && (j.msg || j.code)) || 'unknown'));
      return {
        guid,
        userId: j.user_id,
        token: j.token,
        refreshToken: j.refresh_token,
        tokenType: j.token_type,
        idType: j.id_type,
        tokenExpireAt: now + Number(j.token_valid_time) * 1000,
        refreshExpireAt: now + Number(j.refresh_token_valid_time) * 1000,
        loggedInAt: now
      };
    }
    await sleep(2000);
  }
  throw err('QR_TIMEOUT', '二维码等待超时，请重新生成');
}

/* 设置页展示用: 不暴露 token, 只给可读状态 */
function describe(session, now) {
  const st = status(session, now);
  if (st === 'none') return { state: 'none', text: '未登录' };
  const t = typeof now === 'number' ? now : Date.now();
  const mins = Math.max(0, Math.round(((session.tokenExpireAt || 0) - t) / 60000));
  const days = Math.max(0, Math.round(((session.refreshExpireAt || 0) - t) / 86400000));
  if (st === 'expired') return { state: 'expired', text: '登录已过期，请重新扫码' };
  return {
    state: st,
    text: (st === 'refreshable' ? '登录有效（将自动续期）' : '已登录') +
      '：uid ' + session.userId + '，access 约 ' + mins + ' 分钟，续期窗口约 ' + days + ' 天'
  };
}

/* 两套凭据并存时的优先级: 会话优先, 其次 OpenAPI, 都没有 -> none。
   内联引用(add_doc/set_doc)只有会话能做, 所以会话永远排第一。 */
function chooseAuth(sessionState, hasApi) {
  if (sessionState === 'valid' || sessionState === 'refreshable') return 'session';
  if (hasApi) return 'openapi';
  return 'none';
}

module.exports = {
  APPID, ORIGIN, REFRESH_AHEAD_MS,
  bkn, newGuid, buildHeaders, status, refreshSession, ensureSession,
  cgiPost, cgiCall, startLogin, describe, chooseAuth
};
