# 推送侧写引用：可行性实测（单 2A）

结论：**内部接口存在，能承载 `inline_link`；官方 OpenAPI 不能；卡点在鉴权（登录态 cookie），不在接口缺失。**

一句话：客户端把 fmt2 JSON 原样交给内部 `set_doc`，官方 `import_doc` 只吃 markdown，而 markdown 序列化器把 `docId` 丢了。

---

## 1. 客户端侧：引用节点怎么造、怎么序列化

证据来源：ima 笔记前端 chunk（`var-*.ba`、`workspace-mobile-*.js`、`get-doc-use-case-*.js`、`element-helper-*.js`），2026-12-10 抓取，逐字引用如下。

节点定义（Tiptap 自定义节点）：

```
xW = he({ key: `inline_link`, node: { isElement:!0, isVoid:!0, isInline:!0 } })
```

插入函数构造的节点字段：

```
{ type:G.inlineLink, url, title, target:`_blank`, displayStyle:`icon-text`,
  children:[{text:``}], mediaId?, mediaType?, docId?, coverUrl? }
```

markdown 序列化（决定 fmt1 长什么样）：

```
ATe = { serialize: e => ({ type:`link`, url: e.url||``,
        children:[{ type:`text`, value: e.title||e.url||`链接` }] }) }
```

要点：**markdown 只保留 `url` 与 `title`，`docId` / `mediaType` 不进 markdown**。这也是官方写入丢身份的根因，与服务端是否校验无关。

写入链路（编辑器 → 代理层）：

```
docService.setDoc(e)  =>  messenger.post({ action:T.SetDoc, data:e, from:agentId, to:`proxy` })
```

即编辑器保存的是**整篇 fmt2 文档对象**（含 `inline_link` 节点），不是 markdown。

## 2. 内部接口：存在性实测

基址从 chunk 取：`${location.origin}/cgi-bin` + `notebook/logic`。

对每个候选路径发一次**不带登录态**的 POST（body 统一 `{"docid":"1"}`），以「404 不存在 / 200+code 表示存在」判定：

| 路径 | 结果 | 判定 |
| --- | --- | --- |
| `/cgi-bin/notebook/logic/get_doc_sig` | 200 `{"code":41,"msg":"登录失败，请重新登录"}` | 存在 |
| `/cgi-bin/notebook/logic/set_doc` | 200 `code:41` | 存在 |
| `/cgi-bin/notebook/logic/get_doc` | 200 `code:41` | 存在 |
| `/cgi-bin/notebook/logic/add_doc` | 200 `code:41` | 存在 |
| `delete_doc` / `get_doc_content` / `update_doc_content` / `save_doc` / `commit_doc` / `sync_doc` / `get_doc_quick` | 404 | 不存在（不是这套命名） |

同一请求带上开放接口头（`ima-openapi-clientid` / `ima-openapi-apikey`）打 `set_doc`，仍返回 `code:41 登录失败`。

**结论：内部写接口存在，鉴权是登录态 cookie，开放接口的 api key 不通用。**

请求体形态（脱敏示意，字段名取自客户端数据代理契约）：

```
POST /cgi-bin/notebook/logic/set_doc
Cookie: <登录态>
{
  "docid": "<24 位以内数字串>",
  "title": "<标题>",
  "content": "<fmt2 JSON 字符串>",
  "content_format": 2,
  "backend_version": "<版本号>"
}
```

`content` 内节点即为第 1 节的 fmt2 结构；`inline_link` 节点带 `docId` + `mediaType:11` 时可被判为笔记引用。

## 3. 官方 OpenAPI：三条写法实测都失败

`openapi/note/v1/import_doc` 的必填约束：`content_format` 固定 `1`（markdown）。传 2 直接拒绝：

```
{"code":210001,"msg":"ImportDoc just support markdown"}
```

用我自建的 3 篇测试笔记，分别写入三种「想让服务端认成引用」的 markdown（目标 `docId=7536747403565698`）：

| 写法 | 导入结果 | fmt2 读回 |
| --- | --- | --- |
| `[目标笔记B](ima://7536747403565698)` | 成功，note_id `7536757146910833` | `type:"a"`，无 `inline_link` |
| `[目标笔记B](https://ima.qq.com/note/7536747403565698)` | 成功，note_id `7536757151126738` | `type:"a"`，无 `inline_link` |
| `[目标笔记B](ima-note://7536747403565698)` | 成功，note_id `7536757151126488` | `type:"a"`，无 `inline_link` |

读回样例（截断）：

```
{"children":[{"children":[{"text":"目标笔记B"}],"type":"a",
  "url":"https://ima.qq.com/note/7536747403565698","id":"1J3dGP"}],"type":"p"}
```

对照：客户端「插入 → 笔记」造出来的 fmt2 是

```
{"type":"inline_link","url":"http://ima.qq.note/note.com","title":"…","target":"_blank",
 "displayStyle":"icon-text","mediaType":11,"docId":"7536747403565698","id":"oAxYEqeHmu"}
```

差异只在节点类型与 `docId`/`mediaType`：**开放接口把引用降级成普通链接，且没有参数能改变这一点。**

---

## 4. 二分结论

**② 造不出（在开放接口层），但接口并未缺失，卡在鉴权层。**

- 卡点位置：内部 `set_doc` 需要 ima 登录态 cookie；开放接口 api key 无效。
- 代价评估：
  - 方案 A（推荐先验证）：在带登录态的浏览器上下文里发 `set_doc`，一篇自建测试笔记、一次写入、一次 fmt2 读回即可定论。前提是用户在该浏览器登录一次 ima（扫码），登录态只在浏览器内使用，不落盘、不外传。
  - 方案 B：复用桌面客户端登录态（从客户端会话存储取 cookie）。可行但涉及读取用户会话凭据，风险与合规成本高，不建议作为插件默认路径。
  - 方案 C：客户端注入（在 ima 客户端 webview 里执行插入）。免 cookie 提取，但需要宿主支持脚本注入，跨平台成本最高。
- 未验证项：`set_doc` 的 `content_format` 取值与 `backend_version` 是否必须匹配服务端当前版本；需真机写入一次才能确认。这是方案 A 那一次实测要回答的问题。

## 5. 证据文件

- `docs/evidence/a2_fmt2.json`、`a2_fmt1.json`、`a2_fmt0.json`：客户端「插入笔记」样本的三种读取格式。
- `docs/evidence/writeback_fmt2.json`：官方接口写入后读回（普通链接）。
- `docs/evidence/t2a_*_fmt2.json`：本轮三种 markdown 写法读回的 fmt2。
- 前端 bundle（app.js + 57 个 chunk）已在结论落地后删除，回收 5.00 MB；探针目录整体回收后再报一次总量。

## 6. 补充复核（2026-12-10 20:30）

用户分享页 DOM 出现 `slate-inline_link`，一度疑似推翻本结论。复核结果：分享页那篇是客户端「插入 → 笔记」建的 `7536747638426313`（更新时间 19:05），不是 import_doc 写的 `7536757151126738`（19:42 写入，`create_time == modify_time`，读回仍是 `a`）。三篇 import 笔记读回与证据文件逐字节一致，服务端未回写。详见 `docs/IMA-SHARE-PAGE-CHECK.md`。**本文件结论不变。**
