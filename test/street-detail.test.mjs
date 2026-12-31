import test from 'node:test'
import assert from 'node:assert/strict'
import * as T from '../vendor/dusk-three.mjs'
import {buildDistrictBuildings} from '../renderer/district-buildings.mjs'

const lot=(id,n=0)=>[78,[[0,n],[40,n],[40,n+30],[0,n+30]],null,id,{}]
const setup=(context=[lot('a')],budget=4500)=>buildDistrictBuildings({T,stage:{
 context,priority:context.map(([,,,id])=>({id,modelBudget:budget,renderBudget:4}))
}})
function eye(z,fov=90){
 const cam=new T.PerspectiveCamera(fov,2,.1,24000)
 cam.position.set(16,55,z)
 cam.lookAt(16,55,z-1)
 return cam
}
function checkIndices(a,stats){
 let n=0
 for(const {geometry:g} of a.group.children){
  const count=g.attributes.position.count
  if(!g.index){n+=count/3;continue}
  const used=g.index.array.subarray(0,g.drawRange.count)
  assert.equal(used.length%3,0)
  const seen=new Set(used)
  for(let j=0;j<used.length;j++){
   assert(used[j]<count)
   assert.equal(used[j]%3,j%3)
   if(j>0)assert(used[j]>used[j-1])
  }
  const role=g.attributes.facade
  for(let i=0;i<count;i++)if([0,1,6,8].includes(role.getX(i)))assert(seen.has(i))
  n+=used.length/3
 }
 assert.equal(n,a.diagnostics.triangles-stats.omittedTriangles)
}

test('three distance bands, common anchors, shell and roof remain, full restores original order',()=>{
 const a=setup()
 const [near,middle,far,back]=[75,500,1800,75].map(distance=>{
  const stats=a.detail.update(eye(distance),1000)
  checkIndices(a,stats)
  return stats
 })
 assert.deepEqual(near.tiers,[1,0,0])
 assert.deepEqual(middle.tiers,[0,1,0])
 assert.deepEqual(far.tiers,[0,0,1])
 assert.equal(near.omittedTriangles,0)
 assert(middle.omittedTriangles>0&&far.omittedTriangles>middle.omittedTriangles)
 assert.equal(back.omittedTriangles,0)
 const full=a.detail.update(eye(2000),1000,'full')
 assert.equal(full.omittedTriangles,0)
 checkIndices(a,full)
 assert.throws(()=>a.detail.update(eye(100),1000,'bad'),/auto or full/)
 assert.throws(()=>a.detail.update(eye(100),NaN),/canvas height/)
 a.dispose()
})

test('different buildings in one draw select independent detail and account for FOV and pixel ratio',()=>{
 const a=setup([lot('a'),lot('b',300),lot('c',900)])
 const set=(height,angle=90)=>a.detail.update(eye(120,angle),height,'auto',true)
 assert.equal(a.group.children.length,1)
 assert.deepEqual(set(1000).tiers,[1,1,1])
 const version=a.group.children[0].geometry.index.version
 assert.equal(set(1000).updatedBatches,0)
 assert.equal(a.group.children[0].geometry.index.version,version)
 assert.deepEqual(set(2000).tiers,[2,1,0])
 assert.deepEqual(set(1000,32).tiers,[2,1,0])
 assert.deepEqual(set(1000,20).tiers,[3,0,0])
 a.dispose()
})

test('camera jitter within switch bands does not rebuild batches',()=>{
 const a=setup()
 const tiers=z=>a.detail.update(eye(z),1000).tiers
 assert.deepEqual(tiers(230),[1,0,0])
 assert.deepEqual(tiers(263),[1,0,0])
 assert.deepEqual(tiers(285),[0,1,0])
 assert.deepEqual(tiers(230),[0,1,0])
 assert.deepEqual(tiers(221),[1,0,0])
 assert.deepEqual(tiers(799),[0,1,0])
 assert.deepEqual(tiers(851),[0,0,1])
 assert.deepEqual(tiers(740),[0,0,1])
 assert.deepEqual(tiers(628),[0,1,0])
 a.dispose()
})

test('no index allocation on shell-only scenes or print-only views',()=>{
 const a=setup([lot('base')],0)
 assert.equal(a.detail.hasDetail(),false)
 assert.equal(a.detail.update(eye(2200),700).eligible,0)
 assert.equal(a.group.children[0].geometry.index,null)
 const b=setup()
 b.detail.update(eye(2200),700,'full')
 assert.equal(b.group.children[0].geometry.index,null)
 a.dispose();b.dispose()
})

test('index compaction across multiple batches including Uint32 restores every source vertex',()=>{
 const a=setup(Array.from({length:40},(_,i)=>lot('b'+i,i*60)),4600)
 assert(a.group.children.length>1)
 const far=a.detail.update(eye(3000),720)
 assert(a.group.children[0].geometry.index.array instanceof Uint32Array)
 assert.equal(far.eligible,40)
 checkIndices(a,far)
 const restored=a.detail.update(eye(3000),720,'full')
 checkIndices(a,restored)
 assert.equal(restored.omittedTriangles,0)
 a.dispose()
})
