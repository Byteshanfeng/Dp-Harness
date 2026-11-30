/** Present image-capable models once while preserving an explicitly selected route. */

/**
 * Group identical model ids and prefer the current selection when several providers expose one id.
 * @param {object[]} models - Host-advertised routes and input modalities.
 * @param {object | undefined} preferred - Current selection, or the Host default before a choice is made.
 * @returns {object[]} Image-capable representatives in advertised order.
 */
export function modelingChoices(models, preferred) {
  const choices=new Map()
  for(const model of models){
    if(model.inputModalities&&!model.inputModalities.includes('image'))continue
    if(!choices.has(model.model)||(model.provider===preferred?.provider&&model.model===preferred.model))choices.set(model.model,model)
  }
  return [...choices.values()]
}
