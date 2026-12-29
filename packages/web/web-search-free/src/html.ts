/**
 * Bounded HTML search transport and result parsing helpers.
 * @module @deepseek-ai/dsh-web-search-free/html
 */
import { deadline, timeoutOf } from '@deepseek-ai/dsh-timeout'
import { WebError } from '@deepseek-ai/dsh-web'
import type { WebSearchRequest, WebSearchResult, WebSearchSource } from '@deepseek-ai/dsh-web'

export interface HtmlSearchOptions {
  readonly timeoutMs: number
  readonly maxResponseBytes: number
  readonly userAgent: string
}

export type HtmlResultParser = (html: string) => WebSearchSource[]

/** Search one HTML endpoint and return its parsed, locally capped results. */
export async function searchHtml(
  engine: string,
  endpoint: string,
  request: WebSearchRequest,
  signal: AbortSignal | undefined,
  options: HtmlSearchOptions,
  parse: HtmlResultParser,
): Promise<WebSearchResult> {
  using d = deadline(signal, options.timeoutMs, 'WEB_SEARCH_TIMEOUT')
  try {
    throwIfAborted(signal)
    const url = new URL(endpoint)
    url.searchParams.set('q', request.query)
    const response = await fetch(url, {
      method: 'GET',
      // These endpoints are keyless: Bing answers a plain HTML search with a 302 to its
      // regional host (cn.bing.com), so following redirects is what reaches results.
      redirect: 'follow',
      headers: { accept: 'text/html', 'user-agent': options.userAgent },
      signal: d.signal,
    })
    throwIfAborted(signal)
    if (!response.ok) {
      throw new WebError(`${engine} search returned HTTP ${response.status}`, 'WEB_PROVIDER_ERROR')
    }
    if (!response.headers.get('content-type')?.toLowerCase().includes('html')) {
      throw new WebError(`${engine} search returned a non-HTML response`, 'WEB_PROVIDER_ERROR')
    }
    const html = await readHtml(response, options.maxResponseBytes)
    throwIfAborted(signal)
    const results = parse(html)
    const maxResults = request.maxResults ?? 10
    return {
      sources: results.slice(0, maxResults),
      truncated: results.length > maxResults,
    }
  } catch (error: unknown) {
    const timeout = timeoutOf(d.signal, 'WEB_SEARCH_TIMEOUT')
    if (timeout !== undefined) {
      throw new WebError(`${engine} search timed out after ${timeout.timeoutMs}ms`, 'WEB_PROVIDER_ERROR', { cause: timeout })
    }
    if (signal?.aborted === true || isAbortError(error)) {
      throw new WebError(`${engine} search was aborted`, 'WEB_ABORTED', { cause: signal?.reason ?? error })
    }
    if (error instanceof WebError) throw error
    throw new WebError(`${engine} search request failed`, 'WEB_PROVIDER_ERROR', { cause: error })
  } finally {
    d[Symbol.dispose]()
  }
}

/** Read an HTML response only while its decoded byte count stays within the configured cap. */
async function readHtml(response: Response, maxBytes: number): Promise<string> {
  const declaredLength = response.headers.get('content-length')
  if (declaredLength !== null && Number.isFinite(Number(declaredLength)) && Number(declaredLength) > maxBytes) {
    await response.body?.cancel()
    throw new WebError(`search response exceeds the ${maxBytes}-byte limit`, 'WEB_PROVIDER_ERROR')
  }
  if (response.body === null) return ''
  const reader = response.body.getReader()
  const chunks: Uint8Array[] = []
  let total = 0
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      if (value.byteLength > maxBytes - total) {
        await reader.cancel()
        throw new WebError(`search response exceeds the ${maxBytes}-byte limit`, 'WEB_PROVIDER_ERROR')
      }
      chunks.push(value)
      total += value.byteLength
    }
  } finally {
    reader.releaseLock()
  }
  const bytes = new Uint8Array(total)
  let offset = 0
  for (const chunk of chunks) {
    bytes.set(chunk, offset)
    offset += chunk.byteLength
  }
  return new TextDecoder().decode(bytes)
}

/** Extract an HTML attribute without depending on its quote style or attribute order. */
export function htmlAttribute(attributes: string, name: string): string | undefined {
  const match = attributes.match(new RegExp(`\\b${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, 'i'))
  const value = match?.[1] ?? match?.[2] ?? match?.[3]
  return value === undefined ? undefined : decodeHtml(value)
}

/** Convert result markup into plain text. */
export function htmlText(markup: string): string {
  return decodeHtml(markup.replace(/<[^>]*>/g, ' ')).replace(/\s+/g, ' ').trim()
}

/** Resolve a result URL, unwrap DuckDuckGo's redirect links, and reject non-web schemes. */
export function webResultUrl(href: string, baseUrl: string, unwrapDuckDuckGo = false): string | undefined {
  try {
    let url = new URL(decodeHtml(href), baseUrl)
    if (unwrapDuckDuckGo && url.hostname === 'duckduckgo.com' && url.pathname === '/l/') {
      const target = url.searchParams.get('uddg')
      if (target === null) return undefined
      url = new URL(target)
    }
    if ((url.protocol !== 'https:' && url.protocol !== 'http:') || url.username !== '' || url.password !== '') {
      return undefined
    }
    return url.href
  } catch {
    return undefined
  }
}

/** Extract a Bing redirect target or use the direct URL. */
export function bingResultUrl(href: string): string | undefined {
  const source = decodeHtml(href)
  try {
    const url = new URL(source, 'https://www.bing.com/')
    if (url.hostname === 'www.bing.com' && url.pathname === '/ck/a') {
      const encoded = url.searchParams.get('u')
      if (encoded?.startsWith('a1') !== true) return undefined
      return webResultUrl(Buffer.from(encoded.slice(2), 'base64url').toString('utf8'), 'https://www.bing.com/')
    }
    return webResultUrl(source, 'https://www.bing.com/')
  } catch {
    return undefined
  }
}

/** Decode common named and numeric HTML entities used in search results. */
function decodeHtml(text: string): string {
  return text
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#x([0-9a-f]+);/gi, (entity, hex: string) => decodeCodePoint(entity, Number.parseInt(hex, 16)))
    .replace(/&#([0-9]+);/g, (entity, decimal: string) => decodeCodePoint(entity, Number.parseInt(decimal, 10)))
    .replace(/&#39;|&apos;/gi, "'")
}

function decodeCodePoint(entity: string, codePoint: number): string {
  return codePoint >= 0 && codePoint <= 0x10ffff ? String.fromCodePoint(codePoint) : entity
}

function throwIfAborted(signal: AbortSignal | undefined): void {
  if (signal?.aborted === true) throw new WebError('Web search was aborted', 'WEB_ABORTED', { cause: signal.reason })
}

function isAbortError(error: unknown): boolean {
  return error instanceof Error && error.name === 'AbortError'
}
