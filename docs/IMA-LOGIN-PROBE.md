# 登录链路可行性验证（单 3A · B-2 路线）

问题：程序不依靠已运行的 ima 客户端，能不能自己拿到一个有效会话（能通过 `get_doc_sig` 返回非 41）？

**结论：B-2 成立。** 扫码登录全程可用程序完成，会话落在 HTTP 头的 `x-ima-cookie` + `x-ima-bkn` 上，不需要客户端、不需要客户端本地凭据。

实测：自建二维码 → 用户微信扫码 → 长轮询取 `wx_code` → `POST /cgi-bin/auth_login/login` 换 token → `get_doc_sig` 返回 `{"code":0,"msg":"ok","upload_sig":"…"}`（**非 41**）。

## 1. 登录链路（从 login 前端 bundle 取，2026-12-10）

入口页 `https://ima.qq.com/login/` → `assets/login/assets/index-Dv6O2ULQ.js`（1,087,462 B）。

| 环节 | 端点 / 字段 | 证据 |
| --- | --- | --- |
| 二维码 | `GET https://open.weixin.qq.com/connect/qrconnect?appid=<APPID>&redirect_uri=<ENC>&response_type=code&scope=snsapi_login&state=<s>&lang=cn&styletype=1&stylelite=1` | 前端 `new window.WxLogin({appid, scope:'snsapi_login', redirect_uri, ...})` |
| 二维码图 | `GET https://open.weixin.qq.com/connect/qrcode/<uuid>` | 二维码页 HTML 里的 `uuid` |
| 轮询 | `GET https://long.open.weixin.qq.com/connect/l/qrconnect?uuid=<uuid>&_=<ts>` → `window.wx_errcode=408/404/405;window.wx_code='…'` | 实测见 §2 |
| 换票 | `POST https://ima.qq.com/cgi-bin/auth_login/login` | `LoginHttpServiceUrlPrefix = "auth_login"`，基址 `${origin}/cgi-bin/` |
| 续期 | `POST https://ima.qq.com/cgi-bin/auth_login/refresh`，body `{user_id, refresh_token, token_type}` | `LoginServiceProxy.refresh()` |
| 会话 | 请求头 `x-ima-cookie`（见 §4 键表）+ `x-ima-bkn: String(bkn(IMA-TOKEN))` + `from_browser_ima: 1` | `CookieServiceImpl.buildCookie()` / `KyServiceImpl.getHeader()` |

参数取值：
- `appid`（生产）= `wx0d63f5de059f1d52`；test 域用 `wx98bb917ba99f2eb7`
- `redirect_uri` = `encodeURIComponent(location.origin + '/login#/weixin-login?retrySession=…')`
- 登录请求体（snake_case，`auth_appid` 与二维码 appid 同一个）：
  `{account_type:2, code:<wx_code>, auth_appid:"wx0d63f5de059f1d52", client_info:{guid:<程序生成>, platform:4, qimei36:""}}`
- `platform` 是数字枚举：`1=ANDROID 2=IOS 3=H5 4=MAC 5=WIN 6=HM`

## 2. 实测全链路（2026-12-10 21:18–21:23）

| 步骤 | 请求 | 返回 |
| --- | --- | --- |
| 1 取二维码 | `qrconnect`，appid + `redirect_uri=https://ima.qq.com/login/` | 200，HTML 42,870 B，解析出 `uuid` |
| 2 取二维码图 | `GET /connect/qrcode/<uuid>` | 200，PNG 48,248 B |
| 3 未扫时轮询 | `l/qrconnect?uuid=…` | 15.2 s 后 `wx_errcode=408;wx_code=''` |
| 4 扫码后轮询 | 同上 | `408 → 404（已扫，待确认）→ 405`，带回 32 字符 `wx_code` |
| 5 换票 | `POST /cgi-bin/auth_login/login` | `{"code":0,"msg":"ok","token_type":14,"token_valid_time":"7200","refresh_token_valid_time":"31536000","id_type":"2", …}` |
| 6 打内部接口 | `POST /cgi-bin/notebook/logic/get_doc_sig`，body `{"docid":"1"}`，带 `x-ima-cookie` + `x-ima-bkn` | **`{"code":0,"msg":"ok","upload_sig":"KqBZAe4o0j4Nnfp48fofxe"}`** |
| 7 对照 | `POST /cgi-bin/notebook/logic/get_doc`，body `{"docid":"1"}`，同一会话 | `{"code":100001,"msg":"get doc_info docid is unvalid"}` — 已过鉴权，只剩参数校验 |

未登录时同一个 `get_doc_sig` 返回 `{"code":41,"msg":"登录失败，请重新登录"}`（单 2A 已测）。同端点、同请求体，仅换会话头，41 变 0 —— 鉴权归因明确。

## 3. 会话有效期与续期

| 项 | 值 | 来源 |
| --- | --- | --- |
| access token | `token_valid_time = 7200` 秒（2 小时） | 登录响应 |
| refresh token | 登录响应字段 `refresh_token_valid_time = 31536000`（365 天），但本机会话文件实测剩余约 30 天；`refresh` 接口不回该字段。**按较保守的 30 天计**（2026-12-10 22:20 更正） | 登录响应 + `status` 实测 |
| 续期方式 | `POST /cgi-bin/auth_login/refresh`，body `{user_id, refresh_token, token_type}` → 新 token 与新的有效期 | `LoginServiceProxy.refresh()` |
| 前端做法 | 到期前按 `tokenExpiredTime` 主动 refresh；refresh 也失败才重新扫码 | `checkLoginStatus()` |
| 落盘位置（客户端） | `localStorage['ima-universal-local-storage-AccountInfo']` | `LocalStorageService` |

## 4. 会话头怎么拼

```
x-ima-cookie: <键={值}; 键={值}; …>
x-ima-bkn: <bkn(IMA-TOKEN)>
from_browser_ima: 1
```

cookie 键（顺序即客户端顺序）：

| 键 | 值 | 必填性 |
| --- | --- | --- |
| 见 `docs/evidence/login-session-probe.json` 的 `session_cookie_keys` | PLATFORM / CLIENT-TYPE / WEB-VERSION / IMA-GUID / IMA-UID / IMA-TOKEN / IMA-REFRESH-TOKEN / UID-TYPE / TOKEN-TYPE | IMA-TOKEN 必须；其余实测缺省也能过鉴权（本次探测即 `CLIENT-TYPE=3`、`WEB-VERSION=999.999.999` 的兜底值） |

`bkn` 算法（Tencent 通用）：`t=5381; for c in s: t += (t<<5) + c.charCodeAt(0); return t & 2147483647`。

## 5. 对 B-2 的判定与代价

- **成立**：二维码、轮询、换票、带会话调用内部接口，四步全在程序侧完成，未读任何客户端 Cookies / LevelDB / DPAPI。
- 用户参与只有一次：微信扫一扫 + 手机点「确认登录」（约 5 分钟内完成）。
- 会话只存插件自己的存储（建议 `AccountInfo` 同构结构：token / refreshToken / 过期时间），2 小时刷一次。
- 残余风险：`qimei36` 传空也能过（本次已验），但个别接口可能按设备指纹做风控；如后续遇到，再补设备信息字段。

## 6. 回收与证据

- 临时产物：`probe/` 整体删除，65 文件 / 11,388,643 B（10.86 MB），含前端 bundle 9.43 MB、login bundle 1.09 MB、二维码 PNG、轮询脚本。
- 会话不留存：`wx_code.json`、`login_result.json` 随 probe 一并删除，仓内无 token / refresh token 明文。
- 保留证据：`docs/evidence/login-session-probe.json`（登录响应已脱敏，仅留结构与有效期）。
