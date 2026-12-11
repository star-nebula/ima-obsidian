# 内联引用写入通道：已打通（程序写入，不操控界面）

结论：**能写。** 走客户端同款的内部 CGI `set_doc`（改已有笔记）与 `add_doc`（新建笔记），
请求体里带 `doc_info.content_info`（fmt2 节点树）和 `doc_info.bilink_info.cited_docids`。
实测 `code:0`，fmt2 读回含 `type:"inline_link"` + `docId` + `mediaType:11`。

单 3B 当时判“写不进去”，原因是请求体不对，不是通道不存在。
这次用本地中间人抓到客户端真实调用，再从客户端扩展里读到未混淆的请求构造函数，按原样拼出来。

## 1. 怎么定位到的

1. 客户端是 Electron，走系统代理 `127.0.0.1:10808`（Clash Verge）。
2. 用 Node 写了一个只拦截 `*.qq.com / *.tencent.com` 的中间人代理（本机自签根证书，装到当前用户根存储），
   其余流量原样隧道转发，系统代理临时指向它。
3. 抓到客户端实时请求：

   ```
   POST /cgi-bin/notebook/logic/get_doc_version
   {"docid":"7536786351870779"}
   ```

   `7536786351870779` 正是 3B 的靶子笔记，说明客户端就是打这套 CGI，服务端也认这个编号。
4. 客户端扩展目录里有**未压缩的 TypeScript 源码**（416 个文件 / 20 MB）：

   ```
   %LOCALAPPDATA%\ima.copilot\User Data\Default\Extensions\
     cninonkgpcmdognjppglnkelbkhlhhee\4.64.3_0\assets\ima-background.ts.js
   ```

   其中 `src/libs/cgi-service/doc-service/helper/convert-req.ts` 就是
   `convertSetDocRequest` / `convertAddDocRequest`，字段一个不缺。
5. 清理：系统代理已恢复 `127.0.0.1:10808`；自签根证书已从“当前用户 → 受信任的根证书颁发机构”删除；
   中间人进程与 `probe/` 目录已删（回收 184,561 字节）。

## 2. 引用节点长什么样（服务端已存住的原文）

```json
{
  "children": [{ "text": "" }],
  "type": "inline_link",
  "url": "http://ima.qq.note/note.com",
  "title": "IMA双链测试-目标笔记B",
  "target": "_blank",
  "displayStyle": "icon-text",
  "mediaType": 11,
  "docId": "7536747403565698",
  "id": "lnkmxib1dib"
}
```

客户端还支持另外两种展示形态（`link_card` / `a`），三者只要带 `mediaType:11 + docId`，
都算双链，`cited_docids` 也都认。

## 3. 写入请求体（set_doc）

完整样例：`docs/evidence/set-doc-request.json`（内容字段已截断）。关键结构：

```json
{
  "docid": "<笔记编号>",
  "req_id": "<modifyTime 毫秒>",
  "doc_info": {
    "basic_info": { "basic_info": { "docid": "...", "title": "...", "create_time": 0, "modify_time": 0,
                                    "content_size": 0, "summary": "", "summary_style": {}, "tags": [],
                                    "extend": { "title_input": "2", "water_mark": "" } },
                    "version": "<后端版本号>", "lastsign_time": 0 },
    "content_info": { "content_info": { "content": "<fmt2 节点树 JSON 字符串>", "doctype": 0, "extend": {} },
                      "compress_type": 1 },
    "resource_info": { "resource_info": { "res_size": {} }, "lastsign_time": 0 },
    "attach_info": { "attach_info": [] },
    "bilink_info": { "cited_docids": ["<被引用笔记编号>"] }
  },
  "is_guide_doc": false,
  "doc_ver": { "doc_ver": "<后端版本号>" },
  "op": { "op_basic": true, "op_content": true, "op_resource": true,
          "op_attach": true, "disable_cover": false, "op_attach_detail": true },
  "operate_history": 0,
  "words_num": 20
}
```

四个必须对的细节（3B 就是错在这里）：

| 字段 | 要求 | 错法后果 |
| --- | --- | --- |
| `attach_info.attach_info` | **数组** | 传 `{}` → `cannot unmarshal object into Go value of type []json.RawMessage` |
| `op` | 六个开关齐全 | 缺了服务端按默认处理，正文不落 |
| `doc_ver.doc_ver` | 用 `get_doc` 读到的当前版本 | 空版本 → 版本冲突 |
| `bilink_info.cited_docids` | 从 content 提取、去重 | 缺了引用关系不建，`cited_count` 不涨 |

`add_doc`（新建笔记）用同一套 `doc_info`，不带 `docid/doc_ver/op`，外层再加
`is_guide_doc`、`knowledge_base_id`、`knowledge_folder_id`、`words_num`；
本地临时编号用 `local-<uuid>`，服务端返回真实编号。

## 4. 实测证据

| 动作 | 结果 |
| --- | --- |
| `set_doc` 写靶子 `7536786351870779` | `code:0`；读回第 3 个节点是 `inline_link` + `docId 7536747403565698` + `mediaType 11`；`content_size` 487 |
| `add_doc` 新建带引用的笔记 | `code:0`，服务端编号 `7536964618181961`；读回同样含 `inline_link` |
| 被引用笔记 B 的 `bilink_info` | `cited_count` 从 1 变 **2**（A2 一次 + 本次靶子一次），反向关系由服务端建立 |
| 用户既有笔记 | 未触碰，只有靶子与新建测试笔记发生变化 |

## 5. 可复现的最小步骤

1. `node tools/ima-login.js status` 确认会话有效（失效会走 refresh，30 天有效）。
2. `get_doc`（body 带 `docid` + `op`）拿到 `content` 与 `doc_ver.doc_ver`。
3. 在 content 里插入上面的 `inline_link` 节点。
4. 按第 3 节拼 `set_doc` 请求体，`cited_docids` 填被引用笔记编号。
5. `POST /cgi-bin/notebook/logic/set_doc`，`code:0` 即成功；再 `get_doc` 读回核对。

代码侧已落成纯函数模块 `note-push.js`（`markdownToFmt2` / `buildSetDocRequest` /
`buildAddDocRequest` / `computeCitedDocIds`），单测 11 条；全仓 54 条全绿。

## 6. 边界与未做

- **整篇覆盖**：`set_doc` 每次都写整篇 content，必须先把最新版读下来再改，不能只发增量。
- **版本冲突**：客户端遇到冲突会把本地版本另存为一篇“【冲突笔记】”，本仓尚未实现这套兜底。
- **封面 / 摘要 / 字数**：客户端是本地算好再上报；本模块目前只算 `content_size` 与 `cited_docids`，
  `summary` 由调用方给。标题输入类型固定 `2`（summary）。
- **图片 / 附件**：`attach_info` 目前恒为空数组，带附件推送未验证。
- **接线**：`note-push.js` 还没接进 `main.js` 的推送流程（那 990 行），按约定另开一单。
- **会话**：依赖 `tools/ima-login.js` 的扫码会话；refresh token 实测约 30 天。

## 7. 留给用户删的测试笔记

| 编号 | 标题 |
| --- | --- |
| `7536964618181961` | IMA双链测试-add_doc 程序新建 |
| `7536786351870779` | IMA双链测试-3B靶子 |
| `7536747638426313` | IMA双链测试-引用笔记A2 |
| `7536747424537699` | IMA双链测试-引用笔记A |
| `7536747403565698` | IMA双链测试-目标笔记B |

ima 没有删除接口，需要在客户端手动删。
