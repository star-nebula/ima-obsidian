# 4L 冲突误判修复证据

日期：2026-12-11
分支：`fix/4l-stable-fingerprint`（从 main `613568f` 切，未合 main、未打 tag）

## 一、根因链（带 file:line）

1. 4B 用整篇 fmt2 的 canonical hash 判远端是否被改：
   - `note-push.js:866`：`String(rec.hash) !== remoteHash` → `reason = 'remote_changed'`。
   - 4B 原始判据位于旧版 `note-push.js:684`，本次仅迁移行号，判据未放宽。
2. 旧 `canonicalDocHash` 把节点 `id` 一起做 stableStringify + sha256：
   - 现在 `note-push.js:568` 的 `canonicalDocHash()` 先走 `stripVolatileFields()`（`note-push.js:553`）再算 hash。
3. `markdownToFmt2()` 每次渲染都为节点生成新的随机 id：
   - 同一篇 markdown 连续渲染两次，节点 id 分别是 `n13odd/n28soo` 与 `n1c6fg/n2c4fz`。
4. 18:59 远端节点 id 被重写，但文字没变；旧 hash 含 id，所以 22:18 重推时 6 篇被误判 `remote_changed`。
5. 实测两次渲染的 canonical hash：
   - hashA = `b3f6b10b5c7056bea2bbb5cf4e05f362696373ab5496e1ad5a58e64d1a7ef59d`
   - hashB = `b3f6b10b5c7056bea2bbb5cf4e05f362696373ab5496e1ad5a58e64d1a7ef59d`
   - 结论：忽略 `id` 后，两次渲染 hash 完全一致。

## 二、B/E 的“带 id hash 不同 / 去 id semantic 相同”实测

2026-12-11 只用只读 `get_doc` 读取旧样本：

| 样本 | docId | code | folder_id | 正文字符数 | 节点数 | modify_time | 带 id hash | 去 id semantic |
|---|---|---|---:|---:|---:|---|---|
| E | `7537097376268344` | 0 | `""` | 294 | 3 | `1796986767713` | `0f5d4d082f758e16aafba0aefc8ac252722bd9305214a455f1ad739659b55cec` | `b18481705378a8ad1887d6f4d46679a440ef20dbea47bd6ff85260393b1eba30` |
| B | `7537097384677726` | 0 | `""` | 391 | 3 | `1796986765329` | `a06b2703d4a6575fd27eea9ef1540b82b10e89d3c0681d89f38cb52f730d67ee` | `bb6ddb0913b34a49486701fb9b4d1ac888157cf86fb9d479db24825dce48a7c0` |

与本地 `markdownToFmt2` 渲染对比（B 把 `A-目标笔记` resolve 到旧 docId `7537097388873041`，E 无链接）：

- 本地 B semantic = `bb6ddb0913b34a49486701fb9b4d1ac888157cf86fb9d479db24825dce48a7c0`，与远端去 id semantic 完全相同。
- 本地 E semantic = `b18481705378a8ad1887d6f4d46679a440ef20dbea47bd6ff85260393b1eba30`，与远端去 id semantic 完全相同。
- 带 id 的 hash 与上述两者都不同，证明误判来自节点 id，不是正文。

结论：这 6 个 docId 在 `docs` 里都有 `2026-12-11T10:14:06Z` 的 hash 记录，且 `get_doc` 均曾 `code:0`，因此 `no_record` 和 `fetch_failed` 都不成立；实际走的就是 `remote_changed`。

## 三、旧 6 篇副本复测（只读，未改任何笔记）

| docId | 当前 code | folder_id | 正文字符数 | modify_time |
|---|---:|---|---:|---|
| `7537097376272206` | 100006 | - | - | - |
| `7537097376268344` | 0 | `""` | 294 | 1796986767713 |
| `7537097380486860` | 0 | `""` | 423 | 1796986767106 |
| `7537097380466494` | 100006 | - | - | - |
| `7537097384677726` | 0 | `""` | 391 | 1796986765329 |
| `7537097384658394` | 0 | `""` | 1135 | 1796986765907 |

说明：任务下发时 6 篇都还在（`code:0`）；本次复测时其中 2 篇（`7537097376272206`、`7537097380466494`）已被用户删除为 `100006`，其余 4 篇仍是 `code:0` 且 `folder_id:""`，即“已移出知识库但笔记本体还在”。

## 四、“移出知识库”状态的客户端口径

只读检查 ima 客户端（`ima.copilot.exe`）界面与本地语言资源：

- 客户端左侧分区可见「个人知识库 / 我的知识库 / 共享知识库 / 订阅知识库」；知识库页面地址为 `ima://allknowledge/`。
- 本地语言资源中只检索到「回收站」字样，未检索到「移出知识库」这个按钮文案。
- 与本项目 `get_doc` 的签名一一对应：`folder_id` 为空字符串、正文仍在、`status:0`，表示“笔记存在，但不在任何知识库”。

因此最可能的客户端流程是：知识库内「移出知识库」→ 笔记回到「我的笔记」；彻底删除要再对笔记执行「删除」→ 进「回收站」→ 在回收站里「彻底删除」。以上为只读界面/语言资源推断，未点开菜单逐项验证，标记为待用户确认。

## 五、修法

1. **稳定指纹**：`canonicalDocHash` 忽略节点 `id`（唯一实测每次渲染都变的字段），记录版本升为 `v:2`（`DOC_HASH_VERSION = 2`）。
2. **旧记录收养**：`v1` 记录 + 本地正文未变 + 远端 semantic 与旧 hash 不同 → 直接把远端当前 semantic 收养为 v2 基线，不写远端、不新建笔记。
3. **移出库/空正文自愈**：`folder_id === ""` 或远端正文为空时，复用原 docId，先 `attachNoteToKb`；正文变了才 `set_doc`；绝不 `add_doc` 另存副本。
4. **真冲突判据**：只有“本地正文 hash 变了 + 远端 semantic 与基线不同 + 远端正文非空 + 远端仍在知识库”才另存【冲突笔记】；完全无记录仍按 4B 冲突；100006 仍重建。
5. **冲突留痕**：六种 reason 映射中文；每篇冲突/自愈写 Notice 一行、`lastPushResult.errors` 一行、`push-records.json.lastConflicts`（封顶 50）。

## 六、单测清单与结果

新增 `test/note-push-4l.test.cjs`（11 条）：

1. 同一篇 markdown 两次渲染节点 id 不同，semantic hash 相同。
2. `folder_id` 为空 + 正文未变：attach 一次、set_doc 0、add_doc 0。
3. `folder_id` 为空 + 正文变了：attach + set_doc，不冲突。
4. 远端正文为空：重写，不冲突。
5. 正文变了、远端 semantic 与基线一致：set_doc，不冲突。
6. 正文变了、远端 semantic 不同：真冲突另存。
7. 旧 v1 记录 + 正文未变 + 远端 id 变了：收养为 v2，不冲突。
8. 完全无记录 + 正文变了：仍冲突（no_record）。
9. 远端 100006：重建（deleted_remote）。
10. 六种 reason 中文映射。
11. `lastConflicts` 追加并封顶 50 条。

新增 `test/plugin-kb-routing.test.cjs`（2 条）：

1. `folder_id:""` + 正文未变：`runPush` 只重挂库，`conflict=0`、`created=0`、attach 1 次、set_doc 0 次。
2. 冲突时 `lastPushResult.errors` 逐篇含 path/name/reason/message，`conflicts` 数组逐篇记录。

全仓结果：`node --test test/*.cjs`

- tests 151 / pass 151 / fail 0
- 原 138 条全部保留通过，新增 13 条全部通过。

## 七、构建与产物

- `node --check main.js`：通过
- `node --check note-push.js`：通过
- `node tools/build.js`：8 个模块，`dist/main.js` 253874 字节
- `dist/main.js` sha256：`9a644667db861834719f082b5249ca71d03a0651f82824b085f7cf5b1562c926`
- sha256 前 16 位：`9a644667db861834`
- 已同步到 `test-vault/.obsidian/plugins/tencent-ima-sync/` 三件：`main.js`、`manifest.json`、`versions.json`

## 八、分支

- base：`613568f`
- 代码提交 HEAD：`73902af`（最终分支 HEAD 见交付三行）
