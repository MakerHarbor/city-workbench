import test from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import * as T from '../vendor/dusk-three.mjs'
import {compileStructures} from '../lib/structures.mjs'
import {facadePlan,coatings,panels,families} from '../renderer/background.mjs'
import {buildDistrictBuildings} from '../renderer/district-buildings.mjs'
import {structureLight} from '../renderer/structure-light.mjs'

test('coatings and opaque finishes survive normalized byte packing',()=>{
 const glasses=new Set(),solids=new Set()
 const cases=[[{},4],[{building:'retail'},1],[{building:'apartments'},11],[{building:'warehouse'},2]]
 for(const [tags,style] of cases)for(let i=0;i<512;i++){
  const p=facadePlan(tags,style,i/512)
  assert.deepEqual(p,facadePlan(tags,style,i/512))
  const byte=Math.round(Math.fround(Uint8Array.of(p.packed)[0]/255)*255)
  assert.equal(byte%9,p.kind)
  assert.equal(Math.floor(byte/9)%8,p.coat)
  assert.equal(Math.floor(byte/72),panels[p.panel][2])
  assert.deepEqual(p.rgb,panels[p.panel][1])
  glasses.add(p.coat)
  solids.add(p.panel)
 }
 assert.equal(glasses.size,8)
 assert.equal(solids.size,11)
 assert.equal(families.length,9)
 const tagged=facadePlan({'building:material':'brick','building:colour':'#b73728'},3,.61)
 assert.deepEqual(tagged.rgb,[183,55,40])
 assert.equal(panels[tagged.panel][2],0)
 assert.equal(coatings[tagged.coat][0],'smoke')
})

test('surface counts include distant shells and skip replaced buildings',()=>{
 const lot=(id,x,mat)=>[55,[[x,0],[x+18,0],[x+18,18],[x,18]],null,id,{'building:material':mat}]
 const stage={context:[lot('tower',0,'glass'),lot('mall',40,'brick')],
  horizon:[lot('far',120,'stone')],optics:{atmosphere:true}}
 const result=buildDistrictBuildings({T,stage,excludeIndices:[0]})
 try{
  const {cladding}=result.diagnostics
  assert.equal(cladding.coatings.smoke,2)
  assert.equal(cladding.panels.sandstone,1)
  assert.equal(cladding.panels.limestone,1)
  for(const group of [cladding.panels,cladding.coatings,cladding.families])
   assert.equal(Object.values(group).reduce((s,n)=>s+n,0),2)
 }finally{result.dispose()}
})

test('window backing uses the storeys of each generated loft, including the lobby',async()=>{
 const fixture=name=>JSON.parse(readFileSync(new URL('../examples/'+name,import.meta.url)))
 const input=fixture('structures.geojson'),recipe=fixture('structures.json')
 for(const item of recipe.items)item.detail='architectural'
 const {extras}=await compileStructures(input,recipe)
 for(const item of recipe.items){
  const surfaces=extras.meshes.filter(m=>m.owner===item.id&&m.officeGrid)
  assert.equal(surfaces.length,2)
  const [lobby,pitch,roof]=surfaces[0].officeGrid
  assert.deepEqual(surfaces[1].officeGrid,surfaces[0].officeGrid)
  assert.equal(roof,item.occupiedHeight)
  const pane=surfaces.find(m=>m.name.endsWith('/vision-glass'))
  const xyz=new Float32Array(Uint8Array.from(Buffer.from(pane.positions,'base64')).buffer)
  const floors=new Set()
  for(let i=1;i<xyz.length;i+=3){
   const row=(xyz[i]-lobby)/pitch,fract=row-Math.floor(row)
   // Check the actual mesh, independent of the formula for the lobby height.
   assert.ok(Math.min(Math.abs(fract-.075),Math.abs(fract-.745))<.0001)
   floors.add(Math.floor(row))
  }
  assert.equal(floors.size,Math.round((roof-lobby)/pitch))
  assert.ok(floors.has(0)&&floors.has(floors.size-1))
 }
})

test('older loft data, disabled atmosphere and invalid grids use ordinary coated glass',()=>{
 function inspect(officeGrid,air){
  const group=new T.Group()
  const mesh=new T.Mesh(new T.BoxGeometry(1,90,1),new T.MeshStandardMaterial())
  group.add(mesh)
  const glass={name:'loft/a/vision-glass',owner:'a',family:'loft',detail:'architectural',opacity:.47,officeGrid}
  const stage={sun:[1,.2,0],optics:{atmosphere:air},extras:{meshes:[glass]}}
  structureLight({T,group,stage,large:false})
  const s={...T.ShaderLib.standard,uniforms:{}}
  mesh.material.onBeforeCompile(s)
  const key=mesh.material.customProgramCacheKey()
  mesh.geometry.dispose()
  mesh.material.dispose()
  return {...s,key}
 }
 const active=inspect([7,3.5,80],true)
 assert.deepEqual(active.uniforms.cwOffice.value.toArray(),[7,3.5,80])
 assert.equal((active.fragmentShader.match(/textureCube\(/g)??[]).length,2)
 for(const [grid,air] of [[undefined,true],[[7,0,80],true],[[7,NaN,80],true],[[7,3.5,80],false]]){
  const fallback=inspect(grid,air)
  assert.notEqual(active.key,fallback.key)
  assert.doesNotMatch(fallback.fragmentShader,/cwOffice/)
 }
})
