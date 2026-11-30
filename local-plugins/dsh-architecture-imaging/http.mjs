/** Owner-only Fetch handlers mounted by the Host's authenticated connection service. */
import { ImagingError } from './service.mjs'

const json = (data, status = 200) => Response.json(data, { status, headers: { 'cache-control': 'no-store' } })

/**
 * Create transport-independent routes; Connection owns authentication before invoking them.
 * @param {object} service - Initialized imaging service.
 * @param {(error: Error) => void} report - Unexpected error logger.
 * @returns {object[]} Exact route definitions.
 */
export function routes(service, report, workflow,modeling) {
  const handle = operation => async request => {
    try { return await operation(request) }
    catch (error) {
      if (error instanceof ImagingError) return json({ error: error.code }, error.status)
      report(error)
      return json({ error: error.code === 'ENOENT' ? 'PROJECT_UNAVAILABLE' : 'OPERATION_FAILED' }, 500)
    }
  }
  return [
    { path: '/api/architecture-imaging', methods: ['GET', 'POST'], requestBody: 'buffered', fetch: handle(async request => {
      if (request.method === 'GET') {
        const params = new URL(request.url).searchParams
        if (params.get('workflow') === '1') return json({...await workflow.inventory(),modeling:modeling?await modeling.inventory():{available:false}})
        if (params.get('engine') === '1') return json(await service.probe())
        if (params.has('retryFor')) return json({ available: await modeling.canRetry(params.get('project'),params.get('retryFor')) })
        if (params.has('project')) return json(await service.snapshot(params.get('project')))
        return json({ projects: await service.listProjects(), limits: {
          maxModelBytes: service.config.maxModelBytes, maxPromptLength: service.config.maxPromptLength, maxImageBytes: service.config.maxImageBytes, maxPhotos: service.config.maxPhotos, maxModelPhotos: service.config.maxModelPhotos,
          minPhotos: service.config.minPhotos, maxPreviewBytes: service.config.maxPreviewBytes,
          maxModelCoordinate: service.config.maxModelCoordinate, maxModelStoreys: service.config.maxModelStoreys,
        } })
      }
      const text = await request.text()
      if (text.length > 16384) throw new ImagingError('INVALID_REQUEST', 413)
      let input
      try { input = JSON.parse(text) }
      catch (error) { throw new ImagingError('INVALID_REQUEST') }
      if (!input || typeof input !== 'object' || Array.isArray(input)) throw new ImagingError('INVALID_REQUEST')
      switch (input.action) {
        case 'retryModel': return json(await modeling.retry(input.project,input.job))
        case 'modeling': return json(await modeling.generate(input.project,input.options))
        case 'organize': return json(await workflow.organize(input.project, input.options))
        case 'cad': return json(await workflow.cad(input.project, input.options))
        case 'print': return json(await workflow.print(input.project, input.options))
        case 'render': return json(await workflow.render(input.project, input.options))
        case 'create': return json(await service.createProject(input.name, input.directory))
        case 'removePhoto': return json(await service.removePhoto(input.project, input.photo))
        case 'start': return json(await service.start(input.project))
        case 'cancel': return json(await service.cancel(input.project))
        default: throw new ImagingError('INVALID_REQUEST')
      }
    }) },
    { path: '/api/architecture-imaging/upload', methods: ['POST'], requestBody: 'streaming', fetch: handle(async request => {
      const params = new URL(request.url).searchParams
      if (!request.body) throw new ImagingError('INVALID_IMAGE')
      if (params.has('kind')) return json(await workflow.addAsset(params.get('project'), params.get('kind'), params.get('name'), request.body, request.signal))
      return json(await service.addPhoto(params.get('project'), params.get('name'), request.body, request.signal))
    }) },
    { path: '/api/architecture-imaging/file', methods: ['GET'], requestBody: 'buffered', fetch: handle(async request => {
      const p = new URL(request.url).searchParams
      return service.file(p.get('project'), p.get('kind'), p.get('id'), p.get('name'))
    }) },
  ]
}
