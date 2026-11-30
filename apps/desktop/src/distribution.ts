/** Optional product defaults shipped with a Desktop runtime. */
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

/** Resource filename included in the runtime integrity inventory. */
export const DESKTOP_DISTRIBUTION_FILE = 'desktop-distribution.json'

/** Defaults apply to a new profile; existing user selections remain authoritative. */
export interface DesktopDistribution {
  readonly schemaVersion: 1
  readonly welcome: 'account' | 'workspace'
  readonly bundles: readonly string[]
}

/** Read and validate product defaults before opening a window or initializing a profile.
 * @param root - Prepared Desktop runtime directory.
 * @returns Distribution defaults, or ordinary Desktop behavior when no product is selected.
 */
export function readDesktopDistribution(root: string): DesktopDistribution {
  const file = join(root, DESKTOP_DISTRIBUTION_FILE)
  if (!existsSync(file)) return { schemaVersion: 1, welcome: 'account', bundles: [] }
  const value: unknown = JSON.parse(readFileSync(file, 'utf8'))
  if (value === null || typeof value !== 'object' || !('schemaVersion' in value) || value.schemaVersion !== 1
    || !('welcome' in value) || (value.welcome !== 'account' && value.welcome !== 'workspace')
    || !('bundles' in value) || !Array.isArray(value.bundles)
    || !value.bundles.every((name: unknown): name is string => typeof name === 'string' && /^(?:@[a-z0-9-]+\/)?[a-z0-9][a-z0-9._-]*$/u.test(name))
    || new Set(value.bundles).size !== value.bundles.length) {
    throw new Error('desktop distribution: invalid product defaults; rebuild the application resources')
  }
  return { schemaVersion: 1, welcome: value.welcome, bundles: value.bundles }
}
