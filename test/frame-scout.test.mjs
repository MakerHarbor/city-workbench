import {test} from 'node:test'
import assert from 'node:assert/strict'
import {scoutFrames} from '../lib/frame-scout.mjs'

function sample(frame){
 return {frame,position:[frame*.1,0,1.6],quaternion:[0,0,0,1],focal:30,
  objects:{tree:{position:[1,2,3],quaternion:[0,0,0,1],scale:[1,1,1],visible:true,lod:1}}}
}
const run=(edit,options)=>{
 const rows=Array.from({length:6},(_,i)=>sample(i+10))
 edit(rows)
 const original=structuredClone(rows)
 const result=scoutFrames(rows,options)
 assert.deepEqual(rows,original)
 return result
}

test('shortest quaternion angle, per-step peaks and disclosure of absent probes',()=>{
 const r=run(a=>{
  a[1].quaternion=[0,0,0,-1]
  a[2].quaternion=[0,0,Math.sin(Math.PI/60),Math.cos(Math.PI/60)]
  a[3].focal+=1.2
  a[3].objects.tree.lod=2
  a[4].objects.tree.lod=2
  a[5].objects.tree.lod=2
 })
 assert.ok(r.ok)
 assert.equal(r.firstFailure,null)
 assert.equal(r.summary.lodChanges,1)
 assert.equal(r.summary.objects,1)
 assert.equal(r.summary.transforms,6)
 assert.ok(Math.abs(r.peaks['camera.rotationStep'].value-6)<1e-10)
 assert.equal(r.peaks['camera.focalStep'].frame,13)
 assert.equal(r.peaks['object.lodStep'].value,1)
 assert.ok([10,12,13,14,15].every(i=>r.gpuFrames.includes(i)))
 assert.ok(r.uncovered.some(s=>s.includes('spatial')))
})

test('first bad sample has the input frame ID and serializable raw values',()=>{
 const r=run(a=>{a[2].position[1]=NaN;a[3].focal=Infinity;a[4].objects.tree.quaternion=[0,0,0,0]})
 assert.equal(r.ok,false)
 assert.equal(r.summary.failures,3)
 assert.deepEqual(r.firstFailure,{frame:12,object:'camera',rule:'position',range:'finite[3]',
  before:sample(11).position,after:[sample(12).position[0],'NaN',1.6]})
 assert.deepEqual(JSON.parse(JSON.stringify(r.firstFailure)),r.firstFailure)
 assert.equal(r.summary.byRule.quaternionNorm,1)
 assert.ok([11,12,13].every(i=>r.gpuFrames.includes(i)))
})

test('motion, focal, visibility, presence, scale, invalid LOD and chatter fail independently',()=>{
 const cases=[
  ['positionStep',a=>{a[1].position[0]=50}],
  ['rotationStep',a=>{a[1].quaternion=[0,1,0,0]}],
  ['focalStep',a=>{a[1].focal=40}],
  ['focal',a=>{a[1].focal=-10}],
  ['scaleStep',a=>{a[1].objects.tree.scale[0]=3}],
  ['positionStep',a=>{a[1].objects.tree.position[1]=-80}],
  ['visibility',a=>{a[1].objects.tree.visible=false}],
  ['visible',a=>{a[1].objects.tree.visible=1}],
  ['presence',a=>{delete a[1].objects.tree}],
  ['presence',a=>{a[1].objects.palm={lod:0}}],
  ['lod',a=>{a[1].objects.tree.lod=-1}],
  ['lod',a=>{a[1].objects.tree.lod=4}],
  ['lodStep',a=>{a[1].objects.tree.lod=3}],
  ['lodHold',a=>{a[1].objects.tree.lod=0}],
  ['frame',a=>{a[1].frame=10}]
 ]
 for(const [rule,edit] of cases){
  const r=run(edit,{limits:{maxLod:3}})
  assert.equal(r.firstFailure?.rule,rule)
 }
})

test('cut resets history but cannot suppress a malformed state or a collision',()=>{
 const a=[sample(1),sample(60)]
 a[1].position=[42,0,0]
 a[1].objects.tree.visible=false
 assert.equal(scoutFrames(a).firstFailure.rule,'frame')
 assert.equal(scoutFrames(a,{cuts:[60]}).ok,true)
 const r=scoutFrames(a,{cuts:[60],spatial:(s,old)=>{
  assert.equal(old,null)
  return [{object:'wall',rule:'clearance',value:s.position[2],range:[.2,null]}]
 }})
 assert.deepEqual(r.firstFailure,{frame:60,object:'wall',rule:'clearance',range:[.2,null],before:'missing',after:0})
 a[1].quaternion=[0,0,0,0]
 assert.equal(scoutFrames(a,{cuts:[60]}).firstFailure.rule,'quaternionNorm')
})

test('an explicit switch covers one object, rule and frame only',()=>{
 const allow=[{frame:12,object:'tree',rule:'visibility'}]
 const edit=a=>{a[2].objects.tree.visible=false}
 const r=run(edit,{allow})
 assert.equal(r.summary.allowed,1)
 assert.equal(r.firstFailure.frame,13)
 assert.equal(r.firstFailure.object,'tree')
 const ok=run(a=>a.slice(2).forEach(s=>{s.objects.tree.visible=false}),{allow})
 assert.ok(ok.ok)
 assert.ok(ok.gpuFrames.includes(12))
 assert.throws(()=>run(edit,{allow:[{...allow[0],rule:'quaternionNorm'}]}),/options/)
})

test('spatial callbacks catch missing surfaces and preserve previous probe values',()=>{
 const r=run(()=>{},{spatial:s=>[
  {object:'ground',rule:'height',range:[1,2],value:s.frame===12?NaN:1.6},
  {object:'wall',rule:'distance',range:[.1,null],value:s.frame===14?-.2:2}
 ]})
 assert.equal(r.summary.spatialSamples,6)
 assert.equal(r.summary.spatialChecks,12)
 assert.equal(r.firstFailure.before,1.6)
 assert.equal(r.firstFailure.after,'NaN')
 assert.deepEqual(r.summary.byRule,{height:1,distance:1})
 assert.ok(!r.uncovered.some(s=>s.includes('spatial')))
 assert.throws(()=>run(()=>{},{spatial:()=>[{object:'a',rule:'x',value:1,range:[3,1]}]}),/probe/)
 assert.throws(()=>scoutFrames([]),/sequence/)
 assert.throws(()=>scoutFrames([sample(0)],{limits:{position:NaN}}),/limit/)
 assert.throws(()=>scoutFrames([sample(0)],{limits:{lens:3}}),/limit/)
})

test('invalid camera poses break the spatial chain and a zero motion budget accepts q and -q',()=>{
 const q=[.5,-.5,.5,.5]
 const r=run(a=>{
  for(const [i,s] of a.entries())s.quaternion=q.map(v=>i%2?v:-v)
  a[2].position[0]=Infinity
 },{limits:{rotationDeg:0},spatial:(s,prev)=>{
  if(s.frame===13)assert.equal(prev,null)
  return [{object:'ground',rule:'height',value:s.position[2],range:[0,2]}]
 }})
 assert.deepEqual(r.summary.byRule,{position:1})
 assert.equal(r.summary.spatialSamples,5)
 assert.equal(r.peaks['camera.rotationStep'].value,0)
 assert.ok(r.uncovered.some(s=>s.includes('missing on 1')))
})
