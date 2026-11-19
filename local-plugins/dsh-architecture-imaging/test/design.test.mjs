/** Building form and optional scale remain explicit through request validation. */
import assert from 'node:assert/strict'
import {test} from 'node:test'
import {resolveDesign,designPrompt} from '../design.mjs'
import {defaults} from '../service.mjs'

test('photo-led and custom buildings preserve unknown measurements instead of assigning a rectangular box',()=>{
  for(const planShape of ['reference','custom']){
    const design=resolveDesign({planShape},defaults)
    assert.deepEqual(design,{planShape})
    const prompt=designPrompt(design)
    assert.match(prompt,/未提供实际尺寸/)
    assert.doesNotMatch(prompt,/主体长度 undefined|宽度 undefined|undefined 层/)
    assert.match(prompt,/assumptions/)
  }
  assert.deepEqual(resolveDesign({planShape:'rectangular',length:24},defaults),{planShape:'rectangular',length:24})
})

test('a circular building uses one diameter and rejects contradictory ellipse dimensions',()=>{
  const design=resolveDesign({planShape:'circular',diameter:12},defaults)
  assert.deepEqual(design,{planShape:'circular',diameter:12,length:12,width:12})
  assert.match(designPrompt(design),/正圆.*不能改成椭圆/)
  assert.match(designPrompt(design),/主体外墙直径 12 米/)
  assert.equal(resolveDesign({planShape:'circular',diameter:12,length:12,width:8},defaults),null)
  assert.deepEqual(resolveDesign({planShape:'circular'},defaults),{planShape:'circular'})
})

test('provided dimensions remain bounded while omitted values remain optional',()=>{
  for(const invalid of [{planShape:'unknown'},{planShape:null},{storeys:1.5},{storeys:0},{storeyHeight:0},{diameter:-1},{length:Infinity},{width:NaN},{storeys:201},{length:defaults.maxModelCoordinate+1},{storeys:200,storeyHeight:100000}]){
    assert.equal(resolveDesign(invalid,defaults),null)
  }
  assert.deepEqual(resolveDesign({storeys:3},defaults),{storeys:3})
  assert.deepEqual(resolveDesign({length:12,width:8,storeys:2,storeyHeight:3},defaults),{length:12,width:8,storeys:2,storeyHeight:3})
})
