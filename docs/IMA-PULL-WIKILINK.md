# 拉取侧双链还原（单 4C）

ima 笔记里的引用节点（`inline_link`）拉回本地时要变成 Obsidian 双链，
否则一篇笔记拉下来全是打不开的链接。

## 还原规则

| 远端节点 | 本地结果 |
| --- | --- |
| `inline_link` + docId 命中本地笔记 | `[[本地文件名]]`；本地名与远端标题不同时 `[[本地文件名\|远端标题]]` |
| `inline_link` + docId 在本地查不到 | `[[远端标题]]`（悬空链，可点开新建），并计入 unresolved |
| `a`（fmt1 退化）/ 裸 markdown 链接 | 原样保留为 markdown 链接，不猜、不报错 |
| 未知节点 | 降级纯文本并记入 degraded（2B 已有行为） |

## docId 反解靠什么

两级，先准后兜底：

1. **vault 的 frontmatter 索引**（`ima_note_id`）：拉取时从本地笔记重建，文件改名/移动后仍然准确。
2. **推送记录**（`%LOCALAPPDATA%\ima-obsidian\push-records.json`）：4B 起每条记录多存一个
   `path`（推送时的本地相对路径）。索引查不到时退回这里，解决「推上去但还没拉回来、
   没有 frontmatter」的笔记。退回前会确认该路径仍在 vault 里，改名/删除后的旧记录不会造出假链接。

```json
{
  "docs": {
    "7536747403565698": {
      "hash": "…",
      "at": "2026-12-11T01:46:02.511Z",
      "modifyTime": 0,
      "path": "目标笔记B.md"
    }
  }
}
```

`composeIndex(primary, records, exists)`（`note-pull.js`）就是这两级合成，纯函数可单测。

## 标题字符处理

目标路径（本地文件名）与显示别名分开处理：

| 字符 | 位置 | 处理 |
| --- | --- | --- |
| `\|` | 别名/显示文本 | 转义 `\|`（否则被当成别名分隔符） |
| `[` `]` `#` `^` | 别名/显示文本 | 转义 `\[` `\]` `\#` `\^`，显示不变、不破坏解析 |
| `#` `^` `[` `]` `\|` | 本地文件名（链接目标） | Obsidian 无法用 wikilink 可靠指向这类文件，降级为 `[标题](路径)`，路径做 URL 编码（`#`→`%23` 等） |

Windows 文件名不允许 `\|`，所以目标侧实际只会遇到 `# ^ [ ]`；别名侧五种字符都可能出现。
降级成 markdown 链接仍是可点的本地链接，不会产生破链。

## unresolved

- 判定：`renderFmt2Doc` 里每个 `inline_link` 都拿 docId 去 resolve，没命中的进 `unresolved`
  （`{docId, title, md}`），同一目标被引用多次就记多条。
- 落盘：拉取结果里 `pullNoteFile` 原样返回 `unresolved`，`main.js` 把它写进本轮 errors，
  面板与运行记录都能看到「引用目标《标题》docId … 不在本地 vault，已写入悬空链」。
- 不静默丢内容：链接照样写成 `[[标题]]`，用户点开即可新建同名笔记。

## 多次引用 / 改名

- 同一目标在一篇里出现几次就还原几次，不去重、不合并（单测 4C-4）。
- 改名后远端 `title` 还是旧的：以 docId 命中的本地路径为准，旧标题只作显示别名（4C-3）。

## 真实拉取（2026-12-11 09:50）

证据：`docs/evidence/4c-pull-drill.json`

| 项 | 值 |
| --- | --- |
| 远端笔记 | `IMA拉取演练-4C来源`，note_id `7536970527955664` |
| 远端 inline_link | 2 个（docId `7536747403565698`、`7536786351870779`） |
| 拉取源 | 内部 CGI `get_doc` 返回的 fmt2（与插件 `getDocContent(id, 2)` 同一份内容） |
| 落盘 | 临时 vault（`%TEMP%\ima-4c-vault-…`），未写用户知识库 |
| 拉回原文 | 见下方片段 |
| unresolved | 0 条 |

```markdown
---
ima_note_id: "7536970527955664"
ima_media_id: "note_x_7536970527955664"
---
# 4C 拉取演练

见 [[目标笔记B]] 与 [[3B靶子]]。
```

两个目标都没有 frontmatter 索引，靠推送记录里的本地路径反解成功，标题相同所以不带别名。

## 已知边界

- 插件拉取走 OpenAPI `getDocContent`，演练用内部 CGI `get_doc`；两者返回同一 fmt2 结构，
  渲染层完全一致，真实插件的首次端到端拉取仍留在「装进 vault 后验收」。
- 推送记录里没有 path 的老记录（4B 之前推送的）只能靠 frontmatter 索引，索引没有就写悬空链。
- 拉取绝不覆盖本地同名文件：仍在 `pullNoteFile` 的 `exists` 分支里判 same/conflict（上游语义未动）。
