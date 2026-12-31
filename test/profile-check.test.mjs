import test from 'node:test'
import assert from 'node:assert/strict'
import * as T from '../vendor/dusk-three.mjs'
import {structureGlb} from '../lib/structure-glb.mjs'
import {checkProfile,profileCamera} from '../lib/profile-check.mjs'

const owner='test/alpha'
const matrix=[1,0,0,0,0,1,0,0,0,0,1,0,0,0,0,1]
const rect=(w,tag)=>({positions:[-w,-.75,0,w,-.75,0,w,.75,0,-w,.75,0],indices:[0,1,2,2,3,0],owner:tag})
const base={width:200,height:100,matrix,
 observations:[{y:55,widthPx:114,nominalHeightFraction:.4},{y:36,widthPx:90},{y:40,widthPx:110}],
 before:{meshes:[rect(.5)]},after:{meshes:[rect(.6)]}}
const encode=a=>Buffer.from(a.buffer).toString('base64')
function glb(...rectangles){
 const meshes=rectangles.map(({owner,positions,indices})=>({
   owner,name:'outside',positions:encode(Float32Array.from(positions)),index:encode(Uint32Array.from(indices)),
   base:[1,1,1],light:[0,0,0],power:0,roughness:.4,metalness:.2
 }))
 return structureGlb({format:1,meshes})
}
test('signed residuals, absolute error changes and unchanged rows preserve caller order',()=>{
 const result=checkProfile(base)
 assert.deepEqual([result.observed,result.improved,result.regressed,result.unchanged],[3,1,1,1])
 assert.deepEqual(result.before.values.map(v=>v.residualPx),[-14,10,-10])
 assert.deepEqual(result.after.values.map(v=>v.residualPx),[6,30,10])
 assert.deepEqual(result.rows.map(v=>v.changeAbsolutePx),[-8,20,0])
 assert.deepEqual(result.rows.map(v=>v.status),['improved','regressed','unchanged'])
 assert.equal(result.before.values[0].nominalHeightFraction,.4)
 assert.equal(result.before.maxAbsolutePx,14)
 assert.equal(result.after.maxAbsolutePx,30)
 assert.equal(result.changeMeanAbsolutePx,4)
 assert.ok(result.improvementFraction<0)
})
test('tolerance changes row labels only and a perfect baseline has no relative gain',()=>{
 const exact=checkProfile({...base,observations:[{y:50,widthPx:100}]})
 assert.equal(exact.improvementFraction,null)
 const r=checkProfile({...base,tolerancePx:8})
 assert.deepEqual([r.improved,r.regressed,r.unchanged],[0,1,2])
 assert.deepEqual(r.after,checkProfile(base).after)
})
test('multi-owner GLBs match raw indexed meshes including a distracting larger structure',()=>{
 const before=glb(rect(.95,'other'),rect(.5,owner))
 const after=glb(rect(.625,owner),rect(.99,'other'))
 const raw=checkProfile({...base,owner,after:[rect(.625)]})
 assert.deepEqual(checkProfile({...base,owner,before,after}),raw)
 const padded=Buffer.concat([Buffer.alloc(1),before])
 assert.deepEqual(checkProfile({...base,owner,before:padded.subarray(1),after}),raw)
 assert.deepEqual(checkProfile({...base,owner,before:[rect(.5,owner),rect(.95,'other')],after}),raw)
 assert.throws(()=>checkProfile({...base,before,after}),/owner/)
 assert.throws(()=>checkProfile({...base,owner:'missing',before,after}),/owner/)
})
test('single-root GLBs infer their owner and reject inconsistent models',()=>{
 const before=glb(rect(.5,owner))
 assert.equal(checkProfile({...base,before,after:before}).owner,owner)
 assert.throws(()=>checkProfile({...base,before,after:glb(rect(.5,'other'))}),/Mismatched/)
 assert.throws(()=>checkProfile({...base,before:before.subarray(4)}),/GLB/)
})
test('unsupported GLB transforms and corrupt accessor counts cannot silently change the outline',()=>{
 const source=glb(rect(.5,owner))
 function alter(change){
   const end=20+source.readUInt32LE(12),doc=JSON.parse(source.toString('utf8',20,end))
   change(doc)
   const json=Buffer.from(JSON.stringify(doc)),pad=(-json.length)&3
   const out=Buffer.concat([source.subarray(0,20),json,Buffer.alloc(pad,32),source.subarray(end)])
   out.writeUInt32LE(out.length,8)
   out.writeUInt32LE(json.length+pad,12)
   return out
 }
 for(const change of [
   d=>d.nodes[0].translation=[1,0,0],
   d=>d.accessors[0].count++,
   d=>d.bufferViews[0].byteOffset=d.buffers[0].byteLength,
   d=>d.nodes[0].children.push(d.nodes[0].children[0])
 ])assert.throws(()=>checkProfile({...base,before:alter(change)}),/GLB/)
})
test('missing or clipped rows fail the complete comparison without selecting a better subset',()=>{
 assert.throws(()=>checkProfile({...base,after:[rect(1.1)]}),/Unobservable after/)
 assert.throws(()=>checkProfile({...base,observations:[...base.observations,{y:2,widthPx:100}]}),/Unobservable before/)
 for(const observations of [[],[{y:0,widthPx:null}],[{y:20,widthPx:201}],base.observations.concat(base.observations[0])]){
    assert.throws(()=>checkProfile({...base,observations}),/observations|Duplicate/)
 }
 assert.throws(()=>checkProfile({...base,tolerancePx:-1}),/tolerance/)
})
test('a tilted side-view camera matches independent Three.js projection at multiple elevations',()=>{
 const width=1024,height=768,eye=[200,25,-150],tip=[28,96,40],near=.5,far=2000,focalPx=1200,tipRow=50
 const camera=profileCamera({width,height,eye,tip,near,far,focalPx,tipRow})
 const view=new T.PerspectiveCamera(360/Math.PI*Math.atan(height/(2*focalPx)),width/height,near,far)
 view.position.set(...eye)
 view.lookAt(tip[0],eye[1]+camera.distance*Math.tan(camera.tilt),tip[2])
 view.updateMatrixWorld()
 const direct=new T.Matrix4().multiplyMatrices(view.projectionMatrix,view.matrixWorldInverse)
 direct.elements.forEach((v,i)=>assert.ok(Math.abs(v-camera.matrix[i])<1e-9))
 assert.ok(Math.abs(camera.row(tip[1])-tipRow)<1e-8)
 for(const y of [0,20,60,90]){
   const v=new T.Vector3(tip[0],y,tip[2]).project(view)
   assert.ok(Math.abs(camera.row(y)-(1-v.y)*height/2)<1e-8)
 }
})
test('degenerate poses, bad intrinsics and out-of-depth tips reject early',()=>{
 const config={width:320,height:180,eye:[0,4,100],tip:[0,80,0],tipRow:4,focalPx:210}
 for(const opts of [{eye:[0,40,0]},{focalPx:0},{tipRow:180},{far:10}]){
   assert.throws(()=>profileCamera({...config,...opts}),/camera|side view/)
 }
})
