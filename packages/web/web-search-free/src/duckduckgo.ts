/**
 * DuckDuckGo's keyless HTML search provider.
 * @module @deepseek-ai/dsh-web-search-free/duckduckgo
 */
import type { WebSearchProvider, WebSearchRequest, WebSearchResult, WebSearchSource } from '@deepseek-ai/dsh-web'
import { htmlAttribute, htmlText, searchHtml, webResultUrl } from './html.ts'
import type { HtmlSearchOptions } from './html.ts'

const ENDPOINT = 'https://html.duckduckgo.com/html/'

/** Parse DuckDuckGo HTML results into normalized sources. */
export function parseDuckDuckGoHtml(html: string): WebSearchSource[] {
  const anchors = [...html.matchAll(/<a\b([^>]*)>([\s\S]*?)<\/a>/gi)]
  const sources: WebSearchSource[] = []
  for (let index = 0; index < anchors.length; index++) {
    const anchor = anchors[index]
    if (anchor === undefined) continue
    const attributes = anchor[1] ?? ''
    if (!htmlAttribute(attributes, 'class')?.split(/\s+/).includes('result__a')) continue
    const url = webResultUrl(htmlAttribute(attributes, 'href') ?? '', ENDPOINT, true)
    const title = htmlText(anchor[2] ?? '')
    if (url === undefined || title === '') continue
    const nextTitle = anchors.slice(index + 1).find(candidate =>
      htmlAttribute(candidate[1] ?? '', 'class')?.split(/\s+/).includes('result__a'))
    const following = html.slice(anchor.index + anchor[0].length, nextTitle?.index ?? html.length)
    const snippetAnchor = following.match(/<a\b([^>]*)>([\s\S]*?)<\/a>/i)
    const snippet = snippetAnchor !== null && htmlAttribute(snippetAnchor[1] ?? '', 'class')?.split(/\s+/).some(value => value.startsWith('result__snippet'))
      ? htmlText(snippetAnchor[2] ?? '')
      : ''
    sources.push({ url, title, ...snippet === '' ? {} : { snippet } })
  }
  return sources
}

/** A free DuckDuckGo provider; searches send the query to DuckDuckGo's public HTML endpoint. */
export class DuckDuckGoProvider implements WebSearchProvider {
  readonly id = 'duckduckgo'
  readonly title = 'DuckDuckGo'
  /** DuckDuckGo's HTML endpoint needs no account and charges nothing per search. */
  readonly cost: NonNullable<WebSearchProvider['cost']> = 'free'
  readonly description: NonNullable<WebSearchProvider['description']> = {
    en: 'Free search through DuckDuckGo. No API key is required.',
    zh: '通过 DuckDuckGo 免费搜索网页，无需 API 密钥。',
  }

  constructor(private readonly options: HtmlSearchOptions) {}

  available(): boolean { return true }

  search(request: WebSearchRequest, signal?: AbortSignal): Promise<WebSearchResult> {
    return searchHtml('DuckDuckGo', ENDPOINT, request, signal, this.options, parseDuckDuckGoHtml)
  }
}
