/** Deployment regressions: reject unsafe settings and preserve persistent user data. */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, writeFile, readFile, readlink, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { prepareProfile, resolveSettings } from './runtime.mjs'

const interfaces = { eth0: [{ family: 'IPv4', internal: false, address: '172.20.0.2' }] }
const env = { DSH_HOME: '/data/home', DSH_ARCH_WORKSPACE: '/data/projects' }

test('detects a container IP and keeps each trusted authority a separate CLI argument', () => {
  const settings = resolveSettings({ ...env, DSH_TRUSTED_HOSTS: 'app.example,localhost', DSH_PUBLIC_URL: 'https://app.example/' }, interfaces)
  assert.equal(settings.host, '172.20.0.2')
  assert.deepEqual(settings.args.slice(-4), ['--trusted-host', 'app.example', '--trusted-host', 'localhost'])
})

test('refuses wildcard, unassigned and ambiguous interface addresses', () => {
  for (const address of ['0.0.0.0', '::', '192.168.1.99']) assert.throws(() => resolveSettings({ ...env, DSH_BIND_ADDRESS: address }, interfaces))
  assert.throws(() => resolveSettings(env, { ...interfaces, eth1: [{ family: 'IPv4', internal: false, address: '172.21.0.2' }] }))
})

test('rejects invalid deployment inputs before profile mutation', () => {
  for (const invalid of [
    { DSH_WEB_PORT: '0' }, { DSH_WEB_PORT: '65536' }, { DSH_HOME: 'relative' },
    { DSH_PUBLIC_URL: 'https://user:password@app.example/' }, { DSH_TRUSTED_HOSTS: 'app.example/path' },
    { DSH_IMAGE_BASE_URL: 'file:///tmp/model' }, { DSH_IMAGE_API_KEY_ENV: 'not a variable' },
    { DSH_IMAGE_BASE_URL: 'https://user:secret@api.example/v1' }, { DSH_IMAGE_BASE_URL: 'https://api.example/v1?key=secret' },
    { DSH_IMAGE_MODELS: 'model,model' }, { DSH_IMAGE_MODELS: 'model,' }, { DSH_ARCH_IFCLITE_TOOL_SET: 'invalid' },
  ]) assert.throws(() => resolveSettings({ ...env, ...invalid }, interfaces))
})

async function withProfile(run) {
  const root = await mkdtemp(join(tmpdir(), 'dsh-container-test-'))
  const template = join(root, 'image')
  const settings = resolveSettings({ ...env, DSH_HOME: join(root, 'home'), DSH_ARCH_WORKSPACE: join(root, 'projects'), OPENAI_API_KEY: 'never-write-this-value' }, interfaces)
  await mkdir(join(template, 'profiles/web/node_modules'), { recursive: true })
  await writeFile(join(template, 'profiles/web/package.json'), '{"version":"1"}\n')
  await writeFile(join(template, 'profiles/web/cordis.patch.yml'), '[]\n')
  try { await run({ root, template, settings, profile: join(settings.home, 'profiles/web') }) }
  finally { await rm(root, { recursive: true, force: true }) }
}

test('image upgrades refresh dependencies and preserve user settings and Session data', async () => {
  await withProfile(async ({ template, settings, profile }) => {
    const overlay = await prepareProfile(settings, template)
    assert.equal(await readlink(join(profile, 'node_modules')), join(template, 'profiles/web/node_modules'))
    assert.ok(!(await readFile(overlay, 'utf8')).includes('never-write-this-value'))
    await writeFile(join(profile, 'cordis.patch.yml'), '# user settings\n')
    await writeFile(join(settings.home, 'session-example'), 'persistent')
    await writeFile(join(template, 'profiles/web/package.json'), '{"version":"2"}\n')
    await prepareProfile(settings, template)
    assert.equal(await readFile(join(profile, 'package.json'), 'utf8'), '{"version":"2"}\n')
    assert.equal(await readFile(join(profile, 'cordis.patch.yml'), 'utf8'), '# user settings\n')
    assert.equal(await readFile(join(settings.home, 'session-example'), 'utf8'), 'persistent')
  })
})

test('refuses to take over an existing unmanaged profile', async () => {
  await withProfile(async ({ template, settings, profile }) => {
    await mkdir(profile, { recursive: true })
    await writeFile(join(profile, 'package.json'), '{"custom":true}')
    await assert.rejects(prepareProfile(settings, template), /not Docker-managed/)
    assert.equal(await readFile(join(profile, 'package.json'), 'utf8'), '{"custom":true}')
  })
})

test('refuses a missing image template before creating a persistent profile', async () => {
  await withProfile(async ({ template, settings, profile }) => {
    await rm(join(template, 'profiles/web/node_modules'), { recursive: true })
    await assert.rejects(prepareProfile(settings, template), /dependencies are missing/)
    await assert.rejects(readFile(join(profile, '.docker-managed')), { code: 'ENOENT' })
  })
})

test('refuses an unexpected dependency directory instead of deleting it', async () => {
  await withProfile(async ({ template, settings, profile }) => {
    await mkdir(join(profile, 'node_modules'), { recursive: true })
    await writeFile(join(profile, 'node_modules/keep'), 'user file')
    await assert.rejects(prepareProfile(settings, template), /not the image-managed link/)
    assert.equal(await readFile(join(profile, 'node_modules/keep'), 'utf8'), 'user file')
  })
})
