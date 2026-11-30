/** Project-owned model preparation, print export and reference-conditioned rendering. */
import { randomUUID, createHash } from 'node:crypto'
import { access, mkdir, open, readFile, realpath, rename, rm, writeFile } from 'node:fs/promises'
import { constants } from 'node:fs'
import { delimiter, extname, isAbsolute, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { ImagingError, within } from './service.mjs'

const imageTypes = { '.png':'image/png', '.jpg':'image/jpeg', '.jpeg':'image/jpeg', '.webp':'image/webp' }
const modelTypes = new Set(['.obj','.glb','.ply','.stl'])
const script = fileURLToPath(new URL('./model_pipeline.py', import.meta.url))
const hash = data => createHash('sha256').update(data).digest('hex')
async function saveJSON(path, data) {
  const temporary = `${path}.${randomUUID()}.tmp`
  try { await writeFile(temporary, `${JSON.stringify(data, null, 2)}\n`, { flag:'wx', mode:0o600 }); await rename(temporary, path) }
  finally { await rm(temporary, { force:true }) }
}

/**
 * Assemble workflow actions around the same task queue as photograph reconstruction.
 * @param {object} service - Project and process owner.
 * @param {() => object | undefined} imageProvider - Current configured image service, if mounted.
 * @returns {object} Asset intake, engine inventory and task submission.
 */
export function createWorkflow(service, imageProvider) {
  const dwgConverter = async () => {
    if (process.platform === 'darwin' && process.arch === 'arm64') {
      const path = fileURLToPath(new URL('./external-tools/darwin-arm64/turing-dwg', import.meta.url))
        .replace('/Contents/Resources/app.asar/', '/Contents/Resources/app.asar.unpacked/')
      try { await access(path, constants.X_OK) }
      catch (error) {
        if (['ENOENT', 'EACCES', 'ENOTDIR'].includes(error.code)) return null
        throw error
      }
      return { executable: path, name: 'ACadSharp' }
    }
    const requested = service.config.odaExecutable
    for (const candidate of isAbsolute(requested) ? [requested] : (process.env.PATH ?? '').split(delimiter).map(path => join(path, requested))) {
      try { await access(candidate, constants.X_OK); return { executable:await realpath(candidate), name:'ODA' } }
      catch (error) { if (!['ENOENT','EACCES','ENOTDIR'].includes(error.code)) throw error }
    }
    return null
  }
  let blender
  const probeBlender = async () => {
    const requested = service.config.blenderExecutable
    for (const candidate of isAbsolute(requested) ? [requested] : (process.env.PATH ?? '').split(delimiter).map(path => join(path, requested))) {
      try {
        await access(candidate, constants.X_OK)
        const executable = await realpath(candidate)
        const version = await service.command(executable, ['--version'], null, service.config.probeTimeoutMs)
        blender = { available:true, executable, version: version.split('\n')[0] }
        return blender
      } catch (error) {
        if (service.closing) break
        if (!['ENOENT','EACCES','ENOTDIR'].includes(error.code)) { service.config.onError?.(error); break }
      }
    }
    blender = { available:false, code:'BLENDER_UNAVAILABLE' }
    return blender
  }
  const sourceData = async (projectId, source, purpose) => {
    if (!source || !['asset','artifact','photo'].includes(source.kind) || typeof source.id !== 'string') throw new ImagingError('SOURCE_REQUIRED')
    const { project } = await service.readProject(projectId)
    const asset = source.kind === 'asset' ? project.assets?.find(item => item.id === source.id) : null
    const name = source.kind === 'artifact' ? source.name : source.kind === 'photo' ? project.photos.find(photo => photo.id === source.id)?.name : asset?.name
    const extension = extname(name ?? '').toLowerCase()
    if (purpose === 'model' ? !modelTypes.has(extension) : !imageTypes[extension]) throw new ImagingError('SOURCE_INVALID')
    const response = await service.file(projectId, source.kind, source.id, source.name)
    const maximum = purpose === 'model' ? service.config.maxModelBytes : service.config.maxImageBytes
    const chunks = []; let bytes = 0
    for await (const chunk of response.body) {
      bytes += chunk.length
      if (bytes > maximum) throw new ImagingError('ASSET_TOO_LARGE')
      chunks.push(chunk)
    }
    const data = Buffer.concat(chunks)
    if (asset && hash(data) !== asset.sha256) throw new ImagingError('IMAGE_CHANGED')
    const parent = source.kind === 'artifact' ? project.jobs.find(job => job.id === source.id) : null
    return { data, extension, mediaType:imageTypes[extension], sha256:hash(data), source, approximation:parent?.summary?.approximation === true }
  }
  const runBlender = async (engine, active, spec, reportName) => {
    try {
      const runnableScript=join(active.run,'model_pipeline.py')
      await writeFile(runnableScript,await readFile(script),{mode:0o600})
      await service.command(engine.executable,['--background','--factory-startup','--disable-autoexec','--threads',String(service.config.maxThreads),'--python-exit-code','1','--python',runnableScript,'--',spec],active)
    } catch (error) {
      if (active.cancelled || ['JOB_CANCELLED','JOB_TIMEOUT'].includes(error.code)) throw error
      let report
      try { report = JSON.parse(await readFile(join(active.run,reportName),'utf8')) }
      catch (readError) { if (readError.code !== 'ENOENT') service.config.onError?.(readError) }
      if (report?.error && ['MODEL_HAS_NO_SURFACE','MODEL_EXTERNAL_FILES','MODEL_OPTIONS_INVALID','MODEL_PROCESS_FAILED','PRINT_NOT_CLOSED','ASSET_INVALID','CAD_FACE_LIMIT'].includes(report.error)) throw new ImagingError(report.error,422)
      throw new ImagingError('MODEL_PROCESS_FAILED',422)
    }
  }
  return {
    async inventory() {
      const engine = blender ?? await probeBlender()
      const provider = imageProvider()
      return { blender:engine, cad:{dwg:!!(await dwgConverter()),skp:true}, image: provider ? { available:true, ...provider.describe() } : { available:false, models:[] } }
    },
    addAsset(projectId, kind, name, chunks, signal) {
      return service.serial(async () => {
        if (!['model','reference'].includes(kind) || typeof name !== 'string' || !name || name.length > 250) throw new ImagingError('ASSET_INVALID')
        if (service.active?.projectId === projectId) throw new ImagingError('JOB_BUSY', 409)
        const extension = extname(name).toLowerCase()
        if (kind === 'model' ? !modelTypes.has(extension) : !imageTypes[extension]) throw new ImagingError('ASSET_INVALID')
        const { project, folder } = await service.readProject(projectId)
        project.assets ??= []
        if (project.assets.length >= service.config.maxAssets) throw new ImagingError('ASSET_LIMIT')
        await mkdir(join(folder,'assets'), { recursive:true })
        const directory = await realpath(join(folder,'assets'))
        if (!within(folder,directory)) throw new ImagingError('PATH_OUTSIDE_PROJECT',403)
        const remainingBytes = service.remainingInputBytes(project)
        const assetId = randomUUID(), path = join(directory, `${assetId}${extension}`)
        const file = await open(path,'wx',0o600), digest = createHash('sha256')
        const maximum = kind === 'model' ? service.config.maxModelBytes : service.config.maxImageBytes
        let bytes=0, committed=false, prefix=Buffer.alloc(0)
        try {
          for await (const chunk of chunks) {
            signal?.throwIfAborted(); bytes+=chunk.length
            if (bytes > maximum || bytes > remainingBytes) throw new ImagingError('ASSET_TOO_LARGE',413)
            if (prefix.length<16) prefix=Buffer.concat([prefix,chunk.subarray(0,16-prefix.length)])
            digest.update(chunk); await file.writeFile(chunk)
          }
          if (!bytes) throw new ImagingError('ASSET_INVALID')
          if (kind==='reference') {
            const valid = extension==='.png' ? prefix.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10]))
              : ['.jpg','.jpeg'].includes(extension) ? prefix[0]===255 && prefix[1]===216 && prefix[2]===255
              : prefix.subarray(0,4).toString()==='RIFF' && prefix.subarray(8,12).toString()==='WEBP'
            if (!valid) throw new ImagingError('ASSET_INVALID')
          }
          project.assets.push({ id:assetId, kind, name, extension, bytes, sha256:digest.digest('hex') })
          await saveJSON(join(folder,'project.json'),project); committed=true
          return project
        } finally { await file.close(); if (!committed) await rm(path,{force:true}) }
      })
    },
    async organize(projectId, args) {
      if (!args || !['preserve','envelope'].includes(args.method) || !Number.isFinite(args.lengthMeters) || args.lengthMeters<=0 || args.lengthMeters>100000) throw new ImagingError('MODEL_OPTIONS_INVALID')
      if (args.method==='envelope' && args.confirmApproximation!==true) throw new ImagingError('ENVELOPE_CONFIRM_REQUIRED')
      const engine = blender?.available ? blender : await probeBlender()
      if (!engine.available) throw new ImagingError('BLENDER_UNAVAILABLE',503)
      const source = await sourceData(projectId,args.source,'model')
      return service.startTask(projectId,'organize',{ source:args.source, sourceSha256:source.sha256, method:args.method, lengthMeters:args.lengthMeters, sourceApproximation:source.approximation },async active => {
        const input = join(active.run,`input${source.extension}`)
        await writeFile(input,source.data,{flag:'wx'})
        const specification = { mode:'organize', input, output:active.run, method:args.method, lengthMeters:args.lengthMeters, sourceApproximation:source.approximation,
          resolution:service.config.previewResolution, samples:service.config.previewSamples }
        const spec = join(active.run,'spec.json'); await saveJSON(spec,specification)
        await runBlender(engine, active, spec, 'model-report.json')
        const report = JSON.parse(await readFile(join(active.run,'model-report.json'),'utf8'))
        if (report.error) throw new ImagingError(report.error,422)
        if (!Number.isSafeInteger(report.faces) || report.faces<=0) throw new ImagingError('MODEL_HAS_NO_SURFACE',422)
        return { files:['model.glb','model.obj','model.blend','model-view.png','model-report.json'], summary:report }
      })
    },
    async cad(projectId,args) {
      if (!['dwg','skp'].includes(args?.format)) throw new ImagingError('CAD_FORMAT_INVALID')
      const converter = args.format==='dwg'?await dwgConverter():null
      if (args.format==='dwg'&&!converter) throw new ImagingError(process.platform === 'darwin' && process.arch === 'arm64' ? 'DWG_ENGINE_MISSING' : 'ODA_UNAVAILABLE',503)
      const engine = blender?.available ? blender : await probeBlender()
      if (!engine.available) throw new ImagingError('BLENDER_UNAVAILABLE',503)
      const source = await sourceData(projectId,args.source,'model')
      return service.startTask(projectId,'cad',{source:args.source,sourceSha256:source.sha256,format:args.format},async active => {
        active.job.stage=args.format==='skp'?'skp_export':'cad_export';await service.serial(()=>service.persistJob(active))
        const input = join(active.run,'input'+source.extension)
        await writeFile(input,source.data,{flag:'wx'})
        const spec = join(active.run,'cad-spec.json')
        await saveJSON(spec,{mode:'cad',input,output:active.run,maxFaces:args.format==='dwg'?service.config.maxDwgFaces:service.config.maxCadFaces})
        await runBlender(engine,active,spec,'cad-report.json')
        const report = JSON.parse(await readFile(join(active.run,'cad-report.json'),'utf8'))
        if (report.error) throw new ImagingError(report.error,422)
        if(args.format==='skp') {
          const worker=fileURLToPath(new URL('./skp-worker.mjs',import.meta.url))
          try {
            await service.command(process.execPath,[worker,join(active.run,'cad-mesh.json'),join(active.run,'model.skp'),join(active.run,'skp-report.json')],active,service.config.jobTimeoutMs,{ELECTRON_RUN_AS_NODE:'1'})
          } catch(error) {
            if(['JOB_CANCELLED','JOB_TIMEOUT'].includes(error.code))throw error
            const failure=new ImagingError('SKP_EXPORT_FAILED',422);failure.cause=error;throw failure
          }
          return {files:['model.skp','skp-report.json'],summary:{...report,...JSON.parse(await readFile(join(active.run,'skp-report.json'),'utf8'))}}
        }
        const worker=fileURLToPath(new URL('./dwg-worker.mjs',import.meta.url))
        const runWorker=mode=>service.command(process.execPath,[worker,mode,active.run],active,service.config.jobTimeoutMs,{ELECTRON_RUN_AS_NODE:'1'})
        const converted=join(active.run,'converted'),check=join(active.run,'verified')
        await mkdir(converted);await mkdir(check)
        try {
          await runWorker('write')
          const path = join(converted, 'model.dwg')
          const bundled = converter.name === 'ACadSharp'
          const environment = bundled ? {} : { QT_QPA_PLATFORM: process.platform === 'darwin' ? 'cocoa' : 'offscreen' }
          const writeArgs = bundled ? ['write', join(active.run, 'cad-mesh.json'), path]
            : [active.run, converted, 'ACAD2018', 'DWG', '0', '1', 'model.dxf']
          await service.command(converter.executable, writeArgs, active, service.config.jobTimeoutMs, environment)
          const handle = await open(path, 'r')
          try {
            const magic=Buffer.alloc(6);await handle.read(magic,0,6,0)
            if (magic.toString() !== 'AC1032') throw new ImagingError('CAD_OUTPUT_INVALID')
          } finally { await handle.close() }
          const readArgs = bundled ? ['read', path, join(check, 'model.dxf')]
            : [converted, check, 'ACAD2018', 'DXF', '0', '1', 'model.dwg']
          await service.command(converter.executable, readArgs, active, service.config.jobTimeoutMs, environment)
          try { await runWorker('verify') }
          catch (error) {
            if (error.code !== 'RECONSTRUCTION_FAILED') throw error
            throw new ImagingError('CAD_OUTPUT_INVALID',422)
          }
          await rename(path,join(active.run,'model.dwg'))
        } catch (error) {
          if (['JOB_CANCELLED','JOB_TIMEOUT'].includes(error.code)) throw error
          if (error instanceof ImagingError && error.code==='CAD_OUTPUT_INVALID') throw error
          const failure=new ImagingError('CAD_CONVERSION_FAILED',422);failure.cause=error;throw failure
        }
        report.layerNaming = 'component'
        report.dwgEngine = converter.name
        await saveJSON(join(active.run, 'cad-report.json'), report)
        return {files:['model.dwg','model.dxf','cad-report.json'],summary:report}
      })
    },
    async print(projectId,args) {
      if (!args || !Number.isFinite(args.lengthMm) || args.lengthMm<=0 || args.lengthMm>10000) throw new ImagingError('PRINT_OPTIONS_INVALID')
      const engine=blender?.available ? blender : await probeBlender()
      if (!engine.available) throw new ImagingError('BLENDER_UNAVAILABLE',503)
      const source=await sourceData(projectId,args.source,'model')
      return service.startTask(projectId,'print',{ source:args.source, sourceSha256:source.sha256, lengthMm:args.lengthMm, sourceApproximation:source.approximation },async active=>{
        const input=join(active.run,`input${source.extension}`);await writeFile(input,source.data,{flag:'wx'})
        const spec=join(active.run,'spec.json');await saveJSON(spec,{mode:'print',input,output:active.run,lengthMm:args.lengthMm,sourceApproximation:source.approximation})
        await runBlender(engine, active, spec, 'print-report.json')
        const report=JSON.parse(await readFile(join(active.run,'print-report.json'),'utf8'))
        if (report.error) throw new ImagingError(report.error,422)
        if (report.closed!==true || report.faces<=0 || report.nonManifoldEdges!==0 || report.volumeMm3<=0) throw new ImagingError('PRINT_NOT_CLOSED',422)
        return {files:['print.stl','print-report.json'],summary:report}
      })
    },
    async render(projectId,args) {
      if (!args || typeof args.prompt!=='string' || !args.prompt.trim() || args.prompt.length>service.config.maxPromptLength || args.confirmSend!==true) throw new ImagingError('RENDER_OPTIONS_INVALID')
      const provider=imageProvider()
      if (!provider) throw new ImagingError('IMAGE_PROVIDER_MISSING',503)
      const inventory=provider.describe(), model=args.model ?? inventory.defaultModel
      if (!inventory.models.includes(model)) throw new ImagingError('IMAGE_MODEL_INVALID')
      const reference=await sourceData(projectId,args.source,'image')
      return service.startTask(projectId,'render',{source:args.source,sourceSha256:reference.sha256,prompt:args.prompt,model},async active=>{
        const result=await provider.generate({prompt:args.prompt,model,n:1},{references:[reference],signal:active.abort.signal})
        if (result.images.length!==1) throw new ImagingError('IMAGE_RESPONSE_INVALID')
        const image=result.images[0], extension={'image/png':'png','image/jpeg':'jpg','image/webp':'webp','image/gif':'gif'}[image.mediaType]
        if (!extension || image.data.length>service.config.maxImageBytes) throw new ImagingError('IMAGE_RESPONSE_INVALID')
        const name=`render.${extension}`
        await writeFile(join(active.run,name),image.data,{flag:'wx'})
        const report={model:result.model,prompt:args.prompt,referenceSha256:reference.sha256,createdAt:new Date().toISOString(),revisedPrompt:image.revisedPrompt ?? null}
        await saveJSON(join(active.run,'render.json'),report)
        return {files:[name,'render.json'],summary:{model:result.model,referenceSha256:reference.sha256}}
      })
    },
  }
}
