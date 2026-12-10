# ima 双链数据形态实测（IMA-LINK-PROBE）

结论先行：**ima 的「插入 → 笔记」是结构化引用关系**（节点类型 `inline_link`，靠 `docId` 定位目标），不是正文 Markdown 语法，也不是纯文本无痕。
但这条通道**读得到、写不进**：官方写入接口只收 Markdown，写出来的只是同 URL 的普通链接，不带 `docId`。

- 实测日期：2026-12-10
- 实测工具：ima 桌面客户端 + 官方 `openapi/note/v1`
- 样本笔记（本次新建、仅测试用途）：引用方 `7536747638426313`、被引用方 `7536747403565698`

## 1. 怎么造出这篇对照笔记（六步大纲第 1 步）

API 建不出引用，必须在客户端里点：

1. 打开 ima → 左侧「笔记」→ 新建笔记。
2. 输入标题与正文（样本正文：`这一行下面是插入的笔记引用：`）。
3. 把光标放在要插入引用的位置 → 工具栏 **插入** → 菜单最下 **笔记**。
4. 弹窗「导入笔记」里搜索并勾选目标笔记（样本：`IMA双链测试-目标笔记B`）→ 右下 **插入**。
5. 编辑器里出现 `[图标] IMA双链测试-目标笔记B` 行内块（`displayStyle: icon-text`），等待自动保存。
6. 关掉再打开该笔记，确认引用块仍在（持久化成功）。

> 菜单项路径是 `插入 → 笔记`，弹窗标题是「导入笔记」——名字有误导，实际是「插入引用」，不是复制内容。

## 2. 读回接口

`POST https://ima.qq.com/openapi/note/v1/get_doc_content`

请求（脱敏，凭证在请求头，不在 body）：

```json
{ "note_id": "<note_id>", "target_content_format": 2 }
```

- `target_content_format`：`0` = 纯文本，`1` = Markdown，`2` = JSON 节点树。
- 官方文档写「`1` 不支持」，**实测 `1` 可用**（三种格式全部 `HTTP 200` / `code 0`）。

响应外壳：

```json
{ "code": 0, "msg": "success", "data": { "content": "<字符串>" }, "request_id": "<uuid>" }
```

注意 `data.content` 本身是**字符串**：fmt2 时里面是再套一层的 JSON 文本，需要二次 `JSON.parse`。

## 3. 三种格式下的同一处引用（关键对照）

目标笔记标题 `IMA双链测试-目标笔记B`，其 note_id `7536747403565698`。

| 格式 | 实际内容 | 引用信息是否可还原 |
| --- | --- | --- |
| `2` JSON | 见下方节点 | **可以**：`mediaType:11` + `docId` 精确指向目标 |
| `1` Markdown | `这一行下面是插入的笔记引用：[IMA双链测试-目标笔记B](http://ima.qq.note/note.com)` | **不能**：URL 是所有笔记共用的占位串，`docId` 丢失 |
| `0` 纯文本 | `这一行下面是插入的笔记引用：` | **不能**：标题整段消失，连痕迹都没有 |

fmt2 里那个节点的原文（位于段落节点的 `children` 中）：

```json
{
  "type": "inline_link",
  "url": "http://ima.qq.note/note.com",
  "title": "IMA双链测试-目标笔记B",
  "target": "_blank",
  "displayStyle": "icon-text",
  "children": [{ "text": "" }],
  "mediaType": 11,
  "docId": "7536747403565698",
  "id": "oAxYEqeHmu"
}
```

要点：

- `mediaType: 11` 是「笔记」这个媒体类型（与知识库 `wiki/v1` 里 `media_type=11` 同义）。
- `url` **不是真链接**，是固定占位 `http://ima.qq.note/note.com`；点它不会跳到目标，跳转由客户端走另一个接口 `get_note_link_jump {target_docid}` 完成。
- 也就是说：**引用身份 100% 由 `docId` 承载，URL 一个字节的信息量都没有**。

## 4. 判定（六步大纲第 2、3 步）

| 候选形态 | 判定 |
| --- | --- |
| 结构化引用关系 | **是**。`inline_link` + `docId` + `mediaType:11`，读 fmt2 可无损还原「谁引用了谁」 |
| 正文文本语法（如 `[[笔记名]]`） | 否。没有任何 wiki 风格语法，fmt1 里退化成普通 Markdown 链接 |
| 纯文本无痕迹 | 否。fmt2 有完整结构（但 fmt0 会丢干净，见上表） |

**因此第 2、3 步通过：可以程序化重建双链——前提是走 fmt2，而不是 fmt1/fmt0。**

## 5. 反向写入实测（附：第 4 步提前打的底）

写入侧只有两个接口，且只收 Markdown：

- `POST openapi/note/v1/import_doc`（新建，返回 `note_id`）
- `POST openapi/note/v1/append_doc`（追加到已有笔记）

实测三例：

| 试验 | 请求 | 结果 |
| --- | --- | --- |
| 写 Markdown 链接 | `import_doc` + `[IMA双链测试-目标笔记B](http://ima.qq.note/note.com)` | `code 0`，但读回是 `{"type":"a","url":"http://ima.qq.note/note.com"}` —— **没有 `mediaType`/`docId`，不是引用** |
| 写 JSON 节点树 | `import_doc` + `content_format: 2` | `code 210001`，`msg: ImportDoc just support markdown` |
| 追加链接 | `append_doc` + 同样 Markdown 链接 | `code 0`，读回同样是普通 `a` 节点 |

结论：**官方 API 造不出 `inline_link` 引用**。客户端能写、API 读得到的这条不对称，是双链互转的核心缺口。

另外两处核查：客户端前端 bundle（57 个 chunk）里只出现 `get_note_link_jump`（正向跳转），未出现任何反向链接列表接口；官方 skill 包的接口清单也只有 `search_note` / `list_notebook` / `list_note` / `get_doc_content` / `import_doc` / `append_doc`。据此判断「谁引用了我」在 API 层不可读（bundle 是抓包所得的子集，故这条是**强倾向判断**，不是绝对证明）。这不影响 Obsidian 侧：Obsidian 的反向链接由本地文件内容算出，只要 md 里写出 `[[笔记名]]`，反向面板自然有。

## 6. 改造量评估（供下一单决策）

| 方向 | 可行性 | 工作量 |
| --- | --- | --- |
| ima → Obsidian（拉取侧） | **可行，走 fmt2**：解析 `inline_link` 节点 → `[[title]]` 或 `[[title\|自定义]]`；未知 `docId` 时用 `title` 建链 | 小：一个节点遍历 + 标题→路径映射，约 150–250 行，含单测 |
| Obsidian → ima（推送侧） | **官方 API 不可行**：Markdown 进去只能得到 `a` 节点（无 `docId`） | 三条路待选：① 只推正文、双链降级为普通链接并**显式告知**；② 调客户端内部接口（未公开、随版本变，风险高）；③ 等官方开放结构化写入 |
| 双向一致性的用户预期 | 单向完整、单向降级 → 必须在 README 与设置页写明，否则用户会以为「双链同步坏了」 | 文案 + 一条状态提示，小 |

建议下一单顺序：先做**拉取侧（ima → Obsidian）双链还原**（唯一确定可行的一段），推送侧按方案 ① 降级并留可见提示；方案 ② 单独做一次可行性试探，不并入主线。

## 7. 复现命令

```bash
# 在 ima-skill 目录下（凭证由本机 ~/.config/ima 读取，不入仓）
node ima_api.cjs openapi/note/v1/get_doc_content '{"note_id":"<id>","target_content_format":2}'
node ima_api.cjs openapi/note/v1/get_doc_content '{"note_id":"<id>","target_content_format":1}'
node ima_api.cjs openapi/note/v1/get_doc_content '{"note_id":"<id>","target_content_format":0}'
```

原始响应留档（未入仓，含完整笔记正文）：`probe/a2_fmt{0,1,2}.json`、`probe/writeback_fmt2.json`。
