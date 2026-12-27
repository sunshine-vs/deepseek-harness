---
description: "dsh-web 能力接缝（ctx.web）的免密钥 DuckDuckGo 与 Bing 搜索提供程序。"
kind: "package-reference"
---

# web-search-free/ — 免密钥 DuckDuckGo 与 Bing 搜索提供程序

[English](README.md) | 中文

## 概述

在 `ctx.web` 接缝上注册两个免密钥搜索提供程序——DuckDuckGo（`duckduckgo`）与 Bing（`bing`）。两者都不需要 API 密钥或账户：`available()` 恒为真，因此该插件加载后 `web_search` 立即可用。由哪个引擎应答取决于接缝的 `searchProvider` 选择（设置 → 网络搜索，或 `DSH_WEB_SEARCH_PROVIDER`）；在 web 运行时配置中固定 `duckduckgo` 即可让 DuckDuckGo 成为默认引擎，同时保留所有已注册引擎可被选择。

## 目录

- [模型体验](#model-experience)
- [配置](#configuration)
- [已知限制与后续工作](#known-limitations-and-deferred-work)
- [开发者备注](#dev-note)

-----

<a id="configuration"></a>
## 配置

| 字段 | 默认值 | 含义 |
|---|---|---|
| `timeoutMs` | `30000` | 单次搜索的超时预算（毫秒）。 |
| `maxResponseBytes` | `2000000` | 单次搜索响应解码后的字节上限。 |
| `userAgent` | 普通浏览器字符串 | 发送给搜索引擎的 `User-Agent`。 |

<a id="model-experience"></a>
## 模型体验

间接地，通过 `dsh-tool-web`：该工具把这些提供程序的搜索结果——标题、摘要与可引用的 URL——置于搜索结果包装层内，而引擎的 HTML 端点、重定向解包与响应字节上限保持隐藏。

#### KV 缓存影响

无直接失效；具名消费者负责任何请求前缀变更。

## 已知限制与后续工作

<a id="known-limitations-and-deferred-work"></a>

- 引擎的 HTML 端点是未公开文档化的公共页面；标记变更可能使解析失效，直到解析器被更新。
- DuckDuckGo 可能对高频 HTML 端点使用进行限流或质询；Bing 可能返回同意页或质询页。
- 这些提供程序负责搜索，不负责抓取页面。页面检索仍由所配置的 fetch 提供程序完成（默认匿名的 `http` 提供程序）。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者工作上下文——点击展开</summary>

两个提供程序共享一个有界的 HTML 传输层（`src/html.ts`）：每次搜索一个请求、拒绝重定向、检查内容类型、仅在字节上限内读取响应体，且每个失败都报告为 `WebError`（`WEB_PROVIDER_ERROR`、`WEB_ABORTED`）。结果 URL 相对引擎端点解析，DuckDuckGo `/l/` 重定向通过其 `uddg` 参数解包，Bing `/ck/a` 重定向从其 base64url 载荷解码；非 web scheme 与携带凭据的 URL 会被拒绝。

</details>
