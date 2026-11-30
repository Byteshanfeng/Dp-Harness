/** Native Harness panel backend; Connection applies owner authentication to every route. */
import z from '@deepseek-ai/schemastery'
import { createImagingService, defaults } from './service.mjs'
import { routes } from './http.mjs'
import { createWorkflow } from './workflow.mjs'
import { createModeling } from './modeling.mjs'

/** Cordis plugin identity. */
export const name = 'architecture-imaging'
/** Host services required before activation. */
export const inject = ['connection']
/** Deployment-specific process, storage, and upload limits. */
export const Config = z.object({
  preferredModel: z.string().default(defaults.preferredModel),
  modelingPreset: z.string().default(defaults.modelingPreset),
  root: z.string().required(), colmapExecutable: z.string().default(defaults.colmapExecutable),
  odaExecutable: z.string().default(defaults.odaExecutable),
  blenderExecutable: z.string().default(defaults.blenderExecutable),
  ...Object.fromEntries(Object.entries(defaults).filter(([, value]) => typeof value === 'number')
    .map(([key, value]) => [key, ['maxCadFaces','maxDwgFaces'].includes(key) ? z.number().min(1) : z.number().min(key === 'maxJobs' ? 0 : 1).default(value)])),
})

/**
 * Mount project storage and authenticated routes with awaited process teardown.
 * @param {object} ctx - Cordis Host context.
 * @param {object} config - Validated storage and engine settings.
 */
export async function apply(ctx, config) {
  const service = createImagingService({ ...config, onError: error => ctx.logger.error(error) })
  await service.initialize()
  ctx.provide('architectureImaging', service)
  const workflow = createWorkflow(service, () => ctx.get('imageGeneration'))
  const modeling = await createModeling(ctx,service)
  ctx.effect(() => () => modeling.dispose(), 'architecture-imaging: modeling and processes')
  ctx.on('agent/created',async({agent})=>{await modeling.restore(agent)})
  for(const agent of ctx.get('agents')?.list()??[])await modeling.restore(agent)
  for (const route of routes(service, error => ctx.logger.error(error), workflow,modeling)) {
    ctx.effect(() => ctx.connection.fetch.register(route), `architecture-imaging: ${route.path}`)
  }
}
