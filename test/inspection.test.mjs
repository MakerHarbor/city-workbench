import test from 'node:test'
import assert from 'node:assert/strict'
import * as T from '../vendor/dusk-three.mjs'
import {checkLayer,diagnostic,layers} from '../renderer/inspection.mjs'

test('only explicit inspection modes and finite wipe positions',()=>{
 for(const bad of [-1,1.1,NaN,Infinity,'0'])assert.throws(()=>checkLayer('wire',bad))
 assert.throws(()=>checkLayer('uv',.2))
 for(const mode of layers)assert.deepEqual(checkLayer(mode,.2),{mode,split:.2})
})
test('diagnostics share geometry and restore materials after normal and failed renders',()=>{
 const group=new T.Group(),meshes=[{owner:'a',name:'glass',roughness:.25},{owner:'a',name:'steel',roughness:.38},{name:'other'}]
 const originals=meshes.map(()=>new T.MeshStandardMaterial())
 for(const m of originals)group.add(new T.Mesh(new T.BoxGeometry(),m))
 const pass=diagnostic(T,group,meshes)
 const [a,b,c]=group.children
 for(const mode of layers.slice(0,-1)){
  pass(mode,()=>{
   assert.notEqual(a.material,originals[0])
   assert.equal(c.material,originals[2])
   if(mode==='wire')assert.equal(a.children[0].geometry,a.geometry)
   if(mode==='normals')assert(a.material.isMeshNormalMaterial)
   if(mode==='slots')assert(!a.material.color.equals(b.material.color))
   if(mode==='roughness')assert.equal(a.material.color.r,.25)
  })
  assert.throws(()=>pass(mode,()=>{throw Error('capture failed')}),/capture failed/)
  assert.deepEqual(group.children.map(m=>m.material),originals)
  assert.equal(a.children.length,0)
 }
 pass('final',()=>assert.fail('unnecessary render'))
})
