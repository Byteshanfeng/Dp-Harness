/** Logged ordinary Agent sessions convert a dimensioned brief into bounded Blender scene data. */
import { createRequire } from 'node:module'
import { createHash } from 'node:crypto'
import { pathToFileURL, fileURLToPath } from 'node:url'
import { join } from 'node:path'
import { readFile, writeFile, realpath, stat } from 'node:fs/promises'
import { ImagingError, within } from './service.mjs'
import {validateParts,expandParts,editParts,decodeSceneArgument,createSceneSubmission} from './scene.mjs'
import {createConversations} from './conversation.mjs'
import {designKeys,resolveDesign,designPrompt,designInputPolicy,photoCompletionBrief} from './design.mjs'

const script = fileURLToPath(new URL('./building_model.py',import.meta.url))

/** Validate model-generated geometry before the fixed Blender program receives it.
 * @param {unknown} value - Tool JSON.
 * @param {object} limits - Deployment limits.
 * @returns {object[]} Detached, validated primitives in meters.
 */
export function validateObjects(value,limits) {
  return validateParts(value,limits)
}

/** Export validated geometry without calling a chat model. */
async function buildScene(service,active,args,objects,assumptions) {
  const expanded=expandParts(objects)
  const spec={parts:objects,objects:expanded,curveSegments:service.config.curveSegments,roofProfileSegments:service.config.roofProfileSegments,edgeBevelMillimeters:service.config.edgeBevelMillimeters,edgeBevelSegments:service.config.edgeBevelSegments,textureResolution:service.config.textureResolution,editedFrom:args.sourceJob??null,brief:args.brief,source:args.photoInputs?.length?'image-guided-chat-blender':'chat-model-blender',photoInputs:args.photoInputs??[],requested:resolveDesign(args,service.config),assumptions:assumptions,output:active.run,resolution:service.config.previewResolution,samples:service.config.previewSamples}
  const path=join(active.run,'scene-spec.json')
  await writeFile(path,JSON.stringify(spec,null,2))
  active.job.stage='modeling_blender'
  await service.serial(()=>service.persistJob(active))
  const runnableScript=join(active.run,'building_model.py')
  await writeFile(runnableScript,await readFile(script),{mode:0o600})
  for(const name of ['building_geometry.py','building_materials.py'])await writeFile(join(active.run,name),await readFile(new URL(name,import.meta.url)),{mode:0o600})
  await service.command(service.config.blenderExecutable,['--background','--factory-startup','--disable-autoexec','--threads',String(service.config.maxThreads),'--python-exit-code','1','--python',runnableScript,'--',path],active)
  active.abort.signal.throwIfAborted()
  const summary=JSON.parse(await readFile(join(active.run,'model-report.json'),'utf8'))
  if(!Number.isSafeInteger(summary.objects)||summary.objects!==expanded.length||!(summary.vertices>0)||!(summary.faces>0))throw new ImagingError('OUTPUT_INVALID')
  return {files:['model.glb','model.obj','model.blend','model-view.png','model-report.json','scene-spec.json'],summary}
}

function validateBrief(args,limits) {
  const design=resolveDesign(args,limits)
  if(!args||typeof args.brief!=='string'||!args.brief.trim()||args.brief.length>limits.maxPromptLength||!design)throw new ImagingError('MODELING_BRIEF_INVALID')
  const resolved={...args}
  for(const key of designKeys)delete resolved[key]
  return {...resolved,...design}
}

/** Describe the shared bounded scene tools used during creation and later revisions.
 * @param {object} config - Validated task timeout settings.
 * @param {boolean} editing - Whether the tool submits part changes instead of a full scene.
 * @returns {object} Model-visible parameters, output and presentation metadata.
 */
export function sceneToolOptions(config,editing) {
  return {
  name:editing?'architecture_edit_model':'architecture_build_model',
  description:editing?'Edit only requested named parts of the supplied architectural scene. Submit complete replacement parts in changes.upsert and explicit existing names in changes.remove. Untouched parts remain unchanged; a new version is exported.':
    'Create independently editable architectural parts through Blender. Use wall for straight walls with real openings. Use hip_roof for four-slope roofs and gable_roof for two-slope roofs. Use ring_wall for continuous circular/elliptical walls, ring_slab for annular floors and ring_roof for a continuous pitched annular roof. Split a ring with startAngle/sweepAngle; thickness is radial width in meters. ring_wall.openings makes real window/door holes. Use repeat for repeated floors, columns and windows. Assign architectural material profiles rather than plain colors. Keep building geometry separate from site context.',
  parameters:{[editing?'changes':'objects']:{type:'json',...(editing?{required:true}:{}),description:
    (editing?'Object {upsert:[complete parts],remove:[existing names]}. ':'Array of parts. ')+
    '{name,primitive:"box"|"wall"|"cylinder"|"ellipsoid"|"window_frame"|"gable_roof"|"hip_roof"|"ring_wall"|"ring_slab"|"ring_roof",position:[x,y,z],size:[x,y,z],color:[r,g,b],rotation?:Z degrees,material?:"earth"|"stone"|"wood"|"tile"|"plaster"|"concrete"|"glass"|"metal"|"photovoltaic"|"plain",roughness?:0..1,metallic?:0..1,opacity?:0..1}. Photovoltaic modules are opaque (opacity=1); color is linear RGB. Ellipsoid size gives full axis diameters. For window_frame, size=[width,depth,height] on local X/Y/Z, frameWidth=bar width in meters, columns and rows are pane counts (default 1). Fit the frame inside a wall opening, set the glass back behind the bars as a separate thin box. On box glass panes only, optional windowLight:{coverage:0..1,bayWidth:meters,floorHeight:meters} adds patterned light from occupied rooms. Use only for visibly lit glazing; coverage is the fraction of lit bays. Position is the center; positive meter sizes. Rings require thickness (< half the smaller diameter), optional startAngle=0,sweepAngle=360. ring_roof adds roofThickness, eaveLift and optional roofCurve:0..1 (0=straight slope, 1=strong curvature, use for visible curved eaves). hip_roof adds roofThickness and ridgeLength:0..(size.x*0.999), ridge along local X; ridgeLength=0 gives a four-sided pyramidal roof. Rotate the part for other ridge directions. Straight wall size:[length,thickness,height], openings:[{offset,width,height,sill?:0,count?:1,step?:0}] uses local X offset from the wall center, all meters, sill above bottom, repeated openings must stay inside the wall. ring_wall openings:[{angle,width,height,sill?:0,count?:1,step?:0}] use degrees around Z and meter sizes/sill above wall bottom; count/step repeat openings. Optional repeat:{count,offset?:[dx,dy,dz],angle?:degrees,center?:[cx,cy,cz]} creates independent copies. Prefer compact repeat patterns, preserve circular geometry and continuous roofs; do not imitate curves with a handful of boxes. '+
    `Limits: ${config.maxModelObjects} compact parts, ${config.maxExpandedObjects} expanded parts, ${config.maxRepeatCount} copies per repeat, ${config.maxModelOpenings} openings per wall, ${config.maxMaterialVariants} textured material variants. Use one repeat group for each identical row, storey or radial arrangement; omit optional default values and reuse material colors. Do not write out repeated copies individually.`},
    ...(!editing?{changes:{type:'json',description:'Only after a rejected named objects submission: {upsert:[complete corrected parts],remove:[existing names]}. Omit objects to correct the retained candidate without resending unchanged parts. A full objects array replaces the candidate.'}}:{}),
    assumptions:{type:'string',description:'Concise design assumptions and details requiring designer review.'}},
  output:{schema:{type:'object',additionalProperties:false,properties:{glbPath:{type:'string',required:true},objPath:{type:'string',required:true},blendPath:{type:'string',required:true},objects:{type:'integer',required:true},vertices:{type:'integer',required:true},triangles:{type:'integer',required:true}}},render:(_args,value)=>[{type:'text',text:`Created ${value.objects} editable model parts (${value.vertices} vertices, ${value.triangles} triangles). GLB: ${value.glbPath}; OBJ: ${value.objPath}; Blender: ${value.blendPath}.`}]},
  isConcurrencySafe:()=>false,
  timeoutMs:config.jobTimeoutMs,
  presentCall:input=>({card:'generic',title:editing?'Edit architectural 3D model':'Build architectural 3D model',kind:'execute',rawInput:input}),
  }
}

/**
 * Describe the bounded scene tool; the caller owns Agent registration and task settlement.
 * @param {object} service - Configured file and subprocess owner.
 * @param {object} active - Active task with private output directory.
 * @param {object} args - Validated brief and dimensions.
 * @param {object} control - Submission state, cancellation and completion callbacks.
 * @returns {object} Options accepted by the shared Host defineTool factory.
 */
export function buildingToolOptions(service,active,args,control) {
  const submit=createSceneSubmission(service.config)
  let assumptions=''
  return {...sceneToolOptions(service.config,!!args.baseObjects),
  async execute(input,execution){
    if(control.hasSubmitted()||control.signal.aborted)throw new ImagingError('MODELING_ALREADY_FINISHED')
    if(input.assumptions!==undefined&&(typeof input.assumptions!=='string'||input.assumptions.length>service.config.maxPromptLength))throw new ImagingError('MODELING_OBJECTS_INVALID')
    if(input.assumptions!==undefined)assumptions=input.assumptions
    const objects=args.baseObjects?editParts(args.baseObjects,decodeSceneArgument(input.changes,'MODELING_OBJECTS_INVALID'),service.config):submit(input)
    execution.signal.throwIfAborted()
    const onExecutionAbort=()=>{active.abort.abort();active.terminate?.()}
    execution.signal.addEventListener('abort',onExecutionAbort,{once:true})
    try{
      const output=await buildScene(service,active,args,objects,assumptions)
      execution.signal.throwIfAborted();control.assertRunning()
      const summary=output.summary
      control.complete(output)
      return {glbPath:join(active.run,'model.glb'),objPath:join(active.run,'model.obj'),blendPath:join(active.run,'model.blend'),objects:summary.objects,vertices:summary.vertices,triangles:summary.faces}
    }catch(error){
      const failure=error instanceof ImagingError&&error.code!=='RECONSTRUCTION_FAILED'?error:new ImagingError('MODEL_PROCESS_FAILED')
      if(failure!==error)failure.cause=error
      control.fail(failure)
      throw failure
    }finally{execution.signal.removeEventListener('abort',onExecutionAbort)}
  },
  }
}

/**
 * Bind model generation to the Host's Session and tool services without a second LLM client.
 * @param {object} ctx - Cordis Host context.
 * @param {object} service - Task and subprocess owner.
 * @param {object} [runtime] - Shared Host tool and message factories; unit consumers may supply equivalents.
 * @returns {Promise<object>} Inventory and model submission operations.
 */
export async function createModeling(ctx,service,runtime) {
  const fromHost=async specifier=>import(pathToFileURL(createRequire(process.argv[1]).resolve(specifier)).href)
  const {defineTool}=runtime??await fromHost('@deepseek-ai/dsh-tools')
  const {createUserMessage}=runtime??await fromHost('@deepseek-ai/dsh-llm')
  const conversations=createConversations(service,{defineTool,sceneToolOptions,buildScene,validateBrief})
  const settlements=new Map()
  let closing=false
  const available=()=>!!ctx.get('sessionController')&&!!ctx.get('agents')&&!!ctx.get('agentDefaultModel')
  const catalog=async()=>{
    const llm=ctx.get('llm'),selection=ctx.get('agentDefaultModel')?.currentSelection()
    if(!llm)return []
    try{
      const providers=llm.listProviders()
      const models=(await Promise.all(providers.map(async provider=>(await llm.listModels(provider.id)).map(model=>({provider:provider.id,model:model.id,name:model.name,providerName:provider.name,inputModalities:model.inputModalities}))))).flat()
      if(selection?.model&&!models.some(model=>model.provider===selection.provider&&model.model===selection.model)){
        const info=await llm.resolveModelInfo(selection.provider,selection.model)
        models.push({provider:selection.provider,model:selection.model,name:info.name??selection.model,providerName:providers.find(provider=>provider.id===selection.provider)?.name??selection.provider,inputModalities:info.inputModalities})
      }
      return models
    }catch(error){const failure=new ImagingError('MODELING_MODELS_UNAVAILABLE',503);failure.cause=error;throw failure}
  }
  const defaultSelection=models=>{
    const current=ctx.get('agentDefaultModel')?.currentSelection()
    const candidates=models.filter(route=>route.model===service.config.preferredModel&&
      (!route.inputModalities||route.inputModalities.includes('image')))
    const route=candidates.find(candidate=>candidate.provider===current?.provider)??candidates[0]
    if(!route||(current?.provider===route.provider&&current.model===route.model))return current
    return {provider:route.provider,model:route.model}
  }
  const readRecovery=async(projectId,jobId)=>{
    const {project,folder}=await service.readProject(projectId)
    const source=project.jobs.find(job=>job.id===jobId&&job.kind==='modeling'&&['failed','cancelled','interrupted'].includes(job.status))
    if(!source)throw new ImagingError('MODEL_RETRY_UNAVAILABLE')
    const resolved=validateBrief(source.inputs,service.config)
    let spec
    try{
      const run=await realpath(join(folder,'jobs',source.id)),path=await realpath(join(run,'scene-spec.json'))
      if(!within(folder,run)||!within(run,path))throw new ImagingError('PATH_OUTSIDE_PROJECT',403)
      const info=await stat(path)
      if(!info.isFile())throw new ImagingError('MODEL_RETRY_UNAVAILABLE')
      if(info.size>service.config.maxModelBytes)throw new ImagingError('ASSET_TOO_LARGE')
      spec=JSON.parse(await readFile(path,'utf8'))
    }catch(error){
      if(error instanceof ImagingError)throw error
      const failure=new ImagingError('MODEL_RETRY_UNAVAILABLE');failure.cause=error;throw failure
    }
    const objects=validateObjects(spec?.parts??spec?.objects,service.config)
    if(typeof spec.assumptions!=='string'||spec.assumptions.length>service.config.maxPromptLength)throw new ImagingError('MODELING_OBJECTS_INVALID')
    const photoInputs=source.inputs.photos??[]
    if(!Array.isArray(photoInputs)||photoInputs.length>service.config.maxModelPhotos||photoInputs.some(photo=>!photo||typeof photo.id!=='string'||typeof photo.name!=='string'||!/^[a-f0-9]{64}$/u.test(photo.sha256)))throw new ImagingError('MODELING_PHOTOS_INVALID')
    const args={...resolved,photoInputs,sourceJob:source.inputs.editedFrom}
    return {source,resolved,args,objects,assumptions:spec.assumptions}
  }
  return {
    restore:agent=>conversations.restore(agent),
    async dispose(){
      closing=true
      await service.dispose()
      for(const {agent}of settlements.values())agent.cancel({kind:'user'})
      await Promise.all([...settlements.values()].map(entry=>entry.promise))
      await conversations.dispose()
    },
    async inventory(){
      const models=await catalog(),selection=defaultSelection(models)
      return {available:available()&&!!selection?.model,imageAvailable:!!ctx.get('attachments')&&!!ctx.get('llm'),model:selection?.model??'',defaultSelection:selection,models}
    },
    async canRetry(projectId,jobId){
      try{await readRecovery(projectId,jobId);return true}
      catch(error){
        if(error instanceof ImagingError&&['MODEL_RETRY_UNAVAILABLE','MODELING_OBJECTS_INVALID','MODELING_BRIEF_INVALID','MODELING_PHOTOS_INVALID','ASSET_TOO_LARGE'].includes(error.code))return false
        throw error
      }
    },
    async retry(projectId,jobId){
      const {source,resolved,args,objects,assumptions}=await readRecovery(projectId,jobId)
      return service.startTask(projectId,'modeling',{...resolved,recoveredFrom:source.id},async active=>{
        if(source.sessionId)active.job.sessionId=source.sessionId
        try{return await buildScene(service,active,args,objects,assumptions)}
        catch(error){
          if(error instanceof ImagingError&&error.code!=='RECONSTRUCTION_FAILED')throw error
          const failure=new ImagingError('MODEL_PROCESS_FAILED');failure.cause=error;throw failure
        }
      })
    },
    async generate(projectId,args){
      if(closing||!available())throw new ImagingError('MODELING_UNAVAILABLE',503)
      if(!args||typeof args!=='object'||Array.isArray(args))throw new ImagingError('MODELING_BRIEF_INVALID')
      const {project,folder}=await service.readProject(projectId)
      if(args?.sourceJob!==undefined){
        const source=project.jobs.find(job=>job.id===args.sourceJob&&job.kind==='modeling'&&job.status==='completed')
        if(!source)throw new ImagingError('MODEL_EDIT_UNAVAILABLE')
        const path=await realpath(join(folder,'jobs',source.id,'scene-spec.json'))
        if(!within(folder,path))throw new ImagingError('PATH_OUTSIDE_PROJECT',403)
        if((await stat(path)).size>service.config.maxModelBytes)throw new ImagingError('ASSET_TOO_LARGE')
        const spec=JSON.parse(await readFile(path,'utf8'))
        args={...source.inputs,brief:args.brief,modelSelection:args.modelSelection,sourceJob:source.id,inputMode:'text',photos:[],
          baseObjects:validateObjects(spec.parts??spec.objects,service.config),photoInputs:source.inputs.photos??[]}
      }
      if(args.baseObjects&&Buffer.byteLength(JSON.stringify(args.baseObjects))>service.config.maxEditContextBytes)throw new ImagingError('MODEL_EDIT_TOO_LARGE')
      args=validateBrief(args,service.config)
      if(args.inputMode!==undefined&&!['photo','text'].includes(args.inputMode))throw new ImagingError('MODELING_PHOTOS_INVALID')
      const photoIds=args.photos??[]
      if(!Array.isArray(photoIds)||photoIds.some(value=>typeof value!=='string')||new Set(photoIds).size!==photoIds.length
        ||(args.inputMode==='photo'&&!photoIds.length))throw new ImagingError('MODELING_PHOTOS_INVALID')
      if(photoIds.length>service.config.maxModelPhotos)throw new ImagingError('MODELING_PHOTO_LIMIT')
      const photos=photoIds.map(id=>project.photos.find(photo=>photo.id===id))
      if(photos.some(photo=>!photo||!['.jpg','.jpeg','.png'].includes(photo.extension)))throw new ImagingError('MODELING_PHOTOS_INVALID')
      const routes=await catalog()
      let selection=defaultSelection(routes)
      if(args.modelSelection!==undefined){
        const requested=args.modelSelection
        if(!requested||typeof requested.provider!=='string'||typeof requested.model!=='string'||!routes.some(model=>model.provider===requested.provider&&model.model===requested.model))throw new ImagingError('MODELING_MODEL_INVALID')
        selection=selection?.provider===requested.provider&&selection.model===requested.model?selection:{provider:requested.provider,model:requested.model}
      }
      if(!selection?.model)throw new ImagingError('MODELING_UNAVAILABLE',503)
      if(photos.length){
        if(!ctx.get('attachments')||!ctx.get('llm'))throw new ImagingError('MODELING_VISION_UNAVAILABLE',503)
        const model=await ctx.get('llm').resolveModelInfo(selection.provider,selection.model)
        if(model.inputModalities&&!model.inputModalities.includes('image'))throw new ImagingError('MODELING_VISION_UNAVAILABLE')
      }
      const photoInputs=args.baseObjects?args.photoInputs:photos.map(({id,name,sha256})=>({id,name,sha256}))
      args={...args,photoInputs}
      return service.startTask(projectId,'modeling',{brief:args.brief,...resolveDesign(args,service.config),photos:photoInputs,model:selection,...(args.sourceJob?{editedFrom:args.sourceJob}:{})},async active=>{
        const images=[]
        if(photos.length){
          const inputs=[]
          for(const photo of photos){
            active.abort.signal.throwIfAborted()
            const response=await service.file(projectId,'photo',photo.id)
            const chunks=[];let bytes=0
            for await(const chunk of response.body){
              active.abort.signal.throwIfAborted();bytes+=chunk.length
              if(bytes>service.config.maxImageBytes)throw new ImagingError('IMAGE_TOO_LARGE')
              chunks.push(chunk)
            }
            const data=Buffer.concat(chunks)
            if(createHash('sha256').update(data).digest('hex')!==photo.sha256)throw new ImagingError('IMAGE_CHANGED')
            inputs.push({data,mediaType:response.headers.get('content-type'),name:photo.name})
          }
          try{images.push(...await ctx.get('attachments').saveImages(inputs))}
          catch(error){
            if(!ctx.get('attachments').isAttachmentError(error))throw error
            const failure=new ImagingError('MODELING_PHOTOS_INVALID');failure.cause=error;throw failure
          }
          active.abort.signal.throwIfAborted()
        }
        const controller=ctx.get('sessionController')
        const created=await controller.create({cwd:project.directory,agentPreset:service.config.modelingPreset})
        active.job.sessionId=created.sessionId
        await service.serial(()=>service.persistJob(active))
        const agent=ctx.get('agents').get(created.sessionId)
        if(!agent)throw new ImagingError('MODELING_UNAVAILABLE')
        await conversations.suspend(agent)
        agent.model.select(selection)
        await controller.rename({sessionId:created.sessionId,title:`3D 建模 · ${project.name}`})
        let resolveResult,rejectResult,submitted=false,failed=false
        const result=new Promise((resolve,reject)=>{resolveResult=resolve;rejectResult=reject})
        // Install the rejection observer before an abort or model step can settle it.
        const observed=result.then(value=>({value}),error=>({error}))
        const timedOut=new AbortController()
        const timer=setTimeout(()=>timedOut.abort(),service.config.modelingTimeoutMs)
        const signal=AbortSignal.any([active.abort.signal,timedOut.signal])
        const assertRunning=()=>{if(signal.aborted)throw new ImagingError(timedOut.signal.aborted?'MODELING_TIMEOUT':'JOB_CANCELLED')}
        const abort=()=>{
          active.cancelled=active.abort.signal.aborted
          active.terminate?.()
          agent.cancel({kind:'user'})
          rejectResult(new ImagingError(timedOut.signal.aborted?'MODELING_TIMEOUT':'JOB_CANCELLED'))
        }
        signal.addEventListener('abort',abort,{once:true})
        let releasePolicy,releaseTool,releaseSession,releasePrompt,handedOff=false
        const cleanup=async()=>{
          clearTimeout(timer);signal.removeEventListener('abort',abort)
          await releaseSession?.();await releaseTool?.();await releasePolicy?.();await releasePrompt?.()
          if(!closing&&ctx.get('agents').get(agent.id)===agent)conversations.bind(agent,projectId)
        }
        try{
          releasePrompt=agent.ctx.effect(()=>agent.ctx.systemPrompt.section({name:'tool:architecture-design-inputs',order:agent.ctx.systemPrompt.getSectionOrder('DEPLOYMENT_PERSONA_SUFFIX')+1,text:designInputPolicy}),'architecture-modeling: optional design constraints')
          releasePolicy=agent.ctx.on('tools/pre-execute',async(execution,next)=>{
            const decision=await next()
            if(decision.kind==='deny')return decision
            if(execution.name!==(args.baseObjects?'architecture_edit_model':'architecture_build_model'))return {kind:'deny',reason:'Use only the scene tool registered for this modeling task. Ask the designer in the conversation if information is missing.'}
            return decision
          })
          releaseTool=agent.ctx.effect(()=>agent.ctx.tools.register(defineTool(buildingToolOptions(service,active,args,{
            signal,hasSubmitted:()=>submitted||failed,assertRunning,
            complete:output=>{submitted=true;resolveResult(output)},
            fail:error=>{failed=true;rejectResult(error)},
          }))), 'architecture-modeling: scene tool')
          releaseSession=agent.ctx.effect(()=>()=>{if(!submitted)rejectResult(new ImagingError('MODELING_SESSION_CLOSED'))},'architecture-modeling: Session lifetime')
          assertRunning()
          active.job.stage='modeling_agent'
          await service.serial(()=>service.persistJob(active))
          const imageBrief=photos.length?photoCompletionBrief(photos.length):''
          const text=args.baseObjects?`请按以下要求局部修改现有模型：${args.brief}。调用 architecture_edit_model，仅提交被修改部件的完整参数及明确删除的名称。未修改部件由工具保留。保留现有尺度与位置；不重建整个建筑。当前部件（米制，重复项是可整体修改的参数化构件组）：${JSON.stringify(args.baseObjects)}`:`${imageBrief}请根据以下已确认条件创建可编辑建筑三维模型。\n设计要求：${args.brief}\n${designPrompt(args)}\n调用 architecture_build_model，提交独立命名的墙段、楼板、门窗、屋顶与必要楼梯等实际网格部件，不要只生成一个长方体，不要输出图片或点云。先保持照片的主次体量比例、屋顶轮廓、檐口层次和门窗节奏，再补充细节；不要用对称假设替代明显的不对称特征。两坡屋顶使用 gable_roof，四坡屋顶使用 hip_roof，并用 ridgeLength 控制屋脊长度；圆形/椭圆形建筑使用 ring_wall、ring_slab、ring_roof 保留连续曲面，可见弧形坡面和翘檐时给 ring_roof 配置 roofCurve、eaveLift；ring_wall 的 openings 直接开洞，重复门窗和楼层使用 repeat。依据照片分配 earth、stone、wood、tile、glass 等材质。模型范围包括主体及照片中能辨认的院内场地；建筑外围的大范围地形、植被和道路只在用户要求时建模。平直墙面优先使用 wall 及其 openings 直接开洞，门窗框、窗玻璃保留独立部件；不能把窗玻璃放在未开洞的实心墙上冒充窗户。按要求预留门窗开口；未确定的细节采用明确标注的概念设计假设。相同尺寸、材质的重复构件用 repeat 或 openings 的 count/step 保留全部细节，不逐个展开输出；省略取默认值的可选字段，直接提交工具参数，不先写长篇设计过程。若校验返回 repairable，使用 changes 只替换被指出的部件，不重发整套 objects。不要使用 Python、Shell、文件工具或其他 Blender 工具。工具成功后简要交代成果和假设，等待设计师复核；不要声称法规或施工合规。`
          agent.followup(createUserMessage({content:[{type:'text',text},...images.map(attachment=>({type:'image',attachment}))],source:{kind:'user'}}))
          const settle=observed.then(async outcome=>{
            if(outcome.error)throw outcome.error
            return outcome.value
          })
          void agent.whenIdle().then(async()=>{
            if(!submitted&&!failed&&!signal.aborted){active.job.stage='modeling_waiting';await service.serial(()=>service.persistJob(active))}
          }).catch(error=>{rejectResult(error)})
          const output = await settle
          assertRunning()
          // Keep tool guards until the Agent settles; artifact publication does not wait for its summary.
          const promise=agent.whenIdle().finally(cleanup).catch(error=>{service.config.onError?.(error)})
            .finally(()=>settlements.delete(agent.id))
          settlements.set(agent.id,{agent,promise})
          handedOff=true
          return output
        }finally{
          if(!handedOff){
            try{agent.cancel({kind:'user'});await agent.whenIdle()}
            finally{await cleanup()}
          }
        }
      })
    },
  }
}
