import test from 'node:test'
import assert from 'node:assert/strict'
import {handoffReport,compareHandoffs} from '../lib/handoff.mjs'
import {digestReview,reviewReport} from '../lib/render-review.mjs'
import {scoutFrames} from '../lib/frame-scout.mjs'
import {checkPanel,panelTarget} from '../lib/panel-check.mjs'
import {checkViewClearance} from '../lib/view-clearance.mjs'
import {checkSharedEdges} from '../lib/layer-review.mjs'
import {checkMultiview} from '../lib/multiview.mjs'

function plan(){
 const wall={object:'panel',location:{bay:3,level:1},observed:2,total:2}
 return {subject:'Hall',expected:'Keep the openings visible',protectedScope:['lens','sill'],
   uncovered:['night'],retest:{command:'node inspect.mjs',check:'Reopen the same views'},
   checks:[
     {...wall,id:'walk',layer:'geometry',owner:'flight',evidence:['camera-sequence'],
       report:reviewReport({subject:'walk',expected:'Clear the jamb',protectedScope:['floor'],
         metrics:{frames:2,hits:0},uncovered:['unobserved paths'],
         retest:{command:'node journey.mjs',check:'Replay both directions'}}),
       thresholds:{hits:{max:0}}},
     {...wall,id:'colour',layer:'visual',owner:'glass',evidence:['pixel-audit'],
       metrics:{deltaE:{p95:3},ssim:.98},thresholds:{'deltaE.p95':{max:3},ssim:{min:.98,max:1}}},
     {...wall,id:'fit',layer:'evidence',owner:'registration',role:'fit',sampleIds:['a','b'],
       evidence:['capture'],metrics:{medianPx:.8},thresholds:{medianPx:{max:1,unit:'px'}}},
     {...wall,id:'check',layer:'evidence',owner:'registration',role:'holdout',independent:true,
       sampleIds:['c','d'],evidence:['capture'],metrics:{medianPx:2},thresholds:{medianPx:{max:2,unit:'px'}}}
   ]}
}

test('Layered results preserve scope, sample coverage, exclusions and reproducible inputs',()=>{
 const data=plan(),r=handoffReport(data)
 assert.ok(r.ok)
 assert.equal(r.status,'pass')
 assert.equal(r.firstFailure,null)
 assert.deepEqual(r.reroute,[])
 assert.deepEqual(r.layers.evidence.roles,{fit:['fit'],regression:[],holdout:['check']})
 assert.deepEqual(r.checks[0].protectedScope,['lens','sill','floor'])
 assert.equal(r.checks[0].expected,'Clear the jamb')
 assert.deepEqual(r.uncovered,['night','walk unobserved paths'])
 assert.equal(r.checks[2].metrics.medianPx,.8)
 assert.equal(r.checks[3].metrics.medianPx,2)
 assert.ok(r.checks.every(c=>c.ok&&c.coverage===1))
 data.checks[0].location.bay=99
 data.checks[0].report.metrics.frames=0
 data.checks[1].thresholds.ssim.min=0
 assert.equal(r.checks[0].location.bay,3)
 const {digest,...report}=JSON.parse(JSON.stringify(r))
 assert.equal(digestReview(report),digest)
 assert.deepEqual(handoffReport(plan()),r)
})

test('Successful CPU checks cannot supply missing visual or independent observation layers',()=>{
 const s=plan()
 s.checks=[s.checks[0],s.checks[2]]
 const a=handoffReport(s)
 assert.ok(a.layers.geometry.ok&&a.checks[1].ok)
 assert.equal(a.layers.visual.status,'incomplete')
 assert.equal(a.layers.evidence.status,'incomplete')
 assert.equal(a.firstFailure,null)
 assert.deepEqual(a.reroute.map(c=>c.rules),[['missingLayer'],['missingHoldout']])
 assert.equal(a.status,'incomplete')
 const empty=handoffReport({...s,checks:[]})
 assert.equal(empty.ok,false)
 assert.equal(empty.reroute.length,3)
})

test('No samples, missing evidence, partial runs and empty readbacks never pass',()=>{
 for(const [edit,code] of [
   [{observed:0,total:0},'noSamples'],[{observed:0},'noSamples'],[{observed:1},'partialCoverage'],
   [{evidence:[]},'missingEvidence'],[{thresholds:{}},'missingThresholds'],
   [{metrics:{ssim:.98,deltaE:{p95:null}}},'missingMetric'],
   [{metrics:{ssim:1,deltaE:{p95:'2'}}},'missingMetric'],
   [{metrics:{ssim:1,deltaE:{p95:2},samples:0}},'noSamples'],
   [{metrics:{ssim:1,deltaE:{p95:2},frames:0}},'noSamples']
 ]){
   const data=plan()
   Object.assign(data.checks[1],edit)
   const report=handoffReport(data)
   assert.equal(report.status,'incomplete')
   assert.equal(report.layers.visual.ok,false)
   assert.equal(report.reroute[0].rules[0],code)
   assert.ok(report.uncovered.some(s=>s.includes(code)))
   assert.ok(report.layers.geometry.ok&&report.layers.evidence.ok)
 }
})

test('Fit, regression and independently held out observations keep separate identities',()=>{
 for(const role of ['fit','regression']){
   const data=plan()
   data.checks[2].role=role
   const hold=data.checks.pop()
   data.checks.unshift(hold)
   hold.sampleIds=['d','a']
   const r=handoffReport(data)
   assert.equal(r.status,'incomplete')
   assert.deepEqual(r.checks[0].diagnostics[0].with,['fit'])
   delete hold.sampleIds
   assert.ok(handoffReport(data).reroute[0].rules.includes('holdoutOverlap'))
   hold.evidence=['separate-capture']
   delete hold.independent
   assert.equal(handoffReport(data).reroute[0].rules[0],'unverifiedHoldout')
   hold.independent=true
   const first=handoffReport(data)
   assert.equal(first.status,'incomplete')
   assert.deepEqual(first.reroute[0].rules,['missingSampleIds'])
   hold.evidence=['another-capture']
   assert.equal(compareHandoffs(first,handoffReport(data)).ok,false)
   hold.sampleIds=['c']
   assert.equal(handoffReport(data).ok,true)
   hold.metrics.scope={independentAccuracy:false}
   assert.equal(handoffReport(data).reroute[0].rules[0],'unverifiedHoldout')
 }
})

test('An out-of-bounds metric carries the actual value and routes to the owning layer',()=>{
 const s=plan()
 s.checks[1].metrics.deltaE.p95=4.2
 s.checks[1].metrics.ssim=.48
 const r=handoffReport(s)
 assert.equal(r.status,'fail')
 assert.ok(!r.layers.visual.ok&&r.layers.geometry.ok&&r.layers.evidence.ok)
 assert.equal(r.firstFailure.metric,'deltaE.p95')
 assert.equal(r.firstFailure.value,4.2)
 assert.deepEqual(r.firstFailure.threshold,{max:3})
 assert.equal(r.firstFailure.frame,null)
 assert.equal(r.checks[1].diagnostics.length,2)
 assert.deepEqual(r.reroute[0].retest,s.retest)
 assert.equal(r.reroute[0].owner,'glass')
})

test('Frame windows retain supplied neighbours, failing objects and source retest instructions',()=>{
 const s=plan(),row=s.checks[0]
 const issue={object:'lintel',frame:1,rule:'contact',range:[0,1],before:0,after:null}
 row.report=reviewReport({...row.report,firstFailure:issue})
 s.checks[1].metrics.ssim=.92
 const r=handoffReport(s)
 assert.equal(r.status,'fail')
 assert.equal(r.firstFailure.object,'lintel')
 assert.equal(r.firstFailure.before,0)
 assert.equal(r.firstFailure.after,null)
 assert.deepEqual(r.firstFailure.range,[0,1])
 assert.equal(r.reroute[0].retest.command,'node journey.mjs')
 assert.equal(r.layers.visual.firstFailure.metric,'ssim')
 row.report.firstFailure.frameKnown=false
 assert.equal(handoffReport(s).firstFailure.frame,null)
 row.report.firstFailure.before=7
 assert.throws(()=>handoffReport(s),/neighbour/)
})

test('Actual frame scout and panel failures keep measurement limits separate from frames',()=>{
 const s=plan(),row=s.checks[0]
 row.report=scoutFrames([0,1].map(i=>({frame:18+i,position:[2*i,0,0],quaternion:[0,0,0,1],focal:40})))
 row.thresholds={failures:{max:0}}
 const f=handoffReport(s).firstFailure
 assert.equal(f.frame,19)
 assert.deepEqual(f.threshold,[0,1])
 assert.equal(f.range,undefined)
 const grid={origin:[-2,-1,-4],along:[1,0,0],up:[0,1,0],column:1,row:0,pitch:1,rise:2}
 const points=panelTarget(grid).points.map(([x,y,z])=>[x+.25,y,z])
 row.report=checkPanel({grid,object:'glass',locked:[5,6],frames:[5,6].map(frame=>({frame,points,
   matrix:[.75,0,0,0,0,1,0,0,0,0,-1,-1,0,0,-.2,0],viewport:[800,600]}))})
 row.thresholds={'max.driftM':{max:0}}
 const p=handoffReport(s)
 assert.equal(p.status,'fail')
 assert.equal(p.firstFailure.frame,5)
 assert.equal(p.firstFailure.object,'glass')
 assert.equal(p.firstFailure.rule,'inPlaneM')
 assert.deepEqual(p.firstFailure.threshold,[0,.004])
})

test('Raw view clearance checks retain their exclusions and failing observations',()=>{
 const s=plan(),row=s.checks[0]
 row.report=checkViewClearance({views:['left','right'].map((id,x)=>({id,position:[x,1.6,0],
   floor:0,quaternion:[0,0,0,1],focal:100,viewport:[200,100]})),
   scene:{support:()=>({object:'step',height:.5}),cast:()=>null}})
 row.thresholds={frames:{min:2}}
 const r=handoffReport(s)
 assert.equal(r.status,'fail')
 assert.equal(r.firstFailure.source.detail.id,'left')
 assert.ok(r.uncovered.some(x=>x.includes('optical transparency')))
})

test('A layer audit routes the measured joint and position without inventing a frame',()=>{
 const s=plan(),row=s.checks[0]
 const side=(object,z)=>({object,points:[[0,0,z],[1,0,z]],normal:[0,0,1]})
 row.report=checkSharedEdges({layer:'roof',edges:[{id:'join',a:side('beam',0),b:side('cap',.02)}]})
 row.observed=row.total=row.report.metrics.samples
 row.thresholds={maxGap:{max:.003,unit:'m'}}
 const r=handoffReport(s)
 assert.equal(r.firstFailure.rule,'edgeGap')
 assert.equal(r.reroute[0].sourceLayer,'roof')
 assert.equal(r.reroute[0].object,'cap')
 assert.equal(r.reroute[0].frame,null)
 assert.deepEqual(r.reroute[0].position,[0,0,.02])
})

test('A multiview summary exposes only the declared evidence role',()=>{
 const s=plan(),row=s.checks[3]
 const matrix=[1,0,0,0,0,1,0,0,0,0,1,0,0,0,0,1]
 const shape=w=>[{positions:[-w,-.6,0,w,-.6,0,w,.6,0,-w,.6,0],indices:[0,1,2,2,3,0]}]
 const views=['regression','holdout'].map((role,i)=>({id:role,role,width:200,height:100,matrix,
   observations:[{y:34,widthPx:120-i*10},{y:49,widthPx:120-i*10}]}))
 delete row.metrics
 row.report=checkMultiview({before:shape(.5),after:shape(.6),views})
 row.thresholds={afterPx:{max:2}}
 const r=handoffReport(s)
 assert.equal(r.firstFailure.value,10)
 assert.equal(r.firstFailure.check,'check')
 row.report=checkMultiview({before:shape(.5),after:shape(.6),views:views.slice(0,1)})
 assert.equal(handoffReport(s).status,'incomplete')
})

test('Literal dots in scout peak keys have an unambiguous numeric path',()=>{
 const s=plan(),row=s.checks[0]
 row.report.metrics.peaks={'camera.focalStep':{value:4}}
 row.thresholds={'/peaks/camera.focalStep/value':{max:3}}
 assert.equal(handoffReport(s).firstFailure.value,4)
})

test('Retest closes actual repairs, records regressions and rejects changed checks or stale snapshots',()=>{
 const s=plan()
 s.checks[1].metrics.ssim=.5
 const before=handoffReport(s),after=handoffReport(plan())
 const result=compareHandoffs(before,after)
 assert.ok(result.ok)
 assert.deepEqual(result.resolved,['colour'])
 assert.deepEqual(compareHandoffs(after,before).regressed,['colour'])
 s.checks[1].thresholds.ssim.min=.4
 const relaxed=handoffReport(s)
 assert.ok(relaxed.ok)
 assert.deepEqual(compareHandoffs(before,relaxed).changed,['colour'])
 assert.equal(compareHandoffs(before,relaxed).ok,false)
 const swapped=plan()
 swapped.checks[3].sampleIds=['u','v']
 assert.deepEqual(compareHandoffs(before,handoffReport(swapped)).changed,['check'])
 const changed=handoffReport({...plan(),subject:'Second hall'})
 assert.equal(compareHandoffs(before,changed).ok,false)
 after.checks[1].metrics.ssim=.5
 assert.throws(()=>compareHandoffs(before,after),/snapshot/)
})

test('Reject invalid thresholds, data loss, ambiguous identities and contradictory coverage',()=>{
 for(const edit of [{thresholds:{hits:{max:NaN}}},{id:' fit '},{layer:'combined'},{observed:3},
   {total:1.8},{location:[]},{thresholds:{hits:{min:2,max:1}}},{thresholds:{hits:{mx:0}}},
   {evidence:new Array(1)},{independent:true},{sampleIds:['a',' a ']},{metrics:{hits:1}}]){
   const data=plan()
   Object.assign(data.checks[0],edit)
   assert.throws(()=>handoffReport(data))
 }
 let reads=0
 const data=plan()
 Object.defineProperty(data.checks[1].metrics,'ssim',{get(){reads++;return 1}})
 assert.throws(()=>handoffReport(data))
 assert.equal(reads,0)
})

test('Explicit source failures, incomplete results and mismatched layers cannot pass on a numeric threshold',()=>{
 for(const [edit,status,rule] of [
   [{metrics:{ssim:.99,passed:false}},'fail','sourceFailure'],
   [{report:{status:'fail',metrics:{ssim:.99}}},'fail','sourceFailure'],
   [{report:{status:'incomplete',ok:false,metrics:{ssim:.99}}},'incomplete','sourceIncomplete'],
   [{report:{layer:'geometry',metrics:{ssim:.99}}},'incomplete','layerMismatch'],
   [{report:{frames:0,metrics:{ssim:.99}}},'incomplete','noSamples'],
   [{metrics:{ssim:.99,frames:2,samples:0}},'incomplete','noSamples']
 ]){
   const data=plan(),row=data.checks[1]
   delete row.metrics
   Object.assign(row,edit,{thresholds:{ssim:{min:.9}}})
   const result=handoffReport(data)
   assert.equal(result.status,status)
   assert.deepEqual(result.reroute[0].rules,[rule])
 }
})

test('A source independence disclaimer and an absent holdout group survive report adaptation',()=>{
 for(const source of [{scope:{independentAccuracy:false}},{independentAccuracy:false},{role:'fit'}]){
   const data=plan(),row=data.checks[3]
   row.report={...source,metrics:row.metrics}
   delete row.metrics
   const result=handoffReport(data)
   assert.equal(result.status,'incomplete')
   assert.deepEqual(result.reroute[0].rules,['unverifiedHoldout'])
 }
 const data=plan(),row=data.checks[3]
 delete row.metrics
 row.report={summary:{regression:{medianPx:1}}}
 row.thresholds={'regression.medianPx':{max:2}}
 const result=handoffReport(data)
 assert.equal(result.layers.evidence.ok,false)
 assert.deepEqual(result.reroute[0].rules,['missingMetric'])
})
