/** Types for the plugin's private resource cleanup composition. */
import type { Context } from '@deepseek-ai/cordis'

/** Capture the exact domain and registration disposers in one sequential Cordis effect. */
export function ownQueueLifetime(
  ctx: Context,
  releaseDomain: () => void | Promise<void>,
  queue: { dispose(): Promise<void> },
  registerRoute: () => () => void | Promise<void>,
  drainRequests: () => Promise<void>,
): () => Promise<void>
