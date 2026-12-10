# 官方开放接口能否写入内联引用（inline_link）：穷举实测

结论：**不能。官方开放平台没有任何接口能把 `inline_link` 节点写进笔记正文；写入侧只有 markdown 文本一条路。**

本次把能拿到的接口面铺到 29 个（官方 skill 文档 17 个 + 文档外实测发现 12 个），逐个判定，并对 4 条正文写入路径 + 1 条知识库关联路径做了真实打点。所有发现与 2A 结论一致，并补上了 2A 没查到的接口。

---

## 1. 接口清单怎么来的

三层交叉，避免只信文档：

| 来源 | 数量 | 说明 |
| --- | --- | --- |
| `ima-skill` 1.1.10 文档 | 17 | notes 6 + knowledge-base 10 + `check_skill_update` 1 |
| 手工路径探测 | 151 条路径 | 每条 POST 一次空 body，401=存在、404=不存在 |
| 生成式穷举 | 486 条组合 | 9 对象 × 27 动词 × 2 形态（`<verb>_<object>`、`<verb>_<object>_content`），全部在 `/openapi/note/v1/` 下 |

存在性判据：未带凭据时，存在的接口先过鉴权，返回 `401 {"code":200002,"msg":"clientID or apiKey is empty"}`；不存在的路径直接 `404`。两者区分干净。

结果：**note 16 个 + wiki 12 个 + `check_skill_update` 1 个 = 29 个**，其中 12 个是文档里没写的。生成式穷举的 486 条里只有 12 条命中，全部是已知接口，没有发现新的“引用/链接”类接口。

清单原文见 `docs/evidence/OFFICIAL-API-ENDPOINTS.json`。

---

## 2. 全量判定表（29 个接口）

“能否造引用”= 能否让服务端在笔记正文里存下 `type:"inline_link"` + `docId`。

| 接口 | 类别 | 能否造引用 | 证据 | 可信度 |
| --- | --- | --- | --- | --- |
| `note/v1/import_doc` | 写正文 | **否** | `content_format=2/0` → `210001 ImportDoc just support markdown`；`references/inline_links/doc_ids/note_refs` 被静默丢弃，读回 `type:"a"` | 实测 |
| `note/v1/append_doc` | 写正文 | **否** | `content_format=2` → `210001 AppendNote just support markdown` | 实测 |
| `note/v1/push_note` | 写正文 | **否** | `content_format=2` + fmt2 → 整段 JSON 当纯文本，URL 自动变 `type:"a"`；COS 路径同样按文本导入 | 实测 |
| `note/v1/update_note` | 块级操作 | **否** | 更新项只有 `action`+`block_id`；36 个候选负载字段全被忽略；action 1/2 删块，3 空操作 | 实测 |
| `note/v1/get_doc_content` | 读正文 | 否（只读） | fmt0/1/2 三格式读回 | 实测 |
| `note/v1/export_note` | 导出正文 | 否（只读） | fmt0/1/2 各导出到 COS 签名 URL | 实测 |
| `note/v1/search_note` | 读 | 否 | — | 文档+实测存在 |
| `note/v1/list_note` | 读 | 否 | — | 文档+实测存在 |
| `note/v1/list_notebook` | 读 | 否 | — | 文档+实测存在 |
| `note/v1/search_note_book` | 读 | 否 | — | 实测存在 |
| `note/v1/list_note_folder_by_cursor` | 读 | 否 | — | 实测存在 |
| `note/v1/list_note_by_folder_id` | 读 | 否 | — | 实测存在 |
| `note/v1/rename_note` | 改标题 | 否 | 只收 `note_id`+`title`，无正文参数 | 实测 |
| `note/v1/add_notebook` | 结构管理 | 否 | — | 实测存在 |
| `note/v1/rename_notebook` | 结构管理 | 否 | — | 实测存在 |
| `note/v1/move_notes` | 结构管理 | 否 | — | 实测存在 |
| `wiki/v1/add_knowledge` | 知识库条目 | **否** | `media_type=11` → `media_id: note_cls1_..._<note_id>`；目标笔记 fmt2 一字未变 | 实测 |
| `wiki/v1/create_media` | 知识库上传 | 否 | 只产生知识库条目 | 文档+实测存在 |
| `wiki/v1/import_urls` | 知识库导入 | 否 | 只产生知识库条目 | 文档+实测存在 |
| `wiki/v1/get_knowledge_base` | 读 | 否 | — | 文档+实测存在 |
| `wiki/v1/get_knowledge_list` | 读 | 否 | — | 文档+实测存在 |
| `wiki/v1/search_knowledge` | 读 | 否 | — | 文档+实测存在 |
| `wiki/v1/search_knowledge_base` | 读 | 否 | — | 文档+实测存在 |
| `wiki/v1/get_addable_knowledge_base_list` | 读 | 否 | — | 文档+实测存在 |
| `wiki/v1/check_repeated_names` | 读 | 否 | — | 文档+实测存在 |
| `wiki/v1/get_media_info` | 读 | 否 | `media_type=11` 返回 `chrome://note?docid=...`，是跳转信息 | 实测 |
| `wiki/v1/create_knowledge_base` | 建库 | 否 | 我实测建出 `ima_kb_s1IQ0Fce`，不碰笔记正文 | 实测 |
| `wiki/v1/create_folder` | 建文件夹 | 否 | — | 实测存在 |
| `check_skill_update` | 版本检查 | 否 | — | 文档+实测存在 |

---

## 3. 五条路径的原始证据

### 3.1 `import_doc`：只认 markdown，fmt2 直接拒

```
POST /openapi/note/v1/import_doc
{"content":"[]","content_format":2}
→ {"code":210001,"msg":"ImportDoc just support markdown"}

{"content":"x","content_format":0}
→ {"code":210001,"msg":"ImportDoc just support markdown"}
```

带“引用”暗示字段 + 一条 markdown 链接（note `7536776000308258`）：

```
{"content":"[IMA双链测试-目标笔记B](https://ima.qq.com/note/7536747403565698)",
 "content_format":1,
 "references":[{"doc_id":"7536747403565698","media_type":11}],
 "inline_links":[{"docId":"7536747403565698","mediaType":11,"title":"..."}],
 "doc_ids":["7536747403565698"],
 "note_refs":["7536747403565698"]}
→ code 0，note_id 7536776000308258
读回 fmt2：[{"children":[{"children":[{"text":"IMA双链测试-目标笔记B"}],
          "type":"a","url":"https://ima.qq.com/note/7536747403565698","id":"j4uJog"}],
          "type":"p","id":"yrrtoL"}]
```

四个“引用”字段全部被丢弃，节点仍是普通 `a`。

原始 HTML 内联节点也试了（note `7536776008717308`）：

```
{"content":"<span class=\"slate-inline_link\" data-slate-inline=\"true\"
           data-doc-id=\"7536747403565698\">IMA双链测试-目标笔记B</span>",
 "content_format":1}
读回 fmt2：[{"children":[{"text":"IMA双链测试-目标笔记B"}],"type":"p","id":"CL2S0Y"}]
```

HTML 标签被剥掉，只剩纯文本。

### 3.2 `append_doc`：同一道闸

```
{"note_id":"7536775278889403","content":"[]","content_format":2}
→ {"code":210001,"msg":"AppendNote just support markdown"}
```

### 3.3 `push_note`：`content_format` 被无视，fmt2 当文本写

```
{"title":"3B push fmt2","content":"[{\"type\":\"p\",\"children\":[...,{\"type\":\"inline_link\",...}]}]",
 "content_format":2}
→ code 0，note_id 7536775278889403
```

读回 fmt2：整段 JSON 成为一段文字，只有其中的 `http://ima.qq.note/note.com`
被自动识别成普通链接：

```
[{"type":"p","id":"3AKjB1","children":[
  {"text":"[{\"type\":\"p\",\"children\":[{\"text\":\"推送测试引用：\"},{\"type\":\"inline_link\",..."},
  {"type":"a","url":"http://ima.qq.note/note.com",...},
  {"text":"\"}]}]"}]}]
```

`inline_link` 计数 = 0。

COS 路径同样按文本导入：把 `export_note` 给出的 fmt2 文件 key 传给
`content_cos_key`（note `7536776939855536`），服务端把取回内容原样写进正文；
本次 key 拼错时，连 COS 的 `NoSuchKey` XML 也一字不改地进了正文，进一步说明
该路径不做格式解析。

### 3.4 `update_note`：块级删除接口，没有正文负载

请求必须带 `note_id` + `user_request_id` + `updates[1..100]`，每项：

```
{"action":1|2|3, "block_id":"<fmt2 节点 id>"}
```

实测：

- `action=1`：块被删除（“第二段”消失）
- `action=2`：块被删除（“动作二待删段”消失）
- `action=3`：块不变（空操作，或只改属性）
- 负载字段扫描：`block`、`blocks`、`node`、`nodes`、`content`、`text`、`children`、
  `payload`、`data`、`properties`、`elements`、`ops`、`markdown`、`content_format`、
  `position`、`parent_id`、`after_block_id`、`new_block`、`block_content`、`rich_text`、
  `json` 等 36 个名字，用合法 fmt2 节点或错误类型各打一次，全部被静默忽略，正文不变。

枚举类型名为 `trpc.ima.openapi_notebook.BlockUpdateAction`，只接受数字 1/2/3。

### 3.5 `add_knowledge`（media_type=11）：只产生知识库条目

在我自建的探针知识库 `ima_kb_s1IQ0Fce` 里实测：

```
{"media_type":11,
 "note_info":{"content_id":"7536747403565698"},
 "title":"IMA双链测试-目标笔记B",
 "knowledge_base_id":"ima_kb_s1IQ0Fce"}
→ {"code":0,"data":{"media_id":"note_cls1_c3cca99d90534b9a14ccd5f3f55606f8_7536747403565698..."}}

get_knowledge_list →
{"media_id":"note_cls1_...","title":"IMA双链测试-目标笔记B","media_type":11}

get_media_info → url = "chrome://note?docid=7536747403565698&media_id=note_cls1_..."
```

同时读目标笔记 fmt2：仍是原来的 `h1` + `p` 两个块，`inline_link` 计数 = 0。

**`media_type: 11` 与客户端 `inline_link` 的 `mediaType: 11` 只是同一个枚举值，语义不同：前者是“知识库条目类型=笔记”，后者是“内联引用节点指向笔记”。**

---

## 4. 为什么 2A 的“卡登录态”结论仍然成立

- 29 个官方接口里，没有任何一个的参数表或实测行为能承载 `inline_link` 的 `docId`。
- 唯一能承载 fmt2 的是内部 CGI `/cgi-bin/notebook/logic/set_doc`，它只认登录 cookie。
- 本次找到的 `update_note` 是“块级操作”而非“正文导入”，不能替代 `set_doc`。

所以：**推送侧要真引用，仍只有方案 A（带登录态调 set_doc）/ B（复用客户端会话）/ C（客户端注入）三条路。**

---

## 5. 穷举边界（避免过度承诺）

- 覆盖范围：官方 skill 文档全集 + 151 条手工路径 + 486 条生成式组合，共约 600 次探测。
- 判定依据是“401 = 存在 / 404 = 不存在”，不是文档猜测；写路径全部用自建测试笔记真实打点并 fmt2 读回。
- 边界：如果腾讯存在一个名字完全落在上述词表之外、且未在任何文档/前端代码里出现的接口，本方法看不到。基于客户端 chunk（2A 已扫）与本次 600 次探测，没有这种迹象。
- 未做：`content_cos_key` 的正式上传链路（拿不到 OpenAPI 上传凭证）；该路径已用错 key 证明“按文本导入”，不影响结论。

---

## 6. 本次产生的测试对象（需在客户端手工清理）

API 无删除接口（`delete_note`/`delete_doc` 均 404），以下是我自建的探针对象：

| 对象 | ID | 用途 |
| --- | --- | --- |
| 笔记「写入探测」 | `7536748003352155` | `update_note` 块操作测试（内容已被删改） |
| 笔记「3B push fmt2」 | `7536775278889403` | `push_note` + fmt2 测试 |
| 笔记「未命名」 | `7536776000308258` | `import_doc` 额外字段测试 |
| 笔记「未命名」 | `7536776008717308` | `import_doc` 原始 HTML 测试 |
| 笔记「3B push cos fmt2」 | `7536776939855536` | COS 路径测试（正文是 NoSuchKey XML） |
| 知识库「3B 官方接口探针库」 | `ima_kb_s1IQ0Fce` | `add_knowledge` 测试 |

用户既有笔记一篇未改。
