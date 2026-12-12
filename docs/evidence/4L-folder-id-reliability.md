# 4L `folder_id` 可靠性核查与 `add_knowledge` 幂等性（只读取证）

日期：2026-12-12
触发：验收官 4L 真机验收发现「重新挂库成功后 `get_doc` 仍回 `folder_id:""`」，怀疑 4L 用来识别「已移出知识库」的信号不成立。
方法：用插件自己的扫码会话（`tools/ima-login.js` → `imaSession.cgiPost`）直打内部接口，只读 + 对已在库笔记重复挂库一次；全程不新建笔记、不删笔记、不写正文。
产物：`probe-4l-rel.cjs`、`probe-4l-rel2.cjs`（取证后已删）。

## 结论（先看这三行）

- **`folder_id` 不可作为「在不在库」判据**：6 篇实测（含在 test 库、在「我的知识库」、均不在库）全部 `folder_id:""`，恒为空。
- **`add_knowledge` 不产生重复条目（幂等）**：对已在库笔记再挂一次回 `code:500100 "已添加过该数据"`，test 库条目数 4→4 不变。
- **但由此暴露一个必修回归**：`attachNoteToKb` 把 `500100` 当失败 → `note-push` 的挂库分支返回 `attach_failed` 且在 `set_doc` 之前短路 → **编辑一篇已在库的笔记会报失败、正文改动写不进去**。这是当前 4L 最严重的问题，必须下一单修。

## a. 挂库成功后 `folder_id` 会变吗？

不会。`get_doc`（`op=OP_ALL`）实测：

| 笔记 | 位置 | `folder_id` | 正文长度 |
| --- | --- | --- | --- |
| B `7537097384677726` | test 库 | `""` | 391 |
| C `7537097384658394` | test 库 | `""` | 1135 |
| D2 `7537097380486860` | test 库 | `""` | 423 |
| E `7537097376268344` | test 库 | `""` | 294 |
| `7537100048062581` | 「我的知识库」 | `""` | 134 |
| `7537098961717543` | 均不在库 | `""` | 147 |

即：无论是否在库、在哪个库，`folder_id` 恒为 `""`。`note-push.js:634` 把 `info.folder_id` 映射为 `folderId`（`""` 保留为 `""`，缺失才是 `null`）。

**4L 的 `kb_removed` 分支实际靠什么命中**：`note-push.js:746`

```js
if (remote && remote.folderId !== null && (remote.folderId === '' || remote.contentEmpty)) {
```

因为 `folderId` 对任何存在的笔记几乎恒为 `""`，`remote.folderId === ''` 恒真 → **该分支对「所有已存在的笔记」都会进入**，并不是真的探测到「被移出知识库」。换言之 4L 的重挂判定实际是「每次推送已有笔记都先重挂一次」。重挂成功（笔记不在库里时 `add_knowledge` 回 `code:0`）时看起来「自愈成功」；但笔记已在库里时就会踩到下面 b 的回归。

## b. `add_knowledge` 幂等吗？

**不产生重复条目（幂等），但对已在库笔记返回非 0 码。** 对 test 库里现成的 B 再挂一次（不新建笔记）：

```
调用 /cgi-bin/knowledge_tab_writer/add_knowledge {media_type:11, knowledge_base_id:<test>, note_info:{note_id:B}}
返回 {"code":500100,"msg":"已添加过该数据"}
挂库前 test 库条目：4（C / B / D2 / E）
挂库后 test 库条目：4（C / B / D2 / E），B 在列表 JSON 中出现次数 3→3，无重复
```

所以「往库里灌重复条目」不会发生。**但**：

- `main.js:2285` `attachNoteToKb` 的判据是 `if (!j || j.code !== 0) return { ok:false, ... }`，把 `500100` 当成失败返回 `{ok:false, code:500100, msg:"已添加过该数据"}`。
- `note-push.js:753-766` 在挂库分支里 `if (attachRes && attachRes.ok === false) return { mode:'attach_failed', ... }`，**在 `set_doc` 之前就返回**。
- `main.js:2476-2499` 把 `attach_failed` 记成 `result:'failed'`，提示「笔记已存在但未挂入库」，并写 `kbAttached:false`。

**后果链**：一篇已经同步到某个库的笔记，用户改了正文再次推送 → 进入 `note-push.js:746`（`folder_id:""`）→ 先 `attach` → `add_knowledge` 回 `500100` → `attachRes.ok=false` → `attach_failed` → `set_doc` 被跳过 → **正文改动没写进 ima，且报「失败」**。这正好绕过了验收官只测的「笔记不在库→重新挂库」路径（那条 `add_knowledge` 回 `code:0`，所以验收时 0→4 成功，看不到这个回归）。

> 这是必修缺陷，建议下一单第一件事：`attachNoteToKb` 把 `500100`（已添加过该数据）视为 `ok:true`（等价「已在库」）；其余非 0 码仍判失败。

## c. 正确的「在不在库」判据与代价

- `get_doc` 里的 `knowledge_exist_info` 在内部接口响应里并不可靠（实测「我的知识库」那条 `basic_info.knowledge_exist_info` 为 `undefined`），**不能**当通用判据。
- `folder_id` 恒空，**不能**用。
- **正确判据 = `get_knowledge_list(kbId)` 的成员判定**：拉该库列表，任一条目的 `media_id` 含该笔记 id 即在库。实测 `media_id` 形如
  `note_cls1_c3cca99d90534b9a14ccd5f3f55606f8_75370973846777267537096579374155`
  （`note_cls1_<salt>_<noteId><kbId>`，尾部拼 `noteId+kbId`）。判定用 `media_id.endsWith(noteId + kbId)` 或 `media_id.includes('_' + noteId)` 均可。
- 接口：`POST /cgi-bin/knowledge_tab_reader/get_knowledge_list`，body `{knowledge_base_id, limit:50, cursor:''}`，分页 `cursor`/`is_end`。
- **代价**：每个知识库每次同步批次拉一次分页列表（每页 ≤50），按批次缓存即可；不是每篇一次请求。常规库几十到几百条，几页内；对批量同步的额外耗时可控。

## 可落地修法（供下一单，不本轮改码）

1. `attachNoteToKb`：`code===500100` → 视为已挂库成功（`ok:true`）。仅此一条即可消除「编辑已在库笔记报失败」的回归。
2. 把 `note-push.js:746` 的 `folder_id === ''` 判据换成 `get_knowledge_list` 成员判定（配合批次缓存），避免对已在库笔记做无谓的重复挂库请求；或至少靠第 1 条使重挂成为无害的幂等操作。
3. 与 4M（`deleted_remote` 静默重建）合并成同一单改判据，避免两次改同一段。

## 证据边界

- 上述 `folder_id` 与 `add_knowledge` 为**实测**（2026-12-12，插件会话）。
- 「编辑已在库笔记 → `attach_failed`」由代码路径 `note-push.js:746/753-766` + `main.js:2285/2476` 与 `500100` 实测共同推出，**未真机跑一次改写**（本轮约束不允许产生副作用/新笔记）；建议修复后用一篇自建笔记做一次改写回归确认。
