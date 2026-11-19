/** Display the modeling stage from the project snapshot. Elapsed time follows the workbench poll. */
import React from 'react'

export function ModelingProgress({ job, t, children }) {
  const phases = job.inputs?.recoveredFrom
    ? ['prepareParts', 'generateMesh']
    : ['prepareInputs', 'designParts', 'generateMesh']
  const waiting = job.stage === 'modeling_waiting'
  const complete = job.status === 'completed'
  const cancelling = job.status === 'cancelling'
  let current = 0
  if (complete) current = phases.length
  else if (job.stage === 'modeling_blender') current = phases.length - 1
  else if (job.stage === 'modeling_agent' || waiting) current = 1

  const status = cancelling ? 'cancelling' : complete ? 'modelReady' : waiting ? 'modeling_waiting'
    : job.status === 'queued' ? 'queued' : job.stage === 'modeling' ? phases[0] : job.stage
  const end = complete ? Date.parse(job.finishedAt) : Date.now()
  const seconds = Math.max(0, Math.floor((end - Date.parse(job.startedAt)) / 1000))
  const clock = Math.floor(seconds / 60) + ':' + String(seconds % 60).padStart(2, '0')
  return <section className="ai-model-progress" aria-label={t('modelProgress')}>
    <div className="ai-progress-heading">
      <span role="status">{t(status)}</span>
      {Number.isFinite(seconds) && <small>{t('elapsedTime', { time: clock })}</small>}
    </div>
    <ol className="ai-phase-list" data-paused={waiting || cancelling}>
      {phases.map((phase, i) => <li key={phase} data-done={i < current} aria-current={i === current ? 'step' : undefined}>
        <span className="ai-phase-track" aria-hidden="true" />
        {i < current && <span aria-hidden="true">✓ </span>}{t(phase)}
      </li>)}
    </ol>
    {children && <div className="ai-progress-controls">{children}</div>}
  </section>
}
