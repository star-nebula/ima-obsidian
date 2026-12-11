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
