/** Verify the offline folder and ZIP before a worker may report successful delivery. */
import { lstat, readdir, readFile, realpath } from 'node:fs/promises'
import { basename, dirname, join, resolve } from 'node:path'
import { unzipSync } from 'fflate'
import { PackageError } from './input.mjs'

/** Validate fresh task-owned output, including byte equality between every file and its ZIP entry. */
export async function verifyOutput(root, folder, maxBytes) {
  if (typeof folder !== 'string' || !folder) throw new PackageError('OUTPUT_INVALID')
  const base = await realpath(root)
  const requested = resolve(folder), path = await realpath(requested)
  if (await realpath(dirname(requested)) !== base || dirname(path) !== base || (await lstat(requested)).isSymbolicLink()) throw new PackageError('OUTPUT_INVALID')
  const files = new Map()
  let total = 0
  const collect = async (directory, prefix) => {
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      const target = join(directory, entry.name), key = `${prefix}/${entry.name}`
      if (entry.isDirectory()) await collect(target, key)
      else {
        const stat = await lstat(target)
        if (!stat.isFile() || stat.isSymbolicLink() || (total += stat.size) > maxBytes) throw new PackageError('OUTPUT_INVALID')
        files.set(key, await readFile(target))
      }
    }
  }
  await collect(path, basename(path))
  const html = files.get(`${basename(path)}/index.html`), markdown = files.get(`${basename(path)}/中文介绍.md`)
  if (!html?.length || !markdown?.length || !/<html[\s>]/i.test(html.toString('utf8'))) throw new PackageError('OUTPUT_INVALID')
  const zip = `${path}.zip`, stat = await lstat(zip)
  if (!stat.isFile() || stat.isSymbolicLink() || stat.size > maxBytes) throw new PackageError('OUTPUT_INVALID')
  let expanded = 0, entries
  try {
    entries = unzipSync(await readFile(zip), { filter: entry => {
      expanded += entry.originalSize
      if (expanded > maxBytes || !files.has(entry.name)) throw new PackageError('OUTPUT_INVALID')
      return true
    } })
  } catch (error) { throw new PackageError('OUTPUT_INVALID') }
  if (Object.keys(entries).length !== files.size || [...files].some(([key, bytes]) => !entries[key] || !bytes.equals(Buffer.from(entries[key])))) throw new PackageError('OUTPUT_INVALID')
  return { folder: path, html: join(path, 'index.html'), markdown: join(path, '中文介绍.md'), zip }
}
