/** Model sources offered by the workbench exclude photo intermediates and approximate envelopes. */

/**
 * Select completed mesh outputs eligible for preview, preparation, printing and reference images.
 * @param {object[]} jobs - Saved project tasks, retained in their original order.
 * @returns {object[]} Mesh tasks with surfaces and a GLB artifact; historical tasks remain untouched.
 */
export function completedMeshJobs(jobs) {
  return jobs.filter(job => job.status === 'completed'
    && ['modeling', 'organize'].includes(job.kind)
    && job.summary?.approximation !== true
    && job.inputs?.method !== 'envelope'
    && job.inputs?.sourceApproximation !== true
    && job.summary?.faces > 0
    && job.artifacts.some(file => file.name === 'model.glb' && file.bytes > 0))
}
