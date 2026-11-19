/**
 * 从图灵 Harness 的 Web 图标底图生成安装图标。
 *
 * 浏览器安装 Web 应用需要 192px 和 512px 位图；iOS 读取独立的
 * `apple-touch-icon`。网页 favicon 使用原子标志，安装图标使用
 * `apps/web/branding/turing-tile.svg` 的完整底色。生成时裁去外层阴影，
 * 遮罩版本还会把原子标志缩进平台保证可见的区域。
 *
 * favicon、底图和 PNG 由同一矢量资源生成；修改资源后运行
 * `pnpm --filter @deepseek-ai/dsh-web-frontend run render:app-icons` 重新生成。
 * @module render-app-icons
 */

import { readFile, writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { assertNever } from '@deepseek-ai/dsh-util-values'

/** Web 图灵品牌底图，包含 1024 单位的方形图标区域。 */
export const TILE_SOURCE = fileURLToPath(new URL('../branding/turing-tile.svg', import.meta.url))

/** Shared atom artwork used by the Client brand component. */
const MARK_SOURCE = new URL('../../../packages/client/ui-brand-official/src/client/assets/turing-mark.svg', import.meta.url)

/** Directory the generated PNGs are committed to. */
export const ICON_OUTPUT_DIRECTORY = fileURLToPath(new URL('../public/', import.meta.url))

/** Tile edge in source units; every render density is expressed against it. */
const TILE_EDGE = 1024

/** Tile inset in the source canvas: the drop shadow occupies the surrounding band. */
const TILE_INSET = { x: 40, y: 32 } as const

/** Tile centre in source units, the fixed point of the maskable scale. */
const TILE_CENTER = { x: TILE_INSET.x + TILE_EDGE / 2, y: TILE_INSET.y + TILE_EDGE / 2 } as const

/** Density at which the source's own 1:1 scale renders. */
const SOURCE_DENSITY = 72

/** Samples per output pixel along each axis before reduction. */
const RENDER_SCALE = 4

/**
 * 遮罩版本保留的字标比例。缩放后字标位于平台保证可见的圆内；
 * `pwa-manifest.e2e.ts` 会检查已提交图标。
 */
export const MASKABLE_ARTWORK_SCALE = 0.82

/** Radius a platform mask is guaranteed to show, as a fraction of the icon edge. */
export const MASKABLE_SAFE_RADIUS_RATIO = 0.4

/** Root element of the source document, rewritten to crop the canvas to the tile. */
const SOURCE_ROOT = /^<svg[^>]*>/u

/** The tile group's drop shadow; stripped because a launcher icon has no window around it. */
const TILE_SHADOW_GROUP = '<g filter="url(#filter0_d_1637_371)">'

/** 底图中的原子标志组；遮罩图标只缩放这一组。 */
const TILE_ARTWORK_GROUP = '<g filter="url(#filter1_ddi_1637_371)">'

/** One committed install icon: the manifest or link member it serves and its edge in pixels. */
export interface AppIconVariant {
  /** File name inside `public/`. */
  readonly file: string
  /** Square edge in pixels. */
  readonly size: number
  /** Which rendering the platform receives. */
  readonly kind: 'tile' | 'maskable'
}

/**
 * Install icons the Web application ships. Chrome requires the 192px and 512px
 * raster pair to offer installation, prefers a maskable icon for the home
 * screen, and iOS reads the touch icon alone.
 */
export const APP_ICON_VARIANTS: readonly AppIconVariant[] = [
  { file: 'icon-192.png', size: 192, kind: 'tile' },
  { file: 'icon-512.png', size: 512, kind: 'tile' },
  { file: 'icon-maskable-512.png', size: 512, kind: 'maskable' },
  { file: 'apple-touch-icon.png', size: 180, kind: 'tile' },
]

/** The cropped 1:1 root every variant shares, at the tile's own square extent. */
function croppedRoot(): string {
  return `<svg width="${String(TILE_EDGE)}" height="${String(TILE_EDGE)}"`
    + ` viewBox="${String(TILE_INSET.x)} ${String(TILE_INSET.y)} ${String(TILE_EDGE)} ${String(TILE_EDGE)}"`
    + ' fill="none" xmlns="http://www.w3.org/2000/svg">'
}

/** A scale about the tile centre, so a masked crop stays symmetric. */
function aboutCenter(scale: number): string {
  return `translate(${String(TILE_CENTER.x)} ${String(TILE_CENTER.y)}) scale(${String(scale)})`
    + ` translate(${String(-TILE_CENTER.x)} ${String(-TILE_CENTER.y)})`
}

/** Replace the source root so the icon canvas is exactly the tile. */
function reparent(source: string): string {
  const trimmed = source.trim()
  const root = SOURCE_ROOT.exec(trimmed)
  if (root === null) throw new Error('app icons: the tile source has no root element')
  if (!trimmed.includes(TILE_SHADOW_GROUP)) throw new Error('app icons: the tile source has no shadowed tile group')
  if (!trimmed.includes(TILE_ARTWORK_GROUP)) throw new Error('app icons: the tile source has no artwork group')
  return `${croppedRoot()}${trimmed.slice(root[0].length).replace(TILE_SHADOW_GROUP, '<g>')}`
}

/**
 * Rewrite the tile source so the icon canvas is exactly the tile.
 * @param source - 完整的 `turing-tile.svg` 文档。
 * @returns an SVG document whose 1024-unit square is the tile without its shadow.
 */
export function tileDocument(source: string): string {
  return reparent(source)
}

/**
 * Rewrite the tile source into a maskable icon. The tile keeps its own gradient
 * and extent, so the icon's border is the real tile rather than an extension;
 * 仅把原子标志缩进平台保证可见的区域，底色保持完整。
 * @param source - 完整的 `turing-tile.svg` 文档。
 * @returns an SVG document whose artwork survives a circular mask whole.
 */
export function maskableDocument(source: string): string {
  const relocated = reparent(source)
  return relocated.replace(
    TILE_ARTWORK_GROUP,
    `${TILE_ARTWORK_GROUP.slice(0, -1)} transform="${aboutCenter(MASKABLE_ARTWORK_SCALE)}">`,
  )
}

/**
 * Rasterize one rewritten document at a square edge.
 * @param document - output of {@link tileDocument} or {@link maskableDocument}.
 * @param size - square edge in pixels.
 * @returns the PNG bytes.
 */
async function renderPng(document: string, size: number): Promise<Buffer> {
  const { default: sharp } = await import('sharp')
  const renderSize = Math.max(TILE_EDGE, size * RENDER_SCALE)
  // A separate raster preserves the source's filters at full resolution and
  // prevents SVG resize optimizations from bypassing the downsampling step.
  const raster = await sharp(Buffer.from(document), { density: SOURCE_DENSITY * renderSize / TILE_EDGE })
    .png()
    .toBuffer()
  return sharp(raster)
    .resize(size, size, { kernel: 'lanczos3' })
    .png()
    .toBuffer()
}

function documentForVariant(source: string, kind: AppIconVariant['kind']): string {
  switch (kind) {
    case 'tile': return tileDocument(source)
    case 'maskable': return maskableDocument(source)
    default: return assertNever(kind)
  }
}

/**
 * Render every install icon from the tile source.
 * @param source - 完整的 `turing-tile.svg` 文档。
 * @returns one PNG per {@link APP_ICON_VARIANTS} entry, in declaration order.
 */
export async function renderAppIcons(source: string): Promise<readonly { variant: AppIconVariant; png: Buffer }[]> {
  return Promise.all(APP_ICON_VARIANTS.map(async variant => ({
    variant,
    png: await renderPng(
      documentForVariant(source, variant.kind),
      variant.size,
    ),
  })))
}

async function main(): Promise<void> {
  const mark = await readFile(MARK_SOURCE, 'utf8')
  const artwork = mark.replace(SOURCE_ROOT, '<svg x="120" y="112" width="864" height="864" viewBox="0 0 128 128">')
  const source = `<svg xmlns="http://www.w3.org/2000/svg" width="1104" height="1088" viewBox="0 0 1104 1088">
  <defs>
    <linearGradient id="tile" x1="552" y1="32" x2="552" y2="1056" gradientUnits="userSpaceOnUse">
      <stop stop-color="#eeeeef"/>
      <stop offset="1" stop-color="#cbccce"/>
    </linearGradient>
    <filter id="filter0_d_1637_371" x="0" y="0" width="1104" height="1088" filterUnits="userSpaceOnUse">
      <feDropShadow dy="16" stdDeviation="16" flood-color="#000" flood-opacity=".18"/>
    </filter>
    <filter id="filter1_ddi_1637_371" x="120" y="112" width="864" height="864" filterUnits="userSpaceOnUse">
      <feDropShadow dy="4" stdDeviation="4" flood-color="#000" flood-opacity=".12"/>
    </filter>
  </defs>
  <g filter="url(#filter0_d_1637_371)">
    <rect x="40" y="32" width="1024" height="1024" fill="url(#tile)"/>
  </g>
  <g filter="url(#filter1_ddi_1637_371)">
    ${artwork.trim()}
  </g>
</svg>
`
  await writeFile(TILE_SOURCE, source)
  await Promise.all(['favicon.svg', 'favicon-dark.svg'].map(file => writeFile(resolve(ICON_OUTPUT_DIRECTORY, file), mark)))
  const icons = await renderAppIcons(source)
  await Promise.all(icons.map(async ({ variant, png }) => {
    await writeFile(resolve(ICON_OUTPUT_DIRECTORY, variant.file), png)
  }))
  console.info(`app icons: wrote ${icons.map(icon => icon.variant.file).join(', ')} to ${ICON_OUTPUT_DIRECTORY}`)
}

if (process.argv[1] !== undefined && import.meta.filename === resolve(process.argv[1])) await main()
