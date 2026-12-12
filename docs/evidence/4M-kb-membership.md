# 4M 挂库判据改成员判定 + 500100 视为成功 + deleted_remote 不静默重建

日期：2026-12-12
分支：`fix/4m-kb-membership`（父基线 `main c9db9c8`）。本单拆两笔提交：`ab0c7cc`（代码+测试）+ 本笔（产物+证据）。
引擎：Codex CLI（node CommonJS，无构建运行时依赖，Windows + node v24.21.0）
结论：五条判据全部实现；`node --test test/*.cjs` 全绿 154/154（基线 151 + 新增 3）；diff_hygiene 0 命中。

## 复现命令（全绿）

```powershell
node --check main.js
node --check note-push.js
node --test test/*.cjs          # 154 pass / 0 fail
node tools/build.js             # 重建 dist
node tools/build.js --check     # dist 已是最新
(Get-FileHash dist\main.js -Algorithm SHA256).Hash
```

产物哈希：

- `dist/main.js` SHA256 = `D428AA74276040F11B5DEFAA7BB68D48B16D92B68C395E6898279D5395BC64F5`，前 16 位 `D428AA74276040F1`。
- `test-vault\.obsidian\plugins\tencent-ima-sync\main.js` 同哈希 `D428AA74276040F1...`（test-vault 入 .gitignore，不入库）。

## 五条判据：各自怎么验

### 判据 1：已在库笔记改正文能推进去（500100 视为成功、继续 set_doc）

- 代码：`main.js:2348-2351` `attachNoteToKb` 收到 `code===500100` 返回 `{ok:true, code:500100, alreadyInKb:true}`，并把该 note 记进 `_kbAttachedThisBatch`；`note-push.js:793-794` 把 `alreadyInKb` 纳入 `attachOk`，`effectiveReason='already_in_kb'`，正常 `needSet`→`set_doc`；`main.js:2635` 结果映射 `rewritten+already_in_kb → 'updated'`；`main.js:2877` 单篇推送 Notice 文案 `已在库，已更新正文`。
- 单测：`4M-2`（attach 返回 500100 → `set_doc` 恰好 1 次、`add_doc` 0 次、`created=0`、`failed=0`、`updated=1`）；`4M-3`（单篇 `pushCurrent` Notice 含「已在库，已更新正文」）；`4L-10`（`already_in_kb` 文案）。
- 不再出现「笔记已存在但未挂入库」既报失败又没写正文。

### 判据 2：在不在库换成员判定（get_knowledge_list，按库按批次缓存分页）

- 代码：`main.js:2289-2313` 新增 `kbMemberSet(kbId)`，POST `/cgi-bin/knowledge_tab_reader/get_knowledge_list`，`{knowledge_base_id, limit:50, cursor}`，`knowledge_list[].media_id` 入集合，`cursor/is_end` 翻页，结果按 kbId 缓存在 `_kbMemberCache`（一轮同步只拉一次）；`main.js:2315-2324` `isNoteInKb(noteId,kbId)` 用 `media_id === id || endsWith('_'+id) || endsWith(id+kbId)` 判定。`note-push.js:752-753` 由调用方注入 `isInKb(noteId)`。
- `folder_id` / `knowledge_exist_info` 不再当判据（只剩解释性注释）；依据见 `docs/evidence/4L-folder-id-reliability.md`（folder_id 恒空、knowledge_exist_info 为 undefined）。
- 单测：`4M-1`（两页各拉一次、`limit<=50`、命中缓存不重复请求、`media_id` 尾部拼 `noteId+kbId` 判为成员、非成员 false）。

### 判据 3：deleted_remote 不再静默重建（默认 skipped + Notice + errors；Force 才重建）

- 代码：`note-push.js:846-851` 远端 100006 且 `!o.force` → 返回 `mode:'skipped', reason:'deleted_remote', remoteDeleted:true`；`force` 时继续走 `add` 重建（`note-push.js:989` 重建文案「远端已删除，已重建」）。`main.js:1626-1633` 识别 `skipped+deleted_remote`，`errors` 与 Notice 各一行「《文件名》在 ima 侧已彻底删除，已跳过重建；要重建请点 Force re-push」，`main.js:1644` 计入 skipped；`main.js:2627-2628` / `2647` 在 fileState 与返回结果上标 `remoteDeleted`；单篇 `pushCurrent` 同文案 `main.js:2871-2877`。
- Force：`pushAll(force)`→`runPush force`→`processPushFiles isForce`→`pushFile(force)`→`pushNote(force)` 重建。
- 单测：`4L-9`（默认 skipped/「已跳过重建」、force 才 add/「已重建」）；`note-push-conflict`「远端已删除(100006): 默认跳过重建, Force 才重建」；`note-push-wire`「pushNote 远端已删除(100006): 默认跳过, Force 才退回 add_doc」。

### 判据 4：四种状态文案互不混用

- 代码：`note-push.js:578-589` `CONFLICT_REASON_TEXT` 四态各不相同：
  - `kb_removed` = 远端已从知识库移除，已重新入库
  - `already_in_kb` = 已在库，已更新正文
  - `deleted_remote` = 远端已删除，已跳过重建
  - 真冲突（如 `remote_changed`）= 远端被改
- 单测：`4L-10` 逐条断言 + `new Set(四态文案).size === 4`。

### 判据 5：回归单测覆盖 + 旧用例零回归

- 新增 `4M-2`：已在库 + 本地正文已变 → attach 500100 → `set_doc` 被调用、`result` 非 failed、`created=0`、`updated=1`。`4M-3` 覆盖单篇 Notice 文案。
- `node --test test/*.cjs`：154 pass / 0 fail（基线 151 + 新增 3，未删任何旧用例）。

## 改动了哪些旧 4L 用例及为什么（只改「断言旧行为」的，不放宽核心断言）

- `note-push-4l.test.cjs` `4L-2`/`4L-3`：旧题把 `folder_id` 当「被移出库」判据。4M 已改为成员判定，故驱动条件换成 `isInKb: () => false`；核心断言（`reattached`/`rewritten`、attach 一次、不新建、正文变才 set_doc）全部保留。
- `note-push-4l.test.cjs` `4L-9`：旧断言 100006 直接重建（`mode:'add'`）。4M 默认 skipped，改为断言默认 skipped+「已跳过重建」，并新增 force→`add`+「已重建」。
- `note-push-4l.test.cjs` `4L-10`：`deleted_remote` 文案「已重建」→「已跳过重建」；补 `already_in_kb` 断言；补四态互异断言。
- `note-push-conflict.test.cjs`「远端已删除(100006)」与 `note-push-wire.test.cjs`「pushNote 远端已删除(100006)」：旧断言默认重建，改为默认 skipped + 新增 force 重建分支断言。
- `plugin-kb-routing.test.cjs` `4L-P2`：仅把 mock 的成员状态改成真实情况（`p.isNoteInKb = async () => true`）。原因：mock 的 `get_knowledge_list` 返回空列表，新成员判定会误当「已移出库」而绕开真冲突；本篇前提是「已在库的真冲突」，核心断言（`conflict===1`、`reason==='no_record'`、errors 逐篇带 path/name/reason）一字未改。

## 被判为「代码 bug」而非「旧行为」的失败（修代码，未改测试）

- `note-push-conflict.test.cjs` 情形1「无记录→冲突」、情形5「连续两次冲突」、`note-push-wire.test.cjs`「pushNote 更新→set_doc」：三处原本因新代码把「远端正文为空」无条件当 `empty_remote` 自愈，抢占了「无记录→另存冲突」「普通更新→set_doc」路径。修法在 `note-push.js:760-767`：`empty_remote` 自愈必须「本地确有该篇推送记录（`guard.get` 命中）」才成立，无记录时交回 `no_record` 冲突分支（保持 4B「无记录不覆盖」）。三个旧用例的测试代码均未改，仅修代码后转绿。

## 门禁清理（diff_hygiene / diff_size / secret_scan）

- diff_hygiene：删掉两行 `console.log('[ima-push] 4M: ...')` 调试残留；把 3 处 `/* ... */` 块注释改写成 `//` 中文说明（去掉分号、括号、等号等代码标点，只留「为什么」）；重建 dist 后 `check-diff-hygiene.ps1 -Base main` 0 命中。
- diff_size：原单笔 775 行 > 600 上限，按「代码+测试 / 产物+证据」拆两笔：`ab0c7cc`（6 文件，+375/−67=442 行）+ 本笔（dist/main.js + 本证据），每笔均 <600。
- secret_scan：命中文本 `refresh_token: session.refreshToken` 是 ima-session.js 的会话字段映射（非密钥），且登录链路属禁区不改，标为已知误报。

## 证据边界

- 本轮只跑本地单测与构建，未做真实推送、未新建/删除任何 ima 远端笔记。
- `test-vault/` 不入库；token/session/密钥未写入任何文件或日志。
