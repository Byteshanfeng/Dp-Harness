/** Authenticated desktop owner's AI-Link workbench. */
import { homedir } from 'node:os'
import { join } from 'node:path'
import { callBridge } from './bridge.mjs'
export const name = 'ai-link'
export const inject = ['connection']

export function apply(ctx) {
  const directory = process.env.APB_HOME || join(homedir(), '.agent-peer-bridge')
  const lifetime = new AbortController()
  const calls = new Set()
  async function handle(request) {
    try {
      if (!request.headers.get('content-type')?.startsWith('application/json')) return new Response(null,{status:415})
      const body = await request.text()
      if (Buffer.byteLength(body)>100000) return new Response(null,{status:413})
      let input
      try { input = JSON.parse(body) } catch (error) { throw new Error('INVALID_REQUEST',{cause:error}) }
      const result = await callBridge(directory,input,AbortSignal.any([request.signal,lifetime.signal]))
      return Response.json(result,{headers:{'cache-control':'no-store'}})
    } catch (error) {
      const statuses = { INVALID_REQUEST:400, READ_ONLY:403, PAIRING_REQUIRED:503, UNKNOWN_OUTCOME:502 }
      const known = Object.hasOwn(statuses,error.message)
      return Response.json({error:known ? error.message : 'BRIDGE_FAILED'},{status:known ? statuses[error.message] : 502})
    }
  }
  ctx.effect(function* () {
    yield ctx.effect(() => async () => { lifetime.abort(); await Promise.allSettled([...calls]) })
    yield ctx.connection.fetch.register({path:'/api/ai-link', methods:['POST'],requestBody:'buffered',fetch(request) {
      const running = handle(request)
      calls.add(running)
      return running.finally(()=>calls.delete(running))
    }})
  })
}
