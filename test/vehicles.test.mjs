import test from 'node:test'
import assert from 'node:assert/strict'
import {createVehicles,vehicleCenter,vehicleProfile} from '../renderer/vehicles.mjs'

test('traffic samples are absolute, reversible and independent of shutter order',()=>{
  const vehicle=Object.freeze({x:-4,y:1,z:81,v:-12})
  const center=vehicleCenter(vehicle,2.5,.05)
  assert.deepEqual(center,[-5.5,1,51])
  assert.deepEqual(vehicleCenter(vehicle,0,.05),[-4,1,81])
  for(const time of [2.6,2.45,2.4,2.35])vehicleCenter(vehicle,time,.05)
  assert.deepEqual(vehicleCenter(vehicle,2.5,.05),center)
  assert.deepEqual(vehicleCenter({...vehicle,v:12},2.5),[-4,1,111])
})

test('coachwork sections are ordered with distinct saloon and crossover rooflines',()=>{
  const sedan=vehicleProfile(),tall=vehicleProfile(true)
  for(const rows of [sedan,tall]){
    for(const [i,[h,w,rear,front,a]] of rows.entries()){
      assert.ok(h>(i?rows[i-1][0]:0))
      assert.ok(w>.3&&w<1&&rear<0&&front>0&&a>0&&a<1)
    }
    assert.ok(Math.max(...rows.map(row=>row[1]))>.9)
  }
  assert.ok(tall.at(-1)[0]-sedan.at(-1)[0]>.19)
  assert.ok(tall.at(-2)[2]<sedan.at(-2)[2]-.4)
})

test('invalid motion inputs are rejected before creating a mesh',()=>{
  const car={x:-4,y:1,z:81,l:4.5,v:9,yaw:0}
  for(const patch of [{x:NaN},{y:Infinity},{v:null},{l:0},{yaw:undefined}]){
    assert.throws(()=>createVehicles({vehicles:[{...car,...patch}]}),/metric vehicle pose/)
  }
  assert.throws(()=>createVehicles({vehicles:[],slope:NaN}),/slope/)
  const tick=createVehicles({vehicles:[]})
  assert.throws(()=>tick(Infinity),/seconds/)
  tick(0)
  tick.dispose()
})

test('a probe blend requires two cube textures and increasing coordinates',()=>{
 const tex={isCubeTexture:true}
 for(const probes of [{a:tex,b:tex,start:1,end:1},{a:tex,b:tex,start:0,end:NaN},{a:tex,b:{},start:0,end:2}])
   assert.throws(()=>createVehicles({vehicles:[],probes}),/cube maps/)
})
