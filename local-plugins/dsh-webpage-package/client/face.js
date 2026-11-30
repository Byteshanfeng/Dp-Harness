/** Session-bound Fetch and polling lifetime, injected as plain actions and one renderer-owned hook. */
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import { z } from 'zod'
import { parseImport, PackageError } from '../input.mjs'

const progress = z.object({ stage: z.enum(['starting', 'fetching', 'translating', 'packaging', 'verifying']) }).passthrough().nullable()
const task = z.object({ id: z.string(), url: z.string(), status: z.enum(['queued', 'running', 'cancelling', 'cancelled', 'interrupted', 'completed', 'failed']), attempt: z.number(),
  sourceSessionId: z.string().optional(),
  destination: z.string(), error: z.string().nullable(), workerId: z.string().nullable(),
  selection: z.object({ model: z.string() }).passthrough(),
  files: z.object({ folder: z.string(), html: z.string(), markdown: z.string(), zip: z.string() }).nullable(), progress,
}).passthrough()
const responseSchema = z.object({ tasks: z.array(task), maxURLs: z.number(), maxImportBytes: z.number() })
const draftSchema = z.object({ text: z.string(), destination: z.string() })

/** Own one Session's requests and immutable snapshots; closing the panel only stops its polling. */
export function createFace(sessionId, config, services, workbench = false) {
  const key = `dsh.webpage-package.draft.v1.${sessionId}`
  let draft = { text: '', destination: '' }
  try {
    const raw = services.storage?.getItem(key)
    if (raw) draft = draftSchema.parse(JSON.parse(raw))
  } catch (error) { /* Invalid or unavailable browser storage leaves an empty, editable draft. */ }
  const store = createSnapshotStore({ ...draft, tasks: [], loading: true, busy: false, error: '', fileAction: null, maxURLs: config.maxURLs })
  const lifetime = new AbortController()
  let holds = 0, timer, poll, closed = false, submission, generation = 0, holdGeneration = 0
  let queueTag = null
  const request = async (input, owner = sessionId) => {
    const params = !input && workbench ? { scope: 'workbench' } : { session: owner }
    const result = await services.fetch(`/api/webpage-package?${new URLSearchParams(params)}`, {
      method: input ? 'POST' : 'GET', signal: lifetime.signal,
      headers: input ? { 'content-type': 'application/json' } : queueTag ? { 'if-none-match': queueTag } : {},
      ...(input ? { body: JSON.stringify(input) } : {}),
    })
    if (!input && result.status === 304 && queueTag) return null
    let value
    try { value = await result.json() } catch (error) { throw new PackageError('OPERATION_FAILED') }
    if (!result.ok) throw new PackageError(typeof value.error === 'string' ? value.error : 'OPERATION_FAILED')
    return { value: responseSchema.parse(value), tag: result.headers.get('etag'), owner: input && workbench ? owner : null }
  }
  const adopt = response => {
    if (closed || !response) return
    queueTag = response.tag
    store.update(state => {
      state.tasks = response.owner
        ? [...state.tasks.filter(task => task.sourceSessionId !== response.owner),
          ...response.value.tasks.map(task => ({ ...task, sourceSessionId: response.owner }))]
          .sort((a, b) => a.createdAt - b.createdAt)
        : response.value.tasks
      state.maxURLs = response.value.maxURLs; state.loading = false
    })
  }
  const failure = error => { if (!closed) store.update(state => { state.error = error instanceof PackageError ? error.code : 'OPERATION_FAILED'; state.loading = false }) }
  const refresh = async () => {
    if (closed) return
    if (!poll) {
      const epoch = generation
      poll = request().then(value => { if (epoch === generation) adopt(value) }).catch(error => { if (epoch === generation) failure(error) }).finally(() => { poll = null })
    }
    await poll
  }
  const tick = async epoch => {
    if (!store.getSnapshot().busy) await refresh()
    if (holds > 0 && !closed && epoch === holdGeneration) timer = setTimeout(() => tick(epoch), config.pollIntervalMs)
  }
  const operation = async (callback, onError = failure) => {
    if (closed || store.getSnapshot().busy) return
    generation++
    store.update(state => { state.busy = true; state.error = '' })
    try { await callback() } catch (error) { if (!closed) onError(error) }
    finally { generation++; if (!closed) store.update(state => { state.busy = false }) }
  }
  const edit = (field, value) => {
    store.update(state => { state[field] = value })
    const state = store.getSnapshot()
    try { services.storage?.setItem(key, JSON.stringify({ text: state.text, destination: state.destination })) }
    catch (error) { failure(new PackageError('DRAFT_STORAGE_FAILED')) }
  }
  return {
    hooks: { queue: store },
    edit,
    attach() {
      holds++
      if (holds === 1) void tick(++holdGeneration)
      return () => { holds--; if (!holds) { holdGeneration++; clearTimeout(timer) } }
    },
    refresh: () => operation(refresh),
    start: () => operation(async () => {
      const state = store.getSnapshot(), urls = parseImport(state.text, 'txt', state.maxURLs, config.maxImportBytes)
      const content = { urls, ...(state.destination.trim() ? { destination: state.destination.trim() } : {}) }
      const fingerprint = JSON.stringify(content)
      if (submission?.fingerprint !== fingerprint) submission = { fingerprint, requestId: crypto.randomUUID() }
      adopt(await request({ action: 'start', requestId: submission.requestId, ...content }))
      submission = undefined
      if (store.getSnapshot().text === state.text) edit('text', '')
    }),
    action: (action, id) => operation(async () => {
      const owner = id ? store.getSnapshot().tasks.find(task => task.id === id)?.sourceSessionId : sessionId
      adopt(await request({ action, id }, owner ?? sessionId))
    }),
    importFile: file => operation(async () => {
      if (!file || !/\.(csv|txt)$/i.test(file.name)) throw new PackageError('INVALID_IMPORT')
      if (file.size > config.maxImportBytes) throw new PackageError('IMPORT_TOO_LARGE')
      const urls = parseImport(await file.text(), /\.csv$/i.test(file.name) ? 'csv' : 'txt', store.getSnapshot().maxURLs, config.maxImportBytes)
      if (!closed) {
        const draft = store.getSnapshot().text.trimEnd()
        edit('text', [draft, ...urls].filter(Boolean).join('\n'))
      }
    }),
    pick: () => operation(async () => {
      const path = await services.pickDirectory()
      if (path && !closed) edit('destination', path)
    }),
    open: (id, kind) => operation(async () => {
      store.update(state => { state.fileAction = { id, kind, message: 'openingFile' } })
      const item = store.getSnapshot().tasks.find(task => task.id === id)
      if (!item?.files) throw new PackageError('OUTPUT_INVALID')
      await services.open(item.files[kind], kind, item.sourceSessionId ?? sessionId, id)
      if (!closed) store.update(state => { state.fileAction = { id, kind, message: kind === 'zip' ? 'revealedZip' : 'openedFile' } })
    }, error => store.update(state => {
      state.fileAction = { id, kind, message: error instanceof PackageError && error.code === 'OUTPUT_MISSING' ? 'missingFile' : 'openFileFailed', failed: true }
    })),
    async dispose() { closed = true; clearTimeout(timer); lifetime.abort(); await poll },
  }
}
