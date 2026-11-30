/** Intake and filesystem validation use real parser data and private output directories. */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, writeFile, symlink, rm, realpath } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { zipSync, strToU8 } from 'fflate'
import { parseImport as parse } from '../input.mjs'
import { verifyOutput } from '../output.mjs'
import { progressDefinition } from '../progress.mjs'
const parseImport = (text, format = 'txt', maxURLs = 100) => parse(text, format, maxURLs, 1048576)

test('CSV URL columns support quoted commas and BOM; invalid batches never partially import', () => {
  assert.deepEqual(parseImport('\uFEFFtitle,url\r\n"A, B","https://example.org/a?q=1,2"\r\nB,"https://example.org/a?q=1,2#top"', 'csv'), ['https://example.org/a?q=1,2'])
  assert.deepEqual(parseImport('https://example.org\nhttps://example.org/#a'), ['https://example.org/'])
  for (const value of ['https://example.org\nfile:///tmp/a', 'https://secret:password@example.org', 'javascript:alert(1)', '']) {
    assert.throws(() => parseImport(value))
  }
  assert.throws(() => parseImport('https://a.example\nhttps://b.example', 'txt', 1))
  assert.throws(() => parseImport('url,title\n"https://example.org,x', 'csv'))
  assert.throws(() => parse('https://example.org/测试', 'txt', 10, 23), /IMPORT_TOO_LARGE/)
})

test('output verification rejects changed ZIP bytes, symlinks, missing files and foreign directories', async t => {
  const root = await mkdtemp(join(tmpdir(), 'webpage-output-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const folder = join(root, '中文资料包')
  await mkdir(join(folder, 'images'), { recursive: true })
  const content = { '中文资料包/index.html': '<html><body>测试<img src="images/a.png"></body></html>', '中文资料包/中文介绍.md': '# 测试', '中文资料包/images/a.png': 'image bytes' }
  for (const [key, value] of Object.entries(content)) await writeFile(join(root, key), value)
  const archive = zipSync(Object.fromEntries(Object.entries(content).map(([key, text]) => [key, strToU8(text)])))
  await writeFile(`${folder}.zip`, archive)
  assert.equal((await verifyOutput(root, folder, 10000)).zip, await realpath(`${folder}.zip`))
  await writeFile(join(folder, '中文介绍.md'), '# altered')
  await assert.rejects(verifyOutput(root, folder, 10000), /OUTPUT_INVALID/)
  await writeFile(join(folder, '中文介绍.md'), '# 测试')
  await assert.rejects(verifyOutput(root, folder, 10), /OUTPUT_INVALID/)
  await symlink(folder, join(root, 'linked'))
  await assert.rejects(verifyOutput(root, join(root, 'linked'), 10000), /OUTPUT_INVALID/)
  await assert.rejects(verifyOutput(folder, root, 10000), /OUTPUT_INVALID/)
  await rm(join(folder, 'images/a.png'))
  await symlink(join(folder, 'index.html'), join(folder, 'images/a.png'))
  await assert.rejects(verifyOutput(root, folder, 10000), /OUTPUT_INVALID/)
})

test('progress follows committed scraping and packaging calls; failed completion cannot establish delivery', () => {
  let state = progressDefinition.init()
  const unrelated = { type: 'assistant/message', data: {} }
  assert.equal(progressDefinition.apply(state, unrelated), state)
  state = progressDefinition.apply(state, { type: 'tool/call', data: { name: 'bash', arguments: 'scrape_page.py', callId: 'fetch' } })
  assert.equal(state.stage, 'fetching')
  state = progressDefinition.apply(state, { type: 'tool/result', data: { message: { toolCallId: 'fetch', content: [] } } })
  assert.equal(state.stage, 'translating')
  state = progressDefinition.apply(state, { type: 'tool/call', data: { name: 'webpage_package_complete', arguments: '{}', callId: 'finish' } })
  state = progressDefinition.apply(state, { type: 'tool/result', data: { message: { toolCallId: 'finish', isError: true, content: [{ type: 'text', text: 'failed' }] } } })
  state = progressDefinition.apply(state, { type: 'turn/end', data: { reason: { kind: 'completed' } } })
  assert.equal(state.files, null)
  assert.equal(state.ended, 'completed')
})

test('Xiaohongshu share messages preserve query parameters on note and short links', () => {
  const note = 'https://www.xiaohongshu.com/discovery/item/0123456789abcdef01234567?xsec_token=sample=&xsec_source=pc_share'
  assert.deepEqual(parseImport('4 【蛋糕 - 作者 | 小红书】 😆 abc 😆 ' + note), [note])
  assert.deepEqual(parseImport('小红书分享\nhttp://xhslink.com/a/example\n复制后打开小红书'), ['http://xhslink.com/a/example'])
  assert.throws(() => parseImport('分享 https://xhslink.com/a/one https://xhslink.com/a/two'))
  assert.throws(() => parseImport('分享 https://www.xiaohongshu.com.example.org/explore/123'))
})

test('a note capture failure stays visible until a later capture succeeds', () => {
  const call = id => ({type:'tool/call',data:{name:'bash',arguments:'prepare_page.py',callId:id}})
  const result = (id, text) => ({type:'tool/result',data:{message:{toolCallId:id,content:[{type:'text',text}]}}})
  let state = progressDefinition.apply(progressDefinition.init(),call('one'))
  state = progressDefinition.apply(state,result('one','unavailable\n[exit code: 42]'))
  assert.equal(state.noteError, 'XHS_NOTE_UNAVAILABLE')
  state = progressDefinition.apply(state,call('blocked'))
  state = progressDefinition.apply(state,result('blocked','app only\n[exit code: 43]'))
  assert.equal(state.noteError, 'XHS_APP_ONLY')
  state = progressDefinition.apply(state,call('two'))
  assert.equal(progressDefinition.apply(state,result('two','{}')).noteError,null)
})
