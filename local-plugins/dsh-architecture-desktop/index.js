/** Product composition and bundled webpage translation skills. */
import { statSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import * as SkillFilesystem from '@deepseek-ai/dsh-skill-filesystem'

/** Cordis plugin identity. */
export const name = 'architecture-desktop-product'
/** Host services required by the packaged skill provider. */
export const inject = ['skills']

/**
 * Register packaged skills through the standard filesystem provider.
 * @param {import('@deepseek-ai/cordis').Context} ctx - Host skill registry context.
 */
export function apply(ctx) {
  // Python opens physical files and cannot traverse Electron's virtual ASAR directory.
  const root = fileURLToPath(new URL('./skills/', import.meta.url))
    .replace(/([\\/])app\.asar([\\/])/u, '$1app.asar.unpacked$2')
  for (const resource of ['SKILL.md', 'scripts/prepare_page.py', 'scripts/scrape_page.py', 'scripts/build_package.py', 'assets/style.css', 'references/translation-schema.md']) {
    const path = join(root, 'webpage-zh-package', resource)
    if (!statSync(path).isFile()) throw new Error(`architecture-desktop: bundled skill file missing: ${path}`)
  }
  ctx.plugin(SkillFilesystem, {
    providerName: 'architecture-desktop-skills',
    includeDefaultRoots: false,
    bundledSkillDir: root,
    watch: false,
  })
}
