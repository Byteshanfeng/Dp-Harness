/** Copy optional complete third-party executable distributions into inventoried runtime resources. */
import { constants, existsSync, lstatSync, readdirSync, realpathSync } from 'node:fs'
import { cp } from 'node:fs/promises'
import { basename, dirname, isAbsolute, join, relative, sep } from 'node:path'
import { DESKTOP_EXTERNAL_TOOLS_MANIFEST, externalToolsEnvironment } from '../src/external-tools.ts'

/**
 * Stage platform-matched tools supplied by the packager, rejecting external symlink targets.
 * The caller owns distribution rights and must include each tool's supporting files and notices.
 * @param source - Complete tools directory containing tools.json; undefined uses installed software.
 * @param destination - New runtime-owned tools directory.
 * @param target - Platform and architecture of the installer.
 * @returns Resolves after the complete software tree is materialized and checked.
 */
export async function stageExternalTools(
  source: string | undefined, destination: string, target: { platform: string; arch: string },
): Promise<void> {
  if (source === undefined) return
  if (!isAbsolute(source) || !existsSync(join(source, DESKTOP_EXTERNAL_TOOLS_MANIFEST))) {
    throw new Error('Desktop external tools: configure an absolute tools directory containing tools.json')
  }
  const root = realpathSync(source)
  const destinationPart = relative(root, join(realpathSync(dirname(destination)), basename(destination)))
  if (destinationPart !== '..' && !destinationPart.startsWith(`..${sep}`) && !isAbsolute(destinationPart)) {
    throw new Error('Desktop external tools: destination must be outside the source directory')
  }
  validateExternalToolDirectory(root)
  externalToolsEnvironment(root, {}, target)
  await materializeExternalToolDirectory(root, destination)
  externalToolsEnvironment(destination, {}, target)
}

/**
 * Copy resolved file contents while preserving names and executable permissions, with no output links.
 * @param source - Validated software tree, including internal aliases.
 * @param destination - New directory; existing paths are refused.
 * @returns Resolves after all copy operations have completed.
 */
export async function materializeExternalToolDirectory(source: string, destination: string): Promise<void> {
  validateExternalToolDirectory(source)
  if (existsSync(destination)) throw new Error('Desktop external tools: materialization destination must not exist')
  await cp(source, destination, {
    recursive: true, dereference: true, errorOnExist: true, force: false, mode: constants.COPYFILE_FICLONE,
  })
}

/**
 * Reject missing, escaped and cyclic links before materializing a complete software distribution.
 * @param directory - Root directory whose internal links may be followed during copying.
 */
export function validateExternalToolDirectory(directory: string): void {
  const root = realpathSync(directory)
  const visited = new Set<string>()
  const ancestors = new Set<string>()
  const inspect = (path: string): void => {
    const resolved = realpathSync(path)
    const part = relative(root, resolved)
    if (part === '..' || part.startsWith(`..${sep}`) || isAbsolute(part)) throw new Error(`Desktop external tools: link escapes resource directory: ${path}`)
    if (ancestors.has(resolved)) throw new Error(`Desktop external tools: directory link cycle: ${path}`)
    if (visited.has(resolved)) return
    visited.add(resolved)
    if (lstatSync(resolved).isDirectory()) {
      ancestors.add(resolved)
      for (const name of readdirSync(resolved)) inspect(join(resolved, name))
      ancestors.delete(resolved)
    }
  }
  inspect(root)
}
