/** Configure the CLI credential store from stdin without embedding keys in shell history. */
import { spawn } from 'node:child_process'

try {
  if (process.stdin.isTTY) throw new Error('Read the key from a private file: redirect that file to this command')
  const chunks = []
  let size = 0
  for await (const chunk of process.stdin) {
    size += chunk.length
    if (size > 16384) throw new Error('Monid key input exceeds 16 KiB')
    chunks.push(chunk)
  }
  const key = Buffer.concat(chunks).toString('utf8').trim()
  if (!key || /\s/.test(key)) throw new Error('Supply one nonempty Monid API key')
  const child = spawn('monid', ['keys', 'add', '--key', key, '--label', 'deployment'], { stdio: 'ignore' })
  child.on('error', () => { console.error('Monid configuration could not start; check the CLI installation'); process.exitCode = 1 })
  child.on('exit', code => {
    if (code !== 0) { console.error('Monid configuration failed; check the CLI credential store permissions'); process.exitCode = 1 }
    else console.log('Monid credential saved in the persistent user home')
  })
} catch (error) {
  console.error(error.message)
  process.exitCode = 1
}
