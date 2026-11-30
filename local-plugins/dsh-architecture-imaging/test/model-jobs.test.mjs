/** Saved photo intermediates and approximate shells never become workbench model sources. */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { completedMeshJobs } from '../client/model-jobs.js'

const mesh = { id: 'building', kind: 'modeling', status: 'completed', summary: { faces: 1416, approximation: false }, artifacts: [{ name: 'model.glb', bytes: 205752 }] }

test('generated and imported mesh tasks stay eligible while photo and envelope history remains stored', () => {
  const jobs = [
    { id: 'photo', status: 'completed', points: 3551, artifacts: [{ name: 'point-cloud.ply', bytes: 100 }] },
    { ...mesh, id: 'envelope', kind: 'organize', summary: { faces: 70, approximation: true } },
    { ...mesh, id: 'legacy-envelope', kind: 'organize', inputs: { method: 'envelope' }, summary: { faces: 70 } },
    { ...mesh, id: 'derived-envelope', kind: 'organize', inputs: { sourceApproximation: true }, summary: { faces: 70 } },
    mesh,
    { ...mesh, id: 'prepared', kind: 'organize' },
  ]
  const stored = structuredClone(jobs)
  assert.deepEqual(completedMeshJobs(jobs).map(job => job.id), ['building', 'prepared'])
  assert.deepEqual(jobs, stored)
})

test('incomplete, empty and missing model outputs cannot populate model actions', () => {
  assert.deepEqual(completedMeshJobs([
    { ...mesh, status: 'running' },
    { ...mesh, status: 'failed' },
    { ...mesh, summary: { faces: 0 } },
    { ...mesh, artifacts: [] },
    { ...mesh, artifacts: [{ name: 'model.glb', bytes: 0 }] },
  ]), [])
})
