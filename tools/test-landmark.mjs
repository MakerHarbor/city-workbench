import assert from 'node:assert/strict'
import {importGlb} from '../lib/landmark.mjs'

// Build a self-contained interleaved binary independently of the exporter.
// RGB primaries in three corners, u16 indices in a separate view, nested transforms.
function fixture(edit=()=>{}){
  const bin=Buffer.alloc(56)
  const pts=[[1,2,3],[5,2,3],[1,6,-1]]
  pts.forEach((p,i)=>{
    p.forEach((s,k)=>bin.writeFloatLE(s,16*i+4*k))
    bin[16*i+12+i]=255;bin[16*i+15]=255
    bin.writeUInt16LE((i+2)%3,48+i*2)
  })
  const doc={asset:{version:'2.0'},scenes:[{nodes:[0]}],
    nodes:[{mesh:0}],buffers:[{byteLength:54}],
    bufferViews:[{buffer:0,byteLength:48,byteStride:16},{buffer:0,byteOffset:48,byteLength:6}],
    accessors:[
      {bufferView:0,componentType:5126,type:'VEC3',count:3,min:[1,2,-1],max:[5,6,3]},
      {bufferView:0,byteOffset:12,componentType:5121,type:'VEC4',normalized:true,count:3},
      {bufferView:1,componentType:5123,type:'SCALAR',count:3}],
    materials:[{pbrMetallicRoughness:{baseColorFactor:[.5,.25,.125,1]}}],
    meshes:[{primitives:[{attributes:{POSITION:0,COLOR_0:1},indices:2,material:0}]}]}
  edit(doc,bin,doc.meshes[0].primitives[0])
  const text=Buffer.from(JSON.stringify(doc))
  const end=Math.ceil(text.length/4)*4+20
  const raw=Buffer.alloc(end+8+bin.length,0x20)
  raw.write('glTF');raw.writeUInt32LE(2,4);raw.writeUInt32LE(raw.length,8)
  raw.writeUInt32LE(end-20,12);raw.write('JSON',16);text.copy(raw,20)
  raw.writeUInt32LE(bin.length,end);raw.write('BIN\0',end+4);bin.copy(raw,end+8)
  return raw
}

const place={x:10,y:20,z:5,width:8}
const triangles=[],draw={tri:(...s)=>triangles.push(s)}
const info=importGlb(fixture(),draw,place)
assert.equal(info.triangles,1)
assert.equal(info.scale,2)
assert.equal(info.height,8)
assert.equal(info.warnings.length,1)
assert.deepEqual(triangles.pop(),['landmark',[6,24,13],[6,16,5],[14,16,5],0x71523a])

const shared={preserveOrigin:true,x:0,y:0,z:0}
const native=importGlb(fixture(),draw,shared)
assert.deepEqual([native.width,native.height,native.scale],[4,4,1])
assert.deepEqual(triangles.pop(),['landmark',[1,1,6],[1,-3,2],[5,-3,2],0x71523a])
const shifted=importGlb(fixture(),draw,{...shared,...place})
assert.deepEqual([shifted.width,shifted.height,shifted.scale],[4,4,1])
assert.deepEqual(triangles.pop(),['landmark',[11,21,11],[11,17,7],[15,17,7],0x71523a])
const coat='KHR_materials_clearcoat'
const coated=fixture(d=>{
  d.extensionsUsed=[coat]
  d.materials[0].extensions={[coat]:{clearcoatFactor:.8}}
})
assert.ok(importGlb(coated,draw,place).warnings.some(w=>w.includes(coat)))
assert.deepEqual(triangles.pop(),['landmark',[6,24,13],[6,16,5],[14,16,5],0x71523a])
const rotated=fixture((doc,bin,p)=>{
  doc.nodes=[
    {translation:[1,-5,3],scale:[2,3,1],rotation:[0,Math.SQRT1_2,0,Math.SQRT1_2],children:[1]},
    {matrix:[1,0,0,0,0,1,0,0,0,0,1,0,8,12,16,1],mesh:0}]
  delete p.indices
  delete p.attributes.COLOR_0
  delete p.material
})
const rotatedInfo=importGlb(rotated,draw,place)
assert.ok(Math.abs(rotatedInfo.height-12)<1e-10)
const result=triangles.pop()
assert.equal(result[4],0xffffff)
for(const [i,p] of [[12,16,5],[12,24,5],[8,16,17]].entries())
  p.forEach((v,k)=>assert.ok(Math.abs(result[i+1][k]-v)<1e-10))

const instanced=fixture(doc=>{
  doc.nodes=[{children:[1,2]},{mesh:0},{mesh:0,translation:[4,0,0]}]
  doc.materials[0].alphaMode='MASK'
})
const multi=importGlb(instanced,draw,place)
assert.equal(multi.triangles,2)
assert.equal(multi.scale,1)
assert.ok(multi.warnings.some(v=>v.includes('opaque')))
assert.equal(triangles.length,2)
triangles.length=0
// The texture is an opaque byte range. Its contents must never reach a decoder.
const textured=fixture(d=>{
  d.bufferViews.push({buffer:0,byteOffset:0,byteLength:8})
  d.images=[{mimeType:'image/png',bufferView:2}]
  d.textures=[{source:0}]
  d.materials[0].pbrMetallicRoughness.baseColorTexture={index:0}
})
assert.ok(importGlb(textured,draw,place).warnings.some(t=>t.includes('textures ignored')))
assert.equal(triangles.pop()[4],0x71523a)
for(const invalid of [
  d=>{d.extensionsRequired=[coat];d.extensionsUsed=[coat]},
  d=>d.extensionsUsed=[coat,'UNKNOWN_material'],
  d=>d.materials[0].extensions={UNKNOWN_material:{}},
  d=>d.materials[0].extensions={[coat]:{}},
  d=>{d.extensionsUsed=[coat];d.materials[0].extensions={[coat]:{clearcoatTexture:{index:1}}}},
  d=>d.materials[0].pbrMetallicRoughness.baseColorTexture={index:0},
  d=>d.buffers[0].uri='external.bin',
  d=>d.images=[{uri:'external.png'}],
  d=>d.extensionsUsed=['KHR_draco_mesh_compression'],
  d=>d.bufferViews[0].extensions={EXT_meshopt_compression:{}},
  d=>d.nodes[0].children=[0],
  d=>d.scenes[0].nodes=[0,0],
  d=>d.nodes=Array.from({length:65},(_,i)=>i===64?{mesh:0}:{children:[i+1]}),
  d=>d.nodes[0].rotation=[2,3,4,5],
  d=>d.nodes[0].translation=[1,2],
  d=>d.nodes[0].mesh=99,
  d=>d.bufferViews[0].byteLength=16,
  d=>d.bufferViews[0].byteStride=2,
  d=>d.accessors[0].byteOffset=-4,
  d=>d.accessors[0].count=1e7,
  d=>d.accessors[0].sparse={},
  d=>d.accessors[1].normalized=false,
  d=>d.animations=[{}],
  (d,b,p)=>p.mode=5,
  (d,b,p)=>d.meshes[0].primitives.push({...p,indices:404}),
  (d,b)=>b.writeUInt16LE(3,52),
  (d,b)=>b.writeFloatLE(NaN,0),
])assert.throws(()=>importGlb(fixture(invalid),draw,place),/Landmark GLB/)
assert.throws(()=>importGlb(fixture().subarray(0,-2),draw,place),/header/)
assert.throws(()=>importGlb(fixture(),draw,{...place,width:0}),/width/)
assert.throws(()=>importGlb(fixture(),draw,{x:0,y:0,z:0}),/width/)
assert.throws(()=>importGlb(fixture(),draw,{...shared,preserveOrigin:'true'}),/placement/)
assert.throws(()=>importGlb(fixture(d=>{d.nodes[0].translation=[1e9,0,0]}),draw,shared),/bounds/)
assert.deepEqual(triangles,[])
console.log('Landmark GLB geometry, color, placement, nested transforms, rejection and staging passed')
