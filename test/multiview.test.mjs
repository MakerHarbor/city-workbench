import test from 'node:test'
import assert from 'node:assert/strict'
import * as T from '../vendor/dusk-three.mjs'
import {axisCamera,checkMultiview,appearanceBands} from '../lib/multiview.mjs'
const width=640,height=480,focalPx=620
const eye=[80,13,112],tip=[0,92,0],base=[0,0,0]
const v=new T.PerspectiveCamera(Math.atan(height/(2*focalPx))*360/Math.PI,width/height,.1,32000)
v.position.set(...eye)
v.lookAt(10,58,-35)
v.rotateZ(.105)
v.updateMatrixWorld()
const point=p=>{const q=new T.Vector3(...p).project(v);return [(q.x+1)*width/2,(1-q.y)*height/2]}
const tipPx=point(tip),basePx=point(base)
const camera={eye,tip,base,width,height,focalPx,tipPx,basePx}
test('off-axis calibration recovers a rolled Three.js camera from independent eye, focal length and axis',()=>{
 const result=axisCamera(camera),expected=new T.Matrix4().multiplyMatrices(v.projectionMatrix,v.matrixWorldInverse)
 assert.equal(result.baseResidualPx,0)
 assert.equal(result.baseUsedForScale,false)
 result.matrix.forEach((x,i)=>assert.ok(Math.abs(expected.elements[i]-x)<1e-8))
})
test('a pinhole keeps its own scale when the marked line is extended',()=>{
 const extended=basePx.map((x,i)=>x+.1*(x-tipPx[i]))
 const corrected=axisCamera({...camera,basePx:extended}),r=axisCamera(camera)
 assert.ok(corrected.baseResidualPx>10)
 corrected.matrix.forEach((x,i)=>assert.ok(Math.abs(r.matrix[i]-x)<1e-8))
})
test('rectified calibration uses only known height for scale',()=>{
 const v=axisCamera({...camera,mode:'rectified'})
 assert.equal(v.baseUsedForScale,true)
 assert.equal(v.baseResidualPx,0)
 assert.ok(Math.hypot(...v.projectedTip.map((p,i)=>p-tipPx[i]))<1e-8)
})
test('invalid or degenerate calibration inputs reject early',()=>{
 for(const x of [{base:tip},{tipPx:basePx},{eye:tip},{focalPx:0},{mode:'fitted'},{near:2000}]){
   assert.throws(()=>axisCamera({...camera,...x}))
 }
})
const matrix=[1,0,0,0,0,1,0,0,0,0,1,0,0,0,0,1]
const rect=w=>[{positions:[-w,-.75,0,w,-.75,0,w,.75,0,-w,.75,0],indices:[0,1,2,2,3,0]}]
const before=rect(.5),after=rect(.6)
const view=(id,n,w,role='holdout')=>({id,role,width:200,height:100,matrix,observations:Array.from({length:n},(_,i)=>({y:35+i,widthPx:w}))})
const views=[view('one',1,100),view('two',5,120),view('reg',2,105,'regression')]
test('holdouts get equal view weight and regressions stay separate',()=>{
 const r=checkMultiview({before,after,views})
 assert.deepEqual(r.summary.holdout,{views:2,observed:6,improved:5,regressed:1,unchanged:0,beforePx:10,afterPx:10})
 assert.deepEqual(r.summary.regression,{views:1,observed:2,improved:0,regressed:2,unchanged:0,beforePx:5,afterPx:15})
 assert.equal(checkMultiview({before,after,views:views.slice(-1)}).summary.holdout.afterPx,null)
})
test('duplicate IDs, overlapping source digests and missing source data with training hashes are rejected',()=>{
 const h='a'.repeat(64)
 assert.throws(()=>checkMultiview({before,after,views:[views[0],views[0]]}),/IDs/)
 assert.throws(()=>checkMultiview({before,after,views:views.map(v=>({...v,sourceSha256:h}))}),/source/)
 assert.throws(()=>checkMultiview({before,after,trainingHashes:[h],views:[{...views[0],sourceSha256:h.toUpperCase()}]}),/source/)
 assert.throws(()=>checkMultiview({before,after,trainingHashes:[h],views}),/source/)
 assert.throws(()=>checkMultiview({before,after,views:[{...views[0],role:'training'}]}),/roles/)
})
test('one clipped result cannot be silently discarded to improve a batch',()=>{
 assert.throws(()=>checkMultiview({before,after:rect(1.1),views}),/Unobservable/)
})
test('appearance statistics omit border pixels and read RGBA channels',()=>{
 const data=new Uint8Array(20*3*4)
 for(let x=0;x<20;x++)data.set(x<2||x>=18?[255,255,255,255]:[64,64,64,255],(20+x)*4)
 const result=appearanceBands({width:20,height:3,data,channels:4,sections:[{y:1,leftPx:0,rightPx:19}]})
 assert.deepEqual(result,{pixels:16,meanRGB:[64,64,64],lumaP10:64,lumaP50:64,lumaP90:64})
 assert.throws(()=>appearanceBands({width:20,height:3,data,channels:4,sections:[{y:5,leftPx:0,rightPx:19}]}))
})
