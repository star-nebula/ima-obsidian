# IMA 知识库 id 路由统一（4I）

## 结论

设置页列出的库、规则里保存的库、推送与挂库使用的库，只认**当前认证通道**的一套 id：

- 扫码会话：纯数字 id（如 `7537096579374155`）
- OpenAPI：`ima_kb_` 前缀 id（如 `ima_kb_0qTezqy4`）

两套凭据同时存在时，沿用 `ima-session.js` 的 `chooseAuth`：会话优先，OpenAPI 只在没有可用会话时兜底。

## 路由优先级

| 会话状态 | 是否填了 Client ID / API Key | 路由 | 知识库列表来源 |
| --- | --- | --- | --- |
| valid / refreshable | 有或没有 | `session` | `listSessionKbs()` |
| expired / none | 有 | `openapi` | `api.listAddableKBs()` |
| expired / none | 没有 | `none` | 不请求，提示扫码登录 |

设置页的自动预载、「测试连接」「刷新知识库列表」都走 `loadKbListForRoute()`，不会再先请求 OpenAPI 再被会话路由使用。

## 归一规则

每次推送或拉取前调用 `normalizeKbRouting()`：

1. 规则里的 id 已在当前通道列表：保留。
2. id 不在列表，但库名在当前列表**唯一匹配**：把 `kbId/kbIds/kbName/kbNames` 改成当前通道的 id/name，并落盘。
3. id 不在列表，库名匹配不到或有多个同名：保留旧 id 并记录错误。推送时该规则下的文件逐个计失败，错误写明「不在当前扫码会话/OpenAPI 列表中，请重新选择目标库」，不会静默换成别的库。

`fileStates` 里的旧 `ima_kb_...` 不参与路由判断：文件推送时以规则解析出的当前通道 id 为准。首次推送后写回新 `kbId`，后续不再使用死 id。

## 挂库失败处理

`attachNoteToKb()` 返回 `{ ok, code, msg }`，`pushNoteViaSession()` 必须检查：

- `add_knowledge` 非 0：该文件返回 `failed`，`errors[]` 写入「笔记已建但未挂入库（库名：code/msg）」，`lastPushResult.failed` 增加。
- 已建笔记的 `noteId` 仍写入 `fileStates`，并标记 `kbAttached: false`；下次推送即使内容没变也会重试挂库，不会再建一篇孤儿。
- 旧 `fileState` 的 `kbId` 与归一后的新 `kbId` 不一致时，即使已有 `noteId`、走 `set_doc`，也会补一次 `add_knowledge`；成功后写回新 `kbId` 和 `kbAttached: true`。
- 挂库失败路径直接弹 Notice，文案包含「未挂入库」、库名和原因；批量入口同时保留 `failed`、`errors[]`、`lastPushResult`。
- 单篇 `Push current note` 复用同一条失败 Notice，不再重复弹第二次。

## 旧数据自愈

- 设置页首次加载当前通道列表后，会顺手归一所有规则；旧 `ima_kb_...` 规则按同名映射到会话 id。
- 推送/拉取入口也会再归一一次，防止设置页未打开时继续用旧 id。
- 旧 `fileState` 里的 `kbId` 与规则归一后的 id 不一致时，首次推送会重挂库并写回新 id，不会因为已有 `noteId` 就跳过。
- 4H 已经产生的孤儿笔记没有删除接口，仍需用户在 IMA 笔记视图手动清理；本单只保证后续不再新建孤儿，并保留 `noteId` 方便定位。

## 四个入口如何共用

| 入口 | 调用链 | 归一位置 |
| --- | --- | --- |
| Push now / Force re-push all | `pushAll` → `runPush` → `processPushFiles` → `pushFile` | 首个文件写入前，每轮一次 |
| Push current note | `pushCurrent` → `pushFile` | 进入 `pushFile` 后、`add_doc` 前 |
| Sync 双向同步 | `syncAll` → `pushRulesOnly` / `pullRulesOnly` → `runPush` / `runPull` | 推送同首行；拉取在列条目前 |
| 行级定时 / 全局定时 | `runRuleTimers` → `pushRulesOnly` / `pullRulesOnly` | 同上 |

所有写入（`add_doc`、`import_doc`、`add_knowledge`）前都有 `ensureKbInRoute()` 兜底：库 id 不在当前通道列表就抛错，不会把旧 id 下发。

## 无规则 Push current note

扫码会话下仍允许无规则推送，但不再无声使用 `listSessionKbs()[0]`：

- 推送前弹 Notice，明确写出「当前笔记不在同步规则内，将上传到「库名」」。
- 实际 `add_doc` 使用的就是 Notice 里的库 id。

OpenAPI 兜底时仍要求命中规则，与 4F 判据一致。

## 回归测试

`test/plugin-kb-routing.test.cjs` 覆盖：

- 两套凭据都在时设置/解析只走会话列表，不出现 OpenAPI id；
- 旧 `ima_kb_...` 规则与 `fileStates` 按同名映射到会话 id；
- `add_knowledge` 非 0 时计 failed、errors 有内容、Notice 含「未挂入库」；
- 无规则 `pushCurrent` 有带库名的提示且使用该库；
- 路由不匹配的旧 id 不会传给 `add_doc`。
