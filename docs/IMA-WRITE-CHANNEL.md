# 写入通道穷举（单 3C · 不操控界面）

目标：找到一条**不操控 ima 界面**的办法，把 `inline_link`（真引用）写进笔记。

> **2026-12-11 更正：本结论作废。** 内部 CGI 可写，卡点是请求体字段而不是通道。实测 `set_doc` / `add_doc` 均返回 `code:0` 并写进 `inline_link`，见 `docs/IMA-INLINE-LINK-WRITE.md`。以下内容保留为过程记录。

## 1. 官方开放接口：明确只收 markdown

| 调用 | 返回 |
| --- | --- |
| `import_doc` + `content_format:2` + fmt2 JSON | `210001 ImportDoc just support markdown` |
| `append_doc` + `content_format:2` + fmt2 JSON | `210001 AppendNote just support markdown` |

文档里写的是「固定为 1」，实测也印证：格式 2 在写入侧被服务端直接拒，不再往下走。

## 2. markdown 语法自动转引用：八种写法全部失败

建了一篇 `IMA双链测试-语法探测`（`7536802994851298`），把八种候选写法放进同一篇再格式化读回：

| 写法 | fmt2 里 inline_link |
| --- | --- |
| `[[IMA双链测试-目标笔记B]]` | 0 |
| `[[note:7536747403565698]]` | 0 |
| `[标题](ima://note/7536747403565698)` | 0 |
| `[标题](ima://note?id=7536747403565698)` | 0 |
| `@[标题](ima://note/7536747403565698)` | 0 |
| `{{note:7536747403565698}}` | 0 |
| `![[7536747403565698]]` | 0 |
| `<ima-note docid="...">标题</ima-note>` | 0 |

读回连普通链接节点（`type:"a"`）都没有，正文被拍平成纯文本。**服务端没有任何「语法 → 引用」的转换。**

## 3. 内部 CGI：写入侧只有那几个动作，全部不可用于真实笔记

- 服务前缀矩阵：12 个前缀 × 5 个动作 = 60 个组合，除已知的 `notebook/logic/*` 外，**全部 404**。
- `notebook/tab/*`、`notebook/right/*`、`session_logic/*`、`aisee/*` 也没有可用动作（全 404）。
- 已知动作里，`get_doc` 对所有真实笔记回 `100006 doc is delete`，`set_doc` 回 `100001 docid is unvalid`，`add_doc` 永远 `doc_content is nil`（含 base64、字符串、嵌套等 11 种编码）。

这套 CGI 是旧 notebook 服务，库里没有当前产品的笔记。

## 4. 客户端本机端口

| 检查 | 结果 |
| --- | --- |
| 客户端进程监听端口 | 只有 `127.0.0.1:5284` |
| 该端口协议 | TLS 1.3 + ALPN `http/1.1`，证书 CN `ql.njmapp.com` |
| HTTP 请求 | 可握手，任何路径都不回包（5–6 秒超时） |
| HTTP/2 / gRPC | `ERR_SSL_TLSV1_ALERT_NO_APPLICATION_PROTOCOL` |

不是笔记 RPC 入口，判断为配置/遥测类本地服务。

## 5. 调试端口：被应用屏蔽

用独立配置目录另起一个实例：

```
ima.copilot.exe --remote-debugging-port=9333 --user-data-dir=%TEMP%\ima-cef-test --no-first-run
```

进程接受参数（渲染进程命令行里能看到该 flag），但**不监听 9333，也不生成 `DevToolsActivePort`**。用户当前实例全程未受影响，试验实例已终止、临时配置目录 255 MB 已删。

## 6. 为什么写不进去

客户端里保存是这条：

```js
async setDoc(e){ return O(await g(this.messenger.post({action:T.SetDoc, data:e, to:'proxy'}), this.timeout)) }
```

`to:'proxy'` 交给宿主原生层落库，webview 从不直接发 HTTP。网页版 `/note` 也是同一套（移动端分享视图），所以**网页端也没有可复用的保存接口**。

## 7. 剩下的路，只有三条

| 方案 | 做法 | 代价 | 是否满足「不操控界面」 |
| --- | --- | --- | --- |
| A | 客户端内做 UI 自动化（模拟插入笔记） | 跨平台最贵，随版本改版就断 | 否 |
| B | 本地 MITM：改 hosts + 装根证书，截宿主保存请求并重放 | 改用户机器信任链，可能撞证书固定 | 是（但侵入性强） |
| C | 推送降级为普通链接 + 界面明确提示 | 功能打折 | 是 |

程序侧没有第四条。这一轮的否定结论本身是可交付物：它把「能不能不碰界面做成」这个问题关掉了。

## 8. 证据与回收

- 本轮建了 2 篇测试笔记：`7536802994851298`（语法探测）、`7536786351870779` 追加测试未生效。
- 第二轮另起实例的临时配置目录 255,203,912 B 已删。
- 所有探测脚本在 `%TEMP%`，已清。
