/** Renderer-bound panel; subscriptions and asynchronous work belong to its injected face. */
import React, { useEffect, useId, useRef, useSyncExternalStore } from 'react'
import { Button, IconLinkOutlineRegular, Input, StateDot } from '@deepseek-ai/dsh-client-ui-primitives'

const ACTIVE = new Set(['queued', 'running', 'cancelling'])
const STAGES = ['fetching', 'translating', 'packaging', 'verifying']
const DOTS = { queued: 'idle', running: 'ongoing', cancelling: 'ongoing', cancelled: 'idle', interrupted: 'warning', completed: 'done', failed: 'error' }

/** Display a readable article title and its website. */
function sourceInfo(task) {
  try {
    const url = new URL(task.url)
    const filename = task.files?.folder.replace(/\\/g, '/').split('/').pop()
    const slug = url.pathname.split('/').filter(Boolean).pop()
    const title = filename?.replace(/_中文资料包(?:_\d+)?$/, '') ?? (slug ? decodeURIComponent(slug).replace(/[-_]+/g, ' ') : url.hostname)
    return { title: title.charAt(0).toUpperCase() + title.slice(1), host: url.hostname }
  } catch (error) { return { title: task.url, host: '' } }
}

/** Completed segments represent finished stages; the pulsing segment identifies current work. */
function TaskProgress({ status, stage, statusLabel, waiting, t }) {
  if (!ACTIVE.has(status) && status !== 'completed') return null
  const current = status === 'completed' ? STAGES.length : STAGES.indexOf(stage)
  const completed = Math.max(0, current)
  return <div className="wp-progress" role="progressbar" aria-label={t('progressLabel')}
    aria-valuemin={0} aria-valuemax={STAGES.length} aria-valuenow={completed}
    aria-valuetext={t('progressSummary', { count: completed, total: STAGES.length, stage: statusLabel })}>
    <div className="wp-progress-stages" aria-hidden="true">{STAGES.map((name, index) =>
      <div key={name} className="wp-progress-stage"
        data-state={index < completed ? 'done' : index === current && status === 'running' ? waiting ? 'waiting' : 'active' : 'pending'}>
        <span className="wp-progress-track" />
        <span>{t(`stage_${name}`)}</span>
      </div>)}</div>
  </div>
}

/** Main navigation keeps drafts and results scoped to the current conversation. */
export function WebpagePage({ face, useSessions, useSessionStatus, t }) {
  const sessions = useSessions(state => state.byId)
  const selected = Object.values(sessions).find(session => session.cwd && session.retainedBy.mainView > 0)
  return <section className="wp-page">
    <header className="wp-page-heading"><h1>{t('title')}</h1></header>
    <div className="wp-page-content">
      <MainQueue key={selected?.id ?? ''} binding={face(selected?.id ?? '', true)} sessionId={selected?.id ?? ''}
        useSessions={useSessions} useSessionStatus={useSessionStatus} t={t} />
    </div>
  </section>
}

function MainQueue({ binding, ...props }) {
  const queue = binding.hooks.queue
  const state = useSyncExternalStore(queue.subscribe, queue.getSnapshot)
  return <PanelContent {...binding} {...props} state={state} standalone />
}

export function Panel({ useQueue, ...props }) {
  return <PanelContent {...props} state={useQueue(value => value)} />
}

function PanelContent({ state, standalone, useSessions, useSessionStatus, sessionId, attach, edit, start, importFile, pick, action, open, refresh, viewWorker, t }) {
  const statuses = useSessionStatus(value => value)
  const cwd = useSessions(sessions => sessions.byId[sessionId]?.cwd)
  const input = useRef(null), textId = useId(), destinationId = useId()
  const lines = state.text.split(/\r?\n/).filter(line => line.trim()).length
  const running = state.tasks.filter(task => ACTIVE.has(task.status)).length
  useEffect(() => attach(), [attach])
  return <div className="wp-panel" data-webpage-package>
    {!standalone && <header className="wp-intro"><h2>{t('title')}</h2><p>{t('description')}</p></header>}
    <form className="wp-compose" onSubmit={event => { event.preventDefault(); void start() }}>
      <div className="wp-field-heading"><label htmlFor={textId}>{t('urls')}</label>
        <Button size="sm" variant="outline" className="wp-import" disabled={state.busy} onClick={() => input.current?.click()}>{t('import')}</Button>
      </div>
      <div className="wp-url-input">
        <textarea id={textId} value={state.text} placeholder={t('placeholder')} rows={3}
          onChange={event => edit('text', event.target.value)} spellCheck={false} />
        <input ref={input} type="file" accept=".txt,.csv,text/plain,text/csv" hidden onChange={event => {
          const file = event.target.files?.[0]; if (file) void importFile(file); event.target.value = ''
        }} />
      </div>
      {lines > 0 && <div className="wp-input-caption">{t('inputLines', { count: lines })}</div>}
      <div className="wp-save-field"><label htmlFor={destinationId}>{t('destination')}</label>
        <div className="wp-destination"><Input id={destinationId} value={state.destination}
          placeholder={cwd ? `${cwd}/网页资料包` : t('defaultDestination')}
          onChange={event => edit('destination', event.target.value)} />
          <Button size="sm" disabled={state.busy} onClick={() => { void pick() }}>{t('browse')}</Button>
        </div>
      </div>
      <div className="wp-submit-row"><p className="wp-muted">{t(!cwd ? 'noProject' : running ? 'queueHint' : 'hint')}</p>
        <Button type="submit" variant="primary" disabled={!cwd || !state.text.trim() || state.busy || state.loading}>
          {t(state.busy ? 'busy' : running ? 'enqueue' : 'start')}
        </Button>
      </div>
    </form>
    {state.error && <div className="wp-error" role="alert">{t(Object.hasOwn(errors, state.error) ? state.error : 'OPERATION_FAILED')}</div>}
    <div className="wp-queue-heading"><div className="wp-row"><h3>{t('queue')}</h3>
      {running > 0 && <span className="wp-muted">{t('activeTasks', { count: running })}</span>}</div>
      <Button size="sm" disabled={state.busy} onClick={() => { void refresh() }}>{t('refresh')}</Button>
    </div>
    {state.loading ? <p className="wp-loading" role="status"><StateDot state="ongoing" />{t('loading')}</p> : !state.tasks.length ?
      <div className="wp-empty"><IconLinkOutlineRegular size={24} /><p>{t('empty')}</p></div> :
      <ol className="wp-tasks">{state.tasks.toReversed().map(task => {
        const source = sourceInfo(task)
        const waiting = task.status === 'running' && statuses.get(task.workerId)?.pendingInteraction?.kind === 'approval'
        const runningLabel = task.files ? 'outputsReady' : task.progress?.stage ?? 'running'
        const statusLabel = t(waiting ? 'awaitingApproval' : task.status === 'running' ? runningLabel : task.status)
        return <li key={task.id} className="wp-task" data-task-id={task.id} data-task-status={task.status}>
        <div className="wp-task-heading"><span className="wp-task-icon"><IconLinkOutlineRegular size={16} /></span>
          <div className="wp-task-source"><a className="wp-task-title" href={task.url} target="_blank" rel="noopener noreferrer">{source.title}</a>
            <div className="wp-task-origin"><span>{source.host}</span>{task.attempt > 1 && <span>{t('attempt', { count: task.attempt })}</span>}</div>
          </div>
        </div>
        <div className="wp-status" role="status"><StateDot state={waiting ? 'warning' : DOTS[task.status]} />{statusLabel}</div>
        <TaskProgress status={task.status} stage={task.progress?.stage} statusLabel={statusLabel} waiting={waiting} t={t} />
        {task.error && <p className="wp-error">{t(Object.hasOwn(errors, task.error) ? task.error : 'TASK_FAILED')}</p>}
        <div className="wp-actions">
          <div className="wp-row">
            {task.files && ['html', 'markdown', 'zip', 'folder'].map(kind => <Button key={kind} size="sm" variant={kind === 'html' ? 'outline' : 'ghost'} disabled={state.busy} onClick={() => { void open(task.id, kind) }}>{t(kind)}</Button>)}
            {task.workerId && <Button size="sm" variant={waiting ? 'outline' : 'ghost'} onClick={() => viewWorker(task.workerId)}>{t(waiting ? 'reviewApproval' : 'worker')}</Button>}
          </div>
          {ACTIVE.has(task.status) ? <Button size="sm" disabled={state.busy || task.status === 'cancelling'} onClick={() => { void action('cancel', task.id) }}>{t('cancel')}</Button> :
            task.status !== 'completed' && <Button size="sm" variant="outline" disabled={state.busy} onClick={() => { void action('retry', task.id) }}>{t('retry')}</Button>}
        </div>
        {state.fileAction?.id === task.id && <p className={state.fileAction.failed ? 'wp-error' : 'wp-muted'} role={state.fileAction.failed ? 'alert' : 'status'}>
          {t(state.fileAction.message)}
        </p>}
      </li>})}</ol>}
    {state.tasks.some(task => !ACTIVE.has(task.status) && (!standalone || task.sourceSessionId === sessionId)) && <div className="wp-clear"><Button size="sm" disabled={state.busy} onClick={() => { void action('clear') }}>{t(standalone ? 'clearSession' : 'clear')}</Button></div>}
  </div>
}

const errors = Object.fromEntries(['INVALID_URL', 'INVALID_IMPORT', 'IMPORT_TOO_LARGE', 'INVALID_DESTINATION', 'QUEUE_FULL', 'NO_MODEL_OR_PROJECT', 'TASK_NOT_FOUND', 'TASK_BUSY', 'INTERRUPTED', 'TASK_FAILED', 'TASK_INCOMPLETE', 'XHS_NOTE_UNAVAILABLE', 'XHS_APP_ONLY', 'TASK_TIMEOUT', 'OUTPUT_INVALID', 'STORAGE_FAILED', 'SESSION_UNAVAILABLE', 'UNAVAILABLE', 'DRAFT_STORAGE_FAILED', 'INVALID_REQUEST', 'OPERATION_FAILED'].map(key => [key, true]))
