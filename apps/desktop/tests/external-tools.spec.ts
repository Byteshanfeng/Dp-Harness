/** Portable executable resources, target checks and relocation. */
import { chmodSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { delimiter, join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { externalToolsEnvironment, externalToolsResourceDirectory, installedFreeCadEnvironment } from '../src/external-tools.ts'
import { stageExternalTools } from '../scripts/stage-external-tools.ts'

const roots: string[] = []
function fixture(tools: object = { blender: 'bin/blender' }): string {
  const directory = mkdtempSync(join(tmpdir(), 'dsh-external-tools-'))
  roots.push(directory)
  mkdirSync(join(directory, 'bin'))
  writeFileSync(join(directory, 'bin/blender'), '#!/bin/sh\nexit 0\n')
  chmodSync(join(directory, 'bin/blender'), 0o755)
  writeFileSync(join(directory, 'tools.json'), JSON.stringify({ schemaVersion: 1, platform: process.platform, arch: process.arch, tools }))
  return directory
}
afterEach(() => { for (const directory of roots.splice(0)) rmSync(directory, { recursive: true, force: true }) })

it('locates executable resources outside ASAR while retaining ordinary development paths', () => {
  expect(externalToolsResourceDirectory(join('resources', 'app.asar', 'dsh')))
    .toBe(join('resources', 'app.asar.unpacked', 'dsh', 'external-tools'))
  expect(externalToolsResourceDirectory(join('development', 'project'))).toBe(join('development', 'project', 'external-tools'))
})

it('preserves installed-software discovery when tools are not bundled', () => {
  const environment = { PATH: '/system/bin', DSH_BLENDER_EXE: '/installed/blender' }
  expect(externalToolsEnvironment(join(fixture(), 'absent'), environment)).toBe(environment)
})

it('uses resource paths after relocation without changing model credentials', async () => {
  const source = fixture()
  const parent = fixture({})
  const destination = join(parent, 'staged')
  await stageExternalTools(source, destination, process)
  const relocated = join(parent, 'moved')
  renameSync(destination, relocated)
  const result = externalToolsEnvironment(relocated, { PATH: '/system/bin', EXAMPLE_API_KEY: 'fixture-only' })
  expect(result.DSH_BLENDER_EXE).toContain('/moved/bin/blender')
  expect(result.PATH?.split(delimiter).at(-1)).toBe('/system/bin')
  expect(result.EXAMPLE_API_KEY).toBe('fixture-only')
  expect(result.PYTHONDONTWRITEBYTECODE).toBe('1')
})

it('materializes internal file and directory aliases independently of the original software tree', async () => {
  const source = fixture()
  symlinkSync('blender', join(source, 'bin', 'blender-alias'))
  symlinkSync(join(source, 'bin'), join(source, 'bin-alias'), process.platform === 'win32' ? 'junction' : 'dir')
  const output = join(fixture({}), 'materialized')
  await stageExternalTools(source, output, process)
  rmSync(source, { recursive: true, force: true })
  expect(lstatSync(join(output, 'bin', 'blender-alias')).isFile()).toBe(true)
  expect(lstatSync(join(output, 'bin-alias')).isDirectory()).toBe(true)
  expect(readFileSync(join(output, 'bin-alias', 'blender-alias'), 'utf8')).toContain('exit 0')
  expect(externalToolsEnvironment(output, {}).DSH_BLENDER_EXE).toContain('materialized')
})

it.each([{ blender: '../outside' }, { blender: '/outside/blender' }, { unknown: 'bin/blender' }, { blender: 'bin/missing' }])(
  'rejects invalid executable resources %j', (tools) => {
    expect(() => externalToolsEnvironment(fixture(tools), {})).toThrow()
  },
)

it('rejects a package for another architecture and escaped supporting-file links', async () => {
  const source = fixture()
  expect(() => externalToolsEnvironment(source, {}, { platform: process.platform, arch: 'wrong' })).toThrow('target')
  const outside = fixture()
  symlinkSync(join(outside, 'bin/blender'), join(source, 'outside'))
  await expect(stageExternalTools(source, join(outside, 'staged'), process)).rejects.toThrow('link escapes')
})

it('rejects cyclic directory links before copying executable resources', async () => {
  const source = fixture()
  symlinkSync(source, join(source, 'cycle'), process.platform === 'win32' ? 'junction' : 'dir')
  await expect(stageExternalTools(source, join(fixture(), 'staged'), process)).rejects.toThrow('directory link cycle')
})

it('rejects a staging destination inside its own input distribution', async () => {
  const source = fixture()
  await expect(stageExternalTools(source, join(source, 'nested'), process)).rejects.toThrow('outside the source directory')
})

it('discovers optional FreeCAD after installation and preserves a selected console', () => {
  const applications = fixture()
  const bin = join(applications, 'FreeCAD.app', 'Contents', 'Resources', 'bin')
  const environment = { PATH: '/system/bin' }
  expect(installedFreeCadEnvironment(environment, [applications])).toBe(environment)
  mkdirSync(bin, { recursive: true })
  const binary = join(bin, 'freecadcmd')
  writeFileSync(binary, '', { mode: 0o755 })
  expect(installedFreeCadEnvironment(environment, [applications]).FREECAD_BIN).toBe(binary)
  expect(installedFreeCadEnvironment({ FREECAD_BIN: '/explicit' }, [applications]).FREECAD_BIN).toBe('/explicit')
})
