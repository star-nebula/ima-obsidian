# 上游改造范围（REWRITE-SCOPE）

调查日期：2026-12-10 · 仓 HEAD = 上游 `main`

## 0. 基线与权属

| 项 | 值 |
| --- | --- |
| 上游仓库 | https://github.com/error-YANG/obsidian-tencent-ima |
| 上游 commit | `b2d4be32ea5c7993e27f16264ad3161a22b84ae4`（2026-10-02 15:38:42 +0800，提交信息 `gitignore`） |
| 进入方式 | `git init` + `git remote add upstream` + `git fetch --depth=1` + `git checkout -b main upstream/main`（源码直接落在本仓，未另 clone 再拷） |
| 许可证 | MIT，Copyright (c) 2026 杨宇轩（YangYuXuan），见 `LICENSE` |
| 插件标识 | id `tencent-ima-sync`，version `0.7.0`，minAppVersion `1.5.0`，`isDesktopOnly: true` |
| 二次开发约束 | MIT 允许闭源/改名分发，但必须保留原版权与许可声明。本仓分发时必须随包附 `LICENSE`，改名后需在 README 注明「基于 … 二次开发」。 |

## 1. 代码体量

| 指标 | 数值 | 备注 |
| --- | --- | --- |
| 源文件 | 1（`main.js`） | 无 `src/`，仓内即产物 |
| 行数 | 2405 | `grep -c "" main.js` |
| 字节 | 130 740 | |
| 类 | 6 | `ImaApi` `StatusPanel` `ImaPushPlugin` `DirPickerModal` `KbPickerModal` `ImaPushSettingTab` |
| 方法与顶层函数 | 72 个类方法 + 21 个顶层函数 | `ImaPushPlugin` 一个类就占约 990 行（`836`→`1824`），是主要重构对象 |
| npm 依赖 | 0 | `require` 仅 `obsidian` `crypto` `fs` `https` `path` 各 1 次 |
| 构建步骤 | 无 | 校验方式 `node --check main.js` |
| 文档 | README（功能表 + 限制说明）、CHANGELOG（33 901 B，1 个版本号 + 36 个小节） | CHANGELOG 是唯一的需求史 |

体量结论：**不是「代码太多」，而是「一个类什么都干」**。重构主战场是 `ImaPushPlugin`，不是整体推倒。

## 2. 现有功能清单（须保留的对外契约）

### 2.1 上传（本地 → 知识库）
- 按「本地目录 ↔ 知识库」规则表决定归属：`getRules/pushRules/pushTargets/resolvePushKb`（`1177`–`1252`）。
- 增量判重：md 走文本比对，其它类型 `SHA-256`（`hashStr` `195`、`hashBinaryFile` `206`）。
- 同名自动编号：`A.pdf` → `A(1).pdf`（`buildNameCandidates` `323`、`checkRepeatedNames` `702`）。
- 上传链：`create_media` → COS PUT（小文件直传 `cosUpload` `524`；≥100 MB 走流式 `cosUploadStream` `335`；≥25 MB 分片 `cosUploadMultipart` `392`）→ `add_knowledge`。
- 单文件与整库推送：`pushFile` `1730`、`pushCurrent` `1801`、`pushAll` `1253`。

### 2.2 拉取（知识库 → 本地）
- 递归列目录 `listKnowledge`（`folder` = `media_type 99`，`MAX_DEPTH 8` / `MAX_ENTRIES 2000`），`getMediaInfo` `686` 取签名 URL 后 GET。
- 可拉类型白名单 `PULLABLE_TYPES`（`152`）= {1,3,4,5,7,9,13,14,15,20,21}；体积上限 `SIZE_LIMITS`（`137`）：PDF/Word/PPT/音频 200 MB、EPUB 50 MB、图片 30 MB、Excel/MD/TXT/Xmind/HTML 10 MB。
- **拉取绝不覆盖本地**：同名内容不一致 → 记冲突并跳过（`processPullEntries` `1522`）。

### 2.3 运行治理（这部分的用户口碑最好，重写不许丢）
- 运行锁 + 可观测提示：`beginRun/endRun/busyNotice`（`921`–`971`）。
- 看门狗：无活动 10 分钟告警、45 分钟自动解锁（`checkRunWatchdog` `996`、`RUN_STALL_WARN_MS` `75`、`RUN_STALL_AUTO_MS` `76`），命令面板 `Force unlock`（`forceUnlock` `972`）。
- vault I/O 统一 60 s 超时（`VAULT_IO_TIMEOUT_MS` `71`、`vaultIO` `259`）。
- 留痕：`data.json` 的 `runHistory`（最近 10 次）与 `lastWatchdog`（`recordRun` `1707`）。
- 定时同步：`setupTimers/checkTimers/runRuleTimers`（`1020`–`1079`、`1449`）。

### 2.4 UI
- 状态面板 `StatusPanel`（`756`）、目录选择 `DirPickerModal`（`1827`）、知识库选择 `KbPickerModal`（`1971`）、设置页 `ImaPushSettingTab`（`2067`）。
- 白名单过滤 `parseWhitelist/inWhitelist`（`229`、`1117`）、凭据脱敏 `redactCred/redactText`（`282`、`303`）、git 暴露告警 `warnGitExposure`（`1106`）。

## 3. 可删 / 可并点（重构标的）

| # | 位置 | 现状 | 建议 | 理由 |
| --- | --- | --- | --- | --- |
| D1 | `ImaPushPlugin` `836`–`1824`（约 990 行） | 编排、规则、定时、看门狗、留痕、面板全在一个类 | 拆成 `RunLock`（锁+看门狗）、`RuleSet`（规则/白名单/作用域）、`SyncEngine`（push/pull 流程）、`RunHistory` | 单类 990 行是本次重构唯一硬目标；拆完 4 个模块各自可单测 |
| D2 | `migrateRules` `1124`–`1176`（53 行） | 历史字段兼容（单目录→多目录、单库→多库） | 保留一个版本周期后删：`data.json` 加 `schemaVersion`，一次迁移到位 | 53 行纯兼容代码，每次改规则都要读它 |
| D3 | `cosUpload` `524` / `cosUploadStream` `335` / `cosUploadMultipart` `392` | 三条上传路径，错误处理各写一套 | 合并成一个 `cosUpload(opts)`，按 size 分派「直传/分片/流式」三个策略函数 | 三处重复的 header 组装与超时处理 |
| D4 | `hashStr` `195` / `hashBinaryFile` `206` / `bufHash` `159` | 三个哈希入口 | 统一 `hash(thing)` 一个入口 | 判重逻辑散落三处，容易漏 |
| D5 | `StatusPanel` `756`–`835` | 手写 DOM + 内联样式 | 保留行为，改用 Obsidian 的 `setText/setIcon` + CSS class，样式移入 `styles.css` | 现在样式散在字符串里（`PICKER_W` 等常量 `1827`），无法主题化 |
| D6 | `DirPickerModal` / `KbPickerModal` | 两个近乎同构的选择器（各约 90 行） | 抽一个泛型 `PickerModal`（树/平铺两种 mode） | 结构重复率目测 >70% |
| D7 | `EXT_MAP` `94` + `SIZE_LIMITS` `137` + `PULLABLE_TYPES` `152` + `EXT_BY_TYPE` `125` | 四张表描述同一件事（扩展名/类型/上限） | 合并为一张 `FILE_KINDS` 表，其余由它派生 | 加一个类型现在要改四处 |
| D8 | `redactCred` `282` / `redactText` `303` / `safeErrMsg` `316` | 三套脱敏 | 合一，且下沉到 `ImaApi` 出口处统一脱敏 | 现在靠调用方自觉 |

不可动的边界：`ImaApi` 的接口名与参数（`648`–`727`）是上游 OpenAPI 契约，重构只做「内部实现」「错误处理」两项，不改请求形态。

## 4. 与本单（双链）的关系

上游**完全没有**笔记（`openapi/note/v1`）通道：代码里只有知识库 `wiki/v1` 的 `get_knowledge_list` / `get_media_info` / `create_media` / `add_knowledge`，且 README 明确「知识库里的网址/公众号文章/笔记条目/文件夹不参与拉取」。

所以双链互转不是「改上游某个函数」，而是**新增一条笔记通道**（`NoteApi` + 一套 Obsidian 链接映射）。实测结论见 `docs/IMA-LINK-PROBE.md`。

## 5. 同步策略：subtree 还是手动 patch

**选手动 patch（vendor 基线）。** 理由三条：

1. 上游只有构建产物，无源码、无构建脚本。subtree 合并时，两边改的是同一个 130 KB 单文件的相邻行，冲突粒度是整段函数，人工解冲突的成本高于重写。
2. 本仓要拆 `ImaPushPlugin`（D1），结构必然与上游分叉。subtree 的唯一价值（保留上游历史以便回溯）在结构重写后不成立。
3. 手动 patch 的流程更便宜可控：`git fetch upstream` 取快照到 `upstream/`（只读），`docs/UPSTREAM-DIFF.md` 逐条记「上游 commit / 变更摘要 / 采不采 / 理由」，需要的能力手工移植。代价是每次要人读 diff，但上游 10 个月才长到 130 KB，量级可承受。

配套：`upstream/` 目录不参与构建，不手动编辑；本仓 `main.js` 中不出现直接拷自 `upstream/` 的原文块——移植必须可读。
