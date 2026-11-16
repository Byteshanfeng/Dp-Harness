/** Product defaults and the installation resolver used by the Desktop Host. */
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { createRuntimeResolution, loadProfileDirectory } from '@deepseek-ai/dsh-app-boot'
import { readDesktopDistribution, DESKTOP_DISTRIBUTION_FILE } from '../src/distribution.ts'
import { createPluginProfile } from '../src/project-manager.ts'
import { architectureDistributionSelected, writeArchitectureDistribution } from '../scripts/architecture-distribution.ts'
import { runtimeFixture, writePackage } from './runtime-fixture.ts'

const roots: string[] = []
function root(): string {
  const directory = mkdtempSync(join(tmpdir(), 'dsh-distribution-'))
  roots.push(directory)
  return directory
}
afterEach(() => { for (const directory of roots.splice(0)) rmSync(directory, { recursive: true, force: true }) })

it('retains the ordinary account welcome unless a product is selected', () => {
  expect(readDesktopDistribution(root())).toEqual({ schemaVersion: 1, welcome: 'account', bundles: [] })
  expect(architectureDistributionSelected({})).toBe(false)
  expect(architectureDistributionSelected({ DSH_DESKTOP_DISTRIBUTION: 'architecture' })).toBe(true)
  expect(() => architectureDistributionSelected({ DSH_DESKTOP_DISTRIBUTION: 'architectur' })).toThrow('must be architecture')
})

it.each([
  null,
  { schemaVersion: 2, welcome: 'workspace', bundles: [] },
  { schemaVersion: 1, welcome: 'workspac', bundles: [] },
  { schemaVersion: 1, welcome: 'workspace', bundles: ['../outside'] },
  { schemaVersion: 1, welcome: 'workspace', bundles: ['plugin', 'plugin'] },
])('rejects invalid shipped defaults %j before opening a window', (value) => {
  const directory = root()
  writeFileSync(join(directory, DESKTOP_DISTRIBUTION_FILE), JSON.stringify(value))
  expect(() => readDesktopDistribution(directory)).toThrow('invalid product defaults')
})

it('resolves bundled plugin tools from the runtime installation without a profile install', async () => {
  const directory = root()
  const runtime = join(directory, 'runtime')
  runtimeFixture(runtime)
  const plugin = writePackage(join(runtime, 'node_modules'), 'architecture-fixture', {
    dsh: { bundle: { patch: './bundle.yml' } },
  })
  writeFileSync(join(plugin, 'bundle.yml'), '- insert:\n    - id: fixture\n      name: architecture-fixture\n')
  const product = { schemaVersion: 1, welcome: 'workspace', bundles: ['architecture-fixture'] } as const
  writeArchitectureDistribution(runtime, product)
  expect(readDesktopDistribution(runtime)).toEqual(product)
  const profileDir = join(directory, 'home', 'profiles', 'desktop')
  createPluginProfile(profileDir, product.bundles)
  const installAnchor = join(runtime, 'package.json')
  const profile = loadProfileDirectory('dsh desktop', profileDir, installAnchor)
  const resolution = await createRuntimeResolution({ installAnchor, profile, home: join(directory, 'home') })
  expect(resolution.entries.find(entry => entry.name === 'architecture-fixture')).toMatchObject({
    scope: 'installation', version: '1.0.0', packageDir: realpathSync(plugin),
  })
  const manifest = join(profileDir, 'package.json')
  const saved = readFileSync(manifest, 'utf8')
  createPluginProfile(profileDir, ['new-default'])
  expect(readFileSync(manifest, 'utf8')).toBe(saved)
})
