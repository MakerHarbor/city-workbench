import assert from 'node:assert/strict'
import test from 'node:test'
import {createHash} from 'node:crypto'
import {readFileSync} from 'node:fs'
import {gunzipSync} from 'node:zlib'
import * as T from '../vendor/dusk-three.mjs'
import {packStatic} from '../lib/static-mesh.mjs'
import {structureGlb} from '../lib/structure-glb.mjs'
import {lodViewer} from '../lib/lod-view.mjs'
import {distanceLevel,readLevel,stats} from '../renderer/lod-view.mjs'

function file(divisions){
 const g=new T.BoxGeometry(8,12,6,divisions,divisions,divisions)
 const mesh=new T.Mesh(g,new T.MeshStandardMaterial({roughness:.22,metalness:.4,color:0x3576d2,
   opacity:.61,transparent:true,emissive:0x00ff00,emissiveIntensity:2.4}))
 mesh.name='glass'
 mesh.position.set(3,6,-4)
 return structureGlb(packStatic(mesh))
}

test('all three embedded GLBs reproduce the exported bytes, with visible credit and both notices',()=>{
 const levels=[file(4),file(2),file(1)]
 const page=lodViewer(levels,'© Contributors <district> & author')
 const records=JSON.parse(page.match(/<script type="application\/json" id="files">([^<]+)<\/script>/)[1])
 assert.equal(records.length,3)
 for(const [i,meta] of records.entries()){
  assert.equal(meta.level,i)
  assert.equal(meta.sha256,createHash('sha256').update(levels[i]).digest('hex'))
  assert.equal(meta.bytes,levels[i].length)
  assert.deepEqual(gunzipSync(Buffer.from(meta.data,'base64')),levels[i])
 }
 for(const notice of ['LICENSE','vendor/THREE-LICENSE.txt']){
  assert.ok(page.includes(readFileSync(new URL('../'+notice,import.meta.url),'utf8').trim()))
 }
 assert.match(page,/<footer>© Contributors &lt;district&gt; &amp; author<\/footer>/)
 assert.throws(()=>lodViewer(levels.slice(1)),/all three/)
 assert.throws(()=>lodViewer([levels[0],levels[1],Buffer.alloc(28)]),/Invalid LOD 2/)
})

test('the viewer reads original coordinates, triangle indices and material factors',()=>{
 const b=Uint8Array.from(file(2)).buffer
 const {triangles,group}=readLevel(T,b)
 const [mesh]=group.children
 assert.equal(triangles,48)
 assert.equal(mesh.name,'glass')
 assert.equal(mesh.geometry.index.count,144)
 assert.deepEqual(new T.Box3().setFromObject(group).min.toArray(),[-1,0,-7])
 assert.equal(mesh.material.opacity,.61)
 assert.equal(mesh.material.roughness,.22)
 assert.equal(mesh.material.metalness,.4)
 assert.equal(mesh.material.emissiveIntensity,2.4)
 assert.equal(mesh.material.color.getHex(),0x3576d2)
 assert.throws(()=>readLevel(T,b.slice(0,-4)),/Invalid GLB/)
})

test('automatic detail switches only at the documented distance ratios',()=>{
 assert.deepEqual([.25,1,1.59,1.6,2,3.39,3.4,10].map(distanceLevel),[0,0,0,1,1,1,2,2])
 for(const v of [0,-.1,Infinity,NaN])assert.throws(()=>distanceLevel(v))
})

test('orbit samples retain raw order and use a nearest-rank p95',()=>{
 const series=[20,...Array.from({length:19},(_,i)=>i+1)]
 const data=stats(series)
 assert.equal(data.median,10.5)
 assert.equal(data.p95,19)
 assert.equal(data.samples[0],20)
 assert.equal(stats([0,4,1]).median,1)
 for(const seq of [[],[NaN],[-1]])assert.throws(()=>stats(seq))
})
