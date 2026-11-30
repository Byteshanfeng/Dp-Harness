/** Storage and subprocess regressions use private directories and a deterministic test-only engine. */
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, writeFile, readFile, realpath, symlink, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as pause } from 'node:timers/promises'
import { test } from 'node:test'
import { createImagingService, within } from '../service.mjs'
import { createWorkflow } from '../workflow.mjs'
import { routes } from '../http.mjs'

const photograph = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 1])
test('SKP and DWG apply their format defaults and honor configured limits', () => {
  const root = tmpdir()
  for (const [options, skp, dwg] of [
    [{}, 2000000, 1000000],
    [{ maxCadFaces: 50000 }, 50000, 50000],
    [{ maxCadFaces: 50000, maxDwgFaces: 80000 }, 50000, 80000],
  ]) {
    const { config } = createImagingService({ root, ...options })
    assert.equal(config.maxCadFaces, skp)
    assert.equal(config.maxDwgFaces, dwg)
  }
})

async function fixture(t, settings = {}) {
  const temporary = await realpath(await mkdtemp(join(tmpdir(), 'dsh-imaging-')))
  const directory = join(temporary, 'project'), root = join(temporary, 'host')
  await mkdir(directory)
  const executable = join(temporary, 'engine')
  await writeFile(executable, `#!${process.execPath}\nimport fs from 'node:fs';import path from 'node:path';\nconst args=process.argv.slice(2), value=key=>args[args.indexOf(key)+1];\nif(args.includes('-h')){console.log('COLMAP test engine FeatureExtraction.use_gpu FeatureMatching.use_gpu');process.exit(0)}\n${settings.engine ?? ''}\nif(args[0]==='mapper'){fs.mkdirSync(path.join(value('--output_path'),'0'));fs.writeFileSync(path.join(value('--output_path'),'0','points3D.bin'),'points')}\nif(args[0]==='model_converter')fs.writeFileSync(value('--output_path'),'ply\\nformat ascii 1.0\\nelement vertex 1\\nproperty float x\\nproperty float y\\nproperty float z\\nend_header\\n0 0 0\\n');\n`, { mode: 0o700 })
  const service = createImagingService({ root, colmapExecutable: executable, jobTimeoutMs: 3000, killGraceMs: 50, ...settings.config })
  await service.initialize()
  t.after(async () => { await service.dispose(); await rm(temporary, { recursive: true, force: true }) })
  return { service, directory, root, temporary }
}
async function populate(service, directory) {
  const project = await service.createProject('Test building', directory)
  for (let i = 0; i < 3; i++) await service.addPhoto(project.id, `view-${i}.png`, [photograph])
  return project
}
async function finished(service, projectId) {
  const deadline = Date.now() + 10000
  while (service.active && Date.now() < deadline) await pause(10)
  assert.equal(service.active, null, 'test engine must terminate')
  return (await service.snapshot(projectId)).jobs.at(-1)
}

test('projects isolate imported photographs and reject malformed or oversized input', async t => {
  const { service, directory } = await fixture(t, { config: { maxImageBytes: 12 } })
  const first = await service.createProject('First', directory), second = await service.createProject('Second', directory)
  await service.addPhoto(first.id, '../../client.png', [photograph])
  assert.equal((await service.snapshot(second.id)).photos.length, 0)
  assert.equal((await service.snapshot(first.id)).photos[0].name, '../../client.png')
  await assert.rejects(service.addPhoto(first.id, 'wrong.png', [Buffer.from('not a PNG')]), { code: 'INVALID_IMAGE' })
  await assert.rejects(service.addPhoto(first.id, 'large.png', [Buffer.alloc(13)]), { code: 'IMAGE_TOO_LARGE' })
  assert.equal((await service.snapshot(first.id)).photos.length, 1)
  assert.equal(within(directory, join(directory, '..', 'other')), false)
})

test('photos and assets share the project input quota in both upload orders', async t => {
  const { service, directory } = await fixture(t, { config: { maxImageBytes: 9, maxProjectBytes: 17 } })
  const workflow = createWorkflow(service, () => undefined)
  const model = Buffer.from('v 0 0 0\n')
  const first = await service.createProject('Model first', directory)
  await workflow.addAsset(first.id, 'model', 'mesh.obj', [model, model])
  await assert.rejects(service.addPhoto(first.id, 'view.png', [photograph]), { code: 'PHOTO_LIMIT' })
  assert.equal((await service.snapshot(first.id)).photos.length, 0)
  const second = await service.createProject('Photo first', directory)
  await service.addPhoto(second.id, 'view.png', [photograph])
  await workflow.addAsset(second.id, 'model', 'mesh.obj', [model])
  await assert.rejects(workflow.addAsset(second.id, 'model', 'extra.obj', [model]), { code: 'ASSET_TOO_LARGE' })
  assert.equal((await service.snapshot(second.id)).assets.length, 1)
})

test('service disposal waits for a running Blender inventory process to exit', async t => {
  const { service, temporary } = await fixture(t)
  const marker = join(temporary, 'blender.pid')
  const executable = join(temporary, 'blender')
  await writeFile(executable, `#!${process.execPath}\nimport { writeFileSync } from 'node:fs'\nwriteFileSync(${JSON.stringify(marker)}, String(process.pid))\nsetInterval(() => {}, 1000)\n`, { mode: 0o700 })
  service.config.blenderExecutable = executable
  const inventory = createWorkflow(service, () => undefined).inventory()
  const deadline = Date.now() + 5000
  let pid
  while (Date.now() < deadline && !pid) {
    try { pid = Number(await readFile(marker, 'utf8')) }
    catch (error) { if (error.code !== 'ENOENT') throw error }
    if (!pid) await pause(10)
  }
  assert.ok(pid, 'inventory process started')
  await service.dispose()
  assert.throws(() => process.kill(pid, 0), { code: 'ESRCH' })
  assert.equal((await inventory).blender.available, false)
})

test('a four-stage task persists verified outputs and serves only its allowlisted files', async t => {
  const { service, directory, temporary } = await fixture(t)
  const project = await populate(service, directory)
  const start = await service.start(project.id)
  await assert.rejects(service.start(project.id), { code: 'JOB_BUSY' })
  const job = await finished(service, project.id)
  assert.equal(job.status, 'completed'); assert.equal(job.completedSteps, 4); assert.equal(job.points, 1)
  const response = await service.file(project.id, 'artifact', start.id, 'point-cloud.ply')
  assert.match(await response.text(), /^ply/u)
  await assert.rejects(service.file(project.id, 'artifact', start.id, '../../project.json'), { code: 'ARTIFACT_NOT_FOUND' })
  const photo = (await service.snapshot(project.id)).photos[0]
  const source = join(directory, '.architecture-imaging', project.id, 'photos', `${photo.id}.png`)
  await rm(source)
  await writeFile(join(temporary, 'outside.png'), photograph)
  await symlink(join(temporary, 'outside.png'), source)
  await assert.rejects(service.file(project.id, 'photo', photo.id), { code: 'PATH_OUTSIDE_PROJECT' })
})

test('cancellation waits for the child and never records successful outputs', async t => {
  const { service, directory } = await fixture(t, { engine: "if(args[0]==='feature_extractor')await new Promise(resolve=>setTimeout(resolve,30000));" })
  const project = await populate(service, directory)
  await service.start(project.id)
  await service.cancel(project.id)
  const job = await finished(service, project.id)
  assert.equal(job.status, 'cancelled'); assert.deepEqual(job.artifacts, [])
})

test('timeout, engine failure and missing engine remain visible', async t => {
  const { service, directory } = await fixture(t, { config: { jobTimeoutMs: 80 }, engine: "if(args[0]==='feature_extractor')await new Promise(resolve=>setTimeout(resolve,30000));" })
  const project = await populate(service, directory)
  await service.start(project.id)
  const job = await finished(service, project.id)
  assert.equal(job.status, 'failed'); assert.equal(job.error, 'JOB_TIMEOUT')
  service.config.colmapExecutable = join(directory, 'missing')
  await assert.rejects(service.start(project.id), { code: 'ENGINE_NOT_FOUND' })
})

test('reopening a saved running task marks it interrupted without rerunning it', async t => {
  const { service, directory, root } = await fixture(t)
  const project = await populate(service, directory)
  await service.start(project.id); await finished(service, project.id)
  const metadata = join(directory, '.architecture-imaging', project.id, 'project.json')
  const saved = JSON.parse(await readFile(metadata, 'utf8'))
  saved.jobs[0].status = 'running'; await writeFile(metadata, JSON.stringify(saved))
  const reopened = createImagingService({ root }); await reopened.initialize()
  assert.equal((await reopened.snapshot(project.id)).jobs[0].status, 'interrupted')
  assert.equal(reopened.active, null); await reopened.dispose()
})

test('JSON and streaming routes reject invalid requests and expose stable failure codes', async t => {
  const { service, directory } = await fixture(t)
  const failures = [], handlers = routes(service, error => failures.push(error))
  const control = handlers.find(route => route.path === '/api/architecture-imaging').fetch
  const post = body => control(new Request('http://localhost/api/architecture-imaging', { method: 'POST', body }))
  assert.equal((await post('bad json')).status, 400)
  assert.deepEqual(await (await post('{"action":"deleteEverything"}')).json(), { error: 'INVALID_REQUEST' })
  const created = await post(JSON.stringify({ action: 'create', name: 'API project', directory }))
  assert.equal(created.status, 200)
  assert.equal(handlers.every(route => route.path.startsWith('/api/')), true)
  assert.deepEqual(failures, [])
})
