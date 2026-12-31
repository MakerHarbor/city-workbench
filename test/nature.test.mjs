import test from 'node:test'
import assert from 'node:assert/strict'
import * as T from '../vendor/dusk-three.mjs'
import {surfaces} from '../renderer/dusk-streets.mjs'

function scene(atmosphere=true){
 const square=d=>[[-d,-d],[d,-d],[d,d],[-d,d]]
 const faces=[[0,1,2],[0,2,3]]
 const stage={parks:[[square(130),faces,[square(130)],'forest']],water:[[square(28),faces,'sea']],coast:[],
  optics:{atmosphere},roads:[[9,[[-125,70],[125,70]],0],[18,[[270,320],[390,320]],4]]}
 const data=new Uint8Array(2048**2)
 for(let i=1034;i<=1084;i++)data.fill(255,i*2048+1034,i*2048+1074)
 const field=new T.DataTexture(data,2048,2048,T.RedFormat,T.UnsignedByteType)
 const city=new T.Group(),scene=new T.Scene(),sun=new T.Vector3(-1,.078,.218).normalize()
 scene.add(city)
 const checks=[]
 const renderer={domElement:{width:1100},setRenderTarget(t){this.target=t},render(s,c){
  checks.push({eye:c.position.y,water:s.getObjectByName('Tidal surface').visible,target:this.target.width})
 }}
 const world=surfaces({T,city,scene,sun,stage,renderer},field)
 return {world,city,checks,data,trees:city.getObjectByName('Street and park canopy')}
}

test('opt-in trees root at ground, vary with location and avoid roads, bridges, buildings and water',()=>{
 const {world,trees,data,city}=scene()
 assert.ok(world.trees>200)
 assert.equal(trees.count,world.trees)
 assert.ok(trees.isInstancedMesh)
 const g=trees.geometry
 assert.equal(g.getAttribute('position').count/3,83)
 assert.equal(g.getAttribute('part').count,g.getAttribute('position').count)
 g.computeBoundingBox()
 assert.ok(g.boundingBox.min.y<0&&g.boundingBox.max.y>1)
 const m=new T.Matrix4(),cells=new Set()
 for(let i=0;i<trees.count;i++){
  trees.getMatrixAt(i,m)
  const [x,y,z]=m.elements.slice(12,15)
  assert.equal(y,0)
  assert.ok(Math.abs(x)<=130&&Math.abs(z)<=130)
  assert.ok(Math.abs(x)>26||Math.abs(z)>26)
  assert.ok(Math.abs(z+70)>2.6||Math.abs(x)>125)
  assert.equal(data[Math.floor(z/2+1024)*2048+Math.floor(x/2+1024)],0)
  cells.add([Math.floor(x/4),Math.floor(z/4)].join(','))
 }
 assert.equal(cells.size,trees.count)
 const contact=city.getObjectByName('land').material.uniforms.contact.value
 assert.equal(city.getObjectByName('Planted areas').material.uniforms.contact.value,contact)
 assert.ok(contact.image.data.some(x=>x>160))
 assert.deepEqual(trees.instanceMatrix.array,scene().trees.instanceMatrix.array)
})

test('directional reflection is opt-in and preserves camera and surface visibility',()=>{
 const {world,checks,city}=scene()
 const legacy=scene(false)
 assert.equal(legacy.city.getObjectByName('land').material.uniforms.contact,undefined)
 assert.equal(legacy.trees.geometry.getAttribute('part'),undefined)
 assert.ok(!legacy.world.water.material.fragmentShader.includes('crossWave'))
 assert.ok(world.water.material.fragmentShader.includes('crossWave'))
 const eye=new T.PerspectiveCamera(37,2,.5,1000)
 eye.position.set(14,18,-30);eye.lookAt(0,0,0)
 const origin=eye.position.clone()
 world.reflect(eye,true)
 assert.deepEqual(eye.position,origin)
 assert.equal(checks[0].target,1100)
 assert.equal(checks[0].eye,.188-18)
 assert.equal(checks[0].water,false)
 assert.equal(world.water.material.uniforms.ready.value,true)
 assert.ok(world.water.material.uniforms.vp.value.elements.every(Number.isFinite))
 for(const n of ['land','Planted areas','Tidal surface'])assert.equal(city.getObjectByName(n).visible,true)
})
