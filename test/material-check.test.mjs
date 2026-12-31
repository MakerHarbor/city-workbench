import test from 'node:test'
import assert from 'node:assert/strict'
import {materialPixels,checkMaterialControl,checkMaterialCoverage} from '../lib/material-check.mjs'
import {reviewReport} from '../lib/render-review.mjs'

const width=20,height=20,roi=[2,1,6,6],shape={width,height}
const frame=()=>Buffer.alloc(width*height*3,100)
const state=value=>({camera:{eye:[4,5,6]},exposure:1,clock:8,settings:{value,light:1}})
function trial({reference=frame(),muted=frame(),recovery=frame(),negative=false}={}){
  const options={...shape,states:{before:state(1),muted:state(0),restored:state(1)}}
  const region={...shape,roi}
  const row={frame:3,object:'glass',roi,negative,wholeMin:negative?0:.025,localMin:negative?0:.5,
    original:materialPixels(reference,reference,shape),baseline:materialPixels(reference,reference,region),
    global:materialPixels(reference,muted,shape),local:materialPixels(reference,muted,region),
    restored:materialPixels(reference,recovery,shape)}
  return {options,row}
}
function paint(n,x=2,y=1,rgb=[60,80,100]){
  const b=frame()
  for(let i=0;i<n;i++)b.set(rgb,3*((y+Math.floor(i/4))*width+x+i%4))
  return b
}
const response=()=>trial({muted:paint(10)})
function check({options,row}){
  const firstFailure=checkMaterialControl(row,options)
  const report=reviewReport({subject:'reflection',expected:'isolated response',protectedScope:['camera'],
    metrics:{frames:4},firstFailure})
  assert.equal(report.ok,firstFailure===null)
  return report.firstFailure?.rule
}

test('top-left exclusive region works with bottom-up RGBA and ignores alpha',()=>{
  const a=new Uint8ClampedArray(16).fill(100)
  const b=Uint8Array.from([0,0,3,100,250,250,250,99,104,100,100,4,103,100,100,5])
  const options={width:2,height:2,bottomUp:true}
  assert.deepEqual(materialPixels(a,b,{...options,roi:[0,0,2,1]}),
    {pixels:2,changed:1,different:2,peak:4,meanMaxDelta:3.5,overexposed:0,clipped:0,black:0})
  assert.deepEqual(materialPixels(a,b,{...options,roi:[0,1,2,2]}),
    {pixels:2,changed:2,different:2,peak:150,meanMaxDelta:125,overexposed:1,clipped:0,black:1})
  b[0]=254
  assert.equal(materialPixels(a,b,options).clipped,1)
  assert.equal(materialPixels(a,a.map((v,i)=>i%4===3?0:v),options).different,0)
})

test('rejects mismatched buffers, invalid thresholds, empty and out-of-bounds regions',()=>{
  const a=frame()
  for(const b of [null,new Int8Array(a.length),Buffer.alloc(a.length-1),Array.from(a)])
    assert.throws(()=>materialPixels(a,b,shape))
  for(const input of [{width:0},{threshold:255},{threshold:NaN},{bottomUp:1},{roi:[0,0,21,20]},
    {roi:[1,1,1,20]},{roi:[-1,5,6,7]},{roi:[1,.4,3,4]},{roi:[0,,3,4]}])
    assert.throws(()=>materialPixels(a,a,{...shape,...input}))
})

test('requires both the global and the target response and preserves all inputs',()=>{
  const t=response(),copy=JSON.stringify(t)
  assert.equal(check(t),undefined)
  assert.equal(JSON.stringify(t),copy)
  assert.equal(check(trial({muted:paint(32,11,2)})),'whole-frame and local material response')
  t.row.wholeMin=.026
  assert.equal(check(t),'whole-frame and local material response')
  assert.equal(check(trial()),'whole-frame and local material response')
})

test('negative controls detect leaks anywhere, strict restoration detects even subthreshold drift',()=>{
  assert.equal(check(trial({negative:true})),undefined)
  const tint=trial({muted:frame().fill(103),negative:true})
  assert.equal(tint.row.global.changed,0)
  assert.equal(tint.row.global.different,width*height)
  assert.equal(check(tint),'independent reflection control')
  const low=frame()
  low[0]++
  assert.equal(check(trial({muted:low,negative:true})),'independent reflection control')
  assert.equal(check(trial({muted:paint(1,14),negative:true})),'independent reflection control')
  assert.equal(check(trial({negative:true,recovery:low})),'exact RGB restoration')
})

test('an empty or incomplete readback cannot satisfy a declared multi-view plan',()=>{
  const expected=Array.from({length:15},(_,i)=>{
    const frame=i%9,negative=i===2||i===9
    return {frame,view:'view '+frame,object:'control '+i,negative,roi,
      wholeMin:negative?0:.1,localMin:negative?0:.3}
  })
  const plan={width:640,height:360,expected}
  const sample=()=>({frames:9,width:640,height:360,threshold:3,viewRestored:true,restoredPixels:3456000,
    tests:structuredClone(expected).map(row=>({...row,restored:0}))})
  assert.equal(checkMaterialCoverage(sample(),plan),null)
  assert.throws(()=>checkMaterialCoverage(sample(),{...plan,expected:[]}))
  for(const change of [m=>{m.frames=0;m.tests=[]},m=>m.frames--,m=>m.tests.pop(),m=>m.tests.push(m.tests[0]),
    m=>m.width++,m=>m.height--,m=>m.threshold++,m=>m.restoredPixels--,m=>m.viewRestored=false,
    m=>delete m.viewRestored,m=>m.tests[9]=m.tests[0],m=>m.tests[2].negative=false,m=>m.tests[1].restored++,
    m=>m.tests[0].view='elsewhere',m=>m.tests[1].roi=[0,0,1,1],m=>m.tests[3].localMin=.01]){
    const metrics=sample()
    change(metrics)
    const firstFailure=checkMaterialCoverage(metrics,plan)
    const report=reviewReport({subject:'reflection',expected:'complete plan',protectedScope:['camera'],
      metrics,firstFailure})
    assert.equal(report.ok,false,String(change))
  }
})

test('detects clipped or black local pixels hidden by otherwise safe full-frame exposure',()=>{
  const reference=paint(10,12,7,[250,250,250])
  assert.equal(check(trial({reference,recovery:reference,muted:paint(12)})),'baseline exposure')
  for(const [n,rgb] of [[2,[250,250,250]],[3,[254,60,70]],[7,[3,1,0]]]){
    const pixels=paint(n,2,1,rgb)
    assert.equal(check(trial({muted:pixels})),'display clipping')
    assert.equal(check(trial({reference:pixels,recovery:pixels,muted:paint(12)})),'display clipping')
  }
})

test('binds the edit to the measured scalar and checks all other state and the reset',()=>{
  for(const mutate of [s=>s.exposure+=.0001,s=>s.camera.eye[1]++,s=>s.clock++,
    s=>s.settings.light++,s=>s.settings.value=1,s=>s.settings.value=null]){
    const t=response()
    mutate(t.options.states.muted)
    assert.equal(check(t),'fixed camera, exposure, light and traffic')
  }
  const t=response()
  t.options.states.restored.settings.value=.99999999
  assert.equal(check(t),'restore original frame state')
})

test('a named texture control can change while the exposure stays pinned',()=>{
  const t=response()
  t.options.path='settings.texture'
  for(const [key,s] of Object.entries(t.options.states))
    s.settings={texture:key==='muted'?'':'probe',gain:1}
  assert.equal(check(t),undefined)
  t.options.states.muted.exposure=1.1
  const failure=checkMaterialControl(t.row,t.options)
  assert.deepEqual(failure.after.different,['exposure','settings.texture'])
})

test('malformed count summaries and invalid acceptance thresholds cannot pass',()=>{
  for(const mutate of [r=>r.local.changed++,r=>r.local.pixels--,r=>r.restored.pixels=20,
    r=>r.global.meanMaxDelta=NaN,r=>r.global.changed=Infinity,r=>r.restored.different=undefined,
    r=>r.local.black=-1,r=>r.baseline.clipped=1,r=>r.global.peak=3,r=>r.restored.black=1,
    r=>r.local.meanMaxDelta=0,r=>r.restored.overexposed=1]){
    const t=response()
    mutate(t.row)
    assert.equal(check(t),'consistent pixel counts')
  }
  for(const fields of [{wholeMin:0},{negative:true},{localMin:NaN},{wholeMin:2},{roi:[1,1,20,25]}]){
    const t=response()
    Object.assign(t.row,fields)
    assert.throws(()=>check(t))
  }
})
