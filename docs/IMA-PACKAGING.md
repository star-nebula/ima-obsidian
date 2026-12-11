# 发布产物与安装（4D）

日期：2026-12-11

## 问题

验收官按 README 的「三件套」把 `manifest.json` + `main.js` + `versions.json` 拷进干净 vault，
插件加载失败：`Cannot find module './note-index.js'`。补入仓内 6 个依赖文件后才正常。
README 当时写的是「单文件，无构建步骤」，与实际不符。

## 依赖清点

`main.js` 及其本地模块的全部运行时 `require`（相对路径）：

| 位置 | 依赖 | 说明 |
| --- | --- | --- |
| `main.js:65` | `./note-index.js` | docId → 本地路径索引 |
| `main.js:66` | `./note-pull.js` | 拉取 |
| `main.js:67` | `./note-push.js` | 推送 |
| `main.js:1844` | `./tools/ima-login.js` | 扫码登录，惰性加载 |
| `main.js:1854` | `./push-records.js` | 推送记录 / 冲突防护，惰性加载 |
| `note-pull.js:19` | `./note-link.js` | fmt2 → 双链 |
| `note-pull.js:20` | `./note-index.js` | 同上 |
| `note-push.js:12` | `./note-link`（无扩展名） | 双链 → inline_link |

合计 **6 个外部依赖文件 + 入口 `main.js` = 7 个模块**。
`obsidian` 由宿主提供，`fs` / `path` / `crypto` / `https` 等为 Node 内置，均不算外部文件。

## 选择：(a) 打包单文件

**做法**：`tools/build.js` 是一个无依赖的极简 CommonJS 打包器。
从 `main.js` 出发 BFS 收集所有本地 `require`，按模块 id 生成 `__defs` 表，
运行时用 `__require(from, spec)` 在包内解析；非相对路径（`obsidian`、Node 内置）透传真实 `require`。

**产物**：`dist/main.js`（190,626 字节，7 个模块）+ `dist/manifest.json` + `dist/versions.json`。
产物确定性：不含时间戳、绝对路径，同样的源码永远得到同样的字节。
源码按 LF 归一后再嵌入（`\r\n` → `\n`），并用 `.gitattributes` 对 `dist/` 关闭换行转换，
保证 Windows / macOS 上 `node tools/build.js --check` 都是逐字节一致。

**为什么打包而不是把根 `main.js` 换成 bundle**：
根 `main.js` 保持多文件开发入口，便于继续与上游 `error-YANG/obsidian-tencent-ima` 对比合并；
发布面单独放 `dist/`，用户只拷 `dist/` 三件。两者由同一条命令同步，`--check` 防漂移。

## 构建与校验

```bash
node tools/build.js           # 生成 dist/ 三件套
node tools/build.js --check   # 只校验 dist/ 是否与源码一致（CI / 提交前）
```

`test/bundle.test.cjs` 覆盖四件事：

1. 用假 `obsidian` 模块直接 `require('dist/main.js')`，得到 `ImaPushPlugin` 类；
2. 包里每个相对 `require` 都能在 `__defs` 中解析到，不会去磁盘找文件；
3. `--check` 通过，`dist/` 三件齐全且 manifest / versions 与根目录逐字节一致；
4. 包内模块清单恰为 7 个。

## 冷安装验证

环境：全新空 vault（`%TEMP%\ima-4d-cold\vault`），只放 `dist/` 三件到
`.obsidian/plugins/tencent-ima-sync/`，Obsidian 1.15.1，独立 `--user-data-dir`（不碰用户 vault）。

| 步骤 | 结果 |
| --- | --- |
| 打开 vault | 正常，无加载错误提示 |
| 设置 → 第三方插件 | 列表显示「IMA知识库同步 v0.7.0 作者: 杨宇轩」，开关为开 |
| 插件 ⋮ → 设置 | 面板正常打开：Client ID / API Key / 测试连接 / 刷新知识库列表 / 传输规则 / 同步内容 |
| 复制最终产物后关/开插件 | 重新加载无错误，设置面板再次正常打开（代表最终字节） |
| 控制台 | 无 `Cannot find module`；`onload` 跑通（设置页由插件自己注册） |

截图：

- `docs/evidence/4d-cold-install-installed-list.png`（已安装列表，v0.7.0 已启用）
- `docs/evidence/4d-cold-install-settings.png`（插件设置面板）

冷安装 vault 内的 `.obsidian` 由 Obsidian 生成；测试期间用户在同一个临时 vault 里另装了
第三方插件 `ima-sync`（cmzhangxin），因此该临时目录暂未删除，字节数记录见交回说明。

## README 变更

- 安装章节：改为「取 `dist/` 下三件套」，并明确警告不要直接拷根目录 `main.js`（会 `Cannot find module`）。
- 仓库结构：列出 5 个模块、`tools/`、`dist/`，删掉「单文件，无构建步骤」。
- 开发章节：`node --check main.js` + `node --test` + `node tools/build.js`，说明 `--check`。

## 边界

- 只验证「能加载、设置面板能开」，未做真实推送 / 拉取（4D 范围外）。
- `dist/main.js` 是生成物，改源码后必须重新构建；`--check` 会在单测里拦住忘记构建的提交。
- 打包器只处理静态相对 `require('...')` 字面量；新增依赖写法保持这一约定。
