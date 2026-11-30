/** Replay the production scene tool with deterministic Blender output; native Blender has a separate smoke. */
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { defineTool } from '@deepseek-ai/dsh-tools'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import { createHash } from 'node:crypto'
import { buildingToolOptions } from '../../../local-plugins/dsh-architecture-imaging/modeling.mjs'
import { defaults } from '../../../local-plugins/dsh-architecture-imaging/service.mjs'
import {designPrompt,designInputPolicy,photoCompletionBrief} from '../../../local-plugins/dsh-architecture-imaging/design.mjs'

/** Fixture plugin identity. */
export const name = 'architecture-modeling-fixture'
/** Image admission is available before this fixture registers. */
export const inject = ['attachments']
/** Register the production tool on each fixture Agent with a controlled process adapter.
 * @param {object} ctx - Cordis profile context.
 */
export function apply(ctx,config) {
  ctx.on('agent/created', async ({agent}) => {
    agent.model.select({provider:'deepseek-official',model:'deepseek-v4-flash'})
    const cwd=agent.session.header.cwd,run=join(cwd,'.snapshot-patches','model-output')
    await mkdir(run,{recursive:true})
    const editing=config?.editing===true
    if(config?.planShape)agent.ctx.effect(()=>agent.ctx.systemPrompt.section({name:'tool:architecture-design-inputs',order:agent.ctx.systemPrompt.getSectionOrder('DEPLOYMENT_PERSONA_SUFFIX')+1,text:designInputPolicy}))
    const baseObjects=editing?JSON.parse(await readFile(new URL('../architecture-editing/base-scene.json',import.meta.url),'utf8')):undefined
    const image=await readFile(new URL('./reference.png',import.meta.url))
    const attachment=await ctx.attachments.saveImage({data:image,mediaType:'image/png',name:'facade.png'})
    agent.ctx.on('agent/pre-step',async({messages,step},next)=>{if(step===1)messages.push(createUserMessage({content:editing?[{type:'text',text:'Original editable scene: '+JSON.stringify(baseObjects)}]:[...(config?.planShape?[{type:'text',text:photoCompletionBrief(1)+designPrompt({planShape:config.planShape})}]:[]),{type:'image',attachment}],source:{kind:'user'}}));return next()})
    let submitted=false
    const active={run,job:{},abort:new AbortController()}
    const service={
      config:{...defaults,blenderExecutable:'fixture-blender'},
      serial:operation=>operation(),persistJob:async()=>{},
      async command(){
        const spec=JSON.parse(await readFile(join(run,'scene-spec.json'),'utf8'))
        await writeFile(join(cwd,'model-submission.json'),JSON.stringify({objects:spec.objects,requested:spec.requested,assumptions:spec.assumptions,photoInputs:spec.photoInputs,source:spec.source},null,2)+'\n')
        await writeFile(join(run,'model-report.json'),JSON.stringify({objects:spec.objects.length,vertices:24,faces:36}))
      },
    }
    const args={brief:'Concept model',...(config?.planShape?{planShape:config.planShape}:{length:12,width:8,storeys:1,storeyHeight:3}),photoInputs:editing?[]:[{id:'fixture-facade',name:'facade.png',sha256:createHash('sha256').update(image).digest('hex')}],...(editing?{sourceJob:'fixture-original',baseObjects}:{})}
    const control={signal:active.abort.signal,hasSubmitted:()=>submitted,assertRunning:()=>active.abort.signal.throwIfAborted(),complete:()=>{submitted=true},fail:error=>{throw error}}
    agent.ctx.effect(()=>agent.ctx.tools.register(defineTool(buildingToolOptions(service,active,args,control))), 'modeling replay: scene tool')
  })
}
