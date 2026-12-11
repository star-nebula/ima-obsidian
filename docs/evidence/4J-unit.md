# 4J 批量推送按引用关系排序 + unresolved 补引用：单元证据

- 日期：2026-12-11
- 分支：`feat/4j-push-order`（基线 `ac4ac3a`，4I 分支 HEAD）
- 范围：`note-push.js` 排序纯函数、`main.js` 批次排序与未解析生命周期、单元测试
- 数据说明：本文不记录 token、session、client_id、api_key；测试全部使用假 `add_doc` / `set_doc`，没有真实 IMA 请求
- 本单未重建 `dist`、未改 `test-vault/`、未跑真机

## 1. 代码路径

| 改动点 | 位置 | 作用 |
| --- | --- | --- |
| 代码区域屏蔽 | `note-push.js:341` `maskCode()` | fenced code / inline code 里的 `[[...]]` 是示例文本，不当作双链 |
| 双链目标提取 | `note-push.js:391` `wikilinkTargets()` | 先 `maskCode()` 再扫描，避免 D1 的代码示例变成永久 unresolved |
| 批次排序纯函数 | `note-push.js:417` `orderPushFiles()` | 只在本轮批次内建依赖，Tarjan 缩环后稳定拓扑排序 |
| 批次入口 | `main.js:2278` `orderPushBatch()` | 读取本轮 md 正文，调用纯函数；异常时告警并保持原顺序 |
| 推送主流程 | `main.js:1516` `runPush()` | `processPushFiles()` 前排序；结束后汇总一条 Notice |
| 未解析收集 | `main.js:1578` `processPushFiles()` | 把 `pushFile()` 返回的 `unresolved` 收进 `stats.unresolved` |
| 单篇推送提示 | `main.js:2604` `pushCurrent()` | 单篇推送也弹同一条未解析提示 |
| 自引用标记 | `main.js:2336` `preparePushLinks()` | 自引用记为 `{self:true}`，保留原文但不算欠账 |
| 会话推送状态 | `main.js:2407` / `main.js:2433` `pushNoteViaSession()` | 成功或挂库失败都把 `unresolved` 写进 `fileStates` |
| skip 判定 | `main.js:2497` `pushFile()` | `unresolved` 非空，或会话路由下 md 缺 `noteId`，才绕过 hash skip |
| 会话 noteId 守卫 | `main.js:2500` `pushFile()` | 旧 OpenAPI 状态在会话路由下不按 hash 跳过，强制 `add_doc` 拿编号 |
| 运行历史 | `main.js:2041` `recordRun()` | 每批 `runHistory` 记录未解析文件（最多 5 条） |
| 最近一次完整推送 | `main.js:1532` `runPush()` | `lastPushResult.unresolved` 保留最多 20 条，供设置页/排障查看 |
| 提示文案 | `main.js:2299` `unresolvedNoticeText()` | 整轮合并成一条 Notice，带文件名和未解析目标名 |

## 2. 排序算法

输入只包含本轮 `resolvable` 文件，不扫描全 vault：

1. 对每个 md 文件用 `wikilinkTargets()` 取双链目标；
2. 用推送侧同一套 `pushLinkFile()` 解析目标路径；
3. 目标若也在本批次内且不是自身，记一条依赖边「引用方 -> 被引用方」；
4. 对依赖图跑 Tarjan 强连通分量（SCC），把互相引用的环缩成一个块；
5. 在凝聚图上按入度 0 输出，同层取原文件下标最小者，保证结果稳定；
6. SCC 内部按原下标输出，环内保持原相对顺序；防御性兜底保证不丢文件。

排序只改变同一批文件的调用次序，不改变每篇正文的 hash 计算，也不改变 `pushFile()` 对各自 `fileStates[path]` 的比较。4B 的冲突防护仍按单篇远端 hash 判断。

## 3. unresolved 生命周期

- `pushNote()` 返回 `unresolved`：本轮在 ima 侧找不到的 `[[目标]]`。
- `pushFile()` 把结果透传给 `pushNoteViaSession()`；后者写入 `fileStates[path].unresolved`（仅非空时）。
- 下一轮 `pushFile()` 的 skip 条件先看 `st.unresolved`：
  - 有未解析：即使 `pushHash` 没变也重推，补引用；
  - 没有未解析：保持原 4B 语义，hash 相同则 skipped。
- 旧 OpenAPI `import_doc` 留下的 `fileState` 可能只有 `pushHash` / `kbId`、没有 `noteId`；会话路由下这种 md 也不能按 hash skip，必须先 `add_doc` 拿到会话 `noteId`，否则指向它的双链会一直 unresolved。
- 补链成功后 `unresolved` 清空；仍然找不到则继续保留，下一轮再补。
- 自引用在 `preparePushLinks()` 里记为 `{self:true}`，`pushNote()` 不会把它当 unresolved，避免每轮重推。
- 代码块里的 `[[...]]` 已由 `maskCode()` 排除，避免把示例文本当欠账。

用户可见提示（整轮最多一条）：

```text
知识库同步：《B》有 1 条双链在 ima 侧找不到对应笔记，已保留原文，下次同步会自动补（《A-目标笔记》）
```

多个文件用 `；` 连接；同一文件多个目标用 `、` 连接。单篇 `Push current note` 也走同一文案。

## 4. 单元测试

命令（仓库根目录）：

```text
node --check main.js
node --check note-push.js
node --test
```

当前工作区结果：

```text
tests 138
pass 137
fail 1
```

唯一失败是 `test/bundle.test.cjs` 的 dist 一致性检查：本单按要求没有重建 `dist/main.js`，所以 `dist` 与源码不一致。把工作区复制到临时目录（不复制 test-vault）、执行 `node tools/build.js` 后重跑，结果为：

```text
tests 138
pass 138
fail 0
dist/main.js: 8 个模块, 234103 字节
```

新增 `test/push-order.test.cjs` 9 条，全部使用 `test/fixtures/4g-samples.json` 的 7 篇只读快照；测试不读取 `test-vault/`：

| 用例 | 断言 |
| --- | --- |
| 4J-1 排序纯函数 | 7 篇中 A 在 B/C 前、B 在 C 前、D2 在 C 前；批次外目标与自引用不产生依赖 |
| 4J-2 环 | X↔Y 不死锁，按原相对顺序输出 |
| 4J-3 七篇整批假 call | `add_doc` 顺序 A<B<C、D2<C；B 当轮 chip 指向 A；C 的 A/B/D2 chip 正确；D1 走普通链接；外链保留；E 保留原文且只报一次 |
| 4J-4 补引用 | A 先推时 B 当轮成 chip；B 先推（A 无编号）留下 unresolved，再推 A，普通 Sync 重推 B 成 chip；`runHistory.success=1`、`skipped=1`，unresolved 清空 |
| 4J-5 互相引用 | 首轮两篇都成功，第二篇引用第一篇；次轮第一篇补链，`success=1`、`skipped=1` |
| 4J-6 未解析长期存在 | E 连续两轮 hash 不变也重推，`skipped=0`；每轮一条 Notice，共 2 条，不按目标/文件刷屏 |
| 4J-7 4B 回归 | 预置相同 hash 时全部 skipped；只改 B 正文时仅 B 重推，A 仍 skipped，B chip 正确 |
| 4J-8 会话缺 noteId | 旧 OpenAPI 状态有 hash/kbId、无 noteId；会话 `runPush` 必须 `add_doc`，A 先于 B，A 拿到 noteId 后 B 同轮成 chip，`skipped=0` |
| 4J-9 4B 守卫 | 输入逆序 B/A，排序后 A 先；guard 记录与远端一致时，只改 B 就只 `set_doc` B，A 仍 skipped，`conflict=0` |

## 5. 五条判据对应

| 判据 | 验证方式 |
| --- | --- |
| 1. 被引用方先推，B/C 本轮出 `inline_link` | 4J-1 纯函数 + 4J-3 七篇假 call；断言 `add_doc` 次序和 chip 的 `docId` |
| 2. 循环引用不死锁、不乱序报错 | 4J-2 纯函数 + 4J-5 两轮假 call；两篇都成功，第二篇首轮成 chip |
| 3. unresolved 下次同步强制重推 | 4J-4 / 4J-5 / 4J-6；断言 `set_doc` 发生、`runHistory.success` 计入 B、未解析清空或保留；4J-8 另验旧 OpenAPI 状态无 noteId 时不被 skip |
| 4. 未解析用户可见、E 不刷屏 | 4J-3 / 4J-4 / 4J-6 断言 Notice 文案含目标名，整轮一条，E 两轮两条 |
| 5. 既有四条边界不破 | 4J-3 覆盖标题含 `\|` / `[` / `]`、目标不存在保留 `[[原文]]`、自引用跳过、双链与外链共存；4J-9 覆盖 4B guard；既有 129 条单测全绿（临时副本 138/138） |

## 6. 对 4B 冲突 hash 的影响

结论：对 4B 的 hash 比较无影响；新增的 `noteId` 守卫只影响会话 md 的建号，不改变冲突判断。

- 排序只决定 `processPushFiles()` 的遍历次序；
- 每篇的 `hash` 仍在 `pushFile()` 内按该篇正文单独计算；
- skip 的 hash 字段仍只看该 path 的 `pushHash` / `kbId` / `kbAttached`；新增两个例外：该 path 有 unresolved，或会话 md 缺 noteId；
- 4J-7 用预置相同 hash 的 A/B 验证：无变化全 skipped，只改 B 时仅 B 重推，A 不受排序影响。
- 4J-9 用显式 guard 记录验证：输入逆序 B/A 经排序后，只有真正改动的 B 走 `set_doc`，A 仍 skipped，`conflict=0`。
- 冲突分支本身未改：原笔记仍不会被覆盖；若某篇同时是冲突副本且带 unresolved，下一轮会按 unresolved 规则重推该冲突副本，不会回头覆盖原笔记。

## 7. 未做 / 边界

- `dist/main.js` 未重建，工作区 `bundle.test.cjs` 的 dist 一致性检查会失败；合入前需由后续流程统一重建。
- `test-vault/samples/` 未改动（mtime 仍为 2026-12-11 17:45:24）；测试使用 `test/fixtures/4g-samples.json` 快照。
- 未跑真实 IMA 推送/拉取；C 的 `甲|乙#丁`、D1 的 `方括号[1]#井号` 真机读回待 4I 合入后验证。
- 未合并 `main`、未 push。

## 8. 旧构建点「Force re-push all」的结论

结论：**能转换所有“目标笔记在 IMA 已存在且本地有 noteId”的引用；不能把 E 和 F 变成内联引用，因为它们本来就不该变成引用。**

- 旧构建 `ac4ac3a` 的 `pushFile()` 跳过条件仍以 `!force` 开头（旧行见 `git show ac4ac3a:main.js` 的 `if (!force && st && st.pushHash === h ...)`）。点「Force re-push all」时 `force=true`，所有文件都会进入 `pushNoteViaSession()`，不依赖排序。
- `preparePushLinks()` 调用 `noteIdForPath()`；后者先读 `fileStates[path].noteId`。当前 `test-vault` 的 7 篇 fileStates 都有 noteId（A `7537121392874950`、B `7537097384677726`、C `7537097384658394`、D1 `7537097380466494`、D2 `7537097380486860`、E `7537097376268344`、F `7537097376272206`），所以 A/D2 的目标编号在重推 B/C 时读得到，顺序不再是阻塞点。
- 因此旧构建做 Force 重推，B 的 `[[A-目标笔记]]` 和 C 的 `[[A-目标笔记]]` / `[[D2-竖线别名|甲\|乙#丁]]` 会变成 `inline_link`；A 正文里的行内代码示例不会被当成引用。
- E 指向不存在的目标，按既有边界保留 `[[E-这个目标不存在]]`；F 自引用按既有边界保留 `[[F-自引用]]`；D1 是普通 Markdown 链接，A 的行内代码是示例文本。这四项不是 4J 修复能改变的，也不应被算作“全部 7 篇都变成引用”。
- 4J 的真实增量因此是：**首次批量推送就按引用顺序命中**、**不点 Force 的普通同步也会因 unresolved 自动补推**，以及旧 OpenAPI 状态没有 noteId 时不会误 skip；Force 重推是用户当前可立即使用的兜底，不是 4J 新增的能力。
