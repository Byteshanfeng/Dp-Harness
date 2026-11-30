/** Durable, project-owned photo inputs and cancellable CPU reconstruction processes. */
import { spawn } from 'node:child_process'
import { randomUUID, createHash } from 'node:crypto'
import { constants, createReadStream } from 'node:fs'
import { access, copyFile, mkdir, open, readFile, readdir, realpath, rename, rm, stat, writeFile } from 'node:fs/promises'
import { delimiter, extname, isAbsolute, join, relative, sep } from 'node:path'
import { Readable } from 'node:stream'

const UUID = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/u
const IMAGE_TYPES = { '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png', '.tif': 'image/tiff', '.tiff': 'image/tiff' }
const ARTIFACTS = new Set(['point-cloud.ply', 'reconstruction.json', 'model.glb', 'model.obj', 'model.blend', 'model-report.json', 'model-view.png', 'print.stl', 'print-report.json', 'render.png', 'render.jpg', 'render.webp', 'render.gif', 'render.json', 'scene-spec.json', 'model.dxf', 'model.dwg', 'cad-report.json', 'model.skp', 'skp-report.json'])
const ACTIVE = new Set(['queued', 'running', 'cancelling'])

/** Deployment limits; maxJobs=0 allows unlimited task history. */
export const defaults = Object.freeze({ odaExecutable: process.platform === 'darwin' ? '/Applications/ODAFileConverter.app/Contents/MacOS/ODAFileConverter' : 'ODAFileConverter', maxCadFaces: 2000000, maxDwgFaces: 1000000, colmapExecutable: 'colmap', preferredModel: 'auto/gpt-6.2-astra', modelingPreset: 'architecture-imaging-modeler', blenderExecutable: 'blender', modelingTimeoutMs: 1200000, maxModelObjects: 300, maxModelPhotos: 6, maxModelStoreys: 200, maxModelCoordinate: 100000, maxModelBytes: 256 * 1024 * 1024, maxAssets: 50, maxPromptLength: 5000, previewResolution: 1024, previewSamples: 32, maxProjects: 100, maxPhotos: 300,
  curveSegments: 96, roofProfileSegments: 8, edgeBevelMillimeters: 5, edgeBevelSegments: 2, textureResolution: 256, maxGeometryCells: 500000, maxEditContextBytes: 196608, maxExpandedObjects: 2000, maxRepeatCount: 256, maxModelOpenings: 128, maxMaterialVariants: 24,
  maxImageBytes: 32 * 1024 * 1024, maxProjectBytes: 1024 * 1024 * 1024, probeTimeoutMs: 15000,
  maxLogBytes: 65536, maxLogLines: 150, jobTimeoutMs: 30 * 60 * 1000, killGraceMs: 3000,
  minPhotos: 3, maxJobs: 0, maxThreads: 4, maxImageSize: 2000, maxPreviewBytes: 50 * 1024 * 1024 })

/** Operation error whose code is translated by the workbench. */
export class ImagingError extends Error {
  /** @param {string} code - Stable failure code. @param {number} status - HTTP status. */
  constructor(code, status = 400) { super(code); this.code = code; this.status = status }
}

/** @param {string} root - Canonical directory. @param {string} path - Candidate. @returns {boolean} Containment. */
export function within(root, path) {
  const part = relative(root, path)
  return part !== '..' && !part.startsWith(`..${sep}`) && !isAbsolute(part)
}

function id(value) {
  if (typeof value !== 'string' || !UUID.test(value)) throw new ImagingError('INVALID_ID')
  return value
}

async function atomicJson(path, value) {
  const temporary = `${path}.${randomUUID()}.tmp`
  try { await writeFile(temporary, `${JSON.stringify(value, null, 2)}\n`, { flag: 'wx', mode: 0o600 }); await rename(temporary, path) }
  finally { await rm(temporary, { force: true }) }
}

function validateProject(value, projectId) {
  if (!value || value.schemaVersion !== 1 || value.id !== projectId || typeof value.name !== 'string'
    || !Array.isArray(value.photos) || !Array.isArray(value.jobs) || !isAbsolute(value.directory)) throw new ImagingError('INVALID_PROJECT_DATA', 409)
  for (const photo of value.photos) {
    id(photo.id)
    if (typeof photo.name !== 'string' || !Object.hasOwn(IMAGE_TYPES, photo.extension)
      || !Number.isSafeInteger(photo.bytes) || photo.bytes <= 0 || !/^[a-f0-9]{64}$/u.test(photo.sha256)) throw new ImagingError('INVALID_PROJECT_DATA', 409)
  }
  if (value.assets !== undefined && !Array.isArray(value.assets)) throw new ImagingError('INVALID_PROJECT_DATA', 409)
  for (const asset of value.assets ?? []) {
    id(asset.id)
    if (!['model', 'reference'].includes(asset.kind) || typeof asset.name !== 'string' || !['.obj','.glb','.ply','.stl','.jpg','.jpeg','.png','.webp'].includes(asset.extension)
      || !Number.isSafeInteger(asset.bytes) || asset.bytes <= 0 || !/^[a-f0-9]{64}$/u.test(asset.sha256)) throw new ImagingError('INVALID_PROJECT_DATA', 409)
  }
  for (const job of value.jobs) {
    id(job.id)
    if (job.sessionId !== undefined && (typeof job.sessionId !== 'string' || !job.sessionId.trim())) throw new ImagingError('INVALID_PROJECT_DATA', 409)
    if (!['queued', 'running', 'cancelling', 'completed', 'failed', 'cancelled', 'interrupted'].includes(job.status)
      || !Array.isArray(job.logs) || job.logs.some(line => typeof line !== 'string')
      || typeof job.startedAt !== 'string' || !Number.isFinite(Date.parse(job.startedAt)) || ![1, 4].includes(job.totalSteps)
      || ![undefined, 'reconstruction', 'organize', 'print', 'render', 'modeling', 'cad'].includes(job.kind)
      || !Number.isInteger(job.completedSteps) || job.completedSteps < 0 || job.completedSteps > job.totalSteps
      || !Array.isArray(job.artifacts)) throw new ImagingError('INVALID_PROJECT_DATA', 409)
    for (const artifact of job.artifacts) {
      if (!ARTIFACTS.has(artifact.name)
        || !Number.isSafeInteger(artifact.bytes) || artifact.bytes <= 0) throw new ImagingError('INVALID_PROJECT_DATA', 409)
    }
    if (job.status === 'completed' && (job.kind === undefined || job.kind === 'reconstruction') && (!Number.isSafeInteger(job.points) || job.points <= 0
      || !['point-cloud.ply', 'reconstruction.json'].every(name => job.artifacts.some(item => item.name === name)))) throw new ImagingError('INVALID_PROJECT_DATA', 409)
  }
  return value
}

/**
 * Own all mutations through a serial queue; long-running child processes never hold the queue.
 * @param {object} config - Validated plugin configuration.
 * @returns {ImagingService} One isolated Host service.
 */
export function createImagingService(config) {
  const resolved = { ...defaults, ...config,
    maxDwgFaces: config.maxDwgFaces ?? config.maxCadFaces ?? defaults.maxDwgFaces,
    maxCadFaces: config.maxCadFaces ?? defaults.maxCadFaces,
  }
  if (typeof resolved.root !== 'string' || !isAbsolute(resolved.root)
    || typeof resolved.preferredModel !== 'string' || !resolved.preferredModel.trim()
    || typeof resolved.modelingPreset !== 'string' || !resolved.modelingPreset.trim()
    || typeof resolved.blenderExecutable !== 'string' || !resolved.blenderExecutable.trim()
    || typeof resolved.odaExecutable !== 'string' || !resolved.odaExecutable.trim()
    || typeof resolved.colmapExecutable !== 'string' || !resolved.colmapExecutable.trim()) throw new ImagingError('INVALID_CONFIGURATION')
  for (const key of Object.keys(defaults).filter(key => typeof defaults[key] === 'number')) {
    if (!Number.isSafeInteger(resolved[key]) || resolved[key] < (key === 'maxJobs' ? 0 : 1)) throw new ImagingError('INVALID_CONFIGURATION')
  }
  if (resolved.curveSegments < 12 || resolved.curveSegments > 512 || resolved.textureResolution > 1024) throw new ImagingError('INVALID_CONFIGURATION')
  if (resolved.roofProfileSegments > 16 || resolved.edgeBevelSegments > 4 || resolved.edgeBevelMillimeters > 100) throw new ImagingError('INVALID_CONFIGURATION')
  if (resolved.minPhotos > resolved.maxPhotos || resolved.maxImageBytes > resolved.maxProjectBytes) throw new ImagingError('INVALID_CONFIGURATION')
  return new ImagingService(resolved)
}

class ImagingService {
  constructor(config) {
    this.config = config
    this.catalog = []
    this.pending = Promise.resolve()
    this.active = null
    this.closing = false
    this.engine = { available: false, code: 'ENGINE_UNCHECKED' }
    this.probing = null
    this.probeChildren = new Map()
    this.unsaved = new Map()
  }

  async initialize() {
    if (!isAbsolute(this.config.root)) throw new ImagingError('INVALID_DIRECTORY')
    await mkdir(this.config.root, { recursive: true })
    this.root = await realpath(this.config.root)
    try {
      const value = JSON.parse(await readFile(join(this.root, 'projects.json'), 'utf8'))
      if (value.schemaVersion !== 1 || !Array.isArray(value.projects)) throw new ImagingError('INVALID_PROJECT_DATA')
      for (const entry of value.projects) {
        id(entry.id)
        if (typeof entry.directory !== 'string' || !isAbsolute(entry.directory)) throw new ImagingError('INVALID_PROJECT_DATA')
      }
      this.catalog = value.projects
    } catch (error) {
      if (error.code !== 'ENOENT') throw error
    }
    for (const entry of this.catalog) {
      try {
        const { project, folder } = await this.readProject(entry.id)
        let changed = false
        for (const job of project.jobs) if (ACTIVE.has(job.status)) {
          job.status = 'interrupted'; job.error = 'JOB_INTERRUPTED'; changed = true
        }
        if (changed) await atomicJson(join(folder, 'project.json'), project)
      } catch (error) {
        // Unavailable project files remain listed so the owner can restore their original directory.
        entry.error = error instanceof ImagingError ? error.code : 'PROJECT_UNAVAILABLE'
      }
    }
  }

  serial(operation) {
    if (this.closing) return Promise.reject(new ImagingError('SERVICE_STOPPING', 503))
    const request = this.pending.then(operation)
    // Each caller receives its rejection; the queue must still accept the next independent operation.
    this.pending = request.then(() => {}, () => {})
    return request
  }

  async readProject(projectId) {
    id(projectId)
    const entry = this.catalog.find(item => item.id === projectId)
    if (!entry) throw new ImagingError('PROJECT_NOT_FOUND', 404)
    const directory = await realpath(entry.directory)
    const folder = await realpath(join(directory, '.architecture-imaging', projectId))
    if (!within(directory, folder)) throw new ImagingError('PATH_OUTSIDE_PROJECT', 403)
    const metadata = await realpath(join(folder, 'project.json'))
    if (!within(folder, metadata)) throw new ImagingError('PATH_OUTSIDE_PROJECT', 403)
    const project = validateProject(JSON.parse(await readFile(metadata, 'utf8')), projectId)
    if (project.directory !== directory) throw new ImagingError('INVALID_PROJECT_DATA', 409)
    return { project, folder }
  }

  async childDirectory(folder, name) {
    const path = await realpath(join(folder, name))
    if (!within(folder, path)) throw new ImagingError('PATH_OUTSIDE_PROJECT', 403)
    return path
  }

  async listProjects() {
    return Promise.all(this.catalog.map(async entry => {
      try {
        const { project } = await this.readProject(entry.id)
        return { id: project.id, name: project.name, directory: project.directory, photos: project.photos.length,
          lastJob: project.jobs.at(-1)?.status ?? null }
      } catch (error) {
        return { id: entry.id, name: entry.name ?? entry.id, directory: entry.directory,
          error: error instanceof ImagingError ? error.code : 'PROJECT_UNAVAILABLE' }
      }
    }))
  }

  async snapshot(projectId) {
    const { project } = await this.readProject(projectId)
    if (this.active?.projectId === projectId) project.jobs = project.jobs.map(job => job.id === this.active.job.id ? structuredClone(this.active.job) : job)
    if (this.unsaved.has(projectId)) {
      const unsaved = this.unsaved.get(projectId)
      project.jobs = project.jobs.map(job => job.id === unsaved.id ? structuredClone(unsaved) : job)
    }
    return project
  }

  createProject(name, selectedDirectory) {
    return this.serial(async () => {
      if (typeof name !== 'string' || !name.trim() || name.length > 120 || typeof selectedDirectory !== 'string'
        || !isAbsolute(selectedDirectory)) throw new ImagingError('INVALID_DIRECTORY')
      if (this.catalog.length >= this.config.maxProjects) throw new ImagingError('PROJECT_LIMIT')
      const directory = await realpath(selectedDirectory)
      if (!(await stat(directory)).isDirectory()) throw new ImagingError('INVALID_DIRECTORY')
      const container = join(directory, '.architecture-imaging')
      await mkdir(container, { recursive: true })
      if (!within(directory, await realpath(container))) throw new ImagingError('PATH_OUTSIDE_PROJECT', 403)
      const projectId = randomUUID(), folder = join(container, projectId)
      await mkdir(folder)
      await mkdir(join(folder, 'photos')); await mkdir(join(folder, 'jobs'))
      const project = { schemaVersion: 1, id: projectId, name: name.trim(), directory, createdAt: new Date().toISOString(), photos: [], jobs: [] }
      await atomicJson(join(folder, 'project.json'), project)
      const entry = { id: projectId, name: project.name, directory }
      await atomicJson(join(this.root, 'projects.json'), { schemaVersion: 1, projects: [...this.catalog, entry] })
      this.catalog.push(entry)
      return project
    })
  }

  remainingInputBytes(project) {
    const used = [...project.photos, ...(project.assets ?? [])].reduce((sum, item) => sum + item.bytes, 0)
    return this.config.maxProjectBytes - used
  }

  addPhoto(projectId, name, chunks, signal) {
    return this.serial(async () => {
      if (typeof name !== 'string' || !name || name.length > 250) throw new ImagingError('INVALID_IMAGE')
      const extension = extname(name).toLowerCase()
      if (!Object.hasOwn(IMAGE_TYPES, extension)) throw new ImagingError('INVALID_IMAGE')
      const { project, folder } = await this.readProject(projectId)
      if (this.active?.projectId === projectId) throw new ImagingError('JOB_BUSY', 409)
      if (project.photos.length >= this.config.maxPhotos) throw new ImagingError('PHOTO_LIMIT')
      const remainingBytes = this.remainingInputBytes(project)
      const photoId = randomUUID(), photos = await this.childDirectory(folder, 'photos')
      const path = join(photos, `${photoId}${extension}`), hash = createHash('sha256')
      const file = await open(path, 'wx', 0o600)
      let bytes = 0, header = Buffer.alloc(0), committed = false, closed = false
      try {
        for await (const chunk of chunks) {
          signal?.throwIfAborted()
          bytes += chunk.length
          if (bytes > this.config.maxImageBytes) throw new ImagingError('IMAGE_TOO_LARGE', 413)
          if (bytes > remainingBytes) throw new ImagingError('PHOTO_LIMIT', 413)
          if (header.length < 16) header = Buffer.concat([header, chunk.subarray(0, 16 - header.length)])
          hash.update(chunk)
          await file.writeFile(chunk)
        }
        const jpeg = header[0] === 255 && header[1] === 216 && header[2] === 255
        const png = header.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))
        const tiff = ['49492a00', '4d4d002a'].includes(header.subarray(0, 4).toString('hex'))
        if (!bytes || !((['.jpg', '.jpeg'].includes(extension) && jpeg) || extension === '.png' && png || ['.tif', '.tiff'].includes(extension) && tiff)) throw new ImagingError('INVALID_IMAGE')
        await file.close()
        closed = true
        project.photos.push({ id: photoId, name, extension, bytes, sha256: hash.digest('hex') })
        await atomicJson(join(folder, 'project.json'), project)
        committed = true
        return project
      } finally {
        if (!closed) await file.close()
        if (!committed) await rm(path, { force: true })
      }
    })
  }

  removePhoto(projectId, photoId) {
    return this.serial(async () => {
      id(photoId)
      if (this.active?.projectId === projectId) throw new ImagingError('JOB_BUSY', 409)
      const { project, folder } = await this.readProject(projectId)
      const photo = project.photos.find(item => item.id === photoId)
      if (!photo) throw new ImagingError('PHOTO_NOT_FOUND', 404)
      const path = join(await this.childDirectory(folder, 'photos'), `${photoId}${photo.extension}`)
      await rm(path, { force: true })
      project.photos = project.photos.filter(item => item.id !== photoId)
      await atomicJson(join(folder, 'project.json'), project)
      return project
    })
  }

  async probe() {
    if (this.probing) return this.probing
    this.probing = (async () => {
      try {
        const requested = this.config.colmapExecutable
        let executable
        for (const candidate of isAbsolute(requested) ? [requested] : (process.env.PATH ?? '').split(delimiter).map(part => join(part, requested))) {
          try { await access(candidate, constants.X_OK); executable = await realpath(candidate); break }
          catch (error) { if (!['ENOENT', 'EACCES', 'ENOTDIR'].includes(error.code)) throw error }
        }
        if (!executable) throw new ImagingError('ENGINE_NOT_FOUND', 503)
        const help = await this.command(executable, ['-h'], null, this.config.probeTimeoutMs)
        const feature = await this.command(executable, ['feature_extractor', '-h'], null, this.config.probeTimeoutMs)
        const match = await this.command(executable, ['exhaustive_matcher', '-h'], null, this.config.probeTimeoutMs)
        this.engine = { available: true, executable, version: help.split('\n').find(line => /COLMAP/iu.test(line)) ?? 'COLMAP',
          feature: feature.includes('FeatureExtraction.use_gpu') ? 'FeatureExtraction' : 'SiftExtraction',
          matching: match.includes('FeatureMatching.use_gpu') ? 'FeatureMatching' : 'SiftMatching', mode: 'sparse-cpu' }
      } catch (error) {
        this.engine = { available: false, code: error.code === 'ENGINE_NOT_FOUND' || error.code === 'ENOENT' ? 'ENGINE_NOT_FOUND' : 'ENGINE_UNAVAILABLE' }
      } finally { this.probing = null }
      return this.engine
    })()
    return this.probing
  }

  async command(executable, args, active, timeoutMs = this.config.jobTimeoutMs, environment = {}) {
    if (active?.cancelled || this.closing) throw new ImagingError('JOB_CANCELLED', 409)
    return new Promise((accept, reject) => {
      const child = spawn(executable, args, { shell: false, windowsHide: true, detached: process.platform !== 'win32',
        env: { ...process.env, PYTHONDONTWRITEBYTECODE: '1', QT_QPA_PLATFORM: 'offscreen', ...environment }, stdio: ['ignore', 'pipe', 'pipe'] })
      if (active) active.child = child
      let output = '', failure, timedOut = false, killTimer
      const terminate = () => {
        if (child.pid === undefined || killTimer !== undefined) return
        try { if (process.platform === 'win32') child.kill('SIGTERM'); else process.kill(-child.pid, 'SIGTERM') }
        catch (error) { if (error.code !== 'ESRCH') failure = error }
        killTimer = setTimeout(() => {
          try { if (process.platform === 'win32') child.kill('SIGKILL'); else process.kill(-child.pid, 'SIGKILL') }
          catch (error) { if (error.code !== 'ESRCH') failure = error }
        }, this.config.killGraceMs)
      }
      if (active) active.terminate = terminate
      else this.probeChildren.set(terminate, new Promise(resolve => child.once('close', resolve)))
      const timer = setTimeout(() => { timedOut = true; terminate() }, timeoutMs)
      const collect = chunk => {
        const text = chunk.toString('utf8')
        output = (output + text).slice(-this.config.maxLogBytes)
        if (active) active.job.logs = [...active.job.logs, ...text.split(/\r?\n/u).filter(Boolean).map(line => line.slice(-500))].slice(-this.config.maxLogLines)
      }
      child.stdout.on('data', collect); child.stderr.on('data', collect)
      child.once('error', error => { failure = error })
      child.once('close', code => {
        this.probeChildren.delete(terminate)
        clearTimeout(timer); clearTimeout(killTimer)
        if (active) { active.child = null; active.terminate = null }
        if (active?.cancelled || this.closing) reject(new ImagingError('JOB_CANCELLED', 409))
        else if (timedOut) reject(new ImagingError('JOB_TIMEOUT', 504))
        else if (failure) reject(failure)
        else if (code !== 0) reject(new ImagingError('RECONSTRUCTION_FAILED', 422))
        else accept(output)
      })
    })
  }

  async start(projectId) {
    const engine = await this.probe()
    if (!engine.available) throw new ImagingError(engine.code, 503)
    return this.serial(async () => {
      if (this.active) throw new ImagingError('JOB_BUSY', 409)
      if (this.unsaved.has(projectId)) throw new ImagingError('SAVE_FAILED', 409)
      const { project, folder } = await this.readProject(projectId)
      if (project.photos.length < this.config.minPhotos) throw new ImagingError('MORE_PHOTOS_REQUIRED')
      if (this.config.maxJobs && project.jobs.length >= this.config.maxJobs) throw new ImagingError('JOB_LIMIT')
      const job = { id: randomUUID(), status: 'queued', stage: 'queued', completedSteps: 0, totalSteps: 4,
        startedAt: new Date().toISOString(), logs: [], artifacts: [], mode: 'sparse-cpu', photoCount: project.photos.length }
      const run = join(await this.childDirectory(folder, 'jobs'), job.id)
      await mkdir(run); await mkdir(join(run, 'images')); await mkdir(join(run, 'sparse'))
      const photos = await this.childDirectory(folder, 'photos')
      for (const photo of project.photos) {
        const source = await realpath(join(photos, `${photo.id}${photo.extension}`))
        if (!within(photos, source)) throw new ImagingError('PATH_OUTSIDE_PROJECT', 403)
        await copyFile(source, join(run, 'images', `${photo.id}${photo.extension}`), constants.COPYFILE_EXCL)
        if (createHash('sha256').update(await readFile(join(run, 'images', `${photo.id}${photo.extension}`))).digest('hex') !== photo.sha256) throw new ImagingError('IMAGE_CHANGED', 409)
      }
      project.jobs.push(job)
      await atomicJson(join(folder, 'project.json'), project)
      const active = { projectId, job, run, cancelled: false, child: null, terminate: null, promise: null }
      this.active = active
      active.promise = this.reconstruct(active, engine).finally(() => { if (this.active === active) this.active = null })
      return structuredClone(job)
    })
  }

  async persistJob(active) {
    const { project, folder } = await this.readProject(active.projectId)
    project.jobs = project.jobs.map(job => job.id === active.job.id ? structuredClone(active.job) : job)
    await atomicJson(join(folder, 'project.json'), project)
  }

  async reconstruct(active, engine) {
    const { job, run } = active, db = join(run, 'database.db'), images = join(run, 'images'), sparse = join(run, 'sparse')
    const steps = [
      ['features', ['feature_extractor', '--database_path', db, '--image_path', images, `--${engine.feature}.use_gpu`, '0',
        `--${engine.feature}.num_threads`, String(this.config.maxThreads), `--${engine.feature}.max_image_size`, String(this.config.maxImageSize)]],
      ['matching', ['exhaustive_matcher', '--database_path', db, `--${engine.matching}.use_gpu`, '0', `--${engine.matching}.num_threads`, String(this.config.maxThreads)]],
      ['mapping', ['mapper', '--database_path', db, '--image_path', images, '--output_path', sparse, '--Mapper.num_threads', String(this.config.maxThreads)]],
    ]
    try {
      for (const [stage, args] of steps) {
        job.status = 'running'; job.stage = stage
        await this.serial(() => this.persistJob(active))
        await this.command(engine.executable, args, active)
        job.completedSteps += 1
      }
      const models = []
      for (const entry of await readdir(sparse, { withFileTypes: true })) {
        if (!entry.isDirectory() || !/^\d+$/u.test(entry.name)) continue
        const candidate = await realpath(join(sparse, entry.name))
        if (!within(run, candidate)) throw new ImagingError('PATH_OUTSIDE_PROJECT', 403)
        try { models.push({ path: candidate, bytes: (await stat(join(candidate, 'points3D.bin'))).size }) }
        catch (error) { if (error.code !== 'ENOENT') throw error }
      }
      models.sort((a, b) => b.bytes - a.bytes)
      if (!models.length) throw new ImagingError('NO_RECONSTRUCTION', 422)
      job.stage = 'exporting'
      await this.serial(() => this.persistJob(active))
      await this.command(engine.executable, ['model_converter', '--input_path', models[0].path, '--output_path', join(run, 'point-cloud.ply'), '--output_type', 'PLY'], active)
      const file = await open(join(run, 'point-cloud.ply'), 'r')
      let header
      try { const buffer = Buffer.alloc(8192); const result = await file.read(buffer); header = buffer.subarray(0, result.bytesRead).toString('ascii') }
      finally { await file.close() }
      const points = Number(/element vertex (\d+)/u.exec(header)?.[1])
      if (!Number.isSafeInteger(points) || points <= 0) throw new ImagingError('NO_RECONSTRUCTION', 422)
      job.points = points; job.components = models.length
      await atomicJson(join(run, 'reconstruction.json'), { schemaVersion: 1, projectId: active.projectId, jobId: job.id,
        engine: engine.version, mode: job.mode, points, components: models.length, scale: 'unscaled', inputPhotos: job.photoCount })
      for (const name of ['point-cloud.ply', 'reconstruction.json']) job.artifacts.push({ name, bytes: (await stat(join(run, name))).size })
      job.completedSteps = 4; job.status = 'completed'; job.stage = 'completed'
    } catch (error) {
      job.status = active.cancelled || error.code === 'JOB_CANCELLED' ? 'cancelled' : 'failed'
      job.stage = job.status; job.error = error instanceof ImagingError ? error.code : 'RECONSTRUCTION_FAILED'
      job.logs.push(error.message)
    } finally {
      job.finishedAt = new Date().toISOString()
      try {
        if (this.closing) { await this.pending; await this.persistJob(active) }
        else await this.serial(() => this.persistJob(active))
      } catch (error) {
        job.status = 'failed'; job.error = 'SAVE_FAILED'; this.unsaved.set(active.projectId, structuredClone(job)); this.config.onError?.(error)
      }
    }
  }

  async cancel(projectId) {
    if (this.active?.projectId !== id(projectId)) throw new ImagingError('NO_ACTIVE_JOB', 409)
    this.active.cancelled = true; this.active.job.status = 'cancelling'; this.active.abort?.abort(); this.active.terminate?.()
    return structuredClone(this.active.job)
  }

  async file(projectId, kind, fileId, name) {
    const { project, folder } = await this.readProject(projectId)
    let path, permitted, mime = 'application/octet-stream'
    if (kind === 'photo') {
      const photo = project.photos.find(item => item.id === id(fileId))
      if (!photo) throw new ImagingError('PHOTO_NOT_FOUND', 404)
      permitted = await this.childDirectory(folder, 'photos')
      path = join(permitted, `${photo.id}${photo.extension}`)
      mime = IMAGE_TYPES[photo.extension]
    } else if (kind === 'asset') {
      const asset = (project.assets ?? []).find(item => item.id === id(fileId))
      if (!asset) throw new ImagingError('ARTIFACT_NOT_FOUND', 404)
      permitted = await this.childDirectory(folder, 'assets')
      path = join(permitted, `${asset.id}${asset.extension}`)
      mime = IMAGE_TYPES[asset.extension] ?? (asset.extension === '.webp' ? 'image/webp' : mime)
    } else if (kind === 'artifact') {
      const job = project.jobs.find(item => item.id === id(fileId))
      if (!job || job.status !== 'completed' || !job.artifacts.some(item => item.name === name)) throw new ImagingError('ARTIFACT_NOT_FOUND', 404)
      const jobs = await this.childDirectory(folder, 'jobs')
      permitted = await realpath(join(jobs, job.id))
      if (!within(jobs, permitted)) throw new ImagingError('PATH_OUTSIDE_PROJECT', 403)
      path = join(permitted, name)
      mime = IMAGE_TYPES[extname(name)] ?? ({ '.webp':'image/webp', '.gif':'image/gif', '.json':'application/json', '.glb':'model/gltf-binary' }[extname(name)] ?? mime)
    } else throw new ImagingError('ARTIFACT_NOT_FOUND', 404)
    const actual = await realpath(path)
    if (!within(permitted, actual) || !(await stat(actual)).isFile()) throw new ImagingError('PATH_OUTSIDE_PROJECT', 403)
    return new Response(Readable.toWeb(createReadStream(actual)), { headers: { 'content-type': mime,
      'cache-control': 'no-store', 'x-content-type-options': 'nosniff' } })
  }

  async startTask(projectId, kind, inputs, operation) {
    return this.serial(async () => {
      if (this.active) throw new ImagingError('JOB_BUSY', 409)
      if (this.unsaved.has(projectId)) throw new ImagingError('SAVE_FAILED', 409)
      const { project, folder } = await this.readProject(projectId)
      if (this.config.maxJobs && project.jobs.length >= this.config.maxJobs) throw new ImagingError('JOB_LIMIT')
      const job = { id: randomUUID(), kind, inputs, status: 'queued', stage: kind, completedSteps: 0,
        totalSteps: 1, startedAt: new Date().toISOString(), logs: [], artifacts: [] }
      const run = join(await this.childDirectory(folder, 'jobs'), job.id)
      await mkdir(run)
      project.jobs.push(job)
      await atomicJson(join(folder, 'project.json'), project)
      const active = { projectId, job, run, cancelled: false, child: null, terminate: null, abort: new AbortController(), promise: null }
      this.active = active
      active.promise = (async () => {
        try {
          job.status = 'running'
          await this.serial(() => this.persistJob(active))
          const result = await operation(active)
          active.abort.signal.throwIfAborted()
          if (active.cancelled || this.closing) throw new ImagingError('JOB_CANCELLED')
          for (const name of result.files) {
            if (!ARTIFACTS.has(name)) throw new ImagingError('ARTIFACT_NOT_FOUND')
            const data = await readFile(join(run, name))
            if (!data.length) throw new ImagingError('OUTPUT_INVALID')
            job.artifacts.push({ name, bytes: data.length, sha256: createHash('sha256').update(data).digest('hex') })
          }
          job.summary = result.summary; job.completedSteps = 1; job.status = 'completed'; job.stage = 'completed'
        } catch (error) {
          job.status = active.cancelled || this.closing ? 'cancelled' : 'failed'
          job.error = typeof error.code === 'string' && /^[A-Z_]+$/u.test(error.code) ? error.code : 'OPERATION_FAILED'
          job.stage = job.status; job.artifacts = []
          if (error instanceof ImagingError || error.name === 'ImageProviderError') job.logs.push(job.error)
          else { job.logs.push('OPERATION_FAILED'); this.config.onError?.(error) }
        } finally {
          job.finishedAt = new Date().toISOString()
          try {
            if (this.closing) { await this.pending; await this.persistJob(active) }
            else await this.serial(() => this.persistJob(active))
          } catch (error) {
            job.status = 'failed'; job.error = 'SAVE_FAILED'; this.unsaved.set(projectId, structuredClone(job)); this.config.onError?.(error)
          }
        }
      })().finally(() => { if (this.active === active) this.active = null })
      return structuredClone(job)
    })
  }

  async dispose() {
    if (this.active) { this.active.cancelled = true; this.active.abort?.abort(); this.active.terminate?.() }
    this.closing = true
    for (const terminate of this.probeChildren.keys()) terminate()
    await Promise.all(this.probeChildren.values())
    await this.pending
    await this.active?.promise
    await this.probing
  }
}
