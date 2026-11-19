/** Replay the production verifier against real deterministic folder and archive bytes. */
import { mkdir, writeFile } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'
import { zipSync, strToU8 } from 'fflate'
import { defineTool } from '@deepseek-ai/dsh-tools'
import { completionToolOptions } from '../../../local-plugins/dsh-webpage-package/completion-tool.mjs'

/** Register the worker's real tool after preparing its private output directory. */
export function apply(ctx) {
  ctx.on('agent/created', async ({ agent }) => {
    const root = join(agent.session.header.cwd, '.snapshot-patches', 'webpage-output')
    const folder = join(root, '资料包')
    await mkdir(folder, { recursive: true })
    const files = { '资料包/index.html': '<html lang="zh"><body>网页资料</body></html>', '资料包/中文介绍.md': '# 网页资料\n' }
    for (const [path, text] of Object.entries(files)) await writeFile(join(root, path), text)
    await writeFile(`${folder}.zip`, zipSync(Object.fromEntries(Object.entries(files).map(([path, text]) => [path, strToU8(text)]))))
    const signal = new AbortController().signal
    agent.ctx.effect(() => agent.ctx.tools.register(defineTool(completionToolOptions(root, 1048576, signal))), 'webpage replay: verifier')
    agent.ctx.effect(() => agent.ctx.tools.register(defineTool({
      name: 'webpage_package_resume_fixture',
      description: 'Exercise verified capture and translation reuse without network access.',
      parameters: {},
      output: { schema: { type: 'object', additionalProperties: true }, render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }] },
      async execute(_args, execution) {
        const cache = join(agent.session.header.cwd, '.snapshot-patches', 'capture-cache')
        const work = join(cache, 'capture-fixture')
        await mkdir(join(work, 'images'), { recursive: true })
        const url = 'https://example.test/article'
        const content = JSON.stringify({ title: 'Courtyard house', source_url: url, site: 'example.test',
          extra_text: '', container: { tag: 'article' }, images: [], warnings: [], blocks: [{ type: 'text', text: 'A courtyard connects the rooms.' }] })
        const fingerprint = createHash('sha256').update(content).digest('hex')
        await writeFile(join(work, 'content.json'), content)
        await writeFile(join(cache, 'checkpoint.json'), JSON.stringify({ version: 1,
          options: { url, selector: '', max_images: 60, no_cover: false }, directory: 'capture-fixture', files: { 'content.json': fingerprint } }))
        const script = fileURLToPath(new URL('../../../local-plugins/dsh-architecture-desktop/skills/webpage-zh-package/scripts/prepare_page.py', import.meta.url))
        const run = () => promisify(execFile)('python3', [script, url, '--work-root', cache], { signal: execution.signal })
        const first = JSON.parse((await run()).stdout)
        await writeFile(join(work, 'translated.json'), JSON.stringify({ source_sha256: fingerprint, title_zh: '庭院住宅', paragraphs: ['庭院连通各个房间。'] }))
        const retry = JSON.parse((await run()).stdout)
        return { first, retry }
      },
      isConcurrencySafe: () => false,
    })), 'webpage replay: resume')
  })
}
