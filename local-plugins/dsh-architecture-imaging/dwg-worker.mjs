/** Isolate large DXF allocations and conversion checks in a cancellable child process. */
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { meshDxf, validateDxfRoundtrip } from './cad.mjs'

const [operation, directory] = process.argv.slice(2)
const drawing = join(directory, 'model.dxf')
if (operation === 'write') {
  const parts = JSON.parse(await readFile(join(directory, 'cad-mesh.json'), 'utf8'))
  await writeFile(drawing, meshDxf(parts), { flag: 'wx' })
} else if (operation === 'verify') {
  const report = JSON.parse(await readFile(join(directory, 'cad-report.json'), 'utf8'))
  validateDxfRoundtrip(await readFile(drawing, 'utf8'),
    await readFile(join(directory, 'verified', 'model.dxf'), 'utf8'), report)
} else {
  throw new Error('Unknown DWG worker operation')
}
