/** The `web-search-free` keyless DuckDuckGo and Bing search providers. */

import { afterEach, describe, expect, it, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import WebRuntime from '@deepseek-ai/dsh-web'
import * as searchFreePlugin from '@deepseek-ai/dsh-web-search-free'
import { BingProvider, parseBingHtml } from '../src/bing.ts'
import { DuckDuckGoProvider, parseDuckDuckGoHtml } from '../src/duckduckgo.ts'
import { bingResultUrl, htmlText, webResultUrl } from '../src/html.ts'

const TRANSPORT = { timeoutMs: 5_000, maxResponseBytes: 1_000_000, userAgent: 'test-agent/1.0' }

/** Two DuckDuckGo results: one `/l/` redirect link, one direct link. */
const DDG_FIXTURE = [
  '<div class="results">',
  '<div class="result">',
  '<h2 class="result__title"><a class="result__a" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Fexample.com%2Ffirst&amp;rut=abc">First Result</a></h2>',
  '<a class="result__snippet" href="#">A first snippet</a>',
  '</div>',
  '<div class="result">',
  '<h2 class="result__title"><a class="result__a" href="https://example.com/second">Second Result</a></h2>',
  '<a class="result__snippet" href="#">Second snippet</a>',
  '</div>',
  '</div>',
].join('')

/** Two Bing results: one `/ck/a` redirect link, one direct link. */
const BING_FIXTURE = [
  '<ol id="b_results">',
  '<li class="b_algo">',
  '<h2><a href="https://www.bing.com/ck/a?u=a1aHR0cHM6Ly9leGFtcGxlLmNvbS9wYWdl&amp;aad=1">Bing First</a></h2>',
  '<div class="b_caption"><p>A bing snippet</p></div>',
  '</li>',
  '<li class="b_algo">',
  '<h2><a href="https://example.com/second">Bing Second</a></h2>',
  '</li>',
  '</ol>',
].join('')

function htmlResponse(body: string, contentType = 'text/html; charset=utf-8', status = 200): Response {
  return new Response(body, { status, headers: { 'content-type': contentType } })
}

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  vi.useRealTimers()
})

describe('result parsers', () => {
  it('parses DuckDuckGo markup, unwrapping /l/ redirects', () => {
    const sources = parseDuckDuckGoHtml(DDG_FIXTURE)
    expect(sources).toEqual([
      { url: 'https://example.com/first', title: 'First Result', snippet: 'A first snippet' },
      { url: 'https://example.com/second', title: 'Second Result', snippet: 'Second snippet' },
    ])
  })

  it('parses Bing markup, decoding /ck/a redirect payloads', () => {
    const sources = parseBingHtml(BING_FIXTURE)
    expect(sources).toEqual([
      { url: 'https://example.com/page', title: 'Bing First', snippet: 'A bing snippet' },
      { url: 'https://example.com/second', title: 'Bing Second' },
    ])
  })

  it('decodes entities when converting markup to text', () => {
    expect(htmlText('A &lt;b&gt;bold&lt;/b&gt; &amp; more&#39;s')).toBe('A <b>bold</b> & more\'s')
  })

  it('resolves result URLs and rejects non-web or credentialed targets', () => {
    expect(webResultUrl('https://example.com/page', 'https://html.duckduckgo.com/html/')).toBe('https://example.com/page')
    expect(webResultUrl('javascript:alert(1)', 'https://html.duckduckgo.com/html/')).toBeUndefined()
    expect(webResultUrl('https://user:pass@example.com/', 'https://html.duckduckgo.com/html/')).toBeUndefined()
    expect(bingResultUrl('https://www.bing.com/ck/a?u=a2not-a1-payload')).toBeUndefined()
  })
})

describe('provider transport', () => {
  it('serves a capped, parsed DuckDuckGo result set', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(htmlResponse(DDG_FIXTURE))
    const result = await new DuckDuckGoProvider(TRANSPORT).search({ query: 'deepseek harness', maxResults: 1 })
    expect(result.sources).toEqual([{ url: 'https://example.com/first', title: 'First Result', snippet: 'A first snippet' }])
    expect(result.truncated).toBe(true)
    const requestedInput = fetchSpy.mock.calls[0]?.[0]
    const requested = requestedInput instanceof URL ? requestedInput.href : typeof requestedInput === 'string' ? requestedInput : ''
    expect(requested).toContain('https://html.duckduckgo.com/html/')
    expect(requested).toContain('q=deepseek+harness')
    const init = fetchSpy.mock.calls[0]?.[1] as RequestInit
    expect(init.headers).toMatchObject({ accept: 'text/html', 'user-agent': 'test-agent/1.0' })
  })

  it('queries the Bing HTML endpoint', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(htmlResponse(BING_FIXTURE))
    const result = await new BingProvider(TRANSPORT).search({ query: 'bing query' })
    expect(result.sources[0]?.url).toBe('https://example.com/page')
    const bingInput = fetchSpy.mock.calls[0]?.[0]
    expect(bingInput instanceof URL ? bingInput.href : typeof bingInput === 'string' ? bingInput : '').toContain('https://www.bing.com/search')
  })

  it('rejects a non-HTML response', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(htmlResponse('plain', 'text/plain'))
    await expect(new DuckDuckGoProvider(TRANSPORT).search({ query: 'x' }))
      .rejects.toThrow(expect.objectContaining({ code: 'WEB_PROVIDER_ERROR' }))
  })

  it('rejects an HTTP error status', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(htmlResponse('', 'text/html', 429))
    await expect(new BingProvider(TRANSPORT).search({ query: 'x' }))
      .rejects.toThrow(/returned HTTP 429/)
  })

  it('rejects a response over the byte cap', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(htmlResponse('0123456789ABCDEF'))
    await expect(new DuckDuckGoProvider({ ...TRANSPORT, maxResponseBytes: 8 }).search({ query: 'x' }))
      .rejects.toThrow(/exceeds the 8-byte limit/)
  })

  it('reports an aborted search as WEB_ABORTED', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(htmlResponse(DDG_FIXTURE))
    const controller = new AbortController()
    controller.abort()
    await expect(new DuckDuckGoProvider(TRANSPORT).search({ query: 'x' }, controller.signal))
      .rejects.toThrow(expect.objectContaining({ code: 'WEB_ABORTED' }))
  })

  it('reports an elapsed timeout as a provider error', async () => {
    vi.useFakeTimers()
    vi.spyOn(globalThis, 'fetch').mockImplementation((_input, init) =>
      new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => {
          const reason: unknown = init.signal?.reason
          reject(reason instanceof Error ? reason : new Error('aborted'))
        }, { once: true })
      }))
    const pending = new DuckDuckGoProvider({ ...TRANSPORT, timeoutMs: 50 }).search({ query: 'x' })
    const rejection = expect(pending).rejects.toThrow(/timed out after 50ms/)
    await vi.advanceTimersByTimeAsync(60)
    await rejection
  })
})

describe('web-search-free plugin registration', () => {
  it('registers every provider into ctx.web (HMR-safe)', async () => {
    const ctx = new Context()
    await ctx.plugin(WebRuntime, { searchProvider: 'duckduckgo' })
    const fiber = await ctx.plugin(searchFreePlugin, {})
    expect(ctx.web.listProviders().search.map(provider => provider.id)).toEqual(['duckduckgo', 'bing'])
    expect(ctx.web.listProviders().search.map(provider => provider.cost)).toEqual(['free', 'free'])
    expect(ctx.web.searchProviderInfo()).toEqual({ id: 'duckduckgo', title: 'DuckDuckGo', cost: 'free' })
    await fiber.dispose()
    expect(ctx.web.listProviders().search).toEqual([])
    await expect(ctx.web.search({ query: 'x' }))
      .rejects.toThrow(expect.objectContaining({ code: 'WEB_PROVIDER_CONFIGURED_MISSING' }))
  })

  it('serves a search through the seam with the pinned provider', async () => {
    const ctx = new Context()
    await ctx.plugin(WebRuntime, { searchProvider: 'duckduckgo' })
    await ctx.plugin(searchFreePlugin, {})
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(htmlResponse(DDG_FIXTURE))
    const result = await ctx.web.search({ query: 'deepseek harness', maxResults: 5 })
    expect(result.sources.map(source => source.url)).toEqual([
      'https://example.com/first',
      'https://example.com/second',
    ])
  })

  it('has no default export (namespace plugin export shape)', () => {
    expect('default' in searchFreePlugin).toBe(false)
  })

  it('rejects a non-positive response byte cap at construction', async () => {
    const ctx = new Context()
    await ctx.plugin(WebRuntime, {})
    await expect(ctx.plugin(searchFreePlugin, { maxResponseBytes: -1 }))
      .rejects.toThrow(/maxResponseBytes must be a positive integer/)
  })

  it('rejects a zero timeout at construction', async () => {
    const ctx = new Context()
    await ctx.plugin(WebRuntime, {})
    await expect(ctx.plugin(searchFreePlugin, { timeoutMs: 0 }))
      .rejects.toThrow(/timeoutMs must be a positive finite number/)
  })

  it('rejects a timeout beyond Node timer range at construction', async () => {
    const ctx = new Context()
    await ctx.plugin(WebRuntime, {})
    await expect(ctx.plugin(searchFreePlugin, { timeoutMs: 2_147_483_648 }))
      .rejects.toThrow(/timeoutMs must be no greater than 2147483647/)
  })
})
