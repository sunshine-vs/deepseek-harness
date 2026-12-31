/**
 * The Host list projection follows the Workspace registry's deletion announcement:
 * a Session the registry permanently deleted loses its list row even when it was
 * never live in this process (a cold Session the disposal listener never sees),
 * and a live Session's row still goes with its disposal.
 */

import { afterEach, describe, expect, it } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import { createLiveSession } from '@deepseek-ai/dsh-agent-loop-testkit'
import { brandString } from '@deepseek-ai/dsh-brand'
import { SESSION_FORMAT_VERSION, type Session, type SessionHeader, type SessionId } from '@deepseek-ai/dsh-session'
import SessionStore from '@deepseek-ai/dsh-session-store'
import PersistedSessionDataService from '@deepseek-ai/dsh-session-data-persisted'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import AgentRegistry from '@deepseek-ai/dsh-agent'
import TypertRegistry from '@deepseek-ai/dsh-typert-registry'
// Side-effect type import: the `workspace/session-deleted` event declaration.
import type {} from '@deepseek-ai/dsh-workspace'
import { createSessionTestController, createServiceBackedSession, mountTestPersistence, storeSession } from './test-remote.ts'

const owned = new Set<Context>()
afterEach(async () => {
  await Promise.all([...owned].map(ctx => ctx.fiber.dispose()))
  owned.clear()
})

async function mounted(): Promise<Context> {
  const ctx = new Context()
  owned.add(ctx)
  await ctx.plugin(TypertRegistry)
  await ctx.plugin(SessionStore)
  await ctx.plugin(PersistedSessionDataService)
  await ctx.plugin(SessionProjectionRegistry)
  await ctx.plugin(AgentRegistry)
  await mountTestPersistence(ctx)
  await createSessionTestController(ctx, { defaultModelSelection: () => ({ provider: 'p', model: 'm' }), cwd: '/tmp' })
  return ctx
}

const headerOf = (id: SessionId): SessionHeader =>
  ({ version: SESSION_FORMAT_VERSION, id, createdAt: 1000, isSeeded: false, cwd: '/proj' })

describe('SessionController deletion announcements', () => {
  it('announces a removal for a cold Session the registry deleted', async () => {
    const ctx = await mounted()
    const id = brandString<SessionId>('cold-deleted')
    await storeSession(ctx, headerOf(id))
    const removed: SessionId[] = []
    ctx.on('api-session/removed', (removedId) => { removed.push(removedId) })
    await ctx.parallel('workspace/session-deleted', { sessionIds: [id] })
    expect(removed).toEqual([id])
  })

  it('announces a removal for a live Session too', async () => {
    const ctx = await mounted()
    const id = brandString<SessionId>('live-announced')
    await createServiceBackedSession(ctx, id)
    const removed: SessionId[] = []
    ctx.on('api-session/removed', (removedId) => { removed.push(removedId) })
    await ctx.parallel('workspace/session-deleted', { sessionIds: [id] })
    expect(removed).toEqual([id])
  })

  it('still announces the removal of a live Session disposed in this process', async () => {
    const ctx = await mounted()
    const id = brandString<SessionId>('live-disposed')
    let session: Session | undefined
    const owner = await ctx.plugin(Object.assign(async (inner: Context) => {
      session = await createLiveSession(inner, { id })
    }, { inject: ['sessions'] }))
    if (session === undefined) throw new Error('session was not created')
    const removed: SessionId[] = []
    ctx.on('api-session/removed', (removedId) => { removed.push(removedId) })
    await owner.dispose()
    expect(removed).toEqual([id])
  })
})
