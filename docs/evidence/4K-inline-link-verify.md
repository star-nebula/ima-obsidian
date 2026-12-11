# 4K 取证：ima 内部引用到底有没有生效

日期：2026-12-11 22:00（Asia/Shanghai）
基线：`main` = `56cf35b`；dist = `43AE7625AF1B226E…`（234,103 B）
方式：只用会话只读接口 `get_doc` / `get_knowledge_list`，不改远端、不删笔记、不改代码。

## 结论

**不是插件缺陷，也不是缓存。test-vault 这条链路的引用确实已经是 ima 原生 `inline_link`，客户端点得动。**

用户看到的纯文本在另一条管道里：`E:\knowledge` 用第三方 **IMA Duo Sync 0.13.2**（作者 zeriehan）推了 676 篇笔记，该插件没有任何 `inline_link` / `wikilink` 相关代码，双链只能以 `[[...]]` 纯文本落库。

三条独立证据：

1. 服务端 fmt2 里是 `type:"inline_link"` + `docId` + `mediaType:11`（下方原文）。
2. ima 客户端把节点渲染成绿色引用 chip，点击后跳到目标笔记（截图 `4K-ima-chip.png`）。
3. test 库里 6 份 `B-引用A`、6 份 `C-两条双链加外链` 全部是 `inline_link`，不存在“某一份是纯文本”的情况。

## 服务端原文（节选）

`get_doc 7537097384677726`（B-引用A）→ `code:0`：

```json
[
  {"id":"n172xj","type":"h1","children":[{"text":"B 引用 A"}]},
  {"id":"n20pzt","type":"p","children":[
    {"text":"这里有一条双链："},
    {"type":"inline_link","url":"http://ima.qq.note/note.com","title":"A-目标笔记",
     "target":"_blank","displayStyle":"icon-text","children":[{"text":""}],
     "mediaType":11,"docId":"7537097388873041"}
  ]},
  {"id":"n3djcu","type":"p","children":[{"text":"引用前后都有普通正文，用来检查推送后文字和引用节点是否都完整。"}]}
]
```

`get_doc 7537097384658394`（C-两条双链加外链）→ `code:0`，引用节点：

```
A-目标笔记  -> docId 7537097388873041 / mediaType 11
B-引用A     -> docId 7537097384677726 / mediaType 11
D2-竖线别名 -> docId 7537097380486860 / mediaType 11
```

被引用笔记 A 原件 `7537097388873041` 存在，`bilink_info.cited_count = 2`。

## test 库全部副本核对

| 标题 | note_id | inline_link |
|---|---|---|
| B-引用A | 7537097384677726 | 是 |
| B-引用A | 7537136974715083 | 是 |
| B-引用A | 7537137075356930 | 是 |
| B-引用A | 7537137402532583 | 是 |
| B-引用A | 7537137503178227 | 是 |
| B-引用A | 7537137570283623 | 是 |
| C-两条双链加外链 | 7537097384658394 | 是（3 个引用） |
| C-两条双链加外链 | 7537137004075125 | 是（3 个引用） |
| C-两条双链加外链 | 7537137092153461 | 是（3 个引用） |
| C-两条双链加外链 | 7537137431872704 | 是（3 个引用） |
| C-两条双链加外链 | 7537137524169685 | 是（3 个引用） |
| C-两条双链加外链 | 7537137608032919 | 是（3 个引用） |
| H-互引用乙 | 7537137561917627 | 是（指向 G） |
| G-互引用甲 | 7537137553526816 | 否（首推时 H 尚未落地，按设计保留原文） |

## 客户端核对

- 截图：`docs/evidence/4K-ima-chip.png`（ima 编辑器，B 引用 A，绿色 chip「A-目标笔记」）。
- 点击 chip 后窗口标题变为「A 目标笔记」，地址栏 `ima://note/?docid=7537137499002208`，说明引用可跳转。

## 为什么 test-vault 一直 skipped

- `runHistory` 最新一批：19:34:07，`total:7 success:0 skipped:7`；再往前 18:14:06 才是 `success:7`。
- 侧载件 mtime 20:27，`dist` 21:01；**20:27 之后没有任何一次推送记录**。
- Obsidian 不会热加载 `main.js`：磁盘上换了文件，窗口里跑的还是启动时那份。所以 4I/4J 新构建没有被真正执行过。
- 旧 `fileStates` 的 `kbId` 是 OpenAPI 口径 `ima_kb_0qTezqy4`，没有 `unresolved` 字段；按旧逻辑 hash 一致就 skip。
- 重启 Obsidian 后：4I 的 `normalizeKbRouting` 按库名 `test` 唯一匹配到会话 id `7537096579374155`，`st.kbId` 与之不同 → 7 篇全部走 `set_doc` 重推，不新建笔记。
- 附带状态：A 的 `fileStates.noteId` 现在是冲突副本 `7537121392874950`（服务端标题 `【冲突笔记】A-目标笔记-20261211-1949`）。重推后 B/C 的引用会指向这份副本，不是最初那篇 A。测试笔记最终都会删，不影响产品逻辑。

## 用户自己知识库的真实情况

- `E:\knowledge\.obsidian\plugins\ima-duo\manifest.json`：`IMA Duo Sync 0.13.2`，作者 `zeriehan`。
- 该插件 `main.js` 里 `inline_link`、`wikilink` 命中数都是 **0**。
- 它的 `data.json` 里 `pushState` 有 **676** 条，目标库 `ima_kb_pLtKkPxQ`；只读递归核对 ima 侧 `vault` 库 `7537094800987700`：**676 篇笔记 / 10 个文件夹**。
- 抽查 3 篇（`AI-应用工程全景` `7537101734152911`、`Agent-记忆系统四种范式` `7537101742538953`、`Agent记忆库的三轴状态与时间回放模型` `7537101755145960`）：正文里是字面 `[[Function-Call-概述]]`、`[[Codex-记忆系统]]` 等，`inline_link` 为 false。

结论：用户在 `E:\knowledge` 里看到的就是 IMA Duo 推上去的纯文本，不是我们插件的输出。

## 会话续期结论

- test-vault 的会话在 22:03 状态为 `refreshable`：access 已于 20:12:44 过期，refresh 有效到 2027-01-10 18:12。
- `imaCgiPath` 拿到续期后的新 session 会立即 `saveSettings()` 落盘（`main.js:2114-2117`）；`ensureImaSession` 同样落盘（`main.js:2093-2101`）。
- 实测 `ensureSession` 从过期 access 续期成功并返回 `code:0`，不需要用户重扫。

## 本轮未做

- 未改任何源码、未重建 dist、未合 main、未推远端。
- 未写、未删任何 ima 笔记；只读接口取证。
- 未改 `E:\knowledge` 与 `test-vault` 的任何配置。
