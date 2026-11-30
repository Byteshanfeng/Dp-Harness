/** Packaged webpage resources use the shared skill registry and unload with their plugin. */
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import SkillRegistry from '@deepseek-ai/dsh-skill'
import * as SkillFilesystem from '@deepseek-ai/dsh-skill-filesystem'
import { expect, it, onTestFinished } from 'vitest'
import * as DesktopSkills from '../../../local-plugins/dsh-architecture-desktop/index.js'

it('loads packaged scripts and instructions, then removes the catalog entry on unload', async () => {
  const ctx = new Context()
  const registry = ctx.plugin(SkillRegistry)
  onTestFinished(() => registry.dispose())
  await registry
  const plugin = ctx.plugin(DesktopSkills)
  onTestFinished(() => plugin.dispose())
  await plugin
  const entries = await ctx.skills.list()
  expect(entries.map(entry => entry.name)).toEqual(['webpage-zh-package'])
  expect(entries[0]).toMatchObject({ source: 'bundled', invocation: { modelInvocable: true, userInvocable: true } })
  const skill = await ctx.skills.get('webpage-zh-package')
  expect(skill?.content).toContain('load_workspace_dependencies')
  expect(skill?.content).toContain('present')
  const resource = skill?.resourceBase
  if (resource?.kind !== 'directory') throw new Error('Packaged skill needs a filesystem resource directory')
  for (const relative of ['scripts/prepare_page.py', 'scripts/scrape_page.py', 'scripts/build_package.py', 'assets/style.css', 'references/translation-schema.md']) {
    expect((await readFile(join(resource.path, relative))).length).toBeGreaterThan(0)
  }
  await plugin.dispose()
  expect(await ctx.skills.get('webpage-zh-package')).toBeUndefined()
})

it('retains user skill precedence and restores it after the product plugin unloads', async () => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-webpage-skill-'))
  const ctx = new Context()
  onTestFinished(async () => {
    await rm(root, { recursive: true, force: true })
  })
  const directory = join(root, 'webpage-zh-package')
  await mkdir(directory)
  await writeFile(join(directory, 'SKILL.md'), '---\nname: webpage-zh-package\ndescription: User workflow.\n---\nUse the user workflow.\n')
  const registry = ctx.plugin(SkillRegistry)
  onTestFinished(() => registry.dispose())
  await registry
  const filesystem = ctx.plugin(SkillFilesystem, { includeDefaultRoots: false, customSkillDirs: [root], watch: false })
  onTestFinished(() => filesystem.dispose())
  await filesystem
  const plugin = ctx.plugin(DesktopSkills)
  onTestFinished(() => plugin.dispose())
  await plugin
  expect((await ctx.skills.get('webpage-zh-package'))?.content).toBe('Use the user workflow.')
  await plugin.dispose()
  expect((await ctx.skills.get('webpage-zh-package'))?.content).toBe('Use the user workflow.')
})
