'use strict';
/* 由 tools/build.js 生成, 不要手改; 改源码后运行 node tools/build.js */
var __defs = Object.create(null);
var __cache = Object.create(null);
function __resolve(from, spec) {
  var parts = from.split('/');
  parts.pop();
  spec.split('/').forEach(function (seg) {
    if (!seg || seg === '.') return;
    if (seg === '..') parts.pop(); else parts.push(seg);
  });
  var key = parts.join('/');
  var cands = [key, key + ".js", key + "/index.js"];
  for (var i = 0; i < cands.length; i++) {
    if (Object.prototype.hasOwnProperty.call(__defs, cands[i])) return cands[i];
  }
  throw new Error('bundle: cannot resolve "' + spec + '" from "' + from + '"');
}
function __make(from) {
  var req = function (spec) { return __require(from, spec); };
  req.main = typeof require !== "undefined" ? require.main : undefined;
  return req;
}
function __require(from, spec) {
  if (spec.charAt(0) !== '.') return require(spec);
  var key = __resolve(from, spec);
  if (__cache[key]) return __cache[key].exports;
  var mod = { exports: {} };
  __cache[key] = mod;
  __defs[key](mod, mod.exports, __make(key));
  return mod.exports;
}

__defs["auth-gate.js"] = function (module, exports, require) {
'use strict';

/*
  统一认证闸门（4F）：四个入口共用一条判定，避免各入口各写一套凭据检查。
  会话优先，OpenAPI 只在没有可用会话时兜底；两层都没有时，提示必须指向扫码登录。
  纯函数，不读磁盘、不发请求，供插件调用与单测直接 require。
*/

const imaSession = require('./ima-session.js');

const SETTINGS_PATH = '设置 → IMA 知识库同步 → 扫码登录';

const ENTRY_LABELS = {
  pushAll: '上传',
  syncAll: '双向同步',
  pullAll: 'Pull from IMA',
  pushCurrent: 'Push current note',
  pushRules: '同步（上传）',
  pullRules: '同步（拉取）',
  timer: '定时同步'
};

function scanHint(state) {
  return state === 'expired'
    ? 'IMA 登录已过期，请到 ' + SETTINGS_PATH + ' 重新扫码'
    : '尚未登录 IMA，请到 ' + SETTINGS_PATH + ' 扫码登录';
}

/* entry: 'pushAll' | 'syncAll' | 'pullAll' | 'pushCurrent' 等
   返回 { ok, route, state, message }；route 为 session / openapi / none。 */
function gate(entry, session, hasApi, now) {
  const state = imaSession.status(session, now);
  const route = imaSession.chooseAuth(state, !!hasApi);
  if (route !== 'none') return { ok: true, route: route, state: state, message: '' };
  const label = ENTRY_LABELS[entry] || '同步';
  const fallback = hasApi ? '' : '（也可以在设置里填 Client ID / API Key 作为兜底）';
  return {
    ok: false,
    route: 'none',
    state: state,
    message: label + '：' + scanHint(state) + fallback
  };
}

/* 笔记写入通道：会话能直接写 fmt2（含/不含双链），OpenAPI 只能走 import_doc 纯文本导入。 */
function mdWriteRoute(route) {
  if (route === 'session') return 'session';
  if (route === 'openapi') return 'import';
  return 'none';
}

module.exports = {
  SETTINGS_PATH: SETTINGS_PATH,
  ENTRY_LABELS: ENTRY_LABELS,
  scanHint: scanHint,
  gate: gate,
  mdWriteRoute: mdWriteRoute
};
};

__defs["ima-session.js"] = function (module, exports, require) {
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
};

__defs["main.js"] = function (module, exports, require) {
'use strict';
/*
 * IMA 知识库同步 v0.7.0-refactor — Obsidian <-> IMA 知识库双向同步插件 (官方 OpenAPI /openapi/wiki/v1)
 *
 * 配置形式 (v0.7.0 统一为一张同步规则表):
 *  - 每行规则: [Obsidian 目录(多选)] [方向 →/←] [IMA 知识库] [定时时刻(可空)]
 *  - → 上传: 勾选目录 → 指定知识库; ← 拉取: 指定知识库 → 勾选的第一个目录
 *  - 旧配置(白名单/v0.6.2映射表/拉取多选/两套定时) 首次加载时自动迁移为规则行
 *  - 无默认兜底库: 文件必须命中某条上传规则才会上传(业务隐患②: 原静默回落 targetKbId 已于 2026-09-26 移除)
 *
 * 行为:
 *  - 只处理规则勾选目录下的支持类型文件, md 正文去掉 frontmatter 再上传
 *  - 内容没变 -> skip (本地账本 hash, 且每次推送前批量核验远端同名文件仍在; 远端被删则自动重传)
 *  - 内容变了/新文件 -> 上传链路: check_repeated_names -> create_media -> COS PUT -> add_knowledge
 *  - 同名处理: 自动编号, A.md 被占用则传 A(1).md, 再占用 A(2).md ... (check_repeated_names 批量查询)
 *  - 知识库文件无更新/删除接口 (官方能力边界), 旧版本保留, 新版本带序号
 *  - 网络调用 30s 超时 + 本地文件 I/O 60s 超时; 运行锁由看门狗兜底, 也可在命令面板
 *    「Force unlock 强制解锁」手动释放 (2026-10-02)
 *  - 手动触发: 右下角常驻 [↑ 推送到 IMA] 按钮 / 左侧竖栏图标 / 命令面板
 *  - 进度: 右下角面板实时显示进度条 + 百分比 + 当前文件名, 结束明确汇总
 *
 * ── v0.7.0 重构 (代码修复版, 业务逻辑保持不变; 版本号沿用 manifest 0.7.0) ─────────────
 *  [安全]
 *  1. VULN-01: create_media 异常不再把 cos_credential(secret_id/secret_key/token) 序列化进错误
 *     消息; 新增 redactCred()/redactText(), 所有 errors 落盘(runHistory/lastPushResult)、
 *     Notice、控制台输出统一脱敏兜底。
 *  2. VULN-02: 桌面端 renderer 无 electron.safeStorage, 采用审计建议的低成本方案 ——
 *     设置页显著警告 + 首次保存 API Key 时自动检测 vault 是否在 git 仓库内并 Notice 提醒
 *     (提示将 data.json 加入 .gitignore)。
 *  3. 版本指纹 ima-openapi-ctx 由硬编码 0.6.0 改为读取 manifest.version。
 *  [正确性]
 *  4. VULN-03: hashStr 由 32 位 FNV-1a 升级为 SHA-256; bufHash(拉取方向二进制比对) 同步升级。
 *     注意: 升级后旧 fileStates 的 pushHash 全部不匹配, 首次推送会全量重传一次(自动编号保护, 不覆盖远端)。
 *  5. VULN-04: 规则行目录由逗号拼接字符串改为数组 dirs 存储, 消除含逗号目录名的同步范围歧义;
 *     兼容旧数据(dir 逗号串回落拆分), 写路径统一走 setRuleDirs。
 *  6. pushAll 服务端存在性校验的 gone Map 按 chunk 覆盖(只保留最后一批)导致"远端已删"漏判 ——
 *     改为同 kbId 合并 Set, 修复自动补传漏触发。
 *  7. syncAll / runRuleTimers 逐行调用子方法间无 running 锁持有, 存在微小竞态窗口 ——
 *     改为外层统一持锁, 子方法传 locked 标记跳过自锁。
 *  8. 拉取下载 URL 增加 https 协议断言(INFO-06); 拉取文件名全非法字符时兜底为「未命名_mediaId」。
 *  [资源/性能]
 *  9. VULN-05: withTimeout/withTimeoutMs 增加 clearTimeout, 消除每次网络请求的 timer 泄漏;
 *     底层 requestUrl 无 abort 能力, 超时后请求仍可能在后台完成(语义已在注释说明)。
 *  10. INFO-04: cosUpload 大文件回退路径移除 readFileSync 整文件读入内存(>100MB 文件可达数百 MB 峰值),
 *      分片/流式均失败时直接报错, 不再无意义全量读。
 *  11. pushFile 增加 saveNow 参数: 批量推送改为内存累计 + 每 20 个文件一个检查点 + 结束统一落盘,
 *      避免上千文件每次全量序列化 data.json(含 fileStates 全量)。
 *  12. cosUploadStream 失败时同时销毁读流; cosUploadMultipart 对 x-cos-security-token 做存在性防御。
 *  13. pullAll / pullRulesOnly 重复的逐条目下载循环抽取为 processPullEntries;
 *      pushAll / pushRulesOnly 重复的上传循环抽取为 processPushFiles。
 *  [规范]
 *  14. 模块级集中 require(fs/https/path), 去掉函数内重复 require; 迁移保存失败不再产生 unhandled rejection。
 *  [冗余收敛 (R-04~R-06, 见《冗余检查报告》)]
 *  15. pushAll↔pushRulesOnly、pullAll↔pullRulesOnly 双胞胎外壳收敛为 runPush/runPull 单一核心,
 *      独立入口语义(full: 白名单回落/0 文件 Notice/lastPushResult/完成文案/控制台输出)由 opts 区分, 五条触发路径行为不变;
 *      pathInDirs/inPushScope 路径谓词单点化(原 5 处复制); 推送比对阶段算好的 hash 复用给 pushFile(preHash), 消除同文件重复计算;
 *      旧配置迁移完成后清空旧字段(whitelist/pullKbId/pullKbList/pullDir/全局定时时刻), 关闭隐藏读取路径并给 data.json 瘦身。
 */

const { Plugin, PluginSettingTab, Setting, Notice, Modal, requestUrl } = require('obsidian');
const crypto = require('crypto');
const fs = require('fs');
const https = require('https');
const nodePath = require('path');
const noteIndexLib = require('./note-index.js');
const notePull = require('./note-pull.js');
const notePush = require('./note-push.js');
const imaSession = require('./ima-session.js');
const authGate = require('./auth-gate.js');

const BASE = 'https://ima.qq.com';
const TIMEOUT_MS = 30000;
/* 本地文件 I/O 超时 (2026-10-02): 网络调用都有超时, 但 vault 的读/写/建目录/建文件与 saveData 没有 ——
   被同步盘、杀软或文件锁占住时会永久 pending, 这是运行锁 running 唯一可能泄漏的位置。
   超时只让调用方立即失败(语义同 INFO-2: 底层操作仍可能在后台完成), 不影响已落盘的数据 */
const VAULT_IO_TIMEOUT_MS = 60000;
/* 运行看门狗阈值 (2026-10-02): 无任何活动 —— 进度更新或网络调用 settle —— 超过 WARN 提示一次,
   超过 AUTO 判定卡死并自动释放运行锁。阈值依据: 单次网络调用最长超时是大文件流式上传的 900s,
   且每次超时本身都会产生活动, 因此 45 分钟零活动已排除"正常等待超时"的可能 */
const RUN_STALL_WARN_MS = 10 * 60 * 1000;
const RUN_STALL_AUTO_MS = 45 * 60 * 1000;
const MEDIA_TYPE_MD = 7;
/* 超过此大小的文件走 COS 分片上传(multipart upload), 单请求不再发大 body,
   彻底绕开服务端 STS policy 的 content-length-range 上限(实测约 100MB).
   阈值取 100MB 的依据: 65.5MB 经 requestUrl 实证上传成功, 141MB 实证失败,
   真实分界点落在两者之间。设 100MB 可让已实证安全的区间继续走老路径(零回归风险),
   只对已实证会失败的大文件启用分片通道 —— 改动是"严格不劣"的 */
const STREAM_THRESHOLD = 100 * 1024 * 1024;
/* 分片上传每片大小: 25MB
   178MB = 8 片, 141MB = 6 片; 远低于常见 STS content-length-range 上限(100MB) */
const PART_SIZE = 25 * 1024 * 1024;
/* 流式上传超时: 每 MB 给 1.5s, 下限 120s, 上限 900s */
function streamTimeoutMs(size) {
  const ms = Math.ceil(size / (1024 * 1024)) * 1500;
  return Math.min(900000, Math.max(120000, ms));
}

/* 扩展名 -> {media_type, content_type} (官方 MediaType 枚举, 参照 ima 官方 skill 包 preflight-check.cjs) */
const EXT_MAP = {
  pdf: { media_type: 1, content_type: 'application/pdf' },
  doc: { media_type: 3, content_type: 'application/msword' },
  docx: { media_type: 3, content_type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' },
  ppt: { media_type: 4, content_type: 'application/vnd.ms-powerpoint' },
  pptx: { media_type: 4, content_type: 'application/vnd.openxmlformats-officedocument.presentationml.presentation' },
  xls: { media_type: 5, content_type: 'application/vnd.ms-excel' },
  xlsx: { media_type: 5, content_type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' },
  csv: { media_type: 5, content_type: 'text/csv' },
  md: { media_type: 7, content_type: 'text/markdown' },
  markdown: { media_type: 7, content_type: 'text/markdown' },
  png: { media_type: 9, content_type: 'image/png' },
  jpg: { media_type: 9, content_type: 'image/jpeg' },
  jpeg: { media_type: 9, content_type: 'image/jpeg' },
  webp: { media_type: 9, content_type: 'image/webp' },
  gif: { media_type: 9, content_type: 'image/gif' },
  bmp: { media_type: 9, content_type: 'image/bmp' },
  svg: { media_type: 9, content_type: 'image/svg+xml' },
  txt: { media_type: 13, content_type: 'text/plain' },
  xmind: { media_type: 14, content_type: 'application/x-xmind' },
  mp3: { media_type: 15, content_type: 'audio/mpeg' },
  m4a: { media_type: 15, content_type: 'audio/x-m4a' },
  wav: { media_type: 15, content_type: 'audio/wav' },
  aac: { media_type: 15, content_type: 'audio/aac' },
  html: { media_type: 20, content_type: 'text/html' },
  epub: { media_type: 21, content_type: 'application/epub+zip' }
};

/* N-4: media_type -> 默认扩展名 (由 EXT_MAP 反查: 同类型命中多个后缀时取更通用的一个)。
   用途: 拉取落地时 IMA 的 title 常不带扩展名, 按此补后缀 —— 否则落地文件无扩展名,
   Obsidian 不识别为笔记、系统双击关联错程序 */
const EXT_BY_TYPE = (() => {
  const first = {};
  Object.keys(EXT_MAP).forEach(k => {
    const t = EXT_MAP[k].media_type;
    if (!first[t]) first[t] = k;
  });
  /* doc/ppt/xls 取对应的现代格式; markdown 取 md */
  return Object.assign(first, { 3: 'docx', 4: 'pptx', 5: 'xlsx', 7: 'md' });
})();

/* 各类型大小上限 (字节), 官方规定 */
const MB = 1024 * 1024;
const SIZE_LIMITS = {
  5: 10 * MB,   // Excel / CSV
  7: 10 * MB,   // Markdown
  13: 10 * MB,  // TXT
  14: 10 * MB,  // Xmind
  20: 10 * MB,  // HTML
  9: 30 * MB,   // 图片
  21: 50 * MB,  // EPUB
  1: 200 * MB,  // PDF
  3: 200 * MB,  // Word
  4: 200 * MB,  // PPT
  15: 200 * MB  // 音频
};

/* 可拉取的文件类 media_type 集合 (其余如网页/笔记/文件夹不处理) */
const PULLABLE_TYPES = new Set([1, 3, 4, 5, 7, 9, 13, 14, 15, 20, 21]);

function fileTypeInfo(name) {
  const m = String(name).match(/\.([a-z0-9]+)$/i);
  return m ? (EXT_MAP[m[1].toLowerCase()] || null) : null;
}

function bufHash(data) {
  /* VULN-03: 拉取方向二进制比对由 MD5 升级为 SHA-256 (内存内比对, 不落盘, 无兼容负担) */
  return crypto.createHash('sha256').update(Buffer.from(data)).digest('hex');
}

const DEFAULT_SETTINGS = {
  clientId: '',
  apiKey: '',
  /* 扫码会话: 插件内唯一认证主路径(内联引用只能走会话); 存 data.json, 不进仓 */
  imaSession: null,
  whitelist: '',           // Obsidian 目录白名单, 一行一个文件夹名
  targetKbId: '',          // 遗留字段: 仅迁移旧白名单时读取一次; 业务隐患②后不再作为推送兜底目标
  targetKbName: '',
  dirMappings: [],         // 统一同步规则: [{dirs, dir, kbName, kbId, kbName, kbIds, kbNames, direction, time, timerDone}]
  /* v0.7.0 重构: 规则行目录以数组 dirs 存储(修复含逗号目录名的同步范围歧义); dir 逗号串仅作旧数据兼容读 */
  /* 以下为 v0.6.2 及更早的旧字段, v0.7.0 起由 dirMappings 统一承接(启动时自动迁移), 保留仅为兼容读路径 */
  pullKbId: '',            // 拉取方向: 源知识库 id (IMA -> OB), 兼容旧版单选
  pullKbName: '',
  pullKbList: [],          // 拉取方向: 源知识库多选列表 [{id,name}], 空时回落到 pullKbId
  enablePush: true,        // 方向开关: 上传 (关掉后 ⇅ 只拉取)
  enablePull: true,        // 方向开关: 拉取 (关掉后 ⇅ 只上传)
  pullDir: '',             // 拉取落地目录: vault 内文件夹, 留空 = 根目录
  fileStates: {},          // path -> {pushHash, kbId, uploadedName, mediaId, syncedAt}
  lastPushAt: 0,
  lastRun: null,           // 兼容旧版: 单一对象, 不再写入, 读路径仍保留避免兼容性问题
  runHistory: [],          // 运行历史: 最近 10 次, 每条 {at, dir, total, success, skipped, conflict, failed, errors}
  lastWatchdog: null,      // 最近一次运行锁强制释放留证: {at, reason, ranMs, idleMs, stage}

  /* ---------- 定时同步 (v0.6.0): 推送/拉取 各一套独立定时, 每天固定时刻 HH:MM ---------- */
  timerPush: { enabled: false, time: '09:00', lastDate: '' },
  timerPull: { enabled: false, time: '21:00', lastDate: '' },
};

/* ---------- utils ---------- */

/* VULN-03 修复: 32 位 FNV-1a 换 SHA-256。
   升级后旧 fileStates.pushHash(8 位 hex) 全部不匹配 → 首次推送全量重传一次
   (同名自动编号保护, 不会覆盖远端); 之后增量判定恢复, 属一次性成本 */
function hashStr(s) {
  return crypto.createHash('sha256').update(String(s), 'utf8').digest('hex');
}

/* VULN-03 修复(续): 二进制文件增量判定由 "size|mtime" 元数据改为内容 SHA-256。
   原口径两核心缺陷: ① 内容变但 size/mtime 未变 → 静默漏传; ② 仅 touch(mtime 变)内容未变 → 误判重传产生 name(1) 副本。
   现统一走内容哈希, 两缺陷同时消除, 与 md 正文哈希口径对齐(均为 SHA-256 内容指纹)。
   性能: 大文件(>STREAM_THRESHOLD)走 fs 流式分块哈希, 不整文件进内存(与 uploadToKB 流式上传口径一致);
         移动端无 fs/absPath 时回落 vault.readBinary。
   升级代价: 旧 fileStates 中二进制 pushHash(原 size|mtime 的 SHA-256)全部不匹配 → 首次推送二进制全量重传一次(同名编号保护, 不覆盖远端), 属一次性成本。
   注意: 比对阶段(main.js:1105 附近)与 pushFile(1517 附近)必须调用同一函数, 保证两者哈希一致, 否则会出现"比对说没变、上传却重传/漏传" */
async function hashBinaryFile(app, file) {
  const size = file.stat.size;
  if (size > STREAM_THRESHOLD) {
    const absPath = vaultAbsPath(app, file.path);
    if (absPath) {
      const h = crypto.createHash('sha256');
      await vaultIO(new Promise((resolve, reject) => {
        const rs = fs.createReadStream(absPath);
        rs.on('data', c => h.update(c));
        rs.on('end', resolve);
        rs.on('error', reject);
      }), '流式读取 ' + file.name);
      return h.digest('hex');
    }
  }
  const buf = await vaultIO(app.vault.readBinary(file), '读取 ' + file.name);
  return crypto.createHash('sha256').update(Buffer.from(buf)).digest('hex');
}

function stripFrontmatter(text) {
  return text.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n?/, '');   /* \r? 兼容 CRLF, 否则 Windows 换行文件改 frontmatter 会误判内容变更 */
}

function parseWhitelist(text) {
  return String(text || '')
    .split(/\r?\n/)
    .map(s => s.trim().replace(/^\/+|\/+$/g, ''))
    .filter(s => s.length > 0);
}

/* 目录名归一化: 去首尾空白与首尾斜杠 */
function normDir(d) {
  return String(d || '').trim().replace(/^\/+|\/+$/g, '');
}

/* vault 内相对路径 -> 磁盘绝对路径 (仅桌面端 FileSystemAdapter 可用; 移动端返回 null 自动退回内存模式) */
function vaultAbsPath(app, relPath) {
  try {
    const ad = app.vault.adapter;
    if (ad && typeof ad.getFullPath === 'function') return ad.getFullPath(relPath);
    if (ad && typeof ad.getBasePath === 'function') return nodePath.join(ad.getBasePath(), relPath);
  } catch (e) { /* 移动端无 node 环境, 忽略 */ }
  return null;
}

/* VULN-05 修复: 超时后清理 timer, 不再每次网络请求挂一个活跃定时器。
   注意: Obsidian requestUrl 不暴露 abort, 超时仅使调用方立即失败,
   底层请求仍可能在后台完成 —— 语义为"调用方不再等待", 不会重复提交业务动作 */
function withTimeout(promise, label) {
  return withTimeoutMs(promise, TIMEOUT_MS, label);
}

/* 本地文件 I/O 统一入口: 与网络调用同语义的超时保护 (阈值依据见 VAULT_IO_TIMEOUT_MS 注释) */
function vaultIO(promise, label) {
  return withTimeoutMs(promise, VAULT_IO_TIMEOUT_MS, label);
}

/* 全局活动时间戳 (2026-10-02): 任何一次网络调用 settle(成功/失败/超时)都刷新它,
   与面板进度心跳一起供运行看门狗判断"任务是否真的还在动" */
let lastNetActivity = 0;

/* 自定义超时版: 大文件需要远超 30s 的窗口, 不能沿用固定 TIMEOUT_MS */
function withTimeoutMs(promise, ms, label) {
  let timer = null;
  const timeout = new Promise((_, rej) => {
    timer = setTimeout(() => rej(new Error(label + ' 超时(' + ms + 'ms)')), ms);
  });
  return Promise.race([promise, timeout]).finally(() => {
    clearTimeout(timer);
    lastNetActivity = Date.now();
  });
}

/* ---------- 敏感信息脱敏 (VULN-01 / INFO-01 / INFO-03) ---------- */

/* 对象级脱敏: 只保留 cos_credential 非敏感字段, 密钥一律替换 */
function redactCred(obj) {
  if (!obj || typeof obj !== 'object') return obj;
  if (Array.isArray(obj)) return obj.map(redactCred);
  const clone = Object.assign({}, obj);
  if (clone.cos_credential && typeof clone.cos_credential === 'object') {
    const c = clone.cos_credential;
    clone.cos_credential = {
      cos_key: c.cos_key,
      bucket_name: c.bucket_name,
      region: c.region,
      secret_id: c.secret_id ? String(c.secret_id).slice(0, 6) + '***' : undefined,
      has_secret_key: !!c.secret_key,
      has_token: !!c.token,
      start_time: c.start_time,
      expired_time: c.expired_time
    };
  }
  return clone;
}

/* 字符串级兜底脱敏: 覆盖 JSON 键值、key=value、COS 签名等形式 */
function redactText(text) {
  if (text == null) return '';
  const s = String(text);
  return s
    /* JSON 字符串值: "secret_key":"AKID..." */
    .replace(/("(?:secret_?key|secret_?id|token|api_?key|client_?id)"\s*:\s*")[^"]*(")/gi, '$1***$2')
    /* 键值赋值: key=value / key: value / key: "value"; 兼容 Bearer/Basic 前缀的令牌格式 */
    .replace(/((?:secret_?key|secret_?id|token|api_?key|authorization|x-cos-security-token|q-ak)\s*[:=]\s*"?)(?:Bearer\s+|Basic\s+)?[^\s,;}"']+/gi, '$1***')
    /* COS 签名串 */
    .replace(/(q-signature=)[0-9a-fA-F]+/gi, '$1***');
}

/* 统一错误消息安全化: 任何进入 errors[] / Notice / 日志的异常文本先过这里 */
function safeErrMsg(e) {
  if (e == null) return '未知错误';
  const m = (typeof e === 'object' && e && e.message) ? e.message : String(e);
  return redactText(m);
}

/* 生成同名候选名: 保留扩展名, a.pdf -> [a.pdf, a(1).pdf, a(2).pdf ... a(N).pdf] */
function buildNameCandidates(fileName, max) {
  const dot = fileName.lastIndexOf('.');
  const base = dot > 0 ? fileName.slice(0, dot) : fileName;
  const ext = dot > 0 ? fileName.slice(dot) : '';
  const list = [fileName];
  for (let i = 1; i <= max; i++) list.push(base + '(' + i + ')' + ext);
  return list;
}

/* ---------- COS 上传 (官方签名算法, 参照 ima 官方 skill 包 cos-upload.cjs) ---------- */

/* Node 原生流式 PUT: 绕开 requestUrl 对大 body 的内存/IPC 限制, 全程磁盘读流, 内存占用恒定 */
function cosUploadStream(hostName, pathname, reqHeaders, absPath, size, timeoutMs, diag) {
  return new Promise((resolve, reject) => {
    /* 显式补 Host: 签名里 host 用的是不带端口的域名, 显式设置可杜绝 Node 自行推导带来的偏差 */
    const headers = Object.assign({}, reqHeaders, {
      'host': hostName,
      'Content-Length': String(size)
    });
    const req = https.request({
      hostname: hostName,
      port: 443,
      path: pathname,
      method: 'PUT',
      headers: headers
    }, res => {
      /* INFO-3: 先按 Buffer 累积, end 时一次性解码 —— 旧实现在每个 chunk 上单独 toString('utf8'),
         跨 chunk 边界的多字节字符(中文等)会被切碎成乱码。这里攒字节再一次解码, 乱码消失;
         上限 4KB 仅用于错误文本展示, 不影响上传结果 */
      const chunks = []; let got = 0;
      res.on('data', c => { if (got < 4096) { chunks.push(c); got += c.length; } });
      res.on('end', () => {
        const body = Buffer.concat(chunks).toString('utf8');
        if (res.statusCode >= 300) {
          /* 诊断信息随错误一起落盘: 便于比对"签名用的值"与"实际发出的值"是否一致 */
          const d = diag || {};
          reject(new Error('COS 流式上传失败 HTTP ' + res.statusCode + ' ' + body.slice(0, 200)
            + ' || DIAG host=' + hostName
            + ' path=' + pathname
            + ' signedLen=' + size
            + ' realFileLen=' + (d.realLen === undefined ? '?' : d.realLen)
            + ' keyTime=' + (d.keyTime || '?') + '(' + (d.keyTimeSrc || '?') + ')'
            + ' headerList=' + (d.headerList || '?')
            + ' httpString=' + (d.httpString || '?')));
        }
        else resolve();
      });
    });
    let settled = false;
    let rs = null;
    const fail = e => {
      if (!settled) {
        settled = true;
        try { req.destroy(); } catch (_) {}
        try { if (rs) rs.destroy(); } catch (_) {}   /* 同步销毁读流, 避免文件句柄滞留 */
        reject(e);
      }
    };
    req.setTimeout(timeoutMs, () => fail(new Error('COS 流式上传超时(' + timeoutMs + 'ms)')));
    req.on('error', fail);
    rs = fs.createReadStream(absPath);
    rs.on('error', fail);
    rs.pipe(req);
  });
}

/* COS 分片上传: 解决大文件(>100MB)单 PUT 被 STS policy 限制的问题.
   流程: InitMultipartUpload -> UploadPart(每片, 流式) -> CompleteMultipartUpload.
   每步单独签名(签名含 query 参数 + headers) */
async function cosUploadMultipart(cred, absPath, size, contentType, partSize, timeoutMs, diag) {
  const host = cred.bucket_name + '.cos.' + cred.region + '.myqcloud.com';
  const pathname = '/' + cred.cos_key;
  /* keyTime 优先用凭证时间窗, 与 cosUpload 保持一致 */
  const now = Math.floor(Date.now() / 1000);
  const hasCredTime = Number(cred.start_time) > 0 && Number(cred.expired_time) > 0;
  const keyTime = hasCredTime
    ? Number(cred.start_time) + ';' + Number(cred.expired_time)
    : now + ';' + (now + 3600);
  const signKey = crypto.createHmac('sha1', cred.secret_key).update(keyTime).digest('hex');

  /* COS URL 安全编码: 只保留 !~*'(), 其余编码 —— 官方 cosUrlEncode 实现。
     分片 query(partNumber/uploadId) 的值在【请求行】和【签名 httpString/q-url-param-list】必须用同一套编码,
     用 encodeURIComponent 会多编码 !*'() 导致 SignatureDoesNotMatch(分片 PUT 403 根因) */
  const cosUrlEncode = s => encodeURIComponent(String(s)).replace(/[!*'()]/g, c => c);

  /* 签名: method 全小写, queryParams 按 k 排序(签名/请求均按字典序), headers 按 k 排序 */
  const buildAuth = (method, queryParams, headers) => {
    const headerKeys = Object.keys(headers).sort();
    const queryStr = (queryParams || []).map(p => cosUrlEncode(p.k) + '=' + cosUrlEncode(p.v)).join('&');
    const httpString = method.toLowerCase() + '\n' + pathname + '\n' + queryStr + '\n'
      + headerKeys.map(k => k + '=' + cosUrlEncode(headers[k])).join('&') + '\n';
    const stringToSign = 'sha1\n' + keyTime + '\n' + crypto.createHash('sha1').update(httpString).digest('hex') + '\n';
    const signature = crypto.createHmac('sha1', signKey).update(stringToSign).digest('hex');
    const auth = [
      'q-sign-algorithm=sha1',
      'q-ak=' + cred.secret_id,
      'q-sign-time=' + keyTime,
      'q-key-time=' + keyTime,
      'q-header-list=' + headerKeys.join(';'),
      'q-url-param-list=' + (queryParams || []).map(p => p.k).sort().join(';'),
      'q-signature=' + signature
    ].join('&');
    return { auth, httpString, stringToSign };
  };

  /* 通用 https.request: body 可以是 Buffer 或 stream, queryParams 数组
     分片场景(带 partNumber/uploadId query)下, 流式 chunked 传输会导致 COS 服务端解析请求行 query 异常 →
     SignatureDoesNotMatch。统一把流读成定长 Buffer 再发(每片 25MB, 内存安全), 无 chunked, 签名稳定 */
  /* INFO-3: len 形参从未被使用(Buffer.concat 按实际累积字节数), 移除以免误导读 */
  const streamToBuffer = (rs) => new Promise((resolve, reject) => {
    const chunks = []; let got = 0;
    rs.on('data', c => { chunks.push(c); got += c.length; });
    rs.on('end', () => resolve(Buffer.concat(chunks, got)));
    rs.on('error', reject);
  });

  const doReq = async (method, queryParams, headers, bodyOrStream, bodyLen) => {
    const built = buildAuth(method, queryParams, headers);
    const allHeaders = Object.assign({}, headers, {
      'Authorization': built.auth
    });
    if (cred.token) allHeaders['x-cos-security-token'] = cred.token;   /* 防御: 凭证缺 token 时不发送空头 */
    let bodyBuf = null;
    if (bodyOrStream) {
      if (typeof bodyOrStream.pipe === 'function') {
        bodyBuf = await streamToBuffer(bodyOrStream);
        allHeaders['Content-Length'] = String(bodyBuf.length);
      } else {
        bodyBuf = bodyOrStream;
        if (bodyLen != null) allHeaders['Content-Length'] = String(bodyLen);
        else allHeaders['Content-Length'] = String(bodyBuf.length);
      }
    } else if (bodyLen != null) allHeaders['Content-Length'] = String(bodyLen);
    const queryStr = (queryParams || []).map(p => cosUrlEncode(p.k) + '=' + cosUrlEncode(p.v)).join('&');
    return await new Promise((resolve, reject) => {
      const req = https.request({
        hostname: host, port: 443, path: pathname + '?' + queryStr, method: method, headers: allHeaders
      }, res => {
        let body = '';
        res.on('data', c => { if (body.length < 4000) body += c.toString('utf8'); });
        res.on('end', () => {
          if (res.statusCode >= 300) {
            /* 计算客户端 sha1(httpString), 便于和服务器 StringToSign 的 sha1 对比定位: 一致=httpString 对,signKey 错; 不一致=httpString 格式错 */
            const clientSha1 = crypto.createHash('sha1').update(built.httpString).digest('hex');
            const diag = ' [DIAG-COS] httpString=' + JSON.stringify(built.httpString)
              + ' clientSha1=' + clientSha1
              + ' qParamList=' + built.auth.match(/q-url-param-list=([^&]+)/)[1]
              + ' path=' + pathname + '?' + queryStr;
            /* 扩到 600 字符以捕获服务器 StringToSign 完整 40 位 hash */
            reject(new Error('COS ' + method + ' HTTP ' + res.statusCode + ' ' + body.slice(0, 600) + diag));
          } else resolve({ body: body, headers: res.headers });
        });
      });
      let settled = false;
      const fail = e => { if (!settled) { settled = true; try { req.destroy(); } catch (_) {} reject(e); } };
      req.setTimeout(timeoutMs, () => fail(new Error('COS ' + method + ' 超时(' + timeoutMs + 'ms)')));
      req.on('error', fail);
      if (bodyBuf) req.end(bodyBuf);
      else req.end();
    });
  };

  /* 1. Init: POST /<key>?uploads */
  const init = await doReq('POST', [{ k: 'uploads', v: '' }], { 'host': host }, null, 0);
  const uploadIdMatch = init.body.match(/<UploadId>([^<]+)<\/UploadId>/);
  if (!uploadIdMatch) throw new Error('COS 分片初始化失败, 未取到 UploadId: ' + init.body.slice(0, 300));
  const uploadId = uploadIdMatch[1];
  if (diag) { diag.uploadId = uploadId; diag.keyTime = keyTime; diag.keyTimeSrc = hasCredTime ? 'credential' : 'local'; }

  /* 2. Upload Parts: 每片 PUT, 走 fs.createReadStream 的 start/end 切片读, 不读全文件 */
  const parts = [];
  let offset = 0;
  let partNumber = 1;
  while (offset < size) {
    const end = Math.min(offset + partSize, size);
    const len = end - offset;
    const rs = fs.createReadStream(absPath, { start: offset, end: end - 1 });
    const res = await doReq('PUT',
      [{ k: 'partnumber', v: String(partNumber) }, { k: 'uploadid', v: uploadId }],
      { 'host': host, 'content-type': contentType || 'application/octet-stream' },
      rs, len);
    const etag = res.headers.etag || res.headers.ETag;
    if (!etag) throw new Error('COS 分片 ' + partNumber + ' 响应缺 ETag: ' + JSON.stringify(res.headers));
    parts.push({ PartNumber: partNumber, ETag: etag });
    offset = end;
    partNumber++;
  }
  if (diag) { diag.partCount = parts.length; diag.partEtags = parts.map(p => p.PartNumber + '=' + p.ETag).join(','); }

  /* 3. Complete: POST /<key>?uploadId=... body 是 XML */
  const xmlParts = parts.map(p => '<Part><PartNumber>' + p.PartNumber + '</PartNumber><ETag>' + p.ETag + '</ETag></Part>').join('');
  const xmlBody = '<CompleteMultipartUpload>' + xmlParts + '</CompleteMultipartUpload>';
  const xmlBytes = Buffer.byteLength(xmlBody, 'utf8');
  const md5 = crypto.createHash('md5').update(xmlBody).digest('base64');
  const finalRes = await doReq('POST',
    [{ k: 'uploadid', v: uploadId }],
    { 'host': host, 'content-type': 'application/xml', 'content-md5': md5 },
    Buffer.from(xmlBody, 'utf8'), xmlBytes);
  if (/<Error>/i.test(finalRes.body)) throw new Error('COS 分片合并失败: ' + finalRes.body.slice(0, 300));
}

async function cosUpload(cred, data, contentType, absPath, sizeOverride) {
  const size = data ? data.byteLength : sizeOverride;
  if (typeof size !== 'number' || size < 0) throw new Error('cosUpload: 无法确定文件大小');
  const host = cred.bucket_name + '.cos.' + cred.region + '.myqcloud.com';
  const pathname = '/' + cred.cos_key;
  /* keyTime 必须用凭证返回的 start_time;expired_time, 不能本地自算 —— 这是 COS PUT 403 的根因。
     COS 服务端按凭证登记的时间窗校验 SignKey, 自算的窗口与之不符就 AccessDenied。
     官方 skill 流程(knowledge-base/SKILL.md Step 5)明确传入:
       --start-time <cos_credential.start_time> --expired-time <cos_credential.expired_time>
     凭证缺这两个字段时才退回本地时间窗, 且对齐官方默认的 3600s(原先自算的 600s 也偏短) */
  const now = Math.floor(Date.now() / 1000);
  const hasCredTime = Number(cred.start_time) > 0 && Number(cred.expired_time) > 0;
  const keyTime = hasCredTime
    ? Number(cred.start_time) + ';' + Number(cred.expired_time)
    : now + ';' + (now + 3600);

  /* 大文件不签 content-length, 只签 host:
     实测 36 个 ≤68MB 文件签 content-length 全部成功, 而 141MB/178MB 两个全部 403,
     排除了 keyTime/通道/路径/算法后, 唯一系统性差异就是大小 ——
     怀疑服务端对大文件 PUT 的 content-length 校验或 STS policy 有问题。
     让大文件的 content-length 走未签名通道; 小文件保持原样(零回归风险) */
  const signLength = size <= STREAM_THRESHOLD;
  const headers = { 'host': host };
  if (signLength) headers['content-length'] = String(size);
  const sortedKeys = Object.keys(headers).sort();
  const signKey = crypto.createHmac('sha1', cred.secret_key).update(keyTime).digest('hex');
  const httpHeaders = sortedKeys.map(k => k + '=' + encodeURIComponent(headers[k])).join('&');
  const httpString = 'put\n' + pathname + '\n\n' + httpHeaders + '\n';
  const stringToSign = 'sha1\n' + keyTime + '\n' + crypto.createHash('sha1').update(httpString).digest('hex') + '\n';
  const signature = crypto.createHmac('sha1', signKey).update(stringToSign).digest('hex');
  const auth = [
    'q-sign-algorithm=sha1',
    'q-ak=' + cred.secret_id,
    'q-sign-time=' + keyTime,
    'q-key-time=' + keyTime,
    'q-header-list=' + sortedKeys.join(';'),
    'q-url-param-list=',
    'q-signature=' + signature
  ].join('&');

  const url = 'https://' + host + pathname;
  const putHeaders = {
    'Content-Type': contentType || 'application/octet-stream',
    'Authorization': auth
  };
  if (cred.token) putHeaders['x-cos-security-token'] = cred.token;   /* 防御: 凭证缺 token 时不发送空头 */

  /* 大文件走 Node 读流: requestUrl 传 >100MB 级 body 会失败(内存/IPC), 这是 39/41 里那 2 个大 PDF 失败的根因 */
  if (absPath && size > STREAM_THRESHOLD) {
    /* 大文件优先走 COS 分片上传: 把 body 切成 25MB 一片, 每片单独 PUT,
       彻底绕开 STS policy 的 content-length-range 单请求上限(实测约 100MB).
       失败再退回流式/老路径兜底(理论上不再需要, 但保留以便对照诊断) */
    let realLen;
    try { realLen = fs.statSync(absPath).size; } catch (e) { realLen = 'stat失败:' + e.message; }
    const diag = {
      realLen: realLen,
      keyTime: keyTime,
      keyTimeSrc: hasCredTime ? 'credential' : 'local',
      headerList: sortedKeys.join(';'),
      httpString: httpString.replace(/\n/g, '\\n'),
      partSize: PART_SIZE
    };
    try {
      await cosUploadMultipart(cred, absPath, size, contentType, PART_SIZE, streamTimeoutMs(size), diag);
      return;
    } catch (eMul) {
      /* 分片失败 -> 退回旧的流式通道,
         目的: 万一分片不被 STS policy 允许, 仍能拿到对照数据(以及万一成功) */
      let streamErr = null;
      try {
        await cosUploadStream(host, pathname, putHeaders, absPath, size, streamTimeoutMs(size), diag);
        return;
      } catch (eStr) { streamErr = eStr; }

      /* INFO-04 修复: 原实现此时 readFileSync 整文件读入内存做 requestUrl 回退,
         >100MB 文件可达数百 MB 内存峰值且大概率仍失败 —— 移除该回退, 直接报错 */
      throw new Error('[multipart]' + (eMul.message || eMul)
        + ' || [stream]' + (streamErr.message || streamErr)
        + ' || 大文件上传失败(分片与流式均未成功), 已停止 requestUrl 整文件回退以免内存溢出');
    }
  }
  if (!data) throw new Error('cosUpload: 小文件路径缺少 data');

  const resp = await withTimeout(requestUrl({
    url: url,
    method: 'PUT',
    headers: putHeaders,
    body: data
  }), 'COS 上传');
  if (resp.status >= 300) throw new Error('COS 上传失败 HTTP ' + resp.status + ' ' + redactText(String(resp.text || '').slice(0, 200)));
}

/* ---------- IMA OpenAPI client ---------- */

class ImaApi {
  constructor(clientId, apiKey, version) {
    this.clientId = clientId;
    this.apiKey = apiKey;
    this.version = version || '0.0.0';
  }
  async post(path, body) {
    const resp = await withTimeout(requestUrl({
      url: BASE + path,
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'ima-openapi-clientid': this.clientId,
        'ima-openapi-apikey': this.apiKey,
        /* INFO-02: 版本指纹不再硬编码 0.6.0, 跟随 manifest 版本 */
        'ima-openapi-ctx': 'skill_version=tencent-ima-sync/' + this.version
      },
      body: JSON.stringify(body || {})
    }), path);
    let j;
    try { j = JSON.parse(resp.text); }
    catch (e) { throw new Error(path + ' 返回非 JSON: ' + redactText(String(resp.text).slice(0, 120))); }
    if (typeof j.code === 'number' && j.code !== 0) throw new Error('code=' + j.code + ' ' + redactText(j.msg || ''));
    return j.data || {};
  }
  testConnection() { return this.listAddableKBs(); }
  /* 笔记正文: fmt2 = JSON 节点树, 双链身份 (docId) 只在这个格式里存在 */
  async getDocContent(noteId, format) {
    const d = await this.post('/openapi/note/v1/get_doc_content', {
      note_id: String(noteId),
      target_content_format: format == null ? 2 : format
    });
    return d.content || '';
  }
  /* 拉取方向: 递归列出知识库全部条目 (文件夹下钻 + 游标分页, 最多 2000 条)。
     IMA 的 get_knowledge_list 是分层返回: 根目录只给顶层条目, 文件夹(media_type=99)
     内部内容必须带 folder_id 再次请求 —— 旧版只拉根目录, 文件夹里的文件永远拉不到。
     文件夹本身不进结果, 但其相对路径记入 folderPath, 拉取侧按目录结构落地 */
  async listKnowledge(kbId) {
    const list = [];
    const visited = new Set();   /* 文件夹去重, 防御服务端异常数据成环 */
    const MAX_DEPTH = 8;
    const MAX_ENTRIES = 2000;
    const self = this;
    const walk = async (folderId, folderPath, depth) => {
      if (depth > MAX_DEPTH || list.length >= MAX_ENTRIES) return;
      const subFolders = [];
      let cursor = '';
      for (let i = 0; i < 40; i++) {
        /* N-6: 已达条目上限则停止翻页 —— 内层 for-of 的 break 只跳出本页条目循环,
           外层分页循环不感知, 会继续多发最多 39 次无效请求 */
        if (list.length >= MAX_ENTRIES) break;
        const body = { knowledge_base_id: kbId, cursor: cursor, limit: 50 };
        if (folderId) body.folder_id = folderId;
        const d = await self.post('/openapi/wiki/v1/get_knowledge_list', body);
        const infos = d.knowledge_list || [];
        for (const x of infos) {
          if (list.length >= MAX_ENTRIES) break;
          if (x.media_type === 99) {
            if (x.media_id && !visited.has(x.media_id)) {
              visited.add(x.media_id);
              subFolders.push({ id: x.media_id, path: folderPath ? folderPath + '/' + x.title : x.title });
            }
            continue;
          }
          list.push({ mediaId: x.media_id, title: x.title, mediaType: x.media_type, folderPath: folderPath || '' });
        }
        if (d.is_end || !d.next_cursor || infos.length === 0) break;
        cursor = d.next_cursor;
      }
      for (const f of subFolders) await walk(f.id, f.path, depth + 1);
    };
    await walk('', '', 0);
    return list;
  }
  /* 拉取方向: 取原文下载链接 (签名 URL + 专用 headers) */
  getMediaInfo(mediaId) {
    return this.post('/openapi/wiki/v1/get_media_info', { media_id: mediaId });
  }
  async listAddableKBs() {
    const list = [];
    let cursor = '';
    for (let i = 0; i < 10; i++) {
      const d = await this.post('/openapi/wiki/v1/get_addable_knowledge_base_list', { cursor: cursor, limit: 50 });
      const infos = d.addable_knowledge_base_list || [];
      infos.forEach(x => list.push({ id: x.id, name: x.name, count: x.content_count }));
      if (d.is_end || !d.next_cursor || infos.length === 0) break;
      cursor = d.next_cursor;
    }
    return list;
  }
  /* 检查同名, 返回 {name: is_repeated} 映射 (media_type 按每个名字的扩展名自动判定) */
  async checkRepeatedNames(kbId, folderId, names) {
    const d = await this.post('/openapi/wiki/v1/check_repeated_names', {
      knowledge_base_id: kbId,
      folder_id: folderId || undefined,
      params: names.map(n => {
        const info = fileTypeInfo(n);
        return { name: n, media_type: info ? info.media_type : MEDIA_TYPE_MD };
      })
    });
    const map = {};
    (d.results || []).forEach(r => { map[r.name] = !!r.is_repeated; });
    return map;
  }
  createMedia(kbId, fileName, size, contentType, fileExt) {
    return this.post('/openapi/wiki/v1/create_media', {
      knowledge_base_id: kbId,
      file_name: fileName,
      file_size: size,
      content_type: contentType,
      file_ext: fileExt
    });
  }
  /* add_knowledge 未封装成独立方法: 它需要 create_media 返回的 cos_key, 完整上传链见 uploadToKB */
}

/* add_knowledge 需要 cos_key, 但它在 create_media 返回的凭证里, 单独封装完整上传链 (类型按文件名自动判定) */
async function uploadToKB(api, kbId, folderId, fileName, data, title, absPath, sizeOverride) {
  const info = fileTypeInfo(fileName) || EXT_MAP.md;
  const size = data ? data.byteLength : sizeOverride;
  if (typeof size !== 'number') throw new Error('uploadToKB: 缺少文件大小');
  const d = await api.createMedia(kbId, fileName, size, info.content_type, (fileName.match(/\.([a-z0-9]+)$/i) || ['', 'md'])[1].toLowerCase());
  const mediaId = d.media_id;
  const cred = d.cos_credential || d;
  /* VULN-01 修复: 异常消息只输出脱敏后的字段摘要, 不再把 cos_credential 的 secret_key/token 序列化出去 */
  if (!mediaId || !cred.cos_key) throw new Error('create_media 返回缺字段: ' + JSON.stringify(redactCred(d)).slice(0, 200));
  await cosUpload(cred, data, info.content_type, absPath, size);
  const r = await api.post('/openapi/wiki/v1/add_knowledge', {
    knowledge_base_id: kbId,
    folder_id: folderId || undefined,
    media_type: info.media_type,
    media_id: mediaId,
    title: title,
    file_info: {
      cos_key: cred.cos_key,
      file_name: fileName,
      file_size: size,
      last_modify_time: Math.floor(Date.now() / 1000)
    }
  });
  return r.media_id || mediaId;
}

/* ---------- 状态栏面板: 手动上传按钮 + 进度条 (容器由 addStatusBarItem 提供) ---------- */

class StatusPanel {
  /* onProgress(phase, item): 进度心跳回调, 转发给插件记录运行态(供运行中提示与看门狗使用) */
  constructor(container, onSync, onProgress) {
    this.hideTimer = null;
    this.onProgress = typeof onProgress === 'function' ? onProgress : null;

    this.root = container.createEl('div');
    this.root.style.cssText =
      'display:inline-flex;align-items:center;gap:6px;max-width:300px;' +
      'font-family:var(--font-interface);font-size:11px;line-height:1.2;' +
      'color:var(--text-normal);';

    this.btn = this.root.createEl('button', { text: '杨 ⇅' });
    this.btn.style.cssText =
      'flex:0 0 auto;padding:2px 7px;cursor:pointer;font-size:11px;' +
      'border:1px solid var(--background-modifier-border);border-radius:4px;' +
      'background:var(--interactive-normal);color:var(--text-normal);';
    this.btn.setAttribute('aria-label', '杨宇轩：知识库同步（点击按同步规则排列顺序依次执行）');
    this.btn.onclick = () => { if (!this.btn.disabled) onSync(); };

    this.body = this.root.createEl('div');
    this.body.style.cssText = 'flex:1 1 auto;min-width:0;display:none;align-items:center;gap:6px;';

    this.bar = this.body.createEl('div');
    this.bar.style.cssText =
      'flex:0 0 auto;width:56px;height:4px;border-radius:2px;overflow:hidden;' +
      'background:var(--background-modifier-border);';

    this.fill = this.bar.createEl('div');
    this.fill.style.cssText = 'height:100%;width:0%;background:var(--interactive-accent);transition:width .2s;';

    this.infoEl = this.body.createEl('div');
    this.infoEl.style.cssText = 'opacity:.85;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;';
  }

  start(total, label) {
    if (this.onProgress) this.onProgress(label || '同步中', '');
    if (this.hideTimer) { clearTimeout(this.hideTimer); this.hideTimer = null; }
    this.btn.setText(label || '同步中');
    this.btn.disabled = true;
    this.btn.style.opacity = '.55';
    this.btn.style.cursor = 'default';
    this.body.style.display = '';
    this.fill.style.background = 'var(--interactive-accent)';
    this.update(0, total, '');
  }

  update(done, total, name) {
    if (this.onProgress) this.onProgress('', done + '/' + total + (name ? ' ' + name : ''));
    const pct = total > 0 ? Math.min(100, Math.round((done / total) * 100)) : 0;
    this.fill.style.width = pct + '%';
    this.infoEl.setText(done + '/' + total + ' ' + pct + '%' + (name ? ' · ' + name : ''));
  }

  finish(text, isError) {
    this.btn.setText('杨 ⇅');
    this.btn.disabled = false;
    this.btn.style.opacity = '';
    this.btn.style.cursor = 'pointer';
    this.fill.style.width = '100%';
    this.fill.style.background = isError ? 'var(--color-red)' : 'var(--color-green)';
    this.infoEl.setText((isError ? '✗ ' : '✓ ') + text);
    if (this.hideTimer) clearTimeout(this.hideTimer);
    this.hideTimer = setTimeout(() => this.idle(), 6000);
  }

  idle() {
    this.body.style.display = 'none';
    this.fill.style.width = '0%';
    this.fill.style.background = 'var(--interactive-accent)';
  }

  destroy() {
    if (this.hideTimer) clearTimeout(this.hideTimer);
    if (this.root) this.root.remove();
  }
}

/* ---------- main plugin ---------- */

class ImaPushPlugin extends Plugin {
  async onload() {
    /* 版本标记: 插件 main.js 不热重载, 改完必须关/开插件或重启 OB 才生效。
       在控制台(Ctrl+Shift+I)看到这行即证明跑的是新代码 */
    console.log('[ima-sync] loaded v' + this.pluginVersion() + ' (refactor: 脱敏/哈希/目录数组/超时清理/锁/批量保存/行级定时凭据检查/冗余收敛 runPush-runPull-路径谓词-preHash-迁移清旧字段/运行看门狗-强制解锁-本地IO超时)');
    this.settings = Object.assign({}, DEFAULT_SETTINGS, await this.loadData());
    this.migrateRules();
    /* 运行态 (2026-10-02): running = 有任务持锁; 其余四项供「运行中提示」与看门狗读取 */
    this.running = false;
    this.runStartedAt = 0;   /* 本轮任务开始时刻(ms), 0 = 无任务 */
    this.runPhase = '';      /* 当前阶段: 比对中 / 上传中 / 拉取中 ... */
    this.runItem = '';       /* 当前条目: 12/31 xxx.pdf */
    this.runLastBeat = 0;    /* 最近一次进度心跳(ms) */
    this._stallWarned = false;
    this._gitWarned = false;
    this.api = new ImaApi(this.settings.clientId, this.settings.apiKey, this.pluginVersion());

    /* 启动续期: 会话存在就后台续一次, 过期只提示一次; 不阻塞插件加载 */
    if (this.settings.imaSession) {
      this.ensureImaSession().catch((e) => {
        if (e && (e.code === 'SESSION_EXPIRED' || e.code === 'NO_SESSION'))
          new Notice('IMA 登录已过期，请到设置里重新扫码');
      });
    }

    /* 状态栏(右下角)面板: [杨宇轩 ↑↓] 单按钮 + 进度条, 点击双向同步 */
    const statusItem = this.addStatusBarItem();
    statusItem.style.marginLeft = 'auto';   /* 推到状态栏右侧 */
    statusItem.style.display = 'flex';
    statusItem.style.alignItems = 'center';
    this.panel = new StatusPanel(statusItem, () => this.syncAll(), (phase, item) => this.noteProgress(phase, item));

    /* 唯一竖栏图标: 同样触发双向同步, 与右下角按钮等价; 图标内容替换为「杨」字 */
    const _rib = this.addRibbonIcon('database', '杨宇轩：知识库同步', () => this.syncAll());
    _rib.empty();
    _rib.style.cssText += 'display:flex;align-items:center;justify-content:center;';
    const _ribTxt = _rib.createEl('span', { text: '杨' });
    _ribTxt.style.cssText = 'font-size:16px;font-weight:700;line-height:1;color:var(--text-normal);';

    this.addCommand({
      id: 'push-all',
      name: 'Push now（按同步规则上传到知识库）',
      callback: () => this.pushAll(false)
    });
    this.addCommand({
      id: 'push-current',
      name: 'Push current note（上传当前笔记）',
      callback: () => this.pushCurrent()
    });
    this.addCommand({
      id: 'push-all-force',
      name: 'Force re-push all（忽略本地记录，全部重新上传）',
      callback: () => this.pushAll(true)
    });
    this.addCommand({
      id: 'pull-from-ima',
      name: 'Pull from IMA（拉取知识库笔记到本地）',
      callback: () => this.pullAll()
    });
    this.addCommand({
      id: 'sync-two-way',
      name: 'Sync（双向同步：按同步规则排列顺序依次执行）',
      callback: () => this.syncAll()
    });
    /* 2026-10-02: 运行锁卡死时的唯一出口 —— 任务卡在无超时的本地 I/O 上时界面不会自己恢复 */
    this.addCommand({
      id: 'force-unlock',
      name: 'Force unlock（强制解锁：上一次任务一直提示未结束时用）',
      callback: () => { void this.forceUnlock('手动'); }
    });

    this.addSettingTab(new ImaPushSettingTab(this.app, this));

    /* 定时同步 (v0.6.0): 每分钟检查一次是否到达设定时刻 */
    this.setupTimers();
    /* 运行看门狗 (2026-10-02): 每分钟检查运行中的任务是否已无进展 */
    this.setupRunWatchdog();
  }

  onunload() {
    if (this.panel) this.panel.destroy();
  }

  pluginVersion() {
    return (this.manifest && this.manifest.version) || '0.0.0';
  }

  /* ---------- 运行态与看门狗 (2026-10-02) ----------
     running 是互斥锁: 一次触发(双向同步/上传/拉取/定时)从开始到汇总结束一直持有, 期间再点会被拦下。
     拦截本身是预期行为, 但必须能区分"还在跑"与"卡死了" —— 因此记录开始时刻/阶段/心跳,
     并提供看门狗(无活动告警 + 超长时间自动解锁)与命令面板「强制解锁」。 */

  /* 取锁: tag 进提示文案(如"双向同步") */
  beginRun(tag) {
    this.running = true;
    this.runStartedAt = Date.now();
    this.runPhase = tag || '同步';
    this.runItem = '';
    this.runLastBeat = Date.now();
    this._stallWarned = false;
  }

  /* 放锁: 幂等, 重复调用不会清掉新一轮的状态 */
  endRun() {
    if (!this.running) return;
    this.running = false;
    this.runStartedAt = 0;
    this.runPhase = '';
    this.runItem = '';
    this.runLastBeat = 0;
    this._stallWarned = false;
  }

  /* 进度心跳: 由面板 start/update 转发; phase 为空表示只刷新条目与心跳 */
  noteProgress(phase, item) {
    if (!this.running) return;
    if (phase) this.runPhase = phase;
    if (item) this.runItem = item;
    this.runLastBeat = Date.now();
  }

  /* 本轮已运行时长, 人读格式 */
  runElapsed() {
    if (!this.running) return '0 秒';
    const s = Math.round(Math.max(0, Date.now() - this.runStartedAt) / 1000);
    if (s < 60) return s + ' 秒';
    return Math.floor(s / 60) + ' 分 ' + (s % 60) + ' 秒';
  }

  /* 最近一次活动的距今毫秒: 进度心跳与网络活动取较新者 */
  runIdleMs() {
    const last = Math.max(this.runLastBeat || 0, lastNetActivity || 0, this.runStartedAt || 0);
    return Math.max(0, Date.now() - last);
  }

  /* 运行中拦截统一提示: 带上已运行时长与当前阶段, 便于分辨"正常在跑"与"卡住了" */
  busyNotice() {
    /* 用户再次触发时顺手做一次卡死判定: 已超过自动释放阈值且无活动,
       直接释放并让用户重试, 不必去命令面板找 Force unlock。 */
    if (this.running && this.runIdleMs() >= RUN_STALL_AUTO_MS) {
      void this.forceUnlock('自动: 无活动超过 ' + Math.round(RUN_STALL_AUTO_MS / 60000) + ' 分钟');
      return;
    }
    const where = [this.runPhase, this.runItem].filter(Boolean).join(' ');
    new Notice('知识库同步：上一次任务还没结束（已运行 ' + this.runElapsed()
      + (where ? '，当前：' + where : '') + '）。请等右下角汇总提示；若长时间无变化，'
      + '看门狗会在 ' + Math.round(RUN_STALL_AUTO_MS / 60000) + ' 分钟无活动后自动释放运行锁', 8000);
  }

  /* 强制释放运行锁: 卡死时的唯一出口; 已落盘数据与已下载文件不受影响 */
  async forceUnlock(reason) {
    if (!this.running) { new Notice('知识库同步：运行锁当前是空闲的，无需解锁'); return false; }
    const startedAt = this.runStartedAt || Date.now();
    const stage = [this.runPhase, this.runItem].filter(Boolean).join(' ') || '未知';
    const idleMs = this.runIdleMs();
    this.endRun();
    this.panel.idle();
    /* 留证: 卡死原因事后无从追查, 落一条记录进 data.json 的 lastWatchdog */
    this.settings.lastWatchdog = {
      at: Date.now(),
      reason: reason || '手动',
      ranMs: Date.now() - startedAt,
      idleMs: idleMs,
      stage: stage
    };
    console.warn('[ima-push] 运行锁已强制释放: 原因=' + (reason || '手动')
      + ' 已运行=' + Math.round((Date.now() - startedAt) / 1000) + 's'
      + ' 无活动=' + Math.round(idleMs / 1000) + 's 阶段=' + stage);
    try { await this.saveSettings(); } catch (e) { console.error('[ima-push] 看门狗记录保存失败', e); }
    new Notice('知识库同步：已强制释放运行锁（原任务若仍在后台跑，其收尾不会再影响面板）', 6000);
    return true;
  }

  /* 运行看门狗: 每分钟一次; 无活动超 WARN 提示, 超 AUTO 判定卡死并自动解锁 */
  checkRunWatchdog() {
    if (!this.running) return;
    const idleMs = this.runIdleMs();
    const mins = Math.round(idleMs / 60000);
    const where = [this.runPhase, this.runItem].filter(Boolean).join(' ') || '未知';
    if (idleMs >= RUN_STALL_AUTO_MS) {
      console.warn('[ima-push] 运行看门狗: ' + mins + ' 分钟无任何活动, 判定任务卡死');
      void this.forceUnlock('看门狗: ' + mins + ' 分钟无活动');
      return;
    }
    if (idleMs >= RUN_STALL_WARN_MS && !this._stallWarned) {
      this._stallWarned = true;
      console.warn('[ima-push] 运行看门狗: 已 ' + mins + ' 分钟无进展, 阶段=' + where);
      new Notice('知识库同步：任务已 ' + mins + ' 分钟没有进展（当前：' + where
        + '）。看门狗会在 ' + Math.round(RUN_STALL_AUTO_MS / 60000) + ' 分钟无活动后自动释放运行锁', 10000);
    }
  }

  setupRunWatchdog() {
    this.registerInterval(window.setInterval(() => this.checkRunWatchdog(), 60 * 1000));
  }

  /* ---------- 定时同步 (v0.6.0) ---------- */
  /* 每分钟轮询: 到点且当天未跑过 -> 触发。registerInterval 保证插件卸载时自动清理定时器 */
  setupTimers() {
    const tick = () => { void this.checkTimers(); };
    this.registerInterval(window.setInterval(tick, 60 * 1000));
    const _t0 = window.setTimeout(tick, 5000);   /* 启动 5 秒后先查一次, 不必等满一分钟 */
    this.register(() => window.clearTimeout(_t0));   /* 注册进插件生命周期, 卸载时清理, 防止卸载后触发回调 */
  }

  /* 今日日期键 YYYY-MM-DD */
  todayKey() {
    const d = new Date();
    const p = n => String(n).padStart(2, '0');
    return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate());
  }

  /* 校验并归一化 HH:MM, 非法返回 null */
  normTime(v) {
    const m = String(v || '').trim().match(/^(\d{1,2}):(\d{2})$/);
    if (!m) return null;
    const h = parseInt(m[1], 10);
    const mi = parseInt(m[2], 10);
    if (h < 0 || h > 23 || mi < 0 || mi > 59) return null;
    const p = n => String(n).padStart(2, '0');
    return p(h) + ':' + p(mi);
  }

  async checkTimers() {
    const now = new Date();
    const p = n => String(n).padStart(2, '0');
    const hhmm = p(now.getHours()) + ':' + p(now.getMinutes());
    const today = this.todayKey();
    /* 规则表行级定时优先: 存在带时刻的规则行时, 旧的全局定时推送/拉取不再执行 */
    if (await this.runRuleTimers(today, hhmm)) return;
    const jobs = [
      { key: 'timerPush', label: '推送', run: b => this.pushAll(false, b) },
      { key: 'timerPull', label: '拉取', run: b => this.pullAll(b) }
    ];
    /* 先筛出这一 tick 真正要跑的作业, 让它们共用一个批次号 (一次触发 = 汇总里一行) */
    const due = [];
    for (const job of jobs) {
      const cfg = this.settings[job.key];
      if (!cfg || !cfg.enabled) continue;
      const t = this.normTime(cfg.time);
      if (!t || hhmm < t) continue;                     /* 时刻未到或格式非法; 到点/晚点均触发, 规避后台节流漏跑 */
      if (cfg.lastDate === today) continue;             /* 当天已跑过 */
      if (this.running) {                               /* 上一次任务还在跑, 本次让位 */
        console.log('[ima-push] 定时' + job.label + '跳过: 上一次任务仍在运行');
        continue;
      }
      due.push({ job, cfg, t });
    }
    if (!due.length) return;
    const batch = this.newBatchId();
    for (const d of due) {
      d.cfg.lastDate = today;                           /* 先落盘再执行, 防止崩溃后重复触发 */
      try { await this.saveSettings(); } catch (e) { console.error('[ima-push] 定时状态保存失败', e); }
      new Notice('知识库同步：定时' + d.job.label + '触发（' + d.t + '）');
      await d.job.run(batch);
    }
  }

  async saveSettings() {
    try {
      await vaultIO(this.saveData(this.settings), '保存设置');
    } catch (e) {
      /* 失败必须可见: 设置页 onChange 是异步回调, 只抛错的话用户只会看到"改了没生效" */
      console.error('[ima-push] 保存设置失败', redactText(safeErrMsg(e)));
      new Notice('知识库同步：设置保存失败（' + safeErrMsg(e) + '）', 6000);
      throw e;
    }
    this._pushTargets = null;   /* INFO-1: 规则可能已改动, 失效推送目标缓存, 下轮重建 */
    this.api = new ImaApi(this.settings.clientId, this.settings.apiKey, this.pluginVersion());
    /* VULN-02 低成本方案: 检测 vault 是否在 git 仓库中, 提醒密钥随仓库外泄的风险 */
    if (this.settings.apiKey && !this._gitWarned) {
      this._gitWarned = true;
      this.warnGitExposure();
    }
  }

  getVaultBasePath() {
    try {
      const ad = this.app.vault.adapter;
      if (ad && typeof ad.getBasePath === 'function') return ad.getBasePath();
    } catch (e) { /* 忽略 */ }
    return null;
  }

  warnGitExposure() {
    try {
      const base = this.getVaultBasePath();
      if (base && fs.existsSync(nodePath.join(base, '.git'))) {
        new Notice('提示：检测到 vault 位于 git 仓库中。API Key 明文保存在 data.json，建议将 .obsidian/plugins/tencent-ima-sync/data.json 加入 .gitignore 后再提交', 8000);
      }
    } catch (e) { /* 提示失败不影响主流程 */ }
  }

  getWhitelist() { return parseWhitelist(this.settings.whitelist); }

  inWhitelist(path) {
    const list = this.getWhitelist();
    if (!list.length) return false;
    return list.some(dir => path === dir + '.md' || path.startsWith(dir + '/'));
  }

  /* 旧配置(白名单/v0.6.2映射表/拉取多选/两套定时) -> 统一规则表 dirMappings, 仅旧数据首次加载时执行一次 */
  migrateRules() {
    const s = this.settings;
    const cur = Array.isArray(s.dirMappings) ? s.dirMappings : [];
    /* 已全部是新格式(有 direction 字段且无旧 src 字段) -> 不迁移 */
    if (cur.length && cur.every(m => m && !m.src && typeof m.direction === 'string')) return;
    const rules = [];
    /* ① v0.6.2 目录→知识库映射行: 每条 → 一行, 继承旧的全局定时推送时刻 */
    const pushTime = (s.timerPush && s.timerPush.enabled) ? (s.timerPush.time || '') : '';
    cur.forEach(m => {
      const d = normDir(m.src);
      if (d && m.kbId) {
        const r = { dirs: [d], dir: d, kbId: m.kbId, kbName: m.kbName || '', direction: 'push', time: pushTime, timerDone: '' };
        rules.push(r);
      }
    });
    /* ② 白名单里没有映射覆盖的目录 → 归到默认兜底库一行(定时同样继承) */
    const wl = this.getWhitelist();
    const mapped = rules.map(r => r.dir);
    const wlUncovered = wl.filter(d => !mapped.some(md => d === md || d.startsWith(md + '/')));
    if (wlUncovered.length && s.targetKbId)
      rules.push({ dirs: wlUncovered.slice(), dir: wlUncovered.join(','), kbId: s.targetKbId, kbName: s.targetKbName || '', direction: 'push', time: pushTime, timerDone: '' });
    /* ③ 拉取: pullKbList 多库 + pullDir → 合并成一行 ← (发起方多选、接收方单选) */
    const pullTime = (s.timerPull && s.timerPull.enabled) ? (s.timerPull.time || '') : '';
    const pullKbs = this.getPullKbs();
    if (pullKbs.length) {
      const pd = normDir(s.pullDir);
      const r = { dirs: pd ? [pd] : [], dir: pd, kbId: '', kbName: '', kbIds: [], kbNames: [], direction: 'pull', time: pullTime, timerDone: '' };
      this.setRuleKbs(r, pullKbs, false);
      rules.push(r);
    }
    /* 统一补齐 kbIds/kbNames: 上传行只留第一个(接收方单选), 拉取行保留全部(发起方多选) */
    rules.forEach(r => this.setRuleKbs(r, this.ruleKbs(r), r.direction !== 'pull'));
    if (rules.length) {
      s.dirMappings = rules;
      /* 旧全局定时已折算进行内时间, 必须关掉, 否则清空行内时间后旧定时会"复活"且无 UI 可关 */
      if (s.timerPush) s.timerPush.enabled = false;
      if (s.timerPull) s.timerPull.enabled = false;
      /* 冗余收敛(兼容链): 旧字段已全部折算进规则表, 迁移完成后清空 ——
         data.json 瘦身, 并关闭"旧白名单/旧拉取配置/旧定时"这些已被规则表取代的隐藏读取路径 */
      s.whitelist = '';
      s.pullKbId = '';
      s.pullKbName = '';
      s.pullKbList = [];
      s.pullDir = '';
      if (s.timerPush) { s.timerPush.time = ''; s.timerPush.lastDate = ''; }
      if (s.timerPull) { s.timerPull.time = ''; s.timerPull.lastDate = ''; }
      this.saveSettings().catch(e => console.error('[ima-sync] 迁移配置保存失败', e));
      new Notice('IMA 同步：已将旧配置自动迁移为 ' + rules.length + ' 条同步规则（上传/拉取设置已合并为一张规则表）');
    }
  }

  /* 规则表: [{dirs:[], dir, kbId, kbName, kbIds, kbNames, direction:'push'|'pull', time:'HH:MM'|'', timerDone:'YYYY-MM-DD'}]
     方向决定谁是发起方: → 发起方=目录(可多选)/接收方=知识库(单选); ← 发起方=知识库(可多选)/接收方=目录(单选) */
  getRules() { return Array.isArray(this.settings.dirMappings) ? this.settings.dirMappings : []; }
  pushRules() { return this.getRules().filter(r => r && r.kbId && r.direction !== 'pull' && this.ruleDirs(r).length); }
  pullRules() { return this.getRules().filter(r => r && r.direction === 'pull' && this.ruleKbs(r).length); }

  /* VULN-04 修复: 目录读取优先数组 dirs, 旧数据(dir 逗号串)回落拆分。
     含逗号的真实目录名在新写入路径下不再歧义 */
  ruleDirs(r) {
    if (!r) return [];
    const raw = Array.isArray(r.dirs) ? r.dirs : [];
    if (raw.length) return raw.map(normDir).filter(Boolean);
    return String(r.dir || '').split(',').map(normDir).filter(Boolean);
  }

  /* VULN-04 修复: 目录写入统一走数组 dirs(去重保序), dir 逗号串同步维护仅为旧读路径兼容 */
  setRuleDirs(r, list) {
    const arr = (list || []).map(normDir).filter(Boolean);
    const seen = new Set();
    const uniq = [];
    arr.forEach(d => { if (!seen.has(d)) { seen.add(d); uniq.push(d); } });
    r.dirs = uniq;
    r.dir = uniq.join(',');
  }

  /* R-05: 路径-目录前缀匹配谓词 (原 5 处复制, 收敛后单点维护) */
  pathInDirs(path, dirs) {
    return dirs.some(d => path === d + '.md' || path.startsWith(d + '/'));
  }

  /* R-05: 推送范围判断 —— 旧白名单(兼容) 或 任一 push 规则目录。
     pushFile/pushCurrent 的调用方已按规则过滤, 此处为防御性校验(纵深防御), 非必要业务逻辑 */
  inPushScope(path) {
    /* INFO-1: 同样走 pushTargets() 缓存, 不再每个文件重建规则数组 */
    return this.inWhitelist(path) || this.pushTargets().some(t => this.pathInDirs(path, t.dirs));
  }

  /* 规则行的知识库集合: 优先多选数组 kbIds/kbNames, 回落单值 kbId/kbName(旧数据 & 上传行) */
  ruleKbs(r) {
    if (!r) return [];
    const ids = Array.isArray(r.kbIds) ? r.kbIds.filter(Boolean) : [];
    const names = Array.isArray(r.kbNames) ? r.kbNames : [];
    if (ids.length) return ids.map((id, i) => ({ id, name: names[i] || id }));
    return r.kbId ? [{ id: r.kbId, name: r.kbName || r.kbId }] : [];
  }
  /* 写回知识库集合(keep-one: 上传行只保留第一个, 因为接收方只能单选) */
  setRuleKbs(r, list, keepOne) {
    const arr = (list || []).filter(k => k && k.id);
    const use = keepOne ? arr.slice(0, 1) : arr;
    r.kbIds = use.map(k => k.id);
    r.kbNames = use.map(k => k.name || k.id);
    r.kbId = use.length ? use[0].id : '';
    r.kbName = use.length ? (use[0].name || use[0].id) : '';
  }

  /* INFO-1: 整轮推送复用 —— 原实现在逐文件循环里反复 pushRules() 重建数组, 并对每条规则再 ruleDirs() 拆串,
     复杂度 O(文件数×规则数)(当前规模无感, 规则多了白白浪费)。这里一次构建 {dirs,kbId,kbName} 缓存整轮复用;
     缓存随 saveSettings() 与 runPush 结束失效, 保证用户改规则后下次即生效 */
  pushTargets() {
    if (!this._pushTargets) {
      this._pushTargets = this.pushRules().map(r => ({
        dirs: this.ruleDirs(r),
        kbId: r.kbId,
        kbName: r.kbName,
        error: (this._kbRuleResolution && this._kbRuleResolution.get(r) && this._kbRuleResolution.get(r).error) || ''
      }));
    }
    return this._pushTargets;
  }

  /* 解析某文件应上传到的目标知识库: 只认规则表(push 行, 目录前缀命中)。
     业务隐患②: 原实现未命中时静默回落 settings.targetKbId —— 该字段无 UI 入口(2026-09-11 已移除设置项),
     属"静默生效且用户不可控"。现移除兜底: 未命中规则即无目标(该文件不上传), 行为显式。 */
  resolvePushKb(filePath) {
    for (const t of this.pushTargets()) {
      if (this.pathInDirs(filePath, t.dirs)) return { kbId: t.kbId, kbName: t.kbName, error: t.error || '' };
    }
    return { kbId: '', kbName: '', error: '' };
  }

  /* ---------- 4I: 知识库 id 路由归一 ----------
     同一份库名在两套认证通道下可能是两套 id: 扫码会话用纯数字 id, OpenAPI 用 ima_kb_ 前缀。
     规则/设置页/推送/挂库必须只认当前通道的 id; 旧 id 只允许按库名唯一匹配迁移一次。 */
  kbRouteLabel(route) {
    if (route === 'session') return '扫码会话';
    if (route === 'openapi') return 'OpenAPI';
    return '当前登录通道';
  }

  async listRouteKbs(opts) {
    const route = this.authRoute();
    if (route === 'session') return await this.listSessionKbs(opts);
    if (route === 'openapi') return await this.api.listAddableKBs();
    return [];
  }

  /* 设置页只从这里取列表: 会话优先时绝不先请求 OpenAPI, 避免同名双 id 混进下拉框 */
  async loadKbListForRoute(opts) {
    const route = this.authRoute();
    if (route === 'none') {
      const gate = this.authGate('syncAll');
      const e = new Error(gate.message);
      e.code = 'NO_AUTH';
      throw e;
    }
    const list = await this.listRouteKbs(opts);
    return { route: route, list: Array.isArray(list) ? list : [] };
  }

  matchKbInRoute(kb, list, route) {
    const id = String((kb && kb.id) || '');
    const name = String((kb && kb.name) || '');
    const arr = Array.isArray(list) ? list : [];
    const byId = arr.find((k) => String(k.id) === id);
    if (byId) return { id: String(byId.id), name: byId.name || String(byId.id), matchedBy: 'id', error: '' };
    /* id 不在当前通道列表时只按名称唯一匹配; 同名多个不猜, 交回用户重新选 */
    if (name) {
      const same = arr.filter((k) => (k.name || '') === name);
      if (same.length === 1)
        return { id: String(same[0].id), name: same[0].name || name, matchedBy: 'name', error: '' };
      if (same.length > 1)
        return {
          id: '', name: name, matchedBy: '',
          error: '同名知识库「' + name + '」在当前' + this.kbRouteLabel(route) + '中有 ' + same.length + ' 个，无法自动归一，请重新选择目标库'
        };
    }
    return {
      id: '', name: name, matchedBy: '',
      error: '知识库「' + (name || id || '未命名') + '」不在当前' + this.kbRouteLabel(route) + '列表中，请重新选择目标库'
    };
  }

  kbRuleFingerprint(r) {
    return JSON.stringify([r.kbId || '', r.kbName || '', r.kbIds || [], r.kbNames || []]);
  }

  /* 读取/推送前调用一次: 把每条规则的 kbId/kbIds 改写成当前通道 id。
     名称唯一匹配才改; 匹配不到保留旧 id 并记错误, 推送时按文件报错, 不静默换库。 */
  async normalizeKbRouting(opts) {
    const o = opts || {};
    if (!o.force && this._kbRoutingReady && this._kbRouteState)
      return { route: this._kbRouteState.route, list: this._kbRouteState.list, changed: false, resolution: this._kbRuleResolution };
    const route = o.route || this.authRoute();
    if (route === 'none') {
      this._kbRouteState = { route: route, list: [] };
      this._kbRoutingReady = true;
      this._kbRuleResolution = new Map();
      return { route: route, list: [], changed: false, resolution: this._kbRuleResolution };
    }
    const list = Array.isArray(o.list) ? o.list : await this.listRouteKbs({ fresh: o.fresh });
    this._kbRouteState = { route: route, list: list };
    this._kbRoutingReady = true;
    const resolution = new Map();
    let changed = false;
    for (const r of this.getRules()) {
      if (!r) continue;
      const entries = this.ruleKbs(r);
      if (!entries.length) continue;
      const resolved = entries.map((k) => {
        const m = this.matchKbInRoute(k, list, route);
        return m.id
          ? { id: String(m.id), name: m.name || String(m.id), error: '' }
          : { id: k.id, name: k.name, error: m.error };
      });
      const firstErr = resolved.find((x) => x.error);
      resolution.set(r, { entries: resolved, error: firstErr ? firstErr.error : '' });
      const before = this.kbRuleFingerprint(r);
      this.setRuleKbs(r, resolved.map((x) => ({ id: x.id, name: x.name })), r.direction !== 'pull');
      if (before !== this.kbRuleFingerprint(r)) changed = true;
    }
    this._kbRuleResolution = resolution;
    /* 即使 id 没变, 解析错误也可能变化; 缓存必须重建才能把错误带到 pushTargets */
    this._pushTargets = null;
    /* 4L: 4I 只归一了规则, 旧 fileState 仍可能带着 OpenAPI 的 ima_kb_ id。
       被当前 push 规则覆盖的条在这里一次性改写成当前通道 id, 并标记待重挂;
       只碰旧前缀, 不动规则之外的文件, 日志只打一次。 */
    let migrated = 0;
    if (!this._kbFileStatesMigrated) {
      this._kbFileStatesMigrated = true;
      const states = this.settings.fileStates || {};
      for (const p of Object.keys(states)) {
        const st = states[p];
        if (!st || typeof st.kbId !== 'string' || st.kbId.indexOf('ima_kb_') !== 0) continue;
        const target = this.resolvePushKb(p);
        if (!target || !target.kbId || String(target.kbId) === String(st.kbId)) continue;
        st.kbId = String(target.kbId);
        st.kbAttached = false;
        delete st.kbAttachError;
        migrated++;
      }
      if (migrated) {
        changed = true;
        console.log('[ima-push] 4L: 已将 ' + migrated + ' 条 fileState 的旧知识库 id 归一为当前通道 id, 下次推送只重挂库、不重写正文');
      }
    }
    if (changed && o.persist !== false) {
      await this.saveSettings();
    }
    return { route: route, list: list, changed: changed, resolution: resolution };
  }

  /* 任何写入(含 add_doc)之前确认库 id 属于当前通道; 旧通道 id 不得继续下发 */
  async ensureKbInRoute(kbId) {
    const route = this.authRoute();
    if (route === 'none') {
      const gate = this.authGate('pushAll');
      const e = new Error(gate.message);
      e.code = 'NO_SESSION';
      throw e;
    }
    let state = this._kbRouteState;
    if (!this._kbRoutingReady || !state || state.route !== route) {
      await this.normalizeKbRouting({ force: true });
      state = this._kbRouteState;
    }
    const id = String(kbId || '');
    if (!state || !state.list.some((k) => String(k.id) === id)) {
      throw new Error('知识库 id 与当前' + this.kbRouteLabel(route) + '不匹配（' + id + '），请重新选择目标库');
    }
    return true;
  }

  /* ---------- 推送入口 (R-04: pushAll 与 pushRulesOnly 收敛为 runPush 单一核心) ----------
     pushAll       = 独立推送入口(命令面板/旧全局定时): 完整提示 + 白名单回落 + 存在性校验 + lastPushResult
     pushRulesOnly = 按规则行执行(双向同步/行级定时逐行调用): 无独立提示, deferFinish/locked 由调用方决定 */
  async pushAll(force, batch) {
    if (this.running) { this.busyNotice(); return; }
    if (this.settings.enablePush === false) { new Notice('知识库同步：上传方向已被开关关闭，如需上传请在设置里开启'); return; }
    const gate = this.authGate('pushAll');
    if (!gate.ok) { new Notice(gate.message); return; }
    const prules = this.pushRules();
    if (!prules.length) {
      new Notice('知识库同步：请先在「同步规则」里添加上传规则（目录 → 知识库）'); return;
    }
    this.beginRun('上传');
    try {
      await this.runPush(prules, batch, false, { force, full: true, compare: true });
    } finally {
      this.endRun();
    }
  }

  /* 推送核心 (R-04): 文件收集 → 可选存在性校验 → 逐文件上传 → 汇总落盘。
     opts.force   : 忽略本地记录与存在性校验, 全部重传
     opts.full    : 独立入口语义(白名单回落、0 文件 Notice、lastPushResult、"完成"面板文案、控制台输出)
     opts.compare : 执行服务端存在性校验(远端已删→自动重传); 逐行调用保持原行为不比对 */
  async runPush(rules, batch, deferFinish, opts) {
    const o = Object.assign({ force: false, full: false, compare: false }, opts || {});
    const stats = { total: 0, created: 0, updated: 0, renamed: 0, skipped: 0, failed: 0, conflict: 0, unresolved: [], conflicts: [], repairs: [] };
    const errors = [];
    /* 4I: 每轮重新取当前通道的知识库列表, 不沿用上一轮/设置页的缓存 */
    this._kbRoutingReady = false;
    this._kbRouteState = null;
    this._kbMemberCache = null;
    this._kbAttachedThisBatch = null;
    this._kbRuleResolution = null;
    this._pushTargets = null;
    try {
      /* 上传范围 = 各 push 规则勾选的目录(前缀匹配); full 模式无规则时回落旧白名单 */
      let files;
      if (rules && rules.length) {
        const dirs = [];
        rules.forEach(r => this.ruleDirs(r).forEach(d => { if (!dirs.includes(d)) dirs.push(d); }));
        files = this.app.vault.getFiles().filter(f => this.pathInDirs(f.path, dirs));
      } else {
        /* full 模式无规则: 回落旧白名单(兼容); 迁移已清空 whitelist, 实际为空 */
        files = this.app.vault.getFiles().filter(f => this.inWhitelist(f.path));
      }
      const resolvable = files.filter(f => !!this.resolvePushKb(f.path).kbId);
      if (resolvable.length < files.length)
        console.warn('[ima-push] 部分文件未匹配到目标库(无规则且无默认库), 已跳过', files.length - resolvable.length);
      stats.total = resolvable.length;
      if (resolvable.length === 0) {
        if (o.full) new Notice('知识库同步：规则勾选的目录下没有找到任何可上传的文件');
        await this.recordRun('push', stats, [], batch);   // 0 文件也是一次运行, 必须留痕
        return;
      }
      /* 比对阶段: 本地 hash 比对 + 服务端存在性校验, 先于上传; 状态栏显式标「比对中」 */
      const forceSet = new Set();
      const preHashes = new Map();   /* R-06: 比对阶段算好的 path->hash 传给 pushFile, 同一 md 文件只算一遍 */
      /* 会话模式没有 OpenAPI 的 check_repeated_names；只做本地 hash 比对，
         避免无凭据时每轮都发一次注定失败的 OpenAPI 请求。 */
      if (o.compare && !o.force && this.authRoute() !== 'session') {
        this.panel.start(resolvable.length, '比对中');
        let cmpDone = 0;
        try {
          const unchanged = [];
          for (const f of resolvable) {
            cmpDone++;
            this.panel.update(cmpDone - 1, resolvable.length, f.name);
            const info = fileTypeInfo(f.name);
            if (!info) { this.panel.update(cmpDone, resolvable.length, f.name); continue; }
            let h;
            if (info.media_type === MEDIA_TYPE_MD) {
              const raw = await vaultIO(this.app.vault.cachedRead(f), '读取 ' + f.name);
              const body = stripFrontmatter(raw);
              if (!body.trim()) { this.panel.update(cmpDone, resolvable.length, f.name); continue; }
              h = hashStr(body);
              preHashes.set(f.path, h);
            } else {
              h = await hashBinaryFile(this.app, f);
            }
            const kbId = this.resolvePushKb(f.path).kbId;
            const st = this.settings.fileStates[f.path];
            /* 笔记通道(noteId)的条目在知识库同名检查里查不到(md 与 media_type 11 不同),
               只按本地 hash 判定增量, 不进 unchanged, 避免每轮被误判"远端已删"而重推 */
            if (st && st.pushHash === h && st.kbId === kbId && !st.noteId)
              unchanged.push({ path: f.path, name: st.uploadedName, kbId });
            this.panel.update(cmpDone, resolvable.length, f.name);
          }
          /* 按目标库分组校验同名: 不同库的文件不能互相干扰 */
          const byKb = new Map();
          for (const u of unchanged) {
            if (!byKb.has(u.kbId)) byKb.set(u.kbId, []);
            byKb.get(u.kbId).push(u);
          }
          /* 修复: gone 按 kbId 合并, 不再被最后一个 chunk 覆盖 —— 否则前几批"远端已删"判定丢失, 自动补传漏触发 */
          const gone = new Map();
          for (const [kbId, us] of byKb) {
            const names = [...new Set(us.map(u => u.name))];
            for (let i = 0; i < names.length; i += 50) {
              const chunk = names.slice(i, i + 50);
              const rep = await this.api.checkRepeatedNames(kbId, null, chunk);
              if (!gone.has(kbId)) gone.set(kbId, new Set());
              const gs = gone.get(kbId);
              chunk.forEach(n => { if (rep[n] === false) gs.add(n); });
            }
          }
          unchanged.forEach(u => { const gs = gone.get(u.kbId); if (gs && gs.has(u.name)) forceSet.add(u.path); });
          if (forceSet.size) console.log('[ima-push] 服务端已删除, 将自动重传:', [...forceSet]);
        } catch (e) {
          console.warn('[ima-push] 服务端存在性校验失败, 退回纯本地增量模式:', redactText(safeErrMsg(e)));
        }
      }
      /* 比对结束(或强制重传跳过比对), 进入上传阶段。
         4J: 只在本轮待推送文件内按 [[双链]] 依赖排序, 被引用方先推, 同批后推的笔记才能拿到 docId */
      const ordered = await this.orderPushBatch(resolvable);
      await this.processPushFiles(ordered, f => o.force || forceSet.has(f.path), stats, errors, preHashes);
      /* 4J: 未解析双链必须让用户看见; 整轮合并成一条 Notice, 不按目标/文件刷屏 */
      if (stats.unresolved.length) new Notice(this.unresolvedNoticeText(stats.unresolved), 10000);
      /* 4L: 冲突原因逐篇留痕, 不只给一个总数 */
      if (stats.conflicts.length) new Notice(this.conflictNoticeText(stats.conflicts), 12000);
      if (stats.repairs.length) new Notice(this.repairNoticeText(stats.repairs), 12000);

      this.settings.lastPushAt = Date.now();
      const conflictErrors = stats.conflicts.map((c) => this.conflictErrorLine(c));
      const repairErrors = stats.repairs.map((c) => this.conflictErrorLine(c));
      const allErrors = errors.concat(conflictErrors, repairErrors);
      if (o.full) {
        /* 失败清单落盘: 只在控制台打印的话事后无从追查, 这里持久化最近 20 条(已脱敏) */
        this.settings.lastPushResult = {
          at: Date.now(),
          total: stats.total,
          created: stats.created,
          updated: stats.updated,
          renamed: stats.renamed,
          skipped: stats.skipped,
          conflict: stats.conflict,
          failed: stats.failed,
          unresolved: stats.unresolved.slice(0, 20),
          conflicts: stats.conflicts.slice(0, 20),
          repairs: stats.repairs.slice(0, 20),
          errors: allErrors.slice(0, 20).map(redactText)
        };
      }
      /* 落盘失败不应把"文件都已传完"的一轮报成异常中断: 记录后继续收尾 */
      try { await this.saveSettings(); } catch (e) { console.error('[ima-push] 推送结果落盘失败', e); }
      await this.recordRun('push', stats, allErrors, batch);

      const msg = o.full
        ? '完成：新增 ' + stats.created + ' / 更新 ' + stats.updated + ' / 换名 ' + stats.renamed + ' / 跳过 ' + stats.skipped + ' / 失败 ' + stats.failed +
          (stats.conflict ? '（其中冲突另存 ' + stats.conflict + ' 篇，原笔记未动）' : '') +
          (stats.repairs.length ? ' / 自愈 ' + stats.repairs.length + ' 篇' : '') +
          (stats.unresolved.length ? ' / 双链未解析 ' + stats.unresolved.length + ' 篇' : '')
        : '同步完成（上传）：新增 ' + stats.created + ' / 更新 ' + stats.updated + ' / 跳过 ' + stats.skipped + ' / 失败 ' + stats.failed +
          (stats.conflict ? ' / 冲突另存 ' + stats.conflict : '') +
          (stats.repairs.length ? ' / 自愈 ' + stats.repairs.length : '') +
          (stats.unresolved.length ? ' / 双链未解析 ' + stats.unresolved.length + ' 篇' : '');
      if (!deferFinish) this.panel.finish(msg, errors.length > 0);
      if (o.full) {
        if (errors.length) console.warn('[ima-push] failures:', errors.map(redactText));
        console.log('[ima-push]', msg, stats);
      }
    } catch (e) {
      if (!deferFinish) this.panel.finish('推送异常中断：' + safeErrMsg(e), true);
      if (o.full) console.error('[ima-push]', e);
      errors.push('异常中断 — ' + safeErrMsg(e));
      await this.recordRun('push', stats, errors.concat(
        (stats.conflicts || []).map((c) => this.conflictErrorLine(c)),
        (stats.repairs || []).map((c) => this.conflictErrorLine(c))
      ), batch);
    } finally {
      this._pushTargets = null;   /* INFO-1: 一轮结束释放缓存, 下轮重新读取最新规则 */
      this._pushFiles = null; /* 推送侧双链目标文件列表同理: 文件增删/改名后下轮重扫 */
      this._kbRoutingReady = false;
      this._kbRouteState = null;
      this._kbMemberCache = null;
      this._kbAttachedThisBatch = null;
      this._kbRuleResolution = null;
    }
  }

  /* 核心上传循环: 逐文件 pushFile + 统计 + 周期落盘检查点 (每 20 个文件一次)
     preHashes: R-06 比对阶段算好的 path->hash, 传给 pushFile 避免同一 md 文件重复计算 */
  async processPushFiles(resolvable, isForce, stats, errors, preHashes) {
    this.panel.start(resolvable.length, '上传中');
    let done = 0;
    for (const file of resolvable) {
      done++;
      try {
        this.panel.update(done - 1, resolvable.length, file.name);
        const r = await this.pushFile(file, isForce(file), false, preHashes && preHashes.get(file.path));
        this.panel.update(done, resolvable.length, file.name);
        if (r.unresolved && r.unresolved.length) {
          const list = stats.unresolved || (stats.unresolved = []);
          list.push({
            path: file.path,
            name: r.name || file.basename || file.name,
            targets: r.unresolved.slice()
          });
        }
        /* 4M: 远端已彻底删除但没点 Force —— 本轮跳过重建, Notice + errors 各留一行 */
        const deletedSkip = (r.result === 'skipped' && r.reason === 'deleted_remote');
        if (deletedSkip) {
          const line = '《' + file.name + '》在 ima 侧已彻底删除，已跳过重建；要重建请点 Force re-push';
          errors.push(line);
          new Notice('知识库同步：' + line, 10000);
        }
        /* 32b: 本地没改、仅远端被外部(第三方插件)改动 —— 保持 skipped 不改判据, 但要让用户
           看得见并进 errors, 不再只在 pushNoteViaSession 里 console.warn 静默。
           skipped 计数由下方既有 `else if (r.result === 'skipped')` 统计, 这里不重复计数、不新增笔记。 */
        if (!deletedSkip && r.result === 'skipped' && r.reason === 'remote_changed') {
          const line = '《' + file.name + '》远端已被外部改动，已跳过';
          errors.push(line);
          new Notice('知识库同步：' + line, 10000);
        }
        /* 4L: 移出知识库/远端空正文这类"自愈"动作也要逐篇留痕 */
        if (!deletedSkip && r.reason && ['kb_removed', 'empty_remote'].indexOf(r.reason) >= 0) {
          stats.repairs.push({
            path: r.path || file.path,
            name: r.name || file.name,
            reason: r.reason,
            reasonText: r.reasonText || notePush.conflictReasonText(r.reason),
            message: r.result === 'failed' ? (r.error || '处理失败') : '已按原 docId 自愈，未另存副本',
            noteId: r.noteId || '',
            originalNoteId: r.originalNoteId || ''
          });
        }
        if (deletedSkip) stats.skipped++;
        else if (r.result === 'skipped') stats.skipped++;
        else if (r.result === 'created') stats.created++;
        else if (r.result === 'updated') stats.updated++;
        else if (r.result === 'conflict') {
          stats.conflict++;
          stats.created++;
          stats.conflicts.push({
            path: r.path || file.path,
            name: r.name || file.name,
            reason: r.reason || '',
            reasonText: r.reasonText || notePush.conflictReasonText(r.reason),
            message: '原笔记未动，本地内容另存为《' + (r.conflictTitle || '') + '》(' + (r.noteId || '') + ')',
            noteId: r.noteId || '',
            originalNoteId: r.originalNoteId || ''
          });
        }
        else if (r.result === 'renamed') stats.renamed++;
        else if (r.result === 'failed') {
          stats.failed++;
          errors.push(file.path + ' — ' + (r.error || '上传失败'));
        }
        else stats.failed++;
        /* 性能: 批量任务内存累计 fileStates, 每 20 个文件落盘一次检查点,
           避免上千文件每次全量序列化 data.json(含 fileStates 全量) */
        if (done % 20 === 0) { try { await this.saveSettings(); } catch (e) { console.error('[ima-push] 检查点落盘失败', e); } }
      } catch (err) {
        stats.failed++;
        errors.push(file.path + ' — ' + safeErrMsg(err));
      }
    }
  }

  /* ---------- 双向同步: 按「同步规则」表的排列顺序自上而下逐行执行 ----------
     行序即执行序 —— 每行按自己的箭头方向跑(→ 上传该行目录 / ← 拉取该行知识库)。
     一次触发共用一个批次号, 各行结果在「运行汇总」里合并成一行。 */
  async syncAll() {
    if (this.running) { this.busyNotice(); return; }
    const doPush = this.settings.enablePush !== false;
    const doPull = this.settings.enablePull !== false;
    if (!doPush && !doPull) { new Notice('知识库同步：上传和拉取开关都已关闭，请到设置里至少开启一个方向'); return; }
    const gate = this.authGate('syncAll');
    if (!gate.ok) { new Notice(gate.message); return; }

    /* 可执行的规则行: 目录和知识库都选好了, 且该方向没被开关关掉 */
    const rows = this.getRules().filter(r => {
      if (!r || !this.ruleDirs(r).length) return false;
      return r.direction === 'pull' ? (doPull && this.ruleKbs(r).length > 0) : (doPush && !!r.kbId);
    });
    if (!rows.length) {
      new Notice('知识库同步：没有可执行的规则 — 请在「同步规则」里添加规则（目录 ↔ 知识库）');
      return;
    }

    /* 修复: 外层统一持运行锁, 消除逐行调用间(上一行结束→下一行开始)的竞态窗口 */
    this.beginRun('双向同步');
    const batch = this.newBatchId();
    try {
      for (const r of rows) {
        if (r.direction === 'pull') await this.pullRulesOnly([r], batch, true, true);
        else await this.pushRulesOnly([r], batch, true, true);
      }
      this.finishBatchPanel(batch);   /* 全部行跑完才收尾, 汇总本批次所有行 */
    } finally {
      this.endRun();
    }
  }

  /* ---------- 定时: 规则表行级 time 触发(每天一行一跑); 无行级定时时回落旧全局定时 ---------- */
  /* 返回 true 表示本轮 tick 已由行级定时接管, checkTimers 不再走旧的全局定时 */
  async runRuleTimers(today, hhmm) {
    const rules = this.getRules().filter(r => r && this.normTime(r.time) && (r.direction === 'pull' ? this.ruleKbs(r).length : r.kbId));
    if (!rules.length) return false;
    /* 未登录: 行级定时照常"接管"本轮 tick 但跳过执行, 避免空跑 API 制造 failed 运行记录 (与 syncAll 同口径) */
    const gate = this.authGate('timer');
    if (!gate.ok) {
      console.log('[ima-push] 行级定时跳过: ' + gate.message);
      return true;
    }
    const due = [];
    for (const r of rules) {
      if (r.timerDone === today) continue;              /* 当天该行已跑过 */
      if (hhmm < this.normTime(r.time)) continue;       /* 时刻未到; 晚点均触发, 规避后台节流漏跑 */
      due.push(r);
    }
    if (!due.length) return true;
    if (this.running) {                                 /* 上一次任务还在跑, 本轮让位, 下一分钟再试 */
      console.log('[ima-push] 行级定时跳过: 上一次任务仍在运行');
      return true;
    }
    const batch = this.newBatchId();
    for (const r of due) r.timerDone = today;             /* 先全部落盘再执行, 防止崩溃后重复触发 */
    try { await this.saveSettings(); } catch (e) { console.error('[ima-push] 定时状态保存失败', e); }
    new Notice('知识库同步：行级定时触发（' + due.length + ' 条规则）');
    /* 修复: 与 syncAll 相同, 外层统一持锁, 逐行执行 */
    this.beginRun('定时同步');
    try {
      for (const r of due) {
        if (r.direction === 'pull') await this.pullRulesOnly([r], batch, true, true);
        else await this.pushRulesOnly([r], batch, true, true);
      }
      this.finishBatchPanel(batch);
    } finally {
      this.endRun();
    }
    return true;
  }

  /* 只跑指定 push 规则: 范围限定为这些规则勾选的目录 (R-04: 逻辑收敛到 runPush)
     deferFinish=true 时(一次触发拆成多行调用)不由单行收尾面板, 交给 finishBatchPanel 汇总
     locked=true 时运行锁由调用方(syncAll/runRuleTimers)统一持有 */
  async pushRulesOnly(rules, batch, deferFinish, locked) {
    if (!locked) {
      if (this.running) { this.busyNotice(); return; }
      const gate = this.authGate('pushRules');
      if (!gate.ok) { new Notice(gate.message); return; }
      this.beginRun('上传');
    }
    try {
      await this.runPush(rules, batch, deferFinish, { force: false, full: false, compare: false });
    } finally {
      if (!locked) this.endRun();
    }
  }

  /* 只跑指定 pull 规则; deferFinish/locked 语义同 pushRulesOnly (R-04: 逻辑收敛到 runPull) */
  async pullRulesOnly(rules, batch, deferFinish, locked) {
    if (!locked) {
      if (this.running) { this.busyNotice(); return; }
      const gate = this.authGate('pullRules');
      if (!gate.ok) { new Notice(gate.message); return; }
      this.beginRun('拉取');
    }
    const plan = [];
    for (const r of rules) {
      const dir = this.ruleDirs(r)[0] || '';
      this.ruleKbs(r).forEach(k => plan.push({ kbId: k.id, kbName: k.name, dir }));
    }
    try {
      await this.runPull(plan, batch, deferFinish, { full: false });
    } finally {
      if (!locked) this.endRun();
    }
  }

  /* ---------- docId -> 本地路径索引 (拉取侧双链 resolve 用) ----------
     真源是各笔记 frontmatter 的 ima_note_id, 索引文件只是缓存:
     丢失 / 损坏 / 指向的文件被移动改名 -> 全量重扫一次, 不拖死拉取 */
  noteIndexPath() {
    const dir = (this.manifest && this.manifest.dir)
      ? String(this.manifest.dir)
      : '.obsidian/plugins/tencent-ima-sync';
    return dir.replace(/\/+$/, '') + '/note-index.json';
  }
  async saveNoteIndex(idx) {
    try {
      await withTimeout(this.app.vault.adapter.write(this.noteIndexPath(), JSON.stringify(idx.toJSON())), '写入笔记索引');
    } catch (e) {
      /* 索引写不进只影响下次启动要多扫一遍, 不影响本次拉取 */
      console.warn('[ima-push] 笔记索引写入失败:', safeErrMsg(e));
    }
  }
  async rebuildNoteIndex() {
    try {
      const rows = [];
      for (const f of this.app.vault.getMarkdownFiles()) {
        try {
          rows.push({ path: f.path, text: await vaultIO(this.app.vault.cachedRead(f), '扫描 ' + f.path) });
        } catch (e) { /* 单文件读失败跳过, 不拖死索引 */ }
      }
      const idx = noteIndexLib.buildFromFiles(rows);
      this._noteIndex = idx;
      await this.saveNoteIndex(idx);
      return idx;
    } catch (e) {
      console.warn('[ima-push] 笔记索引重建失败, 本次按空索引继续:', safeErrMsg(e));
      this._noteIndex = new noteIndexLib.NoteIndex();
      return this._noteIndex;
    }
  }
  async loadNoteIndex() {
    const path = this.noteIndexPath();
    try {
      const ad = this.app.vault.adapter;
      if (ad && typeof ad.exists === 'function' && await ad.exists(path)) {
        const idx = noteIndexLib.NoteIndex.fromJSON(await withTimeout(ad.read(path), '读取笔记索引'));
        /* 缓存路径失效(文件被移动/改名)时重扫, 保证 docId 仍指向现有路径 */
        if (!noteIndexLib.isStale(idx, (p) => !!this.app.vault.getAbstractFileByPath(p))) {
          this._noteIndex = idx;
          return idx;
        }
      }
    } catch (e) {
      console.warn('[ima-push] 笔记索引读取失败, 改为重建:', safeErrMsg(e));
    }
    return this.rebuildNoteIndex();
  }
  /* 核心拉取循环: 目录创建 + 逐条目下载/比对/落地 (pullAll 与 pullRulesOnly 共用) */
  async processPullEntries(entries, stats, errors) {
    /* 文件仍按原白名单; 笔记(media_type 11)走单独的 fmt2 通道, 不改白名单本身 */
    const route = this.authRoute();
    const pullable = entries.filter(x => noteIndexLib.isNoteEntry(x)
      || (route !== 'session' && PULLABLE_TYPES.has(x.mediaType)));
    /* 会话模式没有文件下载通道（get_media_info 是 OpenAPI 能力）：文件类条目明确跳过，
       不让它们把整轮拉取判成失败；OpenAPI 仅在未登录时兜底完整文件拉取。 */
    if (route === 'session') {
      const fileCount = entries.filter(x => !noteIndexLib.isNoteEntry(x) && PULLABLE_TYPES.has(x.mediaType)).length;
      if (fileCount) {
        console.warn('[ima-push] 会话模式跳过 ' + fileCount + ' 个文件类条目（下载文件需要 OpenAPI 凭据）');
      }
    }
    stats.total = pullable.length;
    if (!pullable.length) return;   /* 由调用方处理留痕与提示 */
    this.panel.start(pullable.length, '拉取中');
    const madeDirs = new Set();
    /* 逐段创建目录 (dir 可含 IMA 侧带来的子路径, 如 "_inbox/lockobsidian/lockobsidian") */
    const ensureDir = async (rel) => {
      let cur = '';
      for (const seg of String(rel).split('/')) {
        if (!seg) continue;
        cur = cur ? cur + '/' + seg : seg;
        if (!madeDirs.has(cur)) {
          if (!this.app.vault.getAbstractFileByPath(cur)) await vaultIO(this.app.vault.createFolder(cur), '创建目录 ' + cur);
          madeDirs.add(cur);
        }
      }
    };
    let done = 0;
    let noteIndexDirty = false;
    for (const e of pullable) {
      done++;
      try {
        this.panel.update(done - 1, pullable.length, e.title);
        const baseDir = e.dir || '';
        /* IMA 侧文件夹路径逐段做 Windows 非法字符兜底, 与文件名同规则。
           N-5: 过滤 "." / ".." 段 —— 非法字符替换消灭了分隔符, 但 IMA 侧名为 "." 或 ".." 的文件夹
           会原样拼进落地路径(Obsidian adapter 大概率拒绝)。服务端可信、风险很低, 但单条目已有
           「未命名_」兜底, 这里补一个过滤成本为零, 属纵深防御补齐 */
        const subPath = (e.folderPath || '')
          .split('/')
          .map(s => (s || '').replace(/[\\/:*?"<>|]/g, '_').trim())
          .filter(s => s && s !== '.' && s !== '..')
          .join('/');
        const dir = [baseDir, subPath].filter(Boolean).join('/');
        if (dir) await ensureDir(dir);
        /* Windows 非法文件名字符兜底; 全非法字符时给出缺省名, 避免空路径创建失败 */
        let safeName = (e.title || '').replace(/[\\/:*?"<>|]/g, '_').trim() || ('未命名_' + e.mediaId);
        /* N-4: IMA 的 title 常不带扩展名 → 按 media_type 反查补后缀。
           否则落地文件无扩展名: Obsidian 不识别为笔记、系统双击关联错程序 */
        if (noteIndexLib.isNoteEntry(e)) {
          if (!/\.md$/i.test(safeName)) safeName += '.md';
        } else if (!/\.[a-z0-9]+$/i.test(safeName)) {
          const ext = EXT_BY_TYPE[e.mediaType];
          if (ext) safeName += '.' + ext;
        }
        const targetPath = (dir ? dir + '/' : '') + safeName;
        const existing = this.app.vault.getAbstractFileByPath(targetPath);
        if (noteIndexLib.isNoteEntry(e)) {
          /* 笔记通道: fmt2 -> [[双链]] -> 落盘; 冲突不覆盖, 与文件通道同一条纪律 */
          if (!this._noteIndex) this._noteIndex = await this.loadNoteIndex();
          const r = await notePull.pullNoteFile({
            getFmt2: (noteId) => this.getNoteFmt2(noteId),
            /* 先查 frontmatter 索引(改名后仍准), miss 时退回推送记录里的本地路径 */
            index: notePull.composeIndex(
              this._noteIndex,
              this.pushGuard(),
              (p) => !!this.app.vault.getAbstractFileByPath(p)
            ),
            exists: () => !!existing,
            readText: () => vaultIO(this.app.vault.cachedRead(existing), '读取 ' + targetPath),
            writeText: (p, text) => vaultIO(this.app.vault.create(p, text), '写入 ' + p),
            stripFrontmatter: stripFrontmatter,
            hash: hashStr,
            missing: this.settings.noteMissing || 'wikilink',
            onIndex: (id, rec) => { this._noteIndex.set(id, rec); noteIndexDirty = true; }
          }, e, targetPath);
          if (r.unresolved && r.unresolved.length) {
            /* 链接没解析到本地目标不等于拉取失败：笔记本身已落地，按设置写成可点击的
               悬空 wikilink。仅留日志，不把整轮面板判红。 */
            r.unresolved.forEach(u => console.warn('[ima-push] 拉取链接未解析: ' + targetPath + ' -> 《' +
              (u.title || '?') + '》docId ' + (u.docId || '?') + '，已按「' +
              (this.settings.noteMissing || 'wikilink') + '」策略写入'));
          }
          if (r.result === 'same') { stats.same++; continue; }
          if (r.result === 'conflict') {
            stats.conflict++;
            errors.push(targetPath + ' — 本地与远端内容不同，为保护本地修改未覆盖');
            continue;
          }
          stats.created++;
          this.panel.update(done, pullable.length, e.title);
          continue;
        }
        /* 取原文: get_media_info -> 签名 URL + headers -> GET */
        const info = await this.api.getMediaInfo(e.mediaId);
        const ui = info.url_info;
        if (!ui || !ui.url) throw new Error('get_media_info 未返回下载链接');
        /* INFO-06: 下载 URL 协议白名单, 拒绝非 https 链接 */
        if (!/^https:\/\//i.test(String(ui.url))) throw new Error('下载链接不是 HTTPS，已拒绝下载');
        const hdrs = {};
        if (ui.headers) Object.keys(ui.headers).forEach(k => { if (ui.headers[k]) hdrs[k] = ui.headers[k]; });
        const resp = await withTimeout(requestUrl({ url: ui.url, method: 'GET', headers: hdrs }), '下载 ' + e.title);
        if (e.mediaType === MEDIA_TYPE_MD) {
          /* markdown: 文本处理, 与旧版增量逻辑兼容 */
          const remoteText = resp.text;
          if (!remoteText || !remoteText.trim()) throw new Error('下载内容为空');
          if (existing && existing.stat) {
            const localRaw = await vaultIO(this.app.vault.cachedRead(existing), '读取 ' + targetPath);
            if (hashStr(stripFrontmatter(localRaw)) === hashStr(stripFrontmatter(remoteText))) { stats.same++; continue; }
            stats.conflict++;
            errors.push(targetPath + ' — 本地与远端内容不同，为保护本地修改未覆盖');
            continue;
          }
          await vaultIO(this.app.vault.create(targetPath, remoteText), '写入 ' + targetPath);
        } else {
          /* 其它类型: 二进制处理 */
          const buf = resp.arrayBuffer;
          if (!buf || !buf.byteLength) throw new Error('下载内容为空');
          if (existing && existing.stat) {
            const localBuf = await vaultIO(this.app.vault.readBinary(existing), '读取 ' + targetPath);
            if (bufHash(localBuf) === bufHash(buf)) { stats.same++; continue; }
            stats.conflict++;
            errors.push(targetPath + ' — 本地与远端内容不同，为保护本地修改未覆盖');
            continue;
          }
          await vaultIO(this.app.vault.createBinary(targetPath, buf), '写入 ' + targetPath);
        }
        stats.created++;
        this.panel.update(done, pullable.length, e.title);
      } catch (err) {
        stats.failed++;
        errors.push('[' + (e.kbName || '源库') + '] ' + e.title + ' — ' + safeErrMsg(err));
        this.panel.update(done, pullable.length, e.title);
      }
    }
    if (noteIndexDirty && this._noteIndex) await this.saveNoteIndex(this._noteIndex);
  }

  /* ---------- IMA -> OB 拉取 ---------- */
  /* 解析拉取源知识库列表: 多选列表优先, 空则回落旧版单选字段 */
  getPullKbs() {
    const s = this.settings;
    if (Array.isArray(s.pullKbList) && s.pullKbList.length) {
      return s.pullKbList.filter(k => k && k.id).map(k => ({ id: k.id, name: k.name || k.id }));
    }
    return s.pullKbId ? [{ id: s.pullKbId, name: s.pullKbName || '源知识库' }] : [];
  }

  /* ---------- 拉取入口 (R-04: pullAll 与 pullRulesOnly 收敛为 runPull 单一核心) ---------- */
  async pullAll(batch) {
    if (this.running) { this.busyNotice(); return; }
    if (this.settings.enablePull === false) { new Notice('知识库同步：拉取方向已被开关关闭，如需拉取请在设置里开启'); return; }
    const gate = this.authGate('pullAll');
    if (!gate.ok) { new Notice(gate.message); return; }
    /* 拉取源 = 规则表 pull 行; 无规则时回落旧配置 pullKbList + pullDir */
    let plan;   /* [{kbId, kbName, dir}] */
    const rules = this.pullRules();
    if (rules.length) {
      /* 一条 ← 规则可勾多个源库, 每个库都拉回该行唯一的本地接收目录 */
      plan = [];
      for (const r of rules) {
        const dir = this.ruleDirs(r)[0] || '';
        this.ruleKbs(r).forEach(k => plan.push({ kbId: k.id, kbName: k.name, dir }));
      }
    } else {
      const kbs = this.getPullKbs();
      if (!kbs.length) { new Notice('IMA Pull：请先在「同步规则」里添加拉取规则（知识库 → 本地目录）'); return; }
      const d = normDir(this.settings.pullDir);
      plan = kbs.map(k => ({ kbId: k.id, kbName: k.name, dir: d }));
    }
    this.beginRun('拉取');
    try {
      await this.runPull(plan, batch, false, { full: true });
    } finally {
      this.endRun();
    }
  }

  /* 拉取核心 (R-04): 逐库列表 → 逐条目下载/落地 → 汇总。
     full=true 时带独立入口语义(0 文件 Notice、"拉取完成"面板文案、控制台输出) */
  async runPull(plan, batch, deferFinish, opts) {
    const o = Object.assign({ full: false }, opts || {});
    const stats = { total: 0, created: 0, same: 0, conflict: 0, failed: 0 };
    const errors = [];
    /* 每轮拉取重新校验索引缓存, 让「文件被改名/移动」在本轮就生效 */
    this._noteIndex = null;
    try {
      /* 4I: 拉取源库同样只认当前通道 id; 旧 id 按名称唯一匹配迁移, 匹配不到就明确报错 */
      try {
        const norm = await this.normalizeKbRouting({ force: true });
        plan = (plan || []).map((kb) => {
          const m = this.matchKbInRoute(kb, norm.list, norm.route);
          return Object.assign({}, kb, {
            kbId: m.id || kb.kbId,
            kbName: m.name || kb.kbName,
            kbError: m.error || ''
          });
        });
      } catch (e) {
        errors.push('知识库路由归一失败 — ' + safeErrMsg(e));
      }
      /* 逐库拉取条目列表, 汇总后统一处理 */
      const entries = [];
      for (const kb of plan) {
        if (kb.kbError) {
          errors.push('[' + (kb.kbName || '源库') + '] ' + kb.kbError);
          continue;
        }
        try {
          const lst = await this.listKbEntries(kb.kbId);
          lst.forEach(x => entries.push({ mediaId: x.mediaId, title: x.title, mediaType: x.mediaType, folderPath: x.folderPath || '', kbName: kb.kbName, dir: kb.dir }));
        } catch (err) {
          errors.push('[' + kb.kbName + '] 列表获取失败 — ' + safeErrMsg(err));
        }
      }
      await this.processPullEntries(entries, stats, errors);
      if (!stats.total) {
        if (o.full) {
          const tip = errors.length ? '（另有 ' + errors.length + ' 个库列表获取失败）' : '';
          new Notice('知识库同步：' + plan.length + ' 个源知识库里没有可拉取的文件' + tip);
        }
        await this.recordRun('pull', stats, errors, batch);   // 0 可拉文件也是一次运行, 必须留痕
        return;
      }
      const msg = (o.full ? '拉取完成' : '同步完成（拉取）') +
        '：新增 ' + stats.created + ' / 相同 ' + stats.same + ' / 冲突 ' + stats.conflict + ' / 失败 ' + stats.failed;
      if (!deferFinish) this.panel.finish(msg, errors.length > 0);
      if (o.full) {
        if (errors.length) console.warn('[ima-push] pull issues:', errors.map(redactText));
        console.log('[ima-push]', msg, stats);
      }
      await this.recordRun('pull', stats, errors, batch);
    } catch (e) {
      if (!deferFinish) this.panel.finish('拉取异常中断：' + safeErrMsg(e), true);
      if (o.full) console.error('[ima-push] pull:', e);
      errors.push('异常中断 — ' + safeErrMsg(e));
      await this.recordRun('pull', stats, errors, batch);
    } finally {
      this._kbRoutingReady = false;
      this._kbRouteState = null;
      this._kbMemberCache = null;
      this._kbAttachedThisBatch = null;
      this._kbRuleResolution = null;
    }
  }

  /* 开一个新批次: 同一次触发 (点双向同步 / 一次定时 tick) 里的多个动作共用, 展示时合并成一行 */
  newBatchId() { return 'b' + Date.now() + '-' + Math.random().toString(36).slice(2, 6); }

  /* 一次触发的面板收尾: 从本批次记录里汇总全部行, 面板只收尾一次
     (逐行 finish 会把进度数字缩成最后一行, 看着像没干活 — 同 2026-09-10 定稿口径) */
  finishBatchPanel(batch) {
    const recs = (this.settings.runHistory || []).filter(x => x.batch === batch);
    if (!recs.length) return;   /* 一行都没跑成(如凭据/规则缺失), 不谎报汇总 */
    const sum = k => recs.reduce((s, x) => s + (Number(x[k]) || 0), 0);
    const failed = sum('failed');
    this.panel.finish('同步完成：共 ' + sum('total') + ' 个文件，成功 ' + (sum('success') + sum('skipped')) + '，失败 ' + failed, failed > 0);
  }

  /* ---------- 运行汇总落盘: 每次 pushAll/pullAll 结束都写一条, 进 runHistory ---------- */
  /* 覆盖 4 条路径: 正常完成 / 0 文件早返回 / 异常中断 / 凭据缺失 (后两种调用方决定是否调) */
  async recordRun(dir, stats, errors, batch) {
    const h = this.settings.runHistory || (this.settings.runHistory = []);
    h.unshift({
      at: Date.now(),
      batch: batch || this.newBatchId(),
      dir,
      total: stats.total || 0,
      success: (stats.created || 0) + (stats.updated || 0) + (stats.renamed || 0),
      skipped: stats.skipped !== undefined ? (stats.skipped || 0) : ((stats.same || 0) + (stats.conflict || 0)),
      conflict: stats.conflict || 0,
      failed: stats.failed || 0,
      unresolved: Array.isArray(stats.unresolved) ? stats.unresolved.slice(0, 5) : [],
      /* INFO-03/VULN-01: 落盘前统一脱敏, 防止敏感片段随 data.json 扩散 */
      errors: (errors || []).slice(0, 5).map(redactText)
    });
    if (h.length > 10) h.length = 10;
    /* 顺手维护 lastRun.at, 给"上次运行时间"显示用; 同时给"上方向分项"留一个聚合快照 */
    this.settings.lastRun = { at: h[0].at, push: h.find(r => r.dir === 'push'), pull: h.find(r => r.dir === 'pull') };
    /* 运行记录属留痕, 落盘失败不应反过来把整轮任务判成异常中断 */
    try { await this.saveSettings(); } catch (e) { console.error('[ima-push] 运行记录落盘失败', e); }
  }

  /* ---------- 推送侧: 会话笔记通道 (内部 CGI) ----------
     已扫码登录时所有 Markdown 都走 add_doc/set_doc：普通笔记落成 fmt2 纯文本，
     含 [[双链]] 的笔记把链接落成 inline_link。无会话时才退回 OpenAPI import_doc。
     双链目标必须是 ima 侧已有笔记(本地有 ima_note_id 或曾推送过), 否则保留原文纯文本。 */
  /* ---------- 认证: 扫码会话优先 (2026-12-11 / 4E) ----------
     内联引用只能走内部 CGI, 而 CGI 只认扫码会话; OpenAPI 仅作无会话时的老路径。
     会话存在 data.json, 启动时后台续期, 过期时给明确的重扫提示。 */
  imaRequest(url, opts) {
    const o = opts || {};
    /* 4F: 会话 CGI 也必须有超时。旧实现直接 await requestUrl，网络挂住时
       运行锁会永久停在 running（看门狗要等 45 分钟无活动才释放）。 */
    return withTimeout(requestUrl({
      url: url,
      method: o.method || 'GET',
      headers: o.headers || {},
      body: o.body,
      throw: false
    }), 'IMA 会话请求').then((r) => ({
      status: r.status,
      text: async () => r.text,
      json: async () => { try { return JSON.parse(r.text); } catch (e) { return {}; } },
      arrayBuffer: async () => r.arrayBuffer
    }));
  }

  sessionState() {
    return imaSession.status(this.settings.imaSession);
  }

  /* 4F: 所有入口共用的认证判定。会话优先，OpenAPI 仅在无可用会话时兜底。
     入口层只负责把 message 弹给用户，不再各自判断 clientId / apiKey。 */
  authGate(entry) {
    return authGate.gate(entry, this.settings.imaSession,
      !!(this.settings.clientId && this.settings.apiKey));
  }

  authRoute() {
    return this.authGate('syncAll').route;
  }

  /* 需要时自动续期; 续期结果立刻落盘, 不把新 token 只留在内存 */
  async ensureImaSession() {
    const before = this.settings.imaSession;
    const next = await imaSession.ensureSession(before, { request: (u, o) => this.imaRequest(u, o) });
    if (next !== before) {
      this.settings.imaSession = next;
      await this.saveSettings();
    }
    return next;
  }

  /* 内部 CGI 调用: 会话缺失/过期时抛出带「重新扫码」的可读错误 */
  async imaCgi(action, body) {
    return this.imaCgiPath('/cgi-bin/notebook/logic/' + action, body);
  }

  /* 任意前缀的内部 CGI(知识库列表走 knowledge_tab_reader, 空间配额走 space) */
  async imaCgiPath(path, body) {
    const r = await imaSession.cgiPost(this.settings.imaSession, path, body, {
      request: (u, o) => this.imaRequest(u, o),
      sleep: (ms) => new Promise((x) => setTimeout(x, ms))
    });
    if (r.session !== this.settings.imaSession) {
      this.settings.imaSession = r.session;
      await this.saveSettings();
    }
    return r.json;
  }

  /* 会话下的知识库列表: 无 OpenAPI 凭据时, 规则/推送就靠它拿到可以写入的库 id */
  async listSessionKbs(opts) {
    if (this._sessionKbs && !(opts && opts.fresh)) return this._sessionKbs;
    const j = await this.imaCgiPath('/cgi-bin/knowledge_tab_reader/get_addable_knowledge_base_list', {
      limit: 50, cursor: '', mediaType: 11, supportTypes: [1, 2, 3, 4]
    });
    if (!j || j.code !== 0) {
      const e = new Error('拉取知识库列表失败：' + ((j && j.msg) || ('code ' + (j && j.code))));
      e.code = 'KB_LIST_FAILED';
      throw e;
    }
    const list = (j.addable_knowledge_base_list || []).map((k) => ({ id: String(k.id || ''), name: k.name || String(k.id || '') }))
      .filter((k) => k.id);
    this._sessionKbs = list;
    return list;
  }

  /* 会话侧列知识库条目：与 OpenAPI listKnowledge 同形返回
     { mediaId, title, mediaType, folderPath }。内部接口 limit 必须 <= 50，
     传 100 会返回 code 51；文件夹要带 folder_id 递归下钻。 */
  async listSessionKnowledge(kbId) {
    const list = [];
    const visited = new Set();
    const MAX_DEPTH = 8;
    const MAX_ENTRIES = 2000;
    const walk = async (folderId, folderPath, depth) => {
      if (depth > MAX_DEPTH || list.length >= MAX_ENTRIES) return;
      const subFolders = [];
      let cursor = '';
      for (let i = 0; i < 40; i++) {
        if (list.length >= MAX_ENTRIES) break;
        const body = { knowledge_base_id: String(kbId), limit: 50, cursor: cursor };
        if (folderId) body.folder_id = folderId;
        const j = await this.imaCgiPath('/cgi-bin/knowledge_tab_reader/get_knowledge_list', body);
        if (!j || j.code !== 0) {
          const e = new Error('拉取知识库条目失败：' + ((j && j.msg) || ('code ' + (j && j.code))));
          e.code = 'KB_LIST_FAILED';
          throw e;
        }
        const infos = j.knowledge_list || [];
        for (const x of infos) {
          if (list.length >= MAX_ENTRIES) break;
          if (x.media_type === 99) {
            const id = (x.folder_info && x.folder_info.folder_id) || x.media_id;
            const title = x.title || (x.folder_info && x.folder_info.name) || '';
            if (id && !visited.has(id)) {
              visited.add(id);
              subFolders.push({ id: id, path: folderPath ? folderPath + '/' + title : title });
            }
            continue;
          }
          list.push({
            mediaId: x.media_id,
            title: x.title,
            mediaType: x.media_type,
            folderPath: folderPath || ''
          });
        }
        if (j.is_end || !j.next_cursor || infos.length === 0) break;
        cursor = j.next_cursor;
      }
      for (const f of subFolders) await walk(f.id, f.path, depth + 1);
    };
    await walk('', '', 0);
    return list;
  }

  /* 拉取列表统一路由：有会话走内部接口，否则走 OpenAPI。 */
  async listKbEntries(kbId) {
    const route = this.authRoute();
    if (route === 'session') return this.listSessionKnowledge(kbId);
    if (route === 'openapi') return this.api.listKnowledge(kbId);
    const gate = this.authGate('pullAll');
    const e = new Error(gate.message);
    e.code = 'NO_SESSION';
    throw e;
  }

  /* 笔记 id -> 知识库条目(add_knowledge)。note 先由 add_doc 落成笔记, 再挂库。
     4I: 返回 {ok, code, msg}; 调用方必须检查, 不能把「已建孤儿笔记」报成上传成功。 */
  kbDisplayName(kbId) {
    const hit = ((this._kbRouteState && this._kbRouteState.list) || [])
      .find((k) => String(k.id) === String(kbId));
    return (hit && hit.name) || String(kbId);
  }

  /* 4M: 某篇笔记是否在指定知识库里 —— 唯一可信判据是 get_knowledge_list 的成员列表:
     条目 media_id 形如 note_cls1_<salt>_<noteId><kbId>, 尾部拼 noteId。
     folder_id 对任何笔记恒为空、knowledge_exist_info 在内部接口里是 undefined,
     两者都不能当「在不在库」的判据(见 docs/evidence/4L-folder-id-reliability.md)。
     按库按批次缓存全量分页(每页 <=50): 同一个库在一轮同步里只拉一次, 不逐篇请求。
     列表默认只覆盖顶层, 笔记在子文件夹时可能漏判成 false —— 这只会让它多走一次
     add_knowledge, 由 500100 幂等兜住, 不会误判冲突。 */
  async kbMemberSet(kbId) {
    const key = String(kbId);
    if (!this._kbMemberCache) this._kbMemberCache = new Map();
    if (this._kbMemberCache.has(key)) return this._kbMemberCache.get(key);
    const set = new Set();
    let cursor = '';
    for (let i = 0; i < 40; i++) {
      const j = await this.imaCgiPath('/cgi-bin/knowledge_tab_reader/get_knowledge_list', {
        knowledge_base_id: key, limit: 50, cursor: cursor
      });
      if (!j || j.code !== 0) {
        const e = new Error('拉取知识库成员失败：' + ((j && j.msg) || ('code ' + (j && j.code))));
        e.code = 'KB_LIST_FAILED';
        throw e;
      }
      const infos = j.knowledge_list || [];
      for (const x of infos) {
        if (x && x.media_id) set.add(String(x.media_id));
      }
      if (j.is_end || !j.next_cursor || infos.length === 0) break;
      cursor = j.next_cursor;
    }
    this._kbMemberCache.set(key, set);
    return set;
  }

  async isNoteInKb(noteId, kbId) {
    const id = String(noteId);
    /* 本批次刚挂进去的笔记直接命中, 不用挂库前的旧缓存再判一次 */
    if (this._kbAttachedThisBatch && this._kbAttachedThisBatch.has(String(kbId) + ':' + id)) return true;
    const set = await this.kbMemberSet(kbId);
    for (const mediaId of set) {
      if (mediaId === id || mediaId.endsWith('_' + id) || mediaId.endsWith(id + String(kbId))) return true;
    }
    return false;
  }

  async attachNoteToKb(noteId, kbId) {
    if (!noteId || !kbId) return { ok: false, code: 'BAD_ARGS', msg: '缺少笔记 id 或知识库 id' };
    if (this.authRoute() !== 'session')
      return { ok: false, code: 'ROUTE', msg: '挂入库需要扫码会话登录' };
    let list;
    const state = this._kbRouteState;
    if (state && state.route === 'session') list = state.list;
    else {
      try { list = await this.listSessionKbs(); }
      catch (e) { return { ok: false, code: 'KB_LIST_FAILED', msg: safeErrMsg(e) }; }
    }
    if (!(list || []).some((k) => String(k.id) === String(kbId)))
      return { ok: false, code: 'KB_NOT_IN_ROUTE', msg: '知识库 id 与当前扫码会话不匹配（' + kbId + '），请重新选择目标库' };
    try {
      const j = await this.imaCgiPath('/cgi-bin/knowledge_tab_writer/add_knowledge', {
        media_type: 11,
        knowledge_base_id: String(kbId),
        note_info: { note_id: String(noteId) }
      });
      if (!j || j.code !== 0) {
        /* 500100 = 「已添加过该数据」: 笔记本来就在库里, 属幂等成功。
           必须当成 ok 继续走 set_doc 更新正文, 不能报 attach_failed。 */
        if (j && j.code === 500100) {
          if (!this._kbAttachedThisBatch) this._kbAttachedThisBatch = new Set();
          this._kbAttachedThisBatch.add(String(kbId) + ':' + String(noteId));
          return { ok: true, code: 500100, alreadyInKb: true, msg: '已在库' };
        }
        console.warn('[ima-push] 笔记 ' + noteId + ' 加入知识库 ' + kbId + ' 失败:', j && j.code, j && j.msg);
        return { ok: false, code: (j && j.code != null) ? j.code : 'NO_CODE', msg: (j && j.msg) || 'add_knowledge 未返回成功' };
      }
      if (!this._kbAttachedThisBatch) this._kbAttachedThisBatch = new Set();
      this._kbAttachedThisBatch.add(String(kbId) + ':' + String(noteId));
      return { ok: true, code: 0, msg: '' };
    } catch (e) {
      console.warn('[ima-push] 笔记 ' + noteId + ' 加入知识库 ' + kbId + ' 出错:', e && e.message);
      return { ok: false, code: 'EXCEPTION', msg: safeErrMsg(e) };
    }
  }

  /* 拉取正文: 有会话走内部 get_doc(fmt2), 否则退回 OpenAPI */
  async getNoteFmt2(noteId) {
    const st = this.sessionState();
    const hasApi = !!(this.settings.clientId && this.settings.apiKey);
    const route = imaSession.chooseAuth(st, hasApi);
    if (route === 'none') {
      const e = new Error(st === 'expired'
        ? 'IMA 登录已过期，请到 设置 → IMA 知识库同步 → 扫码登录'
        : '尚未登录 IMA，请到 设置 → IMA 知识库同步 → 扫码登录');
      e.code = st === 'expired' ? 'SESSION_EXPIRED' : 'NO_SESSION';
      throw e;
    }
    if (route === 'session') {
      try {
        /* op 必须带: 不带 op 时服务端对这类笔记直接回 100006「doc is delete」, 正文读不到 */
        const res = await this.imaCgi('get_doc', { docid: String(noteId), op: notePush.OP_ALL });
        if (res && res.code === 0) {
          const wrap = res.doc_info && res.doc_info.content_info && res.doc_info.content_info.content_info;
          return (wrap && wrap.content) || '';
        }
        const e = new Error('IMA 拉取失败：' + ((res && (res.msg || res.code)) || '未知错误'));
        e.code = 'CGI_FAILED';
        if (!hasApi) throw e;
      } catch (e) {
        /* 没有 OpenAPI 兜底时, 把会话/网络错误原样抛给用户(文案已含重新扫码) */
        if (!hasApi) throw e;
      }
    }
    return this.api.getDocContent(noteId, 2);
  }

  /* 冲突防护记录: docId -> 上次推送读回的正文指纹, 存 %LOCALAPPDATA%\ima-obsidian
     (与 session.json 同目录, 不进仓、不进 vault); 记录缺失按冲突处理 */
  pushGuard() {
    if (!this._pushGuard) this._pushGuard = new (require('./push-records.js').PushRecords)();
    return this._pushGuard;
  }

  /* 按 Obsidian 链接口径找目标文件(匹配规则在 note-push.findLinkFile, 可单测);
     文件列表每轮只取一次 */
  pushLinkFile(target) {
    if (!this._pushFiles) this._pushFiles = this.app.vault.getMarkdownFiles();
    return notePush.findLinkFile(target, this._pushFiles);
  }

  /* 4J: 只排本轮待推送文件(被引用方先推), 不扩到全 vault.
     读正文/排序失败就保持原顺序: 排序只是提高同轮引用命中率, 不能反过来阻断上传 */
  async orderPushBatch(files) {
    try {
      const items = [];
      for (const file of files) {
        const info = fileTypeInfo(file.name);
        let markdown = '';
        if (info && info.media_type === MEDIA_TYPE_MD) {
          const raw = await vaultIO(this.app.vault.cachedRead(file), '读取 ' + file.name);
          markdown = stripFrontmatter(raw);
        }
        items.push({ path: file.path, markdown: markdown, file: file });
      }
      const ordered = notePush.orderPushFiles(items, { resolveFile: (t) => this.pushLinkFile(t) });
      return ordered.map((it) => it.file);
    } catch (e) {
      console.warn('[ima-push] 双链排序失败, 保持原顺序:', redactText(safeErrMsg(e)));
      return files;
    }
  }

  /* 4J: 未解析双链的批次级提示文案; 调用方保证每轮只弹一条 */
  unresolvedNoticeText(list) {
    const parts = (list || []).map((u) => {
      const targets = (u.targets || []).map((t) => '《' + t + '》').join('、');
      return '《' + (u.name || u.path || '未命名') + '》有 ' + (u.targets || []).length +
        ' 条双链在 ima 侧找不到对应笔记，已保留原文，下次同步会自动补' +
        (targets ? '（' + targets + '）' : '');
    });
    return '知识库同步：' + parts.join('；');
  }

  /* 4L: 冲突原因逐篇可读; 每条一行, 不折成总数 */
  conflictNoticeText(list) {
    const lines = (list || []).map((c) =>
      (c.name || c.path || '未命名') + ' — 冲突原因（' + (c.reasonText || '未知') + '）');
    return '知识库同步：检测到 ' + lines.length + ' 篇冲突，原笔记未动，本地内容已另存为【冲突笔记】：\n' +
      lines.join('\n');
  }

  repairNoticeText(list) {
    const lines = (list || []).map((c) =>
      (c.name || c.path || '未命名') + ' — 冲突原因（' + (c.reasonText || '未知') + '）');
    return '知识库同步：已自动修复 ' + lines.length + ' 篇（未另存副本）：\n' + lines.join('\n');
  }

  /* lastPushResult.errors / runHistory.errors 仍是字符串数组(兼容旧读路径),
     但逐条带上 path/name/reason/message, 不再只有冲突总数 */
  conflictErrorLine(c) {
    return (c.path || c.name || '未命名') + ' — 冲突原因（' + (c.reasonText || '未知') + '）' +
      '; name=' + (c.name || '') +
      '; reason=' + (c.reason || '') +
      '; message=' + (c.message || '');
  }

  /* 本地路径 -> ima 笔记编号: 推送记录优先, 其次拉取索引, 最后读 frontmatter */
  async noteIdForPath(path) {
    const st = this.settings.fileStates[path];
    if (st && st.noteId) return String(st.noteId);
    if (this._noteIndex) {
      for (const [id, rec] of this._noteIndex.map) {
        if (rec && rec.path === path) return String(id);
      }
    }
    try {
      const f = this.app.vault.getAbstractFileByPath(path);
      if (!f) return '';
      const raw = await vaultIO(this.app.vault.cachedRead(f), '读取 ' + path);
      return noteIndexLib.frontmatterField(raw, noteIndexLib.FM_KEY) || '';
    } catch (e) {
      return '';
    }
  }

  /* 先同步解析好本篇所有双链目标(parseInline 的 resolve 必须是同步函数) */
  async preparePushLinks(markdown, selfPath) {
    const map = new Map();
    for (const target of notePush.wikilinkTargets(markdown)) {
      const file = this.pushLinkFile(target);
      if (!file) continue;
      if (file.path === selfPath) {
        /* 自引用保留原文, 但它不是"欠账": 标记成已处理, 否则会被 unresolved 每轮重推 */
        map.set(target, { self: true });
        continue;
      }
      const docId = await this.noteIdForPath(file.path);
      if (!docId) continue;
      map.set(target, { docId: docId, title: file.basename });
    }
    return map;
  }

  async pushNoteViaSession(file, rawMd, body, hash, kbId, st, saveNow, force) {
    const title = file.basename;
    const existingId = (st && st.noteId)
      || noteIndexLib.frontmatterField(rawMd, noteIndexLib.FM_KEY)
      || '';
    const map = await this.preparePushLinks(body, file.path);
    let r;
    try {
      r = await notePush.pushNote({
        call: (action, payload) => this.imaCgi(action, payload),
        markdown: body,
        title: title,
        resolve: (t) => map.get(t) || null,
        existing: existingId ? { docId: existingId } : null,
        kbId: kbId || undefined,
        path: file.path,
        bodyUnchanged: !!(st && st.pushHash === hash),
        unresolvedDebt: !!(st && Array.isArray(st.unresolved) && st.unresolved.length),
        attach: (noteId) => this.attachNoteToKb(noteId, kbId),
        // 4M 成员判定按库按批次缓存，Force 时允许 100006 重建
        isInKb: (noteId) => this.isNoteInKb(noteId, kbId),
        force: !!force,
        guard: this.pushGuard()
      });
    } catch (e) {
      if (e && (e.code === 'NO_SESSION' || e.code === 'SESSION_EXPIRED'))
        throw new Error('IMA 登录会话缺失或过期，请在 设置 → IMA 知识库同步 → 扫码登录');
      throw e;
    }
    if (r.unresolved.length)
      console.warn('[ima-push] 双链未解析(ima 侧无对应笔记, 保留为纯文本):', r.unresolved);
    if (r.mode === 'conflict')
      console.warn('[ima-push] 冲突: ima 侧改过《' + title + '》, 原笔记 ' + r.originalNoteId +
        ' 一字未动, 本地内容另存为《' + r.title + '》(' + r.noteId + '); 原因 ' +
        (r.reasonText || r.reason) +
        (r.error ? ' — ' + r.error : ''));
    if (r.mode === 'skipped' && r.reason !== 'deleted_remote')
      console.warn('[ima-push] 4L: 本地正文未变、远端已改, 已跳过覆盖: ' + file.path +
        '（' + (r.reasonText || r.reason || '') + '）');
    if (r.recordError)
      console.warn('[ima-push] 冲突防护记录写入失败, 下次推送会按冲突处理:', r.recordError);
    if (st && st.mediaId && !existingId)
      console.warn('[ima-push] ' + file.path + ' 此前以 md 导入, 改为笔记后会新增一条同名笔记, 旧条目需手动删除');

    /* 4L: 重新入库失败: 保留 noteId, 记为未挂库, 下次重试 */
    if (r.mode === 'attach_failed') {
      const kbName = this.kbDisplayName(kbId);
      const error = '笔记已存在但未挂入库（知识库「' + kbName + '」：' +
        ((r.attach && (r.attach.msg || r.attach.code)) || 'attach failed') + '）';
      const failedState = {
        pushHash: hash,
        kbId: kbId,
        uploadedName: title + '.md',
        mediaId: st && st.mediaId ? st.mediaId : '',
        noteId: r.noteId,
        kbAttached: false,
        kbAttachError: error,
        syncedAt: Date.now()
      };
      if (r.unresolved.length) failedState.unresolved = r.unresolved.slice();
      this.settings.fileStates[file.path] = failedState;
      if (this._noteIndex) this._noteIndex.set(r.noteId, { title: title, path: file.path });
      if (saveNow) await this.saveSettings();
      console.warn('[ima-push] ' + file.path + ': ' + error);
      new Notice('知识库同步：' + error, 10000);
      return {
        result: 'failed', name: title, noteId: r.noteId, error: error, notified: true,
        reason: r.reason || '', reasonText: r.reasonText || '', unresolved: r.unresolved
      };
    }

    /* 新建的笔记默认在 IMA 笔记空间; 选了目标库就挂进去。
       4I: 挂库失败必须如实计失败, 但保留 noteId, 下次不会重复建孤儿。
       上次挂库失败的条目(kbAttached=false)即使内容没变也重试挂库;
       旧通道 fileState 的 kbId 与当前归一后 kbId 不一致时, 即使已有 noteId 也要重挂。 */
    const oldKbId = st && st.kbId ? String(st.kbId) : '';
    const kbRouteChanged = !!oldKbId && oldKbId !== String(kbId);
    const alreadyAttached = !!r.attached;
    const needAttach = !!kbId && !alreadyAttached && (r.mode === 'add' || r.mode === 'conflict'
      || !!(st && st.kbAttached === false) || kbRouteChanged);
    if (needAttach) {
      const attach = await this.attachNoteToKb(r.noteId, kbId);
      if (!attach.ok) {
        const kbName = this.kbDisplayName(kbId);
        const error = '笔记已建但未挂入库（知识库「' + kbName + '」：' +
          (attach.msg || ('code ' + attach.code)) + '）';
        const failedState = {
          pushHash: hash,
          kbId: kbId,
          uploadedName: title + '.md',
          mediaId: st && st.mediaId ? st.mediaId : '',
          noteId: r.noteId,
          kbAttached: false,
          kbAttachError: error,
          syncedAt: Date.now()
        };
        /* 4J: 挂库失败也要留下未解析清单, 下次重推时一并补引用 */
        if (r.unresolved.length) failedState.unresolved = r.unresolved.slice();
        this.settings.fileStates[file.path] = failedState;
        if (this._noteIndex) this._noteIndex.set(r.noteId, { title: title, path: file.path });
        if (saveNow) await this.saveSettings();
        console.warn('[ima-push] ' + file.path + ': ' + error);
        /* 批量推送和单篇推送都从这里走: 直接提示用户; pushCurrent 见 notified 后不再重复弹 */
        new Notice('知识库同步：' + error, 10000);
        return {
          result: 'failed', name: title, noteId: r.noteId, error: error, notified: true,
          unresolved: r.unresolved
        };
      }
    }

    const nextState = {
      pushHash: hash,
      kbId: kbId,
      uploadedName: title + '.md',
      mediaId: st && st.mediaId ? st.mediaId : '',
      noteId: r.noteId,
      /* 旧记录没有 kbAttached 标记时保持未知, 不把「没验证过」写成已挂库;
         新建/冲突另存/上次失败重试成功才明确写 true */
      kbAttached: (alreadyAttached || needAttach) ? true : (st && st.kbAttached),
      syncedAt: Date.now()
    };
    /* 4J: 未解析双链是"欠账", 下次同步据此强制重推补引用; 解析干净时清掉 */
    if (r.unresolved.length) nextState.unresolved = r.unresolved.slice();
    // 4M 远端 100006 默认跳过重建时，在记录上标 remoteDeleted 供追溯，重建成功后自然消失
    if (r.remoteDeleted) nextState.remoteDeleted = true;
    this.settings.fileStates[file.path] = nextState;
    if (this._noteIndex) this._noteIndex.set(r.noteId, { title: title, path: file.path });
    if (saveNow) await this.saveSettings();
    let result;
    if (r.mode === 'conflict') result = 'conflict';
    /* 4M: 500100「已在库」+ 正文确实变了 = 更新, 不能计成新增(created) */
    else if (r.reason === 'already_in_kb') result = (r.mode === 'rewritten') ? 'updated' : 'skipped';
    else if (r.mode === 'adopted' || r.mode === 'skipped' || r.mode === 'reattached') result = 'skipped';
    else result = 'created';
    return {
      result: result,
      name: file.basename || file.name,
      path: file.path,
      noteId: r.noteId,
      originalNoteId: r.originalNoteId || '',
      conflictTitle: r.title || '',
      reason: r.reason || '',
      reasonText: r.reasonText || '',
      remoteDeleted: !!r.remoteDeleted,
      unresolved: r.unresolved
    };
  }

  /* saveNow=false 时由批量调用方(processPushFiles)按检查点统一落盘;
     preHash: R-06 调用方(推送比对阶段)已按同一口径(stripFrontmatter 后正文)算好的 hash, 命中时跳过重复计算 */
  async pushFile(file, force, saveNow, preHash) {
    /* 防御性校验: 调用方(pushAll/processPushFiles/命令面板)已按规则过滤, 此处兜底防越权调用 */
    const inScope = this.inPushScope(file.path);
    if (!inScope && !this._sessionDefaultPush) return { result: 'skipped' };
    const info = fileTypeInfo(file.name);
    if (!info) return { result: 'skipped' };   // 不认识的扩展名, 跳过
    const route = this.authRoute();
    /* 会话只有笔记通道，没有 create_media / COS 上传；文件类条目需要 OpenAPI 凭据。
       4F 会话优先：已扫码登录时文件类跳过，OpenAPI 仅在未登录时兜底。 */
    if (info.media_type !== MEDIA_TYPE_MD && route !== 'openapi') {
      console.warn('[ima-push] 跳过文件类条目（需要 OpenAPI 凭据）: ' + file.path);
      return { result: 'skipped' };
    }
    /* 4I: 第一次进入推送前把规则归一成当前通道 id; 批量时只做一次 */
    if (!this._kbRoutingReady) await this.normalizeKbRouting();
    let rawMd = null;
    const h = info.media_type === MEDIA_TYPE_MD
      ? (typeof preHash === 'string' && preHash
          ? preHash
          : (await (async () => {
              rawMd = await vaultIO(this.app.vault.cachedRead(file), '读取 ' + file.name);
              const body = stripFrontmatter(rawMd);
              if (!body.trim()) return null;   // 空笔记 -> 跳过
              return hashStr(body);
            })()))
      : await hashBinaryFile(this.app, file);
    if (h === null) return { result: 'skipped' };
    if (info.media_type !== MEDIA_TYPE_MD) {
      const limit = SIZE_LIMITS[info.media_type];
      if (limit && file.stat.size > limit)
        throw new Error('超出 IMA 大小上限 ' + Math.round(limit / MB) + 'MB');
    }
    const st = this.settings.fileStates[file.path];
    const kbRes = this.resolvePushKb(file.path);
    if (kbRes.error) throw new Error(kbRes.error);
    let kbId = kbRes.kbId;
    /* 无同步规则只放行用户显式「Push 当前笔记」+ 已扫码登录的情况（普通笔记也可以），
        目标库取会话列表的第一个可写库(通常是「我的知识库」);
        批量/定时同步永远不放行, 保持「未命中规则不上传」的原判据 */
    if (!kbId) {
      if (!this._sessionDefaultPush || info.media_type !== MEDIA_TYPE_MD) return { result: 'skipped' };
      if (route !== 'session') return { result: 'skipped' };
      const state = this._kbRouteState;
      const kbs = state && state.route === 'session' ? state.list : await this.listSessionKbs();
      if (!kbs.length) throw new Error('这个 IMA 账号下没有可写入的知识库，请先在 IMA 里建一个');
      let pick = this._sessionDefaultPushKb;
      if (!pick || !pick.id || !kbs.some((k) => String(k.id) === String(pick.id))) pick = kbs[0];
      kbId = pick.id;
      /* 无规则推送不能无声: 明确告诉用户会落到哪个库 */
      if (!this._sessionDefaultPushKb)
        new Notice('知识库同步：当前笔记不在同步规则内，将上传到「' + (pick.name || pick.id) + '」', 6000);
    }

    await this.ensureKbInRoute(kbId);
    /* 上次挂库失败(kbAttached=false)的条目不能因内容没变而跳过, 否则永远停在孤儿状态 */
    const hasUnresolved = !!(st && Array.isArray(st.unresolved) && st.unresolved.length);
    /* 4J: 旧 OpenAPI import_doc 的 fileState 有 hash 但没有会话 noteId;
       会话路由下若按 hash 跳过, 这篇永远拿不到 noteId, 指向它的双链会一直 unresolved */
    const needsSessionNoteId = route === 'session' && info.media_type === MEDIA_TYPE_MD &&
      !(st && st.noteId);
    /* 4J: 上轮有双链没解析出来的文件欠一次补引用, 即使正文 hash 没变也重推;
       没有 unresolved 的文件仍按 hash 跳过 —— 绝不把 skipped 一律改成重推 */
    if (!force && !hasUnresolved && !needsSessionNoteId && st &&
        st.pushHash === h && st.kbId === kbId && st.kbAttached !== false)
      return { result: 'skipped' };

    /* 4L: 正文没变, 只是 kbId 归一/挂库失败/路由重挂这类元数据变化 —— 只重挂库。
       4B 冲突判断只对「正文真的改过」有意义; 这里不读 set_doc、不建冲突副本。 */
    if (info.media_type === MEDIA_TYPE_MD && st && st.noteId && st.pushHash === h &&
        !hasUnresolved && (String(st.kbId || '') !== String(kbId) || st.kbAttached === false)) {
      /* 4L/4M: 先看一眼远端。已删除/正文为空都不算"元数据变化",
         交给 pushNote 走重建/重写分支, 不能被这里的 attach-only 拦掉。 */
      let remoteNow = null;
      try { remoteNow = await notePush.fetchDoc((a, p) => this.imaCgi(a, p), String(st.noteId)); }
      catch (e) { remoteNow = null; }
      if (remoteNow && !remoteNow.isDeleted && !remoteNow.contentEmpty) {
        // 4M 在不在库只看 get_knowledge_list 成员，folder_id 恒空，不能当判据
        let inKbNow = null;
        try { inKbNow = await this.isNoteInKb(String(st.noteId), kbId); } catch (e) { inKbNow = null; }
        if (inKbNow === true) {
          st.kbId = kbId;
          st.kbAttached = true;
          delete st.kbAttachError;
          st.syncedAt = Date.now();
          if (this._noteIndex) this._noteIndex.set(String(st.noteId), { title: file.basename, path: file.path });
          if (saveNow) await this.saveSettings();
          return { result: 'skipped', name: file.name, attached: true, unresolved: [] };
        }
        if (inKbNow === false) {
          const attach = await this.attachNoteToKb(String(st.noteId), kbId);
          if (!attach.ok) {
            const error = '笔记已存在但未挂入库（知识库「' + this.kbDisplayName(kbId) + '」：' +
              (attach.msg || ('code ' + attach.code)) + '）';
            st.kbId = kbId;
            st.kbAttached = false;
            st.kbAttachError = error;
            st.syncedAt = Date.now();
            if (saveNow) await this.saveSettings();
            console.warn('[ima-push] ' + file.path + ': ' + error);
            new Notice('知识库同步：' + error, 10000);
            return { result: 'failed', name: file.name, error: error, notified: true, unresolved: [] };
          }
          st.kbId = kbId;
          st.kbAttached = true;
          delete st.kbAttachError;
          st.syncedAt = Date.now();
          if (this._noteIndex) this._noteIndex.set(String(st.noteId), { title: file.basename, path: file.path });
          if (saveNow) await this.saveSettings();
          return {
            result: 'skipped', name: file.name, attached: true,
            reason: 'kb_removed', reasonText: notePush.conflictReasonText('kb_removed'),
            unresolved: []
          };
        }
      }
    }

    /* 分流: 会话模式一律走内部笔记接口(add_doc/set_doc)，普通笔记也落成 fmt2 纯文本；
       OpenAPI 模式保留 import_doc 老路径，含 [[双链]] 时只能退化成纯文本。 */
    if (info.media_type === MEDIA_TYPE_MD) {
      if (rawMd === null) rawMd = await vaultIO(this.app.vault.cachedRead(file), '读取 ' + file.name);
      const body = stripFrontmatter(rawMd);
      const write = authGate.mdWriteRoute(route);
      if (write === 'session')
        return await this.pushNoteViaSession(file, rawMd, body, h, kbId, st, saveNow, force);
      if (write === 'none') {
        const g = this.authGate('pushAll');
        const e = new Error(g.message);
        e.code = 'NO_SESSION';
        throw e;
      }
      if (notePush.hasWikilinks(body))
        console.warn('[ima-push] 无扫码会话，' + file.path + ' 的双链将按纯文本导入（import_doc）');
    }

    /* 1. 同名检查 + 候选名: A.ext, A(1).ext ... A(20).ext, 批量查一次, 取第一个空闲 */
    const candidates = buildNameCandidates(file.name, 20);
    const rep = await this.api.checkRepeatedNames(kbId, null, candidates);
    let chosen = null;
    for (const name of candidates) {
      if (rep[name] === false) { chosen = name; break; }
    }
    if (!chosen) throw new Error('同名候选名全部被占用（' + candidates[0] + ' ~ ' + candidates[candidates.length - 1] + '）');

    /* 2. 上传链: create_media -> COS -> add_knowledge
          大文件(>100MB)不做 readBinary, 直接把绝对路径交给流式上传, 避免整文件进内存
          md 上传 stripFrontmatter 后的正文, 与上面 pushHash 的计算口径保持一致 */
    const absPath = vaultAbsPath(this.app, file.path);
    const useStream = !!absPath && info.media_type !== MEDIA_TYPE_MD && file.stat.size > STREAM_THRESHOLD;
    let data = null;
    if (!useStream) {
      if (info.media_type === MEDIA_TYPE_MD) {
        /* 与 pushHash 口径一致: 剥掉 frontmatter 再编码, slice() 保证 buffer 精确等于内容长度 */
        const body = stripFrontmatter(await vaultIO(this.app.vault.cachedRead(file), '读取 ' + file.name));
        data = new TextEncoder().encode(body).slice().buffer;
        /* N-3: md 此前被排除在大小上限检查之外(SIZE_LIMITS[7]=10MB 形同虚设),
           超限只能走到服务端才报错 —— 错误信息可读性差且浪费一次上传链路。
           这里按实际上传正文(已剥 frontmatter)的字节数本地判定, 直接给出可读错误 */
        const mdLimit = SIZE_LIMITS[MEDIA_TYPE_MD];
        if (mdLimit && data.byteLength > mdLimit)
          throw new Error('超出 IMA 大小上限 ' + Math.round(mdLimit / MB) + 'MB（md 正文 ' + data.byteLength + ' 字节）');
      } else {
        data = await vaultIO(this.app.vault.readBinary(file), '读取 ' + file.name);
      }
    }
    const title = chosen.replace(/\.[a-z0-9]+$/i, '');
    const mediaId = await uploadToKB(this.api, kbId, null, chosen, data, title, absPath, file.stat.size);

    const prevName = st && st.uploadedName;
    this.settings.fileStates[file.path] = {
      pushHash: h, kbId: kbId,
      uploadedName: chosen, mediaId: mediaId,
      syncedAt: Date.now()
    };
    if (saveNow) await this.saveSettings();
    /* 新文件或名字带序号都归为 created; 只有内容变了但名字仍空闲时算 renamed 场景的逆: 这里统一 */
    return { result: (prevName && prevName !== chosen) ? 'renamed' : 'created', name: chosen };
  }

  async pushCurrent() {
    const file = this.app.workspace.getActiveFile();
    if (!file) { new Notice('知识库同步：当前没有打开的笔记'); return; }
    if (this.settings.enablePush === false) { new Notice('知识库同步：上传方向已被开关关闭，如需上传请在设置里开启'); return; }
    const gate = this.authGate('pushCurrent');
    if (!gate.ok) { new Notice(gate.message); return; }
    const inScope = this.inPushScope(file.path);
    /* 扫码会话下允许零规则推送: 普通笔记/双链笔记都写进默认知识库；
       只有 OpenAPI 兜底时仍要求命中规则。 */
    if (!inScope && gate.route !== 'session') { new Notice('知识库同步：当前笔记不在任何同步规则的目录里'); return; }
    if (this.running) { this.busyNotice(); return; }
    this._kbRoutingReady = false;
    this._kbRouteState = null;
    this._kbMemberCache = null;
    this._kbAttachedThisBatch = null;
    this._kbRuleResolution = null;
    this._pushTargets = null;
    this._sessionDefaultPushKb = null;
    /* 4I: 无规则推送不再无声落到 listSessionKbs()[0]; 先取库名并明确告知用户 */
    if (!inScope) {
      let kbs;
      try { kbs = await this.listSessionKbs(); }
      catch (e) { new Notice('知识库同步：无法读取知识库列表（' + safeErrMsg(e) + '）'); return; }
      if (!kbs.length) { new Notice('知识库同步：这个 IMA 账号下没有可写入的知识库，请先在 IMA 里建一个'); return; }
      const pick = kbs[0];
      this._sessionDefaultPushKb = { id: pick.id, name: pick.name || pick.id };
      new Notice('知识库同步：当前笔记不在同步规则内，将上传到「' + (pick.name || pick.id) + '」', 6000);
    }
    this.beginRun('上传当前笔记');
    this.panel.start(1, '上传中');
    try {
      this._sessionDefaultPush = !inScope;
      this.panel.update(0, 1, file.name);
      const r = await this.pushFile(file, false, true);
      this.panel.update(1, 1, file.name);
      if (r.unresolved && r.unresolved.length)
        new Notice(this.unresolvedNoticeText([{ name: r.name || file.basename, targets: r.unresolved }]), 10000);
      if (r.result === 'skipped' && r.reason === 'deleted_remote') {
        const line = '《' + file.name + '》在 ima 侧已彻底删除，已跳过重建；要重建请点 Force re-push';
        new Notice('知识库同步：' + line, 10000);
        this.panel.finish(line, false);
      }
      else if (r.result === 'skipped' && r.reason === 'remote_changed') {
        /* 32b: 单篇推送也如实显示「远端已被外部改动，已跳过」, 不能误显示成「内容没变」 */
        const line = '《' + file.name + '》远端已被外部改动，已跳过';
        new Notice('知识库同步：' + line, 10000);
        this.panel.finish(line, false);
      }
      else if (r.result === 'updated') {
        /* 4M: 500100「已在库」也要把正文更新算成功, 不再报「已存在但未挂入库」 */
        const line = r.reasonText || '已在库，已更新正文';
        new Notice('知识库同步：' + line, 6000);
        this.panel.finish(line, false);
      }
      else if (r.result === 'skipped')
        this.panel.finish(inScope ? '内容没变，已跳过' : '当前笔记没有变化，已跳过', false);
      else if (r.result === 'failed') {
        const msg = r.error || '上传失败';
        this.panel.finish('上传失败：' + msg, true);
        /* 挂库失败已在 pushNoteViaSession 里弹过带库名的 Notice, 避免同一失败弹两次 */
        if (!r.notified) new Notice('知识库同步：' + msg, 8000);
      }
      else if (r.result === 'conflict') {
        /* 4L: 单篇推送也要把冲突原因写清楚, 不能只留一句"已上传" */
        const line = (r.name || file.name) + ' — 冲突原因（' + (r.reasonText || notePush.conflictReasonText(r.reason)) + '）';
        new Notice('知识库同步：' + line + '，原笔记未动，本地内容已另存为【冲突笔记】', 10000);
        this.panel.finish('检测到冲突：' + line, true);
      }
      else if (r.reason && ['kb_removed', 'empty_remote'].indexOf(r.reason) >= 0) {
        const line = (r.name || file.name) + ' — 冲突原因（' + (r.reasonText || notePush.conflictReasonText(r.reason)) + '）';
        new Notice('知识库同步：' + line, 10000);
        this.panel.finish(line, false);
      }
      else this.panel.finish('已上传为「' + r.name + '」', false);
    } catch (err) {
      this.panel.finish('上传失败：' + safeErrMsg(err), true);
      console.error('[ima-push]', err);
    } finally {
      this._sessionDefaultPush = false;
      this._sessionDefaultPushKb = null;
      this._kbRoutingReady = false;
      this._kbRouteState = null;
      this._kbMemberCache = null;
      this._kbAttachedThisBatch = null;
      this._kbRuleResolution = null;
      this._pushFiles = null;
      this.endRun();
    }
  }
}

/* ---------- 选择弹窗统一样式 (东东 2026-09-11 定) ----------
   目录弹窗(单选/多选)与知识库弹窗共用同一套尺寸与样式, 宽度收窄到 25%;
   单选/多选行外观完全统一 = 勾选框行; 单选仅逻辑不同(整行点击即选中并清掉其它)。 */
const PICKER_W = '25%';
const PICKER_TITLE = 'margin:0 0 4px;';
const PICKER_DESC = 'font-size:var(--font-ui-smaller);color:var(--text-muted);margin:0 0 10px;';
const PICKER_WRAP = 'max-height:320px;overflow-y:auto;border:1px solid var(--background-modifier-border);border-radius:8px;padding:4px 10px;background:var(--background-primary);';
const PICKER_ROW = 'display:flex;align-items:center;gap:8px;padding:5px 0;cursor:pointer;font-size:0.92em;color:var(--text-normal);';
/* 单选行(接收方): 与多选行完全同风格(勾选框外观, 东东 2026-09-11 定: 统一所有选择框风格),
   区别仅在逻辑——点整行即选中并清掉其它, 选中行淡色高亮 */
const PICKER_ROW_SEL = PICKER_ROW + 'user-select:none;';
const PICKER_BOX = 'accent-color:var(--interactive-accent);margin:0;cursor:pointer;';
const PICKER_FOOT = 'display:flex;justify-content:flex-end;gap:8px;margin-top:14px;';
/* 统一弹窗宽度: 覆盖 Obsidian 默认 --modal-width / --modal-max-width */
const applyPickerWidth = (modalEl) => { modalEl.style.width = PICKER_W; modalEl.style.maxWidth = PICKER_W; modalEl.style.minWidth = '360px'; };
/* 单选接收方(← 行的目录 / → 行的知识库)统一成与多选弹窗一致的「选择…」按钮框外观,
   不再用原生 select(Windows 原生下拉不跟随主题配色), 点击弹出同风格选择窗。 */
const PICKER_TRIGGER = 'border:1px solid var(--background-modifier-border);border-radius:6px;padding:3px 7px;background:var(--background-primary);cursor:pointer;display:flex;align-items:center;gap:4px;box-sizing:border-box;overflow:hidden;';

/* ---------- 目录选择弹窗(单选/多选) ----------
   用 Obsidian 原生 Modal 承载选择: 由 Obsidian 自己插入到最上层, 不再受设置面板
   遮挡 / position:fixed 定位漂移影响。勾选即时生效(写 dirMappings 行)。 */
/* N-8: 弹窗 onDone(保存勾选结果)的失败不得静默吞掉 ——
   用户勾了却没落盘(saveSettings 磁盘错误)会毫无感知, 此处统一记日志 + Notice 提示 */
function doneGuard(p) {
  return Promise.resolve(p).catch(e => {
    console.error('[ima-sync] 保存选择失败:', e);
    new Notice('保存失败：' + safeErrMsg(e));
  });
}

class DirPickerModal extends Modal {
  /* single=true 用于 ← 拉取行: 目录此时是接收方, 只能选一个 */
  constructor(app, tree, selected, onDone, single) {
    super(app);
    this.tree = tree || [];
    this.cur = new Set(selected || []);
    /* 拍平所有目录路径, 用于判定「已选但不在当前树」的缺失项 */
    const flat = new Set();
    const flatWalk = (nodes) => (nodes || []).forEach(n => { flat.add(n.path); flatWalk(n.children); });
    flatWalk(this.tree);
    this.flat = flat;
    this.expanded = new Set(); /* 默认全折叠, 点箭头展开 */
    this.onDone = onDone || (() => {});
    this.single = !!single;
  }

  onOpen() {
    const { contentEl } = this;
    contentEl.empty();
    applyPickerWidth(this.modalEl);
    contentEl.createEl('h3', { text: this.single ? '选择 Obsidian 目录（单选）' : '选择 Obsidian 目录（可多选）' })
      .style.cssText = PICKER_TITLE;
    contentEl.createEl('div', { text: this.single
      ? '← 拉取方向：知识库 → 本地目录，接收方只能一个目录，点一下即选中。'
      : '→ 上传方向：目录 → 知识库，可勾选多个目录；点 ▶ 展开子目录，勾选父目录即同步其下全部内容。' })
      .style.cssText = PICKER_DESC;

    const wrap = contentEl.createEl('div');
    wrap.style.cssText = PICKER_WRAP;
    const extra = contentEl.createEl('div');
    extra.style.cssText = 'margin-top:12px;font-size:0.85em;color:var(--text-muted);';

    const render = () => {
      wrap.empty(); extra.empty();
      if (!this.tree.length) {
        wrap.createEl('div', { text: 'vault 根目录下没有子文件夹' })
          .style.cssText = 'font-size:0.9em;color:var(--text-faint);padding:6px 0;';
      }
      const self = this;
      const drawNode = (node, depth) => {
        const hasKids = !!(node.children && node.children.length);
        const sel = self.cur.has(node.path);
        const isOpen = self.expanded.has(node.path);
        const rowEl = wrap.createEl('div');
        rowEl.style.cssText = (self.single ? PICKER_ROW_SEL : PICKER_ROW)
          + 'padding-left:' + (depth * 16 + 4) + 'px;'
          + (sel && self.single ? 'background:var(--interactive-accent-hover,rgba(120,120,240,.15));border-radius:6px;' : '');
        /* 展开箭头(仅含子目录的节点才有); 叶子节点用占位点对齐 */
        if (hasKids) {
          const arrow = rowEl.createEl('span', { text: isOpen ? '▼' : '▶' });
          arrow.style.cssText = 'cursor:pointer;width:16px;flex:0 0 16px;display:inline-block;color:var(--text-muted);font-size:0.8em;text-align:center;';
          arrow.onclick = (ev) => { ev.stopPropagation(); if (isOpen) self.expanded.delete(node.path); else self.expanded.add(node.path); render(); };
        } else {
          const dot = rowEl.createEl('span', { text: '·' });
          dot.style.cssText = 'width:16px;flex:0 0 16px;display:inline-block;color:var(--text-faint);font-size:0.9em;text-align:center;';
        }
        /* 单选=整行点选(无方框); 多选=勾选框(东东 2026-09-11 定) */
        if (self.single) {
          const nameEl = rowEl.createEl('span', { text: node.name });
          if (sel) rowEl.createEl('span', { text: '✓' }).style.cssText = 'margin-left:auto;color:var(--interactive-accent);font-weight:600;';
          rowEl.onclick = () => {
            self.cur.clear();
            if (!sel) self.cur.add(node.path);
            doneGuard(self.onDone([...self.cur]));
            render();
          };
        } else {
          const cb = rowEl.createEl('input');
          cb.type = 'checkbox';
          cb.checked = sel;
          cb.style.cssText = PICKER_BOX;
          rowEl.createEl('span', { text: node.name });
          cb.onchange = () => {
            if (cb.checked) self.cur.add(node.path); else self.cur.delete(node.path);
            doneGuard(self.onDone([...self.cur]));
            render();
          };
        }
      };
      const walkRender = (nodes, depth) => {
        (nodes || []).forEach(n => {
          drawNode(n, depth);
          if (n.children && n.children.length && self.expanded.has(n.path)) walkRender(n.children, depth + 1);
        });
      };
      walkRender(self.tree, 0);
      /* 已选但不在当前目录树中的(目录被改名/删除), 单独列出以便移除 */
      const missing = [...self.cur].filter(d => !self.flat.has(d));
      if (missing.length) {
        extra.createEl('div', { text: '已选但不在当前目录树中：' });
        missing.forEach(d => {
          const b = extra.createEl('button', { text: d + ' ✕' });
          b.style.cssText = 'margin:4px 4px 0 0;font-size:0.9em;';
          b.onclick = () => { self.cur.delete(d); doneGuard(self.onDone([...self.cur])); render(); };
        });
      }
    };
    render();

    const row = contentEl.createEl('div');
    row.style.cssText = PICKER_FOOT;
    if (this.single) {
      row.createEl('button', { text: '清空' }).onclick = () => {
        this.cur.clear(); doneGuard(this.onDone([])); render();
      };
    }
    row.createEl('button', { text: '完成', cls: 'mod-cta' }).onclick = () => this.close();
  }

  onClose() { this.contentEl.empty(); }
}

/* ---------- 知识库选择弹窗(单选/多选) ----------
   ← 拉取行的知识库是发起方, 可多选; → 上传行的知识库是接收方, single=true 单选。
   两个方向共用本弹窗, 与目录弹窗同风格(东东 2026-09-11 定: 单选不用原生 select)。 */
class KbPickerModal extends Modal {
  constructor(app, kbs, selected, onDone, single) {
    super(app);
    this.kbs = kbs || [];
    this.cur = new Map((selected || []).filter(k => k && k.id).map(k => [k.id, k.name || k.id]));
    this.onDone = onDone || (() => {});
    this.single = !!single;
  }

  onOpen() {
    const { contentEl } = this;
    contentEl.empty();
    applyPickerWidth(this.modalEl);
    contentEl.createEl('h3', { text: this.single ? '选择 IMA 知识库（单选）' : '选择 IMA 知识库（可多选）' }).style.cssText = PICKER_TITLE;
    contentEl.createEl('div', { text: this.single
      ? '→ 上传方向：本地目录 → 知识库，接收方只能一个库，点一下即选中。'
      : '← 拉取方向：知识库 → 本地目录，可勾选多个源库，全部拉回本行选定的那一个目录。' })
      .style.cssText = PICKER_DESC;

    const wrap = contentEl.createEl('div');
    wrap.style.cssText = PICKER_WRAP;
    const extra = contentEl.createEl('div');
    extra.style.cssText = 'margin-top:12px;font-size:0.85em;color:var(--text-muted);';

    const render = () => {
      wrap.empty(); extra.empty();
      if (!this.kbs.length) {
        wrap.createEl('div', { text: '知识库列表为空：请先关掉本窗，点上方「刷新知识库列表」' })
          .style.cssText = 'font-size:0.9em;color:var(--text-faint);padding:6px 0;';
      }
      this.kbs.forEach(k => {
        const sel = this.cur.has(k.id);
        /* 多选=勾选框行; 单选=无方框, 整行可点, 选中行淡色高亮+行尾✓ (与目录弹窗同风格) */
        if (this.single) {
          const rowEl = wrap.createEl('div');
          rowEl.style.cssText = PICKER_ROW_SEL
            + (sel ? 'background:var(--interactive-accent-hover,rgba(120,120,240,.15));border-radius:6px;' : '');
          rowEl.createEl('span', { text: k.name });
          if (sel) rowEl.createEl('span', { text: '✓' }).style.cssText = 'margin-left:auto;color:var(--interactive-accent);font-weight:600;';
          rowEl.onclick = () => {
            this.cur.clear();
            if (!sel) this.cur.set(k.id, k.name);
            doneGuard(this.onDone(this.pick()));
            render();
          };
          return;
        }
        const lab = wrap.createEl('label');
        lab.style.cssText = PICKER_ROW;
        const cb = lab.createEl('input');
        cb.type = 'checkbox';
        cb.checked = sel;
        cb.style.cssText = PICKER_BOX;
        lab.createEl('span', { text: k.name });
        cb.onchange = () => {
          if (cb.checked) this.cur.set(k.id, k.name); else this.cur.delete(k.id);
          doneGuard(this.onDone(this.pick()));
          render();
        };
      });
      /* 已选但不在当前列表中的(知识库被删/列表未加载), 单独列出以便移除 */
      const missing = [...this.cur.keys()].filter(id => !this.kbs.some(k => k.id === id));
      if (missing.length) {
        extra.createEl('div', { text: '已选但不在当前列表中：' });
        missing.forEach(id => {
          const b = extra.createEl('button', { text: this.cur.get(id) + ' ✕' });
          b.style.cssText = 'margin:4px 4px 0 0;font-size:0.9em;';
          b.onclick = () => { this.cur.delete(id); doneGuard(this.onDone(this.pick())); render(); };
        });
      }
    };
    render();

    const row = contentEl.createEl('div');
    row.style.cssText = PICKER_FOOT;
    if (this.single) {
      row.createEl('button', { text: '清空' }).onclick = () => {
        this.cur.clear(); doneGuard(this.onDone([])); render();
      };
    }
    row.createEl('button', { text: '完成', cls: 'mod-cta' }).onclick = () => this.close();
  }

  /* 按 kbList 原顺序返回 [{id,name}], 列表外的追加在后面 */
  pick() {
    const out = [];
    this.kbs.forEach(k => { if (this.cur.has(k.id)) out.push({ id: k.id, name: k.name }); });
    [...this.cur.keys()].forEach(id => { if (!out.some(o => o.id === id)) out.push({ id, name: this.cur.get(id) }); });
    return out;
  }

  onClose() { this.contentEl.empty(); }
}

/* ---------- settings tab ---------- */

/* 扫码登录弹窗: 二维码在 Obsidian 界面里直接显示, 不落盘、不经过聊天转发。
   关闭弹窗即停止轮询; 重新生成会作废旧二维码。 */
class ImaQrLoginModal extends Modal {
  constructor(app, plugin, onLogin) {
    super(app);
    this.plugin = plugin;
    this.onLogin = onLogin;
    this.closed = false;
    this.attempt = 0;
  }

  onOpen() {
    const { contentEl } = this;
    contentEl.empty();
    contentEl.createEl('h3', { text: '扫码登录 IMA' });
    contentEl.createEl('p', {
      text: '用微信扫描下方二维码并在手机上确认。二维码只显示在这个窗口里，不会保存到文件。'
    });
    const box = contentEl.createDiv();
    box.style.cssText = 'display:flex;justify-content:center;margin:12px 0;';
    const img = box.createEl('img');
    img.style.cssText = 'width:220px;height:220px;image-rendering:pixelated;background:#fff;padding:8px;border-radius:8px;';
    const status = contentEl.createEl('p', { text: '正在获取二维码…' });
    status.style.cssText = 'text-align:center;color:var(--text-muted);min-height:1.4em;';
    const btns = contentEl.createDiv();
    btns.style.cssText = 'display:flex;gap:8px;justify-content:flex-end;';
    const retry = btns.createEl('button', { text: '重新生成' });
    const cancel = btns.createEl('button', { text: '取消' });
    cancel.onclick = () => this.close();
    retry.onclick = () => this.run(img, status);
    this.run(img, status);
  }

  async run(img, status) {
    const mine = ++this.attempt;
    status.setText('正在获取二维码…');
    try {
      const s = await imaSession.startLogin({
        request: (u, o) => this.plugin.imaRequest(u, o),
        shouldStop: () => this.closed || mine !== this.attempt,
        onQr: (q) => {
          if (this.closed || mine !== this.attempt) return;
          img.src = 'data:image/png;base64,' + Buffer.from(q.png).toString('base64');
          status.setText('等待扫码…');
        },
        onScanned: () => {
          if (this.closed || mine !== this.attempt) return;
          status.setText('已扫码，请在手机上确认…');
        }
      });
      if (this.closed || mine !== this.attempt) return;
      this.plugin.settings.imaSession = s;
      await this.plugin.saveSettings();
      this.plugin._sessionKbs = null;
      /* 弹窗先翻成「已登录」，设置页同步重绘；1.2 秒后自动关闭，不需要用户手关 */
      status.setText('登录成功：已登录 IMA');
      if (typeof this.onLogin === 'function') this.onLogin();
      new Notice('IMA 登录成功');
      if (this._closeTimer) clearTimeout(this._closeTimer);
      this._closeTimer = setTimeout(() => this.close(), 1200);
    } catch (e) {
      if (this.closed || mine !== this.attempt) return;
      status.setText('登录失败：' + safeErrMsg(e));
    }
  }

  onClose() {
    this.closed = true;
    if (this._closeTimer) clearTimeout(this._closeTimer);
    this.contentEl.empty();
  }
}

class ImaPushSettingTab extends PluginSettingTab {
  constructor(app, plugin) {
    super(app, plugin);
    this.plugin = plugin;
    this.kbList = null;
    this._kbTried = false;
    this._lastRoute = null;
  }

  async display() {
    const { containerEl } = this;
    /* 4I: 当前认证路由变了就清空旧列表, 不让 OpenAPI 的 ima_kb_ 与会话 id 在同一页混用 */
    const route = this.plugin.authRoute();
    if (this._lastRoute !== route) {
      this._lastRoute = route;
      this.kbList = null;
      this._kbTried = false;
    }
    /* 扫码成功/退出登录后会话状态会变；清掉一次性的知识库预载标记，
       设置页下一次重绘立刻按新状态取列表，不用等用户手动重开设置页。 */
    const sessState = imaSession.status(this.plugin.settings.imaSession);
    if (this._lastSessState !== sessState) {
      this._lastSessState = sessState;
      this._kbTried = false;
      this.kbList = null;
    }
    /* N-7: 先渲染 UI, 再后台拉知识库列表 —— 旧版在此 await, 弱网时设置页白屏最长 30s。
       现改为: 立刻渲染完整界面, 后台拉完再重渲染一次补上下拉选项;
       只自动预载一次(_kbTried), 失败不再重试(点「测试连接/刷新」仍可手动触发) */
    if (!this.kbList && !this._kbTried && route !== 'none') {
      this._kbTried = true;
      /* 会话优先: 只调 listSessionKbs, 不先碰 OpenAPI, 避免同名同 id 两套库混排 */
      this.plugin.loadKbListForRoute()
        .then((res) => {
          this.kbList = res.list || [];
          return this.plugin.normalizeKbRouting({ list: this.kbList, route: res.route, persist: true }).catch(() => null);
        })
        .then(() => { this.display(); })
        .catch(() => { /* 静默: 凭据/会话无效时由登录行或「测试连接」给出明确报错 */ });
    }
    containerEl.empty();
    containerEl.createEl('h2', { text: 'IMA 知识库同步设置（Obsidian ↔ IMA 双向）' });
    /* 版本号/署名不放插件列表(会被截断), 改在设置页顶部以弱化小字展示 */
    const _ver = (this.plugin.manifest && this.plugin.manifest.version) || '';
    if (_ver) containerEl.createEl('div', { text: 'v' + _ver + '　作者:杨宇轩' })
      .style.cssText = 'color:var(--text-muted);font-size:0.8em;margin:-10px 0 12px;';

    /* 认证主路径: 扫码会话。内联引用(add_doc/set_doc)只能走它, OpenAPI 仅作无会话时的老路径 */
    const sessDesc = imaSession.describe(this.plugin.settings.imaSession);
    const sessSetting = new Setting(containerEl)
      .setName('IMA 账号（扫码登录）')
      .setDesc(sessDesc.text + '　推送带 [[双链]] 的笔记、拉取内部笔记都依赖这个会话，不需要开放平台凭据。');
    sessSetting.addButton(b => b
      .setButtonText(sessDesc.state === 'none' || sessDesc.state === 'expired' ? '扫码登录' : '重新扫码')
      .setCta()
      .onClick(() => new ImaQrLoginModal(this.app, this.plugin, () => this.display()).open()));
    if (sessDesc.state !== 'none') {
      sessSetting.addButton(b => b
        .setButtonText('退出登录')
        .onClick(async () => {
          this.plugin.settings.imaSession = null;
          this.plugin._sessionKbs = null;
          await this.plugin.saveSettings();
          new Notice('已退出 IMA 登录');
          this.display();
        }));
    }

    new Setting(containerEl).setName('Client ID').addText(t => t
      .setPlaceholder('ima OpenAPI Client ID')
      .setValue(this.plugin.settings.clientId)
      .onChange(async v => { this.plugin.settings.clientId = v.trim(); await this.plugin.saveSettings(); }));

    /* VULN-02: 设置页显著警告密钥明文落盘风险 */
    new Setting(containerEl).setName('API Key')
      .setDesc('明文保存在插件 data.json。请勿把 vault 推送到公开仓库或未加密云盘（.obsidian 目录会被一并上传）；建议在 .gitignore 中忽略 .obsidian/plugins/tencent-ima-sync/data.json')
      .addText(t => {
        t.inputEl.type = 'password';
        t.setPlaceholder('ima OpenAPI API Key')
          .setValue(this.plugin.settings.apiKey)
          .onChange(async v => { this.plugin.settings.apiKey = v.trim(); await this.plugin.saveSettings(); });
      });

    new Setting(containerEl).setName('测试连接').setDesc('按当前登录通道验证账号并拉取知识库列表').addButton(b => b
      .setButtonText('测试')
      .onClick(async () => {
        b.setDisabled(true);
        try {
          const res = await this.plugin.loadKbListForRoute({ fresh: true });
          this.kbList = res.list;
          await this.plugin.normalizeKbRouting({ list: this.kbList, route: res.route, persist: true });
          new Notice('连接成功：当前' + this.plugin.kbRouteLabel(res.route) + '有 ' + this.kbList.length + ' 个知识库');
          this.display();
        } catch (e) {
          new Notice('连接失败：' + safeErrMsg(e));
        }
        b.setDisabled(false);
      }));

    new Setting(containerEl).setName('刷新知识库列表').setDesc('从当前登录通道重新拉取可写入的 IMA 知识库，供下方知识库下拉框共用；首次配置或新建知识库后点一次即可').addButton(b => b
      .setButtonText('刷新')
      .onClick(async () => {
        b.setDisabled(true);
        try {
          const res = await this.plugin.loadKbListForRoute({ fresh: true });
          this.kbList = res.list;
          const norm = await this.plugin.normalizeKbRouting({ list: this.kbList, route: res.route, persist: true });
          new Notice(norm.changed ? '知识库列表已刷新：规则里的旧库 id 已按名称归一到当前通道' : '知识库列表已刷新');
          this.display();
        } catch (e) {
          new Notice('拉取失败：' + safeErrMsg(e));
        }
        b.setDisabled(false);
      }));

    /* 传输规则和策略: 原「传输规则」「传输策略」两项合并(东东 2026-09-11 定)。
       执行顺序固定「按同步规则表的排列顺序依次执行」, 故不再提供全局先推/先拉的选项。
       说明文字按东东要求多行排版: 标题占一行, 内容逐行换行, 同步策略/同步命令用行内加粗标签 */
    {
      const s = new Setting(containerEl).setName('传输规则和策略').setDesc('');
      const _d = s.descEl;
      const _line = (label, text) => {
        const div = _d.createEl('div');
        div.style.cssText = 'margin:2px 0;line-height:1.55;';
        if (label) {
          const b = div.createEl('span', { text: label + '：' });
          b.style.cssText = 'font-weight:600;';
        }
        div.createEl('span', { text });
      };
      _line('双向同步', '本地没有 → 新增；同名同内容 → 跳过；同名不同内容 → 跳过不覆盖；自动编号 name(1)、name(2)。');
      _line('同步策略', '按目录顺序的排列顺序自上而下依次执行。');
      _line('同步命令', '命令面板搜 Push、Pull、Sync，左侧竖栏「杨」图标 / 右下角「杨 ⇅」按钮。');
    }

    /* ================= 同步规则 (v0.7.0): 上传/拉取合并为一张规则表 =================
       每行: [Obsidian 目录(多选)] [方向箭头 →/←] [IMA 知识库(限宽)] [定时 HH:MM 可空] [✕] */
    containerEl.createEl('h3', { text: '同步内容' });

    /* vault 根下全部一级文件夹, 供目录多选 */
    /* 递归构建 vault 目录树(含子目录), 供目录选择弹窗树形展开(东东 2026-09-11 要求) */
    const getDirTree = () => {
      const build = (folder, prefix) => (folder.children || [])
        .filter(f => f.children)
        .map(f => {
          const p = prefix ? prefix + '/' + f.name : f.name;
          return { name: f.name, path: p, children: build(f, p) };
        });
      return build(this.app.vault.getRoot(), '').sort((a, b) => a.name.localeCompare(b.name, 'zh-CN'));
    };

    /* 目录控件: 已选目录以标签展示, 点一下展开全部一级目录选择
       single=true (← 拉取行: 目录是接收方) 时只能选一个。
       VULN-04: 读写统一走 ruleDirs/setRuleDirs(数组), 不再手工逗号拆合 */
    const makeDirPicker = (row, r, single) => {
      const box = row.createEl('div');
      box.style.cssText = 'flex:0 0 200px;min-width:0;max-width:200px;height:30px;overflow-x:auto;overflow-y:hidden;scrollbar-width:none;-ms-overflow-style:none;box-sizing:border-box;border:1px solid var(--background-modifier-border);border-radius:6px;padding:3px 6px;background:var(--background-primary);cursor:pointer;display:flex;flex-wrap:nowrap;gap:3px;align-items:center;white-space:nowrap;';
      box.setAttribute('title', single ? '点击选择 Obsidian 目录（单选：拉取的落地目录）' : '点击选择 Obsidian 目录（可多选）');
      const redraw = () => {
        box.empty();
        const dirs = this.plugin.ruleDirs(r);
        if (!dirs.length) {
          box.createEl('span', { text: '选择目录…' }).style.cssText = 'color:var(--text-faint);font-size:0.85em;';
        } else {
          /* 多目录: 只显示第一个标签 +N(N=其余数量), 与知识库多选框同风格(东东 2026-09-11 定) */
          const shown = dirs.slice(0, 1);
          const hidden = dirs.length - shown.length;
          shown.forEach(d => {
            const tag = box.createEl('span');
            tag.style.cssText = 'flex:0 0 auto;display:inline-flex;align-items:center;gap:4px;background:var(--background-modifier-hover);border-radius:10px;padding:1px 8px;font-size:0.78em;color:var(--text-normal);max-width:184px;';
            const label = d.length > 18 ? d.slice(0, 17) + '…' : d;
            tag.setAttribute('title', dirs.join('\n'));
            tag.appendChild(document.createTextNode(label));
            const x = tag.createEl('span', { text: '×' });
            x.style.cssText = 'cursor:pointer;font-weight:700;color:var(--text-muted);';
            x.onclick = async (ev) => {
              ev.stopPropagation();
              this.plugin.setRuleDirs(r, this.plugin.ruleDirs(r).filter(v => v !== d));
              await this.plugin.saveSettings(); redraw();
            };
          });
          if (hidden > 0) {
            /* 角标直接显示目录总数(3 个目录显示 3, 不是 +2); 配色与知识库框 +N 一致(主题强调色), 不再用灰色(东东 2026-09-11 定) */
            const more = box.createEl('span', { text: String(dirs.length) });
            more.style.cssText = 'flex:0 0 auto;display:inline-flex;align-items:center;border-radius:8px;padding:0 6px;font-size:0.72em;line-height:1.5;color:var(--text-on-accent);background:var(--interactive-accent);';
            more.setAttribute('title', dirs.join('\n'));
          }
        }
        box.createEl('span', { text: '▾' }).style.cssText = 'color:var(--text-muted);font-size:0.8em;margin-left:auto;flex:0 0 auto;';
      };
      redraw();
      box.onclick = (ev) => {
        ev.stopPropagation();
        /* 用 Obsidian 原生 Modal 承载选择: 由 Obsidian 插到最上层, 不再被设置面板遮挡 */
        new DirPickerModal(this.app, getDirTree(), this.plugin.ruleDirs(r), async (list) => {
          this.plugin.setRuleDirs(r, list);
          await this.plugin.saveSettings();
          redraw();
        }, single).open();
      };
    };

    const _ruleWrap = containerEl.createEl('div');
    const renderRules = () => {
      _ruleWrap.empty();
      const rules = this.plugin.settings.dirMappings || (this.plugin.settings.dirMappings = []);
      /* 表头 */
      const head = _ruleWrap.createEl('div');
      head.style.cssText = 'display:flex;gap:8px;align-items:center;justify-content:center;font-size:0.75em;color:var(--text-faint);margin:0 0 2px;padding:0 2px;';
      /* 表头文字全部居中, 与各自正下方的框中线对齐(东东 2026-09-11 定) */
      head.createEl('span', { text: 'Obsidian 目录' }).style.cssText = 'flex:0 0 200px;min-width:0;max-width:200px;overflow:hidden;white-space:nowrap;text-align:center;';
      head.createEl('span', { text: '方向' }).style.cssText = 'flex:0 0 30px;text-align:center;';
      head.createEl('span', { text: 'IMA 知识库' }).style.cssText = 'flex:0 0 200px;min-width:0;max-width:200px;overflow:hidden;white-space:nowrap;text-align:center;';
      head.createEl('span', { text: '定时' }).style.cssText = 'flex:0 0 64px;text-align:center;';
      head.createEl('span', { text: '' }).style.cssText = 'flex:0 0 28px;';
      rules.forEach((r, idx) => {
        const isPull = r.direction === 'pull';
        const row = _ruleWrap.createEl('div');
        row.style.cssText = 'display:flex;gap:8px;align-items:center;justify-content:center;margin:6px 0;';
        /* ① 目录: → 行多选(发起方); ← 行单选(接收方) */
        makeDirPicker(row, r, isPull);
        /* ② 方向箭头: 点击切换 →/← */
        const dirBtn = row.createEl('button', { text: isPull ? '←' : '→' });
        dirBtn.style.cssText = 'flex:0 0 30px;min-width:30px;height:30px;font-size:17px;font-weight:700;line-height:1;padding:0;cursor:pointer;color:' + (isPull ? 'var(--color-green,#1f883d)' : 'var(--color-red,#d0342c)') + ';';
        dirBtn.setAttribute('title', isPull ? '拉取：IMA 知识库 → Obsidian 目录（点击切换为上传）' : '上传：Obsidian 目录 → IMA 知识库（点击切换为拉取）');
        dirBtn.onclick = async () => {
          r.direction = isPull ? 'push' : 'pull';
          /* 方向决定谁是发起方, 接收方只能一个: 切到 ← 收敛目录, 切回 → 收敛知识库 */
          if (r.direction === 'pull') {
            const ds = this.plugin.ruleDirs(r);
            if (ds.length > 1) {
              this.plugin.setRuleDirs(r, ds.slice(0, 1));
              new Notice('拉取方向只能有一个接收目录，已保留「' + ds[0] + '」');
            }
          } else if (isPull) {
            const ks = this.plugin.ruleKbs(r);
            if (ks.length > 1) {
              this.plugin.setRuleKbs(r, ks, true);
              new Notice('上传方向只能有一个接收知识库，已保留「' + ks[0].name + '」');
            }
          }
          await this.plugin.saveSettings(); renderRules();
        };
        /* ③ 知识库: ← 行 = 发起方(多选弹窗); → 行 = 接收方(单选, 同风格弹窗, 不再用原生 select) */
        if (isPull) {
          const kbox = row.createEl('div');
          kbox.style.cssText = 'flex:0 0 200px;min-width:0;max-width:200px;height:30px;' + PICKER_TRIGGER;
          const redrawKb = () => {
            kbox.empty();
            const kbs = this.plugin.ruleKbs(r);
            if (!kbs.length) {
              kbox.createEl('span', { text: '选择知识库…' }).style.cssText = 'color:var(--text-faint);font-size:0.85em;';
            } else {
              const n = kbs[0].name;
              kbox.createEl('span', { text: n.length > 16 ? n.slice(0, 15) + '…' : n })
                .style.cssText = 'font-size:0.85em;color:var(--text-normal);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;';
              if (kbs.length > 1) {
                kbox.createEl('span', { text: '+' + (kbs.length - 1) })
                  .style.cssText = 'flex:0 0 auto;font-size:0.72em;line-height:1.5;color:var(--text-on-accent);background:var(--interactive-accent);border-radius:8px;padding:0 5px;';
              }
            }
            kbox.createEl('span', { text: '▾' }).style.cssText = 'color:var(--text-muted);font-size:0.8em;margin-left:auto;';
            kbox.setAttribute('title', kbs.length ? kbs.map(k => k.name).join('\n') : '点击选择源知识库（可多选）');
          };
          redrawKb();
          kbox.onclick = (ev) => {
            ev.stopPropagation();
            new KbPickerModal(this.app, this.kbList || [], this.plugin.ruleKbs(r), async (list) => {
              this.plugin.setRuleKbs(r, list, false);
              await this.plugin.saveSettings();
              redrawKb();
            }).open();
          };
        } else {
          const kb2 = row.createEl('div');
          kb2.style.cssText = 'flex:0 0 200px;min-width:0;max-width:200px;height:30px;' + PICKER_TRIGGER;
          const redrawKb2 = () => {
            kb2.empty();
            if (!r.kbId) {
              kb2.createEl('span', { text: '选择知识库…' }).style.cssText = 'color:var(--text-faint);font-size:0.85em;';
            } else {
              const n = r.kbName || r.kbId;
              kb2.createEl('span', { text: n.length > 16 ? n.slice(0, 15) + '…' : n })
                .style.cssText = 'font-size:0.85em;color:var(--text-normal);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;';
            }
            kb2.createEl('span', { text: '▾' }).style.cssText = 'color:var(--text-muted);font-size:0.8em;margin-left:auto;';
            kb2.setAttribute('title', r.kbName || '点击选择知识库（接收方只能一个）');
          };
          redrawKb2();
          kb2.onclick = (ev) => {
            ev.stopPropagation();
            const cur = r.kbId ? [{ id: r.kbId, name: r.kbName || r.kbId }] : [];
            new KbPickerModal(this.app, this.kbList || [], cur, async (list) => {
              this.plugin.setRuleKbs(r, list, true);
              await this.plugin.saveSettings();
              redrawKb2();
            }, true).open();
          };
        }
        /* ④ 行级定时: 宽度只够 HH:MM */
        const tm = row.createEl('input');
        tm.type = 'text'; tm.placeholder = 'HH:MM'; tm.value = r.time || '';
        tm.style.cssText = 'flex:0 0 64px;width:64px;min-width:64px;height:30px;padding:0 4px;text-align:center;font-variant-numeric:tabular-nums;box-sizing:border-box;';
        tm.setAttribute('title', '留空 = 仅手动触发；填 09:00 这类时刻 = 每天到点自动跑本行');
        tm.onchange = async () => {
          const v = tm.value.trim();
          if (v && !this.plugin.normTime(v)) { new Notice('时间格式应为 HH:MM（24 小时制），如 09:00 / 21:30'); tm.value = r.time || ''; return; }
          r.time = v ? this.plugin.normTime(v) : '';
          r.timerDone = '';
          await this.plugin.saveSettings();
        };
        /* ⑤ 删行 */
        const del = row.createEl('button', { text: '✕' });
        del.style.cssText = 'flex:0 0 28px;height:30px;padding:0;';
        del.onclick = async () => { rules.splice(idx, 1); await this.plugin.saveSettings(); renderRules(); };
      });
      const add = _ruleWrap.createEl('button', { text: '+ 添加规则' });
      add.style.cssText = 'margin-top:6px;';
      add.onclick = async () => { rules.push({ dirs: [], dir: '', kbId: '', kbName: '', kbIds: [], kbNames: [], direction: 'push', time: '', timerDone: '' }); await this.plugin.saveSettings(); renderRules(); };
    };
    renderRules();

    /* 「默认远程知识库（兜底）」设置项已移除（东东 2026-09-11）。
       业务隐患②（2026-09-26 定案）：targetKbId 兜底行为一并移除 —— 文件未命中任何上传规则即不上传，
       不再静默回落。该字段仅作遗留数据保留（迁移旧白名单时读取一次），运行时不再影响推送目标。 */

    containerEl.createEl('h3', { text: '行为说明' });
    const info = containerEl.createEl('div');
    info.innerHTML =
      '<ul style="font-size:0.85em; line-height:1.6;">' +
      '<li><b>双向同步</b>：左侧竖栏「杨」图标 / 右下角「杨 ⇅」按钮，点一下按同步规则表的排列顺序自上而下逐行执行（每行按自己的箭头方向跑）；命令面板搜 Push / Pull / Sync 可单方向执行</li>' +
      '<li><b>进度</b>：运行时按钮旁显示进度条 + 百分比（如 3/12 25% · 文件名）；结束显示 ✓ 汇总（失败 ✗），6 秒后收起</li>' +
      '<li><b>同步规则</b>：→ 行的勾选目录内全部<b>支持类型</b>文件上传到指定知识库（md / markdown / pdf / word / ppt / excel / csv / 图片 / txt / xmind / 音频 / html / epub，md 去掉 frontmatter，其它原样直传；各类型有官方大小上限，超限自动跳过并报告）；← 行把指定知识库拉回到勾选的第一个目录</li>' +
      '<li><b>行级定时</b>：规则填了时刻 = 每天到点自动跑该行，当天只跑一次；到点时若上一次任务仍在运行则跳过；已错过的时刻不补跑</li>' +
      '<li>内容没变 → 跳过；同名文件自动编号（保留扩展名）：<b>A.pdf</b> 被占用 → 传 <b>A(1).pdf</b> → 再占用 → <b>A(2).pdf</b></li>' +
      '<li><b>自动补传</b>：每次推送前批量核验远端同名文件是否还在，你在 IMA 端删过的文件会自动重新上传</li>' +
      '<li>拉取支持全部文件类型：md 文本比对增量，其它类型二进制哈希比对；同名不同内容 → 冲突跳过，绝不覆盖本地修改</li>' +
      '<li>IMA OpenAPI 对知识库文件无更新/删除接口，旧版本会留在库里，需要清理时在 IMA 客户端手动删</li>' +
      '<li>所有请求 30 秒超时，不会卡死；每次同步结束有明确汇总</li>' +
      '</ul>';

    new Setting(containerEl).setName('清空同步记录').setDesc('忘记所有已同步状态，下次同步全部当作新文件（配合同名编号不会覆盖远端）').addButton(b => b
      .setButtonText('清空')
      .setWarning()
      .onClick(async () => {
        this.plugin.settings.fileStates = {};
        await this.plugin.saveSettings();
        new Notice('已清空同步记录');
      }));

    const hist = this.plugin.settings.runHistory || [];
    if (hist.length) {
      /* 只展示最近一次「触发」: 同批次的记录 (点双向同步 / 一次定时 tick 里的推+拉) 合并成一行
         东东 2026-09-10 定稿: 无序号、无次数括号、无累计行; 方向词统一写「同步」 */
      const batchKey = r => r.batch || ('at' + r.at);
      const key = batchKey(hist[0]);
      const grp = hist.filter(r => batchKey(r) === key);
      const at = Math.max.apply(null, grp.map(r => r.at));
      const agg = { total: 0, success: 0, skipped: 0, conflict: 0, failed: 0 };
      const errs = [];
      grp.forEach(r => {
        agg.total += r.total || 0;
        agg.success += r.success || 0;
        agg.skipped += r.skipped || 0;
        agg.conflict += r.conflict || 0;
        agg.failed += r.failed || 0;
        (r.errors || []).forEach(x => errs.push(x));
      });
      const box = containerEl.createEl('div');
      box.style.cssText = 'margin:10px 0;padding:8px 12px;border:1px solid var(--background-modifier-border);border-radius:6px;font-size:0.9em;line-height:1.8;';
      box.createEl('div', { text: '上次运行时间：' + new Date(at).toLocaleString() }).style.fontWeight = '700';
      box.createEl('div', { text: '运行汇总' }).style.cssText = 'font-weight:600;margin-top:6px;';
      box.createEl('div', {
        text: new Date(at).toLocaleString() +
          '　同步' +
          '：共 ' + agg.total + ' 个文件，成功 ' + (agg.success + agg.skipped) +
          '（新增 ' + agg.success + ' / 跳过 ' + agg.skipped + (agg.conflict ? '，含冲突 ' + agg.conflict : '') + '），失败 ' + agg.failed
      });
      if (errs.length)
        box.createEl('div', { text: '└ ' + errs.slice(0, 5).join('；') }).style.cssText = 'color:var(--text-error);font-size:0.85em;';
    } else if (this.plugin.settings.lastRun && this.plugin.settings.lastRun.at) {
      /* 兼容 v0.6.1 早期写下的 lastRun 单对象结构 */
      const lr = this.plugin.settings.lastRun;
      containerEl.createEl('p', { text: '上次运行时间：' + new Date(lr.at).toLocaleString() });
    } else if (this.plugin.settings.lastPushAt) {
      containerEl.createEl('p', { text: '上次运行时间：' + new Date(this.plugin.settings.lastPushAt).toLocaleString() });
    }
  }
}

module.exports = ImaPushPlugin;
};

__defs["note-index.js"] = function (module, exports, require) {
'use strict';

/*
  docId -> 本地路径索引 (拉取侧双链 resolve 用)。
  纯函数 + 内存索引，不读磁盘、不发请求；持久化由插件负责。
  索引的真源是本地笔记 frontmatter 里的 ima_note_id —— 索引文件只是缓存，
  丢了/坏了都能从 vault 重新扫出来。
*/

const INDEX_VERSION = 1;
const FM_KEY = 'ima_note_id';

/* 极简 frontmatter 读取：只认 `key: value` 与 `key: "value"` 两种写法，
   不引入 YAML 解析（插件零依赖约定）。找不到返回 null。 */
function frontmatterField(text, key) {
  const m = String(text == null ? '' : text).match(/^---\r?\n([\s\S]*?)\r?\n---/);
  if (!m) return null;
  for (const line of m[1].split(/\r?\n/)) {
    const km = line.match(/^\s*([A-Za-z0-9_-]+)\s*:\s*(.*)$/);
    if (!km || km[1] !== key) continue;
    let v = km[2].trim();
    if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) {
      v = v.slice(1, -1);
    }
    return v === '' ? null : v;
  }
  return null;
}

/* knowledge 列表的 media_id 有两种:
   note_<uid>_<noteId> 与 note_cls1_<32位hex>_<noteId>（新笔记）。
   noteId 永远是最后一个下划线段；只接受纯数字，避免把 markdown_/folder_ 误判成笔记。 */
function noteIdFromMediaId(mediaId) {
  const s = String(mediaId == null ? '' : mediaId);
  if (!s.startsWith('note_')) return '';
  const parts = s.split('_');
  const last = parts[parts.length - 1] || '';
  return /^\d+$/.test(last) ? last : '';
}

function isNoteEntry(entry) {
  if (!entry) return false;
  return entry.mediaType === 11 || noteIdFromMediaId(entry.mediaId) !== '';
}

function titleFromPath(path) {
  const base = String(path || '').split('/').pop() || '';
  return base.replace(/\.md$/i, '');
}

class NoteIndex {
  constructor(map) {
    this.map = map instanceof Map ? map : new Map();
  }
  get(docId) {
    return this.map.get(String(docId)) || null;
  }
  set(docId, rec) {
    const id = String(docId || '');
    if (!id || !rec || !rec.path) return this;
    this.map.set(id, { title: String(rec.title || titleFromPath(rec.path)), path: String(rec.path) });
    return this;
  }
  size() { return this.map.size; }
  toJSON() {
    const entries = {};
    for (const [id, rec] of this.map) entries[id] = { title: rec.title, path: rec.path };
    return { version: INDEX_VERSION, entries: entries };
  }
  static fromJSON(text) {
    const obj = typeof text === 'string' ? JSON.parse(text) : text;
    if (!obj || obj.version !== INDEX_VERSION || !obj.entries || typeof obj.entries !== 'object') {
      throw new Error('note-index 版本或结构不符');
    }
    const idx = new NoteIndex();
    for (const id of Object.keys(obj.entries)) {
      const rec = obj.entries[id];
      if (rec && rec.path) idx.set(id, rec);
    }
    return idx;
  }
}

/* files: [{path, text}] -> NoteIndex；同一 docId 出现多次时后写覆盖（vault 内重名副本少见） */
function buildFromFiles(files) {
  const idx = new NoteIndex();
  for (const f of files || []) {
    if (!f || !f.path || !/\.md$/i.test(f.path)) continue;
    const id = frontmatterField(f.text, FM_KEY);
    if (!id) continue;
    idx.set(id, { title: titleFromPath(f.path), path: f.path });
  }
  return idx;
}

/* 缓存索引里任何一条路径已不在 vault -> 判为失效（文件被移动/改名/删除） */
function isStale(idx, exists) {
  if (!idx || !(idx instanceof NoteIndex)) return true;
  for (const id of idx.map.keys()) {
    const rec = idx.get(id);
    if (!rec || !exists(rec.path)) return true;
  }
  return false;
}

module.exports = {
  INDEX_VERSION: INDEX_VERSION,
  FM_KEY: FM_KEY,
  frontmatterField: frontmatterField,
  noteIdFromMediaId: noteIdFromMediaId,
  isNoteEntry: isNoteEntry,
  titleFromPath: titleFromPath,
  NoteIndex: NoteIndex,
  buildFromFiles: buildFromFiles,
  isStale: isStale
};
};

__defs["note-link.js"] = function (module, exports, require) {
'use strict';

/*
  拉取侧双链还原 + 推送侧引用节点构造。
  纯函数模块，不碰 vault、不发请求，供插件调用与单测直接 require。
*/

/* Obsidian 官方限制：文件名里的 # ^ | [ ] 无法用 wikilink 可靠指向
   （0.11.4 起明确提示这类文件链接不工作），只能降级成 markdown 链接。 */
const WIKILINK_UNSAFE = /[#^[\]|]/;
const URL_PLACEHOLDER = 'http://ima.qq.note/note.com';

/* 双链显示文本(别名)里的语法字符要转义, 否则会被 Obsidian 当成别名分隔符/标题/块引用/[[]] 边界。
   目标路径本身含这些字符时 wikilink 无法可靠解析, 由 renderLink 降级成 markdown 链接。 */
function escapeAlias(text) {
  return String(text == null ? '' : text).replace(/([|\[\]#^])/g, '\\$1');
}

function escapeMarkdownText(text) {
  return String(text == null ? '' : text).replace(/([\[\]])/g, '\\$1');
}

function isWikilinkSafe(name) {
  return !WIKILINK_UNSAFE.test(String(name == null ? '' : name));
}

function encodePath(path) {
  /* encodeURI 不转 # 和 ?，但 markdown 链接里它们会被当成锚点/查询串，必须转义 */
  return encodeURI(String(path))
    .replace(/#/g, '%23')
    .replace(/\?/g, '%3F')
    .replace(/\(/g, '%28')
    .replace(/\)/g, '%29');
}

function toWikilink(target, alias) {
  const name = String(target);
  if (alias == null || String(alias) === name) return '[[' + name + ']]';
  return '[[' + name + '|' + escapeAlias(alias) + ']]';
}

function toMarkdownLink(text, path) {
  return '[' + escapeMarkdownText(text == null ? path : text) + '](' + encodePath(path) + ')';
}

/* 行内代码：定界符长度大于内容里最长的反引号串；首尾是反引号时补空格（CommonMark 规则） */
function codeSpan(text) {
  const body = String(text == null ? '' : text);
  const runs = body.match(/`+/g) || [];
  const fence = '`'.repeat(Math.max(1, ...runs.map(r => r.length)) + (runs.length ? 1 : 0));
  const pad = /^`|`$/.test(body) ? ' ' : '';
  return fence + pad + body + pad + fence;
}

/* 文本节点上的格式标记：code -> italic -> bold，首尾空白留在标记外，避免 Markdown 不识别 */
function wrapTextNode(node) {
  const raw = String(node.text == null ? '' : node.text);
  if (!node.bold && !node.italic && !node.code) return raw;
  const m = raw.match(/^(\s*)([\s\S]*?)(\s*)$/);
  const lead = m[1];
  const core = m[2];
  const trail = m[3];
  if (!core.trim()) return raw;
  let s = core;
  if (node.code) s = codeSpan(s);
  if (node.italic) s = '*' + s + '*';
  if (node.bold) s = '**' + s + '**';
  return lead + s + trail;
}

/* ima 的列表不是 ul/ol 容器，而是带 indent/listStyleType 的段落 */
function isListParagraph(node) {
  return !!node && node.type === 'p' && Number(node.indent) > 0 && !!node.listStyleType;
}

function isOrderedStyle(style) {
  return /^(decimal|lowerAlpha|upperAlpha|lowerRoman|upperRoman)$/i.test(String(style || ''));
}

/* 单条引用 -> md 片段
   opts.resolve(docId) -> { title, path } | null
   opts.missing: 'wikilink'（默认，悬空链可点开新建）| 'text' | 'skip' */
function renderLink(node, opts) {
  const o = opts || {};
  const docId = node && node.docId ? String(node.docId) : '';
  const rawTitle = node && node.title ? String(node.title) : (docId || '链接');
  if (!docId) return toMarkdownLink(rawTitle, node && node.url ? node.url : rawTitle);

  const hit = typeof o.resolve === 'function' ? o.resolve(docId) : null;
  const target = hit && hit.title ? String(hit.title) : rawTitle;
  const path = hit && hit.path ? String(hit.path) : target + '.md';
  const policy = o.missing || 'wikilink';

  if (!hit) {
    if (policy === 'skip') return '';
    if (policy === 'text') return escapeMarkdownText(rawTitle);
  }
  if (!isWikilinkSafe(target)) return toMarkdownLink(rawTitle, path);
  const alias = rawTitle === target ? null : rawTitle;
  return toWikilink(target, alias);
}

function inlineText(node) {
  if (!node) return '';
  if (typeof node.text === 'string') return node.text;
  if (Array.isArray(node.children)) return node.children.map(inlineText).join('');
  return '';
}

function degrade(state, node) {
  if (!state || !Array.isArray(state.degraded)) return;
  const text = inlineText(node);
  state.degraded.push({ type: String((node && node.type) || 'unknown'), text: text });
}

function renderInline(nodes, opts, out, links, state) {
  for (const node of nodes || []) {
    if (!node || typeof node !== 'object') continue;
    if (typeof node.text === 'string') { out.push(wrapTextNode(node)); continue; }
    switch (node.type) {
      case 'inline_link': {
        const md = renderLink(node, opts);
        out.push(md);
        if (links) links.push({ docId: node.docId || '', title: node.title || '', md: md });
        break;
      }
      case 'a':
        out.push(toMarkdownLink(inlineText(node) || node.url || '', node.url || ''));
        break;
      case 'img':
        out.push('![' + (node.title || '') + '](' + (node.url || '') + ')');
        break;
      /* 未知行内节点：降级纯文本并记账，绝不让整篇丢内容 */
      default: {
        degrade(state, node);
        out.push(inlineText(node));
      }
    }
  }
  return out;
}

function listMarker(node, state) {
  const indent = Math.max(0, Number(node.indent || 1) - 1);
  const pad = '  '.repeat(indent);
  if (!isOrderedStyle(node.listStyleType)) return pad + '- ';
  const key = String(node.listGroup || ('solo@' + indent));
  const counters = (state && state.listCounters) || new Map();
  let n;
  if (node.listStart != null && Number(node.listStart) > 0) {
    n = Number(node.listStart);
  } else {
    n = (counters.get(key) || 0) + 1;
  }
  counters.set(key, n);
  if (state) state.listCounters = counters;
  return pad + n + '. ';
}

function codeBlockText(node) {
  if (typeof node.value === 'string') return node.value;
  if (Array.isArray(node.children) && node.children.length) {
    return node.children.map((c) => inlineText(c)).join('\n');
  }
  return inlineText(node);
}

function renderBlock(node, opts, depth, links, state) {
  const d = depth || 0;
  const kids = (list) => (Array.isArray(list) ? list : []);
  const inline = (n) => renderInline(kids(n.children), opts, [], links, state).join('');

  switch (node.type) {
    case 'h1': case 'h2': case 'h3': case 'h4': case 'h5': case 'h6': {
      const level = Number(node.type.slice(1));
      return '#'.repeat(level) + ' ' + inline(node) + '\n\n';
    }
    case 'p':
      /* 列表项: ima 用 p + indent/listStyleType 表达，缩进层级 = indent - 1 */
      if (isListParagraph(node)) {
        const body = inline(node).replace(/\s+$/, '');
        const marker = listMarker(node, state);
        return (body ? marker + body : marker.trimEnd()) + '\n';
      }
      return inline(node) + '\n\n';
    case 'blockquote': {
      const body = kids(node.children).map((c) => renderBlock(c, opts, d, links, state)).join('');
      return body.replace(/^/gm, '> ');
    }
    case 'ul': case 'ol': {
      const items = kids(node.children).map((c, i) => {
        const marker = node.type === 'ol' ? (i + 1) + '. ' : '- ';
        const body = kids(c.children)
          .map((x) => (x.type === 'p' ? inline(x) : renderBlock(x, opts, d + 1, links, state).trim()))
          .join('');
        return '  '.repeat(d) + marker + body + '\n';
      });
      return items.join('') + (d === 0 ? '\n' : '');
    }
    case 'code_block': case 'code': {
      const lang = node.language || '';
      return '```' + lang + '\n' + codeBlockText(node) + '\n```\n\n';
    }
    case 'hr':
      return '---\n\n';
    case 'inline_link': {
      const md = renderLink(node, opts);
      if (links) links.push({ docId: node.docId || '', title: node.title || '', md: md });
      return md;
    }
    default: {
      /* 未知块级节点：降级纯文本并记账，绝不让整篇丢内容 */
      degrade(state, node);
      const text = inlineText(node);
      return text ? text + '\n\n' : '';
    }
  }
}

/* fmt2 文档 -> markdown
   opts 同 renderLink；返回 { markdown, links, unresolved, degraded } */
function renderFmt2Doc(content, opts) {
  let doc;
  if (typeof content === 'string') {
    try { doc = JSON.parse(content); }
    catch (e) { throw new Error('fmt2 content 不是合法 JSON'); }
  } else {
    doc = content;
  }
  if (!Array.isArray(doc)) throw new Error('fmt2 根节点必须是数组');

  const o = opts || {};
  const links = [];
  const state = { degraded: [], listCounters: new Map() };
  const parts = [];
  let prevList = false;
  for (const n of doc) {
    const list = isListParagraph(n) || (n && (n.type === 'ul' || n.type === 'ol'));
    const md = renderBlock(n, o, 0, links, state);
    if (prevList && !list && md.trim()) parts.push('\n');
    parts.push(md);
    prevList = list;
  }
  const markdown = parts.join('').replace(/\n{3,}/g, '\n\n').trim() + '\n';
  const unresolved = links.filter((x) => !(typeof o.resolve === 'function' && o.resolve(x.docId)));
  return { markdown: markdown, links: links, unresolved: unresolved, degraded: state.degraded };
}

function extractInlineLinks(content) {
  let doc;
  if (typeof content === 'string') {
    try { doc = JSON.parse(content); }
    catch (e) { return []; }
  } else {
    doc = content;
  }
  const out = [];
  const walk = (n) => {
    if (Array.isArray(n)) { n.forEach(walk); return; }
    if (!n || typeof n !== 'object') return;
    if (n.type === 'inline_link') out.push({ docId: n.docId || '', title: n.title || '', mediaType: n.mediaType });
    if (Array.isArray(n.children)) n.children.forEach(walk);
  };
  walk(doc);
  return out;
}

/* 推送侧预留：与客户端 ble() 同形，等方案 A 打通后直接塞进 fmt2 */
function toInlineLinkNode(ref) {
  const r = ref || {};
  if (!r.docId) throw new Error('toInlineLinkNode 需要 docId');
  if (!r.title) throw new Error('toInlineLinkNode 需要 title');
  const node = {
    type: 'inline_link',
    url: r.url || URL_PLACEHOLDER,
    title: String(r.title),
    target: '_blank',
    displayStyle: 'icon-text',
    children: [{ text: '' }],
    mediaType: r.mediaType == null ? 11 : r.mediaType,
    docId: String(r.docId)
  };
  if (r.mediaId) node.mediaId = String(r.mediaId);
  if (r.coverUrl) node.coverUrl = String(r.coverUrl);
  return node;
}

module.exports = {
  isWikilinkSafe: isWikilinkSafe,
  escapeAlias: escapeAlias,
  toWikilink: toWikilink,
  toMarkdownLink: toMarkdownLink,
  renderLink: renderLink,
  renderFmt2Doc: renderFmt2Doc,
  extractInlineLinks: extractInlineLinks,
  toInlineLinkNode: toInlineLinkNode
};
};

__defs["note-pull.js"] = function (module, exports, require) {
'use strict';

/*
  ima 笔记拉取：fmt2 -> renderFmt2Doc -> 本地 md。
  vault 与网络都从 deps 注入，模块本身不 require('obsidian')，可在临时目录单测。

  deps:
    getFmt2(noteId) -> Promise<string>         官方 get_doc_content 的 data.content
    index               具备 get(docId) 的索引
    exists(path) -> boolean
    readText(path) -> Promise<string>
    writeText(path, text) -> Promise<void>
    stripFrontmatter(text) -> string
    hash(text) -> string
    missing?            'wikilink' | 'text' | 'skip'（交给 note-link）
    onIndex?(docId, {title, path})
*/

const noteLink = require('./note-link.js');
const noteIndex = require('./note-index.js');

function frontmatterFor(entry, noteId) {
  const lines = ['---', 'ima_note_id: "' + noteId + '"'];
  if (entry && entry.mediaId) lines.push('ima_media_id: "' + String(entry.mediaId) + '"');
  if (entry && entry.kbName) lines.push('ima_kb: "' + String(entry.kbName).replace(/"/g, '\\"') + '"');
  lines.push('---', '');
  return lines.join('\n');
}

/*
  拉取侧 resolve 索引: 先查 vault 里的 frontmatter 索引(改名后仍指向新路径),
  查不到再退回推送记录里的本地路径(docId -> 推送时的相对路径)。
  退回项必须仍在 vault 里 —— 改名/删除后的旧记录不能造出一个假链接。
*/
function composeIndex(primary, records, exists) {
  return {
    get(docId) {
      const id = String(docId == null ? '' : docId);
      if (!id) return null;
      const hit = primary && typeof primary.get === 'function' ? primary.get(id) : null;
      if (hit && hit.path) return hit;
      const rec = records && typeof records.get === 'function' ? records.get(id) : null;
      if (!rec || !rec.path) return null;
      if (typeof exists === 'function' && !exists(rec.path)) return null;
      return { title: noteIndex.titleFromPath(rec.path), path: rec.path };
    }
  };
}

/* entry: {mediaId, title, kbName}；targetPath: vault 相对路径
   返回 { result: 'created'|'same'|'conflict', markdown, unresolved, noteId } */
async function pullNoteFile(deps, entry, targetPath) {
  const noteId = noteIndex.noteIdFromMediaId(entry && entry.mediaId)
    || String((entry && (entry.noteId || entry.docId)) || '');
  if (!noteId) throw new Error('笔记条目缺少 note_id');

  const raw = await deps.getFmt2(noteId);
  if (!raw || !String(raw).trim()) throw new Error('笔记内容为空');

  const rendered = noteLink.renderFmt2Doc(raw, {
    resolve: (id) => deps.index.get(id),
    missing: deps.missing || 'wikilink'
  });
  const body = frontmatterFor(entry, noteId) + rendered.markdown;

  if (deps.exists(targetPath)) {
    const local = await deps.readText(targetPath);
    const same = deps.hash(deps.stripFrontmatter(local)) === deps.hash(deps.stripFrontmatter(body));
    return { result: same ? 'same' : 'conflict', markdown: body, unresolved: rendered.unresolved, noteId: noteId };
  }

  await deps.writeText(targetPath, body);
  if (typeof deps.onIndex === 'function') {
    deps.onIndex(noteId, { title: noteIndex.titleFromPath(targetPath), path: targetPath });
  }
  return { result: 'created', markdown: body, unresolved: rendered.unresolved, noteId: noteId };
}

module.exports = {
  frontmatterFor: frontmatterFor,
  composeIndex: composeIndex,
  pullNoteFile: pullNoteFile
};
};

__defs["note-push.js"] = function (module, exports, require) {
'use strict';

/*
  推送侧：markdown -> fmt2 节点树，以及 add_doc / set_doc 请求体构造。
  纯函数模块，不碰 vault、不发请求，供插件调用与单测直接 require。

  请求体结构对齐客户端扩展 4.64.3 的 convertSetDocRequest / convertAddDocRequest
  （来源：ima.copilot 本地扩展 assets/ima-background.ts.js）。
*/

const crypto = require('crypto');
const { toInlineLinkNode } = require('./note-link');

const MEDIA_TYPE_NOTE = 11;
/* 客户端把三种展示形态都当作双链：inline_link / link_card / a */
const LINK_NODE_KEYS = new Set(['inline_link', 'link_card', 'a']);

const OP_ALL = {
  op_basic: true,
  op_content: true,
  op_resource: true,
  op_attach: true,
  disable_cover: false,
  op_attach_detail: true
};

/* 与客户端 computeCitedDocIds 一致：按出现顺序去重，忽略非笔记链接 */
function computeCitedDocIds(nodes) {
  const out = [];
  const seen = new Set();
  const walk = (list) => {
    for (const node of list || []) {
      if (!node || typeof node !== 'object') continue;
      if (
        LINK_NODE_KEYS.has(node.type) &&
        node.mediaType === MEDIA_TYPE_NOTE &&
        typeof node.docId === 'string' &&
        node.docId
      ) {
        if (!seen.has(node.docId)) {
          seen.add(node.docId);
          out.push(node.docId);
        }
      }
      if (Array.isArray(node.children)) walk(node.children);
    }
  };
  walk(nodes);
  return out;
}

function appendText(nodes, text, mark) {
  if (!text) return;
  const last = nodes[nodes.length - 1];
  if (
    last &&
    typeof last.text === 'string' &&
    !!last.bold === !!(mark && mark.bold) &&
    !!last.italic === !!(mark && mark.italic) &&
    !!last.code === !!(mark && mark.code)
  ) {
    last.text += text;
    return;
  }
  const node = { text: text };
  if (mark && mark.bold) node.bold = true;
  if (mark && mark.italic) node.italic = true;
  if (mark && mark.code) node.code = true;
  nodes.push(node);
}

/* 行内：[[双链]]、**粗体**、*斜体*、`代码`、[文字](url)
   opts.resolve(target) -> { docId, title } | null
   未解析的 [[X]] 原样保留为文本，和拉取侧“悬空链”口径一致 */
function parseInline(text, opts) {
  const o = opts || {};
  const out = [];
  const src = String(text == null ? '' : text);
  let i = 0;

  const pushText = (s, mark) => appendText(out, s, mark);

  while (i < src.length) {
    const rest = src.slice(i);

    let m = rest.match(/^\[\[([^\]\n]+?)\]\]/);
    if (m) {
      const inner = m[1];
      const bar = inner.indexOf('|');
      const target = (bar === -1 ? inner : inner.slice(0, bar)).trim();
      const alias = bar === -1 ? '' : inner.slice(bar + 1).trim();
      let hit = null;
      try {
        hit = o.resolve ? o.resolve(target) : null;
      } catch (e) {
        hit = null;
      }
      if (hit && hit.docId) {
        const node = toInlineLinkNode({
          docId: hit.docId,
          title: hit.title || alias || target,
          url: hit.url
        });
        out.push(node);
      } else {
        pushText(m[0], null);
      }
      i += m[0].length;
      continue;
    }

    m = rest.match(/^\*\*([\s\S]+?)\*\*/);
    if (m) {
      pushText(m[1], { bold: true });
      i += m[0].length;
      continue;
    }

    m = rest.match(/^\*([^*\n]+?)\*/);
    if (m) {
      pushText(m[1], { italic: true });
      i += m[0].length;
      continue;
    }

    m = rest.match(/^`([^`\n]+?)`/);
    if (m) {
      pushText(m[1], { code: true });
      i += m[0].length;
      continue;
    }

    m = rest.match(/^\[([^\]\n]+?)\]\(([^)\s]+)\)/);
    if (m) {
      out.push({ type: 'a', url: m[2], children: [{ text: m[1] }] });
      i += m[0].length;
      continue;
    }

    const next = rest.search(/[\[*`]/);
    const take = next === -1 ? rest.length : Math.max(1, next);
    pushText(rest.slice(0, take), null);
    i += take;
  }

  if (!out.length) out.push({ text: '' });
  return out;
}

function isOrderedMarker(marker) {
  return /^\d+[.)]$/.test(marker);
}

/* markdown -> fmt2 根节点数组
   opts.resolve 同 parseInline；opts.nextId 可注入固定 id 便于测试 */
function markdownToFmt2(markdown, opts) {
  const o = opts || {};
  const lines = String(markdown == null ? '' : markdown).replace(/\r\n/g, '\n').split('\n');
  const nodes = [];
  let auto = 0;
  const nextId = typeof o.nextId === 'function'
    ? o.nextId
    : () => 'n' + (++auto).toString(36) + Math.random().toString(36).slice(2, 6);

  let paragraph = [];
  let listCounter = 0;

  const flushParagraph = () => {
    if (!paragraph.length) return;
    nodes.push({ id: nextId(), type: 'p', children: parseInline(paragraph.join('\n'), o) });
    paragraph = [];
  };

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];

    const fence = line.match(/^```([A-Za-z0-9_+-]*)\s*$/);
    if (fence) {
      flushParagraph();
      const body = [];
      i++;
      while (i < lines.length && !/^```\s*$/.test(lines[i])) {
        body.push(lines[i]);
        i++;
      }
      nodes.push({
        id: nextId(),
        type: 'code_block',
        language: fence[1] || '',
        children: body.map((ln) => ({ id: nextId(), type: 'code_line', children: [{ text: ln }] }))
      });
      continue;
    }

    const heading = line.match(/^(#{1,6})\s+(.*)$/);
    if (heading) {
      flushParagraph();
      listCounter = 0;
      nodes.push({
        id: nextId(),
        type: 'h' + heading[1].length,
        children: parseInline(heading[2], o)
      });
      continue;
    }

    if (/^\s*(-{3,}|\*{3,}|_{3,})\s*$/.test(line)) {
      flushParagraph();
      listCounter = 0;
      nodes.push({ id: nextId(), type: 'hr' });
      continue;
    }

    const item = line.match(/^(\s*)([-*+]|\d+[.)])\s+(.*)$/);
    if (item) {
      flushParagraph();
      const indent = 1 + Math.floor(item[1].replace(/\t/g, '  ').length / 2);
      const ordered = isOrderedMarker(item[2]);
      if (ordered) listCounter++;
      else listCounter = 0;
      const node = {
        id: nextId(),
        type: 'p',
        indent: indent,
        listStyleType: ordered ? 'decimal' : 'bulleted',
        children: parseInline(item[3], o)
      };
      if (ordered) node.listStart = listCounter;
      nodes.push(node);
      continue;
    }

    const quote = line.match(/^>\s?(.*)$/);
    if (quote) {
      flushParagraph();
      const body = [quote[1]];
      while (i + 1 < lines.length && /^>\s?/.test(lines[i + 1])) {
        i++;
        body.push(lines[i].replace(/^>\s?/, ''));
      }
      nodes.push({
        id: nextId(),
        type: 'blockquote',
        children: [{ id: nextId(), type: 'p', children: parseInline(body.join('\n'), o) }]
      });
      continue;
    }

    if (!line.trim()) {
      flushParagraph();
      listCounter = 0;
      continue;
    }

    paragraph.push(line);
  }
  flushParagraph();
  return nodes;
}

function contentJson(content) {
  return typeof content === 'string' ? content : JSON.stringify(content || []);
}

function basicInfo(doc) {
  const d = doc || {};
  return {
    category: '',
    content_size: Buffer.byteLength(contentJson(d.content)),
    cover_image: d.cover || '',
    cover_image_coskey: '',
    create_time: Number(d.createTime),
    docid: String(d.docId || ''),
    extend: {
      title_input: String((d.extend && d.extend.title_input) || 2),
      water_mark: (d.extend && d.extend.water_mark) || ''
    },
    modify_time: Number(d.modifyTime),
    resource_size: 0,
    status: 0,
    summary: d.summary || '',
    summary_style: d.summaryStyle || {},
    tags: [],
    title: d.title || ''
  };
}

function docInfo(doc, withFolder) {
  const d = doc || {};
  const basic = basicInfo(d);
  if (withFolder) {
    basic.folder_id = d.folderId || '';
    basic.folder_name = d.folderName || '';
  }
  const info = {
    basic_info: { basic_info: basic, version: d.backendVersion || '', lastsign_time: 0 },
    content_info: {
      content_info: { content: contentJson(d.content), doctype: 0, extend: {} },
      compress_type: 1
    },
    resource_info: { resource_info: { res_size: {} }, lastsign_time: 0 },
    /* 客户端这里必须是数组；传对象会被服务端判为 Unmarshal 失败 */
    attach_info: { attach_info: Array.isArray(d.attachInfo) ? d.attachInfo : [] },
    bilink_info: { cited_docids: computeCitedDocIds(d.content) }
  };
  if (d.attachDetail) info.attach_detail = d.attachDetail;
  return info;
}

function buildSetDocRequest(doc) {
  const d = doc || {};
  return {
    docid: String(d.docId || ''),
    req_id: String(d.modifyTime),
    doc_info: docInfo(d, false),
    is_guide_doc: false,
    doc_ver: { doc_ver: d.backendVersion || '' },
    op: OP_ALL,
    operate_history: 0,
    words_num: Number(d.wordsNum || 0)
  };
}

function buildAddDocRequest(doc) {
  const d = doc || {};
  const body = {
    doc_info: docInfo(d, true),
    is_guide_doc: false,
    words_num: Number(d.wordsNum || 0)
  };
  /* 客户端 convertAddDocRequest: 外层带知识库归属, 缺省则不落知识库(个人笔记) */
  if (d.kbId) body.knowledge_base_id = String(d.kbId);
  if (d.folderId) body.knowledge_folder_id = String(d.folderId);
  return body;
}

/* ---------- 推送侧: [[双链]] -> inline_link 的真实写入 ---------- */

/* 代码块/行内代码里的 [[...]] 是示例文本, 不是双链:
   扫描前把代码区域替换成空格(保留换行), 避免把 `[[...]]` 记成未解析目标而每轮重推 */
function maskCode(markdown) {
  const src = String(markdown == null ? '' : markdown);
  const chars = src.split('');
  const mask = (from, to) => {
    for (let k = from; k < to; k++) if (chars[k] !== '\n') chars[k] = ' ';
  };
  let i = 0;
  while (i < src.length) {
    if (src.startsWith('```', i)) {
      const end = src.indexOf('```', i + 3);
      if (end === -1) { mask(i, src.length); break; }
      mask(i, end + 3);
      i = end + 3;
      continue;
    }
    if (src[i] === '`') {
      let run = 1;
      while (src[i + run] === '`') run++;
      const fence = '`'.repeat(run);
      const end = src.indexOf(fence, i + run);
      if (end === -1) { i += run; continue; }
      mask(i, end + run);
      i = end + run;
      continue;
    }
    i++;
  }
  return chars.join('');
}

/* 正文里有没有 Obsidian 双链; 有才走内部笔记接口, 没有保持 import_doc 老路径 */
function hasWikilinks(markdown) {
  return /\[\[[^\]\n]+?\]\]/.test(maskCode(markdown));
}

/* 按 Obsidian 链接口径找目标文件: 先精确路径(带不带 .md), 再唯一同名 basename。
   重名 basename 无法确定指向, 返回 null(由调用方降级为纯文本), 不猜。 */
function findLinkFile(target, files) {
  const t = String(target == null ? '' : target).trim();
  if (!t) return null;
  const list = files || [];
  for (const f of list) {
    if (f.path === t || f.path === t + '.md') return f;
  }
  const lower = t.toLowerCase();
  const same = list.filter((f) => String(f.basename || '').toLowerCase() === lower);
  return same.length === 1 ? same[0] : null;
}

/* 提取双链目标(去别名/标题/块引用), 保序去重; 用于上报未解析清单 */
function wikilinkTargets(markdown) {
  const src = maskCode(markdown);
  const out = [];
  const seen = new Set();
  const re = /\[\[([^\]\n]+?)\]\]/g;
  let m;
  while ((m = re.exec(src))) {
    let inner = m[1];
    const bar = inner.indexOf('|');
    if (bar !== -1) inner = inner.slice(0, bar);
    inner = inner.split('#')[0].split('^')[0].trim();
    if (inner && !seen.has(inner)) {
      seen.add(inner);
      out.push(inner);
    }
  }
  return out;
}

/* ---------- 4J: 本轮批量推送按引用关系排序 ---------- */

/* 只在本轮待推送文件内排序: 被引用方先推, 同批后推的笔记才能拿到前面笔记的 docId.
   items: [{ path, markdown }], 非 md 文件 markdown 传空串.
   opts.resolveFile(target) -> { path } | null, 与推送侧同一套 Obsidian 链接解析口径.
   批次外的目标不产生依赖(不把全 vault 拉进来); 互相引用的环用强连通分量收敛,
   环内保持原相对顺序, 不死锁也不报错. 返回新数组, 不修改入参. */
function orderPushFiles(items, opts) {
  const list = Array.isArray(items) ? items.slice() : [];
  const n = list.length;
  if (n < 2) return list;
  const o = opts || {};
  const resolveFile = typeof o.resolveFile === 'function' ? o.resolveFile : null;
  const byPath = new Map();
  list.forEach((it, i) => {
    if (it && it.path) byPath.set(String(it.path), i);
  });

  /* deps[i] = 第 i 篇引用的批次内文件下标集合(依赖方 -> 被依赖方) */
  const deps = new Array(n);
  for (let i = 0; i < n; i++) deps[i] = new Set();
  for (let i = 0; i < n; i++) {
    const md = String((list[i] && list[i].markdown) == null ? '' : list[i].markdown);
    if (!md) continue;
    for (const target of wikilinkTargets(md)) {
      let hit = null;
      try {
        hit = resolveFile ? resolveFile(target) : null;
      } catch (e) {
        hit = null;
      }
      if (!hit || !hit.path) continue;
      const j = byPath.get(String(hit.path));
      if (j == null || j === i) continue;   /* 自引用不参与排序 */
      deps[i].add(j);
    }
  }

  /* Tarjan 求强连通分量: 环不拆开, 整块按原顺序输出 */
  const index = new Array(n).fill(-1);
  const low = new Array(n).fill(0);
  const onStack = new Array(n).fill(false);
  const stack = [];
  const sccOf = new Array(n).fill(-1);
  const sccs = [];
  let counter = 0;
  const strongConnect = (v) => {
    index[v] = counter;
    low[v] = counter;
    counter++;
    stack.push(v);
    onStack[v] = true;
    for (const w of deps[v]) {
      if (index[w] === -1) {
        strongConnect(w);
        low[v] = Math.min(low[v], low[w]);
      } else if (onStack[w]) {
        low[v] = Math.min(low[v], index[w]);
      }
    }
    if (low[v] === index[v]) {
      const members = [];
      let w;
      do {
        w = stack.pop();
        onStack[w] = false;
        sccOf[w] = sccs.length;
        members.push(w);
      } while (w !== v);
      members.sort((a, b) => a - b);
      sccs.push(members);
    }
  };
  for (let i = 0; i < n; i++) if (index[i] === -1) strongConnect(i);

  /* 凝聚图: 被依赖方 SCC -> 依赖方 SCC; 入度 0 的先出 */
  const out = sccs.map(() => new Set());
  const indeg = new Array(sccs.length).fill(0);
  for (let i = 0; i < n; i++) {
    for (const j of deps[i]) {
      const dependent = sccOf[i];
      const dependency = sccOf[j];
      if (dependent === dependency || out[dependency].has(dependent)) continue;
      out[dependency].add(dependent);
      indeg[dependent]++;
    }
  }
  const ready = [];
  for (let s = 0; s < sccs.length; s++) if (indeg[s] === 0) ready.push(s);
  const ordered = [];
  while (ready.length) {
    /* 同层按原文件序取最小, 保证每次结果稳定可复现 */
    let pick = 0;
    for (let k = 1; k < ready.length; k++) {
      if (sccs[ready[k]][0] < sccs[ready[pick]][0]) pick = k;
    }
    const s = ready.splice(pick, 1)[0];
    ordered.push(...sccs[s]);
    for (const d of out[s]) {
      indeg[d]--;
      if (indeg[d] === 0) ready.push(d);
    }
  }
  /* 凝聚图理论上无环; 防御性兜底保证不丢文件 */
  if (ordered.length !== n) {
    const seen = new Set(ordered);
    for (let i = 0; i < n; i++) if (!seen.has(i)) ordered.push(i);
  }
  return ordered.map((i) => list[i]);
}

/* 字数按客户端口径近似: CJK 逐字 + 拉丁词/数字 */
function countWords(markdown) {
  const text = String(markdown == null ? '' : markdown);
  const cjk = (text.match(/[\u3400-\u9fff\u3040-\u30ff\uac00-\ud7af]/g) || []).length;
  const rest = text.replace(/[\u3400-\u9fff\u3040-\u30ff\uac00-\ud7af]/g, ' ');
  const latin = (rest.match(/[A-Za-z0-9_]+/g) || []).length;
  return cjk + latin;
}

function cgiError(action, res) {
  const code = res && res.code;
  const msg = res && (res.msg || res.message);
  const err = new Error(action + ' code=' + (code == null ? '?' : code) + (msg ? ' ' + msg : ''));
  err.code = code;
  return err;
}

/* ---------- 冲突防护: 正文指纹 ----------
   同一篇笔记在 ima 侧被改过时, 再推送会整篇覆盖 —— 所以每次写完都读回一次,
   把读回的 fmt2 做规范化 JSON 后算 sha256 当"上次推送正文"的指纹。
   键序不影响结果(递归排序), 数组顺序保持原样(节点顺序本身就是内容)。
   节点 id 每次渲染都会重新生成(markdownToFmt2 也是随机 id), 它不承载正文语义;
   若把它算进指纹, 同一篇笔记每次同步都会被误判成"远端已改"(4L)。 */
function stableStringify(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return '[' + value.map(stableStringify).join(',') + ']';
  const keys = Object.keys(value).sort();
  return '{' + keys.map((k) => JSON.stringify(k) + ':' + stableStringify(value[k])).join(',') + '}';
}

/* 只剥离已知的易变字段: 目前实测每次渲染都变的只有节点 id。
   其它字段(链接 docId、title、样式)都参与语义, 不能误伤。 */
function stripVolatileFields(value) {
  if (Array.isArray(value)) return value.map(stripVolatileFields);
  if (value && typeof value === 'object') {
    const out = {};
    for (const key of Object.keys(value)) {
      if (key === 'id') continue;
      out[key] = stripVolatileFields(value[key]);
    }
    return out;
  }
  return value;
}

const DOC_HASH_VERSION = 2;

function canonicalDocHash(content) {
  let obj = content;
  if (typeof content === 'string') {
    try { obj = JSON.parse(content); } catch (e) { obj = content; }
  }
  return crypto.createHash('sha256')
    .update(stableStringify(stripVolatileFields(obj == null ? '' : obj)))
    .digest('hex');
}

const CONFLICT_REASON_TEXT = {
  remote_changed: '远端被改',
  no_record: '本地无推送记录',
  fetch_failed: '拉取原文失败',
  kb_removed: '远端已从知识库移除，已重新入库',
  already_in_kb: '已在库，已更新正文',
  empty_remote: '远端正文为空，已重写',
  deleted_remote: '远端已删除，已跳过重建'
};

function conflictReasonText(reason) {
  return CONFLICT_REASON_TEXT[reason] || ('未知原因（' + String(reason || '?') + '）');
}

function docResult(action, res, fallbackId) {
  if (!res || res.code !== 0) throw cgiError(action, res);
  const info = res.doc_info && res.doc_info.basic_info && res.doc_info.basic_info.basic_info;
  return {
    noteId: String(res.docid || (info && info.docid) || fallbackId || ''),
    backendVersion: String((res.doc_ver && res.doc_ver.doc_ver)
      || (res.doc_info && res.doc_info.basic_info && res.doc_info.basic_info.version) || '')
  };
}

/* call(action, body) 由调用方注入(tools/ima-login.js 的 call), 便于单测假打 */
async function fetchDoc(call, docId) {
  const res = await call('get_doc', { docid: String(docId), op: OP_ALL });
  if (!res || res.code !== 0) throw cgiError('get_doc', res);
  const wrap = res.doc_info && res.doc_info.basic_info;
  const info = (wrap && wrap.basic_info) || {};
  const contentWrap = res.doc_info && res.doc_info.content_info && res.doc_info.content_info.content_info;
  const content = (contentWrap && contentWrap.content) || '';
  let contentEmpty = true;
  if (typeof content === 'string') {
    const trimmed = content.trim();
    if (trimmed) {
      try {
        const parsed = JSON.parse(trimmed);
        contentEmpty = Array.isArray(parsed) ? parsed.length === 0 : false;
      } catch (e) {
        contentEmpty = trimmed === '';
      }
    }
  } else if (Array.isArray(content)) {
    contentEmpty = content.length === 0;
  } else if (content != null) {
    contentEmpty = false;
  }
  return {
    docId: String(info.docid || docId),
    backendVersion: String((res.doc_ver && res.doc_ver.doc_ver) || (wrap && wrap.version) || ''),
    createTime: Number(info.create_time) || 0,
    modifyTime: Number(info.modify_time) || 0,
    title: info.title || '',
    summary: info.summary || '',
    /* 只有响应里真的带 folder_id 才当"已知"; 老假数据/老接口没有该字段时为 null,
       不能误当成"移出知识库"(空字符串) */
    folderId: info.folder_id == null ? null : String(info.folder_id),
    folderName: String(info.folder_name == null ? '' : info.folder_name),
    status: info.status == null ? '' : info.status,
    isDeleted: info.is_deleted === true || info.deleted === true ||
      (typeof info.status === 'string' && /delete/i.test(info.status)),
    contentEmpty: contentEmpty,
    content: content
  };
}

async function createDoc(call, doc) {
  return docResult('add_doc', await call('add_doc', buildAddDocRequest(doc)), doc.docId);
}

async function updateDoc(call, doc) {
  return docResult('set_doc', await call('set_doc', buildSetDocRequest(doc)), doc.docId);
}

/*
  把一篇 markdown 推成 ima 笔记(正文里的 [[双链]] 落成 inline_link)。
  opts:
    call(action, body)  必填, 内部 CGI 调用器
    markdown            必填(已剥 frontmatter)
    title               笔记标题
    resolve(target)     -> {docId,title} | null, 同步函数
    existing            {docId} 存在则 set_doc, 否则 add_doc
    kbId / folderId     可选, add_doc 的知识库归属
    path                可选, 本地相对路径(记进冲突防护记录, 供拉取侧 docId -> 文件名反解)
    bodyUnchanged       可选, 本地正文 pushHash 与本次一致; 旧记录升级与
                        「本地没改、远端改了」的跳过判定都靠它
    guard               可选, 冲突防护记录(生产用 push-records.js 注入):
                          get(docId) -> {hash,v} | null
                          put(docId, {hash, at, modifyTime})
                          drop(docId)
                          recordConflict({docId, reason, at, path, title}) 可选
                          nextConflictTitle(sourceDocId, baseTitle) -> string
                        不传 = 不做冲突判断(旧行为, 只为兼容既有调用与单测)
  返回 { mode: 'add'|'set'|'conflict', noteId, ... }
    conflict 时原笔记不动, noteId 指向新存的【冲突笔记】, reason 说明原因
*/
function makeLocalId(now) {
  return 'local-' + (typeof crypto !== 'undefined' && crypto.randomUUID
    ? crypto.randomUUID()
    : now.toString(36) + Math.random().toString(36).slice(2, 8));
}

/* 写完立刻读回一次, 记下的既是"我推上去的内容", 也是下次比对的基准 */
async function readBackRecord(call, noteId, localContent) {
  const at = new Date().toISOString();
  try {
    const rb = await fetchDoc(call, noteId);
    return { hash: canonicalDocHash(rb.content), v: DOC_HASH_VERSION, modifyTime: rb.modifyTime, at: at, verified: true };
  } catch (e) {
    /* 读回失败不推翻已经成功的写入: 记本地指纹, 下次比对必然不一致 -> 走冲突分支(安全侧) */
    return { hash: canonicalDocHash(localContent), v: DOC_HASH_VERSION, modifyTime: 0, at: at, verified: false };
  }
}

async function pushNote(opts) {
  const o = opts || {};
  if (typeof o.call !== 'function') throw new Error('pushNote 需要 call(action, body)');
  const markdown = String(o.markdown == null ? '' : o.markdown);
  const resolve = typeof o.resolve === 'function' ? o.resolve : null;
  if (!String(markdown).trim()) throw new Error('pushNote: 正文为空');

  const content = markdownToFmt2(markdown, { resolve: resolve || undefined });
  const citedDocIds = computeCitedDocIds(content);
  const unresolved = wikilinkTargets(markdown).filter((t) => {
    if (!resolve) return true;
    try { return !resolve(t); } catch (e) { return true; }
  });
  const now = Date.now();
  const guard = o.guard || null;
  /* 上轮遗留的未解析双链欠账: 即使本轮都已解析, 也必须重推一次把 chip 写进远端 */
  const unresolvedDebt = !!o.unresolvedDebt;
  const base = {
    title: String(o.title || ''),
    content: content,
    wordsNum: countWords(markdown),
    kbId: o.kbId,
    folderId: o.folderId,
    folderName: o.folderName
  };
  /* 记录写失败不拦推送(正文已经上去了), 但要把错误带回调用方留痕 */
  const rememberRecord = async (noteId, rec) => {
    if (!guard || typeof guard.put !== 'function') return '';
    const payload = Object.assign({}, rec, { path: String(o.path || '') });
    try { await guard.put(noteId, payload); return ''; } catch (e) { return String((e && e.message) || e); }
  };

  let remoteDeleted = false;
  if (o.existing && o.existing.docId) {
    const existingId = String(o.existing.docId);
    /* set_doc 整篇覆盖: 先读最新版拿 doc_ver 与创建时间, 正文按本地重写 */
    let remote = null;
    let fetchErr = null;
    try {
      remote = await fetchDoc(o.call, existingId);
    } catch (e) {
      /* 100006 = 远端已删除: 当作新笔记重建, 一次删除不该让推送永久卡死 */
      if (e.code !== 100006) {
        if (!guard) throw e;
        fetchErr = e;
      } else {
        remoteDeleted = true;
        try { if (guard && typeof guard.drop === 'function') await guard.drop(existingId); } catch (x) { /* 旧记录清不掉不影响重建 */ }
      }
    }

    /* 4L/4M: 笔记还在, 但要区分「被移出知识库」与「只是正文为空」。
       「在不在库」不再看 folder_id / knowledge_exist_info —— 实测前者对任何笔记恒为空、
       后者在内部接口响应里是 undefined(见 docs/evidence/4L-folder-id-reliability.md),
       改由调用方注入的 isInKb(noteId) 按 get_knowledge_list 成员列表判定(按库按批次缓存)。
       isInKb 明确返回 false 才视为已移出: 复用原 docId 重新挂库, 正文变了才 set_doc。
       attach 回 500100(已添加过该数据)等价于「已在库」, 必须继续走 set_doc, 不能在这里
       提前返回失败 —— 那正是「编辑已在库笔记写不进正文」的回归。 */
    let inKb = null;
    if (remote && typeof o.isInKb === 'function') {
      try { inKb = await o.isInKb(remote.docId); } catch (e) { inKb = null; }
    }
    const kbRemoved = !!remote && inKb === false;
    /* 4M: 「远端正文为空」只有在本地确实推过这一篇(有防冲突记录)时才当自愈重写。
       没有记录时, 空正文的远端可能是用户自建的空笔记, 不能直接覆盖 —— 交给下面的
       no_record 冲突分支另存, 保持 4B「无记录不覆盖」的安全语义(否则空正文会抢先
       命中本分支, 把「无记录→另存冲突副本」的核心语义吃掉)。 */
    let priorRec = null;
    let priorFetched = false;
    if (guard && remote && remote.contentEmpty) {
      try { priorRec = await guard.get(remote.docId); } catch (e) { priorRec = null; }
      priorFetched = true;
    }
    const emptyRemote = !!remote && remote.contentEmpty && !!priorRec;
    if (remote && (emptyRemote || kbRemoved)) {
      const reason = emptyRemote ? 'empty_remote' : 'kb_removed';
      let attachRes = { ok: true, code: 0, msg: '' };
      if (typeof o.attach === 'function') {
        try { attachRes = (await o.attach(remote.docId)) || { ok: true, code: 0, msg: '' }; }
        catch (e) { attachRes = { ok: false, code: 'EXCEPTION', msg: String((e && e.message) || e) }; }
      }
      /* add_knowledge 的 500100 = 「已添加过该数据」, 是幂等成功, 不是失败 */
      const alreadyInKb = !!(attachRes && (attachRes.code === 500100 || attachRes.alreadyInKb === true));
      const attachOk = !!(attachRes && (attachRes.ok !== false || alreadyInKb));
      if (!attachOk) {
        return {
          mode: 'attach_failed',
          reason: reason,
          reasonText: conflictReasonText(reason),
          noteId: remote.docId,
          attach: attachRes,
          content: content,
          citedDocIds: citedDocIds,
          unresolved: unresolved,
          record: null,
          recordError: ''
        };
      }
      /* 移出库却又收到「已在库」: 说明成员列表没覆盖到(例如笔记在子文件夹),
         真实结果是「已更新正文」, 不能报成重新入库或失败。 */
      const effectiveReason = (reason === 'kb_removed' && alreadyInKb) ? 'already_in_kb' : reason;
      let rec = priorRec;
      if (!priorFetched && guard) { try { rec = await guard.get(remote.docId); } catch (e) { rec = null; } }
      const remoteHash = canonicalDocHash(remote.content);
      const needSet = remote.contentEmpty || !o.bodyUnchanged;
      let outRec = rec;
      let recordError = '';
      if (needSet) {
        const saved = await updateDoc(o.call, Object.assign({}, base, {
          docId: remote.docId,
          createTime: remote.createTime || now,
          modifyTime: now,
          backendVersion: remote.backendVersion,
          summary: remote.summary
        }));
        outRec = await readBackRecord(o.call, saved.noteId, content);
        recordError = await rememberRecord(saved.noteId, outRec);
      } else if (guard && (!rec || (Number(rec.v) || 1) < DOC_HASH_VERSION)) {
        outRec = {
          hash: remoteHash, v: DOC_HASH_VERSION,
          modifyTime: remote.modifyTime, at: new Date().toISOString(), path: String(o.path || '')
        };
        try { await guard.put(remote.docId, outRec); } catch (e) { recordError = String((e && e.message) || e); }
      }
      if (guard && typeof guard.recordConflict === 'function') {
        try {
          await guard.recordConflict({
            docId: remote.docId,
            conflictDocId: '',
            reason: effectiveReason,
            reasonText: conflictReasonText(effectiveReason),
            at: new Date().toISOString(),
            path: String(o.path || ''),
            title: base.title
          });
        } catch (e) { /* 留痕失败不拦入库/重写 */ }
      }
      return {
        mode: needSet ? 'rewritten' : 'reattached',
        reason: effectiveReason,
        reasonText: conflictReasonText(effectiveReason),
        noteId: remote.docId,
        attached: true,
        content: content,
        citedDocIds: citedDocIds,
        unresolved: unresolved,
        record: outRec,
        recordError: recordError
      };
    }

    /* 4M: 远端 100006(彻底删除) 不再静默重建 —— 默认本轮 skipped 并留一行提示,
        由调用方弹 Notice / 记 errors; 用户点 Force re-push 或 pushAll(force) 时才重建。 */
    if (remoteDeleted && !o.force) {
      return {
        mode: 'skipped',
        reason: 'deleted_remote',
        reasonText: conflictReasonText('deleted_remote'),
        remoteDeleted: true,
        noteId: existingId,
        content: content,
        citedDocIds: citedDocIds,
        unresolved: unresolved,
        record: null,
        recordError: ''
      };
    }

    if (guard) {
      let reason = '';
      let rec = null;
      let remoteHash = '';
      if (fetchErr) reason = 'fetch_failed';
      else if (remote) {
        try { rec = await guard.get(remote.docId); } catch (e) { rec = null; }   /* 记录读失败 = 无记录 */
        remoteHash = canonicalDocHash(remote.content);
        if (!rec) reason = 'no_record';
        else if ((Number(rec.v) || 1) < DOC_HASH_VERSION && o.bodyUnchanged && !unresolved.length && !unresolvedDebt) {
          /* 旧记录(v1)的 hash 含节点 id, 换算法后必然对不上。本地正文没变时
             不存在要推的改动, 直接把远端当前语义指纹收养为新基线: 不写远端、
             不新建笔记, 只升级记录, 避免升级后第一轮把全部旧笔记误判成冲突。 */
          const adopted = {
            hash: remoteHash,
            v: DOC_HASH_VERSION,
            modifyTime: remote.modifyTime,
            at: new Date().toISOString(),
            path: String(o.path || '')
          };
          let adoptedError = '';
          try { await guard.put(remote.docId, adopted); } catch (e) { adoptedError = String((e && e.message) || e); }
          console.log('[ima-push] 4L: 旧推送记录升级为 v2 语义指纹（本地正文未变）: ' + String(o.path || remote.docId));
          return {
            mode: 'adopted',
            reason: 'legacy_adopted',
            noteId: remote.docId,
            content: content,
            citedDocIds: citedDocIds,
            unresolved: unresolved,
            record: adopted,
            recordError: adoptedError
          };
        } else if (o.bodyUnchanged && !unresolved.length && !unresolvedDebt && String(rec.hash) !== remoteHash) {
          /* 本地没改、远端变了: 4L 的真冲突判据只认「本地也改过」。
             这里既不覆盖远端, 也不另存冲突副本(那只会复制一份旧内容),
             留给拉取/人工处理, 返回 skipped 让调用方如实计数。 */
          console.log('[ima-push] 4L: 本地正文未变但远端已改, 跳过覆盖: ' + String(o.path || remote.docId));
          return {
            mode: 'skipped',
            reason: 'remote_changed',
            reasonText: conflictReasonText('remote_changed'),
            noteId: remote.docId,
            content: content,
            citedDocIds: citedDocIds,
            unresolved: unresolved,
            record: null,
            recordError: ''
          };
        } else if (String(rec.hash) !== remoteHash) reason = 'remote_changed';
      }
      if (reason) {
        /* 冲突: 原笔记一个字不动, 本地内容另存一篇【冲突笔记】 */
        const ctitle = typeof guard.nextConflictTitle === 'function'
          ? await guard.nextConflictTitle(existingId, base.title)
          : base.title + '-冲突';
        const made = await createDoc(o.call, Object.assign({}, base, {
          title: ctitle,
          docId: makeLocalId(now),
          createTime: now,
          modifyTime: now,
          summary: ''
        }));
        const rec = await readBackRecord(o.call, made.noteId, content);
        const reasonText = conflictReasonText(reason);
        /* 冲突原因必须可追溯: 内存记录之外再落一条最近冲突清单(push-records.json) */
        if (typeof guard.recordConflict === 'function') {
          try {
            await guard.recordConflict({
              docId: existingId,
              conflictDocId: made.noteId,
              reason: reason,
              reasonText: reasonText,
              at: new Date().toISOString(),
              path: String(o.path || ''),
              title: ctitle
            });
          } catch (e) { /* 留痕失败不拦冲突副本落库 */ }
        }
        return {
          mode: 'conflict',
          reason: reason,
          reasonText: reasonText,
          error: fetchErr ? String((fetchErr && fetchErr.message) || fetchErr) : '',
          noteId: made.noteId,
          originalNoteId: existingId,
          title: ctitle,
          path: String(o.path || ''),
          name: String(o.title || ''),
          backendVersion: made.backendVersion,
          content: content,
          citedDocIds: citedDocIds,
          unresolved: unresolved,
          record: rec,
          recordError: await rememberRecord(made.noteId, rec)
        };
      }
    }

    if (remote) {
      const saved = await updateDoc(o.call, Object.assign({}, base, {
        docId: remote.docId,
        createTime: remote.createTime || now,
        modifyTime: now,
        backendVersion: remote.backendVersion,
        summary: remote.summary
      }));
      const rec = await readBackRecord(o.call, saved.noteId, content);
      return {
        mode: 'set',
        noteId: saved.noteId,
        backendVersion: saved.backendVersion,
        content: content,
        citedDocIds: citedDocIds,
        unresolved: unresolved,
        record: rec,
        recordError: await rememberRecord(saved.noteId, rec)
      };
    }
  }

  const made = await createDoc(o.call, Object.assign({}, base, {
    docId: makeLocalId(now),
    createTime: now,
    modifyTime: now,
    summary: ''
  }));
  const rec = await readBackRecord(o.call, made.noteId, content);
  const addReason = remoteDeleted ? 'deleted_remote' : '';
  /* Force 重建时才走到这里, 文案必须与「已跳过重建」区分 */
  const addReasonText = addReason ? '远端已删除，已重建' : '';
  if (addReason && guard && typeof guard.recordConflict === 'function') {
    try {
      await guard.recordConflict({
        docId: String(o.existing && o.existing.docId ? o.existing.docId : ''),
        conflictDocId: made.noteId,
        reason: addReason,
        reasonText: addReasonText,
        at: new Date().toISOString(),
        path: String(o.path || ''),
        title: base.title
      });
    } catch (e) { /* 留痕失败不拦重建 */ }
  }
  return {
    mode: 'add',
    reason: addReason,
    reasonText: addReasonText,
    noteId: made.noteId,
    backendVersion: made.backendVersion,
    content: content,
    citedDocIds: citedDocIds,
    unresolved: unresolved,
    record: rec,
    recordError: await rememberRecord(made.noteId, rec)
  };
}

module.exports = {
  MEDIA_TYPE_NOTE: MEDIA_TYPE_NOTE,
  OP_ALL: OP_ALL,
  computeCitedDocIds: computeCitedDocIds,
  parseInline: parseInline,
  markdownToFmt2: markdownToFmt2,
  buildSetDocRequest: buildSetDocRequest,
  buildAddDocRequest: buildAddDocRequest,
  hasWikilinks: hasWikilinks,
  findLinkFile: findLinkFile,
  wikilinkTargets: wikilinkTargets,
  orderPushFiles: orderPushFiles,
  countWords: countWords,
  fetchDoc: fetchDoc,
  createDoc: createDoc,
  updateDoc: updateDoc,
  stableStringify: stableStringify,
  canonicalDocHash: canonicalDocHash,
  stripVolatileFields: stripVolatileFields,
  DOC_HASH_VERSION: DOC_HASH_VERSION,
  conflictReasonText: conflictReasonText,
  pushNote: pushNote
};
};

__defs["push-records.js"] = function (module, exports, require) {
'use strict';

/*
  推送冲突防护的本地记录: docId -> 上次推送读回的正文 hash + 时间。
  只落在 %LOCALAPPDATA%\ima-obsidian\push-records.json, 不进仓、不进 vault、不记正文。
  记录丢失(重装/换机/被清)一律视为冲突: 宁可多存一份【冲突笔记】, 也不静默覆盖。
*/

const fs = require('fs');
const os = require('os');
const path = require('path');

const STORE_DIR = path.join(process.env.LOCALAPPDATA || os.tmpdir(), 'ima-obsidian');
const STORE_FILE = path.join(STORE_DIR, 'push-records.json');

function emptyStore() {
  return { version: 1, docs: {}, conflicts: {}, lastConflicts: [] };
}

function normalizeStore(raw) {
  const d = raw && typeof raw === 'object' ? raw : {};
  return {
    version: 1,
    docs: d.docs && typeof d.docs === 'object' ? d.docs : {},
    conflicts: d.conflicts && typeof d.conflicts === 'object' ? d.conflicts : {},
    /* 最近冲突留痕: 只记编号/原因/路径/标题, 不记正文 */
    lastConflicts: Array.isArray(d.lastConflicts) ? d.lastConflicts.slice(0, LAST_CONFLICTS_MAX) : []
  };
}

const LAST_CONFLICTS_MAX = 50;

/* 读坏文件当作空库: 空库 = 无记录 = 下次推送走冲突分支, 只会多存不会覆盖 */
function readStore(file) {
  try {
    return normalizeStore(JSON.parse(fs.readFileSync(file, 'utf8')));
  } catch (e) {
    return emptyStore();
  }
}

/* 先写临时文件再原子改名, 避免写一半断电留下坏 JSON */
function writeStore(data, file) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = file + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(normalizeStore(data)), 'utf8');
  fs.renameSync(tmp, file);
}

function pad2(n) {
  return (n < 10 ? '0' : '') + n;
}

/* 冲突笔记标题里的时间戳: YYYYMMDD-HHmm(本地时区) */
function stampOf(at) {
  const d = at instanceof Date ? at : new Date(at == null ? Date.now() : at);
  if (isNaN(d.getTime())) return stampOf(new Date());
  return String(d.getFullYear()) + pad2(d.getMonth() + 1) + pad2(d.getDate()) +
    '-' + pad2(d.getHours()) + pad2(d.getMinutes());
}

/* 标题清洗: 文件名非法字符换空格, 截断到 60 字, 空标题回落「笔记」 */
function safeTitle(title) {
  const t = String(title == null ? '' : title).replace(/[\\/:*?"<>|\r\n\t]/g, ' ').replace(/\s+/g, ' ').trim();
  return t.slice(0, 60) || '笔记';
}

function conflictTitle(baseTitle, at) {
  return '【冲突笔记】' + safeTitle(baseTitle) + '-' + stampOf(at);
}

class PushRecords {
  constructor(file) {
    this.file = file || STORE_FILE;
    this.data = readStore(this.file);
  }

  get(docId) {
    const rec = this.data.docs[String(docId)];
    if (!rec || !rec.hash) return null;
    return {
      hash: String(rec.hash),
      /* 旧记录没有 v 字段, 按 v1(含节点 id 的旧算法)处理, 交给推送侧一次性收养 */
      v: Number(rec.v) || 1,
      at: rec.at || '',
      modifyTime: Number(rec.modifyTime) || 0,
      path: String(rec.path || '')
    };
  }

  put(docId, rec) {
    const r = rec || {};
    this.data.docs[String(docId)] = {
      hash: String(r.hash || ''),
      v: Number(r.v) || 2,
      at: r.at || new Date().toISOString(),
      modifyTime: Number(r.modifyTime) || 0,
      /* 推送时的本地相对路径: 拉取侧 docId -> 本地文件名 的兜底映射 */
      path: String(r.path || '')
    };
    this.save();
  }

  drop(docId) {
    if (this.data.docs[String(docId)]) {
      delete this.data.docs[String(docId)];
      this.save();
    }
  }

  /* 同一篇在同一分钟连续冲突时追加 -2 / -3..., 保证两篇冲突笔记不同名。
     只记上次时间戳与序号, 不记标题原文。 */
  nextConflictTitle(sourceDocId, baseTitle, at) {
    const when = at instanceof Date ? at : new Date(at == null ? Date.now() : at);
    const stamp = stampOf(when);
    const key = String(sourceDocId);
    const last = this.data.conflicts[key];
    const seq = last && last.stamp === stamp ? (Number(last.seq) || 1) + 1 : 1;
    this.data.conflicts[key] = { stamp: stamp, seq: seq };
    this.save();
    const base = conflictTitle(baseTitle, when);
    return seq > 1 ? base + '-' + seq : base;
  }

  recordConflict(entry) {
    const e = entry || {};
    this.data.lastConflicts.unshift({
      docId: String(e.docId || ''),
      conflictDocId: String(e.conflictDocId || ''),
      reason: String(e.reason || ''),
      reasonText: String(e.reasonText || ''),
      at: e.at || new Date().toISOString(),
      path: String(e.path || ''),
      title: String(e.title || '')
    });
    if (this.data.lastConflicts.length > LAST_CONFLICTS_MAX)
      this.data.lastConflicts.length = LAST_CONFLICTS_MAX;
    this.save();
    return this.data.lastConflicts[0];
  }

  save() {
    try {
      writeStore(this.data, this.file);
      return true;
    } catch (e) {
      return false;
    }
  }
}

module.exports = {
  STORE_DIR: STORE_DIR,
  STORE_FILE: STORE_FILE,
  LAST_CONFLICTS_MAX: LAST_CONFLICTS_MAX,
  PushRecords: PushRecords,
  conflictTitle: conflictTitle,
  stampOf: stampOf,
  safeTitle: safeTitle
};
};

module.exports = __require("bundle.js", "./main.js");
