/** Queue tests synchronize with worker barriers rather than elapsed sleeps. */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { progressDefinition } from '../progress.mjs'
import { PackageQueue } from '../queue.mjs'

const deferred = () => { let resolve; const promise = new Promise(done => { resolve = done }); return { promise, resolve } }
const context = cwd => ({ cwd, selection: { provider: 'test', model: 'model-one' } })
const config = { maxURLs: 10, maxTasks: 20, maxConcurrent: 2, maxImportBytes: 1048576, agentPreset: 'standard' }
class Table {
  records = new Map()
  entries() { return [...this.records.entries()].values() }
  get(id) { return this.records.get(id) }
  async put(id, value) { this.records.set(id, structuredClone(value)) }
}

async function fixture(t, runner) {
  const root = await mkdtemp(join(tmpdir(), 'webpage-queue-')), table = new Table(), errors = []
  const queue = new PackageQueue(table, runner, config, error => errors.push(error))
  t.after(async () => { await queue.dispose(); await rm(root, { recursive: true, force: true }) })
  await queue.initialize()
  return { queue, table, root, errors }
}

test('queues are isolated; same-conversation tasks run in parallel up to maxConcurrent; cancel only reaches its worker; retry uses fresh output', async t => {
  const starts = [], notifications = [], releases = new Map()
  const waitStart = () => { const next = deferred(); notifications.push(next); return next.promise }
  const { queue, root } = await fixture(t, async (task, active, recordWorker) => {
    const release = deferred(); releases.set(task.id, release)
    active.abort.signal.addEventListener('abort', () => release.resolve(), { once: true })
    await recordWorker(`worker-${task.id}-${task.attempt}`)
    starts.push(task); notifications.shift()?.resolve(task)
    await release.promise
    return { folder: task.outputRoot, html: 'html', markdown: 'markdown', zip: 'zip' }
  })
  const input = { requestId: 'request-one', urls: ['https://one.example/a', 'https://one.example/b'] }
  const firstStart = waitStart(), secondStart = waitStart()
  await queue.submit('one', input, context(root))
  await Promise.all([firstStart, secondStart])
  const [first, second] = queue.snapshot('one').tasks
  await queue.submit('one', input, context(root))
  assert.equal(queue.snapshot('one').tasks.length, 2)
  assert.deepEqual(queue.snapshot('one').tasks.map(task => task.status), ['running', 'running'])
  assert.equal(queue.snapshot('two').tasks.length, 0)
  await assert.rejects(queue.action('two', first.id, 'cancel'), /TASK_NOT_FOUND/)
  await queue.submit('two', { requestId: 'request-two', urls: ['https://two.example'] }, context(root))
  assert.equal(queue.snapshot('two').tasks[0].status, 'queued')
  const cancelled = queue.active.get(first.id).done
  let started = waitStart()
  await queue.action('one', first.id, 'cancel'); await cancelled
  const other = await started
  assert.equal(queue.snapshot('one').tasks[0].status, 'cancelled')
  assert.equal(queue.snapshot('two').tasks[0].status, 'running')
  const secondDone = queue.active.get(second.id).done
  releases.get(second.id).resolve(); await secondDone
  started = waitStart()
  await queue.action('one', first.id, 'retry'); const retry = await started
  assert.equal(retry.attempt, 2)
  assert.notEqual(retry.outputRoot, first.outputRoot)
  assert.equal(retry.selection.model, 'model-one')
  const done = queue.active.get(first.id).done
  releases.get(first.id).resolve(); await done
  assert.equal(queue.snapshot('one').tasks[0].status, 'completed')
  assert.equal(starts.filter(task => task.id === other.id).length, 1)
})

test('links added during an extraction start in submission order up to maxConcurrent', async t => {
  const entered = [deferred(), deferred(), deferred()]
  const release = [deferred(), deferred(), deferred()]
  const starts = []
  const { queue, root } = await fixture(t, async (task, active) => {
    const index = starts.length
    starts.push(task.url)
    active.abort.signal.addEventListener('abort', release[index].resolve, { once: true })
    entered[index].resolve()
    await release[index].promise
    return null
  })
  const urls = ['https://example.org/one', 'https://example.org/two', 'https://example.org/three']
  await queue.submit('source', { requestId: 'initial-batch', urls: urls.slice(0, 1) }, context(root))
  await entered[0].promise
  await queue.submit('source', { requestId: 'added-batch', urls: urls.slice(1) }, context(root))
  await entered[1].promise
  assert.deepEqual(queue.snapshot('source').tasks.map(task => task.status), ['running', 'running', 'queued'])
  for (let index = 0; index < urls.length; index++) {
    await entered[index].promise
    const [activeId, activeWorker] = [...queue.active.entries()][0]
    assert.ok(activeId)
    const done = activeWorker.done
    release[index].resolve()
    await done
  }
  assert.deepEqual(starts, urls)
  assert.deepEqual(queue.snapshot('source').tasks.map(task => task.status), urls.map(() => 'completed'))
})

test('polls reuse unchanged history and invalidate on live progress, cancellation and clearing', async t => {
  const started = deferred()
  let stage = 'fetching'
  const { queue, root } = await fixture(t, async (task, active) => {
    active.progress = () => ({ stage })
    started.resolve()
    await new Promise(resolve => active.abort.signal.addEventListener('abort', resolve, { once: true }))
    active.abort.signal.throwIfAborted()
  })
  const owner = 'poll-session'
  const initial = queue.pollResponse(owner, null)
  const emptyTag = initial.headers.get('etag')
  assert.ok(emptyTag)
  assert.equal(queue.pollResponse(owner, emptyTag).status, 304)
  await queue.submit(owner, { requestId: 'poll-request', urls: ['https://example.org'] }, context(root))
  await started.promise
  const running = queue.pollResponse(owner, emptyTag)
  const [task] = (await running.json()).tasks
  assert.equal(task.progress.stage, 'fetching')
  const same = queue.pollResponse(owner, running.headers.get('etag'))
  assert.equal(same.status, 304)
  assert.equal(same.body, null)
  stage = 'translating'
  const next = queue.pollResponse(owner, running.headers.get('etag'))
  assert.equal((await next.json()).tasks[0].progress.stage, stage)
  const done = queue.active.get(task.id).done
  const cancelling = await queue.action(owner, task.id, 'cancel')
  assert.equal(cancelling.tasks[0].files, null)
  await done
  const cancelled = queue.pollResponse(owner, next.headers.get('etag'))
  assert.equal((await cancelled.json()).tasks[0].status, 'cancelled')
  await queue.clear(owner)
  const cleared = queue.pollResponse(owner, cancelled.headers.get('etag'))
  assert.deepEqual((await cleared.json()).tasks, [])
})

test('the running card exposes the recorded verified files before turn end and revokes them on final verification failure', async t => {
  const recording = new URL('../../../snapshots/session/webpage-package-verification/session.v4.jsonl', import.meta.url)
  const events = (await readFile(recording, 'utf8')).trimEnd().split('\n').map(line => JSON.parse(line))
  const entered = deferred(), release = deferred()
  let progress = progressDefinition.init()
  const { queue, table, root } = await fixture(t, async (_task, active) => {
    active.progress = () => progress
    entered.resolve()
    active.abort.signal.addEventListener('abort', release.resolve, { once: true })
    await release.promise
    active.abort.signal.throwIfAborted()
    throw new Error('final verification failed')
  })
  const owner = 'preview'
  await queue.submit(owner, { requestId: 'preview-one', urls: ['https://example.org/article'] }, context(root))
  await entered.promise
  const task = queue.snapshot(owner).tasks[0]
  const done = queue.active.get(task.id).done
  let shown = false
  for (const event of events) {
    if (event.type === 'turn/end') break
    const tag = queue.pollResponse(owner, null).headers.get('etag')
    progress = progressDefinition.apply(progress, event)
    const card = queue.snapshot(owner).tasks[0]
    assert.equal(card.status, 'running')
    if (progress.files) {
      if (!shown) assert.equal(queue.pollResponse(owner, tag).status, 200)
      shown = true
      assert.deepEqual(card.files, progress.files)
    } else assert.equal(card.files, null)
  }
  assert.ok(shown)
  assert.equal(table.get(owner).tasks[0].files, null)
  release.resolve()
  await done
  assert.equal(queue.snapshot(owner).tasks[0].status, 'failed')
  assert.equal(queue.snapshot(owner).tasks[0].files, null)
})

test('restart marks running tasks interrupted and preserves queued work; disposal drains active execution', async t => {
  const entered = deferred(), stopped = deferred()
  const { queue, table, root } = await fixture(t, async (task, active) => {
    entered.resolve(task)
    await new Promise(resolve => active.abort.signal.addEventListener('abort', resolve, { once: true }))
    stopped.resolve()
    active.abort.signal.throwIfAborted()
  })
  await queue.submit('one', { requestId: 'request-one', urls: ['https://one.example'] }, context(root))
  await entered.promise
  await queue.dispose(); await stopped.promise
  assert.equal(queue.snapshot('one').tasks[0].status, 'interrupted')
  const record = table.get('one')
  await table.put('one', { tasks: record.tasks.map(task => ({ ...task, status: 'running' })) })
  const restored = new PackageQueue(table, () => assert.fail('Interrupted tasks must await retry'), config, () => {})
  t.after(() => restored.dispose())
  await restored.initialize()
  assert.equal(restored.snapshot('one').tasks[0].status, 'interrupted')
})

test('a durable failure stops scheduling, reports the failure and leaves subsequent requests unavailable', async t => {
  const { queue, table, root, errors } = await fixture(t, () => assert.fail('No worker before durability'))
  table.put = async () => { throw new Error('Disk unavailable') }
  await assert.rejects(queue.submit('one', { requestId: 'request-one', urls: ['https://one.example'] }, context(root)), /Disk unavailable/)
  await assert.rejects(queue.submit('one', { requestId: 'request-two', urls: ['https://one.example'] }, context(root)), /STORAGE_FAILED/)
  assert.equal(errors.length, 1)
  assert.throws(() => queue.snapshot('one'), /STORAGE_FAILED/)
})

test('workbench history survives reopening, spans source conversations and leaves room for new work', async t => {
  const table = new Table()
  await table.put('second-session', { tasks: [{ id: 'newer', createdAt: 2, status: 'completed' }] })
  await table.put('first-session', { tasks: [{ id: 'older', createdAt: 1, status: 'completed' }] })
  const root = await mkdtemp(join(tmpdir(), 'webpage-history-'))
  const entered = deferred(), release = deferred()
  const queue = new PackageQueue(table, async (_task, active) => {
    active.abort.signal.addEventListener('abort', release.resolve, { once: true })
    entered.resolve()
    await release.promise
    return null
  }, { ...config, maxTasks: 1 }, assert.fail)
  t.after(async () => { release.resolve(); await queue.dispose(); await rm(root, { recursive: true, force: true }) })
  await queue.initialize()
  const history = queue.historyResponse(null)
  const tasks = (await history.json()).tasks
  assert.deepEqual(tasks.map(task => [task.id, task.sourceSessionId]), [['older', 'first-session'], ['newer', 'second-session']])
  const tag = history.headers.get('etag')
  assert.equal(queue.historyResponse(tag).status, 304)
  const input = { requestId: 'request-new', urls: ['https://example.org/new'] }
  await queue.submit('first-session', input, context(root))
  await entered.promise
  const changed = await queue.historyResponse(tag).json()
  assert.deepEqual(changed.tasks.map(task => task.status), ['completed', 'completed', 'running'])
  await assert.rejects(queue.submit('first-session', { ...input, requestId: 'request-next' }, context(root)), /QUEUE_FULL/)
  await queue.clear('first-session')
  assert.deepEqual((await queue.historyResponse(null).json()).tasks.map(task => task.status), ['completed', 'running'])
})
