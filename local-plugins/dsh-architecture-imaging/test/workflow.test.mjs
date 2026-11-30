/** Workflow intake and image generation tests use private directories and no paid providers. */
import assert from 'node:assert/strict'
import {test} from 'node:test'
import {mkdtemp,mkdir,realpath,rm,readFile,writeFile,symlink} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {createImagingService} from '../service.mjs'
import {createWorkflow} from '../workflow.mjs'
const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLttAAAAABJRU5ErkJggg==','base64')
async function setup(t,provider){
 const root=await realpath(await mkdtemp(join(tmpdir(),'dsh-workflow-'))),directory=join(root,'project');await mkdir(directory)
 const service=createImagingService({root:join(root,'host')});await service.initialize()
 t.after(async()=>{await service.dispose();await rm(root,{recursive:true,force:true})})
 const project=await service.createProject('Workflow project',directory)
 return{root,directory,service,project,workflow:createWorkflow(service,()=>provider)}
}

test('reference assets stay out of reconstruction photos and retain verified bytes',async t=>{
 const {service,project,workflow}=await setup(t)
 const updated=await workflow.addAsset(project.id,'reference','reference.png',[png])
 assert.equal(updated.photos.length,0);assert.equal(updated.assets.length,1)
 const response=await service.file(project.id,'asset',updated.assets[0].id)
 assert.deepEqual(Buffer.from(await response.arrayBuffer()),png)
 await assert.rejects(workflow.addAsset(project.id,'reference','not-image.png',[Buffer.from('invalid')]),{code:'ASSET_INVALID'})
 await assert.rejects(workflow.addAsset(project.id,'model','script.py',[Buffer.from('print(1)')]),{code:'ASSET_INVALID'})
})

test('render requires explicit consent and sends the selected reference and model exactly once',async t=>{
 const requests=[],provider={describe:()=>({models:['image-model'],defaultModel:'image-model'}),async generate(args,options){requests.push({args,options});return{model:args.model,images:[{data:png,mediaType:'image/png'}]}}}
 const {service,project,workflow}=await setup(t,provider)
 const updated=await workflow.addAsset(project.id,'reference','view.png',[png]),source={kind:'asset',id:updated.assets[0].id}
 await assert.rejects(workflow.render(project.id,{source,model:'image-model',prompt:'Preserve the facade'}),{code:'RENDER_OPTIONS_INVALID'})
 await workflow.render(project.id,{source,model:'image-model',prompt:'Preserve the facade',confirmSend:true})
 await service.active.promise
 const job=(await service.snapshot(project.id)).jobs.at(-1)
 assert.equal(job.status,'completed');assert.equal(requests.length,1)
 assert.equal(requests[0].args.model,'image-model');assert.deepEqual(requests[0].options.references[0].data,png)
 assert.deepEqual(job.artifacts.map(item=>item.name),['render.png','render.json'])
 const report=JSON.parse(await(await service.file(project.id,'artifact',job.id,'render.json')).text())
 assert.equal(report.referenceSha256,updated.assets[0].sha256)
})

test('render rejects changed files and path escapes before sending to a provider',async t=>{
 let calls=0
 const provider={describe:()=>({models:['image-model'],defaultModel:'image-model'}),async generate(){calls++;throw new Error('must not run')}}
 const {root,directory,service,project,workflow}=await setup(t,provider)
 const updated=await workflow.addAsset(project.id,'reference','view.png',[png]),asset=updated.assets[0],source={kind:'asset',id:asset.id}
 const path=join(directory,'.architecture-imaging',project.id,'assets',`${asset.id}.png`)
 await writeFile(path,Buffer.from('changed'))
 await assert.rejects(workflow.render(project.id,{source,prompt:'Render',confirmSend:true}),{code:'IMAGE_CHANGED'})
 await rm(path);await writeFile(join(root,'outside.png'),png);await symlink(join(root,'outside.png'),path)
 await assert.rejects(workflow.render(project.id,{source,prompt:'Render',confirmSend:true}),{code:'PATH_OUTSIDE_PROJECT'})
 assert.equal(calls,0);assert.equal((await service.snapshot(project.id)).jobs.length,0)
})

test('cancelled image requests remain cancelled and publish no outputs',async t=>{
 const provider={describe:()=>({models:['image-model'],defaultModel:'image-model'}),async generate(args,{signal}){
  if(signal.aborted)throw new Error('cancelled')
  await new Promise((resolve,reject)=>signal.addEventListener('abort',()=>reject(new Error('cancelled')),{once:true}))
 }}
 const {service,project,workflow}=await setup(t,provider)
 const updated=await workflow.addAsset(project.id,'reference','view.png',[png])
 await workflow.render(project.id,{source:{kind:'asset',id:updated.assets[0].id},prompt:'Render',confirmSend:true})
 await service.cancel(project.id);await service.active.promise
 const job=(await service.snapshot(project.id)).jobs.at(-1)
 assert.equal(job.status,'cancelled');assert.deepEqual(job.artifacts,[])
})

test('model scaling and conceptual approximation require explicit valid inputs',async t=>{
 const {project,workflow}=await setup(t)
 await assert.rejects(workflow.organize(project.id,{method:'preserve',lengthMeters:0}),{code:'MODEL_OPTIONS_INVALID'})
 await assert.rejects(workflow.organize(project.id,{method:'envelope',lengthMeters:10}),{code:'ENVELOPE_CONFIRM_REQUIRED'})
 await assert.rejects(workflow.print(project.id,{lengthMm:-1}),{code:'PRINT_OPTIONS_INVALID'})
})

test('DWG export refuses unavailable converters and unsupported formats before creating a job',async t=>{
 const {project,workflow,service}=await setup(t)
 service.config.odaExecutable='/missing-turing-test/ODAFileConverter'
 const bundled = process.platform === 'darwin' && process.arch === 'arm64'
 assert.equal((await workflow.inventory()).cad.dwg,bundled)
 await assert.rejects(workflow.cad(project.id,{format:'invalid'}),{code:'CAD_FORMAT_INVALID'})
 if (!bundled) await assert.rejects(workflow.cad(project.id,{format:'dwg'}),{code:'ODA_UNAVAILABLE'})
 assert.equal((await service.snapshot(project.id)).jobs.length,0)
})

test('Apple silicon exports a component mesh using only the bundled DWG engine', {
 skip: process.platform !== 'darwin' || process.arch !== 'arm64' || !process.env.DSH_BLENDER_EXE
}, async t => {
 const {project,workflow,service} = await setup(t)
 service.config.blenderExecutable = process.env.DSH_BLENDER_EXE
 service.config.odaExecutable = '/missing-turing-test/ODAFileConverter'
 const asset = await workflow.addAsset(project.id, 'model', 'triangle.obj', [Buffer.from('o 屋顶/屋脊\nv 0 0 0\nv 2 0 0\nv 0 1 0\nf 1 2 3\n')])
 await workflow.cad(project.id, {format:'dwg',source:{kind:'asset',id:asset.assets[0].id}})
 await service.active.promise
 const job = (await service.snapshot(project.id)).jobs.at(-1)
 assert.equal(job.status, 'completed', job.error)
 assert.equal(job.summary.dwgEngine, 'ACadSharp')
 assert.equal(job.summary.layerNaming,'component')
 assert.deepEqual(Object.keys(job.summary.layers),['M-屋顶_屋脊'])
 const output = await service.file(project.id,'artifact',job.id,'model.dwg')
 assert.equal(Buffer.from(await output.arrayBuffer()).subarray(0,6).toString(), 'AC1032')
})

test('the default keeps completed history beyond twenty jobs and an explicit project cap still applies',async t=>{
 const {service,project}=await setup(t)
 const operation=async()=>({files:[],summary:{}})
 for(let i=0;i<21;i++){
  await service.startTask(project.id,'cad',{},operation)
  await service.active.promise
 }
 assert.equal((await service.snapshot(project.id)).jobs.length,21)
 service.config.maxJobs=21
 await assert.rejects(service.startTask(project.id,'cad',{},operation),{code:'JOB_LIMIT'})
})
