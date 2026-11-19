/** Optional design constraints shared by the workbench and modeling requests. */

/** Fields describing user-specified geometry and scale rather than inferred model measurements. */
export const designKeys=Object.freeze(['length','width','storeys','storeyHeight','diameter','planShape'])
/** Photo-guided concept modeling permits inferred scale even with an older generic persona. */
export const designInputPolicy='建筑影像工作台的尺寸、层数和层高均为可选。用户未填写时，依据照片比例与建筑特征估计，并在 assumptions 中明确标为估算，不需要为补齐这些可选数值再次请求确认。此工作台规则取代通用角色中“尺寸不明确时先询问”的要求。严格遵循明确提供的建筑形态与尺寸，不得强加矩形外轮廓或默认层数。'
const shapes=new Set(['reference','rectangular','circular','custom'])

/** Resolve optional, positive design constraints without inventing absent measurements.
 * @param {object} input - Request fields; omitted values remain unspecified.
 * @param {object} limits - Configured coordinate and storey limits.
 * @returns {object|null} Canonical constraints, or null for invalid/conflicting values.
 */
export function resolveDesign(input,limits){
  if(!input||typeof input!=='object')return null
  const design={}
  const shape=input.planShape!==undefined?input.planShape:(input.diameter!==undefined?'circular':undefined)
  if(shape!==undefined){if(!shapes.has(shape))return null;design.planShape=shape}
  for(const key of ['length','width','storeys','storeyHeight','diameter']){
    const value=input[key]
    if(value===undefined)continue
    if(typeof value!=='number'||!Number.isFinite(value)||value<=0||value>(key==='storeys'?limits.maxModelStoreys:limits.maxModelCoordinate))return null
    if(key==='storeys'&&!Number.isSafeInteger(value))return null
    design[key]=value
  }
  if(design.storeys!==undefined&&design.storeyHeight!==undefined&&design.storeys*design.storeyHeight>limits.maxModelCoordinate)return null
  if(shape==='circular'){
    if(design.length!==undefined&&design.width!==undefined&&design.length!==design.width)return null
    const diameter=design.diameter??design.length??design.width
    if(diameter!==undefined&&[design.length,design.width].some(value=>value!==undefined&&value!==diameter))return null
    delete design.length;delete design.width
    if(diameter!==undefined)design.length=design.width=design.diameter=diameter
  }else if(design.diameter!==undefined)return null
  return design
}

/** Describe explicit constraints and leave unknown geometry and dimensions to photo-guided assumptions.
 * @param {object} design - Resolved design fields.
 * @returns {string} Model-visible geometry and scale instructions.
 */
export function designPrompt(design){
  if(design.planShape===undefined&&['length','width','storeys','storeyHeight'].every(key=>design[key]!==undefined)){
    return `主体长度 ${design.length} 米，宽度 ${design.width} 米，${design.storeys} 层，每层层高 ${design.storeyHeight} 米。使用米为单位，地面 Z=0，主体长边沿 X、短边沿 Y，建筑居中。`
  }
  const shape={reference:'建筑形态按图片和设计要求判断，不预设为矩形、圆形或规则对称建筑。',rectangular:'主体平面按矩形设计；已提供的长宽是尺寸约束。',circular:'主体采用正圆或同心圆环平面，不能改成椭圆；直径表示主体外墙直径，挑檐等附属构件可另行外挑。',custom:'遵循图片及设计要求中的自定义建筑形态，保留院落、折线、曲线或组合体量，不强制套用规则外轮廓。'}[design.planShape]??'建筑形态按图片和设计要求判断。'
  const values=[]
  if(design.planShape==='circular'){
    if(design.diameter!==undefined)values.push(`主体外墙直径 ${design.diameter} 米`)
  }else{
    if(design.length!==undefined)values.push(`主体沿 X 的参考长度 ${design.length} 米`)
    if(design.width!==undefined)values.push(`主体沿 Y 的参考宽度 ${design.width} 米`)
  }
  if(design.storeys!==undefined)values.push(`${design.storeys} 层`)
  if(design.storeyHeight!==undefined)values.push(`每层层高 ${design.storeyHeight} 米`)
  return `${shape}\n${values.length?`已提供约束：${values.join('，')}。`:'未提供实际尺寸。'}未提供的尺寸和层数按图片比例与建筑特征合理估计，在 assumptions 中明确记录估算依据，不能声称已精确测量，不得自行沿用 12×8 米或两层等默认数值。使用米为单位，地面 Z=0，主体建筑居中。`
}
