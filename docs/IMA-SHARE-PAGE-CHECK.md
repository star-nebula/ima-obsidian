# 分享页 `slate-inline_link` 复核（2026-12-10 20:30）

结论先行：**分享页那篇不是 import_doc 写的 A2，是第 1 步在 ima 客户端「插入 → 笔记」建的那篇（note_id `7536747638426313`）。单 2A 结论不变：官方 `import_doc` 仍然只能产出 `type:"a"`，推送侧要真引用仍需登录态。**

问题来源：用户分享页 `https://ima.qq.com/note/share/_A0bM7WP9w-eIp8RaVRmMQ?channel=4` 的 DOM 里出现
`span.slate-inline_link[data-slate-void=true]`，看起来像官方写入也能造引用。

## 1. 三篇 import 笔记逐节点读回（只读，未写任何笔记）

读取方式：`POST openapi/note/v1/get_doc_content`，`target_content_format: 2`。以下是完整节点清单（这三篇都只有 3 个节点）：

| note_id | 标题（list_note） | 节点结构 |
| --- | --- | --- |
| `7536757146910833` | 2A 引用写法测试 ima-scheme | `$[0] h1` → `$[1] p` → `$[1]:p[1] type:"a", url:"ima://7536747403565698"` |
| `7536757151126738` | 2A 引用写法测试 web-url | `$[0] h1` → `$[1] p` → `$[1]:p[1] type:"a", url:"https://ima.qq.com/note/7536747403565698"` |
| `7536757151126488` | 2A 引用写法测试 imanote-scheme | `$[0] h1` → `$[1] p` → `$[1]:p[1] type:"a", url:"ima-note://7536747403565698"` |

三篇都**没有** `inline_link`、没有 `docId`、没有 `mediaType`；节点键只有 `children,id,type,url`。

与 19:50 落盘的证据逐字节比对：`content_equal=true`（三篇全部），说明服务端**没有在写入后重写**它们。

## 2. 分享页对应哪一篇

| 证据 | 值 |
| --- | --- |
| 分享页标题 | `IMA双链测试-引用笔记A2` |
| 分享页正文 | `这一行下面是插入的笔记引用：` + `IMA双链测试-目标笔记B` + `去 ima 查看全文` |
| 分享页更新时间 | `2026.12.10 19:05` |
| `7536747638426313` | 标题 `IMA双链测试-引用笔记A2`；正文 `这一行下面是插入的笔记引用：`；`modify_time` = 19:05:20 |
| `7536757151126738` | 标题 `2A 引用写法测试 web-url`；正文 `这一行后面是引用：目标笔记B 结束。`；`modify_time` = 19:42:11 |

`list_note` 里三篇 import 笔记的 `create_time == modify_time`（均为 19:42:10–19:42:11），从未被编辑；而分享页 19:05 的更新时间早于 import 写入 37 分钟。

`7536747638426313` 的 fmt2（完整）：

```
$[0] h1  children:["IMA双链测试-引用笔记A2"]
$[1] p   children:["这一行下面是插入的笔记引用："]
$[2] p   children:["", inline_link]
     inline_link: url="http://ima.qq.note/note.com", title="IMA双链测试-目标笔记B",
                  mediaType=11, docId="7536747403565698", displayStyle="icon-text", target="_blank"
```

这篇正文里的「插入的」三个字、以及 `inline_link` 的 `docId`，与分享页的「去 ima 查看全文」渲染完全一致。

## 3. 为什么它会长成 inline_link

因为它是**编辑器写出来的**：第 1 步在 ima 客户端「插入 → 笔记」插入引用块，客户端保存走内部 `set_doc`，提交的是整篇 fmt2（含 `inline_link` 节点）。前端 `slate-inline_link` 就是该节点的渲染类名，`data-slate-void=true` 对应它的 `isVoid` 定义。

这不是 `import_doc` 的产物：同一账号、同一目标笔记、同一时段用三种 markdown 写法写入的三篇，读回全是 `a`，且服务端没有回写。

## 4. 结论与最小复现

**单 2A 结论维持：推送侧走官方 OpenAPI 造不出 `inline_link`，方案 A/B/C 不因这张分享页作废。**

- 能造引用（已实测）：ima 客户端里 新建笔记 → 工具栏「插入 → 笔记」→ 勾选目标 → 插入 → 等自动保存 → `get_doc_content(fmt2)` 读到 `type:"inline_link" + docId + mediaType:11`。
- 造不出（已实测）：`POST openapi/note/v1/import_doc`，`content_format:1`，正文 `[目标笔记B](https://ima.qq.com/note/7536747403565698)` → 读回 `type:"a", url:"https://ima.qq.com/note/7536747403565698"`，无 `docId`。

误判根源：分享页只暴露「渲染后的 DOM」，不暴露 note_id；分享页标题与客户端样本同名，容易把 19:05 的客户端样本当成 19:42 的 import 样本。

## 5. 证据

- 三篇 import 笔记的 fmt2 与 `docs/evidence/t2a_*_fmt2.json` 逐字节相同（`content_equal=true`）。
- 客户端样本 fmt2：`docs/evidence/a2_fmt2.json`（note_id `7536747638426313`）。
- 时间戳来自 `openapi/note/v1/list_note`（`limit:20`），仅摘取本任务 4 篇，未落盘其它笔记内容。
- 分享页正文：OpenBot 浏览器只读打开，未登录、未修改。
