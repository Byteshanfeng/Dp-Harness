/** Resolve optional application-owned executables without retaining build-machine paths. */
import { accessSync, constants, existsSync, readFileSync, realpathSync, statSync } from 'node:fs'
import { basename, delimiter, dirname, isAbsolute, join, relative, sep } from 'node:path'

/** Manifest copied with platform-specific tools beneath the prepared runtime. */
export const DESKTOP_EXTERNAL_TOOLS_DIRECTORY = 'external-tools'
/** Tool paths are relative to the external-tools directory, including their supporting files. */
export const DESKTOP_EXTERNAL_TOOLS_MANIFEST = 'tools.json'
const TOOL_ENVIRONMENT = { blender: 'DSH_BLENDER_EXE', freecad: 'FREECAD_BIN', tesseract: undefined } as const

/**
 * Resolve executable resources to their physical directory outside an Electron ASAR archive.
 * @param runtime - Prepared or ASAR-contained dsh runtime directory.
 * @returns Directory passed to externalToolsEnvironment.
 */
export function externalToolsResourceDirectory(runtime: string): string {
  const archive = dirname(runtime)
  return basename(archive) === 'app.asar'
    ? join(`${archive}.unpacked`, basename(runtime), DESKTOP_EXTERNAL_TOOLS_DIRECTORY)
    : join(runtime, DESKTOP_EXTERNAL_TOOLS_DIRECTORY)
}

/**
 * Validate bundled executables and select their paths for the Host process.
 * Without a manifest, installed-software discovery keeps the supplied environment.
 * @param directory - Directory containing tools.json and complete executable distributions.
 * @param environment - Host environment whose model credentials remain untouched.
 * @param target - Platform and architecture of the executing or packaged runtime.
 * @returns Host environment with bundled executables selected and their directories on PATH.
 * @throws For malformed, wrong-platform, missing or escaped resources.
 */
export function externalToolsEnvironment(directory: string, environment: NodeJS.ProcessEnv,
  target: { platform: string; arch: string } = process): NodeJS.ProcessEnv {
  const manifest = join(directory, DESKTOP_EXTERNAL_TOOLS_MANIFEST)
  if (!existsSync(manifest)) return environment
  const data: unknown = JSON.parse(readFileSync(manifest, 'utf8'))
  if (data === null || typeof data !== 'object' || !('schemaVersion' in data) || data.schemaVersion !== 1
    || !('platform' in data) || data.platform !== target.platform || !('arch' in data) || data.arch !== target.arch
    || !('tools' in data) || data.tools === null || typeof data.tools !== 'object' || Array.isArray(data.tools)) {
    throw new Error('Desktop external tools: invalid manifest or target; rebuild resources for this platform and architecture')
  }
  const root = realpathSync(directory)
  const result = { ...environment }
  const paths: string[] = []
  for (const [name, path] of Object.entries(data.tools)) {
    if (!Object.hasOwn(TOOL_ENVIRONMENT, name) || typeof path !== 'string' || path.length === 0 || isAbsolute(path)
      || path.includes('\\') || path.includes(':') || path.split('/').some(part => part === '..' || part === '.')) {
      throw new Error(`Desktop external tools: invalid executable entry ${name}`)
    }
    const executable = realpathSync(join(root, path))
    const part = relative(root, executable)
    if (part === '..' || part.startsWith(`..${sep}`) || isAbsolute(part) || !statSync(executable).isFile()) {
      throw new Error(`Desktop external tools: executable ${name} must be a file inside its resource directory`)
    }
    if (target.platform !== 'win32') accessSync(executable, constants.X_OK)
    const variable = TOOL_ENVIRONMENT[name as keyof typeof TOOL_ENVIRONMENT]
    if (variable !== undefined) result[variable] = executable
    paths.push(dirname(executable))
  }
  if (result.DSH_BLENDER_EXE !== undefined || result.FREECAD_BIN !== undefined) result.PYTHONDONTWRITEBYTECODE = '1'
  result.PATH = [...new Set(paths), environment.PATH ?? ''].filter(Boolean).join(delimiter)
  return result
}

/** Select the FreeCAD console installed separately on macOS, after explicit and bundled paths.
 * @param environment - Resolved Desktop Host environment.
 * @param applications - Standard application directories for this user and machine.
 * @returns Host environment with the installed console path when available.
 */
export function installedFreeCadEnvironment(environment: NodeJS.ProcessEnv, applications: readonly string[]): NodeJS.ProcessEnv {
  if (environment.FREECAD_BIN) return environment
  for (const directory of applications) {
    const binary = join(directory, 'FreeCAD.app', 'Contents', 'Resources', 'bin', 'freecadcmd')
    if (!statSync(binary, { throwIfNoEntry: false })?.isFile()) continue
    accessSync(binary, constants.X_OK)
    return { ...environment, FREECAD_BIN: binary }
  }
  return environment
}
