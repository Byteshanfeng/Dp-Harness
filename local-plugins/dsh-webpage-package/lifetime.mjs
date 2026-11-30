/** Sequential cleanup of the queue's accepted requests, Agents and durable domain. */

/** Capture exact Cordis disposers so the domain outlives every request and worker settlement. */
export function ownQueueLifetime(ctx, releaseDomain, queue, registerRoute, drainRequests) {
  return ctx.effect(function* () {
    yield releaseDomain
    yield ctx.effect(() => () => queue.dispose(), 'webpage-package: workers')
    yield ctx.effect(registerRoute, 'webpage-package: authenticated route')
    yield ctx.effect(() => drainRequests, 'webpage-package: request admission')
  }, 'webpage-package: ordered shutdown')
}
