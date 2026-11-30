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

it('appends imported links to the current draft while an earlier task is running', async () => {
  const batches: string[][] = []
  const face = createFace('source', config, {
    ...localActions,
    async fetch(_url, init) {
      if (typeof init.body === 'string') batches.push(z.object({ urls: z.array(z.string()) }).parse(JSON.parse(init.body)).urls)
      return Response.json({ ...snapshot(), tasks: [{ id: 'first', url: 'https://example.org/one',
        status: 'running', attempt: 1, destination: '/tmp', error: null, workerId: 'worker',
        selection: { model: 'test' }, files: null, progress: { stage: 'fetching' } }] })
    },
  })
  try {
    await face.refresh()
    face.edit('text', 'https://example.org/two')
    await face.importFile(new File(['url\nhttps://example.org/three'], 'links.csv'))
    await face.start()
    expect(batches).toEqual([['https://example.org/two', 'https://example.org/three']])
    expect(face.hooks.queue.getSnapshot().text).toBe('')
  } finally { await face.dispose() }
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

it('opens history without an active conversation and routes actions to the original source', async () => {
  const routes: string[] = [], opened: string[] = []
  const other = { id: 'history', url: 'https://example.org/old', createdAt: 1, status: 'completed', attempt: 1,
    destination: '/tmp', error: null, workerId: null, selection: { model: 'test' }, progress: null,
    files: { folder: '/tmp/result', html: '/tmp/result/view.html', zip: '/tmp/result.zip', markdown: '/tmp/result/note.md' } }
  const face = createFace('', config, {
    ...localActions, open: (_file, _kind, source) => { opened.push(source) },
    async fetch(url, init) {
      routes.push(url)
      return Response.json({ ...snapshot(), tasks: init.method === 'GET'
        ? [{ ...other, sourceSessionId: 'source-a' }, { ...other, id: 'retryable', status: 'failed', createdAt: 2, sourceSessionId: 'source-b' }]
        : [{ ...other, id: 'retryable', createdAt: 2, status: 'queued' }] })
    },
  }, true)
  try {
    await face.refresh()
    await face.open('history', 'html')
    expect(face.hooks.queue.getSnapshot().fileAction).toMatchObject({ id: 'history', message: 'openedFile' })
    await face.open('missing', 'markdown')
    expect(face.hooks.queue.getSnapshot().fileAction).toMatchObject({ id: 'missing', failed: true })
    await face.action('retry', 'retryable')
    expect(routes).toEqual(['/api/webpage-package?scope=workbench', '/api/webpage-package?session=source-b'])
    expect(opened).toEqual(['source-a'])
    expect(face.hooks.queue.getSnapshot().tasks.map(task => task.status)).toEqual(['completed', 'queued'])
  } finally { await face.dispose() }
})
