/** Worker progress restores through the standard Session projection lifecycle. */
import { Context } from '@deepseek-ai/cordis'
import SessionStore, { SessionLogOffset } from '@deepseek-ai/dsh-session'
import type { SessionEvent } from '@deepseek-ai/dsh-session'
import ProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import { ToolCallId } from '@deepseek-ai/dsh-llm/brand'
import { createToolResultMessage } from '@deepseek-ai/dsh-llm'
import { expect, it, onTestFinished } from 'vitest'
import { progressDefinition } from '../../../local-plugins/dsh-webpage-package/progress.mjs'
import { ownQueueLifetime } from '../../../local-plugins/dsh-webpage-package/lifetime.mjs'

it('restores pending completion from a checkpoint and its suffix exactly like full replay', async () => {
  const ctx = new Context()
  const sessions = ctx.plugin(SessionStore)
  onTestFinished(() => sessions.dispose())
  await sessions
  const registry = ctx.plugin(ProjectionRegistry)
  onTestFinished(() => registry.dispose())
  await registry
  const handle = await ctx.sessionProjections.register(progressDefinition)
  const session = ctx.sessions.create()
  const callId = ToolCallId('webpage-completion')
  const prefix = [session.append('tool/call', {
    turn: 1, step: 1, callId, name: 'webpage_package_complete', arguments: '{"folder":"/output/package"}',
  })]
  const checkpoint = ctx.sessionProjections.checkpoint(session)
  const files = { folder: '/output/package', html: '/output/package/index.html', markdown: '/output/package/中文介绍.md', zip: '/output/package.zip' }
  const suffix = [
    session.append('tool/result', { turn: 1, step: 1,
      message: createToolResultMessage({ callId, content: [{ type: 'text', text: JSON.stringify(files) }], isError: false }),
    }, { surfaceOp: 'append' }),
    session.append('turn/end', { turn: 1, reason: { kind: 'completed' } }),
  ]
  const restore = (rows: Parameters<typeof ctx.sessionProjections.restore>[0], events: readonly SessionEvent[], base: number) =>
    ctx.sessionProjections.restore(rows, events, SessionLogOffset(base), session.header, SessionLogOffset(0))
  const full = restore({}, [...prefix, ...suffix], 0)
  const resumed = restore(checkpoint, suffix, suffix[0]!.seq)
  expect(resumed).toEqual(full)
  expect(handle.stateOf(session)).toMatchObject({ ended: 'completed', files })
  expect(ctx.sessionProjections.snapshot(session).values).not.toHaveProperty('webpagePackageWorker')
  const stale = { webpagePackageWorker: { ...checkpoint.webpagePackageWorker!, ver: 0 } }
  expect(restore(stale, [...prefix, ...suffix], 0)).toEqual(full)
  await handle.dispose()
  expect(ctx.sessionProjections.checkpoint(session).webpagePackageWorker).toEqual(full.checkpoint.webpagePackageWorker)
})

it('tracks the preparation helper through fetching and translation', async () => {
  const ctx = new Context()
  const sessions = ctx.plugin(SessionStore)
  onTestFinished(() => sessions.dispose())
  await sessions
  const registry = ctx.plugin(ProjectionRegistry)
  onTestFinished(() => registry.dispose())
  await registry
  const handle = await ctx.sessionProjections.register(progressDefinition)
  onTestFinished(() => handle.dispose())
  const session = ctx.sessions.create()
  const callId = ToolCallId('prepare')
  session.append('tool/call', { turn: 1, step: 1, callId, name: 'bash', arguments: '{"command":"python prepare_page.py example"}' })
  expect(handle.stateOf(session).stage).toBe('fetching')
  session.append('tool/result', { turn: 1, step: 1, message: createToolResultMessage({ callId, content: [{ type: 'text', text: '{}' }], isError: false }) }, { surfaceOp: 'append' })
  expect(handle.stateOf(session).stage).toBe('translating')
})

it('keeps storage open while accepted requests and worker settlement drain on plugin unload', async () => {
  const gate = Promise.withResolvers<undefined>(), request = Promise.withResolvers<undefined>()
  const settling = Promise.withResolvers<undefined>(), finish = Promise.withResolvers<undefined>()
  const order: string[] = []
  const ctx = new Context()
  const plugin = ctx.plugin({
    apply(owner: Context) {
      ownQueueLifetime(owner,
        owner.effect(() => async () => { order.push('storage closed') }, 'test: domain'),
        { dispose: async () => { settling.resolve(undefined); await finish.promise; order.push('worker result saved') } },
        () => () => { order.push('route removed') },
        async () => { gate.resolve(undefined); await request.promise; order.push('request finished') },
      )
    },
  })
  onTestFinished(async () => { request.resolve(undefined); finish.resolve(undefined); await plugin.dispose() })
  await plugin
  const disposed = plugin.dispose()
  await gate.promise
  expect(order).toEqual([])
  request.resolve(undefined)
  await settling.promise
  expect(order).toEqual(['request finished', 'route removed'])
  finish.resolve(undefined)
  await disposed
  expect(order).toEqual(['request finished', 'route removed', 'worker result saved', 'storage closed'])
})
