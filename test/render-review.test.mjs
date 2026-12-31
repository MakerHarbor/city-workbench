import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync,existsSync,rmdirSync,readdirSync} from 'node:fs'
import {join} from 'node:path'
import os,{tmpdir} from 'node:os'
import {runInNewContext} from 'node:vm'
import {fixedFrameKey,digestReview,assertFrameState,singleChange,referenceCache,
        reviewReport,probeTools,budgetSummary,withReviewBudget,describeWebGL,initSeed} from '../lib/render-review.mjs'

const spec=()=>({code:digestReview('program'),assets:digestReview('model'),renderer:'Device A',engine:'local 1',
 camera:{position:[3,1,0],lens:41},seed:84,width:2,height:1,frame:16,fps:24,exposure:.91,clock:16/24,
 trafficTime:4.5,settings:{samples:4,tone:'sRGB',light:2.3}})
test('canonical frame identity includes camera, program, device, time and all controls',()=>{
 const base=spec(),id=fixedFrameKey(base)
 assert.equal(id,fixedFrameKey(Object.fromEntries(Object.entries(base).reverse())))
 for(const key of Object.keys(base)){
   const s=spec();delete s[key];assert.throws(()=>fixedFrameKey(s))
   const c=spec()
   if(key==='code'||key==='assets')c[key]=digestReview(key)
   else if(typeof c[key]==='number')c[key]++
   else if(typeof c[key]==='string')c[key]+='b'
   else c[key].extra=1
   assert.notEqual(id,fixedFrameKey(c),key)
 }
 for(const v of [NaN,Infinity,undefined,1n,new Set(),()=>{},new Array(2)]){
   assert.throws(()=>fixedFrameKey({...base,bad:v}))
 }
 const loop={};loop.self=loop
 assert.throws(()=>digestReview(loop))
})

test('frame identity rejects hidden, computed and silently discarded controls',()=>{
 let reads=0
 const getter=Object.defineProperty(spec(),'width',{enumerable:true,get(){reads++;return 1}})
 for(const input of [
   getter,Object.defineProperty(spec(),'width',{enumerable:false}),
   {...spec(),code:[spec().code]},{...spec(),camera:[1]},
   {...spec(),settings:{axis:Object.assign([1,2,3],{offset:8})}},
   {...spec(),[Symbol('gain')]:7}
 ])assert.throws(()=>fixedFrameKey(input))
 assert.equal(reads,0)
})

test('references are lossless, isolated, bounded and cannot self-overwrite',()=>{
 const a=spec(),b={...a,frame:19},c={...a,frame:77},bytes=Buffer.from([1,2,3,4,5,6])
 const cache=referenceCache(12)
 assert.equal(cache.get(a),null)
 cache.put(a,bytes);bytes[0]=7
 assert.equal(cache.get(a)[0],1)
 const copy=cache.get(a);copy[1]=99
 assert.equal(copy.buffer.byteLength,copy.length)
 assert.notEqual(copy.buffer,cache.get(a).buffer)
 assert.equal(cache.get(a)[1],2)
 assert.throws(()=>cache.put(a,bytes),/Conflicting/)
 assert.throws(()=>cache.put(b,Buffer.alloc(7)),/pixel count/)
 cache.put(b,bytes);cache.get(a);cache.put(c,bytes)
 assert.equal(cache.get(b),null)
 assert.equal(cache.get(a)[0],1)
 assert.equal(cache.stats().entries,2)
 cache.clear()
 assert.equal(cache.stats().bytes,0)
})

test('eviction releases pixels but keeps a reference fixed until the next session',()=>{
 const a=spec(),b={...a,frame:19},cache=referenceCache(8)
 const rgba=Buffer.from([1,2,3,255,4,5,6,255]),rgb=Buffer.from([1,2,3,4,5,6])
 for(const channel of [3,7]){
   const translucent=Buffer.from(rgba);translucent[channel]=254
   assert.throws(()=>cache.put(a,translucent),/opaque/)
 }
 const first=cache.put(a,rgba)
 cache.put(b,rgb)
 assert.equal(cache.get(a),null)
 assert.throws(()=>cache.put(a,rgb),/Conflicting/)
 assert.deepEqual(cache.get(b),rgb)
 assert.equal(cache.put(a,rgba),first)
 assert.deepEqual(cache.get(a),rgba)
 cache.clear()
 cache.put(a,rgb)
 assert.deepEqual(cache.get(a),rgb)
})

test('an intentional perturbation has one named variable and a declared control',()=>{
 const a=spec(),b=spec()
 b.settings.light=1.1
 assert.deepEqual(singleChange(a,b,'settings.light'),{path:'settings.light',before:2.3,after:1.1})
 assert.throws(()=>singleChange(a,b,'exposure'))
 assert.throws(()=>singleChange(a,a,'settings.light'))
 b.camera.position[2]=.1
 assert.throws(()=>singleChange(a,b,'settings.light'))
 delete b.camera
 assert.throws(()=>singleChange(a,b,'settings.light'))
})

test('a declared edit cannot move pinned state, swap subtrees or coerce types',()=>{
 const a=spec()
 for(const [key,value,path] of [['seed',0,'seed'],['clock',0,'clock'],['trafficTime',0,'trafficTime'],
   ['camera',{...a.camera,lens:65},'camera.lens'],['code',digestReview('new'),'code']]){
   assert.throws(()=>singleChange(a,{...a,[key]:value},path))
 }
 for(const v of ['2',null,[2],{},NaN]){
   const b=spec();b.settings.light=v
   assert.throws(()=>singleChange(a,b,'settings.light'))
 }
 assert.throws(()=>singleChange({settings:{x:{a:1,b:2}}},{settings:{x:[1,2]}},'settings.x'))
 assert.throws(()=>singleChange({settings:[1]},{settings:[2]},'settings.0'))
 assert.throws(()=>singleChange({settings:{'a.b':1}},{settings:{'a.b':2}},'settings.a.b'))
 for(const [old,next] of [[false,true],['low','high'],[.5,.7]]){
   const before={settings:{control:[old]}},after={settings:{control:[next]}}
   const edit=singleChange(before,after,'settings.control.0')
   after.settings.control[0]=old
   assert.deepEqual(edit,{path:'settings.control.0',before:old,after:next})
 }
})

test('pose tolerance preserves categorical state and never accepts nonfinite values',()=>{
 const a=spec(),b=spec();b.camera.position[0]+=1e-9
 assert.equal(assertFrameState(a,b).ok,true)
 b.camera.lens=44;b.settings.tone='linear'
 assert.deepEqual(assertFrameState(a,b).different,['camera.lens','settings.tone'])
 assert.throws(()=>assertFrameState(a,{focal:NaN}))
})

test('failure retains a local frame window and honest coverage',()=>{
 const r={subject:'walk',expected:'No jump',protectedScope:['door'],metrics:{frames:7},uncovered:['sound']}
 assert.equal(reviewReport(r).ok,true)
 const fail={frame:3,object:'door',rule:'projection',before:2,after:4,range:[2,4]}
 assert.equal(reviewReport({...r,firstFailure:fail}).ok,false)
 assert.throws(()=>reviewReport({...r,firstFailure:{...fail,range:[4,5]}}))
 assert.throws(()=>reviewReport({...r,firstFailure:{}}))
 assert.throws(()=>reviewReport({...r,metrics:{angle:Infinity}}))
 assert.deepEqual(reviewReport(r).uncovered,['sound'])
})

test('failure context accepts boundaries, adjacent snapshots and same-frame comparisons',()=>{
 const r={subject:'walk',expected:'No jump',protectedScope:['door'],metrics:{frames:7}}
 const fail={frame:3,object:'door',rule:'projection',before:2,after:4,range:[2,4]}
 const report=change=>reviewReport({...r,firstFailure:{...fail,...change}})
 assert.equal(report({frame:0,range:[0,1],before:null,after:1}).ok,false)
 assert.equal(report({frame:6,range:[5,6],before:{frame:5,x:2},after:null}).ok,false)
 assert.equal(report({before:{frame:2,x:1},after:{frame:4,x:3}}).ok,false)
 const before={frame:3,path:'direct',x:1},after={frame:3,path:'replay',x:5}
 const copy=report({range:[3,3],before,after})
 before.x=0
 assert.equal(copy.firstFailure.before.x,1)
 assert.equal(reviewReport({...r,metrics:{frames:1},firstFailure:{...fail,range:[3,3],before:null,after:null}}).ok,false)
 for(const invalid of [{before:0},{after:3},{before:null},{after:null},{before:{}},{after:[]},
   {before:{frame:1,x:2}},{before,after:4},{object:[]},{rule:' '},{object:{}},{rule:[]},
   {before:null,after:null,range:[3,3]}])assert.throws(()=>report(invalid))
 for(const bad of [{firstFailure:false},{firstFailure:0},{firstFailure:''},{protectedScope:[null]},
   {protectedScope:[' ']},{metrics:'ok'},{metrics:[1]}])assert.throws(()=>reviewReport({...r,...bad}))
})

test('review enters an existing render slot, releases on failure and keeps no frames',async()=>{
 const workDir=mkdtempSync(join(tmpdir(),'cw-review-'))
 const options={workDir,width:16,height:16,frames:3,reserveBytes:0}
 try{
   await assert.rejects(withReviewBudget(options,async b=>{
     assert.ok(existsSync(join(workDir,'.city-render.lock')))
     assert.ok(b.fits&&b.estimatedWorkingBytes>0)
     throw Error('intentional')
   }),/intentional/)
   assert.deepEqual(readdirSync(workDir),[])
   assert.equal(await withReviewBudget(options,()=>7),7)
   let queued
   await withReviewBudget(options,()=>{
     const pending={...options}
     queued=withReviewBudget(pending,b=>b.requiredBytes,{timeoutMs:3000,pollMs:5})
     pending.frames=0;pending.workDir=join(workDir,'other')
   })
   assert.equal(await queued,16*16*4*(3+1))
   assert.deepEqual(readdirSync(workDir),[])
 }finally{rmdirSync(workDir)}
})

test('RAM pressure is independent of disk capacity and only a total RAM shortfall blocks work',async t=>{
 const workDir=mkdtempSync(join(tmpdir(),'cw-review-'))
 const spec={workDir,width:16,height:16,frames:1,reserveBytes:0}
 try{
   const {estimatedWorkingBytes:need}=budgetSummary(spec)
   let total=need,free=need,started=0
   t.mock.method(os,'totalmem',()=>total)
   t.mock.method(os,'freemem',()=>free)
   assert.equal(budgetSummary(spec).memoryWarning,null)
   free--
   const observed=await withReviewBudget(spec,b=>{started++;return b})
   assert.equal(observed.memoryWarning,'exceeds-free-ram')
   assert.equal(observed.recommendedHeavyJobs,1)
   assert.equal(observed.fits,true)
   total--
   const blocked=budgetSummary(spec)
   assert.equal(blocked.memoryWarning,'exceeds-total-ram')
   assert.equal(blocked.recommendedHeavyJobs,0)
   assert.equal(blocked.fits,true)
   await assert.rejects(withReviewBudget(spec,()=>{started++}),{code:'ERR_RENDER_MEMORY'})
   assert.equal(started,1)
   assert.deepEqual(readdirSync(workDir),[])
 }finally{rmdirSync(workDir)}
})

test('tool probe reports missing tools without paths, software GPU is explicit',()=>{
 const result=probeTools({python:'missing-cw-py-exe',ffmpeg:'missing-cw-ffmpeg-exe'})
 assert.deepEqual(result,{node:process.versions.node,python:null,ffmpeg:null})
 assert.throws(()=>describeWebGL(null))
 const mock={getExtension:()=>null,getParameter:()=> 'ANGLE (SwiftShader)',isContextLost:()=>false}
 assert.equal(describeWebGL(mock).software,true)
 assert.equal(describeWebGL(mock).unmasked,false)
 mock.getParameter=()=> 'WebKit WebGL'
 assert.equal(describeWebGL(mock).software,null)
 mock.getExtension=()=>({UNMASKED_RENDERER_WEBGL:1,UNMASKED_VENDOR_WEBGL:2})
 mock.getParameter=id=>id===1?'ANGLE (Device A)':0
 assert.equal(describeWebGL(mock).software,false)
 assert.equal(describeWebGL(mock).unmasked,true)
})

test('a debug extension alone cannot turn a masked or software renderer into a hardware pass',()=>{
 const inspect=runInNewContext('('+describeWebGL.toString()+')')
 const describe=label=>inspect({isContextLost:()=>false,
   getExtension:()=>({UNMASKED_RENDERER_WEBGL:1,UNMASKED_VENDOR_WEBGL:2}),
   getParameter:id=>id===1?label:0})
 for(const label of ['Apple Software Renderer','lavapipe (Mesa)','ANGLE (Microsoft Basic Render Driver)',
   'Mesa/X.org llvmpipe','Google SwiftShader','D3D11 WARP','GDI Generic','Mesa swrast'])
   assert.equal(describe(label).software,true,label)
 for(const label of [null,undefined,' ','Unknown','WebKit WebGL','WebGL 2.0','ANGLE','N/A',
   'ANGLE (Unknown, Unknown, D3D11)','Masked GPU','[REDACTED]','Generic Renderer']){
   assert.equal(describe(label).software,null,label)
   assert.equal(describe(label).unmasked,false,label)
 }
 for(const label of ['ANGLE (Apple, ANGLE Metal Renderer: Apple M2, Unspecified Version)',
   'ANGLE (AMD, Radeon RX, D3D11)','Mali-G78']){
   assert.equal(describe(label).software,false)
   assert.equal(describe(label).unmasked,true)
 }
})

test('random stream can be reset inside an isolated page without changing Node',()=>{
 const original=Math.random
 const run=seed=>runInNewContext('('+initSeed.toString()+')('+seed+'); [Math.random(), Math.random()].join(",")')
 assert.equal(run(0),run(0))
 assert.notEqual(run(3),run(8))
 assert.equal(Math.random,original)
})
