/**
 * Select the stable Electron data directory name and Windows executable name.
 * @param environment - Packaging environment.
 * @returns Installation name for this distribution.
 */
export function desktopInstallationName(environment?: NodeJS.ProcessEnv): 'DeepSeek Harness' | 'Turing Harness'

/**
 * Resolve the branded application bundle name.
 * @param environment - Packaging environment.
 * @returns Native bundle name.
 */
export function desktopProductName(environment?: NodeJS.ProcessEnv): 'Turing Harness'
