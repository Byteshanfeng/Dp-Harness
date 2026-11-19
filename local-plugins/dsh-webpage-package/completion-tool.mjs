/** The worker-scoped completion tool and its replayable presentation. */
import { verifyOutput } from './output.mjs'

/** Describe a read-only verifier tied to one attempt directory and cancellation lifetime. */
export function completionToolOptions(root, maxBytes, signal) {
  return {
    name: 'webpage_package_complete',
    description: 'Verify this webpage task’s generated offline folder and ZIP. Call only after build_package.py succeeds, using its folder path. Validation checks all ZIP file bytes against disk. This does not replace present.',
    parameters: { folder: { type: 'string', required: true, description: 'Absolute folder returned by build_package.py for this task.' } },
    output: {
      schema: { type: 'object', additionalProperties: false, properties: Object.fromEntries(['folder', 'html', 'markdown', 'zip'].map(key => [key, { type: 'string', required: true }])) },
      render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }],
    },
    isConcurrencySafe: () => false,
    async execute({ folder }, execution) {
      signal.throwIfAborted(); execution.signal.throwIfAborted()
      const files = await verifyOutput(root, folder, maxBytes)
      signal.throwIfAborted(); execution.signal.throwIfAborted()
      return files
    },
    presentCall: args => ({ card: 'generic', title: 'Verify webpage package', kind: 'read', rawInput: args }),
  }
}
