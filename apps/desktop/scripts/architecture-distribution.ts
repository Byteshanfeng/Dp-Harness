/** Stage the checked-in architecture plugins for development and installer materialization. */
import { execFileSync } from 'node:child_process'
import { existsSync, globSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join, relative, resolve } from 'node:path'
import yaml from 'js-yaml'
import { DESKTOP_DISTRIBUTION_FILE, type DesktopDistribution } from '../src/distribution.ts'
import { DESKTOP_RUNTIME_PATCHES, type DesktopRuntimePatch } from './runtime-patch-policy.ts'
import { desktopInstallationName } from './desktop-product.mjs'

/** IFClite flow nodes load the workspace's patched ExcelJS parser on the Host. */
export const ARCHITECTURE_RUNTIME_PATCHES: Readonly<Record<string, DesktopRuntimePatch>> = {
  ...DESKTOP_RUNTIME_PATCHES,
  'exceljs@4.4.0': { scope: 'shared', reason: 'IFClite flow nodes use ExcelJS for spreadsheet exports on the Host.' },
}

const SOURCES = [
  'vendor/external/ifclite-mcp', 'local-plugins/dsh-tool-openai-image',
  'vendor/external/dsh-cad', 'vendor/external/dsh-dwg-tools', 'vendor/external/dsh-blender-plugin',
  'local-plugins/dsh-architecture-bundle', 'local-plugins/dsh-architecture-imaging', 'vendor/external/dsh-media-desk',
  'vendor/external/billion-context',
  'vendor/external/dsh-vision-router', 'local-plugins/dsh-architecture-desktop', 'local-plugins/dsh-webpage-package', 'local-plugins/dsh-ai-link',
] as const

/** Resolve an explicit product choice; typos must not silently create an ordinary installer.
 * @param environment - Build or development environment.
 * @returns Whether to stage the architecture distribution.
 */
export function architectureDistributionSelected(environment: NodeJS.ProcessEnv): boolean {
  desktopInstallationName(environment)
  return environment.DSH_DESKTOP_DISTRIBUTION === 'architecture'
}

/** Pack local source copies and add their exact archives to an independent install project.
 * @param project - Temporary dependency project, never a user profile.
 * @param repository - Source checkout containing vendored plugin artifacts.
 * @returns Product defaults to copy into the final runtime after materialization.
 */
export function stageArchitectureDistribution(project: string, repository: string): DesktopDistribution {
  if (resolve(project) === resolve(repository)) throw new Error('desktop distribution: staging must use an independent project')
  const archives = join(project, 'architecture-packages')
  mkdirSync(archives, { recursive: true })
  const manifestPath = join(project, 'package.json')
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as { dependencies?: Record<string, string> }
  const dependencies = { ...manifest.dependencies }
  const bundles: string[] = []
  for (const path of SOURCES) {
    const directory = join(repository, path)
    const metadata = JSON.parse(readFileSync(join(directory, 'package.json'), 'utf8')) as { name: string; version: string; main: string; dsh?: { bundle?: object } }
    if (!existsSync(join(directory, metadata.main))) throw new Error(`desktop distribution: ${metadata.name} entry is missing; build the plugin first`)
    const filename = `${metadata.name.replace('@', '').replace('/', '-')}-${metadata.version}.tgz`
    execFileSync('npm', ['pack', '--ignore-scripts', '--pack-destination', archives, '--silent'], { cwd: directory, stdio: 'pipe' })
    const archive = join(archives, filename)
    if (!existsSync(archive)) throw new Error(`desktop distribution: package archive missing for ${metadata.name}`)
    dependencies[metadata.name] = `file:./${relative(project, archive).replaceAll('\\', '/')}`
    if (metadata.dsh?.bundle !== undefined) bundles.push(metadata.name)
  }
  writeFileSync(manifestPath, `${JSON.stringify({ ...manifest, dependencies }, undefined, 2)}\n`)
  return { schemaVersion: 1, welcome: 'workspace', bundles }
}

/** Supply one shared copy of Host packages to a development-only plugin dependency project.
 * @param project - Independent plugin dependency project.
 * @param repository - Source checkout with installed workspace dependencies.
 */
export function linkArchitectureDevelopmentPeers(project: string, repository: string): void {
  const workspace = yaml.load(readFileSync(join(repository, 'pnpm-workspace.yaml'), 'utf8')) as { packages: string[] }
  const manifestPath = join(project, 'package.json')
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as { dependencies: Record<string, string> }
  for (const file of globSync(workspace.packages.map(pattern => `${pattern}/package.json`), { cwd: repository })) {
    const metadata = JSON.parse(readFileSync(join(repository, file), 'utf8')) as { name: string }
    if (metadata.name.startsWith('@deepseek-ai/')) {
      manifest.dependencies[metadata.name] = `link:${resolve(repository, file, '..')}`
    }
  }
  writeFileSync(manifestPath, `${JSON.stringify(manifest, undefined, 2)}\n`)
  writeFileSync(join(project, 'pnpm-workspace.yaml'), 'packages:\n  - .\nnodeLinker: hoisted\nautoInstallPeers: false\n')
}

/** Declare bundled plugins as installation dependencies and persist inventoried product defaults.
 * @param runtime - Prepared Desktop runtime.
 * @param distribution - Validated product defaults produced by staging.
 */
export function writeArchitectureDistribution(runtime: string, distribution: DesktopDistribution): void {
  const manifestPath = join(runtime, 'package.json')
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as { dependencies?: Record<string, string> }
  const dependencies = { ...manifest.dependencies }
  for (const name of distribution.bundles) {
    const metadata = JSON.parse(readFileSync(join(runtime, 'node_modules', name, 'package.json'), 'utf8')) as { version: string }
    dependencies[name] = metadata.version
  }
  writeFileSync(manifestPath, `${JSON.stringify({ ...manifest, dependencies }, undefined, 2)}\n`)
  writeFileSync(join(runtime, DESKTOP_DISTRIBUTION_FILE), `${JSON.stringify(distribution, undefined, 2)}\n`)
}
