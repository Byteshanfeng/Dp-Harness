/** Types for the private worker projection and its validated file references. */
import type { z } from 'zod'
import type { ProjectionDefinition } from '@deepseek-ai/dsh-session-projection'

export interface WebpageFiles {
  folder: string
  html: string
  markdown: string
  zip: string
}
export interface WorkerProgress {
  stage: 'starting' | 'fetching' | 'translating' | 'packaging' | 'verifying'
  scrapeCall: string | null
  noteError: 'XHS_NOTE_UNAVAILABLE' | 'XHS_APP_ONLY' | null
  finishCall: string | null
  files: WebpageFiles | null
  ended: string | null
}
export const filesSchema: z.ZodType<WebpageFiles>
export const progressDefinition: ProjectionDefinition<'webpagePackageWorker', WorkerProgress>
