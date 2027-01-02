/**
 * Lifts trailing text-form tool calls into structured `tool-call` blocks.
 *
 * Models without a native tool-call protocol sometimes write invocations as
 * literal text — for example, Qwen-style `<tool_call>` XML. Without lifting,
 * the agent loop filters the finished message for `tool-call` blocks, finds
 * none, and ends the turn as completed: the invocation silently degrades to
 * prose the GUI renders as markdown. This module parses well-formed trailing
 * invocations and rewrites them into real tool-call blocks so the existing
 * dispatch path owns them — including UNKNOWN_TOOL self-healing for names
 * outside the directly callable surface.
 *
 * Conservative rules:
 * - Messages that already carry structured tool-call blocks stay unchanged.
 * - Only trailing invocations lift: nothing but whitespace may follow the
 *   last lifted block, so explanatory mentions and fenced examples stay text.
 * - Parameter values parse as JSON when possible and fall back to the raw
 *   string otherwise.
 * @module dsh-agent-loop/text-tool-calls
 */

import { randomUUID } from 'node:crypto'
import { ToolCallId, type ContentBlock, type ToolCallBlock } from '@deepseek-ai/dsh-llm'

const TOOL_CALL_CLOSE = '</tool_call>'
const TOOL_CALL_BLOCK = /<tool_call>\s*([\s\S]*?)\s*<\/tool_call>/g
const FUNCTION_SECTION = /<function=\s*([^>\s]+)\s*>([\s\S]*?)<\/function>/g
const PARAMETER_VALUE = /<parameter=\s*([^>\s]+)\s*>([\s\S]*?)<\/parameter>/g

/** One invocation recovered from text: a tool name and its JSON arguments string. */
interface TextFormToolCall {
  /** The tool name the invocation addresses. */
  readonly name: string
  /** The JSON-encoded argument object, exactly as dispatch expects. */
  readonly arguments: string
}

/** Parse one `<parameter=name>value</parameter>` stream into an argument object. */
function parseParameterValues(body: string): Record<string, unknown> {
  const args: Record<string, unknown> = {}
  for (const match of body.matchAll(PARAMETER_VALUE)) {
    const name = match[1] ?? ''
    const raw = (match[2] ?? '').trim()
    try {
      args[name] = JSON.parse(raw)
    } catch {
      args[name] = raw
    }
  }
  return args
}

/** Parse every `<function=name>...</function>` section of one tool-call block. */
function parseToolCallBlock(inner: string): TextFormToolCall[] {
  const calls: TextFormToolCall[] = []
  for (const match of inner.matchAll(FUNCTION_SECTION)) {
    const name = match[1] ?? ''
    if (name === '') continue
    calls.push({ name, arguments: JSON.stringify(parseParameterValues(match[2] ?? '')) })
  }
  return calls
}

/** Well-formed `<tool_call>` block matches within a text, in source order. */
interface ToolCallMatch {
  /** Index of the opening tag. */
  readonly start: number
  /** Index just past the closing tag. */
  readonly end: number
  /** The block body between the tags. */
  readonly inner: string
}

function matchToolCallBlocks(text: string): ToolCallMatch[] {
  const matches: ToolCallMatch[] = []
  for (const match of text.matchAll(TOOL_CALL_BLOCK)) {
    const start = match.index ?? 0
    matches.push({ start, end: start + match[0].length, inner: match[1] ?? '' })
  }
  return matches
}

/**
 * Rewrite trailing text-form tool calls into structured `tool-call` blocks.
 *
 * Lifts only when the message carries no structured tool-call blocks and its
 * last text block ends with a well-formed `<tool_call>` invocation after
 * trailing-whitespace trimming. Lifted spans leave the text (the block is
 * dropped when nothing remains); new tool-call blocks are appended so the
 * agent loop's existing filter dispatches them.
 * @param blocks - the finished assistant message content.
 * @returns the content with lifted blocks appended; the same blocks when no
 *   trailing invocation qualifies.
 */
export function liftTrailingTextToolCalls(blocks: readonly ContentBlock[]): ContentBlock[] {
  if (blocks.some(block => block.type === 'tool-call')) return [...blocks]
  let textIndex = -1
  for (let i = blocks.length - 1; i >= 0; i -= 1) {
    if (blocks[i]?.type === 'text') {
      textIndex = i
      break
    }
  }
  if (textIndex < 0) return [...blocks]
  const last = blocks[textIndex]
  if (last === undefined || last.type !== 'text') return [...blocks]
  const text = last.text
  const trimmed = text.trimEnd()
  if (!trimmed.endsWith(TOOL_CALL_CLOSE)) return [...blocks]

  const matched = matchToolCallBlocks(trimmed)
  const lastMatch = matched[matched.length - 1]
  if (matched.length === 0 || lastMatch === undefined || lastMatch.end !== trimmed.length) {
    return [...blocks]
  }

  let regionStart = lastMatch.start
  for (let i = matched.length - 2; i >= 0; i -= 1) {
    const previous = matched[i]
    const current = matched[i + 1]
    if (previous === undefined || current === undefined) break
    if (trimmed.slice(previous.end, current.start).trim() !== '') break
    regionStart = previous.start
  }

  const calls: TextFormToolCall[] = []
  for (const match of matchToolCallBlocks(trimmed.slice(regionStart))) {
    calls.push(...parseToolCallBlock(match.inner))
  }
  if (calls.length === 0) return [...blocks]

  const prefix = text.slice(0, regionStart).trimEnd()
  const lifted: ToolCallBlock[] = calls.map(call => ({
    type: 'tool-call',
    id: ToolCallId(`call_${randomUUID().replace(/-/gu, '')}`),
    name: call.name,
    arguments: call.arguments,
  }))
  const next: ContentBlock[] = blocks.slice(0, textIndex)
  if (prefix.length > 0) next.push({ type: 'text', text: prefix })
  return [...next, ...lifted]
}
