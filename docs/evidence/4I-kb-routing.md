# 4I 知识库 id 路由统一：验证证据

- 日期：2026-12-11
- 分支：`fix/4i-kb-routing`
- 范围：库列表来源、规则/fileState 归一、挂库失败判定、无规则 Push current note 提示
- 数据说明：本文不记录任何 token、session、client_id、api_key；单测全部使用 mock，不调用真实 IMA 账号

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

## 4. 未覆盖 / 风险

- 未对真实 IMA 账号做本轮写入验证；真实 `add_knowledge` 成功路径沿用 4H 已实测的会话 id。
- 4H 已产生的孤儿笔记没有删除接口，仍需用户在 IMA 笔记视图手动清理；本单只防止后续继续产生孤儿。
- 同名知识库在当前通道有多个时不做自动选择，推送会明确报错并要求重新选库。
