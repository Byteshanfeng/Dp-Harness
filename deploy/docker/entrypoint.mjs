/** Launch only the supported dsh Web profile and wait for its shutdown. */
import { networkInterfaces } from 'node:os'
import { spawn } from 'node:child_process'
import { prepareProfile, resolveSettings } from './runtime.mjs'

try {
  const settings = resolveSettings(process.env, networkInterfaces())
  const overlay = await prepareProfile(settings, '/opt/dsh-template')
  const child = spawn(process.execPath, ['/app/apps/cli/lib/bin.js', '--patch', overlay, ...settings.args, ...process.argv.slice(2)], { cwd: settings.workspace, stdio: 'inherit' })
  // tini -g sends signals to this process and the application together.
  process.on('SIGTERM', () => {})
  process.on('SIGINT', () => {})
  child.on('error', error => { console.error(`dsh Docker launch failed: ${error.message}`); process.exitCode = 1 })
  child.on('exit', (code, signal) => { process.exitCode = code ?? (signal === 'SIGTERM' ? 143 : 1) })
} catch (error) {
  // Configuration and filesystem failures stop startup before serving requests.
  console.error(`dsh Docker initialization failed: ${error.message}`)
  process.exitCode = 1
}
