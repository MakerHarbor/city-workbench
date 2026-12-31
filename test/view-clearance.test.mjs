import test from 'node:test'
import assert from 'node:assert/strict'
import {spawnSync} from 'node:child_process'
import {readFileSync} from 'node:fs'
import {checkViewClearance,clearanceScout,checkReferencePatches} from '../lib/view-clearance.mjs'
import {scoutFrames} from '../lib/frame-scout.mjs'
import {reviewReport} from '../lib/render-review.mjs'

const view=(id,x=0,y=1.6)=>({id,position:[x,y,0],floor:0,quaternion:[0,0,0,1],
  focal:100,viewport:[200,100]})
const scene={
 support:()=>({object:'slab',height:0}),
 cast:()=>null,
 resolve:({to})=>to
}
const close=(a,b)=>assert.ok(Math.abs(a-b)<1e-9,a+' vs '+b)
const audit=({views=[view('a')],...rest}={})=>checkViewClearance({views,scene,...rest})

test('the clearance guide runs from the skill root without packages or captures',()=>{
 const cwd=new URL('../',import.meta.url)
 const guide=readFileSync(new URL('references/view-clearance.md',cwd),'utf8')
 const examples=[...guide.matchAll(/^```js\r?\n([\s\S]*?)^```\r?$/gm)]
 assert.ok(examples.length>=2,'Missing runnable module examples')
 for(const [,input] of examples){
   const child=spawnSync(process.execPath,['--input-type=module','-'],{cwd,input,encoding:'utf8',timeout:15000})
   assert.equal(child.status,0,child.error?.message??child.stderr)
 }
})

test('sparse observations use the full frame and never invent a path',()=>{
 const views=[view('start'),view('distant',18)]
 const calls=[]
 const result=audit({views,limits:{eye:[1.5,1.7],requireCentre:true},
   scene:{...scene,resolve:()=>assert.fail('Unobserved move'),cast:({direction,pixel,kind})=>{
     calls.push(pixel)
     close(Math.hypot(...direction),1)
     if(kind==='centre')assert.deepEqual(direction,[0,0,-1])
     return {object:'wall',distance:-4/direction[2],blocked:false}
   }}})
 assert.ok(result.ok)
 assert.equal(result.metrics.segments,0)
 assert.equal(result.metrics.heightChecks,2)
 assert.deepEqual(result.metrics.rays.edge,{tested:16,blocked:0,hits:16})
 assert.deepEqual(calls.slice(0,2),[[100,50],[80,40]])
 assert.deepEqual(calls.slice(9,17),[[.5,.5],[.5,50],[.5,99.5],[100,.5],[100,99.5],
   [199.5,.5],[199.5,50],[199.5,99.5]])
 const {samples,options}=clearanceScout(result)
 assert.deepEqual(options.cuts,[1])
 assert.ok(scoutFrames(samples,options).ok)
 samples[1].position[0]++
 assert.throws(()=>scoutFrames(samples,options),/observation/)
 assert.equal(views[1].position[0],18)
})

test('centre can clear an obstacle that blocks only a corner, with both report formats',()=>{
 const result=audit({views:[view('a'),view('b'),view('c')],
   scene:{...scene,cast:({id,pixel:[x,y]})=>id==='b'&&x>199&&y>99?
     {object:'rail',distance:.43,blocked:true}:null}})
 assert.equal(result.ok,false)
 assert.equal(result.metrics.rays.centre.blocked,0)
 assert.equal(result.metrics.rays.inner.blocked,0)
 assert.equal(result.metrics.rays.edge.blocked,1)
 const {metrics,firstFailure,uncovered}=result
 const out=reviewReport({subject:'corner',expected:'clear',protectedScope:['pose'],
   metrics,firstFailure,uncovered})
 assert.equal(out.ok,false)
 assert.deepEqual(out.firstFailure.range,[0,2])
 assert.equal(out.firstFailure.before,0);assert.equal(out.firstFailure.after,2)
 assert.equal(out.firstFailure.detail.id,'b')
 assert.equal(out.firstFailure.detail.distance,.43)
 const {samples,options}=clearanceScout(result)
 const other=scoutFrames(samples,options)
 assert.equal(other.firstFailure.frame,1)
 assert.equal(other.firstFailure.object,'rail')
 assert.deepEqual(other.firstFailure.range,[0,0])
 assert.deepEqual(other.gpuFrames,[0,1,2])
})

test('orientation, off-centre principal point, missing central hit and invalid surface',()=>{
 const first=view('turn')
 first.quaternion=[0,Math.SQRT1_2,0,Math.SQRT1_2]
 first.principal=[110,60]
 const frame=audit({views:[first],limits:{requireCentre:true},
   scene:{...scene,cast:({kind,direction:[x,y,z]})=>{
     if(kind==='centre'){close(x/z,-10);close(y/z,1)}
     return null
   }}})
 assert.equal(frame.firstFailure.rule,'centreHit')
 assert.deepEqual(frame.firstFailure.range,[0,0])
 assert.equal(audit({scene:{...scene,support:()=>null}}).firstFailure.rule,'support')
 const raised={...scene,support:()=>({height:.4,object:'plinth'})}
 const result=audit({scene:raised,limits:{eye:[1.5,1.8]}})
 assert.equal(result.firstFailure.rule,'floor')
 assert.equal(result.metrics.failedChecks,2)
 close(result.rows[0].eye,1.2)
 const below=view('below',0,-.3)
 assert.equal(audit({views:[below]}).firstFailure.rule,'aboveSupport')
})

test('motion retains the last resolved point and exposes the first failed substep',()=>{
 const views=[view('a'),view('b',.25),view('c',.5),view('d',.75)]
 const starts=[]
 const result=audit({views,mode:'walk',eyeHeight:1.7,limits:{maxStep:.125},
   scene:{...scene,resolve:({from,to,mode})=>{
     starts.push(from[0]);assert.equal(mode,'walk');close(from[1],1.7);close(to[1],1.7)
     return [Math.min(to[0],.3),to[1],0]
   }}})
 assert.deepEqual(starts,[0,.125,.25,.3,.3,.3])
 const m=result.metrics
 assert.equal(m.steps,6);assert.equal(m.failedSteps,4)
 assert.equal(m.maxGap,.25);assert.equal(m.maxStep,.125);assert.equal(m.maxResolvedStep,.125)
 assert.deepEqual(m.widestPair,['a','b'])
 assert.equal(result.firstFailure.frame,2)
 assert.equal(result.firstFailure.rule,'motion')
 assert.equal(m.firstMotionFailure.from,'b');assert.equal(m.firstMotionFailure.to,'c')
 assert.equal(m.firstMotionFailure.step,1);close(m.firstMotionFailure.horizontal,.075)
 close(m.maxHorizontal,.45)
 assert.equal(result.rows[0].eye,1.6)
 const {samples,options}=clearanceScout(result)
 assert.equal(scoutFrames(samples,options).firstFailure.frame,2)
 assert.throws(()=>scoutFrames(samples,{...options,cuts:[1]}),/cut/)
})

test('fitted eyes, alternate up axes and explicit cuts retain separate baselines',()=>{
 const views=[view('a'),view('b'),view('c')]
 views[0].position=[0,0,1.5]
 views[1].position=[0,0,1.75]
 views[2].position=[10,20,1.4];views[2].cut=true
 const result=audit({views,mode:'fly',up:[0,0,1],limits:{maxGap:.2,maxStep:.125},
   scene:{...scene,resolve:({to,mode})=>{
     assert.equal(mode,'fly')
     return [to[0],to[1],to[2]+.011]
   }}})
 assert.equal(result.metrics.steps,2)
 assert.equal(result.metrics.failedSteps,2)
 assert.equal(result.firstFailure.rule,'stationGap')
 close(result.metrics.maxVertical,.011)
 assert.deepEqual(result.rows.map(r=>r.eye),[1.5,1.75,1.4])
 assert.deepEqual(clearanceScout(result).options.cuts,[2])
})

test('bad poses, units, missing classification and invalid live results fail closed',()=>{
 const a=view('a'),views=[a,view('b',1)]
 for(const delta of [{id:''},{viewport:[1,20]},{quaternion:[0,0,0,2]},
    {position:Array(3)},{focal:0},{principal:[0,NaN]},{k1:.2},{cut:1}])
   assert.throws(()=>audit({views:[{...a,...delta}]}),/rectified/)
 assert.throws(()=>audit({views:[a,a]}),/Repeated/)
 assert.throws(()=>audit({up:[0,0,0]}),/unit/)
 assert.throws(()=>audit({eyeHeight:1.6}),/fixed/)
 assert.throws(()=>audit({mode:'walk',eyeHeight:1.6,views:[{...a,floor:undefined}]}),/fixed/)
 for(const limits of [{eye:[1.7,1]},{typo:1},{maxStep:0},{horizontal:NaN},{near:5,far:4}])
   assert.throws(()=>audit({limits}),/limit/)
 assert.throws(()=>audit({scene:{...scene,cast:()=>({object:'wall',distance:1})}}),/ray/)
 assert.throws(()=>audit({scene:{...scene,cast:async()=>null}}),/ray/)
 assert.throws(()=>audit({scene:{...scene,support:()=>({height:Infinity,object:'floor'})}}),/surface/)
 assert.throws(()=>audit({views,mode:'walk',scene:{...scene,resolve:()=>null}}),/resolved/)
 assert.throws(()=>audit({views,mode:'fly',limits:{maxStep:1e-9}}),/Excessive/)
})

const patch=(id,overrides={})=>({id,view:'a',rect:[97,48,103,52],grid:[3,2],
 near:.2,far:8,blocked:[0,.05],...overrides})
const examine=(cast,patches=[patch('sky')],views=[view('a')])=>
  checkReferencePatches({views,patches,scene:{cast}})

test('source patches use half-open pixels, principal point, rotated unit rays and bounded depth',()=>{
 const views=[{...view('a'),principal:[98,49],quaternion:[0,Math.SQRT1_2,0,Math.SQRT1_2]},view('b')]
 const rays=[]
 const result=examine(q=>{
   assert.equal(q.kind,'reference')
   assert.equal(q.id,'a')
   assert.equal(q.patch,'sky')
   assert.equal(q.near,.2)
   assert.equal(q.far,8)
   assert.deepEqual(q.origin,[0,1.6,0])
   q.origin[1]=0
   rays.push(q)
   close(Math.hypot(...q.direction),1)
   return {object:'wire',distance:7,blocked:false}
 },undefined,views)
 assert.deepEqual(rays.map(q=>q.pixel),[[98,49],[100,49],[102,49],[98,51],[100,51],[102,51]])
 const [[a,b,c],,,,[x,y,z]]=rays.map(q=>q.direction)
 close(a,-1);close(b,0);close(c,0)
 close(z/x,.02);close(y/x,.02)
 assert.equal(result.ok,true)
 assert.equal(result.rows[0].coverage,1)
 assert.equal(result.rows[0].fraction,0)
 assert.equal(result.metrics.observedViews,1)
 assert.ok(result.uncovered.includes('No patch at b'))
})

test('patches require matching positive and negative evidence and report the first failed observation',()=>{
 const specs=[patch('sky',{view:'b'}),patch('wall',{blocked:[.8,1]}),patch('sky')]
 const seen=[]
 const check=examine(({patch,id,pixel:[x,y]})=>{
   seen.push([patch,id])
   if(patch==='wall'||id==='b'||x===102)return null
   return {object:x===98&&y===49?'branch':'beam',distance:y===51?2:7,blocked:true}
 },specs,[view('a'),view('b')])
 assert.equal(check.ok,false)
 assert.equal(check.metrics.passed,1)
 assert.equal(check.metrics.failed,2)
 assert.equal(check.metrics.blocked,4)
 assert.equal(check.rows[1].fraction,4/6)
 assert.deepEqual(check.rows[1].blockers,[{object:'beam',rays:3},{object:'branch',rays:1}])
 assert.deepEqual(check.rows[1].closest,{object:'beam',distance:2,pixel:[98,51]})
 assert.equal(check.firstFailure.frame,0)
 assert.equal(check.firstFailure.after,1)
 assert.equal(check.firstFailure.before,null)
 assert.equal(check.firstFailure.object,'wall')
 assert.equal(check.firstFailure.rule,'referenceOcclusion')
 assert.deepEqual(seen[0],['wall','a'])
 assert.ok(examine(()=>({object:'wall',blocked:true,distance:.2}),[patch('wall',{blocked:[1,1]})]).ok)
})

test('unknown depth cannot clear a sight line by reducing the denominator',()=>{
 const cast=({pixel:[x,y]})=>x===98&&y===49?{unknown:true}:null
 const run=(blocked,minCoverage)=>examine(cast,[patch('sky',{blocked,minCoverage})])
 const all=examine(()=>({unknown:true}))
 assert.equal(all.ok,false)
 assert.equal(all.rows[0].fraction,null)
 assert.deepEqual(all.rows[0].interval,[0,1])
 assert.equal(all.firstFailure.rule,'referenceCoverage')
 assert.equal(run([0,.02],.5).metrics.uncertain,1)
 assert.equal(run([0,.2],1).metrics.uncertain,1)
 assert.equal(run([.2,.6],.5).metrics.failed,1)
 const ok=run([0,.2],.8)
 assert.equal(ok.ok,true)
 assert.equal(ok.metrics.unknown,1)
 assert.deepEqual(ok.rows[0].interval,[0,1/6])
 assert.equal(ok.rows[0].coverage,5/6)
})

test('a malformed patch cannot be silently accepted or start a partial query',()=>{
 const abort=()=>assert.fail('Unexpected query')
 for(const data of [{view:'z'},{id:''},{grid:[1,0]},{grid:[2.5,1]},{grid:[9,2]},
   {rect:[-1,0,1,2]},{rect:[51,100,60,108]},{rect:[1,0,0,1]},{near:-1},{far:.2},
   {far:Infinity},{minCover:.9},{minCoverage:0},{blocked:[.5,.1]},{blocked:[0,2]}])
   assert.throws(()=>examine(abort,[patch('first'),patch('next',data)]),/Invalid/)
 assert.throws(()=>examine(abort,[patch('x'),patch('x')]),/Repeated patch/)
 assert.throws(()=>examine(abort,undefined,[view('a'),view('a')]),/Repeated view/)
 assert.throws(()=>examine(abort,undefined,[{...view('a'),k1:.1}]),/rectified/)
 assert.throws(()=>examine(abort,[patch('x',{rect:[0,0,1250,920],grid:[1250,920]})],
  [{...view('a'),viewport:[1500,1000]}]),/Excessive/)
 const valid={object:'x',distance:8,blocked:true}
 for(const hit of [undefined,false,{},Promise.resolve(null),{unknown:true,blocked:false},
   {...valid,distance:8.01},{...valid,distance:.1},{...valid,distance:NaN},
   {...valid,blocked:0},{...valid,object:''},{...valid,unknown:true}])
   assert.throws(()=>examine(()=>hit),/Invalid hit/)
})
