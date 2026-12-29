/**
 * Model-facing `web_search` and `web_fetch` tools over `ctx.web`. This package owns schemas,
 * validation, prompt guidance, limits, and presentation, never concrete providers. Enablement
 * controls tool registration; an enabled tool remains visible when its provider is unavailable
 * and fails with a structured error at execution time. An Agent sees `web_search` or `web_fetch`
 * only while `ctx.web.searchReady()` or `ctx.web.fetchReady()` reports that the selected provider
 * can authenticate for the Agent's chat route; the plugin checks again when the route, a
 * credential, or the registered Web providers change.
 * @module @deepseek-ai/dsh-tool-web
 */

import type { Context } from '@deepseek-ai/cordis'
import type { AgentToolRegistry } from '@deepseek-ai/dsh-tools/pipeline'
import type { } from '@deepseek-ai/dsh-tools'
import type { ToolExecution } from '@deepseek-ai/dsh-tools'
import z from '@deepseek-ai/schemastery'
import type { } from '@deepseek-ai/dsh-web'
import type { WebSearchCost } from '@deepseek-ai/dsh-web'
import { applyWebSearchTool, WEB_SEARCH_MAX_QUERIES, WEB_SEARCH_MAX_RESULTS, WEB_SEARCH_SUMMARY_MAX_CHARS } from './search.ts'
import { applyWebFetchTool } from './fetch.ts'

export { WEB_SEARCH_MAX_QUERIES, WEB_SEARCH_MAX_RESULTS, applyWebSearchTool, formatSearchOutput, presentSearchCall, presentSearchResult, searchMetaFromValue, searchMetaFromResult } from './search.ts'
export type { WebSearchMeta } from './search.ts'
export { applyWebFetchTool, formatFetchOutput, parseFetchArgs, presentFetchCall, presentFetchResult, fetchMetaFromValue, fetchMetaFromResult } from './fetch.ts'
export type { WebFetchMeta } from './fetch.ts'

/** Cordis plugin name used by loader diagnostics. */
export const name = 'tool-web'

/** Services required by the web tool suite. */
export const inject = ['tools', 'web', 'systemPrompt', 'agents']

/** Default cooperative tool-call timeout budget (ms) for the web tools. */
export const DEFAULT_WEB_TOOL_TIMEOUT_MS = 30_000

/**
 * Default cap on one `web_fetch` output and on source characters converted
 * synchronously. This leaves headroom above the local provider's default
 * 100,000-character body cap while bounding custom providers and rendered output.
 */
export const DEFAULT_FETCH_MAX_OUTPUT_CHARS = 200_000

/** Plugin config: which web tools to register, search bounds, per-tool budgets, and the fetch output cap. */
export interface Config {
  /** Register `web_search`. Defaults to true. */
  search?: boolean
  /** Register `web_fetch`. Defaults to true. */
  fetch?: boolean
  /** Upper bound on sources returned by one `web_search` call. Defaults to 10. */
  searchMaxResults?: number
  /** Upper bound on queries accepted by one `web_search` call. Defaults to 10. */
  searchMaxQueries?: number
  /** Cap on each source summary in `web_search` output, in characters. Defaults to 800. */
  searchSummaryMaxChars?: number
  /** Cooperative timeout budget (ms) for `web_fetch`. Defaults to 30000. */
  fetchTimeoutMs?: number
  /** Cooperative timeout budget (ms) for `web_search`. Defaults to 30000. */
  searchTimeoutMs?: number
  /** Cap on source characters converted and complete `web_fetch` output characters. Defaults to 200000. */
  fetchMaxOutputChars?: number
  /** Ask the user to confirm each `web_search`/`web_fetch` call before it dispatches, so an
   *  external API call (and its token cost) happens only with explicit permission. Defaults to true. */
  requireApproval?: boolean
}

export const Config: z<Config> = z.object({
  search: z.boolean().default(true),
  fetch: z.boolean().default(true),
  searchMaxResults: z.number().default(WEB_SEARCH_MAX_RESULTS),
  searchMaxQueries: z.number().default(WEB_SEARCH_MAX_QUERIES),
  searchSummaryMaxChars: z.number().default(WEB_SEARCH_SUMMARY_MAX_CHARS),
  fetchTimeoutMs: z.number().default(DEFAULT_WEB_TOOL_TIMEOUT_MS),
  searchTimeoutMs: z.number().default(DEFAULT_WEB_TOOL_TIMEOUT_MS),
  fetchMaxOutputChars: z.number().default(DEFAULT_FETCH_MAX_OUTPUT_CHARS),
  requireApproval: z.boolean().default(true),
})

/** Complete config after schemastery applies every field default. */
type ResolvedConfig = Required<Config>

/**
 * Whether one pre-execute execution is an external-API call the approval gate must
 * intercept. An execution without a calling Agent has no one to route an approval
 * request through, so the gate lets it pass and the tool body's canonical
 * `TOOL_CONTEXT_UNAVAILABLE` error reports it instead.
 * @param exec - the execution the pipeline is about to dispatch.
 * @returns true when the call carries the Agent an approval request needs.
 */
function isGatedCall(exec: ToolExecution): boolean {
  return exec.agent !== undefined
}

/**
 * The engine name one confirmation prompt shows: the provider's display name, or its id when it
 * declares none, plus its declared cost when it declares one.
 * @param ctx - context whose `web` seam selects the provider.
 * @param llmProvider - the provider route id of the model request the search serves, when known.
 * @returns undefined when the seam cannot select a provider; the prompt then names no engine.
 */
function engineLabel(ctx: Context, llmProvider: string | undefined): {
  readonly name: string
  readonly cost: WebSearchCost | undefined
} | undefined {
  const info = ctx.web.searchProviderInfo(llmProvider)
  if (info === undefined) return undefined
  return { name: info.title ?? info.id, cost: info.cost }
}

/** Configured count, timeout, and character caps must be positive integers. */
function assertPositiveInteger(name: string, value: number): void {
  if (!Number.isInteger(value) || value < 1) {
    throw new Error(`tool-web: ${name} must be a positive integer`)
  }
}

/**
 * Register the enabled web tools. `search`/`fetch` default to true; a product
 * that wants only one disables the other in config. Each tool's cooperative
 * timeout budget (`fetchTimeoutMs`/`searchTimeoutMs`, default 30000) is resolved
 * here and attached to the tool as `ToolDefinition.timeoutMs` for
 * `@deepseek-ai/dsh-tool-call-timeout-policy` to enforce. The tools' disposers are
 * fiber-scoped (the effect-based registries clean up on dispose), so no manual
 * teardown is needed.
 */
export function apply(ctx: Context, config: Config): void {
  // schemastery (Config) has already filled every defaulted field.
  const resolved = config as ResolvedConfig
  assertPositiveInteger('searchMaxResults', resolved.searchMaxResults)
  assertPositiveInteger('searchMaxQueries', resolved.searchMaxQueries)
  assertPositiveInteger('searchSummaryMaxChars', resolved.searchSummaryMaxChars)
  assertPositiveInteger('fetchTimeoutMs', resolved.fetchTimeoutMs)
  assertPositiveInteger('searchTimeoutMs', resolved.searchTimeoutMs)
  assertPositiveInteger('fetchMaxOutputChars', resolved.fetchMaxOutputChars)
  // Search registers first so the declared tool order stays search, then fetch.
  let fetchTools: AgentToolRegistry | undefined
  if (resolved.search) {
    applyWebSearchTool(
      ctx, resolved.searchMaxResults, resolved.searchMaxQueries, resolved.searchSummaryMaxChars, resolved.searchTimeoutMs,
      scope => fetchTools?.get('web_fetch', scope) !== undefined,
    )
  }
  if (resolved.fetch) fetchTools = applyWebFetchTool(ctx, resolved.fetchTimeoutMs, resolved.fetchMaxOutputChars)
  if (resolved.requireApproval) {
    // Gate every external-API tool call behind an explicit user confirmation: the
    // `tools/pre-execute` waterfall turns `ask` into an approval request, and only an
    // `allowed-once` outcome lets the call dispatch, so a rejected or unavailable
    // approval never spends the external API call or its tokens.
    ctx.on('tools/pre-execute', async (exec, next) => {
      if (exec.name !== 'web_search' && exec.name !== 'web_fetch') return next()
      if (!isGatedCall(exec)) return next()
      // `ToolExecutionInput.arguments` is `unknown` at the seam; narrow it here so a
      // malformed argument object can never break the approval prompt itself.
      const args: { url?: unknown; queries?: unknown } = typeof exec.arguments === 'object' && exec.arguments !== null
        ? exec.arguments
        : {}
      const target = exec.name === 'web_fetch'
        ? typeof args.url === 'string' ? args.url : ''
        : Array.isArray(args.queries) ? (args.queries as readonly unknown[]).join('; ') : ''
      const detail = target === '' ? '' : ` (${target})`
      // A search names the engine that will answer and whether it is free or charged, so the
      // user can weigh the call before approving it. A fetch has one engine: its provider.
      const engine = exec.name === 'web_search'
        ? engineLabel(ctx, exec.agent?.session.requestContext()?.provider)
        : undefined
      return {
        kind: 'ask',
        reason: `web tool "${exec.name}" calls an external API${detail}${engine === undefined ? '' : ` through ${engine.name}`}; approval required before dispatch`,
        displayReason: {
          en: engine === undefined
            ? `Allow ${exec.name} to call the external API${detail}? This may incur token costs.`
            : `Allow ${exec.name} to search through ${engine.name}${engine.cost === undefined ? '' : engine.cost === 'free' ? ' (free)' : ' (charged)'}?${detail} This may incur token costs.`,
          zh: engine === undefined
            ? `允许 ${exec.name} 调用外部 API${detail} 吗？可能产生 token 费用。`
            : `允许 ${exec.name} 通过${engine.name}${engine.cost === undefined ? '' : engine.cost === 'free' ? '（免费搜索引擎）' : '（收费搜索引擎）'}进行搜索吗？${detail}可能产生 token 费用。`,
        },
      }
    })
  }
}
