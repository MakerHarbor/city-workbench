import {test} from 'node:test'
import assert from 'node:assert/strict'
import {planPriority} from '../lib/priority.mjs'

const identity = [1,0,0,0, 0,1,0,0, 0,0,1,0, 0,0,0,1]
const straight = {id:'straight',matrix:identity}
const basis = {width:20,height:16,views:[straight],modelBudget:100,renderBudget:100}
function sheet(id,z=0,left=-1,right=1) {
  const a = [left,-1,z], b = [right,-1,z], c = [right,1,z], d = [left,1,z]
  return {id, triangles:[[a,b,c],[c,d,a]]}
}
function plan(objects, options) {
  return planPriority({...basis,objects,...options})
}
function sum(r, field) {
  return r.ranking.reduce((s,x) => s + x[field], 0)
}

test('opaque depth, both windings and duplicate faces have a single pixel owner', () => {
  const back = sheet('back',.5), wall = sheet('wall',0,-1,0)
  const screen = sheet('screen',-.5,-1,-.5)
  screen.occluderOnly = true
  wall.triangles.push(...wall.triangles.map(f=>f.toReversed()))
  const r = plan([wall,back,screen])
  assert.deepEqual(r, plan([back,screen,wall]))
  assert.deepEqual(r.ranking.map(v=>[v.id,v.pixels]), [['back',160],['wall',80]])
  assert.equal(r.totalPixels,240)
  assert.equal(r.views[0].occludedPixels,80)
  assert.equal(r.ranking[0].share,2/3)
  assert.equal(r.topShare,1)
})

test('slope orders intersecting faces across a frame', () => {
  const slope = sheet('slope')
  for (const v of slope.triangles.flat()) v[2]=v[0]*.8
  const r = plan([sheet('flat'),slope])
  assert.deepEqual(r.ranking.map(v=>[v.id,v.pixels]),[['flat',160],['slope',160]])
})

test('crossing the eye or near plane retains the clipped face', () => {
  // 90 degree vertical field, aspect 1, near 1, far 10.
  const view = {id:'eye',matrix:[1,0,0,0, 0,1,0,0, 0,0,-11/9,-1, 0,0,-20/9,0]}
  const a = [-1,-1,-2], b = [1,-1,-2]
  for (const [tip,w] of [[[0,1,0],.5],[[0,3,2],.75]]) {
    const x = [-w,0,-1], y = [w,0,-1]
    const actual = plan([{id:'face',triangles:[[a,b,tip]]}],{views:[view]})
    const expected = plan([{id:'face',triangles:[[a,b,x],[b,x,y]]}],{views:[view]})
    assert.equal(actual.totalPixels, w === .5 ? 40 : 50)
    assert.deepEqual(actual,expected)
  }
  assert.equal(plan([sheet('eye',1),sheet('distant',-11)],{views:[view]}).totalPixels,0)
})

test('perspective depth handles a larger but more distant object', () => {
  const view = {id:'perspective',matrix:[1,0,0,0, 0,1,0,0, 0,0,-11/9,-1, 0,0,-20/9,0]}
  const wall=sheet('wall',-4,-4,4)
  for (const v of wall.triangles.flat()) v[1]=Math.sign(v[1])*4
  const near=sheet('near',-2)
  const r=plan([wall,near],{views:[view]})
  assert.deepEqual(r.ranking.map(v=>[v.id,v.pixels]),[['wall',240],['near',80]])
})

test('frustum clipping covers all four screen edges and rejects zero-area faces', () => {
  const r = plan([{id:'big',triangles:[[[-8,-3,0],[8,-3,0],[0,9,0]]]},
    {id:'degenerate',triangles:[[[0,0,-.9],[0,1,-.9],[0,-1,-.9]]]},
    sheet('right',0,2,3),sheet('back',1.01),sheet('clipped',-1.01)])
  assert.equal(r.totalPixels,320)
  assert.equal(r.ranking[0].id,'big')
  assert.equal(r.selectedCount,1)
  assert.ok(r.ranking.slice(1).every(x => x.pixels===0 && !x.selected && x.bestView===null))
})

test('column-major world view transforms and durations determine ranking and best photo view', () => {
  const left = identity.slice()
  left[12] = -1
  const options = {views:[straight,{id:'offset',matrix:left,weight:2.5},{id:'skip',matrix:identity,weight:0}]}
  const r = plan([sheet('a',0,-1,0), sheet('b',0,0,2)],options)
  assert.deepEqual(r.ranking.map(x=>[x.id,x.pixels,x.bestView,x.visibleViews]),
    [['b',960,'offset',2],['a',160,'straight',1]])
  assert.equal(r.ranking[0].peakPixels,320)
  assert.equal(r.ranking[0].review,'photo-pending')
  assert.equal(r.views[1].pixels,320)
  assert.equal(r.views[2].pixels,320)
})

test('fixed integer pools stay exact, favour the visible surface and do not fund the tail', () => {
  const group = [sheet('a',0,-1,.2),sheet('b',0,.2,.8),sheet('c',0,.8,1)]
  const r = plan(group,{top:2})
  assert.equal(r.topShare,.9)
  assert.deepEqual(r.ranking.map(x=>[x.id,x.rank,x.modelBudget,x.renderBudget]),
    [['a',1,58,66],['b',2,42,34],['c',3,0,0]])
  assert.equal(r.ranking[2].review,'deferred')
  for (const cap of [0,1,2,3,17,10001]) {
    const t = plan(group,{renderBudget:cap,modelBudget:cap})
    for (const field of ['modelBudget','renderBudget']) {
      assert.ok(t.ranking.every(x=>Number.isInteger(x[field]) && x[field]>=0))
      assert.equal(sum(t,field),cap)
    }
  }
})

test('no visible candidate leaves the full pools unallocated', () => {
  const r = plan([{...sheet('blocker',-.75),occluderOnly:true}, sheet('hidden',.3)])
  assert.equal(r.totalPixels,0)
  assert.equal(r.selectedCount,0)
  assert.equal(r.ranking[0].share,0)
  assert.deepEqual(r.unallocated,{modelBudget:100,renderBudget:100})
  assert.equal(plan([sheet('a')],{top:0}).unallocated.renderBudget,100)
})

test('rejects bad units, IDs, weights, geometry and matrices before rasterization', () => {
  const r = sheet('one')
  for (const overrides of [
    {top:1.5},{modelBudget:-1},{renderBudget:NaN},{width:0},{height:2**30},
    {objects:[r,r]},{objects:[{...r,id:' '}]},{objects:[{...r,occluderOnly:'false'}]},
    {objects:[{id:'invalid',triangles:[[[0,0,0],[0,1,0],[1,1,NaN]]]}]},
    {views:[]},{views:[straight,straight]},{views:[{...straight,weight:-1}]},
    {views:[{...straight,weight:0}]},{views:[{...straight,matrix:Array(16).fill(0)}]},
    {views:[{...straight,matrix:[...identity,3]}]}
  ]) assert.throws(()=>plan([r],overrides))
})
