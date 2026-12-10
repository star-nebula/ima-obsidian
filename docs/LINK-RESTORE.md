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
