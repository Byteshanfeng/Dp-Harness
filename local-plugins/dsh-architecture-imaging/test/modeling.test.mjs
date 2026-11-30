/** Logged model requests and restricted tool lifetimes use a private fake Agent and process adapter. */
import assert from 'node:assert/strict'
import {test} from 'node:test'
import {mkdtemp,mkdir,realpath,rm,writeFile,readFile} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {setTimeout as pause} from 'node:timers/promises'
import {createImagingService,ImagingError} from '../service.mjs'
import {createModeling,validateObjects} from '../modeling.mjs'
const objects=[{name:'Ground slab',primitive:'box',position:[0,0,.1],size:[12,8,.2],color:[.6,.6,.7]}]
const brief={brief:'Two-storey building with independent walls and windows',length:12,width:8,storeys:2,storeyHeight:3}
async function setup(t,{question=false,summary=false,timeout=3000,processFailure=false,modalities=['text','image']}={}){
 const root=await realpath(await mkdtemp(join(tmpdir(),'dsh-modeling-'))),directory=join(root,'project');await mkdir(directory)
 const service=createImagingService({root:join(root,'host'),modelingTimeoutMs:timeout});await service.initialize()
 t.after(async()=>{await service.dispose();await rm(root,{recursive:true,force:true})})
 const project=await service.createProject('Model validation',directory)
 let definition,pending=Promise.resolve(),policy,failProcess=processFailure
 const definitions=new Map()
 const sections=new Map()
 const messages=[],calls=[],savedImages=[]
 const summaryStarted=Promise.withResolvers(),summaryFinished=Promise.withResolvers()
 t.after(()=>summaryFinished.resolve())
 const agent={id:'session-modeling-test',status:'idle',model:{select(value){calls.push({selection:value})}},ctx:{systemPrompt:{getSectionOrder(){return 100},section(value){assert.equal(sections.has(value.name),false);sections.set(value.name,value);return()=>sections.delete(value.name)}},tools:{register(value){assert.equal(definitions.has(value.name),false);definitions.set(value.name,value);definition=value;return()=>{definitions.delete(value.name);definition=[...definitions.values()].at(-1)}}},on(name,handler){policy=handler;return()=>{policy=null}},effect(factory){const dispose=factory();let released=false;return()=>{if(!released){released=true;return dispose()}}}},
  cancel(){calls.push('cancel');summaryFinished.resolve()},whenIdle(){return pending},followup(message){messages.push(message);if(!question)pending=Promise.resolve().then(()=>definition.execute({objects,assumptions:'Concept only'},{signal:new AbortController().signal})).then(async()=>{summaryStarted.resolve();if(summary)await summaryFinished.promise}).catch(error=>{calls.push({toolError:error.code})});},
 }
 service.command=async(exe,args,active)=>{
  calls.push('blender')
  const script=args[args.indexOf('--python')+1]
  assert.equal(script,join(active.run,'building_model.py'))
  assert.match(await readFile(script,'utf8'),/import bpy/)
  if(failProcess)throw new ImagingError('RECONSTRUCTION_FAILED')
  if(definition){const content=definition.output.render({}, {objects:1,vertices:8,triangles:12,glbPath:'model.glb',objPath:'model.obj',blendPath:'model.blend'})
  assert.equal(content[0].type,'text');assert.match(content[0].text,/1 editable model parts/)}
  for(const name of ['model.glb','model.obj','model.blend','model-view.png'])await writeFile(join(active.run,name),'test-only-output')
  await writeFile(join(active.run,'model-report.json'),JSON.stringify({objects:1,vertices:8,faces:12,partNames:['Ground slab'],unit:'m'}))
 }
 const services={attachments:{isAttachmentError:()=>false,async saveImages(inputs){savedImages.push(...inputs);return inputs.map((input,index)=>({attachmentId:`test-photo-${index}`,mediaType:input.mediaType,bytes:input.data.length,width:1,height:1,name:input.name}))}},llm:{listProviders(){return[{id:'test',name:'Default provider'},{id:'alternate',name:'Other provider'}]},async listModels(provider){return[{provider,id:provider==='test'?'configured-chat':'vision-model',name:provider==='test'?'Configured chat':'Vision model',inputModalities:provider==='test'?modalities:['text','image']}]},async resolveModelInfo(provider){return{inputModalities:provider==='alternate'?['text','image']:modalities}}},sessionController:{async create(request){calls.push(request);return{sessionId:agent.id}},async rename(request){calls.push(request)}},agents:{get(){return agent}},agentDefaultModel:{currentSelection(){return{provider:'test',model:'configured-chat'}}}}
 const ctx={get:key=>services[key]},runtime={defineTool:value=>value,createUserMessage:value=>value}
 const modeling=await createModeling(ctx,service,runtime)
 t.after(()=>modeling.dispose())
 return{service,project,modeling,messages,calls,savedImages,directory,agent,ctx,runtime,sections,summaryStarted:summaryStarted.promise,finishSummary:()=>summaryFinished.resolve(),definition:name=>name?definitions.get(name):definition,policy:()=>policy,setProcessFailure:value=>{failProcess=value}}
}

test('verified artifacts become available while the model summary is still running',async t=>{
 const h=await setup(t,{summary:true})
 await h.modeling.generate(h.project.id,brief)
 const active=h.service.active
 await h.summaryStarted
 const timer=new AbortController()
 try{
  await Promise.race([active.promise,pause(5000,undefined,{signal:timer.signal}).then(()=>assert.fail('artifact publication waited for the model summary'))])
 }finally{timer.abort();h.finishSummary()}
 const job=(await h.service.snapshot(h.project.id)).jobs.at(-1)
 assert.equal(job.status,'completed');assert.equal(job.artifacts.length,6)
 await h.agent.whenIdle()
})

test('pending summaries retain tool guards and shutdown awaits their cleanup without losing files',async t=>{
 const h=await setup(t,{summary:true})
 await h.modeling.generate(h.project.id,brief)
 const active=h.service.active
 await h.summaryStarted;await active.promise
 assert.equal(h.definition('architecture_get_model'),undefined)
 assert.equal((await h.policy()({name:'bash'},async()=>({kind:'allow'}))).kind,'deny')
 await assert.rejects(h.definition().execute({objects},{signal:new AbortController().signal}),{code:'MODELING_ALREADY_FINISHED'})
 await h.modeling.dispose()
 assert.equal(h.calls.includes('cancel'),true);assert.equal(h.definition(),undefined);assert.equal(h.policy(),null)
 assert.equal((await h.service.snapshot(h.project.id)).jobs.at(-1).status,'completed')
 await assert.rejects(h.modeling.generate(h.project.id,brief),{code:'MODELING_UNAVAILABLE'})
})

test('a rejected model is corrected by named changes without regenerating its untouched parts',async t=>{
 const h=await setup(t,{question:true})
 await h.modeling.generate(h.project.id,brief)
 for(let attempt=0;attempt<200&&!h.definition();attempt++)await pause(5)
 const tool=h.definition(),execution={signal:new AbortController().signal}
 const roof={...objects[0],name:'Roof',size:[12,8,-.2],position:[0,0,3]}
 await assert.rejects(tool.execute({objects:[objects[0],roof],assumptions:'Unseen rear wall inferred'},execution),error=>{
  assert.equal(error.field,'objects[1].size[2]');assert.equal(error.repairable,true);return true
 })
 assert.equal(h.calls.includes('blender'),false)
 // Keep the controlled exporter deterministic while checking the retained parts sent to it.
 const command=h.service.command
 h.service.command=async(exe,args,active)=>{
  const spec=JSON.parse(await readFile(join(active.run,'scene-spec.json'),'utf8'))
  assert.deepEqual(spec.objects[0].size,objects[0].size);assert.equal(spec.objects.length,2)
  assert.equal(spec.assumptions,'Unseen rear wall inferred')
  await command(exe,args,active)
  await writeFile(join(active.run,'model-report.json'),JSON.stringify({objects:2,vertices:16,faces:24}))
 }
 await tool.execute({changes:{upsert:[{...roof,size:[12,8,.2]}]}},execution)
 await h.service.active.promise
 assert.equal((await h.service.snapshot(h.project.id)).jobs.at(-1).status,'completed')
 assert.equal(h.calls.filter(call=>call==='blender').length,1)
})

test('a conversational repair cannot overwrite a newer completed scene',async t=>{
 const h=await setup(t)
 await h.modeling.generate(h.project.id,brief);await h.service.active.promise
 const build=h.definition('architecture_build_model'),edit=h.definition('architecture_edit_model'),execution={signal:new AbortController().signal}
 await assert.rejects(build.execute({objects:[{...objects[0],size:[-1,8,.2]}]},execution),error=>error.repairable===true)
 await edit.execute({changes:{upsert:[{...objects[0],size:[14,8,.2]}]}},execution)
 await assert.rejects(build.execute({changes:{upsert:[objects[0]]}},execution),{code:'MODELING_OBJECTS_INVALID'})
 const jobs=(await h.service.snapshot(h.project.id)).jobs
 assert.equal(jobs.length,2)
 const model=JSON.parse(await h.definition('architecture_get_model').execute({},execution))
 assert.equal(model.parts[0].size[0],14)
})

test('modeling configuration rejects an empty preset before any task starts',()=>{
 assert.throws(()=>createImagingService({root:tmpdir(),modelingPreset:' '}),{code:'INVALID_CONFIGURATION'})
})

test('primitive JSON rejects script payloads, duplicate names and excessive geometry',()=>{
 const limits={maxModelObjects:2,maxModelCoordinate:100}
 assert.equal(validateObjects(objects,limits)[0].primitive,'box')
 assert.throws(()=>validateObjects([{...objects[0],primitive:'python',script:'import os'}],limits),{code:'MODELING_OBJECTS_INVALID'})
 assert.throws(()=>validateObjects([objects[0],{...objects[0],name:' Ground slab '}],limits),{code:'MODELING_OBJECTS_INVALID'})
 assert.throws(()=>validateObjects([{...objects[0],size:[-1,8,1]}],limits),{code:'MODELING_OBJECTS_INVALID'})
 assert.throws(()=>validateObjects([objects[0],objects[0],objects[0]],limits),{code:'MODELING_OBJECTS_INVALID'})
})

test('dimensioned text enters an ordinary Session and publishes actual model files through its scoped tool',async t=>{
 const h=await setup(t)
 assert.equal((await h.modeling.inventory()).model,'configured-chat')
 await h.modeling.generate(h.project.id,brief)
 await h.service.active.promise
 const job=(await h.service.snapshot(h.project.id)).jobs.at(-1)
 assert.equal(job.status,'completed');assert.equal(job.kind,'modeling');assert.equal(job.sessionId,'session-modeling-test')
 assert.equal(h.messages.length,1);assert.equal(h.messages[0].source.kind,'user')
 assert.match(h.messages[0].content[0].text,/主体长度 12 米，宽度 8 米，2 层/)
 assert.equal(h.calls.includes('blender'),true)
 assert.deepEqual(job.artifacts.map(file=>file.name),['model.glb','model.obj','model.blend','model-view.png','model-report.json','scene-spec.json'])
 assert.equal(h.definition().name,'architecture_build_model');assert.ok(h.policy())
})

test('local editing logs its source parts and exports a new version without overwriting the original',async t=>{
 const h=await setup(t,{question:true})
 const waitTool=async(name='architecture_build_model',turn=1)=>{
  for(let attempt=0;attempt<200&&(h.definition()?.name!==name||h.messages.length!==turn);attempt++)await pause(5)
  assert.equal(h.messages.length,turn);assert.equal(h.definition()?.name,name)
 }
 await h.modeling.generate(h.project.id,brief);await waitTool()
 for(const invalid of ['[',JSON.stringify(JSON.stringify(objects)),JSON.stringify([{...objects[0],size:[-1,8,1]}])]){
  await assert.rejects(h.definition().execute({objects:invalid},{signal:new AbortController().signal}),{code:'MODELING_OBJECTS_INVALID'})
 }
 assert.equal(h.calls.includes('blender'),false)
 await h.definition().execute({objects:JSON.stringify(objects),assumptions:'Original slab'},{signal:new AbortController().signal})
 await h.service.active.promise
 const source=(await h.service.snapshot(h.project.id)).jobs.at(-1)
 const{folder}=await h.service.readProject(h.project.id)
 const path=join(folder,'jobs',source.id,'scene-spec.json'),original=await readFile(path,'utf8')
 await h.modeling.generate(h.project.id,{sourceJob:source.id,brief:'Change only the slab color'})
 await waitTool('architecture_edit_model',2)
 assert.equal(h.definition().name,'architecture_edit_model')
 assert.match(h.messages.at(-1).content[0].text,/Ground slab/)
 assert.equal((await h.policy()({name:'architecture_build_model'},async()=>({kind:'allow'}))).kind,'deny')
 await h.definition().execute({changes:JSON.stringify({upsert:[{...objects[0],color:[.2,.3,.4]}]})},{signal:new AbortController().signal})
 await h.service.active.promise
 const edited=(await h.service.snapshot(h.project.id)).jobs.at(-1)
 assert.equal(edited.status,'completed');assert.equal(edited.inputs.editedFrom,source.id)
 assert.equal(await readFile(path,'utf8'),original)
 const saved=JSON.parse(await readFile(join(folder,'jobs',edited.id,'scene-spec.json'),'utf8'))
 assert.deepEqual(saved.parts[0].color,[.2,.3,.4]);assert.equal(saved.editedFrom,source.id)
})

test('a missing editable source is rejected before creating another Session or task',async t=>{
 const h=await setup(t)
 await assert.rejects(h.modeling.generate(h.project.id,{sourceJob:'missing',brief:'Edit roof'}),{code:'MODEL_EDIT_UNAVAILABLE'})
 assert.equal(h.messages.length,0);assert.equal((await h.service.snapshot(h.project.id)).jobs.length,0)
})

test('photo-led buildings dispatch without invented dimensions and save only the supplied constraints',async t=>{
 const h=await setup(t)
 const photo=await h.service.addPhoto(h.project.id,'courtyard.png',[png])
 await h.modeling.generate(h.project.id,{brief:'Follow the courtyard in the photos',planShape:'reference',inputMode:'photo',photos:[photo.photos[0].id]})
 await h.service.active.promise
 const job=(await h.service.snapshot(h.project.id)).jobs.at(-1),{folder}=await h.service.readProject(h.project.id)
 assert.equal(job.status,'completed');assert.equal(job.inputs.planShape,'reference')
 for(const key of ['length','width','storeys','storeyHeight'])assert.equal(Object.hasOwn(job.inputs,key),false)
 const spec=JSON.parse(await readFile(join(folder,'jobs',job.id,'scene-spec.json'),'utf8'))
 assert.deepEqual(spec.requested,{planShape:'reference'})
 assert.match(h.messages[0].content[0].text,/建筑形态按图片和设计要求判断/)
 assert.match(h.messages[0].content[0].text,/被遮挡或完全未知.*建成可编辑构件/)
 assert.match(h.messages[0].content[0].text,/区分内外侧开窗/)
 assert.match(h.sections.get('tool:architecture-design-inputs').text,/不需要.*再次请求确认/)
 assert.doesNotMatch(h.messages[0].content[0].text,/主体长度 12 米，宽度 8 米/)
})

test('diameter constraints survive generation and subsequent conversational resizing',async t=>{
 const h=await setup(t)
 await h.modeling.generate(h.project.id,{brief:'Circular courtyard',planShape:'circular',diameter:12})
 await h.service.active.promise
 assert.match(h.messages[0].content[0].text,/主体外墙直径 12 米/)
 await h.definition('architecture_build_model').execute({objects,dimensions:{diameter:16}},{signal:new AbortController().signal})
 const job=(await h.service.snapshot(h.project.id)).jobs.at(-1),{folder}=await h.service.readProject(h.project.id)
 assert.equal(job.status,'completed')
 const spec=JSON.parse(await readFile(join(folder,'jobs',job.id,'scene-spec.json'),'utf8'))
 assert.deepEqual(spec.requested,{planShape:'circular',diameter:16,length:16,width:16})
 await h.definition('architecture_build_model').execute({objects,dimensions:{planShape:'rectangular',length:18,width:10}},{signal:new AbortController().signal})
 const rectangular=(await h.service.snapshot(h.project.id)).jobs.at(-1)
 assert.equal(rectangular.inputs.planShape,'rectangular');assert.equal(rectangular.inputs.diameter,undefined)
 assert.equal(rectangular.inputs.length,18);assert.equal(rectangular.inputs.width,10)
})

test('a completed modeling Session keeps a scene tool for a later conversational revision',async t=>{
 const h=await setup(t)
 await h.modeling.generate(h.project.id,brief)
 await h.service.active.promise
 assert.ok(h.definition(),'the next user turn must still have a modeling tool')
 const source=(await h.service.snapshot(h.project.id)).jobs.at(-1)
 const context=JSON.parse(await h.definition('architecture_get_model').execute({},{signal:new AbortController().signal}))
 assert.equal(context.version,source.id);assert.equal(context.parts[0].name,'Ground slab')
 await h.definition('architecture_edit_model').execute({changes:{upsert:[{...objects[0],size:[12,12,.2]}]},dimensions:{length:12,width:12,storeys:2,storeyHeight:3}},{signal:new AbortController().signal})
 const jobs=(await h.service.snapshot(h.project.id)).jobs,edited=jobs.at(-1)
 assert.equal(jobs.length,2);assert.equal(edited.status,'completed');assert.equal(edited.sessionId,source.sessionId)
 assert.equal(edited.inputs.editedFrom,source.id);assert.equal(edited.inputs.width,12)
 assert.equal(h.messages.length,1,'the running Agent must not dispatch another chat request')
 assert.equal(JSON.parse(await h.definition('architecture_get_model').execute({},{signal:new AbortController().signal})).version,edited.id)
})

test('saved modeling Sessions restore tools while unrelated Sessions receive none',async t=>{
 const h=await setup(t)
 await h.modeling.generate(h.project.id,brief);await h.service.active.promise
 const restored=await createModeling(h.ctx,h.service,h.runtime)
 t.after(()=>restored.dispose())
 const foreign={...h.agent,id:'session-unrelated',ctx:{tools:{register(){assert.fail('unrelated Agent received modeling tools')}},effect(factory){return factory()}}}
 await restored.restore(foreign)
 await h.modeling.dispose()
 const reopened=createImagingService({...h.service.config});await reopened.initialize()
 reopened.command=h.service.command
 const resumed=await createModeling(h.ctx,reopened,h.runtime);t.after(()=>resumed.dispose())
 await resumed.restore(h.agent)
 assert.ok(h.definition('architecture_build_model'));assert.ok(h.definition('architecture_edit_model'))
 await h.definition('architecture_build_model').execute({objects,assumptions:'Round plan confirmed in the conversation'},{signal:new AbortController().signal})
 const jobs=(await reopened.snapshot(h.project.id)).jobs
 assert.equal(jobs.length,2);assert.equal(jobs.at(-1).status,'completed');assert.equal(jobs.at(-1).sessionId,h.agent.id)
})

test('continuation cancellation settles its task before modeling tools are released at shutdown',async t=>{
 const h=await setup(t)
 await h.modeling.generate(h.project.id,brief);await h.service.active.promise
 const started=Promise.withResolvers(),finish=Promise.withResolvers()
 h.service.command=async()=>{started.resolve();await finish.promise}
 const execution=new AbortController()
 const revision=h.definition('architecture_build_model').execute({objects},{signal:execution.signal})
 const rejected=assert.rejects(revision,{code:'JOB_CANCELLED'})
 await started.promise
 execution.abort()
 let disposed=false
 const disposing=h.modeling.dispose().then(()=>{disposed=true})
 await Promise.resolve()
 assert.equal(disposed,false);assert.ok(h.definition('architecture_build_model'))
 finish.resolve();await rejected;await disposing
 assert.equal(h.definition('architecture_build_model'),undefined)
 const jobs=(await h.service.snapshot(h.project.id)).jobs
 assert.equal(jobs[0].status,'completed');assert.equal(jobs.at(-1).status,'cancelled')
})

test('unreadable continuation scenes and invalid revised dimensions publish no new task',async t=>{
 const h=await setup(t)
 await h.modeling.generate(h.project.id,brief);await h.service.active.promise
 const call=h.definition('architecture_build_model'),execution={signal:new AbortController().signal}
 await assert.rejects(call.execute({objects,dimensions:{length:12,width:-12,storeys:2,storeyHeight:3}},execution),{code:'MODELING_BRIEF_INVALID'})
 const job=(await h.service.snapshot(h.project.id)).jobs.at(-1),{folder}=await h.service.readProject(h.project.id)
 await writeFile(join(folder,'jobs',job.id,'scene-spec.json'),'invalid-json')
 await assert.rejects(call.execute({objects},execution),{code:'MODEL_EDIT_UNAVAILABLE'})
 assert.equal((await h.service.snapshot(h.project.id)).jobs.length,1)
})

test('questions remain visible as waiting and cancelling stops the associated Agent',async t=>{
 const h=await setup(t,{question:true})
 await h.modeling.generate(h.project.id,brief)
 for(let attempt=0;attempt<100&&h.service.active.job.stage!=='modeling_waiting';attempt++)await pause(5)
 assert.equal(h.service.active.job.stage,'modeling_waiting')
 assert.equal((await h.policy()({name:'bash'},async()=>({kind:'allow'}))).kind,'deny')
 await h.service.cancel(h.project.id);await h.service.active.promise
 assert.equal((await h.service.snapshot(h.project.id)).jobs.at(-1).status,'cancelled')
 assert.equal(h.calls.includes('cancel'),true);assert.ok(h.definition('architecture_build_model'))
})

test('model-generation timeout fails explicitly without exposing fabricated artifacts',async t=>{
 const h=await setup(t,{question:true,timeout:40})
 await h.modeling.generate(h.project.id,brief);await h.service.active.promise
 const job=(await h.service.snapshot(h.project.id)).jobs.at(-1)
 assert.equal(job.status,'failed');assert.equal(job.error,'MODELING_TIMEOUT');assert.deepEqual(job.artifacts,[])
})

const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aXioAAAAASUVORK5CYII=','base64')

test('selected photographs become durable image blocks in the modeling Session with recorded source checksums',async t=>{
 const h=await setup(t)
 const updated=await h.service.addPhoto(h.project.id,'facade.png',[png])
 await h.modeling.generate(h.project.id,{...brief,inputMode:'photo',photos:[updated.photos[0].id]})
 await h.service.active.promise
 const job=(await h.service.snapshot(h.project.id)).jobs.at(-1)
 assert.equal(job.status,'completed')
 assert.deepEqual(h.savedImages[0].data,png)
 assert.equal(h.messages[0].content[1].type,'image')
 assert.equal(h.messages[0].content[1].attachment.name,'facade.png')
 assert.match(h.messages[0].content[0].text,/1 张建筑图片/)
 assert.match(h.messages[0].content[0].text,/照片可见的依据、哪些部位据此补建/)
 assert.equal(job.inputs.photos[0].sha256,updated.photos[0].sha256)
 assert.equal(job.inputs.model.model,'configured-chat')
})

test('invalid selections and text-only models reject photo modeling before creating a Session',async t=>{
 const h=await setup(t,{modalities:['text']})
 const updated=await h.service.addPhoto(h.project.id,'facade.png',[png]),id=updated.photos[0].id
 await assert.rejects(h.modeling.generate(h.project.id,{...brief,inputMode:'photo',photos:[]}),{code:'MODELING_PHOTOS_INVALID'})
 await assert.rejects(h.modeling.generate(h.project.id,{...brief,inputMode:'invalid'}),{code:'MODELING_PHOTOS_INVALID'})
 await assert.rejects(h.modeling.generate(h.project.id,{...brief,photos:Array.from({length:7},(_,i)=>`photo-${i}`)}),{code:'MODELING_PHOTO_LIMIT'})
 await assert.rejects(h.modeling.generate(h.project.id,{...brief,photos:[id,id]}),{code:'MODELING_PHOTOS_INVALID'})
 await assert.rejects(h.modeling.generate(h.project.id,{...brief,photos:['missing']}),{code:'MODELING_PHOTOS_INVALID'})
 await assert.rejects(h.modeling.generate(h.project.id,{...brief,photos:[id]}),{code:'MODELING_VISION_UNAVAILABLE'})
 assert.equal(h.calls.length,0);assert.equal(h.savedImages.length,0)
})

test('changed photograph bytes stop modeling before attachment admission or model dispatch',async t=>{
 const h=await setup(t)
 const updated=await h.service.addPhoto(h.project.id,'facade.png',[png]),id=updated.photos[0].id
 await writeFile(join(h.directory,'.architecture-imaging',h.project.id,'photos',`${id}.png`),Buffer.concat([png,Buffer.from('changed')]))
 await h.modeling.generate(h.project.id,{...brief,photos:[id]});await h.service.active.promise
 const job=(await h.service.snapshot(h.project.id)).jobs.at(-1)
 assert.equal(job.status,'failed');assert.equal(job.error,'IMAGE_CHANGED')
 assert.equal(h.calls.length,0);assert.equal(h.savedImages.length,0);assert.equal(h.messages.length,0)
})

test('a failed Blender process fails the task instead of waiting for the modeling timeout',async t=>{
 const h=await setup(t,{processFailure:true,timeout:80})
 await h.modeling.generate(h.project.id,brief);await h.service.active.promise
 const job=(await h.service.snapshot(h.project.id)).jobs.at(-1)
 assert.equal(job.status,'failed');assert.equal(job.error,'MODEL_PROCESS_FAILED')
 assert.deepEqual(job.artifacts,[]);assert.ok(h.definition('architecture_build_model'))
 assert.equal(h.calls.includes('cancel'),true)
})


test('saved scene parts rebuild into a new task without sending another model request',async t=>{
 const h=await setup(t,{processFailure:true})
 await h.modeling.generate(h.project.id,brief);await h.service.active.promise
 const source=(await h.service.snapshot(h.project.id)).jobs.at(-1)
 h.setProcessFailure(false)
 assert.equal(await h.modeling.canRetry(h.project.id,source.id),true)
 await h.modeling.retry(h.project.id,source.id);await h.service.active.promise
 const jobs=(await h.service.snapshot(h.project.id)).jobs,retry=jobs.at(-1)
 assert.equal(jobs[0].status,'failed');assert.equal(jobs[0].id,source.id)
 assert.equal(retry.status,'completed');assert.notEqual(retry.id,source.id)
 assert.equal(retry.inputs.recoveredFrom,source.id);assert.equal(retry.sessionId,source.sessionId)
 assert.equal(retry.artifacts.length,6);assert.equal(h.messages.length,1)
 await assert.rejects(h.modeling.retry(h.project.id,retry.id),{code:'MODEL_RETRY_UNAVAILABLE'})
})

test('missing or malformed saved scenes reject recovery without dispatching a model',async t=>{
 const h=await setup(t,{processFailure:true})
 await h.modeling.generate(h.project.id,brief);await h.service.active.promise
 const source=(await h.service.snapshot(h.project.id)).jobs.at(-1)
 const spec=join(h.directory,'.architecture-imaging',h.project.id,'jobs',source.id,'scene-spec.json')
 await writeFile(spec,JSON.stringify({objects:[]}))
 assert.equal(await h.modeling.canRetry(h.project.id,source.id),false)
 await assert.rejects(h.modeling.retry(h.project.id,source.id),{code:'MODELING_OBJECTS_INVALID'})
 await rm(spec)
 assert.equal(await h.modeling.canRetry(h.project.id,source.id),false)
 await assert.rejects(h.modeling.retry(h.project.id,source.id),{code:'MODEL_RETRY_UNAVAILABLE'})
 assert.equal(h.messages.length,1);assert.equal((await h.service.snapshot(h.project.id)).jobs.length,1)
})


test('a workbench model selection controls its modeling Agent without changing the global default',async t=>{
 const h=await setup(t)
 const inventory=await h.modeling.inventory()
 assert.equal(inventory.models.length,2)
 assert.deepEqual(inventory.defaultSelection,{provider:'test',model:'configured-chat'})
 const selected={provider:'alternate',model:'vision-model'}
 const photo=await h.service.addPhoto(h.project.id,'facade.png',[png])
 await h.modeling.generate(h.project.id,{...brief,photos:[photo.photos[0].id],modelSelection:selected});await h.service.active.promise
 assert.deepEqual((await h.service.snapshot(h.project.id)).jobs.at(-1).inputs.model,selected)
 assert.deepEqual(h.calls.find(call=>call.selection).selection,selected)
 assert.deepEqual((await h.modeling.inventory()).defaultSelection,inventory.defaultSelection)
})

test('unknown model choices reject before creating a modeling Session',async t=>{
 const h=await setup(t)
 for(const modelSelection of [null,{provider:'unknown',model:'vision-model'},{provider:'test',model:'missing'},{provider:12,model:'configured-chat'}]){
  await assert.rejects(h.modeling.generate(h.project.id,{...brief,modelSelection}),{code:'MODELING_MODEL_INVALID'})
 }
 assert.equal(h.messages.length,0);assert.equal(h.calls.length,0)
})

test('photo modeling prefers the available Astra proxy and honors a manual override',async t=>{
 const h=await setup(t)
 const llm=h.ctx.get('llm'),listModels=llm.listModels.bind(llm)
 const astra={provider:'alternate',model:'auto/gpt-6.2-astra'}
 llm.listModels=async provider=>[
  ...await listModels(provider),
  {id:astra.model,name:'GPT-6.2 Astra',inputModalities:provider==='alternate'?['text','image']:['text']}
 ]
 assert.deepEqual((await h.modeling.inventory()).defaultSelection,astra)
 const photos=[(await h.service.addPhoto(h.project.id,'front.png',[png])).photos[0].id]
 await h.modeling.generate(h.project.id,{...brief,photos})
 await h.service.active.promise
 assert.deepEqual((await h.service.snapshot(h.project.id)).jobs.at(-1).inputs.model,astra)
 const manual={provider:'test',model:'configured-chat'}
 await h.modeling.generate(h.project.id,{...brief,photos,modelSelection:manual})
 await h.service.active.promise
 assert.deepEqual((await h.service.snapshot(h.project.id)).jobs.at(-1).inputs.model,manual)
 assert.deepEqual(h.ctx.get('agentDefaultModel').currentSelection(),manual)
})
