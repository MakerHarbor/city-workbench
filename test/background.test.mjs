import {test} from 'node:test'
import assert from 'node:assert/strict'
import * as T from '../vendor/dusk-three.mjs'
import {buildDistrictBuildings} from '../renderer/district-buildings.mjs'
import {facadePlan,families,backgroundFragment,backgroundVertex} from '../renderer/background.mjs'
import {facadeFragment} from '../renderer/district-facade.mjs'

const lot=(id,x,tags={})=>[120,[[x,0],[x+28,0],[x+28,25],[x,25]],[[0,1,2],[2,3,0]],id,tags]
const records={context:[lot('h',0,{building:'apartments','building:colour':'#87cfc1','building:levels':34}),
 lot('g',40,{'building:material':'mirror'}),lot('l',80,{building:'retail'})],
 horizon:[lot('d',160,{'building:material':'metal'})],
 priority:[{id:'h',modelBudget:540,renderBudget:12},{id:'g',modelBudget:0,renderBudget:0}]}
const build=optics=>buildDistrictBuildings({T,stage:{...records,optics}})
test('flag preserves legacy output unless strictly enabled',()=>{
 for(const optics of [null,{}, {atmosphere:false},{atmosphere:'true'}]){
   const batch=build(optics)
   assert.equal(batch.group.children[0].material.fragmentShader,facadeFragment)
   assert.equal(batch.diagnostics.cladding,undefined)
   assert.ok(batch.group.children.every(m=>!m.geometry.attributes.cladding))
   batch.dispose()
 }
})
test('cladding is a single compact batch attribute, without geometry or sampling changes',()=>{
 const before=build(),after=build({atmosphere:true})
 const {cladding,...other}=after.diagnostics
 assert.deepEqual(other,before.diagnostics)
 assert.equal(cladding.taggedColours,1)
 assert.equal(Object.values(cladding.families).reduce((s,n)=>s+n,0),4)
 assert.equal(cladding.families.shop,1)
 assert.equal(cladding.families.fins,1)
 assert.deepEqual(before.heightMap.image.data,after.heightMap.image.data)
 for(const m of before.group.children){
   const item=after.group.getObjectByName(m.name)
   const attrs=item.geometry.attributes
   for(const [name,a] of Object.entries(m.geometry.attributes))assert.deepEqual(attrs[name].array,a.array)
   assert.equal(attrs.cladding.array.byteLength,attrs.position.count*4)
   assert.equal(attrs.cladding.normalized,true)
   assert.equal(item.material.vertexShader,backgroundVertex)
   assert.equal(item.material.fragmentShader,backgroundFragment)
 }
 const a=after.group.getObjectByName('Focus').geometry.attributes.cladding
 assert.deepEqual([...a.array.slice(0,3)],[135,207,193])
 assert.equal(after.diagnostics.samples,12)
 assert.equal(after.diagnostics.objects[1].samples,0)
 assert.equal(after.diagnostics.objects[1].detailTriangles,0)
 before.dispose();after.dispose()
})
test('stable building seeds distribute untagged apartments across coherent treatments',()=>{
 const styles=new Set()
 for(let i=0;i<70;i++){
   const p=facadePlan({building:'apartments'},11,i/71)
   assert.deepEqual(p,facadePlan({building:'apartments'},11,i/71))
   assert.ok(p.rgb.every(n=>Number.isInteger(n)&&n>=0&&n<=255))
   styles.add(families[p.kind])
 }
 assert.deepEqual(styles,new Set(['loggia','balcony','punched']))
 assert.equal(facadePlan({'building:material':'mirror'},10,.3).kind,0)
 assert.equal(facadePlan({'building:colour':'unknown'},4,.5).tagged,false)
})
test('shader construction keeps a single entry point, both budget partitions and sweep mode',()=>{
 assert.equal(backgroundFragment.match(/void main\(\)/g).length,1)
 assert.match(backgroundFragment,/if\(process>\.5\)/)
 assert.equal(backgroundFragment.match(/skyCover\(/g).length,3)
 assert.match(backgroundFragment,/count-shadow/)
 assert.equal(backgroundFragment.match(/textureCube\(/g).length,2)
 assert.match(backgroundFragment,/#include <colorspace_fragment>/)
})
