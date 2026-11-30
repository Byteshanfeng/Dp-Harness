/** Fixed-size progress derived exclusively from the worker's committed tool and turn events. */
import { z } from 'zod'

export const filesSchema = z.object({ folder: z.string(), html: z.string(), markdown: z.string(), zip: z.string() })
export const progressDefinition = {
  key: 'webpagePackageWorker', stateVersion: 4,
  stateSchema: z.object({
    stage: z.enum(['starting', 'fetching', 'translating', 'packaging', 'verifying']),
    scrapeCall: z.string().nullable(), finishCall: z.string().nullable(),
    noteError: z.enum(['XHS_NOTE_UNAVAILABLE', 'XHS_APP_ONLY']).nullable(), files: filesSchema.nullable(), ended: z.string().nullable(),
  }),
  /** @returns {{stage: 'starting', scrapeCall: null, finishCall: null, noteError: null, files: null, ended: null}} Empty worker progress. */
  init: () => ({ stage: 'starting', scrapeCall: null, finishCall: null, noteError: null, files: null, ended: null }),
  apply(state, event) {
    if (event.type === 'tool/call') {
      const { name, arguments: args, callId } = event.data
      if (name === 'webpage_package_complete') return { ...state, stage: 'verifying', finishCall: callId }
      if (name === 'bash' && (args.includes('scrape_page.py') || args.includes('prepare_page.py'))) return { ...state, stage: 'fetching', scrapeCall: callId }
      if (name === 'bash' && args.includes('build_package.py')) return { ...state, stage: 'packaging' }
    }
    if (event.type === 'tool/result') {
      const message = event.data.message
      if (message.toolCallId === state.scrapeCall) {
        const output = message.content.filter(block => block.type === 'text').at(-1)?.text.trimEnd()
        let noteError = null
        if (output?.endsWith('\n[exit code: 42]')) noteError = 'XHS_NOTE_UNAVAILABLE'
        if (output?.endsWith('\n[exit code: 43]')) noteError = 'XHS_APP_ONLY'
        return { ...state, scrapeCall: null, noteError, stage: message.isError || noteError ? 'fetching' : 'translating' }
      }
      if (message.toolCallId === state.finishCall) {
        let files = null
        if (!message.isError) {
          const content = message.content.filter(block => block.type === 'text').map(block => block.text).join('')
          try { files = filesSchema.parse(JSON.parse(content)) } catch (error) { /* Invalid tool output cannot establish completion. */ }
        }
        return { ...state, finishCall: null, files }
      }
    }
    if (event.type === 'turn/end') return { ...state, ended: event.data.reason.kind }
    return state
  },
}
