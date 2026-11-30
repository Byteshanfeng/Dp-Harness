/** DWG publication requires roundtrip units, component layers and geometric extents. */
import assert from 'node:assert/strict'
import {test} from 'node:test'
import {meshDxf,validateDxfRoundtrip} from '../cad.mjs'

const part={layer:'PART_1',vertices:[[0,0,0],[2,0,0],[0,3,4]],triangles:[[0,1,2]]}
test('DXF faces preserve meter coordinates and reject changed conversion results',()=>{
  const original=meshDxf([part])
  validateDxfRoundtrip(original,original,{faces:1})
  for(const restored of [
    meshDxf([{...part,layer:'PART_2'}]),
    meshDxf([{...part,triangles:[]}]),
    meshDxf([{...part,vertices:[[0,0,0],[2000,0,0],[0,3000,4000]]}]),
    original.replace('$INSUNITS\n70\n6','$INSUNITS\n70\n4'),
  ])assert.throws(()=>validateDxfRoundtrip(original,restored,{faces:1}),{code:'CAD_OUTPUT_INVALID'})
})
