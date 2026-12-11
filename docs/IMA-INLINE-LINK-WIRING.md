# 推送接线：`[[双链]]` → ima `inline_link`（单 4A）

结论：**接通了。** 推送流程按「正文里有没有 `[[双链]]`」分流：
有 → 走内部 CGI `add_doc` / `set_doc`，服务端存成 `type:"inline_link"` + `docId` + `mediaType:11`；
没有 → 原来的 `import_doc` 上传链一行未改。

## 1. 分流判据与改动点

判据只有一条：`notePush.hasWikilinks(正文)`（剥掉 frontmatter 后）。

| 位置 | 改动 |
| --- | --- |
| `main.js:67` | `require('./note-push.js')` |
| `main.js:1335` | 比对阶段的远端同名检查跳过笔记通道条目（`!st.noteId`），避免 md/笔记两种 media_type 误判 |
| `main.js:1831`–`1913` | 新增 `requireImaLogin` / `pushLinkFile` / `noteIdForPath` / `preparePushLinks` / `pushLinkedNote` |
| `main.js:1954` | `pushFile` 里唯一的新分支：含双链才切笔记通道 |
| `main.js:1398` / `2020` | 每轮推送结束释放双链目标文件列表 |

老路径（同名候选名 → `check_repeated_names` → `create_media` → COS → `add_knowledge`）
只多了「把正文读进 `rawMd` 变量」这一处取数，其余代码与判据未动。

## 2. 四条边界怎么处理

| 边界 | 处理 |
| --- | --- |
| 目标笔记不在本地 vault / ima 侧不存在 | 不造链接，`[[原文]]` 保留为纯文本，目标名记入 `unresolved` 并 `console.warn` |
| 同一篇多次引用同一目标 | 逐处生成 `inline_link`（不去重）；`cited_docids` 按出现顺序去重 |
| 改名后 docId 与 title 不一致 | 解析以 docId 为准（`fileStates.noteId` → 拉取索引 → frontmatter `ima_note_id`），title 只取本地当前文件名做显示 |
| title 含 `\|` `[` `]` `#` | Obsidian 本身无法写成合法双链，保持原文纯文本，不猜、不拼坏链接 |

另一条边界：**双链自引用**（本篇引用本篇）。目标编号在新笔记推送前不存在，
接线里直接跳过自引用目标，保留 `[[本篇]]` 原文；已有笔记的自引用同理，不造自指链接。

## 3. 真实推送证据

通道：`node` 直接调 `note-push.js` + `tools/ima-login.js`（与插件内调用同一函数），
新建笔记 `IMA双链测试-4A接线`，编号 **`7536967755519166`**。

- 写入后 `get_doc` 读回：2 个 `inline_link`，`docId` 分别为 `7536747403565698`、`7536786351870779`，`mediaType` 均为 11。
- 被引用笔记的 `bilink_info.cited_count`：`7536747403565698` 4 → **5**，`7536786351870779` 0 → **1**。
- 同一篇再推一次走 `set_doc`：仍是 `7536967755519166`，正文替换成功，版本号 `1796953151852`。
- 证据文件：`docs/evidence/4a-push-verify.json`；分享链接 `https://ima.qq.com/note/7536967755519166`。

## 4. 失败与留痕

- `add_doc` / `set_doc` 都是**一次请求整篇落库**：返回非 0 直接抛错，服务端不会留下半篇。
- 抛错沿 `pushFile → processPushFiles → runPush` 进 `errors`，由 `recordRun` 写进 `runHistory`；
  统计落 `failed`，`lastPushResult.errors` 保留脱敏后的原因。
- 远端笔记被删（`get_doc` 返回 `100006`）时自动退回 `add_doc` 重建，不会让一篇笔记永久推不上去。
- 无删除接口，所以没有「回滚」；能保证的是「要么整篇成功，要么保持原状」。

## 5. 已知限制

- 笔记通道的条目在知识库「同名检查」里查不到（md 与 `media_type 11` 不是一类），
  所以笔记类条目只按本地 hash 判增量；远端笔记被删时不会自动发现（需要 `force` 重推或改一次内容）。
- 从 md 导入切到笔记通道时，知识库会多一条同名笔记，旧条目要手动删（首次切换时控制台会提示）。
- 封面 / 摘要 / 附件未实现：`summary` 更新时沿用远端值，新建时为空；`attach_info` 恒为空数组。
- `knowledge_base_id` 只在规则命中知识库时带上；本次真实推送是个人笔记（未指定知识库），
  该字段仅有单测覆盖，未做真实知识库写入。
- 插件内调用依赖 `tools/ima-login.js` 的扫码会话（`%LOCALAPPDATA%\ima-obsidian\session.json`）。
  会话缺失时推送报「请先运行 node tools/ima-login.js login 扫码」，不会静默降级成普通链接。
