/**
 * Unit coverage for the text-form tool-call lift, plus one integration test
 * proving a trailing text-form invocation dispatches through the real loop.
 */
import { describe, expect, it } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import { brandString } from '@deepseek-ai/dsh-brand'
import { createUserMessage, type ContentBlock, type ToolCallId } from '@deepseek-ai/dsh-llm'
import type { SessionId } from '@deepseek-ai/dsh-session'
import SessionStore from '@deepseek-ai/dsh-session-store'
import PersistedSessionDataService from '@deepseek-ai/dsh-session-data-persisted'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import LlmRuntime from '@deepseek-ai/dsh-llm'
import ToolRuntime from '@deepseek-ai/dsh-tools'
import * as NativeToolRegistry from '@deepseek-ai/dsh-tool-registry-native'
import { defineContentToolFixture } from '@deepseek-ai/dsh-tool-testkit'
import AgentRegistry from '@deepseek-ai/dsh-agent'
import AgentLoop from '@deepseek-ai/dsh-agent-loop'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import { createTestAgent } from '@deepseek-ai/dsh-agent-loop-testkit'
import { MockAdapter, textResponse } from './mock-adapter.ts'
import { liftTrailingTextToolCalls } from '../src/text-tool-calls.ts'

const LIFTED_ID = /^call_[0-9a-f]{32}$/u

describe('liftTrailingTextToolCalls', () => {
  it('lifts a well-formed trailing invocation and strips it from the text', () => {
    const text = [
      '结论如下。',
      '',
      '<tool_call>',
      '<function=ask_user_question>',
      '<parameter=questions>',
      JSON.stringify([{ id: 'a', question: 'q?' }]),
      '</parameter>',
      '</function>',
      '</tool_call>',
    ].join('\n')
    const result = liftTrailingTextToolCalls([{ type: 'text', text }])
    expect(result).toHaveLength(2)
    expect(result[0]?.type === 'text' && result[0].text).toBe('结论如下。')
    const call = result[1]
    if (call?.type !== 'tool-call') throw new Error('expected a tool-call block')
    expect(call.name).toBe('ask_user_question')
    expect(JSON.parse(call.arguments)).toEqual({ questions: [{ id: 'a', question: 'q?' }] })
    expect(LIFTED_ID.test(call.id)).toBe(true)
  })

  it('lifts when trailing whitespace follows the closing tag', () => {
    const result = liftTrailingTextToolCalls([
      { type: 'text', text: '说明\n\n<tool_call>\n<function=echo></function>\n</tool_call>\n\n  ' },
    ])
    expect(result).toHaveLength(2)
    expect(result[0]?.type === 'text' && result[0].text).toBe('说明')
    const call = result[1]
    if (call?.type !== 'tool-call') throw new Error('expected a tool-call block')
    expect(call.name).toBe('echo')
    expect(JSON.parse(call.arguments)).toEqual({})
  })

  it('drops the text block when only the invocation remains', () => {
    const result = liftTrailingTextToolCalls([
      { type: 'text', text: '<tool_call>\n<function=echo><parameter=message>hi</parameter>\n</function>\n</tool_call>' },
    ])
    expect(result).toHaveLength(1)
    const call = result[0]
    if (call?.type !== 'tool-call') throw new Error('expected a tool-call block')
    expect(call.name).toBe('echo')
    expect(JSON.parse(call.arguments)).toEqual({ message: 'hi' })
  })

  it('lifts consecutive trailing blocks in order with unique ids', () => {
    const text = [
      '<tool_call>\n<function=a></function>\n</tool_call>',
      '',
      '<tool_call>\n<function=b><parameter=x>1</parameter>\n</function>\n</tool_call>',
    ].join('\n')
    const result = liftTrailingTextToolCalls([{ type: 'text', text }])
    expect(result).toHaveLength(2)
    const first = result[0]
    const second = result[1]
    if (first?.type !== 'tool-call' || second?.type !== 'tool-call') throw new Error('expected tool-call blocks')
    expect(first.name).toBe('a')
    expect(second.name).toBe('b')
    expect(first.id).not.toBe(second.id)
    expect(JSON.parse(second.arguments)).toEqual({ x: 1 })
  })

  it('parses multiple parameters into one argument object', () => {
    const result = liftTrailingTextToolCalls([
      { type: 'text', text: '<tool_call>\n<function=ask_user_question>\n<parameter=question>确认？</parameter>\n<parameter=header>选择</parameter>\n</function>\n</tool_call>' },
    ])
    expect(result).toHaveLength(1)
    const call = result[0]
    if (call?.type !== 'tool-call') throw new Error('expected a tool-call block')
    expect(JSON.parse(call.arguments)).toEqual({ question: '确认？', header: '选择' })
  })

  it('falls back to the raw string for non-JSON parameter values', () => {
    const result = liftTrailingTextToolCalls([
      { type: 'text', text: '<tool_call>\n<function=echo><parameter=message>not [ json</parameter>\n</function>\n</tool_call>' },
    ])
    expect(result).toHaveLength(1)
    const call = result[0]
    if (call?.type !== 'tool-call') throw new Error('expected a tool-call block')
    expect(JSON.parse(call.arguments)).toEqual({ message: 'not [ json' })
  })

  it('keeps a mid-text mention unchanged', () => {
    const blocks: ContentBlock[] = [{ type: 'text', text: '示例：\n\n<tool_call>\n<function=echo></function>\n</tool_call>\n\n如上。' }]
    expect(liftTrailingTextToolCalls(blocks)).toEqual(blocks)
  })

  it('keeps a fenced example ending with a code fence unchanged', () => {
    const blocks: ContentBlock[] = [{ type: 'text', text: '格式：\n\n```\n<tool_call>\n<function=echo></function>\n</tool_call>\n```' }]
    expect(liftTrailingTextToolCalls(blocks)).toEqual(blocks)
  })

  it('lifts only the trailing run when prose separates two blocks', () => {
    const result = liftTrailingTextToolCalls([
      { type: 'text', text: '<tool_call>\n<function=a></function>\n</tool_call> 中间说明 <tool_call>\n<function=b></function>\n</tool_call>' },
    ])
    expect(result).toHaveLength(2)
    expect(result[0]?.type === 'text' && result[0].text).toBe('<tool_call>\n<function=a></function>\n</tool_call> 中间说明')
    const call = result[1]
    if (call?.type !== 'tool-call') throw new Error('expected a tool-call block')
    expect(call.name).toBe('b')
  })

  it('leaves messages with structured tool calls unchanged', () => {
    const blocks: ContentBlock[] = [
      { type: 'text', text: '好的' },
      { type: 'tool-call', id: brandString<ToolCallId>('call_existing'), name: 'echo', arguments: '{}' },
    ]
    expect(liftTrailingTextToolCalls(blocks)).toEqual(blocks)
  })

  it('leaves messages without text blocks unchanged', () => {
    const blocks: ContentBlock[] = [{ type: 'tool-call', id: brandString<ToolCallId>('call_existing'), name: 'echo', arguments: '{}' }]
    expect(liftTrailingTextToolCalls(blocks)).toEqual(blocks)
    expect(liftTrailingTextToolCalls([])).toEqual([])
  })
})

describe('text-form tool-call dispatch integration', () => {
  it('dispatches a trailing text-form invocation through the loop', async () => {
    const ctx = new Context()
    await ctx.plugin(LlmRuntime)
    await ctx.plugin(SessionStore)
    await ctx.plugin(PersistedSessionDataService)
    await ctx.plugin(SessionProjectionRegistry)
    await ctx.plugin(SystemPrompt, { personaPrefix: '' })
    await ctx.plugin(ToolRuntime)
    await ctx.plugin(NativeToolRegistry)
    await ctx.plugin(AgentRegistry)
    await ctx.plugin(AgentLoop)
    const adapter = new MockAdapter([
      textResponse(['思考中。', '', '<tool_call>', '<function=echo>', '<parameter=message>', 'hello', '</parameter>', '</function>', '</tool_call>'].join('\n')),
      textResponse('done'),
    ])
    ctx.llm.registerAdapter(['mock'], adapter)
    const calls: { message: string }[] = []
    ctx.tools.register(defineContentToolFixture({
      name: 'echo',
      description: 'echo a message',
      parameters: { message: { type: 'string', required: true } },
      async execute(args) {
        calls.push(args)
        return [{ type: 'text', text: `echo:${args.message}` }]
      },
    }))
    const agent = await createTestAgent(ctx, brandString<SessionId>('a1'), { provider: 'mock', model: 'mock' })
    agent.followup(createUserMessage({ content: [{ type: 'text', text: 'go' }], source: { kind: 'user' } }))
    await new Promise<void>((resolve) => {
      const dispose = ctx.on('agent/status', ({ agent: subject, status }) => {
        if (subject === agent && status === 'idle') { dispose(); resolve() }
      })
    })

    expect(calls).toEqual([{ message: 'hello' }])
    const events = agent.session.snapshotEvents()
    const toolResults = events.filter(event => event.type === 'tool/result')
    expect(toolResults).toHaveLength(1)
    expect(toolResults[0]?.type === 'tool/result' && toolResults[0].data.error === undefined).toBe(true)
    const assistantMessages = events.filter(event => event.type === 'assistant/message')
    expect(assistantMessages.length).toBeGreaterThan(0)
    const first = assistantMessages[0]
    const firstContent = first?.type === 'assistant/message' ? first.data.message.content : []
    expect(firstContent.some(block => block.type === 'tool-call' && block.name === 'echo')).toBe(true)
    const allText: string[] = []
    for (const event of events) {
      if (event.type !== 'assistant/message') continue
      for (const block of event.data.message.content) {
        if (block.type === 'text') allText.push(block.text)
      }
    }
    expect(allText.some(text => text.includes('<tool_call>'))).toBe(false)
    expect(allText).toContain('思考中。')
  })
})
