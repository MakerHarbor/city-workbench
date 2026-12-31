import {test} from 'node:test'
import assert from 'node:assert/strict'
import {panelTarget,panelFromWall,projectPanel,checkPanel} from '../lib/panel-check.mjs'

const grid={origin:[-2,-1,-4],along:[1,0,0],up:[0,1,0],column:1,row:0,pitch:1,rise:2}
const {points,uv}=panelTarget(grid)
const view=[800,600]
const matrix=[.75,0,0,0,0,1,0,0,0,0,-1,-1,0,0,-.2,0]
const visible={tested:1200,visible:1200,spill:0}
const camera=i=>matrix.map((x,j)=>j===12?x-.025*i:x)
const frame=i=>({frame:i,matrix:camera(i),points,viewport:view,visibility:visible})
const opts={object:'wall',grid,locked:[1,3],requireVisibility:true}
const check=(second,extra={})=>checkPanel({...opts,frames:[frame(1),{...frame(2),...second},frame(3)],...extra})
const move=(x,y,z)=>points.map(([u,v,w])=>[u+x,v+y,w+z])

test('invert two absolute grid triangles including the shared mullion',()=>{
  const a=[-2,-1,-4,0,0],b=[2,-1,-4,4,0],c=[2,1,-4,4,1],d=[-2,1,-4,0,1]
  assert.deepEqual(panelFromWall([[a,b,c],[c,d,a]],uv),points)
  assert.throws(()=>panelFromWall([[a,b,c]],uv),/Missing/)
  assert.throws(()=>panelFromWall([[a,b,c],[c,d,a],[[0,0,-3,0,0],b,c]],uv),/Ambiguous/)
  assert.throws(()=>panelTarget({...grid,up:[1,0,0]}),/Invalid/)
  assert.throws(()=>panelTarget({...grid,rise:NaN}),/Invalid/)
})

test('changing camera and intentional post-lock motion do not cause drift',()=>{
  const end={...frame(4),points:move(.5,.8,1)}
  const result=checkPanel({...opts,frames:[{frame:0},frame(1),frame(2),frame(3),end]})
  assert.ok(result.pass)
  assert.equal(result.checked,3)
  assert.equal(result.max.driftPx,0)
  assert.equal(result.afterLock,1)
  assert.equal(result.preRoll,1)
  assert.equal(result.observedPixels,3600)
  assert.deepEqual(result.uncovered,[])
})

test('a statically misregistered pane fails even with zero temporal residual in metres',()=>{
  const moved=move(.25,0,0)
  const result=checkPanel({...opts,frames:[1,2,3].map(i=>({...frame(i),points:moved}))})
  assert.equal(result.max.driftM,0)
  assert.equal(result.failures.inPlaneM.frames,3)
  assert.deepEqual(result.firstIssue,{frame:1,object:'wall',rule:'inPlaneM',range:[0,.004],before:0,after:.25,sample:0})
  assert.equal(result.max.projectionPx,18.75)
  assert.ok(!result.pass)
})

test('an out-of-plane error is rejected even with perfect secondary-camera pixels',()=>{
  const screen=projectPanel(points,camera(2),view)
  const result=check({points:move(0,0,.12),screen})
  assert.equal(result.firstIssue.rule,'planeM')
  assert.equal(result.firstIssue.frame,2)
  assert.equal(result.max.projectionPx,0)
  assert.ok(result.max.planeM>.119)
})

test('check the centre divider, independent camera registration and transient motion',()=>{
  const p=points.map(v=>v.slice())
  p[5][1]+=.03
  assert.equal(check({points:p}).firstIssue.sample,5)
  const screen=projectPanel(points,camera(2),view)
  screen[3][0]+=2
  assert.equal(check({screen}).firstIssue.rule,'projectionPx')
  assert.equal(check({points:move(.0027,0,0)}).firstIssue.rule,'driftM')
  screen[3][0]-=1.55
  assert.equal(check({screen}).firstIssue.rule,'driftPx')
})

test('missing and occluded samples, spill, frame gaps and invalid depth cannot pass',()=>{
  assert.equal(check({visibility:{...visible,visible:0}}).firstIssue.rule,'missingFraction')
  assert.equal(check({visibility:{...visible,spill:150}}).firstIssue.rule,'spillFraction')
  assert.equal(check({visibility:null}).firstIssue.rule,'visibilitySample')
  assert.equal(check({points:move(0,0,6)}).failures.frustum.first.frame,2)
  assert.equal(check({points:[[NaN,0,0]]}).firstIssue.rule,'samples')
  assert.equal(checkPanel({...opts,frames:[frame(1),frame(3)]}).firstIssue.frame,2)
  assert.throws(()=>checkPanel({...opts,frames:[frame(1),frame(1)]}),/increasing/)
  assert.throws(()=>check({},{thresholds:{unknown:1}}),/limit/)
})
