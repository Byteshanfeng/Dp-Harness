/** Official software pins and completed-output reuse without network access. */
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import {
  architectureSoftwareTarget, configureReadOnlyBlenderPython, configureReadOnlyFreeCadPython, prepareArchitectureSoftware,
} from '../scripts/prepare-architecture-software.ts'

it('bundles Blender by default, supports adding FreeCAD and refuses unqualified automatic downloads', () => {
  expect(architectureSoftwareTarget('mac-arm64').applications.map(app => app.id)).toEqual(['blender'])
  const selected = architectureSoftwareTarget('mac-arm64', true)
  expect(selected).toMatchObject({ platform: 'darwin', arch: 'arm64' })
  expect(selected.applications.map(application => application.id)).toEqual(['blender', 'freecad'])
  expect(new Set(selected.applications.map(application => application.sha256)).size).toBe(2)
  for (const application of selected.applications) {
    expect(application.sha256).toMatch(/^[a-f0-9]{64}$/u)
    expect(application.url).toMatch(/^https:\/\/(?:download\.blender\.org|github\.com\/FreeCAD\/FreeCAD)\//u)
  }
  expect(() => architectureSoftwareTarget('win-x64')).toThrow('automatic preparation currently requires mac-arm64')
})

it('preserves upstream FreeCAD Python initialization instead of replacing it', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'dsh-freecad-initialization-'))
  const site = join(directory, 'FreeCAD.app', 'Contents', 'Resources', 'lib', 'python3.11', 'site-packages')
  try {
    mkdirSync(site, { recursive: true })
    const source = join(site, 'sitecustomize.py')
    writeFileSync(source, 'upstream initialization\n')
    await expect(configureReadOnlyFreeCadPython(directory)).rejects.toThrow('review the upstream FreeCAD sitecustomize')
    expect(readFileSync(source, 'utf8')).toBe('upstream initialization\n')
  } finally {
    rmSync(directory, { recursive: true, force: true })
  }
})

it('rejects a conflicting Blender initialization while preserving the upstream library setup', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'dsh-blender-initialization-'))
  const library = join(directory, 'Blender.app', 'Contents', 'Resources', '4.5', 'python', 'lib', 'python3.11')
  try {
    mkdirSync(join(library, 'site-packages'), { recursive: true })
    const upstream = join(library, 'site-packages', 'sitecustomize.py')
    writeFileSync(upstream, 'upstream library setup\n')
    writeFileSync(join(library, 'sitecustomize.py'), 'another initialization\n')
    await expect(configureReadOnlyBlenderPython(directory)).rejects.toThrow('review upstream Blender Python initialization')
    expect(readFileSync(upstream, 'utf8')).toBe('upstream library setup\n')
  } finally {
    rmSync(directory, { recursive: true, force: true })
  }
})

it.skipIf(process.platform !== 'darwin')('preserves a completed output belonging to another application set', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'dsh-architecture-software-'))
  try {
    writeFileSync(join(directory, 'software-lock.sha256'), 'different-release\n')
    await expect(prepareArchitectureSoftware({ target: 'mac-arm64', output: directory, cache: join(directory, 'downloads') }))
      .rejects.toThrow('select a new output directory')
  } finally {
    rmSync(directory, { recursive: true, force: true })
  }
})
