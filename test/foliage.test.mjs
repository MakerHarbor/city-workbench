import test from 'node:test'
import assert from 'node:assert/strict'
import {createFoliage,planFoliage} from '../renderer/foliage.mjs'

const a={x:-19.5,z:3,r:2.4,id:'promenade-1'}
const b={x:8,z:16,r:4.6,id:'promenade-2'}
test('planting stays anchored when a second planting row is added',()=>{
  const single=planFoliage([a],.05)
  const {wood,sprays,bounds}=planFoliage([b,a],.05)
  assert.deepEqual(wood.slice(-single.wood.length),single.wood)
  assert.deepEqual(sprays.slice(-single.sprays.length),single.sprays)
  assert.deepEqual(bounds[1],single.bounds[0])
  assert.equal(single.wood[0].from[0],a.x)
  assert.equal(single.wood[0].from[2],a.z)
  assert.deepEqual(createFoliage({trees:[]}),[])
})
test('all tilted corners fit the reported half-extents',()=>{
  for(let id=0;id<32;id++) {
    const {sprays,bounds:[box]}=planFoliage([{...a,id}])
    assert.ok(sprays.length>=33 && sprays.length<=42)
    for (const {p,w,h} of sprays) {
      for(const [i,axis] of ['x','y','z'].entries()) {
        assert.ok(Math.abs(p[i]-box[axis])+Math.hypot(w,h)/2<=box['r'+axis])
      }
    }
  }
})
test('streetlamps change the colour locally and preserve geometry',()=>{
  const plain=planFoliage([a,b],0)
  const lit=planFoliage([a,b],0,[{x:a.x,y:5,z:a.z}])
  assert.deepEqual(lit.bounds,plain.bounds)
  assert.deepEqual(lit.wood,plain.wood)
  assert.ok(lit.sprays[0].rgb[0]>plain.sprays[0].rgb[0])
  assert.deepEqual(lit.sprays.at(-1),plain.sprays.at(-1))
})
test('rejects invalid positions and radii before creating meshes',()=>{
  for(const bad of [{r:-1},{x:NaN},{id:null},{z:Infinity}])
    assert.throws(()=>planFoliage([{...b,...bad}]),/Invalid planting/)
  assert.throws(()=>planFoliage([a],NaN),/ground plane/)
})

test('an understory layer keeps the same IDs and does not change the tree layout',()=>{
 const shrub={x:8,z:2,id:'edge',r:.55,shrub:true}
 const plan=planFoliage([shrub,a],0)
 assert.deepEqual(plan.bounds[1],planFoliage([a],0).bounds[0])
 assert.ok(plan.bounds[0].y+plan.bounds[0].ry<2)
 assert.ok(plan.bounds[0].y-plan.bounds[0].ry<0)
})
