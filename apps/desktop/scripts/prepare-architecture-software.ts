/** Acquire pinned official application distributions without installing into the build host. */
import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { parseArgs, promisify } from 'node:util'
import { downloadPrimaryRuntimeAsset } from '../../../scripts/primary-runtime/prepare.ts'
import { externalToolsEnvironment } from '../src/external-tools.ts'
import { materializeExternalToolDirectory, validateExternalToolDirectory } from './stage-external-tools.ts'
import lock from './architecture-software.lock.json' with { type: 'json' }

const execute = promisify(execFile)

/**
 * Preserve Blender's library setup while disabling writes to its bundled Python resources.
 * @param directory - Complete, materialized Mac application resources.
 * @param application - Application directory name; staging names avoid modifying a published app.
 * @returns Resolves after initialization and pre-site caches are portable across file timestamps.
 */
export async function configureReadOnlyBlenderPython(directory: string, application = 'Blender.app'): Promise<void> {
  const python = join(directory, application, 'Contents', 'Resources', '4.5', 'python')
  const library = join(python, 'lib', 'python3.11')
  const upstream = join(library, 'site-packages', 'sitecustomize.py')
  readFileSync(upstream)
  if (existsSync(join(library, 'sitecustomize.py'))) {
    throw new Error('Architecture software: review upstream Blender Python initialization')
  }
  const source = join(directory, 'support', 'blender-sitecustomize.py')
  mkdirSync(dirname(source), { recursive: true })
  writeFileSync(source, [
    '# Prevent bytecode writes before preserving the upstream library initialization.',
    'import sys', 'sys.dont_write_bytecode = True',
    'from pathlib import Path',
    '_upstream = Path(__file__).parent / "site-packages" / "sitecustomize.py"',
    '__file__ = str(_upstream)',
    'exec(compile(_upstream.read_bytes(), str(_upstream), "exec"), globals())', '',
  ].join('\n'))
  await execute(join(python, 'bin', 'python3.11'), ['-I', '-B', '-c', [
    'import compileall,py_compile,sys',
    'from pathlib import Path',
    'root=Path(sys.argv[1]); source=Path(sys.argv[2])',
    'mode=py_compile.PycInvalidationMode.UNCHECKED_HASH',
    'py_compile.compile(str(source),cfile=str(root/"lib/python3.11/sitecustomize.pyc"),',
    'dfile="dsh-blender/sitecustomize.py",doraise=True,invalidation_mode=mode)',
    'paths=[root/"lib/python3.11/encodings",root/"lib/python3.11/site-packages/_distutils_hack"]',
    'ok=[compileall.compile_dir(str(path),quiet=1,force=True,stripdir=str(root),prependdir="dsh-blender",',
    'invalidation_mode=mode) for path in paths if path.exists()]',
    'sys.exit(0 if all(ok) else 1)',
  ].join('\n'), python, source], { timeout: 60_000,
    env: Object.fromEntries(Object.entries(process.env).filter(([name]) => !/KEY|SECRET|TOKEN|PASSWORD/iu.test(name))),
  })
}

/** Locked application payload used by one platform-specific installer. */
export interface ArchitectureSoftwareApplication {
  readonly id: string
  readonly version: string
  readonly url: string
  readonly sha256: string
  readonly application: string
  readonly executable: string
  readonly license: string
  readonly source: string
}

/**
 * Select a tested application set; unavailable platforms require a separate software qualification.
 * @param target - Desktop target name.
 * @param withFreecad - Include the optional FreeCAD executor in an offline tools directory.
 * @returns Pinned target and application records.
 */
export function architectureSoftwareTarget(target: string, withFreecad = false): {
  platform: 'darwin'
  arch: 'arm64'
  applications: readonly ArchitectureSoftwareApplication[]
} {
  if (target !== 'mac-arm64') throw new Error('Architecture software: automatic preparation currently requires mac-arm64')
  const applications = lock.targets['mac-arm64'].applications.filter(app => app.id !== 'freecad' || withFreecad)
  return { applications, platform: 'darwin', arch: 'arm64' }
}

/**
 * Disable FreeCAD's embedded Python bytecode writes through its standard site initialization hook.
 * A source-free compiled hook avoids creating a cache for the hook itself before it takes effect.
 * @param directory - Complete, materialized Mac application resources.
 * @param application - Application directory name; staging names avoid modifying a published app.
 * @returns Resolves after the bundled Python has compiled the hook with a portable source filename.
 */
export async function configureReadOnlyFreeCadPython(directory: string, application = 'FreeCAD.app'): Promise<void> {
  const resources = join(directory, application, 'Contents', 'Resources')
  const source = join(directory, 'support', 'freecad-sitecustomize.py')
  const site = join(resources, 'lib', 'python3.11', 'site-packages')
  if (existsSync(join(site, 'sitecustomize.py'))) {
    throw new Error('Architecture software: review the upstream FreeCAD sitecustomize before adding local initialization')
  }
  mkdirSync(dirname(source), { recursive: true })
  writeFileSync(source, '# Prevent bytecode writes to bundled application resources.\nimport sys\nsys.dont_write_bytecode = True\n')
  const destination = join(site, 'sitecustomize.pyc')
  const temporary = `${destination}.pending`
  try {
    await execute(join(resources, 'bin', 'python'), ['-I', '-B', '-c',
      'import py_compile,sys; py_compile.compile(sys.argv[1],cfile=sys.argv[2],dfile="dsh-freecad/sitecustomize.py",doraise=True,invalidation_mode=py_compile.PycInvalidationMode.UNCHECKED_HASH)',
      source, temporary], {
      timeout: 60_000,
      env: Object.fromEntries(Object.entries(process.env).filter(([name]) => !/KEY|SECRET|TOKEN|PASSWORD/iu.test(name))),
    })
    renameSync(temporary, destination)
    // Python imports encodings and site .pth helpers before loading sitecustomize.
    await execute(join(resources, 'bin', 'python'), ['-I', '-B', '-c', [
      'import compileall,py_compile,sys',
      'from pathlib import Path',
      'root=Path(sys.argv[1])',
      'paths=[root/"lib/python3.11/encodings",root/"lib/python3.11/site-packages/_distutils_hack"]',
      'ok=[compileall.compile_dir(str(path),quiet=1,force=True,stripdir=str(root),prependdir="dsh-freecad",',
      'invalidation_mode=py_compile.PycInvalidationMode.UNCHECKED_HASH) for path in paths]',
      'sys.exit(0 if all(ok) else 1)',
    ].join('\n'), resources], { timeout: 60_000,
      env: Object.fromEntries(Object.entries(process.env).filter(([name]) => !/KEY|SECRET|TOKEN|PASSWORD/iu.test(name))),
    })
  } finally {
    rmSync(temporary, { force: true })
  }
}

/**
 * Download, verify and materialize official application files with their bundled licenses.
 * A matching completed output is reused; a different existing output is never overwritten.
 * @param options - Target, independent output and shared verified-download cache.
 * @returns Absolute tools directory accepted by DSH_DESKTOP_EXTERNAL_TOOLS_DIR.
 * @throws On download, checksum, mount, copy or teardown failure; no incomplete output is published.
 */
export async function prepareArchitectureSoftware(options: {
  target: string
  output: string
  cache: string
  withFreecad?: boolean
}): Promise<string> {
  const selected = architectureSoftwareTarget(options.target, options.withFreecad)
  if (process.platform !== 'darwin') throw new Error('Architecture software: DMG preparation requires a macOS build host')
  const output = resolve(options.output)
  const identity = createHash('sha256').update(JSON.stringify({ software: selected, pythonInitialization: 1 })).digest('hex')
  if (existsSync(output)) {
    if (readFileSync(join(output, 'software-lock.sha256'), 'utf8').trim() !== identity) {
      throw new Error('Architecture software: output contains another application set; select a new output directory')
    }
    validateExternalToolDirectory(output)
    externalToolsEnvironment(output, {}, selected)
    return output
  }
  mkdirSync(dirname(output), { recursive: true })
  const staging = mkdtempSync(join(dirname(output), '.architecture-software-'))
  const volume = join(staging, 'volume')
  const materialized = join(staging, 'tools')
  mkdirSync(materialized)
  let mounted = false
  try {
    for (const application of selected.applications) {
      console.log(`Architecture software: preparing ${application.id} ${application.version}`)
      const archive = await downloadPrimaryRuntimeAsset(application.url, application.sha256, resolve(options.cache))
      mkdirSync(volume, { recursive: true })
      mounted = true
      try {
        await execute('/usr/bin/hdiutil', ['attach', '-readonly', '-nobrowse', '-mountpoint', volume, archive], { timeout: 180_000 })
      } catch (error) {
        throw new Error(`Architecture software: mount failed; inspect ${volume} before removing ${staging}`, { cause: error })
      }
      try {
        const source = join(volume, application.application)
        const prepared = `.${application.id}-preparation`
        await materializeExternalToolDirectory(source, join(materialized, prepared))
        if (application.id === 'blender') await configureReadOnlyBlenderPython(materialized, prepared)
        else if (application.id === 'freecad') await configureReadOnlyFreeCadPython(materialized, prepared)
        renameSync(join(materialized, prepared), join(materialized, application.application))
      } finally {
        await execute('/usr/bin/hdiutil', ['detach', volume], { timeout: 60_000 })
        mounted = false
      }
    }
    const tools = Object.fromEntries(selected.applications.map(application => [application.id, application.executable]))
    writeFileSync(join(materialized, 'tools.json'), `${JSON.stringify({ schemaVersion: 1, platform: selected.platform, arch: selected.arch, tools }, null, 2)}\n`)
    writeFileSync(join(materialized, 'third-party-software.json'), `${JSON.stringify(selected, null, 2)}\n`)
    writeFileSync(join(materialized, 'THIRD_PARTY_NOTICES.md'), [
      '# Bundled architecture software', '',
      'Applications retain their bundled licenses and third-party notices. Corresponding upstream source releases are listed below.', '',
      ...selected.applications.flatMap(application => [
        `## ${application.id} ${application.version}`, '', `License: ${application.license}`, '',
        `Source release: ${application.source}`, '', `Binary: ${application.url}`, '', `SHA-256: ${application.sha256}`, '',
      ]),
    ].join('\n'))
    writeFileSync(join(materialized, 'software-lock.sha256'), `${identity}\n`)
    externalToolsEnvironment(materialized, {}, selected)
    renameSync(materialized, output)
    return output
  } finally {
    if (!mounted) rmSync(staging, { recursive: true, force: true })
  }
}

if (import.meta.main) {
  const { values } = parseArgs({ options: { target: { type: 'string' }, output: { type: 'string' }, cache: { type: 'string' }, 'with-freecad': { type: 'boolean' } } })
  if (!values.target || !values.output || !values.cache) throw new Error('Usage: prepare-architecture-software --target mac-arm64 --output <directory> --cache <directory> [--with-freecad]')
  console.log(await prepareArchitectureSoftware({ target: values.target, output: values.output, cache: values.cache, withFreecad: values['with-freecad'] === true }))
}
