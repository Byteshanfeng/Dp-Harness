/** Replay the vendored DWG tool registration against a small portable DXF file. */
import {readFile,mkdir,writeFile} from 'node:fs/promises'
import {join} from 'node:path'
import * as dwg from '../../../vendor/external/dsh-dwg-tools/lib/index.js'
export const name='architecture-dwg-fixture'
export const inject=['tools']
export function apply(ctx) {
  ctx.on('agent/created',async({agent})=>{
    const cwd=agent.session.header.cwd,folder=join(cwd,'.snapshot-patches')
    await mkdir(folder,{recursive:true})
    await writeFile(join(folder,'drawing.dxf'),await readFile(new URL('./drawing.dxf',import.meta.url)))
    await agent.ctx.plugin(dwg,{outputDir:folder,allowedInputRoots:[folder],maxFileSizeMB:1,maxEntities:100,maxExtractItems:10,maxImageDimension:1024,maxWorkerTimeMs:10000})
  })
}
