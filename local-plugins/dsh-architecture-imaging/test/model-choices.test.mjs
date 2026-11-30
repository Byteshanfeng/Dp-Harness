/** Provider aliases remain available to dispatch without duplicating the model menu. */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { modelingChoices } from '../client/model-choices.js'

test('a selected provider remains the representative of its model while text-only routes stay unavailable',()=>{
  const direct={provider:'direct',model:'vision',name:'Vision',inputModalities:['text','image']}
  const alias={...direct,provider:'vision-wrapper'}
  const text={provider:'direct',model:'text',inputModalities:['text']}
  const promoted={...text,provider:'vision-wrapper',inputModalities:['text','image']}
  const routes=[direct,alias,text,promoted]
  assert.deepEqual(modelingChoices(routes,undefined),[direct,promoted])
  assert.deepEqual(modelingChoices(routes,{provider:'vision-wrapper',model:'vision'}),[alias,promoted])
  assert.equal(routes.length,4)
})
