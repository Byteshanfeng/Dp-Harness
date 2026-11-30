import {test} from 'node:test'
import assert from 'node:assert/strict'
import {validate,callBridge} from '../bridge.mjs'
import {mkdtemp,rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'

test('callers cannot supply executor paths, credentials or permission overrides',()=>{
  const args={peer:'studio',workspace:'main',text:'Summarize',client_id:'a-unique-id'}
  assert.equal(validate({method:'start_session',args}).args.client_id,args.client_id)
  for(const extra of [{sandbox:'full'},{workspace:'../other'},{command:'/bin/sh'}]){
    assert.throws(()=>validate({method:'start_session',args:{...args,...extra}}),/INVALID_REQUEST/)
  }
  assert.throws(()=>validate({method:'stop_session',args:{peer:'studio',session_id:'native:main:abc',client_id:'abcd1234'}}),/READ_ONLY/)
})

test('missing pairing leaves the installation directory untouched',async t=>{
  const directory=await mkdtemp(join(tmpdir(),'harness-link-'))
  t.after(()=>rm(directory,{recursive:true,force:true}))
  await assert.rejects(callBridge(directory,{method:'list_peers',args:{}},new AbortController().signal),/PAIRING_REQUIRED/)
})

test('writes preserve caller request IDs and distinguish relay acceptance from turn completion', {skip:process.platform==='win32'}, async t=>{
  const {mkdir,writeFile}=await import('node:fs/promises')
  const directory=await mkdtemp(join(tmpdir(),'ai-link-fixture-'))
  t.after(()=>rm(directory,{recursive:true,force:true}))
  await mkdir(join(directory,'venv/bin'),{recursive:true})
  await writeFile(join(directory,'connection.json'),JSON.stringify({relay_url:'https://example.invalid'}))
  await writeFile(join(directory,'caller.token'),'fixture-only',{mode:0o600})
  const adapter=`#!/usr/bin/env node
let input=''
process.stdin.setEncoding('utf8').on('data',s=>input+=s).on('end',()=>{
  const {name,arguments:args}=JSON.parse(input.trim().split('\\n').at(-1)).params
  const data={id:args.client_id,status:'completed',result:{method:name,status:'queued',session_id:args.session_id??'task-1'}}
  console.log(JSON.stringify({id:2,result:{content:[{type:'text',text:JSON.stringify(data)}]}}))
})
`
  await writeFile(join(directory,'venv/bin/apb-mcp'),adapter,{mode:0o700})
  const base={peer:'studio',client_id:'request-1'}
  for(const [method,fields] of [
    ['start_session',{text:'Check',workspace:'main'}],
    ['send_message',{text:'Continue',session_id:'task-1'}],
    ['stop_session',{session_id:'task-1'}],
  ]){
    const data=await callBridge(directory,{method,args:{...base,...fields}},AbortSignal.timeout(4000))
    assert.deepEqual(data,{id:base.client_id,status:'completed',result:{method,status:'queued',session_id:'task-1'}})
  }
})
