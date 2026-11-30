/** Authenticated webpage queue plugin for the architecture Desktop/Web distribution. */
import { realpath, stat } from 'node:fs/promises'
import schema from '@deepseek-ai/schemastery'
import { z } from 'zod'
import { brandString } from '@deepseek-ai/dsh-brand'
import { defineDomain, domainTable } from '@deepseek-ai/dsh-storage-domain'
import { filesSchema, progressDefinition } from './progress.mjs'
import { PackageError } from './input.mjs'
import { PackageQueue } from './queue.mjs'
import { createWorker } from './worker.mjs'
import { ownQueueLifetime } from './lifetime.mjs'

export const name = 'webpage-package'
export const inject = ['connection', 'storageDomain', 'sessionProjections', 'sessionController', 'agents', 'agentPresets']
export const Config = schema.object({
  agentPreset: schema.string().default('standard'),
  maxURLs: schema.natural().min(1).max(1000).default(50),
  maxTasks: schema.natural().min(1).max(10000).default(200),
  maxConcurrent: schema.natural().min(1).max(16).default(2),
  maxImportBytes: schema.natural().min(1024).default(1048576),
  maxOutputBytes: schema.natural().min(1024).default(268435456),
  taskTimeoutMs: schema.natural().min(1000).max(2147483647).default(1800000),
  scriptTimeoutMs: schema.natural().min(1000).max(2147483647).default(120000),
  pollIntervalMs: schema.natural().min(250).max(2147483647).default(1500),
})

const taskSchema = z.object({
  id: z.string(), requestId: z.string(), url: z.string(), destination: z.string(), cwd: z.string(),
  selection: z.object({ provider: z.string(), model: z.string(), reasoningEffort: z.string().optional() }),
  preset: z.string(), createdAt: z.number(), attempt: z.number().int().positive(),
  status: z.enum(['queued', 'running', 'cancelling', 'cancelled', 'interrupted', 'completed', 'failed']),
  workerId: z.string().nullable(), outputRoot: z.string().nullable(), files: filesSchema.nullable(), error: z.string().nullable(),
})
const domainSpec = defineDomain({ name: 'webpage_package', version: 1,
  tables: { queues: domainTable(z.object({ tasks: z.array(taskSchema) })) },
})

/** Mount the validated domain, progress projection and owner-only Fetch route with awaited teardown. */
export async function apply(ctx, config) {
  ctx.on('webserver/index-inject', table => {
    table.push({ kind: 'global', name: '__DSH_WEBPAGE_PACKAGE_CONFIG__', value: {
      maxURLs: config.maxURLs, maxImportBytes: config.maxImportBytes, pollIntervalMs: config.pollIntervalMs,
    } })
  })
  const projection = await ctx.sessionProjections.register(progressDefinition)
  let domain
  const releaseDomain = await ctx.effect(async () => {
    const opened = await ctx.storageDomain.open(domainSpec)
    domain = opened
    return () => opened.close()
  }, 'webpage-package: domain')
  const queue = new PackageQueue(domain.table('queues'), createWorker(ctx, projection, config), config, error => ctx.logger.error(error))
  const requests = new Set()
  let ready = false, closing = false
  const route = { path: '/api/webpage-package', methods: ['GET', 'POST'], requestBody: 'buffered',
    async fetch(request) {
      try {
        if (!ready || closing) throw new PackageError('UNAVAILABLE', 503)
        const params = new URL(request.url).searchParams
        if (request.method === 'GET' && params.get('scope') === 'workbench') {
          return queue.historyResponse(request.headers.get('if-none-match'))
        }
        const id = params.get('session')
        if (!id || !/^[\w-]{1,128}$/.test(id)) throw new PackageError('INVALID_REQUEST')
        const owner = brandString(id)
        // Connection's Fetch routes are owner-only; session routing additionally rejects unknown or delegated ids.
        let value
        if (request.method === 'GET') {
          const resolved = await ctx.sessionController.resolveAgent(owner)
          if ('error' in resolved) throw new PackageError('SESSION_UNAVAILABLE', 404)
          return queue.pollResponse(owner, request.headers.get('if-none-match'))
        }
        const text = await request.text()
        if (Buffer.byteLength(text, 'utf8') > config.maxImportBytes) throw new PackageError('IMPORT_TOO_LARGE', 413)
        let input
        try { input = JSON.parse(text) } catch (error) { throw new PackageError('INVALID_REQUEST') }
        if (!input || typeof input !== 'object' || Array.isArray(input)) throw new PackageError('INVALID_REQUEST')
        if (input.action === 'open') {
          if (!['html', 'markdown', 'zip', 'folder'].includes(input.kind)) throw new PackageError('INVALID_REQUEST')
          const task = queue.snapshot(owner).tasks.find(task => task.id === input.id)
          const path = task?.files?.[input.kind]
          if (!path) throw new PackageError('OUTPUT_INVALID', 404)
          try {
            const entry = await stat(path)
            if (await realpath(path) !== path || !(input.kind === 'folder' ? entry.isDirectory() : entry.isFile())) throw new PackageError('OUTPUT_INVALID')
          } catch (error) {
            if (error.code === 'ENOENT' || error.code === 'ENOTDIR') throw new PackageError('OUTPUT_MISSING', 404)
            throw error
          }
          try {
            await ctx.sessionController.openWorkspacePath(input.kind === 'zip' ? { path, action: 'reveal' } : { path }, request.signal)
          } catch (error) {
            ctx.logger.warn(error)
            throw new PackageError('OPEN_FAILED')
          }
          return Response.json({ opened: true })
        }
        const resolved = await ctx.sessionController.resolveAgent(owner)
        if ('error' in resolved) throw new PackageError('SESSION_UNAVAILABLE', 404)
        if (input.action === 'start') value = await queue.submit(owner, input, {
          cwd: resolved.agent.session.header.cwd, selection: resolved.agent.model.current(),
        })
        else if (input.action === 'clear') value = await queue.clear(owner)
        else if (['retry', 'cancel'].includes(input.action) && typeof input.id === 'string') value = await queue.action(owner, input.id, input.action)
        else throw new PackageError('INVALID_REQUEST')
        return Response.json(value, { headers: { 'cache-control': 'no-store' } })
      } catch (error) {
        if (!(error instanceof PackageError)) ctx.logger.error(error)
        return Response.json({ error: error instanceof PackageError ? error.code : 'OPERATION_FAILED' }, {
          status: error instanceof PackageError ? error.status : 500, headers: { 'cache-control': 'no-store' },
        })
      }
    },
  }
  const fetch = route.fetch
  route.fetch = request => {
    const pending = fetch(request)
    requests.add(pending)
    return pending.finally(() => requests.delete(pending))
  }
  ownQueueLifetime(ctx, releaseDomain, queue, () => ctx.connection.fetch.register(route), async () => {
    closing = true
    await Promise.allSettled([...requests])
  })
  await queue.initialize()
  ready = true
}
