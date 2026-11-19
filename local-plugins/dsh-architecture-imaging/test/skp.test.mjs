/** SKP groups retain separate component identities and physical dimensions. */
import assert from 'node:assert/strict'
import {test} from 'node:test'
import {parseSkp,buildScene} from 'openskp'
import {meshSkp} from '../skp.mjs'

test('SKP export retains part names, faces and meter scale through native inch storage',()=>{
 const source=[
  {name:'Wall',layer:'PART_1',vertices:[[0,0,0],[2,0,0],[0,0,3]],triangles:[[0,1,2]],color:[.8,.2,.1]},
  {name:'Floor',layer:'PART_2',vertices:[[0,0,0],[2,0,0],[0,4,0]],triangles:[[0,1,2]],color:[.3,.3,.3]},
 ]
 const {bytes,summary}=meshSkp(source),buffer=bytes.buffer.slice(bytes.byteOffset,bytes.byteOffset+bytes.byteLength)
 const model=parseSkp(buffer),scene=buildScene(buffer)
 assert.match(model.version,/17/)
 assert.deepEqual(scene.sceneHierarchy.children.map(part=>part.name),['Wall','Floor'])
 assert.deepEqual(scene.bounds.size,[2,3,4])
 assert.equal(summary.faces,2)
 assert.equal(summary.objects,2)
 assert.deepEqual(source[0].vertices[1],[2,0,0])
})
