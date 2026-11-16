/** Native application name shared by packaging, notarization and installed-runtime checks. */

/**
 * Select the native name from the explicit distribution.
 * @param {NodeJS.ProcessEnv} environment - Packaging environment.
 * @returns {'DeepSeek Harness' | 'Turing Harness'} Native product and executable name.
 */
export function desktopProductName(environment = process.env) {
  const selected = environment.DSH_DESKTOP_DISTRIBUTION
  if (selected === undefined || selected === '') return 'DeepSeek Harness'
  if (selected === 'architecture') return 'Turing Harness'
  throw new Error('desktop distribution: DSH_DESKTOP_DISTRIBUTION must be architecture or unset')
}
