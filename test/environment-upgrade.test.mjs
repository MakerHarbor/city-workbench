import test from 'node:test'
import assert from 'node:assert/strict'
import * as T from '../vendor/dusk-three.mjs'
import {createGrove} from '../renderer/dusk-nature.mjs'
import {surfaces} from '../renderer/dusk-streets.mjs'

const heights=()=>new T.DataTexture(new Uint8Array(2048**2),2048,2048,T.RedFormat,T.UnsignedByteType)
const sun=new T.Vector3(1,.10,0).normalize()

test('trees sample a static sun ray without wrapping at the district edge',()=>{
 const city=new T.Group(),field=heights(),grid=field.image.data
 grid.fill(12,1024*2048+1029,1024*2048+1039)
 grid.fill(255,1025*2048,1025*2048+100)
 const trees=[[0,0,3,.5],[50,0,3,.5],[2047,0,3,.5]]
 createGrove({T,city,sun},trees,field)
 const mesh=city.getObjectByName('Street and park canopy')
 const shadow=mesh.geometry.getAttribute('shadeHeight')
 assert.equal(shadow.count,trees.length)
 assert.ok(shadow.isInstancedBufferAttribute)
 assert.ok(shadow.getX(0)>28&&shadow.getX(0)<30)
 assert.equal(shadow.getX(1),0)
 assert.equal(shadow.getX(2),0)
 const reverse=new T.Group()
 createGrove({T,city:reverse,sun:new T.Vector3(-1,.10,0).normalize()},trees,field)
 assert.equal(reverse.children[0].geometry.getAttribute('shadeHeight').getX(0),0)
 assert.deepEqual(reverse.children[0].instanceMatrix.array,mesh.instanceMatrix.array)
})

function waterfront({atmosphere=true,kind='water'}={}){
 const city=new T.Group(),scene=new T.Scene(),previous={}
 scene.add(city)
 const stage={optics:{atmosphere},water:[[[[0,0],[60,0],[60,60]],[[0,1,2]],kind]],
  coast:[[[0,0],[60,0],[60,60],[0,0]]],roads:[],parks:[]}
 const renderer={target:previous,domElement:{width:600},getRenderTarget(){return this.target},
  setRenderTarget(t){this.target=t},render(s,c){this.eyeY=c.position.y}}
 const world=surfaces({T,city,scene,sun,stage,renderer},heights())
 return {world,city,renderer,previous}
}

test('stone banks connect across adjacent segments and a closed loop',()=>{
 const {city}=waterfront()
 const g=city.getObjectByName('Shore edge').geometry
 const p=g.getAttribute('position'),spec=g.getAttribute('spec')
 const point=i=>[p.getX(i),p.getY(i),p.getZ(i)]
 assert.equal(p.count,3*6*3)
 assert.equal(spec.count,p.count)
 assert.ok(p.array.every(Number.isFinite))
 for(let i=0;i<3;i++)for(let j=0;j<3;j++){
  const end=i*18+j*6+1,start=((i+1)%3)*18+j*6
  assert.deepEqual(point(end),point(start))
  assert.deepEqual(point(end+1),point(start+5))
 }
 assert.equal(waterfront({atmosphere:false}).city.getObjectByName('Shore edge').geometry.getAttribute('position').count,18)
})

test('the mirror follows the inland or sea level and restores an active render target',()=>{
 const eye=new T.PerspectiveCamera(39,1,.5,1000)
 eye.position.set(6,9,-12)
 eye.lookAt(0,0,0)
 for(const kind of ['water','sea']){
  const {world,city,renderer,previous}=waterfront({kind})
  const park=city.getObjectByName('Planted areas')
  park.visible=false
  world.reflect(eye,true)
  assert.equal(renderer.eyeY,2*(kind==='water'?.114:.094)-9)
  assert.equal(renderer.target,previous)
  assert.equal(park.visible,false)
  assert.equal(world.water.material.uniforms.ready.value,true)
  renderer.render=()=>{throw Error('mirror interruption')}
  assert.throws(()=>world.reflect(eye,true),/mirror interruption/)
  assert.equal(world.water.material.uniforms.ready.value,false)
  assert.equal(renderer.target,previous)
  assert.equal(park.visible,false)
  assert.equal(world.water.visible,true)
  assert.equal(city.getObjectByName('land').visible,true)
 }
})
