# set_doc 真写入验证（单 3B · B-2 收尾）

问题：拿到登录态之后，能不能用内部 `set_doc` 往笔记里写入 `inline_link`（真引用）节点？

> **2026-12-11 更正：本结论作废。** 失败原因是请求体字段不对（`attach_info` 必须是数组、缺 `op` / `doc_ver` / `bilink_info`），不是通道不存在。`set_doc` 与 `add_doc` 均已实测 `code:0` 写入 `inline_link`，见 `docs/IMA-INLINE-LINK-WRITE.md`。以下内容保留为过程记录。

登录态有效（`get_doc_sig` 返回 `code:0`），但 `set_doc` 对**任何我们能拿到的 docid**都返回 `100001 set doc_info docid is unvalid`；`get_doc` 对**任何已知笔记 id**都返回 `100006 GetDoc doc is delete`，包括用户自己建的笔记。

## 1. 实测矩阵（2026-12-10 21:58–22:08，同一有效会话）

### 鉴权对照

| 调用 | 请求体 | 返回 |
| --- | --- | --- |
| `get_doc_sig` | `{"docid":"7536747403565698"}` | `{"code":0,"msg":"ok","upload_sig":"KqBZAe4o0j4Nnfp48fofxe"}` |
| `get_note_link_jump` | `{"target_docid":"7536747403565698"}` | `{"code":0,"is_deleted":false,"jump_url":"chrome://note?docid=7536747403565698"}` |

同一 docid，`get_note_link_jump` 认为存在且未删除，`get_doc` 认为已删除。两个接口不共享数据源。

### `get_doc`：全部「已删除」

| docid | 来源 | 返回 |
| --- | --- | --- |
| `7536786351870779` | 本轮 `import_doc` 新建 | `100006 GetDoc doc is delete` |
| `7536747403565698` | 用户既有笔记（目标笔记B） | `100006 GetDoc doc is delete` |
| `7472967327962936` | 用户既有笔记（Loop Engineering） | `100006 GetDoc doc is delete` |
| `7530497869625438` | 用户既有笔记（记忆文件模板） | `100006 GetDoc doc is delete` |
| `"1"` | 2A 用过的占位 | `100001 get doc_info docid is unvalid` |

### `set_doc`：全部「docid 无效」

请求体形状全部试过，错误都停在 docid 校验，没有一个进入内容校验：`doc_info + doc_content`、`docid + title + content + content_format`、`docid + content`、`doc_info + content`，`content_format` 用字符串、带/不带 `backend_version`。

docid 取值：

| docid | 返回 |
| --- | --- |
| 用户既有笔记 id | `set doc_info docid is unvalid` |
| 本轮 `import_doc` 新建 id | `set doc_info docid is unvalid` |
| `local-<uuid>`（按客户端 `doc-id-mobile` 的格式自己造） | `set doc_info docid is unvalid` |
| 空 docid | `set doc_info docid is unvalid` |

### `add_doc`：doc_info 认了，doc_content 永远 nil

`{"doc_info":{"title":...},"doc_content":<任意形状>}` → `100001 doc_content is nil`。

试过的 `doc_content` 形状：fmt2 数组、`{content: <数组>, content_format:2}`、`{content: <JSON 字符串>, content_format:2}`、裸 JSON 字符串、`{content_format:2}`、`{doc:[...]}`、`{raw:...}`。全报 nil。

## 2. 为什么

客户端代码里，保存动作**不走 HTTP**：

```
// get-doc-use-case-mobile-BoF2OiN1.js
async setDoc(e){ return O(await g(this.messenger.post({action:T.SetDoc, data:e, from:this.agentId, to:'proxy'}), this.timeout)) }
```

`to:'proxy'` 是把整篇文档交给宿主（桌面客户端），由宿主的原生层完成落库。webview 自己从不直接 `POST /cgi-bin/notebook/logic/set_doc`。

也就是说：`/cgi-bin/notebook/logic/*` 这套 CGI 是**旧 notebook 服务**的接口，当前笔记产品的读写走宿主原生通道。这解释了三个现象同时成立：

1. 无登录时返回 41（CGI 网关确实校验会话）；
2. 有登录后 `get_doc_sig` 能过（该接口只发 COS 前缀，不查库）；
3. 所有真实笔记 id 都说「已删除」（这些笔记不在旧服务的库里）。

对 2A 结论的修正：2A 说「接口在、卡鉴权」不完整。**鉴权只是第一道门；第二道门是数据归属，旧服务库里根本没有这些笔记。**

## 3. 对 B-2 的判定

| 环节 | 状态 |
| --- | --- |
| 扫码登录（程序侧完成） | 成立，已做成可复用工具 |
| 会话续期（refresh token） | 成立，实测 30 天窗口 |
| 读笔记 | 不成立（旧服务无此数据） |
| 写笔记 / 写引用 | 不成立（docid 无法通过校验） |

## 4. 可复用登录工具

`tools/ima-login.js`，四段全在程序侧：

| 命令 | 作用 |
| --- | --- |
| `login [qrOut]` | 出码 → 长轮询 → 换票 → 存会话 |
| `status` | 看会话是否存在、剩余有效期 |
| `refresh` | 用 refresh token 换新 access token |
| `call <action> [bodyFile]` | 带会话调内部接口，自动续期、限流退避 |

会话落在 `%LOCALAPPDATA%\ima-obsidian\session.json`，不进仓、不写文档。

## 5. 下一步建议

1. **不要继续在 `notebook/logic` 上试写入**，已穷举到数据层边界，再试是浪费。
2. 若要继续找写入通道，只剩两条：① 抓桌面客户端保存时的真实请求；② 在浏览器里打开 `ima.qq.com/note/<id>`，用已登录页面观察保存请求。
3. 若两条都拿不到，推送侧只能降级为「普通链接 + 显式提示」，或由用户在客户端粘贴。这是产品决策，需要用户拍。

> 2026-12-10 22:12 复核（qr5 后）：结论不变，见文末「6. 复核」。失败原因不是扫码未确认——会话一直有效，`get_doc_sig` 返回 `code:0`。

## 6. 复核（2026-12-10 22:12，qr4 会话仍在有效期内）

起因：总幕僚怀疑上一轮失败是「扫码后没在窗口里点确认」。复核结果否定这个猜测。

### 6.1 鉴权没有失效

| 调用 | 返回 |
| --- | --- |
| `get_doc_sig {"docid":"7536747403565698"}` | `code:0 ok`，`upload_sig` 与 21:58 那次逐字节相同 |
| `get_note_link_jump {"target_docid":"7536747403565698"}` | `code:0`，`is_deleted:false` |

扫码未确认的话根本拿不到会话；拿得到会话且签名字段一致，说明 qr4 那次登录是成功的、现在仍有约 100 分钟有效期，`refresh` 窗口约 30 天。**qr5 这次不需要再扫。**

### 6.2 旧服务的列表接口根本不存在

`list_note` / `get_note_list` / `list_doc` / `get_doc_list` / `search_note` / `get_home_page` 全部 HTTP 404。旧 notebook 服务只暴露 `get_doc_sig` / `get_doc` / `set_doc` / `add_doc` / `get_note_link_jump` 这几个，没有「列出我的笔记」的能力——进一步印证它与当前笔记产品不是同一个数据源。

### 6.3 set_doc 形状阶梯（靶子只用自建笔记 `7536786351870779`）

11 组请求体形状，全部失败，分三类：

| 类别 | 触发条件 | 返回 |
| --- | --- | --- |
| docid 被拒 | 无顶层 `docid`，或 `doc_info` 里用 `doc_id`，或 `doc_content` 换成数组/字符串/无 content_format | `100001 set doc_info docid is unvalid` |
| 空指针 | 顶层 `docid` + `doc_info` + `doc_content` 同时给 | `31 runtime error: invalid memory address or nil pointer dereference` |
| 缺 doc_info | 只给 `docid` + `content` | `100001 doc_info is nil` |

`code 31` 是这一轮新出现的：说明带上顶层 `docid` 时请求进了更深的处理路径，然后崩在某个未初始化的结构上。它不代表 docid 通过——把同样内容挪进 `doc_info` 后立刻退回 `docid is unvalid`。**没有一组形状写成功。**

### 6.4 没有笔记被改动

写后逐一比对官方 `get_doc_content` fmt2 正文的 sha1，四篇全部一致：

| 笔记 | 长度 | sha1 前后 | modify_time |
| --- | --- | --- | --- |
| 目标笔记B `7536747403565698` | 52 | `6adfbe8c…` 不变 | 仍 12-10 19:03 |
| Loop Engineering `7472967327962936` | 1136 | `df944592…` 不变 | 仍 12-10 16:43 |
| 记忆文件模板 `7530497869625438` | 1171 | `111f60fb…` 不变 | 仍 11-23 13:10 |
| 3B 靶子 `7536786351870779` | 27 | `8e0123f4…` 不变 | 仍 12-10 21:38 |

证据：`docs/evidence/set-doc-recheck-2212.json`。

### 6.5 复核结论

3B 判定维持：**鉴权成立，写入通道不成立**。qr5 不必再扫；再扫一次也不会改变 `notebook/logic` 与当前笔记产品数据不互通这一层。下一步仍是二选一：抓桌面客户端宿主的真实保存请求，或在已登录网页端观察保存请求。
### 6.6 22:19 重跑与清理清单

- `get_doc {"docid":"7536786351870779"}` → `100006 GetDoc doc is delete`。**`backend_version` 这一步本身就走不通**，无法作为写入前置条件。
- 复跑 3 组代表性形状：`docid+doc_info+doc_content` → `31`；`doc_info` 内嵌 `doc_content` → `100001`；`docid+doc_info+扁平 content` → `31`。全失败，与 6.3 一致。
- 读回自建靶子 fmt2：27 字符，`inline_link` 节点 0 个，正文仍是导入时的原文。
- 账号内共 18 篇笔记，标题以 `IMA双链测试-` 开头的只有 4 篇：

| note_id | 标题 | 创建 |
| --- | --- | --- |
| `7536786351870779` | IMA双链测试-3B靶子 | 12-10 21:38 |
| `7536747638426313` | IMA双链测试-引用笔记A2 | 12-10 19:04 |
| `7536747424537699` | IMA双链测试-引用笔记A | 12-10 19:03 |
| `7536747403565698` | IMA双链测试-目标笔记B | 12-10 19:03 |

- 此前记录的另外 5 个 id（`7536748003352155`、`7536775278889403`、`7536776000308258`、`7536776008717308`、`7536776939855536`）逐个查 `get_doc_content` 均返回 `100006`，已不存在，无需清理。
