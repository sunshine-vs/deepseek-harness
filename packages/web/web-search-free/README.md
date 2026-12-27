---
description: "Keyless DuckDuckGo and Bing search providers for the dsh-web capability seam (ctx.web)."
kind: "package-reference"
---

# web-search-free/ — keyless DuckDuckGo and Bing search providers

English | [中文](README.zh.md)

## Summary

Registers two keyless search providers — DuckDuckGo (`duckduckgo`) and Bing (`bing`) — on the `ctx.web` seam. Neither needs an API key or account: `available()` is unconditionally true, so `web_search` works as soon as this plugin loads. Which engine answers is the seam's `searchProvider` selection (Settings → Web search, or `DSH_WEB_SEARCH_PROVIDER`); pin `duckduckgo` in the web runtime config to make DuckDuckGo the default while keeping every registered engine selectable.

## Table of Contents

- [Model Experience](#model-experience)
- [Configuration](#configuration)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)
- [Dev Note](#dev-note)

-----

## Configuration

| Field | Default | Meaning |
|---|---|---|
| `timeoutMs` | `30000` | Per-search timeout budget in milliseconds. |
| `maxResponseBytes` | `2000000` | Cap on one search response's decoded bytes. |
| `userAgent` | a plain browser string | `User-Agent` sent to the search engines. |

<a id="model-experience"></a>
## Model Experience

Indirectly, through `dsh-tool-web`, which renders these providers' search results — titles, snippets, and citeable URLs — under its search-result wrapper, while the engines' HTML endpoints, redirect unwrapping, and response-byte caps remain hidden.

#### KV Cache effect

No direct invalidation; the named consumer owns any request-prefix changes.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- The engines' HTML endpoints are undocumented public pages; a markup change can break parsing until the parsers are updated.
- DuckDuckGo may rate-limit or challenge heavy HTML-endpoint use; Bing may serve a consent or challenge page.
- These providers search; they do not fetch pages. Page retrieval stays with the configured fetch provider (the anonymous `http` provider by default).

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

Both providers share one bounded HTML transport (`src/html.ts`): one request per search, redirects rejected, content-type checked, body read only within the byte cap, and every failure reported as a `WebError` (`WEB_PROVIDER_ERROR`, `WEB_ABORTED`). Result URLs are resolved against the engine endpoint, DuckDuckGo `/l/` redirects are unwrapped through their `uddg` parameter, and Bing `/ck/a` redirects are decoded from their base64url payload; non-web schemes and credential-bearing URLs are rejected.

</details>
