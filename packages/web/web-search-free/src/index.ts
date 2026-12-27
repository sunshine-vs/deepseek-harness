/**
 * The `@deepseek-ai/dsh-web-search-free` plugin: registers the keyless
 * DuckDuckGo and Bing search providers with the `ctx.web` capability seam.
 * It contributes to the registry without owning the service.
 *
 * Both providers are keyless — no API key or account is required — so
 * `available()` answers true unconditionally and `web_search` is offered as soon
 * as this plugin loads. Which engine answers a search is the `ctx.web`
 * `searchProvider` selection (Settings > Web search, or `DSH_WEB_SEARCH_PROVIDER`);
 * the base composition pins `duckduckgo`, so DuckDuckGo answers by default and
 * both engines stay selectable.
 *
 * @module @deepseek-ai/dsh-web-search-free
 */
import type { Context } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import type {} from '@deepseek-ai/dsh-web'
import { BingProvider } from './bing.ts'
import { DuckDuckGoProvider } from './duckduckgo.ts'
import type { HtmlSearchOptions } from './html.ts'

/** Default `User-Agent`: a plain browser string the engines serve HTML to. */
const DEFAULT_USER_AGENT = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36'

const MAX_NODE_TIMER_DELAY_MS = 2_147_483_647

/** Cordis plugin name used by loader diagnostics. */
export const name = 'web-search-free'

/** The web seam these providers register into. */
export const inject = ['web']

/** Plugin config: the transport bounds both providers share (all defaulted). */
export interface Config {
  /** Per-search timeout in milliseconds, within Node's timer range. */
  timeoutMs?: number
  /** Cap on one search response's decoded bytes. */
  maxResponseBytes?: number
  /** User-Agent sent to the search engines. */
  userAgent?: string
}

export const Config: z<Config> = z.object({
  timeoutMs: z.number().default(30_000),
  maxResponseBytes: z.number().default(2_000_000),
  userAgent: z.string().default(DEFAULT_USER_AGENT),
})

/** Complete config after schemastery applies every field default. */
type ResolvedConfig = Required<Config>

/** A timeout must be a positive finite number within Node's timer range. */
function assertTimeoutMs(value: number): void {
  if (!Number.isFinite(value) || value <= 0) {
    throw new Error('web-search-free: timeoutMs must be a positive finite number')
  }
  if (value > MAX_NODE_TIMER_DELAY_MS) {
    throw new Error(`web-search-free: timeoutMs must be no greater than ${MAX_NODE_TIMER_DELAY_MS}`)
  }
}

/** The response byte cap must be a positive integer. */
function assertPositiveInteger(name: string, value: number): void {
  if (!Number.isInteger(value) || value <= 0) {
    throw new Error(`web-search-free: ${name} must be a positive integer`)
  }
}

/**
 * Register the keyless DuckDuckGo and Bing search providers with `ctx.web`.
 * Each registration is an effect that unregisters with the calling fiber.
 *
 * @param ctx - context whose `web` service receives the registrations.
 * @param config - transport bounds for both providers; see {@link Config}.
 */
export function apply(ctx: Context, config: Config): void {
  // schemastery (Config) has already filled every defaulted field.
  const resolved = config as ResolvedConfig
  assertTimeoutMs(resolved.timeoutMs)
  assertPositiveInteger('maxResponseBytes', resolved.maxResponseBytes)
  const options: HtmlSearchOptions = {
    timeoutMs: resolved.timeoutMs,
    maxResponseBytes: resolved.maxResponseBytes,
    userAgent: resolved.userAgent,
  }
  ctx.web.registerSearchProvider(new DuckDuckGoProvider(options))
  ctx.web.registerSearchProvider(new BingProvider(options))
}
