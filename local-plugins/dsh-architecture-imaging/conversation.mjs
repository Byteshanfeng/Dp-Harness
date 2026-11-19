/** Session-owned scene tools continue saved modeling work without a second chat request. */
import {readFile,realpath,stat} from 'node:fs/promises'
import {join} from 'node:path'
import {ImagingError,within} from './service.mjs'
import {validateParts,editParts,decodeSceneArgument,createSceneSubmission} from './scene.mjs'
import {designKeys,resolveDesign,designInputPolicy} from './design.mjs'

/** Retain tools on linked modeling Agents and restore them when saved Sessions resume.
 * @param {object} service - Project metadata, serialized task admission and process owner.
 * @param {object} runtime - Shared tool factory, metadata and fixed scene exporter.
 * @returns {object} Agent binding, restoration and awaited shutdown operations.
 */
export function createConversations(service,runtime){
  const bindings=new Map()
  let closing=false
  async function source(projectId,sessionId){
    const{project,folder}=await service.readProject(projectId)
    const linked=project.jobs.findLast(job=>job.kind==='modeling'&&job.sessionId===sessionId)
    const job=linked?.status==='completed'?linked:
      project.jobs.findLast(job=>job.kind==='modeling'&&job.sessionId===sessionId&&job.status==='completed')??
      project.jobs.find(job=>job.id===linked?.inputs.editedFrom&&job.kind==='modeling')??linked
    if(!job)throw new ImagingError('MODEL_EDIT_UNAVAILABLE')
    try{
      const run=await realpath(join(folder,'jobs',job.id)),path=await realpath(join(run,'scene-spec.json'))
      if(!within(folder,run)||!within(run,path))throw new ImagingError('PATH_OUTSIDE_PROJECT',403)
      if((await stat(path)).size>service.config.maxModelBytes)throw new ImagingError('ASSET_TOO_LARGE')
      const spec=JSON.parse(await readFile(path,'utf8')),parts=validateParts(spec.parts??spec.objects,service.config)
      if(Buffer.byteLength(JSON.stringify(parts))>service.config.maxEditContextBytes)throw new ImagingError('MODEL_EDIT_TOO_LARGE')
      return{job,parts}
    }catch(error){
      if(error instanceof ImagingError)throw error
      const failure=new ImagingError('MODEL_EDIT_UNAVAILABLE');failure.cause=error;throw failure
    }
  }
  async function execute(projectId,agent,editing,input,execution,submission){
    if(closing)throw new ImagingError('MODELING_UNAVAILABLE',503)
    execution.signal.throwIfAborted()
    const{job,parts}=await source(projectId,agent.id)
    let args={...job.inputs,sourceJob:job.id,photoInputs:job.inputs.photos??[]}
    const dimensions=decodeSceneArgument(input.dimensions,'MODELING_BRIEF_INVALID')
    if(dimensions!==undefined){
      if(!dimensions||typeof dimensions!=='object'||Array.isArray(dimensions))throw new ImagingError('MODELING_BRIEF_INVALID')
      if(dimensions.planShape!==undefined||dimensions.diameter!==undefined){
        delete args.length;delete args.width;delete args.diameter
        if(dimensions.diameter!==undefined&&dimensions.planShape===undefined)args.planShape='circular'
      }
      for(const key of designKeys)if(dimensions[key]!==undefined)args[key]=dimensions[key]
    }
    args=runtime.validateBrief(args,service.config)
    if(submission.version!==job.id){
      submission.version=job.id;submission.submit=createSceneSubmission(service.config);submission.assumptions=''
    }
    if(input.assumptions!==undefined&&(typeof input.assumptions!=='string'||input.assumptions.length>service.config.maxPromptLength))throw new ImagingError('MODELING_OBJECTS_INVALID')
    if(input.assumptions!==undefined)submission.assumptions=input.assumptions
    const objects=editing?editParts(parts,decodeSceneArgument(input.changes,'MODELING_OBJECTS_INVALID'),service.config):submission.submit(input)
    execution.signal.throwIfAborted()
    let value
    const inputs={...job.inputs}
    for(const key of designKeys)delete inputs[key]
    const started=await service.startTask(projectId,'modeling',{...inputs,...resolveDesign(args,service.config),editedFrom:job.id},async active=>{
      active.job.sessionId=agent.id
      await service.serial(()=>service.persistJob(active))
      const abort=()=>{active.cancelled=true;active.abort.abort();active.terminate?.()}
      execution.signal.addEventListener('abort',abort,{once:true})
      try{
        execution.signal.throwIfAborted()
        const output=await runtime.buildScene(service,active,args,objects,submission.assumptions)
        execution.signal.throwIfAborted()
        const s=output.summary
        value={glbPath:join(active.run,'model.glb'),objPath:join(active.run,'model.obj'),blendPath:join(active.run,'model.blend'),objects:s.objects,vertices:s.vertices,triangles:s.faces}
        return output
      }catch(error){
        if(error instanceof ImagingError&&error.code!=='RECONSTRUCTION_FAILED')throw error
        const failure=new ImagingError('MODEL_PROCESS_FAILED');failure.cause=error;throw failure
      }finally{execution.signal.removeEventListener('abort',abort)}
    })
    const active=service.active
    if(active?.job.id===started.id)await active.promise
    const result=(await service.snapshot(projectId)).jobs.find(job=>job.id===started.id)
    if(result?.status!=='completed')throw new ImagingError(result?.status==='cancelled'?'JOB_CANCELLED':result?.error??'MODEL_PROCESS_FAILED')
    return value
  }
  function bind(agent,projectId){
    if(closing||bindings.has(agent.id))return
    const release=agent.ctx.effect(()=>{
      const disposers=[]
      try{
        disposers.push(agent.ctx.systemPrompt.section({name:'tool:architecture-design-inputs',order:agent.ctx.systemPrompt.getSectionOrder('DEPLOYMENT_PERSONA_SUFFIX')+1,text:designInputPolicy}))
        disposers.push(agent.ctx.tools.register(runtime.defineTool({
          name:'architecture_get_model',description:'Read the latest completed scene belonging to this modeling Session before revising it. Parts, dimensions and source version are returned in the tool log.',parameters:{},
          output:{schema:{type:'string'},render:(_input,value)=>[{type:'text',text:value}]},isConcurrencySafe:()=>true,
          async execute(_input,execution){
            execution.signal.throwIfAborted()
            const{job,parts}=await source(projectId,agent.id)
            return JSON.stringify({version:job.id,dimensions:resolveDesign(job.inputs,service.config),parts})
          },presentCall:()=>({card:'generic',title:'Read architectural model',kind:'read'}),
        })))
        for(const editing of [true,false]){
          const options=runtime.sceneToolOptions(service.config,editing)
          const submission={version:undefined,submit:createSceneSubmission(service.config),assumptions:''}
          disposers.push(agent.ctx.tools.register(runtime.defineTool({...options,
            description:options.description+' Read architecture_get_model before revising a completed model. Each successful submission creates a new saved version in the workbench.',
            parameters:{...options.parameters,dimensions:{type:'json',description:'Optional revised constraints {planShape?:"reference"|"rectangular"|"circular"|"custom",diameter?,length?,width?,storeys?,storeyHeight?}, meters. Omitted fields retain their previous values. Circular plans use diameter, not unequal length and width. Supply only when the user changes the geometry or dimensions.'}},
            execute:(input,execution)=>execute(projectId,agent,editing,input,execution,submission),
          })))
        }
        disposers.push(agent.ctx.on('tools/pre-execute',async(execution,next)=>{
          const decision=await next()
          if(decision.kind==='deny')return decision
          return ['architecture_get_model','architecture_build_model','architecture_edit_model'].includes(execution.name)?decision:
            {kind:'deny',reason:'Use only architectural scene tools in this modeling Session.'}
        }))
      }catch(error){for(const dispose of disposers.reverse())dispose();throw error}
      return()=>{bindings.delete(agent.id);for(const dispose of disposers.reverse())dispose()}
    },'architecture-modeling: conversational tools')
    bindings.set(agent.id,{agent,release})
  }
  return{
    bind,
    async suspend(agent){await bindings.get(agent.id)?.release()},
    async restore(agent){
      if(closing||bindings.has(agent.id))return
      for(const entry of service.catalog){
        let project
        try{({project}=await service.readProject(entry.id))}
        catch(error){service.config.onError?.(error);continue}
        if(project.jobs.some(job=>job.kind==='modeling'&&job.sessionId===agent.id)){
          bind(agent,entry.id);return
        }
      }
    },
    async dispose(){
      closing=true
      await service.dispose()
      for(const{release}of bindings.values())await release()
    },
  }
}
