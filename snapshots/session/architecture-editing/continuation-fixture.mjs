/** Replay conversational revisions through restored production tools with deterministic process output. */
import {mkdir,readFile,writeFile} from 'node:fs/promises'
import {join} from 'node:path'
import {defineTool} from '@deepseek-ai/dsh-tools'
import {createUserMessage} from '@deepseek-ai/dsh-llm'
import {createModeling} from '../../../local-plugins/dsh-architecture-imaging/modeling.mjs'
import {defaults} from '../../../local-plugins/dsh-architecture-imaging/service.mjs'

/** Fixture plugin identity. */
export const name='architecture-conversation-fixture'
/** Restore the production conversation tools for the recorded Agent.
 * @param {object} ctx - Shipped headless profile context.
 */
export function apply(ctx){
  ctx.on('agent/created',async({agent})=>{
    agent.model.select({provider:'deepseek-official',model:'deepseek-v4-flash'})
    const cwd=agent.session.header.cwd,folder=join(cwd,'.snapshot-patches'),run=join(folder,'model-output')
    const parts=JSON.parse(await readFile(new URL('./base-scene.json',import.meta.url),'utf8'))
    await mkdir(join(folder,'jobs','fixture-original'),{recursive:true});await mkdir(run,{recursive:true})
    await writeFile(join(folder,'jobs','fixture-original','scene-spec.json'),JSON.stringify({parts}))
    const inputs={brief:'Concept model',length:12,width:8,storeys:1,storeyHeight:3}
    const project={jobs:[{id:'fixture-original',kind:'modeling',status:'completed',sessionId:agent.id,inputs}]}
    const service={config:{...defaults,blenderExecutable:'fixture-blender'},catalog:[{id:'fixture-project'}],active:null,
      serial:operation=>operation(),persistJob:async()=>{},readProject:async()=>({project,folder}),snapshot:async()=>project,
      async startTask(projectId,kind,inputs,operation){
        const job={id:'fixture-edited',kind,inputs,status:'running'},active={job,run,abort:new AbortController()}
        this.active=active;project.jobs.push(job)
        active.promise=(async()=>{try{await operation(active);job.status='completed'}catch(error){job.status='failed';job.error=error.code}finally{this.active=null}})()
        return job
      },
      async command(){
        const spec=JSON.parse(await readFile(join(run,'scene-spec.json'),'utf8'))
        await writeFile(join(cwd,'model-submission.json'),JSON.stringify({objects:spec.objects,requested:spec.requested,assumptions:spec.assumptions,photoInputs:spec.photoInputs,source:spec.source},null,2)+'\n')
        await writeFile(join(run,'model-report.json'),JSON.stringify({objects:spec.objects.length,vertices:24,faces:36}))
      },
      async dispose(){await this.active?.promise},
    }
    const modeling=await createModeling(ctx,service,{defineTool,createUserMessage})
    ctx.effect(()=>()=>modeling.dispose())
    await modeling.restore(agent)
    agent.ctx.on('agent/pre-step',async({messages,step},next)=>{
      if(step===1)messages.push(createUserMessage({content:[{type:'text',text:'Original editable scene: '+JSON.stringify(parts)}],source:{kind:'user'}}))
      return next()
    })
  })
}
