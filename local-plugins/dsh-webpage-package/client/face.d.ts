/** Private browser face passed to the renderer's Session-scoped hook binder. */
import type { ObservableSnapshot } from '@deepseek-ai/dsh-client-store'
import type { WebpageFiles, WorkerProgress } from '../progress.mjs'

export interface QueueTask {
  sourceSessionId?: string
  id: string
  url: string
  status: 'queued' | 'running' | 'cancelling' | 'cancelled' | 'interrupted' | 'completed' | 'failed'
  attempt: number
  destination: string
  error: string | null
  workerId: string | null
  selection: { model: string }
  files: WebpageFiles | null
  progress: WorkerProgress | null
}
export interface QueueView {
  text: string
  destination: string
  tasks: QueueTask[]
  loading: boolean
  busy: boolean
  error: string
  fileAction: { id: string; kind: keyof WebpageFiles; message: string; failed?: boolean } | null
  maxURLs: number
}
export interface QueueFace {
  hooks: { queue: ObservableSnapshot<QueueView> }
  edit(field: 'text' | 'destination', value: string): void
  attach(): () => void
  refresh(): Promise<void>
  start(): Promise<void>
  action(action: 'clear' | 'retry' | 'cancel', id?: string): Promise<void>
  importFile(file: File): Promise<void>
  pick(): Promise<void>
  open(id: string, kind: keyof WebpageFiles): Promise<void>
  dispose(): Promise<void>
}
/** Create one queue face; disposal aborts the face's transport and stops further publications. */
export function createFace(
  sessionId: string,
  config: { maxURLs: number; maxImportBytes: number; pollIntervalMs: number },
  services: {
    fetch(url: string, init: RequestInit): Promise<Response>
    storage?: Pick<Storage, 'getItem' | 'setItem'>
    pickDirectory(): Promise<string | null | undefined>
    open(path: string, kind: keyof WebpageFiles, sourceSessionId: string, id: string): void | Promise<void>
  },
  workbench?: boolean,
): QueueFace
