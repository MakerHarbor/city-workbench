import test from 'node:test'
import assert from 'node:assert/strict'
import {profileFromPhoto,compareProfiles,meshSections} from '../lib/profile-photo.mjs'

function raster(channels=3,gap=false){
 const width=220,height=340,data=new Uint8ClampedArray(width*height*channels)
 const guides=[[10,86,134],[330,40,180]]
 for(let y=0;y<height;y++){
   const half=20+(y-10)*.16
   for(let x=0;x<width;x++){
     const i=(y*width+x)*channels
     const outside=Math.abs(x-110)>half
     const color=gap&&Math.abs(y-170)<20?[85,85,85]:outside?[110,178,238]:
        (x%13===0&&Math.abs(x-110)<half-7?[245,245,245]:[44,52,56])
     data.set(color,i)
     if(channels===4)data[i+3]=255
   }
 }
 return {data,width,height,channels,guides,fractions:[.05,.25,.5,.75,.95],symmetric:true}
}
test('two coarse guides recover a sloped silhouette amid vertical mullions',()=>{
 const input=raster()
 const a=profileFromPhoto(input)
 assert.equal(a.widthBaseline,'max')
 assert.equal(a.profile.length,5)
 assert.ok(a.coverage>.99)
 for(const s of a.sections){
   const expected=40+320*(1-s.fraction)*.32
   assert.ok(Math.abs(s.widthPx-expected)<=4)
   assert.equal(s.support,1)
 }
 assert.deepEqual(profileFromPhoto(raster(4)),a)
 assert.deepEqual(profileFromPhoto(input),a)
})
test('a low-contrast band yields an explicit gap, never a fabricated measurement',()=>{
 const a=profileFromPhoto({...raster(3,true),symmetric:false})
 assert.equal(a.sections[2].widthPx,null)
 assert.equal(a.sections[2].support,0)
 assert.equal(a.profile.length,4)
 assert.ok(a.coverage<.95)
 assert.throws(()=>profileFromPhoto({...raster(3,true),minimumCoverage:.95}),/contrast/)
})
test('blank image does not inherit the guide shape',()=>{
 const a=raster()
 a.data.fill(128)
 assert.throws(()=>profileFromPhoto(a),/contrast/)
})
test('rejects malformed input and discontinuous windows',()=>{
 const a=raster()
 assert.throws(()=>profileFromPhoto({...a,data:new Uint8Array(1)}),/RGB/)
 assert.throws(()=>profileFromPhoto({...a,guides:a.guides.toReversed()}),/guides/)
 assert.throws(()=>profileFromPhoto({...a,guides:[[3,8,22],[4,160,182],[315,165,180]]}),/continuous/)
 assert.throws(()=>profileFromPhoto({...a,fractions:[.7,.6]}),/fractions/)
 assert.throws(()=>profileFromPhoto({...a,search:0}),/settings/)
})
test('profile comparisons interpolate only overlapping sections and preserve sign',()=>{
 const r=compareProfiles([[.2,1],[.6,.6],[.8,.2]],[[0,1],[.4,.9],[.7,.3],[.9,.1]])
 assert.equal(r.count,2)
 assert.deepEqual(r.values.map(v=>v.residual),[-.1,.1])
 assert.equal(r.meanAbsolute,.1)
 assert.equal(r.maxAbsolute,.1)
 assert.throws(()=>compareProfiles([[0,1],[.1,.8]],[[.6,.5],[.8,.2]]),/no comparable/)
 assert.throws(()=>compareProfiles([[.6,1],[.1,.8]],[[.6,.5],[.8,.2]]),/increasing/)
})
const frame={matrix:[1,0,0,0,0,1,0,0,0,0,1,0,0,0,0,1],width:200,height:100,
  meshes:[{positions:Float32Array.of(-.5,-.5,0, .5,-.5,0, 0,.5,0),indices:Uint16Array.of(0,1,2)}]}
test('mesh scanline envelope gives exact width, tangent, base and missing rows in caller order',()=>{
 const r=meshSections({...frame,rows:[50,25,75,3,50]})
 assert.deepEqual(r.map(t=>t.widthPx),[50,0,100,null,50])
 assert.equal(r[0].leftPx,75)
 assert.equal(r[0].rightPx,125)
 assert.equal(r[0].clipped,false)
})
test('envelope spans disjoint meshes and flags offscreen edges',()=>{
 const other={positions:[.5,-.5,0, 1.5,-.5,0,1.5,.5,0]}
 const [r]=meshSections({...frame,meshes:[...frame.meshes,other],rows:[50]})
 assert.deepEqual(r,{y:50,leftPx:75,rightPx:250,widthPx:175,clipped:true})
})
test('incompatible indices, invalid rows and depth clipping fail closed',()=>{
 assert.throws(()=>meshSections({...frame,rows:[-1]}),/rows/)
 assert.throws(()=>meshSections({...frame,rows:[4],meshes:[{...frame.meshes[0],indices:[0,1,3]}]}),/triangles/)
 const matrix=frame.matrix.slice()
 matrix[14]=3
 assert.throws(()=>meshSections({...frame,matrix,rows:[45]}),/camera depth/)
})
