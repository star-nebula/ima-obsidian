# AGENTS.md — ima-obsidian

Obsidian ↔ 腾讯 ima 双向同步插件（基于上游 `error-YANG/obsidian-tencent-ima` 二次开发）。
本文件是仓内施工规则的唯一入口；与 `E:\knowledge\GlobalAGENTS.md` 冲突时以全局为准。

## 1. 分支策略

- 主干 `main`，始终可加载（Obsidian 能直接装）。
- 每个任务开 `feat/<单号>-<短名>` 或 `fix/<单号>-<短名>`，合入 `main` 用 `git merge --no-ff`，合入前必须过「提交前跑什么」全绿。
- 打标：合入并验收通过后打 `green-<yyyymmdd>-<序号>`；不打在未验收的提交上。
- 不向上游仓推送、不改上游仓；上游只作只读基线（见第 4 节）。

## 2. 提交前跑什么

按顺序，全绿才算完成：

```bash
node --check main.js        # 语法（无构建步骤，Obsidian 直接加载产物）
node --test test/           # 单测；test/ 目录在第一次写代码那单建起来后即为必跑
git status --short          # 只应出现本次自己改的路径
```

- 涉及 API 的改动，另跑 `test/live-note.cjs`（需本机 ima 凭证，仅本地跑，不进 CI）。
- 尚未建 `test/` 时（立项阶段），以 `node --check main.js` 为最低门槛，并在提交信息里写明「无测试」。
- 不写「跳过测试」的开关；测试不过就修代码，不改判据。
- 提交只带自己经手的路径，不 `git add -A`；提交前重取 HEAD（多人共用一个工作区的历史教训）。

## 3. 代码风格

- 纯 CommonJS 单入口 `main.js`，不引入构建链、不引入 npm 运行时依赖（上游 0 依赖，保持）。
- 缩进 2 空格，单引号，语句结尾分号；文件名/函数名英文，面向用户的文案中文。
- 结构约定：纯函数（无 IO、可单测）放文件上半区；`ImaApi` 只做协议，不碰 vault；`ImaPushPlugin` 只做编排。
- 网络调用统一走 `ImaApi.post()`，超时与重试集中一处；不散落 `https.request`。
- 日志与错误：不打印 `client_id` / `api_key`（复用现有 `redactCred` / `redactText`），错误信息带接口名与状态码。
- 注释只在「为什么」上写，不写「做了什么」。

## 4. 与上游同步方式

**结论：手动 patch（vendor 基线），不用 subtree。**

- 上游只发布构建产物 `main.js`（单文件 130 KB，无源码、无构建脚本），subtree 合并会把同一个 130 KB 文件的整段冲突反复倒进本仓，且没有可读历史可供分叉。
- 本仓要做的是重写与拆分，结构必然与上游不同，subtree 的「跟随上游历史」价值为零。
- 做法：上游快照存 `upstream/`（只读，标 commit 哈希），每次同步执行 `git fetch upstream` → 更新 `upstream/` → 在 `docs/UPSTREAM-DIFF.md` 记一行「上游 commit / 变更摘要 / 采不采 / 理由」→ 需要的能力手工移植进本仓代码。
- 禁止把 `upstream/` 里的文件直接拷进 `main.js` 当补丁证据；移植必须在 diff 里可读。
