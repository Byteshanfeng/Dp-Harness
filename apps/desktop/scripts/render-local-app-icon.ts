/** Render the existing Web T mark as one macOS application tile. */
import { readFile, writeFile } from 'node:fs/promises'
import sharp from 'sharp'

async function main(): Promise<void> {
  const mark = await readFile(new URL('../../web/public/favicon.svg', import.meta.url), 'utf8')
  const tile = mark.replace('<path ', '<rect x="12" y="14" width="24" height="22" fill="#fff"/><path ')
    .replace('fill="#000"', 'fill="#17243b"')
  if (tile === mark) throw new Error('Local app icon: the Web favicon must contain the T mark')
  const icon = await sharp(Buffer.from(tile), { density: 1536 }).resize(888, 888)
    .extend({ top: 68, bottom: 68, left: 68, right: 68, background: { r: 0, g: 0, b: 0, alpha: 0 } })
    .png().toBuffer()
  await writeFile(new URL('../resources/icon-local-macos.png', import.meta.url), icon)
}

if (import.meta.main) await main()
