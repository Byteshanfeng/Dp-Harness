/** Session-bound requests retain edited drafts and reject stale polling responses. */
import { expect, it } from 'vitest'
import { z } from 'zod'
import { createFace } from '../../../local-plugins/dsh-webpage-package/client/face.js'

const config = { maxURLs: 50, maxImportBytes: 1048576, pollIntervalMs: 10000 }
const snapshot = (maxURLs = 50) => ({ tasks: [], maxURLs, maxImportBytes: 1048576 })
const localActions = { pickDirectory: async () => null, open: () => {} }

it('preserves a newer draft when submission completes and ignores polling begun before that mutation', async () => {
  const oldRead = Promise.withResolvers<Response>(), submitted = Promise.withResolvers<Response>()
  const face = createFace('source-session', config, {
    ...localActions,
    fetch: (_url: string, init: RequestInit) => init.method === 'POST' ? submitted.promise : oldRead.promise,
  })
  const detach = face.attach()
  try {
    face.edit('text', 'https://example.org/one')
    const start = face.start()
    face.edit('text', 'https://example.org/two')
    submitted.resolve(Response.json(snapshot(10)))
    await start
    expect(face.hooks.queue.getSnapshot().text).toBe('https://example.org/two')
    const refresh = face.refresh()
    oldRead.resolve(Response.json(snapshot(99)))
    await refresh
    expect(face.hooks.queue.getSnapshot().maxURLs).toBe(10)
  } finally {
    oldRead.resolve(Response.json(snapshot())); submitted.resolve(Response.json(snapshot()))
    detach(); await face.dispose()
  }
})

it('retries an unknown submission outcome with the same id and a session-specific route', async () => {
  const requests: { url: string; body: { requestId: string } }[] = []
  const face = createFace('session-one', config, {
    ...localActions,
    async fetch(url: string, init: RequestInit) {
      if (init.method !== 'POST') return Response.json(snapshot())
      if (typeof init.body !== 'string') throw new Error('Expected JSON request text')
      requests.push({ url, body: z.object({ requestId: z.string() }).parse(JSON.parse(init.body)) })
      if (requests.length === 1) throw new Error('Connection ended before acknowledgement')
      return Response.json(snapshot())
    },
  })
  try {
    face.edit('text', 'https://example.org/one')
    await face.start()
    expect(face.hooks.queue.getSnapshot().error).toBe('OPERATION_FAILED')
    await face.start()
    expect(requests).toHaveLength(2)
    expect(requests[0]!.url).toContain('session=session-one')
    expect(requests[1]!.body.requestId).toBe(requests[0]!.body.requestId)
    expect(face.hooks.queue.getSnapshot().text).toBe('')
  } finally { await face.dispose() }
})

it('retains the task list on an unchanged poll and drops the old validator after a mutation', async () => {
  const headers: (string | null)[] = []
  const face = createFace('source', config, {
    ...localActions,
    async fetch(_url, init) {
      const tag = new Headers(init.headers).get('if-none-match')
      if (init.method === 'POST') return Response.json(snapshot(12))
      headers.push(tag)
      return tag ? new Response(null, { status: 304 }) : Response.json(snapshot(30), { headers: { etag: '"queue"' } })
    },
  })
  try {
    await face.refresh()
    const first = face.hooks.queue.getSnapshot().tasks
    await face.refresh()
    expect(face.hooks.queue.getSnapshot().tasks).toBe(first)
    expect(face.hooks.queue.getSnapshot().error).toBe('')
    await face.action('clear')
    expect(face.hooks.queue.getSnapshot().maxURLs).toBe(12)
    await face.refresh()
    expect(headers).toEqual([null, '"queue"', null])
    expect(face.hooks.queue.getSnapshot().maxURLs).toBe(30)
  } finally { await face.dispose() }
})
