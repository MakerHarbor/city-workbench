import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {buildLods,exportLods,verifyLods} from '../lib/lod.mjs'
import {compileStructures} from '../lib/structures.mjs'
import {structureGlb} from '../lib/structure-glb.mjs'

const fixture=s=>JSON.parse(readFileSync(new URL('../examples/'+s,import.meta.url)))
const load=s=>[fixture(s+'.geojson'),fixture((s==='waterfront'?'waterfront-structures':s)+'.json')]
const tmp=t=>{
 const out=mkdtempSync(join(tmpdir(),'lod-test-'))
 t.after(()=>rmSync(out,{recursive:true,force:true}))
 return out
}

// Read positions and topology from exported bytes, independent of report metadata.
function walk(binary,callback){
 const bin=20+binary.readUInt32LE(12)
 const doc=JSON.parse(binary.toString('utf8',20,bin))
 assert.equal(binary.readUInt32LE(bin)+bin+8,binary.length)
 const data=(i,T,k)=>{
  const a=doc.accessors[i],v=doc.bufferViews[a.bufferView]
  assert.equal(v.byteLength,a.count*k*4)
  return new T(binary.buffer,binary.byteOffset+bin+8+v.byteOffset,k*a.count)
 }
 let count=0
 for(const mesh of doc.meshes){
  const p=mesh.primitives[0]
  const pos=data(p.attributes.POSITION,Float32Array,3)
  const ids=data(p.indices,Uint32Array,1)
  assert.ok(pos.every(Number.isFinite)&&ids.every(i=>i<pos.length/3))
  for(let j=0;j<ids.length;j+=3){
   callback(pos,3*ids[j],3*ids[j+1],3*ids[j+2],mesh.name)
   count++
  }
 }
 return count
}

test('waterfront keeps the original scene-space model at LOD0 and resamples the same focal tower',async()=>{
 const [input,recipe]=load('waterfront'),land=fixture('waterfront-land.geojson')
 const {report,models}=await buildLods(input,recipe,{land})
 const original=await compileStructures(input,recipe,land)
 assert.ok(structureGlb(original.extras).equals(models[0].binary))
 const {levels}=report
 let widths
 const [base]=levels[0].structures
 for(const [i,l] of levels.entries()){
  if(i){
   assert.ok(l.bytes<levels[i-1].bytes*.4)
   assert.ok(l.triangles<levels[i-1].triangles*.4)
  }
  const [s]=l.structures
  assert.deepEqual(s.metrics.anchors,base.metrics.anchors)
  assert.equal(s.bounds[0][1],0)
  assert.equal(s.bounds[1][1],226)
  const rows=[30,61,96,135,167,192,216].map(y=>({y,left:Infinity,right:-Infinity}))
  // Intersect the silhouette in an oblique view to expose over-coarse tessellation.
  const n=walk(models[i].binary,(p,a,b,c)=>{
   for(const [u,v] of [[a,b],[b,c],[c,a]]){
    const y=p[u+1],h=p[v+1]
    if(y===h)continue
    for(const row of rows){
     const t=(row.y-y)/(h-y)
     if(t<0||t>1)continue
     const project=k=>.8*p[k]+.6*(p[k+2]+23)
     const r=(1-t)*project(u)+t*project(v)
     row.left=Math.min(row.left,r)
     row.right=Math.max(row.right,r)
    }
   }
  })
  assert.equal(l.triangles,n)
  for(const row of rows){
   assert.ok(row.right>1&&row.left< -1)
   assert.ok(Math.abs(row.left+row.right)<.3)
  }
  if(i===0)widths=rows.map(r=>r.right-r.left)
  else rows.forEach((r,j)=>assert.ok(Math.abs(r.right-r.left-widths[j])<1.25))
 }
})

test('stadium keeps an open centre in the actual roof, including the far mesh',async()=>{
 const [input,recipe]=load('arena')
 const {report,models}=await buildLods(input,recipe)
 for(const [i,l] of report.levels.entries()){
  const [s]=l.structures
  assert.deepEqual(s.metrics.opening,[118,152])
  assert.equal(s.metrics.holes,1)
  if(i)assert.ok(l.triangles<report.levels[i-1].triangles)
  const probes=[[43,0],[14,0],[72,0],[43,52],[43,-52],[-90,0]]
  const blocked=probes.map(()=>false)
  const n=walk(models[i].binary,(p,a,b,c)=>{
   if(Math.min(p[a+1],p[b+1],p[c+1])<5)return
   for(const [j,[x,z]] of probes.entries()){
    const cross=(u,v)=>(p[u]-x)*(p[v+2]-z)-(p[v]-x)*(p[u+2]-z)
    const ab=cross(a,b),bc=cross(b,c),ca=cross(c,a)
    if(Math.abs(ab+bc+ca)>1e-8&&(Math.min(ab,bc,ca)>=-1e-6||Math.max(ab,bc,ca)<=1e-6))blocked[j]=true
   }
  })
  assert.equal(l.triangles,n)
  assert.deepEqual(blocked,[false,false,false,false,false,true])
 }
})

test('export, compare verified owner counts, detect damaged output and refuse a nonempty folder',async t=>{
 const [input,recipe]=load('structures')
 const out=tmp(t),credit='District & contributors'
 const report=await exportLods(input,recipe,{out,credit})
 assert.equal(verifyLods(out).verified,true)
 assert.deepEqual(report.levels.map(l=>l.structures.length),[2,2,2])
 const html=readFileSync(join(out,'lod.html'),'utf8')
 assert.ok(html.includes('District &amp; contributors'))
 for(const entry of report.levels)assert.ok(html.includes(entry.sha256))
 await assert.rejects(exportLods(input,recipe,{out}),/empty LOD/)
 report.levels[2].triangles++
 writeFileSync(join(out,'lod.json'),JSON.stringify(report))
 assert.throws(()=>verifyLods(out),/triangle count/)
 report.levels[2].triangles--
 writeFileSync(join(out,'lod.json'),JSON.stringify(report))
 writeFileSync(join(out,'lod.html'),'changed')
 assert.throws(()=>verifyLods(out),/lod.html/)
 writeFileSync(join(out,'lod2.glb'),'changed')
 assert.throws(()=>verifyLods(out),/lod2.glb/)
 await assert.rejects(compileStructures(input,recipe,undefined,3),/structure LOD/)
})
