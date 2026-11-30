/** Architectural parts are bounded before Blender, and edits preserve unselected source parts. */
import {test} from 'node:test'
import assert from 'node:assert/strict'
import {validateParts,expandParts,editParts,createSceneSubmission} from '../scene.mjs'
import {defaults,createImagingService} from '../service.mjs'
import {tmpdir} from 'node:os'

const wall={name:'Outer wall',primitive:'ring_wall',position:[0,0,1.5],size:[24,24,3],color:[.65,.45,.25],material:'earth',thickness:.6,
  openings:[{angle:0,width:.7,height:1,sill:1.2,count:32,step:11.25}],repeat:{count:4,offset:[0,0,3]}}
test('curved parts retain openings, PBR settings and compact repetition',()=>{
  const parts=validateParts([wall],defaults),expanded=expandParts(parts)
  assert.equal(expanded.length,4);assert.equal(expanded[3].position[2],10.5)
  assert.equal(expanded[0].openings[0].count,32);assert.equal(expanded[0].material,'earth')
  assert.equal(parts[0].repeat.count,4)
})
test('invalid ring thickness, openings, material and expanded geometry are rejected',()=>{
  for(const bad of [{...wall,thickness:13},{...wall,material:'photovoltaic',opacity:.28},{...wall,material:'script'},{...wall,openings:[{angle:0,width:1,height:4}]},
    {...wall,repeat:{count:2,offset:[Infinity,0,0]}},{...wall,repeat:{count:2001,offset:[0,0,1]}}]){
    assert.throws(()=>validateParts([bad],defaults),{code:'MODELING_OBJECTS_INVALID'})
  }
  assert.throws(()=>validateParts([wall],{...defaults,maxExpandedObjects:3}),{code:'MODELING_OBJECTS_INVALID'})
  assert.throws(()=>validateParts([wall],{...defaults,maxGeometryCells:100}),{code:'MODELING_OBJECTS_INVALID'})
})
test('lit window bays survive repetition and count toward the shared material limit',()=>{
  const glass={name:'Facade',primitive:'box',material:'glass',color:[.1,.2,.3],size:[4,.2,8],position:[0,0,4],
    repeat:{count:2,offset:[4,0,0]},windowLight:{coverage:.4,bayWidth:2,floorHeight:4}}
  const parts=expandParts(validateParts([glass],defaults))
  assert.deepEqual(parts[1].windowLight,glass.windowLight)
  for(const bad of [{material:'metal'},{windowLight:{...glass.windowLight,coverage:2}},
    {windowLight:{...glass.windowLight,bayWidth:0}},{windowLight:{coverage:1}}]){
    assert.throws(()=>validateParts([{...glass,...bad}],defaults),{code:'MODELING_OBJECTS_INVALID'})
  }
  const brighter={...glass,name:'Bridge',windowLight:{...glass.windowLight,coverage:.9}}
  assert.throws(()=>validateParts([glass,brighter],{...defaults,maxMaterialVariants:1}),{code:'MODELING_OBJECTS_INVALID'})
})

test('a local edit changes only named parts and leaves its source version intact',()=>{
  const roof={name:'Roof',primitive:'ring_roof',position:[0,0,13],size:[26,26,2],color:[.2,.2,.2],material:'tile',thickness:5}
  const source=validateParts([wall,roof],defaults),before=JSON.stringify(source)
  const result=editParts(source,{upsert:[{...roof,color:[.5,.1,.08]}]},defaults)
  assert.deepEqual(result[0],source[0]);assert.notDeepEqual(result[1],source[1]);assert.equal(JSON.stringify(source),before)
  assert.throws(()=>editParts(source,{remove:['Unspecified wall']},defaults),{code:'MODELING_OBJECTS_INVALID'})
  assert.throws(()=>editParts(source,{remove:['Roof'],upsert:[roof]},defaults),{code:'MODELING_OBJECTS_INVALID'})
})
test('expanded names and rotated copies stay unique and inside coordinate limits',()=>{
  const column={name:'Column',primitive:'box',size:[.2,.2,3],position:[5,0,1.5],color:[.3,.2,.1],repeat:{count:4,angle:90}}
  const parts=expandParts(validateParts([column],defaults))
  assert.ok(Math.abs(parts[1].position[0])<1e-10);assert.equal(parts[1].position[1],5)
  assert.throws(()=>validateParts([column,{...column,name:'Column · 2',repeat:undefined}],defaults),{code:'MODELING_OBJECTS_INVALID'})
  assert.throws(()=>validateParts([{...column,repeat:{count:4,offset:[defaults.maxModelCoordinate,0,0]}}],defaults),{code:'MODELING_OBJECTS_INVALID'})
})

test('validation identifies the exact field and limit without echoing submitted text',()=>{
 assert.throws(()=>validateParts([{...wall,thickness:20}],defaults),error=>{
  assert.equal(error.code,'MODELING_OBJECTS_INVALID');assert.equal(error.field,'objects[0].thickness')
  assert.match(error.message,/11\.97/);assert.doesNotMatch(error.message,/Outer wall/)
  return true
 })
 assert.throws(()=>validateParts([wall],{...defaults,maxMaterialVariants:0}),error=>error.field==='objects.material')
})

test('successive named corrections retain untouched parts and revalidate the whole scene',()=>{
 const slab={name:'Slab',primitive:'box',position:[0,0,.1],size:[12,8,.2],color:[.6,.6,.6]}
 const submit=createSceneSubmission(defaults)
 const rejected=[slab,{...wall,thickness:20}]
 assert.throws(()=>submit({objects:JSON.stringify(rejected)}),error=>error.repairable===true&&/changes/.test(error.message))
 rejected[0].size[0]=999
 assert.throws(()=>submit({changes:{upsert:[{...wall,thickness:.4,openings:[{angle:0,width:1,height:8}]}]}}),error=>error.field==='objects[1].openings[0].height')
 const result=submit({changes:JSON.stringify({upsert:[{...wall,thickness:.4}]})})
 assert.equal(result[0].size[0],12);assert.equal(result[1].thickness,.4)
 assert.throws(()=>submit({changes:{remove:['Slab']}}),{code:'MODELING_OBJECTS_INVALID'})
})

test('oversized, ambiguous and malformed candidates never become repairable',()=>{
 const submit=createSceneSubmission({...defaults,maxEditContextBytes:10})
 assert.throws(()=>submit({objects:[{...wall,thickness:20}]}),error=>error.repairable===false)
 assert.throws(()=>submit({changes:{upsert:[wall]}}),{code:'MODELING_OBJECTS_INVALID'})
 assert.throws(()=>submit({objects:[wall],changes:{remove:['wall']}}),{code:'MODELING_OBJECTS_INVALID'})
 const full=createSceneSubmission(defaults)
 assert.throws(()=>full({objects:[{...wall,thickness:20}]}),{code:'MODELING_OBJECTS_INVALID'})
 assert.throws(()=>full({changes:{upsert:[wall,wall]}}),{code:'MODELING_OBJECTS_INVALID'})
 assert.throws(()=>full({objects:[wall],changes:{}}),{code:'MODELING_OBJECTS_INVALID'})
})

test('one corrected part avoids retransmitting a hundred-part scene with identical validated geometry',()=>{
 const parts=Array.from({length:100},(_,i)=>({name:`Column ${i}`,primitive:'box',position:[i,0,1.5],size:[.2,.2,3],color:[.5,.5,.5]}))
 const rejected=structuredClone(parts);rejected[75].size[0]=-1
 const submit=createSceneSubmission(defaults)
 assert.throws(()=>submit({objects:rejected}),{code:'MODELING_OBJECTS_INVALID'})
 const correction={changes:{upsert:[parts[75]]}}
 assert.deepEqual(submit(correction),validateParts(parts,defaults))
 assert.ok(Buffer.byteLength(JSON.stringify(correction))<Buffer.byteLength(JSON.stringify({objects:parts}))*.02)
})

test('hip and curved ring roofs retain closed-shell parameters and respect geometry budgets',()=>{
 const hip={name:'Four slopes',primitive:'hip_roof',position:[0,0,4],size:[12,8,2],color:[.2,.3,.4]}
 assert.equal(validateParts([hip],defaults)[0].ridgeLength,4)
 assert.equal(validateParts([{...hip,ridgeLength:0}],defaults)[0].ridgeLength,0)
 const roof={...wall,primitive:'ring_roof',openings:undefined,repeat:undefined,roofCurve:.8,roofThickness:.1,eaveLift:.2}
 assert.equal(validateParts([roof],defaults)[0].roofCurve,.8)
 for(const bad of [{...hip,ridgeLength:12},{...hip,roofThickness:2},{...hip,roofCurve:.5},{...roof,roofCurve:1.1}]){
  assert.throws(()=>validateParts([bad],defaults),{code:'MODELING_OBJECTS_INVALID'})
 }
 assert.throws(()=>validateParts([roof],{...defaults,maxGeometryCells:1000}),{code:'MODELING_OBJECTS_INVALID'})
})

test('quality configuration rejects unbounded bevel and roof tessellation before work starts',()=>{
 for(const value of [{edgeBevelSegments:5},{edgeBevelMillimeters:101},{roofProfileSegments:17}]){
  assert.throws(()=>createImagingService({root:tmpdir(),...value}),{code:'INVALID_CONFIGURATION'})
 }
})

test('straight walls retain real door/window cuts and reject openings outside their dimensions',()=>{
 const facade={name:'Facade',primitive:'wall',position:[0,0,1.5],size:[12,.3,3],color:[.8,.8,.8],openings:[{offset:-4,width:1,height:1.2,sill:1,count:3,step:4},{offset:-2,width:1,height:2.3,sill:0}]}
 const part=validateParts([facade],defaults)[0]
 assert.equal(part.openings[0].count,3);assert.equal(part.openings[1].sill,0)
 for(const opening of [{offset:6,width:1,height:1},{offset:0,width:1,height:4},{offset:0,width:1,height:2,sill:2},{offset:0,width:1,height:1,count:4,step:3}]){
  assert.throws(()=>validateParts([{...facade,openings:[opening]}],defaults),{code:'MODELING_OBJECTS_INVALID'})
 }
 assert.throws(()=>validateParts([facade],{...defaults,maxGeometryCells:10}),{code:'MODELING_OBJECTS_INVALID'})
})

test('window frames preserve pane spacing, cap expanded grid work and leave clear openings',()=>{
  const frame={name:'Rear frame',primitive:'window_frame',size:[2,.1,1.5],position:[0,0,1],color:[.2,.2,.2],frameWidth:.05,columns:3}
  const [part]=validateParts([frame],defaults)
  assert.equal(part.rows,1)
  assert.equal(part.columns,3)
  for(const change of [{columns:1.5},{rows:0},{frameWidth:.5},{rows:9,columns:16}]){
    assert.throws(()=>validateParts([{...frame,...change}],defaults),{code:'MODELING_OBJECTS_INVALID'})
  }
  assert.throws(()=>validateParts([{...frame,repeat:{count:2,offset:[3,0,0]}}],{...defaults,maxGeometryCells:110}),{code:'MODELING_OBJECTS_INVALID'})
})
