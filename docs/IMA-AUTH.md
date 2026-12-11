# 认证层：扫码会话优先（4E）

日期：2026-12-11

## 两套凭据的职责边界

| 能力 | 扫码会话（内部 CGI） | OpenAPI（Client ID + API Key） |
| --- | --- | --- |
| 推送普通笔记（import_doc） | 不走 | ✓ |
| 推送带 `[[双链]]` 的笔记（add_doc / set_doc） | ✓ 唯一路径 | ✗ 写不出 `inline_link` |
| 拉取笔记正文 fmt2（get_doc） | ✓ | ✓ get_doc_content |
| 拉取知识库列表 / 文件 | 不走 | ✓ |
| 是否需要去开放平台申请 | 不需要 | 需要 |

结论：**会话是主路径**。用户没有开放平台凭据也能推送双链、拉取内部笔记；
OpenAPI 只保留给「有 Key 的老用户」和无双链的普通文件上传。

## 优先级

```js
chooseAuth(sessionState, hasApi)
  valid / refreshable -> 'session'
  expired / none + hasApi -> 'openapi'
  都没有 -> 'none'
```

- 两套都在：**会话优先**（`test/ima-session.test.cjs` 的「优先级」用例锁住）。
- 会话过期但仍有 Key：拉取退回 OpenAPI；带双链的推送会明确报错要求重扫，
  不会悄悄退化成纯文本。
- 都没有：推送双链直接提示「请扫码登录」；拉取提示未登录。

## 会话存储与续期

- 存在插件自己的 `data.json`（`settings.imaSession`），不进仓、不进日志、不写进笔记正文。
- 字段：`guid / userId / token / refreshToken / tokenType / idType / tokenExpireAt / refreshExpireAt`。
- access token 约 2 小时；距过期 5 分钟内自动 refresh；refresh token 约 30 天。
- 插件启动时后台续期一次；失败只弹一次「登录已过期，请重新扫码」，不阻塞加载。
- 续期或刷新后的新 token 立刻 `saveSettings()` 落盘。
- 内部接口返回 401 / 100001 / 200002 时统一转成「登录状态已失效，请重新扫码」，
  不会把裸 401 丢给界面。

## 扫码入口

设置 → **IMA 账号（扫码登录）** → 「扫码登录」：

1. 插件自己请求微信 qrconnect，拿到二维码 PNG；
2. 二维码以 data URL 显示在 Obsidian 的弹窗里（不落盘、不经过聊天转发）；
3. 轮询 `long.open.weixin.qq.com`，已扫码显示「请在手机上确认」；
4. 成功后换 token、写 `data.json`、关闭弹窗并提示「IMA 登录成功」。

关闭弹窗即停止轮询；「重新生成」会作废上一张二维码。

## 迁移说明

- 旧的 `%LOCALAPPDATA%\ima-obsidian\session.json`（CLI 扫码工具）不再被插件读取。
  `tools/ima-login.js` 仍可用于开发诊断，协议与插件共用 `ima-session.js`。
- 不读取、不复制用户 vault 里任何既有的 Client ID / API Key。

## 单测覆盖

`test/ima-session.test.cjs`（12 条）：

- 四态判定 none / valid / refreshable / expired；
- 有效会话不发起网络；
- 临近过期自动续期并返回新 token；
- 续期被拒 → `SESSION_EXPIRED` 可读文案；
- 无会话 → `NO_SESSION` 提示扫码；
- `buildHeaders` 的 cookie 与 bkn；
- `cgiCall` 对 200001 重试、对 401 转成重新扫码；
- 扫码全流程（二维码 → 405 → 换 token）与 666 过期；
- `describe` 不泄露 token；
- 优先级 `chooseAuth` 六种组合。

## 交付形态验收

2026-12-11，dist 三件（`main.js` / `manifest.json` / `versions.json`）装进临时空 vault，
独立 Obsidian profile，**没有填 Client ID / API Key**。

入口位置：设置 → 第三方插件 → IMA知识库同步 → 设置（齿轮）→ 顶部「IMA 账号（扫码登录）」；
二维码就在这个设置页弹出的 `ImaQrLoginModal` 里显示，扫完弹窗自动关闭并提示「IMA 登录成功」。

| 步骤 | 结果 |
| --- | --- |
| 扫码登录 | 设置页显示「已登录：uid 001a49aef2c033ba，续期窗口约 30 天」，Client ID / API Key 两栏为空（`docs/evidence/4e-settings-logged-in.png`、`4e-qr-modal.png`） |
| 推目标笔记 | add_doc 成功，note_id `7537000244600630`，落库 `001a49aef2c033ba` |
| 推引用笔记 | add_doc 成功，note_id `7537000366234555`，正文里 `[[4E验收-目标笔记]]` 变 `inline_link` |
| 再推一篇 | note_id `7537002006185654`，验证第二轮同样可用 |
| ima 侧读回 | `get_doc`（带 `op`）返回节点 `h1,p,p+inline_link`，链接 docId `7537000244600630`、title `4E验收-目标笔记`、mediaType 11、displayStyle icon-text |
| 知识库可见 | `add_knowledge` 后 `get_knowledge_list` 里出现「4E验收-回环」（type 11），我的知识库共 8 项 |
| 拉回片段 | `note-link.renderFmt2Doc` 把同一篇还原成 `引用目标：[[4E验收-目标笔记]]` |

两条会话专用接口（`test/ima-session.test.cjs` 锁路径拼接）：

- `POST /cgi-bin/knowledge_tab_reader/get_addable_knowledge_base_list`
  body `{limit, cursor:"", mediaType:11, supportTypes:[1,2,3,4]}` → 可写知识库列表；
  缺 `supportTypes` 会返回空数组，容易被误判成「没有知识库」。
- `POST /cgi-bin/knowledge_tab_writer/add_knowledge`
  body `{media_type:11, knowledge_base_id, note_info:{note_id}}` → 把新建笔记挂进知识库。

零规则推送：当前笔记不在任何同步规则目录里时，点「Push current note」会用会话列表的
第一个可写库（通常是「我的知识库」）作目标；批量/定时同步仍只走规则，不会因此偷偷上传。
