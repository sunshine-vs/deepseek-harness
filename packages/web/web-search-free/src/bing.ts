/**
 * Bing's keyless HTML search provider.
 * @module @deepseek-ai/dsh-web-search-free/bing
 */
import type { WebSearchProvider, WebSearchRequest, WebSearchResult, WebSearchSource } from '@deepseek-ai/dsh-web'
import { bingResultUrl, htmlAttribute, htmlText, searchHtml } from './html.ts'
import type { HtmlSearchOptions } from './html.ts'

const ENDPOINT = 'https://www.bing.com/search'

/** Parse Bing HTML result entries into normalized sources. */
export function parseBingHtml(html: string): WebSearchSource[] {
  const items = [...html.matchAll(/<li\b([^>]*)>([\s\S]*?)(?=<li\b|<\/ol\b|$)/gi)]
  const sources: WebSearchSource[] = []
  for (const item of items) {
    if (!htmlAttribute(item[1] ?? '', 'class')?.split(/\s+/).includes('b_algo')) continue
    const block = item[2] ?? ''
    const headingLink = block.match(/<h2\b[^>]*>[\s\S]*?<a\b([^>]*)>([\s\S]*?)<\/a>/i)
    if (headingLink === null) continue
    const url = bingResultUrl(htmlAttribute(headingLink[1] ?? '', 'href') ?? '')
    const title = htmlText(headingLink[2] ?? '')
    if (url === undefined || title === '') continue
    const caption = block.match(/<div\b([^>]*)>([\s\S]*?)<\/div>/i)
    const snippet = caption !== null && htmlAttribute(caption[1] ?? '', 'class')?.split(/\s+/).some(value => value.startsWith('b_caption'))
      ? htmlText(caption[2] ?? '')
      : ''
    sources.push({ url, title, ...snippet === '' ? {} : { snippet } })
  }
  return sources
}

/** A free Bing provider; searches send the query to Bing's public HTML endpoint. */
export class BingProvider implements WebSearchProvider {
  readonly id = 'bing'
  readonly title = 'Bing'
  /** Bing's HTML endpoint needs no account and charges nothing per search. */
  readonly cost: NonNullable<WebSearchProvider['cost']> = 'free'
  readonly description: NonNullable<WebSearchProvider['description']> = {
    en: 'Free search through Bing. No API key is required.',
    zh: '通过 Bing 免费搜索网页，无需 API 密钥。',
  }

  constructor(private readonly options: HtmlSearchOptions) {}

  available(): boolean { return true }

  search(request: WebSearchRequest, signal?: AbortSignal): Promise<WebSearchResult> {
    return searchHtml('Bing', ENDPOINT, request, signal, this.options, parseBingHtml)
  }
}
