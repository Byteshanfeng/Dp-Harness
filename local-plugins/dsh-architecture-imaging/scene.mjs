/** Bounded architectural parts and version-preserving edits accepted from model tool JSON. */
import { ImagingError } from './service.mjs'

const primitives=new Set(['box','wall','cylinder','ellipsoid','window_frame','gable_roof','hip_roof','ring_wall','ring_slab','ring_roof'])
const materials=new Set(['plain','earth','stone','wood','tile','plaster','concrete','glass','metal','photovoltaic'])
const invalid=(field='objects',requirement='must contain valid named parts')=>{
  const error=new ImagingError('MODELING_OBJECTS_INVALID')
  error.field=field;error.requirement=requirement
  error.message=`${error.code}: ${field} ${requirement}. No Blender work started; correct the indicated field.`
  throw error
}
/** Decode one JSON argument from a tool call before applying its field validator.
 * @param {unknown} value - Native JSON value or one serialized container.
 * @param {string} code - Failure code owned by the receiving field.
 * @returns {unknown} Value to validate, without recursive decoding.
 */
export function decodeSceneArgument(value, code) {
  if (typeof value !== 'string') return value
  try {
    return JSON.parse(value)
  } catch (cause) {
    const error = new ImagingError(code)
    error.cause = cause
    error.message = `${code}: invalid JSON. Pass an array/object or one valid JSON-encoded container.`
    throw error
  }
}

function number(value,min,max,field){if(typeof value!=='number'||!Number.isFinite(value)||value<min||value>max)invalid(field,`must be a finite number between ${min===Number.MIN_VALUE?'> 0':min} and ${max}`);return value}
function vector(value,min,max,field){if(!Array.isArray(value)||value.length!==3)invalid(field,'must contain exactly three numbers');return value.map((v,i)=>number(v,min,max,`${field}[${i}]`))}

/** Validate compact, named parts and their bounded repetition and material parameters.
 * @param {unknown} value - Untrusted model or saved scene parts.
 * @param {object} limits - Scene size and repetition limits.
 * @returns {object[]} Detached parts containing only supported parameters.
 */
export function validateParts(value,limits){
  if(!Array.isArray(value)||!value.length||value.length>limits.maxModelObjects)invalid('objects',`must be an array of 1 to ${limits.maxModelObjects} compact parts; use repeat for identical parts`)
  const names=new Set()
  const parts=value.map((item,index)=>{
    const path=`objects[${index}]`
    if(!item||typeof item!=='object')invalid(path,'must be a part object')
    if(!primitives.has(item.primitive))invalid(`${path}.primitive`, `must be one of ${[...primitives].join(', ')}`)
    if(typeof item.name!=='string'||!item.name.trim()||item.name.length>120||names.has(item.name.trim()))invalid(`${path}.name`,'must be a unique nonempty name of at most 120 characters')
    names.add(item.name.trim())
    const position=vector(item.position,-limits.maxModelCoordinate,limits.maxModelCoordinate,`${path}.position`)
    const size=vector(item.size,Number.MIN_VALUE,limits.maxModelCoordinate,`${path}.size`),color=vector(item.color,0,1,`${path}.color`)
    const part={name:item.name.trim(),primitive:item.primitive,position,size,color,rotation:number(item.rotation??0,-360,360,`${path}.rotation`)}
    if(item.material!==undefined){
      if(!materials.has(item.material))invalid(`${path}.material`, `must be one of ${[...materials].join(', ')}`)
      part.material=item.material
    }
    for(const key of ['roughness','metallic','opacity'])if(item[key]!==undefined)part[key]=number(item[key],0,1,`${path}.${key}`)
    if(part.material==='photovoltaic'&&part.opacity!==undefined&&part.opacity!==1)invalid(`${path}.opacity`,'must be 1 for an opaque photovoltaic panel')
    if(item.windowLight!==undefined){
      const light=item.windowLight, field=`${path}.windowLight`
      if(item.primitive!=='box'||item.material!=='glass'||!light||typeof light!=='object')invalid(field,'requires a box glass pane and an object with coverage, bayWidth and floorHeight')
      part.windowLight={
        coverage:number(light.coverage,0,1,`${field}.coverage`),
        bayWidth:number(light.bayWidth,.1,limits.maxModelCoordinate,`${field}.bayWidth`),
        floorHeight:number(light.floorHeight,.1,limits.maxModelCoordinate,`${field}.floorHeight`),
      }
    }
    if(item.primitive.startsWith('ring_')){
      part.thickness=number(item.thickness,Number.MIN_VALUE,Math.min(size[0],size[1])*.499,`${path}.thickness`)
      part.startAngle=number(item.startAngle??0,-360,360,`${path}.startAngle`);part.sweepAngle=number(item.sweepAngle??360,.1,360,`${path}.sweepAngle`)
      if(item.primitive==='ring_roof'){
        part.roofThickness=number(item.roofThickness??Math.min(.15,size[2]*.15),Number.MIN_VALUE,size[2]*.49,`${path}.roofThickness`)
        part.eaveLift=number(item.eaveLift??0,0,size[2]*.4,`${path}.eaveLift`)
        if(item.roofCurve!==undefined)part.roofCurve=number(item.roofCurve,0,1,`${path}.roofCurve`)
      }
      if(item.openings!==undefined){
        if(item.primitive!=='ring_wall'||!Array.isArray(item.openings))invalid(`${path}.openings`,'must be an array on a ring_wall')
        let count=0
        part.openings=item.openings.map((opening,i)=>{
          const field=`${path}.openings[${i}]`
          if(!opening||typeof opening!=='object')invalid(field,'must be an opening object')
          const height=number(opening.height,Number.MIN_VALUE,size[2],`${field}.height`),sill=number(opening.sill??0,0,size[2]-height,`${field}.sill`)
          const copies=number(opening.count??1,1,limits.maxModelOpenings,`${field}.count`)
          if(!Number.isSafeInteger(copies)||(count+=copies)>limits.maxModelOpenings)invalid(`${field}.count`, `must be an integer; total openings must not exceed ${limits.maxModelOpenings}`)
          return{angle:number(opening.angle,-360,360,`${field}.angle`),width:number(opening.width,Number.MIN_VALUE,Math.min(size[0],size[1])*.5,`${field}.width`),height,sill,
            count:copies,step:number(opening.step??0,-360,360,`${field}.step`)}
        })
      }
    }else if(item.primitive==='wall'){
      if(item.thickness!==undefined)invalid(`${path}.thickness`,'must be omitted; wall thickness is size.y')
      if(item.openings!==undefined){
        if(!Array.isArray(item.openings))invalid(`${path}.openings`,'must be an array')
        let count=0
        part.openings=item.openings.map((opening,i)=>{
          const field=`${path}.openings[${i}]`
          if(!opening||typeof opening!=='object')invalid(field,'must be an opening object')
          const width=number(opening.width,Number.MIN_VALUE,size[0],`${field}.width`)
          const height=number(opening.height,Number.MIN_VALUE,size[2],`${field}.height`)
          const sill=number(opening.sill??0,0,size[2]-height,`${field}.sill`)
          const copies=number(opening.count??1,1,limits.maxModelOpenings,`${field}.count`)
          if(!Number.isSafeInteger(copies)||(count+=copies)>limits.maxModelOpenings)invalid(`${field}.count`, `must be an integer; total openings must not exceed ${limits.maxModelOpenings}`)
          const offset=number(opening.offset,-(size[0]-width)*.5,(size[0]-width)*.5,`${field}.offset`)
          const step=number(opening.step??0,-limits.maxModelCoordinate,limits.maxModelCoordinate,`${field}.step`)
          if(copies>1&&!step)invalid(`${field}.step`,'must be nonzero for repeated openings')
          if(Math.abs(offset+(copies-1)*step)+width*.5>size[0]*.5)invalid(`${field}.step`,'must keep every repeated opening inside the wall')
          return{offset,width,height,sill,count:copies,step}
        })
      }
    }else if(item.openings!==undefined||item.thickness!==undefined)invalid(path,'must omit openings and thickness for non-wall primitives')
    if(item.primitive==='window_frame'){
      for(const key of ['columns','rows']){
        const n=number(item[key]??1,1,limits.maxModelOpenings,`${path}.${key}`)
        if(!Number.isSafeInteger(n))invalid(`${path}.${key}`,'must be an integer pane count')
        part[key]=n
      }
      if(part.columns*part.rows>limits.maxModelOpenings)invalid(path,`must contain at most ${limits.maxModelOpenings} panes per frame`)
      const maxWidth=Math.min(size[0]/(part.columns+1),size[2]/(part.rows+1))
      part.frameWidth=number(item.frameWidth,Number.MIN_VALUE,maxWidth,`${path}.frameWidth`)
      if(part.frameWidth>=maxWidth)invalid(`${path}.frameWidth`,'must leave clear space in every pane')
    }
    if(item.primitive==='hip_roof'){
      part.roofThickness=number(item.roofThickness??Math.min(.15,size[2]*.15),Number.MIN_VALUE,size[2]*.49,`${path}.roofThickness`)
      part.ridgeLength=number(item.ridgeLength??Math.min(size[0]*.999,Math.max(0,size[0]-size[1])),0,size[0]*.999,`${path}.ridgeLength`)
    }
    if(item.roofCurve!==undefined&&item.primitive!=='ring_roof')invalid(`${path}.roofCurve`,'is supported only on ring_roof')
    if(item.repeat!==undefined){
      const repeat=item.repeat
      if(!repeat||typeof repeat!=='object')invalid(`${path}.repeat`,'must be a repetition object')
      const count=number(repeat.count,1,limits.maxRepeatCount,`${path}.repeat.count`)
      if(!Number.isSafeInteger(count))invalid(`${path}.repeat.count`,'must be an integer')
      const offset=vector(repeat.offset??[0,0,0],-limits.maxModelCoordinate,limits.maxModelCoordinate,`${path}.repeat.offset`)
      const angle=number(repeat.angle??0,-360,360,`${path}.repeat.angle`),center=vector(repeat.center??[0,0,0],-limits.maxModelCoordinate,limits.maxModelCoordinate,`${path}.repeat.center`)
      if(count>1&&!angle&&!offset.some(Boolean))invalid(`${path}.repeat`,'must have a nonzero angle or offset when count exceeds one')
      part.repeat={count,offset,angle,center}
    }
    return part
  })
  if(parts.reduce((sum,part)=>sum+(part.repeat?.count??1),0)>(limits.maxExpandedObjects??limits.maxModelObjects))invalid('objects.repeat',`must expand to at most ${limits.maxExpandedObjects??limits.maxModelObjects} parts`)
  const expanded=expandParts(parts)
  const expandedNames=new Set(),variants=new Set()
  let cells=0
  for(const part of expanded){
    if(expandedNames.has(part.name))invalid('objects.repeat','must produce unique part names')
    if(part.position.some(v=>!Number.isFinite(v)||Math.abs(v)>limits.maxModelCoordinate))invalid('objects.repeat',`must keep coordinates within ±${limits.maxModelCoordinate} meters`)
    expandedNames.add(part.name)
    const openings=part.openings?.reduce((sum,opening)=>sum+opening.count,0)??0
    if(part.primitive==='ring_roof'&&part.roofCurve>0)cells+=limits.curveSegments*(4*(limits.roofProfileSegments??8)+2)
    else if(part.primitive.startsWith('ring_'))cells+=(limits.curveSegments+openings*2)*(openings*2+1)
    else if(part.primitive==='window_frame')cells+=(2*part.columns+1)*(2*part.rows+1)*(1+2*(limits.edgeBevelSegments??0))
    else if(part.primitive==='wall')cells+=(openings*2+1)**2*(1+2*(limits.edgeBevelSegments??0))
    else if(part.primitive==='ellipsoid')cells+=128
    else cells+=32
    if(part.material&&part.material!=='plain')variants.add(JSON.stringify([part.material,part.color,part.roughness,part.metallic,part.opacity,part.windowLight?.coverage]))
  }
  if(variants.size>(limits.maxMaterialVariants??24))invalid('objects.material',`must use at most ${limits.maxMaterialVariants??24} textured material variants; reuse colors and material settings`)
  if(cells>(limits.maxGeometryCells??500000))invalid('objects.openings',`must stay within ${limits.maxGeometryCells??500000} geometry cells; reduce repeated openings or split the affected walls`)
  return parts
}

/** Expand repetition into independent named mesh parts before invoking Blender.
 * @param {object[]} parts - Validated compact parts.
 * @returns {object[]} Independent parts with meter positions and Z rotations.
 */
export function expandParts(parts){
  return parts.flatMap(part=>{
    const{repeat,...base}=part
    if(!repeat)return[base]
    return Array.from({length:repeat.count},(_,i)=>{
      const a=repeat.angle*i*Math.PI/180,c=Math.cos(a),s=Math.sin(a),[x,y,z]=part.position,[cx,cy]=repeat.center
      return{...base,name:i?`${part.name} · ${i+1}`:part.name,
        position:[cx+(x-cx)*c-(y-cy)*s+repeat.offset[0]*i,cy+(x-cx)*s+(y-cy)*c+repeat.offset[1]*i,z+repeat.offset[2]*i],
        rotation:part.rotation+repeat.angle*i}
    })
  })
}

/** Apply explicit part replacements/removals while retaining every untouched source part.
 * @param {object[]} source - Saved, validated compact source parts.
 * @param {unknown} changes - Model-submitted upserts and removals.
 * @param {object} limits - Scene limits applied to the complete resulting version.
 * @returns {object[]} A new validated scene; the source array is never mutated.
 */
export function editParts(source,changes,limits){
  return validateParts(mergeChanges(source,changes),limits)
}

function mergeChanges(source,changes){
  if(!changes||typeof changes!=='object'||Array.isArray(changes)||!Array.isArray(changes.upsert??[])||!Array.isArray(changes.remove??[]))invalid('changes','must contain upsert and/or remove arrays')
  const remove=changes.remove??[],upsert=changes.upsert??[]
  if(!remove.length&&!upsert.length)invalid('changes','must replace or remove at least one part')
  const names=new Set(source.map(p=>p.name))
  if(new Set(remove).size!==remove.length||remove.some(name=>typeof name!=='string'||!names.has(name)))invalid('changes.remove','must contain unique existing part names')
  const replacements=upsert.map(part=>{
    if(!part||typeof part!=='object'||typeof part.name!=='string'||!part.name.trim()||part.name.length>120)invalid('changes.upsert.name','must name each replacement part')
    return {...part,name:part.name.trim()}
  })
  if(new Set(replacements.map(p=>p.name)).size!==replacements.length||replacements.some(part=>remove.includes(part.name)))invalid('changes.upsert.name','must be unique and absent from remove')
  const byName=new Map(replacements.map(p=>[p.name,p]))
  const result=source.filter(p=>!remove.includes(p.name)).map(p=>byName.get(p.name)??p)
  for(const part of replacements)if(!names.has(part.name))result.push(part)
  return result
}

/** Retain one bounded rejected submission for named corrections during a single task.
 * @param {object} limits - Scene and retained-JSON size limits.
 * @returns {Function} Validates a full objects value or merges changes into the latest candidate. Failure leaves Blender untouched.
 */
export function createSceneSubmission(limits){
  let candidate
  return input=>{
    if(input.objects!==undefined&&input.changes!==undefined)invalid('objects','must be omitted when submitting changes')
    let next
    if(input.changes!==undefined){
      if(!candidate)invalid('changes','requires a previous named submission; submit the full objects array')
      next=mergeChanges(candidate,decodeSceneArgument(input.changes,'MODELING_OBJECTS_INVALID'))
    }else next=decodeSceneArgument(input.objects,'MODELING_OBJECTS_INVALID')
    try{
      const parts=validateParts(next,limits)
      candidate=undefined
      return parts
    }catch(error){
      if(error instanceof ImagingError&&error.code==='MODELING_OBJECTS_INVALID'){
        // Retained invalid data never reaches Blender without complete validation.
        candidate=undefined
        if(Array.isArray(next)&&next.length<=limits.maxModelObjects&&next.every(p=>p&&typeof p.name==='string'&&p.name.trim()&&p.name.length<=120)
          &&new Set(next.map(p=>p.name.trim())).size===next.length&&Buffer.byteLength(JSON.stringify(next))<=limits.maxEditContextBytes){
          candidate=structuredClone(next.map(p=>({...p,name:p.name.trim()})))
        }
        error.repairable=candidate!==undefined
        if(error.repairable)error.message+=' repairable=true. The rejected named parts are retained for this task; call the same tool with changes:{upsert:[complete corrected parts],remove:[names]} and omit objects. Unchanged parts are retained; use their names from your previous submission.'
      }
      throw error
    }
  }
}
