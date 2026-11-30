/** Exercise packaged executables with local geometry, native files and CPU rendering. */
import { execFile } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { parseArgs, promisify } from 'node:util'
import { externalToolsEnvironment } from '../src/external-tools.ts'

const execute = promisify(execFile)

function engineResult(path: string): { version: string; volume: number } {
  const data: unknown = JSON.parse(readFileSync(path, 'utf8'))
  if (data === null || typeof data !== 'object' || !('version' in data) || typeof data.version !== 'string'
    || data.version === '' || !('volume' in data) || typeof data.volume !== 'number' || !Number.isFinite(data.volume)) {
    throw new Error(`Architecture acceptance: invalid engine result ${path}`)
  }
  return { version: data.version, volume: data.volume }
}

/**
 * Verify the complete geometry engines with system-only PATH and separate configuration directories.
 * @param directory - Materialized external-tools directory.
 * @param output - Retained acceptance evidence directory, or a disposable directory when absent.
 * @returns Engine versions and generated output sizes.
 */
export async function smokeArchitectureSoftware(directory: string, output?: string): Promise<{
  blender: string
  freecad?: string
  files: Readonly<Record<string, number>>
}> {
  const environment = externalToolsEnvironment(directory, {
    ...Object.fromEntries(Object.entries(process.env)
      .filter(([name]) => !/FREECAD_BIN|DSH_BLENDER_EXE|KEY|SECRET|TOKEN|PASSWORD|PYTHON|CONDA|VIRTUAL_ENV|DYLD_/iu.test(name))),
    PATH: process.platform === 'darwin' ? '/usr/bin:/bin:/usr/sbin:/sbin' : process.env.PATH,
  })
  const blender = environment.DSH_BLENDER_EXE
  const freecad = environment.FREECAD_BIN
  if (blender === undefined) throw new Error('Architecture acceptance requires bundled Blender')
  const workspace = output === undefined ? mkdtempSync(join(tmpdir(), 'dsh-architecture-engines-')) : resolve(output)
  mkdirSync(workspace, { recursive: true })
  environment.BLENDER_USER_CONFIG = join(workspace, 'blender-config')
  const blenderScript = join(workspace, 'blender-smoke.py')
  const freecadScript = join(workspace, 'freecad-smoke.py')
  const quoted = JSON.stringify(workspace)
  try {
    writeFileSync(blenderScript, `import bpy, bmesh, json, os
root = ${quoted}
bpy.ops.wm.read_factory_settings(use_empty=True)
bpy.ops.mesh.primitive_cube_add(size=1)
box=bpy.context.object
box.dimensions=(2,3,4)
bpy.ops.object.transform_apply(location=False,rotation=False,scale=True)
mesh=bmesh.new()
mesh.from_mesh(box.data)
volume=abs(mesh.calc_volume())
mesh.free()
bpy.ops.wm.save_as_mainfile(filepath=os.path.join(root,'building.blend'))
bpy.ops.export_scene.gltf(filepath=os.path.join(root,'building.glb'),export_format='GLB')
scene=bpy.context.scene
scene.render.engine='CYCLES'
scene.cycles.device='CPU'
scene.cycles.samples=1
scene.cycles.use_denoising=False
scene.render.resolution_x=32
scene.render.resolution_y=32
scene.render.resolution_percentage=100
bpy.ops.object.camera_add(location=(7,-8,6))
camera=bpy.context.object
camera.rotation_euler=(-camera.location).to_track_quat('-Z','Y').to_euler()
scene.camera=camera
bpy.ops.object.light_add(type='AREA',location=(3,-4,7))
bpy.context.object.data.energy=1000
scene.render.filepath=os.path.join(root,'building.png')
bpy.ops.render.render(write_still=True)
bpy.ops.wm.open_mainfile(filepath=os.path.join(root,'building.blend'))
assert len([obj for obj in bpy.data.objects if obj.type=='MESH'])==1
bpy.ops.wm.read_factory_settings(use_empty=True)
bpy.ops.import_scene.gltf(filepath=os.path.join(root,'building.glb'))
assert len([obj for obj in bpy.data.objects if obj.type=='MESH'])==1
with open(os.path.join(root,'blender.json'),'w') as f: json.dump({'version':bpy.app.version_string,'volume':volume},f)
`)
    if (freecad) writeFileSync(freecadScript, `import FreeCAD as App, Part, json, os
root = ${quoted}
doc=App.newDocument('ArchitectureAcceptance')
box=doc.addObject('PartDesign::Feature','Building')
box.Shape=Part.makeBox(2,3,4)
doc.recompute()
Part.export([box],os.path.join(root,'building.step'))
doc.saveAs(os.path.join(root,'building.FCStd'))
volume=box.Shape.Volume
App.closeDocument(doc.Name)
restored=App.openDocument(os.path.join(root,'building.FCStd'))
assert abs(restored.getObject('Building').Shape.Volume-volume)<1e-8
shape=Part.Shape()
shape.read(os.path.join(root,'building.step'))
assert abs(shape.Volume-volume)<1e-8
with open(os.path.join(root,'freecad.json'),'w') as f: json.dump({'version':'.'.join(App.Version()[:3]),'volume':volume},f)
App.closeDocument(restored.Name)
`)
    await execute(blender, ['--background', '--factory-startup', '--threads', '1', '--python', blenderScript], {
      env: environment, cwd: workspace, timeout: 180_000, maxBuffer: 4 * 1024 * 1024,
    })
    if (freecad) await execute(freecad, ['-u', join(workspace, 'freecad-user.cfg'), '-s', join(workspace, 'freecad-system.cfg'), freecadScript], {
      env: environment, cwd: workspace, timeout: 180_000, maxBuffer: 4 * 1024 * 1024,
    })
    const blenderResult = engineResult(join(workspace, 'blender.json'))
    const freecadResult = freecad && engineResult(join(workspace, 'freecad.json'))
    if (Math.abs(blenderResult.volume - 24) > 1e-8 || (freecadResult && Math.abs(freecadResult.volume - 24) > 1e-8)) {
      throw new Error('Architecture acceptance: unexpected box volume')
    }
    const files = Object.fromEntries(['building.blend', 'building.glb', 'building.png', ...(freecad ? ['building.step', 'building.FCStd'] : [])]
      .map(name => [name, statSync(join(workspace, name)).size]))
    if (Object.values(files).some(bytes => bytes === 0)) throw new Error('Architecture acceptance: an output file is empty')
    const result = { blender: blenderResult.version, ...(freecadResult ? { freecad: freecadResult.version } : {}), files }
    writeFileSync(join(workspace, 'acceptance.json'), `${JSON.stringify(result, null, 2)}\n`)
    return result
  } finally {
    if (output === undefined) rmSync(workspace, { recursive: true, force: true })
  }
}

if (import.meta.main) {
  const { values } = parseArgs({ options: { tools: { type: 'string' }, output: { type: 'string' } } })
  if (!values.tools) throw new Error('Usage: smoke-architecture-software --tools <directory> [--output <directory>]')
  console.log(JSON.stringify(await smokeArchitectureSoftware(resolve(values.tools), values.output), null, 2))
}
