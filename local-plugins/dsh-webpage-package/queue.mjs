/** Durable request queue; model execution and session-derived progress are supplied by the Host adapter. */
import { randomUUID } from 'node:crypto'
import { isAbsolute, join, resolve } from 'node:path'
import { mkdir, mkdtemp, realpath } from 'node:fs/promises'
import { normalizeURL, PackageError } from './input.mjs'

const ACTIVE = new Set(['queued', 'running', 'cancelling'])

/** One queue owner, with serial durable mutations and explicitly drained worker lifetimes. */
export class PackageQueue {
  constructor(table, runner, config, report) {
    this.table = table; this.runner = runner; this.config = config; this.report = report
    this.emptyRecord = { tasks: [] }
    this.pollTags = new WeakMap()
    this.active = new Map(); this.chain = Promise.resolve(); this.closed = false; this.fault = null
  }
  /** Recover requests after a Host restart without automatically repeating interrupted model calls. */
  async initialize() {
    for (const [id, record] of this.table.entries()) {
      if (record.tasks.some(task => ['running', 'cancelling'].includes(task.status))) {
        await this.table.put(id, { ...record, tasks: record.tasks.map(task => ['running', 'cancelling'].includes(task.status)
          ? { ...task, status: 'interrupted', error: 'INTERRUPTED' } : task) })
      }
    }
    this.schedule()
  }
  /** Serialize operations; any unknown durable failure stops dependent scheduling and cancels owned work. */
  serial(operation) {
    const pending = this.chain.then(() => {
      if (this.fault) throw new PackageError('STORAGE_FAILED', 503)
      return operation()
    })
    this.chain = pending.catch(error => {
      if (error instanceof PackageError) return
      this.fault = error
      for (const active of this.active.values()) active.abort.abort()
      this.report(error)
    })
    return pending
  }
  readRecord(owner) {
    if (this.fault) throw new PackageError('STORAGE_FAILED', 503)
    return this.table.get(owner) ?? this.emptyRecord
  }
  /** Return only the named conversation's requests and fresh worker progress. */
  snapshot(owner) {
    const tasks = this.readRecord(owner).tasks.map(task => {
      const progress = this.active.get(task.id)?.progress?.() ?? null
      const verified = task.status === 'running' && progress?.stage === 'verifying' && progress.finishCall === null
        && (progress.ended === null || progress.ended === 'completed')
      return { ...task, progress, files: verified ? progress.files : task.files }
    })
    return { tasks, maxURLs: this.config.maxURLs, maxImportBytes: this.config.maxImportBytes }
  }
  /** Revalidate immutable queue records and the live projection without serializing unchanged task history. */
  pollTag(owner) {
    const record = this.readRecord(owner)
    const activeProgress = []
    for (const [id, worker] of this.active) {
      if (worker.owner !== owner) continue
      const progress = worker.progress?.()
      if (progress) activeProgress.push([id, progress])
    }
    const progressKey = activeProgress.length ? JSON.stringify(activeProgress) : ''
    let cached = this.pollTags.get(record)
    if (!cached || cached.progressKey !== progressKey) {
      cached = { progressKey, etag: `"${randomUUID()}"` }
      this.pollTags.set(record, cached)
    }
    return cached.etag
  }
  pollResponse(owner, ifNoneMatch) {
    const headers = { etag: this.pollTag(owner), 'cache-control': 'no-store' }
    if (ifNoneMatch === headers.etag) return new Response(null, { status: 304, headers })
    return Response.json(this.snapshot(owner), { headers })
  }
  /** Owner-only workbench history includes persisted records from earlier source conversations. */
  historyResponse(ifNoneMatch) {
    if (this.fault) throw new PackageError('STORAGE_FAILED', 503)
    const owners = Array.from(this.table.entries(), ([owner]) => owner)
    const revision = JSON.stringify(owners.map(owner => [owner, this.pollTag(owner)]))
    if (this.historyRevision !== revision) {
      this.historyRevision = revision
      this.historyTag = `"${randomUUID()}"`
    }
    const headers = { etag: this.historyTag, 'cache-control': 'no-store' }
    if (ifNoneMatch === this.historyTag) return new Response(null, { status: 304, headers })
    const tasks = owners.flatMap(owner => this.snapshot(owner).tasks.map(task => ({ ...task, sourceSessionId: owner })))
    tasks.sort((a, b) => a.createdAt - b.createdAt)
    return Response.json({ tasks, maxURLs: this.config.maxURLs, maxImportBytes: this.config.maxImportBytes }, { headers })
  }
  /** Add an idempotent batch, capturing the source conversation's model and project at submission. */
  async submit(owner, input, context) {
    if (this.closed) throw new PackageError('UNAVAILABLE', 503)
    if (!input || typeof input.requestId !== 'string' || !/^[\w-]{8,80}$/.test(input.requestId)
      || !Array.isArray(input.urls) || !input.urls.length || input.urls.length > this.config.maxURLs) throw new PackageError('INVALID_IMPORT')
    const urls = [...new Set(input.urls.map(normalizeURL))]
    if (!context.cwd || !context.selection?.model) throw new PackageError('NO_MODEL_OR_PROJECT')
    if (input.destination !== undefined && (typeof input.destination !== 'string' || !isAbsolute(input.destination) || input.destination.length > 4096)) throw new PackageError('INVALID_DESTINATION')
    const destination = resolve(input.destination ?? join(context.cwd, '网页资料包'))
    await this.serial(async () => {
      const previous = this.table.get(owner) ?? { tasks: [] }
      if (previous.tasks.some(task => task.requestId === input.requestId)) return
      if (previous.tasks.filter(task => ACTIVE.has(task.status)).length + urls.length > this.config.maxTasks) throw new PackageError('QUEUE_FULL')
      const tasks = urls.map(url => ({ id: randomUUID(), requestId: input.requestId, url, destination,
        cwd: context.cwd, selection: context.selection, preset: this.config.agentPreset,
        createdAt: Date.now(), status: 'queued', attempt: 1, workerId: null, outputRoot: null, files: null, error: null }))
      await this.table.put(owner, { tasks: [...previous.tasks, ...tasks] })
    })
    this.schedule()
    return this.snapshot(owner)
  }
  /** Cancel one owned request or requeue a stopped attempt; a retry always receives a fresh worker and directory. */
  async action(owner, id, action) {
    if (this.closed) throw new PackageError('UNAVAILABLE', 503)
    await this.serial(async () => {
      const record = this.table.get(owner), task = record?.tasks.find(task => task.id === id)
      if (!task) throw new PackageError('TASK_NOT_FOUND', 404)
      let next
      if (action === 'cancel') {
        if (!ACTIVE.has(task.status)) return
        next = { ...task, status: task.status === 'queued' ? 'cancelled' : 'cancelling', error: null }
      } else if (action === 'retry') {
        if (ACTIVE.has(task.status) || task.status === 'completed') throw new PackageError('TASK_BUSY', 409)
        if (record.tasks.filter(item => ACTIVE.has(item.status)).length >= this.config.maxTasks) throw new PackageError('QUEUE_FULL')
        next = { ...task, status: 'queued', error: null, files: null, workerId: null, outputRoot: null, attempt: task.attempt + 1 }
      } else throw new PackageError('INVALID_REQUEST')
      await this.table.put(owner, { tasks: record.tasks.map(item => item.id === id ? next : item) })
      if (action === 'cancel') this.active.get(id)?.abort.abort()
    })
    this.schedule()
    return this.snapshot(owner)
  }
  /** Remove finished queue records without deleting any output files or worker logs. */
  async clear(owner) {
    await this.serial(async () => {
      const tasks = this.table.get(owner)?.tasks ?? []
      await this.table.put(owner, { tasks: tasks.filter(task => ACTIVE.has(task.status)) })
    })
    return this.snapshot(owner)
  }
  /** Start bounded workers in submission order across conversations up to maxConcurrent. */
  schedule() {
    if (this.closed || this.fault) return
    while (this.active.size < this.config.maxConcurrent) {
      let nextOwner = null, nextTask = null
      for (const [owner, record] of this.table.entries()) {
        const candidate = record.tasks.find(task => task.status === 'queued' && !this.active.has(task.id))
        if (!candidate) continue
        if (!nextTask || candidate.createdAt < nextTask.createdAt) {
          nextOwner = owner
          nextTask = candidate
        }
      }
      if (!nextTask) break
      const owner = nextOwner, task = nextTask
      const active = { owner, abort: new AbortController(), progress: null, done: null }
      this.active.set(task.id, active)
      active.done = this.execute(owner, task.id, active).catch(error => { this.report(error) }).finally(() => {
        this.active.delete(task.id); this.schedule()
      })
    }
  }
  async update(owner, id, transform) {
    return this.serial(async () => {
      const record = this.table.get(owner)
      const task = record.tasks.find(task => task.id === id), next = transform(task)
      await this.table.put(owner, { tasks: record.tasks.map(item => item.id === id ? next : item) })
      return next
    })
  }
  async execute(owner, id, active) {
    let task
    try {
      task = await this.update(owner, id, task => task.status === 'queued' ? { ...task, status: 'running' } : task)
      if (task.status !== 'running' || this.closed) return
      active.abort.signal.throwIfAborted()
      await mkdir(task.destination, { recursive: true })
      const destination = await realpath(task.destination)
      const outputRoot = await mkdtemp(join(destination, '网页-'))
      task = await this.update(owner, id, task => ({ ...task, outputRoot }))
      const files = await this.runner(task, active, workerId => this.update(owner, id, task => ({ ...task, workerId })))
      await this.update(owner, id, task => ({ ...task,
        status: this.closed ? 'interrupted' : active.abort.signal.aborted ? 'cancelled' : 'completed',
        files: active.abort.signal.aborted ? null : files, error: this.closed ? 'INTERRUPTED' : null,
      }))
    } catch (error) {
      if (this.fault) throw error
      const cancelled = active.abort.signal.aborted
      if (!cancelled) this.report(error)
      await this.update(owner, id, task => ({ ...task,
        status: this.closed ? 'interrupted' : cancelled ? 'cancelled' : 'failed', files: null,
        error: this.closed ? 'INTERRUPTED' : cancelled ? null : error instanceof PackageError ? error.code : 'TASK_FAILED',
      }))
    }
  }
  /** Stop owned Agents, await their settlement and durable writes, then allow the domain to close. */
  async dispose() {
    this.closed = true
    for (const active of this.active.values()) active.abort.abort()
    await Promise.all([...this.active.values()].map(active => active.done))
    await this.chain
  }
}
