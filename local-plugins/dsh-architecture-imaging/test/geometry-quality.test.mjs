/** Real Blender checks roof shells, smooth cylinders, UV seams and preview-only objects. */
import assert from 'node:assert/strict'
import {test} from 'node:test'
import {execFile} from 'node:child_process'
import {promisify} from 'node:util'
import {mkdtemp,readFile,writeFile,rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {fileURLToPath} from 'node:url'
import {validateParts,expandParts} from '../scene.mjs'
import {defaults} from '../service.mjs'

const execute=promisify(execFile),blender=process.env.DSH_BLENDER_EXE
test('roof profiles and edge finishes export closed editable parts without the preview studio', {skip:!blender,timeout:60000},async t=>{
 const root=await mkdtemp(join(tmpdir(),'dsh-model-quality-'))
 t.after(()=>rm(root,{recursive:true,force:true}))
 const objects=expandParts(validateParts([
  {name:'Crown',primitive:'ellipsoid',position:[0,0,2],size:[3,2,4],color:[.1,.2,.1]},
  {name:'Solar module',primitive:'box',position:[0,0,6],size:[2,1,.05],material:'photovoltaic',color:[.02,.03,.05]},
  {name:'Outer wall',primitive:'ring_wall',position:[0,0,2],size:[12,12,4],thickness:.5,color:[.7,.7,.7]},
  {name:'Curved roof',primitive:'ring_roof',position:[0,0,4],size:[14,14,2],thickness:4,roofThickness:.12,eaveLift:.25,roofCurve:.85,color:[.1,.2,.3],material:'tile'},
  {name:'Round column',primitive:'cylinder',position:[0,0,1.5],size:[1,1,3],color:[.6,.2,.1],material:'wood'},
  {name:'Hipped roof',primitive:'hip_roof',position:[18,0,3],size:[12,8,2],ridgeLength:4,color:[.2,.3,.4],material:'tile'},
  {name:'Pyramidal roof',primitive:'hip_roof',position:[-18,0,3],size:[8,8,2],ridgeLength:0,color:[.2,.3,.4],material:'tile'},
  {name:'Lit glazing',primitive:'box',position:[8,0,4],size:[5,.2,8],color:[.1,.2,.3],material:'glass',windowLight:{coverage:.6,bayWidth:1.5,floorHeight:4}},
  {name:'Frame',primitive:'window_frame',position:[4,-8,1.5],size:[2,.1,1.5],frameWidth:.06,columns:2,rows:2,rotation:90,material:'metal',color:[.2,.2,.2]},
  {name:'Wall',primitive:'wall',position:[0,-8,1.5],size:[6,.3,3],color:[.6,.6,.6],openings:[{offset:-1.5,width:.8,height:1.2,sill:1,count:2,step:3},{offset:0,width:1,height:2.3,sill:0}]},
 ],defaults))
 const specification=join(root,'spec.json')
 await writeFile(specification,JSON.stringify({objects,output:root,requested:{},assumptions:'Synthetic roof regression',resolution:128,samples:2,
  curveSegments:defaults.curveSegments,roofProfileSegments:defaults.roofProfileSegments,edgeBevelMillimeters:defaults.edgeBevelMillimeters,edgeBevelSegments:defaults.edgeBevelSegments,textureResolution:32}))
 await execute(blender,['--background','--factory-startup','--disable-autoexec','--threads','2','--python-exit-code','1','--python',fileURLToPath(new URL('../building_model.py',import.meta.url)),'--',specification],{timeout:30000,maxBuffer:4*1024*1024})
 const report=JSON.parse(await readFile(join(root,'model-report.json')))
 assert.equal(report.closed,true);assert.equal(report.nonManifoldEdges,0);assert.equal(report.objects,10)
 assert.ok(Math.abs(report.wallReview.ringWalls[0].diameter-12)<1e-5)
 assert.equal(report.wallReview.ringWalls[0].name,'Outer wall')
 assert.ok(Math.abs(report.wallReview.straightWallSpan[0]-6)<1e-5)
 assert.equal(report.previewStudioExcludedFromExports,true)
 const glb=await readFile(join(root,'model.glb')),document=JSON.parse(glb.toString('utf8',20,20+glb.readUInt32LE(12)))
 assert.equal(document.nodes.filter(n=>n.mesh!==undefined).length,10)
 assert.equal(document.nodes.some(n=>n.name?.startsWith('Preview')),false)
 const solarMesh=document.nodes.find(n=>n.name==='Solar module').mesh
 const panel=document.materials[document.meshes[solarMesh].primitives[0].material]
 assert.equal(panel.alphaMode??'OPAQUE','OPAQUE')
 assert.equal(panel.extensions?.KHR_materials_transmission,undefined)
 assert.ok(document.meshes[document.nodes.find(n=>n.name==='Crown').mesh].primitives.length)
 const glazing=document.nodes.find(n=>n.name==='Lit glazing')
 const primitive=document.meshes[glazing.mesh].primitives[0]
 const emission=document.materials[primitive.material].emissiveTexture
 assert.ok(Number.isInteger(primitive.attributes.TEXCOORD_0))
 assert.ok(Number.isInteger(document.images[document.textures[emission.index].source].bufferView))

 const check=join(root,'inspect.py'),inspection=join(root,'inspection.json')
 await writeFile(check,`import bpy,json,math\nfrom mathutils import Vector\nfrom pathlib import Path\nresult={}\nfor name in ['Curved roof','Round column','Hipped roof','Pyramidal roof','Wall']:\n obj=bpy.data.objects[name]; mesh=obj.data\n result[name]={'vertices':len(mesh.vertices),'smoothSides':sum(p.use_smooth for p in mesh.polygons if abs(p.normal.z)<.1)}\n if name=='Curved roof':\n  uv=mesh.uv_layers.active.data\n  result[name]['maxUvSpan']=max(max(uv[i].uv.x for i in p.loop_indices)-min(uv[i].uv.x for i in p.loop_indices) for p in mesh.polygons)\nresult['wallRays']=[bpy.data.objects['Wall'].ray_cast(Vector((x,-1,z)),Vector((0,1,0)))[0] for x,z in [(-1.5,0),(1.5,0),(0,-1),(2.7,0),(0,1.3)]]\nresult['frameRays']=[bpy.data.objects['Frame'].ray_cast(Vector((x,-1,z)),Vector((0,1,0)))[0] for x,z in [(-.5,-.35),(.5,.35),(0,.35),(.5,0),(.98,.35)]]\nresult['studioObjects']=len(bpy.data.collections['Preview studio'].objects)\nPath(${JSON.stringify(inspection)}).write_text(json.dumps(result))\n`)
 await execute(blender,['--background',join(root,'model.blend'),'--disable-autoexec','--python-exit-code','1','--python',check],{timeout:15000,maxBuffer:1024*1024})
 const measured=JSON.parse(await readFile(inspection))
 assert.ok(measured['Curved roof'].maxUvSpan<1)
 assert.ok(measured['Curved roof'].vertices>defaults.curveSegments*6)
 assert.ok(measured['Round column'].smoothSides>=defaults.curveSegments)
 assert.ok(measured.Wall.vertices>8)
 assert.ok(measured.studioObjects>=5)
 assert.deepEqual(measured.frameRays,[false,false,true,true,true])
 assert.deepEqual(measured.wallRays,[false,false,false,true,true])
 const printSpec=join(root,'print-spec.json')
 await writeFile(printSpec,JSON.stringify({mode:'print',input:join(root,'model.glb'),output:root,lengthMm:150,resolution:64,samples:1}))
 await execute(blender,['--background','--factory-startup','--disable-autoexec','--python-exit-code','1','--python',fileURLToPath(new URL('../model_pipeline.py',import.meta.url)),'--',printSpec],{timeout:15000,maxBuffer:1024*1024})
 const printed=JSON.parse(await readFile(join(root,'print-report.json')))
 assert.equal(printed.closed,true);assert.equal(printed.objects,10)
 assert.ok(Math.abs(Math.max(...printed.dimensions)-150)<1e-4)
})
