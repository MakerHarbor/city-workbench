import test from 'node:test'
import assert from 'node:assert/strict'
import * as T from '../vendor/dusk-three.mjs'
import {shell} from '../lib/shell.mjs'
import {packStatic,checkStatic} from '../lib/static-mesh.mjs'

// Deliberately synthetic. No project files, measured locations or downloaded meshes required.
function arena(angle=0){
  const xy=([x,y])=>[x*Math.cos(angle)-y*Math.sin(angle)+80,x*Math.sin(angle)+y*Math.cos(angle)-500]
  const loop=points=>[...points,points[0]].map(xy)
  const rect=(x,y,w,h)=>loop([[x,y],[x+w,y],[x+w,y+h],[x,y+h]])
  const oval=(rx,ry)=>loop(Array.from({length:36},(_,i)=>[rx*Math.cos(i*Math.PI/18),ry*Math.sin(i*Math.PI/18)]))
  const poly=(...coordinates)=>({geometry:{type:'Polygon',coordinates}})
  const features=new Map([
    ['bowl',poly(rect(-76,-92,152,184),oval(55,67))],
    ['hall',poly(rect(-178,-92,102,184))],
    ['turf',poly(rect(-19,-33,38,66))],
    ['lanes',poly(oval(33,53),oval(27,45))]
  ])
  const spec={kind:'shell',id:'bowl',parts:['hall','bowl'],pitch:'turf',track:'lanes',
    rise:32,eave:5,memberWidth:.46,memberDepth:.8,cellEdge:6,branches:16,
    frames:[{id:'hall',width:58,length:82,depth:3.5}],
    photo:{opening:[20,130],caps:[{id:'hall',diameter:[150,201],aspect:1.12}]},
    checks:{opening:[111,132]}}
  return {features,spec}
}
test('shell preserves mapped openings, dissolves seams and packs a visible static mesh',()=>{
  const {spec,features}=arena()
  const {group,metrics,replace}=shell(T,spec,features)
  assert.deepEqual(replace,['hall','bowl'])
  assert.equal(metrics.contours,6)
  assert.equal(metrics.holes,1)
  assert.deepEqual(metrics.verification.opening.errorMetres,[-1,2])
  assert.equal(metrics.columns,16)
  assert.equal(metrics.caps[0].width,51)
  assert.ok(metrics.cells>metrics.open&&metrics.open>0&&metrics.backs>0)
  assert.ok(metrics.triangles<450000&&metrics.peak>25)
  assert.equal(group.children.filter(m=>m.userData.frame).length,1)
  checkStatic(packStatic(group))
  // Through the middle of the opening a downward ray must reach turf first.
  const hits=new T.Raycaster(new T.Vector3(80,100,500),new T.Vector3(0,-1,0)).intersectObject(group)
  assert.equal(hits[0]?.object.name,'shell / field')
})
test('shell is rotation invariant and reference dimensions never warp the outline',()=>{
  const {spec,features}=arena(.371)
  spec.checks.opening=[222,111]
  const {metrics}=shell(T,spec,features)
  assert.ok(Math.abs(metrics.opening[0]-110)<1e-6)
  assert.ok(Math.abs(metrics.opening[1]-134)<1e-6)
  assert.ok(Math.abs(metrics.caps[0].width-51)<1e-6)
  assert.equal(metrics.contours,6)
  assert.ok(Math.abs(metrics.verification.opening.errorMetres[1]-23)<1e-6)
})
test('reject missing contours, invalid dimensions, duplicates and unbounded tessellation',()=>{
  const {features,spec}=arena()
  for(const invalid of [{track:'x'},{cellEdge:.01,memberWidth:.001},{rise:NaN},{branches:0},{parts:['bowl','bowl']},{frames:[{id:'hall',width:300,length:230,depth:2}]}]){
    assert.throws(()=>shell(T,{...spec,...invalid},features),/Shell:/)
  }
  features.get('bowl').geometry.coordinates.pop()
  assert.throws(()=>shell(T,spec,features),/opening/)
})


test('architectural shells perforate individual panels and preserve the mapped opening',()=>{
  const {spec,features}=arena(.08)
  const basic=shell(T,spec,features)
  const detail=shell(T,{...spec,detail:'architectural',architecture:{
    openingWidthRatio:.58,seatRows:25,trackLanes:8,licensedCapacity:12500
  }},features)
  const g=detail.metrics
  assert.deepEqual(g.opening,basic.metrics.opening)
  assert.deepEqual(detail.replace,basic.replace)
  assert.equal(g.rows,25)
  assert.equal(g.backs-12500,g.capacityDelta)
  assert.ok(g.triangles>basic.metrics.triangles)
  assert.equal(basic.metrics.punched,undefined)
  assert.ok(g.punched>0&&g.punched<g.cells)
  assert.ok(g.netPorosityLowerBound>0&&g.netPorosityLowerBound<1)
  assert.equal(g.photo.reprojection,null)
  checkStatic(packStatic(detail.group))
  const center=new T.Raycaster(new T.Vector3(80,100,500),new T.Vector3(0,-1,0))
  assert.equal(center.intersectObject(detail.group)[0].object.name,'shell / field')
})
test('panel controls are bounded and never applied to a standard shell',()=>{
  const {spec,features}=arena()
  const architecture={openingWidthRatio:2}
  assert.throws(()=>shell(T,{...spec,detail:'architectural',architecture},features),/invalid panel controls/)
  const base=shell(T,{...spec,architecture},features)
  assert.equal(base.metrics.rows,30)
  assert.equal(base.metrics.punched,undefined)
})
test('architectural shell can use the default perforation recipe',()=>{
  const {spec,features}=arena()
  const {metrics}=shell(T,{...spec,detail:'architectural'},features)
  assert.ok(metrics.punched>0 && metrics.clearAreaLowerBound>0 && metrics.backs>0)
})
