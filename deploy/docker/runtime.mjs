/** Container settings and image-owned profile initialization. */
import { cp, lstat, mkdir, readFile, readlink, symlink, writeFile } from 'node:fs/promises'
import { isIP } from 'node:net'
import { isAbsolute, join } from 'node:path'

/** Resolve deployment inputs before changing the persistent profile.
 * @param env Container environment.
 * @param interfaces Network interfaces reported by the operating system.
 * @returns Validated settings and dsh profile arguments.
 */
export function resolveSettings(env, interfaces) {
  const candidates = [...new Set(Object.values(interfaces).flat().filter(row => row && row.family === 'IPv4' && !row.internal).map(row => row.address))]
  const host = env.DSH_BIND_ADDRESS || (candidates.length === 1 ? candidates[0] : undefined)
  if (!host || !isIP(host) || host === '0.0.0.0' || host === '::') {
    throw new Error('Set DSH_BIND_ADDRESS to one concrete container IP; automatic detection requires exactly one IPv4 interface')
  }
  if (!Object.values(interfaces).flat().some(row => row?.address === host)) throw new Error('DSH_BIND_ADDRESS is not assigned to this container')
  const port = env.DSH_WEB_PORT || '3080'
  if (!/^\d+$/.test(port) || Number(port) < 1 || Number(port) > 65535) throw new Error('DSH_WEB_PORT must be between 1 and 65535')
  const home = env.DSH_HOME
  const workspace = env.DSH_ARCH_WORKSPACE
  if (!home || !workspace || !isAbsolute(home) || !isAbsolute(workspace)) throw new Error('DSH_HOME and DSH_ARCH_WORKSPACE must be absolute paths')
  const args = ['--profile', 'web', '--no-open', '--host', host, '--port', port]
  if (env.DSH_PUBLIC_URL) {
    const url = new URL(env.DSH_PUBLIC_URL)
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) throw new Error('DSH_PUBLIC_URL must be an HTTP(S) root without credentials, query or fragment')
    args.push('--public-url', url.href)
  }
  for (const authority of (env.DSH_TRUSTED_HOSTS || '').split(',').map(item => item.trim()).filter(Boolean)) {
    const url = new URL(`http://${authority}`)
    if (url.host !== authority || url.pathname !== '/' || url.username || url.password) throw new Error('DSH_TRUSTED_HOSTS must contain comma-separated authorities')
    args.push('--trusted-host', authority)
  }
  const baseURL = env.DSH_IMAGE_BASE_URL || 'https://api.openai.com/v1'
  const imageURL = new URL(baseURL)
  if (!['http:', 'https:'].includes(imageURL.protocol) || imageURL.username || imageURL.password || imageURL.search || imageURL.hash) throw new Error('DSH_IMAGE_BASE_URL must use HTTP(S) without credentials, query or fragment')
  const apiKeyEnv = env.DSH_IMAGE_API_KEY_ENV || 'OPENAI_API_KEY'
  if (!/^[A-Z_][A-Z0-9_]*$/.test(apiKeyEnv)) throw new Error('DSH_IMAGE_API_KEY_ENV must name an environment variable')
  const models = (env.DSH_IMAGE_MODELS || 'gpt-image-1').split(',').map(item => item.trim())
  if (models.some(item => !item) || new Set(models).size !== models.length) throw new Error('DSH_IMAGE_MODELS must contain unique, nonempty model IDs')
  if (!['core', 'review', 'all'].includes(env.DSH_ARCH_IFCLITE_TOOL_SET || 'review')) throw new Error('DSH_ARCH_IFCLITE_TOOL_SET must be core, review or all')
  return { host, port, home, workspace, args, imageConfig: { baseURL, apiKeyEnv, models, defaultModel: models[0] } }
}

/** Read optional filesystem metadata without concealing permission errors.
 * @param path Filesystem path.
 * @returns Metadata or undefined for a missing path.
 */
async function optionalStat(path) {
  try { return await lstat(path) } catch (error) {
    if (error.code === 'ENOENT') return undefined
    throw error
  }
}

/** Refresh image-managed dependencies while preserving settings and Session data.
 * @param settings Validated deployment settings.
 * @param template Image-owned Harness home.
 * @returns Path of the per-launch image configuration overlay.
 */
export async function prepareProfile(settings, template) {
  const profile = join(settings.home, 'profiles/web')
  const source = join(template, 'profiles/web')
  await readFile(join(source, 'package.json'))
  if (!(await optionalStat(join(source, 'node_modules')))) throw new Error('Image Web profile dependencies are missing; rebuild the image')
  const marker = join(profile, '.docker-managed')
  if (await optionalStat(join(profile, 'package.json')) && !(await optionalStat(marker))) {
    throw new Error('Existing Web profile is not Docker-managed. Use a new user-home volume and migrate reviewed settings and Session data separately')
  }
  await mkdir(profile, { recursive: true, mode: 0o700 })
  await mkdir(settings.workspace, { recursive: true, mode: 0o700 })
  const modules = join(profile, 'node_modules')
  const target = join(source, 'node_modules')
  const stat = await optionalStat(modules)
  if (stat && (!stat.isSymbolicLink() || await readlink(modules) !== target)) throw new Error('Web profile node_modules is not the image-managed link; preserve this volume and use a clean deployment volume')
  if (!stat) await symlink(target, modules, 'dir')
  // Publish ownership before the manifest so an interrupted first initialization can resume.
  if (!(await optionalStat(marker))) await writeFile(marker, 'Image-managed package manifest and node_modules; user settings remain persistent.\n', { flag: 'wx', mode: 0o600 })
  for (const file of ['package.json', 'pnpm-lock.yaml']) {
    if (await optionalStat(join(source, file))) await cp(join(source, file), join(profile, file))
  }
  const patch = join(profile, 'cordis.patch.yml')
  if (!(await optionalStat(patch))) {
    if (await optionalStat(join(source, 'cordis.patch.yml'))) await cp(join(source, 'cordis.patch.yml'), patch)
    else await writeFile(patch, '[]\n', { flag: 'wx', mode: 0o600 })
  }
  const overlay = join(settings.home, 'docker-image.patch.yml')
  // JSON is accepted as YAML. This file contains references to keys, never key values.
  await writeFile(overlay, `${JSON.stringify([{ id: 'openai-image-tool', config: settings.imageConfig }], null, 2)}\n`, { mode: 0o600 })
  return overlay
}
