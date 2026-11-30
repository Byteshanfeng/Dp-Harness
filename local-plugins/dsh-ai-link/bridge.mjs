/** Call the paired machine's local MCP adapter. Only declared protocol arguments reach the child. */
import { execFile } from 'node:child_process'
import { readFile, access } from 'node:fs/promises'
import { join } from 'node:path'

const name = /^[A-Za-z0-9_.:-]{1,100}$/
const methods = new Map([
  ['list_peers', []], ['list_sessions', ['peer']], ['read_session', ['peer','session_id']],
  ['start_session', ['peer','workspace','text','client_id']], ['send_message', ['peer','session_id','text','client_id']],
  ['stop_session', ['peer','session_id','client_id']], ['request_status', ['request_id']],
])

/** Validate the owner UI request before accessing the caller credential. */
export function validate(input) {
  const fields = methods.get(input?.method)
  const args = input?.args
  if (!fields || !args || typeof args !== 'object' || Array.isArray(args) ||
      Object.keys(args).length !== fields.length || !fields.every(key => Object.hasOwn(args,key) &&
        typeof args[key] === 'string' && (key === 'text' ? args[key].trim() && args[key].length <= 16000 : name.test(args[key])))) {
    throw new Error('INVALID_REQUEST')
  }
  if (args.session_id?.startsWith('native:') && input.method !== 'read_session') throw new Error('READ_ONLY')
  return { method: input.method, args }
}

/** Return the adapter's result including relay request status independently of remote turn status. */
export async function callBridge(directory, input, signal) {
  const { method, args } = validate(input)
  const command = join(directory, 'venv', process.platform === 'win32' ? 'Scripts/apb-mcp.exe' : 'bin/apb-mcp')
  const token = join(directory, 'caller.token')
  let relay
  try {
    relay = JSON.parse(await readFile(join(directory,'connection.json'),'utf8')).relay_url
    await Promise.all([access(command), access(token)])
    if (typeof relay !== 'string') throw new Error('missing URL')
  } catch (error) { throw new Error('PAIRING_REQUIRED',{cause:error}) }
  const env = { PATH:process.env.PATH, APB_RELAY_URL:relay, APB_CALLER_TOKEN_FILE:token, PYTHONIOENCODING:'utf-8' }
  const ca = join(directory,'tls/trust-bundle.pem')
  try { await access(ca); env.SSL_CERT_FILE = ca } catch (error) { if (error.code !== 'ENOENT') throw error }
  const packets = [
    {id:1,method:'initialize',params:{protocolVersion:'2025-06-18',capabilities:{},clientInfo:{name:'Harness',version:'1'}}},
    {method:'notifications/initialized'},
    {id:2,method:'tools/call',params:{name:method,arguments:args}},
  ]
  signal.throwIfAborted()
  const stdout = await new Promise((resolve,reject) => {
    const child = execFile(command, [], { env, signal, timeout:60000, maxBuffer:2*1024*1024 }, (error,out) => error ? reject(error) : resolve(out))
    child.stdin.on('error',reject)
    child.stdin.end(packets.map(packet=>JSON.stringify({jsonrpc:'2.0',...packet})).join('\n')+'\n')
  })
  const reply = stdout.trim().split('\n').map(line=>JSON.parse(line)).find(packet=>packet.id===2)
  if (!reply?.result?.content?.[0]?.text) throw new Error('BRIDGE_FAILED')
  const data = JSON.parse(reply.result.content[0].text)
  if (reply.result.isError && !data.id) throw new Error(data.uncertain ? 'UNKNOWN_OUTCOME' : 'BRIDGE_FAILED')
  return data
}
