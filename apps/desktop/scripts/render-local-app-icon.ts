/** Render the shared local brand artwork as one macOS application tile. */
import { readFile, writeFile } from 'node:fs/promises'
import sharp from 'sharp'

async function main(): Promise<void> {
  const source = await readFile(new URL('../../web/branding/turing-tile.svg', import.meta.url), 'utf8')
  const tile = source.replace('<rect x="40"', '<rect rx="220" x="40"')
    .replace('<g filter="url(#filter0_d_1637_371)">', '<g>')
  const raster = await sharp(Buffer.from(tile), { density: 144 }).png().toBuffer()
  const icon = await sharp(raster).extract({ left: 80, top: 64, width: 2048, height: 2048 }).resize(888, 888)
    .extend({ top: 68, bottom: 68, left: 68, right: 68, background: { r: 0, g: 0, b: 0, alpha: 0 } })
    .png().toBuffer()
  await writeFile(new URL('../resources/icon-local-macos.png', import.meta.url), icon)
}

if (import.meta.main) await main()
