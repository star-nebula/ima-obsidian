# 拉取侧双链还原（单 2B）

结论：`note-link.js` 已可用，14 条单测全绿；四条边界全部有实测用例；尚未接进 `ImaPushPlugin`（接线是单独一单）。

## 模块

- 路径：`note-link.js`（CommonJS，零依赖，纯函数，不碰 vault、不发请求）
- 对外：
  - `renderFmt2Doc(content, {resolve, missing})` → `{markdown, links, unresolved}`，文档级渲染
  - `renderLink(node, opts)` → 单条引用片段
  - `isWikilinkSafe(name)` / `toWikilink(target, alias)` / `toMarkdownLink(text, path)`
  - `extractInlineLinks(content)` → 引用清单（docId / title / mediaType）
  - `toInlineLinkNode({docId, title})` → 推送侧节点，与客户端 `ble()` 同形，等方案 A 打通后接入
- `resolve(docId)` 由调用方提供：返回 `{title, path}` 表示本地命中；返回 `null` 表示未命中。模块不读磁盘。

## 四条边界（实测结论，每条一行）

1. **目标笔记不在本地 vault**：默认生成悬空 `[[title]]`（Obsidian 点开可新建），并计入 `unresolved`；`missing:'text'` 降级纯文本、`missing:'skip'` 直接丢弃。
2. **同一目标多次引用**：逐处还原，不去重、不合并，`links` 按出现顺序全部记录。
3. **改名后 docId 与 title 不一致**：以 `docId` 解析出的本地笔记为准做目标，fmt2 里的 title 只作显示别名，产出 `[[新名|旧名]]`。
4. **title 含特殊字符**：别名里的 `|` 转义为 `\|`；而 `|` `#` `^` `[` `]` 出现在**目标名**时 wikilink 无法指向（Obsidian 官方拒绝这些字符作链接目标），降级为 URL 编码的 markdown 链接，原文不动。

第 4 条的官方依据：
- Obsidian 团队 2021 年公告：允许这类文件名，但会警告「到这些文件的链接无法正常工作」，版本 0.11.4（https://forum.obsidian.md/t/make-links-work-also-for-filenames-that-contain/13732）。
- Obsidian 帮助文档：markdown 链接必须 URL 编码目标（空格→`%20`），即 `[名](路径.md)` 是官方支持的等效写法（https://obsidian.md/help/links）。

## 单测（14 条，全绿）

命令：`node --test`（在仓根执行；`node --test test/` 在 Node 24 + Windows 上会被当模块名解析而报 MODULE_NOT_FOUND，改用自动发现）

| # | 用例 | 输入要点 | 期望输出 |
| --- | --- | --- | --- |
| 01 | 基本还原 | 文本 + `inline_link(7536…, 目标笔记B)` + 文本 | `前文 [[目标笔记B]] 后文` |
| 02 | 改名 | docId `1001`，title `旧名`，本地解析为 `新名` | `[[新名|旧名]]` |
| 03 | 未命中 | docId `2002`，解析 null | `[[未归档笔记]]`，`unresolved=1` |
| 04 | 未命中降级 | 同上 + `missing:'text'` | `未归档笔记` |
| 05 | 多次引用 | 同一 docId 出现两次 | `[[A]]、[[A]]`，`links=2` |
| 06 | title 含 `|` | `A|B` | `[A|B](A%7CB.md)` |
| 07 | title 含 `[ ] # ^` | `Draft [v2] #1 ^x` | `[Draft \[v2\] #1 ^x](Draft%20%5Bv2%5D%20%231%20%5Ex.md)` |
| 08 | 别名含 `|` | 目标 `新标题`，显示 `甲|乙` | `[[新标题|甲\|乙]]` |
| 09 | 普通外链 | `a` 节点 | `[外链](https://example.com)`，不冒充双链 |
| 10 | 混排 | h2 + 段内引用 | `## 小节\n\n见 [[B]]。` |
| 11 | 字符判定 | `isWikilinkSafe` 五种输入 | 仅普通名称为 true |
| 12 | 推送节点 | `toInlineLinkNode` | 与客户端 `ble()` 字段逐项相等 |
| 13 | 引用清单 | `extractInlineLinks` | 只挑 `inline_link` |
| 14 | 坏输入 | 非 JSON / 非数组 | 抛错，不产半截文档 |

实测：`tests 14 / pass 14 / fail 0`。`node --check main.js`、`node --check note-link.js` 均通过。

## 还剩什么

- 接线：`ImaPushPlugin` 拉取分支目前走 markdown 文本，需要改成「取 fmt2 → `renderFmt2Doc` → 落盘」，并把 vault 的 docId 索引传给 `resolve`。这一步要动那 990 行，按约定单独一单。
- 推送：`toInlineLinkNode` 已备好，等方案 A（登录态 `set_doc`）打通后在推送侧替换普通链接。
- 待定策略项：未命中目标是「悬空链」还是「纯文本」，建议做成 `missing` 配置，默认悬空链（可见、可点开）。

---

# 拉取接线（本单）

## 改了什么

| 位置 | 函数 / 行号 | 作用 |
| --- | --- | --- |
| `main.js` | `ImaApi.getDocContent` `647` | 调 `openapi/note/v1/get_doc_content`，fmt2 取节点树 |
| `main.js` | `noteIndexPath/saveNoteIndex/rebuildNoteIndex/loadNoteIndex` `1534`–`1582` | docId→路径索引的读写与重建 |
| `main.js` | `processPullEntries` `1584` | 条目过滤增加笔记通道（`PULLABLE_TYPES` 本身未改）；笔记走 fmt2 落盘，冲突不覆盖 `1702` 收尾保存索引 |
| `note-pull.js` | 新文件 | `pullNoteFile`：fmt2 → `renderFmt2Doc` → frontmatter + 落盘；写前比对，绝不覆盖 |
| `note-index.js` | 新文件 | 索引结构、frontmatter 解析、`noteIdFromMediaId`、`isStale`、`buildFromFiles` |

推送分支、`ImaPushPlugin` 既有拉取循环的文件通道均未改。`PULLABLE_TYPES` 常量原文不变（`test/regression-constants.test.cjs` 守住）。

## 笔记通道为什么单列

- 知识库列表里笔记的 `media_type = 11`、`media_id = note_<uid>_<noteId>`；文件通道的签名 URL 拿不到节点树，fmt2 只能走 `get_doc_content(note_id)`。
- 实测：拿 `markdown_…` 的 media_id 打 `get_doc_content` 返回 `code 210005 GetNoteContent not author`，说明该接口只认笔记对象。
- 因此笔记在过滤时作为独立分支放行，文件白名单与大小上限保持原样。

## 索引写在哪、什么时候建、失败了怎么办

- **位置**：`<插件目录>/note-index.json`（`manifest.dir`，通常 `.obsidian/plugins/tencent-ima-sync/`），JSON 结构 `{version:1, entries:{docId:{title,path}}}`。
- **真源**：每篇拉下来的笔记 frontmatter 写 `ima_note_id`（另带 `ima_media_id`、`ima_kb`）。索引只是缓存。
- **建索引**：每轮拉取第一次遇到笔记条目时懒加载；有缓存且所有路径仍存在就直接用；索引文件缺失、JSON 损坏、或任一缓存路径已不存在（文件被移动/改名/删除）→ 扫全 vault Markdown 的 frontmatter 重建并回写。
- **失败隔离**：读/写索引失败只 `console.warn`，不抛给拉取；重建失败则用空索引继续，引用降级为悬空 `[[title]]`。索引写不进最多让下次多扫一遍。
- **改名语义**：本地文件改名后，重建从新文件名得到新 `title/path`，`docId` 不变；渲染出 `[[新名|ima 里的旧标题]]`。

## 回归与验证

- `node --test`：31 条全绿（原 14 + 索引 6 + 笔记拉取 8 + 常量回归 3）。
- 临时 vault 端到端（`test/note-pull.test.cjs` 07）：真实 `%TEMP%` 目录内造「命中 / 悬空 / 重复」三种引用，断言 `[[已有笔记]]` 两处、`[[未归档笔记]]` 一处、`unresolved=[999]`，验完即删。
- 真实 ima 笔记只读验证：测试笔记 `7536747638426313` → fmt2 → `[[IMA双链测试-目标笔记B]]`，`unresolved=0`，临时目录已删。
- 冲突/相同两条走 `pullNoteFile`：不同内容返回 `conflict` 且文件字节不变；相同返回 `same` 不重写。

## fmt2 保真（列表 / 粗体 / 斜体 / 行内代码）

实测节点形态（真实笔记 `7473368915793398` 的 fmt2 抽样）：

- 列表 = `p` + `indent`（1 起）+ `listStyleType`（`disc` / `decimal`）+ 可选 `listGroup` / `listStart`；
- 粗体 = text 节点 `bold:true`，行内代码 = text 节点 `code:true`，斜体按客户端同族字段取 `italic:true`；
- 代码块 = `code_block` 包 `code_line`，逐行在子节点里。

改动集中在 `note-link.js` 渲染层（`main.js`、推送分支未动）：

| 位置 | 函数 / 行号 | 作用 |
| --- | --- | --- |
| `note-link.js` | `codeSpan` `45` / `wrapTextNode` `54` | 行内代码定界符与粗体/斜体包裹，首尾空白留在标记外 |
| `note-link.js` | `isListParagraph` `70` / `listMarker` `141` | 识别 `p+indent` 列表，产出 `-` / `n.` 标记与两层缩进 |
| `note-link.js` | `degrade` `108` | 未知节点降级纯文本并记账 |
| `note-link.js` | `renderInline` `114` / `renderBlock` `166` / `renderFmt2Doc` `220` | 接入状态机（列表计数、degraded）、代码块逐行还原 |

`renderFmt2Doc` 返回值新增 `degraded: [{type, text}]`，与 `unresolved` 同一形态；`note-pull.js` 暂未消费（本单不动拉取链路）。

**单测**：43 条全绿（原 31 + 本单 12）。覆盖用例名：18 无序列表、19 有序续号、20 嵌套两层、21 粗体、22 斜体、23 行内代码、24 格式叠加、25 列表项内粗体+双链、26 空列表项、27 未知节点降级、28 双链逐字节回归、29 代码块逐行。

**尚未覆盖的 fmt2 节点类型**（实测样本未出现，按节点名推测，等样本再补）：表格、任务清单/checkbox、删除线与下划线、高亮/文字颜色、公式、附件/视频/音频、@提及、引用块内的复杂嵌套。未知类型当前一律降级纯文本并进 `degraded`，不会报错也不会丢正文。

