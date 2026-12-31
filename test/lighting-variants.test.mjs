import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync,rmdirSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {lightingVariants} from '../lib/lighting-variants.mjs'
import {withRenderSlot} from '../lib/render-budget.mjs'
import {reviewReport} from '../lib/render-review.mjs'

// Exercise the same standalone function that the caller passes to the page.
const run=Function('return ('+lightingVariants.toString()+')')()
const names=['sun','environment','interior','reflection']
function fixture(channels=4,bottomUp=true){
  const original={camera:{eye:[1,2,3],fov:60},exposure:1,clock:17,trafficTime:4.8,seed:84}
  const live=structuredClone(original),calls=[]
  const light={sun:2,rim:1,environment:1.25,reflection:.85}
  const texture={},sampler={value:texture}
  const interior={
    get enabled(){return sampler.value===texture},
    set enabled(enable){sampler.value=enable?texture:null}
  }
  const controls={
    sun:{targets:[[light,'sun'],[light,'rim']],roi:[0,0,1,1]},
    environment:{targets:[[light,'environment']],roi:[1,0,2,1]},
    interior:{targets:[[interior,'enabled',false]],roi:[0,1,1,2]},
    reflection:{targets:[[light,'reflection']],roi:[1,1,2,2]}
  }
  const pixels=Buffer.alloc(4*channels)
  const active=()=>[light.sun&&light.rim,light.environment,interior.enabled,light.reflection].map(Boolean)
  function capture(){
    calls.push(active())
    for(const [j,on] of active().entries()){
      const index=(bottomUp?j^2:j)*channels
      pixels.set(on?[110,110,100]:[100-j,95,95],index)
      if(channels===4)pixels[index+3]=calls.length
    }
    return pixels
  }
  const spec={state:()=>live,capture,controls,width:2,height:2,view:'fixed',frame:42,bottomUp}
  const clean=()=>{
    assert.deepEqual(live,original)
    assert.deepEqual(light,{sun:2,rim:1,environment:1.25,reflection:.85})
    assert.equal(sampler.value,texture)
  }
  return {spec,controls,live,light,calls,capture,clean,pixels}
}
function rejected(result,rule){
  const {firstFailure,metrics,uncovered}=result
  assert.equal(result.ok,false)
  assert.ok(firstFailure)
  if(rule)assert.equal(firstFailure.rule,rule)
  assert.equal(reviewReport({subject:'lights',expected:'one effect',protectedScope:['camera'],
    firstFailure,metrics,uncovered}).ok,false)
}

test('four isolated changes inside one render slot, one reusable framebuffer, no leaking texture',async()=>{
  const dir=mkdtempSync(join(tmpdir(),'cw-light-test-'))
  try{
    for(const [n,bottomUp] of [[3,false],[4,true]]){
      const f=fixture(n,bottomUp)
      const report=await withRenderSlot(dir,()=>run(f.spec))
      f.clean()
      assert.equal(report.ok,true)
      assert.equal(report.firstFailure,null)
      assert.deepEqual(report.uncovered,[])
      const m=report.metrics
      assert.equal(m.viewRestored,true)
      assert.equal(m.frames,9)
      assert.equal(m.samples,4)
      assert.deepEqual(m.tests.map(t=>t.object),names)
      assert.deepEqual(m.tests.map(t=>t.targets),[2,1,1,1])
      assert.deepEqual(f.calls,Array.from({length:9},(_,j)=>names.map((_,k)=>j!==k*2+1)))
      for(const [i,row] of m.tests.entries()){
        assert.deepEqual(row.roi,f.controls[row.object].roi)
        assert.deepEqual([row.samples,row.changed,row.different,row.fraction,row.maxAbs,row.restored],
          [1,1,1,1,15,0])
        assert.equal(row.meanAbs,(30+i)/3)
      }
    }
  }finally{rmdirSync(dir)}
})

test('empty and malformed plans, aliasing and zero samples never pass',()=>{
  for(const defect of [
    s=>delete s.controls.sun,s=>s.controls.interior.targets=[],s=>s.controls.environment.roi=[1,1,1,2],
    s=>s.controls.reflection.roi=[0,0,3,1],s=>s.controls.sun.roi=[0,.1,1,2],
    s=>s.controls.sun.minFraction=0,s=>s.controls.interior.minFraction=1.1,s=>s.width=0,
    s=>s.controls.interior.targets=s.controls.reflection.targets,
    s=>s.controls.sun.targets[0][2]=.5,s=>s.controls.environment.targets[0]=[{},'missing'],
    s=>s.controls.interior.targets[0]=[{enabled:false},'enabled',false],
    s=>s.threshold=255,s=>s.bottomUp=1,s=>s.view=' ',s=>s.frame=-1
  ]){
    const f=fixture()
    defect(f.spec)
    const result=run(f.spec)
    rejected(result)
    assert.equal(f.calls.length,0)
    assert.deepEqual(result.uncovered,names)
    f.clean()
  }
  for(const empty of [null,new Uint8Array(),new Int8Array(16),new Uint8Array(3),new Uint8Array(20)]){
    const f=fixture(),result=run({...f.spec,capture:()=>empty})
    rejected(result)
    assert.equal(result.metrics.samples,0)
    assert.deepEqual(result.uncovered,names)
    f.clean()
  }
})

test('a response outside the target or below threshold cannot stand in for measured light',()=>{
  const f=fixture()
  f.controls.sun.roi=[0,1,1,2]
  f.controls.environment.roi=[0,0,2,2]
  f.controls.environment.minFraction=.5
  const result=run(f.spec)
  rejected(result,'visible lighting response')
  assert.deepEqual(result.uncovered,['sun','environment'])
  assert.equal(result.metrics.tests[1].fraction,.25)
  assert.equal(result.metrics.tests.length,4)
  f.clean()
  const threshold=run({...fixture().spec,threshold:15})
  rejected(threshold,'visible lighting response')
  assert.deepEqual(threshold.uncovered,names)
  assert.ok(threshold.metrics.tests.every(t=>!t.changed&&t.different))
})

test('capture, setter and shape failures always restore the other controls',()=>{
  for(const mode of ['throw','override','short','setter']){
    const f=fixture()
    if(mode==='setter'){
      let rim=1
      Object.defineProperty(f.light,'rim',{get:()=>rim,set(v){rim=v;if(!v)throw Error('setter')}})
    }
    const result=run({...f.spec,capture(){
      const frame=f.capture()
      if(f.calls.length===6){
        if(mode==='throw')throw Error('readback')
        if(mode==='override')f.light.reflection=.1
        if(mode==='short')return frame.subarray(0,12)
      }
      return frame
    }})
    rejected(result)
    f.clean()
    assert.equal(result.metrics.viewRestored,true)
    assert.deepEqual(result.uncovered,mode==='setter'?names:['interior','reflection'])
    assert.ok(f.calls.at(-1).every(Boolean))
  }
})

test('pinned frame is a value snapshot and external state recovery is checked',()=>{
  for(const mutate of [s=>s.camera.eye[0]++,s=>s.camera.fov--,s=>s.exposure+=1e-8,
    s=>s.clock++,s=>s.trafficTime++,s=>s.seed++]){
    const f=fixture()
    let resets=0
    const report=run({...f.spec,capture(){
      const p=f.capture()
      if(f.calls.length===4)mutate(f.live)
      return p
    },restore(original){resets++;Object.assign(f.live,original)}})
    rejected(report,'fixed camera, exposure and clocks')
    assert.equal(resets,1)
    assert.equal(report.firstFailure.object,'environment')
    assert.equal(report.metrics.viewRestored,true)
    f.clean()
  }
  const f=fixture()
  const broken=run({...f.spec,restore(){f.live.exposure++}})
  rejected(broken,'restore lighting and frame')
  assert.equal(broken.metrics.viewRestored,false)
  assert.ok(broken.uncovered.length)
})

test('subthreshold drift outside the selected ROI invalidates a reset',()=>{
  const f=fixture()
  const result=run({...f.spec,capture(){
    const p=f.capture()
    if(f.calls.length===3)p[0]++
    return p
  }})
  rejected(result,'exact RGB restoration')
  assert.equal(result.metrics.tests[0].restored,1)
  assert.equal(result.metrics.tests.length,1)
  assert.deepEqual(result.uncovered,names)
  f.clean()
})

test('a sampler getter can fail while disabled, and the recovery draw can also fail',()=>{
  const f=fixture()
  let bound=true
  const adapter={
    get enabled(){if(!bound)throw Error('sampler unbound');return true},
    set enabled(v){bound=v}
  }
  f.controls.interior.targets=[[adapter,'enabled',false]]
  const result=run({...f.spec,capture(){
    const p=f.capture()
    if(f.calls.length===6){
      f.light.sun=0
      throw Error('unavailable recovery draw')
    }
    return p
  }})
  rejected(result,'sampler unbound')
  assert.equal(result.metrics.viewRestored,false)
  assert.equal(bound,true)
  assert.deepEqual(result.uncovered,['Frame recovery unverified.','interior','reflection'])
  f.clean()
})

test('missing and nonfinite protected values fail before a single readback',()=>{
  for(const mutate of [s=>delete s.exposure,s=>s.exposure=0,s=>s.clock=null,
    s=>s.trafficTime=NaN,s=>s.camera={},s=>s.camera.eye[1]=Infinity,s=>s.seed=undefined]){
    const f=fixture()
    mutate(f.live)
    const result=run(f.spec)
    rejected(result)
    assert.equal(f.calls.length,0)
    assert.deepEqual(result.uncovered,names)
  }
})
