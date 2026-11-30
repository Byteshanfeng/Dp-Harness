/** Native application name shared by packaging, notarization and installed-runtime checks. */

/**
 * Select the stable Electron data directory name and Windows executable name.
 * @param {NodeJS.ProcessEnv} environment - Packaging environment.
 * @returns {'DeepSeek Harness' | 'Turing Harness'} Installation name for this distribution.
 */
export function desktopInstallationName(environment = process.env) {
  const selected = environment.DSH_DESKTOP_DISTRIBUTION
  if (selected === undefined || selected === '') return 'DeepSeek Harness'
  if (selected === 'architecture') return 'Turing Harness'
  throw new Error('desktop distribution: DSH_DESKTOP_DISTRIBUTION must be architecture or unset')
}

/**
 * Resolve the branded application bundle name.
 * @param {NodeJS.ProcessEnv} environment - Packaging environment.
 * @returns {'Turing Harness'} Native bundle name.
 */
export function desktopProductName(environment = process.env) {
  desktopInstallationName(environment)
  return 'Turing Harness'
}
