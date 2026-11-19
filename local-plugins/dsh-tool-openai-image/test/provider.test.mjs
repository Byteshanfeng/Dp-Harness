/** Provider protocol tests inspect reference-bearing requests without spending model quota. */
import assert from 'node:assert/strict'
import {test} from 'node:test'
import {createImageProvider} from '../provider.mjs'
const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLttAAAAABJRU5ErkJggg==','base64')
const configuration=()=>({models:['codex/gpt-image-2','dashscope/wan2.7-image-pro'],defaultModel:'codex/gpt-image-2',baseURL:'https://api.example.test/v1',endpoint:'/images/generations',editEndpoint:'/images/edits',apiKeyEnv:'IMAGE_KEY',wanApiKeyEnv:'WAN_KEY',wanBaseURL:'https://wan.example.test/api/v1',defaultSize:'1024x1024',wanDefaultSize:'2K',timeoutMs:3000,maxImageBytes:1024*1024})

test('reference requests use edits multipart and preserve the configured full model id',async()=>{
 const requests=[],provider=createImageProvider({configuration,credential:async()=>'test-only-key',request:async(url,options)=>{requests.push({url,options});return Response.json({data:[{b64_json:png.toString('base64')}]})}})
 try{
  const result=await provider.generate({prompt:'Preserve the courtyard',n:1},{references:[{data:png,mediaType:'image/png'}]})
  assert.equal(requests[0].url,'https://api.example.test/v1/images/edits')
  assert.equal(requests[0].options.body.get('model'),'codex/gpt-image-2')
  assert.equal(requests[0].options.body.get('prompt'),'Preserve the courtyard')
  assert.deepEqual(Buffer.from(await requests[0].options.body.get('image').arrayBuffer()),png)
  assert.equal(requests[0].options.headers['Content-Type'],undefined)
  assert.equal(result.images[0].mediaType,'image/png')
 }finally{await provider.dispose()}
})

test('Wan reference request includes image content alongside the prompt',async()=>{
 let sent
 const provider=createImageProvider({configuration,credential:async()=>'test-only-key',request:async(url,options)=>{
  sent=JSON.parse(options.body)
  return Response.json({message:'protocol inspection only'},{status:400})
 }})
 try{
  await assert.rejects(provider.generate({model:'dashscope/wan2.7-image-pro',prompt:'Brick facade'},{references:[{data:png,mediaType:'image/png'}]}),{code:'IMAGE_PROVIDER_REJECTED'})
  assert.equal(sent.model,'wan2.7-image-pro')
  assert.match(sent.input.messages[0].content[0].image,/^data:image\/png;base64,/)
  assert.equal(sent.input.messages[0].content[1].text,'Brick facade')
 }finally{await provider.dispose()}
})

test('rejected reference requests never fall back to text-only generation',async()=>{
 let calls=0
 const provider=createImageProvider({configuration,credential:async()=>'test-only-key',request:async()=>{calls++;return Response.json({error:{message:'unsupported'}},{status:400})}})
 try{
  await assert.rejects(provider.generate({prompt:'Render this'},{references:[{data:png,mediaType:'image/png'}]}),{code:'IMAGE_PROVIDER_REJECTED'})
  assert.equal(calls,1)
  await assert.rejects(provider.generate({prompt:'Render',model:'unknown'}),{code:'IMAGE_MODEL_INVALID'})
  assert.equal(calls,1)
 }finally{await provider.dispose()}
})
