/** Real Blender regression for touching parts and rejected open print geometry. */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const execute = promisify(execFile)
const blender = process.env.DSH_BLENDER_EXE

function scaledParent(glb, scale) {
  const jsonEnd = 20 + glb.readUInt32LE(12)
  const document = JSON.parse(glb.toString('utf8', 20, jsonEnd))
  const roots = document.scenes[document.scene]
  roots.nodes = [document.nodes.push({ children: roots.nodes, scale }) - 1]
  const json = Buffer.from(JSON.stringify(document))
  const chunk = Buffer.alloc(Math.ceil(json.length / 4) * 4, 0x20)
  json.copy(chunk)
  const transformed = Buffer.concat([glb.subarray(0, 20), chunk, glb.subarray(jsonEnd)])
  transformed.writeUInt32LE(transformed.length, 8)
  transformed.writeUInt32LE(chunk.length, 12)
  return transformed
}
test('model export preserves closed touching parts through GLB preparation and millimeter STL; open geometry is rejected', { skip: !blender, timeout: 60000 }, async t => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-blender-pipeline-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const run = async (name, script, spec) => {
    const directory = join(root, name)
    await mkdir(directory)
    const specification = join(directory, 'spec.json')
    await writeFile(specification, JSON.stringify({ ...spec, output: directory, resolution: 64, samples: 1 }))
    const task = execute(blender, ['--background', '--factory-startup', '--disable-autoexec', '--threads', '1', '--python-exit-code', '1', '--python', fileURLToPath(new URL(`../${script}`, import.meta.url)), '--', specification], { timeout: 15000, maxBuffer: 1024 * 1024 })
    return { directory, task }
  }
  const scene = await run('source', 'building_model.py', { objects: [0, 1].map(x => ({ name: `Part ${x}`, primitive: 'box', position: [x, 0, .5], size: [1, 1, 1], color: [.5, .6, .7], rotation: 0 })), requested: {}, assumptions: '' })
  await scene.task
  const glb = await readFile(join(scene.directory, 'model.glb'))
  const transformed = scaledParent(glb, [10, 1, 1])
  const input = join(root, 'scaled-parent.glb')
  await writeFile(input, transformed)
  const prepared = await run('prepared', 'model_pipeline.py', { mode: 'organize', method: 'preserve', input, lengthMeters: 2 })
  await prepared.task
  const report = JSON.parse(await readFile(join(prepared.directory, 'model-report.json'), 'utf8'))
  assert.equal(report.objects, 2)
  assert.equal(report.closed, true)
  assert.equal(report.nonManifoldEdges, 0)
  assert.ok(Math.abs(Math.max(...report.dimensions) - 2) < 1e-5)
  const printed = await run('printed', 'model_pipeline.py', { mode: 'print', input: join(prepared.directory, 'model.glb'), lengthMm: 100 })
  await printed.task
  const check = JSON.parse(await readFile(join(printed.directory, 'print-report.json'), 'utf8'))
  const stl = await readFile(join(printed.directory, 'print.stl'))
  assert.equal(check.closed, true)
  assert.equal(check.unit, 'mm')
  assert.ok(Math.abs(Math.max(...check.dimensions) - 100) < 1e-4)
  assert.equal(stl.length, 84 + stl.readUInt32LE(80) * 50)
  const minimum = [Infinity, Infinity, Infinity]
  const maximum = [-Infinity, -Infinity, -Infinity]
  for (let triangle = 84; triangle < stl.length; triangle += 50) {
    for (let vertex = 0; vertex < 3; vertex++) {
      for (let axis = 0; axis < 3; axis++) {
        const coordinate = stl.readFloatLE(triangle + 12 + vertex * 12 + axis * 4)
        minimum[axis] = Math.min(minimum[axis], coordinate)
        maximum[axis] = Math.max(maximum[axis], coordinate)
      }
    }
  }
  for (const [axis, expected] of [100, 5, 5].entries()) {
    assert.ok(Math.abs(maximum[axis] - minimum[axis] - expected) < 1e-4)
    assert.ok(Math.abs(check.dimensions[axis] - expected) < 1e-4)
    assert.ok(Math.abs(report.dimensions[axis] - expected / 50) < 1e-5)
  }
  const openMesh = join(root, 'open.obj')
  await writeFile(openMesh, 'v 0 0 0\nv 1 0 0\nv 0 1 0\nf 1 2 3\n')
  const rejected = await run('rejected', 'model_pipeline.py', { mode: 'print', input: openMesh, lengthMm: 100 })
  await assert.rejects(rejected.task)
  const failure = JSON.parse(await readFile(join(rejected.directory, 'print-report.json'), 'utf8'))
  assert.equal(failure.error, 'PRINT_NOT_CLOSED')
  assert.ok(failure.nonManifoldEdges > 0)
  assert.equal(failure.objectsWithIssues.length, 1)
  await assert.rejects(readFile(join(rejected.directory, 'print.stl')), { code: 'ENOENT' })

  const islands = join(root, 'separated-solids.obj'), lines = ['o Assembly']
  for (const [index, y] of [0, 1.00005].entries()) {
    for (const [x, dy, z] of [[0,0,0],[1,0,0],[1,1,0],[0,1,0],[0,0,1],[1,0,1],[1,1,1],[0,1,1]]) lines.push(`v ${x} ${y + dy} ${z}`)
    for (const face of [[1,4,3,2],[5,6,7,8],[1,2,6,5],[2,3,7,6],[3,4,8,7],[4,1,5,8]]) lines.push(`f ${face.map(i=>i+index*8).join(' ')}`)
  }
  await writeFile(islands, lines.join('\n')+'\n')
  const assembly = await run('assembly', 'model_pipeline.py', { mode:'organize',method:'preserve',input:islands,lengthMeters:2.00005 })
  await assembly.task
  const stretched = join(root, 'stretched-assembly.glb')
  await writeFile(stretched, scaledParent(await readFile(join(assembly.directory, 'model.glb')), [100,1,1]))
  const preserved = await run('preserved', 'model_pipeline.py', { mode:'print',input:stretched,lengthMm:100 })
  await preserved.task
  const preservedReport = JSON.parse(await readFile(join(preserved.directory, 'print-report.json')))
  assert.equal(preservedReport.objects, 1);assert.equal(preservedReport.nonManifoldEdges, 0)
  assert.equal(preservedReport.closed, true);assert.equal(preservedReport.faces, 24)
})
