/** Authenticated Web/Desktop Fetch carrier shared by the workflow controls and previews. */
export const PATH = '/api/architecture-imaging'
/** @param {string} project - Project id. @param {object} source - Owned file reference. @returns {string} Relative file route. */
export function fileURL(project, source) { return `${PATH}/file?${new URLSearchParams({ project, kind:source.kind, id:source.id, ...(source.name ? { name:source.name } : {}) })}` }
/** @param {string} url - Document-relative route. @param {object} init - Fetch options. @returns {Promise<Response>} Successful response. */
export async function request(url, init) {
  const response = await (globalThis.__DSH_TRANSPORT__?.fetch ?? globalThis.fetch.bind(globalThis))(url,init)
  if (!response.ok) {
    let value
    try { value = await response.json() } catch (error) { throw new Error('OPERATION_FAILED') }
    throw new Error(value.error ?? 'OPERATION_FAILED')
  }
  return response
}
