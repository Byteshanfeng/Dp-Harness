/** Check the authenticated frontend route without storing or reading an access token. */
import { networkInterfaces } from 'node:os'
import { resolveSettings } from './runtime.mjs'

try {
  const { host, port } = resolveSettings(process.env, networkInterfaces())
  const authority = host.includes(':') ? `[${host}]` : host
  const response = await fetch(`http://${authority}:${port}/`, { redirect: 'manual', signal: AbortSignal.timeout(4000) })
  // An unauthenticated index request is 401 once the frontend and Connection are mounted.
  if (response.status !== 401 && response.status !== 200) process.exitCode = 1
  await response.body?.cancel()
} catch (error) {
  console.error(`dsh Web health check failed: ${error.message}`)
  process.exitCode = 1
}
