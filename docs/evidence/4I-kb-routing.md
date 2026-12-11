# 4I 知识库 id 路由统一：验证证据

- 日期：2026-12-11
- 分支：`fix/4i-kb-routing`
- 范围：库列表来源、规则/fileState 归一、挂库失败判定、无规则 Push current note 提示
- 数据说明：本文不记录任何 token、session、client_id、api_key；单测用 mock，第 4 节另记真机会话回读

## 1. 代码路径

| 改动点 | 位置 | 作用 |
| --- | --- | --- |
| 路由知识库列表 | `main.js` 的 `loadKbListForRoute()` / `listRouteKbs()` | 会话优先时只调 `listSessionKbs()` |
| 规则归一 | `main.js` 的 `normalizeKbRouting()` / `matchKbInRoute()` | 旧 id 按库名唯一匹配迁移，匹配不到记错误 |
| 写入前兜底 | `main.js` 的 `ensureKbInRoute()` | `add_doc` / `import_doc` / `add_knowledge` 前校验当前通道 |
| 挂库结果 | `main.js` 的 `attachNoteToKb()` | 返回 `{ok, code, msg}` |
| 失败判定 | `main.js` 的 `pushNoteViaSession()` / `processPushFiles()` | 挂库失败计 failed，保留 noteId |
| 无规则提示 | `main.js` 的 `pushCurrent()` / `pushFile()` | Notice 明确写出目标库名 |

## 2. 单测结果

命令：`node --test`（仓库根目录）

结果：`tests 129 / pass 129 / fail 0`

新增 `test/plugin-kb-routing.test.cjs` 6 条：

| 用例 | 断言 |
| --- | --- |
| 4I-1 两套凭据都在 | `loadKbListForRoute()` 返回 `route=session`；OpenAPI 列表调用次数 0；规则里无 `ima_kb_` |
| 4I-2 旧 id 归一 | 旧 `ima_kb_0qTezqy4` 规则映射到会话 id；`add_doc` body 使用新 id；`fileStates.kbId` 写回新 id |
| 4I-3 挂库失败 | `add_knowledge` 返回 51：`pushFile` 返回 failed、Notice 含「未挂入库」、`noteId` 保留、`kbAttached=false`；批量运行 `lastPushResult.failed=1` 且 errors 有内容 |
| 4I-4 无规则推送 | Notice 含「将上传到「我的知识库」」；`add_doc` 与 `add_knowledge` 都使用该库 id |
| 4I-5 不匹配旧 id | 旧 id 不在会话列表：`pushFile` 抛错，`add_doc` 调用次数 0 |
| 4I-6 旧记录重挂库 | 旧 `fileState` 已有 `noteId`、旧 `kbId`：先 `set_doc`，再按当前会话 id 调 `add_knowledge`；写回新 `kbId`、`kbAttached=true` |
| 4I-7 批量失败 Notice | 批量挂库失败直接弹 Notice，含「未挂入库」和库名；同时 `lastPushResult.failed=1`、errors 有内容 |
| 4I 路由切换 | 会话过期且两套凭据都在：列表退回 OpenAPI `ima_kb_` id，会话列表调用次数 0 |

## 3. 构建与产物

- `node tools/build.js`：生成 `dist/main.js`，8 个模块，225,297 字节
- `node tools/build.js --check`：通过
- `node --check main.js`：通过
- `dist` 三件套已同步到 `test-vault\.obsidian\plugins\tencent-ima-sync\`，`main.js` SHA-256 与 `dist/main.js` 一致
- `test-vault/` 仍被 `.gitignore` 忽略，未提交

## 4. 真机只读回读

日期：2026-12-11。使用 `test-vault` 的真实扫码会话；脚本只在内存改 settings，不改 `data.json`，不打印 token。

| 判据 | 实测 |
| --- | --- |
| 路由 | `authRoute()=session`；知识库列表 7 个，全部纯数字 id，无 `ima_kb_` |
| 规则归一 | `samples` 规则从 `ima_kb_0qTezqy4` 改为 `7537096579374155`（同名 test），`rulesAfter` 无 `ima_kb_` |
| 四入口目标库 | Push current note / Push now / Force re-push all / Sync 均为 `7537096579374155` |
| 挂库成功 | 7 个 samples 的 `fileStates` 均为 `kbId=7537096579374155`、`kbAttached=true`；`get_knowledge_list` 9 条，含 `B-引用A` 与其余 6 个 samples |
| 无规则 Push current note | Notice：「当前笔记不在同步规则内，将上传到「我的知识库」」；新建 `7537108793165606`，挂入 `001a49aef2c033ba` |
| 挂库失败 | 模拟 `add_knowledge` 返回 51：`lastPushResult.failed=1`、errors 含「笔记已建但未挂入库」、Notice 同文案、`fileStates.kbAttached=false`；笔记 `7537108801573241` |
| 双凭据干扰 | `data.json` 的 Client ID / API Key 均非空，但本轮仍走 session，库列表与规则均无 OpenAPI id |

证据 JSON：`docs/evidence/4I-live-kb-routing.json`（`checks` 全为 `true`，含四入口 `entryTargets`）。

本轮新增、需要用户手动删的笔记：

- `7537108793165606` `4I-无规则默认库验收`（已挂「我的知识库」）
- `7537108801573241` `4I-挂库失败验收`（孤儿笔记，仅用于失败演练）

本轮把 7 个 samples 挂进了 `test` 库，`get_knowledge_list` 因此从 2 条变 9 条；删笔记不会自动删库条目，需在 `test` 库单独移除，或直接删整个 `test` 库。

## 5. 未覆盖 / 风险

- 挂库失败演练用 monkey-patch 让 `add_knowledge` 返回 51，验证的是插件失败分支；真实服务端 51 的返回形状沿用 4H 证据。
- 4H 已产生的孤儿笔记没有删除接口，仍需用户在 IMA 笔记视图手动清理；本单只防止后续继续产生孤儿。
- 同名知识库在当前通道有多个时不做自动选择，推送会明确报错并要求重新选库。
