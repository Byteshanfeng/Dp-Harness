/** SketchUp 2017 mesh export with named component groups and meter-to-inch conversion. */
import {create,buildScene,parseSkp} from 'openskp'

/** Write parts as independent groups, then read the file back to verify geometry.
 * @param {object[]} parts - Blender world-space mesh arrays in meters.
 * @returns {{bytes: Uint8Array, summary: object}} Verified SKP bytes and geometric counts.
 */
export function meshSkp(parts) {
  const builder=create()
  const materials=parts.map(part=>builder.addMaterial(part.name??part.layer,(part.color??[.7,.7,.7]).map(value=>Math.round(Math.max(0,Math.min(1,value))*255))))
  for(const [index,part] of parts.entries()) {
    builder.addGroup(group=>{
      for(const triangle of part.triangles) {
        group.addFace(triangle.map(vertex=>part.vertices[vertex].map(value=>value/.0254)),{material:materials[index]})
      }
    },{name:part.name??part.layer})
  }
  const bytes=builder.toBytes()
  const buffer=bytes.buffer.slice(bytes.byteOffset,bytes.byteOffset+bytes.byteLength)
  const restored=buildScene(buffer),parsed=parseSkp(buffer)
  const faces=parsed.root.faces.length+[...parsed.definitions.values()].reduce((sum,definition)=>sum+definition.faces.length,0)
  const expected=parts.reduce((sum,part)=>sum+part.triangles.length,0)
  const bounds={min:[Infinity,Infinity,Infinity],max:[-Infinity,-Infinity,-Infinity]}
  for(const part of parts) for(const [x,y,z] of part.vertices) {
    for(const [axis,value] of [x,z,-y].entries()) {
      bounds.min[axis]=Math.min(bounds.min[axis],value);bounds.max[axis]=Math.max(bounds.max[axis],value)
    }
  }
  if(faces!==expected||restored.sceneHierarchy.children.length!==parts.length
    ||['min','max'].some(key=>bounds[key].some((value,axis)=>Math.abs(restored.bounds[key][axis]-value)>Math.max(1,Math.abs(value))*1e-5)))
    throw new Error('SKP_OUTPUT_INVALID')
  return {bytes,summary:{format:'SketchUp 2017',objects:parts.length,faces,unit:'m',verification:'reader-roundtrip'}}
}
