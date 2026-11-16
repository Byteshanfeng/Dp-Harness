/** Run local, keyless software checks inside the final Linux image. */
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const exec = promisify(execFile)
const directory = await mkdtemp(join(tmpdir(), 'dsh-deployment-smoke-'))
// Tools need OS and deployment paths; provider keys must not reach test subprocesses.
const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !/KEY|SECRET|TOKEN|PASSWORD/i.test(name)))
env.DSH_SMOKE_DIR = directory
const run = (file, args) => exec(file, args, { env, timeout: 120000, maxBuffer: 4 * 1024 * 1024 })
const script = name => fileURLToPath(new URL(name, import.meta.url))
try {
  const languages = await run('tesseract', ['--list-langs'])
  for (const language of ['eng', 'chi_sim']) {
    if (!languages.stdout.split(/\r?\n/).includes(language)) throw new Error(`Tesseract language missing: ${language}`)
  }
  await run('/usr/bin/python3', ['-c', 'from PIL import Image, ImageDraw, ImageFont; import os; image=Image.new("RGB",(800,120),"white"); ImageDraw.Draw(image).text((20,20),"BUILDING 123",fill="black",font=ImageFont.truetype("/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf",64)); image.save(os.path.join(os.environ["DSH_SMOKE_DIR"],"ocr.png"))'])
  const ocr = await run('tesseract', [join(directory, 'ocr.png'), 'stdout', '-l', 'chi_sim+eng', '--psm', '6'])
  if (!ocr.stdout.includes('123')) throw new Error('OCR did not recognize the sample digits')
  console.log('PASS OCR: executable, English/Chinese data and sample recognition')

  await run(process.env.FREECAD_BIN || '/usr/bin/freecadcmd', [script('smoke.freecad.py')])
  await readFile(join(directory, 'freecad.ok'))
  if ((await stat(join(directory, 'building.step'))).size === 0) throw new Error('FreeCAD exported an empty STEP')
  console.log('PASS FreeCAD: volume and STEP round trip')

  await run(process.env.DSH_BLENDER_EXE || '/opt/blender/blender', ['--background', '--factory-startup', '--threads', '1', '--python-exit-code', '1', '--python', script('smoke.blender.py')])
  if ((await stat(join(directory, 'building.blend'))).size === 0) throw new Error('Blender saved an empty model')
  const png = await readFile(join(directory, 'building.png'))
  if (png.subarray(0, 8).toString('hex') !== '89504e470d0a1a0a') throw new Error('Blender did not render a PNG')
  console.log('PASS Blender: model save and CPU render')

  const monid = await run('monid', ['--version'])
  if (!/\d+\.\d+\.\d+/.test(monid.stdout)) throw new Error('Monid version check failed')
  console.log('PASS Monid: executable (external account and paid requests not called)')
} catch (error) {
  console.error(`FAIL deployment smoke: ${error.message}`)
  process.exitCode = 1
} finally {
  await rm(directory, { recursive: true, force: true })
}
