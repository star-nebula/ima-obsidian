# 4F 认证闸门统一：验收证据

- 日期：2026-12-11
- 分支：`feat/4f-credential-gate`（基于 `746ef7d`）
- 环境：Client ID / API Key 全空；本机扫码会话 `valid`
- 真实副作用：只在 IMA「我的知识库」新建 3 篇 `4F测试-` 笔记（note_id 见文末），未改用户既有笔记

## 1. 四个入口（无凭据 + 已扫码）

`tools/4f-e2e-drill.js` 用内存 vault 驱动插件真实方法，网络走本机会话：

| 入口 | 结果 | 证据 |
|---|---|---|
| Push current note ×3 | 普通笔记、含双链笔记、目标笔记都上传成功 | `docs/evidence/4F-e2e.json` 的 `pushCurrent:*` |
| Force re-push all | 3 篇全部 set_doc 成功，0 失败 | `entries.forceRepushAll` |
| Pull from IMA | 10 篇笔记拉回，0 失败；引用笔记还原 `[[4F测试-目标笔记]]` | `entries.pullAll` |
| 全局同步 | 推送 3 + 拉取 10，共 13 个动作，0 失败 | `entries.syncAll` |

拉回片段（`4F测试拉取/4F测试-引用笔记.md`）：

```markdown
# 4F测试-引用笔记

引用目标：[[4F测试-目标笔记]]
```

普通笔记走会话 `add_doc` 的证据：`4F测试-普通笔记` 无 `[[双链]]`，仍拿到 note_id `7537047359215261`，未走 `import_doc`。

## 2. 未登录提示

无会话且无凭据时，四个入口统一由 `auth-gate.js` 拦截，提示分别为：

```text
上传：尚未登录 IMA，请到 设置 → IMA 知识库同步 → 扫码登录（也可以在设置里填 Client ID / API Key 作为兜底）
双向同步：尚未登录 IMA，请到 设置 → IMA 知识库同步 → 扫码登录（也可以在设置里填 Client ID / API Key 作为兜底）
Pull from IMA：尚未登录 IMA，请到 设置 → IMA 知识库同步 → 扫码登录（也可以在设置里填 Client ID / API Key 作为兜底）
Push current note：尚未登录 IMA，请到 设置 → IMA 知识库同步 → 扫码登录（也可以在设置里填 Client ID / API Key 作为兜底）
```

单测：`test/auth-gate.test.cjs` 与 `test/plugin-auth-routing.test.cjs` 覆盖四个入口。

## 3. 扫码后 2 秒内切已登录

- `main.js` 扫码成功分支：先 `status.setText('登录成功：已登录 IMA')`，再调用 `onLogin()` 触发设置页 `display()`，1.2 秒后自动 `close()`。
- 设置页 `display()` 检测会话状态变化，清空 `_kbTried` / `kbList`，立刻按新会话重绘并拉知识库列表。

## 4. 运行锁

- 会话 CGI 请求加 30 秒超时（`imaRequest`），网络挂住不会再让 `running` 永久不释放。
- 用户再次触发时，若锁已超过 45 分钟无活动，`busyNotice()` 直接调用 `forceUnlock('自动: ...')`；普通提示也改为「看门狗会在 45 分钟无活动后自动释放」，不再要求用户找 Force unlock。
- 本轮 e2e 的四个入口全部正常 `endRun`，没有出现需要 Force unlock 的锁。

## 5. 过期续期两条路径（单测 + 实跑）

实跑：`node tools/4f-renewal-drill.js`（真实 session 只读，副本写进仓内 `.tmp-4f-*` 后删除）

| 路径 | 结果 |
|---|---|
| access token 过期、refresh token 有效 | 续期成功，state `refreshable` → `valid`，token 已更换 |
| access token 过期、refresh token 被拒 | 失败，`SESSION_EXPIRED`，提示「登录已过期，请重新扫码（41）」 |
| access + refresh 都过期 | 不联网，直接 `SESSION_EXPIRED`，提示「登录已过期，请重新扫码」 |

证据：`docs/evidence/4F-renewal.json`

单测：`test/session-renewal.test.cjs` 覆盖同样三条路径。

## 6. 测试与构建

```text
node --test                         121 passed / 0 failed（基线 103 + 4F 新增 18）
node --check main.js                OK
node --check note-push.js           OK
node tools/build.js --check         OK
```

## 7. 4F 测试笔记（请用户删除）

| 标题 | note_id |
|---|---|
| 4F测试-目标笔记 | 7537047346611738 |
| 4F测试-引用笔记 | 7537047350825816 |
| 4F测试-普通笔记 | 7537047359215261 |

操作前后未改用户既有笔记；`get_doc` 只读核对。
