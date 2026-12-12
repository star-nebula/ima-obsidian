# 4L 后续单候选：`deleted_remote` 重建会不会让主库凭空多出笔记

> 只读分析，未改任何代码、未重建 dist。写在 `fix/4l-stable-fingerprint` 工作树内但**未提交**，仅作后续单候选。

## 结论（先给判断）

**会。** 但要分清两种「删」：

| 用户动作 | 服务端签名 | 4L 现在怎么处理 | 会不会多出笔记 |
|---|---|---|---|
| 从知识库移除，但仍在「我的笔记」 | `code:0`、`folder_id:""`、正文还在 | `kb_removed` 分支：复用原 docId 重新挂库（`reattached`/`rewritten`） | **不会**（这正是 4L 消灭的误判） |
| 彻底删除（「我的笔记」也删了） | `code:100006` | `deleted_remote` 分支：`guard.drop` 后 `add_doc` 新建 | **会**（每篇本地还留着的文件都会重建出一篇新笔记） |

用户当前撞的是第一种（库内移除、我的笔记仍在），4L 已按「重新入库、不另存副本」处理，**不会**凭空多出笔记。

## 依据（代码行）

- `note-push.js:731-741`：`fetchDoc(existingId)` 抛 `100006` → `remoteDeleted = true`，`guard.drop(existingId)` 清旧记录。
- 随后不再走 `remote` 覆盖分支，直接落到 `note-push.js:938-944`：`createDoc(... add_doc ...)` 新建一篇 → 返回 `mode:'add', reason:'deleted_remote'`。
- 也就是说：只要本地 `fileStates[path].noteId` 还在、而远端该 docId 已 `100006`，下次普通 Sync 就会为这个本地文件 `add_doc` 一篇全新笔记。

## 主库场景的风险

用户主库 `E:\knowledge` 约 676 篇带 `imaNoteId`。若用户在 ima 侧**彻底删除**若干篇、但本地文件还留着，则每轮普通 Sync 都会把这些文件重建为新笔记，待删数会随同步上涨。这不是 4L 独有的问题（3D/4A 起 `100006→重建` 就是设计意图，用于「误删一键找回」），但在主库规模下会放大成「删不干净、越同步越多」。

## 建议（后续单，不在 4L 范围）

1. `100006` 时不要静默 `add_doc`，而是把该文件 `fileStates` 标记 `remoteDeleted=true`，本轮 `skipped` 并在 Notice / `lastPushResult` 列「《文件名》远端已彻底删除，已跳过重建（如需重建请点 Force re-push）」。把「要不要重建」交回用户。
2. 或维护一份「远端彻底删除清单」，批量同步默认跳过，只对 Force 入口重建。
3. 需与 4B 真冲突语义对齐：`kb_removed`（重新挂库，不新建）与 `deleted_remote`（彻底删，需用户确认）必须是两条不同文案，不能都叫「冲突」。

## 附带观察（同属候选，供拍板，不属本次修复）

- `note-push.js:850-865`：本地正文没变、远端指纹变了（真·第三方改过）时，现返回 `mode:'skipped'`（`reason:remote_changed`），**既不覆盖也不另存冲突副本**。这是 4L 为避免「只改远端就复制一份旧内容」而有意为之，但代价是「远端被别人改了」这类真冲突在推送侧静默跳过。建议后续确认产品期望：是留给拉取/人工处理，还是仍要提示。

## 状态

- 未改代码、未重建 dist、未动侧载件；本文件未提交。
- 待用户/总幕僚决定是否开单修 `deleted_remote` 的静默重建。

## 4M（已立项，待 4L 真机结论后开工）

用户主库 676 篇规模下「越同步越多、删不干净」是真实痛点，`deleted_remote` 静默重建定为要修，编号 4M。方向（开工前不再改 dist/侧载件，避免串验收证据）：

1. 普通 Sync 遇远端 `100006`：不再静默 `add_doc`；该文件标 `remoteDeleted`、本轮 `skipped`，Notice 与 `lastPushResult.errors` 各写一行「《文件名》在 ima 侧已彻底删除，已跳过重建；要重建请点 Force re-push」；Force 入口保留重建能力。
2. `kb_removed`（重新挂库）与 `deleted_remote`（已彻底删除、跳过）两条文案必须不同，不得都叫「冲突」——与 4L 第 5 条留痕对齐。
3. 本条与「本地未变、远端被第三方改 → 现静默 skipped」一并交用户拍板产品期望，不代决。
