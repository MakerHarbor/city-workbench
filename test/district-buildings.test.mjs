import {test} from 'node:test'
import assert from 'node:assert/strict'
import * as T from '../vendor/dusk-three.mjs'
import {buildDistrictBuildings} from '../renderer/district-buildings.mjs'

const square=(x,y,s)=>[[x,y],[x+s,y],[x+s,y+s],[x,y+s]]
const lot=(k,H=80,x=0,tag={})=>[H,square(x,0,24),[[0,1,2],[2,3,0]],k,tag]
const build=(stage,extra={})=>buildDistrictBuildings({T,stage,...extra})
const at=(field,x,n)=>field.image.data[(1024+Math.floor(-n/2))*2048+1024+Math.floor(x/2)]
const yRange=mesh=>{
 let lo=Infinity,hi=-Infinity
 const p=mesh.geometry.attributes.position
 for(let i=0;i<p.count;i++){
  const y=p.getY(i)
  lo=Math.min(lo,y);hi=Math.max(hi,y)
 }
 return [lo,hi]
}

test('named and numeric IDs support deterministic geometry, skyline and hidden occluders',()=>{
 const city=new T.Group()
 const stage={context:[lot('r11'),lot(42,40,32),lot('sub',60,64,{location:'underground'})],
  horizon:[lot('distant',50,96)],priority:[{id:'r11',modelBudget:880,renderBudget:16}]}
 const original=structuredClone(stage)
 const a=build(stage,{city,excludeIndices:[1]})
 const b=build(stage,{excludeIndices:new Set([1])})
 assert.deepEqual(stage,original)
 assert.equal(city.children[0],a.group)
 const stats=a.diagnostics
 assert.deepEqual([stats.core,stats.horizon,stats.excluded,stats.omitted],[1,1,1,1])
 assert.equal(stats.count,1)
 assert.ok(stats.detailTriangles<=880&&stats.detailTriangles>144)
 assert.equal(stats.samples,16)
 assert.equal(at(a.heightMap,38,11),Math.round(40/640*255))
 assert.equal(at(a.heightMap,71,11),0)
 assert.equal(at(a.heightMap,106,11),Math.round(50/640*255))
 assert.deepEqual(a.diagnostics,b.diagnostics)
 let total=0
 for(const mesh of a.group.children){
  total+=mesh.geometry.attributes.position.count/3
  for(const [k,attr] of Object.entries(mesh.geometry.attributes)){
   assert.deepEqual(attr.array,b.group.getObjectByName(mesh.name).geometry.attributes[k].array)
   assert.ok(attr.array.every(Number.isFinite))
  }
 }
 assert.equal(total,stats.triangles)
 assert.deepEqual(yRange(a.group.getObjectByName('Focus')),[0,80])
 a.dispose();b.dispose()
 assert.equal(city.children.length,0)
})

test('court walls and height map honour the same holes with computed or supplied caps',()=>{
 const p=[...square(-16,-16,32),...square(-6,-6,12)]
 const faces=[0,1,5,0,5,4,1,2,6,1,6,5,2,3,7,2,7,6,3,0,4,3,4,7]
 for(const src of [faces,undefined]){
  const a=build({context:[[80,p,src,'court',{},[4,4]]]},{baseDetails:0})
  assert.equal(at(a.heightMap,0,0),0)
  assert.equal(at(a.heightMap,-9,-9),32)
  assert.equal(a.diagnostics.triangles,24)
  const g=a.group.children[0].geometry.attributes
  let area=0
  for(let i=0;i<g.position.count;i+=3){
   if(g.facade.getX(i)!==1)continue
   const x=j=>g.position.getX(i+j),z=j=>g.position.getZ(i+j)
   area+=Math.abs((x(1)-x(0))*(z(2)-z(0))-(x(2)-x(0))*(z(1)-z(0)))/2
  }
  assert.equal(area,32**2-12**2)
  a.dispose()
 }
 assert.throws(()=>build({context:[[85,p,null,'oops',{},[4,3]]]}),/ring lengths/)
})

test('base and detail budgets are independent, and elevated floors preserve clearance',()=>{
 const context=[lot('w7',51,0,{min_height:'15','building:levels':'11'}),lot('a',95,32)]
 const a=build({context,priority:[{id:7,modelBudget:0,renderBudget:14},{id:'a',modelBudget:450,renderBudget:0}]},{groundAt:()=>3})
 const [x,y]=a.diagnostics.objects
 assert.equal(x.levels,11)
 assert.equal(x.minHeight,15)
 assert.equal(x.detailTriangles,0)
 assert.equal(x.samples,14)
 assert.ok(y.detailTriangles>0&&y.detailTriangles<=450)
 assert.equal(y.samples,0)
 const q=a.group.getObjectByName('Focus').geometry.attributes
 for(let i=0;i<q.position.count;i++){
  const height=q.position.getY(i)
  if(q.wayIndex.getX(i)===0)assert.ok(height>=18&&height<=54)
  else assert.ok(height>=3&&height<=98)
 }
 assert.throws(()=>build({context,priority:[{index:1,modelBudget:-2,renderBudget:0}]}),/budget/)
 a.dispose()
})

test('setters update every batch without mutating or disposing caller-owned probes',()=>{
 const a=build({context:[lot('t')],horizon:[lot('u',120,72)]})
 const t=new T.CubeTexture()
 let lost=false
 t.addEventListener('dispose',()=>{lost=true})
 a.setEnvironment(t)
 a.setSun([0,2,0])
 a.setSweep(54)
 for(const mesh of a.group.children){
  const u=mesh.material.uniforms
  assert.equal(u.process.value,1)
  assert.equal(u.front.value,54)
  assert.equal(u.lowEnv.value,t)
  assert.equal(u.highEnv.value,t)
  assert.deepEqual(u.sunAxis.value.toArray(),[0,1,0])
 }
 a.setSweep(null)
 a.setEnvironment(null)
 assert.equal(a.group.children[0].material.uniforms.process.value,0)
 assert.equal(a.group.children[0].material.uniforms.hasEnv.value,false)
 assert.throws(()=>a.setSun(0,0,0),/Invalid sun/)
 a.dispose()
 assert.equal(lost,false)
 t.dispose()
})
