/** Verify the converter retained the DXF faces, component layers and meter coordinates. */
import Drawing from 'dxf-writer'
import { ImagingError } from './service.mjs'

function geometry(text) {
  const layers = new Map()
  const minimum = [Infinity,Infinity,Infinity], maximum = [-Infinity,-Infinity,-Infinity]
  let face, faces = 0, units
  const finish = () => {
    if (!face) return
    for (let corner=0;corner<4;corner++) for (let axis=0;axis<3;axis++) {
      const value=Number(face[10+corner+axis*10]??0)
      if (!Number.isFinite(value)) throw new ImagingError('CAD_OUTPUT_INVALID')
      minimum[axis]=Math.min(minimum[axis],value);maximum[axis]=Math.max(maximum[axis],value)
    }
    const layer=face[8]??'0';layers.set(layer,(layers.get(layer)??0)+1);faces++
  }
  let position = 0, readUnits = false
  const nextLine = () => {
    const end = text.indexOf('\n', position)
    const line = text.slice(position, end < 0 ? text.length : end)
    position = end < 0 ? text.length : end + 1
    return line.trim()
  }
  while (position < text.length) {
    const code = Number(nextLine()), value = nextLine()
    if (readUnits && code === 70) units = Number(value)
    readUnits = code === 9 && value === '$INSUNITS'
    if(code===0) {finish();face=value==='3DFACE'?{}:null}
    else if(face) face[code]=value
  }
  finish()
  return {minimum,maximum,layers,faces,units}
}

/** Reject lost faces, parts, units or changed extents before publishing a DWG.
 * @param {string} original - Meter-based ASCII DXF before conversion.
 * @param {string} restored - DXF exported back from the generated DWG.
 * @param {object} report - Blender's counted geometry.
 */
export function validateDxfRoundtrip(original,restored,report) {
  const before=geometry(original),after=geometry(restored)
  if(before.faces!==report.faces||after.faces!==before.faces||after.units!==6
    ||after.layers.size!==before.layers.size
    ||[...before.layers].some(([layer,count])=>after.layers.get(layer)!==count)
    ||['minimum','maximum'].some(key=>before[key].some((value,axis)=>Math.abs(value-after[key][axis])>Math.max(1,Math.abs(value))*1e-6)))
    throw new ImagingError('CAD_OUTPUT_INVALID')
}

/** Convert Blender mesh arrays into component layers using the DXF writer.
 * @param {object[]} parts - Private mesh arrays produced by the fixed Blender program.
 * @returns {string} ASCII DXF with meter units and three-dimensional faces.
 */
export function meshDxf(parts) {
  const drawing=new Drawing()
  drawing.setUnits('Meters')
  for(const part of parts) {
    drawing.addLayer(part.layer,7,'CONTINUOUS').setActiveLayer(part.layer)
    for(const triangle of part.triangles) {
      const corners=triangle.map(index=>part.vertices[index])
      drawing.drawFace(...corners.flat(),...corners[2])
    }
  }
  return drawing.toDxfString()
}
