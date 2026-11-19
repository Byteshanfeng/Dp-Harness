/** Package terminal launch scripts that reuse the installed Electron runtime. */

import { chmodSync, copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { desktopInstallationName } from './desktop-product.mjs'

/**
 * Copy the platform launcher into the application's public command directory.
 * @param destination - Physical runtime/cli directory prepared for the application.
 * @param platform - Target Desktop operating system.
 * @param environment - Packaging environment selecting the distribution.
 */
export function prepareDesktopCli(destination: string, platform: 'darwin' | 'win32', environment = process.env): void {
  const name = platform === 'win32' ? 'dsh.cmd' : 'dsh'
  const command = join(destination, 'bin', name)
  mkdirSync(join(destination, 'bin'), { recursive: true })
  const source = join(import.meta.dirname, '..', 'cli', name)
  if (platform === 'win32') {
    const launcher = readFileSync(source, 'utf8').replace('{{executableName}}', desktopInstallationName(environment))
    writeFileSync(command, launcher)
  } else {
    copyFileSync(source, command)
    chmodSync(command, 0o755)
  }
}
